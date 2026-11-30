/**
 * Reading PNG images, and turning them into FITS, so that the rest of Mira
 * treats them as it treats FITS images. Mira's own reader, written from the
 * PNG specification (W3C Recommendation, Portable Network Graphics (PNG)
 * Specification, Third Edition, 2025; ISO/IEC 15948:2004). No DOM (unit-tested).
 *
 * Read: gray, gray with alpha, RGB, RGB with alpha and palette color; 1-, 2-,
 * 4-, 8- and 16-bit samples, as the specification allows for each; the five
 * row filters (None, Sub, Up, Average, Paeth); Adam7 interlacing; the zlib
 * stream through Mira's own Deflate decoder (inflate.js). Every chunk's CRC
 * is checked. Alpha is left out (it is transparency, not light); a palette
 * is looked up into its red, green and blue. An animated PNG gives its first
 * (default) image.
 *
 * The browser could decode a PNG too, but it gives 8 bits a sample and may
 * change the colors for the screen; this reader keeps every value as stored.
 *
 * To FITS: PNG stores the top row first and FITS the bottom row first, so the
 * rows are reversed (no values change). 8-bit and smaller samples as BITPIX 8,
 * 16-bit as BITPIX 16 with BZERO 32768. Gray images become a 2-D image, color
 * images a cube of three planes (FILTER1–3 Red, Green, Blue). The text chunks
 * (tEXt, zTXt, iTXt), the time last changed (tIME), significant bits (sBIT),
 * gamma (gAMA), sRGB and ICC profile (iCCP) and the camera's Exif data (eXIf)
 * go into the header, and the values are flagged when they are likely stretched
 * for display rather than proportional to the light.
 */

import { inflate } from './inflate.js';
import { formatCard } from './fits-writer.js';
import { BLOCK_SIZE, CARD_SIZE } from './fits-parser.js';
import { toFitsOrder, readExif, cameraCards, iccDescription } from './tiff.js';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** File names Mira opens as PNG. */
export const PNG_NAME = /\.png$/i;

/** Whether bytes start with the PNG signature. */
export function isPNG(buffer) {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
  return b.length >= 8 && SIGNATURE.every((v, i) => b[i] === v);
}

/** Color types: name, samples a pixel, bit depths allowed. */
const COLOR_TYPES = {
  0: { name: 'gray', channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { name: 'RGB', channels: 3, depths: [8, 16] },
  3: { name: 'palette', channels: 1, depths: [1, 2, 4, 8] },
  4: { name: 'gray with alpha', channels: 2, depths: [8, 16] },
  6: { name: 'RGB with alpha', channels: 4, depths: [8, 16] },
};

/** Adam7 passes: [x start, y start, x step, y step]. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

/** Pixels Mira will make from one PNG (each sample is kept, so a 3-plane cube is three times this). */
const MAX_PIXELS = 2 ** 28;

// CRC-32 (ISO 3309, as PNG uses it), table built once
let crcTable = null;
function crc32(bytes, start, end) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; };
const utf8 = (b) => (typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }).decode(b) : latin1(b));

/** The chunks of a PNG file: [{type, data}], each checked against its CRC. */
function chunks(u8) {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [], notes = [];
  let p = 8, ended = false;
  while (p + 8 <= u8.length) {
    const len = v.getUint32(p, false);
    const type = latin1(u8.subarray(p + 4, p + 8));
    if (!/^[A-Za-z]{4}$/.test(type)) throw new Error('It is damaged: a chunk has no valid name.');
    if (p + 12 + len > u8.length) {
      if (type === 'IDAT' || type === 'IHDR') throw new Error('It is cut short: its last chunk of pixels is past the end of the file.');
      notes.push(`The file is cut short in its ${type} chunk; the image is complete.`);
      break;
    }
    const data = u8.subarray(p + 8, p + 8 + len);
    const crc = v.getUint32(p + 8 + len, false);
    const critical = type.charCodeAt(0) < 97; // upper case: critical
    if (crc32(u8, p + 4, p + 8 + len) !== crc) {
      if (critical) throw new Error(`It is damaged: its ${type} chunk fails its CRC check.`);
      notes.push(`Its ${type} chunk is damaged (fails its CRC check) and was left out.`);
    } else out.push({ type, data });
    p += 12 + len;
    if (type === 'IEND') { ended = true; break; }
  }
  if (!ended && !notes.some((n) => /cut short/.test(n))) notes.push('The file has no end chunk (IEND): it may be cut short, though the image was read.');
  return { list: out, notes };
}

