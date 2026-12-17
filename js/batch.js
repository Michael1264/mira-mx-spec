/**
 * Batch processing for spectra (from Mira MX's batch.js): a pipeline of steps,
 * each one of Mira MX Spec's own reductions or measurements, run in turn on
 * every file of a folder (or every spectrum shown). No DOM: the Batch window
 * (batch-panel.js) and scripts (script-panel.js) give it the files and a
 * place to write, and it is unit-tested.
 *
 * A file in the pipeline is an "item", either a 2-D frame or a spectrum:
 *   frame:    {kind: 'frame', name, data: Float32Array, width, height, dispAxis, cards, history, suffix}
 *   spectrum: {kind: 'spectrum', name, wave, flux, error|null, waveUnit, waveLabel, fluxUnit, cards, history, suffix,
 *              slitCenter?, nSpat?}
 * name is the file it came from; cards are its header ([keyword, value,
 * comment]) without the structural keywords (SIMPLE, BITPIX, NAXISn…), which
 * are written again when it is saved; suffix is added to the saved name by
 * steps that make several items of one (Extract: -sky).
 *
 * A step is {op, on, params}. Each op in BATCH_STEPS has a label, a group,
 * the kind of item it takes (frame, spectrum or any), its parameters (which
 * the window turns into fields), a one-line description of the settings, and
 * run(items, params, ctx) → items (the items to pass on; measurements go into
 * ctx.table(name).push(row) instead).
 */

import { floatBitpix, pixelArray, pixelsLike } from './pixels.js';
import { parseFITS, FITSHeader } from './fits-parser.js';
import { toFitsBuffer } from './io.js';
import { findSpectra, readSpectrum, read2DFrame, wavelengthAxis, spatialProfile, quickAperture, normalizeUnit } from './spectrum.js';
import { imageHDU, binTableHDU, writeFITSFile } from './fits-hdu-writer.js';
import { fitsUnit, isEvenlySpaced } from './export.js';
import { percentile } from './stats.js';
import { laCosmic, headerNoise, COSMIC_DEFAULTS, saturationLevel } from './cosmic.js';
import { calibrateFrame, normalizeFlat, exposureOf } from './frames.js';
import { traceSpectrum, flatTrace, extractSpectrum, detectorFromHeader, nSpatOf } from './extract.js';
import { readSolution, WS_KEY } from './wavehdr.js';
import { solutionWaves, waves2D, resampleLinear, evenGrid } from './wavecal.js';
import { headerBary, headerFrame, C_KMS } from './barycentric.js';
import { smooth, SMOOTHERS } from './smooth.js';
import { fitContinuum, measureLine, estimateNoise, velocity } from './measure.js';
import { applyResponse, observingFacts, telluricTransmission, telluricCorrect } from './spectools.js';

export const BATCH_FILE_VERSION = 1;
export const BATCH_EXTENSION = '.mirabatch';
export const DEFAULT_OUTPUT_FOLDER = 'Batch';

// ------------------------------------------------------------------ items and headers

/** Keywords of a file's structure, written again by the FITS writer, never carried in an item. */
const STRUCTURE = /^(SIMPLE|XTENSION|BITPIX|NAXIS\d{0,3}|EXTEND|PCOUNT|GCOUNT|GROUPS|END|CHECKSUM|DATASUM|ZHECKSUM|ZDATASUM|INHERIT|BSCALE|BZERO|BLANK|EXTNAME|EXTVER|ZIMAGE|ZBITPIX|ZNAXIS\d{0,3}|ZTILE\d+|ZCMPTYPE|ZNAME\d+|ZVAL\d+|ZQUANTIZ|ZDITHER0|ZSIMPLE|ZTENSION|ZEXTEND|ZPCOUNT|ZGCOUNT|ZBLANK|ZSCALE|ZZERO|TFIELDS|TTYPE\d+|TFORM\d+|TUNIT\d+|TDIM\d+|TNULL\d+|TSCAL\d+|TZERO\d+|TDISP\d+|THEAP)$/;
/** Keywords of an image's pixel axes (its WCS, IRAF's dispersion keywords): a spectrum is saved with its own, from its wavelengths. */
const AXIS_KEY = /^((CTYPE|CUNIT|CRVAL|CRPIX|CDELT|CROTA|CNAME|CRDER|CSYER)\d+[A-Z]?|(PC|CD)\d+_\d+[A-Z]?|P[VS]\d+_\d+[A-Z]?|WAT\d_\d+|LTV\d|LTM\d_\d|WCSDIM|WCSAXES[A-Z]?|DC-FLAG|DISPAXIS|COEFF[01])$/;

/** A header that reads [keyword, value, comment] cards, as FITSHeader reads a file's (has, get, getComment, cards). */
export class CardHeader {
  constructor(cards) {
    this.cards = cards.map(([keyword, value, comment = '']) => ({ keyword, value, comment }));
    this._map = new Map();
    for (const c of this.cards) if (c.value !== undefined && !this._map.has(c.keyword)) this._map.set(c.keyword, c);
  }
  has(k) { return this._map.has(String(k).toUpperCase()); }
  get(k, fallback = undefined) { const c = this._map.get(String(k).toUpperCase()); return c === undefined || c.value === null ? fallback : c.value; }
  getComment(k) { return this._map.get(String(k).toUpperCase())?.comment ?? ''; }
}

/** The header of an item, as a FITSHeader-like object. */
export const headerOf = (item) => new CardHeader(item.cards);

/** A card's value from an item (undefined when it has none). */
export function getCard(item, key) {
  const k = key.toUpperCase();
  const c = item.cards.find(([kk, v]) => kk === k && v !== undefined);
  return c ? c[1] : undefined;
}

/** Set a keyword (replacing the first card of it, else adding one before the HISTORY and COMMENT cards at the end). */
export function setCard(item, key, value, comment) {
  const k = key.toUpperCase();
  const i = item.cards.findIndex(([kk]) => kk === k);
  if (i >= 0) item.cards[i] = [k, value, comment ?? item.cards[i][2] ?? ''];
  else {
    let at = item.cards.length;
    while (at > 0 && /^(HISTORY|COMMENT)$/.test(item.cards[at - 1][0])) at--;
    item.cards.splice(at, 0, [k, value, comment ?? '']);
  }
}

/** Remove every card of a keyword. */
export function deleteCard(item, key) {
  const k = key.toUpperCase();
  item.cards = item.cards.filter(([kk]) => kk !== k);
}

const copyArray = (a) => (a == null ? a : a.constructor.from(a));

/** A copy of an item (its arrays and cards copied, so steps may change them in place). */
export function cloneItem(item, changes = {}) {
  const out = { ...item, cards: item.cards.map((c) => [...c]), history: [...item.history] };
  for (const k of ['data', 'wave', 'flux', 'error', 'slitCenter']) if (item[k]) out[k] = copyArray(item[k]);
  return { ...out, ...changes };
}

const cardsOf = (header) => (header?.cards ?? []).map((c) => [c.keyword, c.value, c.comment ?? '']).filter(([k]) => k && !STRUCTURE.test(k));

/** A frame item. */
export function makeFrame({ name = 'frame.fits', data, width, height, dispAxis = 1, cards = [], history = [] }) {
  return {
    kind: 'frame', name, width, height, dispAxis: dispAxis === 2 ? 2 : 1, suffix: '',
    data: data instanceof Float32Array || data instanceof Float64Array ? data : Float32Array.from(data), // (64-bit values stay 64-bit)
    cards: cards.filter(([k]) => k && !STRUCTURE.test(k)).map(([k, v, c]) => [k, v, c ?? '']), history: [...history],
  };
}

/** A spectrum item. */
export function makeSpectrum({ name = 'spectrum.fits', wave, flux, error = null, waveUnit = 'Å', waveLabel = 'Wavelength', fluxUnit = '', cards = [], history = [] }) {
  const n = flux.length;
  if (!wave || wave.length !== n) throw new Error(`a spectrum needs as many wavelengths as fluxes (${wave?.length ?? 0} and ${n})`);
  if (error && error.length !== n) throw new Error(`a spectrum’s errors must be as many as its fluxes (${n})`);
  return {
    kind: 'spectrum', name, suffix: '',
    wave: Float64Array.from(wave), flux: Float64Array.from(flux), error: error ? Float64Array.from(error) : null,
    waveUnit: waveUnit === 'pixel' ? 'pixel' : normalizeUnit(waveUnit) || 'Å', waveLabel, fluxUnit: String(fluxUnit ?? ''),
    cards: cards.filter(([k]) => k && !STRUCTURE.test(k)).map(([k, v, c]) => [k, v, c ?? '']), history: [...history],
  };
}

/**
 * Read a file (FITS, compressed FITS, TIFF, XISF or a camera raw file) as an item: its first spectrum, else its first
 * 2-D spectral frame (as findSpectra finds them). A spectrum or frame in an extension keeps the primary header's
 * keywords it doesn't have itself.
 * @param {Blob} file
 * @param {string} [name]
 */
export async function readItem(file, name = file.name ?? 'spectrum.fits') {
  const r = await toFitsBuffer(await file.arrayBuffer(), name);
  const fits = parseFITS(r.buffer);
  return itemFromFits(fits, name);
}

/** The item of a parsed FITS file ({hdus, buffer}): see readItem. `source` picks one of findSpectra's. */
export function itemFromFits(fits, name, source = null) {
  const sources = findSpectra(fits);
  const src = source ?? sources[0];
  if (!src) throw new Error('it holds no spectrum or 2-D spectral frame');
  const hdu = fits.hdus[src.hdu];
  let cards = cardsOf(hdu.header);
  if (src.hdu > 0) {
    const have = new Set(cards.map(([k]) => k));
    const extra = cardsOf(fits.hdus[0].header).filter(([k, v]) => v !== undefined && !have.has(k) && !AXIS_KEY.test(k));
    cards = [...extra, ...cards];
  }
  if (src.kind === '2d') {
    const f = read2DFrame(fits, src);
    const item = makeFrame({ name, data: f.data, width: f.width, height: f.height, dispAxis: f.dispAxis, cards });
    if (sources.length > 1) item.note = `the first of ${sources.length} in the file`;
    return item;
  }
  const s = readSpectrum(fits, src, name);
  const item = makeSpectrum({ name, wave: s.wave, flux: s.flux, error: s.error, waveUnit: s.waveUnit, waveLabel: s.waveLabel, fluxUnit: s.fluxUnit, cards });
  if (s.waveUnit === 'pixel' || s.scale === 'pixel') item.waveUnit = 'pixel';
  if (sources.length > 1) item.note = `${src.label ?? 'the first spectrum'}, the first of ${sources.length}`;
  return item;
}

/** A spectrum as the app shows it ({wave, flux, error, waveUnit, waveLabel, fluxUnit, header, name}) as an item. */
export function itemFromSpectrum(s, name = s.name) {
  const item = makeSpectrum({ name, wave: s.wave, flux: s.flux, error: s.error ?? null, waveUnit: s.waveUnit, waveLabel: s.waveLabel ?? 'Wavelength', fluxUnit: s.fluxUnit ?? '', cards: cardsOf(s.header) });
  if (s.waveUnit === 'pixel') item.waveUnit = 'pixel';
  if (s.slitCenter?.length) { item.slitCenter = Float64Array.from(s.slitCenter); item.nSpat = s.nSpat; }
  return item;
}

