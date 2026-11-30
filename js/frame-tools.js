/**
 * The slit profile of a 2-D frame (FRAME DISPLAY): the values across the
 * slit at a column, as Mira MX's column plot shows them, with the extraction
 * aperture and sky bands marked. slitProfile has no DOM (unit-tested).
 */

/**
 * The mean of the columns disp − half … disp + half (dispersion pixels, 0-based, clipped to the frame) at each
 * spatial pixel. NaN pixels are left out of the mean.
 * @param {{data: ArrayLike<number>, width: number, height: number, dispAxis: 1|2}} frame
 * @returns {{values: Float64Array, from: number, to: number}}  from, to: the columns used
 */
export function slitProfile(frame, disp, half = 2) {
  const { data, width, height, dispAxis } = frame;
  const nD = dispAxis === 1 ? width : height, nS = dispAxis === 1 ? height : width;
  const from = Math.max(0, Math.round(disp) - half), to = Math.min(nD - 1, Math.round(disp) + half);
  const values = new Float64Array(nS);
  for (let s = 0; s < nS; s++) {
    let sum = 0, n = 0;
    for (let d = from; d <= to; d++) {
      const v = dispAxis === 1 ? data[s * width + d] : data[d * width + s];
      if (Number.isFinite(v)) { sum += v; n++; }
    }
    values[s] = n ? sum / n : NaN;
  }
  return { values, from, to };
}

/**
 * Draw a slit profile: value up, spatial pixel along (1 at the left, as the frame's bottom row).
 * @param {HTMLCanvasElement} canvas
 * @param {{values: Float64Array, from: number, to: number}|null} p
 * @param {{center?: number, lower?: number, upper?: number, skyInner?: number, skyOuter?: number}|null} marks
 *   spatial pixels (0-based center; offsets in pixels), as the extraction overlay gives them at this column
 */
export function drawSlitProfile(canvas, p, marks = null) {
  const dpr = window.devicePixelRatio || 1;
  const Wc = canvas.clientWidth, Hc = canvas.clientHeight;
  if (!Wc || !Hc) return;
  canvas.width = Math.round(Wc * dpr); canvas.height = Math.round(Hc * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const css = getComputedStyle(canvas), v = (n, f) => css.getPropertyValue(n).trim() || f;
  g.fillStyle = v('--plot-bg', '#0b0e14'); g.fillRect(0, 0, Wc, Hc);
  if (!p || !p.values.length) return;
  const L = 6, R = 6, T = 6, B = 16, pw = Wc - L - R, ph = Hc - T - B;
  let lo = Infinity, hi = -Infinity;
  for (const y of p.values) if (Number.isFinite(y)) { if (y < lo) lo = y; if (y > hi) hi = y; }
  if (!(hi > lo)) { hi = lo + 1; }
  const n = p.values.length;
  const X = (s) => L + ((s + 0.5) / n) * pw, Y = (y) => T + ph - ((y - lo) / (hi - lo)) * ph;
  // aperture and sky bands
  if (marks && Number.isFinite(marks.center)) {
    const band = (a, b, color) => { g.fillStyle = color; g.fillRect(X(a - 0.5), T, Math.max(1, X(b + 0.5) - X(a - 0.5)), ph); };
    const c = marks.center;
    if (marks.skyInner != null && marks.skyOuter != null) {
      const sky = v('--sky-band', 'rgba(127,180,255,0.18)');
      band(c - marks.skyOuter, c - marks.skyInner, sky); band(c + marks.skyInner, c + marks.skyOuter, sky);
    }
    if (marks.lower != null && marks.upper != null) band(c - marks.lower, c + marks.upper, 'rgba(95, 224, 138, 0.16)');
    g.strokeStyle = v('--aperture', '#5fe08a'); g.setLineDash([4, 3]); g.beginPath(); g.moveTo(X(c) + 0.5, T); g.lineTo(X(c) + 0.5, T + ph); g.stroke(); g.setLineDash([]);
  }
  g.strokeStyle = v('--plot-line', '#ffbe50'); g.lineWidth = 1.3; g.beginPath();
  let pen = false;
  for (let s = 0; s < n; s++) {
    const y = p.values[s];
    if (!Number.isFinite(y)) { pen = false; continue; }
    if (pen) g.lineTo(X(s), Y(y)); else { g.moveTo(X(s), Y(y)); pen = true; }
  }
  g.stroke();
  g.fillStyle = v('--plot-text', '#8a94a8'); g.font = '10px system-ui, sans-serif'; g.textBaseline = 'bottom';
  g.textAlign = 'left'; g.fillText('1', L, Hc - 2);
  g.textAlign = 'right'; g.fillText(String(n), L + pw, Hc - 2);
  g.textAlign = 'center'; g.fillText(p.from === p.to ? `column ${p.from + 1}` : `columns ${p.from + 1}–${p.to + 1}`, L + pw / 2, Hc - 2);
}
