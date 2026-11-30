/**
 * Reader for IVOA VOTable documents, the XML format that TAP, cone-search and
 * datalink services return. Handles TABLEDATA, BINARY and BINARY2 encodings.
 * Uses plain string processing (no DOMParser) so it also runs in Node tests.
 *
 * Reference: VOTable 1.4, https://www.ivoa.net/documents/VOTable/
 */

/**
 * @typedef {Object} VOField
 * @property {string} name
 * @property {string} datatype   'char', 'double', 'int', ...
 * @property {string} arraysize  '' for scalars, e.g. '*', '12', '3x*'
 * @property {string} unit
 * @property {string} ucd
 * @property {string} description
 * @property {string} [nullValue]  <VALUES null="..."> marker for missing integers
 */

/**
 * @typedef {Object} VOTable
 * @property {VOField[]} fields
 * @property {Array<Array<string|number|boolean|null>>} rows
 * @property {boolean} overflow  True if the service stopped at its row limit
 */

const NS = '(?:[\\w.-]+:)?'; // optional namespace prefix, e.g. <vot:TABLE>

function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
      return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()];
    });
}

function attributes(text) {
  const out = {};
  for (const m of text.matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    out[m[1].replace(/^[\w.-]+:/, '')] = decodeEntities(m[3] ?? m[4]);
  }
  return out;
}

const NUMERIC = new Set(['short', 'int', 'long', 'float', 'double', 'unsignedByte']);

function convert(text, field) {
  const t = text.trim();
  if (field.datatype === 'char' || field.datatype === 'unicodeChar') return t;
  if (t === '') return null;
  if (field.datatype === 'boolean') {
    const c = t[0].toUpperCase();
    return c === 'T' || c === '1' ? true : c === 'F' || c === '0' ? false : null;
  }
  if (NUMERIC.has(field.datatype) && (field.arraysize === '' || field.arraysize === '1')) {
    const v = Number(t);
    // A 64-bit integer beyond 2^53 (a Gaia source_id has 19 digits) would lose its last digits as a number: keep its text
    if (field.datatype === 'long' && /^[+-]?\d+$/.test(t) && !Number.isSafeInteger(v)) return t.replace(/^\+/, '');
    return Number.isNaN(v) && !/^[+-]?nan$/i.test(t) ? t : v;
  }
  return t; // arrays and complex numbers stay as text
}

/**
 * Find a service error reported in the document (QUERY_STATUS = ERROR).
 * @returns {string|null}
 */
function serviceError(xml) {
  const m = new RegExp(`<${NS}INFO\\b([^>]*)>([\\s\\S]*?)</${NS}INFO>|<${NS}INFO\\b([^>]*)/>`, 'g');
  for (const x of xml.matchAll(m)) {
    const a = attributes(x[1] ?? x[3] ?? '');
    if ((a.name ?? '').toUpperCase() === 'QUERY_STATUS' && (a.value ?? '').toUpperCase() === 'ERROR') {
      return decodeEntities(x[2] ?? a.value).trim() || 'The service reported an error.';
    }
  }
  return null;
}

/**
 * Parse the first TABLE in a VOTable document.
 * @param {string} xml
 * @returns {VOTable}
 */
export function parseVOTable(xml) {
  if (!new RegExp(`<${NS}VOTABLE\\b`).test(xml)) {
    // A web page (a service closed for maintenance answers with one): its title, not its styles and scripts
    if (/<!doctype html|<html\b/i.test(xml.slice(0, 2000))) {
      const title = /<title[^>]*>([^<]*)<\/title>/i.exec(xml)?.[1]?.replace(/\s+/g, ' ').trim();
      throw new Error(`The service answered with a web page${title ? ` (“${title.slice(0, 100)}”)` : ''}, not data: it may be closed for maintenance.`);
    }
    const snippet = xml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`The service did not return a VOTable${snippet ? `: ${snippet}` : '.'}`);
  }
  const error = serviceError(xml);
  const tableMatch = new RegExp(`<${NS}TABLE\\b[^>]*>([\\s\\S]*?)</${NS}TABLE>`).exec(xml);
  if (!tableMatch) {
    if (error) throw new Error(error);
    return { fields: [], rows: [], overflow: false };
  }
  const table = tableMatch[1];

  const fields = [];
  const fieldRe = new RegExp(`<${NS}FIELD\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${NS}FIELD>)`, 'g');
  for (const m of table.matchAll(fieldRe)) {
    const a = attributes(m[1]);
    const desc = m[2] ? new RegExp(`<${NS}DESCRIPTION>([\\s\\S]*?)</${NS}DESCRIPTION>`).exec(m[2]) : null;
    const values = m[2] ? new RegExp(`<${NS}VALUES\\b([^>]*)>`).exec(m[2]) : null;
    fields.push({
      name: a.name ?? a.ID ?? `col${fields.length + 1}`,
      datatype: a.datatype ?? 'char',
      arraysize: a.arraysize ?? '',
      unit: a.unit ?? '',
      ucd: a.ucd ?? '',
      description: desc ? decodeEntities(desc[1]).trim() : '',
      nullValue: values ? attributes(values[1]).null : undefined,
    });
  }

  let rows = [];
  const tabledata = new RegExp(`<${NS}TABLEDATA>([\\s\\S]*?)</${NS}TABLEDATA>`).exec(table);
  const binary = new RegExp(`<${NS}(BINARY2?)>[\\s\\S]*?<${NS}STREAM\\b([^>]*)>([\\s\\S]*?)</${NS}STREAM>`).exec(table);
  if (tabledata) {
    const trRe = new RegExp(`<${NS}TR\\b[^>]*>([\\s\\S]*?)</${NS}TR>`, 'g');
    const tdRe = new RegExp(`<${NS}TD\\b[^>]*?(?:/>|>([\\s\\S]*?)</${NS}TD>)`, 'g');
    for (const tr of tabledata[1].matchAll(trRe)) {
      const row = [];
      let i = 0;
      for (const td of tr[1].matchAll(tdRe)) {
        row.push(convert(decodeEntities(td[1] ?? ''), fields[i] ?? { datatype: 'char', arraysize: '' }));
        i++;
      }
      rows.push(row);
    }
  } else if (binary) {
    const enc = attributes(binary[2]).encoding;
    if (enc && enc !== 'base64') throw new Error(`VOTable stream encoding '${enc}' is not supported.`);
    rows = decodeBinary(base64ToBytes(binary[3]), fields, binary[1] === 'BINARY2');
  }

  // Integer columns mark missing values with a sentinel, e.g. <VALUES null="-32768"/>
  fields.forEach((f, i) => {
    if (f.nullValue === undefined) return;
    const marker = Number(f.nullValue);
    for (const row of rows) if (row[i] === marker || row[i] === f.nullValue) row[i] = null;
  });

  if (error && rows.length === 0) throw new Error(error);
  const overflow = /<(?:[\w.-]+:)?INFO\b[^>]*name\s*=\s*["']QUERY_STATUS["'][^>]*value\s*=\s*["']OVERFLOW["']/i.test(xml);
  return { fields, rows, overflow };
}