/** Undo a scanline's filter in place, with the previous row (unfiltered) or null. */
function unfilter(type, row, prev, bpp) {
  const n = row.length;
  switch (type) {
    case 0: return;
    case 1: for (let i = bpp; i < n; i++) row[i] = (row[i] + row[i - bpp]) & 255; return;
    case 2: if (prev) for (let i = 0; i < n; i++) row[i] = (row[i] + prev[i]) & 255; return;
    case 3:
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? row[i - bpp] : 0, b = prev ? prev[i] : 0;
        row[i] = (row[i] + ((a + b) >> 1)) & 255;
      }
      return;
    case 4:
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? row[i - bpp] : 0, b = prev ? prev[i] : 0, c = prev && i >= bpp ? prev[i - bpp] : 0;
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        row[i] = (row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      return;
    default: throw new Error(`It is damaged: a row has filter type ${type} (only 0–4 exist).`);
  }
}

/**
 * Read a PNG file's image and its notes.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {{width: number, height: number, depth: number, colorType: number, kind: string, planes: (Uint8Array|Uint16Array)[],
 *   alpha: boolean, palette: boolean, interlaced: boolean, text: Array<[string, string]>, time: string, sbit: number[]|null,
 *   gamma: number|null, srgb: boolean, iccName: string, exif: {tags: Map, exif: Map|null}|null, animated: number, notes: string[]}}
 */
