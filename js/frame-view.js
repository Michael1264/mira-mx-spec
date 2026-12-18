/**
 * Shows a 2-D spectral frame (long-slit spectrum or arc) above the plot, with
 * the dispersion running left to right whichever axis it is in the file, and
 * the rows being summed marked. Uses the scale limits, stretches and color
 * maps shared with Mira MX (FRAME DISPLAY section: setDisplay).
 */

import { computeStats, computeLimits } from './stats.js';
import { getDisplayLUT } from './colormaps.js';
import { getStretchTable, equalizeTable, STRETCH_TABLE_SIZE } from './stretch.js';
import { GLFrame } from './gl-frame.js';

export class FrameView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{left: number, right: number}} margin  match the plot's margins so columns line up
   */
  constructor(canvas, margin) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.margin = margin;
    /** @type {import('./spectrum.js').Frame2D|null} */
    this.frame = null;
    this.image = null; // offscreen canvas, dispersion horizontal, row 0 at the bottom
    this.aperture = null; // {lo, hi} spatial pixels (0-based)
    this.cols = null; // {from, to}: column edges in view (fractional), null = all
    /** Called with {disp, spat, value} under the mouse, or null. */
    this.onHover = null;
    /** Called with {disp, spat} (fractional) when the frame is clicked. */
    this.onClick = null;
    /**
     * Extraction overlay: the trace, aperture and sky bands.
     * @type {{center: Float64Array, lower: number, upper: number, skyInner?: number, skyOuter?: number, points?: {d: number, c: number, used: boolean}[]}|null}
     */
    this.overlay = null;
    /**
     * Echelle orders (Echelle orders…): each order's trace and aperture, numbered from the bottom.
     * @type {{orders: {center: Float64Array, lower: number, upper: number, points?: {d: number, c: number, used: boolean}[]}[]}|null}
     */
    this.echelle = null;
    /** How the values become colors: scale limits (computeLimits' modes), stretch, color map, inverted. */
    this.display = { scale: 'zscale', stretch: 'linear', colormap: 'gray', invert: false, boost: false, contrast: 1, brightness: 0 };
    /** Left-drag changes the contrast and brightness too (the right button always does). */
    this.mouseAdjust = false;
    /** Called with {contrast, brightness, done} while a drag changes them. */
    this.onAdjust = null;
    /** Called with the mouse event on every move over the frame (for the magnifier), and null when it leaves. */
    this.onPointer = null;
    /** The square of the region histogram: {d0, s0, n} in dispersion and spatial pixels, or null. */
    this.regionBox = null;
    /** The limits used for the frame shown: {min, max}. */
    this.limits = null;
    /**
     * Marking defects for the pixel mask (as Mira MX): while true, a left click or drag on the frame goes to
     * onMark(a, b, clear) instead of onClick, with a and b the two corners {disp, spat} (whole pixels) and clear
     * true when Shift is held. The box being dragged is outlined.
     */
    this.marking = false;
    this.onMark = null;
    /** Draw the picture with the graphics card (WebGL2, gl-frame.js) where it can; false: on the processor. */
    this.useGPU = true;
    /** How the picture shown was drawn: 'gpu' or 'cpu'. */
    this.drawnBy = null;
    this._gl = undefined;
    this._markDrag = null;
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener('mousemove', (e) => {
      // While a drag adjusts the contrast and brightness, the pixel tools hold still (as in Mira MX: with Mouse
      // adjust on they follow the mouse until the button is pressed)
      if (this._drag) { this.onPointer?.(null); return; }
      this._hover(e);
      this.onPointer?.(this.frame ? e : null);
    });
    canvas.addEventListener('mouseleave', () => { this.onHover?.(null); this.onPointer?.(null); });
    canvas.addEventListener('click', (e) => {
      if (this._dragged) { this._dragged = false; return; } // the end of a contrast drag, not a click
      if (this.marking) return; // marking takes its clicks in mousedown and mouseup
      const p = this._at(e);
      if (p) this.onClick?.(p);
    });
    // Contrast and brightness by mouse (as Mira MX): up and down for the contrast, left and right for the brightness
    canvas.addEventListener('contextmenu', (e) => { if (this.frame) e.preventDefault(); });
    canvas.addEventListener('mousedown', (e) => {
      if (this.frame && this.marking && e.button === 0) { this._startMark(e); return; }
      if (!this.frame || !(e.button === 2 || (e.button === 0 && this.mouseAdjust))) return;
      e.preventDefault();
      this._drag = { x: e.clientX, y: e.clientY, c0: this.display.contrast, b0: this.display.brightness, moved: false };
      const move = (ev) => {
        const d = this._drag;
        if (!d) return;
        const dx = ev.clientX - d.x, dy = ev.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 3) return;
        d.moved = true;
        this.onAdjust?.(adjustByDrag(d.c0, d.b0, dx, dy, this.canvas.clientWidth || 1, this.canvas.clientHeight || 1));
      };
      const up = (ev) => {
        window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
        const d = this._drag;
        this._drag = null;
        if (!d?.moved) return;
        this._dragged = ev.button === 0; // a left-button drag is followed by a click
        setTimeout(() => { this._dragged = false; }, 0);
        this.onAdjust?.({ ...adjustByDrag(d.c0, d.b0, ev.clientX - d.x, ev.clientY - d.y, this.canvas.clientWidth || 1, this.canvas.clientHeight || 1), done: true });
      };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
    });
  }

  /** @param {import('./spectrum.js').Frame2D|null} frame */
  setFrame(frame) {
    this.frame = frame;
    this.image = frame ? this._render(frame) : null;
    this.cols = null;
    this.draw();
    this.onFrame?.(true);
  }

  /** Change how the frame is shown (any of scale, stretch, colormap, invert, boost, contrast, brightness) and draw it again. */
  setDisplay(o) {
    const changed = Object.keys(o).some((k) => this.display[k] !== o[k]);
    Object.assign(this.display, o);
    if (this.frame && (changed || !this.image)) { this.image = this._render(this.frame); this.draw(); }
  }

  /** Draw with the graphics card (true) or the processor (false), and draw the frame again. */
  setGPU(on) {
    if (this.useGPU === !!on) return;
    this.useGPU = !!on;
    if (this.frame) { this.image = this._render(this.frame); this.draw(); }
  }

  /** Outline the square of the region histogram ({d0, s0, n}, the lowest pixels), or null. */
  setRegionBox(box) {
    this.regionBox = box;
    this.draw();
  }

  /** Screen pixels per frame pixel, across (dispersion) and up (spatial), as the frame is drawn. */
  get pixelScale() {
    const a = this.area;
    const { from, to } = this.cols ?? { from: 0, to: this.nDisp };
    return { sx: a.w / (to - from || 1), sy: a.h / (this.nSpat || 1) };
  }

  /** Where frame pixel (d, s) (its center) is drawn, in canvas CSS pixels. */
  screenOf(d, s) {
    const a = this.area;
    const { from, to } = this.cols ?? { from: 0, to: this.nDisp };
    return { x: a.x + ((d + 0.5 - from) / (to - from)) * a.w, y: a.y + a.h - ((s + 0.5) / this.nSpat) * a.h };
  }

  /**
   * Show the columns whose wavelengths lie between x0 and x1, so the frame
   * stays lined up with the zoomed plot.
   */
  setWaveRange(x0, x1) {
    if (!this.frame) return;
    const w = this.waveValues ?? this.frame.wave.values;
    this.cols = { from: fractionalIndex(w, x0) + 0.5, to: fractionalIndex(w, x1) + 0.5 };
    this.draw();
    this.onFrame?.(false);
  }

  setAperture(ap) {
    this.aperture = ap;
    this.draw();
  }

  setOverlay(ov) {
    this.overlay = ov;
    this.draw();
  }

  /** Show echelle orders on the frame (null: none). */
  setEchelle(ech) {
    this.echelle = ech;
    this.draw();
  }

  /** Points marked on the frame: arc lines followed along the slit ({d, s, used}), or null. */
  setArcPoints(points) {
    this.arcPoints = points;
    this.draw();
  }

  /** Fractional (disp, spat) under a mouse event, or null outside the image. */
  _at(e) {
    if (!this.frame) return null;
    const r = this.canvas.getBoundingClientRect();
    const a = this.area;
    const fx = (e.clientX - r.left - a.x) / a.w, fy = (e.clientY - r.top - a.y) / a.h;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    const { from, to } = this.cols ?? { from: 0, to: this.nDisp };
    return { disp: from + fx * (to - from) - 0.5, spat: (1 - fy) * this.nSpat - 0.5 };
  }

  /** A pixel mask mark: from the pixel pressed to the pixel released, the box outlined while it is dragged. */
  _startMark(e) {
    const p = this._at(e);
    if (!p) return;
    e.preventDefault();
    const px = (q) => ({ disp: Math.min(this.nDisp - 1, Math.max(0, Math.round(q.disp))), spat: Math.min(this.nSpat - 1, Math.max(0, Math.round(q.spat))) });
    const a = px(p);
    this._markDrag = { a, b: a, clear: e.shiftKey };
    this.draw();
    const move = (ev) => {
      const q = this._at(ev);
      if (!q || !this._markDrag) return;
      this._markDrag.b = px(q);
      this.draw();
    };
    const up = (ev) => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      const d = this._markDrag;
      this._markDrag = null;
      if (!d) return;
      const q = this._at(ev);
      if (q) d.b = px(q);
      this.draw();
      this.onMark?.(d.a, d.b, d.clear);
    };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  }

  get nDisp() { return this.frame ? (this.frame.dispAxis === 1 ? this.frame.width : this.frame.height) : 0; }
  get nSpat() { return this.frame ? (this.frame.dispAxis === 1 ? this.frame.height : this.frame.width) : 0; }

  _render(frame) {
    const { data, width, dispAxis } = frame;
    // The statistics are kept for the frame, so a change of display doesn't sample it again
    if (this._statsFor !== data) { this._stats = computeStats(data); this._statsFor = data; }
    const { min, max } = computeLimits(this._stats, this.display.scale);
    this.limits = { min, max };
    const dsp = this.display;
    const lut = getDisplayLUT(dsp.colormap, dsp.invert, dsp.contrast ?? 1, dsp.brightness ?? 0);
    let table;
    if (dsp.boost) {
      const key = `${min}:${max}`;
      if (this._eqFor !== data || this._eqKey !== key) { this._eq = equalizeTable(data, min, max); this._eqFor = data; this._eqKey = key; }
      table = this._eq;
    } else table = getStretchTable(dsp.stretch);
    if (this.useGPU) {
      if (this._gl === undefined) this._gl = GLFrame.create();
      const c = this._gl?.render(frame, min, max, table, lut);
      if (c) { this.drawnBy = 'gpu'; return c; }
    }
    this.drawnBy = 'cpu';
    const top = STRETCH_TABLE_SIZE - 1;
    const nD = this.nDisp, nS = this.nSpat;
    const off = document.createElement('canvas');
    off.width = nD; off.height = nS;
    const octx = off.getContext('2d');
    const img = octx.createImageData(nD, nS);
    const scale = max > min ? top / (max - min) : 0;
    for (let s = 0; s < nS; s++) {
      const outRow = (nS - 1 - s) * nD; // spatial pixel 0 at the bottom, as FITS displays it
      for (let d = 0; d < nD; d++) {
        const v = dispAxis === 1 ? data[s * width + d] : data[d * width + s];
        const o = (outRow + d) * 4;
        if (!Number.isFinite(v)) { img.data[o + 3] = 0; continue; }
        const k = table[Math.max(0, Math.min(top, Math.round((v - min) * scale)))] * 3;
        img.data[o] = lut[k]; img.data[o + 1] = lut[k + 1]; img.data[o + 2] = lut[k + 2]; img.data[o + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    return off;
  }

  get area() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    return { x: this.margin.left, y: 6, w: Math.max(10, w - this.margin.left - this.margin.right), h: Math.max(10, h - 12) };
  }

  _hover(e) {
    if (!this.frame) return;
    const r = this.canvas.getBoundingClientRect();
    const a = this.area;
    const fx = (e.clientX - r.left - a.x) / a.w, fy = (e.clientY - r.top - a.y) / a.h;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) { this.onHover?.(null); return; }
    const { from, to } = this.cols ?? { from: 0, to: this.nDisp };
    const disp = Math.floor(from + fx * (to - from));
    if (disp < 0 || disp >= this.nDisp) { this.onHover?.(null); return; }
    const spat = Math.min(this.nSpat - 1, Math.floor((1 - fy) * this.nSpat));
    const { data, width, dispAxis } = this.frame;
    const value = dispAxis === 1 ? data[spat * width + disp] : data[disp * width + spat];
    this.onHover?.({ disp, spat, value });
  }

  draw() {
    const { canvas, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!this.image) return;
    const a = this.area;
    const shown = this.cols ? this.cols.to - this.cols.from : this.nDisp;
    ctx.imageSmoothingEnabled = shown > a.w; // smooth when shrinking, crisp when enlarging
    // Columns from..to (edges, fractional) fill the width; draw the part that exists
    const { from, to } = this.cols ?? { from: 0, to: this.nDisp };
    const s0 = Math.max(0, from), s1 = Math.min(this.nDisp, to);
    if (s1 > s0 && to > from) {
      const px = (c) => a.x + ((c - from) / (to - from)) * a.w;
      ctx.drawImage(this.image, s0, 0, s1 - s0, this.nSpat, px(s0), a.y, px(s1) - px(s0), a.h);
    }

    if (this.echelle) this._drawEchelle(a, from, to);
    if (this.overlay) this._drawOverlay(a, from, to);
    else if (this.aperture) {
      const rowY = (s) => a.y + a.h - (s / this.nSpat) * a.h;
      const y0 = rowY(this.aperture.hi + 1), y1 = rowY(this.aperture.lo);
      ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--aperture').trim() || '#5fe08a';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, Math.round(y0) + 0.5); ctx.lineTo(a.x + a.w, Math.round(y0) + 0.5);
      ctx.moveTo(a.x, Math.round(y1) + 0.5); ctx.lineTo(a.x + a.w, Math.round(y1) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (this.arcPoints?.length) this._drawArcPoints(a, from, to);
    if (this.badPixels?.length) this._drawBadPixels(a, from, to);
    if (this.cosmicMarks?.length) this._drawCosmicMarks(a, from, to);
    if (this.regionBox) this._drawRegionBox(a, from, to);
    if (this._markDrag) this._drawMarkBox(a, from, to);
  }

  /** Circle the cosmic rays removed: [{d, s, r}] in dispersion and spatial pixels; null for none. */
  setCosmicMarks(marks) {
    this.cosmicMarks = marks;
    this.draw();
  }

  /** The bad pixels of the pixel mask, [{d, s}] in frame pixels, or null. */
  setBadPixels(marks) {
    this.badPixels = marks;
    this.draw();
  }
}

/** The box being dragged while marking defects: red to mark, green to clear (as Mira MX). */
FrameView.prototype._drawMarkBox = function (a, from, to) {
  const { ctx } = this;
  const d = this._markDrag, nS = this.nSpat;
  const sx = a.w / (to - from), sy = a.h / nS;
  const d0 = Math.min(d.a.disp, d.b.disp), d1 = Math.max(d.a.disp, d.b.disp) + 1;
  const s0 = Math.min(d.a.spat, d.b.spat), s1 = Math.max(d.a.spat, d.b.spat) + 1;
  const x0 = a.x + (d0 - from) * sx, x1 = a.x + (d1 - from) * sx;
  const y0 = a.y + a.h - s1 * sy, y1 = a.y + a.h - s0 * sy;
  ctx.save();
  ctx.beginPath(); ctx.rect(a.x, a.y, a.w, a.h); ctx.clip();
  ctx.setLineDash([4, 3]);
  for (const [w, c] of [[3, 'rgba(0,0,0,0.6)'], [1.5, d.clear ? '#7fd49a' : '#ff6b6b']]) {
    ctx.lineWidth = w; ctx.strokeStyle = c;
    ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.max(1, Math.round(x1 - x0)), Math.max(1, Math.round(y1 - y0)));
  }
  ctx.restore();
};

/** The square of the region histogram, outlined. */
FrameView.prototype._drawRegionBox = function (a, from, to) {
  const { ctx } = this;
  const b = this.regionBox, nS = this.nSpat;
  const sx = a.w / (to - from), sy = a.h / nS;
  const x0 = a.x + (b.d0 - from) * sx, x1 = a.x + (b.d0 + b.n - from) * sx;
  const y1 = a.y + a.h - b.s0 * sy, y0 = a.y + a.h - (b.s0 + b.n) * sy;
  ctx.save();
  ctx.beginPath(); ctx.rect(a.x, a.y, a.w, a.h); ctx.clip();
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--plot-cursor').trim() || '#7fb4ff';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.max(1, Math.round(x1 - x0)), Math.max(1, Math.round(y1 - y0)));
  ctx.restore();
};

/** The bad pixels of the pixel mask: each pixel filled in red (at least 2 screen pixels, so single ones show when zoomed out). */
FrameView.prototype._drawBadPixels = function (a, from, to) {
  const { ctx } = this;
  const nS = this.nSpat;
  const sx = a.w / (to - from), sy = a.h / nS;
  const pw = Math.max(2, sx), ph = Math.max(2, sy);
  ctx.save();
  ctx.beginPath(); ctx.rect(a.x, a.y, a.w, a.h); ctx.clip();
  ctx.fillStyle = 'rgba(255, 60, 60, 0.75)';
  for (const m of this.badPixels) {
    if (m.d < from - 1 || m.d > to) continue;
    const x = a.x + (m.d - from) * sx, y = a.y + a.h - (m.s + 1) * sy;
    ctx.fillRect(x + (sx - pw) / 2, y + (sy - ph) / 2, pw, ph);
  }
  ctx.restore();
};

/** The cosmic rays removed from the frame: a circle around each group of pixels replaced. */
FrameView.prototype._drawCosmicMarks = function (a, from, to) {
  const { ctx } = this;
  const nS = this.nSpat;
  const sx = a.w / (to - from), sy = a.h / nS;
  const X = (d) => a.x + (d + 0.5 - from) * sx;
  const Y = (s) => a.y + a.h - (s + 0.5) * sy;
  ctx.save();
  ctx.beginPath(); ctx.rect(a.x, a.y, a.w, a.h); ctx.clip();
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--error').trim() || '#ff7a7a';
  ctx.lineWidth = 1;
  for (const m of this.cosmicMarks) {
    const x = X(m.d), y = Y(m.s);
    if (x < a.x - 10 || x > a.x + a.w + 10) continue;
    const r = Math.max(4, (m.r + 1.5) * Math.max(sx, sy));
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.stroke();
  }
  ctx.restore();
};

/** The arc lines followed along the slit: a small mark at each point (red if left out of the fit). */
FrameView.prototype._drawArcPoints = function (a, from, to) {
  const { ctx } = this;
  const nS = this.nSpat;
  const X = (d) => a.x + ((d + 0.5 - from) / (to - from)) * a.w;
  const Y = (s) => a.y + a.h - ((s + 0.5) / nS) * a.h;
  const css = (n, f) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f;
  const good = css('--arc-point', '#ffbe50'), bad = css('--error', '#ff7a7a');
  ctx.save();
  ctx.beginPath(); ctx.rect(a.x, a.y, a.w, a.h); ctx.clip();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  for (const p of this.arcPoints) {
    const x = X(p.d), y = Y(p.s);
    if (x < a.x - 4 || x > a.x + a.w + 4) continue;
    ctx.fillStyle = p.used === false ? bad : good;
    ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
};

FrameView.prototype._drawOverlay = function (a, from, to) {
  const { ctx } = this;
  const ov = this.overlay;
  const nS = this.nSpat;
  const X = (d) => a.x + ((d + 0.5 - from) / (to - from)) * a.w;
  const Y = (s) => a.y + a.h - ((s + 0.5) / nS) * a.h;
  const css = (n, f) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f;
  const d0 = Math.max(0, Math.floor(from - 1)), d1 = Math.min(this.nDisp - 1, Math.ceil(to + 1));
  const step = Math.max(1, Math.floor((d1 - d0) / 400));
  const path = (off) => {
    ctx.beginPath();
    for (let d = d0; d <= d1; d += step) ctx.lineTo(X(d), Y(ov.center[d] + off));
    ctx.lineTo(X(d1), Y(ov.center[d1] + off));
  };
  ctx.save();
  ctx.beginPath(); ctx.rect(a.x, a.y, a.w, a.h); ctx.clip();
  // Sky bands
  if (ov.skyOuter > ov.skyInner) {
    ctx.fillStyle = css('--sky-band', 'rgba(127,180,255,0.18)');
    for (const sign of [-1, 1]) {
      ctx.beginPath();
      for (let d = d0; d <= d1; d += step) ctx.lineTo(X(d), Y(ov.center[d] + sign * ov.skyInner));
      for (let d = d1; d >= d0; d -= step) ctx.lineTo(X(d), Y(ov.center[d] + sign * ov.skyOuter));
      ctx.fill();
    }
  }
  const green = css('--aperture', '#5fe08a');
  ctx.strokeStyle = green;
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 4]);
  path(-ov.lower); ctx.stroke();
  path(ov.upper); ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 0.6;
  path(0); ctx.stroke();
  ctx.globalAlpha = 1;
  // Measured trace points
  for (const p of ov.points ?? []) {
    const x = X(p.d), y = Y(p.c);
    ctx.strokeStyle = p.used ? green : css('--error', '#ff7a7a');
    ctx.beginPath(); ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y); ctx.moveTo(x, y - 3); ctx.lineTo(x, y + 3); ctx.stroke();
  }
  ctx.restore();
};

