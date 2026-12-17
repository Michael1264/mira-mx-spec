/**
 * Spectra in FITS files: find them, read them, and work out their wavelength
 * scale. No DOM dependencies, so it runs in the browser and in Node (the unit
 * tests import it directly).
 *
 * What it recognizes (see findSpectra):
 *   - 1-D images: NAXIS = 1, or NAXIS1 × 1
 *   - Bands: NAXIS1 × 1 × N (IRAF "equispec" with BANDIDn: spectrum, sky, sigma …)
 *   - A few spectra stacked as rows of a short image (NAXIS2 ≤ 16, e.g. apertures, orders or a set of stars)
 *   - 2-D frames (long-slit spectra and arc lamps), NAXIS2 ≥ 16
 *   - Tables with wavelength / flux (/ error) columns, one value per row
 *   - Tables whose rows each hold a whole spectrum in array columns (HST x1d style)
 *
 * Wavelength scales from the header (see wavelengthAxis):
 *   - Linear: CRVALi, CDELTi (or CDi_i), CRPIXi; CTYPEi WAVE, AWAV, LINEAR, FREQ …
 *   - Log-linear: CTYPEi = 'WAVE-LOG' (FITS WCS Paper III), IRAF DC-FLAG = 1 (log10 λ),
 *     and SDSS COEFF0 / COEFF1 (log10 λ)
 *   - Otherwise pixel numbers (1-based, as in FITS)
 *
 * Not (yet) supported – candidates for further development:
 *   - IRAF multispec nonlinear solutions in WAT2_nnn (Chebyshev / Legendre / spline)
 *   - FITS WCS -TAB lookup tables
 */

import { imageShape, readImagePlane } from './fits-parser.js';
import { FITSTable, isTableHDU, vectorAxes } from './fits-table.js';
import { isCube, cubeSpectrum } from './ifu.js';

/**
 * @typedef {Object} Spectrum
 * @property {string} name            Label for lists and legends
 * @property {Float64Array} wave      X values (wavelength, frequency or pixel)
 * @property {Float64Array} flux
 * @property {Float64Array|null} error  1-σ uncertainties, if the file has them
 * @property {string} waveUnit        'Å', 'nm', 'µm', 'Hz', 'pixel' …
 * @property {string} waveLabel       'Wavelength', 'Frequency', 'Pixel' …
 * @property {string} fluxUnit        BUNIT / TUNITn, or ''
 * @property {string} scale           'linear', 'log', 'tabulated' or 'pixel'
 * @property {import('./fits-parser.js').FITSHeader} header
 * @property {SpectrumSource} source
 */

/**
 * Where in the file a spectrum (or 2-D frame) lives.
 * @typedef {Object} SpectrumSource
 * @property {string} id         Unique within the file, e.g. 'h0', 'h1:r2', 'h0:b1'
 * @property {number} hdu        HDU index
 * @property {'1d'|'band'|'row'|'table'|'table-row'|'2d'} kind
 * @property {string} label      Text for the Spectrum list
 * @property {number} length     Number of points (or pixels along the dispersion for 2-D)
 * @property {number} [index]    Band, image row or table row (0-based)
 * @property {Object} [columns]  For tables: {wave, flux, error, ivar} column indexes (or -1)
 */

// ---------------------------------------------------------------------------
// Units

const UNIT_ALIASES = [
  [/^(angstroms?|a|aa|å|0\.1nm|angstrom)$/i, 'Å'],
  [/^(nm|nanometers?|nanometres?)$/i, 'nm'],
  [/^(um|µm|μm|microns?|micrometers?|micrometres?)$/i, 'µm'],
  [/^(m|meters?|metres?)$/i, 'm'],
  [/^(hz)$/i, 'Hz'],
  [/^(ghz)$/i, 'GHz'],
  [/^(mhz)$/i, 'MHz'],
  [/^(kev)$/i, 'keV'],
  [/^(ev)$/i, 'eV'],
  [/^(km\/s|km s-1|km\.s-1)$/i, 'km/s'],
  [/^(pix(el)?s?)$/i, 'pixel'],
];

/** A tidy display name for a unit string from a header ('angstrom' → 'Å'). */
export function normalizeUnit(unit) {
  const u = String(unit ?? '').trim();
  for (const [re, name] of UNIT_ALIASES) if (re.test(u)) return name;
  return u;
}

