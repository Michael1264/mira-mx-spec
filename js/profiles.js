/**
 * Line profile models fitted to a line with its continuum taken off: the
 * choices of the Fitting Model list in the LINE MEASUREMENT section. No DOM
 * dependencies (tested in tests/spectrum.test.mjs).
 *
 *   gaussian      A exp(−(x−c)²/2σ²): Doppler (thermal, turbulent) broadening
 *   lorentzian    A / (1 + ((x−c)/γ)²): natural and pressure (collisional) broadening
 *   voigt         F · V(x; σ, γ), the convolution of the two (Humlíček 1982),
 *                 for lines with both Doppler cores and damping wings
 *   pseudovoigt   A [η L + (1−η) G], both with the same FWHM: a quick Voigt
 *   gausshermite  A exp(−w²/2) [1 + h3 H3(w) + h4 H4(w)], w = (x−c)/σ: a Gaussian
 *                 made asymmetric (h3) or peakier / flatter (h4) (van der Marel & Franx 1993)
 *   gauss2        two Gaussians: blends and two velocity components
 *   gauss3 … gauss5  three to five Gaussians (as Mira MX's Line fit, up to five
 *                 components), each started where the fit with one fewer
 *                 leaves the most behind
 *   lorentz2      two Lorentzians, and voigt2 two Voigts, likewise
 *
 * Every model is fitted by Levenberg–Marquardt with a numerical Jacobian,
 * weighted by the errors when there are any. The center, FWHM and flux (and
 * so the equivalent width) are worked out from the parameters, and their
 * errors from the parameters' covariance.
 */

const SQRT2PI = Math.sqrt(2 * Math.PI);
const FWHM_G = 2 * Math.sqrt(2 * Math.LN2); // FWHM / σ of a Gaussian

/** Fitting Model choices: key → label ('none': no fit, the direct values). */
export const FIT_MODELS = {
  none: 'None',
  gaussian: 'Gaussian',
  lorentzian: 'Lorentzian',
  voigt: 'Voigt',
  pseudovoigt: 'Pseudo-Voigt',
  gausshermite: 'Gauss-Hermite',
  gauss2: 'Double Gaussian',
  gauss3: 'Triple Gaussian',
  gauss4: '4 Gaussians',
  gauss5: '5 Gaussians',
  lorentz2: 'Double Lorentzian',
  voigt2: 'Double Voigt',
};

/**
 * Re w(x + iy) for y ≥ 0, w the Faddeeva function, by Humlíček's (1982)
 * four-region rational approximation (relative accuracy about 1e-4).
 */
export function faddeevaRe(x, y) {
  // complex helpers on [re, im]
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const mul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
  const div = (a, b) => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
  const c = (r) => [r, 0];
  const poly = (t, coef) => coef.reduceRight((acc, k) => add(mul(acc, t), c(k)), c(0));
  const t = [y, -x];
  const s = Math.abs(x) + y;
  let w;
  if (s >= 15) w = div(mul(t, c(0.5641896)), add(c(0.5), mul(t, t)));
  else if (s >= 5.5) {
    const u = mul(t, t);
    w = div(mul(t, add(c(1.410474), mul(u, c(0.5641896)))), add(c(0.75), mul(u, add(c(3), u))));
  } else if (y >= 0.195 * Math.abs(x) - 0.176) {
    w = div(poly(t, [16.4955, 20.20933, 11.96482, 3.778987, 0.5642236]), poly(t, [16.4955, 38.82363, 39.27121, 21.69274, 6.699398, 1]));
  } else {
    const u = mul(t, t);
    const num = poly(u, [36183.31, -3321.9905, 1540.787, -219.0313, 35.76683, -1.320522, 0.56419]);
    const den = poly(u, [32066.6, -24322.84, 9022.228, -2186.181, 364.2191, -61.57037, 1.841439, -1]);
    const e = Math.exp(u[0]);
    w = add([e * Math.cos(u[1]), e * Math.sin(u[1])], [-div(mul(t, num), den)[0], -div(mul(t, num), den)[1]]);
  }
  return w[0];
}

/** The Voigt profile (area 1) at offset d from its center. */
export function voigt(d, sigma, gamma) {
  if (!(gamma > 0)) return Math.exp(-0.5 * (d / sigma) ** 2) / (sigma * SQRT2PI);
  if (!(sigma > 0)) return gamma / (Math.PI * (d * d + gamma * gamma));
  return faddeevaRe(d / (sigma * Math.SQRT2), gamma / (sigma * Math.SQRT2)) / (sigma * SQRT2PI);
}

