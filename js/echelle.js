/**
 * Echelle reduction: find the orders of a cross-dispersed echelle frame,
 * trace them across the detector, model and subtract the scattered light
 * between them, and extract every order with the long-slit extraction
 * (extract.js: a sum, or optimal extraction after Horne 1986).
 * No DOM dependencies (tested in tests/echelle.test.mjs).
 *
 * Coordinates as extract.js: d = pixel along the dispersion, s = pixel across
 * it (along the slit), both 0-based. An order's trace is its center c(d).
 *
 * Steps, as in the standard echelle pipelines (IRAF apfind/aptrace/apscatter,
 * REDUCE, Piskunov & Valenti 2002; CERES, Brahm et al. 2017):
 *  1. findOrders: the profile across the orders in a band of columns near
 *     the middle (median of the columns), less a smooth lower envelope; the
 *     orders are the peaks of that profile that stand out (by prominence)
 *     above the noise. Each order's center is the middle of its half-maximum
 *     edges, which suits the flat-topped profile of an image slicer or fiber
 *     as well as a star's Gaussian one.
 *  2. traceOrders: from that band, step out column bin by column bin both
 *     ways, finding the center in a window around where the order is
 *     predicted to be; points that jump from the prediction are left out, and
 *     the trace stops after several misses. A polynomial c(d) is fitted to
 *     each order with sigma rejection; then, optionally, a smooth 2-D
 *     polynomial c(d, y0) (y0 the order's center in the middle column) over
 *     every order at once, which carries the shape of the bright orders to the
 *     faint ones.
 *  3. scatteredLight: in bins of columns, the median of the pixels between
 *     each pair of orders (outside their apertures by a margin), joined across
 *     the orders by straight lines (held flat beyond the first and last
 *     order), smoothed along the dispersion and interpolated to every column.
 *  4. extractOrders: each order extracted with no sky (the scattered light is
 *     already gone) from the frame less the scattered light.
 */

import { polyfit, solve } from './polyfit.js';
import { pixel, nDispOf, nSpatOf, extractSpectrum } from './extract.js';
import { imageHDU, binTableHDU, concat } from './fits-hdu-writer.js';

/**
 * @typedef {import('./spectrum.js').Frame2D} Frame2D
 *
 * @typedef {Object} FoundOrder
 * @property {number} center   s at the reference column
 * @property {number} width    full width at half maximum across the order (pixels)
 * @property {number} peak     height above the background
 *
 * @typedef {Object} EchelleOrder
 * @property {number} index           0 = the lowest on the detector (smallest s)
 * @property {Float64Array} center    c(d) for every column
 * @property {number} width           FWHM across the order at the reference column
 * @property {{d: number, c: number, used: boolean}[]} points  measured centers
 * @property {number} rms             of the per-order fit (pixels)
 * @property {number} dMin            first column the order was traced at
 * @property {number} dMax            last column
 * @property {number} peak
 */

function median(a) {
  const v = [];
  for (const x of a) if (Number.isFinite(x)) v.push(x);
  if (!v.length) return NaN;
  v.sort((x, y) => x - y);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Robust noise of a profile: MAD of its point-to-point differences / √2 (ignores the slow changes). */
function diffNoise(p) {
  const d = [];
  for (let i = 1; i < p.length; i++) if (Number.isFinite(p[i]) && Number.isFinite(p[i - 1])) d.push(Math.abs(p[i] - p[i - 1]));
  return (1.4826 * median(d)) / Math.SQRT2 || 1e-9;
}

/**
 * The median across the dispersion of columns d0 … d1 − 1: one value per s.
 * @returns {Float64Array}
 */
export function bandProfile(frame, d0, d1) {
  const nS = nSpatOf(frame), nD = nDispOf(frame);
  const a = Math.max(0, Math.floor(d0)), b = Math.min(nD, Math.ceil(d1));
  const out = new Float64Array(nS);
  const buf = new Float64Array(Math.max(1, b - a));
  for (let s = 0; s < nS; s++) {
    let n = 0;
    for (let d = a; d < b; d++) { const v = pixel(frame, s, d); if (Number.isFinite(v)) buf[n++] = v; }
    if (!n) { out[s] = NaN; continue; }
    const w = buf.subarray(0, n).sort();
    out[s] = n % 2 ? w[n >> 1] : (w[(n >> 1) - 1] + w[n >> 1]) / 2;
  }
  return out;
}

/** Running minimum then running mean, each over `w` pixels: a smooth lower envelope. */
function lowerEnvelope(p, w) {
  const n = p.length, h = Math.max(1, Math.floor(w / 2));
  const mn = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = Infinity;
    for (let k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) if (p[k] < m) m = p[k];
    mn[i] = Number.isFinite(m) ? m : 0;
  }
  const out = new Float64Array(n);
  const ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + mn[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - h), b = Math.min(n, i + h + 1);
    out[i] = (ps[b] - ps[a]) / (b - a);
  }
  return out;
}