export function readPNG(buffer) {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (!isPNG(u8)) throw new Error('This is not a PNG file.');
  const { list, notes } = chunks(u8);
  if (list[0]?.type !== 'IHDR' || list[0].data.length < 13) throw new Error('It is damaged: it doesn’t begin with its header chunk (IHDR).');
  const h = new DataView(list[0].data.buffer, list[0].data.byteOffset, 13);
  const width = h.getUint32(0, false), height = h.getUint32(4, false);
  const depth = list[0].data[8], colorType = list[0].data[9], method = list[0].data[10], filterMethod = list[0].data[11], interlace = list[0].data[12];
  const ct = COLOR_TYPES[colorType];
  if (!(width > 0 && height > 0)) throw new Error('Its width or height is zero.');
  if (!ct) throw new Error(`Its color type (${colorType}) isn’t one PNG defines.`);
  if (!ct.depths.includes(depth)) throw new Error(`${depth}-bit samples aren’t allowed for ${ct.name} in PNG.`);
  if (method !== 0 || filterMethod !== 0) throw new Error('It uses a compression or filter method PNG doesn’t define.');
  if (interlace > 1) throw new Error(`Its interlace method (${interlace}) isn’t one PNG defines.`);
  if (width * height > MAX_PIXELS) throw new Error(`It is ${width} × ${height} pixels, more than Mira opens (${(MAX_PIXELS / 1e6).toFixed(0)} million).`);

  let plte = null;
  const idat = [], text = [];
  let time = '', sbit = null, gamma = null, srgb = false, iccName = '', exif = null, animated = 0;
  for (const { type, data } of list.slice(1)) {
    switch (type) {
      case 'PLTE': plte = data; break;
      case 'IDAT': idat.push(data); break;
      case 'IEND': break;
      case 'tIME': if (data.length >= 7) {
        const dv = new DataView(data.buffer, data.byteOffset, 7);
        const p2 = (x) => String(x).padStart(2, '0');
        time = `${dv.getUint16(0, false)}-${p2(data[2])}-${p2(data[3])}T${p2(data[4])}:${p2(data[5])}:${p2(Math.min(data[6], 59))}`;
      } break;
      case 'sBIT': sbit = [...data]; break;
      case 'gAMA': if (data.length >= 4) gamma = new DataView(data.buffer, data.byteOffset, 4).getUint32(0, false) / 100000; break;
      case 'sRGB': srgb = true; break;
      case 'iCCP': {
        const z = data.indexOf(0);
        const name = latin1(data.subarray(0, Math.max(0, z)));
        try { iccName = iccDescription(inflate(data.subarray(z + 2))) || name; } catch { iccName = name; }
        break;
      }
      case 'eXIf': try { exif = readExif(data); } catch { notes.push('Its Exif data (eXIf chunk) can’t be read and was left out.'); } break;
      case 'acTL': animated = data.length >= 4 ? new DataView(data.buffer, data.byteOffset, 4).getUint32(0, false) : 1; break;
      case 'tEXt': {
        const z = data.indexOf(0);
        if (z > 0) text.push([latin1(data.subarray(0, z)), latin1(data.subarray(z + 1))]);
        break;
      }
      case 'zTXt': {
        const z = data.indexOf(0);
        if (z > 0) { try { text.push([latin1(data.subarray(0, z)), latin1(inflate(data.subarray(z + 2)))]); } catch { /* left out */ } }
        break;
      }
      case 'iTXt': {
        const z = data.indexOf(0);
        if (z <= 0) break;
        const key = latin1(data.subarray(0, z));
        const compressed = data[z + 1] === 1;
        const lang = data.indexOf(0, z + 3);
        const tr = lang < 0 ? -1 : data.indexOf(0, lang + 1);
        if (tr < 0) break;
        try { text.push([key, utf8(compressed ? inflate(data.subarray(tr + 1)) : data.subarray(tr + 1))]); } catch { /* left out */ }
        break;
      }
      default:
        if (type.charCodeAt(0) < 97) throw new Error(`It has a critical chunk (${type}) that Mira doesn’t know, so it can’t be read safely.`);
    }
  }
  if (!idat.length) throw new Error('It has no image data (IDAT chunks).');
  if (colorType === 3 && !plte) throw new Error('Its palette (PLTE chunk) is missing.');

  // The zlib stream, as one piece
  const total = idat.reduce((s, d) => s + d.length, 0);
  const z = new Uint8Array(total);
  { let at = 0; for (const d of idat) { z.set(d, at); at += d.length; } }
  const bitsPerPixel = ct.channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const rowBytes = (w) => Math.ceil((w * bitsPerPixel) / 8);
  const passes = interlace ? ADAM7.map(([x0, y0, dx, dy]) => ({ x0, y0, dx, dy, w: Math.ceil((width - x0) / dx), h: Math.ceil((height - y0) / dy) })).filter((q) => q.w > 0 && q.h > 0)
    : [{ x0: 0, y0: 0, dx: 1, dy: 1, w: width, h: height }];
  const want = passes.reduce((s, q) => s + q.h * (1 + rowBytes(q.w)), 0);
  let raw;
  try { raw = inflate(z, want); } catch (err) { throw new Error(`Its pixels can’t be decompressed (${err.message ?? err}): the file may be damaged or cut short.`); }
  if (raw.length < want) throw new Error(`It is cut short: ${raw.length.toLocaleString('en-US')} of ${want.toLocaleString('en-US')} bytes of pixels.`);

  // Samples into planes: color planes only, alpha left out
  const colorPlanes = colorType === 2 || colorType === 6 ? 3 : 1;
  const Arr = depth === 16 ? Uint16Array : Uint8Array;
  const planes = Array.from({ length: colorPlanes }, () => new Arr(width * height));
  let at = 0;
  for (const q of passes) {
    const rb = rowBytes(q.w);
    let prev = null;
    for (let j = 0; j < q.h; j++) {
      const ft = raw[at];
      const row = raw.subarray(at + 1, at + 1 + rb);
      unfilter(ft, row, prev, bpp);
      prev = row;
      at += 1 + rb;
      const y = q.y0 + j * q.dy;
      const base = y * width;
      if (depth < 8) {
        const perByte = 8 / depth, mask = (1 << depth) - 1;
        for (let i = 0; i < q.w; i++) {
          const byte = row[(i / perByte) | 0];
          const shift = 8 - depth * ((i % perByte) + 1);
          planes[0][base + q.x0 + i * q.dx] = (byte >> shift) & mask;
        }
      } else if (depth === 8) {
        for (let i = 0; i < q.w; i++) {
          const k = base + q.x0 + i * q.dx, s = i * ct.channels;
          for (let c = 0; c < colorPlanes; c++) planes[c][k] = row[s + c];
        }
      } else {
        for (let i = 0; i < q.w; i++) {
          const k = base + q.x0 + i * q.dx, s = i * ct.channels * 2;
          for (let c = 0; c < colorPlanes; c++) planes[c][k] = (row[s + 2 * c] << 8) | row[s + 2 * c + 1];
        }
      }
    }
  }
  // Palette: each index looked up into red, green and blue (8-bit)
  let outPlanes = planes, kind = colorPlanes === 3 ? 'rgb' : 'gray';
  if (colorType === 3) {
    const n = Math.floor(plte.length / 3);
    const idx = planes[0];
    let outside = 0;
    outPlanes = [0, 1, 2].map((c) => {
      const out = new Uint8Array(width * height);
      for (let i = 0; i < out.length; i++) { const e = idx[i]; if (e < n) out[i] = plte[e * 3 + c]; else if (c === 0) outside++; }
      return out;
    });
    if (outside) notes.push(`${outside.toLocaleString('en-US')} pixels point past the end of its palette and are 0.`);
    kind = 'rgb';
  }
  if (animated) notes.push(`It is an animated PNG (${animated} frame${animated === 1 ? '' : 's'}): only its first image is read.`);
  return {
    width, height, depth, colorType, kind, planes: outPlanes, alpha: colorType === 4 || colorType === 6, palette: colorType === 3,
    interlaced: interlace === 1, text, time, sbit, gamma, srgb, iccName, exif, animated, notes,
  };
}