/** FWHM of a Voigt profile (Olivero & Longbothum 1977, about 0.02% accurate). */
export const voigtFwhm = (sigma, gamma) => { const fg = FWHM_G * sigma, fl = 2 * gamma; return 0.5346 * fl + Math.sqrt(0.2166 * fl * fl + fg * fg); };

const H3 = (w) => (2 * Math.SQRT2 * w ** 3 - 3 * Math.SQRT2 * w) / Math.sqrt(6);
const H4 = (w) => (4 * w ** 4 - 12 * w * w + 3) / Math.sqrt(24);

/**
 * Each model: its parameters, the function, a start from a first guess
 * {amp, center, sigma} (sigma from the direct FWHM), a clean-up applied after
 * each step (positive widths, η in 0..1), and the derived values.
 */
const MODELS = {
  gaussian: {
    params: ['amp', 'center', 'sigma'],
    f: (p, x) => p[0] * Math.exp(-0.5 * ((x - p[1]) / p[2]) ** 2),
    start: (s) => [s.amp, s.center, s.sigma],
    fix: (p) => { p[2] = Math.abs(p[2]); },
    widen: (p, w) => { p[2] = Math.max(p[2], w / FWHM_G); },
    center: (p) => p[1], fwhm: (p) => FWHM_G * p[2], flux: (p) => p[0] * p[2] * SQRT2PI,
    brief: (p, e) => [`σ ${fmtPm(p[2], e[2])}`],
  },
  lorentzian: {
    params: ['amp', 'center', 'gamma'],
    f: (p, x) => p[0] / (1 + ((x - p[1]) / p[2]) ** 2),
    start: (s) => [s.amp, s.center, (FWHM_G * s.sigma) / 2],
    fix: (p) => { p[2] = Math.abs(p[2]); },
    widen: (p, w) => { p[2] = Math.max(p[2], w / 2); },
    center: (p) => p[1], fwhm: (p) => 2 * p[2], flux: (p) => Math.PI * p[0] * p[2],
    brief: (p, e) => [`γ ${fmtPm(p[2], e[2])}`],
  },
  voigt: {
    params: ['area', 'center', 'sigma', 'gamma'],
    f: (p, x) => p[0] * voigt(x - p[1], p[2], p[3]),
    start: (s) => [s.amp * s.sigma * SQRT2PI, s.center, s.sigma * 0.8, s.sigma * 0.3],
    fix: (p) => { p[2] = Math.abs(p[2]); p[3] = Math.abs(p[3]); },
    widen: (p, w) => { const f = voigtFwhm(p[2], p[3]); if (!(f >= w)) { const k = f > 0 ? w / f : 1; p[2] = p[2] * k || w / FWHM_G; p[3] *= k; } },
    center: (p) => p[1], fwhm: (p) => voigtFwhm(p[2], p[3]), flux: (p) => p[0],
    extra: (p, e) => [`Gaussian FWHM ${fmtPm(FWHM_G * p[2], FWHM_G * e[2])}`, `Lorentzian FWHM ${fmtPm(2 * p[3], 2 * e[3])}`],
    brief: (p, e) => [`σ ${fmtPm(p[2], e[2])}`, `γ ${fmtPm(p[3], e[3])}`],
  },
  pseudovoigt: {
    params: ['amp', 'center', 'fwhm', 'eta'],
    f: (p, x) => {
      const d2 = ((x - p[1]) / p[2]) ** 2;
      return p[0] * (p[3] / (1 + 4 * d2) + (1 - p[3]) * Math.exp(-4 * Math.LN2 * d2));
    },
    start: (s) => [s.amp, s.center, FWHM_G * s.sigma, 0.5],
    fix: (p) => { p[2] = Math.abs(p[2]); p[3] = Math.min(1, Math.max(0, p[3])); },
    widen: (p, w) => { p[2] = Math.max(p[2], w); },
    center: (p) => p[1], fwhm: (p) => p[2],
    flux: (p) => (p[0] * p[2] / 2) * (p[3] * Math.PI + (1 - p[3]) * Math.sqrt(Math.PI / Math.LN2)),
    extra: (p, e) => [`η (Lorentzian fraction) ${fmtPm(p[3], e[3])}`],
    brief: (p, e) => [`η ${fmtPm(p[3], e[3])}`],
  },
  gausshermite: {
    params: ['amp', 'center', 'sigma', 'h3', 'h4'],
    f: (p, x) => { const w = (x - p[1]) / p[2]; return p[0] * Math.exp(-0.5 * w * w) * (1 + p[3] * H3(w) + p[4] * H4(w)); },
    start: (s) => [s.amp, s.center, s.sigma, 0, 0],
    fix: (p) => { p[2] = Math.abs(p[2]); p[3] = Math.max(-0.4, Math.min(0.4, p[3])); p[4] = Math.max(-0.4, Math.min(0.4, p[4])); },
    widen: (p, w) => { p[2] = Math.max(p[2], w / FWHM_G); },
    center: (p) => p[1], fwhm: null, flux: (p) => p[0] * p[2] * SQRT2PI * (1 + (p[4] * Math.sqrt(6)) / 4),
    extra: (p, e) => [`h3 ${fmtPm(p[3], e[3])}`, `h4 ${fmtPm(p[4], e[4])}`],
    brief: (p, e) => [`σ ${fmtPm(p[2], e[2])}`, `h3 ${fmtPm(p[3], e[3])}`, `h4 ${fmtPm(p[4], e[4])}`],
  },
};

