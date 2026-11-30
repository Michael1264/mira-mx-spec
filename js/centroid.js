/**
 * Centroid of the spectral line nearest a wavelength: the spectrum's
 * counterpart of Mira MX's Centroid tool. No DOM dependencies
 * (tested in tests/spectrum.test.mjs).
 *
 * The line is looked for in a search window of points centered on the
 * cursor. The continuum under it is the fitted continuum, when there is one,
 * or a straight line through the ends of the window. It counts as a line when
 * its peak (or, for an absorption line, its depth) stands at least the
 * detection limit (3, 4, or 5σ) above that continuum, where σ is the noise:
 * the median error of the points, or, when the file has no errors, the
 * scatter of point-to-point differences in the window. The window is then
 * centered on the line and the line measured again, and its center found by:
 *
 *   moments   the mean wavelength weighted by the line's height (or depth),
 *             within one FWHM of the line's middle (measure.js);
 *   gaussian  a Gaussian fitted to the line, with its uncertainty; for a line
 *             too faint or too narrow to fit, the weighted moments.
 *
 * Both also give the line's FWHM, peak, and kind (emission or absorption).
 */

import { measureLine } from './measure.js';

/**
 * Search radii offered: a fixed radius in pixels (rN: a window of 2N + 1
 * points), or a multiple of the line's FWHM (fK: a radius of K × FWHM, a
 * window about 2K × FWHM across, chosen among AUTO_WINDOWS).
 */
export const SEARCH_BOXES = ['r3', 'r5', 'r9', 'r15', 'f2', 'f3', 'f4', 'f6'];
export const SEARCH_LABELS = {
  r3: '3 pixels (radius)', r5: '5 pixels (radius)', r9: '9 pixels (radius)', r15: '15 pixels (radius)',
  f2: '2 × FWHM', f3: '3 × FWHM', f4: '4 × FWHM', f6: '6 × FWHM',
};
/** Windows tried by the choices in FWHM. */
const AUTO_WINDOWS = [7, 9, 15, 25, 41, 61, 101, 161, 241];
/** A search choice as a fixed window in points, or a factor of the FWHM across ('auto' and numbers of points are still read). */
function searchOf(box) {
  if (box === 'auto') return { factor: 4 };
  if (typeof box === 'string' && /^r\d+$/.test(box)) return { width: 2 * Number(box.slice(1)) + 1 };
  if (typeof box === 'string' && /^f\d+(\.\d+)?$/.test(box)) return { factor: 2 * Number(box.slice(1)) };
  return { width: Number(box) };
}
export const CENTROID_METHODS = { moments: 'Weighted moments', gaussian: 'Gaussian fit' };
export const CENTROID_DETECT = [3, 4, 5];

const odd = (n) => (n % 2 ? n : n + 1);

/** Index of the point nearest wavelength x (the wavelengths in either order). */
export function nearestIndex(wave, x) {
  let best = -1, d = Infinity;
  for (let i = 0; i < wave.length; i++) {
    const e = Math.abs(wave[i] - x);
    if (e < d) { d = e; best = i; }
  }
  return best;
}

/** Noise per point in points a..b: the median error, or the scatter of point-to-point differences. */
export function windowNoise(flux, error, a, b) {
  if (error) {
    const e = [];
    for (let i = a; i <= b; i++) if (Number.isFinite(error[i]) && error[i] > 0) e.push(error[i]);
    if (e.length >= (b - a + 1) / 2) return median(e);
  }
  const d = [];
  for (let i = a; i < b; i++) if (Number.isFinite(flux[i]) && Number.isFinite(flux[i + 1])) d.push(flux[i + 1] - flux[i]);
  if (d.length < 3) return NaN;
  const m = median(d);
  return (1.4826 * median(d.map((v) => Math.abs(v - m)))) / Math.SQRT2;
}

function median(v) {
  const s = [...v].sort((a, b) => a - b);
  const n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
}

/** Boxcar average of k points (k odd) over points a..b, skipping missing values; the rest is left as is. */
function boxcar(flux, k, a, b) {
  if (k <= 1) return flux;
  const out = Float64Array.from(flux), h = k >> 1, n = flux.length;
  for (let i = Math.max(0, a - h); i <= Math.min(n - 1, b + h); i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) if (Number.isFinite(flux[j])) { s += flux[j]; c++; }
    out[i] = c ? s / c : NaN;
  }
  return out;
}

/** Measure the window of `box` points centered on point i. */
function measureAt(wave, flux, error, continuum, i, box, gaussian) {
  const h = Math.floor(box / 2);
  const a = Math.max(0, i - h), b = Math.min(wave.length - 1, i + h);
  if (b - a < 4) return null;
  const m = measureLine(wave, flux, error, continuum, wave[a], wave[b], { gaussian });
  return m ? { m, a, b } : null;
}

/** The point spacing near point i (wavelength units per point). */
function spacing(wave, i) {
  const j = Math.min(wave.length - 1, i + 1), k = Math.max(0, j - 1);
  return Math.abs(wave[j] - wave[k]) || NaN;
}

/**
 * Look for a line in a window of `box` points centered on point i, on a copy
 * smoothed over about half the FWHM a line filling the window would have
 * (box / 8 points), so its light counts over its whole width and noise less.
 * Returns the measurement on the smoothed copy, its significance (|peak| over
 * the smoothed noise), and the smoothing width.
 */
