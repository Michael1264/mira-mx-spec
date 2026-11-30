/**
 * Zooming a plot on one axis or both, the same way in every plot window:
 * drag along the X axis's numbers (under the plot) to zoom X only, along the
 * Y axis's numbers (left of it) to zoom Y only; turn the mouse wheel over the
 * plot to zoom both about the pointer, or over an axis's numbers to zoom that
 * axis; and, for a plot without a box zoom of its own, drag a box (a thin
 * drag zooms one axis) and double-click to see everything.
 *
 * The plot tells where it is and what it shows (geometry), and takes the new
 * zoom (apply): {x0, x1} with {y0, y1} when Y is zoomed too (no y0: Y fits
 * the points in view), or null for everything. Positions are CSS pixels from
 * the canvas's top left. The pure helpers are unit-tested.
 */

/** The wheel zooms by this factor a notch. */
export const WHEEL_STEP = 1.25;

/** Drags shorter than this (CSS pixels) are clicks. */
const MIN_DRAG = 6;

/** [lo, hi] scaled by `factor` (below 1 zooms in) about `at`. */
export function scaleRange(lo, hi, at, factor) {
  return [at + (lo - at) * factor, at + (hi - at) * factor];
}

/**
 * Where a point is: 'plot' inside the plot's frame, 'x' below it (the X axis's numbers and title), 'y' left of
 * it (the Y axis's), or null (corners, the legend above the plot).
 * @param {{left: number, top: number, right: number, bottom: number}} g  the frame, in CSS pixels
 */
export function zoneAt(px, py, g) {
  const inX = px >= g.left && px <= g.right, inY = py >= g.top && py <= g.bottom;
  if (inX && inY) return 'plot';
  if (inX && py > g.bottom) return 'x';
  if (inY && px < g.left) return 'y';
  return null;
}

/**
 * The zoom that shows the pixel spans `xs` = [a, b] (along X) and `ys` (along Y) on axis 'x', 'y' or 'xy'.
 * Zooming X keeps a zoomed Y (else Y fits the points in view); zooming Y keeps the X shown.
 * @param {{ix: (px: number) => number, iy: (py: number) => number, x0: number, x1: number,
 *   zoom: {x0: number, x1: number, y0?: number, y1?: number}|null}} g  pixel to value, the X range shown, the zoom
 */
export function zoomFor(g, axis, xs, ys) {
  const out = {};
  if (axis === 'y') { out.x0 = g.x0; out.x1 = g.x1; } else {
    const a = g.ix(xs[0]), b = g.ix(xs[1]);
    out.x0 = Math.min(a, b); out.x1 = Math.max(a, b);
  }
  if (axis === 'x') {
    if (g.zoom && g.zoom.y0 != null) { out.y0 = g.zoom.y0; out.y1 = g.zoom.y1; }
  } else {
    const a = g.iy(ys[0]), b = g.iy(ys[1]);
    out.y0 = Math.min(a, b); out.y1 = Math.max(a, b);
  }
  const ok = (v) => Number.isFinite(v);
  if (!(ok(out.x0) && ok(out.x1) && out.x1 > out.x0)) return null;
  if ('y0' in out && !(ok(out.y0) && ok(out.y1) && out.y1 > out.y0)) return null;
  return out;
}

/** The axis a box drag of dx × dy pixels zooms: both, X for a flat drag, Y for a narrow one, or null for a click. */
export function boxAxis(dx, dy) {
  const w = Math.abs(dx) >= MIN_DRAG, h = Math.abs(dy) >= MIN_DRAG;
  return w && h ? 'xy' : w ? 'x' : h ? 'y' : null;
}

/**
 * Give a plot's canvas the axis drags and the wheel (and, with `box`, box zoom and double-click).
 * @param {HTMLCanvasElement} canvas
 * @param {{geometry: () => ({left: number, top: number, right: number, bottom: number, ix: Function, iy: Function,
 *   x0: number, x1: number, zoom: object|null}|null), apply: (zoom: object|null) => void, box?: boolean}} o
 */
