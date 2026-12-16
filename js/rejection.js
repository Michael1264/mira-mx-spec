/**
 * Outlier rejection for stacking: which of one pixel's values, across the
 * images, are left out before they are averaged. Own code, after the
 * published methods:
 *  - Winsorized sigma clipping: σ estimated from the values Winsorized at
 *    1.5 σ about the center (Huber 1981, Robust Statistics, §5; the factor
 *    1.134 makes the Winsorized standard deviation an estimate of σ for
 *    Gaussian noise), iterated to convergence, then values beyond k σ of the
 *    center rejected, again until none is.
 *  - The generalized extreme Studentized deviate (ESD) test (Rosner 1983,
 *    Technometrics 25, 165): up to r outliers tested one at a time against
 *    critical values from Student's t distribution, at significance α.
 * Student's t distribution through the regularized incomplete beta function
 * (Abramowitz & Stegun 26.7.1 and 26.5; the continued fraction evaluated by
 * the modified Lentz method). No DOM (unit-tested).
 */

/** The Winsorization limit and the factor that turns the Winsorized standard deviation into σ. */
const WINSOR_K = 1.5, WINSOR_C = 1.134;

/** Scratch arrays reused from one pixel to the next (allocating them for every pixel is slow, and on many cores at once slower still). */
const scratch = { f64: new Float64Array(64), i32: new Int32Array(64), u8: new Uint8Array(64) };
function grow(n) {
  if (scratch.f64.length < n) { const m = Math.max(n, scratch.f64.length * 2); scratch.f64 = new Float64Array(m); scratch.i32 = new Int32Array(m); scratch.u8 = new Uint8Array(m); }
  return scratch;
}

function median(w, n) { return n & 1 ? w[n >> 1] : 0.5 * (w[n / 2 - 1] + w[n / 2]); }

/**
 * Robust center and σ of n values by Winsorization.
 * @param {ArrayLike<number>} v
 * @param {number} n
 * @param {Float64Array} work  at least n long
 * @param {number} [floor]  σ is at least this (the images' own noise)
 * @returns {{center: number, sigma: number}}
 */
export function winsorizedSigma(v, n, work, floor = 0) {
  const w = work.subarray(0, n);
  for (let i = 0; i < n; i++) w[i] = v[i];
  w.sort();
  let center = median(w, n);
  for (let i = 0; i < n; i++) w[i] = Math.abs(v[i] - center);
  w.sort();
  let sigma = 1.4826 * median(w, n);
  if (!(sigma > 0)) {
    // (two passes, about the mean, so a large level keeps its digits)
    let s = 0, s2 = 0;
    for (let i = 0; i < n; i++) s += v[i];
    const mu = s / n;
    for (let i = 0; i < n; i++) s2 += (v[i] - mu) ** 2;
    sigma = Math.sqrt(s2 / n);
  }
  sigma = Math.max(sigma, floor);
  if (!(sigma > 0)) return { center, sigma: 0 };
  for (let it = 0; it < 20; it++) {
    const lo = center - WINSOR_K * sigma, hi = center + WINSOR_K * sigma;
    // (sums about the current center, so the digits of a large level aren't lost)
    let s = 0, s2 = 0;
    for (let i = 0; i < n; i++) { const x = (v[i] < lo ? lo : v[i] > hi ? hi : v[i]) - center; s += x; s2 += x * x; }
    const m = center + s / n, sd = Math.sqrt(Math.max(0, (s2 - (s * s) / n) / Math.max(1, n - 1)));
    const next = Math.max(WINSOR_C * sd, floor);
    const done = Math.abs(next - sigma) <= 5e-4 * sigma;
    center = m; sigma = next;
    if (done || !(sigma > 0)) break;
  }
  return { center, sigma };
}

/**
 * Winsorized sigma clipping: keep[i] = 1 for the values kept. At least half
 * the values are always kept (those nearest the center).
 * @returns {number}  how many were kept
 */
export function winsorizedClip(v, n, keep, work, { k = 3, floor = 0 } = {}) {
  keep.fill(1, 0, n);
  if (n < 3) return n;
  const { f64: vals, i32: idx } = grow(n);
  let m = n;
  for (let i = 0; i < n; i++) { vals[i] = v[i]; idx[i] = i; }
  for (let round = 0; round < 10 && m >= 3; round++) {
    const { center, sigma } = winsorizedSigma(vals, m, work, floor);
    if (!(sigma > 0)) break;
    let j = 0;
    for (let i = 0; i < m; i++) {
      if (Math.abs(vals[i] - center) > k * sigma) keep[idx[i]] = 0;
      else { vals[j] = vals[i]; idx[j++] = idx[i]; }
    }
    if (j === m) break;
    if (j < Math.ceil(n / 2)) {
      // Too many left out: keep the half nearest the center
      const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => Math.abs(v[a] - center) - Math.abs(v[b] - center));
      keep.fill(0, 0, n);
      for (let i = 0; i < Math.ceil(n / 2); i++) keep[order[i]] = 1;
      return Math.ceil(n / 2);
    }
    m = j;
  }
  return m;
}

