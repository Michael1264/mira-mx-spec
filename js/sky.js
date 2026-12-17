/**
 * A finding chart of the object from a sky survey (CDS hips2fits, as in Mira
 * MX's Sky image tab) and facts about a star from VizieR catalogs (spectral
 * type, magnitudes, temperature and parallax), for choosing telluric and flux
 * standards. No DOM here: sky-pane.js draws and fetches (unit-tested).
 */

export const HIPS2FITS_URL = 'https://alasky.cds.unistra.fr/hips-image-services/hips2fits';

/** Surveys for the finding chart (HiPS IDs at CDS); any other HiPS ID can be typed. */
export const FINDER_SURVEYS = [
  { id: 'CDS/P/DSS2/color', label: 'DSS2 color (whole sky)', fits: 'CDS/P/DSS2/red' },
  { id: 'CDS/P/DSS2/red', label: 'DSS2 red (whole sky)' },
  { id: 'CDS/P/PanSTARRS/DR1/color-i-r-g', label: 'Pan-STARRS1 color (north of −30°)', fits: 'CDS/P/PanSTARRS/DR1/r' },
  { id: 'CDS/P/SDSS9/color', label: 'SDSS DR9 color', fits: 'CDS/P/SDSS9/r' },
  { id: 'CDS/P/2MASS/color', label: '2MASS color (infrared, whole sky)', fits: 'CDS/P/2MASS/J' },
  { id: 'CDS/P/allWISE/color', label: 'AllWISE color (mid-infrared, whole sky)', fits: 'CDS/P/allWISE/W1' },
];

/** The survey whose values a FITS file can hold: a color survey's red (or J, W1) band, else the survey itself. */
export function fitsSurvey(hips) {
  const s = FINDER_SURVEYS.find((x) => x.id === hips);
  return s?.fits ?? (/\/color/i.test(hips) ? null : hips);
}
export const FINDER_FIELDS = [2, 4, 8, 15, 30, 60]; // arcminutes
export const FINDER_PIXELS = 800;

/** The hips2fits address of a cut-out, north up and east left (TAN projection, no rotation). */
export function finderUrl({ hips, ra, dec, fovArcmin, pixels = FINDER_PIXELS, format = 'jpg' }) {
  const p = new URLSearchParams({
    hips, ra: ra.toFixed(6), dec: dec.toFixed(6), fov: String(fovArcmin / 60),
    width: String(pixels), height: String(pixels), projection: 'TAN', coordsys: 'icrs', rotation_angle: '0', format,
  });
  return `${HIPS2FITS_URL}?${p}`;
}

/** What a hips2fits answer is: 'jpg', 'png', 'fits', or the text of its error message. */
export function imageKind(buffer) {
  const b = new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength));
  if (b[0] === 0xff && b[1] === 0xd8) return { kind: 'jpg' };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { kind: 'png' };
  if (new TextDecoder().decode(b.subarray(0, 9)) === 'SIMPLE  =') return { kind: 'fits' };
  const text = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(600, buffer.byteLength)));
  return { kind: 'error', message: text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || 'no image returned' };
}

/** How a keyword in the slit-angle list is read (Settings › Slit position angle). */
export const SLIT_PA_KINDS = {
  sky: 'Sky PA (N through E)',
  rotator: 'Rotator angle + offset',
  parallactic: 'Parallactic angle',
  wcs: 'From the 2-D WCS',
};

/**
 * The keywords the slit's position angle is read from, first found first: the slit's angle on the sky
 * (ESO's long keywords are written without HIERARCH), then the rotator's angle plus the instrument's
 * offset (each row has its own offset, in degrees, added to the keyword's value), the parallactic angle
 * (right when the slit was set at it, as is usual), and last the direction of the slit in the frame's WCS.
 * ESO ADA POSANG is not in the list: it is the slit's angle on FORS but 90° from it on EFOSC2.
 */