/** The axis label that goes with a CTYPE and unit. */
function quantityFor(ctype, unit) {
  const t = String(ctype ?? '').toUpperCase();
  if (t.startsWith('FREQ') || /hz$/i.test(unit)) return 'Frequency';
  if (t.startsWith('ENER') || /ev$/i.test(unit)) return 'Energy';
  if (t.startsWith('VRAD') || t.startsWith('VOPT') || t.startsWith('VELO') || unit === 'km/s') return 'Velocity';
  if (t.startsWith('AWAV')) return 'Air wavelength';
  if (unit === 'pixel') return 'Pixel';
  return 'Wavelength';
}

// ---------------------------------------------------------------------------
// Wavelength scale from header keywords

/**
 * @typedef {Object} AxisScale
 * @property {Float64Array} values
 * @property {string} unit
 * @property {string} label
 * @property {'linear'|'log'|'pixel'} scale
 * @property {string} description  e.g. 'linear, 1.000 Å/pixel'
 */

/**
 * The world coordinate of each pixel along image axis `axis` (1-based).
 * @param {import('./fits-parser.js').FITSHeader} header
 * @param {number} n       Number of pixels along the axis
 * @param {number} [axis=1]
 * @returns {AxisScale}
 */
export function wavelengthAxis(header, n, axis = 1) {
  const values = new Float64Array(n);
  const get = (k) => header.get(k);
  const num = (k) => { const v = get(k); return typeof v === 'number' && Number.isFinite(v) ? v : undefined; };

  // SDSS: log10(λ / Å) = COEFF0 + COEFF1 × i  (i from 0)
  if (axis === 1 && num('COEFF0') !== undefined && num('COEFF1') !== undefined && num('CRVAL1') === undefined) {
    const c0 = num('COEFF0'), c1 = num('COEFF1');
    for (let i = 0; i < n; i++) values[i] = 10 ** (c0 + c1 * i);
    return { values, unit: 'Å', label: 'Wavelength', scale: 'log', description: `log-linear, Δlog₁₀λ = ${c1}` };
  }

  const crval = num(`CRVAL${axis}`);
  const cdelt = num(`CDELT${axis}`) ?? num(`CD${axis}_${axis}`);
  if (crval === undefined || cdelt === undefined || cdelt === 0) {
    for (let i = 0; i < n; i++) values[i] = i + 1;
    return { values, unit: 'pixel', label: 'Pixel', scale: 'pixel', description: 'no wavelength scale in the header (pixel numbers)' };
  }
  const crpix = num(`CRPIX${axis}`) ?? 1;
  const ctype = String(get(`CTYPE${axis}`) ?? '').trim().toUpperCase();
  let unit = normalizeUnit(get(`CUNIT${axis}`));
  const pixel = ctype.startsWith('PIXEL') || unit === 'pixel';

  // IRAF: DC-FLAG = 1 means CRVAL / CDELT are in log10(λ)
  const iraflog = Number(get('DC-FLAG')) === 1;
  if (iraflog) {
    for (let i = 0; i < n; i++) values[i] = 10 ** (crval + cdelt * (i + 1 - crpix));
    return { values, unit: unit || 'Å', label: quantityFor(ctype, unit || 'Å'), scale: 'log', description: `log-linear (IRAF DC-FLAG = 1), Δlog₁₀λ = ${cdelt}` };
  }

  if (!unit) unit = pixel ? 'pixel' : ctype.startsWith('FREQ') ? 'Hz' : 'Å';

  // FITS WCS Paper III logarithmic axis: λ = λr · exp(w / λr), w = CDELT (p − CRPIX)
  if (ctype.endsWith('-LOG')) {
    for (let i = 0; i < n; i++) values[i] = crval * Math.exp((cdelt * (i + 1 - crpix)) / crval);
    return { values, unit, label: quantityFor(ctype, unit), scale: 'log', description: `logarithmic (${ctype})` };
  }

  for (let i = 0; i < n; i++) values[i] = crval + cdelt * (i + 1 - crpix);
  return {
    values, unit, label: quantityFor(ctype, unit), scale: pixel ? 'pixel' : 'linear',
    description: pixel ? 'pixel axis' : `linear, ${formatNumber(cdelt)} ${unit}/pixel`,
  };
}

function formatNumber(v) {
  return Math.abs(v) >= 1e4 || Math.abs(v) < 1e-3 ? v.toExponential(4) : String(+v.toPrecision(6));
}

