/**
 * frames.js – reducing 2-D spectral frames in memory: combining frames pixel
 * by pixel (with outliers rejected), master bias, dark and flat frames, and
 * calibrating a frame with them.
 *
 * The combining statistics (combineValues, stripNoise) are Mira MX's
 * (image-combine.js), unchanged; Mira MX Spec holds its frames in memory, so
 * the strip-by-strip reading from files is left out.
 *
 * A long-slit flat holds the lamp's own spectrum along the dispersion as well
 * as the pixel-to-pixel response, and dividing by it as it is would put the
 * lamp's colour into every spectrum. So, as IRAF's `response` does, the flat
 * is normalized along the dispersion: each column (one wavelength) is divided
 * by a smooth fit to the flat's spectrum, collapsed along the slit, leaving
 * only the pixel response and the slit's illumination. Pixels the slit does
 * not light are set to 1 (no correction).
 *
 * No DOM dependencies.
 */

import { pixelsLike, widest } from './pixels.js';
import { winsorizedClip, esdReject } from './rejection.js';

/** Ways of combining the values of one pixel across frames. */
export const COMBINE_METHODS = {
  mean: 'Mean',
  median: 'Median',
  'clipped-mean': 'Sigma-clipped mean',
  'clipped-median': 'Sigma-clipped median',
  winsorized: 'Winsorized sigma clipping',
  esd: 'Generalized ESD (outliers)',
};

/** Whether a method leaves out outliers (and so uses the frames' noise as the least σ). */
export const isRejecting = (method) => method.startsWith('clipped') || method === 'winsorized' || method === 'esd';

/** Sort the first n entries of a Float32Array in place (insertion sort: n is small); w, when given, is reordered with v. */
function sortSmall(v, n, w = null, wt = null) {
  for (let i = 1; i < n; i++) {
    const x = v[i], y = w ? w[i] : 0, z = wt ? wt[i] : 0;
    let j = i - 1;
    while (j >= 0 && v[j] > x) { v[j + 1] = v[j]; if (w) w[j + 1] = w[j]; if (wt) wt[j + 1] = wt[j]; j--; }
    v[j + 1] = x;
    if (w) w[j + 1] = y;
    if (wt) wt[j + 1] = z;
  }
}

/**
 * The variance of a combined value from the variances of the values kept,
 * w[lo..hi): Σw/k² for a mean; for a median of three or more values, π/2
 * times that (the asymptotic efficiency of the median for Gaussian noise).
 */
function keptVariance(w, lo, hi, median) {
  const k = hi - lo;
  if (!k) return NaN;
  let s = 0;
  for (let i = lo; i < hi; i++) s += w[i];
  return (s / (k * k)) * (median && k > 2 ? Math.PI / 2 : 1);
}

/** The weighted mean of v[i] for the kept i, with its variance Σwt²σ²/(Σwt)² when the variances w are given. */
function weightedMean(v, wt, w, lo, hi, keep = null) {
  let s = 0, sw = 0, sv = 0;
  for (let i = lo; i < hi; i++) {
    if (keep && !keep[i]) continue;
    s += wt[i] * v[i]; sw += wt[i];
    if (w) sv += wt[i] * wt[i] * w[i];
  }
  const kept = keep ? keep.subarray(lo, hi).reduce((a, b) => a + b, 0) : hi - lo;
  return { value: sw > 0 ? s / sw : NaN, kept, ...(w ? { variance: sw > 0 ? sv / (sw * sw) : NaN } : {}) };
}

/** Median of the first n (sorted) entries. */
function sortedMedian(v, lo, hi) {
  const n = hi - lo;
  const m = lo + (n >> 1);
  return n % 2 ? v[m] : 0.5 * (v[m - 1] + v[m]);
}

