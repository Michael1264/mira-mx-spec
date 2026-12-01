/**
 * FITS tables: BINTABLE (binary) and TABLE (ASCII) HDUs. No DOM dependencies.
 *
 * A FITSTable reads its rows straight from the file's bytes when asked, so a
 * table with millions of rows opens at once; whole columns are decoded (and
 * kept) only when they are sorted, filtered, plotted or binned.
 *
 * Binary columns: every TFORM type — L (logical), X (bits), B, I, J, K
 * (integers), A (text), E, D (floating point), C, M (complex) — with a repeat
 * count for fixed-size arrays, and P / Q variable-length arrays stored in the
 * heap. TSCALn / TZEROn are applied (which is also how FITS stores unsigned
 * and signed-byte integers) and TNULLn integers become blanks (null).
 * ASCII columns: Aw, Iw, Fw.d, Ew.d and Dw.d fields at TBCOLn.
 *
 * Also here: binning an event list (two coordinate columns) into an image
 * with a WCS taken from the columns' TCTYPn / TCRVLn / TCRPXn / TCDLTn
 * keywords, and finding the RA / Dec (degrees or sexagesimal text) and pixel
 * X / Y columns that Show on image marks.
 */

const BIN_SIZES = { L: 1, X: 0, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16, P: 8, Q: 16 };
const NUMERIC_CODES = new Set(['B', 'I', 'J', 'K', 'E', 'D']);

/** Parse a binary TFORMn such as '1E', '12X', '8A', '1PE(5)' or 'QD'. */
export function parseBinaryForm(tform) {
  const m = /^\s*(\d*)\s*([LXBIJKAEDCMPQ])\s*([LXBIJKAEDCM])?\s*(?:\((\d+)\))?/i.exec(String(tform));
  if (!m) throw new Error(`Unsupported TFORM '${tform}'`);
  const repeat = m[1] === '' ? 1 : Number(m[1]);
  const code = m[2].toUpperCase();
  const varType = m[3]?.toUpperCase() ?? null;
  const width = code === 'X' ? Math.ceil(repeat / 8) : repeat * BIN_SIZES[code];
  return { repeat, code, varType, width, maxLength: m[4] ? Number(m[4]) : null };
}

/** Parse an ASCII TFORMn such as 'I6', 'A10', 'F8.3', 'E12.4' or 'D20.10'. */
export function parseAsciiForm(tform) {
  const m = /^\s*([AIFED])\s*(\d+)(?:\.(\d+))?/i.exec(String(tform));
  if (!m) throw new Error(`Unsupported ASCII TFORM '${tform}'`);
  return { code: m[1].toUpperCase(), width: Number(m[2]), decimals: m[3] ? Number(m[3]) : null };
}

/** True for an HDU this module can read. */
export const isTableHDU = (hdu) => !hdu.compressed && (hdu.type === 'BINTABLE' || hdu.type === 'TABLE') && (hdu.axes?.length ?? 0) === 2;