export const DEFAULT_SLIT_PA_KEYS = [
  { key: 'SLITPA', kind: 'sky', offset: 0 },
  { key: 'SLIT_PA', kind: 'sky', offset: 0 },
  { key: 'ESO INS SLIT POSANG', kind: 'sky', offset: 0 },
  { key: 'POSANGLE', kind: 'sky', offset: 0 },
  { key: 'POSANG', kind: 'sky', offset: 0 },
  { key: 'PA', kind: 'sky', offset: 0 },
  { key: 'SKYPA', kind: 'sky', offset: 0 },
  { key: 'ROTANGLE', kind: 'rotator', offset: 0 },
  { key: 'ROTPA', kind: 'rotator', offset: 0 },
  { key: 'ROTPOSN', kind: 'rotator', offset: 0 },
  { key: 'PARANG', kind: 'parallactic', offset: 0 },
  { key: 'WCS', kind: 'wcs', offset: 0 },
];

/** A keyword as typed in the list: upper case, single spaces, without a leading HIERARCH. */
export function normalizeSlitKey(k) {
  return String(k ?? '').trim().toUpperCase().replace(/^HIERARCH\s+/, '').replace(/\s+/g, ' ');
}

/** Check a slit-angle list read from settings: [{key, kind, offset}], at most 40 rows; null if it isn't one. */
export function checkSlitPaKeys(v) {
  if (!Array.isArray(v) || v.length > 40) return null;
  const out = [];
  for (const r of v) {
    if (!r || typeof r !== 'object' || !(r.kind in SLIT_PA_KINDS)) return null;
    const key = r.kind === 'wcs' ? 'WCS' : normalizeSlitKey(r.key);
    if (!key || key.length > 68 || !/^[A-Z0-9 _\-.]+$/.test(key)) return null;
    const offset = r.offset === undefined ? 0 : Number(r.offset);
    if (!Number.isFinite(offset) || Math.abs(offset) > 360) return null;
    out.push({ key, kind: r.kind, offset: r.kind === 'wcs' ? 0 : offset });
  }
  return out;
}

/** An angle in degrees as a slit's position angle: a slit has two ends, so 0 to 180 (0 inclusive). */
export function slitAngle(deg) {
  const a = ((deg % 180) + 180) % 180;
  return Math.abs(a - 180) < 1e-9 ? 0 : Math.round(a * 1e6) / 1e6;
}

