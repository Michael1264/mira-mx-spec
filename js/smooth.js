/**
 * Smoothing for spectra: boxcar, Gaussian, Savitzky–Golay, running median and LOESS.
 * Widths are in pixels (points). Blank points (NaN) are left out of every
 * average and stay blank. Errors are carried through where the smoothing is a
 * weighted sum (σ² of a sum of independent points), and approximately for the median.
 * No DOM dependencies (tested in tests/spectrum.test.mjs).
 */

import { loess } from './loess.js';

/** Smoothing methods offered in the UI. */
export const SMOOTHERS = {
  none: 'None',
  boxcar: 'Boxcar',
  gaussian: 'Gaussian',
  savgol: 'Savitzky–Golay',
  median: 'Median',
  loess: 'LOESS',
};

/**
 * @param {ArrayLike<number>} y
 * @param {ArrayLike<number>|null} err
 * @param {Object} opts
 * @param {keyof SMOOTHERS} opts.method
 * @param {number} opts.width   window in pixels (Gaussian: FWHM in pixels)
 * @param {number} [opts.order=2]  Savitzky–Golay polynomial order
 * @param {1|2} [opts.degree=2]  LOESS polynomial degree
 * @param {boolean} [opts.robust=false]  LOESS: re-weight to ignore outliers
 * @returns {{flux: Float64Array, error: Float64Array|null}}
 */
export function smooth(y, err, { method, width, order = 2, degree = 2, robust = false }) {
  const n = y.length;
  if (method === 'none' || !(width > 1)) return { flux: Float64Array.from(y), error: err ? Float64Array.from(err) : null };
  if (method === 'median') return medianSmooth(y, err, width);
  if (method === 'savgol') return savgol(y, err, width, order);
  if (method === 'loess') {
    // A window of `width` points around each one, tricube-weighted; blanks stay blank
    const x = Float64Array.from({ length: n }, (_, i) => i);
    const { fit, error } = loess(x, y, { q: oddWidth(width), degree, robust: robust ? 2 : 0, err });
    for (let i = 0; i < n; i++) if (!Number.isFinite(y[i])) { fit[i] = NaN; if (error) error[i] = NaN; }
    return { flux: fit, error };
  }
  // Boxcar and Gaussian: weighted sums with a fixed kernel
  let kernel;
  if (method === 'gaussian') {
    const sigma = width / 2.3548;
    const half = Math.max(1, Math.ceil(3 * sigma));
    kernel = Float64Array.from({ length: 2 * half + 1 }, (_, k) => Math.exp(-0.5 * ((k - half) / sigma) ** 2));
  } else {
    const w = oddWidth(width);
    kernel = new Float64Array(w).fill(1);
  }
  const half = (kernel.length - 1) / 2;
  const flux = new Float64Array(n);
  const error = err ? new Float64Array(n) : null;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(y[i])) { flux[i] = NaN; if (error) error[i] = NaN; continue; }
    let s = 0, sw = 0, se = 0;
    for (let k = -half; k <= half; k++) {
      const j = i + k;
      if (j < 0 || j >= n) continue;
      const v = y[j];
      if (!Number.isFinite(v)) continue;
      const w = kernel[k + half];
      s += w * v; sw += w;
      if (error) se += w * w * (Number.isFinite(err[j]) ? err[j] ** 2 : 0);
    }
    flux[i] = s / sw;
    if (error) error[i] = Math.sqrt(se) / sw;
  }
  return { flux, error };
}

/** Nearest odd whole number ≥ 3. */
export function oddWidth(w) {
  const r = Math.max(3, Math.round(w));
  return r % 2 ? r : r + 1;
}

function medianSmooth(y, err, width) {
  const n = y.length, half = (oddWidth(width) - 1) / 2;
  const flux = new Float64Array(n);
  const error = err ? new Float64Array(n) : null;
  const buf = [];
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(y[i])) { flux[i] = NaN; if (error) error[i] = NaN; continue; }
    buf.length = 0;
    let se = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) {
      if (!Number.isFinite(y[j])) continue;
      buf.push(y[j]);
      if (error && Number.isFinite(err[j])) se += err[j] ** 2;
    }
    buf.sort((a, b) => a - b);
    const m = buf.length;
    flux[i] = m % 2 ? buf[(m - 1) / 2] : (buf[m / 2 - 1] + buf[m / 2]) / 2;
    // The median of m normal points scatters √(π/2) ≈ 1.2533 times the mean's
    if (error) error[i] = (1.2533 * Math.sqrt(se)) / m;
  }
  return { flux, error };
}

/**
 * Savitzky–Golay: at each point, a least-squares polynomial of `order` fitted to
 * the window, evaluated at the point. Near the ends and around blanks the fit
 * uses the points that are there.
 */
function savgol(y, err, width, order) {
  const n = y.length, half = (oddWidth(width) - 1) / 2;
  const flux = new Float64Array(n);
  const error = err ? new Float64Array(n) : null;
  const cache = new Map(); // coefficients for complete windows
  const full = coefficientsFor(Array.from({ length: 2 * half + 1 }, (_, k) => k - half), order);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(y[i])) { flux[i] = NaN; if (error) error[i] = NaN; continue; }
    const offs = [];
    for (let k = -half; k <= half; k++) { const j = i + k; if (j >= 0 && j < n && Number.isFinite(y[j])) offs.push(k); }
    let c;
    if (offs.length === 2 * half + 1) c = full;
    else {
      const key = offs.join(',');
      c = cache.get(key);
      if (!c) { c = coefficientsFor(offs, Math.min(order, offs.length - 1)); if (cache.size < 512) cache.set(key, c); }
    }
    let s = 0, se = 0;
    for (let m = 0; m < offs.length; m++) {
      const j = i + offs[m];
      s += c[m] * y[j];
      if (error && Number.isFinite(err[j])) se += c[m] * c[m] * err[j] ** 2;
    }
    flux[i] = s;
    if (error) error[i] = Math.sqrt(se);
  }
  return { flux, error };
}

/** Weights that give the value at offset 0 of the least-squares polynomial through points at `offs`. */
function coefficientsFor(offs, order) {
  const p = order + 1;
  // Normal matrix A = Σ x^(r+c), solve A a = e0 then weight_m = Σ_r a_r x_m^r
  const A = Array.from({ length: p }, (_, r) => Array.from({ length: p }, (_, c) => offs.reduce((s, x) => s + x ** (r + c), 0)));
  const b = Array.from({ length: p }, (_, r) => (r === 0 ? 1 : 0));
  const a = solve(A, b);
  return offs.map((x) => a.reduce((s, ar, r) => s + ar * x ** r, 0));
}

/** Gaussian elimination with partial pivoting (small systems only). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-300;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-300));
}