// ---------------------------------------------------------------- Student's t

/** ln Γ(x), x > 0 (Lanczos approximation, g = 7, 9 terms). */
function lnGamma(x) {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** The continued fraction of the incomplete beta function (modified Lentz). */
function betaFraction(a, b, x) {
  const TINY = 1e-300;
  let c = 1, d = 1 - (a + b) * x / (a + 1);
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < TINY) d = TINY;
    c = 1 + aa / c; if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return h;
}

/** The regularized incomplete beta function I_x(a, b). */
export function incompleteBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbt = lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  return x < (a + 1) / (a + b + 2) ? Math.exp(lbt) * betaFraction(a, b, x) / a : 1 - Math.exp(lbt) * betaFraction(b, a, 1 - x) / b;
}

/** P(T ≤ t) for Student's t with ν degrees of freedom. */
export function studentCdf(t, nu) {
  const p = 0.5 * incompleteBeta(nu / (nu + t * t), nu / 2, 0.5);
  return t >= 0 ? 1 - p : p;
}

/** The t with P(T ≤ t) = p (0.5 < p < 1), by bisection. */
export function studentQuantile(p, nu) {
  let lo = 0, hi = 1;
  while (studentCdf(hi, nu) < p && hi < 1e8) hi *= 2;
  for (let i = 0; i < 200 && hi - lo > 1e-12 * hi; i++) {
    const mid = 0.5 * (lo + hi);
    if (studentCdf(mid, nu) < p) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}

const critCache = new Map();
/**
 * The generalized ESD test's critical values λ_i (i = 1 … r) for n values at significance α:
 * λ_i = (n − i) t / √((n − i − 1 + t²)(n − i + 1)), t the quantile 1 − α/(2(n − i + 1)) of Student's t with n − i − 1 degrees of freedom.
 */
export function esdCriticalValues(n, r, alpha = 0.05) {
  const key = `${n}:${r}:${alpha}`;
  let lam = critCache.get(key);
  if (lam) return lam;
  lam = new Float64Array(r + 1);
  for (let i = 1; i <= r; i++) {
    const nu = n - i - 1;
    if (nu < 1) { lam[i] = Infinity; continue; }
    const t = studentQuantile(1 - alpha / (2 * (n - i + 1)), nu);
    lam[i] = (n - i) * t / Math.sqrt((nu + t * t) * (n - i + 1));
  }
  critCache.set(key, lam);
  return lam;
}

/**
 * The generalized ESD test: keep[i] = 0 for the outliers among n values.
 * Up to `maxFrac` of the values (at least one) are tested; σ is at least
 * `floor`, so values that differ by no more than the noise are never outliers.
 * @returns {number}  how many were kept
 */
export function esdReject(v, n, keep, { alpha = 0.05, maxFrac = 0.3, floor = 0 } = {}) {
  keep.fill(1, 0, n);
  const r = Math.min(n - 3, Math.max(1, Math.floor(maxFrac * n)));
  if (n < 4 || r < 1) return n;
  const lam = esdCriticalValues(n, r, alpha);
  const { i32: removed, u8: out } = grow(n);
  out.fill(0, 0, n);
  let s = 0, s2 = 0;
  for (let i = 0; i < n; i++) { s += v[i]; s2 += v[i] * v[i]; }
  let m = n, found = 0;
  for (let i = 1; i <= r; i++) {
    const mean = s / m;
    const sd = Math.max(Math.sqrt(Math.max(0, (s2 - m * mean * mean) / (m - 1))), floor);
    if (!(sd > 0)) break;
    let j = -1, dev = -1;
    for (let q = 0; q < n; q++) if (!out[q]) { const d = Math.abs(v[q] - mean); if (d > dev) { dev = d; j = q; } }
    out[j] = 1; removed[i - 1] = j;
    s -= v[j]; s2 -= v[j] * v[j]; m--;
    if (dev / sd > lam[i]) found = i;
  }
  for (let i = 0; i < found; i++) keep[removed[i]] = 0;
  return n - found;
}