function base64ToBytes(b64) {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const SIZES = { boolean: 1, bit: 1, unsignedByte: 1, short: 2, int: 4, long: 8, char: 1, unicodeChar: 2, float: 4, double: 8, floatComplex: 8, doubleComplex: 16 };

/** Decode a BINARY / BINARY2 stream (big-endian, row by row). */
function decodeBinary(bytes, fields, hasNullFlags) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rows = [];
  let p = 0;
  const flagBytes = Math.ceil(fields.length / 8);

  const readOne = (type) => {
    let v;
    switch (type) {
      case 'boolean': { const c = String.fromCharCode(bytes[p]).toUpperCase(); v = c === 'T' || c === '1' ? true : c === 'F' || c === '0' ? false : null; break; }
      case 'unsignedByte': v = bytes[p]; break;
      case 'short': v = view.getInt16(p, false); break;
      case 'int': v = view.getInt32(p, false); break;
      case 'long': { const b = view.getBigInt64(p, false); v = b <= BigInt(Number.MAX_SAFE_INTEGER) && b >= -BigInt(Number.MAX_SAFE_INTEGER) ? Number(b) : b.toString(); break; } // exact: text beyond 2^53
      case 'float': v = view.getFloat32(p, false); break;
      case 'double': v = view.getFloat64(p, false); break;
      default: throw new Error(`VOTable datatype '${type}' is not supported in binary tables.`);
    }
    p += SIZES[type];
    return v;
  };

  while (p < bytes.length) {
    let flags = null;
    if (hasNullFlags) { flags = bytes.subarray(p, p + flagBytes); p += flagBytes; }
    const row = [];
    for (let f = 0; f < fields.length; f++) {
      const { datatype, arraysize } = fields[f];
      const size = SIZES[datatype];
      if (!size) throw new Error(`VOTable datatype '${datatype}' is not supported.`);
      // Number of elements: fixed (product of dimensions) or variable (int32 prefix)
      let count = 1;
      if (arraysize) {
        if (arraysize.endsWith('*')) {
          // e.g. '*' or '3x*': the prefix counts the last (variable) dimension
          const fixed = arraysize.slice(0, -1).split('x').filter(Boolean).map(Number);
          count = view.getInt32(p, false) * fixed.reduce((a, b) => a * b, 1);
          p += 4;
        } else {
          count = arraysize.split('x').map(Number).reduce((a, b) => a * b, 1);
        }
      }
      let value;
      if (datatype === 'char' || datatype === 'unicodeChar') {
        let s = '';
        for (let k = 0; k < count; k++) {
          const code = datatype === 'char' ? bytes[p + k] : view.getUint16(p + 2 * k, false);
          if (code === 0) { s += '\0'; continue; }
          s += String.fromCharCode(code);
        }
        p += count * size;
        value = s.split('\0')[0].trim();
      } else if (datatype === 'bit') {
        p += Math.ceil(count / 8);
        value = null;
      } else if (count === 1 && !arraysize.endsWith('*')) {
        value = readOne(datatype);
      } else {
        const arr = [];
        for (let k = 0; k < count; k++) arr.push(readOne(datatype));
        value = arr.join(' ');
      }
      if (flags && (flags[f >> 3] & (0x80 >> (f & 7)))) value = null;
      row.push(value);
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Index of the first field matching any of the given names (case-insensitive)
 * or, failing that, a UCD.
 */
export function findField(fields, names = [], ucds = []) {
  const lower = names.map((n) => n.toLowerCase());
  let i = fields.findIndex((f) => lower.includes(f.name.toLowerCase()));
  if (i >= 0) return i;
  for (const u of ucds) {
    i = fields.findIndex((f) => f.ucd.toLowerCase().split(';').includes(u));
    if (i >= 0) return i;
  }
  return -1;
}

/** Rows as CSV text with a header line. */
export function toCSV(table) {
  const q = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [table.fields.map((f) => q(f.name)).join(','), ...table.rows.map((r) => r.map(q).join(','))].join('\n');
}
