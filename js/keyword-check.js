/**
 * Check a FITS header: where each keyword comes from (the FITS standard, a
 * widely used convention, or a particular program), and whether each card
 * follows the FITS rules. Used by the Header window's Check keywords button.
 * No DOM dependencies.
 *
 * The FITS rules checked are from the FITS Standard 4.0 (2018): keyword
 * characters, the value indicator, fixed-format values of the mandatory
 * keywords, quoting of strings, the order of the first keywords, duplicate
 * and deprecated keywords, date formats, and the file's length.
 */

/** Where keywords come from: a short label for the tag, and a name. */
export const SOURCES = {
  fits: { label: 'FITS', name: 'FITS standard' },
  wcs: { label: 'WCS', name: 'FITS standard: world coordinates (WCS)' },
  time: { label: 'FITS', name: 'FITS standard: time keywords' },
  tile: { label: 'FITS', name: 'FITS standard: tiled image compression' },
  reg: { label: 'Conv', name: 'Registered FITS convention' },
  common: { label: 'Common', name: 'Widely used convention (not in the FITS standard)' },
  sip: { label: 'SIP', name: 'SIP distortion convention' },
  iraf: { label: 'IRAF', name: 'IRAF' },
  sbig: { label: 'SBIG', name: 'SBFITSEXT (SBIG’s FITS extension for amateur CCD cameras)' },
  maxim: { label: 'MaxIm', name: 'MaxIm DL' },
  bolt: { label: 'Boltwood', name: 'Boltwood cloud sensor (written by MaxIm DL / ACP)' },
  pinpoint: { label: 'PinPoint', name: 'PinPoint plate solver' },
  mira: { label: 'Mira', name: 'Mira for Windows (Mirametrics)' },
  miraFV: { label: 'Mira MX', name: 'Mira MX' },
  unknown: { label: '?', name: 'Not recognized' },
};

