/**
 * Continuum fitting and line measurement. No DOM dependencies (tested in
 * tests/spectrum.test.mjs).
 *
 * Continuum: a polynomial or a cubic spline fitted with iterative,
 * asymmetric sigma clipping (absorption lines fall below the continuum, so
 * low points are rejected sooner than high ones), optionally only to points
 * inside chosen wavelength regions.
 *
 * Lines: between two wavelengths, against the fitted continuum or a straight
 * line between the window's ends, the direct (non-parametric) center, FWHM,
 * flux and equivalent width, and a Gaussian fit (Levenberg–Marquardt) with
 * uncertainties from the covariance matrix.
 */

import { loess } from './loess.js';
import { fitProfile, FIT_MODELS } from './profiles.js';

import { polyfit, solve } from './polyfit.js';
import { baryVelocity } from './barycentric.js';

// ---------------------------------------------------------------------------
// Continuum

/**
 * @typedef {Object} ContinuumOptions
 * @property {'poly'|'spline'|'loess'} [method='poly']
 * @property {number} [order=3]        polynomial order, or number of spline pieces
 * @property {number} [span=0.3]       LOESS: the fraction of the points in each local fit
 * @property {1|2} [degree=2]          LOESS: the local polynomial's degree
 * @property {boolean} [robust=false] LOESS: in each pass, give points far from the curve less weight (bisquare)
 * @property {number} [low=2]          reject points this many σ below the fit
 * @property {number} [high=3]         … and this many above
 * @property {number} [iterations=10]
 * @property {[number, number][]} [regions]  fit only points inside these wavelength ranges
 */

/**
 * @param {ArrayLike<number>} wave
 * @param {ArrayLike<number>} flux
 * @param {ContinuumOptions} [opts]
 * @returns {{continuum: Float64Array, used: boolean[], rms: number}}
 */
export function fitContinuum(wave, flux, { method = 'poly', order = 3, span = 0.3, degree = 2, robust = false, low = 2, high = 3, iterations = 10, regions } = {}) {
  const n = flux.length;
  const inRegion = (w) => !regions?.length || regions.some(([a, b]) => w >= Math.min(a, b) && w <= Math.max(a, b));
  const used = Array.from({ length: n }, (_, i) => Number.isFinite(flux[i]) && Number.isFinite(wave[i]) && inRegion(wave[i]));
  let model = new Float64Array(n);
  let rms = NaN;
  for (let it = 0; it <= iterations; it++) {
    if (method === 'loess') {
      // Each local fit takes in `span` of the points in use
      const nUsed = used.reduce((s, u) => s + (u ? 1 : 0), 0);
      model = loess(wave, flux, { q: Math.max(degree + 2, span * nUsed), degree, used, robust: robust ? 2 : 0, maxEval: 200 }).fit;
    } else model = method === 'spline' ? splineFit(wave, flux, used, Math.max(1, Math.round(order))) : polyModel(wave, flux, used, order);
    let ss = 0, m = 0;
    for (let i = 0; i < n; i++) if (used[i]) { ss += (flux[i] - model[i]) ** 2; m++; }
    rms = m > 1 ? Math.sqrt(ss / (m - 1)) : NaN;
    if (!(rms > 0)) break;
    let changed = false;
    for (let i = 0; i < n; i++) {
      if (!used[i]) continue;
      const r = (flux[i] - model[i]) / rms;
      if (r < -low || r > high) { used[i] = false; changed = true; }
    }
    if (!changed) break;
  }
  return { continuum: model, used, rms };
}

function polyModel(wave, flux, used, order) {
  const xs = [], ys = [];
  for (let i = 0; i < flux.length; i++) if (used[i]) { xs.push(wave[i]); ys.push(flux[i]); }
  const lo = Math.min(wave[0], wave[wave.length - 1]), hi = Math.max(wave[0], wave[wave.length - 1]);
  const fit = polyfit(xs, ys, Math.min(order, Math.max(0, xs.length - 1)), { range: [lo, hi] });
  return Float64Array.from(wave, (w) => fit.evaluate(w));
}

/**
 * Least-squares cubic spline with `pieces` equal intervals (natural ends),
 * written as a sum of cubic B-splines and solved by normal equations.
 */
