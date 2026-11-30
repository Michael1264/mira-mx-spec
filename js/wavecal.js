/**
 * Wavelength calibration from an arc-lamp (or sky) spectrum: find the
 * emission lines, identify them against a list of laboratory wavelengths
 * (automatically, by pattern matching, and/or by hand), and fit a polynomial
 * λ(pixel). Also resampling onto an even wavelength grid.
 * Pixels here are 0-based positions in the 1-D spectrum. No DOM dependencies.
 */

import { polyfit, polyFrom } from './polyfit.js';

/**
 * @typedef {Object} Peak
 * @property {number} pix     centroid, 0-based pixel
 * @property {number} height  above the local continuum
 * @property {number} snr     height / noise
 *
 * @typedef {Object} LineID
 * @property {number} pix
 * @property {number} wave    laboratory wavelength
 * @property {string} [label]
 * @property {boolean} [use=true]
 *
 * @typedef {Object} Solution
 * @property {number[]} coeffs  @property {number} xmid  @property {number} xhalf  @property {number} order
 * @property {number} rms          Å (or the list's unit), of the lines used
 * @property {number} nPix         length of the spectrum it was fitted on
 * @property {LineID[]} lines      with .residual and .used filled in
 */

function runningMedian(y, half) {
  const n = y.length, out = new Float64Array(n), buf = [];
  for (let i = 0; i < n; i++) {
    buf.length = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(n - 1, i + half); j++) if (Number.isFinite(y[j])) buf.push(y[j]);
    buf.sort((a, b) => a - b);
    out[i] = buf.length ? buf[buf.length >> 1] : NaN;
  }
  return out;
}

/**
 * Emission lines in a spectrum.
 * @param {ArrayLike<number>} flux
 * @param {{sigma?: number, minSeparation?: number, maxLines?: number}} [opts]
 * @returns {Peak[]} sorted by pixel
 */
export function findLines(flux, { sigma = 5, minSeparation = 3, maxLines = 200 } = {}) {
  const n = flux.length;
  const cont = runningMedian(flux, 25);
  const r = Float64Array.from(flux, (v, i) => v - cont[i]);
  const absdev = Array.from(r).filter(Number.isFinite).map(Math.abs).sort((a, b) => a - b);
  const noise = (1.4826 * (absdev[absdev.length >> 1] ?? 0)) || 1e-12;
  let peaks = [];
  for (let i = 2; i < n - 2; i++) {
    const v = r[i];
    if (!(v > sigma * noise) || !(v >= r[i - 1] && v > r[i + 1] && v >= r[i - 2] && v >= r[i + 2])) continue;
    // Sub-pixel center: a parabola through the logarithms (exact for a Gaussian), else through the values
    const a = r[i - 1], b = v, c = r[i + 1];
    let off;
    if (a > 0 && c > 0) { const la = Math.log(a), lb = Math.log(b), lc = Math.log(c); off = (0.5 * (la - lc)) / (la - 2 * lb + lc); }
    else off = (0.5 * (a - c)) / (a - 2 * b + c);
    if (!Number.isFinite(off) || Math.abs(off) > 1) off = 0;
    peaks.push({ pix: i + off, height: v, snr: v / noise });
  }
  // Keep the stronger of two peaks closer than minSeparation
  peaks.sort((p, q) => q.height - p.height);
  const kept = [];
  for (const p of peaks) if (!kept.some((k) => Math.abs(k.pix - p.pix) < minSeparation)) kept.push(p);
  peaks = kept.slice(0, maxLines).sort((p, q) => p.pix - q.pix);
  return peaks;
}

/** The entry of sorted `waves` nearest to w: its index, or -1. */
function nearest(waves, w) {
  let lo = 0, hi = waves.length - 1;
  if (hi < 0) return -1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (waves[m] < w) lo = m; else hi = m; }
  return Math.abs(waves[lo] - w) <= Math.abs(waves[hi] - w) ? lo : hi;
}

/**
 * Match peaks to list lines with a trial solution, at most one peak per line.
 * @param {Peak[]} peaks
 * @param {[number, string][]} list  sorted by wavelength
 * @param {(pix: number) => number} waveAt
 * @param {number} tolPix
 * @returns {LineID[]}
 */
