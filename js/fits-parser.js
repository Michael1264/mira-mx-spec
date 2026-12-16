/**
 * FITS (Flexible Image Transport System) parser.
 *
 * Pure JavaScript, no DOM dependencies, so it runs both in the browser and in Node
 * (the unit tests import it directly).
 *
 * Supported:
 *   - Primary HDU and any number of extensions (IMAGE, BINTABLE, TABLE are recognized)
 *   - Image data with BITPIX 8, 16, 32, 64, -32, -64
 *   - BSCALE / BZERO scaling and BLANK (integer null value)
 *   - N-dimensional images (planes of a cube can be read one at a time)
 *   - Long string values split over CONTINUE cards
 *
 *   - Tile-compressed images (*.fits.fz), decoded by fits-compressed.js
 *
 * Not (yet) supported – good candidates for further development:
 *   - Reading table data (BINTABLE/TABLE HDUs are listed and skipped)
 *   - HCOMPRESS_1 and PLIO_1 tile compression
 *
 * Reference: FITS Standard 4.0, https://fits.gsfc.nasa.gov/fits_standard.html
 */

import { precisionFor } from './pixels.js';
import { describeCompressed, imageCardsFromTable, readCompressedPlane, readCompressedRows } from './fits-compressed.js';

export const BLOCK_SIZE = 2880;
export const CARD_SIZE = 80;
const CARDS_PER_BLOCK = BLOCK_SIZE / CARD_SIZE;

export class FITSError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FITSError';
  }
}

/**
 * @typedef {Object} FITSCard
 * @property {string} keyword   Keyword (columns 1-8), trimmed
 * @property {string|number|boolean|null|undefined} value  Parsed value, undefined for commentary cards
 * @property {string} comment   Comment text (after the "/"), or the text of COMMENT/HISTORY cards
 * @property {string} raw       The original 80-character card image
 */

/**
 * Parse the value/comment part of a card (everything after "= ").
 * @param {string} text
 * @returns {{value: any, comment: string}}
 */
export function parseValue(text) {
  let i = 0;
  while (i < text.length && text[i] === ' ') i++;

  // Character string: '...' with '' as an escaped quote
  if (text[i] === "'") {
    let str = '';
    i++;
    while (i < text.length) {
      if (text[i] === "'") {
        if (text[i + 1] === "'") {
          str += "'";
          i += 2;
          continue;
        }
        i++;
        break;
      }
      str += text[i++];
    }
    const rest = text.slice(i);
    const slash = rest.indexOf('/');
    return {
      value: str.replace(/\s+$/, ''), // trailing spaces are not significant
      comment: slash >= 0 ? rest.slice(slash + 1).trim() : '',
    };
  }

  const slash = text.indexOf('/', i);
  const valueText = (slash >= 0 ? text.slice(i, slash) : text.slice(i)).trim();
  const comment = slash >= 0 ? text.slice(slash + 1).trim() : '';

  if (valueText === '') return { value: null, comment };
  if (valueText === 'T') return { value: true, comment };
  if (valueText === 'F') return { value: false, comment };
  if (valueText.startsWith('(')) return { value: valueText, comment }; // complex number, kept as text

  const num = Number(valueText.replace(/[dD]/, 'E'));
  return { value: Number.isNaN(num) ? valueText : num, comment };
}

/**
 * Parse one 80-character header card.
 * @param {string} card
 * @returns {FITSCard}
 */
export function parseCard(card) {
  const keyword = card.slice(0, 8).trim();
  const raw = card;
  const isValueCard = card.slice(8, 10) === '= ' && keyword !== 'COMMENT' && keyword !== 'HISTORY';
  if (!isValueCard) {
    return { keyword, value: undefined, comment: card.slice(8).replace(/\s+$/, ''), raw };
  }
  const { value, comment } = parseValue(card.slice(10));
  return { keyword, value, comment, raw };
}

/**
 * The name, value and comment of an ESO HIERARCH card ("HIERARCH ESO INS SLIT POSANG = -8.2 / ..."),
 * with the name as one string of words separated by single spaces ("ESO INS SLIT POSANG"); null if
 * the card has no value.
 * @param {string} raw
 * @returns {FITSCard|null}
 */
