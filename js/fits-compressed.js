/**
 * Tile-compressed FITS images (the format written by fpack, usually *.fits.fz).
 *
 * The image is split into tiles (by default one row per tile); each tile is
 * compressed separately and stored as one row of a BINTABLE extension with
 * ZIMAGE = T. Floating-point images are usually quantized to integers first,
 * with a per-tile scale and offset and optional subtractive dithering.
 *
 * Supported: RICE_1, GZIP_1, GZIP_2 and NOCOMPRESS; NO_DITHER,
 * SUBTRACTIVE_DITHER_1 and SUBTRACTIVE_DITHER_2 quantization; uncompressed
 * fallback tiles (GZIP_COMPRESSED_DATA / UNCOMPRESSED_DATA columns).
 * Not supported: HCOMPRESS_1 and PLIO_1.
 *
 * Reference: FITS Standard 4.0 §10 "Representations of compressed data";
 * Pence et al. 2009, PASP 121, 414 (Rice); CFITSIO ricecomp.c, imcompress.c.
 *
 * This module has no imports from fits-parser.js (to avoid a module cycle);
 * it receives the parsed header objects from there.
 */

import { inflate } from './inflate.js';
import { precisionFor } from './pixels.js';

export const SUPPORTED_COMPRESSION = new Set(['RICE_1', 'RICE_ONE', 'GZIP_1', 'GZIP_2', 'NOCOMPRESS']);

// Keywords of the binary table that have no meaning for the image itself
const TABLE_ONLY = /^(XTENSION|BITPIX|NAXIS\d*|PCOUNT|GCOUNT|TFIELDS|TTYPE\d+|TFORM\d+|TUNIT\d+|TSCAL\d+|TZERO\d+|TDIM\d+|TNULL\d+|THEAP|ZIMAGE|ZCMPTYPE|ZTILE\d+|ZNAME\d+|ZVAL\d+|ZQUANTIZ|ZDITHER0|ZHECKSUM|ZDATASUM|ZBLANK|ZSCALE|ZZERO|CHECKSUM|DATASUM)$/;
const RENAMED = { ZSIMPLE: 'SIMPLE', ZTENSION: 'XTENSION', ZBITPIX: 'BITPIX', ZNAXIS: 'NAXIS', ZPCOUNT: 'PCOUNT', ZGCOUNT: 'GCOUNT', ZEXTEND: 'EXTEND' };

/**
 * Turn the cards of a compressed-image table header into the cards of the
 * image header it represents (ZBITPIX → BITPIX, ZNAXISn → NAXISn, table
 * keywords dropped). Used for display and WCS.
 * @param {Array<{keyword: string, value: any, comment: string, raw: string}>} cards
 */
export function imageCardsFromTable(cards) {
  const out = [];
  for (const c of cards) {
    let key = c.keyword;
    const m = /^ZNAXIS(\d+)$/.exec(key);
    const newKey = m ? `NAXIS${m[1]}` : RENAMED[key];
    if (newKey) {
      out.push({ ...c, keyword: newKey, raw: newKey.padEnd(8) + c.raw.slice(8) });
    } else if (key === 'ZBLOCKED' || TABLE_ONLY.test(key)) {
      continue;
    } else {
      out.push(c);
    }
  }
  if (!out.some((c) => c.keyword === 'SIMPLE' || c.keyword === 'XTENSION')) {
    out.unshift({
      keyword: 'XTENSION', value: 'IMAGE', comment: 'stored tile-compressed in the file',
      raw: "XTENSION= 'IMAGE   '           / stored tile-compressed in the file".padEnd(80),
    });
  }
  return out;
}

// ------------------------------------------------------------ binary table columns

const TYPE_BYTES = { L: 1, X: 1, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16, P: 8, Q: 16 };

