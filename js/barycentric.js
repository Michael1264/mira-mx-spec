/**
 * Barycentric velocity correction for spectra: the velocity of the observer
 * relative to the solar-system barycenter, projected on the direction to the
 * target, at the middle of the exposure. Adding it to a measured radial
 * velocity gives the velocity relative to the barycenter
 * (v_bary ≈ v_measured + BC; exactly, 1 + v_bary/c = (1 + v_measured/c)(1 + BC/c)),
 * and a wavelength is referred to the barycenter by λ (1 + BC/c).
 *
 * The Earth's barycentric position is Mira MX's (planets.js: the USNO solar
 * coordinates and the giant planets), with the Earth's monthly motion about
 * the Earth–Moon barycenter added (±12 m/s, from the Astronomical Almanac's
 * low-precision lunar coordinates); the velocity is its time derivative. The
 * observatory's rotation with the Earth (up to ±0.46 km/s) is added when the
 * header gives the site. Good to about 0.02 km/s, plenty for spectra short of
 * precise radial-velocity work. The times are read by obs-time.js, the
 * pointing and the site by site-check.js. No DOM dependencies.
 */

import { earthBarycentric } from './planets.js';
import { ttFromUtc, bjdFromUtc, unitVector, observatoryGeocentric, siteFromHeaderFull } from './timescale.js';
import { readObsTime, isoOfJd } from './obs-time.js';
import { headerPointing, readAngle } from './site-check.js';
import { siteFromHeader } from './sidereal.js';

const D = Math.PI / 180;
/** km per au, and the speed of light in km/s. */
export const AU_KM = 149597870.7;
export const C_KMS = 299792.458;
/** The Earth's rotation rate (rad/s) and the Moon's share of the Earth–Moon mass. */
const OMEGA = 7.2921150e-5;
const MOON_SHARE = 1 / (1 + 81.300568);

/** The Moon's geocentric position (au, equatorial J2000 near enough): Astronomical Almanac low-precision formulas, about 0.3°. */
export function moonGeocentric(jd) {
  const T = (jd - 2451545.0) / 36525;
  const s = (a, b) => Math.sin((a + b * T) * D), c = (a, b) => Math.cos((a + b * T) * D);
  const lon = 218.32 + 481267.881 * T + 6.29 * s(135.0, 477198.87) - 1.27 * s(259.3, -413335.36) + 0.66 * s(235.7, 890534.22)
    + 0.21 * s(269.9, 954397.74) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.5, 966404.03);
  const lat = 5.13 * s(93.3, 483202.02) + 0.28 * s(228.2, 960400.89) - 0.28 * s(318.3, 6003.15) - 0.17 * s(217.6, -407332.21);
  const par = 0.9508 + 0.0518 * c(135.0, 477198.87) + 0.0095 * c(259.3, -413335.36) + 0.0078 * c(235.7, 890534.22) + 0.0028 * c(269.9, 954397.74);
  const r = 6378.137 / Math.sin(par * D) / AU_KM;
  const x = r * Math.cos(lat * D) * Math.cos(lon * D), y = r * Math.cos(lat * D) * Math.sin(lon * D), z = r * Math.sin(lat * D);
  const e = 23.4392911 * D;
  return [x, y * Math.cos(e) - z * Math.sin(e), y * Math.sin(e) + z * Math.cos(e)];
}

/** The Earth's center relative to the barycenter (au), the Moon's pull included. @param {number} jdTt */
export function earthCenterBarycentric(jdTt) {
  const e = earthBarycentric(jdTt), m = moonGeocentric(jdTt);
  return [e[0] - MOON_SHARE * m[0], e[1] - MOON_SHARE * m[1], e[2] - MOON_SHARE * m[2]];
}

/** The Earth's barycentric velocity (km/s, equatorial J2000) at a JD (TT). */
export function earthVelocity(jdTt) {
  const h = 0.01;
  const a = earthCenterBarycentric(jdTt - h), b = earthCenterBarycentric(jdTt + h);
  const k = AU_KM / (2 * h * 86400);
  return [(b[0] - a[0]) * k, (b[1] - a[1]) * k, (b[2] - a[2]) * k];
}

/** An observatory's velocity from the Earth's rotation (km/s, equatorial). */
export function rotationVelocity(jdUtc, site) {
  const r = observatoryGeocentric(jdUtc, site);
  return [-OMEGA * r[1] * AU_KM, OMEGA * r[0] * AU_KM, 0];
}