function splineFit(wave, flux, used, pieces) {
  const n = flux.length;
  const lo = Math.min(wave[0], wave[n - 1]), hi = Math.max(wave[0], wave[n - 1]);
  const h = (hi - lo) / pieces || 1;
  const nb = pieces + 3; // B-splines covering [lo, hi]
  const basis = (w) => {
    const t = Math.min(pieces - 1e-9, Math.max(0, (w - lo) / h));
    const k = Math.floor(t), u = t - k;
    // Uniform cubic B-spline weights for basis k .. k+3
    return [k, [(1 - u) ** 3 / 6, (3 * u ** 3 - 6 * u ** 2 + 4) / 6, (-3 * u ** 3 + 3 * u ** 2 + 3 * u + 1) / 6, u ** 3 / 6]];
  };
  const A = Array.from({ length: nb }, () => new Array(nb).fill(0));
  const b = new Array(nb).fill(0);
  for (let i = 0; i < n; i++) {
    if (!used[i]) continue;
    const [k, w] = basis(wave[i]);
    for (let r = 0; r < 4; r++) {
      b[k + r] += w[r] * flux[i];
      for (let c = 0; c < 4; c++) A[k + r][k + c] += w[r] * w[c];
    }
  }
  // A light second-difference penalty keeps pieces with few points well behaved
  const lam = 1e-6 * Math.max(1, ...A.map((row, i) => row[i]));
  for (let j = 0; j + 2 < nb; j++) {
    const d = [1, -2, 1];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) A[j + r][j + c] += lam * d[r] * d[c];
  }
  const coef = solve(A, b);
  return Float64Array.from(wave, (w) => { const [k, ws] = basis(w); return ws.reduce((s, v, r) => s + v * coef[k + r], 0); });
}

// ---------------------------------------------------------------------------
// Lines

/**
 * @typedef {Object} LineMeasurement
 * @property {number} x0  @property {number} x1     window
 * @property {'emission'|'absorption'} kind
 * @property {number} center      flux-weighted centroid
 * @property {number} fwhm        from the half-maximum crossings
 * @property {number} flux        integrated (line − continuum), wavelength units × flux units
 * @property {number} fluxErr
 * @property {number} ew          equivalent width, positive for absorption
 * @property {number} ewErr
 * @property {number} noise       per-point noise estimated from the data (DER_SNR) when the spectrum has no errors, else NaN
 * @property {number} peak        extreme of (line − continuum)
 * @property {number} continuum   continuum at the center
 * @property {GaussianFit|null} gauss
 * @property {(x: number) => number} contAt  the continuum used, at any wavelength in the window
 *
 * @typedef {Object} GaussianFit
 * @property {number} amp  @property {number} ampErr
 * @property {number} center  @property {number} centerErr
 * @property {number} sigma  @property {number} sigmaErr
 * @property {number} fwhm  @property {number} fwhmErr
 * @property {number} flux  @property {number} fluxErr
 * @property {number} ew  @property {number} ewErr
 * @property {number} offset   constant left in (line − continuum)
 * @property {number} chi2r    reduced χ² (with errors) or residual variance (without)
 */

/**
 * The noise per point of flux near points i0..i1, estimated from the data
 * alone (DER_SNR, Stoehr et al. 2008): 1.4826 / √6 × the median of
 * |2f(i) − f(i−2) − f(i+2)|. Smooth features (continuum, resolved lines)
 * cancel in that difference, and the median ignores the few points where
 * they do not. Uses the window and twice its width on each side.
 * @returns {number} NaN when there are too few points
 */
export function estimateNoise(flux, i0, i1) {
  const n = flux.length, span = i1 - i0 + 1;
  const a = Math.max(2, i0 - 2 * span), b = Math.min(n - 3, i1 + 2 * span);
  const d = [];
  for (let i = a; i <= b; i++) {
    const v = 2 * flux[i] - flux[i - 2] - flux[i + 2];
    if (Number.isFinite(v)) d.push(Math.abs(v));
  }
  if (d.length < 10) return NaN;
  d.sort((x, y) => x - y);
  const med = d.length % 2 ? d[d.length >> 1] : (d[d.length / 2 - 1] + d[d.length / 2]) / 2;
  return (1.482602 / Math.sqrt(6)) * med;
}