/**
 * Combine n values with a method. The values are reordered (sorted) in place.
 * Non-finite values must already have been left out.
 * @param {Float32Array} v
 * @param {number} n
 * @param {string} method  a key of COMBINE_METHODS, or 'sum'
 * @param {{sigma?: number, low?: number, high?: number, iterations?: number, noise?: number, dev?: Float32Array, w?: Float32Array, wt?: Float32Array, frames?: number}} [opts]
 *   frames: for 'sum', the number of frames (the sum is the mean of the n values present times it)
 *   wt: a weight for each value (reordered with v): the mean methods give the weighted mean of the values kept; the medians are not weighted
 *   noise: the typical σ of one value (see {@link stripNoise}); clipping uses at least this;
 *   w: the variance of each value (reordered with v): the result then has the variance of the combined value
 * @returns {{value: number, kept: number, variance?: number}}
 */
export function combineValues(v, n, method, opts = {}) {
  const w = opts.w ?? null, wt = opts.wt ?? null;
  if (n === 0) return { value: NaN, kept: 0, variance: NaN };
  if (method === 'sum') {
    // The mean times the number of frames, so a blank value doesn't lower the sum (as Mira MX's Sum)
    const total = opts.frames ?? n;
    let s = 0, sv = 0;
    for (let i = 0; i < n; i++) { s += v[i]; if (w) sv += w[i]; }
    return { value: (s / n) * total, kept: n, ...(w ? { variance: (sv / (n * n)) * total * total } : {}) };
  }
  if (method === 'mean') {
    if (wt) return weightedMean(v, wt, w, 0, n);
    let s = 0;
    for (let i = 0; i < n; i++) s += v[i];
    return { value: s / n, kept: n, ...(w ? { variance: keptVariance(w, 0, n, false) } : {}) };
  }
  if (method === 'winsorized' || method === 'esd') {
    // Rejection (rejection.js), then the mean of the values kept
    const keep = opts.keepFlags && opts.keepFlags.length >= n ? opts.keepFlags : new Uint8Array(n);
    const work = opts.work && opts.work.length >= n ? opts.work : new Float64Array(n);
    const noise = opts.noise > 0 ? opts.noise : 0;
    const kept = method === 'winsorized' ? winsorizedClip(v, n, keep, work, { k: opts.sigma ?? 3, floor: noise }) : esdReject(v, n, keep, { alpha: 0.05, maxFrac: 0.3, floor: noise });
    if (wt) return weightedMean(v, wt, w, 0, n, keep);
    let s = 0, sv = 0;
    for (let i = 0; i < n; i++) if (keep[i]) { s += v[i]; if (w) sv += w[i]; }
    return { value: kept ? s / kept : NaN, kept, ...(w ? { variance: kept ? sv / (kept * kept) : NaN } : {}) };
  }
  sortSmall(v, n, w, wt);
  if (method === 'median') return { value: sortedMedian(v, 0, n), kept: n, ...(w ? { variance: keptVariance(w, 0, n, true) } : {}) };

  // Sigma clipping on the sorted values: the kept values are always a run v[lo..hi)
  const low = opts.low ?? opts.sigma ?? 3;
  const high = opts.high ?? opts.sigma ?? 3;
  const iterations = opts.iterations ?? 5;
  const minKeep = Math.max(1, Math.ceil(n / 2));
  const dev = opts.dev && opts.dev.length >= n ? opts.dev : new Float32Array(n);
  const noise = opts.noise > 0 ? opts.noise : 0;
  let lo = 0, hi = n;
  for (let it = 0; it < iterations && hi - lo > 2; it++) {
    const med = sortedMedian(v, lo, hi);
    const k = hi - lo;
    for (let i = 0; i < k; i++) dev[i] = Math.abs(v[lo + i] - med);
    sortSmall(dev, k);
    let sigma = Math.max(noise, 1.4826 * sortedMedian(dev, 0, k));
    if (!(sigma > 0)) {
      // Most values identical: fall back to the standard deviation
      let s = 0, s2 = 0;
      for (let i = lo; i < hi; i++) { s += v[i]; s2 += v[i] * v[i]; }
      sigma = Math.sqrt(Math.max(0, (s2 - (s * s) / k) / (k - 1)));
      if (!(sigma > 0)) break;
    }
    let nlo = lo, nhi = hi;
    while (nlo < nhi && v[nlo] < med - low * sigma) nlo++;
    while (nhi > nlo && v[nhi - 1] > med + high * sigma) nhi--;
    // Never reject more than half of the frames
    while (nhi - nlo < minKeep) {
      if (nlo > lo && (nhi >= hi || med - v[nlo - 1] <= v[nhi] - med)) nlo--;
      else nhi++;
    }
    if (nlo === lo && nhi === hi) break;
    lo = nlo; hi = nhi;
  }
  const vr = w ? { variance: keptVariance(w, lo, hi, method === 'clipped-median') } : {};
  if (method === 'clipped-median') return { value: sortedMedian(v, lo, hi), kept: hi - lo, ...vr };
  if (wt) return weightedMean(v, wt, w, lo, hi);
  let s = 0;
  for (let i = lo; i < hi; i++) s += v[i];
  return { value: s / (hi - lo), kept: hi - lo, ...vr };
}