/** The base name of a file, without its extensions. */
export function baseName(name) {
  return String(name).replace(/\.(fits?|fts)(\.(gz|fz|bz2))?$/i, '').replace(/\.(fz|gz|bz2)$/i, '').replace(/\.(tiff?|xisf|dng|cr2|cr3|crw|nef|nrw|arw|raf|orf|rw2|pef|srw|png|jpe?g|csv|txt)$/i, '');
}

/** The name an item is saved under: its base name, the pipeline's addition, its own suffix, and the extension. */
export function outputName(item, add = '', ext = '.fits') {
  return `${baseName(item.name)}${add}${item.suffix ?? ''}${ext}`;
}

const wrap72 = (t) => {
  const out = [];
  let rest = String(t);
  while (rest.length > 72) {
    let cut = rest.lastIndexOf(' ', 72);
    if (cut < 20) cut = 72;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...out, rest];
};

/**
 * FITS bytes of an item. A frame: a 2-D image (32-bit floating point). A spectrum: a 1-D image with a linear
 * wavelength scale (CRVAL1, CDELT1) and the errors in an ERROR extension when its wavelengths are evenly spaced,
 * else (or with `table`) a binary table with WAVELENGTH, FLUX and ERROR columns, as Save in Mira MX Spec writes.
 * The item's header goes with it, without its old pixel-axis keywords.
 */
export function itemBytes(item, { table = false } = {}) {
  const hist = item.history.flatMap(wrap72).map((h) => ['HISTORY', undefined, h]);
  if (item.kind === 'frame') {
    const cards = [...item.cards.filter(([k]) => !STRUCTURE.test(k)), ...hist];
    return new Uint8Array(writeFITSFile([imageHDU({ data: item.data, axes: [item.width, item.height], bitpix: floatBitpix(item.data), cards })]));
  }
  const calibrated = item.waveUnit !== 'pixel';
  const base = item.cards.filter(([k]) => !STRUCTURE.test(k) && !AXIS_KEY.test(k) && !(calibrated && WS_KEY.test(k)) && k !== 'BUNIT');
  const flux = Float32Array.from(item.flux);
  const unit = item.fluxUnit ? [['BUNIT', fitsUnit(item.fluxUnit), 'flux units']] : [];
  if (!table && calibrated && isEvenlySpaced(item.wave)) {
    const n = item.wave.length;
    const step = (item.wave[n - 1] - item.wave[0]) / (n - 1);
    const wcs = [
      ['CTYPE1', item.waveLabel === 'Frequency' ? 'FREQ' : item.waveLabel === 'Air wavelength' ? 'AWAV' : 'WAVE', ''],
      ['CUNIT1', fitsUnit(item.waveUnit), ''],
      ['CRVAL1', item.wave[0], 'coordinate at reference pixel'],
      ['CRPIX1', 1, 'reference pixel'],
      ['CDELT1', step, 'coordinate increment per pixel'],
    ];
    const hdus = [imageHDU({ data: flux, axes: [n], bitpix: -32, cards: [...wcs, ...unit, ...base, ...hist] })];
    if (item.error) hdus.push(imageHDU({ data: Float32Array.from(item.error), axes: [n], bitpix: -32, primary: false, extname: 'ERROR', cards: [...wcs, ...unit] }));
    return new Uint8Array(writeFITSFile(hdus));
  }
  const columns = [
    { name: calibrated ? 'WAVELENGTH' : 'PIXEL', unit: fitsUnit(item.waveUnit), data: item.wave },
    { name: 'FLUX', format: 'E', unit: fitsUnit(item.fluxUnit), data: flux },
  ];
  if (item.error) columns.push({ name: 'ERROR', format: 'E', unit: fitsUnit(item.fluxUnit), data: Float32Array.from(item.error) });
  return new Uint8Array(writeFITSFile([imageHDU({ data: null, cards: [...base, ...hist] }), binTableHDU({ extname: 'SPECTRUM', columns })]));
}

/** CSV text of a spectrum item: # lines with its name and columns, then wavelength, flux (and error). */
export function itemCSV(item) {
  const wu = item.waveUnit === 'pixel' ? 'pixel' : item.waveUnit;
  const object = getCard(item, 'OBJECT');
  const lines = [
    `# ${object ? `${String(object).trim()} (${item.name})` : item.name}`,
    ...item.history.slice(-20).map((h) => `# ${h}`),
    `# ${item.waveLabel} (${wu}), flux${item.fluxUnit ? ` (${item.fluxUnit})` : ''}${item.error ? ', error' : ''}`,
    item.error ? 'wavelength,flux,error' : 'wavelength,flux',
  ];
  const v = (x) => (Number.isFinite(x) ? String(x) : '');
  for (let i = 0; i < item.wave.length; i++) lines.push(item.error ? `${v(item.wave[i])},${v(item.flux[i])},${v(item.error[i])}` : `${v(item.wave[i])},${v(item.flux[i])}`);
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------ helpers of the steps

const num = (v, d) => { const n = Number(v); return v === '' || v == null || !Number.isFinite(n) ? d : n; };
const fmt = (v, d = 2) => (Number.isFinite(v) ? +v.toFixed(d) : '');

function median(values) {
  const v = Array.from(values).filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  return v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
}

/** Mean, median, σ (3σ clipped), minimum and maximum of values. */
export function valueStatistics(data) {
  let min = Infinity, max = -Infinity, n = 0, s = 0;
  const sample = [];
  const stride = Math.max(1, Math.floor(data.length / 400000));
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (v !== v || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    s += v; n++;
    if (i % stride === 0) sample.push(v);
  }
  sample.sort((a, b) => a - b);
  let lo = 0, hi = sample.length, m = NaN, sd = NaN;
  for (let it = 0; it < 10 && hi > lo; it++) {
    let a = 0, b = 0;
    for (let i = lo; i < hi; i++) { a += sample[i]; b += sample[i] * sample[i]; }
    const k = hi - lo;
    m = a / k; sd = Math.sqrt(Math.max(0, b / k - m * m));
    let nlo = lo, nhi = hi;
    while (nlo < nhi && sample[nlo] < m - 3 * sd) nlo++;
    while (nhi > nlo && sample[nhi - 1] > m + 3 * sd) nhi--;
    if (nlo === lo && nhi === hi) break;
    lo = nlo; hi = nhi;
  }
  return { points: n, mean: n ? s / n : NaN, median: sample.length ? percentile(sample, 50) : NaN, sigma: sd, clippedMean: m, min: n ? min : NaN, max: n ? max : NaN };
}

/** The statistics of a spectrum (between wavelengths a and b, when given): of its flux, and its S/N (median over the noise from the data, DER_SNR). */
export function spectrumStatistics(item, a = null, b = null) {
  if (item.kind !== 'spectrum') throw new Error('that is a 2-D frame, not a spectrum');
  const lo = a == null || a === '' ? -Infinity : Math.min(Number(a), Number(b ?? Infinity)), hi = b == null || b === '' ? Infinity : Math.max(Number(a ?? -Infinity), Number(b));
  const idx = [];
  for (let i = 0; i < item.wave.length; i++) if (item.wave[i] >= lo && item.wave[i] <= hi) idx.push(i);
  const flux = Float64Array.from(idx, (i) => item.flux[i]);
  const s = valueStatistics(flux);
  const noise = idx.length >= 10 ? estimateNoise(flux, 0, flux.length - 1) : NaN;
  const w = idx.length ? [item.wave[idx[0]], item.wave[idx[idx.length - 1]]] : [NaN, NaN];
  return { ...s, from: Math.min(...w), to: Math.max(...w), noise, snr: noise > 0 ? s.median / noise : NaN };
}

/** Keyword values for a table row: KEY → value (blank when the file has no such keyword). */
function keywordColumns(item, list) {
  const out = {};
  for (const k of String(list ?? '').split(/[\s,;]+/).filter(Boolean)) {
    const v = getCard(item, k);
    out[k.toUpperCase()] = v === undefined ? '' : v;
  }
  return out;
}

/** Turn typed text into a FITS value: T/F → boolean, a number → number, else the text. */
export function typedValue(text) {
  const t = String(text ?? '').trim();
  if (/^(T|true)$/i.test(t)) return true;
  if (/^(F|false)$/i.test(t)) return false;
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return Number(t);
  return t.replace(/^'(.*)'$/, '$1');
}

/** {name}, {base} and {KEYWORD} in text, from the item's file name and header. */
export function fillPlaceholders(text, item) {
  return String(text ?? '').replace(/\{([A-Za-z0-9_-]+)\}/g, (m, k) => {
    if (k === 'name') return item.name;
    if (k === 'base') return baseName(item.name);
    const v = getCard(item, k);
    return v === undefined ? '' : String(v);
  });
}

/** Stop with a clear message when a step is given the wrong kind of item. */
function needKind(item, kind, label) {
  if (item.kind === kind) return;
  throw new Error(kind === 'spectrum'
    ? `${label} works on spectra, and ${item.name} is a 2-D frame: put an Extract step before it`
    : `${label} works on 2-D frames, and this is a spectrum (put it before the Extract step)`);
}

/** A master frame by file name (read once a run), checked for its size. */
async function master(ctx, what, name, item) {
  if (!name) return null;
  const m = await ctx.file(name);
  if (!m) throw new Error(`the master ${what} ${name} isn’t in the folder (choose it again)`);
  if (m.kind !== 'frame') throw new Error(`the master ${what} ${name} isn’t a 2-D frame`);
  if (m.width !== item.width || m.height !== item.height) throw new Error(`the master ${what} is ${m.width} × ${m.height} and the frame ${item.width} × ${item.height}`);
  return m;
}

// ------------------------------------------------------------------ shifting the time (from Mira MX)

const STAMP = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d)(\.\d*)?)?)?$/;
const CLOCK = /^(\d{1,2}):(\d\d)(?::(\d\d)(\.\d*)?)?$/;

/** A FITS date and time ('1996-03-24T00:52:23.60') as whole seconds since 1970 and the text of the fraction, or null without a time. */
function readStamp(text) {
  const m = STAMP.exec(String(text ?? '').trim());
  if (!m || m[4] === undefined) return null;
  return { sec: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) / 1000, frac: m[7] ?? '', seconds: m[6] !== undefined, hour: +m[4] };
}

/** A stamp written back as it was read: with seconds and the same digits of the fraction, or to the minute. */
function writeStamp({ sec, frac, seconds }) {
  const iso = new Date(sec * 1000).toISOString();
  return seconds ? `${iso.slice(0, 19)}${frac}` : iso.slice(0, 16);
}

const SHIFT_DATES = ['DATE-OBS', 'DATE-BEG', 'DATE-AVG', 'DATE-END'];
const SHIFT_CLOCKS = ['TIME-OBS', 'UT', 'UTSTART', 'UTC-OBS'];
const SHIFT_DAYS = [['MJD-OBS', 0], ['MJD-BEG', 0], ['MJD-AVG', 0], ['MJD-END', 0], ['JD', 2400000.5], ['JD-OBS', 2400000.5]];

/**
 * Turn the times of a header written in a camera's local time into UTC:
 * `hours` (UTC minus the camera's time: 7 for Arizona) is added to DATE-OBS,
 * to DATE-BEG, DATE-AVG and DATE-END, to TIME-OBS (or UT, UTSTART) when it is
 * DATE-OBS's clock or completes a DATE-OBS without a time, and to MJD-OBS and
 * JD when they hold the same clock's time (within a day of DATE-OBS). With
 * `evening`, for software that kept the date the night began, a time before
 * noon gets a day more. The old DATE-OBS goes into a HISTORY line.
 * @returns {{shift: number, changed: string[]}}  the shift in hours, and the keywords changed
 */
