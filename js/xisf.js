/**
 * XISF images (PixInsight's Extensible Image Serialization Format), read as
 * FITS. Own code, after the published XISF Version 1.0 Specification
 * (Pleiades Astrophoto): the monolithic file (the "XISF0100" signature, the
 * length of the XML header, the header, attached data blocks), data block
 * locations (attachment, inline base64 or hex, embedded), byte order, the
 * compression attribute (zlib, lz4, lz4hc, zstd, each optionally with byte
 * shuffling) and subblocks, checksums, and the Image element (geometry,
 * sampleFormat, bounds, colorSpace, pixelStorage, imageType, FITSKeyword,
 * Property, ColorFilterArray).
 *
 * Each Image becomes an HDU (the first the primary), its rows reversed so
 * FITS row 1 is the bottom and the picture looks as it does in PixInsight;
 * the FITS keywords it carries are copied, with the world coordinates
 * (CRPIX2, the CD or PC matrix, SIP) changed to match the reversed rows,
 * and a Bayer pattern recorded with ROWORDER = BOTTOM-UP so DEBAYER reads it.
 * Common properties (exposure, filter, object, time, …) fill the keywords
 * the file doesn't already have. No DOM (unit-tested).
 */

import { inflate } from './inflate.js';
import { formatCard } from './fits-writer.js';
import { zstdDecompress } from './zstd.js';

const CARD = 80, BLOCK = 2880;

/** File names read as XISF. */
export const XISF_NAME = /\.xisf$/i;

/** Whether the bytes are a monolithic XISF file ("XISF0100"). */
export function isXISF(buffer) {
  if (buffer.byteLength < 16) return false;
  const u8 = new Uint8Array(buffer, 0, 8);
  return String.fromCharCode(...u8) === 'XISF0100';
}

// ---------------------------------------------------------------- XML

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(c) ? String.fromCodePoint(c) : m; }
  return ENT[e] ?? m;
});

/**
 * A small XML parser for the XISF header: elements (namespace prefixes
 * dropped), attributes, text and CDATA; comments, processing instructions
 * and the DOCTYPE are skipped.
 * @returns {{name: string, attrs: Record<string, string>, children: object[], text: string}}
 */
export function parseXML(s) {
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;
  const local = (n) => n.slice(n.indexOf(':') + 1);
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) { top.text += unescape(s.slice(i)); break; }
    if (lt > i) top.text += unescape(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) throw new Error('an unclosed comment in the XML header'); i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) throw new Error('an unclosed CDATA section in the XML header'); top.text += s.slice(lt + 9, e); i = e + 3; continue; }
    if (s[lt + 1] === '?' || s[lt + 1] === '!') { const e = s.indexOf('>', lt); if (e < 0) throw new Error('a broken XML header'); i = e + 1; continue; }
    if (s[lt + 1] === '/') {
      const e = s.indexOf('>', lt);
      if (e < 0) throw new Error('a broken XML header');
      const name = local(s.slice(lt + 2, e).trim());
      if (stack.length < 2 || top.name !== name) throw new Error(`a misplaced </${name}> in the XML header`);
      stack.pop(); i = e + 1; continue;
    }
    // A start tag: name, then attributes
    const re = /\s*([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/y;
    let p = lt + 1;
    while (p < s.length && !/[\s/>]/.test(s[p])) p++;
    const el = { name: local(s.slice(lt + 1, p)), attrs: {}, children: [], text: '' };
    for (;;) {
      re.lastIndex = p;
      const m = re.exec(s);
      if (!m) break;
      el.attrs[local(m[1])] = unescape(m[3] ?? m[4]);
      p = re.lastIndex;
    }
    while (p < s.length && /\s/.test(s[p])) p++;
    if (s[p] === '/' && s[p + 1] === '>') { top.children.push(el); i = p + 2; continue; }
    if (s[p] !== '>') throw new Error(`a broken <${el.name}> tag in the XML header`);
    top.children.push(el); stack.push(el); i = p + 1;
  }
  if (stack.length > 1) throw new Error(`an unclosed <${stack[stack.length - 1].name}> in the XML header`);
  const doc = root.children[0];
  if (!doc) throw new Error('an empty XML header');
  return doc;
}

