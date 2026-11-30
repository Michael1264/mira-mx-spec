/**
 * Reading TIFF images, and turning them into FITS, so that the rest of Mira
 * treats them as it treats FITS images. No DOM (unit-tested).
 *
 * Follows the TIFF 6.0 specification (Adobe 1992), with BigTIFF (64-bit
 * offsets, magic 43), the Deflate compression of Adobe's TIFF Technical
 * Note 3 / PageMaker 6.0 supplement, the floating-point predictor of Adobe
 * Photoshop TIFF Technical Note 3, half-precision floats, and the Exif 2.3
 * private directory (tag 34665) for the camera's settings.
 *
 * Read: one or more images (directories; reduced-resolution copies and masks
 * are skipped), in strips or tiles; 1-, 2-, 4-, 8-, 16-, 32- and 64-bit
 * samples, unsigned or signed integers or floating point (16, 32, 64 bits);
 * gray (BlackIsZero or WhiteIsZero), RGB and palette color, with extra
 * samples (alpha) left out; interleaved or separate planes; no compression,
 * PackBits, LZW (with the code width growing one code early, as TIFF 6.0
 * writes it) or Deflate, each with no predictor, horizontal differencing or
 * the floating-point predictor. JPEG-compressed TIFFs (lossy) and other
 * color spaces (CMYK, YCbCr, CIE L*a*b*) are refused with the reason.
 *
 * To FITS: TIFF stores the top row first and FITS the bottom row first, so
 * the rows are reversed (no values change), after the Orientation tag's turn
 * or mirror, so the image looks as it does in other programs, with FITS row 1
 * at the bottom. Values are kept exactly: 8-bit unsigned as BITPIX 8,
 * 16- and 32-bit unsigned with BZERO 2^15 or 2^31, signed 8-bit with BZERO −128,
 * floats as BITPIX −32 or −64 (half floats as −32). Gray images become a 2-D
 * image, RGB and palette images a cube of three planes (FILTER1–3 Red,
 * Green, Blue), several images one HDU each. The camera's time (with its
 * time zone, as DATE-OBS in UTC; without one, as DATE-LOC), exposure, ISO,
 * aperture, focal length, make and model, and software go into the header.
 */

import { inflate } from './inflate.js';
import { formatCard } from './fits-writer.js';
import { BLOCK_SIZE, CARD_SIZE } from './fits-parser.js';

// ------------------------------------------------------------ tags

const T = {
  NewSubfileType: 254, ImageWidth: 256, ImageLength: 257, BitsPerSample: 258, Compression: 259,
  Photometric: 262, ImageDescription: 270, Make: 271, Model: 272, StripOffsets: 273, Orientation: 274,
  SamplesPerPixel: 277, RowsPerStrip: 278, StripByteCounts: 279, PlanarConfiguration: 284,
  Software: 305, DateTime: 306, Artist: 315, Predictor: 317, ColorMap: 320,
  TileWidth: 322, TileLength: 323, TileOffsets: 324, TileByteCounts: 325, ExtraSamples: 338, SampleFormat: 339,
  Copyright: 33432, ExifIFD: 34665, ICCProfile: 34675,
};
const EXIF = {
  ExposureTime: 33434, FNumber: 33437, ISO: 34855, DateTimeOriginal: 36867, OffsetTimeOriginal: 36881,
  SubSecTimeOriginal: 37521, FocalLength: 37386, BodySerialNumber: 42033, LensModel: 42036,
};
/** Bytes of each field type: BYTE, ASCII, SHORT, LONG, RATIONAL, SBYTE, UNDEFINED, SSHORT, SLONG, SRATIONAL, FLOAT, DOUBLE, IFD, …, LONG8, SLONG8, IFD8. */
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };

export const TIFF_COMPRESSIONS = { 1: 'none', 5: 'LZW', 8: 'Deflate', 32946: 'Deflate', 32773: 'PackBits', 6: 'JPEG (old)', 7: 'JPEG', 2: 'CCITT', 3: 'CCITT fax 3', 4: 'CCITT fax 4', 34712: 'JPEG 2000', 50000: 'Zstandard', 34887: 'LERC', 34925: 'LZMA', 50001: 'WebP' };
const PHOTOMETRIC = { 0: 'gray (white is zero)', 1: 'gray', 2: 'RGB', 3: 'palette color', 4: 'transparency mask', 5: 'CMYK', 6: 'YCbCr', 8: 'CIE L*a*b*', 9: 'ICC L*a*b*', 10: 'ITU L*a*b*', 32803: 'color filter array (camera raw)', 32844: 'LogL', 32845: 'LogLuv', 34892: 'linear raw' };

/** Whether bytes start as a TIFF file does ("II*\0", "MM\0*", or BigTIFF's 43). */
export function isTIFF(buffer) {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  if (b.length < 4) return false;
  return (b[0] === 0x49 && b[1] === 0x49 && (b[2] === 42 || b[2] === 43) && b[3] === 0)
    || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && (b[3] === 42 || b[3] === 43));
}

/** File names Mira opens as TIFF. */
export const TIFF_NAME = /\.tiff?$/i;

