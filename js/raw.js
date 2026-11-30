/**
 * Camera raw images: DNG, Canon CR2, and uncompressed Nikon NEF and Sony
 * ARW, read as FITS images of the sensor's color filter array (one value a
 * pixel, BAYERPAT naming the filter colors) or, for linear DNG, as a color
 * cube. Own code, after the published descriptions:
 *  - Adobe Digital Negative (DNG) Specification, version 1.6 (2020): the
 *    raw image IFD (NewSubfileType 0, PhotometricInterpretation 32803 CFA
 *    or 34892 LinearRaw), packed samples, tiles, lossless JPEG (compression
 *    7) and Deflate (8), LinearizationTable, BlackLevel, WhiteLevel,
 *    ActiveArea, CFARepeatPatternDim, CFAPattern, CFAPlaneColor.
 *  - Lossless JPEG: ITU-T T.81 Annex H (ljpeg.js).
 *  - Canon CR2: the "CR2" signature, the raw image as lossless JPEG in the
 *    fourth IFD, its slices (tag 0xC640), the filter pattern (tag 0xC5E0),
 *    and the sensor's borders (Canon maker note tag 0x00E0, SensorInfo), as
 *    documented by L. Clévy's description of the CR2 format and the ExifTool
 *    tag tables.
 *  - Nikon NEF and Sony ARW: TIFF IFDs with the CFA image in a SubIFD;
 *    their uncompressed forms only.
 *
 * Values are kept exactly as the camera recorded them (16-bit, BZERO 32768);
 * the black level is not subtracted but recorded (CAMBLACK), with the
 * saturation (CAMWHITE, SATURATE). Rows are reversed so FITS row 1 is the
 * bottom (the picture looks as in other programs), and ROWORDER = BOTTOM-UP
 * with BAYERPAT naming the top-left cell, as Mira's DEBAYER reads them.
 * No DOM (unit-tested).
 */

import { TiffReader } from './tiff.js';
import { decodeLJPEG } from './ljpeg.js';
import { inflate } from './inflate.js';
import { formatCard } from './fits-writer.js';

const CARD = 80, BLOCK = 2880;

/** File names Mira reads as camera raw images. */
export const RAW_NAME = /\.(dng|cr2|nef|nrw|arw|srf|sr2|cr3|crw|raf|orf|rw2|pef|srw|x3f|3fr|iiq|kdc|dcr|mrw|erf|mos|rwl|raw)$/i;

/** Whether the bytes are a camera raw image Mira reads by content: a Canon CR2 (its "CR" signature) or a DNG (a DNGVersion tag in its first IFD). */
export function isRawBuffer(buffer) {
  const u8 = new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength));
  if (u8.length < 16) return false;
  const le = u8[0] === 0x49 && u8[1] === 0x49, be = u8[0] === 0x4d && u8[1] === 0x4d;
  if (!(le || be) || (le ? u8[2] : u8[3]) !== 42) return false;
  if (u8[8] === 0x43 && u8[9] === 0x52) return true; // "CR"
  try { const r = new TiffReader(buffer); return r.ifd(r.first()).tags.has(T.DNGVersion); } catch { return false; }
}

/** Formats Mira recognizes but doesn't read, and what to do instead. */
const OTHER = {
  cr3: 'Canon CR3', crw: 'Canon CRW', raf: 'Fujifilm RAF', orf: 'Olympus ORF', rw2: 'Panasonic RW2', x3f: 'Sigma X3F', mrw: 'Minolta MRW',
  pef: 'Pentax PEF', srw: 'Samsung SRW', iiq: 'Phase One IIQ', '3fr': 'Hasselblad 3FR', kdc: 'Kodak KDC', dcr: 'Kodak DCR', erf: 'Epson ERF', mos: 'Leaf MOS', rwl: 'Leica RWL', raw: 'camera RAW',
};
const CONVERT = 'Convert it to DNG with Adobe’s free DNG Converter (keeping the raw data: not “linear”), and open the DNG';

