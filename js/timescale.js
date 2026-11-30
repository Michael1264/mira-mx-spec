/**
 * Time scales for light-curve timing: UTC, TT and TDB, and heliocentric
 * (HJD) and barycentric (BJD_TDB) Julian Dates. No DOM dependencies
 * (unit-tested).
 *
 * BJD_TDB follows Eastman, Siverd & Gaudi (2010, PASP 122, 935):
 *   BJD_TDB = JD_UTC + (TAI − UTC) + 32.184 s + (TDB − TT) + r_obs/SSB · ŝ / c
 * HJD keeps the UTC time scale and refers the time to the Sun's center, as
 * most published minima do:
 *   HJD = JD_UTC + r_⊕/⊙ · ŝ / c
 * The positions come from planets.js (accurate to a few tenths of a second).
 */

import { earthHeliocentric, earthBarycentric, AU_LIGHT_DAYS } from './planets.js';
import { gmstDeg } from './sidereal.js';
import { readObsTime } from './obs-time.js';

const D = Math.PI / 180;
const SEC = 1 / 86400;

/**
 * TAI − UTC (seconds) from the date each value took effect, as MJD (IERS
 * Bulletin C). The last leap second was at the end of 2016; UTC becomes
 * continuous from 2027 May 20 (CGPM 2026, Resolution 5), so this list is final.
 */
export const LEAP_SECONDS = [
  [41317, 10], [41499, 11], [41683, 12], [42048, 13], [42413, 14], [42778, 15], [43144, 16],
  [43509, 17], [43874, 18], [44239, 19], [44786, 20], [45151, 21], [45516, 22], [46247, 23],
  [47161, 24], [47892, 25], [48257, 26], [48804, 27], [49169, 28], [49534, 29], [50083, 30],
  [50630, 31], [51179, 32], [53736, 33], [54832, 34], [56109, 35], [57204, 36], [57754, 37],
];

/** TAI − UTC in seconds at a JD (UTC). Before 1972 the 1972 value is used. */
export function taiMinusUtc(jdUtc) {
  const mjd = jdUtc - 2400000.5;
  let v = LEAP_SECONDS[0][1];
  for (const [start, s] of LEAP_SECONDS) { if (mjd >= start) v = s; else break; }
  return v;
}

/** JD (TT) from JD (UTC). */
export const ttFromUtc = (jdUtc) => jdUtc + (taiMinusUtc(jdUtc) + 32.184) * SEC;

/**
 * TDB − TT in seconds: the leading periodic terms (below 1.7 ms), from the
 * Earth's mean anomaly g.
 */
export function tdbMinusTt(jdTt) {
  const g = (357.53 + 0.98560028 * (jdTt - 2451545.0)) * D;
  return 0.001657 * Math.sin(g) + 0.000014 * Math.sin(2 * g);
}

/** The unit vector toward a sky position (degrees, ICRS/J2000). */
export function unitVector(ra, dec) {
  const a = ra * D, d = dec * D;
  return [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Earth's equatorial radius in au. */
const EARTH_RADIUS_AU = 6378.137 / 149597870.7;

/**
 * An observatory's position relative to the Earth's center (au, equatorial),
 * from its latitude, east longitude and height (m). Precession and nutation
 * are left out (under 0.2 ms here).
 */
export function observatoryGeocentric(jdUtc, site) {
  if (!site || !Number.isFinite(site.lat) || !Number.isFinite(site.lon)) return [0, 0, 0];
  const lst = (gmstDeg(jdUtc - 2400000.5) + site.lon) * D;
  const r = EARTH_RADIUS_AU * (1 + (site.height || 0) / 6378137);
  const lat = site.lat * D;
  return [r * Math.cos(lat) * Math.cos(lst), r * Math.cos(lat) * Math.sin(lst), r * Math.sin(lat)];
}

/** HJD (UTC time scale) from JD (UTC) for a star at (ra, dec). */
export function hjdFromUtc(jdUtc, ra, dec) {
  const s = unitVector(ra, dec);
  return jdUtc + dot(earthHeliocentric(ttFromUtc(jdUtc)), s) * AU_LIGHT_DAYS;
}

/** BJD_TDB from JD (UTC) for a star at (ra, dec), seen from a site (or the Earth's center). */
export function bjdFromUtc(jdUtc, ra, dec, site = null) {
  const s = unitVector(ra, dec);
  const tt = ttFromUtc(jdUtc);
  const tdb = tt + tdbMinusTt(tt) * SEC;
  const e = earthBarycentric(tt), o = observatoryGeocentric(jdUtc, site);
  return tdb + dot([e[0] + o[0], e[1] + o[1], e[2] + o[2]], s) * AU_LIGHT_DAYS;
}

/** Invert a forward conversion by iteration (converges to microseconds in two or three passes). */
function invert(forward, target) {
  let jd = target;
  for (let k = 0; k < 6; k++) {
    const dt = target - forward(jd);
    jd += dt;
    if (Math.abs(dt) < 1e-11) break;
  }
  return jd;
}

/** JD (UTC) from HJD. */
export const utcFromHjd = (hjd, ra, dec) => invert((jd) => hjdFromUtc(jd, ra, dec), hjd);
/** JD (UTC) from BJD_TDB. */
export const utcFromBjd = (bjd, ra, dec, site = null) => invert((jd) => bjdFromUtc(jd, ra, dec, site), bjd);

/** The time systems a time can be read in or shown in. */
export const TIME_SYSTEMS = {
  utc: 'JD (UTC)',
  hjd: 'HJD (UTC)',
  bjd: 'BJD_TDB',
};

/**
 * Convert a JD (UTC) to a time system. `star` = {ra, dec}; `site` optional.
 * Without a star position only 'utc' is possible (null otherwise).
 */
export function fromUtc(jdUtc, system, star, site = null) {
  if (system === 'utc') return jdUtc;
  if (!star || !Number.isFinite(star.ra) || !Number.isFinite(star.dec)) return null;
  return system === 'hjd' ? hjdFromUtc(jdUtc, star.ra, star.dec) : bjdFromUtc(jdUtc, star.ra, star.dec, site);
}

/** Convert a time in a system back to JD (UTC); null when it needs a star position that is missing. */
export function toUtc(jd, system, star, site = null) {
  if (system === 'utc') return jd;
  if (system === 'tt') return invert(ttFromUtc, jd);
  if (!star || !Number.isFinite(star.ra) || !Number.isFinite(star.dec)) return null;
  return system === 'hjd' ? utcFromHjd(jd, star.ra, star.dec) : utcFromBjd(jd, star.ra, star.dec, site);
}

/**
 * The middle of an exposure (JD, UTC) from a header, or null: see obs-time.js,
 * which reads it for every tool (the FITS standard's keywords, the common
 * ones, and the user's own).
 */
export function midExposureUtc(header) {
  return readObsTime(header).mid;
}

/** The observatory in a header: latitude, east longitude (degrees) and height (m), or null. */
export function siteFromHeaderFull(header, siteFromHeader) {
  const site = siteFromHeader(header);
  if (!site) return null;
  const h = header?.get('OBSGEO-H') ?? header?.get('ALT-OBS') ?? header?.get('SITEELEV') ?? header?.get('ELEVATIO') ?? header?.get('OBSALT');
  return { ...site, height: typeof h === 'number' && Number.isFinite(h) ? h : 0 };
}