/** Box smoothing over 2h + 1 points (the ends over fewer). */
function boxSmooth(p, h) {
  if (h < 1) return Float64Array.from(p);
  const n = p.length, ps = new Float64Array(n + 1), out = new Float64Array(n);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + (Number.isFinite(p[i]) ? p[i] : 0);
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - h), b = Math.min(n, i + h + 1); out[i] = (ps[b] - ps[a]) / (b - a); }
  return out;
}

/**
 * Where a peak at i falls to `level` on either side, with linear interpolation.
 * @returns {{lo: number, hi: number}}
 */
function halfEdges(q, i, level, limitLo = 0, limitHi = q.length - 1) {
  let a = i;
  while (a > limitLo && q[a - 1] > level) a--;
  let lo = a;
  if (a > limitLo) lo = a - 1 + (level - q[a - 1]) / (q[a] - q[a - 1] || 1);
  let b = i;
  while (b < limitHi && q[b + 1] > level) b++;
  let hi = b;
  if (b < limitHi) hi = b + (q[b] - level) / (q[b] - q[b + 1] || 1);
  return { lo, hi };
}

/**
 * Find the orders across a band of columns.
 * @param {Frame2D} frame
 * @param {Object} [opts]
 * @param {number} [opts.column]       middle of the band (default: the middle column)
 * @param {number} [opts.band]         columns in the band (default nD / 40, at least 5)
 * @param {number} [opts.minSeparation=6]  orders closer than this are one order
 * @param {number} [opts.sigma=8]      a peak must stand this many noise σ above its surroundings
 * @param {number} [opts.minFraction=0.02]  … and at least this fraction of the brightest order's height
 * @param {number} [opts.envelope]     width of the lower envelope (default nS / 12, at least 31)
 * @returns {{orders: FoundOrder[], profile: Float64Array, background: Float64Array, noise: number, column: number}}
 */
export function findOrders(frame, opts = {}) {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  const column = opts.column ?? (nD - 1) / 2;
  const band = Math.max(5, Math.round(opts.band ?? nD / 40));
  const profile = bandProfile(frame, column - band / 2, column + band / 2);
  for (let s = 0; s < nS; s++) if (!Number.isFinite(profile[s])) profile[s] = s ? profile[s - 1] : 0;
  const background = lowerEnvelope(profile, Math.max(31, Math.round(opts.envelope ?? nS / 12)));
  const q = boxSmooth(Float64Array.from(profile, (v, s) => v - background[s]), 1);
  const noise = diffNoise(profile);
  const sigma = opts.sigma ?? 8, minSep = opts.minSeparation ?? 6, minFrac = opts.minFraction ?? 0.02;

  // Peaks by topographic prominence: walk each side to a higher point (or the edge), the lowest point on the way is the col
  const cands = [];
  let top = 0;
  for (let i = 0; i < nS; i++) {
    const left = i > 0 ? q[i - 1] : -Infinity, right = i < nS - 1 ? q[i + 1] : -Infinity;
    if (!(q[i] > left && q[i] >= right)) continue;
    let lmin = q[i], rmin = q[i];
    for (let k = i - 1; k >= 0 && q[k] <= q[i]; k--) if (q[k] < lmin) lmin = q[k];
    for (let k = i + 1; k < nS && q[k] <= q[i]; k++) if (q[k] < rmin) rmin = q[k];
    // An edge counts as low ground only if the walk reached it
    const prom = q[i] - Math.max(lmin, rmin);
    if (prom > sigma * noise) { cands.push({ i, prom, h: q[i] }); if (q[i] > top) top = q[i]; }
  }
  let orders = [];
  for (const c of cands) {
    if (c.h < minFrac * top) continue;
    const { lo, hi } = halfEdges(q, c.i, c.h / 2);
    orders.push({ center: (lo + hi) / 2, width: hi - lo, peak: c.h });
  }
  // One order per plateau: merge any closer than minSep (keep the brighter)
  orders.sort((a, b) => a.center - b.center);
  const merged = [];
  for (const o of orders) {
    const last = merged[merged.length - 1];
    if (last && o.center - last.center < minSep) { if (o.peak > last.peak) merged[merged.length - 1] = o; } else merged.push(o);
  }
  orders = merged.filter((o) => o.width >= 1);
  return { orders, profile, background, noise, column };
}