const T = {
  NewSubfileType: 254, Width: 256, Height: 257, Bits: 258, Compression: 259, Photometric: 262, Make: 271, Model: 272,
  StripOffsets: 273, SamplesPerPixel: 277, RowsPerStrip: 278, StripByteCounts: 279, Planar: 284, Predictor: 317,
  TileWidth: 322, TileLength: 323, TileOffsets: 324, TileByteCounts: 325, SubIFDs: 330, SampleFormat: 339,
  CFARepeatDim: 33421, CFAPattern: 33422, Exif: 34665, ExposureTime: 33434, ISO: 34855, DateTimeOriginal: 36867, OffsetTimeOriginal: 36881, MakerNote: 37500,
  DNGVersion: 50706, CFAPlaneColor: 50710, CFALayout: 50711, Linearization: 50712, BlackLevelRepeatDim: 50713, BlackLevel: 50714,
  BlackLevelDeltaH: 50715, BlackLevelDeltaV: 50716, WhiteLevel: 50717, DefaultCropOrigin: 50719, DefaultCropSize: 50720, UniqueCameraModel: 50708,
  ActiveArea: 50829, CR2CFAPattern: 50656, CR2Slices: 50752, CR2sRawType: 50885,
};

const one = (tags, t, d) => { const v = tags.get(t); return v == null ? d : Array.isArray(v) ? v[0] : (v instanceof Uint8Array ? v[0] : v); };
const all = (tags, t) => { const v = tags.get(t); return v == null ? null : Array.isArray(v) ? v : v instanceof Uint8Array ? Array.from(v) : [v]; };
const str = (tags, t) => { const v = tags.get(t); return typeof v === 'string' ? v.trim() : ''; };

/** Every IFD of a TIFF-based file: the main chain and each SubIFD, depth first. */
function allIFDs(r) {
  const out = [], seen = new Set();
  const visit = (o, depth, chain) => {
    if (!o || seen.has(o) || o >= r.u8.length || out.length > 64) return;
    seen.add(o);
    const { tags, next } = r.ifd(o);
    out.push({ tags, offset: o, depth, chain });
    for (const s of all(tags, T.SubIFDs) ?? []) visit(s, depth + 1, -1);
    if (next && depth === 0) visit(next, 0, chain + 1);
  };
  visit(r.first(), 0, 0);
  return out;
}

/** Packed unsigned samples of `bits` bits, most significant bit first (DNG and packed NEF), from byte offset `at`. */
function unpackMSB(u8, at, count, bits, out, outAt = 0) {
  let acc = 0, n = 0, p = at;
  const mask = bits >= 32 ? 0xffffffff : (1 << bits) - 1;
  for (let i = 0; i < count; i++) {
    while (n < bits) { acc = ((acc << 8) | (u8[p++] ?? 0)) >>> 0; n += 8; }
    out[outAt + i] = (acc >>> (n - bits)) & mask;
    n -= bits;
    acc &= n ? (1 << n) - 1 : 0;
  }
  return p;
}

/**
 * Identify and decode a raw image.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {{name?: string}} [o]
 * @returns {{kind: string, width: number, height: number, planes: Uint16Array[]|Float32Array[], bits: number, cfa: string|null,
 *   black: number|null, white: number|null, make: string, model: string, exif: object, notes: string[], summary: string}}
 *   planes in top-down order (row 0 = top), cropped to the active area
 */