// Exact keywords: [source, description]
const K = {};
const add = (source, list) => { for (const [k, d] of list) K[k] = [source, d]; };
add('fits', [
  ['SIMPLE', 'conforms to the FITS standard'], ['BITPIX', 'bits per data value'], ['NAXIS', 'number of axes'],
  ['EXTEND', 'extensions may follow'], ['XTENSION', 'extension type'], ['PCOUNT', 'parameter count'], ['GCOUNT', 'group count'],
  ['GROUPS', 'random groups'], ['TFIELDS', 'number of table columns'], ['THEAP', 'heap offset'],
  ['EXTNAME', 'extension name'], ['EXTVER', 'extension version'], ['EXTLEVEL', 'extension level'],
  ['BSCALE', 'data scale factor'], ['BZERO', 'data offset'], ['BUNIT', 'data units'], ['BLANK', 'value of undefined integer pixels'],
  ['DATAMAX', 'largest data value'], ['DATAMIN', 'smallest data value'],
  ['DATE', 'date the file was written'], ['ORIGIN', 'organization that wrote the file'], ['DATE-OBS', 'date of the observation'],
  ['TELESCOP', 'telescope'], ['INSTRUME', 'instrument'], ['OBSERVER', 'observer'], ['OBJECT', 'object observed'],
  ['EQUINOX', 'equinox of the celestial coordinates'], ['AUTHOR', 'author'], ['REFERENC', 'bibliographic reference'],
  ['COMMENT', 'comment'], ['HISTORY', 'history'], ['', 'commentary card (blank keyword)'], ['END', 'end of the header'],
  ['EPOCH', 'equinox (deprecated; use EQUINOX)'], ['BLOCKED', 'tape blocking (deprecated)'],
]);
add('wcs', [
  ['WCSAXES', 'number of WCS axes'], ['WCSNAME', 'name of the coordinate system'], ['RADESYS', 'celestial reference frame'],
  ['RADECSYS', 'celestial reference frame (deprecated; use RADESYS)'], ['LONPOLE', 'native longitude of the celestial pole'],
  ['LATPOLE', 'native latitude of the celestial pole'], ['SPECSYS', 'spectral reference frame'], ['RESTFRQ', 'rest frequency'],
  ['RESTWAV', 'rest wavelength'], ['VELOSYS', 'velocity of the reference frame'], ['DATEREF', 'reference date'],
]);
add('time', [
  ['DATE-BEG', 'start time'], ['DATE-AVG', 'mean time'], ['DATE-END', 'end time'], ['MJD-OBS', 'MJD of the observation'],
  ['MJD-BEG', 'MJD at the start'], ['MJD-AVG', 'mean MJD'], ['MJD-END', 'MJD at the end'], ['MJDREF', 'reference MJD'],
  ['JDREF', 'reference JD'], ['TIMESYS', 'time scale'], ['TIMEUNIT', 'time unit'], ['TREFPOS', 'time reference position'],
  ['TREFDIR', 'time reference direction'], ['PLEPHEM', 'solar system ephemeris'], ['TIMEOFFS', 'time offset'],
  ['TSTART', 'start time'], ['TSTOP', 'stop time'], ['TELAPSE', 'elapsed time'], ['XPOSURE', 'effective exposure time'],
  ['TIMSYER', 'systematic time error'], ['TIMRDER', 'random time error'], ['TIMEDEL', 'time resolution'], ['TIMEPIXR', 'pixel time reference'],
  ['OBSGEO-X', 'observatory X'], ['OBSGEO-Y', 'observatory Y'], ['OBSGEO-Z', 'observatory Z'], ['OBSGEO-B', 'observatory latitude'],
  ['OBSGEO-L', 'observatory longitude'], ['OBSGEO-H', 'observatory height'], ['OBSORBIT', 'orbit ephemeris file'],
]);
add('tile', [
  ['ZIMAGE', 'compressed image'], ['ZBITPIX', 'original BITPIX'], ['ZNAXIS', 'original NAXIS'], ['ZCMPTYPE', 'compression method'],
  ['ZQUANTIZ', 'quantization method'], ['ZDITHER0', 'dither seed'], ['ZSIMPLE', 'original SIMPLE'], ['ZTENSION', 'original XTENSION'],
  ['ZEXTEND', 'original EXTEND'], ['ZPCOUNT', 'original PCOUNT'], ['ZGCOUNT', 'original GCOUNT'], ['ZHECKSUM', 'original CHECKSUM'],
  ['ZDATASUM', 'original DATASUM'], ['ZBLANK', 'undefined value'], ['ZSCALE', 'scale'], ['ZZERO', 'offset'],
]);
add('reg', [
  ['CONTINUE', 'continuation of a long string'], ['INHERIT', 'inherit the primary header'], ['CHECKSUM', 'header and data checksum'],
  ['DATASUM', 'data checksum'], ['HIERARCH', 'ESO hierarchical keyword'],
]);
add('common', [
  ['EXPTIME', 'exposure time'], ['FILTER', 'filter'], ['AIRMASS', 'airmass'], ['GAIN', 'gain'], ['RDNOISE', 'read noise'],
  ['READNOIS', 'read noise'], ['RA', 'right ascension'], ['DEC', 'declination'], ['RA_OBJ', 'right ascension of the object'],
  ['DEC_OBJ', 'declination of the object'], ['RA_TARG', 'target right ascension'], ['DEC_TARG', 'target declination'],
  ['OBSERVAT', 'observatory'], ['TIME-OBS', 'time of the observation'], ['UT', 'universal time'], ['UTC', 'universal time'],
  ['ST', 'sidereal time'], ['LST', 'local sidereal time'], ['HA', 'hour angle'], ['AZIMUTH', 'azimuth'], ['ALTITUDE', 'altitude'],
  ['ZD', 'zenith distance'], ['IMAGETYP', 'image type'], ['OBSTYPE', 'observation type'], ['CREATOR', 'program that wrote the file'],
  ['PROGRAM', 'program'], ['FILENAME', 'file name'], ['SATURATE', 'saturation level'], ['SECPIX', 'pixel scale (arcsec/pixel)'],
  ['SECPIX1', 'pixel scale, axis 1'], ['SECPIX2', 'pixel scale, axis 2'], ['PIXSCALE', 'pixel scale'], ['PIXSCAL1', 'pixel scale, axis 1'],
  ['PIXSCAL2', 'pixel scale, axis 2'], ['PLTSCALE', 'plate scale'], ['MJD', 'modified Julian date'], ['JD', 'Julian date'],
  ['LATITUDE', 'site latitude'], ['LONGITUD', 'site longitude'], ['LAT-OBS', 'site latitude'], ['LONG-OBS', 'site longitude'],
  ['ALT-OBS', 'site altitude'], ['DETECTOR', 'detector'], ['CCDSUM', 'binning'], ['NCOMBINE', 'number of images combined'],
  ['SEEING', 'seeing'], ['MAGZPT', 'photometric zero point'], ['MAGZERO', 'photometric zero point'], ['ZEROPNT', 'photometric zero point'],
  ['PHOTZP', 'photometric zero point'], ['MAGZP', 'photometric zero point'], ['EXPOSURE', 'exposure time'], ['TELRA', 'telescope RA'],
  ['TELDEC', 'telescope Dec'], ['EGAIN', 'gain (e⁻/ADU)'], ['CCDTEMP', 'detector temperature'], ['TEMPERAT', 'temperature'],
  ['PRESSURE', 'air pressure'], ['HUMIDITY', 'humidity'], ['FOCUS', 'focus'], ['OBSID', 'observation ID'], ['PROPOSAL', 'proposal'],
  ['PROPID', 'proposal ID'], ['DARKTIME', 'dark time'],
  ['RA_PNT', 'pointing RA (degrees; HEASARC convention)'], ['DEC_PNT', 'pointing Dec (degrees; HEASARC convention)'], ['PA_PNT', 'pointing position angle'],
  ['RA_NOM', 'nominal RA'], ['DEC_NOM', 'nominal Dec'], ['TIMESYS', 'time scale'], ['DATE-STA', 'start date'], ['DATE_OBS', 'date of observation (non-standard spelling)'],
]);
add('sip', [['A_ORDER', 'SIP polynomial order (x)'], ['B_ORDER', 'SIP polynomial order (y)'], ['AP_ORDER', 'inverse SIP order (x)'],
  ['BP_ORDER', 'inverse SIP order (y)'], ['A_DMAX', 'SIP maximum correction (x)'], ['B_DMAX', 'SIP maximum correction (y)']]);
