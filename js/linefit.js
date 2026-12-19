/**
 * Fit marked lines (from Mira MX's Line fit, December 2026): several spectral lines fitted together, one Gaussian
 * each, on a polynomial baseline, each line in the velocity of its own points relative to its rest wavelength at the
 * object's redshift, v = c [(λ/λ_L) / (1 + z) − 1], so lines of the same gas line up in velocity.
 * Tied (the default): one velocity V and one dispersion σ (km/s) for every line, a peak for each, so the strong lines
 * pin down V and σ for the weak ones ([N II] beside Hα, the [S II] doublet); untied: each line its own V and σ.
 * Levenberg–Marquardt (Levenberg 1944; Marquardt 1963), with uncertainties from the covariance scaled by the reduced
 * χ² (the noise taken from the residuals). Mira's own code. No DOM (unit-tested in tests/spectrum.test.mjs).
 */

export const C_KMS = 299792.458;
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
 * Fit the marked lines that fall in a spectrum's points k0 … k1.
 * @param {ArrayLike<number>} wave  each point's wavelength, in the spectrum's unit
 * @param {ArrayLike<number>} y     the spectrum (its continuum need not be taken off: the baseline fits it)
 * @param {{lines: {name: string, rest: number}[], toRest?: number, z?: number, k0?: number, k1?: number, order?: number,
 *   v0?: number, tied?: boolean, maxIter?: number}} opt
 *   lines: rest wavelengths in their own unit; toRest: a wavelength of the spectrum × toRest is in that unit
 *   (Å → Å 1, nm → Å 10); z: the redshift the velocities are relative to; v0: the velocity to start from (km/s)
 * @returns {{ok: boolean, message?: string, tied: boolean, order: number, lines: object[], used: object[], skipped: object[],
 *   rms: number, chi2: number, dof: number, iterations: number, v: number, fwhm: number, err: {v: number, fwhm: number}|null,
 *   at: (w: number, only?: number) => number, base: (w: number) => number}}
 *   Each line: {name, rest, peak, v, sigma, fwhm (km/s), area (flux × km/s), flux (flux × the spectrum's wavelength
 *   unit), center (the spectrum's unit), err: {…}, ratio (its flux over the strongest line's)}.
 */
