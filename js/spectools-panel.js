/**
 * The sections for reduced 1-D spectra (December 2026): FLUX CALIBRATION, TELLURIC CORRECTION and COMBINE
 * SPECTRA on the Process tab, and RADIAL VELOCITY on the Analyze tab. The work is done by spectools.js; this
 * file reads the controls, picks the spectra from the Spectra list, and adds each result to the list as a
 * spectrum of its own (the spectra it came from stay as they were), with HISTORY lines and keywords saying
 * what was done.
 */

import {
  fluxResponse, applyResponse, observingFacts, parseExtinctionTable, telluricTransmission, telluricCorrect,
  combineSpectra, crossCorrelate, addVelocities, angstromsPer, COMBINE_METHODS, COMBINE_SCALES, COMBINE_GRIDS,
} from './spectools.js';
import { itemFromSpectrum, itemBytes, setCard, baseName } from './batch.js';
import { headerBary } from './barycentric.js';

const STORE = 'mira-mx-spec-spectools';
const FLUX_UNIT = 'erg/cm2/s/Angstrom';

const $ = (id) => document.getElementById(id);
const fmt = (v, d = 4) => (Number.isFinite(v) ? String(+v.toPrecision(d)) : '—');

/**
 * @param {object} ctx
 * @param {() => {name: string, spectrum: any, current: boolean, visible: boolean}[]} ctx.spectra  the Spectra list, as shown
 * @param {(bytes: Uint8Array, name: string, makeCurrent: boolean) => Promise<void>} ctx.add  add a spectrum (FITS bytes) to the list
 * @param {() => {x0: number, x1: number}|null} ctx.viewRange
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initSpecTools(ctx) {
  const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE) ?? '{}') ?? {}; } catch { return {}; } })();
  const keep = (k, v) => { saved[k] = v; try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* private mode */ } };

  // Controls whose values are kept between visits
  const remembered = ['fcMethod', 'fcOrder', 'fcMaskLines', 'fcMaskTell', 'fcWhich', 'fcExt', 'fcExtFrom', 'fcHeight', 'fcAerosol',
    'tcNormalized', 'tcMaskLines', 'tcAuto', 'tcDepth', 'tcWhich', 'scMethod', 'scSigma', 'scScale', 'scGrid', 'rvTmplV', 'rvRange', 'rvMaskTell', 'rvBary'];
  for (const [sel, opts] of [['scMethod', COMBINE_METHODS], ['scScale', COMBINE_SCALES], ['scGrid', COMBINE_GRIDS]]) {
    for (const [v, label] of Object.entries(opts)) $(sel).add(new Option(label, v));
  }
  for (const id of remembered) {
    const el = $(id);
    if (!el) continue;
    if (saved[id] !== undefined) { if (el.type === 'checkbox') el.checked = !!saved[id]; else el.value = saved[id]; }
    el.addEventListener('change', () => keep(id, el.type === 'checkbox' ? el.checked : el.value));
  }
  let extTable = saved.extTable ? { name: saved.extTable.name, wave: Float64Array.from(saved.extTable.wave), k: Float64Array.from(saved.extTable.k) } : null;

  // ---------------------------------------------------------------- choosing spectra

  const selects = { fcStd: 'standard', fcTable: 'table', fcResp: 'response', tcStd: 'telluric', rvTmpl: 'template' };
  /**
   * The Spectra list, each with a label of its own: its name, with the file it came from when that says more
   * (several files of one OBJECT), and a number when two are still alike.
   */
  function listed() {
    const list = ctx.spectra();
    const count = (f) => list.reduce((m, e) => m.set(f(e), (m.get(f(e)) ?? 0) + 1), new Map());
    const byName = count((e) => e.name);
    for (const e of list) {
      const file = e.file ? String(e.file).replace(/^.*[\\/]/, '') : '';
      e.label = byName.get(e.name) > 1 && file && file !== e.name ? `${e.name} · ${file}` : e.name;
    }
    const byLabel = count((e) => e.label), seen = new Map();
    for (const e of list) if (byLabel.get(e.label) > 1) { const k = (seen.get(e.label) ?? 0) + 1; seen.set(e.label, k); e.label = `${e.label} #${k}`; }
    return list;
  }
  /** Fill the spectrum choosers from the Spectra list, keeping each choice when it is still there. */
  function update() {
    const list = listed();
    for (const id of Object.keys(selects)) {
      const el = $(id);
      const was = el.value || saved[`${id}Name`] || '';
      el.innerHTML = '';
      el.add(new Option(list.length ? 'Choose…' : 'Open or add spectra first', ''));
      for (const e of list) el.add(new Option(e.current ? `${e.label} (current)` : e.label, e.label));
      if (list.some((e) => e.label === was)) el.value = was;
      else if (id === 'fcResp') { const r = list.filter((e) => isResponse(e)).pop(); if (r) el.value = r.label; }
      else if (id === 'fcTable') { const r = list.find((e) => /erg/i.test(e.spectrum.fluxUnit ?? '') && !isResponse(e)); if (r) el.value = r.label; }
    }
    updateOrderLabel();
  }
  for (const id of Object.keys(selects)) $(id).addEventListener('change', () => keep(`${id}Name`, $(id).value));
  const isResponse = (e) => String(e.spectrum.header?.get?.('MIRARESP') ?? '').trim().toUpperCase() === 'T' || e.spectrum.header?.get?.('MIRARESP') === true;
  const chosen = (id, what) => {
    const label = $(id).value;
    const e = listed().find((x) => x.label === label);
    if (!e) throw new Error(`choose ${what}`);
    return e;
  };
  const current = () => {
    const e = listed().find((x) => x.current);
    if (!e) throw new Error('open a spectrum first');
    return e;
  };
  /** The spectra a section works on: the current one, or every one shown but those it is made from. */
  const targets = (which, ...not) => {
    if (which === 'current') return [current()];
    const list = listed().filter((e) => e.visible && !not.includes(e.label) && !isResponse(e));
    if (!list.length) throw new Error('no other spectra are shown');
    return list;
  };
  const headerOf = (e) => e.spectrum.header ?? null;

  /** A new spectrum from one in the list, with new values, keywords and HISTORY, added to the list. */
  async function addResult(e, { flux, error, wave = null, waveUnit = null, fluxUnit = null, cards = [], history = [], suffix, name = null, makeCurrent = true }) {
    const item = itemFromSpectrum(e.spectrum, `${baseName(e.file ? String(e.file).replace(/^.*[\\/]/, '') : e.label)}${suffix}.fits`);
    if (name) item.name = name;
    if (wave) item.wave = Float64Array.from(wave);
    if (waveUnit) item.waveUnit = waveUnit;
    item.flux = Float64Array.from(flux);
    item.error = error ? Float64Array.from(error) : null;
    if (fluxUnit !== null) { item.fluxUnit = fluxUnit; setCard(item, 'BUNIT', fluxUnit, 'flux unit'); }
    item.slitCenter = null;
    for (const [k, v, c] of cards) setCard(item, k, v, c);
    item.history.push(...history);
    await ctx.add(itemBytes(item), item.name, makeCurrent);
    return item.name;
  }

  const run = (btn, fn) => btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await fn(); } catch (err) { console.error(err); ctx.setStatus(err.message ?? String(err), true); }
    finally { btn.disabled = false; }
  });

  // ---------------------------------------------------------------- flux calibration

  function updateOrderLabel() {
    $('fcOrderLabel').textContent = $('fcMethod').value === 'poly' ? 'Order' : 'Pieces';
    const table = $('fcExtFrom').value === 'table';
    $('fcExtTableBtn').hidden = !table;
    $('fcModelRow').hidden = table;
  }
  $('fcMethod').addEventListener('change', updateOrderLabel);
  $('fcExtFrom').addEventListener('change', () => { updateOrderLabel(); showExtTable(); });
  const showExtTable = () => { if ($('fcExtFrom').value === 'table') $('fcInfo').textContent = extTable ? `Extinction table: ${extTable.name} (${extTable.wave.length} rows)` : 'Open the extinction table of your site.'; };
  $('fcExtFile').addEventListener('change', async () => {
    const f = $('fcExtFile').files?.[0];
    $('fcExtFile').value = '';
    if (!f) return;
    try {
      const t = parseExtinctionTable(await f.text());
      extTable = { name: f.name, ...t };
      keep('extTable', { name: f.name, wave: [...t.wave], k: [...t.k] });
      showExtTable();
      ctx.setStatus(`Extinction table ${f.name}: ${t.wave.length} rows, ${fmt(t.wave[0], 5)}–${fmt(t.wave[t.wave.length - 1], 5)} Å`);
    } catch (err) { ctx.setStatus(`${f.name}: ${err.message}`, true); }
  });

  /** The extinction options for a spectrum's header, and words saying where they came from. */
  function extinctionFor(header) {
    if (!$('fcExt').checked) return { extinction: false, ext: {}, words: 'no extinction correction' };
    if ($('fcExtFrom').value === 'table') {
      if (!extTable) throw new Error('open the extinction table of your site (or choose the model)');
      return { extinction: true, ext: { table: extTable }, words: `extinction from ${extTable.name}` };
    }
    const typed = $('fcHeight').value.trim();
    const h = typed !== '' ? Number(typed) : observingFacts(header).height ?? 0;
    const a = $('fcAerosol').value.trim();
    const ext = { height: h, ...(a !== '' ? { aerosol: Number(a) } : {}) };
    return { extinction: true, ext, words: `extinction model, height ${Math.round(h)} m${a !== '' ? `, aerosols ${a} mag` : ''}` };
  }
  /** Airmass and exposure for a spectrum, with a warning for any not in its header. */
  function factsFor(e, warn) {
    const f = observingFacts(headerOf(e));
    if (!f.exptime) warn.push(`${e.label}: no exposure time in the header (1 s used)`);
    if (!f.airmass && $('fcExt').checked) warn.push(`${e.label}: no airmass in the header (1 used)`);
    return { exptime: f.exptime ?? 1, airmass: f.airmass ?? 1 };
  }

  run($('fcMake'), async () => {
    const std = chosen('fcStd', 'the standard star as observed');
    const table = chosen('fcTable', 'the flux table of the standard');
    if (std.label === table.label) throw new Error('the standard star and its flux table must be different spectra');
    const warn = [];
    const f = factsFor(std, warn);
    const ex = extinctionFor(headerOf(std));
    const order = Number($('fcOrder').value) || 12;
    const r = fluxResponse(std.spectrum, table.spectrum, { ...f, ...ex, method: $('fcMethod').value, order, maskLines: $('fcMaskLines').checked, maskTelluric: $('fcMaskTell').checked });
    const unit = `(${std.spectrum.fluxUnit || 'counts'}/s)/(${FLUX_UNIT})`;
    $('fcResp').value = ''; keep('fcRespName', ''); // the new response is chosen when the list is filled again
    const name = await addResult(std, {
      flux: r.response, error: null, suffix: '_response', fluxUnit: unit, makeCurrent: true,
      cards: [['OBJECT', `Response from ${std.spectrum.name ?? std.label}`.slice(0, 68), ''], ['MIRARESP', 'T', 'a flux calibration response (Mira MX Spec)'], ['RESPSTD', table.label.slice(0, 68), 'flux table of the standard'], ['AIRMASS', +f.airmass.toFixed(4), 'airmass of the standard'], ['RESPRMS', +(100 * r.rms).toFixed(3), '[%] rms of the fit']],
      history: [`Mira MX Spec: flux calibration response from the standard ${std.label} and its table ${table.label}`, `(${$('fcMethod').value === 'poly' ? `polynomial order ${order}` : `cubic spline, ${order} pieces`}, ${r.points} points, rms ${fmt(100 * r.rms, 3)}%; exposure ${f.exptime} s, airmass ${fmt(f.airmass, 4)}; ${ex.words})`],
    });
    $('fcInfo').textContent = `Response ${name}: ${r.points} points fitted, rms ${fmt(100 * r.rms, 3)}%.${warn.length ? ` ${warn.join('; ')}.` : ''}`;
    ctx.setStatus(`Made the response ${name} (rms ${fmt(100 * r.rms, 3)}%): choose the spectra to calibrate and click Calibrate`);
  });

  run($('fcApply'), async () => {
    const resp = chosen('fcResp', 'the response (make it in step 1, or add a saved one)');
    const list = targets($('fcWhich').value, resp.label, $('fcStd').value, $('fcTable').value);
    const warn = [], done = [];
    for (const e of list) {
      if (/erg/i.test(e.spectrum.fluxUnit ?? '')) { warn.push(`${e.label} is in flux already`); continue; }
      const f = factsFor(e, warn);
      const ex = extinctionFor(headerOf(e));
      const c = applyResponse(e.spectrum, resp.spectrum, { ...f, ...ex });
      done.push(await addResult(e, {
        flux: c.flux, error: c.error, suffix: '_flux', fluxUnit: FLUX_UNIT, makeCurrent: list.length === 1,
        cards: [['FLUXCAL', 'T', 'flux calibrated'], ['RESPONSE', resp.label.slice(0, 68), 'flux calibration response']],
        history: [`Mira MX Spec: flux calibrated with ${resp.label} (exposure ${f.exptime} s, airmass ${fmt(f.airmass, 4)}; ${ex.words})${c.blank ? `; ${c.blank} points outside the response blanked` : ''}`],
      }));
    }
    $('fcInfo').textContent = `${done.length ? `Calibrated: ${done.join(', ')}.` : 'Nothing calibrated.'}${warn.length ? ` ${warn.join('; ')}.` : ''}`;
    ctx.setStatus(done.length ? `Flux calibrated ${done.length} spectr${done.length === 1 ? 'um' : 'a'}` : 'Nothing was calibrated', !done.length);
  });

  // ---------------------------------------------------------------- telluric correction

  let lastTrans = null;
  run($('tcApply'), async () => {
    const tel = chosen('tcStd', 'the telluric standard');
    const T = telluricTransmission(tel.spectrum, { normalized: $('tcNormalized').checked, maskLines: $('tcMaskLines').checked });
    const list = targets($('tcWhich').value, tel.label);
    const auto = $('tcAuto').checked, depth = $('tcDepth').value;
    const xTel = observingFacts(headerOf(tel)).airmass;
    const lines = [], done = [];
    for (const e of list) {
      let power = Number($('tcPower').value) || 1, how = 'as typed';
      if (depth === 'airmass') {
        const x = observingFacts(headerOf(e)).airmass;
        if (x && xTel) { power = x / xTel; how = `airmass ${fmt(x, 4)} ÷ ${fmt(xTel, 4)}`; } else { power = 1; how = `1: no AIRMASS in ${x ? 'the standard' : 'the spectrum'}`; }
      } else if (depth === 'fit') how = 'found';
      const r = telluricCorrect(e.spectrum, T, { auto, fitDepth: depth === 'fit', shift: Number($('tcShift').value) || 0, power });
      if (list.length === 1) { $('tcShift').value = r.shift.toFixed(3); $('tcPower').value = r.power.toFixed(3); }
      lastTrans = { e, r };
      const words = `shift ${r.shift.toFixed(3)} Å${auto ? ' (found)' : ''}, depth ${r.power.toFixed(3)} (${how})`;
      done.push(await addResult(e, {
        flux: r.flux, error: r.error, suffix: '_tell', makeCurrent: list.length === 1,
        cards: [['TELLURIC', tel.label.slice(0, 68), 'telluric standard divided out'], ['TELLSHFT', +r.shift.toFixed(4), '[Angstrom] shift of the transmission'], ['TELLPOW', +r.power.toFixed(4), 'power of the transmission (depth)']],
        history: [`Mira MX Spec: telluric bands divided by ${tel.label} (${words})`],
      }));
      lines.push(`${e.label}: ${words}`);
    }
    $('tcInfo').textContent = lines.join('\n');
    ctx.setStatus(`Telluric correction: ${done.join(', ')}`);
  });
  run($('tcShow'), async () => {
    if (!lastTrans) throw new Error('correct a spectrum first');
    const { e, r } = lastTrans;
    await addResult(e, { flux: r.trans, error: null, suffix: '_transmission', fluxUnit: '', makeCurrent: false, history: [`Mira MX Spec: telluric transmission applied (shift ${r.shift.toFixed(3)} Å, depth ${r.power.toFixed(3)})`] });
  });

  // ---------------------------------------------------------------- combining spectra

  run($('scCombine'), async () => {
    const list = listed().filter((e) => e.visible);
    if (list.length < 2) throw new Error('show two or more spectra in the Spectra list to combine them');
    const method = $('scMethod').value, scale = $('scScale').value, grid = $('scGrid').value;
    const input = list.map((e) => ({ ...e.spectrum, exptime: observingFacts(headerOf(e)).exptime ?? undefined }));
    const r = combineSpectra(input, { method, scale, grid, sigma: Number($('scSigma').value) || 3 });
    const total = list.reduce((s, e) => s + (observingFacts(headerOf(e)).exptime ?? 0), 0);
    const first = list[0];
    const cards = [['NCOMBINE', list.length, 'spectra combined'], ['COMBMETH', COMBINE_METHODS[method], 'how they were combined']];
    if (total > 0 && scale !== 'exptime') cards.push(['EXPTIME', +total.toFixed(3), '[s] total exposure of the spectra combined']);
    if (scale === 'exptime') cards.push(['EXPTIME', 1, '[s] per second (each divided by its exposure)']);
    const name = await addResult(first, {
      wave: r.wave, waveUnit: r.waveUnit, flux: r.flux, error: r.error, suffix: `_combined${list.length}`,
      fluxUnit: scale === 'exptime' && first.spectrum.fluxUnit ? `${first.spectrum.fluxUnit}/s` : null, makeCurrent: true, cards,
      history: [`Mira MX Spec: ${list.length} spectra combined (${COMBINE_METHODS[method].toLowerCase()}, scale ${COMBINE_SCALES[scale].toLowerCase()}, ${COMBINE_GRIDS[grid].toLowerCase()} wavelengths)${r.rejected ? `, ${r.rejected} values rejected` : ''}:`, ...list.map((e, i) => `  ${e.label}${r.scales[i] !== 1 ? ` × ${fmt(r.scales[i], 6)}` : ''}`)],
    });
    $('scInfo').textContent = `${name}: ${list.length} spectra, ${r.wave.length} points${r.rejected ? `, ${r.rejected} values rejected` : ''}.`;
    ctx.setStatus(`Combined ${list.length} spectra into ${name}`);
  });

  // ---------------------------------------------------------------- radial velocity

  let rvRows = [];
  const rvOf = (e, tmpl) => {
    const range = Math.abs(Number($('rvRange').value) || 500);
    const k = angstromsPer(e.spectrum.waveUnit) ?? 1;
    const from = $('rvFrom').value.trim() === '' ? null : Number($('rvFrom').value) * k;
    const to = $('rvTo').value.trim() === '' ? null : Number($('rvTo').value) * k;
    const r = crossCorrelate(e.spectrum, tmpl.spectrum, { vmin: -range, vmax: range, from, to, maskTelluric: $('rvMaskTell').checked });
    let v = addVelocities(r.v, Number($('rvTmplV').value) || 0);
    let bc = null, note = '';
    if ($('rvBary').checked) {
      const b = headerBary(headerOf(e));
      if (b.frame) note = `SPECSYS ${b.frame}`;
      else if (!b.ok) note = `no barycentric correction: ${b.why}`;
      else { bc = b.bc; v = addVelocities(v, bc); }
    }
    return { name: e.label, v, error: r.error, r: r.r, rel: r.v, bc, note, ccf: r.ccf, fwhm: r.fwhm };
  };
  function drawCcf(res) {
    const cv = $('rvCcf');
    cv.hidden = false;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth || 260, H = 110;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(cv);
    const ink = css.getPropertyValue('--text').trim() || '#ddd', dim = css.getPropertyValue('--text-dim').trim() || '#888', acc = css.getPropertyValue('--accent').trim() || '#4aa3ff';
    g.clearRect(0, 0, W, H);
    const { v, c } = res.ccf;
    const x0 = v[0], x1 = v[v.length - 1];
    let lo = Infinity, hi = -Infinity;
    for (const y of c) { if (y < lo) lo = y; if (y > hi) hi = y; }
    if (!(hi > lo)) hi = lo + 1;
    const X = (x) => 4 + ((x - x0) / (x1 - x0)) * (W - 8), Y = (y) => H - 16 - ((y - lo) / (hi - lo)) * (H - 24);
    g.strokeStyle = dim; g.lineWidth = 1;
    g.beginPath(); g.moveTo(X(0), 4); g.lineTo(X(0), H - 16); g.stroke();
    g.strokeStyle = ink; g.beginPath();
    for (let i = 0; i < v.length; i++) { const px = X(v[i]), py = Y(c[i]); if (i) g.lineTo(px, py); else g.moveTo(px, py); }
    g.stroke();
    g.strokeStyle = acc; g.beginPath(); g.moveTo(X(res.rel), 4); g.lineTo(X(res.rel), H - 16); g.stroke();
    g.fillStyle = dim; g.font = '10px sans-serif';
    g.textAlign = 'left'; g.fillText(`${Math.round(x0)}`, 4, H - 3);
    g.textAlign = 'right'; g.fillText(`${Math.round(x1)} km/s`, W - 4, H - 3);
    g.textAlign = 'center'; g.fillText('0', X(0), H - 3);
  }
  function showRows() {
    const tb = $('rvTable').tBodies[0];
    tb.innerHTML = '';
    for (const r of rvRows) {
      const tr = tb.insertRow();
      tr.title = `relative to the template ${fmt(r.rel, 6)} km/s${r.bc !== null ? `, barycentric correction ${fmt(r.bc, 6)} km/s` : ''}${r.note ? `; ${r.note}` : ''}; CCF width ${fmt(r.fwhm, 4)} km/s`;
      const th = document.createElement('th'); th.textContent = r.name; tr.append(th);
      for (const v of [r.v.toFixed(2), r.error.toFixed(2), r.r.toFixed(1)]) tr.insertCell().textContent = v;
    }
  }
  run($('rvMeasure'), async () => {
    const tmpl = chosen('rvTmpl', 'the template');
    const e = current();
    if (e.label === tmpl.label) throw new Error('the template is the current spectrum: choose another');
    const r = rvOf(e, tmpl);
    rvRows = [r, ...rvRows.filter((x) => x.name !== r.name)];
    showRows(); drawCcf(r);
    ctx.setStatus(`${e.label}: v = ${r.v.toFixed(2)} ± ${r.error.toFixed(2)} km/s (r = ${r.r.toFixed(1)})${r.note ? `; ${r.note}` : ''}`);
  });
  run($('rvAll'), async () => {
    const tmpl = chosen('rvTmpl', 'the template');
    const list = listed().filter((e) => e.visible && e.label !== tmpl.label);
    if (!list.length) throw new Error('no spectra are shown but the template');
    rvRows = [];
    const bad = [];
    for (const e of list) { try { rvRows.push(rvOf(e, tmpl)); } catch (err) { bad.push(`${e.label}: ${err.message}`); } }
    showRows();
    if (rvRows.length) drawCcf(rvRows[rvRows.length - 1]);
    ctx.setStatus(`Measured ${rvRows.length} radial velocit${rvRows.length === 1 ? 'y' : 'ies'}${bad.length ? `; ${bad.join('; ')}` : ''}`, !rvRows.length);
  });
  $('rvCopy').addEventListener('click', async () => {
    if (!rvRows.length) { ctx.setStatus('Measure a velocity first', true); return; }
    const q = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const text = ['spectrum,v_kms,error_kms,r,relative_kms,barycorr_kms,note', ...rvRows.map((r) => [q(r.name), r.v.toFixed(4), r.error.toFixed(4), r.r.toFixed(3), r.rel.toFixed(4), r.bc === null ? '' : r.bc.toFixed(4), q(r.note)].join(','))].join('\n');
    try { await navigator.clipboard.writeText(text); ctx.setStatus(`Copied ${rvRows.length} row${rvRows.length === 1 ? '' : 's'} as CSV`); } catch { ctx.setStatus('The browser did not allow copying', true); }
  });
  $('rvView').addEventListener('click', () => {
    const v = ctx.viewRange();
    if (!v) return;
    $('rvFrom').value = +Math.min(v.x0, v.x1).toPrecision(7);
    $('rvTo').value = +Math.max(v.x0, v.x1).toPrecision(7);
  });

  update();
  return { update };
}