/**
 * Whether a PNG's values are likely proportional to the light: not when 8 bits or fewer,
 * palette color, or marked for display (sRGB chunk, a display ICC profile, or a gamma other than 1).
 */
export function pngLinearity(png) {
  if (png.palette) return { linear: false, why: 'a palette-color picture, not measurements' };
  if (png.depth < 8) return { linear: false, why: `a ${png.depth}-bit picture (${2 ** png.depth} levels), not measurements` };
  if (png.depth === 8) return { linear: false, why: '8-bit values, usually stretched for display' };
  if (png.srgb) return { linear: false, why: 'its sRGB chunk marks it as encoded for display' };
  if (png.iccName && /sRGB|Adobe RGB|Display P3|ProPhoto|gamma|Dot Gain|Gray Gamma/i.test(png.iccName) && !/linear/i.test(png.iccName)) return { linear: false, why: `its color profile (${png.iccName.slice(0, 30)}) is for display` };
  if (png.gamma && Math.abs(png.gamma - 1) > 0.01) return { linear: false, why: `its gAMA chunk says the values are gamma-encoded (gamma ${png.gamma.toFixed(5).replace(/0+$/, '')}, about 1/${(1 / png.gamma).toFixed(1)})` };
  return { linear: true, why: '' };
}

/** Text keywords PNG registers, and where they go in the header. */
const TEXT_KEYS = { Title: 'Title', Author: 'Author', Description: 'Description', Copyright: 'Copyright', 'Creation Time': 'Created', Software: 'Software', Disclaimer: 'Disclaimer', Warning: 'Warning', Source: 'Source', Comment: 'Comment' };

/**
 * The header cards from a PNG's chunks: [keyword, value, comment] lists, and notes for the status bar.
 * @returns {{cards: Array<[string, any, string?]>, notes: string[]}}
 */