export function fitMarkedLines(wave, y, { lines, toRest = 1, z = 0, k0 = 0, k1 = wave.length - 1, order = 1, v0 = 0, tied = true, maxIter = 300 } = {}) {
  const a = Math.max(0, Math.min(k0, k1)), b = Math.min(wave.length - 1, Math.max(k0, k1));
  const K = [], Y = [];
  for (let k = a; k <= b; k++) if (Number.isFinite(wave[k]) && Number.isFinite(y[k])) { K.push(k); Y.push(y[k]); }
  const m = K.length;
  const fail = (message) => ({ ok: false, message, tied, lines: [], used: [], skipped: [], order, rms: NaN, chi2: NaN, dof: 0, iterations: 0, v: NaN, fwhm: NaN, err: null, at: () => NaN, base: () => NaN });
  if (!lines?.length) return fail('Choose lines to mark first (Mark lines).');
  if (m < 5) return fail('Too few points in view.');
  const zz = Number.isFinite(z) && z > -1 ? z : 0;
  const velOf = (w, rest) => C_KMS * (((w * toRest) / rest) / (1 + zz) - 1);
  // The lines whose start velocity falls within the points fitted (at least three points from either end)
  const used = [], skipped = [];
  const wLo = Math.min(wave[K[0]], wave[K[m - 1]]), wHi = Math.max(wave[K[0]], wave[K[m - 1]]);
  const step = (wHi - wLo) / Math.max(1, m - 1);
  for (const L of lines) {
    const wAt = (L.rest * (1 + zz) * (1 + v0 / C_KMS)) / toRest;
    (wAt >= wLo + 3 * step && wAt <= wHi - 3 * step ? used : skipped).push(L);
  }
  if (!used.length) return fail('No marked line falls inside the part shown (with three points to spare on each side).');
  const nl = used.length, nb = order + 1;
  const np = nb + (tied ? 2 + nl : 3 * nl);
  if (m <= np) return fail(`Too few points: ${m} for ${np} parameters.`);
  const wm = (wLo + wHi) / 2, ws = (wHi - wLo) / 2 || 1;
  const vel = used.map((L) => Float64Array.from(K, (k) => velOf(wave[k], L.rest)));
  // First guesses. The baseline: a polynomial of the baseline's order through the points, the lines left out by
  // clipping (a flat median of the outer fifths is far off on a sloping continuum, and over a wide part of the
  // spectrum the fit could then settle on one broad line in place of the narrow ones)
  const T = Float64Array.from(K, (k) => (wave[k] - wm) / ws);
  const polyAt = (c, t) => { let s = 0, tp = 1; for (let j = 0; j < c.length; j++) { s += c[j] * tp; tp *= t; } return s; };
  let bc = new Float64Array(nb);
  {
    const edge = Math.max(1, Math.round(m / 5));
    let keep = Array.from({ length: m }, (_, i) => i < edge || i >= m - edge);
    for (let pass = 0; pass < 6; pass++) {
      const A = new Float64Array(nb * nb), r = new Float64Array(nb);
      let used0 = 0;
      for (let i = 0; i < m; i++) {
        if (!keep[i]) continue;
        used0++;
        const pw = []; let tp = 1; for (let j = 0; j < nb; j++) { pw.push(tp); tp *= T[i]; }
        for (let u = 0; u < nb; u++) { r[u] += pw[u] * Y[i]; for (let w = 0; w < nb; w++) A[u * nb + w] += pw[u] * pw[w]; }
      }
      const c = used0 > nb ? solve(A, r, nb) : null;
      if (!c) break;
      bc = c;
      const res = Y.map((v, i) => v - polyAt(bc, T[i]));
      const absr = res.map(Math.abs).sort((p, q) => p - q);
      const sig = 1.4826 * absr[absr.length >> 1] || 0;
      if (!(sig > 0)) break;
      const next = res.map((v) => Math.abs(v) < 2.5 * sig);
      if (next.filter(Boolean).length <= nb + 2 || next.every((v, i) => v === keep[i])) break;
      keep = next;
    }
  }
  const baseAt = (i) => polyAt(bc, T[i]);
  // Each line's peak above or below the baseline where v0 falls; σ from where the strongest line falls to half
  const nearest = (li, v) => { let best = 0; for (let i = 1; i < m; i++) if (Math.abs(vel[li][i] - v) < Math.abs(vel[li][best] - v)) best = i; return best; };
  const peaks = used.map((L, li) => { const i = nearest(li, v0); let top = Y[i] - baseAt(i); for (let j = Math.max(0, i - 3); j <= Math.min(m - 1, i + 3); j++) if (Math.abs(Y[j] - baseAt(j)) > Math.abs(top)) top = Y[j] - baseAt(j); return top; });
  const strong = peaks.reduce((s, p, i) => (Math.abs(p) > Math.abs(peaks[s]) ? i : s), 0);
  const dv = Math.abs(vel[strong][Math.min(m - 1, 1)] - vel[strong][0]) || 1;
  let s0;
  {
    const i = nearest(strong, v0), A = peaks[strong];
    let lo = i, hi = i;
    while (lo > 0 && Math.abs(Y[lo - 1] - baseAt(lo - 1)) > Math.abs(A) / 2) lo--;
    while (hi < m - 1 && Math.abs(Y[hi + 1] - baseAt(hi + 1)) > Math.abs(A) / 2) hi++;
    s0 = Math.max(dv, (Math.abs(vel[strong][hi] - vel[strong][lo]) + dv) / FWHM_PER_SIGMA);
  }
  const startAt = (sg) => {
    const q = new Float64Array(np);
    for (let j = 0; j < nb; j++) q[j] = bc[j];
    if (tied) { q[nb] = v0; q[nb + 1] = sg; for (let l = 0; l < nl; l++) q[nb + 2 + l] = peaks[l]; }
    else for (let l = 0; l < nl; l++) { q[nb + 3 * l] = peaks[l]; q[nb + 3 * l + 1] = v0; q[nb + 3 * l + 2] = sg; }
    return q;
  };
  const comp = (q, l) => (tied ? [q[nb + 2 + l], q[nb], q[nb + 1], nb + 2 + l, nb, nb + 1] : [q[nb + 3 * l], q[nb + 3 * l + 1], q[nb + 3 * l + 2], nb + 3 * l, nb + 3 * l + 1, nb + 3 * l + 2]);
  const model = (q, i) => {
    let s = 0, tp = 1;
    for (let j = 0; j < nb; j++) { s += q[j] * tp; tp *= T[i]; }
    for (let l = 0; l < nl; l++) { const [A, V, S] = comp(q, l); const d = (vel[l][i] - V) / S; s += A * Math.exp(-0.5 * d * d); }
    return s;
  };
  const resid = (q) => { let s = 0; for (let i = 0; i < m; i++) { const d = Y[i] - model(q, i); s += d * d; } return s; };
  const jac = (q) => {
    const J = new Float64Array(m * np);
    for (let i = 0; i < m; i++) {
      let tp = 1;
      for (let j = 0; j < nb; j++) { J[i * np + j] = tp; tp *= T[i]; }
      for (let l = 0; l < nl; l++) {
        const [A, V, S, iA, iV, iS] = comp(q, l), d = (vel[l][i] - V) / S, e = Math.exp(-0.5 * d * d);
        J[i * np + iA] += e; J[i * np + iV] += (A * e * d) / S; J[i * np + iS] += (A * e * d * d) / S;
      }
    }
    return J;
  };
  const vSpan = Math.abs(vel[0][m - 1] - vel[0][0]) || 1;
  // Untied, a line may not wander more than halfway to its nearest neighbor (in velocity), so a weak line is not
  // pulled onto a strong one
  let vRoom = vSpan;
  if (!tied) for (let i = 0; i < nl; i++) for (let j = i + 1; j < nl; j++) {
    const sep = Math.abs(C_KMS * (used[j].rest / used[i].rest - 1));
    if (sep > 0) vRoom = Math.min(vRoom, sep / 2);
  }
  const lm = (p0) => {
    let p = p0, S = resid(p), lambda = 1e-3, it = 0, done = false;
    for (; it < maxIter && !done; it++) {
      const J = jac(p), JTJ = new Float64Array(np * np), g = new Float64Array(np);
      for (let i = 0; i < m; i++) {
        const r = Y[i] - model(p, i);
        for (let u = 0; u < np; u++) { const ju = J[i * np + u]; if (!ju) continue; g[u] += ju * r; for (let w = u; w < np; w++) JTJ[u * np + w] += ju * J[i * np + w]; }
      }
      for (let u = 0; u < np; u++) for (let w = 0; w < u; w++) JTJ[u * np + w] = JTJ[w * np + u];
      let improved = false;
      for (let tries = 0; tries < 12; tries++) {
        const M = Float64Array.from(JTJ);
        for (let u = 0; u < np; u++) M[u * np + u] *= 1 + lambda;
        const d = solve(M, g, np);
        if (!d) { lambda *= 10; continue; }
        const q = Float64Array.from(p, (v, i) => v + d[i]);
        let wild = false;
        for (let l = 0; l < nl; l++) {
          const [, V, Sg, , , iS] = comp(q, l);
          q[iS] = Math.abs(Sg) || 1e-9;
          if (!(Math.abs(V - v0) < vRoom && q[iS] < vSpan)) wild = true;
        }
        if (wild) { lambda *= 10; continue; }
        const Sq = resid(q);
        if (Sq < S) { const rel = (S - Sq) / Math.max(S, 1e-300); p = q; S = Sq; lambda = Math.max(lambda / 10, 1e-12); improved = true; if (rel < 1e-10) done = true; break; }
        lambda *= 10;
      }
      if (!improved) break;
    }
    return { p, S, it };
  };
  // Started from a few widths (the one measured, narrower, wider, and a few points), keeping the best fit, so a
  // poor first width does not leave the fit in a broad false minimum
  let bestRun = null;
  for (const sg of [s0, s0 / 2.5, s0 * 2.5, 2 * dv]) {
    if (!(sg > 0) || sg >= vSpan) continue;
    if (bestRun && bestRun.tried.some((t) => Math.abs(t / sg - 1) < 0.2)) continue;
    const r = lm(startAt(sg));
    const tried = [...(bestRun?.tried ?? []), sg];
    bestRun = !bestRun || r.S < bestRun.S ? { ...r, tried } : { ...bestRun, tried };
  }
  bestRun ??= { ...lm(startAt(s0)), tried: [s0] };
  const { p, S, it } = bestRun;
  const dof = m - np, chi2 = S / Math.max(1, dof), rms = Math.sqrt(chi2);
  const J = jac(p), JTJ = new Float64Array(np * np);
  for (let i = 0; i < m; i++) for (let u = 0; u < np; u++) { const ju = J[i * np + u]; if (ju) for (let w = 0; w < np; w++) JTJ[u * np + w] += ju * J[i * np + w]; }
  const Cv = inverse(JTJ, np);
  const err = (u) => (Cv && Cv[u * np + u] > 0 ? Math.sqrt(Cv[u * np + u] * chi2) : NaN);
  const cov = (u, w) => (Cv ? Cv[u * np + w] * chi2 : NaN);
  const out = used.map((L, l) => {
    const [A, V, Sg, iA, iV, iS] = comp(p, l), eA = err(iA), eS = err(iS);
    const area = A * Sg * Math.sqrt(2 * Math.PI);
    const eArea = Math.sqrt(Math.max(0, 2 * Math.PI * (Sg * Sg * eA * eA + A * A * eS * eS + 2 * A * Sg * cov(iA, iS))));
    // The center in the spectrum's unit, and the flux in flux × that unit (dλ = λ dv / c at the line)
    const center = (L.rest * (1 + zz) * (1 + V / C_KMS)) / toRest;
    const perKms = center / C_KMS;
    return {
      name: L.name, rest: L.rest, peak: A, v: V, sigma: Sg, fwhm: Sg * FWHM_PER_SIGMA, area, center, flux: area * perKms,
      err: { peak: eA, v: err(iV), sigma: eS, fwhm: eS * FWHM_PER_SIGMA, area: eArea, center: (err(iV) * L.rest * (1 + zz)) / C_KMS / toRest, flux: eArea * perKms },
    };
  });
  const top = out.reduce((s, o) => (Math.abs(o.flux) > Math.abs(s.flux) ? o : s), out[0]);
  for (const o of out) o.ratio = top.flux ? o.flux / top.flux : NaN;
  const pp = Float64Array.from(p);
  const base = (w) => { const t = (w - wm) / ws; let s = 0, tp = 1; for (let j = 0; j < nb; j++) { s += pp[j] * tp; tp *= t; } return s; };
  /** The model at a wavelength (the spectrum's unit); one line's Gaussian alone (on the baseline) with `only`. */
  const at = (w, only = -1) => {
    let s = base(w);
    for (let l = 0; l < nl; l++) {
      if (only >= 0 && l !== only) continue;
      const [A, V, Sg] = comp(pp, l), d = (velOf(w, used[l].rest) - V) / Sg;
      s += A * Math.exp(-0.5 * d * d);
    }
    return s;
  };
  return {
    ok: true, tied, order, lines: out, used, skipped, rms, chi2, dof, iterations: it,
    v: tied ? out[0].v : NaN, fwhm: tied ? out[0].fwhm : NaN, err: tied ? { v: out[0].err.v, fwhm: out[0].err.fwhm } : null,
    at, base,
  };
}

