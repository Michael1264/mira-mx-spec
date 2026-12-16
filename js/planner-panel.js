/**
 * The Airmass planner window (AIRMASS PLANNER section, Process tab → Airmass planner…): targets,
 * an observing site and a night, drawn as airmass against time with the
 * Sun's twilights and the Moon, summed up for each target, and tabulated.
 * The sums are in planner.js.
 */

import {
  OBSERVATORIES, parseAngle, sexagesimal, jdFromDate, dateFromJd, nightOf, plan, summary, planTable, SUN_LIMITS, moonEvents,
} from './planner.js';
import { parseCoordinates } from './coords.js';

const STORE = 'mira-mx-spec-planner';
const MAX_TARGETS = 8;
/** Curve colors, one per target (the app's palette: amber first) */
const COLORS = ['#ffbe50', '#7fb4ff', '#5fe08a', '#ff7a7a', '#c792ff', '#5fe0c8', '#ff8a1f', '#c3cdf0'];

/**
 * @param {Object} ctx
 * @param {() => ({name: string, ra: number, dec: number}|null)} ctx.shownTarget  the shown spectrum's position, from its header
 * @param {() => ({lat: number, lon: number}|null)} ctx.shownSite  the site in the shown spectrum's header
 * @param {(name: string, signal: AbortSignal) => Promise<{ra: number, dec: number, name: string}>} ctx.resolveName
 * @param {(blob: Blob, name: string) => void} ctx.saveBlob
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initPlanner(ctx) {
  const $ = (id) => document.getElementById(id);
  const el = {
    dlg: $('plannerDialog'), sub: $('plSub'), site: $('plSite'), lat: $('plLat'), lon: $('plLon'),
    target: $('plTarget'), add: $('plAdd'), fromImage: $('plFromSpectrum'), list: $('plTargets'),
    date: $('plDate'), tonight: $('plTonight'), span: $('plSpan'), start: $('plStart'), end: $('plEnd'), custom: $('plCustom'),
    step: $('plStep'), utc: $('plUtcOff'), maxX: $('plMaxX'), plot: $('plPlot'), nightLine: $('plNight'), sumList: $('plSummary'),
    tableFor: $('plTableFor'), table: $('plTable'), copy: $('plCopy'), save: $('plSave'), status: $('plStatus'), addNote: $('plAddNote'), clearAll: $('plClearTargets'),
  };
  for (const o of OBSERVATORIES) el.site.add(new Option(o.name, o.name));

  const blank = { site: 'Kitt Peak National Observatory, Arizona', lat: '31.9583', lon: '-111.5967', targets: [], span: 'nautical', step: 15, maxX: 2 };
  let state = { ...blank };
  try { const t = JSON.parse(localStorage.getItem(STORE) || 'null'); if (t && typeof t === 'object') state = { ...blank, ...t, targets: Array.isArray(t.targets) ? t.targets.slice(0, MAX_TARGETS) : [] }; } catch { /* the defaults */ }
  const keep = () => { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch { /* not kept */ } };
  let last = null; // the plan drawn
  let abort = null;

  const say = (msg, isError = false) => { el.status.textContent = msg; el.status.classList.toggle('error', !!isError); };
  /** A message about adding a target: in the status line, and beside the Add target button, where it is seen. */
  const sayAdd = (msg, isError = false) => { say(msg, isError); el.addNote.textContent = msg; el.addNote.classList.toggle('error', !!isError); };
  const site = () => {
    const lat = parseAngle(el.lat.value), lon = parseAngle(el.lon.value);
    return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180 ? { lat, lon } : null;
  };
  /** The browser's UTC offset on a date, in hours (the planner's default for local times). */
  const browserOffset = (d) => -new Date(d).getTimezoneOffset() / 60;

  // ------------------------------------------------------------ targets
  function renderTargets() {
    el.list.replaceChildren(...state.targets.map((t, i) => {
      const li = document.createElement('li');
      const sw = document.createElement('span'); sw.className = 'pl-swatch'; sw.style.background = COLORS[i % COLORS.length];
      const nm = document.createElement('span'); nm.className = 'pl-name'; nm.textContent = t.name;
      const co = document.createElement('span'); co.className = 'pl-coord';
      co.textContent = `${sexagesimal(t.ra / 15, { places: 1 })}  ${sexagesimal(t.dec, { sign: true })}`;
      const x = document.createElement('button'); x.type = 'button'; x.className = 'btn icon small'; x.textContent = '✕';
      x.title = `Remove ${t.name}`; x.setAttribute('aria-label', `Remove ${t.name}`);
      x.addEventListener('click', () => { state.targets.splice(i, 1); keep(); renderTargets(); update(); });
      li.append(sw, nm, co, x);
      return li;
    }));
    el.tableFor.replaceChildren(...state.targets.map((t, i) => new Option(t.name, String(i))));
    el.add.disabled = el.fromImage.disabled = state.targets.length >= MAX_TARGETS;
    el.clearAll.disabled = !state.targets.length;
  }
  function addTarget(t) {
    if (state.targets.length >= MAX_TARGETS) { say(`At most ${MAX_TARGETS} targets: remove one first.`, true); return; }
    state.targets.push({ name: t.name, ra: t.ra, dec: t.dec });
    keep(); renderTargets(); update();
    el.tableFor.value = String(state.targets.length - 1); renderTable();
  }
  async function addTyped() {
    const text = el.target.value.trim();
    if (!text) { sayAdd('Type a name (M51, SA 104, RR Lyr) or coordinates (13 29 52.7 +47 11 43).', true); return; }
    // Coordinates alone, or after a name ("SA 98  06 52 06 −00 22 00"): the name is kept
    const named = (() => {
      const all = parseCoordinates(text);
      if (all) return { name: text, ...all };
      const tok = text.split(/\s+/);
      for (const n of [6, 4, 2]) {
        if (tok.length <= n) continue;
        const head = tok.slice(0, -n).join(' '), c = parseCoordinates(tok.slice(-n).join(' '));
        if (c && /[A-Za-z]/.test(head)) return { name: head, ...c };
      }
      return null;
    })();
    if (named) { addTarget(named); el.target.value = ''; sayAdd(''); return; }
    abort?.abort(); abort = new AbortController();
    sayAdd(`Looking up ${text}…`);
    el.add.disabled = true; el.add.textContent = 'Looking up…';
    try {
      const r = await ctx.resolveName(text, abort.signal);
      addTarget({ name: text, ra: r.ra, dec: r.dec });
      el.target.value = '';
      sayAdd(`${text}: ${sexagesimal(r.ra / 15, { places: 1 })} ${sexagesimal(r.dec, { sign: true })} (${r.resolver || 'Sesame'}).`);
    } catch (e) { if (e?.name !== 'AbortError') sayAdd(e?.message || `${text} could not be looked up.`, true); }
    finally { el.add.textContent = 'Add target'; el.add.disabled = state.targets.length >= MAX_TARGETS; }
  }
  el.add.addEventListener('click', addTyped);
  el.clearAll.addEventListener('click', () => {
    const n = state.targets.length;
    if (!n) return;
    state.targets = [];
    keep(); renderTargets(); update();
    sayAdd(`Removed ${n} target${n === 1 ? '' : 's'}.`);
  });
  el.target.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } });
  el.fromImage.addEventListener('click', () => {
    const t = ctx.shownTarget();
    if (!t) { say('The shown spectrum’s header gives no sky position (RA and DEC, OBJCTRA and OBJCTDEC, or a target’s RA_TARG and DEC_TARG).', true); return; }
    addTarget(t);
    say(`${t.name}: ${sexagesimal(t.ra / 15, { places: 1 })} ${sexagesimal(t.dec, { sign: true })}, from the shown spectrum’s header.`);
  });

  // ------------------------------------------------------------ site and time
  el.site.addEventListener('change', () => {
    const v = el.site.value;
    if (v === 'header') {
      const s = ctx.shownSite();
      if (!s) { say('The shown spectrum’s header gives no site (SITELAT and SITELONG, or LATITUDE and LONGITUD).', true); el.site.value = 'typed'; return; }
      el.lat.value = s.lat.toFixed(4); el.lon.value = s.lon.toFixed(4);
      const c = s.lonCheck;
      if (c?.status === 'corrected' || c?.status === 'conflict') say(`Site from the shown spectrum’s header. ${c.text}`, c.status === 'conflict');
      else if (c?.status === 'confirmed' || c?.status === 'explicit') say(`Site from the shown spectrum’s header; ${c.text.replace(/^./, (m) => m.toLowerCase())}`);
      else say('Site from the shown spectrum’s header. Check the sign of the longitude: east is positive (its sign could not be checked against the header’s sidereal time, hour angle or altitude).');
    } else {
      const o = OBSERVATORIES.find((x) => x.name === v);
      if (o) { el.lat.value = String(o.lat); el.lon.value = String(o.lon); }
    }
    state.site = el.site.value; state.lat = el.lat.value; state.lon = el.lon.value; keep(); update();
  });
  for (const inp of [el.lat, el.lon]) inp.addEventListener('change', () => {
    el.site.value = 'typed'; state.site = 'typed'; state.lat = el.lat.value; state.lon = el.lon.value; keep(); update();
  });
  const todayLocal = () => { const d = new Date(); if (d.getHours() < 12) d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  el.tonight.addEventListener('click', () => { el.date.value = todayLocal(); el.utc.value = String(browserOffset(Date.now())); if (el.span.value === 'custom') el.span.value = 'nautical'; changed(); });
  const changed = () => { state.span = el.span.value; state.step = +el.step.value || 15; state.maxX = +el.maxX.value || 2; keep(); update(); };
  for (const inp of [el.date, el.span, el.step, el.utc, el.maxX, el.start, el.end]) inp.addEventListener('change', changed);

  /** The span planned: [jd0, jd1] and the night's sun times, or a reason why not. */
  function span(s) {
    const [y, mo, d] = el.date.value.split('-').map(Number);
    if (!y) return { error: 'Choose the night’s date.' };
    const night = nightOf(y, mo, d, s);
    const kind = el.span.value;
    if (kind === 'custom') {
      const a = Date.parse(`${el.start.value}Z`), b = Date.parse(`${el.end.value}Z`);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return { error: 'Give a start and an end (UTC), the end after the start.', night };
      if (b - a > 3 * 86400000) return { error: 'The span can be at most three days.', night };
      return { jd0: jdFromDate(new Date(a)), jd1: jdFromDate(new Date(b)), night };
    }
    const lim = { sun: ['sunSet', 'sunRise'], civil: ['civilSet', 'civilRise'], nautical: ['nauticalSet', 'nauticalRise'], astronomical: ['astronomicalSet', 'astronomicalRise'] }[kind];
    const a = night[lim[0]], b = night[lim[1]];
    if (a === null || b === null) {
      // The Sun never gets that low (or never sets): plan local noon to noon
      return { jd0: night.noon, jd1: night.noon + 1, night, note: `The Sun does not reach ${SUN_LIMITS[kind]}° this night: shown from noon to noon.` };
    }
    return { jd0: a, jd1: b, night };
  }

  // ------------------------------------------------------------ plan
  const fmtTime = (jd, off) => dateFromJd(jd + off / 24 + 30 / 86400).toISOString().slice(11, 16); // to the nearest minute
  function update() {
    if (!el.dlg.open) return;
    const s = site();
    const off = Number(el.utc.value) || 0;
    if (!s) { last = null; draw(); el.sumList.replaceChildren(); renderTable(); say('Give the site’s latitude and longitude (east positive), or choose an observatory.', true); return; }
    const sp = span(s);
    let moon = null;
    if (sp.night) {
      const n = sp.night, t = (k) => (n[k] === null ? '—' : fmtTime(n[k], off));
      // The Moon from local noon to noon (from Mira MX): when it rises and sets, and its phase
      moon = moonEvents(n.noon, n.noon + 1, s);
      const ev = moon.events.map((e) => `${e.kind === 'rise' ? 'rises' : 'sets'} ${fmtTime(e.jd, off)}`);
      const moonText = ev.length ? `the Moon ${ev.join(', ')}` : moon.up ? 'the Moon is up all night' : 'the Moon stays below the horizon';
      el.nightLine.textContent = `Local times (UTC${off >= 0 ? '+' : '−'}${Math.abs(off)}): sunset ${t('sunSet')}, nautical twilight ends ${t('nauticalSet')}, astronomical ${t('astronomicalSet')}; morning astronomical twilight ${t('astronomicalRise')}, nautical ${t('nauticalRise')}, sunrise ${t('sunRise')}; ${moonText} (${Math.round(moon.illuminated * 100)}% lit, ${moon.phase}).`;
    }
    if (sp.error) { last = null; draw(); el.sumList.replaceChildren(); renderTable(); say(sp.error, true); return; }
    const step = Math.max(1, Math.min(120, +el.step.value || 15));
    last = { ...plan(state.targets, s, sp.jd0, sp.jd1, step), jd0: sp.jd0, jd1: sp.jd1, off, night: sp.night, moonEvents: moon?.events ?? [] };
    el.sub.textContent = `${state.targets.length} target${state.targets.length === 1 ? '' : 's'} · ${el.date.value}`;
    draw(); renderSummary(s, sp); renderTable();
    say(sp.note || (state.targets.length ? '' : 'Add a target: type a name or coordinates and press Enter, or use the shown spectrum.'));
  }

  function renderSummary(s, sp) {
    const maxX = Math.max(1.05, +el.maxX.value || 2);
    const off = last.off;
    el.sumList.replaceChildren(...state.targets.map((t, i) => {
      const r = summary(t, s, sp.jd0, sp.jd1, { maxAirmass: maxX, sunBelow: el.span.value === 'astronomical' ? SUN_LIMITS.astronomical : SUN_LIMITS.nautical });
      const li = document.createElement('li');
      const sw = document.createElement('span'); sw.className = 'pl-swatch'; sw.style.background = COLORS[i % COLORS.length];
      const b = document.createElement('b'); b.textContent = t.name;
      const parts = [];
      if (r.neverRises) parts.push('never rises at this latitude');
      else {
        const tr = r.transit;
        parts.push(`crosses the meridian at ${fmtTime(tr.jd, off)}${tr.airmass ? `, airmass ${tr.airmass.toFixed(2)}` : `, ${tr.alt.toFixed(0)}° up`}${tr.inSpan ? '' : ' (outside the night)'}`);
        if (r.best && r.best.airmass) parts.push(`best tonight ${r.best.airmass.toFixed(2)} at ${fmtTime(r.best.jd, off)}`);
        else parts.push('below 3° all night');
        parts.push(r.good ? `airmass ≤ ${maxX} in a dark sky ${fmtTime(r.good.start, off)}–${fmtTime(r.good.end, off)} (${r.good.hours.toFixed(1)} h)` : `never below airmass ${maxX} in a dark sky`);
      }
      // the Moon at the target's best time
      const k = last.targets[i].rows.reduce((bi, row, j, a) => (row.alt > a[bi].alt ? j : bi), 0);
      const mo = last.moon[k];
      parts.push(`Moon ${last.targets[i].rows[k].moonSep.toFixed(0)}° away, ${Math.round(mo.illuminated * 100)}% lit${mo.alt < 0 ? ', below the horizon' : ''}`);
      li.append(sw, b, document.createTextNode(` · ${parts.join(' · ')}`));
      return li;
    }));
  }

  function renderTable() {
    const k = Number(el.tableFor.value);
    el.copy.disabled = el.save.disabled = !(last && last.targets[k]);
    if (!last || !last.targets[k]) { el.table.replaceChildren(); return; }
    const lines = planTable(last, k, { utcOffsetHours: last.off });
    const [head, ...rows] = lines.map((l) => l.split('\t'));
    const thead = document.createElement('thead'), tr = document.createElement('tr');
    for (const h of head) { const th = document.createElement('th'); th.textContent = h; tr.append(th); }
    thead.append(tr);
    const tbody = document.createElement('tbody');
    rows.forEach((r, i) => {
      const row = document.createElement('tr');
      const X = last.targets[k].rows[i].airmass, sun = last.sun[i];
      if (sun > SUN_LIMITS.sun) row.className = 'pl-day'; else if (sun > SUN_LIMITS.nautical) row.className = 'pl-twilight';
      r.forEach((c, j) => { const td = document.createElement('td'); td.textContent = c; if (j === 7 && X !== null && X <= (+el.maxX.value || 2)) td.className = 'pl-good'; row.append(td); });
      tbody.append(row);
    });
    el.table.replaceChildren(thead, tbody);
  }
  el.tableFor.addEventListener('change', renderTable);
  el.copy.addEventListener('click', async () => {
    const k = Number(el.tableFor.value); if (!last?.targets[k]) return;
    const text = planTable(last, k, { utcOffsetHours: last.off }).join('\n');
    try { await navigator.clipboard.writeText(text); say(`Copied the table for ${last.targets[k].name} (${last.times.length} rows, tab-separated).`); }
    catch { say('The browser would not copy: use Save table… instead.', true); }
  });
  el.save.addEventListener('click', () => {
    const k = Number(el.tableFor.value); if (!last?.targets[k]) return;
    const t = last.targets[k];
    const head = [`# Airmass plan by Mira MX Spec: ${t.name}, RA ${sexagesimal(t.ra / 15, { places: 1 })}, Dec ${sexagesimal(t.dec, { sign: true })} (J2000)`,
      `# Site: latitude ${last.site.lat.toFixed(4)}, east longitude ${last.site.lon.toFixed(4)}; local time = UTC ${last.off >= 0 ? '+' : '−'} ${Math.abs(last.off)} h`,
      '# Airmass by Hardie (1962) from the geometric altitude; "below" = under the horizon, "horizon" = below 3°'];
    const csv = planTable(last, k, { utcOffsetHours: last.off, sep: ',' });
    ctx.saveBlob(new Blob([[...head, ...csv].join('\n') + '\n'], { type: 'text/csv' }), `airmass-${t.name.replace(/[^\w.-]+/g, '_')}-${el.date.value}.csv`);
    say(`Saved the table for ${t.name}.`);
  });

  // ------------------------------------------------------------ the plot
  function draw() {
    const cv = el.plot, dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth || 760, H = cv.clientHeight || 300;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(el.dlg), v = (n, f) => css.getPropertyValue(n).trim() || f;
    const bg = v('--deep', '#0b0e14'), fg = v('--text', '#dde3ee'), dim = v('--text-dim', '#a3adc1'), grid = v('--grid-line', '#1a2030');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    if (!last) { g.fillStyle = dim; g.font = '13px system-ui, sans-serif'; g.fillText('Choose a site, a night and a target.', 16, 24); return; }
    const L = 46, R = 46, T = 14, B = 34, pw = W - L - R, ph = H - T - B;
    const X0 = 1, X1 = 3; // airmass, top to bottom
    const tx = (jd) => L + ((jd - last.jd0) / (last.jd1 - last.jd0)) * pw;
    const ty = (X) => T + ((Math.min(X1, Math.max(X0, X)) - X0) / (X1 - X0)) * ph;
    // Day and twilight under everything
    last.times.forEach((jd, i) => {
      const s = last.sun[i], x0 = tx(jd), x1 = i + 1 < last.times.length ? tx(last.times[i + 1]) : L + pw;
      const a = s > SUN_LIMITS.sun ? 0.35 : s > SUN_LIMITS.civil ? 0.25 : s > SUN_LIMITS.nautical ? 0.16 : s > SUN_LIMITS.astronomical ? 0.08 : 0;
      if (a) { g.fillStyle = `rgba(127, 180, 255, ${a})`; g.fillRect(x0, T, x1 - x0 + 0.5, ph); }
    });
    // Grid: airmass 1.0 … 3.0, and hours
    g.strokeStyle = grid; g.lineWidth = 1; g.fillStyle = dim; g.font = '11px system-ui, sans-serif';
    for (let X = 1; X <= 3.001; X += 0.25) {
      const y = Math.round(ty(X)) + 0.5;
      g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke();
      if (Math.abs(X * 2 - Math.round(X * 2)) < 1e-6) { g.textAlign = 'right'; g.fillText(X.toFixed(1), L - 6, y + 4); }
      // altitude on the right, for the same airmass
      if (Math.abs(X * 2 - Math.round(X * 2)) < 1e-6) { g.textAlign = 'left'; g.fillText(`${(Math.asin(1 / X) * 180 / Math.PI).toFixed(0)}°`, L + pw + 6, y + 4); }
    }
    const hours = (last.jd1 - last.jd0) * 24, every = hours > 30 ? 6 : hours > 14 ? 2 : 1;
    const firstHour = Math.ceil((last.jd0 + last.off / 24) * 24 / every - 1e-9) * every / 24 - last.off / 24;
    g.textAlign = 'center';
    for (let jd = firstHour; jd <= last.jd1 + 1e-9; jd += every / 24) {
      const x = Math.round(tx(jd)) + 0.5;
      g.beginPath(); g.moveTo(x, T); g.lineTo(x, T + ph); g.stroke();
      g.fillText(fmtTime(jd, last.off), x, T + ph + 14);
    }
    g.fillText('Local time', L + pw / 2, T + ph + 29);
    g.save(); g.translate(12, T + ph / 2); g.rotate(-Math.PI / 2); g.fillText('Airmass', 0, 0); g.restore();
    g.save(); g.translate(W - 8, T + ph / 2); g.rotate(Math.PI / 2); g.fillText('Altitude', 0, 0); g.restore();
    // The airmass limit
    const lim = +el.maxX.value || 2;
    if (lim < X1) { g.strokeStyle = dim; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(L, ty(lim)); g.lineTo(L + pw, ty(lim)); g.stroke(); g.setLineDash([]); }
    // The Moon, dashed
    g.save(); g.beginPath(); g.rect(L, T, pw, ph); g.clip();
    const curve = (vals, color, width, dash) => {
      g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash); g.beginPath();
      let pen = false;
      vals.forEach((X, i) => { if (X === null || X > X1 + 0.6) { pen = false; return; } const x = tx(last.times[i]), y = ty(X); if (pen) g.lineTo(x, y); else g.moveTo(x, y); pen = true; });
      g.stroke(); g.setLineDash([]);
    };
    const moonX = last.moon.map((m) => (m.alt >= 3 ? 1 / Math.sin(m.alt * Math.PI / 180) : null));
    curve(moonX, dim, 1.2, [5, 4]);
    // Moonrise and moonset in the span: a tick at the foot of the plot and the time
    g.font = '11px system-ui, sans-serif'; g.fillStyle = dim; g.strokeStyle = dim; g.lineWidth = 1;
    for (const e of last.moonEvents ?? []) {
      if (e.jd <= last.jd0 || e.jd >= last.jd1) continue;
      const x = Math.round(tx(e.jd)) + 0.5, label = `Moon ${e.kind === 'rise' ? 'rises' : 'sets'} ${fmtTime(e.jd, last.off)}`;
      g.setLineDash([2, 2]); g.beginPath(); g.moveTo(x, T + ph); g.lineTo(x, T + ph - 34); g.stroke(); g.setLineDash([]);
      const w = g.measureText(label).width;
      g.textAlign = x + 4 + w > L + pw ? 'right' : 'left';
      g.fillText(label, g.textAlign === 'right' ? x - 4 : x + 4, T + ph - 24);
    }
    last.targets.forEach((t, i) => curve(t.rows.map((r) => r.airmass), COLORS[i % COLORS.length], 2, []));
    // Now
    const now = jdFromDate(new Date());
    if (now > last.jd0 && now < last.jd1) { g.strokeStyle = fg; g.lineWidth = 1; g.beginPath(); g.moveTo(tx(now), T); g.lineTo(tx(now), T + ph); g.stroke(); }
    g.restore();
    g.strokeStyle = v('--border', '#343f57'); g.strokeRect(L + 0.5, T + 0.5, pw, ph);
    if (!last.targets.length) {
      // No target yet: the plot shows only the night and the Moon, so say how to add one
      const msg = 'Type a target in Targets above (M42, or coordinates) and click Add target, or press Enter';
      g.font = '13px system-ui, sans-serif'; g.textAlign = 'center';
      const w = g.measureText(msg).width + 24;
      g.fillStyle = bg; g.globalAlpha = 0.85; g.fillRect(L + pw / 2 - w / 2, T + ph / 2 - 16, w, 30); g.globalAlpha = 1;
      g.fillStyle = fg; g.fillText(msg, L + pw / 2, T + ph / 2 + 4);
    }
  }
  new ResizeObserver(() => { if (el.dlg.open) draw(); }).observe(el.plot);

  /** Open the window (with the shown spectrum's position as a first target when there is none). */
  function open() {
    el.site.value = state.site === 'typed' || OBSERVATORIES.some((o) => o.name === state.site) ? state.site : 'typed';
    el.lat.value = state.lat; el.lon.value = state.lon;
    el.span.value = state.span; el.step.value = String(state.step); el.maxX.value = String(state.maxX);
    if (!el.date.value) el.date.value = todayLocal();
    if (el.utc.value === '') el.utc.value = String(browserOffset(Date.now()));
    if (!el.start.value) { const d = new Date(); d.setUTCMinutes(0, 0, 0); el.start.value = d.toISOString().slice(0, 16); d.setUTCHours(d.getUTCHours() + 12); el.end.value = d.toISOString().slice(0, 16); }
    if (!state.targets.length) { const t = ctx.shownTarget(); if (t) { state.targets.push(t); keep(); } }
    renderTargets();
    if (!el.dlg.open) el.dlg.showModal();
    update();
  }
  el.span.addEventListener('change', () => { el.custom.hidden = el.span.value !== 'custom'; });
  const syncCustom = () => { el.custom.hidden = el.span.value !== 'custom'; };
  el.dlg.addEventListener('close', () => abort?.abort());
  /**
   * The plot as the Publication plot window's data (pubplot.js): each target's airmass, and the Moon's dashed,
   * against hours from local midnight, the airmass axis reversed (1 at the top) from 1 to 3 as on the screen.
   */
  function pubSpec() {
    if (!last?.times?.length) return null;
    const mid = (jd) => {
      // Hours from the local midnight nearest the middle of the night
      const c = (last.jd0 + last.jd1) / 2 + last.off / 24 + 0.5;
      return (jd + last.off / 24 + 0.5 - Math.round(c)) * 24;
    };
    const x = last.times.map(mid);
    const y = (vals) => vals.map((v) => (v === null || !Number.isFinite(v) || v > 3.6 ? NaN : v));
    const series = last.targets.map((t) => ({ name: t.name, x, y: y(t.rows.map((r) => r.airmass)), style: 'line' }));
    series.push({ name: 'Moon', x, y: y(last.moon.map((m) => (m.alt >= 3 ? 1 / Math.sin(m.alt * Math.PI / 180) : null))), style: 'line', dashed: true });
    const date = el.date.value;
    return {
      source: `Airmass${date ? `, night of ${date}` : ''}`, file: `airmass-${date || 'plan'}`,
      xLabel: `Hours from local midnight (UTC ${last.off >= 0 ? '+' : '−'} ${Math.abs(last.off)} h)`, yLabel: 'Airmass',
      xMin: mid(last.jd0), xMax: mid(last.jd1), yMin: 1, yMax: 3, invertY: true, series,
    };
  }
  el.pub = $('plPub');
  el.pub?.addEventListener('click', () => { const sp = pubSpec(); if (sp) ctx.openPub?.(sp); else say('Choose a site, a night and a target first.', true); });

  return { open: () => { open(); syncCustom(); }, update, pubSpec };
}