/**
 * Trace the orders found by findOrders across the frame.
 * @param {Frame2D} frame
 * @param {FoundOrder[]} found
 * @param {Object} [opts]
 * @param {number} [opts.column]       the column the orders were found at
 * @param {number} [opts.bin]          columns per step (default nD / 64, at least 4)
 * @param {number} [opts.order=3]      polynomial order of c(d) per order
 * @param {number} [opts.sigma=5]      a center is measured only where the order stands this many σ above the background
 * @param {number} [opts.maxMisses=6]  stop after this many bins in a row without a center
 * @param {number} [opts.maxJump]      leave out a center this far (pixels) from the prediction (default 1.5 or a tenth of the width)
 * @param {[number, number]} [opts.columns]  trace only these columns (first, last): to leave out a bad strip at an edge
 * @param {boolean} [opts.global=true] smooth the traces with a 2-D fit c(d, y0) over all orders
 * @param {number} [opts.globalOrder=4] order in y0 of the 2-D fit
 * @param {number[]} [opts.spacings]  the local spacing of each order in `found` (default: from `found` itself)
 * @returns {{orders: EchelleOrder[], global: Object|null, bin: number}}
 */
export function traceOrders(frame, found, opts = {}) {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  const bin = Math.max(4, Math.round(opts.bin ?? nD / 64));
  const firstCol = Math.max(0, Math.round(opts.columns?.[0] ?? 0)), lastCol = Math.min(nD - 1, Math.round(opts.columns?.[1] ?? nD - 1));
  const col0 = Math.min(lastCol, Math.max(firstCol, opts.column ?? (nD - 1) / 2));
  const polyOrder = opts.order ?? 3, sigma = opts.sigma ?? 5, maxMisses = opts.maxMisses ?? 6;
  // Bins of columns, with the reference column in the middle of one
  const start = col0 - bin / 2;
  const bins = [];
  for (let a = start - Math.ceil((start - firstCol) / bin) * bin; a <= lastCol; a += bin) {
    const d0 = Math.max(firstCol, Math.round(a)), d1 = Math.min(lastCol + 1, Math.round(a + bin));
    if (d1 - d0 >= Math.max(2, bin / 2)) bins.push({ d0, d1, d: (d0 + d1 - 1) / 2, prof: null });
  }
  const profAt = (k) => (bins[k].prof ??= bandProfile(frame, bins[k].d0, bins[k].d1));
  let noise = NaN;
  const sorted = [...found].sort((a, b) => a.center - b.center);
  const spacing = (i) => {
    if (opts.spacings) return opts.spacings[found.indexOf(sorted[i])];
    const a = i > 0 ? sorted[i].center - sorted[i - 1].center : Infinity;
    const b = i < sorted.length - 1 ? sorted[i + 1].center - sorted[i].center : Infinity;
    const m = Math.min(a, b);
    return Number.isFinite(m) ? m : 2.5 * sorted[i].width;
  };

  /** The order's center near `pred` in bin k, or null. */
  const measure = (k, pred, halfWin, width) => {
    const p = profAt(k);
    if (!Number.isFinite(noise)) noise = diffNoise(p);
    const lo = Math.max(0, Math.floor(pred - halfWin)), hi = Math.min(nS - 1, Math.ceil(pred + halfWin));
    if (hi - lo < 3) return null;
    // The background: the lowest values at the window's edges (the gaps either side)
    let bgL = Infinity, bgR = Infinity;
    const edge = Math.max(1, Math.round((hi - lo) / 6));
    for (let s = lo; s < lo + edge; s++) if (p[s] < bgL) bgL = p[s];
    for (let s = hi - edge + 1; s <= hi; s++) if (p[s] < bgR) bgR = p[s];
    const bg = Math.min(bgL, bgR);
    let pk = -Infinity, ip = -1;
    // The peak within the order's own half-width of the prediction (not a neighbour at the window's edge)
    const inner = Math.max(2, width / 2);
    for (let s = Math.max(lo, Math.floor(pred - inner)); s <= Math.min(hi, Math.ceil(pred + inner)); s++) if (p[s] > pk) { pk = p[s]; ip = s; }
    const h = pk - bg;
    if (!(h > sigma * noise)) return null;
    // Centroid of the part above half the height (flat tops and Gaussians alike)
    const half = bg + h / 2;
    let sw = 0, sx = 0, s = ip;
    while (s > lo && p[s - 1] > half) s--;
    for (; s <= hi && p[s] > half; s++) { const w = p[s] - half; sw += w; sx += w * s; }
    if (!(sw > 0)) return null;
    const e = halfEdges(p, ip, half, lo, hi);
    // An order cut by the frame's edge has no true center
    if (e.lo < 0.5 || e.hi > nS - 1.5) return null;
    return { c: sx / sw, w: e.hi - e.lo, h };
  };

  const orders = [];
  sorted.forEach((o, i) => {
    const sp = spacing(i);
    const halfWin = Math.max(3, Math.min(0.5 * sp, o.width / 2 + 0.5 * Math.max(0, sp - o.width)));
    const maxJump = opts.maxJump ?? Math.max(1.5, o.width / 10);
    const pts = [];
    const widths = [];
    // Start in the bin of the column the order was found at
    const oc = o.column ?? col0;
    const k0 = bins.reduce((best, b, k) => (Math.abs(b.d - oc) < Math.abs(bins[best].d - oc) ? k : best), 0);
    const first = measure(k0, o.center, halfWin, o.width);
    if (!first) return;
    pts.push({ d: bins[k0].d, c: first.c, used: true });
    widths.push(first.w);
    for (const dir of [1, -1]) {
      const run = [{ d: bins[k0].d, c: first.c }];
      let misses = 0;
      for (let k = k0 + dir; k >= 0 && k < bins.length; k += dir) {
        // Predict from the last few centers (a straight line through them)
        const last = run.slice(-4);
        let pred = last[last.length - 1].c;
        if (last.length >= 2) {
          const n = last.length;
          let mx = 0, my = 0;
          for (const q of last) { mx += q.d / n; my += q.c / n; }
          let sxx = 0, sxy = 0;
          for (const q of last) { sxx += (q.d - mx) ** 2; sxy += (q.d - mx) * (q.c - my); }
          pred = my + (sxx > 0 ? sxy / sxx : 0) * (bins[k].d - mx);
        }
        const m = measure(k, pred, halfWin, o.width);
        const jumpOK = m && (run.length < 3 ? Math.abs(m.c - pred) < 0.3 * sp : Math.abs(m.c - pred) <= maxJump * (1 + 0.15 * misses));
        if (m && jumpOK) {
          misses = 0;
          run.push({ d: bins[k].d, c: m.c });
          pts.push({ d: bins[k].d, c: m.c, used: true });
          widths.push(m.w);
        } else if (++misses >= maxMisses) break;
      }
    }
    pts.sort((a, b) => a.d - b.d);
    if (pts.length < 3) return;
    const ord = Math.min(polyOrder, pts.length - 2);
    const fit = polyfit(pts.map((p) => p.d), pts.map((p) => p.c), ord, { reject: 3, range: [0, nD - 1], minResidual: 0.05 });
    fit.used.forEach((u, k) => { pts[k].used = u; });
    orders.push({
      index: 0, center: Float64Array.from({ length: nD }, (_, d) => fit.evaluate(d)),
      width: median(widths), points: pts, rms: fit.rms, dMin: pts[0].d, dMax: pts[pts.length - 1].d, peak: o.peak,
      y0: fit.evaluate(col0),
    });
  });
  orders.sort((a, b) => a.y0 - b.y0);
  orders.forEach((o, i) => { o.index = i; });

  let global = null;
  if ((opts.global ?? true) && orders.length >= 4) global = globalTrace(orders, nD, col0, { orderX: polyOrder, orderY: opts.globalOrder ?? 4 });
  return { orders, global, bin, column: col0 };
}