function detectAt(wave, flux, error, continuum, i, box) {
  const k = odd(Math.max(1, Math.round(box / 8)));
  const h = Math.floor(box / 2);
  const sm = boxcar(flux, k, Math.max(0, i - 2 * h), Math.min(flux.length - 1, i + 2 * h));
  const w = measureAt(wave, sm, null, continuum, i, box, false);
  if (!w) return null;
  const sigma = windowNoise(flux, error, w.a, w.b) / Math.sqrt(k);
  return { ...w, sm, k, sigma, sig: sigma > 0 ? Math.abs(w.m.peak) / sigma : 0 };
}

/**
 * @typedef {Object} LineCentroid
 * @property {boolean} ok        a line was found
 * @property {string} [reason]   why not, when ok is false
 * @property {number} center     wavelength of the centroid
 * @property {number} centerErr  its uncertainty (Gaussian fit only; NaN otherwise)
 * @property {number} pixel      1-based fractional point number of the center
 * @property {number} fwhm       in wavelength units
 * @property {number} peak       height (emission) or depth (absorption, negative) above the continuum
 * @property {number} continuum  continuum at the center
 * @property {number} snr        |peak| / noise
 * @property {'emission'|'absorption'} kind
 * @property {string} method     the method used ('moments' when a fit failed)
 * @property {number} x0  @property {number} x1  the search window
 * @property {number} box        its width in points
 * @property {boolean} autoBox
 */

/**
 * Centroid of the line nearest wavelength x.
 * @param {ArrayLike<number>} wave
 * @param {ArrayLike<number>} flux
 * @param {ArrayLike<number>|null} error
 * @param {number} x
 * @param {{box?: 'auto'|number, method?: 'moments'|'gaussian', detect?: number, continuum?: ArrayLike<number>|null}} [opts]
 * @returns {LineCentroid|null} null when x is outside the spectrum
 */
export function findLineCentroid(wave, flux, error, x, { box = 'auto', method = 'moments', detect = 3, continuum = null } = {}) {
  const n = wave.length;
  if (n < 7 || !Number.isFinite(x)) return null;
  const lo = Math.min(wave[0], wave[n - 1]), hi = Math.max(wave[0], wave[n - 1]);
  if (x < lo || x > hi) return null;
  let i = nearestIndex(wave, x);
  const search = searchOf(box);
  const autoBox = !!search.factor;
  const dx = spacing(wave, i);

  // The window: a fixed one, or the one of 7 to 241 points about the chosen
  // multiple of the FWHM of the line it finds, the most significant such line
  let d = null;
  if (autoBox) {
    let any = null;
    for (const W of AUTO_WINDOWS) {
      const t = detectAt(wave, flux, error, continuum, i, W);
      if (!t) continue;
      const fw = (search.factor * t.m.fwhm) / dx;
      // The line fills the window (or is broader than the largest one)
      const fits = Number.isFinite(fw) && fw >= W / 2.2 && (fw <= W * 1.4 || W === AUTO_WINDOWS[AUTO_WINDOWS.length - 1]);
      if (fits && (!d || t.sig > d.sig)) d = t;
      if (!any || t.sig > any.sig) any = t;
    }
    d ??= any;
  } else d = detectAt(wave, flux, error, continuum, i, odd(Math.max(5, Math.round(search.width))));
  const width = d ? d.b - d.a + 1 : 25;
  const h = Math.floor(width / 2);
  const fail = (reason, w = d) => ({
    ok: false, reason, center: NaN, centerErr: NaN, pixel: NaN, fwhm: NaN, peak: NaN, continuum: NaN, snr: w?.sig ?? NaN, kind: 'emission', method,
    x0: wave[w?.a ?? Math.max(0, i - h)], x1: wave[w?.b ?? Math.min(n - 1, i + h)], box: width, autoBox,
  });
  if (!d) return fail('Too few points here to measure a line.');
  if (!(d.sig >= detect)) return fail(`No line detected ${detect}σ from the continuum here${d.sig > 0 ? ` (the highest is ${d.sig.toFixed(1)}σ)` : ''}.`);

  // Center the window on the line and look again
  const j = nearestIndex(wave, d.m.center);
  if (j !== i) {
    const again = detectAt(wave, flux, error, continuum, j, width);
    if (again && again.sig >= detect) { d = again; i = j; }
  }
  // Weighted moments on the smoothed copy (smoothing evenly on both sides
  // does not move the center); its FWHM less the smoothing's broadening
  const m = d.m;
  let used = 'moments', center = m.center, centerErr = NaN;
  let fwhm = Math.sqrt(Math.max(0, m.fwhm ** 2 - ((2.3548 ** 2) / 12) * (d.k * dx) ** 2)) || m.fwhm;
  if (method === 'gaussian') {
    const g = measureLine(wave, flux, error, continuum, wave[d.a], wave[d.b], { gaussian: true })?.gauss;
    if (g && Number.isFinite(g.center) && g.center >= Math.min(wave[d.a], wave[d.b]) && g.center <= Math.max(wave[d.a], wave[d.b])) {
      used = 'gaussian'; center = g.center; centerErr = g.centerErr; fwhm = g.fwhm;
    }
  }
  // Fractional point number of the center
  const k = nearestIndex(wave, center);
  const k2 = wave[k] === center ? k : (center - wave[k]) * (wave[Math.min(n - 1, k + 1)] - wave[k]) > 0 ? Math.min(n - 1, k + 1) : Math.max(0, k - 1);
  const pix = k2 === k ? k : k + ((center - wave[k]) / (wave[k2] - wave[k])) * (k2 - k);
  return {
    ok: true, center, centerErr, pixel: pix + 1, fwhm, peak: m.peak, continuum: m.continuum, snr: d.sig,
    kind: m.kind, method: used, x0: wave[d.a], x1: wave[d.b], box: width, autoBox,
  };
}