export class FITSTable {
  /**
   * @param {ArrayBuffer} buffer  the whole file
   * @param {import('./fits-parser.js').HDU} hdu
   */
  constructor(buffer, hdu) {
    if (!isTableHDU(hdu)) throw new Error(`HDU ${hdu.index} is not a table.`);
    const h = hdu.header;
    this.hdu = hdu;
    this.kind = hdu.type === 'TABLE' ? 'ascii' : 'binary';
    this.name = hdu.name || (this.kind === 'ascii' ? 'TABLE' : 'BINTABLE');
    this.rowBytes = Number(h.get('NAXIS1', 0));
    this.nrows = Number(h.get('NAXIS2', 0));
    this.bytes = new Uint8Array(buffer);
    this.view = new DataView(buffer);
    this.start = hdu.dataOffset;
    // Rows that the file doesn't hold (a cut-short download) are left out
    const fits = Math.floor(Math.max(0, buffer.byteLength - this.start) / Math.max(1, this.rowBytes));
    this.truncated = fits < this.nrows;
    if (this.truncated) this.nrows = fits;
    this.heap = this.start + Number(h.get('THEAP', this.rowBytes * Number(h.get('NAXIS2', 0))));
    const n = Number(h.get('TFIELDS', 0));
    this.columns = [];
    let offset = 0;
    for (let i = 1; i <= n; i++) {
      const tform = String(h.get(`TFORM${i}`, '')).trim();
      const col = {
        index: i - 1,
        name: String(h.get(`TTYPE${i}`, `COL${i}`)).trim() || `COL${i}`,
        unit: String(h.get(`TUNIT${i}`, '')).trim(),
        tform,
        scale: Number(h.get(`TSCAL${i}`, 1)),
        zero: Number(h.get(`TZERO${i}`, 0)),
        tnull: h.get(`TNULL${i}`),
        tdim: h.get(`TDIM${i}`) ?? null,
        // Coordinate keywords used to bin event lists into images
        wcs: {
          ctype: h.get(`TCTYP${i}`), crval: h.get(`TCRVL${i}`), crpix: h.get(`TCRPX${i}`), cdelt: h.get(`TCDLT${i}`),
          cunit: h.get(`TCUNI${i}`), lmin: h.get(`TLMIN${i}`), lmax: h.get(`TLMAX${i}`),
        },
      };
      if (this.kind === 'ascii') {
        const f = parseAsciiForm(tform);
        Object.assign(col, f, { offset: Number(h.get(`TBCOL${i}`, 1)) - 1, repeat: 1 });
        col.numeric = f.code !== 'A';
        col.type = f.code === 'A' ? 'text' : f.code === 'I' ? 'integer' : 'float';
      } else {
        const f = parseBinaryForm(tform);
        Object.assign(col, f, { offset });
        offset += f.width;
        const elem = f.varType ?? f.code;
        col.isVar = f.code === 'P' || f.code === 'Q';
        col.isArray = col.isVar || (f.code !== 'A' && f.code !== 'X' && f.repeat !== 1) || (f.code === 'X' && f.repeat > 1);
        col.numeric = !col.isArray && NUMERIC_CODES.has(f.code);
        col.type = elem === 'A' ? 'text' : elem === 'L' ? 'logical' : elem === 'X' ? 'bits'
          : elem === 'C' || elem === 'M' ? 'complex' : elem === 'E' || elem === 'D' ? 'float' : 'integer';
        if (f.code === 'A' && f.repeat === 0) col.isArray = false;
        // A numeric array in each row, such as a spectrum (plotted one row at a time)
        col.vector = col.isArray && NUMERIC_CODES.has(elem) && (col.isVar || f.repeat > 1);
      }
      this.columns.push(col);
    }
    this._cache = new Map();
  }

  /** A column by name (ignoring case) or index. */
  column(which) {
    if (typeof which === 'number') return this.columns[which] ?? null;
    const w = String(which).toLowerCase();
    return this.columns.find((c) => c.name.toLowerCase() === w) ?? null;
  }

  /** Byte offset of a row's first byte. */
  rowStart(row) {
    return this.start + row * this.rowBytes;
  }

  /** One element of binary type `code` at byte position `pos` (scaling not applied). */
  _raw(code, pos) {
    const v = this.view;
    switch (code) {
      case 'B': return v.getUint8(pos);
      case 'I': return v.getInt16(pos);
      case 'J': return v.getInt32(pos);
      case 'K': return v.getBigInt64(pos);
      case 'E': return v.getFloat32(pos);
      case 'D': return v.getFloat64(pos);
      case 'L': { const b = v.getUint8(pos); return b === 84 ? true : b === 70 ? false : null; } // 'T' / 'F' / blank
      default: return null;
    }
  }

  /** Scaled value of an integer or float element; TNULL integers are null. */
  _scaled(col, code, raw) {
    if (code === 'K') {
      if (col.tnull !== undefined && raw === BigInt(Math.trunc(Number(col.tnull)))) return null;
      // Unsigned 64-bit integers are stored with TZERO = 2^63
      if (col.scale === 1 && col.zero === 9223372036854775808) return Number(BigInt.asUintN(64, raw + (1n << 63n)));
      return Number(raw) * col.scale + col.zero;
    }
    if (code === 'B' || code === 'I' || code === 'J') {
      if (col.tnull !== undefined && raw === Number(col.tnull)) return null;
    }
    return col.scale === 1 && col.zero === 0 ? raw : raw * col.scale + col.zero;
  }