export function hierarchCard(raw) {
  const m = /^HIERARCH\s+([^=]+?)\s*=\s?(.*)$/.exec(String(raw ?? ''));
  if (!m) return null;
  const { value, comment } = parseValue(m[2]);
  return { keyword: m[1].replace(/\s+/g, ' ').toUpperCase(), value, comment, raw };
}

/**
 * A FITS header: an ordered list of cards plus fast keyword lookup.
 */
export class FITSHeader {
  /** @param {FITSCard[]} cards */
  constructor(cards) {
    /** @type {FITSCard[]} */
    this.cards = cards;
    /** @type {Map<string, FITSCard>} */
    this._map = new Map();
    for (const c of cards) {
      // First occurrence wins (duplicate keywords are illegal but do occur in the wild)
      if (c.value !== undefined && !this._map.has(c.keyword)) this._map.set(c.keyword, c);
      // ESO's long keywords (HIERARCH ESO ADA POSANG = 45.0): looked up by the name after HIERARCH
      else if (c.keyword === 'HIERARCH') {
        const h = hierarchCard(c.raw);
        if (h && !this._map.has(h.keyword)) this._map.set(h.keyword, h);
      }
    }
  }

  /** @param {string} keyword */
  has(keyword) {
    return this._map.has(keyword.toUpperCase());
  }

  /**
   * @template T
   * @param {string} keyword
   * @param {T} [fallback]
   * @returns {any|T}
   */
  get(keyword, fallback = undefined) {
    const card = this._map.get(keyword.toUpperCase());
    return card === undefined || card.value === null ? fallback : card.value;
  }

  /** @param {string} keyword */
  getComment(keyword) {
    return this._map.get(keyword.toUpperCase())?.comment ?? '';
  }

  /** The header as text, one card per line (as most FITS tools display it). */
  toString() {
    return this.cards.map((c) => c.raw.replace(/\s+$/, '')).join('\n');
  }
}

/**
 * @typedef {Object} HDU
 * @property {number} index         0 for the primary HDU
 * @property {string} type          'PRIMARY', 'IMAGE', 'BINTABLE', 'TABLE', ...
 * @property {string} name          EXTNAME (or 'PRIMARY')
 * @property {FITSHeader} header
 * @property {number} headerOffset  Byte offset of the header in the file
 * @property {number} dataOffset    Byte offset of the data unit
 * @property {number} dataBytes     Size of the data (without padding)
 * @property {number} bitpix
 * @property {number[]} axes        [NAXIS1, NAXIS2, ...]
 * @property {boolean} isImage      True if the HDU holds displayable image data
 * @property {boolean} compressed   True for tile-compressed images (*.fits.fz)
 * @property {string} [compression] ZCMPTYPE of a compressed image, e.g. 'RICE_1'
 * @property {FITSHeader} [tableHeader] Raw BINTABLE header of a compressed image
 * @property {boolean} truncated    True if the file ends before the data does
 */

const VALID_BITPIX = new Set([8, 16, 32, 64, -32, -64]);

/**
 * Read the header that starts at `offset`.
 * @returns {{cards: FITSCard[], end: number}} end = offset of the first byte after the header
 */
function readHeader(bytes, offset) {
  const cards = [];
  let pos = offset;
  let pendingContinue = null; // card whose string value ends in '&'

  while (pos + BLOCK_SIZE <= bytes.length) {
    for (let c = 0; c < CARDS_PER_BLOCK; c++) {
      const start = pos + c * CARD_SIZE;
      let card = '';
      for (let k = 0; k < CARD_SIZE; k++) card += String.fromCharCode(bytes[start + k]);

      const keyword = card.slice(0, 8).trim();
      if (keyword === 'END') {
        return { cards, end: pos + BLOCK_SIZE };
      }

      if (keyword === 'CONTINUE' && pendingContinue) {
        const { value, comment } = parseValue(card.slice(8));
        if (typeof value === 'string') {
          pendingContinue.value = pendingContinue.value.slice(0, -1) + value;
          if (comment) pendingContinue.comment = comment;
        }
        pendingContinue.raw += '\n' + card;
        if (!(typeof value === 'string' && value.endsWith('&'))) pendingContinue = null;
        continue;
      }

      const parsed = parseCard(card);
      pendingContinue = typeof parsed.value === 'string' && parsed.value.endsWith('&') ? parsed : null;
      cards.push(parsed);
    }
    pos += BLOCK_SIZE;
  }
  throw new FITSError('Header has no END card (file truncated or not a FITS file).');
}