export function readRaw(buffer, { name = '' } = {}) {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  const s4 = String.fromCharCode(...u8.subarray(0, 4)), s8 = String.fromCharCode(...u8.subarray(4, 12));
  if (s8.startsWith('ftypcrx')) throw new Error(`it is a Canon CR3 file, which Mira doesn’t read. ${CONVERT}.`);
  if (String.fromCharCode(...u8.subarray(0, 15)) === 'FUJIFILMCCD-RAW') throw new Error(`it is a Fujifilm RAF file, which Mira doesn’t read. ${CONVERT}.`);
  const tiffMagic = (u8[0] === 0x49 && u8[1] === 0x49 && u8[2] === 42) || (u8[0] === 0x4d && u8[1] === 0x4d && u8[3] === 42);
  if (!tiffMagic) throw new Error(`it is ${OTHER[ext] ? `a ${OTHER[ext]} file` : 'not a camera raw format Mira knows'}, which Mira doesn’t read. ${CONVERT}.`);
  const r = new TiffReader(u8);
  const ifds = allIFDs(r);
  const ifd0 = ifds[0].tags;
  let make = str(ifd0, T.Make), model = str(ifd0, T.Model);
  const exif = readExif(r, ifd0);
  const notes = [];
  let res;
  if (ifds.some((d) => d.tags.has(T.DNGVersion))) res = readDNG(r, ifds, notes);
  else if (s4.startsWith('II') && u8[8] === 0x43 && u8[9] === 0x52) res = readCR2(r, ifds, exif, notes);
  else if (/nikon/i.test(make)) res = readSubIFDRaw(r, ifds, 'Nikon NEF', { 34713: 'Nikon’s compressed NEF' }, notes);
  else if (/sony/i.test(make)) res = readSubIFDRaw(r, ifds, 'Sony ARW', { 32767: 'Sony’s compressed ARW', 32769: 'Sony’s packed ARW', 32770: 'Sony’s ARW', 32867: 'Sony’s lossless ARW' }, notes);
  else if (OTHER[ext]) throw new Error(`it is a ${OTHER[ext]} file, which Mira doesn’t read. ${CONVERT}.`);
  else res = readSubIFDRaw(r, ifds, 'camera raw', {}, notes);
  if (!make && res.uniqueModel) make = res.uniqueModel;
  return { ...res, make, model, exif, notes };
}

function readExif(r, ifd0) {
  const at = one(ifd0, T.Exif, 0);
  if (!at) return {};
  try {
    const { tags } = r.ifd(at);
    return {
      exposure: one(tags, T.ExposureTime, null), iso: one(tags, T.ISO, null),
      date: str(tags, T.DateTimeOriginal) || null, offset: str(tags, T.OffsetTimeOriginal) || null,
      makerNote: tags.has(T.MakerNote) ? (() => { // where the maker note starts (CR2: an IFD, offsets from the TIFF start)
        const n = r.u16(at), size = 12;
        for (let i = 0; i < n; i++) { const e = at + 2 + i * size; if (r.u16(e) === T.MakerNote) return r.u32(e + 8); }
        return 0;
      })() : 0,
    };
  } catch { return {}; }
}

/** The CFA pattern of a 2 × 2 repeat as letters (CFAPlaneColor maps the codes; default 0 red, 1 green, 2 blue). */
function cfaLetters(tags) {
  const dim = all(tags, T.CFARepeatDim) ?? [2, 2];
  const pat = all(tags, T.CFAPattern);
  if (!pat) return null;
  if (dim[0] !== 2 || dim[1] !== 2) throw new Error(`its color filters repeat in a ${dim[0]} × ${dim[1]} pattern (such as Fujifilm’s X-Trans), which Mira’s demosaicing doesn’t handle`);
  const plane = all(tags, T.CFAPlaneColor) ?? [0, 1, 2];
  const letter = (c) => ['R', 'G', 'B', 'C', 'M', 'Y', 'W'][plane[c] ?? c];
  const s = pat.slice(0, 4).map(letter).join('');
  if (!/^[RGB]{4}$/.test(s)) throw new Error(`its color filters are ${s}, not red, green and blue`);
  return s;
}

/** The pattern of a crop starting at (x0, y0) of a full pattern (top-down, readout order). */
function shiftPattern(p, x0, y0) {
  if (!p) return null;
  const at = (x, y) => p[((y & 1) << 1) | (x & 1)];
  return at(x0, y0) + at(x0 + 1, y0) + at(x0, y0 + 1) + at(x0 + 1, y0 + 1);
}

