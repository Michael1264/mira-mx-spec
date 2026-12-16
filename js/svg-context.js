/**
 * Save SVG for the graph windows: a stand-in for a canvas's 2D drawing context that writes what is drawn as SVG
 * elements instead of pixels. A graph is drawn by its own code, unchanged, into this context, so the SVG has the
 * same lines, points and lettering as the PNG, but as shapes and text that stay sharp at any size and can be
 * edited in a drawing program (Inkscape, Illustrator, Affinity).
 *
 * It covers the drawing a graph does: paths (lines, rectangles, arcs, curves), fills and strokes with their width,
 * dashes, caps and joins, text with its font, alignment and baseline, save/restore, transforms, clipping, linear
 * and radial gradients, and pictures (drawImage, putImageData), which are kept as embedded PNGs. What a graph does
 * not use (shadows, compositing, filters) is left out.
 *
 * Written for Mira MX (and shared with Mira MX Spec) from the HTML canvas and SVG 1.1 specifications.
 */

import { parseColor } from './theme-colors.js';

const r3 = (v) => { const s = (Math.round(v * 1000) / 1000).toString(); return s === '-0' ? '0' : s; };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const TAU = 2 * Math.PI;

/** A canvas font shorthand ("italic 600 12px/1.2 system-ui, sans-serif") as SVG font attributes. */
export function svgFont(font) {
  const m = /^\s*(.*?)\s*(\d+(?:\.\d+)?)(px|pt)(?:\s*\/\s*\S+)?\s+(.+?)\s*$/.exec(String(font ?? ''));
  if (!m) return { family: 'sans-serif', size: 10, weight: '', style: '' };
  const size = m[3] === 'pt' ? +m[2] * 4 / 3 : +m[2];
  let weight = '', style = '';
  for (const t of m[1].split(/\s+/).filter(Boolean)) {
    if (/^(italic|oblique)$/i.test(t)) style = t.toLowerCase();
    else if (/^(bold|bolder|lighter|[1-9]00)$/i.test(t)) weight = t.toLowerCase();
  }
  return { family: m[4], size, weight, style };
}

class Gradient {
  constructor(kind, args) { this.kind = kind; this.args = args; this.stops = []; }
  addColorStop(offset, color) { this.stops.push([offset, color]); }
}

function defaultState() {
  return {
    m: [1, 0, 0, 1, 0, 0], fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
    miterLimit: 10, dash: [], dashOffset: 0, globalAlpha: 1, font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic',
    clip: null, smoothing: true, globalCompositeOperation: 'source-over',
  };
}

/**
 * The SVG drawing context. `canvas` is the canvas it stands in for (its width and height give the SVG's size);
 * options:
 *   measure(font, text, baseline) → {width, ascent} — the browser's measureText (ascent above the given baseline),
 *   color(c) → a CSS color string the context can read (the browser's own normalization of named and hsl colors),
 *   imageUrl(source, sx, sy, sw, sh) → a data: URL of a picture or a part of it,
 *   recolor([r, g, b]) → [r, g, b] — every color changed on the way out (White background).
 */
