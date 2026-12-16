/**
 * The Aperture profile window (Extraction › Profile and S/N…): the frame
 * collapsed along the trace, as value against rows from the trace, with the
 * aperture and sky bands marked; drag their edges to move them. Below it, the
 * S/N of the extracted spectrum against the aperture's half-width, for Sum and
 * Optimal extraction, and Use best S/N, which sets the aperture and sky bands
 * with the best S/N (aperture-snr.js).
 */

import { collapseProfile, snrModel, optimizeAperture, profileShape } from './aperture-snr.js';

const $ = (id) => /** @type {any} */ (document.getElementById(id));

const fmt = (v, d = 3) => (Number.isFinite(v) ? String(+v.toPrecision(d)) : '—');
const half = (v) => Math.round(v * 2) / 2;

/**
 * @param {Object} ctx
 * @param {() => any} ctx.frame          the frame extracted (null if none)
 * @param {() => (ArrayLike<number>|null)} ctx.trace  the trace c(d) of the last extraction
 * @param {() => any} ctx.settings       the extraction settings (lower, upper, sky, skyInner, skyOuter, method, gain, readNoise, bias, whole)
 * @param {(o: Object) => void} ctx.apply  extract again with these settings changed
 * @param {() => ({from: number, to: number}|null)} ctx.viewColumns  the columns of the part of the spectrum in view
 * @param {() => number} ctx.measuredSnr  median flux / error of the extracted spectrum (NaN if none)
 * @param {(s: string) => void} ctx.status
 */