/** A fit of marked lines as CSV: one row per line. */
export function markedFitCsv(fit, { spectrum = '', waveUnit = '', fluxUnit = '', z = 0 } = {}) {
  const num = (v) => (Number.isFinite(v) ? String(+v.toPrecision(8)) : '');
  const q = (t) => (/[",\n]/.test(t) ? `"${String(t).replace(/"/g, '""')}"` : String(t));
  const head = ['spectrum', 'line', 'rest', 'z', 'tied', 'velocity_kms', 'velocity_err_kms', 'fwhm_kms', 'fwhm_err_kms', 'center', 'center_err', 'peak', 'peak_err', 'flux', 'flux_err', 'ratio'];
  const units = `# center in ${waveUnit || 'pixels'}; peak in ${fluxUnit || 'flux units'} above the baseline; flux = peak integrated over wavelength${fluxUnit ? ` (${fluxUnit} x ${waveUnit})` : ''}; ratio to the strongest line\n`;
  const rows = fit.lines.map((o) => [q(spectrum), q(o.name), num(o.rest), num(z), fit.tied ? 'yes' : 'no', num(o.v), num(o.err.v), num(o.fwhm), num(o.err.fwhm), num(o.center), num(o.err.center), num(o.peak), num(o.err.peak), num(o.flux), num(o.err.flux), num(o.ratio)].join(','));
  return units + head.join(',') + '\n' + rows.map((r) => r + '\n').join('');
}