/**
 * The typical noise σ of one frame's values in a strip: the median, over the
 * strip's pixels (up to about 100,000 of them, evenly spaced), of the sample
 * variance of each pixel's values across the frames, divided by the median
 * of χ² with (n − 1) degrees of freedom over (n − 1) so that it estimates σ²
 * for Gaussian noise. Pixels hit by cosmic rays or stars are a small minority
 * and do not move the median.
 * @param {Float32Array[]} strips  one per frame, the same length
 * @returns {number}  σ, or 0 when it cannot be estimated
 */
export function stripNoise(strips) {
  const n = strips.length;
  if (n < 3 || !strips[0].length) return 0;
  const len = strips[0].length;
  const step = Math.max(1, Math.floor(len / 100000));
  const vars = new Float32Array(Math.ceil(len / step));
  let m = 0;
  for (let i = 0; i < len; i += step) {
    let k = 0, s = 0, s2 = 0;
    for (let j = 0; j < n; j++) {
      const x = strips[j][i];
      if (x === x && x !== Infinity && x !== -Infinity) { k++; s += x; s2 += x * x; }
    }
    if (k === n) vars[m++] = Math.max(0, (s2 - (s * s) / k) / (k - 1));
  }
  if (!m) return 0;
  const sorted = vars.subarray(0, m).sort();
  const medVar = m % 2 ? sorted[m >> 1] : 0.5 * (sorted[(m >> 1) - 1] + sorted[m >> 1]);
  // Median of χ²(ν) ≈ ν(1 − 2/(9ν))³ (Wilson & Hilferty 1931)
  const nu = n - 1;
  const chiMedian = nu * (1 - 2 / (9 * nu)) ** 3;
  return Math.sqrt((medVar * nu) / chiMedian);
}


// ---------------------------------------------------------------------------
// Frames in memory: {data: Float32Array, width, height, header?}

/** The exposure time in seconds from a header (EXPTIME, EXPOSURE, ITIME, EXP_TIME), or null. */
export function exposureOf(header) {
  for (const k of ['EXPTIME', 'EXPOSURE', 'ITIME', 'EXP_TIME', 'TEXP']) {
    const v = Number(header?.get?.(k));
    if (header?.get?.(k) !== undefined && Number.isFinite(v) && v >= 0) return v;
  }
  return null;
}

/** The median of an array's finite values, from an even sample of up to about 200,000 of them. */
export function sampleMedian(data) {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const v = [];
  for (let i = 0; i < data.length; i += step) { const x = data[i]; if (x === x && x !== Infinity && x !== -Infinity) v.push(x); }
  if (!v.length) return NaN;
  const a = Float64Array.from(v).sort();
  const n = a.length;
  return n % 2 ? a[n >> 1] : 0.5 * (a[n / 2 - 1] + a[n / 2]);
}

