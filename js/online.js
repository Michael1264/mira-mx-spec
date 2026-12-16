/**
 * The Online data window: find spectra in the SDSS, MAST and ESO archives (the
 * Star and Sky image tabs are in sky-pane.js),
 * look up an object's redshift in SIMBAD and NED, fetch laboratory line
 * wavelengths from NIST, and open standard-star flux tables.
 *
 * It talks to the rest of the program only through the `ctx` object given to
 * initOnline, so it can be developed (or removed) on its own.
 */

import { lastAnswer } from './remote.js';
import {
  ARCHIVES, STANDARD_SETS, OnlineError, C_KMS,
  detectTransport, resolveName, simbadLookup, nedLookup, recordFileUrl, fetchRemote,
  nistLines, strongestLines, listStandards, parseStandardTable,
} from './remote.js';
import { parseCoordinates } from './coords.js';
import { formatRA, formatDec } from './wcs.js';

const $ = (id) => /** @type {any} */ (document.getElementById(id));

/**
 * @param {Object} ctx
 * @param {(buffer: ArrayBuffer, name: string) => Promise<void>} ctx.openBuffer      open as the current file
 * @param {(buffer: ArrayBuffer, name: string) => Promise<void>} ctx.overlayBuffer   add as overlays
 * @param {(s: {name: string, wave: Float64Array, flux: Float64Array, fluxUnit: string, history: string[]}, asOverlay: boolean) => Promise<void>} ctx.openTable
 * @param {() => any} ctx.currentHeader   FITS header of the current spectrum, or null
 * @param {() => {x0: number, x1: number, unit: string}|null} ctx.viewRange
 * @param {() => number} ctx.getRedshift
 * @param {(z: number, from: string) => void} ctx.setRedshift
 * @param {(label: string, lines: [number, string][]) => void} ctx.setMarkList
 * @param {(key: string, label: string, lines: [number, string][]) => void} ctx.addCalibrationList
 * @param {(lines: [number, string][]) => void} ctx.addRestLines
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initOnline(ctx) {
  const el = {
    dialog: $('onlineDialog'), button: $('onlineBtn'), close: $('onlineClose'), status: $('onStatus'),
    target: $('onTarget'), useSpec: $('onUseSpec'),
    tabs: [...document.querySelectorAll('#onlineDialog [role="tab"]')],
    arc: { sdss: $('arcSdss'), mast: $('arcMast'), eso: $('arcEso') },
    radius: $('onRadius'), max: $('onMax'), search: $('onSearch'), specWrap: $('specResultsWrap'), specTable: $('specResults'),
    zLookup: $('onZLookup'), zWrap: $('zResultsWrap'), zTable: $('zResults'),
    nistSpectra: $('nistSpectra'), nistLow: $('nistLow'), nistHigh: $('nistHigh'), nistFromPlot: $('nistFromPlot'), nistMinRel: $('nistMinRel'),
    nistFetch: $('nistFetch'), nistInfo: $('nistInfo'), nistMark: $('nistMark'), nistCal: $('nistCal'), nistRest: $('nistRest'), nistState: $('nistState'),
    stdSet: $('stdSet'), stdStar: $('stdStar'), stdOpen: $('stdOpen'), stdOverlay: $('stdOverlay'),
  };

  const state = { controllers: {}, resolved: new Map(), nist: null, stars: [] };

  // ---------------------------------------------------------- helpers

  function status(msg, kind = '') {
    // An answer just now from the offline cache (answer-cache.js) says so, with when it was kept
    if (msg && kind !== 'error' && lastAnswer.from === 'cache' && Date.now() - lastAnswer.at < 3000) {
      msg += ` (from the offline answers${lastAnswer.when ? `, kept ${new Date(lastAnswer.when).toLocaleDateString()}` : ''})`;
    }
    el.status.textContent = msg;
    el.status.dataset.kind = kind;
  }

  /** Start an operation of a kind, canceling the previous one of that kind. */
  function begin(kind) {
    state.controllers[kind]?.abort();
    const c = new AbortController();
    state.controllers[kind] = c;
    return c.signal;
  }

  function fail(err) {
    if (err?.name === 'AbortError') return;
    console.error(err);
    status(err instanceof OnlineError ? err.message : `Something went wrong: ${err?.message ?? err}`, 'error');
  }

  async function busy(button, label, fn) {
    const old = button.textContent;
    button.disabled = true;
    button.textContent = label;
    try { return await fn(); } finally { button.disabled = false; button.textContent = old; }
  }

  const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');
  const posText = (p) => `${formatRA(p.ra)} ${formatDec(p.dec)}`;

  /** The object as a name (for SIMBAD and NED) and, for the archives, a position. */
  function targetText() {
    const t = el.target.value.trim();
    if (!t) throw new OnlineError('Type an object name or coordinates first, or click From spectrum.');
    return t;
  }

  async function targetPosition(signal) {
    const text = targetText();
    const c = parseCoordinates(text);
    if (c) return { ...c, label: text };
    const key = text.toLowerCase();
    if (state.resolved.has(key)) return state.resolved.get(key);
    status(`Looking up ${text}…`);
    const r = await resolveName(text, signal, { onFallback: (why) => status(`Looking up ${text}: ${why}; asking the Harvard mirror, STScI MAST and NED…`) });
    const pos = { ra: r.ra, dec: r.dec, label: r.name || text, via: r.resolver };
    state.resolved.set(key, pos);
    return pos;
  }

  /** Name or position of the current spectrum, from its header. */
  function fromSpectrum(quiet = false) {
    const h = ctx.currentHeader();
    if (!h) { if (!quiet) status('Open a spectrum first.', 'warn'); return; }
    const get = (k) => { const v = h.get(k); return v === undefined || v === null || String(v).trim() === '' ? null : v; };
    const name = get('OBJECT') ?? get('OBJNAME') ?? get('TARGNAME') ?? get('TARGET');
    let ra = NaN, dec = NaN;
    for (const [kr, kd] of [['RA_TARG', 'DEC_TARG'], ['PLUG_RA', 'PLUG_DEC'], ['OBJRA', 'OBJDEC'], ['RA', 'DEC']]) {
      const r = get(kr), d = get(kd);
      if (r === null || d === null) continue;
      if (typeof r === 'number' && typeof d === 'number') { ra = r; dec = d; }
      else {
        // Sexagesimal strings ('13:29:52.7', '+47:11:43') or numbers written as strings
        const c = parseCoordinates(`${r} ${d}`);
        if (c) ({ ra, dec } = c);
      }
      if (Number.isFinite(ra) && Number.isFinite(dec)) break;
    }
    if (name && !/^(unknown|none|object|target|sky|test)$/i.test(String(name).trim())) el.target.value = String(name).trim();
    else if (Number.isFinite(ra) && Number.isFinite(dec)) el.target.value = `${ra.toFixed(5)} ${dec >= 0 ? '+' : ''}${dec.toFixed(5)}`;
    else if (!quiet) { status('The header has no object name or position.', 'warn'); return; }
    if (!quiet) status('');
  }

  // ---------------------------------------------------------- open / close / tabs

  function setOpen(open) {
    if (open) {
      el.dialog.show();
      if (!el.target.value) fromSpectrum(true);
      detectTransport().then((m) => {
        if (m === 'direct' && !el.status.textContent) {
          status('This copy isn\'t running from Mira MX Spec\'s own server, so archives will refuse its requests. Open a terminal in the project folder, run "npm start", and go to http://localhost:8652.', 'warn');
        }
      });
    } else el.dialog.close();
    el.button.setAttribute('aria-pressed', String(open));
  }
  el.button.addEventListener('click', () => setOpen(!el.dialog.open));
  el.close.addEventListener('click', () => setOpen(false));
  el.dialog.addEventListener('close', () => el.button.setAttribute('aria-pressed', 'false'));
  el.dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } });

  function selectTab(tab) {
    for (const t of el.tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    }
  }
  for (const t of el.tabs) {
    t.addEventListener('click', () => selectTab(t));
    t.addEventListener('keydown', (e) => {
      const i = el.tabs.indexOf(t);
      const j = e.key === 'ArrowRight' ? (i + 1) % el.tabs.length : e.key === 'ArrowLeft' ? (i + el.tabs.length - 1) % el.tabs.length : -1;
      if (j >= 0) { el.tabs[j].focus(); selectTab(el.tabs[j]); }
    });
  }
  el.useSpec.addEventListener('click', () => fromSpectrum(false));
  el.target.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const tab = el.tabs.find((t) => t.getAttribute('aria-selected') === 'true');
    if (tab?.id === 'tabSpectra') el.search.click();
    else if (tab?.id === 'tabRedshift') el.zLookup.click();
    else if (tab?.id === 'tabStar') $('starLookup').click();
    else if (tab?.id === 'tabSky') $('skyGet').click();
  });

  // ---------------------------------------------------------- spectra

  async function download(rec, asOverlay, row) {
    const signal = begin('download');
    row?.classList.add('busy');
    try {
      status(`Finding the file for ${rec.name}…`);
      const f = await recordFileUrl(rec, signal);
      status(`Downloading ${f.name}…`);
      const buf = await fetchRemote(f.url, 'arrayBuffer', signal);
      const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 10)));
      const gz = new Uint8Array(buf, 0, 2);
      if (!head.startsWith('SIMPLE') && !(gz[0] === 0x1f && gz[1] === 0x8b)) throw new OnlineError(`${rec.archive} did not send a FITS file (the data may be private, or need a login).`);
      if (asOverlay) await ctx.overlayBuffer(buf, rec.name);
      else await ctx.openBuffer(buf, /\.(fits?|fts|fz)(\.gz)?$/i.test(f.name) ? f.name : rec.name);
      if (!asOverlay && Number.isFinite(rec.z) && rec.archive === 'SDSS') ctx.setRedshift(rec.z, 'SDSS');
      status(`${asOverlay ? 'Added' : 'Opened'} ${rec.name}`);
    } catch (err) { fail(err); } finally { row?.classList.remove('busy'); }
  }

  function renderSpectra(records) {
    const tb = el.specTable.tBodies[0];
    tb.innerHTML = '';
    for (const r of records) {
      const tr = document.createElement('tr');
      const td = (text, cls = '', title = '') => { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; if (title) c.title = title; return c; };
      const range = Number.isFinite(r.waveMin) ? `${Math.round(r.waveMin)}–${Math.round(r.waveMax)}` : '';
      tr.append(td(r.archive, 'name'), td(r.target, 'name', r.target), td(r.instrument, 'name', [r.collection, r.instrument].filter(Boolean).join(' · ')),
        td(range), td(fmt(r.sep)), td(r.note, 'name note', r.note));
      const actions = document.createElement('td');
      const open = document.createElement('button');
      open.className = 'btn'; open.type = 'button'; open.textContent = 'Open'; open.title = 'Download and open this spectrum';
      open.addEventListener('click', () => download(r, false, tr));
      const over = document.createElement('button');
      over.className = 'btn'; over.type = 'button'; over.textContent = '+'; over.title = 'Download and add it to the plot as an overlay';
      over.setAttribute('aria-label', `Add ${r.name} as an overlay`);
      over.addEventListener('click', () => download(r, true, tr));
      actions.append(open, over);
      tr.append(actions);
      tb.append(tr);
    }
    el.specWrap.hidden = records.length === 0;
  }

  el.search.addEventListener('click', () => busy(el.search, 'Searching…', async () => {
    const signal = begin('search');
    try {
      const pos = await targetPosition(signal);
      const radius = Math.max(0.1, Number(el.radius.value) || 10);
      const max = Math.max(1, Math.min(500, Number(el.max.value) || 50));
      const chosen = Object.keys(ARCHIVES).filter((k) => el.arc[k].checked);
      if (!chosen.length) throw new OnlineError('Tick at least one archive.');
      status(`Searching ${chosen.map((k) => ARCHIVES[k].label.split(' ')[0]).join(', ')} within ${radius}″ of ${posText(pos)}${pos.via ? ` (${pos.label}, from ${pos.via})` : ''}…`);
      renderSpectra([]);
      const results = await Promise.allSettled(chosen.map((k) => ARCHIVES[k].search(pos, radius, max, signal)));
      if (signal.aborted) return;
      const records = [], problems = [];
      results.forEach((r, i) => {
        const name = ARCHIVES[chosen[i]].label.split(' ')[0];
        if (r.status === 'fulfilled') records.push(...r.value);
        else if (r.reason?.name !== 'AbortError') problems.push(`${name}: ${r.reason?.message ?? r.reason}`);
      });
      records.sort((a, b) => a.sep - b.sep);
      renderSpectra(records);
      const counts = chosen.map((k, i) => `${ARCHIVES[k].label.split(' ')[0]} ${results[i].status === 'fulfilled' ? results[i].value.length : '—'}`).join(', ');
      status(`${records.length} spectr${records.length === 1 ? 'um' : 'a'} found near ${pos.label} (${counts}).${problems.length ? `\n${problems.join('\n')}` : ''}`, problems.length ? 'warn' : '');
    } catch (err) { fail(err); }
  }));

  // ---------------------------------------------------------- redshift

  function renderRedshifts(rows) {
    const tb = el.zTable.tBodies[0];
    tb.innerHTML = '';
    for (const r of rows) {
      const tr = document.createElement('tr');
      const td = (text, cls = '') => { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; return c; };
      if (r.error) {
        tr.append(td(r.source, 'name'));
        const c = td(r.error, 'name'); c.colSpan = 5; c.title = r.error; tr.append(c);
      } else {
        const has = Number.isFinite(r.z);
        tr.append(td(r.source, 'name'), td(r.name, 'name'), td(r.type, 'name'), td(has ? r.z.toPrecision(6) : 'none'), td(has ? Math.round(r.z * C_KMS).toLocaleString('en-US') : ''));
        const c = document.createElement('td');
        if (has) {
          const b = document.createElement('button');
          b.className = 'btn'; b.type = 'button'; b.textContent = 'Use';
          b.title = 'Use this redshift in the LINE MEASUREMENT section';
          b.addEventListener('click', () => { ctx.setRedshift(r.z, r.source); status(`Using z = ${r.z.toPrecision(6)} from ${r.source}`); });
          c.append(b);
        }
        tr.append(c);
      }
      tb.append(tr);
    }
    el.zWrap.hidden = rows.length === 0;
  }

  el.zLookup.addEventListener('click', () => busy(el.zLookup, 'Looking up…', async () => {
    const signal = begin('z');
    try {
      const name = targetText();
      status(`Looking up ${name} in SIMBAD and NED…`);
      renderRedshifts([]);
      const [s, n] = await Promise.allSettled([simbadLookup(name, signal), nedLookup(name, signal)]);
      if (signal.aborted) return;
      const row = (source, r) => (r.status === 'fulfilled'
        ? { source, ...r.value }
        : { source, error: r.reason?.message ?? String(r.reason) });
      renderRedshifts([row('SIMBAD', s), row('NED', n)]);
      status(s.status === 'rejected' && n.status === 'rejected' ? 'Neither SIMBAD nor NED found the object.' : '', s.status === 'rejected' && n.status === 'rejected' ? 'error' : '');
    } catch (err) { fail(err); }
  }));

  // ---------------------------------------------------------- NIST lines

  el.nistFromPlot.addEventListener('click', () => {
    const v = ctx.viewRange();
    if (!v || !/^(Å|nm|µm)$/.test(v.unit)) { status('Open a spectrum with a wavelength scale first.', 'warn'); return; }
    const toA = v.unit === 'nm' ? 10 : v.unit === 'µm' ? 1e4 : 1;
    const z = ctx.getRedshift() || 0;
    el.nistLow.value = Math.floor((v.x0 * toA) / (1 + z));
    el.nistHigh.value = Math.ceil((v.x1 * toA) / (1 + z));
  });

  // Use for calibration and Use as rest λ: grayed out once done (as Mira MX's apply-once buttons), until the next fetch
  const nistDone = new Set();
  const showNistDone = () => {
    const what = [nistDone.has('cal') && 'in the calibration line lists', nistDone.has('rest') && 'in the Rest λ list'].filter(Boolean);
    el.nistState.hidden = !what.length;
    el.nistState.textContent = what.length ? `✓ These lines are ${what.join(' and ')}` : '';
  };
  const nistAsList = () => state.nist.lines.map((l) => [l.wave, `${l.name} ${l.wave.toFixed(2)}`]);

  el.nistFetch.addEventListener('click', () => busy(el.nistFetch, 'Fetching…', async () => {
    const signal = begin('nist');
    try {
      const spectra = el.nistSpectra.value.trim();
      if (!spectra) throw new OnlineError('Name at least one spectrum, such as He I.');
      const low = Number(el.nistLow.value), high = Number(el.nistHigh.value);
      if (!(high > low && low > 0)) throw new OnlineError('Give a wavelength range in Å, such as 3500 to 7500.');
      if (high - low > 200000) throw new OnlineError('Ask for a smaller wavelength range.');
      status(`Asking NIST for ${spectra} lines, ${low}–${high} Å…`);
      const r = await nistLines(spectra, low, high, signal);
      const lines = strongestLines(r.lines, Number(el.nistMinRel.value));
      state.nist = { spectra, lines, vacuum: r.vacuum };
      const per = new Map();
      for (const l of lines) per.set(l.name, (per.get(l.name) ?? 0) + 1);
      el.nistInfo.textContent = lines.length
        ? `${lines.length} lines (${[...per].map(([k, n]) => `${k} ${n}`).join(', ')})${r.vacuum ? ', vacuum wavelengths' : ''}`
        : 'No lines in that range.';
      for (const b of [el.nistMark, el.nistCal, el.nistRest]) b.disabled = lines.length === 0;
      nistDone.clear(); showNistDone();
      status(lines.length ? 'Mark them on the plot, add them to the calibration lists, or offer them as rest wavelengths.' : '');
    } catch (err) { fail(err); }
  }));

  el.nistMark.addEventListener('click', () => {
    if (!state.nist) return;
    ctx.setMarkList(`NIST: ${state.nist.spectra}`, state.nist.lines.map((l) => [l.wave, l.name]));
    status('The lines are marked on the plot at the redshift in the LINE MEASUREMENT section (Mark lines).');
  });
  el.nistCal.addEventListener('click', () => {
    if (!state.nist) return;
    ctx.addCalibrationList('nist', `NIST: ${state.nist.spectra}`, state.nist.lines.map((l) => [l.wave, l.name]));
    status(`Added "NIST: ${state.nist.spectra}" to the line lists of the WAVELENGTH CALIBRATION section.`);
    el.nistCal.disabled = true; nistDone.add('cal'); showNistDone();
  });
  el.nistRest.addEventListener('click', () => {
    if (!state.nist) return;
    ctx.addRestLines(nistAsList());
    status('The lines are offered in the Rest λ list of the LINE MEASUREMENT section.');
    el.nistRest.disabled = true; nistDone.add('rest'); showNistDone();
  });

  // ---------------------------------------------------------- standard stars

  el.stdSet.add(new Option('Choose…', ''));
  for (const [k, s] of Object.entries(STANDARD_SETS)) el.stdSet.add(new Option(s.label, k));

  el.stdSet.addEventListener('change', async () => {
    const key = el.stdSet.value;
    el.stdStar.innerHTML = '';
    for (const b of [el.stdOpen, el.stdOverlay]) b.disabled = true;
    el.stdStar.disabled = true;
    if (!key) return;
    const signal = begin('stars');
    try {
      status('Listing the stars…');
      state.stars = await listStandards(key, signal);
      for (const [i, s] of state.stars.entries()) el.stdStar.add(new Option(s.star, String(i)));
      el.stdStar.disabled = state.stars.length === 0;
      for (const b of [el.stdOpen, el.stdOverlay]) b.disabled = state.stars.length === 0;
      status(state.stars.length ? `${state.stars.length} stars` : 'No stars found in that collection.', state.stars.length ? '' : 'warn');
    } catch (err) { fail(err); }
  });

  async function openStar(asOverlay) {
    const set = STANDARD_SETS[el.stdSet.value];
    const star = state.stars[Number(el.stdStar.value)];
    if (!set || !star) return;
    const signal = begin('star');
    try {
      status(`Downloading ${star.name}…`);
      if (set.fits) {
        const buf = await fetchRemote(star.url, 'arrayBuffer', signal);
        if (asOverlay) await ctx.overlayBuffer(buf, star.star); else await ctx.openBuffer(buf, star.name);
      } else {
        const { wave, flux } = parseStandardTable(await fetchRemote(star.url, 'text', signal), set.scale);
        await ctx.openTable({
          name: star.star, wave, flux, fluxUnit: 'erg/cm2/s/Angstrom',
          history: [`Standard star ${star.star} from ${star.url}`],
        }, asOverlay);
      }
      status(`${asOverlay ? 'Added' : 'Opened'} ${star.star}`);
    } catch (err) { fail(err); }
  }
  el.stdOpen.addEventListener('click', () => openStar(false));
  el.stdOverlay.addEventListener('click', () => openStar(true));

  return {
    toggle: () => setOpen(!el.dialog.open), isOpen: () => el.dialog.open,
    // For the Star and Sky image tabs (sky-pane.js)
    targetPosition, status, fail, busy, begin,
  };
}