const headerNumber = (h, k) => {
  const v = h?.get(k);
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/["″°]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/**
 * The direction of the slit on the sky from a frame's WCS: the position angle (east of north) of the
 * frame's spatial axis, the one across the dispersion (DISPAXIS, else a wavelength CTYPE, else the
 * longer axis is the dispersion; dispAxis, when given, says it). Read from the CD matrix, else PCi_j with CDELTi, else CROTA2 with
 * CDELTi. Null when the header has no celestial WCS (RA and DEC axes), or one with pixels larger
 * than a tenth of a degree (raw frames that keep binning in CDELTi).
 * @returns {{pa: number, axis: number, from: string}|null}
 */
export function slitPaFromWcs(h, dispAxis = null) {
  if (!h) return null;
  const n = headerNumber(h, 'WCSAXES') ?? headerNumber(h, 'NAXIS') ?? 2;
  const axes = Array.from({ length: Math.max(2, Math.min(n, 9)) }, (_, i) => i + 1);
  const ctype = (i) => String(h.get(`CTYPE${i}`) ?? '').toUpperCase();
  const ra = axes.find((i) => /^(RA--|GLON|ELON)/.test(ctype(i)) || /^RA\b/.test(ctype(i)));
  const dec = axes.find((i) => /^(DEC-|GLAT|ELAT)/.test(ctype(i)) || /^DEC\b/.test(ctype(i)));
  if (!ra || !dec) return null;
  // The pixel axis along the slit: across the dispersion
  let disp = dispAxis === 1 || dispAxis === 2 ? dispAxis : headerNumber(h, 'DISPAXIS');
  if (disp !== 1 && disp !== 2) {
    disp = [1, 2].find((i) => /^(WAVE|AWAV|LINEAR|FREQ|LAMBDA|VRAD|VOPT|ZOPT)/.test(ctype(i))) ?? null;
    if (!disp) {
      const w = headerNumber(h, 'NAXIS1') ?? 0, ht = headerNumber(h, 'NAXIS2') ?? 0;
      disp = ht > w ? 2 : 1;
    }
  }
  const j = disp === 1 ? 2 : 1;
  /** Element (i, j) of the matrix from pixels to degrees, and what it came from. */
  let from = '';
  const cd = (i, k) => headerNumber(h, `CD${i}_${k}`);
  const cdelt = (i) => headerNumber(h, `CDELT${i}`) ?? 1;
  let m;
  if ([ra, dec].some((i) => axes.some((k) => cd(i, k) !== null))) {
    m = (i, k) => cd(i, k) ?? 0; from = 'CD matrix';
  } else if ([ra, dec].some((i) => axes.some((k) => headerNumber(h, `PC${i}_${k}`) !== null))) {
    m = (i, k) => cdelt(i) * (headerNumber(h, `PC${i}_${k}`) ?? (i === k ? 1 : 0)); from = 'PC matrix';
  } else {
    if (headerNumber(h, 'CDELT1') === null && headerNumber(h, 'CDELT2') === null) return null;
    // CROTA2 (AIPS): CD = [[CDELT1 cos ρ, −CDELT2 sin ρ], [CDELT1 sin ρ, CDELT2 cos ρ]], for the axes of RA and DEC
    const rho = ((headerNumber(h, `CROTA${dec}`) ?? headerNumber(h, `CROTA${ra}`) ?? 0) * Math.PI) / 180;
    const c = Math.cos(rho), s = Math.sin(rho);
    m = (i, k) => {
      if (i === ra) return k === ra ? cdelt(ra) * c : k === dec ? -cdelt(dec) * s : 0;
      if (i === dec) return k === ra ? cdelt(ra) * s : k === dec ? cdelt(dec) * c : 0;
      return 0;
    };
    from = headerNumber(h, `CROTA${dec}`) !== null || headerNumber(h, `CROTA${ra}`) !== null ? 'CROTA2' : 'CDELT';
  }
  // A step along pixel axis j: east (RA grows to the east) and north, in degrees
  const east = m(ra, j), north = m(dec, j);
  const step = Math.hypot(east, north);
  if (!(step > 0) || step > 0.1) return null;
  return { pa: slitAngle((Math.atan2(east, north) * 180) / Math.PI), axis: j, from };
}

/**
 * The slit's position angle from the header, by the list of keywords (first found first).
 * @param {{get: (k: string) => any}|null} h
 * @param {{keys?: {key: string, kind: string, offset?: number}[], dispAxis?: number|null}} [o]
 *   keys: the list of Settings; dispAxis: the frame's dispersion axis, for the WCS
 * @returns {{pa: number, key: string, kind: string, raw: number|null, note: string}|null}
 *   raw: the keyword's value; note: how the angle was made from it
 */
export function slitPaFromHeader(h, { keys = DEFAULT_SLIT_PA_KEYS, dispAxis = null } = {}) {
  if (!h) return null;
  for (const { key, kind, offset = 0 } of keys) {
    if (kind === 'wcs') {
      const w = slitPaFromWcs(h, dispAxis);
      if (w) return { pa: w.pa, key: 'WCS', kind, raw: null, note: `the slit along axis ${w.axis}, ${w.from}` };
      continue;
    }
    const k = normalizeSlitKey(key);
    const v = headerNumber(h, k);
    if (v === null) continue;
    const off = Number(offset) || 0;
    const plus = off ? ` ${off > 0 ? '+' : '−'} ${Math.abs(off)}°` : '';
    const note = kind === 'rotator' ? `rotator angle${plus ? `, ${k}${plus}` : ', with no instrument offset set'}`
      : kind === 'parallactic' ? `parallactic angle${plus ? `${plus}` : ''}: assumes the slit was set at it`
        : plus ? `${k}${plus}` : '';
    return { pa: slitAngle(v + off), key: k, kind, raw: v, note };
  }
  return null;
}

/**
 * The slit as the header has it: position angle (degrees east of north), width and length (arcseconds),
 * each null when the header doesn't say; paFrom: the keyword the angle came from, and how.
 * @param {{get: (k: string) => any}|null} h
 * @param {Parameters<typeof slitPaFromHeader>[1]} [o]  the keyword list and rotator offset (Settings)
 */
export function slitFromHeader(h, o) {
  const num = (keys) => {
    for (const k of keys) { const n = headerNumber(h, k); if (n !== null && n > 0) return n; }
    return null;
  };
  const p = slitPaFromHeader(h, o);
  return {
    pa: p ? p.pa : null,
    paFrom: p,
    width: num(['SLITWID', 'SLITWIDT', 'SLIT_WID', 'SLITWIDTH', 'SLITW', 'ESO INS SLIT WID', 'ESO INS SLIT1 WID']),
    length: num(['SLITLEN', 'SLITLENG', 'SLIT_LEN', 'SLITLENGTH', 'SLITL', 'ESO INS SLIT LEN', 'ESO INS SLIT1 LEN']),
  };
}

/**
 * The four corners of the slit on the chart, in pixels from the chart's center (x right, y down), for a
 * position angle east of north with north up and east left.
 */
export function slitCorners(paDeg, widthArcsec, lengthArcsec, pixPerArcsec) {
  const t = (paDeg * Math.PI) / 180;
  // Along the slit: north (0, −1) turned toward east (−1, 0) by the position angle
  const ux = -Math.sin(t), uy = -Math.cos(t);
  const vx = -uy, vy = ux; // across the slit
  const hl = (lengthArcsec / 2) * pixPerArcsec, hw = (widthArcsec / 2) * pixPerArcsec;
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => ({ x: a * hl * ux + b * hw * vx, y: a * hl * uy + b * hw * vy }));
}