add('iraf', [['IRAF-TLM', 'IRAF last-modified time'], ['WCSDIM', 'IRAF WCS dimension'], ['IRAFNAME', 'IRAF image name']]);
add('sbig', [
  ['CCD-TEMP', 'CCD temperature (°C)'], ['SET-TEMP', 'CCD temperature set point (°C)'], ['XPIXSZ', 'pixel width (µm, binned)'],
  ['YPIXSZ', 'pixel height (µm, binned)'], ['XBINNING', 'binning in x'], ['YBINNING', 'binning in y'], ['XORGSUBF', 'subframe x origin'],
  ['YORGSUBF', 'subframe y origin'], ['FOCALLEN', 'focal length (mm)'], ['APTDIA', 'aperture diameter (mm)'], ['APTAREA', 'aperture area (mm²)'],
  ['CBLACK', 'display black level'], ['CWHITE', 'display white level'], ['PEDESTAL', 'pedestal added to the data'],
  ['SBSTDVER', 'SBFITSEXT version'], ['SWACQUIR', 'acquisition software'], ['SWCREATE', 'software that created the file'],
  ['TRAKTIME', 'tracking exposure'], ['SNAPSHOT', 'number of images combined'], ['OBJCTRA', 'nominal RA of the image center'],
  ['OBJCTDEC', 'nominal Dec of the image center'], ['CENTAZ', 'azimuth of the center'], ['CENTALT', 'altitude of the center'],
  ['SITELAT', 'site latitude'], ['SITELONG', 'site longitude'], ['RESMODE', 'resolution mode'],
]);
add('maxim', [
  ['SWMODIFY', 'software that modified the file'], ['CALSTAT', 'calibration done (B, D, F)'], ['CSTRETCH', 'display stretch'],
  ['SWOWNER', 'licensed owner of the software'], ['SWSERIAL', 'software serial number'], ['READOUTM', 'readout mode'],
  ['FOCUSPOS', 'focuser position'], ['FOCUSSSZ', 'focuser step size'], ['FOCUSTEM', 'focuser temperature'], ['OBJCTALT', 'object altitude'],
  ['OBJCTAZ', 'object azimuth'], ['OBJCTHA', 'object hour angle'], ['PIERSIDE', 'side of the pier'], ['JD-HELIO', 'heliocentric Julian date'],
  ['FLIPSTAT', 'flip status'], ['ROWORDER', 'row order'], ['NOTES', 'notes'], ['INPUTFMT', 'input format'], ['ISOSPEED', 'camera ISO speed'],
  ['CSTRETCH', 'display stretch'], ['TILEXY', 'tile position'], ['DATAMAX', 'saturation level'],
]);
add('pinpoint', [['PLTSOLVD', 'plate solved'], ['CLRBAND', 'catalog color band'], ['ZMAG', 'photometric zero point']]);
add('mira', [
  ['MIRATYPE', 'pixel type in Mira'], ['DATEMIRA', 'date read into Mira'], ['TIMEMIRA', 'time read into Mira'], ['MIRAPROC', 'Mira processing flags'],
  ['DATEFITS', 'date saved to FITS'], ['TIMEFITS', 'time saved to FITS'], ['X-OFFSET', 'crop offset in x'], ['Y-OFFSET', 'crop offset in y'],
  ['ZERO-PT', 'photometric zero point'], ['ZEROPERR', 'zero point error'], ['PHOTNSTD', 'number of photometric standards'],
  ['MIRAVERS', 'Mira version that saved the file'], ['MIRAFITS', 'date and time saved by Mira'], ['MIRA-VER', 'Mira version'],
  ['FILE-VER', 'Mira file version'], ['BYTESWAP', 'byte order of the original file'],
]);
add('miraFV', [
  ['STACKCMB', 'how the images were combined'], ['STACKALN', 'alignment'], ['STACKINT', 'resampling'], ['STACKCRP', 'cropped to the overlap'],
  ['TOTEXP', 'total exposure of the images combined'], ['MOSCOMB', 'mosaic overlap combination'], ['MOSSAMP', 'mosaic resampling'],
  ['MOSBKG', 'mosaic backgrounds matched'],
]);
// The FITS standard's own keywords win over a program that also writes them
for (const k of ['DATAMAX']) K[k] = ['fits', 'largest data value'];
for (const k of ['TIMESYS']) K[k] = ['time', 'time scale'];