/** Parse a TFORMn value such as '1PB(1234)', '1D' or '1QB'. */
function parseTForm(tform) {
  const m = /^\s*(\d*)([LXBIJKAEDCMPQ])([LXBIJKAEDCM]?)/i.exec(tform);
  if (!m) throw new Error(`Unsupported column format '${tform}'.`);
  const repeat = m[1] === '' ? 1 : Number(m[1]);
  const code = m[2].toUpperCase();
  const bytes = code === 'X' ? Math.ceil(repeat / 8) : repeat * TYPE_BYTES[code];
  return { repeat, code, elem: m[3].toUpperCase(), bytes };
}

function tableColumns(th) {
  const cols = {};
  let offset = 0;
  const n = Number(th.get('TFIELDS', 0));
  for (let i = 1; i <= n; i++) {
    const f = parseTForm(String(th.get(`TFORM${i}`, '')));
    const name = String(th.get(`TTYPE${i}`, `COL${i}`)).trim().toUpperCase();
    cols[name] = { ...f, offset };
    offset += f.bytes;
  }
  return cols;
}

function readScalar(view, pos, code) {
  switch (code) {
    case 'B': return view.getUint8(pos);
    case 'I': return view.getInt16(pos, false);
    case 'J': return view.getInt32(pos, false);
    case 'K': return Number(view.getBigInt64(pos, false));
    case 'E': return view.getFloat32(pos, false);
    case 'D': return view.getFloat64(pos, false);
    default: throw new Error(`Unsupported column type ${code}.`);
  }
}

/** Read a variable-length array descriptor: {count, offset into heap}. */
function readDescriptor(view, pos, code) {
  if (code === 'P') return { count: view.getUint32(pos, false), offset: view.getUint32(pos + 4, false) };
  return { count: Number(view.getBigUint64(pos, false)), offset: Number(view.getBigUint64(pos + 8, false)) };
}

// ------------------------------------------------------------ Rice decompression

const NONZERO_COUNT = new Uint8Array(256);
for (let i = 1; i < 256; i++) NONZERO_COUNT[i] = 32 - Math.clz32(i);

/**
 * Rice decompression (port of CFITSIO fits_rdecomp / _short / _byte).
 * @param {Uint8Array} c        compressed bytes
 * @param {number} nx           number of pixels
 * @param {number} nblock       BLOCKSIZE (usually 32)
 * @param {1|2|4} bytepix       BYTEPIX
 * @returns {Int32Array}
 */
export function riceDecompress(c, nx, nblock, bytepix) {
  const fsbits = bytepix === 1 ? 3 : bytepix === 2 ? 4 : 5;
  const fsmax = bytepix === 1 ? 6 : bytepix === 2 ? 14 : 25;
  const bbits = 8 * bytepix;
  const out = new Int32Array(nx);
  const wrap = bytepix === 4 ? (v) => v | 0 : bytepix === 2 ? (v) => (v << 16) >> 16 : (v) => v & 0xff;

  let ci = 0;
  let lastpix = 0;
  for (let k = 0; k < bytepix; k++) lastpix = lastpix * 256 + (c[ci++] | 0);
  lastpix = wrap(lastpix);

  let b = c[ci++] | 0; // bit buffer
  let nbits = 8; // number of valid bits in b
  const undo = (diff) => (diff % 2 === 0 ? diff / 2 : -(diff + 1) / 2); // zig-zag → signed

  for (let i = 0; i < nx;) {
    nbits -= fsbits;
    while (nbits < 0) { b = (b << 8) | (c[ci++] | 0); nbits += 8; }
    const fs = (b >>> nbits) - 1;
    b &= (1 << nbits) - 1;
    let imax = i + nblock;
    if (imax > nx) imax = nx;

    if (fs < 0) {
      // Low-entropy block: all differences are zero
      for (; i < imax; i++) out[i] = lastpix;
    } else if (fs === fsmax) {
      // High-entropy block: differences stored verbatim in bbits bits
      for (; i < imax; i++) {
        let k = bbits - nbits;
        let diff = nbits > 0 ? (b * 2 ** k) : 0;
        for (k -= 8; k >= 0; k -= 8) {
          b = c[ci++] | 0;
          diff += b * 2 ** k;
        }
        if (nbits > 0) {
          b = c[ci++] | 0;
          diff += b >>> -k;
          b &= (1 << nbits) - 1;
        } else {
          b = 0;
        }
        lastpix = out[i] = wrap(undo(diff) + lastpix);
      }
    } else {
      // Normal block: unary-coded high bits + fs low bits
      for (; i < imax; i++) {
        while (b === 0) { nbits += 8; b = c[ci++] | 0; }
        const nzero = nbits - NONZERO_COUNT[b];
        nbits -= nzero + 1;
        b ^= 1 << nbits; // clear the leading 1
        nbits -= fs;
        while (nbits < 0) { b = (b << 8) | (c[ci++] | 0); nbits += 8; }
        const diff = nzero * 2 ** fs + (b >>> nbits);
        b &= (1 << nbits) - 1;
        lastpix = out[i] = wrap(undo(diff) + lastpix);
      }
    }
    if (ci > c.length + 8) throw new Error('Rice-compressed tile is truncated.');
  }
  return out;
}