/**
 * The 2-D trace: c = a_k + Σ b_ij u^i v^j (i ≥ 1), u from d and v from y0 (the
 * order's center at the reference column, as its own fit gives it), with a
 * free offset a_k for each order, fitted to every order's measured centers at
 * once with 3σ rejection. The shape of the orders (tilt and curvature) changes
 * smoothly from order to order, so the bright orders carry it to the faint
 * ones; each order's position comes from its own points.
 * @returns {{rms: number, terms: number[][], coeffs: number[], rejected: number}|null}
 */
export function globalTrace(orders, nD, col0, { orderX = 3, orderY = 4 } = {}) {
  const K = orders.length;
  const ys = orders.map((o) => o.y0);
  const yMin = Math.min(...ys), yMax = Math.max(...ys);
  const ym = (yMin + yMax) / 2, yh = Math.max(1, (yMax - yMin) / 2);
  const dm = (nD - 1) / 2, dh = Math.max(1, (nD - 1) / 2);
  const oy = Math.min(orderY, K - 2);
  const terms = [];
  for (let j = 0; j <= oy; j++) for (let i = 1; i <= orderX; i++) terms.push([i, j]);
  const P = [];
  orders.forEach((o, k) => { for (const p of o.points) if (p.used) P.push({ k, p, d: p.d, c: p.c }); });
  const n = K + terms.length;
  if (P.length < n + 2 * terms.length) return null;
  const shapeBasis = (d, y0) => { const u = (d - dm) / dh, v = (y0 - ym) / yh; return terms.map(([i, j]) => u ** i * v ** j); };
  const B = P.map((q) => shapeBasis(q.d, orders[q.k].y0));
  let used = P.map(() => true), x = null, rms = NaN;
  for (let it = 0; it < 10; it++) {
    const A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
    P.forEach((q, m) => {
      if (!used[m]) return;
      // The row: 1 in the order's own offset column, then the shape terms
      const idx = [q.k, ...terms.map((_, t) => K + t)], val = [1, ...B[m]];
      for (let r = 0; r < idx.length; r++) {
        b[idx[r]] += val[r] * q.c;
        for (let c = 0; c < idx.length; c++) A[idx[r]][idx[c]] += val[r] * val[c];
      }
    });
    // An order with every point rejected keeps its own fit's position
    for (let k = 0; k < K; k++) if (A[k][k] === 0) { A[k][k] = 1; b[k] = orders[k].y0; }
    x = solve(A, b);
    if (!x || x.some((c) => !Number.isFinite(c))) return null;
    const res = P.map((q, m) => q.c - x[q.k] - B[m].reduce((t, f, r) => t + f * x[K + r], 0));
    let ss = 0, cnt = 0;
    res.forEach((r, m) => { if (used[m]) { ss += r * r; cnt++; } });
    rms = Math.sqrt(ss / Math.max(1, cnt - n));
    const next = res.map((r) => Math.abs(r) <= Math.max(3 * rms, 0.05));
    if (next.every((u, m) => u === used[m])) break;
    used = next;
  }
  const coeffs = x.slice(K);
  const shape = (d, y0) => shapeBasis(d, y0).reduce((t, f, r) => t + f * coeffs[r], 0);
  P.forEach((q, m) => { if (!used[m]) q.p.used = false; });
  orders.forEach((o, k) => {
    const own = o.points.filter((p) => p.used);
    o.center = Float64Array.from({ length: nD }, (_, d) => x[k] + shape(d, o.y0));
    let ss = 0;
    for (const p of own) ss += (p.c - o.center[Math.round(p.d)]) ** 2;
    o.rms = own.length ? Math.sqrt(ss / own.length) : NaN;
  });
  return { rms, terms, coeffs, rejected: used.filter((u) => !u).length };
}