/** Throw unless every frame is the size of the first. */
export function checkSizes(frames, what = 'frames') {
  if (!frames.length) throw new Error(`No ${what}.`);
  const { width, height } = frames[0];
  for (const f of frames) {
    if (f.width !== width || f.height !== height) throw new Error(`The ${what} are not all the same size (${width} × ${height} and ${f.width} × ${f.height}${f.name ? `, ${f.name}` : ''}).`);
  }
  return { width, height };
}

/**
 * Combine frames pixel by pixel.
 * @param {{data: ArrayLike<number>, width: number, height: number, header?: any}[]} frames
 * @param {{method?: string, sigma?: number, scale?: 'none'|'median'|'exposure'}} [o]
 *   scale median: each frame is multiplied so that its median is the frames' mean median
 *   (flats, frames taken through changing sky); exposure: to the frames' mean exposure time
 * @returns {{data: Float32Array, width: number, height: number, scales: number[], noise: number, rejected: number, method: string}}
 *   rejected: the values left out over the whole frame (rejecting methods)
 */
export function combineFrames(frames, { method = 'median', sigma = 3, scale = 'none' } = {}) {
  const { width, height } = checkSizes(frames);
  const n = frames.length, len = width * height;
  let scales = new Array(n).fill(1);
  if (n > 1 && scale === 'median') {
    const meds = frames.map((f) => sampleMedian(f.data));
    if (meds.every((m) => m > 0)) { const mean = meds.reduce((a, b) => a + b, 0) / n; scales = meds.map((m) => mean / m); }
    else throw new Error('A frame has no positive median, so the frames cannot be scaled by their medians.');
  } else if (n > 1 && scale === 'exposure') {
    const t = frames.map((f) => exposureOf(f.header));
    if (t.every((x) => x > 0)) { const mean = t.reduce((a, b) => a + b, 0) / n; scales = t.map((x) => mean / x); }
    else throw new Error('A frame has no exposure time (EXPTIME) in its header, so the frames cannot be scaled by exposure.');
  }
  const src = frames.map((f, j) => {
    if (scales[j] === 1 && (f.data instanceof Float32Array || f.data instanceof Float64Array)) return f.data;
    const d = pixelsLike(f.data, len), s = scales[j];
    for (let i = 0; i < len; i++) d[i] = f.data[i] * s;
    return d;
  });
  const out = new (widest(...src))(len); // (64-bit when any frame is: pixels.js)
  if (n === 1) { out.set(src[0]); return { data: out, width, height, scales, noise: 0, rejected: 0, method }; }
  const noise = isRejecting(method) ? stripNoise(src) : 0;
  const v = new Float32Array(n), dev = new Float32Array(n), keepFlags = new Uint8Array(n), work = new Float64Array(n);
  const opts = { sigma, noise, dev, keepFlags, work };
  let rejected = 0;
  for (let i = 0; i < len; i++) {
    let k = 0;
    for (let j = 0; j < n; j++) { const x = src[j][i]; if (x === x && x !== Infinity && x !== -Infinity) v[k++] = x; }
    const r = combineValues(v, k, method, opts);
    out[i] = r.value;
    rejected += k - r.kept;
  }
  return { data: out, width, height, scales, noise, rejected, method };
}

/** a − b, pixel by pixel, into a new array (b times a factor). */
function minus(a, b, f = 1) {
  const out = new (widest(a, b))(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] - f * b[i];
  return out;
}

/** The factor a master dark is scaled by for a frame of exposure t: t / the dark's, or 1 when either is unknown or the dark still holds the bias. */
export function darkScale(dark, t) {
  return !dark || dark.withBias || !(dark.exposure > 0) || !(t >= 0) || t === null ? 1 : t / dark.exposure;
}

/** Running median of a 1-D array (NaN left out), window 2h + 1, shrinking at the ends. */
export function runningMedian(v, h) {
  const n = v.length, out = new Float64Array(n), buf = [];
  for (let i = 0; i < n; i++) {
    buf.length = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) if (v[j] === v[j]) buf.push(v[j]);
    buf.sort((a, b) => a - b);
    out[i] = buf.length ? (buf.length % 2 ? buf[buf.length >> 1] : 0.5 * (buf[buf.length / 2 - 1] + buf[buf.length / 2])) : NaN;
  }
  return out;
}