export function shiftTimes(item, hours, { evening = false } = {}) {
  const h = Number(hours);
  if (hours === '' || hours == null || !Number.isFinite(h) || Math.abs(h) > 48) throw new Error('Hours to add must be a number from −48 to 48');
  const text = (k) => { const v = getCard(item, k); return typeof v === 'string' ? v.trim() : null; };
  const dateObs = text('DATE-OBS') ?? '';
  const clockKey = SHIFT_CLOCKS.find((k) => CLOCK.test(text(k) ?? ''));
  const clock = clockKey ? text(clockKey) : null;
  // DATE-OBS with its time, or a date that TIME-OBS (or UT, UTSTART) completes
  const dateOnly = /^\d{4}-\d\d-\d\d$/.test(dateObs) && clock;
  const obs = readStamp(dateOnly ? `${dateObs}T${clock.replace(/^(\d):/, '0$1:')}` : dateObs);
  if (!obs) throw new Error(dateObs ? `DATE-OBS (${dateObs}) has no time to shift` : 'there is no DATE-OBS to shift');
  const by = (st) => Math.round(h * 3600) + (evening && st.hour < 12 ? 86400 : 0);
  const shift = by(obs);
  const changed = [];
  const note = `UTC (camera time ${h >= 0 ? '+' : '-'}${Math.abs(h)} h, by Mira MX Spec)`; // FITS cards are ASCII
  for (const k of SHIFT_DATES) {
    if (k === 'DATE-OBS' && dateOnly) continue;
    const st = readStamp(text(k));
    if (!st) continue;
    setCard(item, k, writeStamp({ ...st, sec: st.sec + by(st) }), k === 'DATE-OBS' ? note : undefined);
    changed.push(k);
  }
  const moved = writeStamp({ ...obs, sec: obs.sec + shift });
  if (dateOnly) {
    setCard(item, 'DATE-OBS', moved.slice(0, 10), note);
    changed.push('DATE-OBS');
  }
  // The clock keywords that hold DATE-OBS's time
  const hms = (s) => { const m = CLOCK.exec(s ?? ''); return m ? +m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0) : null; };
  const was = hms(writeStamp(obs).slice(11, 19));
  for (const k of SHIFT_CLOCKS) {
    const c = text(k);
    if (!CLOCK.test(c ?? '') || hms(c) !== was) continue;
    const m = CLOCK.exec(c);
    const t = new Date((obs.sec + shift) * 1000).toISOString().slice(11, m[3] !== undefined ? 19 : 16);
    setCard(item, k, `${t}${m[4] ?? ''}`);
    changed.push(k);
  }
  const mjd = obs.sec / 86400 + 40587;
  for (const [k, add] of SHIFT_DAYS) {
    const v = getCard(item, k);
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v - add - mjd) > 1) continue;
    setCard(item, k, v + shift / 86400);
    changed.push(k);
  }
  const total = shift / 3600;
  item.history.push(`Mira MX Spec: times shifted ${total >= 0 ? '+' : '-'}${Math.abs(total)} h to UTC${evening ? ' (dates of the evening)' : ''}`);
  item.history.push(`Mira MX Spec: DATE-OBS was ${dateOnly ? `${dateObs} ${clock}` : dateObs}`);
  return { shift: total, changed };
}

// ------------------------------------------------------------------ the steps

const yesNo = { yes: 'Yes', no: 'No' };
const SMOOTH_METHODS = Object.fromEntries(Object.entries(SMOOTHERS).filter(([k]) => k !== 'none'));
const CONTINUUM_METHODS = { poly: 'Polynomial', spline: 'Spline', loess: 'LOESS' };
const isBlank = (v) => v === '' || v == null || (typeof v === 'string' && !v.trim());

/** Whether a frame's header says it is calibrated already (then Calibrate leaves it as it is). */
function alreadyCalibrated(item) {
  if (/[BDF]/i.test(String(getCard(item, 'CALSTAT') ?? ''))) return 'CALSTAT';
  return ['ZEROCOR', 'BIASCORR', 'DARKCOR', 'FLATCOR'].find((k) => getCard(item, k) !== undefined) ?? null;
}

/** A wavelength solution's wavelengths for a spectrum: along the slit when it was extracted along a trace of a frame of that size. */
function solutionFor(item, r, from) {
  if (r.sol.nPix !== item.flux.length) throw new Error(`the solution ${from} is for ${r.sol.nPix} pixels and the spectrum has ${item.flux.length}`);
  const along = !!(r.map && item.slitCenter?.length === r.sol.nPix && item.nSpat === r.map.nSpat);
  return { waves: along ? waves2D(r.map, item.slitCenter) : solutionWaves(r.sol), along };
}

/**
 * The steps, in the order the window lists them.
 * kind: the item a step takes ('frame', 'spectrum' or 'any'); makes: what it passes on, when that changes.
 * Parameter types: number, text, select (options: {value: label}), check, file (a master frame or an arc, by name).
 * show(params): whether the field applies to the other choices.
 */