/** Widths of each point's wavelength bin (half way to each neighbour). */
function binWidths(wave, i0, i1) {
  const out = [];
  for (let i = i0; i <= i1; i++) {
    const l = i > 0 ? (wave[i] + wave[i - 1]) / 2 : wave[i] - (wave[i + 1] - wave[i]) / 2;
    const r = i < wave.length - 1 ? (wave[i] + wave[i + 1]) / 2 : wave[i] + (wave[i] - wave[i - 1]) / 2;
    out.push(Math.abs(r - l));
  }
  return out;
}

/**
 * Measure the line between wavelengths x0 and x1.
 * @param {ArrayLike<number>} wave
 * @param {ArrayLike<number>} flux
 * @param {ArrayLike<number>|null} error
 * @param {ArrayLike<number>|null} continuum  null: a straight line between the window's ends
 * @param {number} x0
 * @param {number} x1
 * @param {{gaussian?: boolean, models?: string[]}} [opts]  models: profile models to fit as well (profiles.js), into m.fits
 * @returns {LineMeasurement|null}
 */
export function measureLine(wave, flux, error, continuum, x0, x1, { gaussian = true, models = [] } = {}) {
  const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  const idx = [];
  for (let i = 0; i < wave.length; i++) if (wave[i] >= lo && wave[i] <= hi && Number.isFinite(flux[i])) idx.push(i);
  if (idx.length < 3) return null;
  idx.sort((a, b) => wave[a] - wave[b]);
  // Continuum: the fitted one, or a line through the mean of the points at each
  // end (a tenth of the window, at least 3)
  let C;
  if (continuum) C = idx.map((i) => continuum[i]);
  else {
    const k = Math.max(1, Math.min(Math.max(3, Math.floor(idx.length / 10)), Math.floor(idx.length / 3)));
    const avg = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
    const a = idx.slice(0, k), b = idx.slice(-k);
    const wa = avg(a.map((i) => wave[i])), fa = avg(a.map((i) => flux[i]));
    const wb = avg(b.map((i) => wave[i])), fb = avg(b.map((i) => flux[i]));
    C = idx.map((i) => fa + ((fb - fa) * (wave[i] - wa)) / (wb - wa || 1));
  }
  const W = idx.map((i) => wave[i]);
  const R = idx.map((i, k) => flux[i] - C[k]); // line − continuum
  const Efile = idx.map((i) => (error && Number.isFinite(error[i]) ? error[i] : NaN));
  let E = Efile;
  // No errors in the file: estimate the noise from the scatter of the data, for the direct values' errors
  let noise = NaN;
  if (!E.some(Number.isFinite)) {
    noise = estimateNoise(flux, Math.min(...idx), Math.max(...idx));
    if (noise > 0) E = idx.map(() => noise);
  }
  const dW = idx.map((i) => binWidths(wave, i, i)[0]);

  let flx = 0, fv = 0, ew = 0, ev = 0;
  for (let k = 0; k < R.length; k++) {
    flx += R[k] * dW[k];
    ew += (-R[k] / C[k]) * dW[k];
    if (Number.isFinite(E[k])) { fv += (E[k] * dW[k]) ** 2; ev += ((E[k] / C[k]) * dW[k]) ** 2; }
  }
  const kind = flx >= 0 ? 'emission' : 'absorption';
  const sgn = kind === 'emission' ? 1 : -1;
  // Centroid weighted by the line's height or depth, within one FWHM of the
  // middle of the half-maximum points (98% of a Gaussian's flux; noise
  // further out would pull the center towards the middle of the window).
  // Without a FWHM: over the run of points around the peak on the line's side.
  let pk = 0;
  for (let k = 1; k < R.length; k++) if (sgn * R[k] > sgn * R[pk]) pk = k;
  const hm = halfMax(W, R.map((v) => sgn * v), pk);
  const fwhm = hm ? hm.right - hm.left : NaN;
  let a = pk, b = pk;
  if (hm) {
    const mid = (hm.left + hm.right) / 2;
    a = 0; b = R.length - 1;
    while (a < pk && W[a] < mid - fwhm) a++;
    while (b > pk && W[b] > mid + fwhm) b--;
  } else {
    while (a > 0 && sgn * R[a - 1] > 0) a--;
    while (b < R.length - 1 && sgn * R[b + 1] > 0) b++;
  }
  let sw = 0, sx = 0;
  for (let k = a; k <= b; k++) { const v = sgn * R[k]; sw += v * dW[k]; sx += v * dW[k] * W[k]; }
  let center = sw > 0 ? sx / sw : NaN;
  if (!(center >= lo && center <= hi)) center = W[pk];
  const contAt = interpolate(W, C, center);
  const m = {
    x0: lo, x1: hi, kind, center, fwhm, flux: flx, fluxErr: fv > 0 ? Math.sqrt(fv) : NaN, ew, ewErr: ev > 0 ? Math.sqrt(ev) : NaN, noise,
    peak: R[pk], continuum: contAt, gauss: null,
  };
  // The continuum under the window, for drawing a fit (not enumerable, so it stays out of JSON)
  Object.defineProperty(m, 'contAt', { value: (x) => interpolate(W, C, x) });
  const start = { amp: R[pk], center, sigma: (Number.isFinite(fwhm) && fwhm > 0 ? fwhm : (hi - lo) / 4) / 2.3548 };
  if (gaussian) m.gauss = fitGaussian(W, R, Efile, start, contAt);
  // W50 and W20 (as Mira MX's Line fit): the width between the outermost points where the line crosses 50% and 20%
  // of its peak height or depth, model-free
  const V = R.map((v) => sgn * v);
  m.w50 = lineWidth(W, V, 0.5);
  m.w20 = lineWidth(W, V, 0.2);
  if (models.length) {
    m.fits = {};
    const cache = new Map(); // (fits of fewer components start those of more)
    for (const k of models) { m.fits[k] = fitProfile(k, W, R, Efile, start, contAt, cache); cache.set(k, m.fits[k]); }
    // Fit more models later (three to five Gaussians, chosen after the line was measured), from the same points;
    // not enumerable, so it stays out of JSON
    Object.defineProperty(m, 'fitMore', {
      value: (more) => {
        for (const k of more) if (!(k in m.fits)) { m.fits[k] = fitProfile(k, W, R, Efile, start, contAt, cache); cache.set(k, m.fits[k]); }
      },
    });
  }
  return m;
}

