/**
 * Sidereal time, airmass and the observing site in a header (from Mira MX's
 * reduction.js; the rest of that module is photometry). No DOM dependencies.
 */

import { checkSiteLongitude } from './site-check.js';

/** Greenwich mean sidereal time (degrees) at a Modified Julian Date (UT). */
export function gmstDeg(mjd) {
  const d = mjd - 51544.5; // days from J2000.0
  const T = d / 36525;
  const g = 280.46061837 + 360.98564736629 * d + 0.000387933 * T * T - (T * T * T) / 38710000;
  return ((g % 360) + 360) % 360;
}

/**
 * Airmass of a sky position seen from a site at a time, from the zenith
 * distance by Hardie's (1962) formula; null below 3° altitude.
 */
export function airmass({ ra, dec, mjd, lat, lon }) {
  if (![ra, dec, mjd, lat, lon].every(Number.isFinite)) return null;
  const D = Math.PI / 180;
  const ha = (gmstDeg(mjd) + lon - ra) * D;
  const cosz = Math.sin(lat * D) * Math.sin(dec * D) + Math.cos(lat * D) * Math.cos(dec * D) * Math.cos(ha);
  if (cosz < Math.sin(3 * D)) return null;
  const s = 1 / cosz - 1;
  return 1 + s - 0.0018167 * s - 0.002875 * s * s - 0.0008083 * s * s * s;
}

/**
 * The observing site in a header: latitude and east longitude in degrees, or
 * null. The longitude's sign is checked against the header's sidereal time,
 * hour angle or altitude (site-check.js), and corrected when it was written
 * west positive; lonCheck says what was found.
 */
export function siteFromHeader(header, opts) {
  const check = checkSiteLongitude(header, opts);
  if (!check || !Number.isFinite(check.lat) || Math.abs(check.lat) > 90 || !Number.isFinite(check.lon)) return null;
  return { lat: check.lat, lon: check.lon, lonCheck: check };
}