export const BATCH_STEPS = {
  // -------------------------------------------------------- 2-D frames
  calibrate: {
    label: 'Calibrate (bias, dark, flat)', group: 'Frames', kind: 'frame',
    hint: 'Subtract a master bias and dark and divide by a master flat, each chosen as a file (Save masters… in FRAME CALIBRATION makes them). A frame whose header says it is calibrated already (CALSTAT, ZEROCOR…) is left as it is.',
    params: [
      { key: 'bias', label: 'Master bias', type: 'file', value: '' },
      { key: 'dark', label: 'Master dark', type: 'file', value: '' },
      { key: 'scaleDark', label: 'Scale the dark by exposure time', type: 'check', value: true, hint: 'Multiply the dark by the frame’s EXPTIME over the dark’s (when the dark has had the bias taken out, or a bias is given)' },
      { key: 'flat', label: 'Master flat', type: 'file', value: '' },
      { key: 'flatNorm', label: 'The flat is', type: 'select', value: 'asis', options: { asis: 'normalized already (as Save masters… writes it)', dispersion: 'to be normalized along the dispersion', median: 'to be divided by its median' }, show: (p) => !!p.flat },
    ],
    describe: (p) => [p.bias && `bias ${p.bias}`, p.dark && `dark ${p.dark}${p.scaleDark ? ' (scaled)' : ''}`, p.flat && `flat ${p.flat}${p.flatNorm !== 'asis' ? ` (${p.flatNorm === 'median' ? 'by its median' : 'normalized'})` : ''}`].filter(Boolean).join(', ') || 'no masters chosen',
    async run([item], p, ctx) {
      needKind(item, 'frame', 'Calibrate');
      const done = alreadyCalibrated(item);
      if (done) { ctx.note(`calibrated already (${done}), left as it is`); return [item]; }
      const bias = await master(ctx, 'bias', p.bias, item), dark = await master(ctx, 'dark', p.dark, item), flat = await master(ctx, 'flat', p.flat, item);
      if (!bias && !dark && !flat) throw new Error('choose at least one master frame');
      const m = {};
      if (bias) m.bias = bias;
      if (dark) {
        // A dark with its bias still in it: the bias is taken out of it here when one is given, else it is used unscaled
        const hasBias = !/B/i.test(String(getCard(dark, 'CALSTAT') ?? ''));
        let data = dark.data;
        if (hasBias && bias) { data = pixelArray(dark.data).from(dark.data, (v, i) => v - bias.data[i]); }
        const exposure = exposureOf(headerOf(dark));
        m.dark = { ...dark, data, exposure, withBias: !p.scaleDark || (hasBias && !bias) };
      }
      if (flat) {
        flat.norm ??= {};
        if (p.flatNorm === 'asis') m.flat = flat;
        else m.flat = flat.norm[p.flatNorm] ??= { ...flat, data: normalizeFlat(flat, item.dispAxis, p.flatNorm).data };
      }
      const r = calibrateFrame({ ...item, header: headerOf(item) }, m);
      item.data = r.data;
      setCard(item, 'CALSTAT', [bias && 'B', dark && 'D', flat && 'F'].filter(Boolean).join(''), 'calibrations applied: B bias, D dark, F flat');
      item.history.push(`Mira MX Spec: calibrated (${r.steps.join(', ')}) with ${[bias?.name, dark?.name, flat?.name].filter(Boolean).join(', ')}`);
      ctx.note(r.steps.join(', '));
      return [item];
    },
  },
  cosmic: {
    label: 'Remove cosmic rays', group: 'Frames', kind: 'frame',
    hint: 'L.A.Cosmic (van Dokkum 2001), as in COSMIC RAYS: finds cosmic rays by their sharp edges and replaces them with the median of the pixels around. Gain and read noise from the header when left empty.',
    params: [
      { key: 'sigClip', label: 'Detection limit (σ)', type: 'number', value: COSMIC_DEFAULTS.sigClip, min: 1, step: 0.5 },
      { key: 'objLim', label: 'Contrast limit', type: 'number', value: COSMIC_DEFAULTS.objLim, min: 0.5, step: 0.5, hint: '2 for well-sampled lines and stars, about 5 when they are sharp (undersampled)' },
      { key: 'sigFrac', label: 'Neighbor fraction', type: 'number', value: COSMIC_DEFAULTS.sigFrac, min: 0.05, max: 1, step: 0.05 },
      { key: 'iterations', label: 'Passes', type: 'number', value: COSMIC_DEFAULTS.iterations, min: 1, max: 10, step: 1 },
      { key: 'gain', label: 'Gain (e⁻/ADU)', type: 'number', value: '', min: 0, step: 0.1, placeholder: 'from the header' },
      { key: 'readNoise', label: 'Read noise (e⁻)', type: 'number', value: '', min: 0, step: 0.5, placeholder: 'from the header' },
    ],
    describe: (p) => `σ ${p.sigClip}, contrast ${p.objLim}, ${p.iterations} passes`,
    async run([item], p, ctx) {
      needKind(item, 'frame', 'Remove cosmic rays');
      const h = headerOf(item), hn = headerNoise(h);
      const gain = num(p.gain, 0) > 0 ? num(p.gain, 1) : hn.gain ?? 1, readNoise = num(p.readNoise, -1) >= 0 && !isBlank(p.readNoise) ? num(p.readNoise, 5) : hn.readNoise ?? 5;
      const r = laCosmic(item.data, item.width, item.height, { sigClip: num(p.sigClip, 4.5), objLim: num(p.objLim, 2), sigFrac: num(p.sigFrac, 0.3), iterations: num(p.iterations, 4), gain, readNoise, saturation: saturationLevel(h, item.data) });
      item.data = r.data;
      item.history.push(`Mira MX Spec: L.A.Cosmic replaced ${r.pixels} pixels in ${r.groups} cosmic rays (sigclip ${p.sigClip}, objlim ${p.objLim}, gain ${gain}, read noise ${readNoise})`);
      ctx.note(`${r.pixels} pixels in ${r.groups} cosmic rays`);
      return [item];
    },
  },
  extract: {
    label: 'Extract the spectrum', group: 'Frames', kind: 'frame', makes: 'spectrum',
    hint: 'Extract a 1-D spectrum from a long-slit frame, as EXTRACTION does: along a trace fitted to the spectrum, with the sky from bands either side subtracted. Empty Center: the brightest place along the slit in each frame. Whole slit sums the slit with no sky (for arc lamps).',
    params: [
      { key: 'whole', label: 'Whole slit, no sky (arcs)', type: 'check', value: false },
      { key: 'center', label: 'Center (row along the slit)', type: 'number', value: '', min: 1, step: 0.5, placeholder: 'the brightest', show: (p) => !p.whole },
      { key: 'trace', label: 'Trace', type: 'select', value: '2', options: { 0: 'None (straight)', 1: 'Fitted, order 1', 2: 'Fitted, order 2', 3: 'Fitted, order 3' }, show: (p) => !p.whole },
      { key: 'lower', label: 'Aperture below (px)', type: 'number', value: 5, min: 0.5, step: 0.5, show: (p) => !p.whole },
      { key: 'upper', label: 'Aperture above (px)', type: 'number', value: 5, min: 0.5, step: 0.5, show: (p) => !p.whole },
      { key: 'sky', label: 'Sky', type: 'select', value: 'median', options: { none: 'None', median: 'Median of the bands', linear: 'Line fitted across the slit' }, show: (p) => !p.whole },
      { key: 'skyInner', label: 'Sky from (px from center)', type: 'number', value: 10, min: 0, step: 1, show: (p) => !p.whole && p.sky !== 'none' },
      { key: 'skyOuter', label: 'Sky to (px from center)', type: 'number', value: 30, min: 1, step: 1, show: (p) => !p.whole && p.sky !== 'none' },
      { key: 'method', label: 'Extraction', type: 'select', value: 'sum', options: { sum: 'Sum', optimal: 'Optimal (Horne)' }, show: (p) => !p.whole },
      { key: 'keepSky', label: 'Pass on the sky spectrum too (-sky)', type: 'check', value: false, show: (p) => !p.whole && p.sky !== 'none' },
    ],
    describe: (p) => (p.whole ? 'whole slit, no sky' : `${isBlank(p.center) ? 'at the brightest' : `at row ${p.center}`}, −${p.lower}/+${p.upper} px, ${Number(p.trace) ? `trace order ${p.trace}` : 'no trace'}, sky ${p.sky}${p.method === 'optimal' ? ', optimal' : ''}`),
    async run([item], p, ctx) {
      needKind(item, 'frame', 'Extract');
      const h = headerOf(item);
      const frame = { data: item.data, width: item.width, height: item.height, dispAxis: item.dispAxis };
      const nS = nSpatOf(frame), nD = item.dispAxis === 1 ? item.width : item.height;
      const det = detectorFromHeader(h);
      let trace, opts, where;
      if (p.whole) {
        trace = flatTrace(frame, (nS - 1) / 2);
        opts = { lower: nS / 2, upper: nS / 2, sky: 'none', method: 'sum', ...det };
        where = 'the whole slit';
      } else {
        const lower = Math.max(0.5, num(p.lower, 5)), upper = Math.max(0.5, num(p.upper, 5));
        const center = isBlank(p.center) ? quickAperture(spatialProfile(frame)).peak : num(p.center, 1) - 1;
        if (!(center >= 0 && center <= nS - 1)) throw new Error(`the center, row ${fmt(center + 1, 1)}, is off the slit (1 to ${nS})`);
        const order = Number(p.trace) || 0;
        const hw = Math.max(2, Math.min(15, Math.ceil(Math.max(lower, upper))));
        trace = order > 0 ? traceSpectrum(frame, { center, halfWidth: hw, search: Math.max(8, lower + upper), order }) : flatTrace(frame, center);
        const skyInner = Math.max(0, num(p.skyInner, 10));
        opts = { lower, upper, sky: p.sky, skyInner, skyOuter: Math.max(skyInner + 1, num(p.skyOuter, 30)), method: p.method === 'optimal' ? 'optimal' : 'sum', ...det };
        where = `row ${fmt(trace.center[trace.center.length >> 1] + 1, 1)}, −${lower}/+${upper}`;
      }
      const r = extractSpectrum(frame, trace.center, opts);
      const axis = wavelengthAxis(h, nD, item.dispAxis);
      const out = makeSpectrum({ name: item.name, wave: axis.values, flux: r.flux, error: r.error, waveUnit: axis.unit, waveLabel: axis.label, fluxUnit: String(getCard(item, 'BUNIT') ?? '').trim(), cards: item.cards, history: item.history });
      if (axis.unit === 'pixel' || axis.scale === 'pixel') out.waveUnit = 'pixel';
      out.suffix = item.suffix ?? '';
      if (!p.whole) { out.slitCenter = Float64Array.from(trace.center); out.nSpat = nS; }
      out.history.push(`Mira MX Spec: extracted at ${where}${p.whole ? '' : `, sky ${opts.sky}, ${opts.method}`}`);
      ctx.note(`${where}${r.rejected ? `, ${r.rejected} pixels rejected` : ''}`);
      const items = [out];
      if (p.keepSky && !p.whole && opts.sky !== 'none') {
        const sky = cloneItem(out, { flux: Float64Array.from(r.sky), error: null, suffix: `${out.suffix}-sky` });
        sky.history.push('Mira MX Spec: the sky subtracted in the aperture');
        items.push(sky);
      }
      return items;
    },
  },

  // -------------------------------------------------------- Wavelengths
  wavelength: {
    label: 'Wavelength calibration', group: 'Wavelengths', kind: 'spectrum',
    hint: 'Give a spectrum in pixels its wavelengths, from the solution in its own header (WAVESOL) or in an arc saved with its calibration (Save with calibration in header…, in WAVELENGTH CALIBRATION). A long-slit solution gives each spectrum the wavelengths of the rows it was extracted from. A spectrum that has wavelengths already is left as it is.',
    params: [
      { key: 'from', label: 'Solution from', type: 'select', value: 'header', options: { header: 'its own header', arc: 'an arc file' } },
      { key: 'arc', label: 'Arc with its solution', type: 'file', value: '', show: (p) => p.from === 'arc' },
      { key: 'resample', label: 'Resample to an even step', type: 'check', value: false, hint: 'Flux-conserving, to the mean step of the solution: the spectrum is then saved as a 1-D image with CRVAL1 and CDELT1 rather than a table' },
    ],
    describe: (p) => `${p.from === 'arc' ? (p.arc ? `from ${p.arc}` : 'no arc chosen') : 'from its header'}${p.resample ? ', resampled' : ''}`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Wavelength calibration');
      if (item.waveUnit !== 'pixel') { ctx.note(`has wavelengths already (${item.waveUnit})`); return [item]; }
      let r, from;
      if (p.from === 'arc') {
        if (!p.arc) throw new Error('choose the arc');
        const arc = await ctx.file(p.arc);
        if (!arc) throw new Error(`the arc ${p.arc} isn’t in the folder (choose it again)`);
        r = arc.solution !== undefined ? arc.solution : (arc.solution = readSolution(headerOf(arc)));
        from = `in ${p.arc}`;
        if (!r) throw new Error(`${p.arc} has no wavelength solution in its header (WAVESOL)`);
      } else {
        r = readSolution(headerOf(item));
        from = 'in its header';
        if (!r) throw new Error('its header has no wavelength solution (WAVESOL): choose an arc file');
      }
      const { waves, along } = solutionFor(item, r, from);
      item.wave = Float64Array.from(waves);
      item.waveUnit = 'Å'; item.waveLabel = 'Wavelength';
      let what = `order ${r.sol.order}${Number.isFinite(r.sol.rms) ? `, rms ${fmt(r.sol.rms, 4)} Å` : ''}${along ? ', along the slit' : ''}`;
      if (p.resample) {
        const g = evenGrid(item.wave);
        const rs = resampleLinear(item.wave, item.flux, item.error, g);
        item.wave = Float64Array.from(rs.wave); item.flux = Float64Array.from(rs.flux); item.error = rs.error ? Float64Array.from(rs.error) : null;
        what += `, resampled to ${fmt(g.step, 5)} Å steps`;
      }
      item.history.push(`Mira MX Spec: wavelengths from the solution ${from} (${what})`);
      ctx.note(`${fmt(item.wave[0], 2)} – ${fmt(item.wave[item.wave.length - 1], 2)} Å (${what})`);
      return [item];
    },
  },
  barycentric: {
    label: 'Barycentric correction', group: 'Wavelengths', kind: 'spectrum',
    hint: 'Move the wavelengths to the solar system’s barycenter: each is multiplied by 1 + v/c, with v the correction worked out from the header (the time, the target’s RA and Dec, and the site when it is there). Writes SPECSYS = BARYCENT, BARYCORR (km/s) and BJD_TDB. A spectrum whose SPECSYS says it is barycentric or heliocentric already is left as it is.',
    params: [],
    describe: () => 'from the time, target and site in the header',
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Barycentric correction');
      if (item.waveUnit === 'pixel') throw new Error('the spectrum has no wavelengths yet (add Wavelength calibration before it)');
      const b = headerBary(headerOf(item));
      if (b.frame) { ctx.note(`SPECSYS is ${b.frame} already, left as it is`); return [item]; }
      if (!b.ok) throw new Error(b.why);
      const f = 1 + b.bc / C_KMS;
      for (let i = 0; i < item.wave.length; i++) item.wave[i] *= f;
      setCard(item, 'SPECSYS', 'BARYCENT', 'wavelengths are barycentric');
      setCard(item, 'BARYCORR', +b.bc.toFixed(4), '[km/s] barycentric correction applied');
      setCard(item, 'BJD_TDB', +b.bjd.toFixed(6), 'barycentric Julian date of mid-exposure (TDB)');
      item.history.push(`Mira MX Spec: barycentric correction ${b.bc >= 0 ? '+' : ''}${b.bc.toFixed(3)} km/s applied to the wavelengths (mid-exposure ${b.midIso})`);
      ctx.note(`${b.bc >= 0 ? '+' : '−'}${Math.abs(b.bc).toFixed(3)} km/s${b.site ? '' : ' (no site in the header)'}`);
      return [item];
    },
  },
  restFrame: {
    label: 'To the rest frame', group: 'Wavelengths', kind: 'spectrum',
    hint: 'Divide the wavelengths by 1 + z, with z typed, from a velocity (z = v/c), or read from a keyword of each file (such as REDSHIFT or Z).',
    params: [
      { key: 'by', label: 'By', type: 'select', value: 'z', options: { z: 'a redshift z', velocity: 'a velocity (km/s)', keyword: 'the redshift in a keyword' } },
      { key: 'value', label: 'z or velocity', type: 'number', value: 0, step: 0.0001, show: (p) => p.by !== 'keyword' },
      { key: 'keyword', label: 'Keyword', type: 'text', value: 'REDSHIFT', show: (p) => p.by === 'keyword' },
    ],
    describe: (p) => (p.by === 'keyword' ? `z from ${String(p.keyword).toUpperCase()}` : p.by === 'velocity' ? `${p.value} km/s` : `z = ${p.value}`),
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'To the rest frame');
      let z;
      if (p.by === 'keyword') {
        const v = Number(getCard(item, String(p.keyword ?? '').trim()));
        if (!Number.isFinite(v)) throw new Error(`there is no ${String(p.keyword).toUpperCase()} with a number in the header`);
        z = v;
      } else z = p.by === 'velocity' ? num(p.value, 0) / C_KMS : num(p.value, 0);
      if (!(z > -1)) throw new Error('z must be more than −1');
      for (let i = 0; i < item.wave.length; i++) item.wave[i] /= 1 + z;
      item.history.push(`Mira MX Spec: wavelengths divided by 1 + z, z = ${+z.toPrecision(8)} (rest frame)`);
      ctx.note(`z = ${+z.toPrecision(6)}`);
      return [item];
    },
  },
  crop: {
    label: 'Wavelength range', group: 'Wavelengths', kind: 'spectrum',
    hint: 'Keep only the part of the spectrum between two wavelengths (in its own units; an empty end keeps that end).',
    params: [
      { key: 'from', label: 'From', type: 'number', value: '', step: 'any', placeholder: 'the start' },
      { key: 'to', label: 'To', type: 'number', value: '', step: 'any', placeholder: 'the end' },
    ],
    describe: (p) => `${isBlank(p.from) ? 'start' : p.from} to ${isBlank(p.to) ? 'end' : p.to}`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Wavelength range');
      const a = isBlank(p.from) ? -Infinity : Number(p.from), b = isBlank(p.to) ? Infinity : Number(p.to);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const keep = [];
      for (let i = 0; i < item.wave.length; i++) if (item.wave[i] >= lo && item.wave[i] <= hi) keep.push(i);
      if (keep.length < 2) throw new Error(`fewer than 2 points lie between ${p.from || 'the start'} and ${p.to || 'the end'}`);
      const pick = (arr) => (arr ? Float64Array.from(keep, (i) => arr[i]) : arr);
      item.wave = pick(item.wave); item.flux = pick(item.flux); item.error = pick(item.error);
      if (item.slitCenter) item.slitCenter = null;
      item.history.push(`Mira MX Spec: kept ${fmt(item.wave[0], 3)} to ${fmt(item.wave[item.wave.length - 1], 3)} ${item.waveUnit}`);
      ctx.note(`${keep.length} points`);
      return [item];
    },
  },

  // -------------------------------------------------------- Flux
  smooth: {
    label: 'Smooth', group: 'Flux', kind: 'spectrum',
    hint: 'Smooth the flux, as SMOOTHING does (boxcar, Gaussian, Savitzky–Golay, median or LOESS), over a window in pixels; the errors are carried through.',
    params: [
      { key: 'method', label: 'Method', type: 'select', value: 'gaussian', options: SMOOTH_METHODS },
      { key: 'width', label: 'Width (px; Gaussian: FWHM)', type: 'number', value: 5, min: 2, step: 1 },
      { key: 'order', label: 'Polynomial order', type: 'number', value: 2, min: 1, max: 6, step: 1, show: (p) => p.method === 'savgol' },
      { key: 'degree', label: 'Degree', type: 'select', value: '2', options: { 1: '1 (lines)', 2: '2 (parabolas)' }, show: (p) => p.method === 'loess' },
    ],
    describe: (p) => `${SMOOTH_METHODS[p.method] ?? p.method}, ${p.width} px`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Smooth');
      const r = smooth(item.flux, item.error, { method: p.method, width: num(p.width, 5), order: num(p.order, 2), degree: Number(p.degree) || 2 });
      item.flux = Float64Array.from(r.flux); item.error = r.error ? Float64Array.from(r.error) : null;
      item.history.push(`Mira MX Spec: smoothed (${SMOOTH_METHODS[p.method] ?? p.method}, ${p.width} px)`);
      return [item];
    },
  },
  normalize: {
    label: 'Normalize by the continuum', group: 'Flux', kind: 'spectrum',
    hint: 'Fit the continuum, as CONTINUUM does (rejecting the lines above and below it), and divide the flux and its errors by it, so the continuum is 1.',
    params: [
      { key: 'method', label: 'Fit', type: 'select', value: 'spline', options: CONTINUUM_METHODS },
      { key: 'order', label: 'Order (spline: pieces)', type: 'number', value: 5, min: 0, max: 30, step: 1, show: (p) => p.method !== 'loess' },
      { key: 'span', label: 'Span (fraction of the points)', type: 'number', value: 0.3, min: 0.02, max: 1, step: 0.05, show: (p) => p.method === 'loess' },
      { key: 'low', label: 'Reject below (σ)', type: 'number', value: 2, min: 0.5, step: 0.5 },
      { key: 'high', label: 'Reject above (σ)', type: 'number', value: 3, min: 0.5, step: 0.5 },
    ],
    describe: (p) => `${CONTINUUM_METHODS[p.method] ?? p.method}${p.method === 'loess' ? `, span ${p.span}` : `, order ${p.order}`}, −${p.low}/+${p.high} σ`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Normalize');
      const f = fitContinuum(item.wave, item.flux, { method: p.method, order: num(p.order, 5), span: num(p.span, 0.3), low: num(p.low, 2), high: num(p.high, 3) });
      let bad = 0;
      for (let i = 0; i < item.flux.length; i++) {
        const c = f.continuum[i];
        if (!(Math.abs(c) > 0) || !Number.isFinite(c)) { item.flux[i] = NaN; if (item.error) item.error[i] = NaN; bad++; continue; }
        item.flux[i] /= c;
        if (item.error) item.error[i] /= Math.abs(c);
      }
      item.fluxUnit = '';
      item.history.push(`Mira MX Spec: normalized by a ${CONTINUUM_METHODS[p.method]?.toLowerCase() ?? p.method} continuum (rms ${fmt(f.rms, 4)})`);
      ctx.note(`continuum rms ${fmt(f.rms, 4)}${bad ? `, ${bad} points with no continuum blanked` : ''}`);
      return [item];
    },
  },
  scale: {
    label: 'Scale the flux', group: 'Flux', kind: 'spectrum',
    hint: 'Divide the flux (and its errors) by the exposure time (EXPTIME) or by its median, or multiply it by a number.',
    params: [
      { key: 'by', label: 'Do', type: 'select', value: 'exptime', options: { exptime: 'Divide by the exposure time', median: 'Divide by the median', factor: 'Multiply by a number' } },
      { key: 'factor', label: 'Number', type: 'number', value: 1, step: 'any', show: (p) => p.by === 'factor' },
    ],
    describe: (p) => (p.by === 'factor' ? `× ${p.factor}` : p.by === 'median' ? '÷ median' : '÷ EXPTIME'),
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Scale the flux');
      let k, what;
      if (p.by === 'exptime') {
        const t = exposureOf(headerOf(item));
        if (!(t > 0)) throw new Error('the header has no exposure time (EXPTIME)');
        k = 1 / t; what = `divided by the exposure time, ${t} s`;
        if (item.fluxUnit && !/\/s$/.test(item.fluxUnit)) item.fluxUnit = `${item.fluxUnit}/s`;
      } else if (p.by === 'median') {
        const m = median(item.flux);
        if (!(Math.abs(m) > 0)) throw new Error('the median flux is 0');
        k = 1 / m; what = `divided by its median, ${+m.toPrecision(6)}`;
        item.fluxUnit = '';
      } else { k = num(p.factor, 1); what = `multiplied by ${k}`; }
      for (let i = 0; i < item.flux.length; i++) { item.flux[i] *= k; if (item.error) item.error[i] *= Math.abs(k); }
      item.history.push(`Mira MX Spec: flux ${what}`);
      return [item];
    },
  },

  fluxcal: {
    label: 'Flux calibration', group: 'Flux', kind: 'spectrum',
    hint: 'Turn counts into flux (erg cm⁻² s⁻¹ Å⁻¹) with a response made in FLUX CALIBRATION and saved: each spectrum is divided by its exposure time (EXPTIME) and the response, and corrected for the extinction at its airmass (AIRMASS) with the model of the atmosphere for the site’s height.',
    params: [
      { key: 'response', label: 'Response', type: 'file', value: '' },
      { key: 'extinction', label: 'Correct for the extinction', type: 'check', value: true },
      { key: 'height', label: 'Site height (m)', type: 'number', value: '', step: 'any', placeholder: 'header', show: (p) => p.extinction },
    ],
    describe: (p) => `${p.response ? `with ${p.response}` : 'no response chosen'}${p.extinction ? ', extinction corrected' : ''}`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Flux calibration');
      if (!p.response) throw new Error('choose the response (make it in FLUX CALIBRATION and save it)');
      const resp = await ctx.file(p.response);
      if (!resp || resp.kind !== 'spectrum') throw new Error(`the response ${p.response} isn’t in the folder (choose it again)`);
      const f = observingFacts(headerOf(item));
      const notes = [];
      if (!f.exptime) notes.push('no EXPTIME: 1 s used');
      if (!f.airmass && p.extinction) notes.push('no AIRMASS: 1 used');
      const height = isBlank(p.height) ? f.height ?? 0 : num(p.height, 0);
      const c = applyResponse(item, resp, { exptime: f.exptime ?? 1, airmass: f.airmass ?? 1, extinction: !!p.extinction, ext: { height } });
      item.flux = c.flux; item.error = c.error;
      item.fluxUnit = 'erg/cm2/s/Angstrom';
      setCard(item, 'BUNIT', 'erg/cm2/s/Angstrom', 'flux unit');
      setCard(item, 'FLUXCAL', 'T', 'flux calibrated');
      setCard(item, 'RESPONSE', String(p.response).slice(0, 68), 'flux calibration response');
      item.history.push(`Mira MX Spec: flux calibrated with ${p.response} (exposure ${f.exptime ?? 1} s, airmass ${fmt(f.airmass ?? 1, 4)}${p.extinction ? `, extinction model for ${Math.round(height)} m` : ', no extinction correction'})`);
      ctx.note([`airmass ${fmt(f.airmass ?? 1, 4)}`, ...notes, c.blank ? `${c.blank} points outside the response blanked` : ''].filter(Boolean).join(', '));
      return [item];
    },
  },
  telluric: {
    label: 'Telluric correction', group: 'Flux', kind: 'spectrum',
    hint: 'Divide out the absorption bands of the atmosphere (O₂, water) with a telluric standard (a hot star, or a transmission spectrum): its spectrum over its continuum in the bands, shifted to line up with each spectrum’s telluric lines, and deepened by the ratio of the airmasses.',
    params: [
      { key: 'standard', label: 'Telluric standard', type: 'file', value: '' },
      { key: 'normalized', label: 'It is a transmission (normalized)', type: 'check', value: false },
      { key: 'shift', label: 'Find the shift', type: 'check', value: true },
      { key: 'depth', label: 'Depth', type: 'select', value: 'airmass', options: { airmass: 'from the airmasses', fit: 'found from the lines', typed: 'as typed' } },
      { key: 'power', label: 'Depth (power)', type: 'number', value: 1, min: 0.1, max: 5, step: 0.05, show: (p) => p.depth === 'typed' },
    ],
    describe: (p) => `${p.standard ? `with ${p.standard}` : 'no standard chosen'}, depth ${p.depth === 'typed' ? p.power : p.depth === 'fit' ? 'found' : 'from the airmasses'}`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Telluric correction');
      if (!p.standard) throw new Error('choose the telluric standard');
      const std = await ctx.file(p.standard);
      if (!std || std.kind !== 'spectrum') throw new Error(`the telluric standard ${p.standard} isn’t in the folder (choose it again)`);
      const key = p.normalized ? 'transN' : 'trans';
      const T = std[key] ?? (std[key] = telluricTransmission(std, { normalized: !!p.normalized }));
      let power = num(p.power, 1), how = 'as typed';
      if (p.depth === 'airmass') {
        const x = observingFacts(headerOf(item)).airmass, xs = observingFacts(headerOf(std)).airmass;
        if (x && xs) { power = x / xs; how = `airmass ${fmt(x, 4)} / ${fmt(xs, 4)}`; } else { power = 1; how = 'no AIRMASS, 1 used'; }
      } else if (p.depth === 'fit') how = 'found';
      const r = telluricCorrect(item, T, { auto: !!p.shift, fitDepth: p.depth === 'fit', power, shift: 0 });
      item.flux = r.flux; item.error = r.error;
      setCard(item, 'TELLURIC', String(p.standard).slice(0, 68), 'telluric standard divided out');
      setCard(item, 'TELLSHFT', +r.shift.toFixed(4), '[Angstrom] shift of the transmission');
      setCard(item, 'TELLPOW', +r.power.toFixed(4), 'power of the transmission (depth)');
      item.history.push(`Mira MX Spec: telluric bands divided by ${p.standard} (shift ${r.shift.toFixed(3)} A, depth ${r.power.toFixed(3)}, ${how})`);
      ctx.note(`shift ${r.shift.toFixed(3)} Å, depth ${r.power.toFixed(3)} (${how})`);
      return [item];
    },
  },

  // -------------------------------------------------------- Header
  header: {
    label: 'Header keyword', group: 'Header', kind: 'any',
    hint: 'Set or delete a keyword, or add a HISTORY or COMMENT line. {name}, {base} and {KEYWORD} in the value are replaced by the file’s name, its name without extension, or another keyword’s value.',
    params: [
      { key: 'action', label: 'Do', type: 'select', value: 'set', options: { set: 'Set a keyword', delete: 'Delete a keyword', history: 'Add HISTORY', comment: 'Add COMMENT' } },
      { key: 'keyword', label: 'Keyword', type: 'text', value: 'OBJECT', show: (p) => p.action === 'set' || p.action === 'delete' },
      { key: 'value', label: 'Value or text', type: 'text', value: '', show: (p) => p.action !== 'delete' },
      { key: 'comment', label: 'Comment', type: 'text', value: '', show: (p) => p.action === 'set' },
    ],
    describe: (p) => (p.action === 'delete' ? `delete ${p.keyword}` : p.action === 'set' ? `${String(p.keyword).toUpperCase()} = ${p.value}` : `${p.action.toUpperCase()} ${p.value}`),
    async run([item], p) {
      const key = String(p.keyword ?? '').trim().toUpperCase();
      if ((p.action === 'set' || p.action === 'delete') && !/^[A-Z0-9_-]{1,8}$/.test(key)) throw new Error(`“${p.keyword}” isn’t a FITS keyword (1 to 8 letters, digits, - or _)`);
      if ((p.action === 'set' || p.action === 'delete') && STRUCTURE.test(key)) throw new Error(`${key} describes the file’s structure and is written by Mira MX Spec`);
      const text = fillPlaceholders(p.value, item);
      if (p.action === 'delete') deleteCard(item, key);
      else if (p.action === 'set') setCard(item, key, typedValue(text), fillPlaceholders(p.comment, item));
      else for (let i = 0; i < Math.max(1, text.length); i += 70) item.cards.push([p.action === 'comment' ? 'COMMENT' : 'HISTORY', undefined, text.slice(i, i + 70)]);
      return [item];
    },
  },
  timeShift: {
    label: 'Shift the time', group: 'Header', kind: 'any',
    hint: 'For cameras that wrote the local time, not UTC: adds hours to DATE-OBS, and to DATE-BEG, DATE-AVG, DATE-END, TIME-OBS and MJD-OBS when they hold the same clock’s time. The old DATE-OBS goes into a HISTORY line.',
    params: [
      { key: 'hours', label: 'Hours to add', type: 'number', value: 7, min: -48, max: 48, step: 0.25, hint: 'UTC minus the camera’s time: 7 for Arizona (MST), 5 for US Eastern Standard Time, −1 for Central European Time' },
      { key: 'evening', label: 'Dates are the evening’s', type: 'check', value: false, hint: 'For software that kept the date the night began: a time before noon gets a day more' },
    ],
    describe: (p) => `${Number(p.hours) >= 0 ? '+' : '−'}${Math.abs(Number(p.hours))} h${p.evening ? ', dates of the evening' : ''}`,
    async run([item], p) {
      shiftTimes(item, p.hours, { evening: !!p.evening });
      return [item];
    },
  },

  // -------------------------------------------------------- Measure
  stats: {
    label: 'Statistics and S/N', group: 'Measure', kind: 'spectrum', table: 'statistics',
    hint: 'One row per spectrum in statistics.csv: the median, mean, σ (3σ clipped), minimum and maximum of the flux, and the signal-to-noise ratio (the median over the noise from the data, DER_SNR), over the whole spectrum or a range, with the keywords you list.',
    params: [
      { key: 'from', label: 'From', type: 'number', value: '', step: 'any', placeholder: 'the start' },
      { key: 'to', label: 'To', type: 'number', value: '', step: 'any', placeholder: 'the end' },
      { key: 'keywords', label: 'Keywords', type: 'text', value: 'OBJECT DATE-OBS EXPTIME', hint: 'Keywords whose values go into the table, separated by spaces' },
    ],
    describe: (p) => `${isBlank(p.from) && isBlank(p.to) ? 'whole spectrum' : `${isBlank(p.from) ? 'start' : p.from} to ${isBlank(p.to) ? 'end' : p.to}`}${p.keywords ? `; ${p.keywords}` : ''}`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Statistics');
      const s = spectrumStatistics(item, isBlank(p.from) ? null : p.from, isBlank(p.to) ? null : p.to);
      ctx.table('statistics').push({ file: rowName(item), ...keywordColumns(item, p.keywords), from: fmt(s.from, 4), to: fmt(s.to, 4), points: s.points, median: fmt(s.median, 6), mean: fmt(s.mean, 6), sigma: fmt(s.sigma, 6), min: fmt(s.min, 6), max: fmt(s.max, 6), noise: fmt(s.noise, 6), snr: fmt(s.snr, 1) });
      ctx.note(`median ${+s.median.toPrecision(5)}, S/N ${fmt(s.snr, 1)}`);
      return [item];
    },
  },
  line: {
    label: 'Measure a line', group: 'Measure', kind: 'spectrum', table: 'lines',
    hint: 'One row per spectrum in lines.csv: the line between two wavelengths measured as LINE MEASUREMENT does (center, flux, equivalent width, FWHM, and a Gaussian fit), the continuum a straight line between the window’s ends. With a rest wavelength, its velocity too, barycentric when asked and the header allows.',
    params: [
      { key: 'from', label: 'From', type: 'number', value: 6555, step: 'any' },
      { key: 'to', label: 'To', type: 'number', value: 6570, step: 'any' },
      { key: 'rest', label: 'Rest wavelength', type: 'number', value: '', step: 'any', placeholder: 'none' },
      { key: 'bary', label: 'Barycentric velocity', type: 'check', value: false, show: (p) => !isBlank(p.rest), hint: 'Add the barycentric correction worked out from the header (unless SPECSYS says the wavelengths are barycentric already)' },
      { key: 'gaussian', label: 'Fit a Gaussian', type: 'select', value: 'yes', options: yesNo },
      { key: 'keywords', label: 'Keywords', type: 'text', value: 'OBJECT DATE-OBS', hint: 'Keywords whose values go into the table, separated by spaces' },
    ],
    describe: (p) => `${p.from} to ${p.to}${isBlank(p.rest) ? '' : `, rest ${p.rest}${p.bary ? ', barycentric' : ''}`}`,
    async run([item], p, ctx) {
      needKind(item, 'spectrum', 'Measure a line');
      const m = measureLine(item.wave, item.flux, item.error, null, num(p.from, NaN), num(p.to, NaN), { gaussian: p.gaussian !== 'no' });
      if (!m) throw new Error(`fewer than 3 points lie between ${p.from} and ${p.to}`);
      const g = m.gauss;
      const row = {
        file: rowName(item), ...keywordColumns(item, p.keywords), from: m.x0, to: m.x1, kind: m.kind,
        center: fmt(m.center, 4), flux: +m.flux.toPrecision(6), flux_error: Number.isFinite(m.fluxErr) ? +m.fluxErr.toPrecision(3) : '',
        ew: fmt(m.ew, 4), ew_error: fmt(m.ewErr, 4), fwhm: fmt(m.fwhm, 4), continuum: Number.isFinite(m.continuum) ? +m.continuum.toPrecision(6) : '',
      };
      if (g) Object.assign(row, { gauss_center: fmt(g.center, 4), gauss_center_error: fmt(g.centerErr, 4), gauss_fwhm: fmt(g.fwhm, 4), gauss_flux: +g.flux.toPrecision(6), gauss_ew: fmt(g.ew, 4) });
      const rest = num(p.rest, NaN);
      if (rest > 0) {
        const c = g && Number.isFinite(g.center) ? g.center : m.center;
        let v = velocity(c, rest);
        row.velocity = fmt(v, 3);
        if (p.bary) {
          const b = headerBary(headerOf(item));
          if (b.ok && !b.frame) { row.barycorr = fmt(b.bc, 3); v = ((1 + v / C_KMS) * (1 + b.bc / C_KMS) - 1) * C_KMS; row.velocity_bary = fmt(v, 3); }
          else row.velocity_bary = '';
          if (!b.ok) ctx.note(`no barycentric correction: ${b.why}`);
        }
      }
      ctx.table('lines').push(row);
      ctx.note(`center ${fmt(row.gauss_center ?? m.center, 3)}, EW ${fmt(m.ew, 3)}${row.velocity !== undefined ? `, v ${row.velocity_bary || row.velocity} km/s` : ''}`);
      return [item];
    },
  },
  baryTable: {
    label: 'Barycentric correction (table)', group: 'Measure', kind: 'any', table: 'barycentric',
    hint: 'One row per file in barycentric.csv: the barycentric correction (km/s) and the BJD (TDB) of mid-exposure from its header, without changing the wavelengths, with the keywords you list.',
    params: [
      { key: 'keywords', label: 'Keywords', type: 'text', value: 'OBJECT DATE-OBS EXPTIME', hint: 'Keywords whose values go into the table, separated by spaces' },
    ],
    describe: (p) => (p.keywords ? `with ${p.keywords}` : 'correction and BJD'),
    async run([item], p, ctx) {
      const b = headerBary(headerOf(item));
      const row = { file: rowName(item), ...keywordColumns(item, p.keywords) };
      if (b.ok) Object.assign(row, { mid_utc: b.midIso, bjd_tdb: +b.bjd.toFixed(6), barycorr: fmt(b.bc, 4), specsys: b.frame ?? '', site: b.site ? 'header' : 'none (Earth’s center)', note: b.frame ? `already ${b.frame}` : '' });
      else Object.assign(row, { mid_utc: '', bjd_tdb: '', barycorr: '', specsys: b.frame ?? '', site: '', note: b.why });
      ctx.table('barycentric').push(row);
      ctx.note(b.ok ? `${b.bc >= 0 ? '+' : '−'}${Math.abs(b.bc).toFixed(3)} km/s` : b.why);
      return [item];
    },
  },

  // -------------------------------------------------------- Output
  save: {
    label: 'Save', group: 'Output', kind: 'any',
    hint: 'Write the spectrum (or frame) as it is at this point: FITS as Save writes it (a 1-D image with its wavelength scale when the steps are even, else a binary table), always a binary table, or CSV text. A 2-D frame is saved as a FITS image.',
    params: [
      { key: 'format', label: 'As', type: 'select', value: 'fits', options: { fits: 'FITS', table: 'FITS binary table', csv: 'CSV text' } },
      { key: 'add', label: 'Add to the name', type: 'text', value: '', placeholder: 'nothing', hint: 'Text added to this step’s file names, after the batch’s own (for saving at several stages)' },
    ],
    describe: (p) => ({ fits: 'FITS', table: 'FITS binary table', csv: 'CSV' }[p.format] ?? p.format) + (p.add ? `, name + ${p.add}` : ''),
    async run(items, p, ctx) {
      for (const item of items) {
        const csv = p.format === 'csv' && item.kind === 'spectrum';
        const name = outputName(item, `${ctx.add}${p.add ?? ''}`, csv ? '.csv' : '.fits');
        const out = cloneItem(item);
        out.history.push(`Saved by a Mira MX Spec batch ${new Date().toISOString().slice(0, 19)}`);
        const bytes = csv ? new TextEncoder().encode(itemCSV(out)) : itemBytes(out, { table: p.format === 'table' });
        const saved = await ctx.write(name, bytes);
        ctx.note(`saved ${saved ?? name}${p.format === 'csv' && !csv ? ' (a frame: as FITS)' : ''}`);
      }
      return items;
    },
  },
  open: {
    label: 'Show in Mira MX Spec', group: 'Output', kind: 'any',
    hint: 'Add the spectrum as it is at this point to the Spectra list (or open the frame), to look at it with the others (for a few files at a time: each one uses memory).',
    params: [],
    describe: () => 'add to the Spectra list',
    async run(items, p, ctx) {
      if (!ctx.open) throw new Error('spectra can’t be shown from here');
      for (const item of items) await ctx.open(itemBytes(item), outputName(item, ctx.add, '.fits'), item);
      return items;
    },
  },
};

