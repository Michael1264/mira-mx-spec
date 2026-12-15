/**
 * The airmass planner: where a target stands in the sky over a night, and
 * the Sun and the Moon with it. No DOM (unit-tested).
 *
 * Published methods only:
 *  - sidereal time: the IAU 1982 expression for Greenwich mean sidereal time
 *    (sidereal.js gmstDeg), plus the site's east longitude;
 *  - precession of J2000 positions to the date: the IAU 1976 angles ζ, z and θ
 *    (Lieske et al. 1977), as given in the Explanatory Supplement to the
 *    Astronomical Almanac;
 *  - the Sun: the US Naval Observatory's approximate solar coordinates
 *    (planets.js sunGeocentric), about 1′;
 *  - the Moon: the low-precision formulae of The Astronomical Almanac
 *    (section D), about 0.3° in longitude and 0.2° in latitude, with its
 *    horizontal parallax taken off the altitude (up to 1°);
 *  - airmass: Hardie's (1962) polynomial in sec z (sidereal.js airmass),
 *    the same as Mira MX's photometric reduction uses; geometric altitudes, with no
 *    refraction (which raises an object near the horizon by about 0.5°).
 */

import { gmstDeg } from './sidereal.js';
import { sunGeocentric } from './planets.js';

const D = Math.PI / 180;
const MJD0 = 2400000.5;

/**
 * Observatories, for the site list: latitude, east longitude (degrees) and
 * height (m), each to about a kilometer, from the observatories' published
 * positions.
 */
export const OBSERVATORIES = [
  { name: 'Apache Point Observatory, New Mexico', lat: 32.7803, lon: -105.8203, h: 2788 },
  { name: 'Calar Alto Observatory, Spain', lat: 37.2236, lon: -2.5463, h: 2168 },
  { name: 'Cerro Pachón (Gemini South, Rubin), Chile', lat: -30.2407, lon: -70.7366, h: 2715 },
  { name: 'Cerro Paranal (VLT), Chile', lat: -24.6272, lon: -70.4048, h: 2635 },
  { name: 'Cerro Tololo Inter-American Observatory, Chile', lat: -30.1690, lon: -70.8063, h: 2207 },
  { name: 'Fred Lawrence Whipple Observatory, Arizona', lat: 31.6811, lon: -110.8783, h: 2617 },
  { name: 'Haleakalā Observatory, Hawaii', lat: 20.7082, lon: -156.2571, h: 3055 },
  { name: 'Kitt Peak National Observatory, Arizona', lat: 31.9583, lon: -111.5967, h: 2096 },
  { name: 'La Silla Observatory, Chile', lat: -29.2567, lon: -70.7346, h: 2347 },
  { name: 'Las Campanas Observatory, Chile', lat: -29.0146, lon: -70.6926, h: 2380 },
  { name: 'Lick Observatory, California', lat: 37.3414, lon: -121.6429, h: 1283 },
  { name: 'Lowell Observatory, Anderson Mesa, Arizona', lat: 35.0969, lon: -111.5350, h: 2163 },
  { name: 'Lowell Observatory, Mars Hill, Arizona', lat: 35.2029, lon: -111.6646, h: 2210 },
  { name: 'Mauna Kea Observatories, Hawaii', lat: 19.8207, lon: -155.4681, h: 4205 },
  { name: 'McDonald Observatory, Texas', lat: 30.6714, lon: -104.0225, h: 2070 },
  { name: 'Mount Graham International Observatory, Arizona', lat: 32.7013, lon: -109.8890, h: 3221 },
  { name: 'Mount Lemmon Observatory, Arizona', lat: 32.4420, lon: -110.7890, h: 2791 },
  { name: 'Mount Stromlo Observatory, Australia', lat: -35.3206, lon: 149.0081, h: 767 },
  { name: 'Palomar Observatory, California', lat: 33.3563, lon: -116.8650, h: 1712 },
  { name: 'Roque de los Muchachos Observatory, La Palma', lat: 28.7606, lon: -17.8816, h: 2396 },
  { name: 'Siding Spring Observatory, Australia', lat: -31.2733, lon: 149.0617, h: 1165 },
  { name: 'South African Astronomical Observatory, Sutherland', lat: -32.3794, lon: 20.8107, h: 1798 },
  { name: 'Teide Observatory, Tenerife', lat: 28.3008, lon: -16.5103, h: 2390 },
];