FrameView.prototype._drawEchelle = function (a, from, to) {
  const { ctx } = this;
  const nS = this.nSpat;
  const X = (d) => a.x + ((d + 0.5 - from) / (to - from)) * a.w;
  const Y = (s) => a.y + a.h - ((s + 0.5) / nS) * a.h;
  const css = (n, f) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f;
  const d0 = Math.max(0, Math.floor(from - 1)), d1 = Math.min(this.nDisp - 1, Math.ceil(to + 1));
  const step = Math.max(1, Math.floor((d1 - d0) / 300));
  const color = css('--echelle', '#ffb347'), bad = css('--error', '#ff7a7a');
  const path = (c, off) => {
    ctx.beginPath();
    for (let d = d0; d <= d1; d += step) ctx.lineTo(X(d), Y(c[d] + off));
    ctx.lineTo(X(d1), Y(c[d1] + off));
  };
  ctx.save();
  ctx.beginPath(); ctx.rect(a.x, a.y, a.w, a.h); ctx.clip();
  ctx.lineWidth = 1;
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  this.echelle.orders.forEach((o, i) => {
    // Aperture edges solid and faint, the trace fainter still: many orders close together stay readable
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.7;
    path(o.center, -o.lower); ctx.stroke();
    path(o.center, o.upper); ctx.stroke();
    ctx.globalAlpha = 0.35;
    path(o.center, 0); ctx.stroke();
    ctx.globalAlpha = 1;
    if (this.echelle.points !== false) {
      for (const p of o.points ?? []) {
        if (p.d < from - 1 || p.d > to + 1) continue;
        const x = X(p.d), y = Y(p.c);
        ctx.strokeStyle = p.used ? color : bad;
        ctx.beginPath(); ctx.moveTo(x - 2.5, y); ctx.lineTo(x + 2.5, y); ctx.moveTo(x, y - 2.5); ctx.lineTo(x, y + 2.5); ctx.stroke();
      }
    }
    // The order's number at the left of the view
    const dl = Math.max(d0, Math.min(d1, Math.round(from + 2)));
    const label = String(o.label ?? i + 1);
    const tx = X(dl) + 3, ty = Y(o.center[dl]);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(tx - 2, ty - 7, ctx.measureText(label).width + 4, 14);
    ctx.fillStyle = color;
    ctx.fillText(label, tx, ty);
  });
  ctx.restore();
};

/** Fractional index at which x falls in the monotonic array w (extrapolated past the ends). */
export function fractionalIndex(w, x) {
  const n = w.length;
  if (n < 2) return 0;
  const asc = w[n - 1] >= w[0];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((w[mid] < x) === asc) lo = mid; else hi = mid;
  }
  return lo + (x - w[lo]) / (w[hi] - w[lo]);
}

/**
 * Contrast and brightness after a drag of (dx, dy) screen pixels on a view w × h, from c0 and b0 (as Mira MX):
 * a drag across the whole width moves the brightness by 2, up multiplies the contrast by e³ per height.
 */
export function adjustByDrag(c0, b0, dx, dy, w, h) {
  const contrast = Math.min(10, Math.max(0, Math.max(0.05, c0) * Math.exp((-3 * dy) / h)));
  const brightness = Math.min(1, Math.max(-1, b0 + (2 * dx) / w));
  return { contrast: Math.round(contrast * 100) / 100, brightness: Math.round(brightness * 100) / 100 };
}
