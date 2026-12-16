/**
 * Aperture profile and S/N: how wide to make a long-slit extraction aperture,
 * and where to put the sky bands, for the best signal-to-noise ratio.
 *
 * The frame is collapsed along the trace into one spatial profile: at each
 * offset x from the trace centre c(d) (in rows, sampled every STEP pixels),
 * the median over the columns of the value at c(d) + x (interpolated between
 * the rows). With the sky level B from the sky bands, the object's profile is
 * f(x) = profile(x) − B, and each pixel's variance v(x) comes from the frame's
 * variance image (collapsed the same way) or from the gain and read noise, as
 * extract.js has it. For an aperture from −L to +U (n = L + U pixels):
 *
 *   Sum:      S = ∫ f dx,  N² = ∫ v dx + n²·σ²_B
 *   Optimal:  N² = S² / ∫ (f²/v) dx + n²·σ²_B         (Horne 1986)
 *
 * where σ²_B is the variance of the sky level subtracted in each column:
 * 1.571·σ²_sky / n_sky for a median of n_sky sky pixels (1·… for a linear
 * fit), as extract.js estimates the errors it gives. S/N = S/N is per column of
 * the extracted spectrum (a typical column: the profile is a median).
 *
 * No DOM dependencies (tested in tests/aperture-snr.test.mjs).
 */

import { pixel, nDispOf, nSpatOf } from './extract.js';

/** Profile sampling along the slit, in pixels. */
export const STEP = 0.25;