// ------------------------------------------------------------ dithering

const N_RANDOM = 10000;
let randomValues = null;

/** The FITS-standard sequence of 10 000 pseudo-random numbers (Park & Miller). */
function getRandomValues() {
  if (randomValues) return randomValues;
  randomValues = new Float32Array(N_RANDOM);
  const a = 16807;
  const m = 2147483647;
  let seed = 1;
  for (let i = 0; i < N_RANDOM; i++) {
    const temp = a * seed;
    seed = temp - m * Math.floor(temp / m);
    randomValues[i] = seed / m;
  }
  // Self-check required by the standard
  if (seed !== 1043618065) throw new Error('Dither random-number generator check failed.');
  return randomValues;
}

const NULL_VALUE = -2147483647;
const ZERO_VALUE = -2147483646;

// ------------------------------------------------------------ helpers

/** Undo GZIP_2 byte shuffling (all most-significant bytes first, etc.). */
function unshuffle(bytes, size) {
  const n = Math.floor(bytes.length / size);
  const out = new Uint8Array(n * size);
  for (let j = 0; j < size; j++) {
    const base = j * n;
    for (let i = 0; i < n; i++) out[i * size + j] = bytes[base + i];
  }
  return out;
}

/** Decode big-endian values of a given element type from bytes. */
function decodeValues(bytes, code, n) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = TYPE_BYTES[code];
  const count = Math.min(n, Math.floor(bytes.length / size));
  const out = new Float64Array(n).fill(NaN);
  for (let i = 0; i < count; i++) out[i] = readScalar(view, i * size, code);
  return out;
}

const BITPIX_CODE = { 8: 'B', 16: 'I', 32: 'J', 64: 'K', '-32': 'E', '-64': 'D' };

/**
 * Describe the compressed image so the parser can treat it like any image HDU.
 * @param {*} th  table header (FITSHeader)
 */
export function describeCompressed(th) {
  const zbitpix = Number(th.get('ZBITPIX'));
  const naxis = Number(th.get('ZNAXIS', 0));
  const axes = [];
  for (let n = 1; n <= naxis; n++) axes.push(Number(th.get(`ZNAXIS${n}`, 0)));
  const compression = String(th.get('ZCMPTYPE', '')).trim().toUpperCase();
  return { bitpix: zbitpix, axes, compression, supported: SUPPORTED_COMPRESSION.has(compression) };
}

/**
 * Decode one tile (one table row) to an array of physical values.
 * @returns {Float64Array|Float32Array}
 */
