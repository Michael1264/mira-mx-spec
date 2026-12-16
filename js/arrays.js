/**
 * Spectra and arrays made outside FITS, as a Python pipeline writes them, read
 * into FITS so the rest of Mira sees only FITS (as io.js does for TIFF and PNG):
 *
 *   - NumPy .npy files (np.save): any shape, a numeric or a structured
 *     (record) dtype, C or Fortran order, either byte order.
 *   - NumPy .npz files (np.savez, np.savez_compressed): named arrays, so
 *     wave=…, flux=…, err=… make one spectrum table.
 *   - Text tables and arrays: astropy ECSV (Table.write('x.ecsv')), CSV, TSV
 *     and whitespace-separated columns (np.savetxt, astropy ascii, a
 *     spreadsheet's CSV), with or without a row of column names.
 *   - Raw binary arrays (arr.tofile()): no header, so the type, byte order,
 *     offset and shape are given (binaryToFITS), and can be guessed (guessBinary).
 *
 * Astropy's own FITS files (Table.write, Spectrum1D.write, HDUList.writeto)
 * and VOTables are read as they are already.
 *
 * Array order follows NumPy and astropy.io.fits: an array of shape
 * (ny, nx) becomes NAXIS1 = nx, NAXIS2 = ny, and arr[0] is FITS row 1.
 *
 * No DOM, so the unit tests run it from Node.
 */

import { imageHDU, binTableHDU, writeFITSFile } from './fits-hdu-writer.js';
import { inflateRaw } from './inflate.js';

/** Names of the array files Mira opens this way (also gzipped or bzip2-ed). */
export const ARRAY_NAME = /\.(npy|npz|txt|dat|csv|tsv|tab|asc|ascii|ecsv|xy|bin)(\.gz|\.bz2)?$/i;
/** Names of files that may hold a raw binary array (a .dat file may be text: its bytes say which). */
export const BINARY_NAME = /\.(bin|dat|f32|f64)$/i;
/** Names of text arrays and tables. */
const TEXT_NAME = /\.(txt|dat|csv|tsv|tab|asc|ascii|ecsv|xy)$/i;

const baseName = (name) => String(name ?? '').replace(/^.*[\\/]/, '').replace(/\.(gz|bz2)$/i, '');

/** Whether bytes start as a NumPy .npy file. */
export function isNpy(b) {
  return b.length >= 10 && b[0] === 0x93 && b[1] === 0x4e && b[2] === 0x55 && b[3] === 0x4d && b[4] === 0x50 && b[5] === 0x59;
}
const isZip = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
const isFITS = (b) => b.length >= 9 && String.fromCharCode(...b.subarray(0, 9)) === 'SIMPLE  =';

/** Whether the bytes look like text: no NUL, nearly all printable, in the first 8 KB. */
export function looksLikeText(b) {
  const n = Math.min(b.length, 8192);
  if (!n) return false;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i];
    if (c === 0) return false;
    if (c < 9 || (c > 13 && c < 32) || c === 127) bad++;
  }
  return bad / n < 0.01;
}

/**
 * What kind of array file this is, from its first bytes (decompressed) and its name:
 * 'npy', 'npz', 'text', 'binary', or null for anything else (FITS, images, …).
 * @param {Uint8Array} b
 * @param {string} [name]
 */
export function arrayKind(b, name = '') {
  if (isNpy(b)) return 'npy';
  const n = baseName(name);
  if (isZip(b) && /\.npz$/i.test(n)) return 'npz';
  if (isFITS(b)) return null;
  if (TEXT_NAME.test(n) && looksLikeText(b)) return 'text';
  if (BINARY_NAME.test(n) && !looksLikeText(b)) return 'binary';
  return null;
}

// ---------------------------------------------------------------------------
// Element types (NumPy's dtype strings: '<f8', '>i2', '|u1' …)

const TYPES = {
  f2: { size: 2, float: true }, f4: { size: 4, float: true }, f8: { size: 8, float: true },
  i1: { size: 1 }, i2: { size: 2 }, i4: { size: 4 }, i8: { size: 8 },
  u1: { size: 1 }, u2: { size: 2 }, u4: { size: 4 }, u8: { size: 8 },
  b1: { size: 1 },
};

/** The element types binaryToFITS and the import dialog offer: [code, label]. */
export const BINARY_TYPES = [
  ['f4', '32-bit float'], ['f8', '64-bit float'], ['i2', '16-bit integer'], ['u2', '16-bit unsigned'],
  ['i4', '32-bit integer'], ['u4', '32-bit unsigned'], ['i1', '8-bit integer'], ['u1', '8-bit unsigned'],
  ['i8', '64-bit integer'], ['u8', '64-bit unsigned'],
];