// Indexed keywords: [pattern, source, description]
const PATTERNS = [
  [/^NAXIS\d{1,3}$/, 'fits', 'length of an axis'],
  [/^T(FORM|TYPE|UNIT|SCAL|ZERO|NULL|DISP|BCOL|DIM|DMIN|DMAX|LMIN|LMAX)\d{1,3}$/, 'fits', 'table column description'],
  [/^P(TYPE|SCAL|ZERO)\d{1,3}$/, 'fits', 'random-groups parameter'],
  [/^(CTYPE|CUNIT|CRVAL|CRPIX|CDELT|CROTA|CRDER|CSYER|CNAME)\d[A-Z]?$/, 'wcs', 'world coordinate system'],
  [/^(PC|CD)\d_\d[A-Z]?$/, 'wcs', 'world coordinate system matrix'],
  [/^(PV|PS)\d_\d{1,2}[A-Z]?$/, 'wcs', 'projection parameter'],
  [/^(WCSNAME|LONPOLE|LATPOLE|RADESYS|EQUINOX|WCSAXES|RESTFRQ|RESTWAV|SPECSYS|SSYSOBS|VELOSYS|ZSOURCE|SSYSSRC|VELANGL|MJDREF|DATEREF)[A-Z]$/, 'wcs', 'alternate world coordinate system'],
  [/^Z(NAXIS|TILE|NAME|VAL)\d{1,3}$/, 'tile', 'tiled image compression'],
  [/^(A|B|AP|BP)_\d_\d$/, 'sip', 'SIP distortion coefficient'],
  [/^WAT\d_\d{3}$/, 'iraf', 'IRAF world coordinate attributes'],
  [/^(LTV\d|LTM\d_\d)$/, 'iraf', 'IRAF physical-to-image transform'],
  [/^TR[12]_\d{1,2}$/, 'pinpoint', 'PinPoint distortion coefficient'],
  [/^PALETTE\d$/, 'mira', 'Mira display palette'],
  [/^BOLT[A-Z]+$/, 'bolt', 'Boltwood cloud sensor reading'],
  [/^AOC[A-Z]+$/, 'bolt', 'weather station reading (ACP Observatory Control)'],
];

/** Where a keyword comes from. */
export function keywordSource(keyword) {
  if (Object.hasOwn(K, keyword)) { const [s, d] = K[keyword]; return { source: s, description: d }; }
  for (const [re, s, d] of PATTERNS) if (re.test(keyword)) return { source: s, description: d };
  return { source: 'unknown', description: '' };
}