function decodeTile(ctx, row, n) {
  const { view, bytes, cols, rowStart, heapStart, th, compression, zbitpix, imageHeader } = ctx;
  const pos = rowStart + row * ctx.rowBytes;

  const colValue = (name, fallbackKeyword) => {
    const col = cols[name];
    if (col && col.code !== 'P' && col.code !== 'Q') return readScalar(view, pos + col.offset, col.code);
    return fallbackKeyword && th.has(fallbackKeyword) ? Number(th.get(fallbackKeyword)) : undefined;
  };
  const heapBytes = (name) => {
    const col = cols[name];
    if (!col || (col.code !== 'P' && col.code !== 'Q')) return null;
    const { count, offset } = readDescriptor(view, pos + col.offset, col.code);
    if (!count) return null;
    const start = heapStart + offset;
    const len = count * (TYPE_BYTES[col.elem] || 1);
    if (start + len > bytes.length) throw new Error('Compressed tile extends past the end of the file.');
    return { data: bytes.subarray(start, start + len), elem: col.elem };
  };

  const zscale = colValue('ZSCALE', 'ZSCALE');
  const zzero = colValue('ZZERO', 'ZZERO');
  const quantized = zbitpix < 0 && zscale !== undefined;
  const zblank = colValue('ZBLANK', 'ZBLANK');

  let ints = null; // Int32Array or Float64Array of stored integer values
  let floats = null; // already-physical floats (lossless / uncompressed tiles)

  const compressed = heapBytes('COMPRESSED_DATA');
  if (compressed) {
    const intBytes = quantized ? 4 : Math.abs(zbitpix) / 8;
    const intCode = quantized ? 'J' : BITPIX_CODE[zbitpix];
    if (compression === 'RICE_1' || compression === 'RICE_ONE') {
      const blocksize = Number(ctx.params.BLOCKSIZE ?? 32);
      const bytepix = Number(ctx.params.BYTEPIX ?? 4);
      ints = riceDecompress(compressed.data, n, blocksize, bytepix);
    } else if (compression === 'GZIP_1' || compression === 'GZIP_2') {
      let raw = inflate(compressed.data, n * intBytes);
      if (compression === 'GZIP_2' && intBytes > 1) raw = unshuffle(raw, intBytes);
      const vals = decodeValues(raw, intCode, n);
      if (quantized || zbitpix > 0) ints = vals; else floats = vals;
    } else if (compression === 'NOCOMPRESS') {
      const vals = decodeValues(compressed.data, intCode, n);
      if (quantized || zbitpix > 0) ints = vals; else floats = vals;
    } else {
      throw new Error(`${compression || 'Unknown'} compression is not supported yet.`);
    }
  } else {
    // Tiles that could not be quantized are stored losslessly in other columns
    const gz = heapBytes('GZIP_COMPRESSED_DATA');
    const unc = heapBytes('UNCOMPRESSED_DATA');
    if (gz) {
      const size = Math.abs(zbitpix) / 8;
      let raw = inflate(gz.data, n * size);
      if (compression === 'GZIP_2' && size > 1) raw = unshuffle(raw, size);
      floats = decodeValues(raw, BITPIX_CODE[zbitpix], n);
    } else if (unc) {
      floats = decodeValues(unc.data, unc.elem, n);
    } else {
      return new Float64Array(n).fill(NaN); // empty tile
    }
  }

  const out = new ctx.Values(n);
  if (floats) {
    out.set(floats);
    return out;
  }

  if (quantized) {
    const method = ctx.quantize;
    const scale = zscale;
    const zero = zzero ?? 0;
    if (method === 'SUBTRACTIVE_DITHER_1' || method === 'SUBTRACTIVE_DITHER_2') {
      const rand = getRandomValues();
      let iseed = (row + ctx.zdither0 - 1) % N_RANDOM; // row is 0-based, tiles are 1-based
      let next = Math.floor(rand[iseed] * 500);
      const dither2 = method === 'SUBTRACTIVE_DITHER_2';
      for (let i = 0; i < n; i++) {
        const v = ints[i];
        if (v === NULL_VALUE || (zblank !== undefined && v === zblank)) out[i] = NaN;
        else if (dither2 && v === ZERO_VALUE) out[i] = 0;
        else out[i] = (v - rand[next] + 0.5) * scale + zero;
        if (++next === N_RANDOM) {
          if (++iseed === N_RANDOM) iseed = 0;
          next = Math.floor(rand[iseed] * 500);
        }
      }
    } else {
      for (let i = 0; i < n; i++) {
        const v = ints[i];
        out[i] = zblank !== undefined && v === zblank ? NaN : v * scale + zero;
      }
    }
    return out;
  }

  // Integer image: apply the original BSCALE/BZERO and BLANK
  const bscale = Number(imageHeader.get('BSCALE', 1));
  const bzero = Number(imageHeader.get('BZERO', 0));
  const blank = zblank ?? (typeof imageHeader.get('BLANK') === 'number' ? imageHeader.get('BLANK') : undefined);
  for (let i = 0; i < n; i++) {
    const v = ints[i];
    out[i] = blank !== undefined && v === blank ? NaN : v * bscale + bzero;
  }
  return out;
}