/** Parse a NumPy type string ('<f8') into {code, size, little}. */
function parseType(descr) {
  const m = /^([<>|=]?)([fiub])(\d+)$/.exec(String(descr).trim());
  if (!m) throw new Error(`the element type ${descr} can't be read (only numbers: floats, integers and booleans)`);
  const code = `${m[2]}${m[3]}`;
  if (!TYPES[code]) throw new Error(`the element type ${descr} can't be read`);
  return { code, size: TYPES[code].size, little: m[1] !== '>' };
}

function half(bits) {
  const s = bits & 0x8000 ? -1 : 1;
  const e = (bits >> 10) & 0x1f;
  const f = bits & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

/** One element at byte `p`. */
function readElement(view, p, t) {
  switch (t.code) {
    case 'f8': return view.getFloat64(p, t.little);
    case 'f4': return view.getFloat32(p, t.little);
    case 'f2': return half(view.getUint16(p, t.little));
    case 'i1': return view.getInt8(p);
    case 'u1': case 'b1': return view.getUint8(p);
    case 'i2': return view.getInt16(p, t.little);
    case 'u2': return view.getUint16(p, t.little);
    case 'i4': return view.getInt32(p, t.little);
    case 'u4': return view.getUint32(p, t.little);
    case 'i8': return Number(view.getBigInt64(p, t.little));
    case 'u8': return Number(view.getBigUint64(p, t.little));
    default: throw new Error(`the element type ${t.code} can't be read`);
  }
}

/** `count` elements of type t from byte `offset`, `stride` bytes apart, as a Float64Array. */
function readElements(bytes, offset, count, t, stride = t.size) {
  const need = offset + (count - 1) * stride + t.size;
  if (count > 0 && need > bytes.length) throw new Error(`the file is too short: it holds ${bytes.length} bytes, and ${need} are needed`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float64Array(count);
  for (let i = 0; i < count; i++) out[i] = readElement(view, offset + i * stride, t);
  return out;
}

// ---------------------------------------------------------------------------
// .npy

/** The header dictionary of a .npy file (a Python literal) as {descr, fortran, shape}. */
function parseNpyHeader(text) {
  const shapeM = /['"]shape['"]\s*:\s*\(([^)]*)\)/.exec(text);
  if (!shapeM) throw new Error('its header has no shape');
  const shape = shapeM[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  const fortran = /['"]fortran_order['"]\s*:\s*True/.test(text);
  const simple = /['"]descr['"]\s*:\s*['"]([^'"]+)['"]/.exec(text);
  if (simple) return { descr: simple[1], fields: null, fortran, shape };
  // A structured dtype: [('wave', '<f8'), ('flux', '<f4'), …]
  const list = /['"]descr['"]\s*:\s*\[([\s\S]*)\]\s*,\s*['"](fortran_order|shape)/.exec(text);
  if (!list) throw new Error('its element type can\'t be read');
  const fields = [];
  for (const m of list[1].matchAll(/\(\s*['"]([^'"]*)['"]\s*,\s*['"]([^'"]+)['"]\s*(,\s*\(([^)]*)\))?\s*\)/g)) {
    const sub = m[4] ? m[4].split(',').map((s) => s.trim()).filter(Boolean).map(Number).reduce((a, b) => a * b, 1) : 1;
    fields.push({ name: m[1], descr: m[2], repeat: sub });
  }
  if (!fields.length) throw new Error('its element type can\'t be read');
  return { descr: null, fields, fortran, shape };
}

/**
 * Read a .npy file.
 * @param {Uint8Array} b
 * @returns {{shape: number[], fortran: boolean, type: string, data?: Float64Array, fields?: {name: string, type: string, repeat: number, data: Float64Array}[]}}
 *   data: the elements in C order (Fortran order is turned round); fields, for a structured array
 */
export function parseNpy(b) {
  if (!isNpy(b)) throw new Error('this is not a NumPy .npy file');
  const major = b[6];
  const len = major === 1 ? b[8] | (b[9] << 8) : (b[8] | (b[9] << 8) | (b[10] << 16)) + b[11] * 2 ** 24;
  const start = major === 1 ? 10 : 12;
  const text = new TextDecoder(major >= 3 ? 'utf-8' : 'latin1').decode(b.subarray(start, start + len));
  const h = parseNpyHeader(text);
  const count = h.shape.reduce((a, c) => a * c, 1);
  const off = start + len;
  if (h.fields) {
    const types = h.fields.map((f) => parseType(f.descr));
    const rec = types.reduce((s, t, i) => s + t.size * h.fields[i].repeat, 0);
    let pos = 0;
    const fields = h.fields.map((f, i) => {
      const t = types[i];
      const data = new Float64Array(count * f.repeat);
      for (let k = 0; k < f.repeat; k++) {
        const col = readElements(b, off + pos + k * t.size, count, t, rec);
        for (let r = 0; r < count; r++) data[r * f.repeat + k] = col[r];
      }
      pos += t.size * f.repeat;
      return { name: f.name, type: t.code, repeat: f.repeat, data };
    });
    return { shape: h.shape, fortran: h.fortran, type: 'record', fields };
  }
  const t = parseType(h.descr);
  let data = readElements(b, off, count, t);
  if (h.fortran && h.shape.length > 1) data = fortranToC(data, h.shape);
  return { shape: h.shape, fortran: h.fortran, type: t.code, data };
}

/** Elements in Fortran order (first index fastest) put in C order (last index fastest). */
function fortranToC(data, shape) {
  const out = new Float64Array(data.length);
  const n = shape.length;
  const idx = new Array(n).fill(0);
  for (let i = 0; i < data.length; i++) {
    // i counts in C order; its Fortran position
    let f = 0, m = 1;
    for (let d = 0; d < n; d++) { f += idx[d] * m; m *= shape[d]; }
    out[i] = data[f];
    for (let d = n - 1; d >= 0; d--) { if (++idx[d] < shape[d]) break; idx[d] = 0; }
  }
  return out;
}

// ---------------------------------------------------------------------------
// .npz (a zip of .npy files)

/** The files in a zip archive: [{name, data: Uint8Array}] (stored or deflated). */
export function unzip(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // The end of central directory record (searched from the end; a comment may follow it)
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('this zip archive has no directory');
  let entries = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  // Zip64 (archives over 4 GB, or numpy's own zip64 records)
  if (p === 0xffffffff || entries === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && view.getUint32(loc, true) === 0x07064b50) {
      const z = Number(view.getBigUint64(loc + 8, true));
      entries = Number(view.getBigUint64(z + 32, true));
      p = Number(view.getBigUint64(z + 48, true));
    }
  }
  const out = [];
  for (let e = 0; e < entries; e++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('this zip archive\'s directory is damaged');
    const method = view.getUint16(p + 10, true);
    let csize = view.getUint32(p + 20, true);
    let usize = view.getUint32(p + 24, true);
    const nlen = view.getUint16(p + 28, true), xlen = view.getUint16(p + 30, true), clen = view.getUint16(p + 32, true);
    let local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen));
    // Zip64 sizes and offset, in the extra field
    for (let x = p + 46 + nlen; x < p + 46 + nlen + xlen;) {
      const id = view.getUint16(x, true), sz = view.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = Number(view.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(view.getBigUint64(q, true)); q += 8; }
        if (local === 0xffffffff) { local = Number(view.getBigUint64(q, true)); }
      }
      x += 4 + sz;
    }
    p += 46 + nlen + xlen + clen;
    const lstart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = b.subarray(lstart, lstart + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRaw(raw, 0, usize || raw.length * 4);
    else throw new Error(`${name} is compressed in a way Mira can't read (method ${method})`);
    out.push({ name, data });
  }
  return out;
}

/** The arrays in a .npz file: [{name, …parseNpy()}], in the order they were saved. */
export function parseNpz(b) {
  return unzip(b).filter((f) => /\.npy$/i.test(f.name)).map((f) => ({ name: f.name.replace(/\.npy$/i, ''), ...parseNpy(f.data) }));
}

// ---------------------------------------------------------------------------
// Text

const COMMENT = /^\s*[#%!]/;
const NUMBER = /^[+-]?((\d+\.?\d*|\.\d+)([eEdD][+-]?\d+)?|nan|inf(inity)?)$/i;

/** A number from text: Fortran's 1.0D+03 too; blank, '--', 'null', 'NaN' → NaN. */
export function textNumber(s) {
  const t = s.trim();
  if (!t) return NaN;
  if (/^[+-]?inf(inity)?$/i.test(t)) return t[0] === '-' ? -Infinity : Infinity;
  const v = Number(t.replace(/[dD]/, 'e'));
  return Number.isFinite(v) ? v : NaN;
}
const isNumber = (s) => NUMBER.test(s.trim());

/** Split a line into fields: by the delimiter, or by runs of blanks; quotes ("a b") keep a field whole. */
function splitLine(line, delim) {
  const out = [];
  if (delim === ' ') {
    for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
    return out;
  }
  let cur = '', q = '';
  for (const ch of line) {
    if (q) { if (ch === q) q = ''; else cur += ch; continue; }
    if ((ch === '"' || ch === "'") && !cur.trim()) { q = ch; cur = ''; continue; }
    if (ch === delim) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** A column name's unit, written after it in brackets: 'wave (nm)', 'flux [erg/s/cm2/A]'. */
function nameAndUnit(s) {
  const m = /^(.*?)\s*[([]\s*([^()[\]]+?)\s*[)\]]\s*$/.exec(s.trim());
  return m && m[1] ? { name: m[1], unit: m[2] } : { name: s.trim(), unit: '' };
}

/** The columns described by an ECSV header's YAML (name, unit, datatype), and its delimiter. */
function parseEcsvHeader(lines) {
  const yaml = lines.map((l) => l.replace(/^#\s?/, ''));
  const cols = [];
  let delim = ' ';
  const meta = [];
  let inCols = false, inMeta = false;
  let cur = null;
  for (const l of yaml) {
    const d = /^delimiter:\s*['"]?(.)['"]?/.exec(l);
    if (d) delim = d[1] === '\\' ? '\t' : d[1];
    if (/^[^\s-]/.test(l)) { inCols = /^datatype:\s*$/.test(l); inMeta = /^meta:/.test(l); continue; }
    if (inMeta) {
      // The table's meta (astropy writes an ordered map): KEY: value, one a line or as {KEY: value}
      const m = /^\s*-?\s*\{?\s*([A-Za-z][\w-]*):\s*(.*?)\s*\}?\s*$/.exec(l);
      if (m && m[2]) meta.push([m[1], m[2].replace(/^['"]|['"]$/g, '')]);
      continue;
    }
    if (!inCols) continue;
    const inline = /^\s*-\s*\{(.*)\}\s*$/.exec(l);
    if (inline) {
      const c = {};
      for (const m of inline[1].matchAll(/(\w+):\s*('([^']*)'|"([^"]*)"|[^,]+)/g)) c[m[1]] = (m[3] ?? m[4] ?? m[2]).trim();
      cols.push(c); cur = null; continue;
    }
    const item = /^\s*-\s*(\w+):\s*(.*)$/.exec(l);
    if (item) { cur = { [item[1]]: item[2].replace(/^['"]|['"]$/g, '') }; cols.push(cur); continue; }
    const more = /^\s+(\w+):\s*(.*)$/.exec(l);
    if (more && cur) cur[more[1]] = more[2].replace(/^['"]|['"]$/g, '');
  }
  return { cols, delim, meta };
}

/**
 * Read a text table or array.
 * @param {string} text
 * @returns {{names: string[]|null, units: string[], columns: Float64Array[], rows: number, cards: [string, any, string?][], ecsv: boolean, delimiter: string}}
 */
export function parseTextArray(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const comments = [];
  const data = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    if (COMMENT.test(l)) { if (!data.length) comments.push(l); continue; }
    data.push(l);
  }
  if (!data.length) throw new Error('it holds no numbers');
  const ecsv = /^#\s*%ECSV/.test(comments[0] ?? '');
  let names = null;
  let units = [];
  let delim;
  if (ecsv) {
    const h = parseEcsvHeader(comments);
    delim = h.delim;
    names = splitLine(data.shift(), delim);
    const byName = new Map(h.cols.map((c) => [c.name, c]));
    units = names.map((n) => byName.get(n)?.unit ?? '');
    for (const [k, v] of h.meta) comments.push(`# ${k} = ${v}`);
  } else {
    const sample = data.slice(0, 20).join('\n');
    delim = sample.includes('\t') ? '\t' : /,/.test(sample) ? ',' : /;/.test(sample) ? ';' : ' ';
    const first = splitLine(data[0], delim);
    if (first.some((f) => f && !isNumber(f))) {
      const nu = first.map(nameAndUnit);
      names = nu.map((x) => x.name);
      units = nu.map((x) => x.unit);
      data.shift();
    } else {
      // np.savetxt(header='wave flux') and astropy's commented_header: the names in the last comment line
      const last = comments.length ? comments[comments.length - 1].replace(COMMENT, '').trim() : '';
      const f = last ? splitLine(last, delim === ' ' ? ' ' : delim) : [];
      if (f.length === first.length && f.every((x) => x && !isNumber(x) && !/=/.test(x))) {
        const nu = f.map(nameAndUnit);
        names = nu.map((x) => x.name);
        units = nu.map((x) => x.unit);
      }
    }
  }
  if (!data.length) throw new Error('it holds column names but no numbers');
  const rowsText = data.map((l) => splitLine(l, delim));
  // The number of columns: the names', or the most common count
  let ncols = names?.length ?? 0;
  if (!ncols) {
    const counts = new Map();
    for (const r of rowsText) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    ncols = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  }
  const columns = Array.from({ length: ncols }, () => new Float64Array(rowsText.length));
  rowsText.forEach((r, i) => { for (let c = 0; c < ncols; c++) columns[c][i] = c < r.length ? textNumber(r[c]) : NaN; });
  // Header keywords: KEY = value lines among the comments (as astropy's ascii writers and many pipelines put them)
  const cards = [];
  for (const l of comments) {
    const m = (ecsv ? /^#\s*([A-Za-z][A-Za-z0-9_-]{0,7})\s*=\s*(.+?)\s*$/ : /^\s*[#%!]\s*([A-Za-z][A-Za-z0-9_-]{0,7})\s*[=:]\s*(.+?)\s*$/).exec(l);
    if (!m) continue;
    const key = m[1].toUpperCase();
    if (/^(SIMPLE|BITPIX|NAXIS\d*|EXTEND|END|XTENSION|PCOUNT|GCOUNT|TFIELDS|TTYPE\d+|TFORM\d+|TUNIT\d+|BSCALE|BZERO)$/.test(key)) continue;
    let v = m[2].replace(/\s+\/\s.*$/, '');
    const q = /^'(.*)'$|^"(.*)"$/.exec(v);
    let value = q ? (q[1] ?? q[2]) : isNumber(v) ? textNumber(v) : /^(T|True)$/i.test(v) ? true : /^(F|False)$/i.test(v) ? false : v;
    if (typeof value === 'string') value = value.slice(0, 68);
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    cards.push([key, value]);
  }
  return { names, units, columns, rows: rowsText.length, cards, ecsv, delimiter: delim };
}

// ---------------------------------------------------------------------------
// Making FITS

const monotonic = (a) => {
  let up = 0, down = 0;
  for (let i = 1; i < a.length; i++) { if (a[i] > a[i - 1]) up++; else if (a[i] < a[i - 1]) down++; }
  return a.length >= 3 && (up === a.length - 1 || down === a.length - 1);
};

/** A FITS column name from any name: printable, unique. */
function columnNames(names) {
  const seen = new Set();
  return names.map((n, i) => {
    let s = String(n ?? '').trim() || `COL${i + 1}`;
    let k = s, j = 2;
    while (seen.has(k.toLowerCase())) k = `${s}_${j++}`;
    seen.add(k.toLowerCase());
    return k;
  });
}

/** BITPIX that holds a NumPy element type exactly (64-bit integers as doubles). */
const bitpixFor = (code) => (code === 'f4' || code === 'f2' || code === 'i1' || code === 'u1' || code === 'b1' || code === 'i2' || code === 'u2' ? -32 : -64);

const ORIGIN = (what) => ['HISTORY', undefined, `Read by Mira MX Spec from ${what}`.slice(0, 72)];

/** An image HDU from C-order data of `shape` (NumPy's order: the last axis is NAXIS1). */
function imageFrom(data, shape, { bitpix = -64, cards = [], primary = true, extname } = {}) {
  const axes = shape.length ? [...shape].reverse() : [1];
  return imageHDU({ data, axes, bitpix, cards, primary, extname });
}

/** The columns as wavelength, flux, error when the first runs in one direction; names when there are none. */
function defaultNames(columns) {
  const k = columns.length;
  if (monotonic(columns[0])) return ['WAVELENGTH', 'FLUX', ...(k === 3 ? ['ERROR'] : []), ...Array.from({ length: Math.max(0, k - (k === 3 ? 3 : 2)) }, (_, i) => `COL${i + (k === 3 ? 4 : 3)}`)];
  return null;
}

/** HDUs for a set of equal-length columns: a spectrum table, a stack of spectra, or an image. */
function columnsHDUs({ columns, names, units = [], cards = [], what, bitpix = -64 }) {
  const rows = columns[0]?.length ?? 0;
  const k = columns.length;
  const hist = ORIGIN(what);
  if (k === 1 || rows === 1) {
    // One column, or one row: a 1-D spectrum against pixels
    const data = k === 1 ? columns[0] : Float64Array.from(columns, (c) => c[0]);
    const unit = k === 1 && units[0] ? [['BUNIT', units[0], 'units of the data']] : [];
    return { hdus: [imageHDU({ data, axes: [data.length], bitpix, cards: [...cards, ...unit, hist] })], summary: `1-D array, ${data.length} points` };
  }
  const named = names ?? (k <= 16 ? defaultNames(columns) : null);
  if (named) {
    const nm = columnNames(named);
    return {
      hdus: [imageHDU({ data: null, cards: [...cards, hist] }), binTableHDU({ columns: columns.map((c, i) => ({ name: nm[i], unit: units[i] || '', data: c })), extname: 'SPECTRUM' })],
      summary: `table, ${rows} rows: ${nm.join(', ')}`,
    };
  }
  // No names and no wavelength column: each column a spectrum (a stack), or a 2-D image as written
  const data = new Float64Array(rows * k);
  if (k <= 16 && rows >= 4 * k) {
    for (let c = 0; c < k; c++) data.set(columns[c], c * rows);
    return { hdus: [imageHDU({ data, axes: [rows, k], bitpix, cards: [...cards, hist] })], summary: `${k} columns of ${rows} values, read as ${k} spectra` };
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < k; c++) data[r * k + c] = columns[c][r];
  return { hdus: [imageHDU({ data, axes: [k, rows], bitpix, cards: [...cards, hist] })], summary: `2-D array, ${k} × ${rows}` };
}

/** HDUs for one parsed .npy array. */
function npyHDUs(a, what, { primary = true, extname, cards = [] } = {}) {
  if (a.fields) {
    const scalar = a.fields.filter((f) => f.repeat === 1);
    const cols = columnNames(a.fields.map((f) => f.name)).map((name, i) => {
      const f = a.fields[i];
      if (f.repeat === 1) return { name, data: f.data };
      return { name, repeat: f.repeat, data: Array.from({ length: f.data.length / f.repeat }, (_, r) => f.data.subarray(r * f.repeat, (r + 1) * f.repeat)) };
    });
    if (!scalar.length && !cols.length) throw new Error('its records hold no numbers');
    const head = primary ? [imageHDU({ data: null, cards: [...cards, ORIGIN(what)] })] : [];
    return { hdus: [...head, binTableHDU({ columns: cols, extname: extname ?? 'SPECTRUM' })], summary: `record array, ${a.fields[0].data.length / a.fields[0].repeat} rows: ${cols.map((c) => c.name).join(', ')}` };
  }
  const shape = a.shape;
  const bitpix = bitpixFor(a.type);
  if (shape.length === 2 && primary && !extname) {
    const [r, c] = shape;
    // (N, 2–4) or (2–4, N) with a wavelength first: a spectrum table, as np.column_stack and np.vstack make
    if (c >= 2 && c <= 4 && r >= 4 * c) {
      const cols = Array.from({ length: c }, (_, j) => Float64Array.from({ length: r }, (_, i) => a.data[i * c + j]));
      if (monotonic(cols[0])) return columnsHDUs({ columns: cols, names: null, cards, what, bitpix });
    }
    if (r >= 2 && r <= 4 && c >= 4 * r) {
      const cols = Array.from({ length: r }, (_, i) => a.data.subarray(i * c, (i + 1) * c));
      if (monotonic(cols[0])) return columnsHDUs({ columns: cols, names: null, cards, what, bitpix });
    }
  }
  if (!shape.length) throw new Error('it holds a single number, not an array');
  if (shape.length > 3) throw new Error(`it has ${shape.length} dimensions; Mira reads up to 3`);
  const total = shape.reduce((x, y) => x * y, 1);
  const desc = shape.length === 1 ? `1-D array, ${total} points` : `${shape.length}-D array, ${[...shape].reverse().join(' × ')}`;
  return { hdus: [imageFrom(a.data, shape, { bitpix, cards: primary ? [...cards, ORIGIN(what)] : [], primary, extname })], summary: desc };
}

/** A FITS file from a .npy file. @returns {{fits: ArrayBuffer, summary: string, notes: string[]}} */
export function npyToFITS(b, { name = '' } = {}) {
  const a = parseNpy(b);
  const r = npyHDUs(a, `the NumPy array ${baseName(name)}`.trim());
  return { fits: writeFITSFile(r.hdus), summary: `NumPy ${r.summary}`, notes: [] };
}

/**
 * A FITS file from a .npz file. 1-D arrays of the same length (the longest
 * such set) make one table, so wave=…, flux=…, err=… make a spectrum; other
 * arrays become image extensions named by their keys; single numbers become
 * header keywords when their names fit (z=0.1 → Z).
 */
export function npzToFITS(b, { name = '' } = {}) {
  const arrays = parseNpz(b);
  if (!arrays.length) throw new Error('it holds no arrays');
  const what = `the NumPy arrays ${baseName(name)}`.trim();
  const notes = [];
  const cards = [];
  for (const a of arrays.filter((x) => !x.fields && !x.shape.length)) {
    const key = a.name.toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
    if (key.length <= 8 && Number.isFinite(a.data[0])) cards.push([key, a.data[0], `${a.name} in ${baseName(name)}`]);
    else notes.push(`${a.name} (a single number) left out`);
  }
  const ones = arrays.filter((x) => !x.fields && x.shape.length === 1);
  const byLen = new Map();
  for (const a of ones) byLen.set(a.shape[0], [...(byLen.get(a.shape[0]) ?? []), a]);
  const group = [...byLen.values()].sort((x, y) => y.length - x.length || y[0].shape[0] - x[0].shape[0])[0] ?? [];
  const hdus = [];
  const parts = [];
  if (group.length >= 2) {
    const nm = columnNames(group.map((a) => a.name));
    hdus.push(imageHDU({ data: null, cards: [...cards, ORIGIN(what)] }));
    hdus.push(binTableHDU({ columns: group.map((a, i) => ({ name: nm[i], data: a.data })), extname: 'SPECTRUM' }));
    parts.push(`table of ${nm.join(', ')} (${group[0].shape[0]} rows)`);
  }
  const rest = arrays.filter((a) => a.shape.length && !(group.length >= 2 && group.includes(a)));
  for (const a of rest) {
    if (!hdus.length) {
      // The first becomes the primary HDU, as np.save of that array would
      const r = npyHDUs(a, what, { cards });
      hdus.push(...r.hdus);
      parts.push(`${a.name}: ${r.summary}`);
      continue;
    }
    try {
      const r = npyHDUs(a, what, { primary: false, extname: a.name.slice(0, 68) });
      hdus.push(...r.hdus);
      parts.push(`${a.name}: ${r.summary}`);
    } catch (err) { notes.push(`${a.name} left out: ${err.message}`); }
  }
  if (!hdus.length) throw new Error('it holds no arrays Mira can read');
  return { fits: writeFITSFile(hdus), summary: `NumPy .npz, ${parts.join('; ')}`, notes };
}

/** A FITS file from a text table or array. @returns {{fits: ArrayBuffer, summary: string, notes: string[]}} */
export function textToFITS(b, { name = '' } = {}) {
  const text = new TextDecoder().decode(b);
  const t = parseTextArray(text);
  const notes = [];
  const bad = t.columns.reduce((s, c) => s + c.reduce((n, v) => n + (Number.isNaN(v) ? 1 : 0), 0), 0);
  if (bad) notes.push(`${bad} blank or unreadable value${bad === 1 ? '' : 's'} read as NaN`);
  const r = columnsHDUs({ columns: t.columns, names: t.names, units: t.units, cards: t.cards, what: `the text file ${baseName(name)}`.trim() });
  return { fits: writeFITSFile(r.hdus), summary: `${t.ecsv ? 'astropy ECSV' : 'text'} ${r.summary}`, notes };
}

// ---------------------------------------------------------------------------
// Raw binary

/**
 * @typedef {Object} BinaryLayout
 * @property {string} type     element type: 'f4', 'f8', 'i2', 'u2', 'i4', 'u4', 'i1', 'u1', 'i8', 'u8'
 * @property {boolean} little  little-endian (x86, ARM, NumPy's default) or big-endian
 * @property {number} offset   bytes to skip at the start (a header)
 * @property {number} width    values per row (NAXIS1); 0 for all of them in one row (a 1-D spectrum)
 * @property {number} [height] rows; 0 or absent for as many as the file holds
 */

/** The number of values, rows and columns a layout reads from `size` bytes. */
export function binaryShape(size, { type, offset = 0, width = 0, height = 0 }) {
  const t = TYPES[type];
  if (!t) throw new Error(`unknown element type ${type}`);
  const values = Math.floor(Math.max(0, size - offset) / t.size);
  const w = width > 0 ? Math.min(width, values) : values;
  const h = width > 0 ? (height > 0 ? Math.min(height, Math.floor(values / w)) : Math.floor(values / w)) : 1;
  return { values, width: w, height: h, used: w * h, left: values - w * h };
}

/** A FITS file from a raw binary array. @param {Uint8Array} b @param {BinaryLayout} layout */
export function binaryToFITS(b, layout, { name = '' } = {}) {
  const { type, little = true, offset = 0 } = layout;
  const s = binaryShape(b.length, layout);
  if (s.used < 2) throw new Error('it holds fewer than 2 values with this layout');
  const t = { code: type, size: TYPES[type].size, little };
  const data = readElements(b, offset, s.used, t);
  const cards = [ORIGIN(`the binary file ${baseName(name)}`.trim()), ['HISTORY', undefined, `as ${type}, ${little ? 'little' : 'big'}-endian, offset ${offset}`]];
  const axes = s.height > 1 ? [s.width, s.height] : [s.width];
  const notes = s.left ? [`${s.left} value${s.left === 1 ? '' : 's'} after the last whole row left out`] : [];
  if ((b.length - offset) % t.size) notes.push(`${(b.length - offset) % t.size} byte(s) at the end left out`);
  return {
    fits: writeFITSFile([imageHDU({ data, axes, bitpix: bitpixFor(type), cards })]),
    summary: `binary ${s.height > 1 ? `2-D array, ${s.width} × ${s.height}` : `1-D array, ${s.width} points`} (${type}, ${little ? 'little' : 'big'}-endian)`,
    notes,
  };
}

/** How plausible values of a type are: the share that are finite and of a sensible size, and how smoothly they run. */
function plausibility(b, t, offset) {
  const n = Math.min(4096, Math.floor((b.length - offset) / t.size));
  if (n < 2) return -1;
  const v = readElements(b, offset, n, t);
  let ok = 0, jumps = 0, span = 0;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = v[i];
    if (Number.isFinite(x) && (x === 0 || (Math.abs(x) > 1e-30 && Math.abs(x) < 1e30))) { ok++; if (x < lo) lo = x; if (x > hi) hi = x; }
  }
  span = hi - lo || 1;
  for (let i = 1; i < n; i++) if (Number.isFinite(v[i]) && Number.isFinite(v[i - 1])) jumps += Math.min(1, Math.abs(v[i] - v[i - 1]) / span);
  return ok / n - 0.5 * (jumps / (n - 1));
}

/**
 * A guess at a raw binary file's layout: the float or integer type, and byte
 * order, whose values look most like data (finite, of a sensible size, running
 * smoothly from one to the next), read as one 1-D spectrum.
 * @returns {BinaryLayout}
 */
export function guessBinary(b, { offset = 0, name = '' } = {}) {
  const n = baseName(name);
  if (/\.f64$/i.test(n)) return { type: 'f8', little: true, offset, width: 0 };
  if (/\.f32$/i.test(n)) return { type: 'f4', little: true, offset, width: 0 };
  let best = { type: 'f4', little: true, score: -Infinity };
  for (const type of ['f4', 'f8', 'i2', 'u2', 'i4']) {
    const size = TYPES[type].size;
    if ((b.length - offset) % size) continue;
    for (const little of [true, false]) {
      const sc = plausibility(b, { code: type, size, little }, offset) - (type[0] === 'f' ? 0 : 0.05) - (little ? 0 : 0.01);
      if (sc > best.score) best = { type, little, score: sc };
    }
  }
  return { type: best.type, little: best.little, offset, width: 0 };
}

/** The first values a layout reads, for a preview. */
export function binaryPreview(b, { type, little = true, offset = 0 }, count = 8) {
  const t = { code: type, size: TYPES[type].size, little };
  const n = Math.max(0, Math.min(count, Math.floor((b.length - offset) / t.size)));
  return Array.from(readElements(b, offset, n, t));
}

// ---------------------------------------------------------------------------

/**
 * Turn an array file into FITS. kind from arrayKind(); a binary file needs its layout.
 * @returns {{fits: ArrayBuffer, summary: string, notes: string[]}}
 */
export function arrayToFITS(b, kind, { name = '', layout = null } = {}) {
  if (kind === 'npy') return npyToFITS(b, { name });
  if (kind === 'npz') return npzToFITS(b, { name });
  if (kind === 'text') return textToFITS(b, { name });
  if (kind === 'binary') return binaryToFITS(b, layout ?? guessBinary(b, { name }), { name });
  throw new Error('this is not an array file Mira reads');
}