export class SvgContext {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.opts = opts;
    this._s = defaultState();
    this._stack = [];
    this._path = [];
    this._pen = null;      // the current point, in device units
    this._start = null;    // the subpath's first point
    this._els = [];
    this._defs = [];
    this._ids = 0;
  }

  // ------------------------------------------------------------ state
  get fillStyle() { return this._s.fillStyle; }
  set fillStyle(v) { if (v != null) this._s.fillStyle = v; }
  get strokeStyle() { return this._s.strokeStyle; }
  set strokeStyle(v) { if (v != null) this._s.strokeStyle = v; }
  get lineWidth() { return this._s.lineWidth; }
  set lineWidth(v) { if (Number.isFinite(+v) && +v > 0) this._s.lineWidth = +v; }
  get lineCap() { return this._s.lineCap; }
  set lineCap(v) { this._s.lineCap = v; }
  get lineJoin() { return this._s.lineJoin; }
  set lineJoin(v) { this._s.lineJoin = v; }
  get miterLimit() { return this._s.miterLimit; }
  set miterLimit(v) { this._s.miterLimit = +v; }
  get lineDashOffset() { return this._s.dashOffset; }
  set lineDashOffset(v) { this._s.dashOffset = +v || 0; }
  get globalAlpha() { return this._s.globalAlpha; }
  set globalAlpha(v) { if (Number.isFinite(+v)) this._s.globalAlpha = Math.max(0, Math.min(1, +v)); }
  get font() { return this._s.font; }
  set font(v) { this._s.font = v; }
  get textAlign() { return this._s.textAlign; }
  set textAlign(v) { this._s.textAlign = v; }
  get textBaseline() { return this._s.textBaseline; }
  set textBaseline(v) { this._s.textBaseline = v; }
  get imageSmoothingEnabled() { return this._s.smoothing; }
  set imageSmoothingEnabled(v) { this._s.smoothing = !!v; }
  get globalCompositeOperation() { return this._s.globalCompositeOperation; }
  set globalCompositeOperation(v) { this._s.globalCompositeOperation = v; }

  setLineDash(a) { this._s.dash = Array.isArray(a) && a.every((v) => Number.isFinite(v) && v >= 0) ? (a.length % 2 ? [...a, ...a] : [...a]) : this._s.dash; }
  getLineDash() { return [...this._s.dash]; }
  save() { this._stack.push({ ...this._s, m: [...this._s.m], dash: [...this._s.dash] }); }
  restore() { if (this._stack.length) this._s = this._stack.pop(); }
  reset() { this._s = defaultState(); this._stack = []; this.beginPath(); this._els = []; this._merge = null; }

  // ------------------------------------------------------------ transforms
  setTransform(a, b, c, d, e, f) {
    if (typeof a === 'object' && a) ({ a, b, c, d, e, f } = a);
    if (a === undefined) { this._s.m = [1, 0, 0, 1, 0, 0]; return; }
    this._s.m = [a, b, c, d, e, f].map(Number);
  }
  resetTransform() { this._s.m = [1, 0, 0, 1, 0, 0]; }
  getTransform() { const [a, b, c, d, e, f] = this._s.m; return { a, b, c, d, e, f, is2D: true }; }
  transform(a, b, c, d, e, f) {
    const [A, B, C, D, E, F] = this._s.m;
    this._s.m = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
  }
  translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
  scale(x, y) { this.transform(x, 0, 0, y, 0, 0); }
  rotate(t) { const c = Math.cos(t), s = Math.sin(t); this.transform(c, s, -s, c, 0, 0); }
  _pt(x, y) { const [a, b, c, d, e, f] = this._s.m; return [a * x + c * y + e, b * x + d * y + f]; }
  /** The transform's scale for line widths (the square root of its area factor). */
  _scale() { const [a, b, c, d] = this._s.m; return Math.sqrt(Math.abs(a * d - b * c)) || 1; }

  // ------------------------------------------------------------ paths (kept in device units)
  // _subs: subpaths begun; _area: their signed area (shoelace, plus circular segments for arcs), for merging fills
  beginPath() { this._path = []; this._pen = null; this._start = null; this._subs = 0; this._area = 0; this._curved = false; }
  _edge(p) { if (this._pen) this._area += this._pen[0] * p[1] - p[0] * this._pen[1]; }
  moveTo(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const p = this._pt(x, y);
    this._path.push(`M${r3(p[0])} ${r3(p[1])}`); this._pen = p; this._start = p; this._subs++;
  }
  lineTo(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!this._pen) { this.moveTo(x, y); return; }
    const p = this._pt(x, y);
    this._edge(p);
    this._path.push(`L${r3(p[0])} ${r3(p[1])}`); this._pen = p;
  }
  closePath() { if (this._pen) { this._path.push('Z'); if (this._start) this._edge(this._start); this._pen = this._start; } }
  quadraticCurveTo(cx, cy, x, y) {
    if (!this._pen) this.moveTo(cx, cy);
    const c = this._pt(cx, cy), p = this._pt(x, y);
    this._edge(c); this._edge(p); this._curved = true;
    this._path.push(`Q${r3(c[0])} ${r3(c[1])} ${r3(p[0])} ${r3(p[1])}`); this._pen = p;
  }
  bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
    if (!this._pen) this.moveTo(c1x, c1y);
    const a = this._pt(c1x, c1y), b = this._pt(c2x, c2y), p = this._pt(x, y);
    this._edge(p); this._curved = true;
    this._path.push(`C${r3(a[0])} ${r3(a[1])} ${r3(b[0])} ${r3(b[1])} ${r3(p[0])} ${r3(p[1])}`); this._pen = p;
  }
  rect(x, y, w, h) {
    this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath();
  }
  roundRect(x, y, w, h, radii = 0) {
    let r0 = Array.isArray(radii) ? radii[0] : radii;
    if (r0 && typeof r0 === 'object') r0 = r0.x;
    const r = Math.max(0, Math.min(Math.abs(w) / 2, Math.abs(h) / 2, +r0 || 0));
    if (!r) { this.rect(x, y, w, h); return; }
    this.moveTo(x + r, y); this.arcTo(x + w, y, x + w, y + h, r); this.arcTo(x + w, y + h, x, y + h, r);
    this.arcTo(x, y + h, x, y, r); this.arcTo(x, y, x + w, y, r); this.closePath();
  }
  arcTo(x1, y1, x2, y2, r) {
    // In user units, then drawn with arc(): the corner rounded between the two lines
    const inv = this._inverse();
    const p0 = this._pen ? inv(this._pen[0], this._pen[1]) : [x1, y1];
    if (!this._pen) this.moveTo(x1, y1);
    const v1 = [p0[0] - x1, p0[1] - y1], v2 = [x2 - x1, y2 - y1];
    const l1 = Math.hypot(...v1), l2 = Math.hypot(...v2);
    if (!r || !l1 || !l2) { this.lineTo(x1, y1); return; }
    const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2), ang = Math.acos(Math.max(-1, Math.min(1, cos)));
    if (ang < 1e-9 || Math.PI - ang < 1e-9) { this.lineTo(x1, y1); return; }
    const t = r / Math.tan(ang / 2);
    const u1 = [v1[0] / l1, v1[1] / l1], u2 = [v2[0] / l2, v2[1] / l2];
    const s = [x1 + u1[0] * t, y1 + u1[1] * t], e = [x1 + u2[0] * t, y1 + u2[1] * t];
    const bis = [u1[0] + u2[0], u1[1] + u2[1]], bl = Math.hypot(...bis), dc = r / Math.sin(ang / 2);
    const c = [x1 + bis[0] / bl * dc, y1 + bis[1] / bl * dc];
    const a0 = Math.atan2(s[1] - c[1], s[0] - c[0]), a1 = Math.atan2(e[1] - c[1], e[0] - c[0]);
    const cross = u1[0] * u2[1] - u1[1] * u2[0];
    this.arc(c[0], c[1], r, a0, a1, cross > 0);
  }
  _inverse() {
    const [a, b, c, d, e, f] = this._s.m, det = a * d - b * c || 1;
    return (x, y) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det];
  }
  arc(x, y, r, a0, a1, ccw = false) {
    if (![x, y, r, a0, a1].every(Number.isFinite) || r < 0) return;
    let sweep = ccw ? a0 - a1 : a1 - a0;           // the angle swept, ≥ 0, in the direction drawn
    if (sweep >= TAU - 1e-12) sweep = TAU;
    else { sweep %= TAU; if (sweep < 0) sweep += TAU; }
    const dir = ccw ? -1 : 1;
    const at = (t) => this._pt(x + r * Math.cos(t), y + r * Math.sin(t));
    const s = at(a0);
    if (this._pen) { this._edge(s); this._path.push(`L${r3(s[0])} ${r3(s[1])}`); } else { this._path.push(`M${r3(s[0])} ${r3(s[1])}`); this._start = s; this._subs++; }
    this._pen = s;
    if (sweep === 0 || r === 0) return;
    const [a, b, c, d] = this._s.m;
    const similar = Math.abs(Math.abs(a) - Math.abs(d)) < 1e-9 * (Math.abs(a) + Math.abs(d) + 1) && Math.abs(b + Math.sign(a * d) * c) < 1e-9 * (Math.abs(b) + Math.abs(c) + 1);
    if (similar) {
      // A circle stays a circle: SVG arcs (a full circle as two halves)
      // A circle stays a circle: SVG arcs (a full circle as two halves), written relative to the pen (shorter);
      // the area gains each arc's chord and the segment between chord and arc, signed by the direction on the page
      const R = r * this._scale(), det = a * d - b * c;
      const flag = (dir > 0) === (det > 0) ? 1 : 0;
      const parts = sweep > Math.PI ? 2 : 1, th = sweep / parts;
      for (let k = 1; k <= parts; k++) {
        const p = at(a0 + dir * sweep * k / parts);
        this._edge(p);
        this._area += (flag ? 1 : -1) * R * R * (th - Math.sin(th));
        const n = (v) => { const t = String(r3(v)); return t.startsWith('-') ? t : ` ${t}`; }; // no space before a minus
        this._path.push(`a${r3(R)} ${r3(R)} 0 0 ${flag}${n(p[0] - this._pen[0])}${n(p[1] - this._pen[1])}`);
        this._pen = p;
      }
      return;
    }
    // Stretched by the transform: as short lines
    const n = Math.max(8, Math.ceil(sweep * r * this._scale() / 2));
    for (let k = 1; k <= n; k++) { const p = at(a0 + dir * sweep * k / n); this._edge(p); this._path.push(`L${r3(p[0])} ${r3(p[1])}`); this._pen = p; }
  }
  ellipse(x, y, rx, ry, rot, a0, a1, ccw = false) {
    if (![x, y, rx, ry, rot, a0, a1].every(Number.isFinite) || rx < 0 || ry < 0) return;
    this.save();
    this.translate(x, y); this.rotate(rot); this.scale(rx || 1e-9, ry || 1e-9);
    this.arc(0, 0, 1, a0, a1, ccw);
    this.restore();
  }

  // ------------------------------------------------------------ paint
  _paint(style, kind) {
    if (style instanceof Gradient) return { paint: `url(#${this._gradient(style)})`, alpha: this._s.globalAlpha };
    if (style == null || typeof style !== 'string') return { paint: '#808080', alpha: this._s.globalAlpha };
    const css = this.opts.color ? this.opts.color(style) : style;
    const p = parseColor(css);
    if (!p) return /^(transparent|none)$/i.test(style.trim()) ? null : { paint: esc(style), alpha: this._s.globalAlpha };
    const alpha = p[3] * this._s.globalAlpha;
    if (alpha <= 0) return null;
    return { paint: this._hex(p), alpha, kind };
  }
  _hex(p) {
    const [r, g, b] = this.opts.recolor ? this.opts.recolor(p.slice(0, 3).map((v) => Math.round(v))) : p;
    return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  _gradient(g) {
    const id = `g${++this._ids}`;
    const stops = g.stops.map(([o, c]) => {
      const p = parseColor(this.opts.color ? this.opts.color(c) : c) ?? [128, 128, 128, 1];
      return `<stop offset="${r3(o)}" stop-color="${this._hex(p)}"${p[3] < 1 ? ` stop-opacity="${r3(p[3])}"` : ''}/>`;
    }).join('');
    const [a, b, c, d, e, f] = this._s.m, tf = `gradientUnits="userSpaceOnUse" gradientTransform="matrix(${[a, b, c, d, e, f].map(r3).join(' ')})"`;
    if (g.kind === 'linear') {
      const [x1, y1, x2, y2] = g.args;
      this._defs.push(`<linearGradient id="${id}" x1="${r3(x1)}" y1="${r3(y1)}" x2="${r3(x2)}" y2="${r3(y2)}" ${tf}>${stops}</linearGradient>`);
    } else {
      const [fx, fy, , cx, cy, r] = g.args;
      this._defs.push(`<radialGradient id="${id}" cx="${r3(cx)}" cy="${r3(cy)}" r="${r3(r)}" fx="${r3(fx)}" fy="${r3(fy)}" ${tf}>${stops}</radialGradient>`);
    }
    return id;
  }
  createLinearGradient(x0, y0, x1, y1) { return new Gradient('linear', [x0, y0, x1, y1]); }
  createRadialGradient(x0, y0, r0, x1, y1, r1) { return new Gradient('radial', [x0, y0, r0, x1, y1, r1]); }
  createConicGradient() { return new Gradient('linear', [0, 0, 1, 0]); }
  createPattern() { return null; }

  _clipAttr() { return this._s.clip ? ` clip-path="url(#${this._s.clip})"` : ''; }
  _strokeAttrs(p) {
    const k = this._scale(), s = this._s;
    let a = ` fill="none" stroke="${p.paint}" stroke-width="${r3(s.lineWidth * k)}"`;
    if (p.alpha < 1) a += ` stroke-opacity="${r3(p.alpha)}"`;
    if (s.lineCap !== 'butt') a += ` stroke-linecap="${s.lineCap}"`;
    if (s.lineJoin !== 'miter') a += ` stroke-linejoin="${s.lineJoin}"`;
    else if (s.miterLimit !== 4) a += ` stroke-miterlimit="${r3(s.miterLimit)}"`;
    if (s.dash.length && s.dash.some((v) => v > 0)) {
      a += ` stroke-dasharray="${s.dash.map((v) => r3(v * k)).join(' ')}"`;
      if (s.dashOffset) a += ` stroke-dashoffset="${r3(s.dashOffset * k)}"`;
    }
    return a;
  }
  _pathData(path) {
    if (path && typeof path === 'object' && Array.isArray(path._svgPath)) return path._svgPath.join('');
    return this._path.join('');
  }
  /**
   * Add a path element, or, when it would look the same, add its outline to the element just before it: shapes of
   * one color and clip drawn one after another (the points of a plot, its error bars) then make one <path> with a
   * moveto for each shape, much smaller than one element each. Only opaque paint is merged (overlaps of
   * translucent shapes darken when they are separate elements); fills only when each is a single subpath winding
   * the same way as the others (so the nonzero rule fills their union, as separate fills would); strokes only
   * without dashes.
   */
  _emit(attrs, d, key) {
    const last = this._merge;
    if (key && last && last.key === key && last.index === this._els.length - 1) {
      last.d += d;
      this._els[last.index] = `<path d="${last.d}"${last.attrs}/>`;
      return;
    }
    this._els.push(`<path d="${d}"${attrs}/>`);
    this._merge = key ? { key, index: this._els.length - 1, d, attrs } : null;
  }
  fill(a, b) {
    const path = typeof a === 'object' ? a : null, rule = typeof a === 'string' ? a : b;
    const d = this._pathData(path), p = this._paint(this._s.fillStyle);
    if (!d || !p) return;
    const attrs = ` fill="${p.paint}"${p.alpha < 1 ? ` fill-opacity="${r3(p.alpha)}"` : ''}${rule === 'evenodd' ? ' fill-rule="evenodd"' : ''}${this._clipAttr()}`;
    const plain = !path && p.alpha >= 1 && rule !== 'evenodd' && this._subs === 1 && !this._curved && Math.abs(this._area) > 1e-9 && !p.paint.startsWith('url(');
    this._emit(attrs, d, plain ? `f${attrs}|${Math.sign(this._area)}` : null);
  }
  stroke(path) {
    const d = this._pathData(typeof path === 'object' ? path : null), p = this._paint(this._s.strokeStyle);
    if (!d || !p) return;
    const attrs = `${this._strokeAttrs(p)}${this._clipAttr()}`;
    const plain = p.alpha >= 1 && !/stroke-dasharray/.test(attrs) && !p.paint.startsWith('url(');
    this._emit(attrs, d, plain ? `s${attrs}` : null);
  }
  clip(a, b) {
    const path = typeof a === 'object' ? a : null, rule = typeof a === 'string' ? a : b;
    const d = this._pathData(path);
    if (!d) return;
    const id = `c${++this._ids}`, outer = this._s.clip;
    this._defs.push(`<clipPath id="${id}"${outer ? ` clip-path="url(#${outer})"` : ''}><path d="${d}"${rule === 'evenodd' ? ' clip-rule="evenodd"' : ''}/></clipPath>`);
    this._s.clip = id;
  }
  fillRect(x, y, w, h) {
    const keep = [this._path, this._pen, this._start];
    this.beginPath(); this.rect(x, y, w, h);
    // A rectangle over the whole canvas is its background: kept for White background's choice
    if (this._s.m[1] === 0 && this._s.m[2] === 0) {
      const [X0, Y0] = this._pt(x, y), [X1, Y1] = this._pt(x + w, y + h);
      const W = this.canvas?.width ?? 0, H = this.canvas?.height ?? 0;
      if (Math.min(X0, X1) <= 0.5 && Math.min(Y0, Y1) <= 0.5 && Math.max(X0, X1) >= W - 0.5 && Math.max(Y0, Y1) >= H - 0.5 && typeof this._s.fillStyle === 'string') {
        this.background ??= this._s.fillStyle;
        if (!this._s.clip && this._s.globalAlpha >= 1 && (parseColor(this.opts.color ? this.opts.color(this._s.fillStyle) : this._s.fillStyle)?.[3] ?? 0) >= 1) { this._els = []; this._merge = null; }
      }
    }
    this.fill();
    [this._path, this._pen, this._start] = keep;
  }
  strokeRect(x, y, w, h) {
    const keep = [this._path, this._pen, this._start];
    this.beginPath(); this.rect(x, y, w, h); this.stroke();
    [this._path, this._pen, this._start] = keep;
  }
  clearRect(x, y, w, h) {
    const [X0, Y0] = this._pt(x, y), [X1, Y1] = this._pt(x + w, y + h);
    const W = this.canvas?.width ?? 0, H = this.canvas?.height ?? 0;
    if (Math.min(X0, X1) <= 0.5 && Math.min(Y0, Y1) <= 0.5 && Math.max(X0, X1) >= W - 0.5 && Math.max(Y0, Y1) >= H - 0.5) { this._els = []; this._merge = null; this.background = undefined; }
  }

  // ------------------------------------------------------------ text
  measureText(text) {
    const m = this.opts.measure?.(this._s.font, String(text), 'alphabetic');
    if (m) return { width: m.width, actualBoundingBoxAscent: m.ascent, actualBoundingBoxDescent: m.descent ?? 0, actualBoundingBoxLeft: 0, actualBoundingBoxRight: m.width, fontBoundingBoxAscent: m.ascent, fontBoundingBoxDescent: m.descent ?? 0 };
    const f = svgFont(this._s.font);
    return { width: String(text).length * f.size * 0.55, actualBoundingBoxAscent: f.size * 0.72, actualBoundingBoxDescent: f.size * 0.2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: String(text).length * f.size * 0.55, fontBoundingBoxAscent: f.size * 0.8, fontBoundingBoxDescent: f.size * 0.2 };
  }
  /** How far down the alphabetic baseline lies from the baseline asked for (SVG viewers differ on dominant-baseline). */
  _baselineShift(font) {
    const b = this._s.textBaseline;
    if (b === 'alphabetic') return 0;
    if (this.opts.measure) {
      const A = this.opts.measure(font, 'Hg', 'alphabetic'), X = this.opts.measure(font, 'Hg', b);
      if (A && X && Number.isFinite(A.ascent) && Number.isFinite(X.ascent)) return A.ascent - X.ascent;
    }
    const s = svgFont(font).size;
    return { top: 0.8, hanging: 0.68, middle: 0.3, ideographic: -0.2, bottom: -0.2 }[b] * s || 0;
  }
  _text(text, x, y, maxWidth, stroke) {
    text = String(text ?? '');
    if (!text.trim() || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const p = this._paint(stroke ? this._s.strokeStyle : this._s.fillStyle);
    if (!p) return;
    const s = this._s, f = svgFont(s.font);
    const dir = this.canvas?.dir === 'rtl';
    const anchor = { left: 'start', right: 'end', center: 'middle', start: dir ? 'end' : 'start', end: dir ? 'start' : 'end' }[s.textAlign] ?? 'start';
    const dy = this._baselineShift(s.font);
    const [a, b, c, d, e, fy] = s.m;
    let attrs = ` x="${r3(x)}" y="${r3(y + dy)}"`;
    if (!(a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && fy === 0)) attrs += ` transform="matrix(${[a, b, c, d, e, fy].map(r3).join(' ')})"`;
    attrs += ` font-family="${esc(f.family)}" font-size="${r3(f.size)}"`;
    if (f.weight && f.weight !== 'normal' && f.weight !== '400') attrs += ` font-weight="${f.weight}"`;
    if (f.style) attrs += ` font-style="${f.style}"`;
    if (anchor !== 'start') attrs += ` text-anchor="${anchor}"`;
    if (Number.isFinite(maxWidth) && maxWidth > 0) {
      const w = this.measureText(text).width;
      if (w > maxWidth) attrs += ` textLength="${r3(maxWidth)}" lengthAdjust="spacingAndGlyphs"`;
    }
    if (stroke) {
      attrs += ` fill="none" stroke="${p.paint}" stroke-width="${r3(s.lineWidth)}"${p.alpha < 1 ? ` stroke-opacity="${r3(p.alpha)}"` : ''}`;
      if (s.lineJoin !== 'miter') attrs += ` stroke-linejoin="${s.lineJoin}"`;
    } else {
      attrs += ` fill="${p.paint}"${p.alpha < 1 ? ` fill-opacity="${r3(p.alpha)}"` : ''}`;
    }
    this._els.push(`<text${attrs}${this._clipAttr()} xml:space="preserve">${esc(text)}</text>`);
  }
  fillText(text, x, y, maxWidth) { this._text(text, x, y, maxWidth, false); }
  strokeText(text, x, y, maxWidth) { this._text(text, x, y, maxWidth, true); }

  // ------------------------------------------------------------ pictures
  drawImage(src, ...a) {
    let sx = 0, sy = 0, sw = src?.width ?? src?.naturalWidth ?? 0, sh = src?.height ?? src?.naturalHeight ?? 0, dx, dy, dw, dh;
    if (a.length === 2) [dx, dy] = a, dw = sw, dh = sh;
    else if (a.length === 4) [dx, dy, dw, dh] = a;
    else if (a.length >= 8) [sx, sy, sw, sh, dx, dy, dw, dh] = a;
    else return;
    if (!(sw > 0 && sh > 0) || !dw || !dh) return;
    const url = this.opts.imageUrl?.(src, sx, sy, sw, sh);
    if (!url) return;
    this._image(url, dx, dy, dw, dh, this._s.m);
  }
  putImageData(img, dx, dy) {
    if (!img?.width || !img?.height) return;
    const url = this.opts.imageUrl?.(img, 0, 0, img.width, img.height);
    if (url) this._image(url, dx, dy, img.width, img.height, [1, 0, 0, 1, 0, 0], true);
  }
  _image(url, x, y, w, h, m, raw = false) {
    const [a, b, c, d, e, f] = m;
    const tf = a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0 ? '' : ` transform="matrix(${[a, b, c, d, e, f].map(r3).join(' ')})"`;
    const op = !raw && this._s.globalAlpha < 1 ? ` opacity="${r3(this._s.globalAlpha)}"` : '';
    const px = this._s.smoothing ? '' : ' style="image-rendering:pixelated;image-rendering:optimizeSpeed"';
    this._els.push(`<image x="${r3(x)}" y="${r3(y)}" width="${r3(w)}" height="${r3(h)}" preserveAspectRatio="none"${tf}${op}${px}${raw ? '' : this._clipAttr()} href="${url}" xlink:href="${url}"/>`);
  }
  getImageData(x, y, w, h) {
    const W = Math.max(1, Math.round(w)), H = Math.max(1, Math.round(h));
    return typeof ImageData === 'function' ? new ImageData(W, H) : { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  }
  createImageData(w, h) {
    if (typeof w === 'object') ({ width: w, height: h } = w);
    return typeof ImageData === 'function' ? new ImageData(w, h) : { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }

  // ------------------------------------------------------------ the rest of the 2D context, which a graph does not need
  isPointInPath() { return false; }
  isPointInStroke() { return false; }
  drawFocusIfNeeded() {}
  scrollPathIntoView() {}
  getContextAttributes() { return { alpha: true }; }

  /** The elements drawn so far, in a group (for several canvases in one SVG). */
  body() { return this._els.join('\n'); }
  defs() { return this._defs.join('\n'); }
}

/**
 * One SVG document of one or more drawings stacked top to bottom: parts = [{ctx, width, height}], `background`
 * a CSS color painted behind them (null: none), `title` the document's <title>, `scale` the size it opens at
 * (CSS pixels per drawing unit: 1/devicePixelRatio for a graph drawn on the screen).
 */
export function svgDocument(parts, { background = null, title = '', scale = 1, gap = 0 } = {}) {
  const W = Math.max(1, ...parts.map((p) => p.width));
  const H = parts.reduce((h, p) => h + p.height, 0) + gap * Math.max(0, parts.length - 1);
  let y = 0;
  const groups = parts.map((p) => {
    const g = `<g${y ? ` transform="translate(0 ${r3(y)})"` : ''}>\n${p.ctx.body()}\n</g>`;
    y += p.height + gap;
    return g;
  });
  const defs = parts.map((p) => p.ctx.defs()).filter(Boolean).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="${r3(W * scale)}" height="${r3(H * scale)}" viewBox="0 0 ${r3(W)} ${r3(H)}">
${title ? `<title>${esc(title)}</title>\n` : ''}<desc>Made with Mira MX Spec</desc>
${defs ? `<defs>\n${defs}\n</defs>\n` : ''}${background ? `<rect width="${r3(W)}" height="${r3(H)}" fill="${background}"/>\n` : ''}${groups.join('\n')}
</svg>
`;
}
