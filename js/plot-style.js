/**
 * Plot style: how a graph draws its data, set in the Plot style window (plot-style-panel.js) and kept for each
 * window that draws graphs, so the graph, its PNG and its print look alike. No DOM: drawing takes a 2-D context.
 *
 * - line: 'none', 'line' (the points joined in order) or 'step' (each point a flat step reaching halfway to its
 *   neighbors), with `fill` filling below it to the foot of the plot;
 * - width: the line's thickness in screen pixels;
 * - symbol: 'none', 'circle', 'square', 'diamond', 'triangle', 'plus' or 'cross', of `size` pixels across
 *   ('auto': the window's own size), `filled` or drawn as an outline;
 * - errors: whether error bars are drawn, where the data have them.
 */

export const LINE_TYPES = { none: 'None', line: 'Line', step: 'Stepped line' };
export const LINE_WIDTHS = [0.5, 1, 1.5, 2, 3, 4];
export const SYMBOLS = { none: 'None', circle: '● Circle', square: '■ Square', diamond: '◆ Diamond', triangle: '▲ Triangle', plus: '+ Plus', cross: '× Cross' };
export const SYMBOL_SIZES = ['auto', 2, 3, 4, 5, 6, 8, 10, 12];

/** The style every window starts from (a window can give its own defaults). */
export const PLOT_STYLE_DEFAULT = Object.freeze({ line: 'line', fill: false, width: 1.5, symbol: 'circle', size: 'auto', filled: true, errors: true });

/** A style with every field checked, missing or wrong ones taken from `defaults`. */
export function normalizeStyle(s, defaults = PLOT_STYLE_DEFAULT) {
  const d = { ...PLOT_STYLE_DEFAULT, ...defaults };
  const o = s && typeof s === 'object' ? s : {};
  const size = o.size === 'auto' || SYMBOL_SIZES.includes(Number(o.size)) ? (o.size === 'auto' ? 'auto' : Number(o.size)) : d.size;
  return {
    line: o.line in LINE_TYPES ? o.line : d.line,
    fill: typeof o.fill === 'boolean' ? o.fill : d.fill,
    width: LINE_WIDTHS.includes(Number(o.width)) ? Number(o.width) : d.width,
    symbol: o.symbol in SYMBOLS ? o.symbol : d.symbol,
    size,
    filled: typeof o.filled === 'boolean' ? o.filled : d.filled,
    errors: typeof o.errors === 'boolean' ? o.errors : d.errors,
  };
}

/** A one-line description of a style, for a print's caption. */
export function describeStyle(s) {
  const parts = [];
  parts.push(s.line === 'none' ? 'no line' : `${LINE_TYPES[s.line].toLowerCase()} ${s.width} px${s.fill ? ', filled below' : ''}`);
  parts.push(s.symbol === 'none' ? 'no symbols' : `${s.filled ? '' : 'open '}${SYMBOLS[s.symbol].replace(/^\S+\s/, '').toLowerCase()}s${s.size === 'auto' ? '' : ` ${s.size} px`}`);
  return parts.join(', ');
}

/** The symbol's radius in device pixels: the chosen size, or the window's own (`autoPx`, a diameter in screen pixels). */
export const symbolRadius = (style, autoPx, dpr = 1) => ((style.size === 'auto' ? autoPx : Number(style.size)) / 2) * dpr;

/**
 * Draw one symbol at (x, y), radius r, in the context's current fillStyle/strokeStyle. An outline symbol is
 * stroked (and, when `bg` is given, filled with it first so it hides the line behind). Plus and cross are always lines.
 */
export function drawSymbol(ctx, x, y, r, shape, filled = true, bg = null) {
  if (shape === 'none' || !(r > 0)) return;
  ctx.beginPath();
  if (shape === 'plus') { ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); ctx.stroke(); return; }
  if (shape === 'cross') { const q = r * 0.75; ctx.moveTo(x - q, y - q); ctx.lineTo(x + q, y + q); ctx.moveTo(x - q, y + q); ctx.lineTo(x + q, y - q); ctx.stroke(); return; }
  if (shape === 'square') { const q = r * 0.9; ctx.rect(x - q, y - q, 2 * q, 2 * q); }
  else if (shape === 'diamond') { const q = r * 1.2; ctx.moveTo(x, y - q); ctx.lineTo(x + q, y); ctx.lineTo(x, y + q); ctx.lineTo(x - q, y); ctx.closePath(); }
  else if (shape === 'triangle') { const q = r * 1.2; ctx.moveTo(x, y - q); ctx.lineTo(x + q * 0.87, y + q * 0.5); ctx.lineTo(x - q * 0.87, y + q * 0.5); ctx.closePath(); }
  else ctx.arc(x, y, r, 0, 2 * Math.PI);
  if (filled) ctx.fill();
  else { if (bg) { const f = ctx.fillStyle; ctx.fillStyle = bg; ctx.fill(); ctx.fillStyle = f; } ctx.stroke(); }
}

/**
 * The corners of a stepped line through points in screen coordinates (in x order, null for a gap): each point a
 * flat step reaching halfway to its neighbors (the end steps as far out as in), runs split at gaps.
 * @param {Array<{x: number, y: number}|null>} pts
 * @returns {Array<Array<[number, number]>>}
 */