export function initAperturePanel(ctx) {
  const el = {
    dlg: $('apDialog'), sub: $('apSub'), prof: $('apProfile'), curve: $('apCurve'), info: $('apInfo'),
    cols: $('apColumns'), scale: $('apScale'), best: $('apBest'), bestSky: $('apBestSky'),
  };
  let prof = null, key = '', analysis = null, drag = null, viewTimer = 0;
  let shown = null; // the S/N model and marks drawn (for the Publication plot)
  /** The marks while dragging (else the settings). */
  let live = null;

  const marks = () => live ?? (({ lower, upper, skyInner, skyOuter, sky }) => ({ lower, upper, skyInner, skyOuter, sky }))(ctx.settings());

  /** Collapse the frame again if the frame, trace or columns changed. */
  function collapse() {
    const f = ctx.frame(), c = ctx.trace();
    if (!f || !c || ctx.settings().whole) { prof = null; return; }
    const range = el.cols.value === 'view' ? ctx.viewColumns() : null;
    const k = `${f.width}x${f.height}:${c[0]}:${c[c.length - 1]}:${c[c.length >> 1]}:${range?.from}-${range?.to}:${f.data.length}`;
    if (prof && k === key && prof.frame === f) return;
    key = k;
    prof = collapseProfile(f, c, { from: range?.from ?? 0, to: range?.to, variance: f.variance && !f.rectified ? f.variance : null });
    prof.frame = f;
  }

  function analyse() {
    if (!prof) { analysis = null; return; }
    const o = ctx.settings();
    analysis = optimizeAperture(prof, o);
  }

  function render() {
    if (!el.dlg.open) return;
    collapse();
    const o = ctx.settings();
    if (!prof) {
      el.info.textContent = o.whole ? 'Whole slit (arc) is chosen: there is no aperture. Click the frame on a spectrum, or Brightest, to extract with an aperture.' : 'Open a 2-D frame and extract a spectrum from it.';
      el.sub.textContent = '';
      draw(el.prof, null); drawCurve(null); shown = null;
      el.best.disabled = el.bestSky.disabled = true;
      return;
    }
    if (!analysis) analyse();
    el.best.disabled = el.bestSky.disabled = false;
    const m = marks();
    const model = snrModel(prof, { ...o, ...m, sky: m.sky === 'none' ? 'none' : m.sky });
    const shape = profileShape(prof, model.B);
    el.sub.textContent = `${prof.columns} columns (${prof.from + 1}–${prof.to + 1}), trace at row ${(prof.centerRow + 1).toFixed(1)}`;
    draw(el.prof, { model, shape, m });
    drawCurve({ model, m, o });
    shown = { model, m };
    const now = model.snr(m.lower, m.upper);
    const a = analysis;
    const pct = (flux) => (a.total > 0 ? `${Math.round((100 * flux) / a.total)}%` : '—');
    const lines = [
      `FWHM ${fmt(shape.fwhm)} px · sky ${m.sky === 'none' ? 'not subtracted' : `${fmt(model.B, 4)} per pixel, σ ${fmt(model.sky.sigma)}, ${Math.round(model.sky.nPix)} sky pixels a column`}`,
      `Now  −${m.lower}/+${m.upper}, sky ${m.skyInner}–${m.skyOuter}:  S/N ${fmt(now.sum)} summed, ${fmt(now.optimal)} optimal · ${pct(now.flux)} of the light`,
      `Best for Sum      −${a.sum.lower}/+${a.sum.upper}:  S/N ${fmt(a.sum.snr)} · ${pct(model.snr(a.sum.lower, a.sum.upper).flux)} of the light`,
      `Best for Optimal  −${a.optimal.lower}/+${a.optimal.upper}:  S/N ${fmt(a.optimal.snr)} · ${pct(model.snr(a.optimal.lower, a.optimal.upper).flux)} of the light`,
      `Sky bands from ${a.sky.skyInner} to ${a.sky.skyOuter} rows (${a.sky.limitedBy === 'slit' ? 'to the end of the slit' : 'stopping short of another source'})`,
    ];
    const meas = ctx.measuredSnr();
    if (Number.isFinite(meas) && !live) lines.push(`Extracted spectrum: median S/N ${fmt(meas)} a column (${o.method === 'optimal' ? 'optimal' : 'summed'})`);
    el.info.textContent = lines.join('\n');
  }

  // --- Drawing ------------------------------------------------------------------------------------------------------
  const colors = (canvas) => {
    const css = getComputedStyle(canvas), v = (n, f) => css.getPropertyValue(n).trim() || f;
    return {
      bg: v('--plot-bg', '#0b0e14'), grid: v('--plot-grid', '#1d2433'), axis: v('--plot-axis', '#3a4660'), text: v('--plot-text', '#8a94a8'),
      line: v('--plot-line', '#ffbe50'), ap: v('--aperture', '#5fe08a'), sky: v('--sky-band', 'rgba(127,180,255,0.18)'), skyEdge: v('--plot-cursor', '#7fb4ff'),
    };
  };
  const setup = (canvas) => {
    const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return null;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, W, H };
  };
  const ticks = (lo, hi, n = 6) => {
    const span = hi - lo, raw = span / n, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
    const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
    const out = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9 * span; t += step) out.push(+t.toPrecision(10));
    return out;
  };

  let geom = null; // the profile plot's x mapping, for dragging
  function draw(canvas, d) {
    const s = setup(canvas);
    if (!s) return;
    const { g, W, H } = s, c = colors(canvas);
    g.fillStyle = c.bg; g.fillRect(0, 0, W, H);
    if (!d) { geom = null; return; }
    const { model, shape, m } = d;
    const L = 58, R = 12, T = 10, B = 34, pw = W - L - R, ph = H - T - B;
    // x: the offsets with values, and at least the sky bands
    let x0 = Infinity, x1 = -Infinity;
    for (let i = 0; i < prof.x.length; i++) if (Number.isFinite(prof.value[i])) { x0 = Math.min(x0, prof.x[i]); x1 = Math.max(x1, prof.x[i]); }
    // y
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < prof.x.length; i++) { const y = prof.value[i]; if (Number.isFinite(y)) { lo = Math.min(lo, y); hi = Math.max(hi, y); } }
    if (el.scale.value === 'wings' && shape.peak > 0) {
      const n = Math.max(shape.noise, 1e-9 * Math.abs(model.B));
      lo = Math.max(lo, model.B - 6 * n); hi = Math.min(hi, model.B + Math.max(0.08 * shape.peak, 25 * n));
    }
    if (!(hi > lo)) hi = lo + 1;
    const pad = 0.05 * (hi - lo); lo -= pad; hi += pad;
    const X = (x) => L + ((x - x0) / (x1 - x0)) * pw, Y = (y) => T + ph - ((y - lo) / (hi - lo)) * ph;
    geom = { L, pw, x0, x1, X, inv: (px) => x0 + ((px - L) / pw) * (x1 - x0) };
    // grid and axes
    g.font = '11px system-ui, sans-serif'; g.fillStyle = c.text; g.strokeStyle = c.grid; g.lineWidth = 1;
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const t of ticks(x0, x1, 10)) { g.beginPath(); g.moveTo(X(t) + 0.5, T); g.lineTo(X(t) + 0.5, T + ph); g.stroke(); g.fillText(String(t), X(t), T + ph + 3); }
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const t of ticks(lo, hi, 5)) { g.beginPath(); g.moveTo(L, Y(t) + 0.5); g.lineTo(L + pw, Y(t) + 0.5); g.stroke(); g.fillText(fmt(t, 4), L - 4, Y(t)); }
    g.textAlign = 'center'; g.textBaseline = 'bottom';
    g.fillText('rows from the trace (− below, + above)', L + pw / 2, H - 1);
    // sky bands and aperture
    g.save(); g.beginPath(); g.rect(L, T, pw, ph); g.clip();
    const band = (a, b, color) => { g.fillStyle = color; g.fillRect(X(a), T, X(b) - X(a), ph); };
    if (m.sky !== 'none') { band(-m.skyOuter, -m.skyInner, c.sky); band(m.skyInner, m.skyOuter, c.sky); }
    band(-m.lower, m.upper, 'rgba(95, 224, 138, 0.16)');
    const edge = (x, color, dash) => { g.strokeStyle = color; g.lineWidth = 1.5; g.setLineDash(dash); g.beginPath(); g.moveTo(X(x) + 0.5, T); g.lineTo(X(x) + 0.5, T + ph); g.stroke(); g.setLineDash([]); };
    if (m.sky !== 'none') for (const x of [-m.skyOuter, -m.skyInner, m.skyInner, m.skyOuter]) edge(x, c.skyEdge, [5, 3]);
    edge(-m.lower, c.ap, []); edge(m.upper, c.ap, []);
    edge(0, c.axis, [2, 3]);
    // sky level
    if (m.sky !== 'none' && Number.isFinite(model.B)) { g.strokeStyle = c.skyEdge; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(L, Y(model.B)); g.lineTo(L + pw, Y(model.B)); g.stroke(); g.setLineDash([]); }
    // the profile
    g.strokeStyle = c.line; g.lineWidth = 1.5; g.beginPath();
    let pen = false;
    for (let i = 0; i < prof.x.length; i++) {
      const y = prof.value[i];
      if (!Number.isFinite(y)) { pen = false; continue; }
      if (pen) g.lineTo(X(prof.x[i]), Y(y)); else { g.moveTo(X(prof.x[i]), Y(y)); pen = true; }
    }
    g.stroke();
    g.restore();
    // labels of the edges
    g.font = '10px system-ui, sans-serif'; g.textBaseline = 'top'; g.textAlign = 'center';
    g.fillStyle = c.ap; g.fillText(`−${m.lower}`, X(-m.lower), T + 2); g.fillText(`+${m.upper}`, X(m.upper), T + 2);
    if (m.sky !== 'none') { g.fillStyle = c.skyEdge; for (const x of [m.skyInner, m.skyOuter]) { g.fillText(String(x), X(x), T + 14); g.fillText(String(x), X(-x), T + 14); } }
  }

  function drawCurve(d) {
    const s = setup(el.curve);
    if (!s) return;
    const { g, W, H } = s, c = colors(el.curve);
    g.fillStyle = c.bg; g.fillRect(0, 0, W, H);
    if (!d) return;
    const { model, m, o } = d;
    const L = 58, R = 12, T = 10, B = 34, pw = W - L - R, ph = H - T - B;
    const wMax = Math.max(1, (m.sky === 'none' ? Math.max(m.lower, m.upper) * 3 : m.skyInner) - 0.25);
    const ws = [], sums = [], opts = [];
    for (let w = 0.25; w <= wMax + 1e-9; w += 0.25) { const r = model.snr(w, w); ws.push(w); sums.push(r.sum); opts.push(r.optimal); }
    let hi = 0;
    for (const v of [...sums, ...opts]) if (Number.isFinite(v)) hi = Math.max(hi, v);
    if (!(hi > 0)) hi = 1;
    hi *= 1.08;
    const X = (w) => L + (w / wMax) * pw, Y = (y) => T + ph - (y / hi) * ph;
    g.font = '11px system-ui, sans-serif'; g.fillStyle = c.text; g.strokeStyle = c.grid; g.lineWidth = 1;
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const t of ticks(0, wMax, 10)) { g.beginPath(); g.moveTo(X(t) + 0.5, T); g.lineTo(X(t) + 0.5, T + ph); g.stroke(); g.fillText(String(t), X(t), T + ph + 3); }
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const t of ticks(0, hi, 4)) { g.beginPath(); g.moveTo(L, Y(t) + 0.5); g.lineTo(L + pw, Y(t) + 0.5); g.stroke(); g.fillText(fmt(t, 4), L - 4, Y(t)); }
    g.textAlign = 'center'; g.textBaseline = 'bottom';
    g.fillText('aperture half-width (rows each side of the trace)', L + pw / 2, H - 1);
    g.save(); g.translate(12, T + ph / 2); g.rotate(-Math.PI / 2); g.fillText('S/N', 0, 0); g.restore();
    const line = (ys, color, width, dash) => {
      g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash); g.beginPath();
      let pen = false;
      ys.forEach((y, i) => { if (!Number.isFinite(y)) { pen = false; return; } if (pen) g.lineTo(X(ws[i]), Y(y)); else { g.moveTo(X(ws[i]), Y(y)); pen = true; } });
      g.stroke(); g.setLineDash([]);
    };
    const sumBold = o.method !== 'optimal';
    line(sums, c.line, sumBold ? 2 : 1.2, sumBold ? [] : [5, 3]);
    line(opts, c.ap, sumBold ? 1.2 : 2, sumBold ? [5, 3] : []);
    // now and best
    const wNow = (m.lower + m.upper) / 2;
    g.strokeStyle = c.text; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(X(wNow) + 0.5, T); g.lineTo(X(wNow) + 0.5, T + ph); g.stroke(); g.setLineDash([]);
    const dot = (w, y, color) => { if (!Number.isFinite(y) || w > wMax) return; g.fillStyle = color; g.beginPath(); g.arc(X(w), Y(y), 4, 0, 2 * Math.PI); g.fill(); };
    const a = analysis;
    if (a) { dot((a.sum.lower + a.sum.upper) / 2, a.sum.snr, c.line); dot((a.optimal.lower + a.optimal.upper) / 2, a.optimal.snr, c.ap); }
    // legend
    g.textAlign = 'left'; g.textBaseline = 'middle'; g.font = '11px system-ui, sans-serif';
    const lgY = T + ph - 52;
    const lg = (y, color, text, dash) => { g.strokeStyle = color; g.lineWidth = 2; g.setLineDash(dash); g.beginPath(); g.moveTo(L + pw - 150, y); g.lineTo(L + pw - 128, y); g.stroke(); g.setLineDash([]); g.fillStyle = c.text; g.fillText(text, L + pw - 122, y); };
    lg(lgY, c.line, 'Sum', sumBold ? [] : [5, 3]); lg(lgY + 16, c.ap, 'Optimal', sumBold ? [5, 3] : []);
    g.fillStyle = c.text; g.fillText('● best', L + pw - 150, lgY + 32); g.fillText('┊ now', L + pw - 90, lgY + 32);
  }

  // --- Dragging the edges -------------------------------------------------------------------------------------------
  const HANDLES = ['lower', 'upper', 'skyInner', 'skyOuter'];
  function handleAt(px) {
    if (!geom || !prof) return null;
    const m = marks();
    const pos = { lower: [-m.lower], upper: [m.upper], skyInner: m.sky === 'none' ? [] : [-m.skyInner, m.skyInner], skyOuter: m.sky === 'none' ? [] : [-m.skyOuter, m.skyOuter] };
    let best = null, bestD = 7;
    for (const h of HANDLES) for (const x of pos[h]) { const dd = Math.abs(geom.X(x) - px); if (dd < bestD) { bestD = dd; best = { h, side: Math.sign(x) || 1 }; } }
    return best;
  }
  const localX = (e) => e.clientX - el.prof.getBoundingClientRect().left;
  el.prof.addEventListener('pointermove', (e) => {
    if (!drag) { el.prof.style.cursor = handleAt(localX(e)) ? 'ew-resize' : ''; return; }
    const x = Math.abs(geom.inv(localX(e)));
    const m = { ...marks() };
    if (drag.h === 'lower' || drag.h === 'upper') {
      m[drag.h] = Math.max(0.5, half(drag.h === 'lower' ? -geom.inv(localX(e)) : geom.inv(localX(e))));
      // The sky bands move out ahead of the aperture (the sky is never taken inside it)
      if (m.sky !== 'none' && m[drag.h] > m.skyInner) { const w = m.skyOuter - m.skyInner; m.skyInner = Math.ceil(m[drag.h]); m.skyOuter = m.skyInner + w; }
    }
    else if (drag.h === 'skyInner') {
      m.skyInner = Math.max(0, Math.min(m.skyOuter - 1, Math.round(x)));
      m.lower = Math.min(m.lower, Math.max(0.5, m.skyInner)); m.upper = Math.min(m.upper, Math.max(0.5, m.skyInner));
    }
    else m.skyOuter = Math.max(m.skyInner + 1, Math.round(x));
    live = m;
    render();
  });
  el.prof.addEventListener('pointerdown', (e) => {
    const h = handleAt(localX(e));
    if (!h) return;
    drag = h; live = { ...marks() };
    el.prof.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  const endDrag = () => {
    if (!drag) return;
    const m = live;
    drag = null; live = null;
    if (m) { const { lower, upper, skyInner, skyOuter } = m; ctx.apply({ lower, upper, skyInner, skyOuter }); }
  };
  el.prof.addEventListener('pointerup', endDrag);
  el.prof.addEventListener('pointercancel', endDrag);

  // --- Controls -----------------------------------------------------------------------------------------------------
  el.best.addEventListener('click', () => {
    if (!analysis) return;
    const o = ctx.settings(), b = o.method === 'optimal' ? analysis.optimal : analysis.sum;
    ctx.apply({ lower: b.lower, upper: b.upper, skyInner: analysis.sky.skyInner, skyOuter: analysis.sky.skyOuter, sky: o.sky === 'none' ? 'median' : o.sky });
    ctx.status(`Aperture −${b.lower}/+${b.upper} and sky ${analysis.sky.skyInner}–${analysis.sky.skyOuter} rows: the best S/N for ${o.method === 'optimal' ? 'optimal' : 'summed'} extraction (${fmt(b.snr)} a column)`);
  });
  el.bestSky.addEventListener('click', () => {
    if (!analysis) return;
    const o = ctx.settings();
    ctx.apply({ skyInner: analysis.sky.skyInner, skyOuter: analysis.sky.skyOuter, sky: o.sky === 'none' ? 'median' : o.sky });
  });
  el.cols.addEventListener('change', () => { key = ''; analysis = null; render(); });
  el.scale.addEventListener('change', render);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => render()).observe(el.prof);

  // The two plots in the Publication plot window (ctx.openPub)
  const file = () => `${String(ctx.fileName?.() ?? 'frame').replace(/\.[^.]*$/, '')}`;
  $('apProfilePub')?.addEventListener('click', () => {
    if (!prof) { ctx.status?.('Open a 2-D frame and extract a spectrum from it first.'); return; }
    const x = Array.from(prof.x), y = Array.from(prof.value);
    const series = [{ name: 'Profile', x, y, style: 'step' }];
    if (shown && shown.m.sky !== 'none' && Number.isFinite(shown.model.B)) series.push({ name: 'Sky level', x: [x[0], x[x.length - 1]], y: [shown.model.B, shown.model.B], style: 'line', dashed: true });
    ctx.openPub?.({ source: el.sub.textContent || 'Profile across the slit', file: `${file()}-profile`, xLabel: 'Rows from the trace', yLabel: 'Value (median of the columns)', series });
  });
  $('apCurvePub')?.addEventListener('click', () => {
    if (!shown) { ctx.status?.('Open a 2-D frame and extract a spectrum from it first.'); return; }
    const { model, m } = shown;
    const wMax = Math.max(1, (m.sky === 'none' ? Math.max(m.lower, m.upper) * 3 : m.skyInner) - 0.25);
    const ws = [], sums = [], opts = [];
    for (let w = 0.25; w <= wMax + 1e-9; w += 0.25) { const r = model.snr(w, w); ws.push(w); sums.push(r.sum); opts.push(r.optimal); }
    ctx.openPub?.({ source: el.sub.textContent || 'S/N against aperture', file: `${file()}-snr`, xLabel: 'Aperture half-width (rows each side of the trace)', yLabel: 'S/N', yMin: 0,
      series: [{ name: 'Sum', x: ws, y: sums, style: 'line' }, { name: 'Optimal', x: ws, y: opts, style: 'line', dashed: true }] });
  });

  return {
    open() { if (!el.dlg.open) el.dlg.showModal(); key = ''; analysis = null; render(); },
    /** After an extraction (new trace or settings): collapse and analyse again. */
    refresh() { if (!el.dlg.open) return; analysis = null; render(); },
    /** The plot's view changed: only matters for "the part in view". */
    viewChanged() {
      if (!el.dlg.open || el.cols.value !== 'view') return;
      clearTimeout(viewTimer);
      viewTimer = setTimeout(() => { key = ''; analysis = null; render(); }, 250);
    },
  };
}