/**
 * Aperture limits for each order: `scale` times its half-width at half maximum
 * either side of the center, but never past halfway to the next order.
 * @param {EchelleOrder[]} orders  sorted by index
 * @param {number} [scale=1.25]
 * @returns {{lower: number, upper: number}[]}
 */
export function orderApertures(orders, scale = 1.25) {
  const mid = (o) => o.center[o.center.length >> 1];
  return orders.map((o, i) => {
    let h = (scale * o.width) / 2;
    const below = i > 0 ? mid(o) - mid(orders[i - 1]) : Infinity;
    const above = i < orders.length - 1 ? mid(orders[i + 1]) - mid(o) : Infinity;
    const lower = Math.max(1, Math.min(h, below / 2)), upper = Math.max(1, Math.min(h, above / 2));
    return { lower: Math.round(lower * 2) / 2, upper: Math.round(upper * 2) / 2 };
  });
}

/**
 * Model the scattered light between the orders.
 * @param {Frame2D} frame
 * @param {EchelleOrder[]} orders
 * @param {{lower: number, upper: number}[]} apertures
 * @param {Object} [opts]
 * @param {number} [opts.margin=2]   pixels left out beyond each aperture
 * @param {number} [opts.bin]        columns per bin (default nD / 48, at least 8)
 * @param {number} [opts.smooth=2]   running median over 2·smooth + 1 bins along the dispersion
 * @returns {{model: Float32Array, gaps: number}}  model: laid out as frame.data
 */