/** A scale bar for a chart fovArcmin wide: a round length near a fifth of the width, and its label. */
export function scaleBar(fovArcmin) {
  const target = fovArcmin / 5;
  const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30]; // arcminutes
  const len = steps.reduce((best, s) => (Math.abs(Math.log(s / target)) < Math.abs(Math.log(best / target)) ? s : best), steps[0]);
  return { arcmin: len, label: len < 1 ? `${Math.round(len * 60)}″` : `${len}′` };
}

// ---------------------------------------------------------------- VizieR

/** VizieR at CDS, and its mirrors in South Africa (IDIA) and at Harvard (CfA), in the order Mira MX tries them. */
export const VIZIER_SERVERS = [
  { url: 'https://vizier.cds.unistra.fr/viz-bin/asu-tsv', label: 'VizieR at CDS' },
  { url: 'https://vizier.idia.ac.za/viz-bin/asu-tsv', label: 'the VizieR mirror at IDIA (South Africa)' },
  { url: 'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv', label: 'the VizieR mirror at Harvard' },
];

/** How long each VizieR server may take, and how long CDS has before the mirrors are asked as well (as in Mira MX). */
export const VIZIER_TIMEOUT_MS = 45000;
export const VIZIER_MIRRORS_AFTER_MS = 15000;

/**
 * Why a VizieR answer can't be used although it came with HTTP 200, or '':
 * a web page instead of the table (CDS's "Page unavailable", say), or VizieR
 * saying its database can't be reached. Either is worth asking a mirror.
 */
export function vizierTsvProblem(text) {
  const t = String(text ?? '');
  if (/^\s*<(!doctype|html|\?xml)/i.test(t)) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(t)?.[1]?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return `VizieR sent a web page instead of the table${title ? ` (${title})` : ''}`;
  }
  if (/not currently reachable|No server is available|Postgres connect error|Couldn't connect/i.test(t)) return 'its database is not reachable';
  return '';
}

/**
 * The catalogs asked for a star's facts: each with the columns read (the first name found is used).
 * Spectral types come from Skiff's compilation of published MK types (B/mk).
 */