/** The name of a file in a table: its file, with the suffix of a step that made several of it. */
const rowName = (item) => (item.suffix ? outputName(item, '', '.fits') : item.name);

export const BATCH_GROUPS = ['Frames', 'Wavelengths', 'Flux', 'Header', 'Measure', 'Output'];

// ------------------------------------------------------------------ pipelines

/** A step with every parameter at its default (and any given). */
export function newStep(op, params = {}) {
  const def = BATCH_STEPS[op];
  if (!def) throw new Error(`There is no batch step “${op}”.`);
  return { op, on: true, params: { ...Object.fromEntries(def.params.map((q) => [q.key, q.value])), ...params } };
}

/** The default pipeline: save each spectrum as FITS. */
export const defaultPipeline = () => ({
  name: 'New batch',
  steps: [newStep('save')],
  input: { pattern: '*', keyword: '', value: '', watch: false },
  output: { folder: DEFAULT_OUTPUT_FOLDER, add: '' },
});

/** The visible parameters of a step (those whose show() allows them). */
export const visibleParams = (step) => (BATCH_STEPS[step.op]?.params ?? []).filter((q) => !q.show || q.show(step.params));

/** One line describing a step's settings. */
export function describeStep(step) {
  const def = BATCH_STEPS[step.op];
  if (!def) return step.op;
  try { return def.describe(step.params); } catch { return ''; }
}