class Reader {
  constructor(buffer) {
    this.u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    this.v = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength);
    this.le = this.u8[0] === 0x49;
    const magic = this.v.getUint16(2, this.le);
    this.big = magic === 43;
    if (magic !== 42 && magic !== 43) throw new Error('This is not a TIFF file.');
    if (this.big && (this.v.getUint16(4, this.le) !== 8)) throw new Error('This BigTIFF file has an offset size Mira doesn’t read.');
  }
  u16(o) { return this.v.getUint16(o, this.le); }
  u32(o) { return this.v.getUint32(o, this.le); }
  u64(o) {
    const lo = this.v.getUint32(o + (this.le ? 0 : 4), this.le), hi = this.v.getUint32(o + (this.le ? 4 : 0), this.le);
    if (hi >= 0x200000) throw new Error('This TIFF file is too large to read.');
    return hi * 4294967296 + lo;
  }
  first() { return this.big ? this.u64(8) : this.u32(4); }
  /** The entries of the directory at o: Map tag → values, and the next directory's offset. */
  ifd(o) {
    if (o + (this.big ? 8 : 2) > this.u8.length) throw new Error('This TIFF file is cut short (a directory is past its end).');
    const n = this.big ? this.u64(o) : this.u16(o);
    const size = this.big ? 20 : 12, start = o + (this.big ? 8 : 2);
    const tags = new Map();
    for (let i = 0; i < n; i++) {
      const e = start + i * size;
      const tag = this.u16(e), type = this.u16(e + 2);
      const count = this.big ? this.u64(e + 4) : this.u32(e + 4);
      const bytes = (TYPE_SIZE[type] ?? 0) * count;
      if (!TYPE_SIZE[type]) continue;
      const inline = bytes <= (this.big ? 8 : 4);
      const at = inline ? e + (this.big ? 12 : 8) : (this.big ? this.u64(e + 12) : this.u32(e + 8));
      if (at + bytes > this.u8.length) continue; // a damaged tag: leave it out
      tags.set(tag, this.values(type, count, at));
    }
    const nx = start + n * size;
    const next = nx + (this.big ? 8 : 4) <= this.u8.length ? (this.big ? this.u64(nx) : this.u32(nx)) : 0;
    return { tags, next };
  }
  values(type, count, at) {
    if (type === 2) {
      let s = '';
      for (let i = 0; i < count; i++) s += String.fromCharCode(this.u8[at + i]);
      return s.replace(/\0+$/, '').split('\0').join('; ');
    }
    if (type === 7 || type === 1 && count > 64) return this.u8.subarray(at, at + count);
    const out = new Array(count);
    for (let i = 0; i < count; i++) {
      const p = at + i * TYPE_SIZE[type];
      switch (type) {
        case 1: out[i] = this.u8[p]; break;
        case 6: out[i] = this.v.getInt8(p); break;
        case 3: out[i] = this.u16(p); break;
        case 8: out[i] = this.v.getInt16(p, this.le); break;
        case 4: case 13: out[i] = this.u32(p); break;
        case 9: out[i] = this.v.getInt32(p, this.le); break;
        case 5: out[i] = this.u32(p) / (this.u32(p + 4) || 1); break;
        case 10: out[i] = this.v.getInt32(p, this.le) / (this.v.getInt32(p + 4, this.le) || 1); break;
        case 11: out[i] = this.v.getFloat32(p, this.le); break;
        case 12: out[i] = this.v.getFloat64(p, this.le); break;
        case 16: case 18: out[i] = this.u64(p); break;
        case 17: out[i] = this.u64(p); break;
        default: out[i] = 0;
      }
    }
    return out;
  }
}

const one = (tags, tag, dflt) => { const v = tags.get(tag); return v == null ? dflt : (Array.isArray(v) ? v[0] : v); };
const all = (tags, tag) => { const v = tags.get(tag); return v == null ? null : (Array.isArray(v) ? v : [v]); };

// ------------------------------------------------------------ decompression

/** PackBits (Apple; TIFF 6.0 section 9). */
export function unpackBits(src, size) {
  const out = new Uint8Array(size);
  let i = 0, o = 0;
  while (o < size && i < src.length) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) { for (let k = 0; k <= n; k++, i++) if (o < size) out[o++] = src[i]; }
    else if (n !== -128) { const b = src[i++], end = Math.min(size, o - n + 1); while (o < end) out[o++] = b; }
  }
  return out;
}

/**
 * LZW as TIFF 6.0 writes it (section 13): codes most significant bit first,
 * 9 to 12 bits, 256 clears the table, 257 ends; the code width grows one
 * code before the table needs it.
 */