export function scatteredLight(frame, orders, apertures, opts = {}) {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  const margin = opts.margin ?? 2, bin = Math.max(8, Math.round(opts.bin ?? nD / 48)), smooth = opts.smooth ?? 2;
  const nb = Math.max(1, Math.round(nD / bin));
  // Per bin: the inter-order gaps' medians as (s, value) points
  const binD = [], gapS = [], gapV = [];
  const nGaps = orders.length + 1;
  for (let b = 0; b < nb; b++) {
    const d0 = Math.floor((b * nD) / nb), d1 = Math.floor(((b + 1) * nD) / nb);
    const dc = (d0 + d1 - 1) / 2;
    binD.push(dc);
    const S = new Float64Array(nGaps).fill(NaN), V = new Float64Array(nGaps).fill(NaN);
    for (let g = 0; g < nGaps; g++) {
      const below = g > 0 ? orders[g - 1] : null, above = g < orders.length ? orders[g] : null;
      const vals = [];
      let sSum = 0, sN = 0;
      for (let d = d0; d < d1; d++) {
        // The gap from the top of the order below to the bottom of the one above (to the frame's edge, but at most one spacing)
        const top = below ? below.center[d] + apertures[g - 1].upper + margin : -Infinity;
        const bot = above ? above.center[d] - apertures[g].lower - margin : Infinity;
        let a = Math.ceil(top), z = Math.floor(bot);
        // Beyond the first and last order: a band as wide as the gap on the other side of that order (an order too faint
        // to trace may lie farther out)
        const inner = (o1, a1, o2, a2) => Math.max(3, o2.center[d] - a2.lower - (o1.center[d] + a1.upper) - 2 * margin);
        if (!below) a = Math.ceil(bot - (orders.length > 1 ? inner(orders[0], apertures[0], orders[1], apertures[1]) : 8));
        if (!above) { const k = orders.length - 1; z = Math.floor(top + (k > 0 ? inner(orders[k - 1], apertures[k - 1], orders[k], apertures[k]) : 8)); }
        a = Math.max(0, a); z = Math.min(nS - 1, z);
        for (let s = a; s <= z; s++) { const v = pixel(frame, s, d); if (Number.isFinite(v)) { vals.push(v); sSum += s; sN++; } }
      }
      if (vals.length >= Math.max(3, (d1 - d0) / 2)) { S[g] = sSum / sN; V[g] = median(vals); }
    }
    gapS.push(S); gapV.push(V);
  }
  // Smooth each gap along the dispersion (running median of the bins)
  const sm = gapV.map((V, b) => Float64Array.from(V, (_, g) => {
    const w = [];
    for (let k = Math.max(0, b - smooth); k <= Math.min(nb - 1, b + smooth); k++) w.push(gapV[k][g]);
    return median(w);
  }));
  // The model in each bin's middle column, across s: straight lines between the gaps
  const colModel = sm.map((V, b) => {
    const pts = [];
    for (let g = 0; g < nGaps; g++) if (Number.isFinite(V[g]) && Number.isFinite(gapS[b][g])) pts.push([gapS[b][g], V[g]]);
    const out = new Float64Array(nS);
    if (!pts.length) return out;
    pts.sort((x, y) => x[0] - y[0]);
    let k = 0;
    for (let s = 0; s < nS; s++) {
      while (k < pts.length - 1 && pts[k + 1][0] < s) k++;
      if (s <= pts[0][0]) out[s] = pts[0][1];
      else if (s >= pts[pts.length - 1][0]) out[s] = pts[pts.length - 1][1];
      else { const [x0, y0] = pts[k], [x1, y1] = pts[k + 1]; out[s] = y0 + ((y1 - y0) * (s - x0)) / (x1 - x0 || 1); }
    }
    return out;
  });
  // Interpolate between the bins to every column
  const model = new Float32Array(frame.data.length);
  for (let d = 0; d < nD; d++) {
    let b = 0;
    while (b < nb - 1 && binD[b + 1] < d) b++;
    let t = nb > 1 ? (d - binD[b]) / (binD[b + 1 < nb ? b + 1 : b] - binD[b] || 1) : 0;
    t = Math.min(1, Math.max(0, t));
    const A = colModel[b], Bm = colModel[Math.min(nb - 1, b + 1)];
    for (let s = 0; s < nS; s++) {
      const v = A[s] + t * (Bm[s] - A[s]);
      if (frame.dispAxis === 1) model[s * frame.width + d] = v; else model[d * frame.width + s] = v;
    }
  }
  return { model, gaps: nGaps };
}