/**
 * The width of a line where it crosses `frac` of its peak (`y` with the continuum taken off, an absorption line
 * turned over), between the outermost crossings, found from each end of the window inward and interpolated
 * linearly between points: W50 for frac 0.5, W20 for 0.2 (as in H I surveys, and Mira MX's Line fit). NaN when the
 * line does not fall below that level inside the window on both sides.
 * @returns {{width: number, lo: number, hi: number}}
 */
export function lineWidth(x, y, frac) {
  const n = x.length;
  let kp = -1;
  for (let k = 0; k < n; k++) if (Number.isFinite(y[k]) && (kp < 0 || y[k] > y[kp])) kp = k;
  if (kp < 0 || !(y[kp] > 0)) return { width: NaN, lo: NaN, hi: NaN };
  const level = frac * y[kp];
  const cross = (k, j) => x[k] + ((level - y[k]) / (y[j] - y[k])) * (x[j] - x[k]);
  let lo = NaN, hi = NaN;
  for (let k = 1; k <= kp; k++) if (Number.isFinite(y[k]) && Number.isFinite(y[k - 1]) && y[k - 1] < level && y[k] >= level) { lo = cross(k - 1, k); break; }
  for (let k = n - 2; k >= kp; k--) if (Number.isFinite(y[k]) && Number.isFinite(y[k + 1]) && y[k + 1] < level && y[k] >= level) { hi = cross(k + 1, k); break; }
  return { width: Math.abs(hi - lo), lo: Math.min(lo, hi), hi: Math.max(lo, hi) };
}

function interpolate(xs, ys, x) {
  for (let k = 0; k < xs.length - 1; k++) if (x >= xs[k] && x <= xs[k + 1]) return ys[k] + ((ys[k + 1] - ys[k]) * (x - xs[k])) / (xs[k + 1] - xs[k] || 1);
  return ys[x < xs[0] ? 0 : ys.length - 1];
}

