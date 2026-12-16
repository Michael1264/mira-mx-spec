/**
 * The spectra of a plot drawn by the graphics card (WebGL2), as gl-frame.js does for the 2-D frame: each spectrum's
 * points go to the card once, and every redraw after that (a pan, a zoom, the cursor moving, dozens of panels
 * following one another) only tells the card where the view is, so it costs the processor almost nothing however
 * many points there are. The lines are drawn as smooth (antialiased) bands of the Plot style's width with round
 * joins; steps, the fill below the line, error bands and the faint unsmoothed curve are drawn too. Symbols, the axes,
 * text, marks and the continuum stay with the ordinary 2-D canvas, which draws them on top.
 *
 * One WebGL2 context serves every plot on the page (browsers allow only a few), drawing into a canvas of its own
 * that each plot copies into its plot area. Each kind of mark is drawn at full strength and copied at its
 * transparency, so a faint line is as even as on the 2-D canvas. Mira's own code, written to the WebGL2 /
 * OpenGL ES 3.0 specifications; no libraries.
 */

const LINE_VERT = `#version 300 es
precision highp float;
in vec2 a;            // per segment: its two ends (data, less the reference point)
in vec2 b;
in vec2 corner;       // per vertex: (0 at a / 1 at b, -1 / +1 across)
uniform vec4 xf;      // x: a.x * xf.x + xf.y, y: a.y * xf.z + xf.w, as fractions of the plot area
uniform vec2 size;    // the plot area in device pixels
uniform float reach;  // half the line width plus a pixel for the soft edge
out vec2 pa; out vec2 pb; out vec2 pp;
bool bad(vec2 v) { uvec2 u = floatBitsToUint(v) & 0x7f800000u; return u.x == 0x7f800000u || u.y == 0x7f800000u; }
void main() {
  if (bad(a) || bad(b)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // a blank point: no segment
  vec2 A = vec2(a.x * xf.x + xf.y, a.y * xf.z + xf.w) * size;
  vec2 B = vec2(b.x * xf.x + xf.y, b.y * xf.z + xf.w) * size;
  vec2 d = B - A;
  float L = length(d);
  vec2 t = L > 1e-6 ? d / L : vec2(1.0, 0.0);
  vec2 n = vec2(-t.y, t.x);
  vec2 P = mix(A, B, corner.x) + t * (corner.x * 2.0 - 1.0) * reach + n * corner.y * reach;
  pa = A; pb = B; pp = P;
  gl_Position = vec4(P / size * 2.0 - 1.0, 0.0, 1.0);
}`;

const LINE_FRAG = `#version 300 es
precision highp float;
in vec2 pa; in vec2 pb; in vec2 pp;
uniform float half_;  // half the line width, device pixels
uniform vec3 color;
out vec4 o;
void main() {
  vec2 d = pb - pa;
  float h = clamp(dot(pp - pa, d) / max(dot(d, d), 1e-12), 0.0, 1.0);
  float r = length(pp - pa - d * h);     // distance to the segment: round ends, so round joins
  float c = clamp(half_ + 0.5 - r, 0.0, 1.0);
  if (c <= 0.0) discard;
  o = vec4(color * c, c);
}`;

// A band between two curves (error band), or between a curve and the foot of the plot (fill below)
const BAND_VERT = `#version 300 es
precision highp float;
in vec3 a;            // per step: (x, low, high) of its two points
in vec3 b;
in vec2 corner;       // (0 at a / 1 at b, 0 low / 1 high)
uniform vec4 xf;
uniform int toBase;   // 1: the low edge is the foot of the plot (a and b are then (x, y))
bool bad(float v) { return (floatBitsToUint(v) & 0x7f800000u) == 0x7f800000u; }
void main() {
  if (bad(a.x) || bad(a.y) || bad(b.x) || bad(b.y) || (toBase == 0 && (bad(a.z) || bad(b.z)))) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float x = mix(a.x, b.x, corner.x) * xf.x + xf.y;
  float lo = toBase == 1 ? -1e9 : mix(a.y, b.y, corner.x);
  float hi = toBase == 1 ? mix(a.y, b.y, corner.x) : mix(a.z, b.z, corner.x);
  float y = corner.y > 0.5 ? hi * xf.z + xf.w : (toBase == 1 ? 0.0 : lo * xf.z + xf.w);
  gl_Position = vec4(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
}`;

