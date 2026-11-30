/**
 * Long-slit extraction: trace the spectrum along the slit, subtract the sky,
 * and extract a 1-D spectrum by summing the aperture or by optimal
 * (profile-weighted) extraction (Horne 1986, PASP 98, 609), with errors from a
 * CCD noise model. No DOM dependencies (tested in tests/spectrum.test.mjs).
 *
 * Coordinates: d = pixel along the dispersion (0-based), s = pixel along the
 * slit (0-based); pixel s covers s − 0.5 … s + 0.5. The trace gives the
 * spectrum's center c(d) in s. Aperture and sky limits are offsets from c(d).
 */

import { polyfit, polyFrom } from './polyfit.js';

/**
 * @typedef {import('./spectrum.js').Frame2D} Frame2D
 *
 * @typedef {Object} Trace
 * @property {Float64Array} center   c(d) for every column
 * @property {{d: number, c: number, used: boolean}[]} points  measured centers
 * @property {number} order
 * @property {number} rms
 * @property {Object} fit             polynomial (see polyfit.js)
 *
 * @typedef {Object} ExtractOptions
 * @property {number} lower           aperture: rows below the center (> 0)
 * @property {number} upper           aperture: rows above the center (> 0)
 * @property {'none'|'median'|'linear'} [sky='median']  sky fit across the slit, column by column
 * @property {number} [skyInner=8]    sky bands start this far from the center (both sides)
 * @property {number} [skyOuter=20]   … and end this far
 * @property {'sum'|'optimal'} [method='sum']
 * @property {number} [gain=1]        e-/ADU
 * @property {number} [readNoise=0]   e-
 * @property {number} [bias=0]        ADU, subtracted only for the noise model
 * @property {Float32Array|Float64Array|null} [variance]  the frame's variance image (a VARIANCE extension, as Frame calibration
 *   writes), laid out as frame.data: when given, each pixel's noise is taken from it instead of from the gain and read noise
 */

/** The value at (s, d). */
export function pixel(frame, s, d) {
  return frame.dispAxis === 1 ? frame.data[s * frame.width + d] : frame.data[d * frame.width + s];
}

export const nDispOf = (f) => (f.dispAxis === 1 ? f.width : f.height);
export const nSpatOf = (f) => (f.dispAxis === 1 ? f.height : f.width);