  /** Read n elements of type `code` from pos: numbers, booleans, strings or {re, im}. */
  _elements(col, code, pos, n) {
    if (code === 'A') return this._text(pos, n);
    if (code === 'X') {
      const out = new Array(n);
      for (let k = 0; k < n; k++) out[k] = (this.bytes[pos + (k >> 3)] >> (7 - (k & 7))) & 1;
      return out;
    }
    const size = BIN_SIZES[code];
    const out = new Array(n);
    for (let k = 0; k < n; k++) {
      const p = pos + k * size;
      if (code === 'C') out[k] = { re: this.view.getFloat32(p), im: this.view.getFloat32(p + 4) };
      else if (code === 'M') out[k] = { re: this.view.getFloat64(p), im: this.view.getFloat64(p + 8) };
      else if (code === 'L') out[k] = this._raw('L', p);
      else out[k] = this._scaled(col, code, this._raw(code, p));
    }
    return out;
  }

  _text(pos, n) {
    let end = pos + n;
    // Strings end at the first NUL; trailing blanks are not significant
    for (let k = pos; k < pos + n; k++) if (this.bytes[k] === 0) { end = k; break; }
    let s = '';
    for (let k = pos; k < end; k++) s += String.fromCharCode(this.bytes[k]);
    return s.replace(/\s+$/, '');
  }

  /**
   * One cell: a number, boolean, string, {re, im}, null (blank), or an array
   * of these for array columns.
   */
  cell(row, colIndex) {
    const col = this.columns[colIndex];
    const base = this.rowStart(row);
    if (this.kind === 'ascii') return this._asciiCell(col, base);
    const pos = base + col.offset;
    if (col.isVar) {
      const isQ = col.code === 'Q';
      const count = isQ ? Number(this.view.getBigInt64(pos)) : this.view.getInt32(pos);
      const off = isQ ? Number(this.view.getBigInt64(pos + 8)) : this.view.getInt32(pos + 4);
      if (!(count > 0)) return [];
      const elem = col.varType ?? 'B';
      return elem === 'A' ? this._text(this.heap + off, count) : this._elements(col, elem, this.heap + off, count);
    }
    if (col.code === 'A') return this._text(pos, col.repeat);
    if (col.code === 'X') return this._elements(col, 'X', pos, col.repeat);
    if (col.repeat === 0) return [];
    const vals = this._elements(col, col.code, pos, col.repeat);
    return col.repeat === 1 ? vals[0] : vals;
  }

  _asciiCell(col, base) {
    const s = this._text(base + col.offset, col.width).trim();
    if (col.tnull !== undefined && s === String(col.tnull).trim()) return null;
    if (col.code === 'A') return s;
    if (s === '') return null;
    const v = Number(s.replace(/[dD]/, 'E'));
    if (!Number.isFinite(v)) return null;
    return col.scale === 1 && col.zero === 0 ? v : v * col.scale + col.zero;
  }

  /**
   * A whole scalar numeric column as numbers (blanks are NaN), decoded once
   * and kept. Logical columns give 1 / 0; others return null.
   */
  numbers(colIndex) {
    const col = this.columns[colIndex];
    if (!col || !(col.numeric || (col.type === 'logical' && !col.isArray))) return null;
    if (this._cache.has(colIndex)) return this._cache.get(colIndex);
    const n = this.nrows, out = new Float64Array(n);
    if (this.kind === 'ascii') {
      for (let r = 0; r < n; r++) { const v = this._asciiCell(col, this.rowStart(r)); out[r] = v === null ? NaN : v; }
    } else {
      const code = col.code, v = this.view;
      const plain = col.scale === 1 && col.zero === 0 && col.tnull === undefined;
      let p = this.start + col.offset;
      for (let r = 0; r < n; r++, p += this.rowBytes) {
        if (code === 'L') { const b = v.getUint8(p); out[r] = b === 84 ? 1 : b === 70 ? 0 : NaN; continue; }
        if (plain && code !== 'K') {
          out[r] = code === 'D' ? v.getFloat64(p) : code === 'E' ? v.getFloat32(p) : code === 'J' ? v.getInt32(p)
            : code === 'I' ? v.getInt16(p) : v.getUint8(p);
          continue;
        }
        const s = this._scaled(col, code, this._raw(code, p));
        out[r] = s === null ? NaN : s;
      }
    }
    this._cache.set(colIndex, out);
    return out;
  }