/** The half-height crossings either side of the peak (linear interpolation), or null. */
function halfMax(W, V, pk) {
  const half = V[pk] / 2;
  if (!(half > 0)) return null;
  let l = pk, r = pk;
  while (l > 0 && V[l] > half) l--;
  while (r < V.length - 1 && V[r] > half) r++;
  if (V[l] > half || V[r] > half) return null; // the window cuts the line off
  const xl = W[l] + ((half - V[l]) * (W[l + 1] - W[l])) / (V[l + 1] - V[l]);
  const xr = W[r - 1] + ((half - V[r - 1]) * (W[r] - W[r - 1])) / (V[r] - V[r - 1]);
  return { left: xl, right: xr };
}

/**
 * Fit amp · exp(−(x − center)² / 2σ²) (+ offset, if fitOffset) by
 * Levenberg–Marquardt. y is the line with the continuum already taken off, so
 * by default the offset stays 0: a free offset lets a Gaussian fit only the
 * core of a line with broad wings, and the flux then misses the wings.
 * @param {ArrayLike<number>} x
 * @param {ArrayLike<number>} y
 * @param {ArrayLike<number>} err   NaN where unknown
 * @param {{amp: number, center: number, sigma: number}} start
 * @param {number} [contAt]   continuum at the line, for the equivalent width
 * @param {{fitOffset?: boolean}} [opts]
 * @returns {GaussianFit|null}
 */
export function fitGaussian(x, y, err, start, contAt = NaN, { fitOffset = false } = {}) {
  // Work in units of the largest |y|: fluxes like 1e-16 would otherwise
  // upset the convergence test and the conditioning
  let scale = 0;
  for (let k = 0; k < y.length; k++) if (Math.abs(y[k]) > scale) scale = Math.abs(y[k]);
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const g = gaussianFit(x, Array.from(y, (v) => v / scale), Array.from(err, (v) => v / scale), { ...start, amp: start.amp / scale }, contAt / scale, fitOffset);
  if (!g) return null;
  for (const k of ['amp', 'ampErr', 'flux', 'fluxErr', 'offset']) g[k] *= scale;
  if (!g.haveErr) g.chi2r *= scale * scale;
  delete g.haveErr;
  return g;
}

