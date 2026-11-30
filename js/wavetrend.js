/**
 * Interpolating the wavelength calibration between arcs: arcs taken before
 * and after (or during) the science exposures give solutions that differ a
 * little (flexure, temperature). Each science spectrum gets the solutions of
 * the two arcs around it, weighted by its time (DATE-OBS, at mid-exposure)
 * or its airmass. No DOM dependencies (unit-tested).
 */

export const TREND_KEYS = { time: 'DATE-OBS', airmass: 'AIRMASS' };

import { readObsTime } from './obs-time.js';

const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/** Days since 1858-11-17 (MJD) of a FITS date ('2026-11-07T21:30:00', '2026-11-07' with a separate time, or the old 'DD/MM/YY'); NaN if unreadable. */
export function mjdOf(date, time = '') {
  if (typeof date !== 'string') return NaN;
  let d = date.trim(), t = typeof time === 'string' ? time.trim() : '';
  const old = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(d);
  if (old) d = `${Number(old[3]) < 50 ? 20 : 19}${old[3]}-${old[2]}-${old[1]}`;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d*)?))?)?/.exec(d);
  if (!m) return NaN;
  let h = m[4], mi = m[5], s = m[6];
  if (h === undefined && t) {
    const tm = /^(\d{1,2})[:h ](\d{2})(?:[:m ](\d{2}(?:\.\d*)?))?/.exec(t);
    if (tm) [h, mi, s] = [tm[1], tm[2], tm[3]];
  }
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(h ?? 0), +(mi ?? 0), 0) + 1000 * Number(s ?? 0);
  return ms / 86400000 + 40587;
}

/**
 * The middle of the exposure, as MJD, from the header: DATE-AVG or MJD-AVG
 * when given, else the start (DATE-OBS with TIME-OBS, UT or UTSTART if the
 * date has no time; or MJD-OBS, or JD) plus half of EXPTIME.
 * @returns {{mjd: number, from: string}|null}
 */
export function obsTime(header) {
  // The one reader of observation times (obs-time.js, from Mira MX): the FITS standard's keywords, then the common ones
  let t = null;
  try { t = readObsTime(header); } catch { t = null; }
  if (!t || !Number.isFinite(t.mid)) return null;
  return { mjd: t.mid - 2400000.5, from: t.from.exposure ? t.from.mid.replace('exposure/2', `${t.from.exposure}/2`) : t.from.mid };
}

/** The airmass from AIRMASS (or SECZ), or sec z from the zenith distance or the altitude; null if none. */
export function obsAirmass(header) {
  const get = (k) => num(header?.get?.(k));
  for (const k of ['AIRMASS', 'SECZ', 'AIRM']) if (get(k) >= 1) return { airmass: get(k), from: k };
  for (const k of ['ZD', 'ZDIST', 'ZENDIST']) if (get(k) >= 0 && get(k) < 89) return { airmass: 1 / Math.cos((get(k) * Math.PI) / 180), from: k };
  for (const k of ['ALT', 'ALT_OBS', 'ALTITUDE', 'ELEVATIO', 'ELEVAT']) if (get(k) > 1 && get(k) <= 90) return { airmass: 1 / Math.sin((get(k) * Math.PI) / 180), from: k };
  return null;
}

/** The value that drives the trend, from a header: MJD at mid-exposure, or airmass; NaN if the header lacks it. */
export function trendValue(header, key) {
  if (key === 'airmass') return obsAirmass(header)?.airmass ?? NaN;
  return obsTime(header)?.mjd ?? NaN;
}

/** A trend value for people: '2026-11-07 21:30:03 UT' or 'airmass 1.225'. */
export function formatTrendValue(key, v) {
  if (!Number.isFinite(v)) return '—';
  if (key === 'airmass') return `airmass ${v.toFixed(3)}`;
  return `${new Date(Math.round((v - 40587) * 86400) * 1000).toISOString().replace('T', ' ').slice(0, 19)} UT`;
}

/** Solve the n × n system A x = b (Gaussian elimination with pivoting); null if singular. */
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/**
 * The weight of each arc for a spectrum with trend value x. A polynomial of
 * the given order (1 to 6, at most the number of distinct arc values − 1) is
 * fitted by least squares to the arcs' wavelengths against time or airmass,
 * pixel by pixel; since the fit is linear in the arcs' wavelengths, its value
 * at x is Σ wᵢ λᵢ with these weights (they add up to 1). Two arcs and order 1
 * is straight interpolation between them. Beyond the arcs, 'nearest' holds the
 * trend at the value of the nearest arc, and 'extrapolate' carries the
 * polynomial on.
 * @param {number[]} values  the arcs' trend values
 * @returns {{weights: number[], beyond: 'before'|'after'|null, order: number}}
 */
export function trendWeights(values, x, beyond = 'nearest', order = 1) {
  const n = values.length;
  const weights = new Array(n).fill(0);
  const distinct = [...new Set(values)].length;
  if (!n) return { weights, beyond: null, order: 0 };
  if (distinct < 2 || !Number.isFinite(x)) {
    // One time or airmass for all, or no value: the plain mean
    weights.fill(1 / n);
    return { weights, beyond: null, order: 0 };
  }
  const lo = Math.min(...values), hi = Math.max(...values);
  const side = x < lo ? 'before' : x > hi ? 'after' : null;
  const at = side && beyond !== 'extrapolate' ? (side === 'before' ? lo : hi) : x;
  const ord = Math.max(1, Math.min(Math.round(order) || 1, 6, distinct - 1));
  // Scaled to −1…1 so high orders stay well conditioned (MJD values are large)
  const mid = (lo + hi) / 2, half = (hi - lo) / 2;
  const phi = (v) => Array.from({ length: ord + 1 }, (_, k) => ((v - mid) / half) ** k);
  const P = values.map(phi);
  const A = Array.from({ length: ord + 1 }, (_, i) => Array.from({ length: ord + 1 }, (_, j) => P.reduce((t, r) => t + r[i] * r[j], 0)));
  // w = φ(x)ᵀ (ΦᵀΦ)⁻¹ Φᵀ: solve (ΦᵀΦ) a = φ(x), then wᵢ = a · φ(xᵢ)
  const a = solve(A, phi(at));
  if (!a) { weights.fill(1 / n); return { weights, beyond: side, order: 0 }; }
  P.forEach((r, i) => { weights[i] = r.reduce((t, v, k) => t + v * a[k], 0); });
  return { weights, beyond: side, order: ord };
}

/**
 * How well the trend fits the arcs: the rms, over the arcs, of each arc's
 * wavelength at one pixel minus the trend's value there (0 when the
 * polynomial passes through every arc).
 * @param {number[]} values  the arcs' trend values
 * @param {number[]} waves  each arc's wavelength at the pixel
 */
export function trendScatter(values, waves, order = 1) {
  const n = values.length;
  if (n < 2) return 0;
  let ss = 0;
  values.forEach((v, i) => {
    const { weights } = trendWeights(values, v, 'nearest', order);
    ss += (waves[i] - weights.reduce((t, w, k) => t + w * waves[k], 0)) ** 2;
  });
  return Math.sqrt(ss / n);
}

/** Wavelength arrays weighted and added: Σ wᵢ λᵢ. */
export function blendWaves(list, weights) {
  const n = list[0].length;
  const out = new Float64Array(n);
  list.forEach((w, k) => { if (weights[k]) for (let i = 0; i < n; i++) out[i] += weights[k] * w[i]; });
  return out;
}