/**
 * Extract every order.
 * @param {Frame2D} frame
 * @param {EchelleOrder[]} orders
 * @param {Object} [opts]
 * @param {'sum'|'optimal'} [opts.method='sum']
 * @param {number} [opts.scale=1.25]     aperture: this many half-widths at half maximum either side
 * @param {boolean} [opts.scattered=true] model and subtract the scattered light first
 * @param {number} [opts.gain=1]  @param {number} [opts.readNoise=0]  @param {number} [opts.bias=0]
 * @returns {{spectra: {index: number, flux: Float64Array, error: Float64Array, lower: number, upper: number}[], apertures: {lower: number, upper: number}[], scattered: Float32Array|null, rejected: number}}
 */
export function extractOrders(frame, orders, opts = {}) {
  const apertures = orderApertures(orders, opts.scale ?? 1.25);
  let work = frame, scattered = null;
  if (opts.scattered ?? true) {
    scattered = scatteredLight(frame, orders, apertures, opts).model;
    const data = new Float32Array(frame.data.length);
    for (let i = 0; i < data.length; i++) data[i] = frame.data[i] - scattered[i];
    work = { ...frame, data };
  }
  let rejected = 0;
  // The noise model counts the scattered light the frame had (it was in the pixels' counts)
  const spectra = orders.map((o, i) => {
    const r = extractSpectrum(work, o.center, {
      lower: apertures[i].lower, upper: apertures[i].upper, sky: 'none', method: opts.method ?? 'sum',
      gain: opts.gain ?? 1, readNoise: opts.readNoise ?? 0, bias: (opts.bias ?? 0) - (scattered ? meanAlong(scattered, frame, o.center) : 0),
      variance: opts.variance,
    });
    rejected += r.rejected;
    // Blank where the aperture runs off the frame (an order cut by the edge)
    const nS = nSpatOf(frame);
    for (let d = 0; d < r.flux.length; d++) {
      if (o.center[d] - apertures[i].lower < -0.5 || o.center[d] + apertures[i].upper > nS - 0.5) r.flux[d] = r.error[d] = NaN;
    }
    return { index: o.index, flux: r.flux, error: r.error, lower: apertures[i].lower, upper: apertures[i].upper };
  });
  return { spectra, apertures, scattered, rejected };
}

/** The mean of an image laid out as the frame along a trace. */
function meanAlong(img, frame, center) {
  const nD = center.length, nS = nSpatOf(frame);
  let t = 0, n = 0;
  for (let d = 0; d < nD; d += 4) {
    const s = Math.round(center[d]);
    if (s < 0 || s >= nS) continue;
    t += frame.dispAxis === 1 ? img[s * frame.width + d] : img[d * frame.width + s];
    n++;
  }
  return n ? t / n : 0;
}

/**
 * Find and trace the orders: found in a band in the middle, then in bands at
 * a fifth and four fifths of the way across, for orders too faint in the
 * middle (the blaze or the detector's response moves the light along them),
 * each new one traced from the band it was found in; then the 2-D fit over all.
 * @param {Frame2D} frame
 * @param {Object} [opts]  findOrders' and traceOrders' options together; opts.bands: the bands' columns as fractions of the width
 */