const kids = (el, name) => el.children.filter((c) => c.name === name);

// ---------------------------------------------------------------- data blocks

/** An LZ4 block (the LZ4 Block Format description, Y. Collet) decompressed to exactly `size` bytes. */
export function lz4Block(src, size) {
  const out = new Uint8Array(size);
  let i = 0, o = 0;
  const more = () => { let n = 0, b; do { if (i >= src.length) throw new Error('lz4 data cut short'); b = src[i++]; n += b; } while (b === 255); return n; };
  while (i < src.length) {
    const token = src[i++];
    let lit = token >> 4;
    if (lit === 15) lit += more();
    if (i + lit > src.length || o + lit > size) throw new Error('lz4 literals run past the data');
    out.set(src.subarray(i, i + lit), o); i += lit; o += lit;
    if (i >= src.length) break; // the last sequence has literals only
    if (i + 2 > src.length) throw new Error('lz4 data cut short');
    const off = src[i] | (src[i + 1] << 8); i += 2;
    if (off === 0 || off > o) throw new Error('an lz4 match before the start of the data');
    let len = token & 15;
    if (len === 15) len += more();
    len += 4;
    if (o + len > size) throw new Error('an lz4 match runs past the data');
    for (let k = 0; k < len; k++, o++) out[o] = out[o - off];
  }
  if (o !== size) throw new Error(`lz4 data make ${o} bytes, not ${size}`);
  return out;
}

/** Undo byte shuffling: the k-th bytes of every item were stored together. */
export function unshuffle(src, itemSize) {
  if (itemSize <= 1) return src;
  const n = Math.floor(src.length / itemSize), out = new Uint8Array(src.length);
  for (let k = 0; k < itemSize; k++) { const base = k * n; for (let i = 0; i < n; i++) out[i * itemSize + k] = src[base + i]; }
  out.set(src.subarray(n * itemSize), n * itemSize); // the bytes left over are stored as they are
  return out;
}

function decompress(codec, data, size) {
  if (codec === 'zlib') {
    const out = inflate(data, size);
    if (out.length !== size) throw new Error(`zlib data make ${out.length} bytes, not ${size}`);
    return out;
  }
  if (codec === 'lz4' || codec === 'lz4hc') return lz4Block(data, size);
  if (codec === 'zstd') {
    const out = zstdDecompress(data, size);
    if (out.length !== size) throw new Error(`zstd data make ${out.length} bytes, not ${size}`);
    return out;
  }
  throw new Error(`its compression (${codec}) isn’t one XISF 1.0 defines`);
}

const HASH = { 'sha-1': 'SHA-1', sha1: 'SHA-1', 'sha-256': 'SHA-256', sha256: 'SHA-256', 'sha-512': 'SHA-512', sha512: 'SHA-512' };

/**
 * The bytes of a data block: located, checksum checked (when the browser can),
 * decompressed and unshuffled.
 * @param {object} el  the element with the location (Image, or a Property)
 * @param {Uint8Array} u8  the file
 * @param {string[]} notes
 */