function gaussianFit(x, y, err, start, contAt, fitOffset) {
  const n = x.length;
  if (n < 5) return null;
  const haveErr = Array.prototype.every.call(err, (e) => Number.isFinite(e) && e > 0);
  const np = fitOffset ? 4 : 3;
  const w = Array.from(x, (_, k) => (haveErr ? 1 / err[k] ** 2 : 1));
  let p = [start.amp, start.center, Math.abs(start.sigma) || (x[n - 1] - x[0]) / 6, 0];
  const model = (q, xi) => q[0] * Math.exp(-0.5 * ((xi - q[1]) / q[2]) ** 2) + q[3];
  const chi2 = (q) => { let s = 0; for (let k = 0; k < n; k++) s += w[k] * (y[k] - model(q, x[k])) ** 2; return s; };
  let c2 = chi2(p), lambda = 1e-3;
  let JTJ = null;
  for (let it = 0; it < 100; it++) {
    const A = Array.from({ length: np }, () => new Array(np).fill(0));
    const g = new Array(np).fill(0);
    for (let k = 0; k < n; k++) {
      const z = (x[k] - p[1]) / p[2];
      const e = Math.exp(-0.5 * z * z);
      const J = [e, (p[0] * e * z) / p[2], (p[0] * e * z * z) / p[2], 1];
      const r = y[k] - model(p, x[k]);
      for (let a = 0; a < np; a++) {
        g[a] += w[k] * J[a] * r;
        for (let b = 0; b < np; b++) A[a][b] += w[k] * J[a] * J[b];
      }
    }
    JTJ = A;
    const damped = A.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) : v)));
    const step = solve(damped, g);
    const trial = p.map((v, a) => v + (a < np ? step[a] : 0));
    trial[2] = Math.abs(trial[2]);
    const c2t = chi2(trial);
    if (Number.isFinite(c2t) && c2t < c2) {
      const done = c2 - c2t <= 1e-10 * c2;
      p = trial; c2 = c2t; lambda = Math.max(lambda / 10, 1e-12);
      if (done) break;
    } else {
      lambda *= 10;
      if (lambda > 1e12) break;
    }
  }
  if (!(p[2] > 0) || !Number.isFinite(p[0]) || p[1] < x[0] || p[1] > x[n - 1]) return null;
  // Covariance = (JᵀWJ)⁻¹, scaled by the residual variance when there are no errors
  const dof = Math.max(1, n - np);
  const chi2r = c2 / dof;
  const cov = invert(JTJ).map((row) => row.map((v) => v * (haveErr ? 1 : chi2r)));
  const sd = cov.map((row, a) => Math.sqrt(Math.max(0, row[a])));
  const [amp, center, sigma] = p;
  const root2pi = Math.sqrt(2 * Math.PI);
  const flux = amp * sigma * root2pi;
  // σ(flux)² = (σ√2π)² var(A) + (A√2π)² var(σ) + 2 (σ√2π)(A√2π) cov(A, σ)
  const fluxErr = Math.sqrt(Math.max(0, (sigma * root2pi) ** 2 * cov[0][0] + (amp * root2pi) ** 2 * cov[2][2] + 2 * sigma * amp * root2pi ** 2 * cov[0][2]));
  const ew = Number.isFinite(contAt) && contAt !== 0 ? -flux / contAt : NaN;
  return {
    amp, ampErr: sd[0], center, centerErr: sd[1], sigma, sigmaErr: sd[2], fwhm: 2.35482 * sigma, fwhmErr: 2.35482 * sd[2],
    flux, fluxErr, ew, ewErr: Number.isFinite(ew) ? fluxErr / Math.abs(contAt) : NaN, offset: p[3], chi2r, haveErr,
  };
}

function invert(A) {
  const n = A.length;
  const cols = [];
  for (let c = 0; c < n; c++) cols.push(solve(A, Array.from({ length: n }, (_, r) => (r === c ? 1 : 0))));
  return Array.from({ length: n }, (_, r) => cols.map((col) => col[r]));
}

/** The fitted Gaussian (plus its offset and the continuum) at each wavelength, for drawing. */
export function gaussianCurve(g, waves, contAt = () => 0) {
  return Float64Array.from(waves, (x) => contAt(x) + g.offset + g.amp * Math.exp(-0.5 * ((x - g.center) / g.sigma) ** 2));
}

/** Speed of light, km/s. */
export const C_KMS = 299792.458;

/**
 * Velocity (km/s) of a line observed at `obs` with rest wavelength `rest`;
 * with a redshift z, relative to an object at that redshift:
 * v = c [(λ/λ₀) / (1 + z) − 1].
 */
export const velocity = (obs, rest, z = 0) => C_KMS * ((obs / rest) / (1 + (z || 0)) - 1);

/** Common rest wavelengths (Å, in air) for the velocity of a measured line. */
export const REST_LINES = [
  [3727.42, '[O II] 3727'], [3933.66, 'Ca II K'], [3968.47, 'Ca II H'], [4101.74, 'Hδ'], [4340.47, 'Hγ'],
  [4861.33, 'Hβ'], [4958.91, '[O III] 4959'], [5006.84, '[O III] 5007'], [5183.60, 'Mg b 5184'],
  [5875.62, 'He I 5876'], [5889.95, 'Na D2'], [5895.92, 'Na D1'], [6300.30, '[O I] 6300'],
  [6548.05, '[N II] 6548'], [6562.80, 'Hα'], [6583.45, '[N II] 6583'], [6716.44, '[S II] 6716'], [6730.82, '[S II] 6731'],
  [8498.02, 'Ca II 8498'], [8542.09, 'Ca II 8542'], [8662.14, 'Ca II 8662'],
];