/**
 * Parse all HDUs in a FITS file. Only headers are decoded; image data is read
 * on demand with {@link readImagePlane}.
 *
 * @param {ArrayBuffer} buffer
 * @returns {{hdus: HDU[], buffer: ArrayBuffer}}
 */
export function parseFITS(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < BLOCK_SIZE) throw new FITSError('File is too small to be a FITS file.');

  const signature = String.fromCharCode(...bytes.subarray(0, 9));
  if (signature !== 'SIMPLE  =') throw new FITSError('Not a FITS file (missing SIMPLE keyword).');

  const hdus = [];
  let offset = 0;

  while (offset + BLOCK_SIZE <= bytes.length) {
    // Stop on trailing padding / garbage after the last HDU
    if (hdus.length > 0) {
      const kw = String.fromCharCode(...bytes.subarray(offset, offset + 8));
      if (kw !== 'XTENSION') break;
    }

    const { cards, end } = readHeader(bytes, offset);
    const hdu = describeHdu(cards, hdus.length, offset, end, bytes.length);
    hdus.push(hdu);
    offset = end + Math.ceil(hdu.dataBytes / BLOCK_SIZE) * BLOCK_SIZE;
  }

  return { hdus, buffer };
}

/** An HDU from its header cards: `offset` and `end` are where its header starts and ends in the file of `fileBytes` bytes. */
function describeHdu(cards, index, offset, end, fileBytes) {
  const header = new FITSHeader(cards);
  const bitpix = Number(header.get('BITPIX'));
  if (!VALID_BITPIX.has(bitpix)) throw new FITSError(`HDU ${index}: invalid BITPIX ${bitpix}.`);

  const naxis = Number(header.get('NAXIS', 0));
  const axes = [];
  for (let n = 1; n <= naxis; n++) axes.push(Number(header.get(`NAXIS${n}`, 0)));

  const type = index === 0 ? 'PRIMARY' : String(header.get('XTENSION', 'UNKNOWN')).trim();
  const gcount = Number(header.get('GCOUNT', 1));
  const pcount = Number(header.get('PCOUNT', 0));

  // Data size, FITS Standard eq. 1 and 2 (random groups have NAXIS1 = 0)
  let elements = 0;
  if (naxis > 0) {
    const groups = header.get('GROUPS', false) === true && axes[0] === 0;
    elements = (groups ? axes.slice(1) : axes).reduce((a, b) => a * b, 1);
  }
  const dataBytes = (Math.abs(bitpix) / 8) * gcount * (pcount + elements);

  const hdu = {
    index,
    type,
    name: String(header.get('EXTNAME', type === 'PRIMARY' ? 'PRIMARY' : '')).trim(),
    header,
    headerOffset: offset,
    dataOffset: end,
    dataBytes,
    bitpix,
    axes,
    isImage: (type === 'PRIMARY' || type === 'IMAGE') && naxis >= 1 && elements > 0 && pcount === 0,
    compressed: false,
    truncated: end + dataBytes > fileBytes,
  };

  // A tile-compressed image is a BINTABLE that stands in for an IMAGE extension:
  // present it as the image it represents, keeping the table header for decoding.
  if (type === 'BINTABLE' && header.get('ZIMAGE', false) === true) {
    const info = describeCompressed(header);
    Object.assign(hdu, {
      compressed: true,
      compression: info.compression,
      tableHeader: header,
      header: new FITSHeader(imageCardsFromTable(cards)),
      bitpix: info.bitpix,
      axes: info.axes,
      isImage: info.supported && info.axes.length >= 1 && info.axes.every((n) => n > 0),
    });
  }
  return hdu;
}

/**
 * The HDUs of a FITS file on disk (a File or Blob), reading only their
 * headers: the data are skipped, so a file of any size costs only its headers'
 * few kilobytes. The HDUs are as {@link parseFITS} gives them; read an image
 * from one with {@link readHduPlane}. (A gzipped file has to be decompressed
 * whole: use parseFITS on the decompressed bytes instead.)
 * @param {Blob} blob
 * @returns {Promise<HDU[]>}
 */
