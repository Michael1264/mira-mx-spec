/**
 * image-combine.js – combine and calibrate images a strip of rows at a time.
 *
 * Calibration frames (bias, dark, flat) and science images are read from
 * their files in strips: for each band of rows, the same rows of every frame
 * (and of any master frames being applied) are read, corrected, combined
 * pixel by pixel, and released before the next band is read. Memory therefore
 * grows with the number of frames times the strip height, not with the
 * number of frames times the image size, and the strip height is chosen from
 * a memory budget.
 *
 * Nothing here touches the page: a frame source is any object with
 * `width`, `height` and an async `read(y0, y1)` returning rows y0 to y1 − 1
 * as a Float32Array, or a Float64Array for 64-bit values (with `wide` true;
 * pixels.js), so the same code works on files, on images already in memory,
 * and in the unit tests. Results keep the precision of the frames.
 *
 * The statistics are the standard ones: the mean; the median; and
 * sigma-clipped versions of both, where values further than k·σ from the
 * median are rejected and the clipping is repeated until nothing more is
 * rejected. With only a handful of frames, σ estimated from one pixel's
 * values alone is too uncertain (a 3σ clip of nine Gaussian values would
 * throw away about 5% of good data), so σ is the larger of two estimates:
 * the pixel's own robust spread (1.4826 × its median absolute deviation,
 * which a single cosmic ray cannot inflate) and the typical noise of the
 * frames (the median over many pixels of their sample variances, corrected
 * for the median of a χ² distribution), measured once on bands of rows
 * spread over the image so that the result does not depend on the strip
 * height. The first follows pixels that are
 * noisier than the rest, such as hot pixels; the second keeps good values
 * from being rejected by chance (about 0.2–0.4% of them for 5–15 frames).
 */

import { pixelArray, widest, isWide } from './pixels.js';
import { readHduRows, scanFITSHeaders, parseFITS, imageShape, planePrecision } from './fits-parser.js';
import { maybeDecompress, needsConverting } from './io.js';
import { winsorizedClip, esdReject } from './rejection.js';
import { combinePool } from './combine-pool.js';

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

/** Default memory budget for the pixel data held at once (bytes). */
export const DEFAULT_BUDGET = 192 * 1024 * 1024;

/**
 * Rows per strip so that `planes` strips of `width` 32-bit pixels fit in the budget.
 * @param {number} width
 * @param {number} height
 * @param {number} planes  strips held at once (frames + masters + output)
 * @param {number} [budget]
 */
export function rowsPerStrip(width, height, planes, budget = DEFAULT_BUDGET) {
  const rows = Math.floor(budget / (Math.max(1, width) * 4 * Math.max(1, planes)));
  return Math.max(1, Math.min(height, rows));
}