const BAND_FRAG = `#version 300 es
precision highp float;
uniform vec3 color;
out vec4 o;
void main() { o = vec4(color, 1.0); }`;

/** Byte budget for the spectra kept on the card; the least recently drawn go first. */
const BUDGET = 256 * 1024 * 1024;

let shared; // undefined: not tried yet; null: no WebGL2 here

/** The page's one GLPlot, or null where the browser has no WebGL2 (or it failed or was lost). */
export function glPlot() {
  if (shared === undefined) shared = GLPlot.create();
  if (shared && shared.lost) shared = null;
  return shared;
}

/** A number for each array, to key what is kept on the card. */
const ids = new WeakMap();
let nextId = 1;
const idOf = (o) => { if (!o) return 0; let k = ids.get(o); if (!k) { k = nextId++; ids.set(o, k); } return k; };

/** Arrays up to this many values are fingerprinted in full at every draw; longer ones at this many evenly spaced values. */
const FULL_CHECK = 65536;

/**
 * A quick fingerprint of an array's values, so that a spectrum changed in place is sent to the card again: every
 * value of an array up to 65,536 long (well under a millisecond), and about 65,536 evenly spaced values of a longer
 * one, so that a redraw stays quick however long the spectrum is.
 */
export function fingerprint(arr) {
  let h = 0x811c9dc5 | 0;
  const n = arr.length, step = n <= FULL_CHECK ? 1 : Math.ceil(n / FULL_CHECK);
  const f = new Float64Array(1), u = new Int32Array(f.buffer);
  for (let i = 0; i < n; i += step) { f[0] = arr[i]; h = Math.imul(Math.imul(h ^ u[0], 16777619) ^ u[1], 16777619); }
  if (n) { f[0] = arr[n - 1]; h = Math.imul(h ^ u[0], 16777619); }
  return h ^ n;
}

const finite = Number.isFinite;

/** The first finite value of an array (0 if none): the reference the card's 32-bit numbers are kept relative to. */
function firstFinite(a) { for (let i = 0; i < a.length; i++) if (finite(a[i])) return a[i]; return 0; }

/**
 * The points of a line as (x, y) pairs less (xRef, yRef), blank (NaN) where a point is: joined in order, or as steps
 * (two corners a point, each step reaching halfway to its neighbors, the end steps as far out as in: as stepCorners).
 */
export function lineVertices(wave, flux, step, xRef, yRef) {
  const n = Math.min(wave.length, flux.length);
  const ok = (i) => i >= 0 && i < n && finite(wave[i]) && finite(flux[i]);
  if (!step) {
    const v = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) {
      if (ok(i)) { v[2 * i] = wave[i] - xRef; v[2 * i + 1] = flux[i] - yRef; } else { v[2 * i] = NaN; v[2 * i + 1] = NaN; }
    }
    return v;
  }
  const v = new Float32Array(4 * n);
  for (let i = 0; i < n; i++) {
    const o = 4 * i;
    if (!ok(i)) { v.fill(NaN, o, o + 4); continue; }
    const x = wave[i], p = ok(i - 1), q = ok(i + 1);
    const l = p ? (wave[i - 1] + x) / 2 : q ? x - (wave[i + 1] - x) / 2 : x;
    const r = q ? (x + wave[i + 1]) / 2 : p ? x + (x - wave[i - 1]) / 2 : x;
    const y = flux[i] - yRef;
    v[o] = l - xRef; v[o + 1] = y; v[o + 2] = r - xRef; v[o + 3] = y;
  }
  return v;
}

/** An error band's points as (x, flux − error, flux + error) less the references, blank where either is. */
export function bandVertices(wave, flux, err, xRef, yRef) {
  const n = Math.min(wave.length, flux.length, err.length);
  const v = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const f = flux[i], e = err[i], o = 3 * i;
    if (finite(wave[i]) && finite(f) && finite(e)) { v[o] = wave[i] - xRef; v[o + 1] = f - e - yRef; v[o + 2] = f + e - yRef; } else v.fill(NaN, o, o + 3);
  }
  return v;
}