function median(arr, n) {
  if (!n) return NaN;
  const a = arr.subarray ? arr.subarray(0, n).sort() : arr.slice(0, n).sort((x, y) => x - y);
  const m = n >> 1;
  return n % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/**
 * Collapse a frame along its trace.
 * @param {{data: ArrayLike<number>, width: number, height: number, dispAxis: 1|2}} frame
 * @param {ArrayLike<number>} center   c(d) for every column (the trace)
 * @param {Object} [opts]
 * @param {number} [opts.from=0]       first column used (0-based)
 * @param {number} [opts.to]           last column used
 * @param {number} [opts.maxColumns=400]  columns sampled at most (evenly spaced)
 * @param {ArrayLike<number>|null} [opts.variance]  the frame's variance image, laid out as frame.data
 * @returns {{x: Float64Array, value: Float64Array, variance: Float64Array|null, columns: number, from: number, to: number, nSpat: number, centerRow: number}}
 *   x: offsets from the trace (pixels); value: median value there; variance: median of the variance image there (null
 *   without one); centerRow: the trace centre at the middle of the columns used (0-based)
 */
export function collapseProfile(frame, center, { from = 0, to, maxColumns = 400, variance = null } = {}) {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  const d0 = Math.max(0, Math.min(nD - 1, Math.round(from))), d1 = Math.max(d0, Math.min(nD - 1, Math.round(to ?? nD - 1)));
  const stepD = Math.max(1, Math.floor((d1 - d0 + 1) / maxColumns));
  const cols = [];
  for (let d = d0; d <= d1; d += stepD) cols.push(d);
  const vimg = variance && variance.length === frame.data.length ? variance : null;
  const vAt = (s, d) => (frame.dispAxis === 1 ? vimg[s * frame.width + d] : vimg[d * frame.width + s]);
  // Offsets covering the whole slit from any centre
  const kMax = Math.ceil(nS / STEP);
  const nX = 2 * kMax + 1;
  const x = Float64Array.from({ length: nX }, (_, i) => (i - kMax) * STEP);
  const value = new Float64Array(nX).fill(NaN), varOut = vimg ? new Float64Array(nX).fill(NaN) : null;
  const buf = new Float64Array(cols.length), vbuf = new Float64Array(cols.length);
  const interp = (get, s, d) => {
    const s0 = Math.floor(s), t = s - s0;
    if (s0 < 0 || s0 + 1 > nS - 1) {
      // The last row: only exactly on it
      if (s0 === nS - 1 && t === 0) return get(s0, d);
      return NaN;
    }
    const a = get(s0, d), b = get(s0 + 1, d);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return t < 0.5 ? a : b;
    return a + t * (b - a);
  };
  const dataAt = (s, d) => pixel(frame, s, d);
  for (let i = 0; i < nX; i++) {
    let n = 0, nv = 0;
    for (const d of cols) {
      const s = center[d] + x[i];
      const v = interp(dataAt, s, d);
      if (Number.isFinite(v)) buf[n++] = v;
      if (vimg) { const w = interp(vAt, s, d); if (Number.isFinite(w) && w >= 0) vbuf[nv++] = w; }
    }
    // At least a third of the columns, so the ends of a tilted trace are not one column's noise
    if (n >= Math.max(1, cols.length / 3)) value[i] = median(buf, n);
    if (vimg && nv >= Math.max(1, cols.length / 3)) varOut[i] = median(vbuf, nv);
  }
  const mid = cols[cols.length >> 1] ?? 0;
  return { x, value, variance: varOut, columns: cols.length, from: d0, to: d1, nSpat: nS, centerRow: center[mid] };
}

/** Index of offset x in the profile's samples (clamped). */
const idx = (prof, x) => Math.max(0, Math.min(prof.x.length - 1, Math.round((x - prof.x[0]) / STEP)));

/**
 * The sky level and its noise from the sky bands of a collapsed profile.
 * @param {ReturnType<typeof collapseProfile>} prof
 * @param {{skyInner: number, skyOuter: number, sky?: 'none'|'median'|'linear'}} o
 * @param {(raw: number, i: number) => number} pixVar  a pixel's variance
 * @returns {{level: number, varMean: number, nPix: number, sigma: number}}
 *   level: the sky per pixel; varMean: the variance of the sky subtracted in a column; nPix: sky pixels in a column
 */
export function skyLevel(prof, o, pixVar) {
  if (o.sky === 'none') return { level: 0, varMean: 0, nPix: 0, sigma: NaN };
  const vals = [], vars = [];
  for (let i = 0; i < prof.x.length; i++) {
    const a = Math.abs(prof.x[i]);
    if (a < o.skyInner || a > o.skyOuter || !Number.isFinite(prof.value[i])) continue;
    vals.push(prof.value[i]); vars.push(i);
  }
  if (!vals.length) return { level: NaN, varMean: 0, nPix: 0, sigma: NaN };
  const level = median(vals, vals.length);
  let sv = 0;
  for (const i of vars) sv += pixVar(prof.value[i], i);
  const sigma2 = sv / vars.length;
  const nPix = vals.length * STEP; // samples every STEP pixels
  const k = o.sky === 'linear' ? 1 : 1.571;
  return { level, varMean: (k * sigma2) / Math.max(1, nPix), nPix, sigma: Math.sqrt(sigma2) };
}

/**
 * Everything the S/N of any aperture needs, from a collapsed profile and the extraction settings.
 * @param {ReturnType<typeof collapseProfile>} prof
 * @param {{skyInner: number, skyOuter: number, sky?: string, gain?: number, readNoise?: number, bias?: number}} o
 */
export function snrModel(prof, o) {
  const g = o.gain > 0 ? o.gain : 1, rn2 = ((o.readNoise ?? 0) / g) ** 2, bias = o.bias ?? 0;
  const pixVar = prof.variance
    ? (raw, i) => (Number.isFinite(prof.variance[i]) ? prof.variance[i] : Math.max(raw - bias, 0) / g + rn2)
    : (raw) => Math.max(raw - bias, 0) / g + rn2;
  const sky = skyLevel(prof, { sky: 'median', ...o }, pixVar);
  const B = Number.isFinite(sky.level) ? sky.level : 0;
  const n = prof.x.length;
  // Running integrals (trapezoid) of f, v and f²/v from the left end
  const cf = new Float64Array(n), cv = new Float64Array(n), cq = new Float64Array(n);
  const f = new Float64Array(n), v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const raw = prof.value[i];
    f[i] = Number.isFinite(raw) ? raw - B : 0;
    v[i] = Number.isFinite(raw) ? pixVar(raw, i) : 0;
  }
  for (let i = 1; i < n; i++) {
    const h = STEP / 2;
    cf[i] = cf[i - 1] + h * (f[i - 1] + f[i]);
    cv[i] = cv[i - 1] + h * (v[i - 1] + v[i]);
    const q = (k) => (v[k] > 0 ? (f[k] * f[k]) / v[k] : 0);
    cq[i] = cq[i - 1] + h * (q(i - 1) + q(i));
  }
  // Interpolated running integral at offset x
  const at = (c, x) => {
    const t = (x - prof.x[0]) / STEP;
    if (t <= 0) return c[0];
    if (t >= n - 1) return c[n - 1];
    const k = Math.floor(t), r = t - k;
    return c[k] + r * (c[k + 1] - c[k]);
  };
  /** The S/N of the aperture −lower … +upper, summed and optimal, and the flux in it. */
  const snr = (lower, upper) => {
    const S = at(cf, upper) - at(cf, -lower);
    const V = at(cv, upper) - at(cv, -lower);
    const Q = at(cq, upper) - at(cq, -lower);
    const nAp = lower + upper, skyVar = nAp * nAp * sky.varMean;
    const sum = V > 0 ? S / Math.sqrt(V + skyVar) : NaN;
    const optimal = Q > 0 && S > 0 ? S / Math.sqrt((S * S) / Q + skyVar) : NaN;
    return { flux: S, sum, optimal };
  };
  return { sky, B, f, v, snr, pixVar };
}