export function unLZW(src, size) {
  const out = new Uint8Array(size);
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), length = new Int32Array(4096), first = new Uint8Array(4096);
  for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; length[i] = 1; first[i] = i; }
  let o = 0, bitPos = 0, width = 9, next = 258, old = -1;
  const total = src.length * 8;
  const read = () => {
    if (bitPos + width > total) return 257;
    let code = 0;
    for (let k = 0; k < width; k++) { const b = bitPos + k; code = (code << 1) | ((src[b >> 3] >> (7 - (b & 7))) & 1); }
    bitPos += width;
    return code;
  };
  const emit = (code) => {
    const len = length[code];
    let p = o + len - 1, c = code;
    if (p >= size) { // clip at the end
      const keep = []; while (c >= 0) { keep.push(suffix[c]); c = prefix[c]; }
      for (let k = keep.length - 1; k >= 0 && o < size; k--) out[o++] = keep[k];
      return;
    }
    while (c >= 0) { out[p--] = suffix[c]; c = prefix[c]; }
    o += len;
  };
  while (o < size) {
    const code = read();
    if (code === 257) break;
    if (code === 256) { width = 9; next = 258; old = -1; continue; }
    if (old < 0) { if (code > 255) break; emit(code); old = code; continue; }
    if (code < next) {
      emit(code);
      if (next < 4096) { prefix[next] = old; suffix[next] = first[code]; length[next] = length[old] + 1; first[next] = first[old]; next++; }
    } else if (code === next && next < 4096) {
      prefix[next] = old; suffix[next] = first[old]; length[next] = length[old] + 1; first[next] = first[old]; next++;
      emit(code);
    } else break; // a corrupt stream
    old = code;
    if (next + 1 >= (1 << width) && width < 12) width++;
  }
  return out;
}

// ------------------------------------------------------------ samples

function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

/** The typed array a page's samples are kept in. */
function sampleArray(bits, format, n) {
  if (format === 3) return bits === 64 ? new Float64Array(n) : new Float32Array(n);
  if (format === 2) return bits <= 8 ? new Int8Array(n) : bits <= 16 ? new Int16Array(n) : new Int32Array(n);
  return bits <= 8 ? new Uint8Array(n) : bits <= 16 ? new Uint16Array(n) : new Uint32Array(n);
}

/**
 * The samples of one decoded strip or tile: `rows` rows of `cols` pixels of
 * `spp` samples (interleaved) or one sample (a separate plane), with the
 * predictor undone. Returns a typed array of rows × cols × spp values.
 */
