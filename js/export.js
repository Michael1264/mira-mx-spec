/**
 * Saving spectra: CSV text and FITS files. No DOM dependencies (tested);
 * the app turns the results into downloads.
 *
 * FITS: a spectrum with an even wavelength step is saved as a 1-D image with a
 * linear wavelength scale (CRVAL1 / CDELT1 / CRPIX1), with the errors in an
 * ERROR image extension; any other spectrum as a binary table with
 * WAVELENGTH, FLUX and ERROR columns. Both forms open again in Mira MX Spec
 * and in IRAF, IDL, Python (astropy, specutils) and similar tools.
 */

import { imageHDU, binTableHDU, writeFITSFile } from './fits-hdu-writer.js';

/** Header keywords carried over from the original file when saving. */
export const KEEP_KEYWORDS = [
  'OBJECT', 'TELESCOP', 'INSTRUME', 'OBSERVER', 'DATE-OBS', 'MJD-OBS', 'EXPTIME', 'RA', 'DEC', 'EQUINOX',
  'AIRMASS', 'FILTER', 'GRATING', 'SLIT', 'REDSHIFT',
];

/** Unit text as FITS files write it ('Å' → 'Angstrom'). */
export function fitsUnit(unit) {
  return { 'Å': 'Angstrom', 'µm': 'um', pixel: 'pixel' }[unit] ?? unit ?? '';
}

/**
 * True when the steps between wavelengths are all the same (to `tol` of a step).
 * @param {ArrayLike<number>} wave
 */
export function isEvenlySpaced(wave, tol = 1e-6) {
  const n = wave.length;
  if (n < 3) return n === 2;
  const step = (wave[n - 1] - wave[0]) / (n - 1);
  if (!(Math.abs(step) > 0)) return false;
  for (let i = 0; i < n; i++) if (Math.abs(wave[i] - (wave[0] + step * i)) > tol * Math.abs(step) * Math.max(1, Math.abs(i))) return false;
  return true;
}

/**
 * CSV with a commented header (lines starting with #) and the column names,
 * then wavelength, flux (and error). heading: false leaves out the header and
 * the column names, for the numbers only.
 * @param {import('./spectrum.js').Spectrum} s
 * @param {{note?: string, heading?: boolean}} [opts]
 */
export function spectrumToCSV(s, { note = '', heading = true } = {}) {
  const wu = s.waveUnit === 'pixel' ? 'pixel' : s.waveUnit;
  const lines = !heading ? [] : [
    `# ${s.name}`,
    ...(note ? [`# ${note}`] : []),
    `# ${s.waveLabel} (${wu}), flux${s.fluxUnit ? ` (${s.fluxUnit})` : ''}${s.error ? ', error' : ''}`,
    s.error ? 'wavelength,flux,error' : 'wavelength,flux',
  ];
  const num = (v) => (Number.isFinite(v) ? String(v) : '');
  for (let i = 0; i < s.wave.length; i++) {
    lines.push(s.error ? `${num(s.wave[i])},${num(s.flux[i])},${num(s.error[i])}` : `${num(s.wave[i])},${num(s.flux[i])}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * A FITS file holding one spectrum.
 * @param {import('./spectrum.js').Spectrum} s
 * @param {{history?: string[], table?: boolean}} [opts]  HISTORY lines to add (e.g. the smoothing used); table: as a binary table even when the wavelengths are evenly spaced
 * @returns {ArrayBuffer}
 */
export function spectrumToFITS(s, { history = [], table = false } = {}) {
  const kept = [];
  for (const k of KEEP_KEYWORDS) {
    const v = s.header?.get?.(k);
    if (v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '')) kept.push([k, v, s.header.getComment(k)]);
  }
  if (!kept.some(([k]) => k === 'OBJECT') && s.name) kept.unshift(['OBJECT', s.name, 'object name']);
  // A HISTORY card holds 72 characters: longer notes go on several cards, broken at spaces
  const wrap = (t) => {
    const out = [];
    let rest = t;
    while (rest.length > 72) {
      let cut = rest.lastIndexOf(' ', 72);
      if (cut < 20) cut = 72;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
    }
    return [...out, rest];
  };
  const hist = [`Saved by Mira MX Spec from ${s.name}`, ...history].flatMap(wrap).map((h) => ['HISTORY', undefined, h]);
  const flux = Float32Array.from(s.flux);

  // table: always as a binary table (for programs that take tables, such as TOPCAT)
  if (!table && s.waveUnit !== 'pixel' && isEvenlySpaced(s.wave)) {
    const n = s.wave.length;
    const step = (s.wave[n - 1] - s.wave[0]) / (n - 1);
    const wcs = [
      ['CTYPE1', s.waveLabel === 'Frequency' ? 'FREQ' : s.waveLabel === 'Air wavelength' ? 'AWAV' : 'WAVE', ''],
      ['CUNIT1', fitsUnit(s.waveUnit), ''],
      ['CRVAL1', s.wave[0], 'coordinate at reference pixel'],
      ['CRPIX1', 1, 'reference pixel'],
      ['CDELT1', step, 'coordinate increment per pixel'],
    ];
    const hdus = [imageHDU({ data: flux, axes: [n], bitpix: -32, cards: [...kept, ...wcs, ...(s.fluxUnit ? [['BUNIT', fitsUnit(s.fluxUnit), 'flux units']] : []), ...hist] })];
    if (s.error) hdus.push(imageHDU({ data: Float32Array.from(s.error), axes: [n], bitpix: -32, primary: false, extname: 'ERROR', cards: [...wcs, ...(s.fluxUnit ? [['BUNIT', fitsUnit(s.fluxUnit), '']] : [])] }));
    return writeFITSFile(hdus);
  }

  const columns = [
    { name: 'WAVELENGTH', unit: fitsUnit(s.waveUnit), data: s.wave },
    { name: 'FLUX', format: 'E', unit: fitsUnit(s.fluxUnit), data: flux },
  ];
  if (s.error) columns.push({ name: 'ERROR', format: 'E', unit: fitsUnit(s.fluxUnit), data: Float32Array.from(s.error) });
  return writeFITSFile([
    imageHDU({ data: null, cards: [...kept, ...hist] }),
    binTableHDU({ extname: 'SPECTRUM', columns }),
  ]);
}

/** A file name from a spectrum name: letters, digits, dots, dashes and underscores only. */
export function safeFileName(name, ext) {
  const base = String(name).replace(/\[.*?\]/g, '').trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'spectrum';
  return `${base.slice(0, 60)}.${ext}`;
}

/**
 * File names for Save all to…: each spectrum's name without its file's extension
 * (and any [HDU] part), the text added, then the extension; a number goes on
 * where two would be the same.
 */
export function saveAllNames(names, suffix, ext) {
  const add = String(suffix ?? '').replace(/[^A-Za-z0-9._-]+/g, '_');
  const used = new Set();
  return names.map((n) => {
    let base = safeFileName(String(n).replace(/\[.*?\]/g, '').trim().replace(/(\.(fits?|fts|fz|csv|txt|dat|tiff?|png|xisf))?(\.(gz|bz2))?$/i, ''), ext).slice(0, -(ext.length + 1));
    base += add;
    let name = `${base}.${ext}`;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}_${i}.${ext}`;
    used.add(name.toLowerCase());
    return name;
  });
}