export function matchLines(peaks, list, waveAt, tolPix) {
  const waves = list.map((l) => l[0]);
  const best = new Map(); // line index → {pix, dist}
  for (const p of peaks) {
    const w = waveAt(p.pix);
    const disp = Math.abs(waveAt(p.pix + 0.5) - waveAt(p.pix - 0.5)) || 1;
    const k = nearest(waves, w);
    if (k < 0) continue;
    const dist = Math.abs(waves[k] - w) / disp;
    if (dist > tolPix) continue;
    const prev = best.get(k);
    if (!prev || dist < prev.dist) best.set(k, { pix: p.pix, dist });
  }
  return [...best.entries()].map(([k, m]) => ({ pix: m.pix, wave: list[k][0], label: list[k][1], use: true })).sort((a, b) => a.pix - b.pix);
}

/**
 * Identify lines with no starting guess: try every pairing of two strong peaks
 * with two list lines as a linear solution, keep the one that matches the most
 * peaks, then refine with polynomials of rising order.
 * @param {Peak[]} peaks
 * @param {[number, string][]} list   sorted by wavelength
 * @param {number} nPix
 * @param {{order?: number, minDispersion?: number, maxDispersion?: number, tolPix?: number, strongest?: number}} [opts]
 * @returns {LineID[]}  empty if nothing convincing was found
 */
export function autoIdentify(peaks, list, nPix, { order = 3, minDispersion = 0.01, maxDispersion = 50, tolPix = 2.5, strongest = 25 } = {}) {
  if (peaks.length < 3 || list.length < 3) return [];
  const strong = [...peaks].sort((a, b) => b.height - a.height).slice(0, strongest).sort((a, b) => a.pix - b.pix);
  const waves = list.map((l) => l[0]);
  const P = strong.map((p) => p.pix);
  let best = { score: 0, resid: Infinity, w0: 0, disp: 0 };
  // The quadratic and higher terms bend a linear solution away from the lines; a
  // looser tolerance for this first pass allows for that
  const tol0 = Math.max(tolPix * 2, 4);
  for (let i = 0; i < P.length; i++) {
    for (let j = i + 1; j < P.length; j++) {
      const dp = P[j] - P[i];
      for (let a = 0; a < waves.length; a++) {
        for (let b = 0; b < waves.length; b++) {
          if (a === b) continue;
          const disp = (waves[b] - waves[a]) / dp;
          const ad = Math.abs(disp);
          if (ad < minDispersion || ad > maxDispersion) continue;
          // the solution must span a sensible stretch of the list
          let score = 0, resid = 0;
          for (let k = 0; k < P.length; k++) {
            const w = waves[a] + disp * (P[k] - P[i]);
            const m = nearest(waves, w);
            const dpx = Math.abs(waves[m] - w) / ad;
            if (dpx <= tol0) { score++; resid += dpx; }
          }
          if (score > best.score || (score === best.score && resid < best.resid)) best = { score, resid, w0: waves[a] - disp * P[i], disp };
        }
      }
    }
  }
  if (best.score < 3) return [];
  let waveAt = (x) => best.w0 + best.disp * x;
  let ids = matchLines(strong, list, waveAt, tol0);
  // Refine: fit, re-match every peak, raise the order as the matches allow
  for (let ord = 1; ord <= order; ord++) {
    for (let rep = 0; rep < 2; rep++) {
      if (ids.length < ord + 2) break;
      const fit = polyfit(ids.map((l) => l.pix), ids.map((l) => l.wave), ord, { reject: 3, range: [0, nPix - 1] });
      waveAt = fit.evaluate;
      ids = matchLines(peaks, list, waveAt, ord < order ? tol0 : tolPix);
    }
  }
  return ids.length >= 3 ? ids : [];
}

/**
 * Fit λ(pixel) to identified lines, rejecting outliers beyond `reject` σ
 * that are also more than `rejectPix` pixels off.
 * @param {LineID[]} lines
 * @param {number} order
 * @param {number} nPix
 * @param {{reject?: number, rejectPix?: number}} [opts]
 * @returns {Solution|null}
 */
export function fitSolution(lines, order, nPix, { reject = 3, rejectPix = 0.5 } = {}) {
  const use = lines.filter((l) => l.use !== false);
  if (use.length < 2) return null;
  const ord = Math.min(order, use.length - 1);
  // A line is rejected only if it is also more than rejectPix pixels off: with
  // an rms of a few thousandths of a pixel, 3σ alone would throw out good lines
  const lin = polyfit(use.map((l) => l.pix), use.map((l) => l.wave), 1);
  const disp = Math.abs(lin.coeffs[1] / lin.xhalf) || 0;
  const fit = polyfit(use.map((l) => l.pix), use.map((l) => l.wave), ord, { reject, range: [0, nPix - 1], minResidual: Math.max(0, rejectPix) * disp });
  let k = 0;
  const out = lines.map((l) => {
    const r = { ...l, residual: l.wave - fit.evaluate(l.pix), used: false };
    if (l.use !== false) r.used = fit.used[k++];
    return r;
  });
  return { coeffs: fit.coeffs, xmid: fit.xmid, xhalf: fit.xhalf, order: ord, rms: fit.rms, nPix, lines: out };
}

