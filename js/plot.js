/**
 * Spectrum plot on an HTML5 canvas: axes with tick labels, the current
 * spectrum and any overlays (lines, steps or points, with error bands), a
 * cursor that snaps to the nearest point, box zoom, panning and wheel zoom.
 */

/** Tick values for an axis from lo to hi, about `target` of them, at 1/2/5 × 10^k steps. */
import { normalizeStyle, stepCorners, drawRuns, drawSymbols, symbolRadius, symbolStroke } from './plot-style.js';
import { glPlot } from './gl-plot.js';

/** The Plot style the spectra start with: a thin line, no symbols, error bands. */
export const SPECTRUM_STYLE_DEFAULT = Object.freeze(normalizeStyle({ line: 'line', width: 1, symbol: 'none', size: 'auto', filled: true, errors: true, fill: false }));

/** Points in screen coordinates (null for a gap) as runs of [x, y] corners, split at gaps. */
function joinedRuns(pts) {
  const out = []; let run = [];
  for (const p of pts) { if (!p) { if (run.length) out.push(run); run = []; } else run.push([p.x, p.y]); }
  if (run.length) out.push(run);
  return out;
}

export function niceTicks(lo, hi, target = 6, min = 2) {
  if (!(hi > lo)) return { ticks: [lo], step: 1 };
  // At least `min` ticks: a finer step until there are
  for (let t = target, k = 0; k < 8; k++, t *= 2) {
    const r = ticksFor(lo, hi, t);
    if (r.ticks.length >= min) return r;
  }
  return ticksFor(lo, hi, target * 256);
}

function ticksFor(lo, hi, target) {
  const raw = (hi - lo) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return { ticks, step };
}

/** Tick label text: plain numbers where they read well, otherwise exponent form. */
export function formatTick(v, step, ref = Math.abs(v)) {
  if (v === 0) return '0';
  if (ref >= 1e5 || ref < 1e-3) {
    // Same number of mantissa digits on every tick of the axis
    const digits = Math.max(0, Math.min(6, Math.floor(Math.log10(ref)) - Math.floor(Math.log10(step))));
    return v.toExponential(digits).replace('e+', 'e');
  }
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return v.toFixed(decimals);
}

/** Index of the point whose x is nearest to `x` (xs sorted either way). */
export function nearestIndex(xs, x) {
  const n = xs.length;
  if (n === 0) return -1;
  const asc = xs[n - 1] >= xs[0];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] < x) === asc) lo = mid; else hi = mid;
  }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

