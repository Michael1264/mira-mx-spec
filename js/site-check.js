/**
 * Checking the sign of a header's site longitude. The FITS standard's
 * OBSGEO-L, like most site keywords, counts longitude east of Greenwich as
 * positive, but some capture programs write west longitudes as positive
 * (the old almanac convention, given up by the IAU in the early 1980s). A
 * wrong sign reads without error and puts the site on the other side of the
 * world, so the longitude is checked against what else the header recorded:
 *
 *  1. the local sidereal time (LST, LST-OBS, ST, …): LST = GMST + λ (east),
 *     so λ = LST − GMST at the time of the exposure, the longitude itself;
 *  2. the hour angle (HA, OBJCTHA, …) with the pointing: LST = RA + HA;
 *  3. the altitude, zenith distance or airmass with the pointing and the
 *     latitude: the altitude worked out for +λ and for −λ, compared with the
 *     one recorded. Altitude depends only on the size of the hour angle, so
 *     this can't decide when the field was near the Greenwich meridian (or
 *     180° from it) at the time, and it is used last.
 *
 * None of these keywords is in the FITS standard. Sidereal time and hour angle
 * may be written in hours or degrees, as text or numbers; each reading is
 * tried, hours first, and the one that agrees with the time is kept. Times may
 * be for the start or the middle of the exposure; both are tried. A longitude
 * with E or W written in it needs no check. No DOM dependencies.
 */

import { gmstDeg } from './sidereal.js';
import { readObsTime } from './obs-time.js';

/** Site keywords Mira MX Spec reads, in order. */
export const LAT_KEYS = ['SITELAT', 'LATITUDE', 'OBSLAT', 'OBSGEO-B', 'LAT-OBS'];
export const LON_KEYS = ['SITELONG', 'LONGITUD', 'OBSLONG', 'OBSLON', 'OBSGEO-L', 'LONG-OBS'];
/** The keywords outside the standard that the longitude is checked by. */
export const LST_KEYS = ['LST', 'LST-OBS', 'LMST', 'ST', 'SIDEREAL', 'SIDTIME'];
export const HA_KEYS = ['HA', 'OBJCTHA', 'HA-OBS', 'HOURANG', 'HOURANGL'];
export const ALT_KEYS = ['OBJCTALT', 'ALTITUDE', 'CENTALT', 'TELALT'];
export const ZD_KEYS = ['ZD', 'ZENITHD'];
export const AIRMASS_KEYS = ['AIRMASS', 'SECZ'];

/** How close (degrees) an implied longitude must be to count as agreeing. */
export const LST_TOLERANCE = 1;
export const HA_TOLERANCE = 2;
export const ALT_TOLERANCE = 1.5;

const D = Math.PI / 180;
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const apart = (a, b) => Math.abs(wrap180(a - b));
const present = (v) => v !== undefined && v !== null && !(typeof v === 'string' && !v.trim());
const fmt = (v, d = 3) => Number(v.toFixed(d));

