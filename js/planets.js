/**
 * Positions of the Earth and of the Sun relative to the solar-system
 * barycenter, accurate enough for heliocentric and barycentric times
 * (a few tenths of a second). No DOM dependencies (unit-tested).
 *
 * Every number here comes from US-government publications, used as formulas
 * and a handful of constants (no coefficient tables from any other source):
 *  - the Sun's geocentric position: the US Naval Observatory's "Approximate
 *    Solar Coordinates" (aa.usno.navy.mil/faq/sun_approx), about 1′ within
 *    two centuries of 2000;
 *  - the giant planets' Keplerian orbits: the J2000 mean orbital elements,
 *    sidereal periods and GM values of NASA's planetary fact sheets
 *    (nssdc.gsfc.nasa.gov/planetary/factsheet), giving the Sun's offset from
 *    the barycenter (up to 0.01 au) to about 1%.
 * Positions are rectangular, in au, on the mean equator and equinox of J2000
 * (the ICRS to well within this accuracy).
 */

const D = Math.PI / 180;
/** Obliquity of the ecliptic at J2000 (IAU), degrees. */
export const OBLIQUITY_J2000 = 23.4392911;
/** The light-time for 1 au, in days (499.004784 s). */
export const AU_LIGHT_DAYS = 499.004784 / 86400;

/** Ecliptic (J2000) rectangular → equatorial (J2000). */
function eclToEq([x, y, z]) {
  const e = OBLIQUITY_J2000 * D, c = Math.cos(e), s = Math.sin(e);
  return [x, y * c - z * s, y * s + z * c];
}

/**
 * The Sun as seen from the Earth's center: USNO approximate solar
 * coordinates, with the aberration taken out (geometric position) and the
 * longitude referred to the J2000 equinox (general precession in longitude).
 * @param {number} jd  Julian Date (TT; UT is close enough for these formulas)
 * @returns {number[]} [x, y, z] in au, equatorial J2000
 */
export function sunGeocentric(jd) {
  const d = jd - 2451545.0;
  const T = d / 36525;
  const g = (357.529 + 0.98560028 * d) * D;
  const q = 280.459 + 0.98564736 * d;
  // Apparent longitude of date; + 20.5″ removes the annual aberration
  let L = q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g) + 20.496 / 3600;
  // From the equinox of date to J2000 (general precession, IAU 2006)
  L -= (5028.796195 * T + 1.1054348 * T * T) / 3600;
  const R = 1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g);
  return eclToEq([R * Math.cos(L * D), R * Math.sin(L * D), 0]);
}

/** The Earth's position relative to the Sun's center (au, equatorial J2000). */
export function earthHeliocentric(jd) {
  const s = sunGeocentric(jd);
  return [-s[0], -s[1], -s[2]];
}

/**
 * The giant planets' J2000 mean orbital elements (NASA planetary fact sheets):
 * a (au), e, i, Ω (ascending node), ϖ (perihelion), L (mean longitude) in
 * degrees, sidereal period P (days), and GM (10⁶ km³/s²).
 */
export const GIANTS = {
  jupiter: { a: 5.20336301, e: 0.04839266, i: 1.30530, node: 100.55615, peri: 14.75385, L: 34.40438, P: 4332.589, GM: 126.687 },
  saturn: { a: 9.53707032, e: 0.05415060, i: 2.48446, node: 113.71504, peri: 92.43194, L: 49.94432, P: 10755.699, GM: 37.931 },
  uranus: { a: 19.19126393, e: 0.04716771, i: 0.76986, node: 74.22988, peri: 170.96424, L: 313.23218, P: 30685.400, GM: 5.7940 },
  neptune: { a: 30.06896348, e: 0.00858587, i: 1.76917, node: 131.72169, peri: 44.97135, L: 304.88003, P: 60189.018, GM: 6.8351 },
};
/** The Sun's GM (10⁶ km³/s², NASA Sun fact sheet). */
export const SUN_GM = 132712;

/** Solve Kepler's equation E − e sin E = M (radians). */
export function eccentricAnomaly(M, e) {
  let E = M + e * Math.sin(M);
  for (let k = 0; k < 20; k++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-14) break;
  }
  return E;
}

/** A planet's heliocentric position on a Keplerian orbit (au, equatorial J2000). */
export function planetHeliocentric(p, jd) {
  const d = jd - 2451545.0;
  const L = p.L + 360 / p.P * d;
  const M = ((L - p.peri) % 360) * D;
  const E = eccentricAnomaly(M, p.e);
  const xv = p.a * (Math.cos(E) - p.e), yv = p.a * Math.sqrt(1 - p.e * p.e) * Math.sin(E);
  const v = Math.atan2(yv, xv), r = Math.hypot(xv, yv);
  const w = (p.peri - p.node) * D, O = p.node * D, inc = p.i * D;
  const u = v + w;
  return eclToEq([
    r * (Math.cos(O) * Math.cos(u) - Math.sin(O) * Math.sin(u) * Math.cos(inc)),
    r * (Math.sin(O) * Math.cos(u) + Math.cos(O) * Math.sin(u) * Math.cos(inc)),
    r * Math.sin(u) * Math.sin(inc),
  ]);
}

/**
 * The Sun's position relative to the solar-system barycenter (au, equatorial
 * J2000): minus the mass-weighted mean of the giant planets' positions.
 */
export function sunBarycentric(jd) {
  const total = SUN_GM + Object.values(GIANTS).reduce((s, p) => s + p.GM, 0);
  const out = [0, 0, 0];
  for (const p of Object.values(GIANTS)) {
    const r = planetHeliocentric(p, jd);
    for (let k = 0; k < 3; k++) out[k] -= r[k] * p.GM / total;
  }
  return out;
}

/** The Earth's position relative to the solar-system barycenter (au, equatorial J2000). */
export function earthBarycentric(jd) {
  const e = earthHeliocentric(jd), s = sunBarycentric(jd);
  return [e[0] + s[0], e[1] + s[1], e[2] + s[2]];
}