/**
 * Measurements as CSV, one row per line, with the direct values and those of
 * the chosen fitting model (profiles.js; 'none' leaves the fit columns empty).
 * @param {{spectrum: string, waveUnit?: string, fluxUnit?: string, rest?: number, m: LineMeasurement}[]} rows
 * @param {string} [model]
 * @param {{heading?: boolean, names?: boolean}} [opts]  heading: false leaves out the units line and the column names;
 *   names: false leaves out the spectrum column (one spectrum measured at a time)
 */
export function measurementsToCSV(rows, defaultModel = 'gaussian', { heading = true, names = true } = {}) {
  const num = (v) => (Number.isFinite(v) ? String(+v.toPrecision(8)) : '');
  const q = (t) => (/[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
  const head = [
    ...(names ? ['spectrum'] : []), 'from', 'to', 'kind', 'continuum',
    'center', 'fwhm', 'flux', 'flux_err', 'ew', 'ew_err',
    'fit_model', 'fit_center', 'fit_center_err', 'fit_fwhm', 'fit_fwhm_err', 'fit_flux', 'fit_flux_err', 'fit_ew', 'fit_ew_err', 'fit_chi2r', 'fit_notes',
    'rest', 'z', 'velocity_kms', 'velocity_err_kms', 'barycorr_kms', 'noise_estimated',
    'comp1_flux', 'comp1_flux_err', 'comp1_ew', 'comp1_ew_err', 'comp2_flux', 'comp2_flux_err', 'comp2_ew', 'comp2_ew_err',
    'w50', 'w20',
    ...[3, 4, 5].flatMap((c) => [`comp${c}_flux`, `comp${c}_flux_err`, `comp${c}_ew`, `comp${c}_ew_err`]),
    ...[1, 2, 3, 4, 5].flatMap((c) => [`comp${c}_center`, `comp${c}_center_err`, `comp${c}_fwhm`, `comp${c}_fwhm_err`]),
  ];
  const units = rows[0] ? `# wavelengths in ${rows[0].waveUnit || 'pixels'}; flux = (line - continuum) integrated over wavelength${rows[0].fluxUnit ? ` (${rows[0].fluxUnit} x ${rows[0].waveUnit})` : ''}; ew positive for absorption\n` : '';
  const lines = rows.map(({ spectrum, rest, z = 0, m, model: rowModel, bc = null }) => {
    const model = rowModel ?? defaultModel;
    const g = model === 'none' ? null : (m.fits?.[model] ?? (model === 'gaussian' ? m.gauss : null));
    const center = g ? g.center : m.center;
    const v0 = Number.isFinite(rest) ? velocity(center, rest, z) : NaN;
    const v = Number.isFinite(bc) ? baryVelocity(v0, bc) : v0; // barycentric when the correction was asked for
    const ve = Number.isFinite(rest) && g ? (C_KMS * g.centerErr) / rest / (1 + (z || 0)) : NaN;
    return [
      ...(names ? [q(spectrum)] : []), num(m.x0), num(m.x1), m.kind, num(m.continuum),
      num(m.center), num(m.fwhm), num(m.flux), num(m.fluxErr), num(m.ew), num(m.ewErr),
      model === 'none' ? '' : q(FIT_MODELS[model] ?? model), num(g?.center), num(g?.centerErr), num(g?.fwhm), num(g?.fwhmErr), num(g?.flux), num(g?.fluxErr), num(g?.ew), num(g?.ewErr), num(g?.chi2r), q((g?.notes ?? []).join('; ')),
      num(rest), num(z || 0), num(v), num(ve), num(bc), num(m.noise),
      ...[0, 1].flatMap((k) => { const c = g?.components?.[k]; return [num(c?.flux), num(c?.fluxErr), num(c?.ew), num(c?.ewErr)]; }),
      num(m.w50?.width), num(m.w20?.width),
      ...[2, 3, 4].flatMap((k) => { const c = g?.components?.[k]; return [num(c?.flux), num(c?.fluxErr), num(c?.ew), num(c?.ewErr)]; }),
      ...[0, 1, 2, 3, 4].flatMap((k) => { const c = g?.components?.[k]; return [num(c?.center), num(c?.centerErr), num(c?.fwhm), num(c?.fwhmErr)]; }),
    ].join(',');
  });
  return (heading ? units + head.join(',') + '\n' : '') + lines.map((l) => l + '\n').join('');
}