/** Decoding context for a compressed image whose table rows start at `rowStart` and heap at `heapStart` in `bytes`. */
function compressedContext(hdu, bytes, rowStart, heapStart) {
  const th = hdu.tableHeader;
  const params = {};
  for (let i = 1; th.has(`ZNAME${i}`); i++) {
    params[String(th.get(`ZNAME${i}`)).trim().toUpperCase()] = th.get(`ZVAL${i}`);
  }
  return {
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    bytes,
    cols: tableColumns(th),
    rowBytes: Number(th.get('NAXIS1')),
    rowStart,
    heapStart,
    th,
    imageHeader: hdu.header,
    compression: hdu.compression,
    zbitpix: hdu.bitpix,
    params,
    quantize: String(th.get('ZQUANTIZ', 'NO_DITHER')).trim().toUpperCase(),
    zdither0: Number(th.get('ZDITHER0', 1)),
    // values held in 64 bits when the original's type needs them (pixels.js precisionFor)
    Values: precisionFor({ bitpix: hdu.bitpix, bscale: Number(hdu.header.get('BSCALE', 1)), bzero: Number(hdu.header.get('BZERO', 0)) }) === 64 ? Float64Array : Float32Array,
  };
}

/**
 * The tiles of a compressed image that hold rows y0 to y1 − 1 of a plane:
 * each with its table row and its start and size in every dimension.
 */
function tilesForRows(hdu, plane, y0, y1) {
  const th = hdu.tableHeader;
  const axes = hdu.axes;
  const ndim = axes.length;
  const tile = axes.map((n, d) => Math.min(n, Number(th.get(`ZTILE${d + 1}`, d === 0 ? n : 1))));
  const ntiles = axes.map((n, d) => Math.ceil(n / tile[d]));
  // Coordinates of the requested plane in dimensions 3..N
  const coord = new Array(ndim).fill(0);
  let rest = plane;
  for (let d = 2; d < ndim; d++) {
    coord[d] = rest % axes[d];
    rest = Math.floor(rest / axes[d]);
  }
  const tiles = [];
  const th1 = tile[1] ?? 1;
  for (let ty = Math.floor(y0 / th1); ty <= Math.floor((y1 - 1) / th1) && ty < (ntiles[1] ?? 1); ty++) {
    for (let tx = 0; tx < ntiles[0]; tx++) {
      const tc = [tx, ty];
      for (let d = 2; d < ndim; d++) tc[d] = Math.floor(coord[d] / tile[d]);
      let row = 0;
      for (let d = ndim - 1; d >= 0; d--) row = row * ntiles[d] + (tc[d] ?? 0);
      const start = tc.map((t, d) => t * tile[d]);
      const size = start.map((st, d) => Math.min(tile[d], axes[d] - st));
      tiles.push({ row, start, size, coord });
    }
  }
  return tiles;
}