/** Running mean (NaN left out), window 2h + 1. */
function runningMean(v, h) {
  const n = v.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, k = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) if (v[j] === v[j]) { s += v[j]; k++; }
    out[i] = k ? s / k : NaN;
  }
  return out;
}

/**
 * Normalize a combined flat so that it holds only the response of the pixels.
 * @param {{data: Float32Array, width: number, height: number}} flat
 * @param {1|2} dispAxis  the image axis the dispersion runs along (1: along rows)
 * @param {'dispersion'|'median'} [mode]  dispersion: divide each wavelength by a smooth fit
 *   to the flat's spectrum along the slit (the usual for spectra); median: divide by one number
 * @param {number} [lit]  a position along the slit is lit when its level is at least this fraction of the brightest
 * @returns {{data: Float32Array, lit: number, nSpat: number, window: number, level: number}}
 */
export function normalizeFlat(flat, dispAxis = 1, mode = 'dispersion', lit = 0.1) {
  const { data, width, height } = flat;
  const nDisp = dispAxis === 1 ? width : height, nSpat = dispAxis === 1 ? height : width;
  const at = dispAxis === 1 ? (d, s) => s * width + d : (d, s) => d * width + s;
  // The level at each position along the slit (median along the dispersion), and which are lit
  const step = Math.max(1, Math.floor(nDisp / 400));
  const prof = new Float64Array(nSpat), buf = [];
  for (let s = 0; s < nSpat; s++) {
    buf.length = 0;
    for (let d = 0; d < nDisp; d += step) { const x = data[at(d, s)]; if (x === x && x !== Infinity && x !== -Infinity) buf.push(x); }
    buf.sort((a, b) => a - b);
    prof[s] = buf.length ? buf[buf.length >> 1] : NaN;
  }
  const sorted = Array.from(prof).filter((x) => x === x).sort((a, b) => a - b);
  const top = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))] : NaN;
  if (!(top > 0)) throw new Error('The flat has no light in it.');
  const isLit = Array.from(prof, (p) => p >= lit * top);
  const litRows = [];
  isLit.forEach((y, s) => { if (y) litRows.push(s); });
  const out = new Float32Array(data.length).fill(1);
  let window = 0, level;
  if (mode === 'median') {
    const vals = [];
    const sstep = Math.max(1, Math.floor((litRows.length * nDisp) / 200000));
    let c = 0;
    for (const s of litRows) for (let d = 0; d < nDisp; d++) if (c++ % sstep === 0) { const x = data[at(d, s)]; if (x === x) vals.push(x); }
    vals.sort((a, b) => a - b);
    level = vals[vals.length >> 1];
    for (const s of litRows) for (let d = 0; d < nDisp; d++) { const i = at(d, s), r = data[i] / level; out[i] = r > 0 && r !== Infinity ? r : 1; }
  } else {
    // The flat's spectrum: at each wavelength, the median along the lit part of the slit, then smoothed
    const rows = litRows.length > 200 ? litRows.filter((_, k) => k % Math.ceil(litRows.length / 200) === 0) : litRows;
    const spec = new Float64Array(nDisp);
    for (let d = 0; d < nDisp; d++) {
      buf.length = 0;
      for (const s of rows) { const x = data[at(d, s)]; if (x === x && x !== Infinity && x !== -Infinity) buf.push(x); }
      buf.sort((a, b) => a - b);
      spec[d] = buf.length ? (buf.length % 2 ? buf[buf.length >> 1] : 0.5 * (buf[buf.length / 2 - 1] + buf[buf.length / 2])) : NaN;
    }
    const h = Math.max(4, Math.min(100, Math.round(nDisp / 100)));
    window = 2 * h + 1;
    const fit = runningMean(runningMedian(spec, h), Math.max(2, h >> 1));
    for (const s of litRows) for (let d = 0; d < nDisp; d++) { const i = at(d, s), r = data[i] / fit[d]; out[i] = r > 0 && r !== Infinity ? r : 1; }
    level = sampleMedian(fit);
  }
  return { data: out, lit: litRows.length, nSpat, window, level };
}