// ---------------------------------------------------------------------------
// Table columns

const WAVE_NAMES = /^(wave(length)?s?|lambda|lam|wavelen|wl|wavel|wave_?air|wave_?vac|awav|loglam|log_?lambda|freq(uency)?|energy|x)$/i;
const FLUX_NAMES = /^(flux(es)?|f_?lambda|flam|f_?nu|fnu|intensity|counts?|spec(trum)?|data|sci|signal|net|rate|y|flux_?density)$/i;
const ERR_NAMES = /^(err(or)?s?|sigma|flux_?err(or)?|err_?flux|uncertainty|unc|stat_?err|noise|e_?flux|fluxerr|error_?flux|std|stddev)$/i;
const IVAR_NAMES = /^(ivar|inv_?var|inverse_?variance)$/i;
const WAVE_UNITS = /^(angstroms?|a|å|nm|um|µm|μm|microns?|hz|ghz|mhz|kev|ev)$/i;

const isNumericColumn = (c) => !c.isArray && c.numeric;
const isNumericArray = (c) => c.isArray && ['B', 'I', 'J', 'K', 'E', 'D'].includes(c.varType ?? c.code);

/**
 * Choose wavelength, flux, error and inverse-variance columns among `cols`.
 * @returns {{wave: number, flux: number, error: number, ivar: number}} indexes, -1 if none
 */
export function pickSpectrumColumns(cols) {
  const find = (re, used) => cols.findIndex((c) => re.test(c.name) && !used.includes(c.index));
  const wave = (() => {
    const byName = find(WAVE_NAMES, []);
    if (byName >= 0) return cols[byName].index;
    const byUnit = cols.find((c) => WAVE_UNITS.test(c.unit));
    return byUnit ? byUnit.index : -1;
  })();
  const used = [wave];
  let fluxPos = find(FLUX_NAMES, used);
  const flux = fluxPos >= 0 ? cols[fluxPos].index : (cols.find((c) => !used.includes(c.index) && !ERR_NAMES.test(c.name) && !IVAR_NAMES.test(c.name))?.index ?? -1);
  used.push(flux);
  const errPos = find(ERR_NAMES, used);
  const ivarPos = find(IVAR_NAMES, used);
  return { wave, flux, error: errPos >= 0 ? cols[errPos].index : -1, ivar: ivarPos >= 0 ? cols[ivarPos].index : -1 };
}

// ---------------------------------------------------------------------------
// Finding spectra in a file

/** An image with this many rows or fewer is read as a stack of 1-D spectra. */
export const MAX_STACKED_ROWS = 16;

/** Extension names of a 1-D spectrum's uncertainties: σ, variance or inverse variance. */
const ERROR_EXT = /^(ERR|ERROR|ERRORS|SIGMA|UNC|UNCERT|STDDEV|VAR|VARIANCE|IVAR|INVVAR)$/i;

const hduLabel = (hdu) => `HDU ${hdu.index}${hdu.name && hdu.name !== 'PRIMARY' ? ` ${hdu.name}` : ''}`;

/**
 * Every spectrum (and 2-D spectral frame) in a parsed FITS file.
 * @param {{hdus: import('./fits-parser.js').HDU[], buffer: ArrayBuffer}} fits  from parseFITS()
 * @returns {SpectrumSource[]}  1-D spectra first, then 2-D frames
 */