/**
 * Where the object's light ends on each side, and the FWHM, from the collapsed profile less the sky level B.
 * @returns {{peak: number, fwhm: number, wingLower: number, wingUpper: number, noise: number}}
 *   wingLower/Upper: offsets (positive) where the profile has fallen into the noise
 */
export function profileShape(prof, B) {
  const n = prof.x.length, i0 = idx(prof, 0);
  // The peak near the trace centre (within 3 pixels)
  let ip = i0;
  for (let i = idx(prof, -3); i <= idx(prof, 3); i++) if (prof.value[i] > (prof.value[ip] ?? -Infinity)) ip = i;
  const peak = prof.value[ip] - B;
  // The collapsed profile's own noise: the scatter of differences between samples a pixel apart, far from the centre
  const d = [];
  const k = Math.round(1 / STEP);
  for (let i = 0; i + k < n; i += k) {
    const a = prof.value[i], b = prof.value[i + k];
    if (Math.abs(prof.x[i]) > 4 && Number.isFinite(a) && Number.isFinite(b)) d.push(Math.abs(a - b));
  }
  const noise = d.length ? (1.4826 * median(d, d.length)) / Math.SQRT2 : 0;
  const half = (dir) => {
    let i = ip;
    while (i + dir >= 0 && i + dir < n && prof.value[i + dir] - B > peak / 2) i += dir;
    return Math.abs(prof.x[i] - prof.x[ip]) + STEP / 2;
  };
  const fwhm = peak > 0 ? half(-1) + half(1) : NaN;
  // The wing ends where the profile stays below max(1% of the peak, 2σ of the noise) for a whole pixel
  const cut = Math.max(0.01 * peak, 2 * noise);
  const wing = (dir) => {
    let run = 0;
    for (let i = ip; i >= 0 && i < n; i += dir) {
      const y = prof.value[i];
      if (!Number.isFinite(y)) return Math.abs(prof.x[i] - prof.x[i0]);
      run = y - B < cut ? run + 1 : 0;
      if (run * STEP >= 1) return Math.abs(prof.x[i - dir * (run - 1)]);
    }
    return Math.abs(prof.x[dir < 0 ? 0 : n - 1]);
  };
  return { peak, fwhm, wingLower: wing(-1), wingUpper: wing(1), noise, cut };
}

/**
 * Sky bands for a profile: from just past the object's wings, out as far as the slit is free of other sources on
 * both sides (a side that reaches the end of the slit first does not limit the other).
 * @returns {{skyInner: number, skyOuter: number, limitedBy: 'slit'|'source'}}
 */