  /**
   * A numeric array cell (a spectrum, say) as numbers, blanks as NaN; null
   * if the column isn't a numeric array. Limited to the row's count of
   * valid points when the table has an NPOINTS-like column.
   */
  vector(row, colIndex) {
    const col = this.columns[colIndex];
    if (!col?.vector || row < 0 || row >= this.nrows) return null;
    const v = this.cell(row, colIndex);
    let n = v.length;
    const np = this.pointCount(row);
    if (np !== null && np < n) n = np;
    const out = new Float64Array(n);
    for (let k = 0; k < n; k++) out[k] = v[k] === null || v[k] === undefined ? NaN : Number(v[k]);
    return out;
  }

  /** The row's number of valid array points from an NPOINTS, NELEM or NPTS column, or null. */
  pointCount(row) {
    if (this._npCol === undefined) {
      this._npCol = this.columns.find((c) => c.numeric && c.type === 'integer' && /^(npoints|n_points|npts|nelem|n_elem|nelements)$/i.test(c.name)) ?? null;
    }
    if (!this._npCol) return null;
    const n = this.cell(row, this._npCol.index);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  /** A text column's values (decoded once and kept); other columns give null. */
  strings(colIndex) {
    const col = this.columns[colIndex];
    if (!col || col.type !== 'text' || (col.isArray && col.code !== 'A')) return null;
    const key = `s${colIndex}`;
    if (!this._cache.has(key)) {
      const out = new Array(this.nrows);
      for (let r = 0; r < this.nrows; r++) out[r] = this.cell(r, colIndex) ?? '';
      this._cache.set(key, out);
    }
    return this._cache.get(key);
  }
}

/**
 * The ways to give X values to the elements of a numeric array column `yIndex`
 * (one row's spectrum, say), best first. Each is {key, name, unit, values(row, n)},
 * values giving a Float64Array of n X values:
 *  - the column's own array coordinate keywords (1CRVLn, 1CDLTn, 1CRPXn,
 *    1CTYPn, 1CUNIn; FITS Standard §8.2 / WCS Paper I);
 *  - a start and a step in two scalar columns, such as IUE's WAVELENGTH and
 *    DELTAW (start + step × (element − 1)): the step's name begins or ends
 *    with D, DELT(A), STEP or INC and the two share a unit (or the step's
 *    name, less that part, begins the start's);
 *  - another numeric array column of the same length, such as WAVELENGTH;
 *  - the element number (1, 2, 3…).
 */
export function vectorAxes(table, yIndex) {
  const yc = table.columns[yIndex];
  if (!yc?.vector) return [];
  const h = table.hdu.header;
  const out = [];
  const n1 = yIndex + 1;
  const crval = h.get(`1CRVL${n1}`), cdelt = h.get(`1CDLT${n1}`);
  if (Number.isFinite(Number(crval)) && Number.isFinite(Number(cdelt)) && crval !== undefined && cdelt !== undefined) {
    const crpix = Number(h.get(`1CRPX${n1}`, 1)), v0 = Number(crval), dv = Number(cdelt);
    const ctype = String(h.get(`1CTYP${n1}`, '') ?? '').trim();
    out.push({
      key: 'wcs', name: ctype ? ctype.replace(/-.*$/, '') || ctype : `${yc.name} axis`, unit: String(h.get(`1CUNI${n1}`, '') ?? '').trim(),
      values: (row, n) => Float64Array.from({ length: n }, (_, k) => v0 + (k + 1 - crpix) * dv),
    });
  }
  const scalars = table.columns.filter((c) => c.numeric && !c.isArray);
  const STRONG = /^(delta|delt|step|inc)|(delta|delt|step|inc)$/i; // DELTAW, WSTEP
  const WEAK = /^d[a-z]/i;                                          // DW, DLAMBDA
  const core = (name) => name.replace(/^(delta|delt|del|step|inc|d)_?/i, '').replace(/_?(delta|delt|step|inc)$/i, '').toLowerCase();
  for (const d of scalars) {
    const strong = STRONG.test(d.name);
    if (!strong && !WEAK.test(d.name)) continue;
    const c = core(d.name);
    for (const s of scalars) {
      if (s === d || STRONG.test(s.name) || (s.type === 'integer' && /^n/i.test(s.name))) continue;
      const sameUnit = !!d.unit && !!s.unit && d.unit.toLowerCase() === s.unit.toLowerCase();
      const named = !!c && s.name.toLowerCase().startsWith(c);
      // DELTAW goes with WAVELENGTH by unit or name; a plain D… (DW, but also DEC) only by name and a matching unit
      if (strong ? !(sameUnit || named) : !(named && (sameUnit || (!d.unit && !s.unit)))) continue;
      out.push({
        key: `lin:${s.index}:${d.index}`, name: s.name, unit: s.unit || d.unit,
        detail: `${s.name} + ${d.name} × (element − 1)`,
        values: (row, n) => {
          const a = Number(table.cell(row, s.index)), b = Number(table.cell(row, d.index));
          return Float64Array.from({ length: n }, (_, k) => a + b * k);
        },
      });
    }
  }
  const wavy = /^(wave|wavelength|lambda|freq|frequency|energy|channel|velocity|time)/i;
  const others = table.columns.filter((c) => c.vector && c !== yc && (c.isVar || yc.isVar || c.repeat === yc.repeat));
  others.sort((a, b) => wavy.test(b.name) - wavy.test(a.name));
  for (const c of others) {
    out.push({
      key: `col:${c.index}`, name: c.name, unit: c.unit,
      values: (row, n) => { const v = table.vector(row, c.index) ?? new Float64Array(0); const o = new Float64Array(n).fill(NaN); o.set(v.subarray(0, n)); return o; },
    });
  }
  // A same-length array column named like a coordinate is better than a guessed pair
  const firstWavy = out.findIndex((a) => a.key.startsWith('col:') && wavy.test(a.name));
  if (firstWavy > 0 && !out.slice(0, firstWavy).some((a) => a.key === 'wcs')) out.unshift(...out.splice(firstWavy, 1));
  out.push({ key: 'index', name: 'element', unit: '', values: (row, n) => Float64Array.from({ length: n }, (_, k) => k + 1) });
  return out;
}

/**
 * The data quality array for the numeric array column `yIndex`: another array
 * column of the same length named QUALITY, DQ, FLAGS and the like (0 is good,
 * anything else flags the element), or null.
 */
export function qualityColumn(table, yIndex) {
  const yc = table.columns[yIndex];
  if (!yc?.vector) return null;
  const named = /^(quality|qual|data_quality|dq|dqf|flag|flags|quality_flag|qflag)$/i;
  if (named.test(yc.name)) return null;
  return table.columns.find((c) => c.vector && c !== yc && named.test(c.name) && (c.isVar || yc.isVar || c.repeat === yc.repeat)) ?? null;
}

/** Short text for a cell value, as the table shows it. */
export function formatCell(v, col, { maxItems = 4 } = {}) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'T' : 'F';
  if (typeof v === 'number') return formatNumber(v, col);
  if (Array.isArray(v)) {
    if (col?.type === 'bits') return v.join('');
    const shown = v.slice(0, maxItems).map((x) => formatCell(x, col)).join(', ');
    return v.length > maxItems ? `[${shown}, … ${v.length}]` : `[${shown}]`;
  }
  if (typeof v === 'object' && 're' in v) {
    const im = v.im;
    return `${formatNumber(v.re)} ${im < 0 || Object.is(im, -0) ? '−' : '+'} ${formatNumber(Math.abs(im))}i`;
  }
  return String(v);
}

