/**
 * Save a whole FITS file with the headers as edited in Mira MX Spec: every
 * HDU, in order, its data copied byte for byte from the file. Edited headers
 * are rewritten (DATE updated in the primary header, stale CHECKSUM/DATASUM
 * dropped, and a HISTORY card added); the other HDUs are copied exactly. A
 * tile-compressed HDU is copied as it was, since its header edits can't be
 * stored with it (it is listed in `unchanged`). Ported from Mira MX
 * (js/fits-save.js). No DOM dependencies.
 */

import { BLOCK_SIZE, CARD_SIZE, parseCard } from './fits-parser.js';
import { formatCard } from './fits-writer.js';

const card = (k, v, c = '') => parseCard(formatCard(k, v, c));

/** FITS date-time of a Date, UTC, to the second. */
export function fitsDate(d) {
  return d.toISOString().slice(0, 19);
}

/** Header text from cards (formatted, with END), padded to whole blocks. */
export function headerBytes(cards) {
  const lines = cards.filter((c) => (typeof c === 'string' ? c : c.keyword) !== 'END')
    .map((c) => (typeof c === 'string' ? c : c.raw).split('\n')).flat();
  const text = lines.map((l) => l.padEnd(CARD_SIZE).slice(0, CARD_SIZE)).join('') + 'END'.padEnd(CARD_SIZE);
  const size = Math.ceil(text.length / BLOCK_SIZE) * BLOCK_SIZE;
  const out = new Uint8Array(size).fill(0x20);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/** One HDU: header and data, each padded to whole blocks (the data with zeros). */
export function hduBytes(cards, data) {
  const head = headerBytes(cards);
  const dataSize = Math.ceil(data.length / BLOCK_SIZE) * BLOCK_SIZE;
  const out = new Uint8Array(head.length + dataSize);
  out.set(head, 0);
  out.set(data, head.length);
  return out;
}

/**
 * The whole file, with the headers as edited.
 * @param {ArrayBuffer} buffer  the file's bytes (decompressed if it was gzipped)
 * @param {any[]} hdus          its HDUs, as parseFITS gave them (header as edited, `edited` set on changed ones)
 * @param {{now?: Date}} [o]
 * @returns {{bytes: Uint8Array, unchanged: number[]}}  unchanged: compressed HDUs whose edits could not be saved
 */
export function saveWholeFile(buffer, hdus, { now = new Date() } = {}) {
  const src = new Uint8Array(buffer);
  const parts = [], unchanged = [];
  for (const h of hdus) {
    const dataEnd = h.dataOffset + Math.ceil(h.dataBytes / BLOCK_SIZE) * BLOCK_SIZE;
    if (!h.edited || h.compressed) {
      if (h.edited && h.compressed) unchanged.push(h.index);
      const part = new Uint8Array(dataEnd - h.headerOffset);
      part.set(src.subarray(h.headerOffset, Math.min(dataEnd, src.length)));
      parts.push(part);
      continue;
    }
    let cards = h.header.cards.filter((c) => !/^(CHECKSUM|DATASUM|END)$/.test(c.keyword));
    if (h.index === 0) {
      cards = cards.filter((c) => c.keyword !== 'DATE');
      const at = cards.findIndex((c) => !/^(SIMPLE|BITPIX|NAXIS\d{0,3}|EXTEND)$/.test(c.keyword));
      cards.splice(at < 0 ? cards.length : at, 0, card('DATE', fitsDate(now), 'UTC date and time the file was written'));
    }
    cards.push(card('HISTORY', undefined, 'Header edited and saved by Mira MX Spec'));
    const data = new Uint8Array(h.dataBytes);
    data.set(src.subarray(h.dataOffset, Math.min(h.dataOffset + h.dataBytes, src.length)));
    parts.push(hduBytes(cards, data));
  }
  const total = parts.reduce((t, p) => t + p.length, 0);
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return { bytes, unchanged };
}

/** Gzip bytes (for saving a .fits.gz file back as it came), with the browser's or Node's CompressionStream. */
export async function gzipBytes(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const STRUCTURE = /^(SIMPLE|XTENSION|BITPIX|NAXIS\d{0,3}|EXTEND|PCOUNT|GCOUNT|GROUPS|END|CHECKSUM|DATASUM|ZHECKSUM|ZDATASUM|INHERIT|BSCALE|BZERO|BLANK|DATE)$/;
const COMPRESSION = /^(ZIMAGE|ZBITPIX|ZNAXIS\d{0,3}|ZTILE\d+|ZCMPTYPE|ZNAME\d+|ZVAL\d+|ZQUANTIZ|ZDITHER0|ZSIMPLE|ZTENSION|ZEXTEND|ZPCOUNT|ZGCOUNT|ZBLANK|ZSCALE|ZZERO|TFIELDS|TTYPE\d+|TFORM\d+|TUNIT\d+|TDIM\d+|THEAP)$/;

/**
 * A single-image FITS file made from the pixels of an image the program
 * changed (a frame cleaned of cosmic rays), keeping the whole header it came
 * with: its own structure keywords (32-bit floating point, or 8-bit for a
 * mask), DATE, the image's other cards, then `extra` cards and HISTORY lines.
 * @param {{keyword: string, raw: string}[]} cards  the original header's cards
 * @param {ArrayLike<number>} data  row-major pixels
 * @param {number[]} axes  NAXIS1, NAXIS2
 * @param {{bitpix?: -32|8, extra?: [string, any, string?][], history?: string[], extname?: string, keep?: boolean, now?: Date}} [o]
 *   keep false: only the extra cards (a mask)
 * @returns {Uint8Array}
 */
export function imageFile(cards, data, axes, { bitpix = data instanceof Float64Array ? -64 : -32, extra = [], history = [], extname = '', keep = true, now = new Date() } = {}) {
  const rest = keep ? cards.filter((c) => !STRUCTURE.test(c.keyword) && !COMPRESSION.test(c.keyword) && c.keyword !== 'EXTNAME') : [];
  const head = [
    card('SIMPLE', true, 'conforms to the FITS standard'),
    card('BITPIX', bitpix, 'bits per data value'),
    card('NAXIS', axes.length, 'number of axes'),
    ...axes.map((n, i) => card(`NAXIS${i + 1}`, n, `length of axis ${i + 1}`)),
    ...(extname ? [card('EXTNAME', extname, 'what this image is')] : []),
    card('DATE', fitsDate(now), 'UTC date and time the file was written'),
    ...rest,
    ...extra.map(([k, v, c = '']) => card(k, v, c)),
    ...history.map((h) => card('HISTORY', undefined, String(h).slice(0, 72))),
  ];
  const n = axes.reduce((a, b) => a * b, 1);
  const out = new Uint8Array(n * (bitpix === 8 ? 1 : bitpix === -64 ? 8 : 4));
  if (bitpix === 8) for (let i = 0; i < n; i++) out[i] = data[i] ? 1 : 0;
  else if (bitpix === -64) { const view = new DataView(out.buffer); for (let i = 0; i < n; i++) view.setFloat64(i * 8, data[i], false); } // (64-bit values kept: from Mira MX)
  else { const view = new DataView(out.buffer); for (let i = 0; i < n; i++) view.setFloat32(i * 4, data[i], false); }
  return hduBytes(head, out);
}

// ------------------------------------------------------------ one image saved on its own, cropped (from Mira MX)

const STRUCT_ONLY = /^(SIMPLE|XTENSION|BITPIX|NAXIS\d{0,3}|EXTEND|PCOUNT|GCOUNT|GROUPS|END|CHECKSUM|DATASUM|ZHECKSUM|ZDATASUM|INHERIT|EXTNAME_?)$/;
const SCALING = /^(BSCALE|BZERO|BLANK)$/;
/** WCS keywords of a third (or later) axis. */
const AXIS3 = /^((CTYPE|CUNIT|CRVAL|CRPIX|CDELT|CROTA|CNAME|CRDER|CSYER)[3-9]|(PC|CD)([3-9]_\d|\d_[3-9])|P[VS][3-9]_\d+)[A-Z]?$/;

/**
 * The header cards of an image saved on its own: the axes of the data written,
 * the reference pixels (CRPIXn, LTVn) moved by a crop, LTV1/LTV2 added after a
 * crop so a pixel mask of the whole frame still finds its place, the 3rd-axis
 * WCS dropped when one plane of a cube is saved, DATE, and HISTORY.
 * @param {{keyword: string, value: any, raw: string}[]} cards
 * @param {{bitpix: number, axes: number[], keepScaling: boolean, singlePlane?: boolean, crop?: {x0: number, y0: number}|null, history?: string[], now?: Date}} o
 */
export function imageCards(cards, { bitpix, axes, keepScaling, singlePlane = false, crop = null, history = [], now = new Date() }) {
  let rest = cards.filter((c) => !STRUCT_ONLY.test(c.keyword) && !COMPRESSION.test(c.keyword) && (keepScaling || !SCALING.test(c.keyword)) && c.keyword !== 'DATE' && c.keyword !== 'EXTNAME');
  if (singlePlane) rest = rest.filter((c) => !AXIS3.test(c.keyword)).map((c) => (c.keyword === 'WCSAXES' && Number(c.value) > 2 ? card('WCSAXES', 2, c.comment) : c));
  if (crop && (crop.x0 || crop.y0)) {
    rest = rest.map((c) => {
      if (typeof c.value !== 'number') return c;
      if (/^CRPIX1[A-Z]?$/.test(c.keyword) || c.keyword === 'LTV1') return card(c.keyword, c.value - crop.x0, c.comment);
      if (/^CRPIX2[A-Z]?$/.test(c.keyword) || c.keyword === 'LTV2') return card(c.keyword, c.value - crop.y0, c.comment);
      return c;
    });
    if (!rest.some((c) => c.keyword === 'LTV1' || c.keyword === 'LTV2')) {
      rest.push(card('LTV1', -crop.x0, 'offset: physical = image - LTV'), card('LTV2', -crop.y0, 'offset: physical = image - LTV'));
    }
  }
  return [
    card('SIMPLE', true, 'conforms to the FITS standard'),
    card('BITPIX', bitpix, 'bits per data value'),
    card('NAXIS', axes.length, 'number of axes'),
    ...axes.map((n, i) => card(`NAXIS${i + 1}`, n, `length of axis ${i + 1}`)),
    card('DATE', fitsDate(now), 'UTC date and time the file was written'),
    ...rest,
    ...history.map((h) => card('HISTORY', undefined, String(h).slice(0, 72))),
  ];
}

/**
 * Save one image HDU as a FITS file of its own, optionally cropped: the stored
 * bytes copied exactly (integer images keep their values and BSCALE/BZERO/BLANK),
 * or, for a tile-compressed image, the pixels given written as floating point (64-bit for 64-bit values).
 * @param {{buffer: ArrayBuffer, hdu: any, plane: number|null, crop?: {x0: number, y0: number, width: number, height: number}|null,
 *   pixels?: {data: ArrayLike<number>, width: number, height: number}|null, history?: string[], now?: Date}} o
 *   plane: 0-based plane of a cube, or null for every plane; crop: 0-based, rows from the bottom
 * @returns {Uint8Array}
 */
export function saveImage({ buffer, hdu, plane, crop = null, pixels = null, history = [], now = new Date() }) {
  const [W = 0, H = 1, ...more] = hdu.axes;
  const planes = more.reduce((a, b) => a * b, 1);
  const c = crop ?? { x0: 0, y0: 0, width: pixels?.width ?? W, height: pixels?.height ?? H };
  if (pixels) {
    // Floating point from the pixels given: 64-bit for 64-bit values (pixels.js, from Mira MX), else 32-bit
    const bitpix = pixels.data instanceof Float64Array ? -64 : -32, bpp = -bitpix / 8;
    const out = new Uint8Array(c.width * c.height * bpp);
    const view = new DataView(out.buffer);
    let o = 0;
    for (let y = c.y0; y < c.y0 + c.height; y++) {
      for (let x = c.x0; x < c.x0 + c.width; x++, o += bpp) {
        const v = pixels.data[y * pixels.width + x];
        if (bpp === 8) view.setFloat64(o, v, false); else view.setFloat32(o, v, false);
      }
    }
    return hduBytes(imageCards(hdu.header.cards, { bitpix, axes: [c.width, c.height], keepScaling: false, singlePlane: true, crop: c, history, now }), out);
  }
  if (hdu.compressed) throw new Error('A compressed image is saved from its pixels (floating point).');
  const bpp = Math.abs(hdu.bitpix) / 8;
  const src = new Uint8Array(buffer);
  const list = plane === null ? [...Array(planes).keys()] : [plane];
  const rowBytes = c.width * bpp;
  const out = new Uint8Array(list.length * c.height * rowBytes);
  let o = 0;
  for (const p of list) {
    for (let y = c.y0; y < c.y0 + c.height; y++, o += rowBytes) {
      const from = hdu.dataOffset + ((p * H + y) * W + c.x0) * bpp;
      const avail = Math.max(0, Math.min(rowBytes, src.length - from)); // a truncated file leaves zeros
      if (avail > 0) out.set(src.subarray(from, from + avail), o);
    }
  }
  const axes = plane === null && more.length ? [c.width, c.height, ...more] : [c.width, c.height];
  return hduBytes(imageCards(hdu.header.cards, { bitpix: hdu.bitpix, axes, keepScaling: true, singlePlane: plane !== null && more.length > 0, crop: c, history, now }), out);
}