export async function scanFITSHeaders(blob) {
  const size = blob.size;
  if (size < BLOCK_SIZE) throw new FITSError('File is too small to be a FITS file.');
  const read = async (from, n) => new Uint8Array(await blob.slice(from, Math.min(size, from + n)).arrayBuffer());
  const hdus = [];
  let offset = 0;
  while (offset + BLOCK_SIZE <= size) {
    let bytes = await read(offset, 4 * BLOCK_SIZE);
    const kw = String.fromCharCode(...bytes.subarray(0, 9));
    if (hdus.length === 0 && kw !== 'SIMPLE  =') throw new FITSError('Not a FITS file (missing SIMPLE keyword).');
    if (hdus.length > 0 && kw.slice(0, 8) !== 'XTENSION') break;
    // Read more blocks until the header's END card is in them
    let head;
    for (;;) {
      try { head = readHeader(bytes, 0); break; } catch (err) {
        if (offset + bytes.length >= size) throw err;
        bytes = await read(offset, bytes.length * 2);
      }
    }
    const hdu = describeHdu(head.cards, hdus.length, offset, offset + head.end, size);
    hdus.push(hdu);
    offset = hdu.dataOffset + Math.ceil(hdu.dataBytes / BLOCK_SIZE) * BLOCK_SIZE;
  }
  return hdus;
}

/**
 * Rows y0 to y1 − 1 of one plane of an image HDU of a file on disk (a strip),
 * reading from the file only the bytes that hold them: for a tile-compressed
 * image, the table of tiles (once) and the tiles that cross those rows. Row 0
 * is the first row in the file, as in {@link readImagePlane}.
 * @param {Blob} blob
 * @param {HDU} hdu
 * @param {number} y0  first row
 * @param {number} y1  one past the last row
 * @param {number} [plane=0]
 * @returns {Promise<ImagePlane & {y0: number}>}  height = y1 − y0 (clipped to the image)
 */
/**
 * One plane of an image HDU of a file on disk, reading only that HDU's data
 * from the file (see {@link scanFITSHeaders}).
 * @param {Blob} blob
 * @param {HDU} hdu
 * @param {number} [plane=0]
 * @returns {Promise<ImagePlane>}
 */
export async function readHduRows(blob, hdu, y0, y1, plane = 0) {
  if (!hdu.isImage) throw new FITSError(`HDU ${hdu.index} does not contain image data.`);
  const { width, height, planes } = imageShape(hdu);
  if (plane < 0 || plane >= planes) throw new FITSError(`Plane ${plane} out of range (0-${planes - 1}).`);
  y0 = Math.max(0, Math.floor(y0));
  y1 = Math.min(height, Math.floor(y1));
  if (y1 <= y0) return { data: new (planeArray(hdu))(0), width, height: 0, y0 };
  if (hdu.compressed) return { data: await readCompressedRows(blob, hdu, plane, y0, y1), width, height: y1 - y0, y0 };
  // Uncompressed: the rows are one run of bytes
  const bpp = Math.abs(hdu.bitpix) / 8;
  const from = hdu.dataOffset + (plane * width * height + y0 * width) * bpp;
  const data = await blob.slice(from, from + (y1 - y0) * width * bpp).arrayBuffer();
  const part = readImagePlane(data, { ...hdu, dataOffset: 0, axes: [width, y1 - y0] }, 0);
  return { ...part, y0 };
}

export async function readHduPlane(blob, hdu, plane = 0) {
  const data = await blob.slice(hdu.dataOffset, hdu.dataOffset + hdu.dataBytes).arrayBuffer();
  // The image and compressed-image readers count from the start of the data
  return readImagePlane(data, { ...hdu, dataOffset: 0, headerOffset: hdu.headerOffset - hdu.dataOffset }, plane);
}

/**
 * How precisely an image HDU's values are held (from Mira MX): 64 (64-bit floats) when 32-bit floats would lose any
 * value the file stores, else 32. 32- and 64-bit integers and 64-bit floats are 64; 8- and 16-bit integers are 32
 * when their scaled values keep every step; 32-bit floats are 32 unless scaled. A tile-compressed image goes by its
 * ZBITPIX (hdu.bitpix).
 */