/** The y range of the finite values, with a little room above and below. */
export function yRange(ys, from = 0, to = ys.length) {
  let lo = Infinity, hi = -Infinity;
  for (let i = from; i < to; i++) { const v = ys[i]; if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  if (lo === Infinity) return { lo: 0, hi: 1 };
  if (!(hi > lo)) { lo -= Math.abs(lo) || 1; hi += Math.abs(hi) || 1; }
  const pad = (hi - lo) * 0.05;
  return { lo: lo - pad, hi: hi + pad };
}


/** Range of indexes whose x lies in [x0, x1] (xs sorted either way), widened by one point each side. */
export function indexRange(xs, x0, x1) {
  const n = xs.length;
  if (!n) return { from: 0, to: 0 };
  const a = nearestIndex(xs, x0), b = nearestIndex(xs, x1);
  return { from: Math.max(0, Math.min(a, b) - 1), to: Math.min(n, Math.max(a, b) + 2) };
}

const css = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/**
 * One curve on the plot.
 * @typedef {Object} Layer
 * @property {import('./spectrum.js').Spectrum} spectrum
 * @property {string} color
 * @property {boolean} [visible=true]
 * @property {number} [offset=0]   added to the flux after scaling
 * @property {number} [scale=1]    flux multiplier
 * @property {import('./spectrum.js').Spectrum} [original]  drawn faintly behind (e.g. before smoothing)
 */

export const LINE_STYLES = { line: 'Line', step: 'Histogram (steps)', points: 'Points' };

/**
 * Spectrum plot on an HTML5 canvas.
 *
 * Mouse: drag a box to zoom (a flat box zooms the wavelength only), right-drag
 * or Shift-drag to pan, wheel zooms the wavelength axis (Ctrl / ⌘ + wheel the
 * flux axis) about the cursor, double-click shows everything. On an axis's
 * numbers (from Mira MX): drag along them to zoom that axis only, and the
 * wheel zooms that axis.
 * Layer 0 is the current spectrum: the cursor reads it and the tools act on it;
 * the other layers are overlays.
 */
export class SpectrumPlot {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this._ownCtx = this.ctx;
    /** @type {Layer[]} */
    this.layers = [];
    this.view = { x0: 0, x1: 1, y0: 0, y1: 1 };
    this.history = []; // earlier views, for Back
    this.future = []; // views stepped back from, for Redo; any new view clears them
    /** How the spectra are drawn (plot-style.js normalizeStyle; the Plot style window). */
    this.plotStyle = { ...SPECTRUM_STYLE_DEFAULT };
    this.showErrors = true;
    this.cursor = -1; // index of the point of layer 0 under the cursor
    this.margin = { left: 78, right: 18, top: 14, bottom: 44 };
    /**
     * Plots whose left margins are kept equal, so that panels line up: {needs: Map<plot, px>}.
     * The left margin is set at each draw to just fit the flux labels and title.
     */
    this.alignGroup = null;
    this.drag = null; // {mode: 'box'|'pan', x, y, x2, y2, view}
    /** Called with the point index of layer 0 under the cursor, or -1. */
    this.onHover = null;
    /** Auto-fit flux: the flux axis fitted to the wavelengths shown each time they change (not by Back and Redo). */
    this.autoY = false;
    /** Called after the view changes. */
    this.onView = null;
    /** Called with the x (wavelength) of a click that was not a drag. */
    this.onClick = null;
    /**
     * Vertical markers: {x, label?, color?, full?} — full draws a line the whole
     * height, otherwise a tick at the top.
     * @type {{x: number, label?: string, color?: string, full?: boolean}[]}
     */
    this.marks = [];
    /**
     * Expected line positions (from a redshift or a NIST list), drawn as dashed
     * lines with labels.
     * @type {{x: number, label?: string, color?: string}[]}
     */
    this.lineMarks = [];
    /**
     * Left-drag action: 'zoom' (a box), 'select' (a wavelength range, passed
     * to onSelect; used to measure lines and mark continuum regions), or 'pan'.
     */
    this.mode = 'zoom';
    /** Called with (x0, x1), x0 < x1, after a drag in 'select' mode. */
    this.onSelect = null;
    /** Color of the band drawn while selecting. */
    this.selectColor = null;
    /**
     * Shaded wavelength ranges (continuum regions, measured lines).
     * @type {{x0: number, x1: number, color?: string, alpha?: number}[]}
     */
    this.spans = [];
    /**
     * Extra curves on the current spectrum's scale (continuum, Gaussian fits).
     * @type {{wave: ArrayLike<number>, y: ArrayLike<number>, color?: string, dash?: number[], width?: number}[]}
     */
    this.curves = [];
    /**
     * The Centroid tool's result: its search window (shaded, dotted edges) and,
     * when a line was found, its center (a line, with a circle at y).
     * @type {{x0: number, x1: number, x?: number, y?: number, color?: string}|null}
     */
    this.centroid = null;
    /**
     * The x axis shown in another quantity (spectral-axis.js makeAxisMap: frequency, velocity…): {title, to(λ), from(v)};
     * null for the wavelengths themselves. Only the numbers and the title change.
     */
    this.axisMap = null;
    /** Draw the wavelength axis title (off for the upper panels of a stack). */
    this.showXTitle = true;
    /** Label the wavelength ticks (off for the upper panels of a stack, which share the bottom one's). */
    this.showXTicks = true;

    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener('mousemove', (e) => this._move(e));
    canvas.addEventListener('mouseleave', () => { if (!this.drag) { this.cursor = -1; this.draw(); this.onHover?.(-1); } });
    canvas.addEventListener('mousedown', (e) => this._down(e));
    window.addEventListener('mousemove', (e) => this.drag && this._dragMove(e));
    window.addEventListener('mouseup', (e) => this.drag && this._up(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    canvas.addEventListener('dblclick', () => this.fit());
  }

  get current() { return this.layers[0]?.spectrum ?? null; }

  /** @param {Layer[]} layers  @param {{keepView?: boolean}} [opts] */
  setLayers(layers, { keepView = false } = {}) {
    this.layers = layers;
    this.cursor = -1;
    if (!keepView) { this.history = []; this.future = []; this.fit(false); }
    else if (this.autoY && this.layers.length) { const { lo, hi } = this._yRangeIn(this.view.x0, this.view.x1); this.view = { ...this.view, y0: lo, y1: hi }; this.draw(); }
    else this.draw();
  }

  visibleLayers() { return this.layers.filter((l) => l.visible !== false && l.spectrum); }

  /** y of point i of a layer after its scale and offset. */
  /** A color change for every plot on the screen (the light theme: darker colors), or null. */
  static screenInk = null;

  /**
   * Draw the spectra with the graphics card (WebGL2, gl-plot.js) where it can: Settings › Drawing. Pictures for
   * printing, PNG and SVG are drawn the 2-D way either way.
   */
  static useGPU = true;

  /** How the last draw of any plot drew its spectra: 'gpu', 'cpu', or null before one was drawn. */
  static drawnBy = null;

  static y(layer, i, flux = layer.spectrum.flux) { return flux[i] * (layer.scale ?? 1) + (layer.offset ?? 0); }

  // ---- views ----------------------------------------------------------------

  _setView(v, remember = true, { auto = true } = {}) {
    if (auto) v = this._autoY(v);
    if (!(v.x1 > v.x0) || !(v.y1 > v.y0)) return;
    if (remember) { this.history.push({ ...this.view }); if (this.history.length > 50) this.history.shift(); this.future = []; }
    this.view = v;
    this.draw();
    this.onView?.(this.view);
  }

  /** With Auto-fit flux, a view whose wavelengths changed gets its flux axis fitted to them. */
  _autoY(v) {
    if (!this.autoY || !this.layers.length || (v.x0 === this.view.x0 && v.x1 === this.view.x1)) return v;
    const { lo, hi } = this._yRangeIn(Math.min(v.x0, v.x1), Math.max(v.x0, v.x1));
    return { ...v, y0: lo, y1: hi };
  }

  /** Show every visible layer in full. */
  fit(remember = true) {
    const layers = this.visibleLayers();
    if (!layers.length) { this.draw(); return; }
    let x0 = Infinity, x1 = -Infinity;
    for (const l of layers) for (const v of l.spectrum.wave) if (Number.isFinite(v)) { if (v < x0) x0 = v; if (v > x1) x1 = v; }
    if (!(x1 > x0)) { x0 -= 1; x1 += 1; }
    const { lo, hi } = this._yRangeIn(x0, x1);
    this._setView({ x0, x1, y0: lo, y1: hi }, remember);
  }

  /** Fit the flux axis to what is between the current wavelength limits. */
  fitY() {
    const { lo, hi } = this._yRangeIn(this.view.x0, this.view.x1);
    this._setView({ ...this.view, y0: lo, y1: hi });
  }

  _yRangeIn(x0, x1) {
    let lo = Infinity, hi = -Infinity;
    for (const l of this.visibleLayers()) {
      const { from, to } = indexRange(l.spectrum.wave, x0, x1);
      for (let i = from; i < to; i++) {
        const x = l.spectrum.wave[i];
        if (x < x0 || x > x1) continue;
        const v = SpectrumPlot.y(l, i);
        if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
      }
    }
    if (lo === Infinity) return { lo: this.view.y0, hi: this.view.y1 };
    if (!(hi > lo)) { lo -= Math.abs(lo) || 1; hi += Math.abs(hi) || 1; }
    const pad = (hi - lo) * 0.05;
    return { lo: lo - pad, hi: hi + pad };
  }

  /** Zoom the wavelength axis by `factor` (< 1 zooms in) about x (default: the middle). */
  zoomX(factor, about = (this.view.x0 + this.view.x1) / 2) {
    const { x0, x1 } = this.view;
    this._setView({ ...this.view, x0: about - (about - x0) * factor, x1: about + (x1 - about) * factor });
  }

  zoomY(factor, about = (this.view.y0 + this.view.y1) / 2) {
    const { y0, y1 } = this.view;
    this._setView({ ...this.view, y0: about - (about - y0) * factor, y1: about + (y1 - about) * factor });
  }

  /** Move the view by a fraction of its width (+ right) and height (+ up). */
  panBy(fx, fy = 0) {
    const { x0, x1, y0, y1 } = this.view;
    const dx = (x1 - x0) * fx, dy = (y1 - y0) * fy;
    this._setView({ x0: x0 + dx, x1: x1 + dx, y0: y0 + dy, y1: y1 + dy });
  }

  /** Go back to the previous view. */
  back() {
    const v = this.history.pop();
    if (!v) return;
    this.future.push({ ...this.view });
    this._setView(v, false, { auto: false });
  }

  /** Go forward again to the view that Back left. */
  forward() {
    const v = this.future.pop();
    if (!v) return;
    this.history.push({ ...this.view });
    this._setView(v, false, { auto: false });
  }

  /**
   * Follow another plot's wavelength range, with the flux axis fitted to this
   * plot's own spectra (for stacked and side-by-side panels). No history, no onView.
   */
  followX(x0, x1) {
    if (!(x1 > x0)) return;
    this.view = { ...this.view, x0, x1 };
    if (this.layers.length) { const { lo, hi } = this._yRangeIn(x0, x1); this.view.y0 = lo; this.view.y1 = hi; }
    this.draw();
  }

  /** Show wavelengths x0..x1 with the flux axis fitted to them. */
  showRange(x0, x1) {
    const { lo, hi } = this._yRangeIn(Math.min(x0, x1), Math.max(x0, x1));
    this._setView({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y0: lo, y1: hi });
  }

  // ---- coordinates ------------------------------------------------------------

  /** Plot area in CSS pixels. */
  get area() {
    const { left, right, top, bottom } = this.margin;
    const w = this._fixed?.W ?? this.canvas.clientWidth, h = this._fixed?.H ?? this.canvas.clientHeight;
    return { x: left, y: top, w: Math.max(10, w - left - right), h: Math.max(10, h - top - bottom) };
  }

  toScreenX(v) { const a = this.area; return a.x + ((v - this.view.x0) / (this.view.x1 - this.view.x0)) * a.w; }
  toScreenY(v) { const a = this.area; return a.y + a.h - ((v - this.view.y0) / (this.view.y1 - this.view.y0)) * a.h; }
  fromScreenX(px) { const a = this.area; return this.view.x0 + ((px - a.x) / a.w) * (this.view.x1 - this.view.x0); }
  fromScreenY(py) { const a = this.area; return this.view.y0 + ((a.y + a.h - py) / a.h) * (this.view.y1 - this.view.y0); }

  _local(e) { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  // ---- mouse -----------------------------------------------------------------

  _move(e) {
    if (this.drag || !this.current) return;
    const { x, y } = this._local(e);
    const zone = this._axisZone({ x, y });
    this.canvas.style.cursor = zone === 'x' ? 'ew-resize' : zone === 'y' ? 'ns-resize' : '';
    const a = this.area;
    this.cursor = x >= a.x && x <= a.x + a.w ? nearestIndex(this.current.wave, this.fromScreenX(x)) : -1;
    this.draw();
    this.onHover?.(this.cursor);
  }

  _down(e) {
    if (!this.current) return;
    const p = this._local(e);
    const a = this.area;
    if (p.x < a.x || p.x > a.x + a.w || p.y < a.y || p.y > a.y + a.h) {
      // On an axis's numbers (from Mira MX): drag along them to zoom that axis only
      const zone = this._axisZone(p);
      if (!zone || e.button !== 0) return;
      e.preventDefault();
      this.drag = { mode: zone === 'x' ? 'axis-x' : 'axis-y', x: p.x, y: p.y, x2: p.x, y2: p.y, view: { ...this.view } };
      this.canvas.classList.add('zooming');
      return;
    }
    const pan = e.button === 2 || e.button === 1 || e.shiftKey || (e.button === 0 && this.mode === 'pan');
    if (e.button !== 0 && !pan) return;
    e.preventDefault();
    this.drag = { mode: pan ? 'pan' : this.mode === 'select' ? 'select' : 'box', x: p.x, y: p.y, x2: p.x, y2: p.y, view: { ...this.view }, left: e.button === 0 && !e.shiftKey };
    this.canvas.classList.add(pan ? 'panning' : this.drag.mode === 'select' ? 'selecting' : 'zooming');
  }

  _dragMove(e) {
    const p = this._local(e);
    const d = this.drag;
    d.x2 = p.x; d.y2 = p.y;
    if (d.mode === 'pan') {
      const a = this.area, v = d.view;
      const dx = ((d.x2 - d.x) / a.w) * (v.x1 - v.x0), dy = ((d.y2 - d.y) / a.h) * (v.y1 - v.y0);
      this.view = this._autoY({ x0: v.x0 - dx, x1: v.x1 - dx, y0: v.y0 + dy, y1: v.y1 + dy });
      this.onView?.(this.view);
    }
    this.draw();
  }

  _up() {
    const d = this.drag;
    this.drag = null;
    this.canvas.classList.remove('panning', 'zooming', 'selecting');
    if (d.mode === 'pan') {
      if (Math.abs(d.x2 - d.x) > 2 || Math.abs(d.y2 - d.y) > 2) { this.history.push(d.view); this.future = []; this.onView?.(this.view); this.draw(); }
      else { this.draw(); if (d.left) this.onClick?.(this.fromScreenX(d.x)); } // a left click, not a pan
      return;
    }
    const w = Math.abs(d.x2 - d.x), h = Math.abs(d.y2 - d.y);
    if (d.mode === 'axis-x' || d.mode === 'axis-y') {
      const a = this.area, clampX = (x) => Math.min(a.x + a.w, Math.max(a.x, x)), clampY = (y) => Math.min(a.y + a.h, Math.max(a.y, y));
      if (d.mode === 'axis-x' && Math.abs(clampX(d.x2) - clampX(d.x)) >= 6) {
        // wavelength only: flux kept if it was zoomed, else fitted to what is in view (as a flat box does)
        const xa = this.fromScreenX(Math.min(clampX(d.x), clampX(d.x2))), xb = this.fromScreenX(Math.max(clampX(d.x), clampX(d.x2)));
        this.showRange(xa, xb);
      } else if (d.mode === 'axis-y' && Math.abs(clampY(d.y2) - clampY(d.y)) >= 6) {
        this._setView({ ...this.view, y0: this.fromScreenY(Math.max(clampY(d.y), clampY(d.y2))), y1: this.fromScreenY(Math.min(clampY(d.y), clampY(d.y2))) });
      } else this.draw();
      return;
    }
    if (w < 5) { this.draw(); this.onClick?.(this.fromScreenX(d.x)); return; } // a click, not a box
    if (d.mode === 'select') {
      this.draw();
      this.onSelect?.(this.fromScreenX(Math.min(d.x, d.x2)), this.fromScreenX(Math.max(d.x, d.x2)));
      return;
    }
    const xa = this.fromScreenX(Math.min(d.x, d.x2)), xb = this.fromScreenX(Math.max(d.x, d.x2));
    if (h < 8) this.showRange(xa, xb); // a flat box: wavelength only, flux fitted
    else this._setView({ x0: xa, x1: xb, y0: this.fromScreenY(Math.max(d.y, d.y2)), y1: this.fromScreenY(Math.min(d.y, d.y2)) });
  }

  /** 'x' below the plot's frame (the wavelength numbers), 'y' left of it (the flux numbers), else null. */
  _axisZone(p) {
    const a = this.area;
    if (!a) return null;
    const inX = p.x >= a.x && p.x <= a.x + a.w, inY = p.y >= a.y && p.y <= a.y + a.h;
    if (inX && p.y > a.y + a.h) return 'x';
    if (inY && p.x < a.x) return 'y';
    return null;
  }

  _wheel(e) {
    if (!this.current) return;
    e.preventDefault();
    const p = this._local(e);
    const factor = Math.exp(Math.sign(e.deltaY) * Math.min(1, Math.abs(e.deltaY) / 100) * 0.2);
    // Wheel steps come in quick bursts: remember only the view before a burst
    const now = performance.now();
    const remember = !(this._lastWheel && now - this._lastWheel < 400);
    this._lastWheel = now;
    const v = this.view;
    const zone = this._axisZone(p); // over an axis's numbers: that axis (from Mira MX)
    if (zone === 'y' || (zone !== 'x' && (e.ctrlKey || e.metaKey))) {
      const about = this.fromScreenY(p.y);
      this._setView({ ...v, y0: about - (about - v.y0) * factor, y1: about + (v.y1 - about) * factor }, remember);
    } else {
      const about = this.fromScreenX(p.x);
      this._setView({ ...v, x0: about - (about - v.x0) * factor, x1: about + (v.x1 - about) * factor }, remember);
    }
  }

  // ---- drawing -----------------------------------------------------------------

  /**
   * Draw the plot. With SpectrumPlot.screenInk set (the light theme), the colors of the
   * spectra, curves, marks and shaded ranges are changed by it while drawing, as
   * renderImage's ink does for paper, so they read on a light background.
   */
  draw() {
    const ink = this._inking ? null : SpectrumPlot.screenInk;
    if (!ink) { this._drawPlot(); return; }
    const swapped = [];
    for (const list of [this.layers, this.curves, this.marks, this.lineMarks, this.spans]) {
      for (const o of list ?? []) if (o && typeof o.color === 'string') { swapped.push([o, o.color]); o.color = ink(o.color); }
    }
    this._inking = true;
    try { this._drawPlot(); } finally {
      this._inking = false;
      for (const [o, c] of swapped) o.color = c;
    }
  }

  _drawPlot() {
    const { canvas, ctx } = this;
    const dpr = this._fixed?.scale ?? (window.devicePixelRatio || 1);
    const W = this._fixed?.W ?? canvas.clientWidth, H = this._fixed?.H ?? canvas.clientHeight;
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = css('--plot-bg', '#0b0e14');
    ctx.fillRect(0, 0, W, H);
    const s = this.current;
    if (!s) return;

    let a = this.area;
    const font = '11px ' + css('--mono', 'monospace');
    const colGrid = css('--plot-grid', '#1d2433'), colAxis = css('--plot-axis', '#3a4660'), colText = css('--plot-text', '#8a94a8');

    // Grid and tick labels
    ctx.font = font;
    ctx.lineWidth = 1;
    const yt = niceTicks(this.view.y0, this.view.y1, Math.max(a.h < 90 ? 2 : 3, Math.floor(a.h / 50)));
    const yref = Math.max(Math.abs(this.view.y0), Math.abs(this.view.y1));
    // The left margin: just wide enough for the flux labels and, where it fits, the flux title
    const yTitle = `${s.fluxLabel ?? 'Flux'}${s.fluxUnit ? ` (${s.fluxUnit})` : ''}`;
    const titleFits = ctx.measureText(yTitle).width < a.h + 8;
    const labelW = Math.max(0, ...yt.ticks.map((v) => ctx.measureText(formatTick(v, yt.step, yref)).width));
    let left = Math.ceil((titleFits ? 17 : 3) + labelW + 9);
    const g = this.alignGroup;
    if (g) {
      g.needs.set(this, left);
      left = Math.max(...g.needs.values());
    }
    if (left !== this.margin.left) { this.margin = { ...this.margin, left }; a = this.area; this.onMarginChange?.(); }
    canvas.dataset.left = String(left); // for scripts that click at a wavelength
    if (g && left !== g.left) {
      // A wider margin here: the other panels move over to match
      g.left = left;
      for (const p of g.needs.keys()) if (p !== this && p.margin.left !== left) p.draw();
    }
    // The x axis's numbers: wavelengths, or (axisMap) another quantity placed exactly at the wavelength it falls on
    const map = this.axisMap;
    let xt, xAt = (v) => v, xref;
    if (map) {
      const u0 = map.to(this.view.x0), u1 = map.to(this.view.x1);
      xt = Number.isFinite(u0) && Number.isFinite(u1) ? niceTicks(Math.min(u0, u1), Math.max(u0, u1), Math.max(3, Math.floor(a.w / 90))) : { ticks: [], step: 1 };
      xAt = (v) => map.from(v);
      xref = Math.max(Math.abs(u0), Math.abs(u1));
    } else {
      xt = niceTicks(this.view.x0, this.view.x1, Math.max(3, Math.floor(a.w / 90)));
      xref = Math.max(Math.abs(this.view.x0), Math.abs(this.view.x1));
    }
    ctx.strokeStyle = colGrid;
    ctx.beginPath();
    for (const v of xt.ticks) { const x = Math.round(this.toScreenX(xAt(v))) + 0.5; ctx.moveTo(x, a.y); ctx.lineTo(x, a.y + a.h); }
    for (const v of yt.ticks) { const y = Math.round(this.toScreenY(v)) + 0.5; ctx.moveTo(a.x, y); ctx.lineTo(a.x + a.w, y); }
    ctx.stroke();
    ctx.fillStyle = colText;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    if (this.showXTicks) for (const v of xt.ticks) ctx.fillText(formatTick(v, xt.step, xref), this.toScreenX(xAt(v)), a.y + a.h + 6);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    // In a short panel, leave out labels that would run into the one above
    let lastY = Infinity;
    const labelled = yt.ticks.filter((v) => { const y = this.toScreenY(v); if (lastY - y < 12) return false; lastY = y; return true; });
    // Always at least two labels: the lowest and highest ticks, if spacing left out one of them
    const ys = labelled.length >= 2 || yt.ticks.length < 2 ? labelled : [yt.ticks[0], yt.ticks[yt.ticks.length - 1]];
    for (const v of ys) ctx.fillText(formatTick(v, yt.step, yref), a.x - 6, this.toScreenY(v));

    // Axis titles
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    if (this.showXTitle) ctx.fillText(map ? map.title : `${s.waveLabel}${s.waveUnit && s.waveUnit !== 'pixel' ? ` (${s.waveUnit})` : ''}`, a.x + a.w / 2, H - 4);
    ctx.save();
    ctx.translate(9, a.y + a.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textBaseline = 'middle';
    if (titleFits) ctx.fillText(yTitle, 0, 0); // only where it fits
    ctx.restore();

    // Data, clipped to the plot area; overlays first so the current spectrum is on top
    ctx.save();
    ctx.beginPath();
    ctx.rect(a.x, a.y, a.w, a.h);
    ctx.clip();
    // Shaded ranges behind the data
    for (const sp of this.spans) {
      const xa = this.toScreenX(Math.min(sp.x0, sp.x1)), xb = this.toScreenX(Math.max(sp.x0, sp.x1));
      if (xb < a.x || xa > a.x + a.w) continue;
      ctx.globalAlpha = sp.alpha ?? 0.14;
      ctx.fillStyle = sp.color ?? css('--plot-cursor', '#7fb4ff');
      ctx.fillRect(xa, a.y, xb - xa, a.h);
      ctx.globalAlpha = 1;
    }
    const layers = this.layers.filter((l) => l.visible !== false && l.spectrum);
    // The spectra by the graphics card on screen (gl-plot.js); a picture for print, PNG or SVG the 2-D way
    this._gp = null;
    if (SpectrumPlot.useGPU && !this._fixed && ctx === this._ownCtx && layers.length) {
      const gp = glPlot();
      if (gp && gp.begin(ctx, a, dpr, this.view)) this._gp = gp;
      SpectrumPlot.drawnBy = this._gp ? 'gpu' : 'cpu';
    } else if (layers.length) SpectrumPlot.drawnBy = 'cpu';
    for (let k = layers.length - 1; k >= 0; k--) {
      const l = layers[k];
      if (l.original) this._drawCurve(l, l.original.flux, l.color, 0.35, 1);
      if (this.showErrors && l.spectrum.error) this._drawErrors(l, l.color);
      this._drawCurve(l, l.spectrum.flux, l.color, 1, k === 0 ? 1.3 : 1.1);
    }

    // Continuum and fitted-line curves, on the current spectrum's scale
    if (this.curves.length && this.layers[0]) this._drawExtraCurves(this.layers[0]);

    // Markers (found and identified lines)
    if (this.lineMarks.length) this._drawMarks(a, font, this.lineMarks, true);
    if (this.marks.length) this._drawMarks(a, font, this.marks);
    if (this.centroid && this.layers[0]) this._drawCentroid(a, this.centroid);

    // Cursor
    if (this.cursor >= 0 && this.layers[0] && !this.drag) {
      const l0 = this.layers[0];
      const x = this.toScreenX(s.wave[this.cursor]), y = this.toScreenY(SpectrumPlot.y(l0, this.cursor));
      ctx.strokeStyle = css('--plot-cursor', '#7fb4ff');
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, a.y); ctx.lineTo(Math.round(x) + 0.5, a.y + a.h); ctx.stroke();
      ctx.setLineDash([]);
      if (Number.isFinite(y)) { ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 2 * Math.PI); ctx.stroke(); }
    }

    // Zoom box
    const d = this.drag;
    if (d && d.mode === 'select') {
      const x = Math.min(d.x, d.x2), w = Math.abs(d.x2 - d.x);
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = this.selectColor ?? css('--plot-cursor', '#7fb4ff');
      ctx.fillRect(x, a.y, w, a.h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = this.selectColor ?? css('--plot-cursor', '#7fb4ff');
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, a.y); ctx.lineTo(Math.round(x) + 0.5, a.y + a.h);
      ctx.moveTo(Math.round(x + w) + 0.5, a.y); ctx.lineTo(Math.round(x + w) + 0.5, a.y + a.h);
      ctx.stroke();
    }
    if (d && (d.mode === 'axis-x' || d.mode === 'axis-y')) {
      const cx = (x) => Math.min(a.x + a.w, Math.max(a.x, x)), cy = (y) => Math.min(a.y + a.h, Math.max(a.y, y));
      const r = d.mode === 'axis-x'
        ? { x: Math.min(cx(d.x), cx(d.x2)), y: a.y, w: Math.abs(cx(d.x2) - cx(d.x)), h: a.h }
        : { x: a.x, y: Math.min(cy(d.y), cy(d.y2)), w: a.w, h: Math.abs(cy(d.y2) - cy(d.y)) };
      ctx.fillStyle = css('--plot-zoom-fill', 'rgba(127,180,255,0.10)');
      ctx.strokeStyle = css('--plot-cursor', '#7fb4ff');
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);
    }
    if (d && d.mode === 'box') {
      const flat = Math.abs(d.y2 - d.y) < 8;
      const x = Math.min(d.x, d.x2), w = Math.abs(d.x2 - d.x);
      const y = flat ? a.y : Math.min(d.y, d.y2), h = flat ? a.h : Math.abs(d.y2 - d.y);
      ctx.fillStyle = css('--plot-zoom-fill', 'rgba(127,180,255,0.10)');
      ctx.strokeStyle = css('--plot-cursor', '#7fb4ff');
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    }
    ctx.restore();

    // Legend when there are overlays
    if (layers.length > 1) this._drawLegend(layers, a, font);

    // Frame
    ctx.strokeStyle = colAxis;
    ctx.lineWidth = 1;
    ctx.strokeRect(a.x + 0.5, a.y + 0.5, a.w, a.h);
  }

  _drawCurve(l, flux, color, alpha, width) {
    const { ctx } = this;
    const wave = l.spectrum.wave;
    const { from, to } = indexRange(wave, this.view.x0, this.view.x1);
    const st = this.plotStyle;
    // By the graphics card: the line (and the fill below it) from the points it already holds; symbols below, 2-D
    const gp = this._gp;
    const byCard = gp && (st.line === 'none' || gp.drawLine(wave, flux, {
      from, to, step: st.line === 'step', fill: st.fill, scale: l.scale ?? 1, offset: l.offset ?? 0,
      color, alpha, width: st.width * width, dpr: this._fixed?.scale ?? (window.devicePixelRatio || 1),
    }));
    if (byCard && st.symbol === 'none') return;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineJoin = 'round';
    const Y = (i) => this.toScreenY(SpectrumPlot.y(l, i, flux));
    // The Plot style (plot-style.js, from Mira MX): the line (joined, stepped or none, of a width, filled below),
    // then a symbol at each point. `width` is the layer's own weight (the current spectrum a little heavier).
    const pts = [];
    for (let i = from; i < to; i++) pts.push(Number.isFinite(flux[i]) ? { x: this.toScreenX(wave[i]), y: Y(i) } : null); // blank points break the line
    if (st.line !== 'none' && !byCard) {
      // A step reaches halfway to each neighbor; the end steps as far out as in
      const runs = st.line === 'step' ? stepCorners(pts) : null;
      drawRuns(ctx, runs ?? joinedRuns(pts), { ...st, width: st.width * width }, { baseY: this.area.y + this.area.h, dpr: 1 });
    }
    if (st.symbol !== 'none') {
      const r = symbolRadius(st, st.line === 'none' ? 2.5 : 4, 1);
      ctx.lineWidth = symbolStroke(r);
      drawSymbols(ctx, pts, r, st.symbol, st.filled);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * The line type of the Draw as list: 'line', 'step' or 'points' (no line, small squares); setting it keeps the rest
   * of the Plot style.
   */
  get style() { return this.plotStyle.line === 'none' ? 'points' : this.plotStyle.line; }
  set style(v) {
    const st = this.plotStyle;
    if (v === 'points') this.plotStyle = { ...st, line: 'none', symbol: st.symbol === 'none' ? 'square' : st.symbol };
    else this.plotStyle = { ...st, line: v === 'step' ? 'step' : 'line', symbol: st.line === 'none' && st.symbol === 'square' ? 'none' : st.symbol };
  }

  _drawExtraCurves(l0) {
    const { ctx } = this;
    for (const c of this.curves) {
      // A curve can belong to another layer (an overlay's fitted line), on that layer's scale
      const l = c.layer != null ? this.layers[c.layer] : l0;
      if (!l || l.visible === false) continue;
      const sc = l.scale ?? 1, off = l.offset ?? 0;
      const { from, to } = indexRange(c.wave, this.view.x0, this.view.x1);
      ctx.strokeStyle = c.color ?? css('--continuum', '#ff6fb5');
      ctx.lineWidth = c.width ?? 1.4;
      ctx.setLineDash(c.dash ?? []);
      ctx.beginPath();
      let pen = false;
      for (let i = from; i < to; i++) {
        const v = c.y[i];
        if (!Number.isFinite(v)) { pen = false; continue; }
        const x = this.toScreenX(c.wave[i]), y = this.toScreenY(v * sc + off);
        if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  _drawErrors(l, color) {
    const { ctx } = this;
    const s = l.spectrum;
    const { from, to } = indexRange(s.wave, this.view.x0, this.view.x1);
    const sc = l.scale ?? 1, off = l.offset ?? 0;
    if (this._gp?.drawBand(s.wave, s.flux, s.error, { from, to, scale: sc, offset: off, color, alpha: 0.2 })) return;
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = color;
    // One band per run of points with finite flux and error
    let i = from;
    while (i < to) {
      while (i < to && !(Number.isFinite(s.flux[i]) && Number.isFinite(s.error[i]))) i++;
      const start = i;
      while (i < to && Number.isFinite(s.flux[i]) && Number.isFinite(s.error[i])) i++;
      if (i - start < 2) continue;
      ctx.beginPath();
      for (let k = start; k < i; k++) ctx.lineTo(this.toScreenX(s.wave[k]), this.toScreenY((s.flux[k] + s.error[k]) * sc + off));
      for (let k = i - 1; k >= start; k--) ctx.lineTo(this.toScreenX(s.wave[k]), this.toScreenY((s.flux[k] - s.error[k]) * sc + off));
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  _drawMarks(a, font, marks, dashed = false) {
    const { ctx } = this;
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    let lastX = -Infinity, lastSparse = -Infinity;
    for (const m of marks) {
      const x = Math.round(this.toScreenX(m.x)) + 0.5;
      if (x < a.x || x > a.x + a.w) continue;
      ctx.strokeStyle = ctx.fillStyle = m.color ?? css(dashed ? '--line-mark' : '--mark', dashed ? '#c792ff' : '#5fe0c8');
      ctx.lineWidth = 1;
      ctx.globalAlpha = dashed ? 0.6 : m.full ? 0.55 : 0.9;
      if (dashed) ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(x, a.y);
      ctx.lineTo(x, dashed || m.full ? a.y + a.h : a.y + 10);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      // Labels of crowded dashed marks would overlap: label only every 14 px or more
      if (dashed && m.label) { if (x - lastX < 14) continue; lastX = x; }
      // Optional labels (m.sparse) are left out where they would crowd
      if (m.sparse && m.label) { if (Math.abs(x - lastSparse) < 13) continue; lastSparse = x; }
      if (m.label) {
        ctx.save();
        ctx.translate(x - 3, a.y + 14);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(m.label, 0, 0);
        ctx.restore();
      }
    }
  }

  _drawCentroid(a, c) {
    const { ctx } = this;
    const color = c.color ?? css('--centroid-mark', '#5fe08a');
    const xa = this.toScreenX(Math.min(c.x0, c.x1)), xb = this.toScreenX(Math.max(c.x0, c.x1));
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = color;
    ctx.fillRect(xa, a.y, xb - xa, a.h);
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(xa) + 0.5, a.y); ctx.lineTo(Math.round(xa) + 0.5, a.y + a.h);
    ctx.moveTo(Math.round(xb) + 0.5, a.y); ctx.lineTo(Math.round(xb) + 0.5, a.y + a.h);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    if (!Number.isFinite(c.x)) return;
    const x = Math.round(this.toScreenX(c.x)) + 0.5;
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x, a.y); ctx.lineTo(x, a.y + a.h); ctx.stroke();
    if (Number.isFinite(c.y)) {
      const y = this.toScreenY(c.y);
      ctx.beginPath(); ctx.arc(x, y, 6, 0, 2 * Math.PI);
      ctx.moveTo(x - 9, y); ctx.lineTo(x + 9, y);
      ctx.stroke();
    }
    ctx.lineWidth = 1;
  }

  _drawLegend(layers, a, font) {
    const { ctx } = this;
    ctx.font = font;
    const pad = 8, line = 16;
    const names = layers.map((l) => (l.spectrum.name.length > 42 ? l.spectrum.name.slice(0, 41) + '…' : l.spectrum.name));
    const w = Math.max(...names.map((n) => ctx.measureText(n).width)) + 34;
    const h = names.length * line + pad;
    const x = a.x + a.w - w - 8, y = a.y + 8 + (this.legendTop || 0);
    ctx.fillStyle = css('--plot-legend-bg', 'rgba(13,16,23,0.85)');
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = css('--plot-axis', '#3a4660');
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    names.forEach((n, k) => {
      const yy = y + pad / 2 + line * k + line / 2;
      ctx.strokeStyle = layers[k].color;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x + 8, yy); ctx.lineTo(x + 24, yy); ctx.stroke();
      ctx.fillStyle = css('--text', '#dde3ee');
      ctx.fillText(n, x + 30, yy);
    });
  }

  /**
   * Draw the plot into another 2D context (an SvgContext for Save SVG) at width × height CSS pixels, without the
   * cursor or the centroid; with `ink`, in paper's colors as renderImage. The plot on screen is drawn again after.
   */
  drawInto(other, { width, height, ink } = {}) {
    const cursor = this.cursor, centroid = this.centroid, ctx = this.ctx;
    this.cursor = -1;
    this.centroid = null;
    this._fixed = { W: width, H: height, scale: 1 };
    const swapped = [];
    if (ink) {
      for (const list of [this.layers, this.curves, this.marks, this.lineMarks, this.spans]) {
        for (const o of list ?? []) if (o && typeof o.color === 'string') { swapped.push([o, o.color]); o.color = ink(o.color); }
      }
    }
    try {
      this.ctx = other;
      this._inking = !!ink;
      this.draw();
    } finally {
      this.ctx = ctx;
      this._inking = false;
      for (const [o, c] of swapped) o.color = c;
      this._fixed = null;
      this.cursor = cursor;
      this.centroid = centroid;
      this.draw();
    }
  }

  /** The plot as a PNG data URL. */
  toPNG() {
    const cursor = this.cursor, centroid = this.centroid;
    this.cursor = -1; // leave the cursor and the centroid out of the picture
    this.centroid = null;
    this.draw();
    const url = this.canvas.toDataURL('image/png');
    this.cursor = cursor;
    this.centroid = centroid;
    this.draw();
    return url;
  }

  /**
   * A picture of the plot at a size of its own, for printing: width × height in
   * CSS pixels, drawn at scale device pixels each, without the cursor or the
   * centroid. ink, when given, changes the colors of the spectra, curves,
   * marks, and shaded ranges for the picture (to print them on white paper).
   * The plot on screen is drawn again as it was afterwards.
   * @param {{width: number, height: number, scale?: number, ink?: (color: string) => string}} o
   * @returns {string} a PNG data URL
   */
  renderImage({ width, height, scale = 3, ink }) {
    const cursor = this.cursor, centroid = this.centroid;
    this.cursor = -1;
    this.centroid = null;
    this._fixed = { W: width, H: height, scale };
    // Swap the colors for the picture, keeping what to put back
    const swapped = [];
    if (ink) {
      for (const list of [this.layers, this.curves, this.marks, this.lineMarks, this.spans]) {
        for (const o of list ?? []) if (o && typeof o.color === 'string') { swapped.push([o, o.color]); o.color = ink(o.color); }
      }
    }
    let url;
    try {
      this._inking = !!ink; // paper's ink, not the screen's
      this.draw();
      url = this.canvas.toDataURL('image/png');
    } finally {
      this._inking = false;
      for (const [o, c] of swapped) o.color = c;
      this._fixed = null;
      this.cursor = cursor;
      this.centroid = centroid;
      this.draw();
    }
    return url;
  }
}