async function blockBytes(el, u8, notes, what) {
  const loc = (el.attrs.location ?? '').trim();
  const [method, a, b] = loc.split(':');
  let stored, attrs = el.attrs;
  if (method === 'attachment') {
    const pos = Number(a), size = Number(b);
    if (!Number.isInteger(pos) || !Number.isInteger(size) || pos < 0 || size < 0) throw new Error(`${what}: a broken location (${loc})`);
    if (pos + size > u8.length) throw new Error(`${what}: its data (bytes ${pos} to ${pos + size}) run past the end of the file, which is ${u8.length} bytes: the file is cut short`);
    stored = u8.subarray(pos, pos + size);
  } else if (method === 'inline' || method === 'embedded') {
    let text = el.text, enc = a;
    if (method === 'embedded') {
      const d = kids(el, 'Data')[0];
      if (!d) throw new Error(`${what}: an embedded block with no Data element`);
      text = d.text; enc = d.attrs.encoding;
      attrs = { ...el.attrs, ...Object.fromEntries(['subblocks', 'checksum'].filter((k) => d.attrs[k] != null).map((k) => [k, d.attrs[k]])) };
    }
    stored = decodeText(text, enc, what);
  } else if (method === 'url' || method === 'path') {
    throw new Error(`${what}: its data are in another file (${loc.slice(0, 80)}), which Mira can’t open from here; open a monolithic XISF file, which holds its own data`);
  } else throw new Error(`${what}: an unknown data location (${loc || 'none'})`);
  // The checksum is of the block as stored (compressed)
  if (attrs.checksum) {
    const [alg, digest] = attrs.checksum.split(':');
    const h = HASH[alg?.toLowerCase()];
    if (h && globalThis.crypto?.subtle) {
      const got = Array.from(new Uint8Array(await crypto.subtle.digest(h, stored)), (x) => x.toString(16).padStart(2, '0')).join('');
      if (got !== String(digest).toLowerCase()) throw new Error(`${what}: its data fail their ${alg} checksum: the file is damaged`);
    } else if (!notes.some((n) => n.startsWith('Checksums'))) notes.push(`Checksums of type ${alg} weren’t checked (this browser can’t compute them).`);
  }
  if (!attrs.compression) return stored;
  const [codecSh, usize, isize] = attrs.compression.split(':');
  const [codec, sh] = codecSh.toLowerCase().split('+');
  const size = Number(usize);
  if (!Number.isInteger(size) || size < 0) throw new Error(`${what}: a broken compression attribute (${attrs.compression})`);
  const subs = attrs.subblocks
    ? attrs.subblocks.split(':').map((t) => { const [c, u] = t.split(',').map(Number); if (!(c > 0 && u > 0)) throw new Error(`${what}: a broken subblocks attribute`); return [c, u]; })
    : [[stored.length, size]];
  if (subs.reduce((s, [c]) => s + c, 0) !== stored.length) throw new Error(`${what}: its subblocks don’t add up to its data`);
  if (subs.reduce((s, [, u]) => s + u, 0) !== size) throw new Error(`${what}: its subblocks don’t add up to its uncompressed size`);
  let out = new Uint8Array(size);
  let at = 0, o = 0;
  try {
    for (const [c, u] of subs) {
      const part = stored.subarray(at, at + c);
      at += c;
      let chunk = null;
      if (c === u) {
        // Stored uncompressed (an older writer may have compressed it to the same length: zlib and zstd say so by checking themselves)
        if (codec === 'zlib' || codec === 'zstd') try { chunk = decompress(codec, part, u); } catch { chunk = null; }
        if (!chunk || chunk.length !== u) chunk = part;
      } else chunk = decompress(codec, part, u);
      out.set(chunk, o); o += u;
    }
  } catch (err) {
    if (/compression \(/.test(err.message)) throw new Error(`${what}: ${err.message}`);
    throw new Error(`${what}: its ${codec} data can’t be decompressed (${err.message}): the file is damaged`);
  }
  if (sh === 'sh') out = unshuffle(out, Number(isize) || 1);
  return out;
}

function decodeText(text, enc, what) {
  const s = String(text ?? '').replace(/\s+/g, '');
  if (enc === 'hex') {
    if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error(`${what}: broken hex data`);
    const out = new Uint8Array(s.length / 2);
    for (let k = 0; k < out.length; k++) out[k] = parseInt(s.substr(2 * k, 2), 16);
    return out;
  }
  if (enc !== 'base64' && enc !== 'base64url') throw new Error(`${what}: an unknown data encoding (${enc})`);
  const t = enc === 'base64url' ? s.replace(/-/g, '+').replace(/_/g, '/') : s;
  let bin;
  try { bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4)); } catch { throw new Error(`${what}: broken base64 data`); }
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// ---------------------------------------------------------------- images

