/**
 * Image statistics and display-limit algorithms (min/max, percentiles, zscale).
 * No DOM dependencies.
 */

/**
 * @typedef {Object} ImageStats
 * @property {number} min
 * @property {number} max
 * @property {number} mean
 * @property {number} std
 * @property {number} count     Number of finite pixels
 * @property {number} nanCount  Number of NaN / infinite pixels
 * @property {Float64Array} sample  Sorted sample of finite pixel values
 */

/**
 * @param {Float32Array} data
 * @param {number} [maxSamples=200000]  Size of the sorted sample used for percentiles
 * @returns {ImageStats}
 */
export function computeStats(data, maxSamples = 200000) {
  let min = Infinity;
  let max = -Infinity;
  let mean = 0;
  let m2 = 0;
  let count = 0;

  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v !== v || v === Infinity || v === -Infinity) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    count++;
    const d = v - mean; // Welford's online algorithm
    mean += d / count;
    m2 += d * (v - mean);
  }

  const stride = Math.max(1, Math.floor(data.length / maxSamples));
  const tmp = [];
  for (let i = 0; i < data.length; i += stride) {
    const v = data[i];
    if (v === v && v !== Infinity && v !== -Infinity) tmp.push(v);
  }
  const sample = Float64Array.from(tmp).sort();

  return {
    min: count ? min : NaN,
    max: count ? max : NaN,
    mean: count ? mean : NaN,
    std: count > 1 ? Math.sqrt(m2 / count) : 0,
    count,
    nanCount: data.length - count,
    sample,
  };
}

/**
 * Percentile of a sorted array with linear interpolation.
 * @param {ArrayLike<number>} sorted
 * @param {number} p  0-100
 */
export function percentile(sorted, p) {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = (Math.min(100, Math.max(0, p)) / 100) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * IRAF zscale algorithm (as implemented in astropy.visualization.ZScaleInterval).
 * Fits a line to the sorted sample, rejecting outliers, and uses its slope to
 * pick limits around the median.
 *
 * @param {ArrayLike<number>} sorted  Sorted finite values
 * @param {Object} [opts]
 * @returns {{min: number, max: number}}
 */
export function zscale(sorted, opts = {}) {
  const {
    nSamples = 1000,
    contrast = 0.25,
    maxReject = 0.5,
    minNpixels = 5,
    krej = 2.5,
    maxIterations = 5,
  } = opts;

  if (sorted.length === 0) return { min: NaN, max: NaN };

  // Even sub-sample of the (already sorted) values
  const npix = Math.min(nSamples, sorted.length);
  const s = new Float64Array(npix);
  for (let i = 0; i < npix; i++) {
    s[i] = sorted[Math.floor((i * (sorted.length - 1)) / Math.max(1, npix - 1))];
  }

  let vmin = s[0];
  let vmax = s[npix - 1];
  const minpix = Math.max(minNpixels, Math.floor(npix * maxReject));
  const ngrow = Math.max(1, Math.floor(npix * 0.01));
  let bad = new Uint8Array(npix);
  let ngood = npix;
  let lastNgood = npix + 1;
  let slope = 0;
  let intercept = 0;
  let fitted = false;

  for (let iter = 0; iter < maxIterations; iter++) {
    if (ngood >= lastNgood || ngood < minpix) break;

    // Least-squares line through the good points
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (let i = 0; i < npix; i++) {
      if (bad[i]) continue;
      sx += i; sy += s[i]; sxx += i * i; sxy += i * s[i]; n++;
    }
    const denom = n * sxx - sx * sx;
    slope = denom !== 0 ? (n * sxy - sx * sy) / denom : 0;
    intercept = (sy - slope * sx) / n;
    fitted = true;

    // Residual sigma over good points, then reject outliers
    let r2 = 0, rmean = 0;
    for (let i = 0; i < npix; i++) if (!bad[i]) rmean += s[i] - (intercept + slope * i);
    rmean /= n;
    for (let i = 0; i < npix; i++) {
      if (!bad[i]) { const r = s[i] - (intercept + slope * i) - rmean; r2 += r * r; }
    }
    const threshold = krej * Math.sqrt(r2 / n);

    const newBad = new Uint8Array(npix);
    const half = Math.floor(ngrow / 2);
    for (let i = 0; i < npix; i++) {
      const flat = s[i] - (intercept + slope * i);
      if (bad[i] || flat < -threshold || flat > threshold) {
        // Grow the rejected region by ngrow pixels
        for (let j = Math.max(0, i - half); j <= Math.min(npix - 1, i + ngrow - 1 - half); j++) newBad[j] = 1;
      }
    }
    bad = newBad;
    lastNgood = ngood;
    ngood = npix - bad.reduce((a, b) => a + b, 0);
  }

  if (fitted && ngood >= minpix) {
    if (contrast > 0) slope /= contrast;
    const center = Math.floor((npix - 1) / 2);
    const median = percentile(s, 50);
    vmin = Math.max(vmin, median - (center - 1) * slope);
    vmax = Math.min(vmax, median + (npix - center) * slope);
  }
  return { min: vmin, max: vmax };
}

/** Display-limit modes offered in the UI. */
export const LIMIT_MODES = {
  zscale: 'zscale',
  minmax: 'Min / max',
  '99.5': '99.5%',
  '99': '99%',
  '98': '98%',
  '95': '95%',
  '90': '90%',
  manual: 'Manual',
};

/**
 * Compute display limits for a mode from {@link LIMIT_MODES}.
 * @param {ImageStats} stats
 * @param {string} mode
 * @returns {{min: number, max: number}}
 */
export function computeLimits(stats, mode) {
  let limits;
  const q = Number(mode);
  if (mode === 'minmax') limits = { min: stats.min, max: stats.max };
  else if (mode === 'zscale') limits = zscale(stats.sample);
  else if (Number.isFinite(q)) {
    const lo = (100 - q) / 2;
    limits = { min: percentile(stats.sample, lo), max: percentile(stats.sample, 100 - lo) };
  } else limits = { min: stats.min, max: stats.max };

  // Sparse images (X-ray counts, masks) are mostly one value, so the limits can
  // collapse to a single number. Fall back to the pixels that carry signal.
  if (!(limits.max > limits.min) && stats.max > stats.min) {
    const floor = limits.min;
    const signal = stats.sample.filter((v) => v > floor);
    const top = signal.length ? percentile(signal, Number.isFinite(q) ? Math.min(99.9, q) : 99.5) : stats.max;
    limits = { min: Math.min(floor, stats.max), max: top > floor ? top : stats.max };
  }
  return limits;
}

/**
 * Histogram of finite values in [lo, hi].
 * @param {Float32Array} data
 * @param {number} lo
 * @param {number} hi
 * @param {number} [bins=256]
 * @returns {{counts: Uint32Array, lo: number, hi: number}}
 */
export function computeHistogram(data, lo, hi, bins = 256) {
  const counts = new Uint32Array(bins);
  const range = hi - lo;
  if (!(range > 0)) return { counts, lo, hi };
  const k = bins / range;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v < lo || v > hi || v !== v) continue;
    let b = ((v - lo) * k) | 0;
    if (b >= bins) b = bins - 1;
    counts[b]++;
  }
  return { counts, lo, hi };
}