/** The names of the files a pipeline's steps read (master frames, arcs), to leave out of the files it runs on. */
export function pipelineFiles(pipeline) {
  const out = [];
  for (const s of pipeline.steps) for (const q of visibleParams(s)) if (q.type === 'file' && s.params[q.key]) out.push(s.params[q.key]);
  return [...new Set(out)];
}

/** Problems that would stop a pipeline running: an empty pipeline, nothing written or measured, steps out of order, a step with no masters. */
export function pipelineProblems(pipeline) {
  const steps = pipeline.steps.filter((s) => s.on);
  const out = [];
  if (!steps.length) out.push('The batch has no steps (or none checked).');
  for (const s of pipeline.steps) if (!BATCH_STEPS[s.op]) out.push(`Unknown step “${s.op}”.`);
  if (steps.length && !steps.some((s) => ['save', 'open'].includes(s.op) || BATCH_STEPS[s.op]?.table)) out.push('Nothing is saved, shown or measured: add a Save step (or a measurement) at the end.');
  const saves = steps.filter((s) => s.op === 'save').map((s) => `${s.params.format === 'csv' ? 'csv' : 'fits'}|${s.params.add ?? ''}`);
  if (new Set(saves).size < saves.length) out.push('Two Save steps would write the same file names: give one of them something to add to the name.');
  // The frame steps must come before Extract, which makes the spectrum
  const ex = steps.findIndex((s) => s.op === 'extract');
  if (ex >= 0) {
    const late = steps.slice(ex + 1).filter((s) => BATCH_STEPS[s.op]?.kind === 'frame');
    if (late.length) out.push(`${late.map((s) => BATCH_STEPS[s.op].label).join(', ')} works on 2-D frames: move it before Extract the spectrum.`);
    if (steps.filter((s) => s.op === 'extract').length > 1) out.push('There are two Extract steps: a frame is extracted once.');
  }
  for (const s of steps) {
    if (s.op === 'calibrate' && !s.params.bias && !s.params.dark && !s.params.flat) out.push('Calibrate: choose at least one master frame.');
    if (s.op === 'wavelength' && s.params.from === 'arc' && !s.params.arc) out.push('Wavelength calibration: choose the arc with its solution.');
    if (s.op === 'line' && !(Number.isFinite(Number(s.params.from)) && Number.isFinite(Number(s.params.to)) && !isBlank(s.params.from) && !isBlank(s.params.to))) out.push('Measure a line: type the wavelengths the line lies between.');
    if (s.op === 'header' && s.params.action === 'set' && !String(s.params.value ?? '').trim()) out.push(`Header keyword: type the value of ${String(s.params.keyword || 'the keyword').toUpperCase()} (or choose Delete a keyword).`);
    if (s.op === 'header' && s.params.action !== 'set' && s.params.action !== 'delete' && !String(s.params.value ?? '').trim()) out.push('Header keyword: type the text of the line.');
  }
  return out;
}