/** Sort the first n entries of a Float32Array in place (insertion sort: n is small); w, when given, is reordered with v. */
function sortSmall(v, n, w = null) {
  for (let i = 1; i < n; i++) {
    const x = v[i], y = w ? w[i] : 0;
    let j = i - 1;
    while (j >= 0 && v[j] > x) { v[j + 1] = v[j]; if (w) w[j + 1] = w[j]; j--; }
    v[j + 1] = x;
    if (w) w[j + 1] = y;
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
 * @param {string} method  a key of COMBINE_METHODS
 * @param {{sigma?: number, low?: number, high?: number, iterations?: number, noise?: number, dev?: Float32Array, w?: Float32Array}} [opts]
 *   noise: the typical σ of one value (see {@link stripNoise}); clipping uses at least this;
 *   w: the variance of each value (reordered with v): the result then has the variance of the combined value
 * @returns {{value: number, kept: number, variance?: number}}
 */
export function combineValues(v, n, method, opts = {}) {
  const w = opts.w ?? null;
  if (n === 0) return { value: NaN, kept: 0, variance: NaN };
  if (method === 'mean') {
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
    let s = 0, sv = 0;
    for (let i = 0; i < n; i++) if (keep[i]) { s += v[i]; if (w) sv += w[i]; }
    return { value: kept ? s / kept : NaN, kept, ...(w ? { variance: kept ? sv / (kept * kept) : NaN } : {}) };
  }
  sortSmall(v, n, w);
  if (method === 'median') return { value: sortedMedian(v, 0, n), kept: n, ...(w ? { variance: keptVariance(w, 0, n, true) } : {}) };

  // Sigma clipping on the sorted values: the kept values are always a run v[lo..hi)
  const low = opts.low ?? opts.sigma ?? 3;
  const high = opts.high ?? opts.sigma ?? 3;
  const iterations = opts.iterations ?? 5;
  const minKeep = Math.max(1, Math.ceil(n / 2));
  const dev = opts.dev && opts.dev.length >= n ? opts.dev : new (pixelArray(v))(n);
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
  let s = 0;
  for (let i = lo; i < hi; i++) s += v[i];
  return { value: s / (hi - lo), kept: hi - lo, ...vr };
}

/**
 * Combine a strip of pixels across frames: pixel i of the result from pixel i of every strip (non-finite values left
 * out), by combineValues. The per-pixel work of combineFrames, kept apart so that background workers
 * (combine-worker.js) can each do part of a strip with exactly the same numbers.
 * @param {(Float32Array|Float64Array)[]} strips  one per frame, the same length
 * @param {Float32Array[]|null} vstrips  each value's variance, or null
 * @param {string} method
 * @param {{sigma?: number, low?: number, high?: number, iterations?: number, noise?: number}} opts
 * @returns {{out: Float32Array|Float64Array, vout: Float32Array|null, rejected: number, empty: number}}
 */
export function combineStrip(strips, vstrips, method, opts) {
  const n = strips.length, len = n ? strips[0].length : 0;
  const Values = widest(...strips);
  const out = new Values(len), vout = vstrips ? new Float32Array(len) : null;
  const v = new Values(n), w = vstrips ? new Float32Array(n) : null;
  const copts = { sigma: opts.sigma, low: opts.low, high: opts.high, iterations: opts.iterations, noise: opts.noise, dev: new Values(n), w, keepFlags: new Uint8Array(n), work: new Float64Array(n) };
  let rejected = 0, empty = 0;
  for (let i = 0; i < len; i++) {
    let k = 0;
    for (let j = 0; j < n; j++) {
      const x = strips[j][i];
      if (x === x && x !== Infinity && x !== -Infinity) { if (w) w[k] = vstrips[j][i]; v[k++] = x; }
    }
    const r = combineValues(v, k, method, copts);
    out[i] = r.value;
    if (vout) vout[i] = r.variance;
    if (k === 0) empty++;
    rejected += k - r.kept;
  }
  return { out, vout, rejected, empty };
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

/**
 * The typical noise σ of one frame's corrected values, from {@link stripNoise}
 * on up to eight bands of eight rows spread evenly over the image (so only a
 * few rows of each frame are read).
 * @param {CalibratedFrame[]} frames
 * @param {Object} [opts]  saturation, minDivisor as for combineFrames
 */
export async function estimateNoise(frames, opts = {}) {
  if (frames.length < 3) return 0;
  const { height } = checkSizes(frames);
  const bands = Math.min(8, Math.ceil(height / 8));
  const all = frames.map(() => []);
  for (let b = 0; b < bands; b++) {
    const y0 = Math.floor(((b + 0.5) * height) / bands - 4);
    const a = Math.max(0, y0), z = Math.min(height, a + 8);
    const cache = new Map();
    for (const [j, f] of frames.entries()) all[j].push(await correctedRows(f, a, z, cache, opts));
  }
  const strips = all.map((parts) => {
    const out = new Float32Array(parts.reduce((t, p) => t + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  });
  return stripNoise(strips);
}

/**
 * A frame source reading an image HDU from a file (File or Blob) in strips.
 * @param {Blob} blob
 * @param {import('./fits-parser.js').HDU} hdu
 * @param {number} [plane=0]
 */
export function fileSource(blob, hdu, plane = 0) {
  const { width, height } = imageShape(hdu);
  return {
    width,
    height,
    hdu,
    wide: planePrecision(hdu) === 64, // its rows are 64-bit (fits-parser.js planePrecision)
    read: async (y0, y1) => (await readHduRows(blob, hdu, y0, y1, plane)).data,
  };
}

/** A frame source for an image already in memory (rows of `width` pixels). */
export function arraySource(data, width, height) {
  return { width, height, wide: isWide(data), read: async (y0, y1) => data.slice(y0 * width, y1 * width) };
}

/**
 * The image HDUs of a FITS file, read from its headers only. A gzipped file
 * cannot be read in parts, so it is decompressed once into a new Blob (which
 * the browser may keep on disk) and that is read in strips instead.
 * @param {Blob} file
 * @param {string} [name]  the file's name (camera raw files are known by it)
 * @returns {Promise<{blob: Blob, hdus: import('./fits-parser.js').HDU[]}>}
 */
export async function openImageFile(file, name = file.name ?? '') {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (needsConverting(head, name)) {
    // A TIFF, XISF or camera raw image is turned into FITS (tiff.js, xisf.js, raw.js), whole, and that is read in strips
    const raw = await maybeDecompress(await file.arrayBuffer(), name);
    const blob = new Blob([raw]);
    return { blob, hdus: parseFITS(raw).hdus.filter((h) => h.isImage) };
  }
  return { blob: file, hdus: (await scanFITSHeaders(file)).filter((h) => h.isImage) };
}

/**
 * @typedef {Object} CalibratedFrame
 * @property {{width:number,height:number,read:(y0:number,y1:number)=>Promise<Float32Array>}} source
 * @property {Array<{source: object, factor?: number}>} [subtract]  masters to subtract, each times factor (default 1)
 * @property {object} [divide]    a master flat to divide by
 * @property {number} [scale=1]   multiply by this after the corrections (normalization)
 * @property {number} [offset=0]  then add this
 * @property {{gain: number, readNoise: number, noSignal?: boolean}} [noise]  for the variance: gain (e⁻/ADU) and read noise (e⁻) of the raw frame
 *   (noSignal: a bias frame, whose counts are all bias level, has read noise only)
 * @property {object} [variance]  for the variance: a source of the frame's own variance (instead of noise)
 * @property {object} [divideVariance]  the variance of the flat divided by
 * @property {{source: object, exptime: number, center?: number}} [shutter]  a shutter map δt (seconds per pixel): after the
 *   subtractions, each value is multiplied by (t + c)/(t + c + δt), t the exposure time and c the center's own extra
 *   exposure when the map is relative to the center (0 for an absolute map)
 * @property {{source: object, factor: number}} [fringe]  a fringe frame, subtracted times factor after the flat
 *
 * With the variance asked for, each subtract entry may have a `variance`
 * source (the master's variance, added times factor²) and `poisson: true`
 * when its counts are part of the signal (a dark, whose dark current is
 * photon-like noise): the frame's own variance is then
 * max(signal, 0)/gain + (readNoise/gain)², signal being the frame less the
 * subtracted masters that are not marked poisson (the bias), in ADU.
 */

/**
 * Read the rows of a frame and apply its corrections, sharing master strips
 * between frames. With `vout` (an array of the strip's length), the
 * variance of each corrected value is written there (see CalibratedFrame).
 */
async function correctedRows(frame, y0, y1, cache, opts, vout = null) {
  const rows = await frame.source.read(y0, y1);
  const masterRows = async (src) => {
    if (!cache.has(src)) cache.set(src, src.read(y0, y1));
    return cache.get(src);
  };
  const sat = opts.saturation;
  if (Number.isFinite(sat)) for (let i = 0; i < rows.length; i++) if (rows[i] >= sat) rows[i] = NaN;
  // The variance: the frame's own (given, or from its counts), then the masters'
  let pois = null;
  if (vout) {
    if (frame.variance) vout.set(await masterRows(frame.variance));
    else if (!frame.noise) vout.fill(NaN);
    else pois = new Float32Array(rows.length);
  }
  for (const { source, factor = 1, variance, poisson } of frame.subtract || []) {
    const m = await masterRows(source);
    for (let i = 0; i < rows.length; i++) rows[i] -= factor * m[i];
    if (pois && poisson) for (let i = 0; i < rows.length; i++) pois[i] += factor * m[i];
    if (vout && !frame.variance) {
      if (variance) { const mv = await masterRows(variance); const f2 = factor * factor; for (let i = 0; i < rows.length; i++) vout[i] += f2 * mv[i]; }
    }
  }
  if (pois) {
    // The raw counts' own noise, once the bias is removed: Poisson in electrons, and the read noise
    const { gain, readNoise, noSignal } = frame.noise;
    const rn2 = (readNoise / gain) ** 2;
    // vout so far holds the masters' variances; add the frame's own (a bias frame's counts are all bias level: read noise only)
    for (let i = 0; i < rows.length; i++) { const sig = noSignal ? 0 : rows[i] + pois[i]; vout[i] += (sig > 0 ? sig / gain : 0) + rn2; }
  }
  if (frame.shutter) {
    // Each pixel was exposed for t + δt, not t (the shutter's opening and closing)
    // (c: the center's own extra exposure, for a map relative to the center, so the center keeps its level)
    const d = await masterRows(frame.shutter.source);
    const t = frame.shutter.exptime, c = frame.shutter.center ?? 0;
    for (let i = 0; i < rows.length; i++) {
      const e = t + c + d[i];
      if (e > 0) { const k = (t + c) / e; rows[i] *= k; if (vout) vout[i] *= k * k; } else { rows[i] = NaN; if (vout) vout[i] = NaN; }
    }
  }
  if (frame.divide) {
    const f = await masterRows(frame.divide);
    const fv = vout && frame.divideVariance ? await masterRows(frame.divideVariance) : null;
    const min = opts.minDivisor ?? 0;
    for (let i = 0; i < rows.length; i++) {
      if (f[i] > min) {
        const c = rows[i] / f[i];
        if (vout) vout[i] = (vout[i] + (fv ? c * c * fv[i] : 0)) / (f[i] * f[i]);
        rows[i] = c;
      } else { rows[i] = NaN; if (vout) vout[i] = NaN; }
    }
  }
  if (frame.fringe) {
    // Fringes are light added to the image (night-sky lines interfering in the detector): subtracted, scaled to this image
    const f = await masterRows(frame.fringe.source);
    const a = frame.fringe.factor;
    for (let i = 0; i < rows.length; i++) if (f[i] === f[i]) rows[i] -= a * f[i];
  }
  const scale = frame.scale ?? 1;
  const offset = frame.offset ?? 0;
  if (scale !== 1 || offset !== 0) for (let i = 0; i < rows.length; i++) rows[i] = rows[i] * scale + offset;
  if (vout) {
    const s2 = scale * scale;
    for (let i = 0; i < rows.length; i++) vout[i] = rows[i] === rows[i] ? vout[i] * s2 : NaN;
  }
  return rows;
}

/**
 * A calibrated frame as a frame source: its rows read with all its
 * corrections applied (masters read again for each strip asked for).
 * @param {CalibratedFrame} frame
 * @param {{saturation?: number, minDivisor?: number}} [opts]
 */
export function correctedSource(frame, opts = {}) {
  checkSizes([frame]);
  return { width: frame.source.width, height: frame.source.height, wide: !!frame.source.wide, read: (y0, y1) => correctedRows(frame, y0, y1, new Map(), opts) };
}

function checkSizes(frames) {
  const { width, height } = frames[0].source;
  for (const f of frames) {
    const srcs = [f.source, ...(f.subtract || []).flatMap((s) => [s.source, ...(s.variance ? [s.variance] : [])]), ...(f.divide ? [f.divide] : []), ...(f.variance ? [f.variance] : []), ...(f.divideVariance ? [f.divideVariance] : []), ...(f.shutter ? [f.shutter.source] : []), ...(f.fringe ? [f.fringe.source] : [])];
    for (const s of srcs) {
      if (s.width !== width || s.height !== height) {
        throw new Error(`Image sizes differ: ${s.width}×${s.height} and ${width}×${height}.`);
      }
    }
  }
  return { width, height };
}

/** The distinct master sources used by a set of frames. */
function masterCount(frames) {
  const set = new Set();
  for (const f of frames) {
    for (const s of f.subtract || []) { set.add(s.source); if (s.variance) set.add(s.variance); }
    if (f.divide) set.add(f.divide);
    if (f.variance) set.add(f.variance);
    if (f.divideVariance) set.add(f.divideVariance);
  }
  return set.size;
}

/**
 * Combine frames pixel by pixel, a strip of rows at a time, after applying
 * each frame's corrections. With one frame and the mean, this calibrates a
 * single image.
 *
 * @param {CalibratedFrame[]} frames
 * @param {Object} [opts]
 * @param {string} [opts.method='median']  a key of COMBINE_METHODS
 * @param {number} [opts.sigma=3]  clipping limit (or opts.low / opts.high)
 * @param {number} [opts.iterations=5]
 * @param {number} [opts.noise]  typical σ of one value for clipping (default: {@link estimateNoise})
 * @param {number} [opts.saturation]  raw values at or above this are left out
 * @param {number} [opts.minDivisor=0]  where the flat is at or below this the result is NaN
 * @param {number} [opts.budget]  bytes of pixel data to hold at once
 * @param {number} [opts.rows]  rows per strip (overrides the budget)
 * @param {boolean} [opts.keep=true]  return the whole combined image
 * @param {boolean} [opts.variance=false]  also make the variance of each combined pixel (from each frame's noise or
 *   variance and its masters' variances; see CalibratedFrame), returned as `variance` and passed to onStrip
 * @param {(y0:number, rows:Float32Array, vrows?:Float32Array)=>void|Promise<void>} [opts.onStrip]  each combined strip, in order
 * @param {(done:number)=>void} [opts.onProgress]  fraction done
 * @returns {Promise<{data: Float32Array|null, variance: Float32Array|null, width: number, height: number, rows: number, rejected: number, empty: number, noise: number}>}
 *   rejected: values clipped; empty: pixels with no value left (NaN); noise: the
 *   typical σ of one value used for clipping (NaN when not clipping)
 */
export async function combineFrames(frames, opts = {}) {
  if (!frames.length) throw new Error('No frames to combine.');
  const { width, height } = checkSizes(frames);
  const method = opts.method || 'median';
  if (!COMBINE_METHODS[method]) throw new Error(`Unknown combine method '${method}'.`);
  const n = frames.length;
  const withVar = !!opts.variance;
  // (with background workers, the next strip is read while one is combined, and each is copied to them: three at once)
  const held = n > 1 && opts.workers !== false && combinePool() ? 3 : 1;
  const rows = opts.rows || rowsPerStrip(width, height, held * ((n + 1) * (withVar ? 2 : 1) + masterCount(frames)), opts.budget);
  const keep = opts.keep !== false;
  // The combined values have the precision of the frames' (64-bit when any frame's values are; pixels.js),
  // known from the first strip read; the variance is kept in 32 bits
  let Values = null, data = null;
  const vdata = keep && withVar ? new Float32Array(width * height) : null;
  const copts = { sigma: opts.sigma, low: opts.low, high: opts.high, iterations: opts.iterations };
  const clipping = isRejecting(method);
  copts.noise = clipping && n >= 3 ? (opts.noise ?? await estimateNoise(frames, opts)) : 0;
  let rejected = 0, empty = 0;

  // The rows of every frame for a strip, corrected
  const readStrip = async (y0, y1) => {
    const cache = new Map();
    const strips = [], vstrips = [];
    const len = (y1 - y0) * width;
    for (const f of frames) {
      const vs = withVar ? new Float32Array(len) : null;
      strips.push(await correctedRows(f, y0, y1, cache, opts, vs));
      if (vs) vstrips.push(vs);
    }
    cache.clear();
    return { strips, vstrips };
  };
  // With the background workers combining a strip, the page reads the next one meanwhile
  const pool = n > 1 && opts.workers !== false ? combinePool() : null;
  let ahead = null;
  for (let y0 = 0; y0 < height; y0 += rows) {
    const y1 = Math.min(height, y0 + rows);
    const len = (y1 - y0) * width;
    const { strips, vstrips } = await (ahead ?? readStrip(y0, y1));
    ahead = null;
    if (!Values) {
      Values = widest(...strips);
      if (keep) data = new Values(width * height);
    }
    let out, vout;
    if (n === 1) {
      out = new Values(len); out.set(strips[0]);
      vout = withVar ? Float32Array.from(vstrips[0]) : null;
    } else {
      // On every processor core where the page has background workers (combine-pool.js), else here: the same numbers
      const sent = pool?.combine(strips, withVar ? vstrips : null, method, copts);
      if (sent && y1 < height) { ahead = readStrip(y1, Math.min(height, y1 + rows)); ahead.catch(() => {}); }
      const r = (sent && await sent) || combineStrip(strips, withVar ? vstrips : null, method, copts);
      ({ out, vout } = r);
      rejected += r.rejected; empty += r.empty;
    }
    strips.length = 0; vstrips.length = 0;
    if (data) data.set(out, y0 * width);
    if (vdata) vdata.set(vout, y0 * width);
    if (opts.onStrip) await opts.onStrip(y0, out, vout ?? undefined);
    if (opts.onProgress) opts.onProgress(y1 / height);
  }
  return { data, variance: vdata, width, height, rows, rejected, empty, noise: copts.noise || NaN };
}

/**
 * A statistic of a region of a frame after its corrections, reading only the
 * rows of the region (for example the median of the central area of a flat,
 * used to normalize it).
 * @param {CalibratedFrame} frame
 * @param {{x0?: number, y0?: number, x1?: number, y1?: number}} [region]  default: the central half in each axis
 * @param {'median'|'mean'} [stat='median']
 * @param {Object} [opts]  saturation, minDivisor, budget as for combineFrames
 */
export async function frameStatistic(frame, region, stat = 'median', opts = {}) {
  const { width, height } = checkSizes([frame]);
  const r = region || {};
  const x0 = Math.max(0, Math.floor(r.x0 ?? width / 4));
  const x1 = Math.min(width, Math.ceil(r.x1 ?? (3 * width) / 4));
  const ry0 = Math.max(0, Math.floor(r.y0 ?? height / 4));
  const ry1 = Math.min(height, Math.ceil(r.y1 ?? (3 * height) / 4));
  if (x1 <= x0 || ry1 <= ry0) throw new Error('The region is empty.');
  const rows = opts.rows || rowsPerStrip(width, height, 2 + masterCount([frame]), opts.budget);
  let values = null; // (in the frame's precision: 64-bit for 64-bit values)
  let n = 0;
  let sum = 0;
  for (let y0 = ry0; y0 < ry1; y0 += rows) {
    const y1 = Math.min(ry1, y0 + rows);
    const strip = await correctedRows(frame, y0, y1, new Map(), opts);
    values ??= new (pixelArray(strip))((x1 - x0) * (ry1 - ry0));
    for (let y = 0; y < y1 - y0; y++) {
      for (let x = x0; x < x1; x++) {
        const val = strip[y * width + x];
        if (Number.isFinite(val)) { values[n++] = val; sum += val; }
      }
    }
  }
  if (!n) return NaN;
  if (stat === 'mean') return sum / n;
  const sorted = values.subarray(0, n).sort();
  return n % 2 ? sorted[n >> 1] : 0.5 * (sorted[(n >> 1) - 1] + sorted[n >> 1]);
}
