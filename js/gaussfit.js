/**
 * One to a few Gaussians on a polynomial baseline (order 0, 1 or 2), fitted together by least squares with the
 * Levenberg–Marquardt method (Levenberg 1944; Marquardt 1963), each parameter's uncertainty from the covariance matrix
 * scaled by the reduced χ². From Mira MX's linefit.js (December 2026), used here for the Gaussian fit maps of a cube
 * (cube.js fitMaps). Own code. No DOM (unit-tested).
 */

const FWHM_PER_SIGMA = 2 * Math.sqrt(2 * Math.LN2);

/** Solve A x = b (n × n, row-major Float64Array) by Gaussian elimination with partial pivoting; null if singular. */
function solve(A, b, n) {
  const M = Float64Array.from(A), v = Float64Array.from(b);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[p * n + c])) p = r;
    if (!(Math.abs(M[p * n + c]) > 1e-300)) return null;
    if (p !== c) { for (let k = 0; k < n; k++) { const t = M[c * n + k]; M[c * n + k] = M[p * n + k]; M[p * n + k] = t; } const t = v[c]; v[c] = v[p]; v[p] = t; }
    for (let r = c + 1; r < n; r++) {
      const f = M[r * n + c] / M[c * n + c];
      if (!f) continue;
      for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k];
      v[r] -= f * v[c];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = v[r]; for (let k = r + 1; k < n; k++) s -= M[r * n + k] * x[k]; x[r] = s / M[r * n + r]; }
  return x;
}

/** The inverse of a symmetric n × n matrix (column by column); null if singular. */
function inverse(A, n) {
  const inv = new Float64Array(n * n);
  for (let c = 0; c < n; c++) {
    const e = new Float64Array(n); e[c] = 1;
    const x = solve(A, e, n);
    if (!x) return null;
    for (let r = 0; r < n; r++) inv[r * n + c] = x[r];
  }
  return inv;
}

/**
 * The model at x: the baseline Σ b_j t^j, t = (x − xm)/xs, plus Σ A exp(−(x − μ)²/(2σ²)).
 * p = [b_0 … b_order, A_1, μ_1, σ_1, A_2, …].
 */
export function lineModel(p, x, order, xm, xs) {
  const t = (x - xm) / xs;
  let y = 0, tp = 1;
  for (let j = 0; j <= order; j++) { y += p[j] * tp; tp *= t; }
  for (let i = order + 1; i + 2 < p.length; i += 3) { const d = (x - p[i + 1]) / p[i + 2]; y += p[i] * Math.exp(-0.5 * d * d); }
  return y;
}

/**
 * First guesses: the baseline from the median of the outer fifths of the range; then, one component at a time, the
 * largest remaining excursion (emission or absorption), its width from where it falls to half.
 */
export function guessLines(x, y, ncomp, order) {
  const n = x.length, idx = [];
  for (let k = 0; k < n; k++) if (Number.isFinite(y[k]) && Number.isFinite(x[k])) idx.push(k);
  const edge = Math.max(1, Math.round(idx.length / 5));
  const outer = [...idx.slice(0, edge), ...idx.slice(-edge)].map((k) => y[k]).sort((a, b) => a - b);
  const b0 = outer.length ? outer[outer.length >> 1] : 0;
  const r = Float64Array.from(y, (v) => (Number.isFinite(v) ? v - b0 : 0));
  const dx = n > 1 ? Math.abs(x[n - 1] - x[0]) / (n - 1) : 1;
  const p = [b0, ...Array(order).fill(0)];
  for (let c = 0; c < ncomp; c++) {
    let kp = idx[0] ?? 0;
    for (const k of idx) if (Math.abs(r[k]) > Math.abs(r[kp])) kp = k;
    const A = r[kp];
    if (!A) break;
    let lo = kp, hi = kp;
    while (lo > 0 && Math.abs(r[lo - 1]) > Math.abs(A) / 2 && Math.sign(r[lo - 1]) === Math.sign(A)) lo--;
    while (hi < n - 1 && Math.abs(r[hi + 1]) > Math.abs(A) / 2 && Math.sign(r[hi + 1]) === Math.sign(A)) hi++;
    const s = Math.max(dx, (Math.abs(x[hi] - x[lo]) + dx) / FWHM_PER_SIGMA);
    p.push(A, x[kp], s);
    for (let k = 0; k < n; k++) { const d = (x[k] - x[kp]) / s; r[k] -= A * Math.exp(-0.5 * d * d); }
  }
  return p;
}

/**
 * Fit a spectrum's channels k0 … k1: `ncomp` Gaussians on a baseline of `order`.
 * @param {ArrayLike<number>} xAll  the axis value of each channel
 * @param {ArrayLike<number>} yAll  the spectrum
 * @returns {{ok: boolean, message?: string, order: number, components: {peak, center, sigma, fwhm, area, err: {peak, center, sigma, fwhm, area}}[],
 *   baseline: number[], baselineErr: number[], xm: number, xs: number, rms: number, chi2: number, dof: number, iterations: number,
 *   model: (x: number) => number, base: (x: number) => number}}
 */