/** Keywords whose values must be in fixed format (FITS 4.0, §4.2). */
const FIXED = /^(SIMPLE|BITPIX|NAXIS\d{0,3}|EXTEND|XTENSION|PCOUNT|GCOUNT|GROUPS|TFIELDS)$/;
const COMMENTARY = new Set(['COMMENT', 'HISTORY', '']);
const DEPRECATED = { EPOCH: 'EPOCH is deprecated; use EQUINOX.', RADECSYS: 'RADECSYS is deprecated; use RADESYS.', BLOCKED: 'BLOCKED is deprecated.' };

/**
 * Check one card's format.
 * @param {string} raw  The 80-character card (CONTINUE cards follow after "\n")
 * @returns {{level: 'error'|'warn'|'note', text: string}[]}
 */
export function checkCardFormat(raw) {
  const out = [];
  const first = raw.split('\n')[0];
  const kwField = first.slice(0, 8);
  const kw = kwField.trim();
  if (/[^\x20-\x7e]/.test(raw)) out.push({ level: 'error', text: 'Contains characters other than printable ASCII.' });
  if (kw === 'HIERARCH') return out;
  if (/[a-z]/.test(kwField)) out.push({ level: 'error', text: 'The keyword has lowercase letters; FITS keywords are uppercase.' });
  if (/[^A-Za-z0-9_\- ]/.test(kwField)) out.push({ level: 'error', text: 'The keyword has characters FITS does not allow (only A–Z, 0–9, - and _).' });
  if (kw && /^ /.test(kwField)) out.push({ level: 'error', text: 'The keyword does not start in column 1.' });
  if (kw && / \S/.test(kwField.replace(/\s+$/, ''))) out.push({ level: 'error', text: 'The keyword has a space inside it.' });
  const hasValue = first.slice(8, 10) === '= ';
  if (COMMENTARY.has(kw) || kw === 'END') return out;
  if (!hasValue) {
    if (first.slice(8, 9) === '=') out.push({ level: 'error', text: 'The value indicator must be "= " (an equals sign then a space) in columns 9–10.' });
    else out.push({ level: 'warn', text: 'No value indicator ("= " in columns 9–10), so FITS treats this card as a comment.' });
    return out;
  }
  const v = first.slice(10);
  const s = v.trimStart();
  if (s.startsWith("'")) {
    // A string: closing quote (doubled quotes are literal)
    let i = 1, closed = false;
    while (i < s.length) { if (s[i] === "'") { if (s[i + 1] === "'") { i += 2; continue; } closed = true; break; } i++; }
    if (!closed) out.push({ level: 'error', text: 'The string value has no closing quote.' });
    else {
      const rest = s.slice(i + 1).trim();
      if (rest && !rest.startsWith('/')) out.push({ level: 'error', text: 'Text after the string is not a comment (a comment starts with "/").' });
    }
    if (FIXED.test(kw) && !v.startsWith("'")) out.push({ level: 'error', text: `${kw} must be in fixed format: the string starts in column 11.` });
  } else {
    const valueText = s.split('/')[0].trim();
    if (!valueText) out.push({ level: 'note', text: 'The value is empty (undefined).' });
    else if (!/^(T|F|[+-]?(\d+\.?\d*|\.\d+)([EDed][+-]?\d+)?|\(.+\))$/.test(valueText)) out.push({ level: 'error', text: `"${valueText}" is not a valid FITS value (a string must be in quotes).` });
    if (FIXED.test(kw)) {
      const field = first.slice(10, 30);
      if (!/^ *\S+$/.test(field) || first[29] === ' ') out.push({ level: 'error', text: `${kw} must be in fixed format: the value right-justified to column 30.` });
    }
  }
  return out;
}

/** True for a date in a FITS-approved form. */
function validDate(v) {
  return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(v.trim());
}

/**
 * Check a whole header.
 * @param {{keyword: string, value: any, raw: string}[]} cards  The header's cards (without END)
 * @param {{primary?: boolean, fileBytes?: number}} [opts]
 * @returns {{cards: {raw: string, keyword: string, source: string, description: string, issues: {level: string, text: string}[]}[],
 *   counts: Record<string, number>, headerIssues: {level: string, text: string}[], issueCount: number}}
 */