export function findSpectra(fits) {
  const ones = [];
  const twos = [];
  for (const hdu of fits.hdus) {
    if (hdu.isImage) {
      const { width, height, planes } = imageShape(hdu);
      if (width < 2) continue;
      const base = { hdu: hdu.index, length: width };
      if (isCube(hdu)) {
        // An IFU cube: the spectrum of an aperture of spaxels (the app moves it; the middle to begin with)
        ones.push({ hdu: hdu.index, length: planes, id: `h${hdu.index}:cube`, kind: 'cube', x: width >> 1, y: height >> 1, r: 0, combine: 'sum',
          label: `${hduLabel(hdu)} · IFU cube ${width} × ${height} × ${planes}` });
      } else if (height === 1 && planes === 1) {
        // An uncertainty extension the length of a 1-D spectrum before it (as Save writes: ERROR) gives that spectrum its errors
        const unc = ERROR_EXT.exec(String(hdu.name ?? '').trim());
        const owner = unc && [...ones].reverse().find((s) => s.kind === '1d' && s.length === width && s.errorHdu === undefined);
        if (owner) { owner.errorHdu = hdu.index; owner.errorKind = /^I(NV)?VAR/i.test(unc[0]) ? 'ivar' : /VAR/i.test(unc[0]) ? 'var' : 'sigma'; continue; }
        ones.push({ ...base, id: `h${hdu.index}`, kind: '1d', label: `${hduLabel(hdu)} · 1-D spectrum, ${width} points` });
      } else if (height === 1) {
        for (let b = 0; b < planes; b++) {
          const id = hdu.header.get(`BANDID${b + 1}`);
          const what = id ? String(id).split(/\s+-\s+/)[0].trim() : `band ${b + 1}`;
          ones.push({ ...base, id: `h${hdu.index}:b${b}`, kind: 'band', index: b, label: `${hduLabel(hdu)} · ${what}` });
        }
      } else if (height <= MAX_STACKED_ROWS && width >= 4 * height) {
        for (let r = 0; r < height; r++) {
          const ap = hdu.header.get(`APID${r + 1}`);
          ones.push({ ...base, id: `h${hdu.index}:r${r}`, kind: 'row', index: r, label: `${hduLabel(hdu)} · row ${r + 1}${ap ? ` (${String(ap).trim()})` : ''}` });
        }
      } else {
        const disp = dispersionAxis(hdu);
        const length = disp === 1 ? width : height;
        twos.push({ hdu: hdu.index, length, id: `h${hdu.index}`, kind: '2d', label: `${hduLabel(hdu)} · 2-D frame ${width} × ${height}${planes > 1 ? ` × ${planes}` : ''}` });
      }
    } else if (isTableHDU(hdu)) {
      let table;
      try { table = new FITSTable(fits.buffer, hdu); } catch { continue; }
      if (table.nrows === 0) continue;
      const scalars = table.columns.filter(isNumericColumn);
      const arrays = table.columns.filter(isNumericArray);
      const pickArrays = arrays.length ? pickSpectrumColumns(arrays) : null;
      if (pickArrays && pickArrays.flux >= 0 && (table.columns[pickArrays.flux].repeat > 1 || table.columns[pickArrays.flux].isVar)) {
        // No wavelength array: the flux column's own coordinate keywords, or a start and a step (IUE's WAVELENGTH and DELTAW)
        let axis = null;
        if (pickArrays.wave < 0) {
          const ax = vectorAxes(table, pickArrays.flux)[0];
          if (ax && (ax.key === 'wcs' || ax.key.startsWith('lin:'))) axis = ax.key;
        }
        for (let r = 0; r < table.nrows; r++) {
          const fluxCol = table.columns[pickArrays.flux];
          const len = fluxCol.isVar ? (table.cell(r, pickArrays.flux)?.length ?? 0) : fluxCol.repeat;
          ones.push({
            hdu: hdu.index, id: `h${hdu.index}:t${r}`, kind: 'table-row', index: r, length: len, columns: pickArrays, axis,
            label: `${hduLabel(hdu)} · row ${r + 1}, ${len} points`,
          });
        }
      } else if (scalars.length >= 1) {
        const pick = pickSpectrumColumns(scalars);
        // A table with no wavelength column and no flux-like column (a catalog, say) is not a spectrum
        if (pick.flux < 0 || (pick.wave < 0 && !FLUX_NAMES.test(table.columns[pick.flux].name))) continue;
        ones.push({
          hdu: hdu.index, id: `h${hdu.index}`, kind: 'table', length: table.nrows, columns: pick,
          label: `${hduLabel(hdu)} · table, ${table.nrows} points (${table.columns[pick.flux].name}${pick.wave >= 0 ? ` vs ${table.columns[pick.wave].name}` : ''})`,
        });
      }
    }
  }
  return [...ones, ...twos];
}

/**
 * A spectrum source for columns chosen in the table viewer: flux column `y`
 * against column `x` for every row (a scalar table), or for an array column
 * `y`, the array in `row` against one of vectorAxes()' X values (`axis`, its
 * key: 'wcs', 'lin:…', 'col:n' or 'index'). `error` is a column of errors
 * (-1 for none); `quality`, an array column of data quality flags whose
 * nonzero elements are left out (blank), for an array `y`. Throws if the
 * columns can't make a spectrum.
 * @returns {SpectrumSource}
 */
