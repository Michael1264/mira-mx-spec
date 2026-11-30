/**
 * JPL Horizons ephemerides for solar-system objects (asteroids, comets,
 * planets and moons): where the object was at the middle of each exposure,
 * seen from the observatory, with its radial velocities from the Sun (ṙ) and
 * from the observer (Δ̇), which shift a reflected-sunlight spectrum. No DOM
 * (unit-tested). Ported from Mira MX.
 *
 * The request goes to the Horizons API (https://ssd.jpl.nasa.gov/api/horizons.api),
 * a free public service of NASA's Jet Propulsion Laboratory, through the
 * program's own server; every time is sent in one request (TLIST). The answer is read
 * from the CSV table Horizons writes between $$SOE and $$EOE, by column name.
 */

import { fetchRemote, OnlineError } from './remote.js';
import { readObsTime } from './obs-time.js';

export const HORIZONS_API = 'https://ssd.jpl.nasa.gov/api/horizons.api';

/** Horizons IDs of the major bodies by name (a plain name like Mars also matches "Mars Barycenter"). */
export const MAJOR_BODIES = {
  sun: '10', mercury: '199', venus: '299', moon: '301', mars: '499', jupiter: '599',
  saturn: '699', uranus: '799', neptune: '899', pluto: '999',
  phobos: '401', deimos: '402', io: '501', europa: '502', ganymede: '503', callisto: '504',
  titan: '606', triton: '801', charon: '901',
};

/**
 * What to ask Horizons for (its COMMAND): a planet or moon by name; a comet by
 * its designation (closest apparition, no fragments); anything else as a small
 * body, by number, name or designation ("156", "156 Xanthippe", "Xanthippe",
 * "2005 YU55"). Text ending in ";" or starting with "DES=" is sent as it is.
 * @returns {string}
 */
export function horizonsCommand(text) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return '';
  if (t.endsWith(';') || /^DES=/i.test(t)) return t;
  const major = MAJOR_BODIES[t.toLowerCase()];
  if (major) return major;
  // Comets: 1P, 1P/Halley, C/1996 B2, C/1996 B2 (Hyakutake), P/2010 A2
  const comet = /^(\d+[PDI])(?:[/-].*)?$/i.exec(t) || /^([PCDXI]\/\d{4} [A-Z]{1,2}\d*(?:-[A-Z])?)(?: .*)?$/i.exec(t);
  if (comet) return `DES=${comet[1].toUpperCase()};CAP;NOFRAG;`;
  // A provisional designation (2005 YU55, 1998 KY26) is sent as it is
  if (/^\d{4} [A-Z]{2}\d*$/i.test(t)) return `${t.toUpperCase()};`;
  // A numbered asteroid with its name: the number alone is unambiguous
  const numbered = /^\(?(\d+)\)?(?: [A-Za-z].*)?$/.exec(t);
  if (numbered) return `${numbered[1]};`;
  return `${t};`;
}

/**
 * The start of an exposure (JD, UTC) and its length (s) from a FITS header,
 * as obs-time.js reads them for every tool.
 * @returns {{start: number|null, exposure: number}}
 */
export function exposureFromHeader(header) {
  const r = readObsTime(header);
  return { start: r.start, exposure: r.exposure > 0 ? r.exposure : 0 };
}

/** The middle of an exposure (JD) from its start (JD) and length in seconds. */
export const midExposure = (start, exposure) => start + (exposure > 0 ? exposure : 0) / 2 / 86400;

/** JD (UTC) from an ISO date and time ("2005-09-28T04:35:14", "2005-09-28 04:35:14.5"), or null. */
export function jdFromIso(text) {
  const t = String(text ?? '').trim().replace(' ', 'T');
  if (!/^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?)?$/.test(t)) return null;
  const ms = Date.parse(`${t}${t.includes('T') ? '' : 'T00:00:00'}Z`);
  return Number.isFinite(ms) ? ms / 86400000 + 2440587.5 : null;
}

/** ISO date and time (UTC) of a JD, to a tenth of a second when asked. */
export function isoFromJd(jd, { tenths = false } = {}) {
  const ms = Math.round((jd - 2440587.5) * 86400000 / (tenths ? 100 : 1000)) * (tenths ? 100 : 1000);
  const s = new Date(ms).toISOString();
  return tenths ? s.slice(0, 21) : s.slice(0, 19);
}

/**
 * The observer: an observatory code (MPC, such as 754 for Yerkes), a site
 * (east longitude and latitude in degrees, height in meters), or the center
 * of the Earth.
 * @param {{code?: string, site?: {lon: number, lat: number, height?: number}}} o
 * @returns {Record<string, string>}  the Horizons parameters for it
 */
