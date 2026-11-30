/**
 * Variance images: the uncertainty of every pixel, as the variance (σ²) in
 * the image's own units squared. No DOM dependencies (unit-tested).
 *
 * The noise model is the standard one for CCD and CMOS images (Howell 2006,
 * Handbook of CCD Astronomy, ch. 4; Newberry 1991, PASP 103, 122): a raw pixel
 * of S counts above the bias level (ADU) has variance
 *     σ² = S / g + (RN / g)²
 * with g the gain (electrons per ADU) and RN the read noise (electrons): the
 * Poisson noise of the S·g electrons, and the read noise. Subtracting a
 * master bias or dark adds its variance (times the dark's scale factor
 * squared); dividing by a flat F gives
 *     σ²(C) = σ²(S) / F² + C² σ²(F) / F²
 * for the calibrated value C = S / F. Combining frames is in image-combine.js
 * (Σσ²/k² for a mean of k values, π/2 times that for a median).
 *
 * Files carry a variance image as an IMAGE extension named VARIANCE (or VAR);
 * an uncertainty (σ) image named ERR, ERROR, SIGMA, UNC or STDDEV, or an
 * inverse-variance image named IVAR or INVVAR, is read the same way.
 * Drizzle weight images (WHT, WEIGHT) are exposure maps, not variances, and
 * are not used.
 */

import { parseCard } from './fits-parser.js';
import { formatCard } from './fits-writer.js';

const card = (k, v, c = '') => parseCard(formatCard(k, v, c));

/**
 * Header keywords of the gain (e⁻/ADU) and of the read noise (e⁻), in the
 * order they are looked for. EGAIN (MaxIm DL, N.I.N.A., SharpCap…) comes
 * first: many CMOS cameras write their gain setting, such as 100 or 139, as
 * GAIN, so GAIN is read as electrons per ADU only when it is 20 or less.
 */
export const GAIN_KEYWORDS = ['EGAIN', 'CCDGAIN', 'GAIN_E', 'EPERADU', 'GAINE', 'GAIN'];
const MAX_GAIN = { GAIN: 20 };
export const READ_NOISE_KEYWORDS = ['RDNOISE', 'READNOIS', 'READNOISE', 'RDNOIS', 'RON', 'RNOISE', 'RN', 'READ_NOISE'];

/** The kind of uncertainty image an extension name means: 'var', 'sigma', 'ivar', or null. */
export function uncertaintyKind(extname) {
  const n = String(extname ?? '').trim().toUpperCase();
  if (n === 'VARIANCE' || n === 'VAR') return 'var';
  if (['ERR', 'ERROR', 'SIGMA', 'UNC', 'UNCERT', 'STDDEV', 'STD'].includes(n)) return 'sigma';
  if (n === 'IVAR' || n === 'INVVAR') return 'ivar';
  return null;
}

/**
 * The gain and read noise of an image from its header, with any values typed
 * in taking their place.
 * @param {{get(k: string): any}} header
 * @param {{gain?: number|null, readNoise?: number|null}} [typed]
 * @returns {{gain: number|null, readNoise: number|null, gainFrom: string, readNoiseFrom: string}}
 */
export function noiseOf(header, typed = {}) {
  const look = (keys, ok) => { for (const k of keys) { const raw = header?.get?.(k); const v = Number(raw); if (raw != null && raw !== '' && ok(v, k)) return { v, k }; } return null; };
  const g = typed.gain > 0 ? { v: typed.gain, k: 'typed' } : look(GAIN_KEYWORDS, (v, k) => Number.isFinite(v) && v > 0 && v <= (MAX_GAIN[k] ?? 1000));
  const r = typed.readNoise >= 0 && typed.readNoise != null && typed.readNoise !== '' ? { v: Number(typed.readNoise), k: 'typed' } : look(READ_NOISE_KEYWORDS, (v) => Number.isFinite(v) && v >= 0 && v < 10000);
  return { gain: g?.v ?? null, readNoise: r?.v ?? null, gainFrom: g?.k ?? '', readNoiseFrom: r?.k ?? '' };
}

/** The variance of a raw value S counts above the bias level (ADU): S/g + (RN/g)². */
export const rawVariance = (S, gain, readNoise) => (S > 0 ? S / gain : 0) + (readNoise / gain) ** 2;

/** Variance (σ²) from an uncertainty image of a kind (see uncertaintyKind). */
export function toVariance(data, kind) {
  if (kind === 'var') return data;
  const out = new Float32Array(data.length);
  if (kind === 'sigma') for (let i = 0; i < data.length; i++) out[i] = data[i] * data[i];
  else for (let i = 0; i < data.length; i++) out[i] = data[i] > 0 ? 1 / data[i] : NaN;
  return out;
}

/**
 * The uncertainty image of an image HDU in the same file: an image extension
 * whose name is a variance, σ or inverse-variance name, of the same size,
 * with the same EXTVER when the file numbers its extensions (SCI,1 with
 * ERR,1), else the nearest one after it.
 * @param {any[]} hdus  the file's HDUs (each with header, isImage, index)
 * @param {any} hdu  the science HDU
 * @param {(h: any) => {width: number, height: number}} shape
 * @returns {{hdu: any, kind: 'var'|'sigma'|'ivar'}|null}
 */