export function reduceEchelle(frame, opts = {}) {
  const nD = nDispOf(frame);
  const lo = opts.columns?.[0] ?? 0, hi = opts.columns?.[1] ?? nD - 1;
  const at = (f) => lo + f * (hi - lo);
  const fracs = opts.bands ?? [0.5, 0.2, 0.8];
  const col0 = opts.column ?? at(fracs[0]);
  const found = findOrders(frame, { ...opts, column: col0 });
  const first = traceOrders(frame, found.orders, { ...opts, column: col0, global: false });
  let orders = first.orders;
  let added = 0;
  for (const f of fracs.slice(1)) {
    const col = Math.round(at(f));
    const more = findOrders(frame, { ...opts, column: col }).orders;
    // Leave out the orders already traced (within half the spacing of one at this column)
    const centers = orders.map((o) => o.center[col]).sort((a, b) => a - b);
    const near = (c) => centers.some((x, i) => Math.abs(x - c) < 0.5 * Math.min(centers[i + 1] - x || Infinity, x - centers[i - 1] || Infinity, 2 * Math.max(4, more[0]?.width ?? 8)));
    const fresh = more.filter((o) => !near(o.center));
    if (!fresh.length) continue;
    // Each new order's spacing: from its neighbours among all the orders at this column
    const all = [...centers, ...fresh.map((o) => o.center)].sort((a, b) => a - b);
    const spacings = fresh.map((o) => { const i = all.indexOf(o.center); return Math.min(all[i + 1] - o.center || Infinity, o.center - all[i - 1] || Infinity); });
    const t = traceOrders(frame, fresh.map((o) => ({ ...o, column: col })), { ...opts, column: col0, global: false, spacings: spacings.map((x) => (Number.isFinite(x) ? x : 2.5 * fresh[0].width)) });
    added += t.orders.length;
    orders = [...orders, ...t.orders];
  }
  orders.sort((a, b) => a.y0 - b.y0);
  // Two traces that ended up on the same order: keep the one with more points
  orders = orders.filter((o, i) => !orders.some((p, j) => j !== i && Math.abs(p.y0 - o.y0) < Math.max(2, o.width / 4) && (p.points.length > o.points.length || (p.points.length === o.points.length && j < i))));
  orders.forEach((o, i) => { o.index = i; });
  let global = null;
  if ((opts.global ?? true) && orders.length >= 4) global = globalTrace(orders, nD, col0, { orderX: opts.order ?? 3, orderY: opts.globalOrder ?? 4 });
  return { found, orders, global, bin: first.bin, column: col0, added };
}

const STRUCTURAL = /^(SIMPLE|XTENSION|BITPIX|NAXIS\d*|EXTEND|PCOUNT|GCOUNT|BZERO|BSCALE|BLANK|EXTNAME|CHECKSUM|DATASUM|END|CTYPE\d|CRVAL\d|CRPIX\d|CDELT\d|CD\d_\d|PC\d_\d|CUNIT\d|BUNIT|DATAMIN|DATAMAX|CBLACK|CWHITE)$/;

/**
 * The extracted orders as a FITS file: the frame's header in the primary HDU,
 * and a table (EXTNAME ORDERS) with one row per order, bottom of the detector
 * first: APERTURE (1 = lowest), YCENTER (the trace's row at the middle column,
 * 1-based), FLUX and ERROR (one value per column of the frame).
 * @param {Frame2D} frame
 * @param {EchelleOrder[]} orders
 * @param {ReturnType<typeof extractOrders>} result
 * @param {{history?: string[]}} [opts]
 * @returns {Uint8Array}
 */
export function ordersFITS(frame, orders, result, { history = [] } = {}) {
  const nD = nDispOf(frame);
  const cards = [];
  for (const c of frame.header?.cards ?? []) {
    if (STRUCTURAL.test(c.keyword)) continue;
    if (c.keyword === 'HISTORY' || c.keyword === 'COMMENT') cards.push([c.keyword, undefined, String(c.comment ?? c.value ?? '')]);
    else if (c.value !== undefined && c.keyword && c.keyword !== 'HIERARCH') cards.push([c.keyword, c.value, c.comment ?? '']);
  }
  cards.push(['NORDERS', orders.length, 'echelle orders extracted']);
  for (const h of ['Echelle orders extracted by Mira MX Spec', ...history]) cards.push(['HISTORY', undefined, String(h).slice(0, 72)]);
  const mid = nD >> 1;
  const columns = [
    { name: 'APERTURE', format: 'J', data: orders.map((o) => o.index + 1) },
    { name: 'YCENTER', format: 'E', data: orders.map((o) => o.center[mid] + 1), unit: 'pixel' },
    { name: 'FLUX', format: 'E', repeat: nD, data: result.spectra.map((s) => s.flux) },
    { name: 'ERROR', format: 'E', repeat: nD, data: result.spectra.map((s) => s.error) },
  ];
  return concat([imageHDU({ data: null, cards }), binTableHDU({ columns, extname: 'ORDERS' })]);
}