const FORMATS = {
  UInt8: { bytes: 1, get: (v, o) => v.getUint8(o), bitpix: 8 },
  Int8: { bytes: 1, get: (v, o) => v.getInt8(o), bitpix: 16 },
  UInt16: { bytes: 2, get: (v, o, le) => v.getUint16(o, le), bitpix: 16, bzero: 32768 },
  Int16: { bytes: 2, get: (v, o, le) => v.getInt16(o, le), bitpix: 16 },
  UInt32: { bytes: 4, get: (v, o, le) => v.getUint32(o, le), bitpix: 32, bzero: 2147483648 },
  Int32: { bytes: 4, get: (v, o, le) => v.getInt32(o, le), bitpix: 32 },
  Float32: { bytes: 4, get: (v, o, le) => v.getFloat32(o, le), bitpix: -32 },
  Float64: { bytes: 8, get: (v, o, le) => v.getFloat64(o, le), bitpix: -64 },
};

/** A FITSKeyword element's value as a JavaScript value (strings unquoted). */
export function keywordValue(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return undefined;
  if (s[0] === "'") return s.slice(1, s.lastIndexOf("'") > 0 ? s.lastIndexOf("'") : undefined).replace(/''/g, "'").replace(/\s+$/, '');
  if (s === 'T') return true;
  if (s === 'F') return false;
  const n = Number(s.replace(/[dD]/, 'E'));
  if (Number.isFinite(n) && /^[+-]?(\d+\.?\d*|\.\d+)([eEdD][+-]?\d+)?$/.test(s)) return n;
  return s;
}

/** Keywords Mira writes itself, so not copied from the file. */
const STRUCTURAL = /^(SIMPLE|BITPIX|NAXIS\d*|EXTEND|BZERO|BSCALE|BLANK|END|XTENSION|PCOUNT|GCOUNT|CHECKSUM|DATASUM|ROWORDER|EXTNAME)$/;

/** Properties that fill a keyword the file doesn't have: [property id, keyword, comment, scale]. */
const PROPS = [
  ['Observation:Time:Start', 'DATE-OBS', '[UTC] start of exposure (XISF property)'],
  ['Observation:Time:End', 'DATE-END', '[UTC] end of exposure (XISF property)'],
  ['Instrument:ExposureTime', 'EXPTIME', '[s] exposure time (XISF property)'],
  ['Instrument:Filter:Name', 'FILTER', 'filter (XISF property)'],
  ['Observation:Object:Name', 'OBJECT', 'object (XISF property)'],
  ['Instrument:Camera:Name', 'INSTRUME', 'camera (XISF property)'],
  ['Instrument:Telescope:Name', 'TELESCOP', 'telescope (XISF property)'],
  ['Instrument:Telescope:FocalLength', 'FOCALLEN', '[mm] focal length (XISF property)', 1000],
  ['Instrument:Telescope:Aperture', 'APTDIA', '[mm] aperture (XISF property)', 1000],
  ['Instrument:Sensor:Temperature', 'CCD-TEMP', '[C] sensor temperature (XISF property)'],
  ['Instrument:Camera:Gain', 'EGAIN', '[e-/ADU] gain (XISF property)'],
  ['Instrument:Camera:XBinning', 'XBINNING', 'binning (XISF property)'],
  ['Instrument:Camera:YBinning', 'YBINNING', 'binning (XISF property)'],
  ['Instrument:Sensor:XPixelSize', 'XPIXSZ', '[um] pixel size (XISF property)'],
  ['Instrument:Sensor:YPixelSize', 'YPIXSZ', '[um] pixel size (XISF property)'],
  ['Observation:Observer:Name', 'OBSERVER', 'observer (XISF property)'],
  ['Observation:Location:Latitude', 'SITELAT', '[deg] site latitude (XISF property)'],
  ['Observation:Location:Longitude', 'SITELONG', '[deg] site longitude (XISF property)'],
  ['Observation:Location:Elevation', 'SITEELEV', '[m] site elevation (XISF property)'],
  ['Observation:Center:RA', 'RA', '[deg] center right ascension (XISF property)'],
  ['Observation:Center:Dec', 'DEC', '[deg] center declination (XISF property)'],
];