export function bestSkyBands(prof, B, shape, { margin = 1, maxOuter = Infinity } = {}) {
  const inner = Math.ceil(Math.max(shape.wingLower, shape.wingUpper) + margin);
  const n = prof.x.length;
  // A source: more than 4σ of the collapsed noise (and 2% of the object's peak) above the sky for over a pixel
  const thr = Math.max(4 * shape.noise, 0.02 * Math.max(0, shape.peak));
  const clean = (dir) => {
    let run = 0, lastGood = inner;
    for (let x = inner; ; x += STEP) {
      const i = idx(prof, dir * x);
      if ((dir < 0 && i === 0) || (dir > 0 && i === n - 1) || !Number.isFinite(prof.value[i])) return { to: lastGood, edge: true };
      if (prof.value[i] - B > thr) {
        run++;
        if (run * STEP >= 1) {
          // Back to where the source's wing rises out of the noise, and a pixel more
          let y = x - run * STEP;
          while (y > inner && prof.value[idx(prof, dir * y)] - B > 1.5 * shape.noise) y -= STEP;
          return { to: Math.max(inner, Math.floor(y - 1)), edge: false };
        }
      }
      else { run = 0; lastGood = x; }
    }
  };
  const lo = clean(-1), hi = clean(1);
  let outer, limitedBy;
  if (lo.edge && hi.edge) { outer = Math.max(lo.to, hi.to); limitedBy = 'slit'; }
  else if (lo.edge) { outer = hi.to; limitedBy = 'source'; }
  else if (hi.edge) { outer = lo.to; limitedBy = 'source'; }
  else { outer = Math.min(lo.to, hi.to); limitedBy = 'source'; }
  outer = Math.floor(Math.min(outer, maxOuter));
  return { skyInner: inner, skyOuter: Math.max(inner + 1, outer), limitedBy };
}

/**
 * The aperture (−lower … +upper, in steps of 0.5 pixels) with the best S/N, inside the sky bands.
 * For optimal extraction, whose S/N levels off once the aperture holds the light, the narrowest aperture within
 * 0.5% of the best.
 * @param {ReturnType<typeof snrModel>} model
 * @param {'sum'|'optimal'} method
 * @param {number} limit  largest lower or upper (the sky bands start beyond it)
 */
export function bestAperture(model, method, limit) {
  const max = Math.max(0.5, Math.floor(limit * 2) / 2);
  let best = { lower: NaN, upper: NaN, snr: -Infinity };
  const all = [];
  for (let L = 0.5; L <= max; L += 0.5) {
    for (let U = 0.5; U <= max; U += 0.5) {
      const r = model.snr(L, U), s = method === 'optimal' ? r.optimal : r.sum;
      if (!Number.isFinite(s)) continue;
      all.push([L, U, s]);
      if (s > best.snr) best = { lower: L, upper: U, snr: s };
    }
  }
  if (method === 'optimal' && Number.isFinite(best.lower)) {
    let pick = best;
    for (const [L, U, s] of all) if (s >= 0.995 * best.snr && L + U < pick.lower + pick.upper) pick = { lower: L, upper: U, snr: s };
    best = pick;
  }
  return best;
}

/**
 * The whole analysis: the sky bands and aperture with the best S/N for the method, and the S/N of the current ones.
 * @param {ReturnType<typeof collapseProfile>} prof
 * @param {{lower: number, upper: number, skyInner: number, skyOuter: number, sky: string, method: string, gain: number, readNoise: number, bias: number}} o
 */
export function optimizeAperture(prof, o) {
  const maxOuter = prof.nSpat; // never beyond the slit's length
  // A first sky level from the current bands (or the outer half of the slit), for the shape
  const first = snrModel(prof, o.sky === 'none' ? { ...o, sky: 'median', skyInner: prof.nSpat / 4, skyOuter: prof.nSpat } : o);
  let shape = profileShape(prof, first.B);
  let bands = bestSkyBands(prof, first.B, shape, { maxOuter });
  // Again with the sky from the new bands
  const o2 = { ...o, sky: o.sky === 'none' ? 'median' : o.sky, ...bands };
  const m2 = snrModel(prof, o2);
  shape = profileShape(prof, m2.B);
  bands = bestSkyBands(prof, m2.B, shape, { maxOuter });
  const o3 = { ...o2, ...bands };
  const model = snrModel(prof, o3);
  const limit = bands.skyInner - 0.5;
  const sum = bestAperture(model, 'sum', limit);
  const optimal = bestAperture(model, 'optimal', limit);
  const total = model.snr(limit, limit).flux;
  return { shape: profileShape(prof, model.B), sky: bands, model, sum, optimal, total };
}