/**
 * N components of a single-line model, summed (two for the Double models, up
 * to five Gaussians). Component 1 is the bluest. The center is the
 * flux-weighted mean, the flux the sum, and the FWHM is measured on the fitted
 * curve; fitProfile adds each component's values.
 */
function multi(single, N = 2) {
  const k = single.params.length;
  const part = (p, c) => p.slice(c * k, c * k + k);
  const comps = Array.from({ length: N }, (_, c) => c);
  // First guess: the components spread evenly across the line, narrower than it
  const spread = (s) => comps.flatMap((c) => single.start({ ...s, amp: s.amp * 0.8, center: s.center + s.sigma * 1.2 * (c - (N - 1) / 2) / Math.max(1, (N - 1) / 2) * 0.5, sigma: s.sigma * (N > 2 ? 0.5 : 0.7) }));
  return {
    single, k, n: N,
    params: comps.flatMap((c) => single.params.map((n) => `${n}${c + 1}`)),
    f: (p, x) => { let y = 0; for (const c of comps) y += single.f(part(p, c), x); return y; },
    start: spread,
    fix: (p) => {
      const parts = comps.map((c) => part(p, c));
      for (const q of parts) single.fix(q);
      parts.sort((a, b) => single.center(a) - single.center(b));
      parts.forEach((q, c) => { for (let i = 0; i < k; i++) p[c * k + i] = q[i]; });
    },
    widen: (p, w) => { for (const c of comps) { const q = part(p, c); single.widen(q, w); for (let i = 0; i < k; i++) p[c * k + i] = q[i]; } },
    center: (p) => {
      let fs = 0, fc = 0;
      for (const c of comps) { const q = part(p, c), f = single.flux(q); fs += f; fc += f * single.center(q); }
      return fc / fs;
    },
    fwhm: null,
    flux: (p) => comps.reduce((s, c) => s + single.flux(part(p, c)), 0),
    brief: () => [],
  };
}
MODELS.gauss2 = multi(MODELS.gaussian, 2);
MODELS.gauss3 = multi(MODELS.gaussian, 3);
MODELS.gauss4 = multi(MODELS.gaussian, 4);
MODELS.gauss5 = multi(MODELS.gaussian, 5);
MODELS.lorentz2 = multi(MODELS.lorentzian, 2);
MODELS.voigt2 = multi(MODELS.voigt, 2);

/** The models of several components: key → how many. */
export const COMPONENTS = Object.fromEntries(Object.entries(MODELS).filter(([, M]) => M.n).map(([key, M]) => [key, M.n]));

function fmtNum(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  return a !== 0 && (a >= 1e5 || a < 1e-3) ? v.toExponential(3) : String(+v.toPrecision(5));
}
/** Value ± error, with the error to two significant figures and the value to match. */
function fmtPm(v, e) {
  if (!(Number.isFinite(e) && e > 0) || !Number.isFinite(v)) return fmtNum(v);
  const a = Math.max(Math.abs(v), e);
  if (a >= 1e5 || a < 1e-3) return `${v.toExponential(2)} ± ${e.toExponential(1)}`;
  const d = Math.max(0, Math.min(8, 1 - Math.floor(Math.log10(e))));
  return `${v.toFixed(d)} ± ${e.toFixed(d)}`;
}