function formatNumber(v, col) {
  if (Number.isNaN(v)) return 'NaN';
  if (!Number.isFinite(v)) return v > 0 ? 'Inf' : '−Inf';
  if (Number.isInteger(v) && (!col || col.type === 'integer' || Math.abs(v) < 1e15)) return String(v);
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e9 || a < 1e-4)) {
    // Big times (seconds since an epoch) keep their decimals; tiny ones go exponential
    if (a >= 1e9 && a < 1e16) return String(+v.toFixed(6));
    return v.toExponential(6);
  }
  return String(+v.toPrecision(col?.code === 'E' ? 7 : 10));
}

// ---------------------------------------------------------------- event lists → images

/**
 * Bin two coordinate columns (an event list's x and y) into a counts image.
 * Values are continuous coordinates; output pixel i covers
 * [x0 + i·bin, x0 + (i+1)·bin). Rows can be limited to a list of indices.
 * @returns {{data: Float32Array, width: number, height: number, x0: number, y0: number, used: number}}
 */
export function binEvents(xs, ys, { bin = 1, rows = null, maxSide = 8192 } = {}) {
  const n = rows ? rows.length : xs.length;
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (let k = 0; k < n; k++) {
    const r = rows ? rows[k] : k, x = xs[r], y = ys[r];
    if (!(x === x && y === y)) continue;
    if (x < xmin) xmin = x; if (x > xmax) xmax = x;
    if (y < ymin) ymin = y; if (y > ymax) ymax = y;
  }
  if (!(xmax >= xmin && ymax >= ymin)) throw new Error('No events with both coordinates.');
  // Align bin edges to whole multiples of the bin (half-integer edges for pixel coordinates)
  const x0 = Math.floor((xmin - 0.5) / bin) * bin + 0.5, y0 = Math.floor((ymin - 0.5) / bin) * bin + 0.5;
  const width = Math.floor((xmax - x0) / bin) + 1, height = Math.floor((ymax - y0) / bin) + 1;
  if (width > maxSide || height > maxSide) {
    throw new Error(`The image would be ${width} × ${height} pixels; choose a larger bin (at most ${maxSide} per side).`);
  }
  const data = new Float32Array(width * height);
  let used = 0;
  for (let k = 0; k < n; k++) {
    const r = rows ? rows[k] : k, x = xs[r], y = ys[r];
    if (!(x === x && y === y)) continue;
    const i = Math.floor((x - x0) / bin), j = Math.floor((y - y0) / bin);
    if (i < 0 || j < 0 || i >= width || j >= height) continue;
    data[j * width + i]++;
    used++;
  }
  return { data, width, height, x0, y0, used };
}