/**
 * Master frames from the calibration frames, each corrected by the masters before it:
 * the bias combined; the darks less the bias, combined; the flats less the bias and the
 * dark (scaled to their exposure), combined with their medians matched, then normalized.
 * @param {{bias?: object[], dark?: object[], flat?: object[]}} sets  frames of each kind
 * @param {{method?: string, sigma?: number, dispAxis?: 1|2, flatMode?: 'dispersion'|'median'}} [o]
 * @returns {{bias?: object, dark?: object, flat?: object}}  each {data, width, height, count, …}
 */
export function buildMasters(sets, { method = 'median', sigma = 3, dispAxis = 1, flatMode = 'dispersion' } = {}) {
  const all = [...(sets.bias ?? []), ...(sets.dark ?? []), ...(sets.flat ?? [])];
  if (all.length) checkSizes(all, 'calibration frames');
  const m = {};
  if (sets.bias?.length) m.bias = { ...combineFrames(sets.bias, { method, sigma }), count: sets.bias.length };
  if (sets.dark?.length) {
    const darks = m.bias ? sets.dark.map((f) => ({ ...f, data: minus(f.data, m.bias.data) })) : sets.dark;
    const t = sets.dark.map((f) => exposureOf(f.header));
    const c = combineFrames(darks, { method, sigma, scale: t.every((x) => x > 0) && new Set(t).size > 1 ? 'exposure' : 'none' });
    const exposure = t.every((x) => x > 0) ? t.reduce((a, b) => a + b, 0) / t.length : null;
    m.dark = { ...c, count: sets.dark.length, exposure, withBias: !m.bias };
  }
  if (sets.flat?.length) {
    const flats = sets.flat.map((f) => {
      let d = f.data;
      if (m.bias) d = minus(d, m.bias.data);
      if (m.dark) d = minus(d, m.dark.data, darkScale(m.dark, exposureOf(f.header)));
      return { ...f, data: d };
    });
    const c = combineFrames(flats, { method, sigma, scale: flats.length > 1 ? 'median' : 'none' });
    const nf = normalizeFlat(c, dispAxis, flatMode);
    m.flat = { ...c, data: nf.data, count: sets.flat.length, mode: flatMode, lit: nf.lit, nSpat: nf.nSpat, window: nf.window, level: nf.level, dispAxis };
  }
  return m;
}

/**
 * Calibrate a frame with master frames: less the bias, less the dark scaled to the
 * frame's exposure, divided by the flat.
 * @param {{data: ArrayLike<number>, width: number, height: number, header?: any}} frame
 * @param {{bias?: object, dark?: object, flat?: object}} masters
 * @returns {{data: Float32Array, steps: string[], darkFactor: number|null}}
 */
export function calibrateFrame(frame, masters) {
  const { bias, dark, flat } = masters;
  for (const [k, mm] of Object.entries({ bias, dark, flat })) {
    if (mm && (mm.width !== frame.width || mm.height !== frame.height)) throw new Error(`The master ${k} is ${mm.width} × ${mm.height} but the frame is ${frame.width} × ${frame.height}.`);
  }
  const n = frame.width * frame.height, out = pixelsLike(frame.data, n), src = frame.data; // (the frame's precision)
  const b = bias?.data, d = dark?.data, f = flat?.data;
  const df = dark ? darkScale(dark, exposureOf(frame.header)) : null;
  for (let i = 0; i < n; i++) {
    let x = src[i];
    if (b) x -= b[i];
    if (d) x -= df * d[i];
    if (f) x = f[i] > 0 ? x / f[i] : x;
    out[i] = x;
  }
  const steps = [];
  if (bias) steps.push('bias');
  if (dark) steps.push(df === 1 ? 'dark' : `dark ×${+df.toPrecision(4)}`);
  if (flat) steps.push('flat');
  return { data: out, steps, darkFactor: df };
}