/** The wavelength of every pixel of an nPix spectrum. */
export function solutionWaves(sol, nPix = sol.nPix) {
  const p = polyFrom(sol);
  return Float64Array.from({ length: nPix }, (_, i) => p.evaluate(i));
}

/** Mean dispersion (per pixel) of a solution. */
export function meanDispersion(sol) {
  const p = polyFrom(sol);
  return (p.evaluate(sol.nPix - 1) - p.evaluate(0)) / (sol.nPix - 1);
}

/**
 * Resample onto an even grid from start in steps of `step` (n points), by
 * linear interpolation; points outside the data, or next to blanks, are blank.
 * Errors are interpolated the same way (an approximation: neighbouring output
 * points are then correlated).
 */
export function resampleLinear(wave, flux, error, { start, step, n }) {
  const out = new Float64Array(n), oe = error ? new Float64Array(n) : null;
  const asc = wave[wave.length - 1] >= wave[0];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const w = start + step * i;
    if (asc) { while (j < wave.length - 2 && wave[j + 1] < w) j++; } else { while (j < wave.length - 2 && wave[j + 1] > w) j++; }
    const w0 = wave[j], w1 = wave[j + 1];
    const t = (w - w0) / (w1 - w0);
    if (!(t >= -1e-9 && t <= 1 + 1e-9)) { out[i] = NaN; if (oe) oe[i] = NaN; continue; }
    out[i] = flux[j] + (flux[j + 1] - flux[j]) * t;
    if (oe) oe[i] = error[j] + (error[j + 1] - error[j]) * t;
  }
  return { wave: Float64Array.from({ length: n }, (_, i) => start + step * i), flux: out, error: oe };
}

/** An even grid covering wave with the same number of points. */
export function evenGrid(wave) {
  const n = wave.length;
  const lo = Math.min(wave[0], wave[n - 1]), hi = Math.max(wave[0], wave[n - 1]);
  return { start: lo, step: (hi - lo) / (n - 1), n };
}

// ---------------------------------------------------------------------------
// Long-slit (2-D) calibration: in a long-slit frame the arc lines tilt and
// curve along the slit, so the wavelength of a pixel depends on its row (its
// place along the slit) as well as its column. The lines identified in the
// arc's 1-D spectrum are followed along the slit, band by band, and λ(d, s)
// is fitted to the points: d = pixel along the dispersion, s = pixel along
// the slit (0-based, as in extract.js).

import { pixel, nDispOf, nSpatOf } from './extract.js';

/**
 * @typedef {Object} ArcPoint
 * @property {number} d      centroid along the dispersion (0-based)
 * @property {number} s      the band's middle along the slit
 * @property {number} wave   the line's laboratory wavelength
 * @property {number} line   index of the line in the list given
 *
 * @typedef {Object} Solution2D
 * @property {number[][]} terms   [i, j]: u^i v^j, u and v the normalized d and s
 * @property {number[]} coeffs
 * @property {number} orderX  @property {number} orderS
 * @property {number} nPix    pixels along the dispersion  @property {number} nSpat  pixels along the slit
 * @property {number} rms     of the points used
 * @property {(ArcPoint & {residual: number, used: boolean})[]} points
 * @property {number} nLines  lines with points used
 */

/** Noise of a profile, from the spread of differences between neighbours (robust). */
function diffNoise(p) {
  const d = [];
  for (let i = 1; i < p.length; i++) if (Number.isFinite(p[i]) && Number.isFinite(p[i - 1])) d.push(Math.abs(p[i] - p[i - 1]));
  d.sort((a, b) => a - b);
  return (d[d.length >> 1] ?? 0) * 1.4826 / Math.SQRT2 || 1e-12;
}

/**
 * Find a line near x in a band's profile: the highest point within ±search,
 * then the centroid above the local baseline. Null if it isn't clearly there.
 */