/** The text of a pipeline file (.mirabatch): JSON, with the version. Master frames and arcs are kept by name only. */
export function formatPipeline(pipeline) {
  return JSON.stringify({ mira: 'batch', program: 'Mira MX Spec', version: BATCH_FILE_VERSION, saved: new Date().toISOString(), ...pipeline }, null, 2) + '\n';
}

/** Read a pipeline file: unknown steps and parameters are reported and left out (a Mira MX batch, of images, has steps Spec doesn't). */
export function parsePipeline(text) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('This isn’t a batch file (it isn’t JSON).'); }
  if (!j || j.mira !== 'batch' || !Array.isArray(j.steps)) throw new Error('This isn’t a Mira batch file.');
  if (j.version > BATCH_FILE_VERSION) throw new Error('This batch file was saved by a newer Mira MX Spec.');
  const warnings = [];
  const base = defaultPipeline();
  const steps = [];
  const fromMX = j.program !== 'Mira MX Spec';
  for (const s of j.steps) {
    if (!BATCH_STEPS[s?.op]) { warnings.push(`Step “${s?.op}” is not one of Mira MX Spec’s and was left out.`); continue; }
    const keys = new Set(BATCH_STEPS[s.op].params.map((q) => q.key));
    const params = {};
    for (const [k, v] of Object.entries(s.params ?? {})) { if (keys.has(k)) params[k] = v; else warnings.push(`${BATCH_STEPS[s.op].label}: “${k}” is not a setting and was left out.`); }
    steps.push({ ...newStep(s.op, params), on: s.on !== false });
  }
  if (fromMX && warnings.length) warnings.unshift('This batch was made by Mira MX, for images.');
  return {
    pipeline: { name: String(j.name ?? base.name).slice(0, 80), steps, input: { ...base.input, ...(j.input ?? {}) }, output: { ...base.output, ...(j.output ?? {}) } },
    warnings,
  };
}

