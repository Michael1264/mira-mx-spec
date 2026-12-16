/**
 * The 2-D frame's picture drawn by the graphics card (WebGL2), as Mira MX draws its main view (gl-picture.js): the
 * frame's values go to the card once as a 32-bit floating-point texture, and a fragment shader does for every pixel
 * what FrameView._render does on the processor: scale between the limits, look up the stretch (or Boost) in the same
 * 4096-step table, then the color map (with contrast, brightness and Invert) in the same 256-entry table; blank (NaN)
 * pixels are transparent. So changing the limits, stretch, color map, contrast or brightness (a right-drag) redraws
 * at once even for a large frame, without going over its pixels again on the processor. The picture is drawn into a
 * canvas of its own, which FrameView copies onto the visible one under the overlays. Mira's own code, written to the
 * WebGL2 / OpenGL ES 3.0 specifications; no libraries.
 */

import { referenceLevel, relativeFloat32 } from './pixels.js';

const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D img;      // R32F: the frame as in the file (x = first axis, y = second)
uniform highp usampler2D stretch; // R8UI 64 x 64: the 4096-step table to color-map indices
uniform highp usampler2D lut;     // RGBA8UI 256 x 1: the color map
uniform float vmin;
uniform float scale;              // table steps per unit of value
uniform int top;                  // the table's last step
uniform int transposed;           // 1 when the dispersion runs along the file's second axis
out vec4 color;
void main() {
  ivec2 o = ivec2(gl_FragCoord.xy);            // x: dispersion pixel, y: spatial pixel (0 at the bottom)
  ivec2 p = transposed == 1 ? o.yx : o;
  float v = texelFetch(img, p, 0).r;
  uint b = floatBitsToUint(v);
  if ((b & 0x7f800000u) == 0x7f800000u) { color = vec4(0.0); return; } // NaN or infinite: blank
  int k = clamp(int(floor((v - vmin) * scale + 0.5)), 0, top);
  uint t = texelFetch(stretch, ivec2(k & 63, k >> 6), 0).r;
  uvec4 c = texelFetch(lut, ivec2(int(t), 0), 0);
  color = vec4(vec3(c.rgb) / 255.0, 1.0);
}`;

export class GLFrame {
  /** A GLFrame, or null where the browser has no WebGL2 (or it fails): FrameView then draws on the processor. */
  static create() {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true });
      if (!gl) return null;
      return new GLFrame(canvas, gl);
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
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog;
    this.u = Object.fromEntries(['img', 'stretch', 'lut', 'vmin', 'scale', 'top', 'transposed'].map((n) => [n, gl.getUniformLocation(prog, n)]));
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const tex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      return t;
    };
    this.tImg = tex(); this.tStretch = tex(); this.tLut = tex();
    this.dataFor = null; this.tableFor = null; this.lutFor = null;
  }

  /** Whether a frame of this size fits in one texture. */
  fits(width, height) { return !this.lost && width <= this.maxTexture && height <= this.maxTexture; }

  /**
   * Draw the frame: `data` (width × height, as in the file), the dispersion along the first axis (dispAxis 1) or the
   * second; values between min and max through `table` (Uint8Array, 4096 steps) and `lut` (256 × RGB). Returns the
   * canvas (dispersion across, spatial pixel 0 at the bottom), or null if the card could not draw it.
   */
  render({ data, width, height, dispAxis }, min, max, table, lut) {
    const { gl } = this;
    if (!this.fits(width, height) || gl.isContextLost()) return null;
    const nD = dispAxis === 1 ? width : height, nS = dispAxis === 1 ? height : width;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (this.dataFor !== data) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tImg);
      // 64-bit values (pixels.js, as Mira MX) go to the card less a level near their middle, so small differences on a
      // large level (32-bit integers near 10^9, say) survive the card's 32-bit floats
      this.offset = data instanceof Float64Array ? referenceLevel(data) : 0;
      const f32 = data instanceof Float32Array ? data : this.offset ? relativeFloat32(data, this.offset) : Float32Array.from(data);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, width, height, 0, gl.RED, gl.FLOAT, f32);
      this.dataFor = data;
    }
    if (this.tableFor !== table) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.tStretch);
      const t = new Uint8Array(4096);
      t.set(table.subarray ? table.subarray(0, 4096) : table.slice(0, 4096));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, 64, 64, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, t);
      this.tableFor = table;
    }
    if (this.lutFor !== lut) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.tLut);
      const c = new Uint8Array(256 * 4);
      for (let i = 0; i < 256; i++) { c[i * 4] = lut[i * 3]; c[i * 4 + 1] = lut[i * 3 + 1]; c[i * 4 + 2] = lut[i * 3 + 2]; c[i * 4 + 3] = 255; }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, 256, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, c);
      this.lutFor = lut;
    }
    if (this.canvas.width !== nD || this.canvas.height !== nS) { this.canvas.width = nD; this.canvas.height = nS; }
    gl.viewport(0, 0, nD, nS);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tImg);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.tStretch);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.tLut);
    gl.uniform1i(this.u.img, 0); gl.uniform1i(this.u.stretch, 1); gl.uniform1i(this.u.lut, 2);
    const top = table.length - 1;
    gl.uniform1f(this.u.vmin, min - (this.offset ?? 0));
    gl.uniform1f(this.u.scale, max > min ? top / (max - min) : 0);
    gl.uniform1i(this.u.top, top);
    gl.uniform1i(this.u.transposed, dispAxis === 1 ? 0 : 1);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (gl.getError() !== gl.NO_ERROR) return null;
    return this.canvas;
  }

  /** The graphics card's name, where the browser tells it. */
  rendererName() {
    const { gl } = this;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  }
}