export function planePrecision(hdu) {
  return precisionFor({ bitpix: hdu.bitpix, bscale: Number(hdu.header.get('BSCALE', 1)), bzero: Number(hdu.header.get('BZERO', 0)) });
}

/** The array type an image HDU's values are held in: Float64Array or Float32Array (planePrecision). */
export function planeArray(hdu) {
  return planePrecision(hdu) === 64 ? Float64Array : Float32Array;
}

/** Width, height and number of planes of an image HDU. */
export function imageShape(hdu) {
  const [width = 0, height = 1, ...rest] = hdu.axes;
  const planes = rest.reduce((a, b) => a * b, 1);
  return { width, height, planes };
}

/**
 * @typedef {Object} ImagePlane
 * @property {Float32Array|Float64Array} data  Physical values (BSCALE/BZERO applied), NaN for blanks; 64-bit
 *                                when 32 bits would lose any (planePrecision, from Mira MX).
 *                                Row 0 is the FIRST row in the file, which FITS convention
 *                                displays at the BOTTOM of the image.
 * @property {number} width
 * @property {number} height
 */

/**
 * Read one 2-D plane of an image HDU as physical values.
 *
 * @param {ArrayBuffer} buffer
 * @param {HDU} hdu
 * @param {number} [plane=0] Plane index for cubes (NAXIS3 and above flattened)
 * @returns {ImagePlane}
 */
export function readImagePlane(buffer, hdu, plane = 0) {
  if (!hdu.isImage) throw new FITSError(`HDU ${hdu.index} does not contain image data.`);
  const { width, height, planes } = imageShape(hdu);
  if (plane < 0 || plane >= planes) throw new FITSError(`Plane ${plane} out of range (0-${planes - 1}).`);
  if (hdu.compressed) return readCompressedPlane(buffer, hdu, plane);

  const bytesPerPixel = Math.abs(hdu.bitpix) / 8;
  const n = width * height;
  const start = hdu.dataOffset + plane * n * bytesPerPixel;
  const available = Math.max(0, Math.min(n, Math.floor((buffer.byteLength - start) / bytesPerPixel)));

  const view = new DataView(buffer);
  const out = new (planeArray(hdu))(n).fill(NaN); // pixels missing from a truncated file stay NaN

  const bscale = Number(hdu.header.get('BSCALE', 1));
  const bzero = Number(hdu.header.get('BZERO', 0));
  const blankValue = hdu.header.get('BLANK');
  const hasBlank = hdu.bitpix > 0 && typeof blankValue === 'number';
  const blank = hasBlank ? blankValue : 0;
  const scaled = bscale !== 1 || bzero !== 0;

  // FITS is big-endian, hence the `false` littleEndian flag everywhere.
  // Branch per BITPIX outside the loop so each loop stays tight.
  switch (hdu.bitpix) {
    case 8:
      for (let i = 0, o = start; i < available; i++, o++) {
        const v = view.getUint8(o);
        out[i] = hasBlank && v === blank ? NaN : v * bscale + bzero;
      }
      break;
    case 16:
      for (let i = 0, o = start; i < available; i++, o += 2) {
        const v = view.getInt16(o, false);
        out[i] = hasBlank && v === blank ? NaN : v * bscale + bzero;
      }
      break;
    case 32:
      for (let i = 0, o = start; i < available; i++, o += 4) {
        const v = view.getInt32(o, false);
        out[i] = hasBlank && v === blank ? NaN : v * bscale + bzero;
      }
      break;
    case 64: {
      const blankBig = hasBlank ? BigInt(blank) : 0n;
      for (let i = 0, o = start; i < available; i++, o += 8) {
        const v = view.getBigInt64(o, false);
        out[i] = hasBlank && v === blankBig ? NaN : Number(v) * bscale + bzero;
      }
      break;
    }
    case -32:
      for (let i = 0, o = start; i < available; i++, o += 4) {
        const v = view.getFloat32(o, false);
        out[i] = scaled ? v * bscale + bzero : v;
      }
      break;
    case -64:
      for (let i = 0, o = start; i < available; i++, o += 8) {
        const v = view.getFloat64(o, false);
        out[i] = scaled ? v * bscale + bzero : v;
      }
      break;
    default:
      throw new FITSError(`Unsupported BITPIX ${hdu.bitpix}.`);
  }

  return { data: out, width, height };
}