/** Decode tiles and copy rows y0 to y1 − 1 of the plane into a new array of (y1 − y0) rows. */
function decodeRows(ctx, hdu, tiles, y0, y1) {
  const width = hdu.axes[0];
  const ndim = hdu.axes.length;
  const out = new ctx.Values(width * (y1 - y0));
  for (const { row, start, size, coord } of tiles) {
    const n = size.reduce((a, b) => a * b, 1);
    const values = decodeTile(ctx, row, n);
    // Offset of the requested plane inside this tile
    let planeOffset = 0;
    for (let d = ndim - 1; d >= 2; d--) planeOffset = planeOffset * size[d] + (coord[d] - start[d]);
    const sx = size[0];
    const sy = size[1] ?? 1;
    const ty0 = start[1] ?? 0;
    for (let y = Math.max(0, y0 - ty0); y < sy && ty0 + y < y1; y++) {
      const src = (planeOffset * sy + y) * sx;
      out.set(values.subarray(src, src + sx), (ty0 + y - y0) * width + start[0]);
    }
  }
  return out;
}

/**
 * Read one 2-D plane of a tile-compressed image.
 * @param {ArrayBuffer} buffer
 * @param {import('./fits-parser.js').HDU} hdu  (hdu.tableHeader, hdu.header = image header)
 * @param {number} plane
 * @returns {{data: Float32Array|Float64Array, width: number, height: number}}  64-bit as the parser's planePrecision says
 */
export function readCompressedPlane(buffer, hdu, plane) {
  const th = hdu.tableHeader;
  const width = hdu.axes[0];
  const height = hdu.axes[1] ?? 1;
  const rowBytes = Number(th.get('NAXIS1'));
  const nrows = Number(th.get('NAXIS2'));
  const ctx = compressedContext(hdu, new Uint8Array(buffer), hdu.dataOffset, hdu.dataOffset + Number(th.get('THEAP', rowBytes * nrows)));
  return { data: decodeRows(ctx, hdu, tilesForRows(hdu, plane, 0, height), 0, height), width, height };
}

/** The table rows of compressed images read from files, kept while the HDU is in use. */
const tableRows = new WeakMap();

/**
 * Rows y0 to y1 − 1 of one plane of a tile-compressed image in a file (a File
 * or Blob), reading from the file only the table of tiles (once per HDU) and
 * the compressed bytes of the tiles that hold those rows.
 * @param {Blob} blob
 * @param {import('./fits-parser.js').HDU} hdu  with offsets in the file
 * @returns {Promise<Float32Array|Float64Array>}  (y1 − y0) rows of hdu.axes[0] pixels
 */
export async function readCompressedRows(blob, hdu, plane, y0, y1) {
  const th = hdu.tableHeader;
  const rowBytes = Number(th.get('NAXIS1'));
  const nrows = Number(th.get('NAXIS2'));
  let table = tableRows.get(hdu);
  if (!table) {
    table = new Uint8Array(await blob.slice(hdu.dataOffset, hdu.dataOffset + rowBytes * nrows).arrayBuffer());
    tableRows.set(hdu, table);
  }
  const tiles = tilesForRows(hdu, plane, y0, y1);
  // Where those tiles' bytes are in the heap
  const cols = tableColumns(th);
  const heapCols = Object.values(cols).filter((c) => c.code === 'P' || c.code === 'Q');
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let lo = Infinity, hi = 0;
  for (const { row } of tiles) {
    for (const c of heapCols) {
      const { count, offset } = readDescriptor(view, row * rowBytes + c.offset, c.code);
      if (!count) continue;
      lo = Math.min(lo, offset);
      hi = Math.max(hi, offset + count * (TYPE_BYTES[c.elem] || 1));
    }
  }
  if (!Number.isFinite(lo)) lo = hi = 0;
  const heapAt = hdu.dataOffset + Number(th.get('THEAP', rowBytes * nrows));
  const heap = new Uint8Array(await blob.slice(heapAt + lo, heapAt + hi).arrayBuffer());
  // The table, then the part of the heap: the heap's offsets count from (table length − lo)
  const bytes = new Uint8Array(table.length + heap.length);
  bytes.set(table, 0);
  bytes.set(heap, table.length);
  return decodeRows(compressedContext(hdu, bytes, 0, table.length - lo), hdu, tiles, y0, y1);
}