/**
 * The barycentric correction (km/s) and BJD_TDB for a target at (ra, dec) degrees
 * observed at jdUtc from a site ({lat, lon east, height m}) or, without one, the Earth's center.
 * @returns {{bc: number, earth: number, rotation: number, bjd: number}}
 */
export function baryCorrection(jdUtc, ra, dec, site = null) {
  const n = unitVector(ra, dec);
  const v = earthVelocity(ttFromUtc(jdUtc)), w = rotationVelocity(jdUtc, site);
  const earth = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  const rotation = w[0] * n[0] + w[1] * n[1] + w[2] * n[2];
  return { bc: earth + rotation, earth, rotation, bjd: bjdFromUtc(jdUtc, ra, dec, site) };
}

/** Target coordinates (degrees) from a header: the pointing keywords Mira MX reads, then the targets of HST, SDSS and others. */
export function headerTarget(header) {
  const get = (k) => header?.get?.(k);
  for (const [kr, kd] of [['RA_TARG', 'DEC_TARG'], ['RA_OBJ', 'DEC_OBJ'], ['OBJRA', 'OBJDEC'], ['PLUG_RA', 'PLUG_DEC'], ['TARGRA', 'TARGDEC']]) {
    const r = get(kr), d = get(kd);
    if (r === undefined || d === undefined) continue;
    const ra = readAngle(r, { hours: typeof r === 'string' && /[\s:h]/i.test(r.trim()) }), dec = readAngle(d);
    if (ra !== null && dec !== null && Math.abs(dec) <= 90) return { ra: ((ra % 360) + 360) % 360, dec, from: `${kr}/${kd}` };
  }
  return headerPointing(header);
}

/** The reference frame a header says its wavelengths are already in (SPECSYS, else none). */
export function headerFrame(header) {
  const s = String(header?.get?.('SPECSYS') ?? header?.get?.('SSYSOBS') ?? '').trim().toUpperCase();
  return /^(BARYCENT|HELIOCEN)$/.test(s) ? s : null;
}

/**
 * The barycentric correction for a spectrum, from its header.
 * @returns {{ok: boolean, bc?: number, bjd?: number, rotation?: number, mid?: number, midIso?: string, exposure?: number|null,
 *   target?: object, site?: object|null, from: {time?: string, target?: string, site?: string}, frame: string|null, why?: string, note: string}}
 *   ok false with `why` when it cannot be worked out (no time or no target); `frame` when SPECSYS says the
 *   wavelengths are already barycentric or heliocentric (then the correction is not to be applied again)
 */
export function headerBary(header) {
  const frame = headerFrame(header);
  let t = null;
  try { t = readObsTime(header); } catch { t = null; }
  const from = {};
  if (!t || !Number.isFinite(t.mid)) return { ok: false, frame, from, why: 'no time of observation (DATE-OBS, MJD-OBS…) in the header', note: '' };
  if (t.dateOnly) return { ok: false, frame, from, why: `${t.from.start} gives a date without the time of day`, note: '' };
  from.time = t.from.mid;
  const target = headerTarget(header);
  if (!target) return { ok: false, frame, from, mid: t.mid, why: 'no target coordinates (RA/DEC, OBJCTRA/OBJCTDEC…) in the header', note: '' };
  from.target = target.from;
  let site = null;
  try { site = siteFromHeaderFull(header, siteFromHeader); } catch { site = null; }
  if (site) from.site = site.lonCheck?.status === 'corrected' ? `${site.lonCheck.key}, sign corrected` : site.lonCheck?.key ?? 'header';
  const r = baryCorrection(t.mid, target.ra, target.dec, site);
  const note = site ? '' : 'No site in the header (SITELAT/SITELONG, OBSGEO…), so the Earth\'s rotation (up to ±0.46 km/s) is left out.';
  return { ok: true, ...r, mid: t.mid, midIso: isoOfJd(t.mid), exposure: t.exposure, target, site, from, frame, note };
}

/** A velocity (km/s) measured from wavelengths, referred to the barycenter by a correction bc (km/s). */
export const baryVelocity = (v, bc) => ((1 + v / C_KMS) * (1 + bc / C_KMS) - 1) * C_KMS;