export function tableSource(fits, hduIndex, { x = -1, y, error = -1, row = 0, axis = null, quality = -1 }) {
  const hdu = fits.hdus[hduIndex];
  if (!hdu || !isTableHDU(hdu)) throw new Error(`HDU ${hduIndex} is not a table`);
  const table = new FITSTable(fits.buffer, hdu);
  const yc = table.columns[y];
  if (!yc || !(yc.numeric || isNumericArray(yc))) throw new Error('Choose a numeric column for the flux');
  if (yc.isArray) {
    if (!(row >= 0 && row < table.nrows)) throw new Error(`There is no row ${row + 1}`);
    const axes = vectorAxes(table, y);
    const ax = axes.find((a) => a.key === axis) ?? axes[0];
    const wave = ax?.key.startsWith('col:') ? Number(ax.key.slice(4)) : -1;
    const length = yc.isVar ? (table.cell(row, y)?.length ?? 0) : yc.repeat;
    return {
      hdu: hduIndex, id: `h${hduIndex}:t${row}:c${y}:${ax?.key ?? 'index'}:e${error}:q${quality}`, kind: 'table-row', index: row, length,
      columns: { wave, flux: y, error, ivar: -1, quality }, axis: ax && ax.key !== 'index' && wave < 0 ? ax.key : null,
      label: `${hduLabel(hdu)} · row ${row + 1}: ${yc.name} vs ${ax?.name ?? 'element'} (chosen in Table)`,
    };
  }
  const xc = table.columns[x];
  if (x >= 0 && !(xc && xc.numeric && !xc.isArray)) throw new Error('Choose a numeric column for the wavelength');
  return {
    hdu: hduIndex, id: `h${hduIndex}:c${x}:c${y}:e${error}`, kind: 'table', length: table.nrows,
    columns: { wave: x, flux: y, error, ivar: -1 },
    label: `${hduLabel(hdu)} · ${yc.name}${xc ? ` vs ${xc.name}` : ''}, ${table.nrows} points (chosen in Table)`,
  };
}

/**
 * Which image axis the light is dispersed along (1 = along rows, 2 = along columns):
 * the DISPAXIS keyword, else an axis with a wavelength CTYPE, else the longer axis.
 */
export function dispersionAxis(hdu) {
  const d = Number(hdu.header.get('DISPAXIS'));
  if (d === 1 || d === 2) return d;
  for (const a of [1, 2]) {
    const t = String(hdu.header.get(`CTYPE${a}`) ?? '').toUpperCase();
    if (/^(WAVE|AWAV|LINEAR|FREQ|LAMBDA)/.test(t)) return a;
  }
  const { width, height } = imageShape(hdu);
  return height > width ? 2 : 1;
}

// ---------------------------------------------------------------------------
// Reading

const toF64 = (a) => (a instanceof Float64Array ? a : Float64Array.from(a, (v) => (v === null || v === undefined ? NaN : Number(v))));

/**
 * Read one spectrum.
 * @param {{hdus: import('./fits-parser.js').HDU[], buffer: ArrayBuffer}} fits
 * @param {SpectrumSource} src  from findSpectra(); not a '2d' frame
 * @param {string} [fileName]
 * @returns {Spectrum}
 */
