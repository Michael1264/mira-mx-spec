/**
 * Least-squares polynomial fitting with iterative sigma rejection, used for
 * spectrum traces, dispersion solutions and (in step 4) continua.
 * x is mapped to [-1, 1] over the fitted range, which keeps the normal
 * equations well conditioned for higher orders. No DOM dependencies.
 */

/**
 * @typedef {Object} PolyFit
 * @property {number[]} coeffs   in the scaled variable u = (x - xmid) / xhalf
 * @property {number} xmid
 * @property {number} xhalf
 * @property {number} order
 * @property {number} rms        of the points kept
 * @property {boolean[]} used    false for points rejected (or given zero weight)
 * @property {(x: number) => number} evaluate
 */

/**
 * @param {ArrayLike<number>} x
 * @param {ArrayLike<number>} y
 * @param {number} order
 * @param {Object} [opts]
 * @param {ArrayLike<number>} [opts.weights]  ≥ 0; 0 leaves a point out
 * @param {number} [opts.reject=0]            sigma for rejection, 0 for none
 * @param {number} [opts.iterations=20]  most points to reject, one per pass
 * @param {[number, number]} [opts.range]     x range mapped to [-1, 1] (default: the points' range)
 * @param {number} [opts.minResidual=0]       never reject a point closer than this to the fit
 * @returns {PolyFit}
 */
export function polyfit(x, y, order, { weights, reject = 0, iterations = 20, range, minResidual = 0 } = {}) {
  const n = x.length;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i])) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; }
  if (range) [lo, hi] = range;
  const xmid = Number.isFinite(lo) ? (lo + hi) / 2 : 0;
  const xhalf = Number.isFinite(lo) && hi > lo ? (hi - lo) / 2 : 1;
  const used = Array.from({ length: n }, (_, i) => Number.isFinite(x[i]) && Number.isFinite(y[i]) && (!weights || weights[i] > 0));

  let coeffs = [];
  let rms = NaN;
  for (let it = 0; it <= (reject > 0 ? iterations : 0); it++) {
    const count = used.filter(Boolean).length;
    const p = Math.max(1, Math.min(order + 1, count));
    const A = Array.from({ length: p }, () => new Array(p).fill(0));
    const b = new Array(p).fill(0);
    for (let i = 0; i < n; i++) {
      if (!used[i]) continue;
      const u = (x[i] - xmid) / xhalf;
      const w = weights ? weights[i] : 1;
      const pw = new Array(2 * p - 1);
      pw[0] = 1;
      for (let k = 1; k < 2 * p - 1; k++) pw[k] = pw[k - 1] * u;
      for (let r = 0; r < p; r++) {
        b[r] += w * y[i] * pw[r];
        for (let c = 0; c < p; c++) A[r][c] += w * pw[r + c];
      }
    }
    coeffs = count ? solve(A, b) : [0];
    while (coeffs.length < order + 1) coeffs.push(0);
    const ev = (xx) => horner(coeffs, (xx - xmid) / xhalf);
    let ss = 0, m = 0;
    for (let i = 0; i < n; i++) if (used[i]) { ss += (y[i] - ev(x[i])) ** 2; m++; }
    rms = m ? Math.sqrt(ss / m) : NaN;
    if (!(reject > 0) || !(rms > 0)) break;
    let changed = false;
    // Drop the worst outlier beyond the limit (one at a time is the safest)
    let worst = -1, worstDev = Math.max(reject * rms, minResidual);
    for (let i = 0; i < n; i++) {
      if (!used[i]) continue;
      const d = Math.abs(y[i] - ev(x[i]));
      if (d > worstDev) { worstDev = d; worst = i; }
    }
    if (worst >= 0 && m - 1 > order + 1) { used[worst] = false; changed = true; }
    if (!changed) break;
  }
  return { coeffs, xmid, xhalf, order, rms, used, evaluate: (xx) => horner(coeffs, (xx - xmid) / xhalf) };
}

/** Evaluate a polynomial (lowest power first) at u. */
export function horner(c, u) {
  let s = 0;
  for (let k = c.length - 1; k >= 0; k--) s = s * u + c[k];
  return s;
}

/** Rebuild a PolyFit's evaluate() from its plain numbers (e.g. after JSON). */
export function polyFrom({ coeffs, xmid, xhalf, order }) {
  return { coeffs, xmid, xhalf, order, evaluate: (x) => horner(coeffs, (x - xmid) / xhalf) };
}

/** Gaussian elimination with partial pivoting (small systems). */
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c];
    if (!d) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => (row[i] ? row[n] / row[i] : 0));
}