/**
 * An angle typed by a person: decimal ("-111.6", "31.96N") or sexagesimal
 * ("-111 35 48", "111:35:48 W", "31d57m30s"). Separators are spaces, colons,
 * commas, slashes or the letters d, h, m, s and the signs ° ′ ″ ' ". A W or S
 * after the number (an S after d, h or m units is seconds), or a leading
 * minus, makes it negative.
 * @returns {number} degrees (or hours, for an hour angle typed as such), NaN if unreadable
 */
export function parseAngle(text) {
  let t = String(text ?? '').trim().toUpperCase().replace(/[\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g, '-');
  if (!t) return NaN;
  let sign = 1;
  // A trailing S is south, unless the angle is written with d, h or m (then it is seconds)
  const hasUnits = /\d\s*[DHM]/.test(t);
  if (/W$/.test(t) || (/S$/.test(t) && !hasUnits)) { sign = -1; t = t.slice(0, -1); } else if (/[EN]$/.test(t)) t = t.slice(0, -1);
  t = t.trim();
  if (t.startsWith('-') || t.startsWith('−')) { sign = -sign; t = t.slice(1); } else if (t.startsWith('+')) t = t.slice(1);
  const parts = t.replace(/[°′″'"DHMS:,/]/g, ' ').trim().split(/\s+/);
  if (!parts.length || parts.length > 3 || !parts.every((p) => /^\d+(\.\d*)?$|^\.\d+$/.test(p))) return NaN;
  const [a, b = 0, c = 0] = parts.map(Number);
  if (parts.length > 1 && (b >= 60 || c >= 60)) return NaN;
  return sign * (a + b / 60 + c / 3600);
}

/** A sexagesimal string: hours or degrees, with `places` decimals in the seconds (or none). */
export function sexagesimal(v, { sign = false, places = 0, sep = ':' } = {}) {
  if (!Number.isFinite(v)) return '';
  const neg = v < 0;
  const f = 10 ** places;
  let s = Math.round(Math.abs(v) * 3600 * f) / f;
  const d = Math.floor(s / 3600); s -= d * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const ss = places ? s.toFixed(places).padStart(3 + places, '0') : String(Math.round(s)).padStart(2, '0');
  return `${neg ? '−' : sign ? '+' : ''}${String(d).padStart(2, '0')}${sep}${String(m).padStart(2, '0')}${sep}${ss}`;
}

/** Julian Date ↔ a Date (UTC). */
export const jdFromDate = (date) => date.getTime() / 86400000 + 2440587.5;
export const dateFromJd = (jd) => new Date((jd - 2440587.5) * 86400000);

/** Local mean sidereal time (degrees) at a Julian Date (UT) and east longitude. */
export const lstDeg = (jd, lon) => (((gmstDeg(jd - MJD0) + lon) % 360) + 360) % 360;

/**
 * J2000 → mean equator and equinox of the date (IAU 1976 precession).
 * @returns {{ra: number, dec: number}} degrees
 */
export function precessToDate(ra, dec, jd) {
  const T = (jd - 2451545.0) / 36525;
  const as = (x) => (x / 3600) * D;
  const zeta = as(2306.2181 * T + 0.30188 * T * T + 0.017998 * T ** 3);
  const z = as(2306.2181 * T + 1.09468 * T * T + 0.018203 * T ** 3);
  const theta = as(2004.3109 * T - 0.42665 * T * T - 0.041833 * T ** 3);
  const a = ra * D, d = dec * D;
  const A = Math.cos(d) * Math.sin(a + zeta);
  const B = Math.cos(theta) * Math.cos(d) * Math.cos(a + zeta) - Math.sin(theta) * Math.sin(d);
  const C = Math.sin(theta) * Math.cos(d) * Math.cos(a + zeta) + Math.cos(theta) * Math.sin(d);
  const ra2 = (((Math.atan2(A, B) + z) / D) % 360 + 360) % 360;
  return { ra: ra2, dec: Math.asin(Math.max(-1, Math.min(1, C))) / D };
}

/**
 * Altitude, azimuth (from north through east) and hour angle of a position of
 * the date, seen from a site at a Julian Date (UT).
 * @returns {{alt: number, az: number, ha: number}} degrees; ha in −180…180 (west positive)
 */
export function altAz(raDate, decDate, jd, site) {
  let ha = lstDeg(jd, site.lon) - raDate;
  ha = ((ha + 540) % 360) - 180;
  const H = ha * D, d = decDate * D, p = site.lat * D;
  const sinAlt = Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(H);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const y = -Math.cos(d) * Math.sin(H);
  const x = Math.sin(d) * Math.cos(p) - Math.cos(d) * Math.sin(p) * Math.cos(H);
  const az = ((Math.atan2(y, x) / D) + 360) % 360;
  return { alt: alt / D, az, ha };
}

/**
 * Airmass at an altitude (degrees), by Hardie (1962), as in sidereal.js:
 * null below 3°, where the formula no longer holds.
 */
export function airmassAt(alt) {
  if (!Number.isFinite(alt) || alt < 3) return null;
  const s = 1 / Math.sin(alt * D) - 1;
  return 1 + s - 0.0018167 * s - 0.002875 * s * s - 0.0008083 * s * s * s;
}

/** The Sun's right ascension and declination of the date (degrees). */
export function sunRaDec(jd) {
  const [x, y, z] = sunGeocentric(jd);
  const ra = ((Math.atan2(y, x) / D) + 360) % 360, dec = Math.atan2(z, Math.hypot(x, y)) / D;
  return precessToDate(ra, dec, jd);
}

/**
 * The Moon's geocentric right ascension and declination of the date, and its
 * horizontal parallax (degrees), from The Astronomical Almanac's
 * low-precision formulae.
 */
export function moonRaDec(jd) {
  const T = (jd - 2451545.0) / 36525;
  const s = (a, b) => Math.sin((a + b * T) * D), c = (a, b) => Math.cos((a + b * T) * D);
  const lam = 218.32 + 481267.881 * T + 6.29 * s(135.0, 477198.87) - 1.27 * s(259.3, -413335.36) + 0.66 * s(235.7, 890534.22)
    + 0.21 * s(269.9, 954397.74) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.5, 966404.03);
  const bet = 5.13 * s(93.3, 483202.02) + 0.28 * s(228.2, 960400.89) - 0.28 * s(318.3, 6003.15) - 0.17 * s(217.6, -407332.21);
  const par = 0.9508 + 0.0518 * c(135.0, 477198.87) + 0.0095 * c(259.3, -413335.36) + 0.0078 * c(235.7, 890534.22) + 0.0028 * c(269.9, 954397.74);
  const eps = (23.439291 - 0.0130042 * T) * D; // obliquity of the date
  const l = lam * D, b = bet * D;
  const x = Math.cos(b) * Math.cos(l);
  const y = Math.cos(eps) * Math.cos(b) * Math.sin(l) - Math.sin(eps) * Math.sin(b);
  const z = Math.sin(eps) * Math.cos(b) * Math.sin(l) + Math.cos(eps) * Math.sin(b);
  return { ra: ((Math.atan2(y, x) / D) + 360) % 360, dec: Math.asin(z) / D, parallax: par };
}

/** Angular separation of two positions (degrees). */
export function separation(ra1, dec1, ra2, dec2) {
  const a = Math.sin(dec1 * D) * Math.sin(dec2 * D) + Math.cos(dec1 * D) * Math.cos(dec2 * D) * Math.cos((ra1 - ra2) * D);
  return Math.acos(Math.max(-1, Math.min(1, a))) / D;
}

/** The Sun's altitude (degrees) at a site and Julian Date (UT). */
export const sunAltitude = (jd, site) => { const s = sunRaDec(jd); return altAz(s.ra, s.dec, jd, site).alt; };

/**
 * The Moon at a site and time: topocentric altitude (degrees, its parallax
 * taken off), azimuth, its position of the date, and the fraction of its disk
 * lit (from its elongation from the Sun).
 */
export function moonAt(jd, site) {
  const m = moonRaDec(jd), s = sunRaDec(jd);
  const h = altAz(m.ra, m.dec, jd, site);
  const elong = separation(m.ra, m.dec, s.ra, s.dec);
  return { ra: m.ra, dec: m.dec, alt: h.alt - m.parallax * Math.cos(h.alt * D), az: h.az, illuminated: (1 - Math.cos(elong * D)) / 2 };
}

/** The Moon's topocentric altitude of its center at rising and setting: refraction (34′) and its semidiameter (15.5′) below the horizon. */
export const MOON_RISE_ALT = -0.833;

/**
 * Moonrise and moonset between two Julian Dates (UT) at a site, in time order, each to about a minute
 * (the low-precision Moon of moonAt is good to a few minutes), with the Moon's phase at the middle of the span.
 * @returns {{events: {kind: 'rise'|'set', jd: number}[], up: boolean, illuminated: number, waxing: boolean, phase: string}}
 *   up: whether the Moon is above the horizon at the start
 */
export function moonEvents(jd0, jd1, site) {
  const alt = (jd) => moonAt(jd, site).alt - MOON_RISE_ALT;
  const step = 10 / 1440, events = [];
  let ja = jd0, a = alt(ja);
  const up = a >= 0;
  while (ja < jd1) {
    const jb = Math.min(jd1, ja + step), b = alt(jb);
    if ((a < 0) !== (b < 0)) {
      let lo = ja, hi = jb, alo = a;
      for (let k = 0; k < 12; k++) { const mid = (lo + hi) / 2, am = alt(mid); if ((am < 0) === (alo < 0)) { lo = mid; alo = am; } else hi = mid; }
      events.push({ kind: a < 0 ? 'rise' : 'set', jd: (lo + hi) / 2 });
    }
    ja = jb; a = b;
  }
  const mid = (jd0 + jd1) / 2, m = moonAt(mid, site), later = moonAt(mid + 0.25, site);
  const waxing = later.illuminated > m.illuminated;
  return { events, up, illuminated: m.illuminated, waxing, phase: moonPhaseName(m.illuminated, waxing) };
}

/** The usual name of the Moon's phase from the fraction lit and whether it is growing. */
export function moonPhaseName(f, waxing) {
  if (f < 0.03) return 'new Moon';
  if (f > 0.97) return 'full Moon';
  if (Math.abs(f - 0.5) < 0.06) return waxing ? 'first quarter' : 'last quarter';
  return `${waxing ? 'waxing' : 'waning'} ${f < 0.5 ? 'crescent' : 'gibbous'}`;
}

/** Altitudes of the Sun that bound the night: sunset and the three twilights. */
export const SUN_LIMITS = { sun: -0.833, civil: -6, nautical: -12, astronomical: -18 };

/**
 * The night that begins on a date at a site: sunset, the ends of civil,
 * nautical and astronomical twilight, and their mornings, as Julian Dates
 * (UT), each to about a minute. The search runs from local noon of the date
 * (by the site's longitude) to the next local noon. A limit the Sun never
 * crosses that night (summer near the poles) is null.
 * @param {number} y @param {number} mo  1–12 @param {number} d  the evening's local date
 */
export function nightOf(y, mo, d, site) {
  const noon = jdFromDate(new Date(Date.UTC(y, mo - 1, d, 12))) - site.lon / 360; // local mean noon
  const step = 5 / 1440;
  const alts = [];
  for (let jd = noon; jd <= noon + 1 + 1e-9; jd += step) alts.push([jd, sunAltitude(jd, site)]);
  const cross = (limit, falling) => {
    for (let i = 1; i < alts.length; i++) {
      const [j0, a0] = alts[i - 1], [j1, a1] = alts[i];
      if (falling ? (a0 >= limit && a1 < limit) : (a0 < limit && a1 >= limit)) {
        // refine by bisection to about 10 s
        let lo = j0, hi = j1;
        for (let k = 0; k < 10; k++) { const mid = (lo + hi) / 2; const a = sunAltitude(mid, site); if (falling ? a >= limit : a < limit) lo = mid; else hi = mid; }
        return (lo + hi) / 2;
      }
    }
    return null;
  };
  const out = { noon, midnight: noon + 0.5 };
  for (const [k, v] of Object.entries(SUN_LIMITS)) { out[`${k}Set`] = cross(v, true); out[`${k}Rise`] = cross(v, false); }
  return out;
}

/**
 * The plan for targets over a span of time: each target's altitude, azimuth,
 * hour angle and airmass at each step, with the Sun's altitude and the Moon's
 * altitude, lit fraction and distance from the target.
 * @param {{name: string, ra: number, dec: number}[]} targets  J2000 degrees
 * @param {{lat: number, lon: number}} site  degrees, east longitude
 * @param {number} jd0 @param {number} jd1  Julian Dates (UT)
 * @param {number} stepMin  minutes
 * @returns {{site: object, times: number[], sun: number[], moon: {alt: number, az: number, illuminated: number, ra: number, dec: number}[],
 *   targets: {name: string, ra: number, dec: number, rows: {alt: number, az: number, ha: number, airmass: number|null, moonSep: number}[]}[]}}
 */
export function plan(targets, site, jd0, jd1, stepMin) {
  const step = Math.max(1, stepMin) / 1440;
  const n = Math.min(5000, Math.floor((jd1 - jd0) / step + 1e-9) + 1);
  const times = Array.from({ length: Math.max(1, n) }, (_, i) => jd0 + i * step);
  const sun = times.map((jd) => sunAltitude(jd, site));
  const moon = times.map((jd) => moonAt(jd, site));
  const out = targets.map((t) => ({
    name: t.name, ra: t.ra, dec: t.dec,
    rows: times.map((jd, i) => {
      const p = precessToDate(t.ra, t.dec, jd);
      const h = altAz(p.ra, p.dec, jd, site);
      return { ...h, airmass: airmassAt(h.alt), moonSep: separation(p.ra, p.dec, moon[i].ra, moon[i].dec) };
    }),
  }));
  return { site, times, sun, moon, targets: out };
}

/**
 * A target's night in a few numbers: when it crosses the meridian (and its
 * altitude and airmass then), its highest point within [jd0, jd1], and the
 * span below an airmass limit while the Sun is below an altitude.
 */
export function summary(target, site, jd0, jd1, { maxAirmass = 2, sunBelow = SUN_LIMITS.nautical } = {}) {
  // Transit: hour angle 0, found by a few Newton steps from the nearest whole sidereal day
  const p0 = precessToDate(target.ra, target.dec, (jd0 + jd1) / 2);
  let jd = (jd0 + jd1) / 2;
  for (let k = 0; k < 4; k++) { const ha = altAz(p0.ra, p0.dec, jd, site).ha; jd -= ha / 360.9856; }
  // The transit nearest the middle of the span
  const h = altAz(p0.ra, p0.dec, jd, site);
  const transit = { jd, alt: h.alt, airmass: airmassAt(h.alt), inSpan: jd >= jd0 && jd <= jd1 };
  const step = 2 / 1440;
  let best = null, start = null, end = null;
  for (let t = jd0; t <= jd1 + 1e-9; t += step) {
    const q = altAz(p0.ra, p0.dec, t, site);
    if (!best || q.alt > best.alt) best = { jd: t, alt: q.alt, airmass: airmassAt(q.alt) };
    const X = airmassAt(q.alt);
    const ok = X !== null && X <= maxAirmass && sunAltitude(t, site) < sunBelow;
    if (ok) { if (start === null) start = t; end = t; }
  }
  const neverRises = 90 - Math.abs(site.lat - target.dec) < 0;
  return { transit, best, good: start !== null ? { start, end, hours: (end - start) * 24 } : null, neverRises };
}

/** The table of a plan for one target, as rows of text, for copying or saving. */
export function planTable(pl, k, { utcOffsetHours = 0, sep = '\t' } = {}) {
  const t = pl.targets[k];
  const head = ['UTC date', 'UTC', 'Local', 'LST', 'HA', 'Alt', 'Az', 'Airmass', 'Sun alt', 'Moon alt', 'Moon lit', 'Moon dist'];
  const lines = [head.join(sep)];
  pl.times.forEach((jd, i) => {
    const r = t.rows[i], dt = dateFromJd(jd + 30 / 86400), lt = dateFromJd(jd + utcOffsetHours / 24 + 30 / 86400); // to the nearest minute
    const hm = (x) => x.toISOString().slice(11, 16);
    const X = r.alt < 0 ? 'below' : r.airmass === null ? 'horizon' : r.airmass.toFixed(3);
    lines.push([dt.toISOString().slice(0, 10), hm(dt), hm(lt), sexagesimal(lstDeg(jd, pl.site.lon) / 15).slice(0, 5),
      sexagesimal(r.ha / 15, { sign: true }).slice(0, 6), r.alt.toFixed(1), r.az.toFixed(1), X, pl.sun[i].toFixed(1), pl.moon[i].alt.toFixed(1),
      `${Math.round(pl.moon[i].illuminated * 100)}%`, r.moonSep.toFixed(0)].join(sep));
  });
  return lines;
}