function lineNear(p, x, noise, { search = 3, half = 2, minSnr = 6 } = {}) {
  const n = p.length;
  const a = Math.max(0, Math.round(x - search)), b = Math.min(n - 1, Math.round(x + search));
  let m = a;
  for (let i = a; i <= b; i++) if (p[i] > p[m]) m = i;
  if (m === a || m === b) return null; // on the edge of the window: not a peak here
  // Baseline: the lower of the two sides, a few pixels out
  const side = (k) => p[Math.max(0, Math.min(n - 1, k))];
  const base = Math.min((side(m - half - 3) + side(m - half - 4)) / 2, (side(m + half + 3) + side(m + half + 4)) / 2);
  const height = p[m] - base;
  if (!(height > minSnr * noise)) return null;
  let sw = 0, sx = 0;
  for (let i = Math.max(0, m - half); i <= Math.min(n - 1, m + half); i++) {
    const w = Math.max(0, p[i] - base);
    sw += w; sx += w * i;
  }
  return sw > 0 ? sx / sw : null;
}

/**
 * Follow identified arc lines along the slit.
 * @param {import('./spectrum.js').Frame2D} frame  the arc frame
 * @param {{pix: number, wave: number}[]} lines     identified lines (0-based pixels in the 1-D spectrum)
 * @param {{bands?: number, start?: number}} [o]    number of bands of rows; the row to start from (default the middle)
 * @returns {ArcPoint[]}
 */
export function traceArcLines(frame, lines, { bands, start } = {}) {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  const nb = Math.max(3, Math.min(nS, bands ?? Math.round(Math.min(32, Math.max(5, nS / 10)))));
  const h = nS / nb;
  // Each band summed into a profile along the dispersion
  const profiles = [], mids = [], noises = [];
  for (let b = 0; b < nb; b++) {
    const s0 = Math.floor(b * h), s1 = Math.max(s0, Math.floor((b + 1) * h) - 1);
    const p = new Float64Array(nD);
    for (let s = s0; s <= s1; s++) for (let d = 0; d < nD; d++) { const v = pixel(frame, s, d); if (Number.isFinite(v)) p[d] += v; }
    profiles.push(p); mids.push((s0 + s1) / 2); noises.push(diffNoise(p));
  }
  const first = Math.max(0, Math.min(nb - 1, Math.floor((start ?? (nS - 1) / 2) / h)));
  const out = [];
  lines.forEach((l, k) => {
    // From the starting band outward, each band looking where the line was in the last
    for (const dir of [1, -1]) {
      let x = l.pix, misses = 0;
      for (let b = dir === 1 ? first : first - 1; b >= 0 && b < nb; b += dir) {
        const c = lineNear(profiles[b], x, noises[b]);
        if (c === null) { if (++misses > 2) break; continue; }
        misses = 0;
        x = c;
        out.push({ d: c, s: mids[b], wave: l.wave, line: k });
      }
    }
  });
  return out;
}

/** Solve the normal equations A x = b (Gaussian elimination with partial pivoting). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** λ at (d, s) from a 2-D solution. */
export function evaluate2D(sol, d, s) {
  if (sol.parts) return sol.parts.reduce((y, p) => y + p.w * evaluate2D(p.sol, d, s), 0);
  const u = (d - (sol.nPix - 1) / 2) / Math.max(1, (sol.nPix - 1) / 2);
  const v = (s - (sol.nSpat - 1) / 2) / Math.max(1, (sol.nSpat - 1) / 2);
  let y = 0;
  sol.terms.forEach(([i, j], k) => { y += sol.coeffs[k] * u ** i * v ** j; });
  return y;
}

/**
 * Fit λ(d, s): a polynomial of order orderX along the dispersion and orderS
 * along the slit (all products u^i v^j with i ≤ orderX, j ≤ orderS), rejecting
 * points more than `reject` σ off (and more than minResidual) and fitting again.
 * @param {ArcPoint[]} points
 * @returns {Solution2D|null}
 */