export const STAR_CATALOGS = [
  { key: 'mk', source: 'B/mk/mktypes', label: 'Skiff (2014) spectral types', cols: { sptype: ['SpType', 'MK', 'Sp'], ref: ['Bibcode', 'Ref'], name: ['Name', 'SimbadName', 'Ident'] } },
  { key: 'tycho', source: 'I/259/tyc2', label: 'Tycho-2', cols: { bt: ['BTmag'], vt: ['VTmag'], name: ['TYC'] } },
  { key: 'apass', source: 'II/336/apass9', label: 'APASS DR9', cols: { v: ['Vmag'], b: ['Bmag'] } },
  { key: 'gaia', source: 'I/355/gaiadr3', label: 'Gaia DR3', cols: { g: ['Gmag'], bp: ['BPmag'], rp: ['RPmag'], plx: ['Plx'], teff: ['Teff', 'TeffGspphot', 'Teff-gspphot'], name: ['Source', 'DR3Name'] } },
  { key: 'twomass', source: 'II/246/out', label: '2MASS', cols: { j: ['Jmag'], h: ['Hmag'], k: ['Kmag'], name: ['2MASS'] } },
];

/** The VizieR query for the nearest rows of a catalog within radiusArcsec of a position. */
export function vizierUrl(server, source, ra, dec, radiusArcsec, max = 3) {
  const p = new URLSearchParams({
    '-source': source, '-c': `${ra.toFixed(6)} ${dec >= 0 ? '+' : ''}${dec.toFixed(6)}`, '-c.rs': String(radiusArcsec),
    '-out.all': '', '-out.add': '_r', '-sort': '_r', '-out.max': String(max),
  });
  return `${server}?${p}`;
}

/**
 * Read VizieR's tab-separated answer: the comment lines (#) and blank lines, then the column names, their
 * units, a line of dashes, and the rows. Only the first table is read.
 * @returns {{columns: string[], units: string[], rows: string[][], error: string}}
 */
export function parseVizierTsv(text) {
  const lines = String(text).split(/\r?\n/);
  const errors = lines.filter((l) => /^#\+*\s*\*{3}|^#\s*(Error|INFO\s+QUERY_STATUS\s*=\s*"ERROR")/i.test(l)).map((l) => l.replace(/^#+\s*\**\s*/, '').trim());
  let i = 0;
  while (i < lines.length && (lines[i].startsWith('#') || !lines[i].trim())) i++;
  if (i >= lines.length || !lines[i].includes('\t') && i + 2 >= lines.length) return { columns: [], units: [], rows: [], error: errors.join(' ') };
  const columns = lines[i].split('\t').map((s) => s.trim());
  const units = (lines[i + 1] ?? '').split('\t').map((s) => s.trim());
  let j = i + 2;
  if (/^[-\s\t]+$/.test(lines[j] ?? '')) j++;
  const rows = [];
  for (; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim() || l.startsWith('#')) break;
    rows.push(l.split('\t').map((s) => s.trim()));
  }
  return { columns, units, rows, error: errors.join(' ') };
}

/** The nearest row of a catalog's answer as {sep (arcsec), values by key}, or null. */
export function nearestRow(table, cat) {
  if (!table.rows.length) return null;
  const at = (names) => { for (const n of names) { const k = table.columns.findIndex((c) => c.toLowerCase() === n.toLowerCase()); if (k >= 0) return k; } return -1; };
  const ri = at(['_r']);
  const unit = ri >= 0 ? (table.units[ri] || 'arcmin') : '';
  const toArcsec = /deg/.test(unit) ? 3600 : /arcsec|"/.test(unit) ? 1 : 60;
  let best = null;
  for (const row of table.rows) {
    const sep = ri >= 0 ? Number(row[ri]) * toArcsec : NaN;
    if (best && !(sep < best.sep)) continue;
    const values = {};
    for (const [key, names] of Object.entries(cat.cols)) {
      const k = at(names);
      const raw = k >= 0 ? row[k] ?? '' : '';
      values[key] = key === 'sptype' || key === 'ref' || key === 'name' ? raw : raw === '' ? NaN : Number(raw);
    }
    best = { sep, values };
  }
  return best;
}