/**
 * Image WCS cards for a binned event list, from the coordinate columns'
 * TCTYPn / TCRVLn / TCRPXn / TCDLTn keywords (none if they are missing).
 * Image pixel p (1-based) is centered on column value x0 + (p − 0.5)·bin.
 * The columns' own values are also given as alternate system P (PHYSICAL).
 */
export function binnedWCSCards(xcol, ycol, bin, x0, y0) {
  const a = xcol.wcs, b = ycol.wcs;
  const ok = (w) => typeof w.ctype === 'string' && [w.crval, w.crpix, w.cdelt].every((v) => typeof v === 'number');
  // The event list's own coordinates (physical pixels) as alternate system P
  const physical = [
    ['WCSNAMEP', 'PHYSICAL', 'the event list\'s own coordinates'],
    ['CTYPE1P', String(xcol.name).toUpperCase().slice(0, 8)], ['CTYPE2P', String(ycol.name).toUpperCase().slice(0, 8)],
    ['CRPIX1P', 1], ['CRPIX2P', 1],
    ['CRVAL1P', +(x0 + 0.5 * bin).toFixed(6)], ['CRVAL2P', +(y0 + 0.5 * bin).toFixed(6)],
    ['CDELT1P', bin], ['CDELT2P', bin],
  ];
  if (typeof xcol.unit === 'string' && xcol.unit.trim()) physical.push(['CUNIT1P', xcol.unit.trim()]);
  if (typeof ycol.unit === 'string' && ycol.unit.trim()) physical.push(['CUNIT2P', ycol.unit.trim()]);
  if (!ok(a) || !ok(b)) return physical;
  const cards = [
    ['CTYPE1', a.ctype.trim()], ['CTYPE2', b.ctype.trim()],
    ['CRVAL1', a.crval], ['CRVAL2', b.crval],
    ['CRPIX1', +((a.crpix - x0) / bin + 0.5).toFixed(6)], ['CRPIX2', +((b.crpix - y0) / bin + 0.5).toFixed(6)],
    ['CDELT1', a.cdelt * bin], ['CDELT2', b.cdelt * bin],
  ];
  if (typeof a.cunit === 'string') cards.push(['CUNIT1', a.cunit.trim()]);
  if (typeof b.cunit === 'string') cards.push(['CUNIT2', b.cunit.trim()]);
  return [...cards, ...physical];
}