export function findUncertaintyHdu(hdus, hdu, shape) {
  if (!hdu?.isImage || uncertaintyKind(hdu.header.get('EXTNAME'))) return null;
  let size;
  try { size = shape(hdu); } catch { return null; }
  const ver = hdu.header.get('EXTVER');
  const cands = hdus.filter((h) => h !== hdu && h.isImage && uncertaintyKind(h.header.get('EXTNAME')) && (() => { try { const s = shape(h); return s.width === size.width && s.height === size.height; } catch { return false; } })());
  if (!cands.length) return null;
  const same = ver != null ? cands.filter((h) => h.header.get('EXTVER') === ver) : [];
  const pick = same[0] ?? cands.filter((h) => h.index > hdu.index).sort((a, b) => a.index - b.index)[0] ?? cands[0];
  return { hdu: pick, kind: uncertaintyKind(pick.header.get('EXTNAME')) };
}

const WCS = /^(WCSAXES|CTYPE[12]|CUNIT[12]|CRVAL[12]|CRPIX[12]|CDELT[12]|CROTA[12]|CD[12]_[12]|PC[12]_[12]|PV[12]_\d+|RADESYS|RADECSYS|EQUINOX|EPOCH|LONPOLE|LATPOLE|MJDREF|DATE-OBS|MJD-OBS|A_ORDER|B_ORDER|AP_ORDER|BP_ORDER|A_\d_\d|B_\d_\d|AP_\d_\d|BP_\d_\d)[A-Z]?$/;

/**
 * The header cards of a VARIANCE image extension (32-bit floating point) for
 * an image: the structure keywords, EXTNAME, the units (the image's BUNIT
 * squared, when it has one), the image's WCS (so the variance image shows
 * the sky coordinates), and HISTORY lines.
 * @param {{keyword: string, value: any}[]} cards  the image's cards
 */
export function varianceCards(cards, width, height, { history = [], comment = '' } = {}) {
  const get = (k) => cards.find((c) => c.keyword === k)?.value;
  const bunit = get('BUNIT');
  return [
    card('XTENSION', 'IMAGE', 'image extension'),
    card('BITPIX', -32, 'bits per data value'),
    card('NAXIS', 2, 'number of axes'),
    card('NAXIS1', width, 'length of axis 1'),
    card('NAXIS2', height, 'length of axis 2'),
    card('PCOUNT', 0, 'no group parameters'),
    card('GCOUNT', 1, 'one data group'),
    card('EXTNAME', 'VARIANCE', 'variance of each pixel of the image'),
    card('BUNIT', bunit ? `(${String(bunit).trim()})**2` : 'ADU**2', 'units of the variance'),
    ...cards.filter((c) => WCS.test(c.keyword)),
    ...(comment ? [card('COMMENT', undefined, comment.slice(0, 72))] : []),
    ...history.map((h) => card('HISTORY', undefined, h.slice(0, 72))),
  ];
}

/** The primary cards with EXTEND = T after the axes (needed when extensions follow). */
export function withExtend(cards) {
  if (cards.some((c) => c.keyword === 'EXTEND')) return cards;
  let at = 0;
  cards.forEach((c, i) => { if (/^NAXIS\d*$/.test(c.keyword)) at = i + 1; });
  const out = [...cards];
  out.splice(at, 0, card('EXTEND', true, 'extensions may follow'));
  return out;
}

/**
 * The variance of a master frame that was saved without one, from the noise
 * model and the number of frames combined (NCOMBINE): a master bias,
 * (RN/g)²/N; a master dark (bias subtracted), (D/g + (RN/g)²)/N. A master
 * flat's variance needs the flat frames' levels, which aren't kept, so it is
 * taken as 0 (its noise is left out).
 * @param {'bias'|'dark'|'flat'} kind
 * @param {Float32Array} values  the master's values
 */
export function modelMasterVariance(kind, values, { gain, readNoise, n = 1 }) {
  const out = new Float32Array(values.length);
  if (kind === 'flat') return out;
  const rn2 = (readNoise / gain) ** 2, N = Math.max(1, n);
  for (let i = 0; i < values.length; i++) out[i] = ((kind === 'dark' && values[i] > 0 ? values[i] / gain : 0) + rn2) / N;
  return out;
}

/**
 * The variance of an aperture sum from a variance image: Σ w² σ² over the
 * pixels with weight w (the fraction of the pixel inside the aperture).
 * @param {(ix: number, iy: number) => number} weightAt
 */
export function apertureVariance(variance, width, height, cx, cy, radius, weightAt) {
  let s = 0, n = 0, bad = 0;
  for (let iy = Math.floor(cy - radius - 1); iy <= Math.ceil(cy + radius + 1); iy++) {
    for (let ix = Math.floor(cx - radius - 1); ix <= Math.ceil(cx + radius + 1); ix++) {
      const w = weightAt(ix, iy);
      if (!w || ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
      const v = variance[iy * width + ix];
      if (!(v >= 0)) { bad++; continue; }
      s += w * w * v; n++;
    }
  }
  return { sum: s, n, bad };
}

/** One image extension's bytes: header and big-endian float data, each padded to whole 2880-byte blocks. */
export function floatHduBytes(headerBytes, data) {
  const dataBytes = Math.ceil((data.length * 4) / 2880) * 2880;
  const out = new Uint8Array(headerBytes.length + dataBytes);
  out.set(headerBytes, 0);
  const view = new DataView(out.buffer, headerBytes.length);
  for (let i = 0; i < data.length; i++) view.setFloat32(i * 4, data[i], false);
  return out;
}