export function readSpectrum(fits, src, fileName = '') {
  const hdu = fits.hdus[src.hdu];
  const h = hdu.header;
  const object = String(h.get('OBJECT') ?? fits.hdus[0].header.get('OBJECT') ?? '').trim();
  const nameBase = object || fileName || 'spectrum';
  if (src.kind === '2d') throw new Error('readSpectrum: a 2-D frame needs read2DFrame and an extraction.');

  if (src.kind === 'cube') {
    const { planes } = imageShape(hdu);
    const { flux, spaxels } = cubeSpectrum(fits.buffer, hdu, src);
    const axis = wavelengthAxis(h, planes, 3);
    const where = `spaxel ${src.x + 1}, ${src.y + 1}${src.r > 0 ? `, r ${src.r} (${spaxels} spaxels${src.combine === 'mean' ? ', mean' : ''})` : ''}`;
    return {
      name: `${nameBase} [${where}]`, wave: axis.values, flux, error: null,
      waveUnit: axis.unit, waveLabel: axis.label, fluxUnit: normalizeUnit(String(h.get('BUNIT') ?? '').trim()), scale: axis.scale,
      header: h, source: src, description: axis.description,
    };
  }

  if (src.kind === '1d' || src.kind === 'band' || src.kind === 'row') {
    const plane = src.kind === 'band' ? src.index : 0;
    const img = readImagePlane(fits.buffer, hdu, plane);
    const row = src.kind === 'row' ? src.index : 0;
    const flux = Float64Array.from(img.data.subarray(row * img.width, (row + 1) * img.width));
    const axis = wavelengthAxis(h, img.width, 1);
    const suffix = src.kind === 'band' ? ` [${src.label.split(' · ')[1]}]` : src.kind === 'row' ? ` [row ${row + 1}${h.get(`APID${row + 1}`) ? `: ${String(h.get(`APID${row + 1}`)).trim()}` : ''}]` : '';
    let error = null;
    if (src.errorHdu !== undefined) {
      const e = readImagePlane(fits.buffer, fits.hdus[src.errorHdu], 0).data;
      error = Float64Array.from({ length: flux.length }, (_, i) => {
        const v = e[i];
        return src.errorKind === 'ivar' ? (v > 0 ? 1 / Math.sqrt(v) : NaN) : src.errorKind === 'var' ? (v >= 0 ? Math.sqrt(v) : NaN) : v;
      });
    }
    return {
      name: nameBase + suffix, wave: axis.values, flux, error,
      waveUnit: axis.unit, waveLabel: axis.label, fluxUnit: String(h.get('BUNIT') ?? '').trim(), scale: axis.scale,
      header: h, source: src, description: axis.description,
    };
  }

  // Tables
  const table = new FITSTable(fits.buffer, hdu);
  const { wave: wc, flux: fc, error: ec, ivar: ic } = src.columns;
  let wave, flux, error = null;
  if (src.kind === 'table') {
    flux = toF64(table.numbers(fc));
    wave = wc >= 0 ? toF64(table.numbers(wc)) : Float64Array.from(flux, (_, i) => i + 1);
    if (ec >= 0) error = toF64(table.numbers(ec));
    else if (ic >= 0) error = toF64(table.numbers(ic)).map((v) => (v > 0 ? 1 / Math.sqrt(v) : NaN));
  } else {
    flux = toF64(table.cell(src.index, fc));
    wave = wc >= 0 ? toF64(table.cell(src.index, wc)) : Float64Array.from(flux, (_, i) => i + 1);
    if (ec >= 0) error = toF64(table.cell(src.index, ec));
    else if (ic >= 0) error = toF64(table.cell(src.index, ic)).map((v) => (v > 0 ? 1 / Math.sqrt(v) : NaN));
  }
  // An array's X values from its column keywords or a start and step (chosen in the table viewer)
  const ax = src.kind === 'table-row' && src.axis ? vectorAxes(table, fc).find((a) => a.key === src.axis) : null;
  if (ax) wave = ax.values(src.index, flux.length);
  // Elements flagged by a data quality array are left out (blank)
  const qc = src.columns.quality ?? -1;
  if (src.kind === 'table-row' && qc >= 0) {
    const q = table.cell(src.index, qc) ?? [];
    for (let k = 0; k < flux.length; k++) if (k < q.length && Number(q[k]) !== 0 && q[k] === q[k]) flux[k] = NaN;
  }
  const wcol = ax ? { name: ax.name, unit: ax.unit } : wc >= 0 ? table.columns[wc] : null;
  let waveUnit = wcol ? normalizeUnit(wcol.unit) : 'pixel';
  if (wcol && /^log/i.test(wcol.name)) { wave = wave.map((v) => 10 ** v); waveUnit = waveUnit && !/log|dex/i.test(waveUnit) ? waveUnit : 'Å'; }
  if (wcol && !waveUnit) waveUnit = 'Å';
  const suffix = src.kind === 'table-row' ? ` [row ${src.index + 1}]` : '';
  return {
    name: nameBase + suffix, wave, flux, error,
    waveUnit, waveLabel: wcol ? quantityFor(wcol.name.toUpperCase().startsWith('FREQ') ? 'FREQ' : '', waveUnit) : 'Pixel',
    // A table column may have no unit when the header says it (SDSS: BUNIT in the primary header)
    fluxUnit: normalizeUnit(table.columns[fc].unit) || normalizeUnit(String(h.get('BUNIT') ?? fits.hdus[0].header.get('BUNIT') ?? '').trim()), scale: wcol ? 'tabulated' : 'pixel',
    header: h, source: src,
    description: wcol ? `tabulated (${wcol.name}${wcol.unit ? `, ${wcol.unit}` : ''})` : 'no wavelength column (point numbers)',
  };
}