/** Likely event coordinate columns: (x, y) with WCS keywords, else any x / y pair. */
export function findXYColumns(table) {
  const numeric = table.columns.filter((c) => c.numeric);
  const byName = (n) => numeric.find((c) => c.name.toLowerCase() === n);
  const withWcs = numeric.filter((c) => typeof c.wcs.ctype === 'string');
  if (withWcs.length >= 2) {
    const ra = withWcs.find((c) => /^(RA|GLON|ELON)/i.test(c.wcs.ctype)), dec = withWcs.find((c) => /^(DEC|GLAT|ELAT)/i.test(c.wcs.ctype));
    if (ra && dec) return { x: ra, y: dec };
  }
  const x = byName('x') ?? byName('rawx') ?? byName('detx') ?? byName('chipx');
  const y = byName('y') ?? byName('rawy') ?? byName('dety') ?? byName('chipy');
  return x && y ? { x, y } : null;
}

/**
 * An angle written as text: decimal degrees ("202.4696") or sexagesimal
 * ("13 29 52.7", "13:29:52.7", "13h29m52.7s", "-47d11m43s"). Sexagesimal
 * right ascension is in hours (hours = true). Returns degrees, or NaN.
 */
export function parseAngleText(text, hours = false) {
  const s = String(text ?? '').trim().replace(/[\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g, '-');
  if (!s) return NaN;
  const parts = s.replace(/[hdms°'"′″:]/gi, ' ').trim().split(/\s+/);
  if (!parts.every((p) => /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(p))) return NaN;
  if (parts.length === 1) return Number(parts[0]);
  if (parts.length > 3) return NaN;
  const [a, b = 0, c = 0] = parts.map((p) => Math.abs(Number(p)));
  if (b >= 60 || c >= 60) return NaN;
  const v = (a + b / 60 + c / 3600) * (/^-/.test(s) ? -1 : 1);
  return hours ? v * 15 : v;
}

const RA_NAMES = /^(ra|ra_?j2000|_?raj2000|ra_?icrs|ra_?deg|alpha(_j2000)?|ra_?hms|objctra)$/i;
const DEC_NAMES = /^(dec|de|dec_?j2000|_?dej2000|dec_?icrs|dec_?deg|delta(_j2000)?|dec_?dms|de_?dms|objctdec)$/i;

/** Does a text column hold angles? (its first non-blank values all parse) */
function holdsAngles(table, col) {
  const s = table.strings(col.index);
  if (!s) return false;
  let seen = 0;
  for (let r = 0; r < s.length && seen < 20; r++) {
    const v = s[r].trim();
    if (!v) continue;
    seen++;
    if (!Number.isFinite(parseAngleText(v))) return false;
  }
  return seen > 0;
}

/**
 * RA and Dec columns, found by name: numbers in degrees, or else text in
 * degrees or sexagesimal (RA in hours). Null if there are none.
 * @returns {{ra: object, dec: object, text: boolean}|null}
 */
export function findRaDecColumns(table) {
  const numeric = table.columns.filter((c) => c.numeric);
  const pick = (re) => numeric.find((c) => re.test(c.name) && (!c.unit || /deg/i.test(c.unit)));
  const ra = pick(RA_NAMES) ?? pick(/^ra[_\W]/i);
  const dec = pick(DEC_NAMES) ?? pick(/^dec[_\W]/i);
  if (ra && dec) return { ra, dec, text: false };
  const texts = table.columns.filter((c) => c.type === 'text' && (!c.isArray || c.code === 'A'));
  const pickText = (re, re2) => texts.find((c) => re.test(c.name) && holdsAngles(table, c)) ?? texts.find((c) => re2.test(c.name) && holdsAngles(table, c));
  const tra = pickText(RA_NAMES, /^ra[_\W]/i), tdec = pickText(DEC_NAMES, /^dec[_\W]/i);
  return tra && tdec ? { ra: tra, dec: tdec, text: true } : null;
}

/** Sky positions of every row, in degrees (blanks and unreadable values are NaN). */
export function skyPositions(table, radec) {
  const n = table.nrows;
  const ra = new Float64Array(n), dec = new Float64Array(n);
  if (radec.text) {
    const a = table.strings(radec.ra.index), d = table.strings(radec.dec.index);
    for (let r = 0; r < n; r++) { ra[r] = parseAngleText(a[r], true); dec[r] = parseAngleText(d[r]); }
  } else {
    ra.set(table.numbers(radec.ra.index)); dec.set(table.numbers(radec.dec.index));
  }
  return { ra, dec };
}

/** Pixel-position column pairs, by name, most specific first. */
const PIXEL_PAIRS = [
  ['x_image', 'y_image'], ['xwin_image', 'ywin_image'], ['xcentroid', 'ycentroid'], ['xcenter', 'ycenter'],
  ['x_center', 'y_center'], ['xcen', 'ycen'], ['xpos', 'ypos'], ['x_pix', 'y_pix'], ['xpix', 'ypix'],
  ['x_pixel', 'y_pixel'], ['xpixel', 'ypixel'], ['x', 'y'],
];

/**
 * Columns of image pixel positions (X and Y), found by name; columns that
 * carry sky coordinate keywords (an event list's sky pixels) are left out.
 * zeroBased: the usual convention of the program that writes such columns
 * (photutils' xcentroid / ycentroid count from 0; FITS and most others from 1).
 * @returns {{x: object, y: object, zeroBased: boolean}|null}
 */
export function findPixelColumns(table) {
  const numeric = table.columns.filter((c) => c.numeric && !c.isArray && typeof c.wcs?.ctype !== 'string');
  const byName = (n) => numeric.find((c) => c.name.toLowerCase() === n);
  for (const [xn, yn] of PIXEL_PAIRS) {
    const x = byName(xn), y = byName(yn);
    if (x && y) return { x, y, zeroBased: xn === 'xcentroid' };
  }
  return null;
}

/**
 * A table as a FITS file of its own: an empty primary HDU and the table's
 * HDU with its header as the file has it (columns, units, coordinate
 * keywords), holding the given rows in their order (all of them when `rows`
 * is null). NAXIS2 is set to the rows kept; a binary table's heap, which
 * holds variable-length arrays, is copied whole (its row descriptors point
 * into it), with PCOUNT set to its size and THEAP left out (the heap then
 * follows the rows). Used to send a table to other programs (SAMP).
 * @param {FITSTable} table
 * @param {ArrayLike<number>|null} [rows]
 * @returns {Uint8Array}
 */
export function tableFitsFile(table, rows = null) {
  const BLOCK = 2880;
  const pad = (n) => Math.ceil(n / BLOCK) * BLOCK;
  const card = (s) => s.padEnd(80, ' ').slice(0, 80);
  const intCard = (key, v) => card(`${key.padEnd(8, ' ')}= ${String(v).padStart(20, ' ')}`);
  const n = rows ? rows.length : table.nrows;
  const h = table.hdu.header;
  const naxis2 = Number(h.get('NAXIS2', 0)), pcount = Number(h.get('PCOUNT', 0));
  const theap = Number(h.get('THEAP', table.rowBytes * naxis2));
  const heapBytes = table.kind === 'binary' ? Math.max(0, pcount - (theap - table.rowBytes * naxis2)) : 0;
  // The table's own header cards, up to END, with the row count and heap size of the new file
  const raw = table.bytes.subarray(table.hdu.headerOffset, table.hdu.dataOffset);
  const cards = [];
  for (let i = 0; i + 80 <= raw.length; i += 80) {
    const c = String.fromCharCode(...raw.subarray(i, i + 80));
    const key = c.slice(0, 8).trim();
    if (key === 'END') break;
    if (key === 'NAXIS2') cards.push(intCard('NAXIS2', n));
    else if (key === 'PCOUNT') cards.push(intCard('PCOUNT', heapBytes));
    else if (key === 'THEAP') continue;
    else cards.push(c);
  }
  cards.push(card('END'));
  const primary = [card('SIMPLE  =                    T / conforms to the FITS standard'), intCard('BITPIX', 8), intCard('NAXIS', 0),
    card('EXTEND  =                    T'), card('END')];
  const head1 = pad(primary.length * 80), head2 = pad(cards.length * 80);
  const dataBytes = n * table.rowBytes + heapBytes;
  const out = new Uint8Array(head1 + head2 + pad(dataBytes));
  const text = (s, at) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  out.fill(32, 0, head1 + head2); // header blocks are padded with spaces
  text(primary.join(''), 0);
  text(cards.join(''), head1);
  let at = head1 + head2;
  for (let k = 0; k < n; k++) {
    const r = rows ? rows[k] : k, s = table.rowStart(r);
    out.set(table.bytes.subarray(s, s + table.rowBytes), at);
    at += table.rowBytes;
  }
  if (heapBytes) out.set(table.bytes.subarray(table.heap, table.heap + heapBytes), at);
  if (table.kind === 'ascii') out.fill(32, head1 + head2 + dataBytes); // an ASCII table's data is padded with spaces
  return out;
}