function median(a) {
  const v = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/**
 * Follow the spectrum along the dispersion: in bins of columns, find the
 * profile's peak near `center` and its centroid, then fit a polynomial c(d).
 * @param {Frame2D} frame
 * @param {Object} opts
 * @param {number} opts.center        starting guess (spatial pixel)
 * @param {number} [opts.halfWidth=5] centroid window half-width (pixels)
 * @param {number} [opts.search=10]   how far from the guess to look for the peak
 * @param {number} [opts.order=2]
 * @param {number} [opts.bins]        number of column bins (default about 40)
 * @returns {Trace}
 */
export function traceSpectrum(frame, { center, halfWidth = 5, search = 10, order = 2, bins } = {}) {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  const nb = Math.max(4, Math.min(nD, bins ?? Math.min(60, Math.max(8, Math.floor(nD / 25)))));
  const points = [];
  const col = new Array(0);
  for (let b = 0; b < nb; b++) {
    const d0 = Math.floor((b * nD) / nb), d1 = Math.floor(((b + 1) * nD) / nb);
    // Median profile of the bin's columns
    const prof = new Float64Array(nS);
    for (let s = 0; s < nS; s++) {
      col.length = 0;
      for (let d = d0; d < d1; d++) col.push(pixel(frame, s, d));
      prof[s] = median(col);
    }
    const bg = median(Array.from(prof));
    const noise = 1.4826 * median(Array.from(prof, (v) => Math.abs(v - bg))) || 1e-9;
    const lo = Math.max(0, Math.floor(center - search)), hi = Math.min(nS - 1, Math.ceil(center + search));
    let pk = lo;
    for (let s = lo; s <= hi; s++) if (prof[s] > prof[pk]) pk = s;
    if (!(prof[pk] - bg > 3 * noise)) continue;
    let sw = 0, sx = 0;
    for (let s = Math.max(0, pk - halfWidth); s <= Math.min(nS - 1, pk + halfWidth); s++) {
      const w = prof[s] - bg;
      if (w > 0 && Number.isFinite(w)) { sw += w; sx += w * s; }
    }
    if (sw > 0) points.push({ d: (d0 + d1 - 1) / 2, c: sx / sw, used: true });
  }
  const center0 = Float64Array.from({ length: nD }, () => center);
  if (points.length < 2) return { center: center0, points, order: 0, rms: NaN, fit: { coeffs: [center], xmid: 0, xhalf: 1, order: 0 } };
  const ord = Math.min(order, points.length - 1);
  const fit = polyfit(points.map((p) => p.d), points.map((p) => p.c), ord, { reject: 3, range: [0, nD - 1] });
  fit.used.forEach((u, i) => { points[i].used = u; });
  const c = Float64Array.from({ length: nD }, (_, d) => fit.evaluate(d));
  return { center: c, points, order: ord, rms: fit.rms, fit: { coeffs: fit.coeffs, xmid: fit.xmid, xhalf: fit.xhalf, order: ord } };
}

/** A trace at a fixed row (no tracing). */
export function flatTrace(frame, center) {
  return { center: Float64Array.from({ length: nDispOf(frame) }, () => center), points: [], order: 0, rms: NaN, fit: { coeffs: [center], xmid: 0, xhalf: 1, order: 0 } };
}

/** Rebuild a trace's centers from its fit (e.g. for a frame with the same size). */
export function traceFromFit(fit, nD) {
  const p = polyFrom(fit);
  return Float64Array.from({ length: nD }, (_, d) => p.evaluate(d));
}

/** Overlap of pixel s (s − ½ … s + ½) with the interval a … b. */
const overlap = (s, a, b) => Math.max(0, Math.min(s + 0.5, b) - Math.max(s - 0.5, a));

/**
 * The sky across the slit in one column, fitted to the sky bands.
 * @returns {{at: (s: number) => number, varMean: number, n: number}}
 */
function skyFit(frame, d, c, opts) {
  if (opts.sky === 'none') return { at: () => 0, varMean: 0, n: 0 };
  const nS = nSpatOf(frame);
  const xs = [], ys = [];
  for (let s = Math.max(0, Math.ceil(c - opts.skyOuter)); s <= Math.min(nS - 1, Math.floor(c + opts.skyOuter)); s++) {
    const off = Math.abs(s - c);
    if (off < opts.skyInner) continue;
    const v = pixel(frame, s, d);
    if (Number.isFinite(v)) { xs.push(s - c); ys.push(v); }
  }
  if (!ys.length) return { at: () => 0, varMean: 0, n: 0 };
  if (opts.sky === 'linear' && ys.length >= 4) {
    const f = polyfit(xs, ys, 1, { reject: 3, range: [-opts.skyOuter, opts.skyOuter] });
    const n = f.used.filter(Boolean).length;
    return { at: (s) => f.evaluate(s - c), varMean: (f.rms ** 2) / Math.max(1, n), n };
  }
  // Median, with a 3σ clip of cosmic rays and stars in the bands
  const m = median(ys);
  const mad = 1.4826 * median(ys.map((v) => Math.abs(v - m)));
  const kept = mad > 0 ? ys.filter((v) => Math.abs(v - m) <= 3 * mad) : ys;
  const mm = median(kept);
  let ss = 0;
  for (const v of kept) ss += (v - mm) ** 2;
  const sd2 = kept.length > 1 ? ss / (kept.length - 1) : 0;
  // The median of n points scatters about π/2 times the mean's variance
  return { at: () => mm, varMean: (1.571 * sd2) / kept.length, n: kept.length };
}

/**
 * Extract a 1-D spectrum.
 * @param {Frame2D} frame
 * @param {Float64Array} center  trace c(d)
 * @param {ExtractOptions} options
 * @returns {{flux: Float64Array, error: Float64Array, sky: Float64Array, rejected: number, fromVariance: boolean}}
 *   fromVariance: the errors came from the variance image
 *   sky: the sky that was subtracted, summed over the aperture
 */
export function extractSpectrum(frame, center, options) {
  const o = { sky: 'median', skyInner: 8, skyOuter: 20, method: 'sum', gain: 1, readNoise: 0, bias: 0, ...options };
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  const g = o.gain > 0 ? o.gain : 1;
  const rn2 = (o.readNoise / g) ** 2; // read noise² in ADU²
  const variance = (v) => Math.max(v - o.bias, 0) / g + rn2;
  // The variance image, as Mira MX's photometry uses it: each pixel's own variance (photon noise, read noise and the
  // noise the master bias, dark and flat added), which after the division by a flat is better than gain and read noise
  const vimg = o.variance && o.variance.length === frame.data.length ? o.variance : null;
  const pixVar = (s, d) => { const v = frame.dispAxis === 1 ? vimg[s * frame.width + d] : vimg[d * frame.width + s]; return Number.isFinite(v) && v >= 0 ? v : NaN; };
  const flux = new Float64Array(nD), error = new Float64Array(nD), sky = new Float64Array(nD);

  // Aperture pixels of each column, with the fraction of each inside it
  const apPixels = (c) => {
    const a = c - o.lower, b = c + o.upper;
    const out = [];
    for (let s = Math.max(0, Math.floor(a + 0.5)); s <= Math.min(nS - 1, Math.ceil(b - 0.5)); s++) {
      const w = overlap(s, a, b);
      if (w > 0) out.push([s, w]);
    }
    return out;
  };

  let profile = null;
  if (o.method === 'optimal') profile = buildProfile(frame, center, o, apPixels);

  let rejected = 0;
  for (let d = 0; d < nD; d++) {
    const c = center[d];
    const sk = skyFit(frame, d, c, o);
    const pix = apPixels(c);
    let skySum = 0, width = 0;
    for (const [s, w] of pix) { skySum += w * sk.at(s); width += w; }
    sky[d] = skySum;
    if (!pix.length) { flux[d] = error[d] = NaN; continue; }

    if (!profile) {
      let f = 0, v = 0, good = 0;
      for (const [s, w] of pix) {
        const D = pixel(frame, s, d);
        if (!Number.isFinite(D)) continue;
        const vp = vimg ? pixVar(s, d) : variance(D);
        if (!Number.isFinite(vp)) continue;
        f += w * (D - sk.at(s));
        v += w * w * vp;
        good += w;
      }
      // Blank pixels: scale up from the good part of the aperture
      if (good <= 0) { flux[d] = error[d] = NaN; continue; }
      const k = width / good;
      flux[d] = f * k;
      error[d] = Math.sqrt(v * k * k + width * width * sk.varMean);
      continue;
    }

    // Optimal extraction: whole pixels whose centers are in the aperture
    const P = profile(d); // Map s → weight, sums to 1 over the aperture
    const S = [], Dv = [], Pv = [], Vi = [];
    for (const [s] of pix) {
      const p = P.get(s);
      const D = pixel(frame, s, d);
      if (p === undefined || !Number.isFinite(D)) continue;
      const vp = vimg ? pixVar(s, d) : 0;
      if (!Number.isFinite(vp)) continue;
      S.push(sk.at(s)); Dv.push(D); Pv.push(p); Vi.push(vp);
    }
    // Each pixel's variance: from the variance image, or from the model (Horne 1986) and the gain and read noise
    const varAt = (k) => (vimg ? Vi[k] : variance(f * Pv[k] + S[k]));
    const use = Pv.map(() => true);
    let f = 0, varF = NaN;
    for (let it = 0; it < 4; it++) {
      // First pass: a plain sum as the starting estimate
      if (it === 0) { f = 0; for (let k = 0; k < Dv.length; k++) f += Dv[k] - S[k]; }
      let num = 0, den = 0;
      const V = Dv.map((_, k) => varAt(k));
      for (let k = 0; k < Dv.length; k++) if (use[k] && V[k] > 0) { num += (Pv[k] * (Dv[k] - S[k])) / V[k]; den += (Pv[k] * Pv[k]) / V[k]; }
      if (!(den > 0)) { f = NaN; break; }
      f = num / den;
      varF = 1 / den;
      // Reject the worst pixel more than 5σ from the model (a cosmic ray)
      let worst = -1, worstZ = 25;
      for (let k = 0; k < Dv.length; k++) {
        if (!use[k]) continue;
        const z = (Dv[k] - S[k] - f * Pv[k]) ** 2 / varAt(k);
        if (z > worstZ) { worstZ = z; worst = k; }
      }
      if (worst < 0) break;
      use[worst] = false;
      rejected++;
    }
    flux[d] = f;
    error[d] = Math.sqrt(varF + width * width * sk.varMean);
  }
  return { flux, error, sky, rejected, fromVariance: !!vimg };
}

/**
 * The spatial profile for optimal extraction: the sky-subtracted aperture
 * pixels of each column as fractions of the column's total, smoothed along
 * the dispersion for each slit pixel (running mean over 21 columns), negatives set to zero.
 * @returns {(d: number) => Map<number, number>}
 */
function buildProfile(frame, center, o, apPixels) {
  const nD = nDispOf(frame);
  // Fractions for each slit pixel s, smoothed along the dispersion (Horne's
  // approach: the trace drifts slowly, so each pixel's share changes slowly)
  const offs = new Map(); // s → Float64Array(nD)
  for (let d = 0; d < nD; d++) {
    const c = center[d], sk = skyFit(frame, d, c, o);
    const pix = apPixels(c);
    let tot = 0;
    const vals = [];
    for (const [s] of pix) { const v = pixel(frame, s, d) - sk.at(s); vals.push([s, v]); if (Number.isFinite(v)) tot += v; }
    for (const [s, v] of vals) {
      const k = s;
      if (!offs.has(k)) offs.set(k, new Float64Array(nD).fill(NaN));
      offs.get(k)[d] = tot > 0 && Number.isFinite(v) ? v / tot : NaN;
    }
  }
  const half = 10;
  const smoothed = new Map();
  for (const [k, arr] of offs) {
    const out = new Float64Array(nD);
    // Running mean via prefix sums, skipping blanks
    const ps = new Float64Array(nD + 1), pc = new Float64Array(nD + 1);
    for (let d = 0; d < nD; d++) { const ok = Number.isFinite(arr[d]); ps[d + 1] = ps[d] + (ok ? arr[d] : 0); pc[d + 1] = pc[d] + (ok ? 1 : 0); }
    for (let d = 0; d < nD; d++) {
      const a = Math.max(0, d - half), b = Math.min(nD, d + half + 1);
      const n = pc[b] - pc[a];
      out[d] = n ? Math.max(0, (ps[b] - ps[a]) / n) : 0;
    }
    smoothed.set(k, out);
  }
  return (d) => {
    const c = center[d], m = new Map();
    let tot = 0;
    for (const [s] of apPixels(c)) {
      const p = smoothed.get(s)?.[d] ?? 0;
      m.set(s, p); tot += p;
    }
    if (tot > 0) for (const [s, p] of m) m.set(s, p / tot);
    else for (const [s] of m) m.set(s, 1 / m.size);
    return m;
  };
}

/**
 * Detector settings from header keywords, with fallbacks.
 * @param {import('./fits-parser.js').FITSHeader} h
 */
export function detectorFromHeader(h) {
  const num = (...keys) => { for (const k of keys) { const v = Number(h.get(k)); if (Number.isFinite(v)) return v; } return undefined; };
  return {
    gain: num('GAIN', 'EGAIN', 'CCDGAIN') ?? 1,
    readNoise: num('RDNOISE', 'READNOIS', 'RON', 'READNOISE') ?? 0,
    bias: num('BIASLEV', 'BIAS', 'PEDESTAL') ?? 0,
  };
}
