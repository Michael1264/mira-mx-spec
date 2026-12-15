/**
 * Minimal FITS writer – enough to create single-HDU image files.
 * Used by the unit tests; also a starting point
 * if you want to add "Save as FITS" to the viewer.
 */

import { BLOCK_SIZE, CARD_SIZE } from './fits-parser.js';

/**
 * Format a number the way FITS expects in a fixed-format card.
 * @param {number} v
 */
function formatNumber(v) {
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  let s = v.toPrecision(15).replace(/(\.\d*?)0+(?=e|$)/, '$1').replace(/\.(?=e|$)/, '.0');
  return s.toUpperCase();
}

/**
 * Build one 80-character header card.
 * @param {string} keyword
 * @param {string|number|boolean|undefined} [value]  undefined for COMMENT/HISTORY/blank cards
 * @param {string} [comment]
 */
const ASCII = { 'Å': 'Angstrom', 'µ': 'u', 'μ': 'u', 'σ': 'sigma', '°': 'deg', '±': '+/-', '×': 'x', '–': '-', '—': '-', '−': '-', '⁻': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...',
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
/** Text a FITS header can hold: printable ASCII ('Å' → 'Angstrom', 'cm⁻²' → 'cm-2'; anything else '?'). */
export function fitsAscii(text) {
  return String(text).replace(/[^\x20-\x7e]/gu, (ch) => ASCII[ch] ?? (ch.normalize('NFD').replace(/[^\x20-\x7e]/g, '') || '?'));
}

export function formatCard(keyword, value, comment = '') {
  if (typeof value === 'string') value = fitsAscii(value);
  comment = fitsAscii(comment);
  const key = keyword.toUpperCase().padEnd(8).slice(0, 8);
  let card;
  if (value === undefined) {
    card = key + comment;
  } else {
    let v;
    if (typeof value === 'boolean') v = (value ? 'T' : 'F').padStart(20);
    else if (typeof value === 'number') v = formatNumber(value).padStart(20);
    else v = `'${String(value).replace(/'/g, "''").padEnd(8)}'`.padEnd(20);
    card = `${key}= ${v}` + (comment ? ` / ${comment}` : '');
  }
  return card.padEnd(CARD_SIZE).slice(0, CARD_SIZE);
}

/**
 * Write a single-HDU FITS image.
 *
 * @param {Object} opts
 * @param {ArrayLike<number>} opts.data  Pixel values, row-major, first row = bottom row
 * @param {number[]} opts.axes           [NAXIS1, NAXIS2, (NAXIS3...)]
 * @param {8|16|32|64|-32|-64} [opts.bitpix=-32]
 * @param {Array<[string, any, string?]>} [opts.cards]  Extra header cards
 * @returns {ArrayBuffer}
 */
export function writeFITS({ data, axes, bitpix = -32, cards = [] }) {
  const header = [
    formatCard('SIMPLE', true, 'conforms to FITS standard'),
    formatCard('BITPIX', bitpix, 'array data type'),
    formatCard('NAXIS', axes.length, 'number of array dimensions'),
    ...axes.map((n, i) => formatCard(`NAXIS${i + 1}`, n)),
    ...cards.map(([k, v, c]) => formatCard(k, v, c)),
    'END'.padEnd(CARD_SIZE),
  ];

  const headerBytes = Math.ceil((header.length * CARD_SIZE) / BLOCK_SIZE) * BLOCK_SIZE;
  const count = axes.reduce((a, b) => a * b, 1);
  const bpp = Math.abs(bitpix) / 8;
  const dataBytes = Math.ceil((count * bpp) / BLOCK_SIZE) * BLOCK_SIZE;

  const buffer = new ArrayBuffer(headerBytes + dataBytes);
  const bytes = new Uint8Array(buffer);
  bytes.fill(0x20, 0, headerBytes); // header padding is ASCII spaces
  const text = header.join('');
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);

  const view = new DataView(buffer, headerBytes);
  for (let i = 0; i < count; i++) {
    const v = data[i];
    switch (bitpix) {
      case 8: view.setUint8(i, v); break;
      case 16: view.setInt16(i * 2, v, false); break;
      case 32: view.setInt32(i * 4, v, false); break;
      case 64: view.setBigInt64(i * 8, BigInt(Math.round(v)), false); break;
      case -32: view.setFloat32(i * 4, v, false); break;
      case -64: view.setFloat64(i * 8, v, false); break;
      default: throw new Error(`Unsupported BITPIX ${bitpix}`);
    }
  }
  return buffer;
}