export function pngCards(png, { name = '' } = {}) {
  const cards = [], notes = [];
  const str = (v) => String(v ?? '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u2026/g, '...').normalize('NFKD').replace(/[^\x20-\x7e\n]/g, '').trim();
  const comment = (s) => { for (const line of str(s).split(/\s*\n\s*/).filter(Boolean).slice(0, 20)) for (let k = 0; k < line.length; k += 70) cards.push(['COMMENT', undefined, line.slice(k, k + 70)]); };
  if (png.exif) { const cam = cameraCards(png.exif.tags, png.exif.exif, 'PNG'); cards.push(...cam.cards); notes.push(...cam.notes); }
  if (png.time && !cards.some((c) => c[0] === 'DATE-OBS' || c[0] === 'DATE-LOC' || c[0] === 'DATE-FIL')) cards.push(['DATE-FIL', png.time, '[UTC] when the PNG was last changed (tIME)']);
  const text = new Map();
  for (const [k, v] of png.text) if (!/^XML:com\.adobe\.xmp$/i.test(k) && !text.has(k)) text.set(k, v);
  const sw = str(text.get('Software') ?? '').split('\n')[0].slice(0, 68);
  if (sw) cards.push(['SWCREATE', sw, 'software that wrote the PNG file']);
  const author = str(text.get('Author') ?? '').split('\n')[0].slice(0, 68);
  if (author) cards.push(['OBSERVER', author, 'PNG Author']);
  if (png.kind === 'rgb') ['Red', 'Green', 'Blue'].forEach((c, k) => cards.push([`FILTER${k + 1}`, c, `plane ${k + 1}: ${c.toLowerCase()}`]));
  for (const [k, v] of text) {
    if (k === 'Software' || k === 'Author' || !str(v)) continue;
    comment(`${TEXT_KEYS[k] ?? str(k)}: ${v}`);
  }
  // What was done
  cards.push(['HISTORY', undefined, `Read from PNG ${name ? name.slice(0, 40) + ' ' : ''}by Mira MX`.slice(0, 72)]);
  const ct = COLOR_TYPES[png.colorType].name;
  cards.push(['HISTORY', undefined, `  ${png.depth}-bit ${ct}${png.interlaced ? ', interlaced (Adam7)' : ''}`]);
  cards.push(['HISTORY', undefined, '  rows reversed: row 1 is the bottom']);
  if (png.alpha) cards.push(['HISTORY', undefined, '  alpha (transparency) left out']);
  if (png.palette) cards.push(['HISTORY', undefined, '  palette indices replaced by the palette’s red, green, blue']);
  const sig = png.sbit?.slice(0, png.kind === 'rgb' && !png.palette ? 3 : 1) ?? [];
  if (sig.length && png.depth > 1 && Math.max(...sig) < png.depth) {
    cards.push(['SIGBITS', Math.max(...sig), 'significant bits a sample (PNG sBIT)']);
    cards.push(['HISTORY', undefined, `  ${Math.max(...sig)} significant bits scaled to ${png.depth} (PNG sBIT): values as stored`.slice(0, 72)]);
  }
  if (png.gamma) cards.push(['COMMENT', undefined, `PNG gamma ${+png.gamma.toFixed(5)} (gAMA)${png.srgb ? ', sRGB' : ''}`]);
  else if (png.srgb) cards.push(['COMMENT', undefined, 'PNG color space sRGB (sRGB chunk)']);
  if (png.iccName) cards.push(['COMMENT', undefined, `Color profile: ${str(png.iccName)}`.slice(0, 72)]);
  const linear = pngLinearity(png);
  if (!linear.linear) { cards.push(['COMMENT', undefined, `Not linear: ${linear.why}`.slice(0, 72)]); notes.push(`${linear.why[0].toUpperCase()}${linear.why.slice(1)}; photometry on it is not reliable.`); }
  return { cards, notes };
}

/**
 * A PNG file as the bytes of a FITS file, rows in FITS order.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {{name?: string, now?: Date}} [o]
 * @returns {{fits: ArrayBuffer, notes: string[], summary: string, png: object}}
 */
export function pngToFITS(buffer, { name = '', now = new Date() } = {}) {
  const png = readPNG(buffer);
  const planes = png.planes.map((p) => toFitsOrder(p, png.width, png.height, 1).data);
  const { width, height } = png;
  const bitpix = png.depth === 16 ? 16 : 8, bzero = png.depth === 16 ? 32768 : 0;
  const axes = planes.length > 1 ? [width, height, planes.length] : [width, height];
  const head = [formatCard('SIMPLE', true, 'conforms to FITS standard'), formatCard('BITPIX', bitpix, 'array data type'), formatCard('NAXIS', axes.length, 'number of array dimensions')];
  axes.forEach((n, k) => head.push(formatCard(`NAXIS${k + 1}`, n)));
  if (bzero) { head.push(formatCard('BZERO', bzero, 'stored = value - BZERO')); head.push(formatCard('BSCALE', 1)); }
  head.push(formatCard('DATE', now.toISOString().slice(0, 19), '[UTC] when this FITS form was made'));
  const pc = pngCards(png, { name });
  for (const [k, v, c] of pc.cards) head.push(formatCard(k, v, c));
  head.push('END'.padEnd(CARD_SIZE));
  const headLen = Math.ceil((head.length * CARD_SIZE) / BLOCK_SIZE) * BLOCK_SIZE;
  const n = width * height, bpp = bitpix / 8;
  const dataLen = Math.ceil((n * planes.length * bpp) / BLOCK_SIZE) * BLOCK_SIZE;
  const bytes = new Uint8Array(headLen + dataLen);
  bytes.fill(0x20, 0, headLen);
  const textAll = head.join('');
  for (let k = 0; k < textAll.length; k++) bytes[k] = textAll.charCodeAt(k);
  planes.forEach((d, c) => {
    const base = headLen + c * n * bpp;
    if (bitpix === 8) bytes.set(d, base);
    else for (let k = 0; k < n; k++) { const s = d[k] - 32768; bytes[base + 2 * k] = (s >> 8) & 255; bytes[base + 2 * k + 1] = s & 255; }
  });
  const notes = [...png.notes, ...pc.notes.filter((x) => !png.notes.includes(x))];
  const summary = `${png.depth}-bit ${COLOR_TYPES[png.colorType].name} PNG${png.interlaced ? ', interlaced' : ''}`;
  return { fits: bytes.buffer, notes, summary, png };
}