export function fitLines(xAll, yAll, { ncomp = 1, order = 0, k0 = 0, k1 = xAll.length - 1, guess = null, maxIter = 200 } = {}) {
  const a = Math.max(0, Math.min(k0, k1)), b = Math.min(xAll.length - 1, Math.max(k0, k1));
  const X = [], Y = [];
  for (let k = a; k <= b; k++) if (Number.isFinite(xAll[k]) && Number.isFinite(yAll[k])) { X.push(xAll[k]); Y.push(yAll[k]); }
  const np = order + 1 + 3 * ncomp, m = X.length;
  const fail = (message) => ({ ok: false, message, order, components: [], baseline: [], baselineErr: [], rms: NaN, chi2: NaN, dof: m - np, iterations: 0, xm: 0, xs: 1, model: () => NaN, base: () => NaN });
  if (m <= np) return fail(`Too few channels: ${m} for ${np} parameters.`);
  const xLo = Math.min(...X), xHi = Math.max(...X), span = xHi - xLo || 1;
  const xm = (xLo + xHi) / 2, xs = (xHi - xLo) / 2 || 1;
  let p = Float64Array.from(guess ?? guessLines(X, Y, ncomp, order));
  if (p.length !== np) return fail('No line found to fit.');
  const resid = (q) => { let s = 0; for (let i = 0; i < m; i++) { const d = Y[i] - lineModel(q, X[i], order, xm, xs); s += d * d; } return s; };
  const jac = (q) => {
    const J = new Float64Array(m * np);
    for (let i = 0; i < m; i++) {
      const t = (X[i] - xm) / xs;
      let tp = 1;
      for (let j = 0; j <= order; j++) { J[i * np + j] = tp; tp *= t; }
      for (let j = order + 1; j < np; j += 3) {
        const A = q[j], mu = q[j + 1], s = q[j + 2], d = (X[i] - mu) / s, e = Math.exp(-0.5 * d * d);
        J[i * np + j] = e; J[i * np + j + 1] = (A * e * d) / s; J[i * np + j + 2] = (A * e * d * d) / s;
      }
    }
    return J;
  };
  let S = resid(p), lambda = 1e-3, it = 0, done = false;
  for (; it < maxIter && !done; it++) {
    const J = jac(p), JTJ = new Float64Array(np * np), g = new Float64Array(np);
    for (let i = 0; i < m; i++) {
      const r = Y[i] - lineModel(p, X[i], order, xm, xs);
      for (let u = 0; u < np; u++) { const ju = J[i * np + u]; g[u] += ju * r; for (let v = u; v < np; v++) JTJ[u * np + v] += ju * J[i * np + v]; }
    }
    for (let u = 0; u < np; u++) for (let v = 0; v < u; v++) JTJ[u * np + v] = JTJ[v * np + u];
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const M = Float64Array.from(JTJ);
      for (let u = 0; u < np; u++) M[u * np + u] *= 1 + lambda;
      const d = solve(M, g, np);
      if (!d) { lambda *= 10; continue; }
      const q = Float64Array.from(p, (v, i) => v + d[i]);
      for (let j = order + 3; j < np; j += 3) q[j] = Math.abs(q[j]) || 1e-12; // (σ > 0)
      // A component may not wander far from the channels fitted, nor grow wider than twice their span
      let wild = false;
      for (let j = order + 1; j < np; j += 3) if (!(q[j + 1] > xLo - span && q[j + 1] < xHi + span && q[j + 2] < 2 * span) || !Number.isFinite(q[j])) wild = true;
      if (wild) { lambda *= 10; continue; }
      const Sq = resid(q);
      if (Sq < S) { const rel = (S - Sq) / Math.max(S, 1e-300); p = q; S = Sq; lambda = Math.max(lambda / 10, 1e-12); improved = true; if (rel < 1e-10) done = true; break; }
      lambda *= 10;
    }
    if (!improved) break;
  }
  const dof = m - np, chi2 = S / Math.max(1, dof), rms = Math.sqrt(chi2);
  // Uncertainties: the covariance (JᵀJ)⁻¹ scaled by the reduced χ²
  const J = jac(p), JTJ = new Float64Array(np * np);
  for (let i = 0; i < m; i++) for (let u = 0; u < np; u++) for (let v = 0; v < np; v++) JTJ[u * np + v] += J[i * np + u] * J[i * np + v];
  const C = inverse(JTJ, np);
  const err = (u) => (C && C[u * np + u] > 0 ? Math.sqrt(C[u * np + u] * chi2) : NaN);
  const cov = (u, v) => (C ? C[u * np + v] * chi2 : NaN);
  const components = [];
  for (let j = order + 1; j < np; j += 3) {
    const A = p[j], mu = p[j + 1], s = p[j + 2], eA = err(j), eS = err(j + 2);
    const area = A * s * Math.sqrt(2 * Math.PI);
    // σ(area)² = 2π (s² σA² + A² σs² + 2 A s cov(A, s))
    const eArea = Math.sqrt(Math.max(0, 2 * Math.PI * (s * s * eA * eA + A * A * eS * eS + 2 * A * s * cov(j, j + 2))));
    components.push({ peak: A, center: mu, sigma: s, fwhm: s * FWHM_PER_SIGMA, area, err: { peak: eA, center: err(j + 1), sigma: eS, fwhm: eS * FWHM_PER_SIGMA, area: eArea } });
  }
  components.sort((u, v) => u.center - v.center);
  const pp = Float64Array.from(p);
  const base = (x) => lineModel(Float64Array.from(pp.slice(0, order + 1)), x, order, xm, xs);
  return {
    ok: true, order, components, baseline: Array.from(p.slice(0, order + 1)), baselineErr: Array.from({ length: order + 1 }, (_, j) => err(j)),
    xm, xs, rms, chi2, dof, iterations: it, model: (x) => lineModel(pp, x, order, xm, xs), base,
  };
}