/** Uncompressed or Deflate strips/tiles of one IFD, as samples (W × H × spp), top-down. */
function readSamples(r, tags, W, H, spp, bits, notes) {
  const comp = one(tags, T.Compression, 1);
  const tiled = tags.has(T.TileOffsets);
  const tw = tiled ? one(tags, T.TileWidth, W) : W, th = tiled ? one(tags, T.TileLength, H) : one(tags, T.RowsPerStrip, H);
  const offs = all(tags, tiled ? T.TileOffsets : T.StripOffsets) ?? [], counts = all(tags, tiled ? T.TileByteCounts : T.StripByteCounts) ?? [];
  const across = tiled ? Math.ceil(W / tw) : 1;
  const out = bits <= 16 ? new Uint16Array(W * H * spp) : new Float32Array(W * H * spp);
  const predictor = one(tags, T.Predictor, 1);
  offs.forEach((o, k) => {
    const x0 = tiled ? (k % across) * tw : 0, y0 = tiled ? Math.floor(k / across) * th : k * th;
    const bw = tw, bh = Math.min(th, H - y0);
    if (bh <= 0) return;
    if (!(o >= 0 && counts[k] >= 0 && o + counts[k] <= r.u8.length)) throw new Error(`its raw data run past the end of the file (${r.u8.length.toLocaleString('en-US')} bytes): the file is cut short or damaged`);
    let block = new Uint16Array(bw * bh * spp);
    if (comp === 7) {
      const j = decodeLJPEG(r.u8, o, o + counts[k]);
      // A tile may be coded as fewer, wider rows (two components a row, for instance)
      const n = Math.min(block.length, j.data.length);
      block.set(j.data.subarray(0, n));
    } else if (comp === 1 || comp === 8) {
      let src = r.u8.subarray(o, o + counts[k]);
      if (comp === 8) src = inflate(src, bw * bh * spp * Math.ceil(bits / 8));
      if (bits === 16) { const v = new DataView(src.buffer, src.byteOffset, src.byteLength); for (let i = 0; i < block.length && 2 * i + 1 < src.length; i++) block[i] = v.getUint16(2 * i, r.le); }
      else if (bits === 8) for (let i = 0; i < block.length && i < src.length; i++) block[i] = src[i];
      else { // packed, row by row (each row starts on a byte)
        const rowBytes = Math.ceil(bw * spp * bits / 8);
        for (let y = 0; y < bh; y++) unpackMSB(src, y * rowBytes, bw * spp, bits, block, y * bw * spp);
      }
      if (predictor === 2) for (let y = 0; y < bh; y++) for (let x = spp; x < bw * spp; x++) block[y * bw * spp + x] = (block[y * bw * spp + x] + block[y * bw * spp + x - spp]) & 0xffff;
    } else if (comp === 34892) throw new Error('its raw data are lossy JPEG (a “lossy DNG”), not the camera’s values');
    else throw new Error(`its raw data use compression ${comp}, which Mira doesn’t read`);
    for (let y = 0; y < bh; y++) {
      const yy = y0 + y;
      for (let x = 0; x < bw; x++) {
        const xx = x0 + x;
        if (xx >= W) break;
        for (let c = 0; c < spp; c++) out[(yy * W + xx) * spp + c] = block[(y * bw + x) * spp + c];
      }
    }
  });
  return out;
}