export function stepCorners(pts) {
  const runs = [];
  let run = [];
  const flush = () => { if (run.length) runs.push(run); run = []; };
  const segs = [];
  let cur = [];
  for (const p of pts) { if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { if (cur.length) segs.push(cur); cur = []; } else cur.push(p); }
  if (cur.length) segs.push(cur);
  for (const s of segs) {
    for (let i = 0; i < s.length; i++) {
      const p = s[i];
      const l = i > 0 ? (s[i - 1].x + p.x) / 2 : (s.length > 1 ? p.x - (s[1].x - p.x) / 2 : p.x);
      const r = i < s.length - 1 ? (p.x + s[i + 1].x) / 2 : (s.length > 1 ? p.x + (p.x - s[i - 1].x) / 2 : p.x);
      run.push([l, p.y], [r, p.y]);
    }
    flush();
  }
  return runs;
}

/**
 * Add one symbol to the current path (no beginPath, no fill or stroke), so many symbols can be drawn at once.
 * Plus and cross are lines; the others are closed shapes.
 */
function symbolPath(ctx, x, y, r, shape) {
  if (shape === 'plus') { ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); return; }
  if (shape === 'cross') { const q = r * 0.75; ctx.moveTo(x - q, y - q); ctx.lineTo(x + q, y + q); ctx.moveTo(x - q, y + q); ctx.lineTo(x + q, y - q); return; }
  if (shape === 'square') { const q = r * 0.9; ctx.rect(x - q, y - q, 2 * q, 2 * q); return; }
  if (shape === 'diamond') { const q = r * 1.2; ctx.moveTo(x, y - q); ctx.lineTo(x + q, y); ctx.lineTo(x, y + q); ctx.lineTo(x - q, y); ctx.closePath(); return; }
  if (shape === 'triangle') { const q = r * 1.2; ctx.moveTo(x, y - q); ctx.lineTo(x + q * 0.87, y + q * 0.5); ctx.lineTo(x - q * 0.87, y + q * 0.5); ctx.closePath(); return; }
  ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 2 * Math.PI);
}

/**
 * Draw many symbols of one shape and size at once (points in screen coordinates; null or non-finite skipped), in
 * the context's fillStyle/strokeStyle: one path, filled or stroked once, so thousands of points draw quickly.
 */
export function drawSymbols(ctx, pts, r, shape, filled = true) {
  if (shape === 'none' || !(r > 0)) return;
  ctx.beginPath();
  for (const p of pts) if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) symbolPath(ctx, p.x, p.y, r, shape);
  if (filled && shape !== 'plus' && shape !== 'cross') ctx.fill(); else ctx.stroke();
}

/** The line width of outline symbols, plus and cross, for a symbol of radius r (device pixels). */
export const symbolStroke = (r, dpr = 1) => Math.max(1 * dpr, Math.min(2 * dpr, r / 2));

/**
 * Draw runs of screen points ([x, y] corners, already stepped or joined) in a style: filled below to `baseY` when
 * asked (at 30% of the strokeStyle), then the line in the style's width.
 */
export function drawRuns(ctx, runs, style, { baseY, dpr = 1 } = {}) {
  if (style.line === 'none') return;
  if (style.fill && Number.isFinite(baseY)) {
    const a = ctx.globalAlpha, f = ctx.fillStyle;
    ctx.fillStyle = ctx.strokeStyle; ctx.globalAlpha = a * 0.3;
    ctx.beginPath();
    for (const r of runs) { if (r.length < 2) continue; ctx.moveTo(r[0][0], baseY); for (const [x, y] of r) ctx.lineTo(x, y); ctx.lineTo(r[r.length - 1][0], baseY); ctx.closePath(); }
    ctx.fill();
    ctx.globalAlpha = a; ctx.fillStyle = f;
  }
  ctx.lineWidth = style.width * dpr; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const r of runs) r.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
}

/**
 * Draw the line of a series in its style: joined points or steps, filled below to `baseY` when asked, in the
 * context's strokeStyle (the fill at 30% of it). Points are screen coordinates (null for a gap); for steps they
 * must be in x order.
 */
export function drawStyledLine(ctx, pts, style, { baseY, dpr = 1 } = {}) {
  if (style.line === 'none') return;
  const runs = style.line === 'step' ? stepCorners(pts) : (() => {
    const out = []; let run = [];
    for (const p of pts) { if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { if (run.length) out.push(run); run = []; } else run.push([p.x, p.y]); }
    if (run.length) out.push(run);
    return out;
  })();
  drawRuns(ctx, runs, style, { baseY, dpr });
}

/**
 * A window's Plot style as the Publication plot window's: line, step, points or both, and the marker (filled or
 * open) when there are symbols.
 */
export function pubLook(st) {
  const sym = st.symbol !== 'none';
  const style = st.line === 'step' ? 'step' : st.line === 'none' ? (sym ? 'points' : 'line') : sym ? 'both' : 'line';
  const marker = sym ? (['plus', 'cross'].includes(st.symbol) || st.filled ? st.symbol : `${st.symbol}-open`) : null;
  return { style, marker };
}
