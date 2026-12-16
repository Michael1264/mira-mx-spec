/**
 * Statistics of a spectrum over a range of wavelengths (as Mira MX's Channel statistics, December 2026, measures a
 * cube's channels): the mean, median and robust scatter (1.4826 × the median absolute deviation), the point-to-point
 * noise (DER_SNR: Stoehr et al. 2008), the signal-to-noise, the lowest and highest points, how many points lie more
 * than N σ above or below the median, and the flux integrated over the range (and its error, from the errors in the
 * file when there are any, otherwise from the noise). No DOM (unit-tested in tests/spectrum.test.mjs).
 */

import { estimateNoise } from './measure.js';

const median = (a) => (a.length ? (a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : NaN);

/**
 * @param {ArrayLike<number>} wave
 * @param {ArrayLike<number>} flux
 * @param {ArrayLike<number>|null} error
 * @param {number} x0  @param {number} x1  the range (either order; ±Infinity for the whole spectrum)
 * @param {{n?: number}} [opt]  n: how many σ from the median a point must be to count as above or below
 */
export function rangeStats(wave, flux, error, x0, x1, { n = 3 } = {}) {
  const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  const idx = [];
  for (let i = 0; i < wave.length; i++) if (wave[i] >= lo && wave[i] <= hi && Number.isFinite(flux[i])) idx.push(i);
  const out = { points: idx.length, from: NaN, to: NaN, mean: NaN, median: NaN, sigma: NaN, noise: NaN, snr: NaN, min: NaN, minAt: NaN, max: NaN, maxAt: NaN, above: 0, below: 0, n, integral: NaN, integralErr: NaN, meanError: NaN, errorsFrom: '' };
  if (!idx.length) return out;
  let s = 0, mn = Infinity, mx = -Infinity, iMin = -1, iMax = -1;
  for (const i of idx) { const v = flux[i]; s += v; if (v < mn) { mn = v; iMin = i; } if (v > mx) { mx = v; iMax = i; } }
  const vals = idx.map((i) => flux[i]).sort((a, b) => a - b);
  const med = median(vals);
  const mad = median(vals.map((v) => Math.abs(v - med)).sort((a, b) => a - b));
  const sigma = 1.4826 * mad;
  let above = 0, below = 0;
  for (const i of idx) { if (flux[i] > med + n * sigma) above++; else if (flux[i] < med - n * sigma) below++; }
  const a = Math.min(...idx), b = Math.max(...idx);
  const noise = estimateNoise(flux, a, b);
  // ∫ f dλ by the trapezoid rule between the points' wavelengths, in wavelength order
  const ord = idx.slice().sort((p, q) => wave[p] - wave[q]);
  let integral = 0, ev = 0, errs = 0, ecount = 0;
  const haveErr = !!error && ord.some((i) => Number.isFinite(error[i]) && error[i] > 0);
  for (let k = 0; k < ord.length; k++) {
    const i = ord[k];
    const left = k > 0 ? (wave[i] - wave[ord[k - 1]]) / 2 : 0, right = k < ord.length - 1 ? (wave[ord[k + 1]] - wave[i]) / 2 : 0;
    const w = left + right;
    integral += flux[i] * w;
    const e = haveErr ? error[i] : noise;
    if (Number.isFinite(e)) ev += (e * w) ** 2;
    if (haveErr && Number.isFinite(error[i])) { errs += error[i]; ecount++; }
  }
  Object.assign(out, {
    from: wave[ord[0]], to: wave[ord[ord.length - 1]], mean: s / idx.length, median: med, sigma, noise,
    snr: noise > 0 ? med / noise : NaN, min: mn, minAt: wave[iMin], max: mx, maxAt: wave[iMax], above, below,
    integral: ord.length > 1 ? integral : NaN, integralErr: ord.length > 1 && ev > 0 ? Math.sqrt(ev) : NaN,
    meanError: ecount ? errs / ecount : NaN, errorsFrom: haveErr ? 'file' : Number.isFinite(noise) ? 'noise' : '',
  });
  return out;
}