/** A Property element's scalar value, or undefined (vectors and matrices are left out). */
function propertyValue(p) {
  const type = p.attrs.type ?? '';
  if (/Vector|Matrix|Complex/.test(type) || p.attrs.location) return undefined;
  const v = p.attrs.value ?? p.text;
  if (v == null) return undefined;
  if (type === 'String' || type === 'TimePoint') return String(v).trim();
  if (type === 'Boolean') return v === 'true' || v === '1';
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * The FITS keywords copied from the file, changed for rows reversed (row y
 * becomes H + 1 − y): CRPIX2, the second column of the CD or PC matrix (or
 * CDELT2), and the SIP coefficients with an odd power of y.
 */
export function flipWCS(cards, H) {
  const has = (re) => cards.some(([k]) => re.test(k));
  const matrix = has(/^CD\d_\d$/) ? 'CD' : has(/^PC\d_\d$/) ? 'PC' : null;
  return cards.map(([k, v, c]) => {
    if (typeof v !== 'number') return [k, v, c];
    if (k === 'CRPIX2') return [k, H + 1 - v, c];
    if (matrix && (k === `${matrix}1_2` || k === `${matrix}2_2`)) return [k, -v, c];
    if (!matrix && k === 'CDELT2') return [k, -v, c];
    const sip = /^(A|B|AP|BP)_(\d+)_(\d+)$/.exec(k);
    if (sip) {
      const odd = Number(sip[3]) % 2 === 1, isB = sip[1] === 'B' || sip[1] === 'BP';
      return [k, (odd !== isB ? -v : v) || 0, c];
    }
    return [k, v, c];
  });
}

/** One Image element read as planes (FITS order: rows reversed) and cards. */
async function readImage(img, u8, index, count, notes, name) {
  const id = img.attrs.id || `image ${index + 1}`;
  const what = count > 1 ? `Image ${id}` : 'the image';
  const geo = String(img.attrs.geometry ?? '').split(':').map(Number);
  if (geo.length < 2 || geo.some((n) => !Number.isInteger(n) || n < 1)) throw new Error(`${what}: a broken geometry (${img.attrs.geometry ?? 'none'})`);
  const channels = geo.length >= 3 ? geo[geo.length - 1] : 1;
  const dims = geo.length >= 3 ? geo.slice(0, -1) : geo;
  const [W, H] = dims;
  const planes = dims.slice(2).reduce((p, d) => p * d, 1) * channels;
  const fmtName = img.attrs.sampleFormat ?? 'UInt16';
  const fmt = FORMATS[fmtName];
  if (!fmt) throw new Error(`${what}: its samples are ${fmtName}, which Mira doesn’t read (it reads 8-, 16- and 32-bit integers and 32- and 64-bit floating point)`);
  const n = W * H, total = n * planes;
  const bytes = await blockBytes(img, u8, notes, what);
  if (bytes.length < total * fmt.bytes) throw new Error(`${what}: its data hold ${bytes.length} bytes, fewer than the ${total * fmt.bytes} a ${W} × ${H}${planes > 1 ? ` × ${planes}` : ''} ${fmtName} image needs`);
  const le = (img.attrs.byteOrder ?? 'little') !== 'big';
  const normal = (img.attrs.pixelStorage ?? 'Planar') === 'Normal';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  /** The value of plane c, FITS row yf (0 is the bottom), column x. */
  const sample = (c, yf, x) => { const y = H - 1 - yf; const k = normal ? ((y * W + x) * planes + c) : (c * n + y * W + x); return fmt.get(view, k * fmt.bytes, le); };
  // Keywords: the file's own, then properties for what's missing
  let cards = [];
  for (const k of kids(img, 'FITSKeyword')) {
    const key = String(k.attrs.name ?? '').trim().toUpperCase();
    if (!key || STRUCTURAL.test(key) || key.length > 8) continue;
    const comment = k.attrs.comment ?? '';
    if (key === 'HISTORY' || key === 'COMMENT') { const t = comment || String(k.attrs.value ?? ''); for (let p = 0; p < Math.max(1, t.length); p += 70) cards.push([key, undefined, t.slice(p, p + 70)]); continue; }
    cards.push([key, keywordValue(k.attrs.value), comment]);
  }
  cards = flipWCS(cards, H);
  const have = new Set(cards.map(([k]) => k));
  const props = new Map(kids(img, 'Property').map((p) => [p.attrs.id, propertyValue(p)]));
  for (const [pid, key, comment, scale] of PROPS) {
    let v = props.get(pid);
    if (v == null || v === '' || have.has(key)) continue;
    if (typeof v === 'number' && scale) v = Number((v * scale).toPrecision(8));
    if (key.startsWith('DATE') && typeof v === 'string') v = v.replace(/Z$|[+-]00:?00$/, '').slice(0, 23);
    cards.push([key, v, comment]); have.add(key);
  }
  const type = img.attrs.imageType;
  if (type && !have.has('IMAGETYP')) cards.push(['IMAGETYP', type, 'image type (XISF imageType)']);
  // Bayer pattern: the ColorFilterArray element, or a BAYERPAT keyword, names the top-left cell of the rows as stored (top first)
  const cfa = kids(img, 'ColorFilterArray')[0];
  const pat = cfa && Number(cfa.attrs.width) === 2 && Number(cfa.attrs.height) === 2 && /^[RGB]{4}$/i.test(cfa.attrs.pattern ?? '') ? cfa.attrs.pattern.toUpperCase() : null;
  if (pat) {
    cards = cards.filter(([k]) => !/^(BAYERPAT|COLORTYP|CFAPATT|BAYER|XBAYROFF|YBAYROFF|BAYOFFX|BAYOFFY)$/.test(k));
    cards.push(['BAYERPAT', pat, 'color filters of the top-left cell (XISF)']);
  } else if (cfa) notes.push(`${what} has a ${cfa.attrs.width} × ${cfa.attrs.height} color filter array (${cfa.attrs.pattern}), which DEBAYER doesn’t handle.`);
  if (pat || cards.some(([k]) => /^(BAYERPAT|COLORTYP|CFAPATT|BAYER)$/.test(k))) cards.push(['ROWORDER', 'BOTTOM-UP', 'rows reversed: the cell starts at the last row']);
  const space = img.attrs.colorSpace ?? 'Gray';
  if (space === 'RGB' && channels === 3 && planes === 3) ['Red', 'Green', 'Blue'].forEach((f, k) => { if (!have.has(`FILTER${k + 1}`)) cards.push([`FILTER${k + 1}`, f, `plane ${k + 1}`]); });
  if (space === 'CIELab') notes.push(`${what} is in CIE L*a*b* color: its planes are L*, a* and b*, not red, green and blue.`);
  // What was done
  const hist = [`Read from XISF ${name ? `${String(name).slice(0, 40)} ` : ''}by Mira MX`.slice(0, 72)];
  if (count > 1) hist.push(`  image ${index + 1} of ${count} (id ${id})`.slice(0, 72));
  const comp = img.attrs.compression ? img.attrs.compression.split(':')[0] : '';
  hist.push(`  ${fmtName}, ${space}, ${normal ? 'interleaved' : 'planar'}${comp ? `, ${comp} compression` : ''}`.slice(0, 72));
  hist.push('  rows reversed: row 1 is the bottom; world coordinates changed to match');
  if (fmt.bitpix < 0) {
    const bounds = String(img.attrs.bounds ?? '0:1').split(':').map(Number);
    if (bounds.length === 2 && bounds.every(Number.isFinite)) hist.push(`  values as stored, in the range ${bounds[0]} to ${bounds[1]} (bounds)`);
  }
  if (img.attrs.orientation && img.attrs.orientation !== '0') notes.push(`${what} has orientation ${img.attrs.orientation}, which isn’t applied: it is shown as stored.`);
  if (img.attrs.offset && Number(img.attrs.offset) !== 0) { cards.push(['PEDESTAL', Number(img.attrs.offset), 'XISF offset added to the values']); notes.push(`${what} has an offset (pedestal) of ${img.attrs.offset} added to its values; it is recorded as PEDESTAL, not removed.`); }
  for (const h of hist) cards.push(['HISTORY', undefined, h]);
  return { id, W, H, planes, fmt, sample, cards, fmtName, space, comp };
}

/**
 * An XISF file as the bytes of a FITS file: one HDU per image.
 * @param {ArrayBuffer} buffer
 * @param {{name?: string, now?: Date}} [o]
 * @returns {Promise<{fits: ArrayBuffer, summary: string, notes: string[], images: number}>}
 */
export async function xisfToFITS(buffer, { name = '', now = new Date() } = {}) {
  if (!isXISF(buffer)) throw new Error('it isn’t a monolithic XISF file (no XISF0100 signature)');
  const u8 = new Uint8Array(buffer);
  const len = new DataView(buffer).getUint32(8, true);
  if (16 + len > u8.length) throw new Error('its XML header runs past the end of the file: the file is cut short');
  const xml = new TextDecoder('utf-8').decode(u8.subarray(16, 16 + len)).replace(/\0+$/, '');
  const doc = parseXML(xml);
  if (doc.name !== 'xisf') throw new Error(`its header is a <${doc.name}>, not <xisf>`);
  const imgs = kids(doc, 'Image');
  if (!imgs.length) throw new Error('it holds no images');
  const notes = [];
  const images = [];
  for (const [i, img] of imgs.entries()) images.push(await readImage(img, u8, i, imgs.length, notes, name));
  // File properties: in the Metadata element (XISF:CreatorApplication, …)
  const fileProps = new Map([...kids(doc, 'Property'), ...kids(doc, 'Metadata').flatMap((m) => kids(m, 'Property'))].map((p) => [p.attrs.id, propertyValue(p)]));
  const creator = fileProps.get('XISF:CreatorApplication');
  const parts = images.map((im, i) => {
    const { W, H, planes, fmt } = im;
    const axes = planes > 1 ? [W, H, planes] : [W, H];
    const head = [];
    const card = (k, v, c) => head.push(formatCard(k, v, c));
    if (i === 0) card('SIMPLE', true, 'conforms to FITS standard'); else card('XTENSION', 'IMAGE', 'image extension');
    card('BITPIX', fmt.bitpix, 'array data type');
    card('NAXIS', axes.length, 'number of array dimensions');
    axes.forEach((v, k) => card(`NAXIS${k + 1}`, v));
    if (i === 0 && images.length > 1) card('EXTEND', true, 'more images follow');
    if (i > 0) { card('PCOUNT', 0); card('GCOUNT', 1); }
    if (images.length > 1) card('EXTNAME', String(im.id).slice(0, 68), 'image id in the XISF file');
    if (fmt.bzero) { card('BZERO', fmt.bzero, 'stored = value - BZERO'); card('BSCALE', 1); }
    card('DATE', now.toISOString().slice(0, 19), '[UTC] when this FITS form was made');
    if (creator && i === 0) card('SWCREATE', String(creator).slice(0, 68), 'software that wrote the XISF file');
    for (const [k, v, c] of im.cards) { try { card(k, v, c); } catch { /* a value FITS can't hold is left out */ } }
    head.push('END'.padEnd(CARD));
    const headLen = Math.ceil(head.length * CARD / BLOCK) * BLOCK;
    const bpp = Math.abs(fmt.bitpix) / 8, total = W * H * planes;
    const dataLen = Math.ceil(total * bpp / BLOCK) * BLOCK;
    const bytes = new Uint8Array(headLen + dataLen);
    bytes.fill(0x20, 0, headLen);
    const text = head.join('');
    for (let k = 0; k < text.length; k++) bytes[k] = text.charCodeAt(k);
    const v = new DataView(bytes.buffer, headLen);
    const bz = fmt.bzero ?? 0;
    let at = 0;
    for (let c = 0; c < planes; c++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++, at += bpp) {
      const s = im.sample(c, y, x);
      switch (fmt.bitpix) {
        case 8: v.setUint8(at, s); break;
        case 16: v.setInt16(at, s - bz, false); break;
        case 32: v.setInt32(at, s - bz, false); break;
        case -32: v.setFloat32(at, s, false); break;
        default: v.setFloat64(at, s, false);
      }
    }
    return bytes;
  });
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  const i0 = images[0];
  const shape = `${i0.W} × ${i0.H}${i0.planes > 1 ? ` × ${i0.planes}` : ''}`;
  const summary = `${images.length > 1 ? `${images.length} images, the first ` : ''}${shape} ${i0.fmtName} ${i0.space} XISF${i0.comp ? ` (${i0.comp} compressed)` : ''}`;
  return { fits: out.buffer, summary, notes, images: images.length };
}