export function attachPlotZoom(canvas, { geometry, apply, box = false }) {
  const parent = canvas.parentElement;
  if (parent && getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
  const band = document.createElement('div');
  band.className = 'plot-zoom-band';
  band.hidden = true;
  parent?.appendChild(band);
  let drag = null, cursorSet = false;
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const showBand = (d, p) => {
    const g = d.g, ox = canvas.offsetLeft, oy = canvas.offsetTop;
    let x0 = Math.min(d.x, p.x), x1 = Math.max(d.x, p.x), y0 = Math.min(d.y, p.y), y1 = Math.max(d.y, p.y);
    if (d.zone === 'x') { y0 = g.top; y1 = g.bottom; }
    if (d.zone === 'y') { x0 = g.left; x1 = g.right; }
    x0 = Math.max(g.left, Math.min(g.right, x0)); x1 = Math.max(g.left, Math.min(g.right, x1));
    y0 = Math.max(g.top, Math.min(g.bottom, y0)); y1 = Math.max(g.top, Math.min(g.bottom, y1));
    Object.assign(band.style, { left: `${ox + x0}px`, top: `${oy + y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    band.hidden = false;
  };
  // Capturing listeners, so the plot's own drags (box zoom, selections) don't start on the axis numbers
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const g = geometry();
    if (!g) return;
    const p = local(e), zone = zoneAt(p.x, p.y, g);
    if (!(zone === 'x' || zone === 'y' || (box && zone === 'plot'))) return;
    e.stopImmediatePropagation(); e.preventDefault();
    drag = { x: p.x, y: p.y, zone, g };
    canvas.setPointerCapture(e.pointerId);
  }, true);
  canvas.addEventListener('pointermove', (e) => {
    const p = local(e);
    if (drag) { e.stopImmediatePropagation(); showBand(drag, p); return; }
    const g = geometry(), zone = g ? zoneAt(p.x, p.y, g) : null;
    const cur = zone === 'x' ? 'ew-resize' : zone === 'y' ? 'ns-resize' : box && zone === 'plot' ? 'crosshair' : '';
    if (cur) { canvas.style.cursor = cur; cursorSet = true; } else if (cursorSet) { canvas.style.cursor = ''; cursorSet = false; }
  }, true);
  const end = (e) => {
    if (!drag) return;
    e.stopImmediatePropagation();
    const d = drag, p = local(e);
    drag = null; band.hidden = true;
    const g = d.g, dx = p.x - d.x, dy = p.y - d.y;
    const axis = d.zone === 'plot' ? boxAxis(dx, dy) : d.zone === 'x' ? (Math.abs(dx) >= MIN_DRAG ? 'x' : null) : (Math.abs(dy) >= MIN_DRAG ? 'y' : null);
    if (!axis) return;
    const clampX = (v) => Math.max(g.left, Math.min(g.right, v)), clampY = (v) => Math.max(g.top, Math.min(g.bottom, v));
    const z = zoomFor(g, axis, [clampX(d.x), clampX(p.x)], [clampY(d.y), clampY(p.y)]);
    if (z) apply(z);
  };
  canvas.addEventListener('pointerup', end, true);
  canvas.addEventListener('pointercancel', () => { drag = null; band.hidden = true; }, true);
  canvas.addEventListener('wheel', (e) => {
    const g = geometry();
    if (!g) return;
    const p = local(e), zone = zoneAt(p.x, p.y, g);
    if (!zone) return;
    e.preventDefault();
    const f = e.deltaY < 0 ? 1 / WHEEL_STEP : e.deltaY > 0 ? WHEEL_STEP : 1;
    if (f === 1) return;
    const axis = zone === 'plot' ? 'xy' : zone;
    const at = { x: Math.max(g.left, Math.min(g.right, p.x)), y: Math.max(g.top, Math.min(g.bottom, p.y)) };
    const z = zoomFor(g, axis, scaleRange(g.left, g.right, at.x, f), scaleRange(g.top, g.bottom, at.y, f));
    if (z) apply(z);
  }, { passive: false });
  if (box) canvas.addEventListener('dblclick', () => apply(null));
}