/** Whether a file name matches a pattern of * and ? wildcards (several separated by spaces or ;), ignoring case. */
export function nameMatches(name, pattern) {
  const pats = String(pattern ?? '').split(/[\s;]+/).filter(Boolean);
  if (!pats.length) return true;
  return pats.some((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i').test(name));
}

/** Whether an item passes the keyword condition (KEY = value, ignoring case and spaces; empty value: the keyword is present). */
export function keywordMatches(item, keyword, value) {
  const k = String(keyword ?? '').trim();
  if (!k) return true;
  const v = getCard(item, k);
  if (v === undefined) return false;
  const want = String(value ?? '').trim();
  if (!want) return true;
  return want.split(/\s*[|,]\s*/).some((w) => String(v).trim().toLowerCase() === w.toLowerCase());
}

/** Rows as CSV (columns from every row, in order of first appearance). */
export function toCSV(rows) {
  const cols = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
}

/**
 * Run a pipeline on a list of sources.
 * @param {object} pipeline
 * @param {{name: string, read: () => Promise<object>}[]} sources
 * @param {object} env
 * @param {(name: string, bytes: Uint8Array) => Promise<string|void>} env.write  write a file into the output folder (resolves to the name written)
 * @param {(bytes: Uint8Array, name: string, item: object) => Promise<void>} [env.open]  show a spectrum in Mira MX Spec
 * @param {(name: string) => Promise<object|null>} [env.file]  a master frame or an arc by name, as an item
 * @param {(line: string, kind?: string) => void} [env.log]
 * @param {(done: number, total: number, name: string) => void} [env.progress]
 * @param {() => boolean} [env.canceled]
 * @returns {Promise<{done: number, failed: number, skipped: number, stopped: boolean, tables: Record<string, object[]>, seconds: number}>}
 */
export async function runPipeline(pipeline, sources, env) {
  const t0 = Date.now();
  const log = env.log ?? (() => {});
  const canceled = env.canceled ?? (() => false);
  const steps = pipeline.steps.filter((s) => s.on && BATCH_STEPS[s.op]);
  const tables = {};
  const files = new Map();
  const add = String(pipeline.output?.add ?? '');
  let done = 0, failed = 0, skipped = 0;
  const ctxBase = {
    add,
    table: (name) => (tables[name] ??= []),
    write: env.write,
    open: env.open,
    canceled,
    writeText: (name, text) => env.write(name, new TextEncoder().encode(text)),
    file: async (name) => {
      if (!files.has(name)) files.set(name, env.file ? env.file(name) : Promise.resolve(null));
      return files.get(name);
    },
  };
  // (sources: a list, or an async iterable that yields the files as they come, as when watching a folder: Live processing)
  const total = Array.isArray(sources) ? sources.length : null;
  let i = -1;
  for await (const src of sources) {
    i++;
    if (canceled()) break;
    env.progress?.(i, total, src.name);
    let items;
    try {
      items = [await src.read()];
    } catch (err) {
      failed++; log(`${src.name}: could not be read (${err.message ?? err}).`, 'error');
      continue;
    }
    if (!keywordMatches(items[0], pipeline.input?.keyword, pipeline.input?.value)) {
      skipped++; log(`${src.name}: skipped (${String(pipeline.input.keyword).toUpperCase()} ${pipeline.input.value ? `isn’t ${pipeline.input.value}` : 'is missing'}).`);
      continue;
    }
    const notes = [];
    let k = 0;
    try {
      for (k = 0; k < steps.length; k++) {
        if (canceled()) throw Object.assign(new Error('stopped'), { stopped: true });
        const s = steps[k], def = BATCH_STEPS[s.op];
        const out = [];
        for (const it of items) {
          const got = await def.run([it], s.params, { ...ctxBase, note: (t) => notes.push(`${def.label.replace(/ \(.*\)$/, '')}: ${t}`) });
          out.push(...got);
        }
        items = out;
        await new Promise((r) => setTimeout(r, 0));
      }
      done++;
      log(`${src.name}${items[0]?.note ? ` (${items[0].note})` : ''}: ${notes.join('; ') || 'done'}.`, 'ok');
    } catch (err) {
      if (err.stopped) break;
      failed++;
      log(`${src.name}: ${BATCH_STEPS[steps[k]?.op]?.label ?? 'step'} failed: ${err.message ?? err}.`, 'error');
    }
  }
  const stopped = canceled();
  for (const [name, rows] of Object.entries(tables)) {
    if (!rows.length) continue;
    try { const saved = await ctxBase.writeText(`${name}.csv`, toCSV(rows)); log(`Table ${saved ?? `${name}.csv`}: ${rows.length} row${rows.length === 1 ? '' : 's'}.`, 'ok'); }
    catch (err) { log(`The table ${name}.csv could not be written: ${err.message ?? err}.`, 'error'); }
  }
  if (total != null) env.progress?.(total, total, '');
  return { done, failed, skipped, stopped, tables, seconds: (Date.now() - t0) / 1000 };
}

/** The log of a run, as the text file batch-log.txt. */
export function batchLogText(pipeline, lines, { folder = '', when = new Date() } = {}) {
  const head = [
    `Mira MX Spec batch: ${pipeline.name}`,
    `Run ${when.toISOString().slice(0, 19).replace('T', ' ')} UTC${folder ? ` on ${folder}` : ''}`,
    'Steps:',
    ...pipeline.steps.filter((s) => s.on).map((s, i) => `  ${i + 1}. ${BATCH_STEPS[s.op]?.label ?? s.op}: ${describeStep(s)}`),
    '',
  ];
  return [...head, ...lines].join('\n') + '\n';
}

// ------------------------------------------------------------------ as a script

const jsValue = (v) => JSON.stringify(v);

/** A script (JavaScript, for the Script window) that does what the pipeline does. */
export function pipelineToScript(pipeline) {
  const steps = pipeline.steps.filter((s) => s.on && BATCH_STEPS[s.op]);
  const tables = [...new Set(steps.map((s) => BATCH_STEPS[s.op].table).filter(Boolean))];
  const watch = !!pipeline.input?.watch;
  const L = [];
  L.push(`// ${pipeline.name}: made from a batch on ${new Date().toISOString().slice(0, 10)}.`);
  L.push(watch
    ? '// Choose the folder in the Script window, then Run: each new file saved into it is processed as it arrives, until Stop.'
    : '// Choose the folder in the Script window, then Run. Results go into its output folder.');
  // The files the steps read (master frames, arcs), read once before the loop
  const vars = new Map();
  for (const s of steps) {
    for (const q of visibleParams(s)) {
      const f = q.type === 'file' ? s.params[q.key] : '';
      if (!f || vars.has(f)) continue;
      const v = `${q.key.replace(/[^A-Za-z0-9]/g, '')}${vars.size + 1}`;
      vars.set(f, v);
      L.push(`const ${v} = await mira.read(${jsValue(f)}); // ${q.label.toLowerCase()}, in the folder`);
    }
  }
  const skip = pipelineFiles(pipeline);
  if (tables.length && !watch) L.push(`const tables = { ${tables.map((t) => `${jsValue(t)}: []`).join(', ')} };`);
  const pattern = pipeline.input?.pattern && pipeline.input.pattern !== '*' ? jsValue(pipeline.input.pattern) : '';
  // The steps for one file (in a loop over the files, or in mira.watch for each new one)
  const B = [];
  const next = watch ? 'return' : 'continue';
  if (watch && skip.length) B.push(`  if (${jsValue(skip)}.includes(name)) return;`);
  B.push(watch ? '  let items = [item];' : '  let items = [await mira.read(name)];');
  if (pipeline.input?.keyword) {
    const vals = String(pipeline.input.value ?? '').split(/\s*[|,]\s*/).filter(Boolean).map((v) => v.toLowerCase());
    B.push(`  const key = items[0].header[${jsValue(String(pipeline.input.keyword).toUpperCase())}];`);
    B.push(vals.length ? `  if (key === undefined || !${jsValue(vals)}.includes(String(key).trim().toLowerCase())) ${next};` : `  if (key === undefined) ${next};`);
  }
  const add = String(pipeline.output?.add ?? '');
  for (const s of steps) {
    const def = BATCH_STEPS[s.op];
    const params = { ...s.params };
    for (const q of def.params) if (q.type === 'file' && params[q.key] && vars.has(params[q.key])) params[q.key] = `@@${vars.get(params[q.key])}@@`;
    const p = jsValue(params).replace(/"@@([A-Za-z0-9]+)@@"/g, '$1');
    if (s.op === 'save') {
      B.push(`  for (const it of items) await mira.save(it, ${jsValue({ format: params.format, add: add + (params.add ?? '') })});`);
    } else if (s.op === 'open') {
      B.push('  for (const it of items) await mira.add(it);');
    } else if (def.table && watch) {
      // (a watch never finishes, so each file's rows go into a table of its own)
      B.push(`  for (const it of items) await mira.writeTable(${jsValue(`${def.table}-`)} + name.replace(/\\.[^.]+$/, '') + '.csv', await mira.measure(${jsValue(s.op)}, it, ${p}));`);
    } else if (def.table) {
      B.push(`  for (const it of items) tables[${jsValue(def.table)}].push(...await mira.measure(${jsValue(s.op)}, it, ${p}));`);
    } else {
      B.push(`  items = (await Promise.all(items.map((it) => mira.run(${jsValue(s.op)}, it, ${p})))).flat(); // ${def.label}`);
    }
  }
  B.push('  console.log(`${name}: done`);');
  if (watch) {
    L.push(`await mira.watch(${pattern || "'*'"}, async (item, name) => {`);
    L.push(...B);
    L.push('});');
  } else {
    L.push(`const files = (await mira.files(${pattern}))${skip.length ? `.filter((f) => !${jsValue(skip)}.includes(f))` : ''};`);
    L.push('for (const [i, name] of files.entries()) {');
    L.push('  mira.progress(i, files.length, name);');
    L.push(...B);
    L.push('}');
    for (const t of tables) L.push(`if (tables[${jsValue(t)}].length) await mira.writeTable(${jsValue(`${t}.csv`)}, tables[${jsValue(t)}]);`);
    L.push("console.log('Finished.');");
  }
  return L.join('\n') + '\n';
}

/**
 * Run one step on one item, as a script does (mira.run / mira.measure): the
 * items it passes on and the rows it measured. Files are written through env.
 */
export async function runStep(op, item, params, env = {}) {
  const def = BATCH_STEPS[op];
  if (!def) throw new Error(`There is no step “${op}”. The steps are: ${Object.keys(BATCH_STEPS).join(', ')}.`);
  const step = newStep(op, params ?? {});
  const tables = {};
  const notes = [];
  const items = await def.run([cloneItem(item)], step.params, {
    add: env.add ?? '',
    table: (name) => (tables[name] ??= []),
    write: env.write ?? (async () => { throw new Error('this step writes files: choose a folder in the Script window'); }),
    writeText: (name, text) => (env.write ? env.write(name, new TextEncoder().encode(text)) : Promise.reject(new Error('this step writes files: choose a folder in the Script window'))),
    open: env.open,
    canceled: env.canceled ?? (() => false),
    file: env.file ?? (async (v) => (v && typeof v === 'object' && v.kind ? v : null)),
    note: (t) => notes.push(t),
  });
  return { items, rows: Object.values(tables).flat(), notes };
}

/**
 * A script-side object from an item, and back:
 *   spectrum {kind: 'spectrum', name, wave, flux, error, waveUnit, fluxUnit, header: {KEY: value}, cards, history}
 *   frame    {kind: 'frame', name, width, height, dispAxis, data, header, cards, history}
 */
export function itemToScript(item) {
  const header = {};
  for (const [k, v] of item.cards) if (v !== undefined && !(k in header)) header[k] = v;
  const common = { name: outputName(item, '', '.fits'), header, cards: item.cards.map(([k, v, c]) => ({ keyword: k, value: v, comment: c ?? '' })), history: [...item.history] };
  if (item.kind === 'frame') return { kind: 'frame', ...common, width: item.width, height: item.height, dispAxis: item.dispAxis, data: item.data };
  const out = { kind: 'spectrum', ...common, wave: item.wave, flux: item.flux, error: item.error, waveUnit: item.waveUnit, waveLabel: item.waveLabel, fluxUnit: item.fluxUnit };
  if (item.slitCenter) { out.slitCenter = item.slitCenter; out.nSpat = item.nSpat; }
  return out;
}

export function itemFromScript(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('that isn’t a spectrum or a frame');
  const header = obj.header && typeof obj.header === 'object' ? obj.header : null;
  const src = Array.isArray(obj.cards) ? obj.cards.map((c) => (Array.isArray(c) ? c : [c.keyword, c.value, c.comment ?? ''])) : [];
  // The cards in their order, with the values in obj.header: a keyword taken out of obj.header is left out; ones added to it go at the end
  const cards = [];
  const used = new Set();
  for (const [k, v, c] of src) {
    if (v === undefined || !header) { cards.push([k, v, c]); continue; }
    if (!(k in header) || used.has(k)) continue;
    used.add(k);
    cards.push([k, header[k], c]);
  }
  if (header) for (const [k, v] of Object.entries(header)) if (!used.has(k) && v !== undefined) cards.push([k.toUpperCase(), v, '']);
  const name = obj.name || (obj.kind === 'frame' || obj.data ? 'frame.fits' : 'spectrum.fits');
  let item;
  if (obj.kind === 'frame' || (obj.data && !obj.flux)) {
    const { width, height } = obj;
    if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0)) throw new Error('a frame needs a whole-number width and height');
    if (!obj.data || obj.data.length !== width * height) throw new Error(`a frame’s data must have width × height = ${width * height} values`);
    item = makeFrame({ name, data: obj.data, width, height, dispAxis: obj.dispAxis, cards });
  } else {
    if (!obj.flux || typeof obj.flux.length !== 'number') throw new Error('a spectrum needs flux (an array of numbers)');
    const wave = obj.wave ?? Float64Array.from(obj.flux, (_, i) => i + 1);
    item = makeSpectrum({ name, wave, flux: obj.flux, error: obj.error ?? null, waveUnit: obj.wave ? (obj.waveUnit ?? 'Å') : 'pixel', waveLabel: obj.waveLabel ?? (obj.wave ? 'Wavelength' : 'Pixel'), fluxUnit: obj.fluxUnit ?? '', cards });
    if (obj.slitCenter?.length === item.flux.length) { item.slitCenter = Float64Array.from(obj.slitCenter); item.nSpat = Number(obj.nSpat) || 0; }
  }
  item.history = Array.isArray(obj.history) ? obj.history.map(String) : [];
  return item;
}

export { FITSHeader, median };