function readDNG(r, ifds, notes) {
  const cands = ifds.filter((d) => (one(d.tags, T.NewSubfileType, 0) & 1) === 0 && [32803, 34892].includes(one(d.tags, T.Photometric, 0)));
  if (!cands.length) throw new Error('this DNG file holds no raw image');
  const d = cands.sort((a, b) => one(b.tags, T.Width, 0) * one(b.tags, T.Height, 0) - one(a.tags, T.Width, 0) * one(a.tags, T.Height, 0))[0];
  const t = d.tags;
  const W = one(t, T.Width, 0), H = one(t, T.Height, 0), spp = one(t, T.SamplesPerPixel, 1), bits = one(t, T.Bits, 16);
  const linear = one(t, T.Photometric, 0) === 34892;
  if (one(t, T.SampleFormat, 1) === 3) throw new Error('its raw data are floating point (an HDR DNG), which Mira doesn’t read');
  if (!linear && spp !== 1) throw new Error(`its color filter image has ${spp} samples a pixel`);
  if (one(t, T.CFALayout, 1) !== 1) throw new Error('its color filters are not on a square grid');
  let samples = readSamples(r, t, W, H, spp, bits, notes);
  const lin = all(t, T.Linearization);
  if (lin) { samples = samples.map((v) => lin[Math.min(lin.length - 1, v)]); notes.push('Its values were linearized by the file’s table.'); }
  // The active area (top, left, bottom, right)
  const aa = all(t, T.ActiveArea) ?? [0, 0, H, W];
  const [top, left, bottom, right] = aa;
  const w = right - left, h = bottom - top;
  const planes = Array.from({ length: linear ? spp : 1 }, () => new Uint16Array(w * h));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < planes.length; c++) planes[c][y * w + x] = samples[((y + top) * W + x + left) * spp + c];
  const cfa = linear ? null : shiftPattern(cfaLetters(t), left, top);
  const blackList = all(t, T.BlackLevel);
  const black = blackList ? blackList.reduce((a, b) => a + b, 0) / blackList.length : 0;
  const white = one(t, T.WhiteLevel, (2 ** Math.min(bits, 16)) - 1);
  if (all(t, T.BlackLevelDeltaH) || all(t, T.BlackLevelDeltaV)) notes.push('The black level varies across the sensor (BlackLevelDeltaH/V); CAMBLACK is its mean.');
  const comp = one(t, T.Compression, 1);
  const how = comp === 7 ? 'lossless JPEG' : comp === 8 ? 'Deflate' : 'uncompressed';
  return {
    kind: 'DNG', width: w, height: h, planes, bits, cfa, black, white, uniqueModel: str(ifds[0].tags, T.UniqueCameraModel), crop: { left, top, width: W, height: H },
    summary: `${bits}-bit ${linear ? 'linear (demosaiced) RGB' : `raw (Bayer ${cfa})`} DNG, ${how}, ${w} × ${h}`,
  };
}

function readCR2(r, ifds, exif, notes) {
  const main = ifds.filter((d) => d.depth === 0);
  const raw = main[3] ?? main.find((d) => d.tags.has(T.CR2Slices));
  if (!raw) throw new Error('this CR2 file has no raw image directory');
  const t = raw.tags;
  if (one(t, T.CR2sRawType, 0) >= 4) throw new Error('it is a Canon sRAW or mRAW (a reduced, demosaiced raw), which Mira doesn’t read; set the camera to RAW');
  const off = one(t, T.StripOffsets, 0), cnt = one(t, T.StripByteCounts, 0);
  const j = decodeLJPEG(r.u8, off, off + cnt);
  const rowLen = j.width * j.components;
  const sl = all(t, T.CR2Slices);
  // The slices: the decoded samples fill n slices of width sw, then one of width lw, each top to bottom
  let W = rowLen, H = j.height, full = j.data;
  if (sl && sl.length === 3 && sl[1] > 0) {
    const [n, sw, lw] = sl;
    W = n * sw + lw;
    if ((W * H) !== j.data.length) throw new Error(`its slices (${n} × ${sw} + ${lw}) don’t match its ${j.width * j.components} × ${j.height} image`);
    full = new Uint16Array(W * H);
    let k = 0;
    for (let s = 0; s <= n; s++) {
      const w = s < n ? sw : lw, x0 = s * sw;
      for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) full[y * W + x0 + x] = j.data[k++];
    }
  }
  // The sensor's borders, from the Canon maker note (SensorInfo, tag 0x00E0): left, top, right, bottom (inclusive)
  let left = 0, top = 0, right = W - 1, bottom = H - 1, borders = false;
  if (exif.makerNote) {
    try {
      const { tags } = r.ifd(exif.makerNote);
      const si = all(tags, 0x00e0);
      if (si && si.length >= 9 && si[7] > si[5] && si[8] > si[6] && si[7] < W && si[8] < H) { left = si[5]; top = si[6]; right = si[7]; bottom = si[8]; borders = true; }
    } catch { /* no maker note IFD */ }
  }
  if (!borders) notes.push('The sensor’s masked borders weren’t found (no Canon SensorInfo), so the whole sensor is kept.');
  const w = right - left + 1, h = bottom - top + 1;
  const plane = new Uint16Array(w * h);
  for (let y = 0; y < h; y++) plane.set(full.subarray((y + top) * W + left, (y + top) * W + left + w), y * w);
  // The black level: the median of the masked columns at the left, when there are enough of them
  let black = null;
  if (left >= 8) {
    const v = [];
    for (let y = top; y <= bottom; y += 7) for (let x = 2; x < left - 2; x += 3) v.push(full[y * W + x]);
    v.sort((a, b) => a - b);
    if (v.length) { black = v[v.length >> 1]; notes.push(`Black level ${black} measured in the sensor’s masked columns.`); }
  }
  const codes = { 1: 'RGGB', 2: 'GRBG', 3: 'GBRG', 4: 'BGGR' };
  const p0 = codes[one(t, T.CR2CFAPattern, 1)] ?? 'RGGB';
  const cfa = shiftPattern(p0, left, top);
  return {
    kind: 'CR2', width: w, height: h, planes: [plane], bits: j.precision, cfa, black, white: (2 ** j.precision) - 1, crop: { left, top, width: W, height: H },
    summary: `${j.precision}-bit Canon CR2 raw (Bayer ${cfa}), lossless JPEG, ${w} × ${h}`,
  };
}