function decodeBlock(bytes, { rows, cols, spp, bits, format, predictor, le }) {
  const n = rows * cols * spp;
  const out = sampleArray(bits, format, n);
  const rowSamples = cols * spp;
  if (predictor === 3) {
    // Floating point: in each row, the bytes were differenced, after putting each sample's bytes in planes, most significant first
    const bps = bits / 8, rowBytes = rowSamples * bps;
    const v = new DataView(new ArrayBuffer(bps));
    for (let r = 0; r < rows; r++) {
      const base = r * rowBytes;
      for (let k = spp; k < rowBytes; k++) bytes[base + k] = (bytes[base + k] + bytes[base + k - spp]) & 0xff;
      for (let s = 0; s < rowSamples; s++) {
        for (let b = 0; b < bps; b++) v.setUint8(b, bytes[base + b * rowSamples + s]);
        out[r * rowSamples + s] = bits === 64 ? v.getFloat64(0, false) : bits === 32 ? v.getFloat32(0, false) : halfToFloat(v.getUint16(0, false));
      }
    }
    return out;
  }
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bits === 8) {
    for (let i = 0; i < n && i < bytes.length; i++) out[i] = format === 2 ? (bytes[i] << 24) >> 24 : bytes[i];
  } else if (bits < 8) {
    // Packed samples, most significant first, each row from a new byte
    const rowBytes = Math.ceil(rowSamples * bits / 8), mask = (1 << bits) - 1;
    for (let r = 0; r < rows; r++) for (let s = 0; s < rowSamples; s++) {
      const bit = s * bits, byte = bytes[r * rowBytes + (bit >> 3)] ?? 0;
      out[r * rowSamples + s] = (byte >> (8 - bits - (bit & 7))) & mask;
    }
  } else {
    const bps = bits / 8;
    const count = Math.min(n, Math.floor(bytes.length / bps));
    for (let i = 0; i < count; i++) {
      const p = i * bps;
      if (format === 3) out[i] = bits === 64 ? v.getFloat64(p, le) : bits === 32 ? v.getFloat32(p, le) : halfToFloat(v.getUint16(p, le));
      else if (bits === 16) out[i] = format === 2 ? v.getInt16(p, le) : v.getUint16(p, le);
      else if (bits === 32) out[i] = format === 2 ? v.getInt32(p, le) : v.getUint32(p, le);
      else if (bits === 24) out[i] = le ? bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) : (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2];
      else throw new Error(`Mira doesn’t read ${bits}-bit integer samples.`);
    }
  }
  if (predictor === 2) {
    // Horizontal differencing: each sample is its difference from the same sample of the pixel before, modulo its width
    const mod = format !== 3 && bits < 32 ? 2 ** bits : 0;
    for (let r = 0; r < rows; r++) {
      const base = r * rowSamples;
      for (let s = spp; s < rowSamples; s++) {
        let x = out[base + s] + out[base + s - spp];
        if (mod) { x %= mod; if (format === 2) { if (x >= mod / 2) x -= mod; else if (x < -mod / 2) x += mod; } else if (x < 0) x += mod; }
        out[base + s] = x;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ reading

/**
 * Read a TIFF file's images.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {{pages: Array<{width: number, height: number, planes: ArrayLike<number>[], kind: 'gray'|'rgb', bits: number, format: number,
 *   compression: string, predictor: number, orientation: number, photometric: string, inverted: boolean, palette: boolean, alpha: number,
 *   tiled: boolean, tags: Map, exif: Map|null, icc: boolean}>, littleEndian: boolean, big: boolean, skipped: string[]}}
 *   planes: each plane top row first, as stored (before Orientation)
 */
/** The directory reader, for the camera raw formats built on TIFF (raw.js). */
export { Reader as TiffReader };

export function readTIFF(buffer) {
  const r = new Reader(buffer);
  const pages = [], skipped = [];
  let o = r.first();
  const seen = new Set();
  while (o && !seen.has(o) && pages.length + skipped.length < 1000) {
    seen.add(o);
    const { tags, next } = r.ifd(o);
    o = next;
    const sub = one(tags, T.NewSubfileType, 0);
    if (sub & 1) { skipped.push('a reduced-resolution copy'); continue; }
    if (sub & 4) { skipped.push('a transparency mask'); continue; }
    pages.push(readPage(r, tags));
  }
  if (!pages.length) throw new Error('This TIFF file has no full-size image.');
  return { pages, littleEndian: r.le, big: r.big, skipped };
}

function readPage(r, tags) {
  const width = one(tags, T.ImageWidth, 0), height = one(tags, T.ImageLength, 0);
  if (!(width > 0 && height > 0)) throw new Error('A TIFF image has no width or height.');
  const spp = one(tags, T.SamplesPerPixel, 1);
  const bitsAll = all(tags, T.BitsPerSample) ?? [1];
  const bits = bitsAll[0];
  if (bitsAll.some((b) => b !== bits)) throw new Error(`Its samples have different sizes (${bitsAll.join(', ')} bits), which Mira doesn’t read.`);
  const format = one(tags, T.SampleFormat, 1);
  if (format === 4 || format === 5 || format === 6) throw new Error('Its samples are complex numbers or of no stated type, which Mira doesn’t read.');
  if (format === 3 && ![16, 24, 32, 64].includes(bits) || format === 3 && bits === 24) throw new Error(`Mira doesn’t read ${bits}-bit floating-point samples.`);
  if (format !== 3 && ![1, 2, 4, 8, 16, 24, 32].includes(bits)) throw new Error(`Mira doesn’t read ${bits}-bit samples.`);
  const comp = one(tags, T.Compression, 1);
  const compName = TIFF_COMPRESSIONS[comp] ?? `code ${comp}`;
  if (![1, 5, 8, 32946, 32773].includes(comp)) {
    throw new Error(comp === 6 || comp === 7
      ? 'It is JPEG-compressed: lossy, so its values aren’t the camera’s or the program’s. Save it again uncompressed, or with LZW or ZIP (Deflate) compression.'
      : `Its compression (${compName}) isn’t one Mira reads: save it uncompressed, or with LZW, ZIP (Deflate) or PackBits compression.`);
  }
  const phot = one(tags, T.Photometric, spp >= 3 ? 2 : 1);
  if (![0, 1, 2, 3].includes(phot)) {
    throw new Error(phot === 32803 || phot === 34892
      ? 'It holds camera raw data (a color filter array), which Mira doesn’t read yet.'
      : `Its colors are ${PHOTOMETRIC[phot] ?? `of type ${phot}`}, which Mira doesn’t read: save it as gray or RGB.`);
  }
  const predictor = one(tags, T.Predictor, 1);
  if (predictor === 3 && format !== 3) throw new Error('It uses the floating-point predictor on integer samples, which is not valid.');
  const planar = one(tags, T.PlanarConfiguration, 1);
  const color = phot === 2 ? 3 : 1;
  if (spp < color) throw new Error(`Its RGB pixels have only ${spp} sample${spp === 1 ? '' : 's'}.`);
  const extra = spp - color;
  // Strips or tiles: each block's place and size
  const tiled = tags.has(T.TileWidth);
  const bw = tiled ? one(tags, T.TileWidth, width) : width;
  const bh = tiled ? one(tags, T.TileLength, height) : Math.min(height, one(tags, T.RowsPerStrip, height) || height);
  const offsets = all(tags, tiled ? T.TileOffsets : T.StripOffsets);
  const counts = all(tags, tiled ? T.TileByteCounts : T.StripByteCounts);
  if (!offsets) throw new Error('It doesn’t say where its pixels are.');
  const across = Math.ceil(width / bw), down = Math.ceil(height / bh);
  const perPlane = across * down;
  const sep = planar === 2 && spp > 1;
  const blocksNeeded = sep ? perPlane * spp : perPlane;
  if (offsets.length < blocksNeeded) throw new Error(`It lists ${offsets.length} blocks of pixels where ${blocksNeeded} are needed.`);
  const planes = Array.from({ length: color }, () => sampleArray(bits === 24 && format !== 3 ? 32 : bits, format === 3 && bits === 16 ? 3 : format, width * height));
  if (format === 3 && bits === 16) for (let c = 0; c < color; c++) planes[c] = new Float32Array(width * height);
  const bytesPer = (rows, cols, s) => Math.ceil(cols * s * bits / 8) * rows;
  for (let p = 0; p < (sep ? spp : 1); p++) {
    if (sep && p >= color) break; // extra samples (alpha) in planes of their own
    for (let b = 0; b < perPlane; b++) {
      const bi = sep ? p * perPlane + b : b;
      const bx = (b % across) * bw, by = Math.floor(b / across) * bh;
      const rows = tiled ? bh : Math.min(bh, height - by), cols = tiled ? bw : width;
      const s = sep ? 1 : spp;
      const want = bytesPer(rows, cols, s);
      const start = offsets[bi], len = counts?.[bi] ?? want;
      if (start >= r.u8.length) throw new Error('Its pixels are past the end of the file: the file is cut short.');
      const raw = r.u8.subarray(start, Math.min(r.u8.length, start + len));
      let bytes;
      if (comp === 1) { bytes = new Uint8Array(want); bytes.set(raw.subarray(0, want)); }
      else if (comp === 32773) bytes = unpackBits(raw, want);
      else if (comp === 5) bytes = unLZW(raw, want);
      else { const d = inflate(raw, want); bytes = new Uint8Array(want); bytes.set(d.subarray(0, want)); }
      const vals = decodeBlock(bytes, { rows, cols, spp: s, bits, format, predictor, le: r.le });
      // Into the planes, clipping a tile at the image's edges
      const cMax = Math.min(cols, width - bx), rMax = Math.min(rows, height - by);
      for (let y = 0; y < rMax; y++) {
        const dst = (by + y) * width + bx, src = y * cols * s;
        if (sep) planes[p].set(vals.subarray(src, src + cMax), dst);
        else if (s === 1) planes[0].set(vals.subarray(src, src + cMax), dst);
        else for (let x = 0; x < cMax; x++) for (let c = 0; c < color; c++) planes[c][dst + x] = vals[src + x * s + c];
      }
    }
  }
  // Palette color: each index looked up in the color map (16-bit values)
  let kind = color === 3 ? 'rgb' : 'gray', palette = false, outPlanes = planes, outBits = bits, outFormat = format;
  if (phot === 3) {
    const map = all(tags, T.ColorMap);
    const nmap = 2 ** bits;
    if (!map || map.length < 3 * nmap) throw new Error('Its palette (color map) is missing.');
    outPlanes = [0, 1, 2].map((c) => { const out = new Uint16Array(width * height); for (let i = 0; i < out.length; i++) out[i] = map[c * nmap + planes[0][i]]; return out; });
    kind = 'rgb'; palette = true; outBits = 16; outFormat = 1;
  }
  // White is zero: reversed, so more light is a larger value
  let inverted = false;
  if (phot === 0) {
    const max = format === 3 ? 1 : 2 ** bits - 1;
    const p0 = outPlanes[0];
    if (format === 2) for (let i = 0; i < p0.length; i++) p0[i] = -1 - p0[i];
    else for (let i = 0; i < p0.length; i++) p0[i] = max - p0[i];
    inverted = true;
  }
  if (bits < 8 && format !== 3) outBits = 8;
  if (bits === 24 && format !== 3) outBits = 32;
  if (format === 3 && bits === 16) outBits = 32;
  let exif = null;
  const exifAt = one(tags, T.ExifIFD, 0);
  if (exifAt) { try { exif = r.ifd(exifAt).tags; } catch { exif = null; } }
  return {
    width, height, planes: outPlanes, kind, bits: outBits, storedBits: bits, format: outFormat, compression: compName, predictor,
    orientation: one(tags, T.Orientation, 1), photometric: PHOTOMETRIC[phot], inverted, palette, alpha: extra, tiled, tags, exif,
    icc: tags.has(T.ICCProfile), iccName: iccDescription(tags.get(T.ICCProfile)),
  };
}

/** The description in an ICC profile (its 'desc' tag), such as "sRGB IEC61966-2.1". */
export function iccDescription(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 132) return '';
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = v.getUint32(128, false);
  for (let i = 0; i < n && 132 + i * 12 + 12 <= bytes.length; i++) {
    const e = 132 + i * 12;
    if (v.getUint32(e, false) !== 0x64657363) continue; // 'desc'
    const at = v.getUint32(e + 4, false), size = v.getUint32(e + 8, false);
    if (at + 12 > bytes.length) return '';
    const type = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (type === 'desc') { const len = v.getUint32(at + 8, false); return String.fromCharCode(...bytes.subarray(at + 12, Math.min(bytes.length, at + 12 + len - 1))).trim(); }
    if (type === 'mluc' && at + 28 <= bytes.length) {
      const len = v.getUint32(at + 20, false), off = v.getUint32(at + 24, false);
      let s = '';
      for (let k = 0; k + 1 < len && at + off + k + 1 < bytes.length && k < size; k += 2) s += String.fromCharCode(v.getUint16(at + off + k, false));
      return s.trim();
    }
  }
  return '';
}

// ------------------------------------------------------------ to FITS

/**
 * The stored image turned per its Orientation tag, then with the rows
 * reversed for FITS: returns the plane in FITS order (first row = bottom
 * row as seen) and its size.
 */
export function toFitsOrder(plane, width, height, orientation = 1) {
  const o = orientation >= 1 && orientation <= 8 ? orientation : 1;
  const swap = o >= 5;
  const W = swap ? height : width, H = swap ? width : height; // as seen
  const out = new plane.constructor(W * H);
  for (let j = 0; j < H; j++) {
    const Y = H - 1 - j; // the row as seen, from the top
    for (let X = 0; X < W; X++) {
      let x, y;
      switch (o) {
        case 1: x = X; y = Y; break;
        case 2: x = width - 1 - X; y = Y; break;
        case 3: x = width - 1 - X; y = height - 1 - Y; break;
        case 4: x = X; y = height - 1 - Y; break;
        case 5: x = Y; y = X; break;
        case 6: x = Y; y = W - 1 - X; break;
        case 7: x = H - 1 - Y; y = W - 1 - X; break;
        default: x = H - 1 - Y; y = X; break; // 8
      }
      out[j * W + X] = plane[y * width + x];
    }
  }
  return { data: out, width: W, height: H };
}

/** A plane with its rows in the opposite order. */
function flipRows(plane, width, height) {
  const out = new plane.constructor(plane.length);
  for (let y = 0; y < height; y++) out.set(plane.subarray((height - 1 - y) * width, (height - y) * width), y * width);
  return out;
}

const ORIENTATIONS = { 1: 'as stored', 2: 'mirrored left to right', 3: 'turned 180°', 4: 'mirrored top to bottom', 5: 'mirrored and turned', 6: 'turned 90° clockwise', 7: 'turned and mirrored', 8: 'turned 90° counterclockwise' };

/** The FITS BITPIX and BZERO that keep a page's values exactly. */
function fitsType(page) {
  const { bits, format } = page;
  if (format === 3) return bits === 64 ? { bitpix: -64 } : { bitpix: -32 };
  if (format === 2) return bits === 8 ? { bitpix: 8, bzero: -128 } : bits === 16 ? { bitpix: 16 } : { bitpix: 32 };
  return bits === 8 ? { bitpix: 8 } : bits === 16 ? { bitpix: 16, bzero: 32768 } : { bitpix: 32, bzero: 2147483648 };
}

function exifDate(s) {
  const m = /^(\d{4}):(\d\d):(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(String(s ?? '').trim());
  return m ? { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +m[6], text: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` } : null;
}

/**
 * Header cards for a camera's Exif data: the time the picture was taken (DATE-OBS in UTC when the
 * time zone is recorded, else DATE-LOC), exposure, ISO, focal ratio and length, camera, serial
 * number and lens. `t` holds the main directory's tags (Make, Model, DateTime), `ex` the Exif
 * directory's; `kind` names the file in the comments (TIFF, PNG).
 * @returns {{cards: Array<[string, any, string?]>, notes: string[]}}
 */
export function cameraCards(t, ex, kind = 'TIFF') {
  const cards = [], notes = [];
  const str = (v) => String(v ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 68);
  const make = str(one(t, T.Make, '')), model = str(one(t, T.Model, ''));
  const inst = model.toLowerCase().startsWith(make.toLowerCase()) ? model : [make, model].filter(Boolean).join(' ');
  // When: the Exif time the picture was taken, else the file's DateTime (when it was saved)
  const taken = exifDate(ex && one(ex, EXIF.DateTimeOriginal, ''));
  const saved = exifDate(one(t, T.DateTime, ''));
  if (taken) {
    const sub = ex && String(one(ex, EXIF.SubSecTimeOriginal, '') ?? '').trim();
    const frac = /^\d+$/.test(sub ?? '') ? `.${sub}` : '';
    const zone = ex && /^([+-])(\d\d):(\d\d)$/.exec(String(one(ex, EXIF.OffsetTimeOriginal, '') ?? '').trim());
    if (zone) {
      const off = (zone[1] === '-' ? -1 : 1) * (+zone[2] * 60 + +zone[3]);
      const ms = Date.UTC(taken.y, taken.mo - 1, taken.d, taken.h, taken.mi, taken.s) - off * 60000 + (frac ? Number(`0${frac}`) * 1000 : 0);
      const iso = new Date(ms).toISOString().replace('Z', '');
      cards.push(['DATE-OBS', frac ? iso.slice(0, 19 + Math.min(4, frac.length)) : iso.slice(0, 19), '[UTC] start of exposure (Exif, camera clock)']);
      cards.push(['DATE-LOC', `${taken.text}${frac}`, `camera's local time (UTC${zone[1]}${zone[2]}:${zone[3]})`]);
    } else {
      cards.push(['DATE-LOC', `${taken.text}${frac}`, "camera's local time; time zone not recorded"]);
      notes.push('The camera’s time has no time zone, so it is kept as DATE-LOC, not DATE-OBS: add DATE-OBS (UTC) in the header to use the time.');
    }
  } else if (saved) cards.push(['DATE-FIL', saved.text, `when the ${kind} file was written (its DateTime)`]);
  const exp = ex && one(ex, EXIF.ExposureTime, 0);
  if (exp > 0) cards.push(['EXPTIME', +exp.toPrecision(8), '[s] exposure time (Exif)']);
  const iso = ex && one(ex, EXIF.ISO, 0);
  if (iso > 0) cards.push(['ISOSPEED', iso, 'ISO sensitivity (Exif)']);
  const fn = ex && one(ex, EXIF.FNumber, 0);
  if (fn > 0) cards.push(['FNUMBER', +fn.toPrecision(5), 'focal ratio (Exif)']);
  const fl = ex && one(ex, EXIF.FocalLength, 0);
  if (fl > 0) cards.push(['FOCALLEN', +fl.toPrecision(6), '[mm] focal length (Exif)']);
  if (inst) cards.push(['INSTRUME', inst, `camera (${kind === 'TIFF' ? 'TIFF' : 'Exif'} Make and Model)`]);
  const serial = ex && str(one(ex, EXIF.BodySerialNumber, ''));
  if (serial) cards.push(['CAMSERNO', serial, 'camera serial number (Exif)']);
  const lens = ex && str(one(ex, EXIF.LensModel, ''));
  if (lens) cards.push(['LENS', lens, 'lens (Exif)']);
  return { cards, notes };
}

/**
 * The tags of an Exif block (a little TIFF file, as PNG's eXIf chunk and JPEG's APP1 hold):
 * its first directory's (Make, Model, Orientation, …) and its Exif directory's.
 * @param {Uint8Array} bytes
 * @returns {{tags: Map<number, any>, exif: Map<number, any>|null}}
 */
export function readExif(bytes) {
  const r = new Reader(bytes);
  const { tags } = r.ifd(r.first());
  let exif = null;
  const at = one(tags, T.ExifIFD, 0);
  if (at) { try { exif = r.ifd(at).tags; } catch { exif = null; } }
  return { tags, exif };
}

/**
 * The header cards from a page's tags: [keyword, value, comment] lists.
 * @returns {{cards: Array<[string, any, string?]>, notes: string[]}}
 */
export function tiffCards(page, { name = '', index = 0, count = 1, now = new Date() } = {}) {
  const t = page.tags, ex = page.exif;
  const cards = [], notes = [];
  const str = (v) => String(v ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 68);
  const cam = cameraCards(t, ex);
  cards.push(...cam.cards); notes.push(...cam.notes);
  const sw = str(one(t, T.Software, ''));
  if (sw) cards.push(['SWCREATE', sw, 'software that wrote the TIFF file']);
  const artist = str(one(t, T.Artist, ''));
  if (artist) cards.push(['OBSERVER', artist, 'TIFF Artist']);
  if (page.kind === 'rgb') ['Red', 'Green', 'Blue'].forEach((c, k) => cards.push([`FILTER${k + 1}`, c, `plane ${k + 1}: ${c.toLowerCase()}`]));
  const desc = String(one(t, T.ImageDescription, '') ?? '').replace(/[^\x20-\x7e\n]/g, '').trim();
  if (desc) for (const line of desc.split(/\r?\n/).filter(Boolean).slice(0, 20)) for (let k = 0; k < line.length; k += 70) cards.push(['COMMENT', undefined, line.slice(k, k + 70)]);
  const copy = str(one(t, T.Copyright, ''));
  if (copy) cards.push(['COMMENT', undefined, `Copyright: ${copy}`.slice(0, 72)]);
  // What was done
  const fmt = page.format === 3 ? 'floating-point' : page.format === 2 ? 'signed' : 'unsigned';
  cards.push(['HISTORY', undefined, `Read from TIFF ${name ? name.slice(0, 40) + ' ' : ''}by Mira MX`.slice(0, 72)]);
  if (count > 1) cards.push(['HISTORY', undefined, `  image ${index + 1} of ${count} in the file`]);
  cards.push(['HISTORY', undefined, `  ${page.storedBits}-bit ${fmt} ${page.palette ? 'palette color' : page.kind === 'rgb' ? 'RGB' : 'gray'}, ${page.compression} compression${page.predictor > 1 ? `, predictor ${page.predictor}` : ''}`.slice(0, 72)]);
  cards.push(['HISTORY', undefined, page.bottomFirst ? '  read as stored bottom row first (setting): rows not reversed' : `  ${page.orientation !== 1 ? `${ORIENTATIONS[page.orientation] ?? 'oriented'} as its Orientation tag says, ` : ''}rows reversed: row 1 is the bottom`.slice(0, 72)]);
  if (page.inverted) cards.push(['HISTORY', undefined, '  values reversed (stored white is zero): larger is brighter']);
  if (page.alpha) cards.push(['HISTORY', undefined, `  ${page.alpha} extra sample${page.alpha === 1 ? '' : 's'} (alpha) left out`]);
  if (page.palette) cards.push(['HISTORY', undefined, '  palette indices replaced by the palette’s 16-bit red, green, blue']);
  // Linear or not
  const linear = linearity(page);
  if (!linear.linear) { cards.push(['COMMENT', undefined, `Not linear: ${linear.why}`.slice(0, 72)]); notes.push(`${linear.why[0].toUpperCase()}${linear.why.slice(1)}; photometry on it is not reliable.`); }
  void now;
  return { cards, notes };
}

/**
 * Whether a page's values are likely proportional to the light: not when
 * 8-bit, palette color, or tagged with a display (sRGB, Adobe RGB, …) profile.
 */
export function linearity(page) {
  const icc = page.iccName || '';
  if (page.palette) return { linear: false, why: 'a palette-color picture, not measurements' };
  if (page.storedBits < 8 && page.format !== 3) return { linear: false, why: `a ${page.storedBits}-bit picture (${2 ** page.storedBits} levels), not measurements` };
  if (page.storedBits === 8 && page.format !== 3) return { linear: false, why: '8-bit values, usually stretched for display' };
  if (/sRGB|Adobe RGB|Display P3|ProPhoto|gamma|Dot Gain|Gray Gamma/i.test(icc) && !/linear/i.test(icc)) return { linear: false, why: `its color profile (${icc.slice(0, 30)}) is for display` };
  return { linear: true, why: '' };
}

/**
 * A TIFF file as the bytes of a FITS file: one HDU per image (the first the
 * primary), rows in FITS order.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {{name?: string, now?: Date}} [o]
 * @returns {{fits: ArrayBuffer, pages: number, notes: string[], summary: string}}
 */
export function tiffToFITS(buffer, { name = '', now = new Date(), bottomFirst = false } = {}) {
  const t = readTIFF(buffer);
  // A file written bottom row first (as some older programs did, against the standard): its rows are already in FITS order
  if (bottomFirst) for (const page of t.pages) { page.planes = page.planes.map((p) => flipRows(p, page.width, page.height)); page.bottomFirst = true; }
  const parts = [], notes = [];
  t.pages.forEach((page, i) => {
    const planes = page.planes.map((p) => toFitsOrder(p, page.width, page.height, page.orientation));
    const { width, height } = planes[0];
    const { bitpix, bzero = 0 } = fitsType(page);
    const axes = planes.length > 1 ? [width, height, planes.length] : [width, height];
    const head = [];
    if (i === 0) head.push(formatCard('SIMPLE', true, 'conforms to FITS standard'));
    else head.push(formatCard('XTENSION', 'IMAGE', 'image extension'));
    head.push(formatCard('BITPIX', bitpix, 'array data type'));
    head.push(formatCard('NAXIS', axes.length, 'number of array dimensions'));
    axes.forEach((n, k) => head.push(formatCard(`NAXIS${k + 1}`, n)));
    if (i === 0 && t.pages.length > 1) head.push(formatCard('EXTEND', true, 'more images follow'));
    if (i > 0) { head.push(formatCard('PCOUNT', 0)); head.push(formatCard('GCOUNT', 1)); head.push(formatCard('EXTNAME', `IMAGE${i + 1}`, 'image in the TIFF file')); }
    if (bzero) { head.push(formatCard('BZERO', bzero, 'stored = value - BZERO')); head.push(formatCard('BSCALE', 1)); }
    head.push(formatCard('DATE', now.toISOString().slice(0, 19), '[UTC] when this FITS form was made'));
    const tc = tiffCards(page, { name, index: i, count: t.pages.length, now });
    for (const [k, v, c] of tc.cards) head.push(formatCard(k, v, c));
    for (const n of tc.notes) if (!notes.includes(n)) notes.push(n);
    head.push('END'.padEnd(CARD_SIZE));
    const headLen = Math.ceil(head.length * CARD_SIZE / BLOCK_SIZE) * BLOCK_SIZE;
    const bpp = Math.abs(bitpix) / 8, n = width * height;
    const dataLen = Math.ceil(n * planes.length * bpp / BLOCK_SIZE) * BLOCK_SIZE;
    const bytes = new Uint8Array(headLen + dataLen);
    bytes.fill(0x20, 0, headLen);
    const text = head.join('');
    for (let k = 0; k < text.length; k++) bytes[k] = text.charCodeAt(k);
    const v = new DataView(bytes.buffer, headLen);
    planes.forEach((pl, c) => {
      const d = pl.data, base = c * n;
      for (let k = 0; k < n; k++) {
        const x = d[k], at = (base + k) * bpp;
        switch (bitpix) {
          case 8: v.setUint8(at, x - bzero); break;
          case 16: v.setInt16(at, x - bzero, false); break;
          case 32: v.setInt32(at, x - bzero, false); break;
          case -32: v.setFloat32(at, x, false); break;
          default: v.setFloat64(at, x, false);
        }
      }
    });
    parts.push(bytes);
  });
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  if (t.skipped.length) notes.push(`Left out ${t.skipped.length === 1 ? t.skipped[0] : `${t.skipped.length} reduced-resolution copies or masks`}.`);
  const p0 = t.pages[0];
  const summary = `${t.pages.length > 1 ? `${t.pages.length} images, ` : ''}${p0.storedBits}-bit ${p0.format === 3 ? 'floating-point' : p0.format === 2 ? 'signed' : 'unsigned'} ${p0.palette ? 'palette' : p0.kind === 'rgb' ? 'RGB' : 'gray'} TIFF${p0.compression !== 'none' ? `, ${p0.compression}` : ''}`;
  return { fits: out.buffer, pages: t.pages.length, notes, summary };
}
