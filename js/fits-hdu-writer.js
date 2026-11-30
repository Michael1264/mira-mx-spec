/**
 * Write multi-HDU FITS files: a primary image (or an empty primary), IMAGE
 * extensions and BINTABLE extensions, with scalar or fixed-length array
 * columns. No DOM dependencies, so the sample generator and the unit tests
 * use it from Node, and the app uses it to save spectra.
 *
 * Builds on formatCard() from fits-writer.js (shared with Mira MX).
 */

import { BLOCK_SIZE, CARD_SIZE } from './fits-parser.js';
import { formatCard } from './fits-writer.js';

/** @typedef {[string, any, string?]} CardSpec  [keyword, value, comment] */

const pad = (n) => Math.ceil(n / BLOCK_SIZE) * BLOCK_SIZE;

/** Header bytes (padded with blanks to a whole block). */
function headerBytes(cardTexts) {
  const text = [...cardTexts, 'END'.padEnd(CARD_SIZE)].join('');
  const out = new Uint8Array(pad(text.length)).fill(0x20);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

const cardsFrom = (specs) => specs.map(([k, v, c]) => formatCard(k, v, c));

const BITPIX_SIZE = { 8: 1, 16: 2, 32: 4, '-32': 4, '-64': 8 };

function writeValue(view, pos, bitpix, v) {
  switch (bitpix) {
    case 8: view.setUint8(pos, v); break;
    case 16: view.setInt16(pos, v, false); break;
    case 32: view.setInt32(pos, v, false); break;
    case -32: view.setFloat32(pos, v, false); break;
    case -64: view.setFloat64(pos, v, false); break;
    default: throw new Error(`Unsupported BITPIX ${bitpix}`);
  }
}

/**
 * An image HDU (primary or IMAGE extension).
 * @param {Object} opts
 * @param {ArrayLike<number>|null} [opts.data]  Pixels, first axis fastest; null for an empty primary
 * @param {number[]} [opts.axes]
 * @param {8|16|32|-32|-64} [opts.bitpix=-32]
 * @param {CardSpec[]} [opts.cards]
 * @param {boolean} [opts.primary=true]
 * @param {string} [opts.extname]
 * @returns {Uint8Array}
 */
export function imageHDU({ data = null, axes = [], bitpix = -32, cards = [], primary = true, extname }) {
  const ax = data ? axes : [];
  const head = [
    primary ? formatCard('SIMPLE', true, 'conforms to FITS standard') : formatCard('XTENSION', 'IMAGE', 'image extension'),
    formatCard('BITPIX', bitpix, 'array data type'),
    formatCard('NAXIS', ax.length, 'number of array dimensions'),
    ...ax.map((n, i) => formatCard(`NAXIS${i + 1}`, n)),
    ...(primary ? [formatCard('EXTEND', true, 'may contain extensions')] : [formatCard('PCOUNT', 0), formatCard('GCOUNT', 1)]),
    ...(extname ? [formatCard('EXTNAME', extname, 'extension name')] : []),
    ...cardsFrom(cards),
  ];
  const h = headerBytes(head);
  const count = data ? ax.reduce((a, b) => a * b, 1) : 0;
  const size = BITPIX_SIZE[bitpix];
  const body = new Uint8Array(pad(count * size));
  const view = new DataView(body.buffer);
  for (let i = 0; i < count; i++) writeValue(view, i * size, bitpix, data[i]);
  return concat([h, body]);
}

/**
 * @typedef {Object} ColumnSpec
 * @property {string} name
 * @property {'D'|'E'|'J'|'I'|'A'} [format='D']  binary type
 * @property {number} [repeat=1]  elements per cell (array column when > 1)
 * @property {string} [unit]
 * @property {ArrayLike<any>} data  one value per row, or one array per row when repeat > 1
 */

const TYPE_SIZE = { D: 8, E: 4, J: 4, I: 2, A: 1 };

/**
 * A BINTABLE extension.
 * @param {Object} opts
 * @param {ColumnSpec[]} opts.columns
 * @param {CardSpec[]} [opts.cards]
 * @param {string} [opts.extname]
 * @returns {Uint8Array}
 */
export function binTableHDU({ columns, cards = [], extname }) {
  const cols = columns.map((c) => ({ format: 'D', repeat: 1, unit: '', ...c }));
  const nrows = cols.length ? cols[0].data.length : 0;
  const rowBytes = cols.reduce((s, c) => s + c.repeat * TYPE_SIZE[c.format], 0);
  const head = [
    formatCard('XTENSION', 'BINTABLE', 'binary table extension'),
    formatCard('BITPIX', 8, '8-bit bytes'),
    formatCard('NAXIS', 2, '2-dimensional binary table'),
    formatCard('NAXIS1', rowBytes, 'width of table in bytes'),
    formatCard('NAXIS2', nrows, 'number of rows'),
    formatCard('PCOUNT', 0, 'size of special data area'),
    formatCard('GCOUNT', 1, 'one data group'),
    formatCard('TFIELDS', cols.length, 'number of fields in each row'),
  ];
  cols.forEach((c, i) => {
    head.push(formatCard(`TTYPE${i + 1}`, c.name));
    head.push(formatCard(`TFORM${i + 1}`, `${c.repeat}${c.format}`));
    if (c.unit) head.push(formatCard(`TUNIT${i + 1}`, c.unit));
  });
  if (extname) head.push(formatCard('EXTNAME', extname, 'extension name'));
  head.push(...cardsFrom(cards));

  const body = new Uint8Array(pad(nrows * rowBytes));
  const view = new DataView(body.buffer);
  let pos = 0;
  for (let r = 0; r < nrows; r++) {
    for (const c of cols) {
      const size = TYPE_SIZE[c.format];
      if (c.format === 'A') {
        const s = String(c.data[r] ?? '').slice(0, c.repeat);
        for (let k = 0; k < c.repeat; k++) body[pos + k] = k < s.length ? s.charCodeAt(k) : 0x20;
        pos += c.repeat;
        continue;
      }
      const vals = c.repeat === 1 ? [c.data[r]] : c.data[r];
      for (let k = 0; k < c.repeat; k++, pos += size) {
        const v = vals[k] ?? NaN;
        if (c.format === 'D') view.setFloat64(pos, v, false);
        else if (c.format === 'E') view.setFloat32(pos, v, false);
        else if (c.format === 'J') view.setInt32(pos, v, false);
        else view.setInt16(pos, v, false);
      }
    }
  }
  return concat([headerBytes(head), body]);
}

/** Join HDUs (Uint8Arrays) into one file. */
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/**
 * A whole FITS file from HDUs; the first must be a primary image HDU.
 * @param {Uint8Array[]} hdus
 * @returns {ArrayBuffer}
 */
export function writeFITSFile(hdus) {
  return concat(hdus).buffer;
}