export function observerParams(o = {}) {
  const code = String(o.code ?? '').trim();
  if (code) return { CENTER: `'${code.includes('@') ? code : `${code}@399`}'` };
  const s = o.site;
  if (s && Number.isFinite(s.lon) && Number.isFinite(s.lat)) {
    const km = (Number.isFinite(s.height) ? s.height : 0) / 1000;
    return { CENTER: "'coord@399'", COORD_TYPE: "'GEODETIC'", SITE_COORD: `'${s.lon.toFixed(5)},${s.lat.toFixed(5)},${km.toFixed(4)}'` };
  }
  return { CENTER: "'500@399'" };
}

/** Quantities asked for: RA and Dec, their rates, magnitude, r, Δ, elongation and phase angle. */
export const HORIZONS_QUANTITIES = '1,3,9,19,20,23,24';

/**
 * The Horizons API address for an observer table at the given times.
 * @param {{target: string, times: number[], code?: string, site?: object}} q  times as JD (UTC)
 */
export function horizonsUrl(q) {
  const command = horizonsCommand(q.target);
  if (!command) throw new OnlineError('Type the object: an asteroid’s number or name, a comet’s designation, or a planet.');
  if (!q.times?.length) throw new OnlineError('There is no time to compute the position for.');
  const p = {
    format: 'json',
    COMMAND: `'${command}'`,
    OBJ_DATA: "'NO'",
    MAKE_EPHEM: "'YES'",
    EPHEM_TYPE: "'OBSERVER'",
    ...observerParams(q),
    TLIST_TYPE: "'JD'",
    TIME_TYPE: "'UT'",
    TLIST: `'${q.times.map((t) => t.toFixed(6)).join(' ')}'`,
    QUANTITIES: `'${HORIZONS_QUANTITIES}'`,
    ANG_FORMAT: "'DEG'",
    CSV_FORMAT: "'YES'",
    EXTRA_PREC: "'YES'",
  };
  return `${HORIZONS_API}?${Object.entries(p).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

const NUM = (s) => {
  const v = String(s ?? '').trim();
  if (!v || /^n\.?a\.?$/i.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Read a Horizons answer: the JSON wrapper (or the plain text result), the
 * object's name, and one row per time. A reply without an ephemeris (no
 * match, several matches, a bad parameter) throws an OnlineError with
 * Horizons' own explanation.
 * @returns {{target: string, observer: string, rows: Array<{date: string, ra: number, dec: number, dRA: number|null, dDec: number|null, mag: number|null, r: number|null, rdot: number|null, delta: number|null, deldot: number|null, elong: number|null, phase: number|null}>, text: string}}
 */
export function parseHorizons(reply) {
  let text = String(reply ?? '');
  if (/^\s*\{/.test(text)) {
    let j;
    try { j = JSON.parse(text); } catch { throw new OnlineError('Horizons sent an answer Mira MX Spec could not read.'); }
    if (j.error) throw Object.assign(new OnlineError(`Horizons: ${String(j.error).trim()}`), { reply: String(j.error) });
    text = String(j.result ?? '');
  }
  const lines = text.split(/\r?\n/);
  const soe = lines.findIndex((l) => l.trim() === '$$SOE');
  const eoe = lines.findIndex((l) => l.trim() === '$$EOE');
  const field = (re) => { const l = lines.find((x) => re.test(x)); return l ? l.replace(re, '').replace(/\{.*$/, '').trim() : ''; };
  const target = field(/^\s*Target body name:\s*/i);
  const observer = field(/^\s*Center-site name:\s*/i) || field(/^\s*Center body name:\s*/i);
  if (soe < 0 || eoe < soe) {
    // Horizons explains in prose: no match, a list of matches, an error in the request
    const why = lines.map((l) => l.replace(/\*+/g, '').trimEnd()).filter((l) => l.trim()).slice(0, 40).join('\n').trim();
    const multiple = /multiple|matching small-bodies|matching major bodies|record #/i.test(why);
    const none = /no matches found|no such record|not found/i.test(why);
    const msg = none ? 'Horizons found no object by that name or number.'
      : multiple ? 'Horizons found several objects by that name: type the designation of the one you want (see Horizons’ list below).'
        : 'Horizons sent no ephemeris (see its answer below).';
    throw Object.assign(new OnlineError(msg), { reply: why });
  }
  // The column names: the CSV header line above the asterisks over $$SOE
  let head = null;
  for (let i = soe - 1; i >= 0 && i >= soe - 12; i--) if (/Date/.test(lines[i]) && lines[i].includes(',')) { head = lines[i]; break; }
  if (!head) throw new OnlineError('Horizons’ table has no column names Mira MX Spec could read.');
  const names = head.split(',').map((s) => s.trim());
  // With angles in degrees, RA and Dec are two columns; a combined "R.A.____DEC" heading covers both
  const cols = [];
  for (const n of names) {
    if (/R\.A\./.test(n) && /DEC/.test(n)) cols.push('ra', 'dec');
    else cols.push(n);
  }
  const at = (test) => cols.findIndex((n) => test(n));
  const iDate = 0;
  const iRA = cols.indexOf('ra') >= 0 ? cols.indexOf('ra') : at((n) => /^R\.A\./.test(n));
  const iDec = cols.indexOf('dec') >= 0 ? cols.indexOf('dec') : at((n) => /^DEC/.test(n));
  const iDRA = at((n) => /^dRA\*cosD/.test(n));
  const iDDec = at((n) => /^d\(DEC\)\/dt/.test(n));
  const iMag = at((n) => /^(APmag|T-mag|V-mag|Tmag)$/i.test(n));
  const iR = at((n) => n === 'r');
  const iRdot = at((n) => n === 'rdot');
  const iDelta = at((n) => n === 'delta');
  const iDeldot = at((n) => n === 'deldot');
  const iElong = at((n) => /^S-O-T/.test(n));
  const iPhase = at((n) => /^S-T-O/.test(n));
  if (iRA < 0 || iDec < 0) throw new OnlineError('Horizons’ table has no RA and Dec columns.');
  const rows = [];
  for (const line of lines.slice(soe + 1, eoe)) {
    if (!line.trim()) continue;
    const v = line.split(',').map((s) => s.trim());
    const ra = NUM(v[iRA]), dec = NUM(v[iDec]);
    if (ra == null || dec == null) continue;
    const g = (i) => (i >= 0 ? NUM(v[i]) : null);
    rows.push({ date: v[iDate], ra, dec, dRA: g(iDRA), dDec: g(iDDec), mag: g(iMag), r: g(iR), rdot: g(iRdot), delta: g(iDelta), deldot: g(iDeldot), elong: g(iElong), phase: g(iPhase) });
  }
  if (!rows.length) throw Object.assign(new OnlineError('Horizons’ table has no rows.'), { reply: lines.slice(soe, eoe + 1).join('\n') });
  return { target, observer, rows, text };
}

/**
 * Ask Horizons where an object was at each time.
 * @param {{target: string, times: number[], code?: string, site?: object}} q
 * @param {AbortSignal} [signal]
 */
export async function fetchEphemeris(q, signal) {
  const reply = await fetchRemote(horizonsUrl(q), 'text', signal);
  const r = parseHorizons(reply);
  if (r.rows.length !== q.times.length) {
    throw Object.assign(new OnlineError(`Horizons gave ${r.rows.length} positions for ${q.times.length} times.`), { reply: r.text.slice(0, 3000) });
  }
  return r;
}

/** The ephemeris as CSV: one line per time, with the spectrum it belongs to. */
export function ephemerisCsv(rows) {
  const head = 'spectrum,start_utc,exposure_s,mid_utc,mid_jd,ra_deg,dec_deg,dra_cosdec_arcsec_per_hour,ddec_arcsec_per_hour,mag,r_au,rdot_km_s,delta_au,deldot_km_s,elongation_deg,phase_deg';
  const q = (s) => (/[",\n]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s);
  const f = (x, d) => (x == null ? '' : x.toFixed(d));
  return [head, ...rows.map((r) => [q(r.name ?? ''), r.start != null ? isoFromJd(r.start, { tenths: true }) : '', f(r.exposure, 1), isoFromJd(r.mid, { tenths: true }), f(r.mid, 6),
    f(r.ra, 6), f(r.dec, 6), f(r.dRA, 3), f(r.dDec, 3), f(r.mag, 2), f(r.r, 6), f(r.rdot, 4), f(r.delta, 6), f(r.deldot, 4), f(r.elong, 2), f(r.phase, 2)].join(','))].join('\n') + '\n';
}

/** The speed of light, km/s. */
export const C_KMS = 299792.458;

/**
 * The shift of sunlight reflected by the object, seen by the observer: the
 * Sun-to-object recession ṙ plus the object-to-observer recession Δ̇ (km/s),
 * and the redshift it makes, (1 + ṙ/c)(1 + Δ̇/c) − 1.
 * @returns {{v: number, z: number}|null}
 */
export function reflectedShift(row) {
  if (row?.rdot == null || row?.deldot == null) return null;
  const z = (1 + row.rdot / C_KMS) * (1 + row.deldot / C_KMS) - 1;
  return { v: row.rdot + row.deldot, z };
}
