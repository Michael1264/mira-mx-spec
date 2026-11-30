/**
 * LOESS (locally weighted regression, Cleveland 1979): at each point, a
 * polynomial of degree 1 or 2 is fitted by weighted least squares to the q
 * nearest points, weighted by the tricube function of their distance,
 * (1 − (d / dmax)³)³, and evaluated at the point. The robust form repeats the
 * fit with each point also weighted by the bisquare of its residual, so that
 * outliers such as cosmic rays or narrow lines are ignored.
 *
 * Used for smoothing (q a number of pixels) and for continuum fitting (q a
 * fraction of the points, the span). No DOM dependencies (tested in
 * tests/spectrum.test.mjs).
 */

/**
 * @param {ArrayLike<number>} x  positions (any order; wavelengths or pixel numbers)
 * @param {ArrayLike<number>} y
 * @param {Object} opts
 * @param {number} opts.q          points in each local fit (at least degree + 2)
 * @param {1|2} [opts.degree=2]
 * @param {number} [opts.robust=0] robustness iterations (bisquare re-weighting)
 * @param {ArrayLike<boolean>} [opts.used]  points that may be fitted (default: every finite one)
 * @param {ArrayLike<number>|null} [opts.err]  errors of y, carried through to the result
 * @param {number} [opts.maxEval=Infinity]  fit at no more than this many places, evenly spread,
 *   and interpolate linearly between them (for a smooth curve over many points)
 * @returns {{fit: Float64Array, error: Float64Array|null}}  the curve at every x (and its error)
 */
export function loess(x, y, { q, degree = 2, robust = 0, used, err = null, maxEval = Infinity }) {
  const n = y.length;
  const idx = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i]) && (!used || used[i])) idx.push(i);
  idx.sort((a, b) => x[a] - x[b]);
  const m = idx.length;
  const fit = new Float64Array(n).fill(NaN);
  const error = err ? new Float64Array(n).fill(NaN) : null;
  if (m === 0) return { fit, error };
  const deg = Math.max(0, Math.min(degree, m - 1));
  const k = Math.max(deg + 2, Math.min(m, Math.round(q)));
  const xs = idx.map((i) => x[i]), ys = idx.map((i) => y[i]);
  const es = err ? idx.map((i) => err[i]) : null;
  let rw = new Float64Array(m).fill(1); // robustness weights
  const order = Array.from({ length: n }, (_, i) => i).filter((i) => Number.isFinite(x[i])).sort((a, b) => x[a] - x[b]);
  const step = Math.max(1, Math.ceil(order.length / maxEval));
  const anchors = step === 1 ? order : order.filter((_, j) => j % step === 0 || j === order.length - 1);
  const lower = (v) => { let lo = 0, hi = m; while (lo < hi) { const mid = (lo + hi) >> 1; if (xs[mid] < v) lo = mid + 1; else hi = mid; } return lo; };
  /** The fitted value at x0, and the weight of each point in it, from the k nearest points. */
  const local = (x0) => {
    let a = lower(x0), lo = a - 1, hi = a; // window [lo+1, hi)
    while (hi - lo - 1 < k) {
      if (lo < 0) hi++;
      else if (hi >= m) lo--;
      else if (x0 - xs[lo] <= xs[hi] - x0) lo--;
      else hi++;
    }
    const s = lo + 1, e = hi;
    const dmax = Math.max(x0 - xs[s], xs[e - 1] - x0) * 1.0001 || 1;
    const p = deg + 1;
    const A = Array.from({ length: p }, () => new Array(p).fill(0));
    const w = new Float64Array(e - s);
    for (let j = s; j < e; j++) {
      const u = Math.abs(xs[j] - x0) / dmax;
      const wj = (1 - u ** 3) ** 3 * rw[j];
      w[j - s] = wj;
      const t = (xs[j] - x0) / dmax;
      for (let r = 0; r < p; r++) for (let c = 0; c < p; c++) A[r][c] += wj * t ** (r + c);
    }
    const sol = solve(A, Array.from({ length: p }, (_, r) => (r === 0 ? 1 : 0)));
    // Weight of point j in the value at x0: w_j Σ_r a_r t_j^r
    let v = 0, ve = 0;
    for (let j = s; j < e; j++) {
      const t = (xs[j] - x0) / dmax;
      let l = 0;
      for (let r = 0; r < p; r++) l += sol[r] * t ** r;
      l *= w[j - s];
      v += l * ys[j];
      if (es && Number.isFinite(es[j])) ve += l * l * es[j] ** 2;
    }
    return [v, Math.sqrt(ve)];
  };
  for (let it = 0; it <= robust; it++) {
    if (it > 0) {
      // Bisquare weights from the residuals at the fitted points, scaled by 6 × their median
      const res = idx.map((i, j) => Math.abs(ys[j] - fit[i]));
      const med = [...res].sort((a, b) => a - b)[m >> 1];
      if (!(med > 0)) break;
      rw = Float64Array.from(res, (r) => { const u = r / (6 * med); return u < 1 ? (1 - u * u) ** 2 : 0; });
    }
    for (const i of anchors) {
      const [v, ve] = local(x[i]);
      fit[i] = v;
      if (error) error[i] = ve;
    }
    if (step > 1) {
      // Linear interpolation between the anchors
      for (let a = 0; a + 1 < anchors.length; a++) {
        const i0 = anchors[a], i1 = anchors[a + 1];
        const j0 = order.indexOf(i0, a * step), j1 = order.indexOf(i1, j0);
        for (let j = j0 + 1; j < j1; j++) {
          const i = order[j], f = x[i1] === x[i0] ? 0 : (x[i] - x[i0]) / (x[i1] - x[i0]);
          fit[i] = fit[i0] + f * (fit[i1] - fit[i0]);
          if (error) error[i] = error[i0] + f * (error[i1] - error[i0]);
        }
      }
    }
  }
  return { fit, error };
}

/** Gaussian elimination with partial pivoting (small systems only). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-300;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}