function readSubIFDRaw(r, ifds, what, compressed, notes) {
  const cands = ifds.filter((d) => one(d.tags, T.Photometric, 0) === 32803 && (one(d.tags, T.NewSubfileType, 0) & 1) === 0);
  if (!cands.length) throw new Error(`this ${what} file holds no raw image Mira can find. ${CONVERT}`);
  const d = cands.sort((a, b) => one(b.tags, T.Width, 0) * one(b.tags, T.Height, 0) - one(a.tags, T.Width, 0) * one(a.tags, T.Height, 0))[0];
  const t = d.tags;
  const comp = one(t, T.Compression, 1);
  if (comp !== 1) throw new Error(`its raw data are ${compressed[comp] ?? `compressed (compression ${comp})`}, a format its maker hasn’t published. Set the camera to save uncompressed raw files, or ${CONVERT.charAt(0).toLowerCase()}${CONVERT.slice(1)}`);
  const W = one(t, T.Width, 0), H = one(t, T.Height, 0);
  let bits = one(t, T.Bits, 16);
  const bytes = (all(t, T.StripByteCounts) ?? []).reduce((a, b) => a + b, 0);
  // Stored as 16-bit words, or packed at the camera's depth
  const stored = bytes >= W * H * 2 ? 16 : bits;
  const samples = readSamples(r, t, W, H, 1, stored, notes);
  const cfa = cfaLetters(t) ?? 'RGGB';
  let max = 0; for (let i = 0; i < samples.length; i += 97) if (samples[i] > max) max = samples[i];
  const white = (2 ** bits) - 1;
  return {
    kind: what, width: W, height: H, planes: [samples], bits, cfa, black: null, white, crop: { left: 0, top: 0, width: W, height: H },
    summary: `${bits}-bit uncompressed ${what} raw (Bayer ${cfa}), ${W} × ${H}`,
  };
}

// ---------------------------------------------------------------- as FITS

function exifDateCards(exif) {
  const m = /^(\d{4}):(\d\d):(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(exif.date ?? '');
  if (!m) return [];
  const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const z = /^([+-])(\d\d):?(\d\d)$/.exec(exif.offset ?? '');
  if (z) {
    const ms = Date.parse(local + 'Z') - (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3])) * 60000;
    return [['DATE-OBS', new Date(ms).toISOString().slice(0, 19), '[UTC] start of exposure (camera clock)']];
  }
  return [['DATE-LOC', local, 'local start of exposure (camera clock, zone unknown)']];
}