const colorCache = new Map();
let colorCtx = null;
/** A CSS color as [r, g, b] (0..1) and its own alpha, or null if it can't be read. */
export function parseColor(c) {
  let v = colorCache.get(c);
  if (v !== undefined) return v;
  v = null;
  try {
    colorCtx ??= document.createElement('canvas').getContext('2d');
    colorCtx.fillStyle = '#000';
    colorCtx.fillStyle = c;
    const s = String(colorCtx.fillStyle);
    let m;
    if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s))) v = { rgb: [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255), alpha: 1 };
    else if ((m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(s))) v = { rgb: [m[1], m[2], m[3]].map((x) => Number(x) / 255), alpha: m[4] === undefined ? 1 : Number(m[4]) };
  } catch { v = null; }
  if (colorCache.size > 500) colorCache.clear();
  colorCache.set(c, v);
  return v;
}

export class GLPlot {
  static create() {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
      if (!gl) return null;
      return new GLPlot(canvas, gl);
    } catch { return null; }
  }

  constructor(canvas, gl) {
    this.canvas = canvas;
    this.gl = gl;
    this.lost = false;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = (vs, fs, uniforms) => {
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const vao = gl.createVertexArray();
      return { p, vao, u: Object.fromEntries(uniforms.map((n) => [n, gl.getUniformLocation(p, n)])), a: gl.getAttribLocation(p, 'a'), b: gl.getAttribLocation(p, 'b'), corner: gl.getAttribLocation(p, 'corner') };
    };
    this.line = program(LINE_VERT, LINE_FRAG, ['xf', 'size', 'reach', 'half_', 'color']);
    this.band = program(BAND_VERT, BAND_FRAG, ['xf', 'toBase', 'color']);
    // The four corners of each segment's (or step's) quad, drawn as a triangle strip
    const cornerBuf = (arr) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arr), gl.STATIC_DRAW); return b; };
    this.lineCorners = cornerBuf([0, -1, 0, 1, 1, -1, 1, 1]);
    this.bandCorners = cornerBuf([0, 0, 0, 1, 1, 0, 1, 1]);
    for (const [prog, buf] of [[this.line, this.lineCorners], [this.band, this.bandCorners]]) {
      gl.bindVertexArray(prog.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(prog.corner);
      gl.vertexAttribPointer(prog.corner, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(prog.a); gl.vertexAttribDivisor(prog.a, 1);
      gl.enableVertexAttribArray(prog.b); gl.vertexAttribDivisor(prog.b, 1);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    // One color a pass, at full strength: overlapping pieces (the round joins) keep the stronger coverage, not a sum
    gl.blendEquation(gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    /** What is on the card: key → {buf, bytes, hash, xRef, yRef, per}; in order of last use. */
    this.kept = new Map();
    this.bytes = 0;
    this.maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_VIEWPORT_DIMS)[0]);
  }

  /** The graphics card's name, where the browser tells it. */
  rendererName() {
    const { gl } = this;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  }

  /** The vertices for a spectrum (made and sent to the card once, again only when its values change). */
  _vertices(kind, wave, flux, err) {
    const key = `${kind}:${idOf(wave)}:${idOf(flux)}:${idOf(err)}`;
    const hash = (fingerprint(wave) * 31 + fingerprint(flux) * 7 + (err ? fingerprint(err) : 0)) | 0;
    let e = this.kept.get(key);
    if (e && e.hash === hash) { this.kept.delete(key); this.kept.set(key, e); return e; }
    const { gl } = this;
    if (e) { gl.deleteBuffer(e.buf); this.bytes -= e.bytes; this.kept.delete(key); }
    const xRef = firstFinite(wave), yRef = firstFinite(flux);
    const v = kind === 'err' ? bandVertices(wave, flux, err, xRef, yRef) : lineVertices(wave, flux, kind === 'step', xRef, yRef);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    e = { buf, bytes: v.byteLength, hash, xRef, yRef, per: kind === 'step' ? 2 : 1, dim: kind === 'err' ? 3 : 2 };
    this.kept.set(key, e);
    this.bytes += e.bytes;
    for (const [k, o] of this.kept) {
      if (this.bytes <= BUDGET || o === e) break;
      gl.deleteBuffer(o.buf); this.bytes -= o.bytes; this.kept.delete(k);
    }
    return e;
  }

  /**
   * Get ready to draw into a plot area: `area` in CSS pixels on the 2-D canvas, `dpr` device pixels each. False when
   * the card can't (the area too large, the context lost): the plot then draws the 2-D way.
   */
  begin(ctx, area, dpr, view) {
    if (this.lost || this.gl.isContextLost()) { this.lost = true; return false; }
    const x = Math.round(area.x * dpr), y = Math.round(area.y * dpr);
    const w = Math.round((area.x + area.w) * dpr) - x, h = Math.round((area.y + area.h) * dpr) - y;
    if (w < 1 || h < 1 || w > this.maxSize || h > this.maxSize) return false;
    // The drawing canvas only grows, so panels of different sizes don't keep reallocating it
    if (this.canvas.width < w || this.canvas.height < h) {
      this.canvas.width = Math.max(this.canvas.width, w);
      this.canvas.height = Math.max(this.canvas.height, h);
    }
    this.target = { ctx, x, y, w, h, view };
    return true;
  }

  /** The transform from a spectrum's relative values to fractions of the plot area (computed in 64 bits). */
  _xf(e, scale, offset) {
    const { x0, x1, y0, y1 } = this.target.view;
    const dx = x1 - x0, dy = y1 - y0;
    return [1 / dx, (e.xRef - x0) / dx, scale / dy, (e.yRef * scale + offset - y0) / dy];
  }

  _start() {
    const { gl } = this, t = this.target;
    gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Copy what was drawn into the 2-D canvas's plot area at the given transparency. */
  _copy(alpha) {
    const { ctx, x, y, w, h } = this.target;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.drawImage(this.canvas, 0, this.canvas.height - h, w, h, x, y, w, h);
    ctx.restore();
  }

  /** Point the program's a and b at consecutive vertices from vertex `first`, for `count` segments. */
  _bind(prog, e, first, count, dim = e.dim) {
    const { gl } = this, stride = dim * 4;
    gl.bindVertexArray(prog.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, e.buf);
    gl.vertexAttribPointer(prog.a, dim, gl.FLOAT, false, stride, first * stride);
    gl.vertexAttribPointer(prog.b, dim, gl.FLOAT, false, stride, (first + 1) * stride);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  /**
   * Draw a spectrum's line: points from..to (to excluded) of wave/flux after scale and offset, joined or as steps,
   * `width` CSS pixels wide in `color` at `alpha`, with the fill below it (at 30% of alpha) when asked. False if the
   * color can't be read (the plot then draws the 2-D way).
   */
  drawLine(wave, flux, { from = 0, to = flux.length, step = false, fill = false, scale = 1, offset = 0, color, alpha = 1, width = 1, dpr = 1 }) {
    const c = parseColor(color);
    if (!c) return false;
    if (to - from < 2 && !step) return true;
    const { gl } = this, t = this.target;
    const e = this._vertices(step ? 'step' : 'line', wave, flux, null);
    const first = from * e.per, count = (to - from) * e.per - 1;
    if (count < 1) return true;
    const xf = this._xf(e, scale, offset);
    if (fill) {
      this._start();
      gl.useProgram(this.band.p);
      gl.uniform4fv(this.band.u.xf, xf);
      gl.uniform1i(this.band.u.toBase, 1);
      gl.uniform3fv(this.band.u.color, c.rgb);
      this._bind(this.band, e, first, count);
      this._copy(alpha * c.alpha * 0.3);
    }
    this._start();
    const half = Math.max(0.5, (width * dpr) / 2);
    gl.useProgram(this.line.p);
    gl.uniform4fv(this.line.u.xf, xf);
    gl.uniform2f(this.line.u.size, t.w, t.h);
    gl.uniform1f(this.line.u.reach, half + 1);
    gl.uniform1f(this.line.u.half_, half);
    gl.uniform3fv(this.line.u.color, c.rgb);
    this._bind(this.line, e, first, count);
    this._copy(alpha * c.alpha);
    return true;
  }

  /** Draw an error band (flux ± error) for points from..to, in `color` at `alpha`. */
  drawBand(wave, flux, err, { from = 0, to = flux.length, scale = 1, offset = 0, color, alpha = 0.2 }) {
    const c = parseColor(color);
    if (!c) return false;
    if (to - from < 2) return true;
    const { gl } = this;
    const e = this._vertices('err', wave, flux, err);
    this._start();
    gl.useProgram(this.band.p);
    gl.uniform4fv(this.band.u.xf, this._xf(e, scale, offset));
    gl.uniform1i(this.band.u.toBase, 0);
    gl.uniform3fv(this.band.u.color, c.rgb);
    this._bind(this.band, e, from, to - from - 1);
    this._copy(alpha * c.alpha);
    return true;
  }
}