/** Johnson V and B − V from Tycho-2's BT and VT (ESA 1997, the Hipparcos and Tycho catalogues, 1.3). */
export function tychoToJohnson(bt, vt) {
  if (!Number.isFinite(bt) || !Number.isFinite(vt)) return { v: Number.isFinite(vt) ? vt : NaN, bv: NaN };
  const d = bt - vt;
  return { v: vt - 0.090 * d, bv: 0.850 * d };
}

/**
 * What the spectral type says about a star as a standard: hot stars with few lines (B and early A dwarfs)
 * are the usual telluric standards; solar types are used for solar analogs.
 */
export function standardUse(sptype) {
  const m = /^\s*(sd|d|g)?\s*([OBAFGKM])\s*(\d+(?:\.\d+)?)?\s*(I{1,3}|IV|V)?/i.exec(String(sptype ?? ''));
  if (!m) return '';
  const cls = m[2].toUpperCase(), sub = m[3] === undefined ? NaN : Number(m[3]), lum = (m[4] ?? '').toUpperCase();
  const dwarf = !lum || lum === 'V' || lum === 'IV';
  if (dwarf && (cls === 'B' || (cls === 'A' && (!Number.isFinite(sub) || sub <= 2)))) return 'a hot dwarf with few lines: a good telluric standard';
  if (cls === 'G' && Number.isFinite(sub) && sub >= 1 && sub <= 3 && dwarf) return 'close to the Sun’s type: usable as a solar analog';
  if (cls === 'O') return 'an O star: few lines, but often with emission or interstellar bands';
  return '';
}

/**
 * The star's facts from each catalog's nearest row ({key: {sep, values}|null}): the lines of the summary,
 * and the rows of the table [catalog label, what it gives, separation].
 */
export function starSummary(found, format = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—')) {
  const f = format;
  const rows = [];
  const out = { sptype: '', v: NaN, bv: NaN, use: '', rows };
  const mk = found.mk, ty = found.tycho, ap = found.apass, ga = found.gaia, tm = found.twomass;
  if (mk) {
    out.sptype = mk.values.sptype;
    rows.push(['Skiff (2014) spectral types', `Type ${mk.values.sptype || '—'}${mk.values.ref ? ` (${mk.values.ref})` : ''}`, mk.sep]);
  }
  if (ap && Number.isFinite(ap.values.v)) {
    out.v = ap.values.v; out.bv = ap.values.b - ap.values.v;
    rows.push(['APASS DR9', `V ${f(ap.values.v)} · B ${f(ap.values.b)} · B−V ${f(out.bv)}`, ap.sep]);
  }
  if (ty) {
    const j = tychoToJohnson(ty.values.bt, ty.values.vt);
    // Tycho-2 is better for bright stars, which saturate in APASS (brighter than about V 10)
    if (Number.isFinite(j.v) && (!Number.isFinite(out.v) || j.v < 10)) { out.v = j.v; out.bv = j.bv; }
    rows.push(['Tycho-2', `BT ${f(ty.values.bt)} · VT ${f(ty.values.vt)} → V ${f(j.v)} · B−V ${f(j.bv)}`, ty.sep]);
  }
  if (ga) {
    const v = ga.values;
    const dist = v.plx > 0 ? ` · distance ${Math.round(1000 / v.plx)} pc` : '';
    rows.push(['Gaia DR3', `G ${f(v.g)} · BP−RP ${f(v.bp - v.rp)} · parallax ${f(v.plx)} mas${dist}${Number.isFinite(v.teff) ? ` · Teff ${Math.round(v.teff)} K` : ''}`, ga.sep]);
  }
  if (tm) rows.push(['2MASS', `J ${f(tm.values.j)} · H ${f(tm.values.h)} · Ks ${f(tm.values.k)}`, tm.sep]);
  out.use = standardUse(out.sptype);
  return out;
}

/** Tab-separated text of the star's facts, for a spreadsheet or a log. */
export function starText(label, s) {
  return [`# ${label}`, 'catalog\tvalues\tsep_arcsec', ...s.rows.map(([c, v, sep]) => `${c}\t${v}\t${Number.isFinite(sep) ? sep.toFixed(2) : ''}`)].join('\n');
}