/**
 * A raw file as the bytes of a FITS image.
 * @returns {{fits: ArrayBuffer, summary: string, notes: string[]}}
 */
export function rawToFITS(buffer, { name = '', now = new Date() } = {}) {
  const raw = readRaw(buffer, { name });
  const { width: W, height: H, planes } = raw;
  const n = W * H;
  const axes = planes.length > 1 ? [W, H, planes.length] : [W, H];
  const cards = [
    ['SIMPLE', true, 'conforms to FITS standard'], ['BITPIX', 16, 'array data type'], ['NAXIS', axes.length, 'number of array dimensions'],
    ...axes.map((v, k) => [`NAXIS${k + 1}`, v]),
    ['BZERO', 32768, 'stored = value - BZERO'], ['BSCALE', 1],
  ];
  if (raw.cfa) cards.push(['BAYERPAT', raw.cfa, 'color filters of the top-left cell'], ['ROWORDER', 'BOTTOM-UP', 'rows reversed: the cell starts at the last row']);
  if (planes.length === 3) ['Red', 'Green', 'Blue'].forEach((f, k) => cards.push([`FILTER${k + 1}`, f, `plane ${k + 1}`]));
  cards.push(...exifDateCards(raw.exif));
  if (raw.exif.exposure) cards.push(['EXPTIME', Number(raw.exif.exposure.toPrecision(6)), '[s] exposure time']);
  if (raw.exif.iso) cards.push(['ISOSPEED', raw.exif.iso, 'ISO speed']);
  const cam = [raw.make, raw.model.startsWith(raw.make) ? raw.model.slice(raw.make.length).trim() : raw.model].filter(Boolean).join(' ').trim();
  if (cam) cards.push(['INSTRUME', cam.slice(0, 68), 'camera']);
  if (raw.black != null) cards.push(['CAMBLACK', Number(raw.black.toPrecision(6)), 'camera black level (not subtracted)']);
  if (raw.white != null) { cards.push(['CAMWHITE', raw.white, 'camera white level (saturation)']); cards.push(['SATURATE', raw.white, 'saturation level']); }
  cards.push(['BITDEPTH', raw.bits, 'bits a sample the camera recorded']);
  if (raw.crop && (raw.crop.width !== W || raw.crop.height !== H)) {
    cards.push(['RAWXOFF', raw.crop.left, 'left edge of the image in the full sensor']);
    cards.push(['RAWYOFF', raw.crop.top, 'top edge of the image in the full sensor']);
  }
  cards.push(['RAWFILE', String(name).slice(0, 68), 'camera raw file']);
  cards.push(['RAWFMT', raw.kind, 'raw format']);
  cards.push(['DATE', now.toISOString().slice(0, 19), '[UTC] when this FITS form was made']);
  cards.push(['HISTORY', undefined, `Read by Mira MX from ${raw.kind} file ${String(name).slice(0, 40)}`]);
  cards.push(['HISTORY', undefined, '  active area kept; values as recorded; rows reversed (row 1 is the bottom)']);
  const head = cards.map(([k, v, c]) => formatCard(k, v, c));
  head.push('END'.padEnd(CARD));
  const headLen = Math.ceil(head.length * CARD / BLOCK) * BLOCK;
  const dataLen = Math.ceil(n * planes.length * 2 / BLOCK) * BLOCK;
  const out = new Uint8Array(headLen + dataLen);
  out.fill(0x20, 0, headLen);
  const text = head.join('');
  for (let k = 0; k < text.length; k++) out[k] = text.charCodeAt(k);
  const v = new DataView(out.buffer, headLen);
  planes.forEach((p, c) => {
    for (let y = 0; y < H; y++) {
      const src = (H - 1 - y) * W, dst = (c * n + y * W) * 2; // rows reversed
      for (let x = 0; x < W; x++) v.setInt16(dst + 2 * x, p[src + x] - 32768, false);
    }
  });
  return { fits: out.buffer, summary: raw.summary, notes: raw.notes };
}