/** Full width at half maximum of a curve f near center c, found on a fine grid out to ±span. */
function numericFwhm(f, c, span) {
  const n = 2001;
  let peak = 0, pk = 0;
  const xs = [], ys = [];
  for (let i = 0; i < n; i++) { const x = c - span + (2 * span * i) / (n - 1); const y = f(x); xs.push(x); ys.push(y); if (Math.abs(y) > Math.abs(peak)) { peak = y; pk = i; } }
  if (!peak) return NaN;
  const half = Math.abs(peak) / 2, v = ys.map((y) => Math.sign(peak) * y);
  let l = pk, r = pk;
  while (l > 0 && v[l] > half) l--;
  while (r < n - 1 && v[r] > half) r++;
  if (v[l] > half || v[r] > half) return NaN;
  const xl = xs[l] + ((half - v[l]) * (xs[l + 1] - xs[l])) / (v[l + 1] - v[l]);
  const xr = xs[r - 1] + ((half - v[r - 1]) * (xs[r] - xs[r - 1])) / (v[r] - v[r - 1]);
  return xr - xl;
}

/**
 * @typedef {Object} ProfileFit
 * @property {string} model
 * @property {number[]} params  @property {number[]} paramErr
 * @property {number} center  @property {number} centerErr
 * @property {number} fwhm  @property {number} fwhmErr
 * @property {number} flux  @property {number} fluxErr
 * @property {number} ew  @property {number} ewErr
 * @property {number} chi2r
 * @property {string[]} notes   model-specific values (h3, h4, η, components…)
 * @property {string[]} brief   the model's shape parameters, briefly (σ, γ, η, h3, h4, components)
 * @property {Array<{center:number,centerErr:number,fwhm:number,fwhmErr:number,flux:number,fluxErr:number,ew:number,ewErr:number}>} [components]  Double Gaussian: each component
 * @property {(x: number) => number} at   the fitted profile (without the continuum)
 */

/**
 * Fit a profile model to y (the line minus the continuum) at x.
 * @param {string} model  a key of FIT_MODELS other than 'none'
 * @param {ArrayLike<number>} x
 * @param {ArrayLike<number>} y
 * @param {ArrayLike<number>} err  NaN where unknown
 * @param {{amp: number, center: number, sigma: number}} start
 * @param {number} [contAt]  continuum at the line, for the equivalent width
 * @param {Map<string, ProfileFit|null>|null} [cache]  fits of fewer components already made for this line (the
 *   starts of a fit of more), shared by the calls for one line
 * @returns {ProfileFit|null}
 */