/** An angle in degrees (or hours, with `hours`) from a number or text such as '-111 56 00', '07:23:11' or '111.9'; null if unreadable. */
export function readAngle(value, { hours = false } = {}) {
  if (typeof value === 'number') return Number.isFinite(value) ? value * (hours ? 15 : 1) : null;
  if (typeof value !== 'string') return null;
  const s = value.trim().replace(/[−‒–—]/g, '-');
  if (!s) return null;
  const parts = s.replace(/[hdms°'"′″:]/gi, ' ').trim().split(/\s+/);
  if (parts.length > 3 || !parts.every((p) => /^[+-]?\d+(\.\d*)?$|^[+-]?\.\d+$/.test(p))) return null;
  const neg = /^-/.test(s);
  const [a, b = 0, c = 0] = parts.map((p) => Math.abs(Number(p)));
  if (parts.length > 1 && (b >= 60 || c >= 60)) return null;
  return (a + b / 60 + c / 3600) * (neg ? -1 : 1) * (hours ? 15 : 1);
}

/** An angle with an optional hemisphere letter before or after it (pos/neg: the letters for + and −): {deg, hemi}, or null. */
function readHemisphere(value, pos, neg) {
  if (typeof value === 'number') return Number.isFinite(value) ? { deg: value, hemi: null } : null;
  if (typeof value !== 'string') return null;
  const s = value.trim().toUpperCase();
  const re = `[${pos}${neg}]`;
  const m = new RegExp(`^(${re})\\s*(.+)$`).exec(s) ?? new RegExp(`^(.+?)\\s*(${re})$`).exec(s);
  if (!m) { const deg = readAngle(s); return deg === null ? null : { deg, hemi: null }; }
  const [hemi, rest] = m[1] === pos || m[1] === neg ? [m[1], m[2]] : [m[2], m[1]];
  const deg = readAngle(rest);
  if (deg === null) return null;
  return { deg: hemi === neg ? -Math.abs(deg) : Math.abs(deg), hemi };
}

/** A longitude as written: {deg, hemi}, with hemi 'E' or 'W' when the text says so (then deg has that sign); null if unreadable. */
export const readLongitude = (value) => readHemisphere(value, 'E', 'W');
/** A latitude as written, with N or S if the text has one: degrees, or null. */
export const readLatitude = (value) => readHemisphere(value, 'N', 'S')?.deg ?? null;

/** The first of `keys` the header has a value for: {key, value}, or null. */
function firstKey(header, keys) {
  for (const key of keys) { const value = header?.get?.(key); if (present(value)) return { key, value }; }
  return null;
}

/**
 * The pointing in a header, in degrees: RA_PNT/DEC_PNT, OBJCTRA/OBJCTDEC (RA in hours),
 * RA/DEC (text in hours, numbers in degrees), TELRA/TELDEC, or the WCS reference point.
 */
export function headerPointing(header) {
  const get = (k) => header?.get?.(k);
  const pair = (ra, dec, from) => (ra !== null && dec !== null && Math.abs(dec) <= 90 ? { ra: ((ra % 360) + 360) % 360, dec, from } : null);
  if (typeof get('RA_PNT') === 'number' && typeof get('DEC_PNT') === 'number') return pair(get('RA_PNT'), get('DEC_PNT'), 'RA_PNT/DEC_PNT');
  for (const [r, d] of [['OBJCTRA', 'OBJCTDEC'], ['TELRA', 'TELDEC']]) {
    if (present(get(r)) && present(get(d))) {
      const rv = get(r);
      const p = pair(readAngle(rv, { hours: typeof rv === 'string' }), readAngle(get(d)), `${r}/${d}`);
      if (p) return p;
    }
  }
  if (present(get('RA')) && present(get('DEC'))) {
    const rv = get('RA');
    const p = pair(readAngle(rv, { hours: typeof rv === 'string' && /[\s:h]/i.test(rv.trim()) }), readAngle(get('DEC')), 'RA/DEC');
    if (p) return p;
  }
  if (/^RA/.test(String(get('CTYPE1') ?? '')) && typeof get('CRVAL1') === 'number' && typeof get('CRVAL2') === 'number') return pair(get('CRVAL1'), get('CRVAL2'), 'CRVAL1/CRVAL2');
  return null;
}

/** Possible readings of a sidereal time or hour angle, in degrees, hours first. */
function readings(value, { signed }) {
  const out = [];
  if (typeof value === 'string') {
    const h = readAngle(value, { hours: true });
    if (h !== null && Math.abs(h) <= 360) out.push({ deg: h, unit: 'hours' });
    const d = readAngle(value);
    if (d !== null && Math.abs(d) <= 360 && Math.abs(d) > 24) out.push({ deg: d, unit: 'degrees' });
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    const lo = signed ? -24 : 0;
    if (value >= lo && value <= 24) out.push({ deg: value * 15, unit: 'hours' });
    if (Math.abs(value) <= 360) out.push({ deg: value, unit: 'degrees' });
  }
  return out;
}

/**
 * Judge longitudes implied at each time (fn(jd) → implied east longitude) against +λ and −λ:
 * {verdict: '+'|'-'|'either'|null, implied, off}.
 */
function judgeImplied(times, impliedAt, lon, tol) {
  let best = null;
  for (const jd of times) {
    const lam = impliedAt(jd);
    const dp = apart(lam, lon), dm = apart(lam, -lon);
    const d = Math.min(dp, dm);
    if (!best || d < best.d) best = { d, dp, dm, lam };
  }
  if (!best) return { verdict: null };
  const { dp, dm, lam } = best;
  const verdict = dp <= tol && dm <= tol ? 'either' : dp <= tol ? '+' : dm <= tol ? '-' : null;
  return { verdict, implied: wrap180(lam), off: Math.min(dp, dm) };
}

/** The altitude (degrees) of a position seen from a site at a JD (UTC). */
function altitudeAt(ra, dec, lat, lon, jd) {
  const ha = (gmstDeg(jd - 2400000.5) + lon - ra) * D;
  const s = Math.sin(lat * D) * Math.sin(dec * D) + Math.cos(lat * D) * Math.cos(dec * D) * Math.cos(ha);
  return Math.asin(Math.max(-1, Math.min(1, s))) / D;
}

/**
 * Check the sign of a header's site longitude.
 * @param {{get: (k: string) => any, cards?: any[]}} header
 * @param {{pointing?: {ra: number, dec: number}, key?: string}} [opts]  the pointing, when known better than the header
 *   gives it (a WCS); and the longitude keyword to check (default: the first of LON_KEYS the header has)
 * @returns {null | {
 *   key: string, written: any, lon: number, lat: number|null,
 *   status: 'confirmed'|'corrected'|'explicit'|'conflict'|'unchecked',
 *   clues: {clue: 'sidereal time'|'hour angle'|'altitude'|'zenith distance'|'airmass', key: string, value: any, verdict: '+'|'-'|'either'|null, implied?: number, unit?: string, haEast?: boolean, note?: string}[],
 *   by: object|null, reason: ''|'disagree'|'no time'|'no pointing', text: string
 * }}  lon is east positive: as written, or corrected (status 'corrected'); null when the header has no longitude
 */
export function checkSiteLongitude(header, { pointing = null, key = null } = {}) {
  const lonCard = key ? (present(header?.get?.(key)) ? { key, value: header.get(key) } : null) : firstKey(header, LON_KEYS);
  if (!lonCard) return null;
  const read = readLongitude(lonCard.value);
  if (!read) return null;
  let lonRaw = read.deg > 180 ? read.deg - 360 : read.deg;
  const latCard = firstKey(header, LAT_KEYS);
  const lat = latCard ? readLatitude(latCard.value) : null;
  let time = null;
  try { time = readObsTime(header); } catch { time = null; }
  const times = time && !time.dateOnly ? [time.start, time.mid].filter((t) => Number.isFinite(t)) : [];
  const point = pointing && Number.isFinite(pointing.ra) && Number.isFinite(pointing.dec) ? { ...pointing, from: pointing.from ?? 'the WCS' } : headerPointing(header);
  const clues = [];

  // 1. Sidereal time
  const st = firstKey(header, LST_KEYS);
  if (st && times.length) {
    let clue = { clue: 'sidereal time', key: st.key, value: st.value, verdict: null };
    for (const r of readings(st.value, { signed: false })) {
      const j = judgeImplied(times, (jd) => r.deg - gmstDeg(jd - 2400000.5), lonRaw, LST_TOLERANCE);
      if (j.verdict) { clue = { ...clue, ...j, unit: r.unit }; break; }
    }
    clues.push(clue);
  }
  // 2. Hour angle and pointing (HA west of the meridian positive, else east positive)
  const ha = firstKey(header, HA_KEYS);
  if (ha && times.length && point && Math.abs(point.dec) <= 75) {
    let clue = { clue: 'hour angle', key: ha.key, value: ha.value, verdict: null };
    found: for (const sign of [1, -1]) {
      for (const r of readings(ha.value, { signed: true })) {
        const j = judgeImplied(times, (jd) => point.ra + sign * r.deg - gmstDeg(jd - 2400000.5), lonRaw, HA_TOLERANCE);
        if (j.verdict) { clue = { ...clue, ...j, unit: r.unit, haEast: sign < 0, note: `with the pointing from ${point.from}` }; break found; }
      }
    }
    clues.push(clue);
  }
  // 3. Altitude, zenith distance or airmass, with the pointing and latitude
  if (times.length && point && Number.isFinite(lat) && Math.abs(lat) <= 90) {
    const alt = firstKey(header, ALT_KEYS), zd = firstKey(header, ZD_KEYS), am = firstKey(header, AIRMASS_KEYS);
    let rec = null;
    if (alt) { const a = readAngle(alt.value); if (a !== null && a > 0 && a <= 90) rec = { clue: 'altitude', key: alt.key, value: alt.value, alt: a }; }
    if (!rec && zd) { const z = readAngle(zd.value); if (z !== null && z >= 0 && z < 90) rec = { clue: 'zenith distance', key: zd.key, value: zd.value, alt: 90 - z }; }
    if (!rec && am) { const x = Number(am.value); if (Number.isFinite(x) && x >= 1 && x <= 10) rec = { clue: 'airmass', key: am.key, value: am.value, alt: 90 - Math.acos(1 / x) / D }; }
    if (rec) {
      let dp = Infinity, dm = Infinity;
      for (const jd of times) {
        dp = Math.min(dp, Math.abs(altitudeAt(point.ra, point.dec, lat, lonRaw, jd) - rec.alt));
        dm = Math.min(dm, Math.abs(altitudeAt(point.ra, point.dec, lat, -lonRaw, jd) - rec.alt));
      }
      const far = Math.max(3 * ALT_TOLERANCE, 5);
      const verdict = dp <= ALT_TOLERANCE && dm <= ALT_TOLERANCE ? 'either' : dp <= ALT_TOLERANCE && dm > far ? '+' : dm <= ALT_TOLERANCE && dp > far ? '-' : null;
      const { alt: _a, ...c } = rec;
      clues.push({ ...c, verdict, note: `with the pointing from ${point.from}`, off: fmt(Math.min(dp, dm), 2) });
    }
  }

  const decisive = clues.filter((c) => c.verdict === '+' || c.verdict === '-');
  const by = decisive[0] ?? clues.find((c) => c.verdict === 'either') ?? null;
  let status, lon = lonRaw;
  if (read.hemi) status = decisive.some((c) => c.verdict === '-') ? 'conflict' : 'explicit';
  else if (decisive.length && decisive.some((c) => c.verdict !== decisive[0].verdict)) status = 'conflict';
  else if (decisive.length) { status = decisive[0].verdict === '-' ? 'corrected' : 'confirmed'; if (status === 'corrected') lon = -lonRaw; }
  else status = by ? 'confirmed' : 'unchecked';
  // Why nothing could be judged, for the words
  let reason = '';
  if (status === 'unchecked') {
    const hasClue = firstKey(header, LST_KEYS) || firstKey(header, HA_KEYS) || firstKey(header, [...ALT_KEYS, ...ZD_KEYS, ...AIRMASS_KEYS]);
    if (clues.length) reason = 'disagree';
    else if (hasClue && !times.length) reason = 'no time';
    else if (hasClue && !point) reason = 'no pointing';
  }
  const result = { key: lonCard.key, written: lonCard.value, lon, lat: Number.isFinite(lat) ? lat : null, status, clues, by, reason, latProblem: null };
  // A latitude beyond ±90° is not one; with a longitude within ±90°, the two were likely swapped
  if (Number.isFinite(lat) && Math.abs(lat) > 90) {
    result.latProblem = `${latCard.key} = ${shown(latCard.value)} can't be a latitude (it is beyond ±90°), so the site can't be used${Math.abs(lonRaw) <= 90 ? `; with ${lonCard.key} = ${shown(lonCard.value)}, the two look swapped` : ''}.`;
  }
  result.text = siteCheckText(result);
  return result;
}

const shown = (v) => (typeof v === 'string' ? `'${v.trim()}'` : String(v));
const place = (lon) => `${Math.abs(fmt(lon))}° ${lon < 0 ? 'W' : 'E'}`;
const clueWords = (c) => `the ${c.clue} (${c.key} = ${shown(c.value)}${c.unit === 'degrees' ? ', in degrees' : ''}${c.haEast ? ', counted east positive' : ''})`;

/** One or two sentences on what the check found, for the status bar and Check keywords. */
export function siteCheckText(r) {
  if (!r) return '';
  if (r.latProblem) return r.latProblem;
  const w = `${r.key} = ${shown(r.written)}`;
  const decisive = r.clues.filter((c) => c.verdict === '+' || c.verdict === '-');
  switch (r.status) {
    case 'corrected':
      return `${w} is written west positive: ${clueWords(r.by)} puts the site at ${place(r.lon)}, so Mira MX Spec uses ${fmt(r.lon)}° (east positive, as the FITS standard counts it).`;
    case 'confirmed':
      return r.by.verdict === 'either'
        ? `${w} is close to ${Math.abs(r.lon) < 90 ? 'Greenwich' : '180°'}, so its sign hardly matters; ${clueWords(r.by)} agrees.`
        : `${w} (${place(r.lon)}) agrees with ${clueWords(r.by)}.`;
    case 'explicit':
      return `${w} says ${r.lon < 0 ? 'W' : 'E'} in its value: ${place(r.lon)}.`;
    case 'conflict': {
      const plus = decisive.filter((c) => c.verdict === '+').map(clueWords), minus = decisive.filter((c) => c.verdict === '-').map(clueWords);
      return `${w}: ${plus.length ? `${plus.join(' and ')} agree${plus.length === 1 ? 's' : ''} with it as written` : `its value says ${r.lon < 0 ? 'W' : 'E'}`}, but ${minus.join(' and ')} put${minus.length === 1 ? 's' : ''} the site at ${place(-r.lon)}. Mira MX Spec uses it as written; check the site.`;
    }
    default: {
      const why = r.reason === 'disagree' ? `neither sign agrees with ${r.clues.map(clueWords).join(' or ')}, so the time, the pointing or that keyword may be wrong`
        : r.reason === 'no time' ? 'the header gives no time of the exposure to check its sign by'
          : r.reason === 'no pointing' ? 'the header gives no pointing to check its sign by'
            : 'the header has no sidereal time, hour angle, or altitude or airmass with the pointing to check its sign by';
      return `${w} is read as east positive (${place(r.lon)}); ${why}.`;
    }
  }
}