/**
 * @typedef {Object} Frame2D
 * @property {Float32Array} data   row-major, row 0 = first row in the file
 * @property {number} width
 * @property {number} height
 * @property {1|2} dispAxis        1: wavelength runs along x (rows), 2: along y (columns)
 * @property {AxisScale} wave      along the dispersion axis
 * @property {import('./fits-parser.js').FITSHeader} header
 * @property {SpectrumSource} source
 */

/**
 * Read a 2-D spectral frame (first plane of a cube).
 * @returns {Frame2D}
 */
export function read2DFrame(fits, src, plane = 0) {
  const hdu = fits.hdus[src.hdu];
  const img = readImagePlane(fits.buffer, hdu, plane);
  const dispAxis = dispersionAxis(hdu);
  const n = dispAxis === 1 ? img.width : img.height;
  return { ...img, dispAxis, wave: wavelengthAxis(hdu.header, n, dispAxis), header: hdu.header, source: src };
}

/**
 * Median of each spatial position across the dispersion: the profile along the slit.
 * @param {Frame2D} frame
 * @returns {Float64Array}  one value per spatial pixel
 */
export function spatialProfile(frame) {
  const { data, width, height, dispAxis } = frame;
  const nSpat = dispAxis === 1 ? height : width;
  const nDisp = dispAxis === 1 ? width : height;
  const out = new Float64Array(nSpat);
  const step = Math.max(1, Math.floor(nDisp / 400)); // a sample is plenty for a median
  const buf = [];
  for (let s = 0; s < nSpat; s++) {
    buf.length = 0;
    for (let d = 0; d < nDisp; d += step) {
      const v = dispAxis === 1 ? data[s * width + d] : data[d * width + s];
      if (Number.isFinite(v)) buf.push(v);
    }
    buf.sort((a, b) => a - b);
    out[s] = buf.length ? buf[buf.length >> 1] : NaN;
  }
  return out;
}

/**
 * Quick-look extraction: sum spatial pixels lo..hi (inclusive, 0-based) at each
 * wavelength, minus the median of the frame's spatial profile edges × width as a
 * rough sky. Step 3 replaces this with traced, sky-subtracted extraction.
 * @param {Frame2D} frame
 * @param {number} lo
 * @param {number} hi
 * @returns {Float64Array}
 */
export function sumExtract(frame, lo, hi) {
  const { data, width, height, dispAxis } = frame;
  const nDisp = dispAxis === 1 ? width : height;
  const out = new Float64Array(nDisp);
  for (let d = 0; d < nDisp; d++) {
    let s = 0;
    for (let k = lo; k <= hi; k++) {
      const v = dispAxis === 1 ? data[k * width + d] : data[d * width + k];
      if (Number.isFinite(v)) s += v;
    }
    out[d] = s;
  }
  return out;
}

/**
 * The spatial pixel range to sum for a quick look: around the brightest point of
 * the slit profile, out to where it falls to the background plus 10 % of the peak.
 * @param {Float64Array} profile
 * @returns {{lo: number, hi: number, peak: number}}
 */
export function quickAperture(profile) {
  const sorted = Array.from(profile).filter(Number.isFinite).sort((a, b) => a - b);
  const bg = sorted.length ? sorted[sorted.length >> 1] : 0;
  let peak = 0;
  for (let i = 1; i < profile.length; i++) if (profile[i] > profile[peak]) peak = i;
  const cut = bg + 0.1 * (profile[peak] - bg);
  let lo = peak, hi = peak;
  while (lo > 0 && profile[lo - 1] > cut) lo--;
  while (hi < profile.length - 1 && profile[hi + 1] > cut) hi++;
  return { lo, hi, peak };
}

/**
 * Pixel spacing summary for the info panel.
 * @param {Float64Array} wave
 */
export function waveSummary(wave) {
  let min = Infinity, max = -Infinity;
  for (const v of wave) { if (v < min) min = v; if (v > max) max = v; }
  const n = wave.length;
  const mean = n > 1 ? (wave[n - 1] - wave[0]) / (n - 1) : 0;
  return { min, max, mean };
}