export function fitProfile(model, x, y, err, start, contAt = NaN, cache = null) {
  const M = MODELS[model];
  const n = x.length;
  if (!M || n < M.params.length + 2) return null;
  let scale = 0;
  for (let k = 0; k < n; k++) if (Math.abs(y[k]) > scale) scale = Math.abs(y[k]);
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const ys = Array.from(y, (v) => v / scale);
  const haveErr = Array.prototype.every.call(err, (e) => Number.isFinite(e) && e > 0);
  const w = Array.from(x, (_, k) => (haveErr ? (scale / err[k]) ** 2 : 1));
  const lo = Math.min(x[0], x[n - 1]), hi = Math.max(x[0], x[n - 1]), span = hi - lo;
  // Amplitude-like parameters are scaled with y (area parameters too)
  const ampIdx = M.params.map((name, k) => (/^(amp|area)/.test(name) ? k : -1)).filter((k) => k >= 0);
  const s0 = { ...start, sigma: Math.abs(start.sigma) > 0 ? Math.abs(start.sigma) : span / 8 };
  const starts = [M.start(s0)];
  // Several components: also start the last one where the fit with one fewer (a single component, for two) leaves
  // the most behind, the others where that fit put them
  if (M.single) {
    const fewer = Object.keys(MODELS).find((key) => (M.n === 2 ? MODELS[key] === M.single : MODELS[key].single === M.single && MODELS[key].n === M.n - 1));
    let g = cache?.get(fewer);
    if (g === undefined) { g = fewer ? fitProfile(fewer, x, y, err, start, NaN, cache) : null; cache?.set(fewer, g); }
    if (g) {
      // (the largest residual on the line's side; past two components, on either side, since a blend may mix
      // emission and absorption)
      const sgn = Math.sign(g.flux) || 1, either = M.n > 2;
      let kr = -1, best = 0;
      for (let k = 0; k < n; k++) { const r = (y[k] - g.at(x[k])) * sgn; if ((either ? Math.abs(r) : r) > Math.abs(best)) { best = r; kr = k; } }
      if (kr >= 0) {
        const widths = (g.components ?? []).map((c) => c.fwhm).filter((v) => v > 0);
        const sg = (widths.length ? Math.min(...widths) : g.fwhm) / FWHM_G;
        const next = M.single.start({ amp: best * sgn, center: x[kr], sigma: sg * 0.8 });
        const peak = Math.abs(g.at(g.center)) || 1;
        starts.push([...g.params, ...next]);
        // (the others lowered a little, to make room for it)
        const lower = Math.max(0.3, 1 - (0.5 * Math.abs(best)) / peak), kk = M.k;
        starts.push([...g.params.map((v, i) => (i % kk === 0 ? v * lower : v)), ...next]);
      }
    }
  }
  // No line (or component) narrower than two points (the Nyquist limit): the data cannot show a narrower one, and a
  // fit left free could put a spike between two points, far deeper (or higher) than the line, with a huge error
  const gaps = []; for (let k = 1; k < n; k++) { const g = Math.abs(x[k] - x[k - 1]); if (g > 0) gaps.push(g); }
  gaps.sort((a, b) => a - b);
  const minFwhm = gaps.length ? 2 * gaps[gaps.length >> 1] : 0;
  const fix = (q) => { M.fix(q); if (minFwhm > 0) M.widen?.(q, minFwhm); };
  const np = M.params.length;
  const chi2 = (q) => { let s = 0; for (let k = 0; k < n; k++) s += w[k] * (ys[k] - M.f(q, x[k])) ** 2; return s; };
  const jac = (q) => {
    const J = Array.from({ length: n }, () => new Array(np));
    for (let a = 0; a < np; a++) {
      const h = Math.max(1e-7 * Math.abs(q[a]), a === 1 || /center/.test(M.params[a]) ? 1e-7 * span : 1e-9) || 1e-9;
      const qp = q.slice(), qm = q.slice(); qp[a] += h; qm[a] -= h;
      for (let k = 0; k < n; k++) J[k][a] = (M.f(qp, x[k]) - M.f(qm, x[k])) / (2 * h);
    }
    return J;
  };
  const run = (p0) => {
  let p = p0.slice();
  for (const k of ampIdx) p[k] /= scale;
  fix(p);
  let c2 = chi2(p), lambda = 1e-3, JTJ = null;
  for (let it = 0; it < 200; it++) {
    const J = jac(p);
    const A = Array.from({ length: np }, () => new Array(np).fill(0));
    const g = new Array(np).fill(0);
    for (let k = 0; k < n; k++) {
      const r = ys[k] - M.f(p, x[k]);
      for (let a = 0; a < np; a++) {
        g[a] += w[k] * J[k][a] * r;
        for (let b = 0; b < np; b++) A[a][b] += w[k] * J[k][a] * J[k][b];
      }
    }
    JTJ = A;
    const damped = A.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-15 : v)));
    const step = solve(damped, g);
    if (!step.every(Number.isFinite)) { lambda *= 10; if (lambda > 1e12) break; continue; }
    const trial = p.map((v, a) => v + step[a]);
    fix(trial);
    const c2t = chi2(trial);
    if (Number.isFinite(c2t) && c2t < c2) {
      const done = c2 - c2t <= 1e-10 * c2;
      p = trial; c2 = c2t; lambda = Math.max(lambda / 10, 1e-12);
      if (done) break;
    } else {
      lambda *= 10;
      if (lambda > 1e12) break;
    }
  }
  return { p, c2, JTJ };
  };
  let best = null;
  for (const st of starts) {
    if (!st.every(Number.isFinite)) continue;
    const r = run(st);
    if (r.p.every(Number.isFinite) && r.JTJ && Number.isFinite(r.c2) && (!best || r.c2 < best.c2)) best = r;
  }
  if (!best) return null;
  const { p, c2, JTJ } = best;
  const dof = Math.max(1, n - np);
  const chi2r = c2 / dof;
  let cov = invert(JTJ).map((row) => row.map((v) => v * (haveErr ? 1 : chi2r)));
  // Back to the data's units
  const unscale = (q) => { const o = q.slice(); for (const k of ampIdx) o[k] *= scale; return o; };
  const P = unscale(p);
  cov = cov.map((row, a) => row.map((v, b) => v * (ampIdx.includes(a) ? scale : 1) * (ampIdx.includes(b) ? scale : 1)));
  const perr = cov.map((row, a) => Math.sqrt(Math.max(0, row[a])));
  const at = (xx) => M.f(P, xx);
  const fwhmOf = (q) => (M.fwhm ? M.fwhm(q) : numericFwhm((xx) => M.f(q, xx), M.center(q), span));
  // A derived value and its error, from a numerical gradient and the covariance
  const derive = (fn) => {
    const v = fn(P);
    const grad = P.map((pv, a) => {
      const h = Math.max(1e-6 * Math.abs(pv), 1e-9 * span, 1e-30);
      const qp = P.slice(), qm = P.slice(); qp[a] += h; qm[a] -= h;
      return (fn(qp) - fn(qm)) / (2 * h);
    });
    let s = 0;
    for (let a = 0; a < np; a++) for (let b = 0; b < np; b++) s += grad[a] * cov[a][b] * grad[b];
    return [v, Number.isFinite(s) ? Math.sqrt(Math.max(0, s)) : NaN];
  };
  const [center, centerErr] = derive(M.center);
  const [fwhm, fwhmErr] = derive(fwhmOf);
  const [flux, fluxErr] = derive(M.flux);
  if (!(center >= lo && center <= hi) || !(fwhm > 0) || !Number.isFinite(flux)) return null;
  const haveCont = Number.isFinite(contAt) && contAt !== 0;
  const ew = haveCont ? -flux / contAt : NaN;
  let notes = M.extra ? M.extra(P, perr) : [], brief = M.brief(P, perr), components;
  // Several components: each one's center, FWHM, flux and equivalent width, with errors from the covariance
  if (M.single) {
    const S = M.single, k = M.k;
    components = Array.from({ length: M.n }, (_, c) => c * k).map((o) => {
      const part = (fn) => derive((q) => fn(q.slice(o, o + k)));
      const [cf, cfErr] = part(S.flux);
      const [cw, cwErr] = part((q) => (S.fwhm ? S.fwhm(q) : NaN));
      return {
        center: S.center(P.slice(o, o + k)), centerErr: perr[o + 1], fwhm: cw, fwhmErr: cwErr,
        flux: cf, fluxErr: cfErr, ew: haveCont ? -cf / contAt : NaN, ewErr: haveCont ? cfErr / Math.abs(contAt) : NaN,
        shape: S.brief(P.slice(o, o + k), perr.slice(o, o + k)),
      };
    });
    notes = components.map((c, i) => `Component ${i + 1}: center ${fmtPm(c.center, c.centerErr)}, FWHM ${fmtPm(c.fwhm, c.fwhmErr)}, flux ${fmtPm(c.flux, c.fluxErr)}${haveCont ? `, EW ${fmtPm(c.ew, c.ewErr)}` : ''}, ${c.shape.join(', ')}`);
    brief = components.map((c, i) => `${i + 1}: ${fmtNum(c.center)}, FWHM ${fmtNum(c.fwhm)}, flux ${fmtNum(c.flux)}${haveCont ? `, EW ${fmtPm(c.ew, c.ewErr)}` : ''}`);
  }
  return {
    model, params: P, paramErr: perr, center, centerErr, fwhm, fwhmErr, flux, fluxErr,
    ew, ewErr: haveCont ? fluxErr / Math.abs(contAt) : NaN,
    chi2r: haveErr ? chi2r : chi2r * scale * scale, notes, brief, components, at,
  };
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c];
    if (!d) return new Array(n).fill(NaN);
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

function invert(A) {
  const n = A.length;
  const cols = [];
  for (let c = 0; c < n; c++) cols.push(solve(A, Array.from({ length: n }, (_, r) => (r === c ? 1 : 0))));
  return Array.from({ length: n }, (_, r) => cols.map((col) => col[r]));
}