export function checkHeader(cards, { primary = true, fileBytes = null } = {}) {
  const seen = new Map();
  const out = cards.map((c, i) => {
    const { source, description } = keywordSource(c.keyword);
    const issues = checkCardFormat(c.raw);
    if (DEPRECATED[c.keyword]) issues.push({ level: 'warn', text: DEPRECATED[c.keyword] });
    if (c.keyword === '' && c.raw.slice(8).trim() && i > 0 && cards[i - 1].value !== undefined) {
      issues.push({ level: 'note', text: 'Blank keyword: this looks like the rest of the comment above, but FITS reads it as a separate commentary card.' });
    }
    if ((c.keyword === 'DATE-OBS' || c.keyword === 'DATE' || c.keyword.startsWith('DATE-')) && typeof c.value === 'string' && !validDate(c.value)) {
      issues.push({ level: 'warn', text: /^\d\d\/\d\d\/\d\d$/.test(c.value.trim()) ? 'The old dd/mm/yy date form is deprecated; use YYYY-MM-DD.' : 'Not in the FITS date form YYYY-MM-DD or YYYY-MM-DDThh:mm:ss.' });
    }
    if (/^CROTA\d[A-Z]$/.test(c.keyword)) {
      issues.push({ level: 'error', text: `CROTA has no alternate form (${c.keyword}): an alternate system's rotation goes in PCi_j${c.keyword.slice(-1)} or CDi_j${c.keyword.slice(-1)}.` });
    }
    if (/^(A|B|AP|BP)_(\d_\d|ORDER|DMAX)[A-Z]$/.test(c.keyword)) {
      issues.push({ level: 'warn', text: 'SIP distortion keywords have no alternate form; most programs ignore this card.' });
    }
    if (c.value !== undefined && !COMMENTARY.has(c.keyword)) {
      if (seen.has(c.keyword)) issues.push({ level: 'warn', text: `${c.keyword} also appears on card ${seen.get(c.keyword) + 1}; most programs read only the first.` });
      else seen.set(c.keyword, i);
    }
    return { raw: c.raw, keyword: c.keyword, source, description, issues };
  });

  // The first keywords must come in order
  const headerIssues = [];
  const kws = cards.map((c) => c.keyword);
  const first = primary ? 'SIMPLE' : 'XTENSION';
  if (kws[0] !== first) headerIssues.push({ level: 'error', text: `The header must start with ${first}.` });
  if (kws[1] !== 'BITPIX') headerIssues.push({ level: 'error', text: 'BITPIX must be the second keyword.' });
  if (kws[2] !== 'NAXIS') headerIssues.push({ level: 'error', text: 'NAXIS must be the third keyword.' });
  const naxis = Number(cards[2]?.value);
  for (let n = 1; n <= naxis; n++) if (kws[2 + n] !== `NAXIS${n}`) { headerIssues.push({ level: 'error', text: `NAXIS${n} must follow NAXIS${n > 1 ? n - 1 : ''} directly.` }); break; }
  if (Number.isFinite(fileBytes) && fileBytes % 2880 !== 0) {
    headerIssues.push({ level: 'error', text: `The file is ${fileBytes.toLocaleString('en-US')} bytes, not a multiple of 2880 as FITS requires: it may be cut short or damaged.` });
  }

  // Alternate coordinate systems (A–Z) must be complete enough to use
  const altKw = /^((CTYPE|CRVAL|CRPIX|CDELT|CUNIT|CNAME)\d|(CD|PC)\d_\d|P[VS]\d_\d+|WCSNAME|RADESYS|EQUINOX|LONPOLE|LATPOLE|WCSAXES)([A-Z])$/;
  const letters = new Set();
  for (const k of kws) { const m = k && altKw.exec(k); if (m) letters.add(m[4]); }
  const has = (k) => kws.includes(k);
  for (const a of [...letters].sort()) {
    const missing = ['CTYPE1', 'CTYPE2', 'CRVAL1', 'CRVAL2'].filter((k) => !has(k + a));
    if (missing.length) {
      headerIssues.push({ level: 'warn', text: `Alternate coordinate system ${a}${has(`WCSNAME${a}`) ? ` (“${String(cards.find((c) => c.keyword === `WCSNAME${a}`).value).trim()}”)` : ''} is missing ${missing.map((k) => k + a).join(', ')}, so it can't be used.` });
    }
  }

  const counts = {};
  for (const c of out) if (!COMMENTARY.has(c.keyword)) counts[c.source] = (counts[c.source] ?? 0) + 1; // keywords, not commentary
  const issueCount = headerIssues.length + out.reduce((t, c) => t + c.issues.filter((x) => x.level !== 'note').length, 0);
  return { cards: out, counts, headerIssues, issueCount };
}