export function fitSolution2D(points, orderX, orderS, nPix, nSpat, { reject = 3, minResidual = 0 } = {}) {
  const lines = new Set(points.map((p) => p.line)).size;
  const rows = new Set(points.map((p) => p.s)).size;
  const ox = Math.min(orderX, lines - 1), os = Math.min(orderS, rows - 1);
  if (ox < 1 || os < 0) return null;
  const terms = [];
  for (let j = 0; j <= os; j++) for (let i = 0; i <= ox; i++) terms.push([i, j]);
  if (points.length < terms.length + 3) return null;
  const sol = { terms, coeffs: [], orderX: ox, orderS: os, nPix, nSpat, rms: NaN, points: [], nLines: 0 };
  const basis = (p) => {
    const u = (p.d - (nPix - 1) / 2) / Math.max(1, (nPix - 1) / 2), v = (p.s - (nSpat - 1) / 2) / Math.max(1, (nSpat - 1) / 2);
    return terms.map(([i, j]) => u ** i * v ** j);
  };
  const B = points.map(basis);
  let used = points.map(() => true);
  for (let iter = 0; iter < 8; iter++) {
    const n = terms.length;
    const A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
    points.forEach((p, k) => {
      if (!used[k]) return;
      const f = B[k];
      for (let r = 0; r < n; r++) { b[r] += f[r] * p.wave; for (let c = 0; c < n; c++) A[r][c] += f[r] * f[c]; }
    });
    const x = solve(A, b);
    if (!x) return null;
    sol.coeffs = x;
    const res = points.map((p, k) => p.wave - B[k].reduce((t, f, r) => t + f * x[r], 0));
    const kept = res.filter((_, k) => used[k]);
    sol.rms = Math.sqrt(kept.reduce((t, r) => t + r * r, 0) / Math.max(1, kept.length - n));
    // reject 0: keep every point
    const next = reject > 0 ? res.map((r) => Math.abs(r) <= Math.max(reject * sol.rms, minResidual)) : points.map(() => true);
    sol.points = points.map((p, k) => ({ ...p, residual: res[k], used: next[k] }));
    if (next.every((u, k) => u === used[k]) || next.filter(Boolean).length < n + 3) break;
    used = next;
  }
  sol.nLines = new Set(sol.points.filter((p) => p.used).map((p) => p.line)).size;
  return sol;
}

/** The wavelength of every pixel of a spectrum whose center along the slit is center[d]. */
export function waves2D(sol, center) {
  return Float64Array.from({ length: sol.nPix }, (_, d) => evaluate2D(sol, d, center[d]));
}

/** How far the lines tilt across the slit, in pixels: the largest shift of a wavelength from the bottom row to the top (positive: to the right at the top). */
export function tiltPixels(sol) {
  let worst = 0;
  for (const d of [0, (sol.nPix - 1) / 2, sol.nPix - 1]) {
    const d0 = Math.max(0, d - 1), d1 = Math.min(sol.nPix - 1, d + 1), mid = (sol.nSpat - 1) / 2;
    const disp = (evaluate2D(sol, d1, mid) - evaluate2D(sol, d0, mid)) / (d1 - d0);
    // A line that leans to the right at the top has a shorter wavelength there at a fixed column
    const shift = -(evaluate2D(sol, d, sol.nSpat - 1) - evaluate2D(sol, d, 0)) / (disp || 1);
    if (Math.abs(shift) > Math.abs(worst)) worst = shift;
  }
  return worst;
}

/**
 * Several 2-D solutions of the same frame size, weighted and added (for a
 * calibration interpolated between arcs): it evaluates as Σ wᵢ λᵢ(d, s).
 * @param {Solution2D[]} sols
 * @param {number[]} weights
 */
export function blend2D(sols, weights) {
  const parts = sols.map((sol, i) => ({ sol, w: weights[i] })).filter((p) => p.w);
  if (parts.length === 1 && parts[0].w === 1) return parts[0].sol;
  const first = parts[0].sol;
  return {
    parts, nPix: first.nPix, nSpat: first.nSpat, orderX: first.orderX, orderS: first.orderS,
    rms: Math.sqrt(parts.reduce((a, p) => a + Math.abs(p.w) * p.sol.rms ** 2, 0) / parts.reduce((a, p) => a + Math.abs(p.w), 0)),
  };
}

/**
 * The wavelengths the provisional fit predicts for the found lines not yet
 * identified, with the nearest line of the list to each (so a line missing
 * from the list shows up as one with no list line near its prediction).
 * @param {{pix: number}[]} peaks  found lines
 * @param {{pix: number}[]} ids  identified lines
 * @param {Solution} sol  the fit so far
 * @param {[number, string][]} list  the line list, [wavelength, name]
 * @returns {{pix: number, wave: number, nearest: {wave: number, name: string, diff: number}|null, inList: boolean}[]}
 */
export function predictUnidentified(peaks, ids, sol, list = [], { tolPix = 1.5 } = {}) {
  if (!sol) return [];
  const p = polyFrom(sol);
  const disp = Math.abs(meanDispersion(sol)) || 1;
  return peaks.filter((pk) => !ids.some((l) => Math.abs(l.pix - pk.pix) < 1.5)).map((pk) => {
    const wave = p.evaluate(pk.pix);
    let best = null;
    for (const [w, name] of list) if (!best || Math.abs(w - wave) < Math.abs(best.wave - wave)) best = { wave: w, name, diff: w - wave };
    return { pix: pk.pix, wave, nearest: best, inList: !!best && Math.abs(best.diff) <= tolPix * disp };
  });
}
