/**
 * Zstandard decompression, for XISF files compressed with zstd. Own code,
 * after the published format description: RFC 8878, "Zstandard
 * Compression and the 'application/zstd' Media Type" (Collet & Kucherawy,
 * 2021): frames and skippable frames, raw, RLE and compressed blocks,
 * literals (raw, RLE, Huffman-coded in one or four streams, and treeless),
 * Huffman tree descriptions (direct or FSE-compressed weights), FSE table
 * descriptions, the predefined distributions, sequences and repeat
 * offsets. Dictionaries aren't supported (XISF doesn't use them); the
 * optional content checksum is skipped (XISF's own checksum covers the data).
 * No DOM (unit-tested).
 */

// ---------------------------------------------------------------- bits

/** Reads bits from the end of a stream toward its start (FSE and Huffman streams), after the padding marker. */
class Backward {
  constructor(u8, start, end) {
    if (end <= start) throw new Error('an empty bitstream');
    const last = u8[end - 1];
    if (!last) throw new Error('a bitstream without its end marker');
    this.u8 = u8; this.start = start;
    this.pos = (end - start - 1) * 8 + (31 - Math.clz32(last)); // bits left, the marker dropped
  }
  /** n bits (n ≤ 24) below the current position, as a number; bits before the start of the stream read as 0. */
  peek(n) {
    if (n === 0) return 0;
    const lo = this.pos - n, byte = Math.floor(lo / 8), shift = lo - byte * 8;
    let w = 0;
    for (let k = 3; k >= 0; k--) { const i = byte + k; w = (w * 256) + (i >= 0 ? this.u8[this.start + i] ?? 0 : 0); }
    return Math.floor(w / 2 ** shift) & ((1 << n) - 1);
  }
  read(n) {
    if (n > 24) { const hi = this.read(n - 24); return hi * 16777216 + this.read(24); }
    const v = this.peek(n); this.pos -= n; return v;
  }
}

/** Reads bits from the start of a stream (FSE table descriptions), least significant first. */
class Forward {
  constructor(u8, at) { this.u8 = u8; this.at = at; this.bit = 0; }
  peek(n) {
    let v = 0;
    for (let k = 0; k < n; k++) { const b = this.at * 8 + this.bit + k; v |= ((this.u8[b >> 3] >> (b & 7)) & 1) << k; }
    return v >>> 0;
  }
  skip(n) { this.bit += n; }
  read(n) { const v = this.peek(n); this.skip(n); return v; }
  get end() { return this.at + Math.ceil(this.bit / 8); }
}

const highBit = (x) => 31 - Math.clz32(x);

// ---------------------------------------------------------------- FSE

/** The decoding table of a distribution (probabilities, −1 for "less than 1") of accuracy log `al`. */
function fseTable(probs, al) {
  const size = 1 << al;
  const sym = new Uint8Array(size), bits = new Uint8Array(size), base = new Uint16Array(size);
  let high = size - 1;
  const next = new Uint16Array(probs.length);
  probs.forEach((p, s) => { if (p === -1) { sym[high--] = s; next[s] = 1; } else next[s] = p; });
  const step = (size >> 1) + (size >> 3) + 3, mask = size - 1;
  let pos = 0;
  probs.forEach((p, s) => {
    for (let i = 0; i < p; i++) { sym[pos] = s; do pos = (pos + step) & mask; while (pos > high); }
  });
  if (pos !== 0) throw new Error('a broken FSE distribution');
  for (let st = 0; st < size; st++) {
    const s = sym[st], ns = next[s]++;
    bits[st] = al - highBit(ns);
    base[st] = (ns << bits[st]) - size;
  }
  return { al, sym, bits, base };
}

const rleTable = (s) => ({ al: 0, sym: Uint8Array.of(s), bits: Uint8Array.of(0), base: Uint16Array.of(0) });

/** An FSE table description (RFC 8878 4.1.1) at `at`: the table and where the description ends. */
function readFSE(u8, at, maxSymbol, maxLog) {
  const r = new Forward(u8, at);
  const al = r.read(4) + 5;
  if (al > maxLog) throw new Error('an FSE accuracy log too large');
  let remaining = (1 << al) + 1, threshold = 1 << al, nb = al + 1, s = 0;
  const probs = [];
  while (remaining > 1 && s <= maxSymbol) {
    const max = 2 * threshold - 1 - remaining;
    let count;
    const low = r.peek(nb - 1);
    if (low < max) { count = low; r.skip(nb - 1); } else { count = r.peek(nb); if (count >= threshold) count -= max; r.skip(nb); }
    count--;
    remaining -= Math.abs(count);
    probs[s++] = count;
    if (count === 0) {
      for (;;) { const rep = r.read(2); for (let k = 0; k < rep; k++) probs[s++] = 0; if (rep < 3) break; }
    }
    while (remaining < threshold && nb > 1) { nb--; threshold >>= 1; }
  }
  if (remaining !== 1 || s > maxSymbol + 1) throw new Error('a broken FSE table description');
  return { table: fseTable(probs, al), end: r.end };
}

// Predefined distributions (RFC 8878 3.1.1.3.2.2)
const LL_DEFAULT = [4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1];
const ML_DEFAULT = [1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1];
const OF_DEFAULT = [1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1];
export const ZSTD_DEFAULTS = { LL_DEFAULT, ML_DEFAULT, OF_DEFAULT };
let defaults = null;
const predefined = () => (defaults ??= { ll: fseTable(LL_DEFAULT, 6), ml: fseTable(ML_DEFAULT, 6), of: fseTable(OF_DEFAULT, 5) });

// Literal and match length codes: [baseline, extra bits]
const LL_CODES = [...Array.from({ length: 16 }, (_, k) => [k, 0]), [16, 1], [18, 1], [20, 1], [22, 1], [24, 2], [28, 2], [32, 3], [40, 3], [48, 4], [64, 6], [128, 7], [256, 8], [512, 9], [1024, 10], [2048, 11], [4096, 12], [8192, 13], [16384, 14], [32768, 15], [65536, 16]];
const ML_CODES = [...Array.from({ length: 32 }, (_, k) => [k + 3, 0]), [35, 1], [37, 1], [39, 1], [41, 1], [43, 2], [47, 2], [51, 3], [59, 3], [67, 4], [83, 4], [99, 5], [131, 7], [259, 8], [515, 9], [1027, 10], [2051, 11], [4099, 12], [8195, 13], [16387, 14], [32771, 15], [65539, 16]];

// ---------------------------------------------------------------- Huffman

/** The Huffman decoding table from symbol weights (the last weight implied). */
function huffTable(weights) {
  let sum = 0;
  for (const w of weights) if (w > 0) sum += 1 << (w - 1);
  if (!sum) throw new Error('a Huffman tree with no symbols');
  const maxBits = highBit(sum) + 1;
  const left = (1 << maxBits) - sum;
  if (left & (left - 1)) throw new Error('a broken Huffman tree');
  const all = [...weights, highBit(left) + 1];
  if (maxBits > 11) throw new Error('a Huffman tree too deep');
  const size = 1 << maxBits, sym = new Uint8Array(size), bits = new Uint8Array(size);
  let pos = 0;
  for (let w = 1; w <= maxBits; w++) {
    for (let s = 0; s < all.length; s++) {
      if (all[s] !== w) continue;
      const n = 1 << (w - 1);
      sym.fill(s, pos, pos + n); bits.fill(maxBits + 1 - w, pos, pos + n);
      pos += n;
    }
  }
  if (pos !== size) throw new Error('a broken Huffman tree');
  return { maxBits, sym, bits };
}

/** A Huffman tree description at `at`: the table and where it ends. */
function readHuffman(u8, at) {
  const head = u8[at];
  let weights;
  let end;
  if (head >= 128) {
    const n = head - 127;
    weights = new Array(n);
    for (let k = 0; k < n; k++) { const b = u8[at + 1 + (k >> 1)]; weights[k] = k % 2 ? b & 15 : b >> 4; }
    end = at + 1 + Math.ceil(n / 2);
  } else {
    end = at + 1 + head;
    const { table, end: tEnd } = readFSE(u8, at + 1, 255, 6);
    const r = new Backward(u8, tEnd, end);
    let s1 = r.read(table.al), s2 = r.read(table.al);
    weights = [];
    for (;;) {
      if (weights.length > 255) throw new Error('too many Huffman weights');
      weights.push(table.sym[s1]); s1 = table.base[s1] + r.read(table.bits[s1]);
      if (r.pos < 0) { weights.push(table.sym[s2]); break; }
      weights.push(table.sym[s2]); s2 = table.base[s2] + r.read(table.bits[s2]);
      if (r.pos < 0) { weights.push(table.sym[s1]); break; }
    }
  }
  return { table: huffTable(weights), end };
}

function huffStream(u8, start, end, t, out, o, count) {
  const r = new Backward(u8, start, end);
  for (let k = 0; k < count; k++) { const i = r.peek(t.maxBits); out[o + k] = t.sym[i]; r.pos -= t.bits[i]; }
  if (r.pos !== 0) throw new Error('a Huffman stream of the wrong length');
}

// ---------------------------------------------------------------- blocks

function readLiterals(u8, at, st) {
  const b0 = u8[at], type = b0 & 3, form = (b0 >> 2) & 3;
  if (type <= 1) {
    let size, h;
    if ((form & 1) === 0) { size = b0 >> 3; h = 1; } else if (form === 1) { size = (b0 >> 4) + (u8[at + 1] << 4); h = 2; } else { size = (b0 >> 4) + (u8[at + 1] << 4) + (u8[at + 2] << 12); h = 3; }
    if (type === 0) return { lit: u8.subarray(at + h, at + h + size), end: at + h + size };
    return { lit: new Uint8Array(size).fill(u8[at + h]), end: at + h + 1 };
  }
  const hb = form <= 1 ? 3 : form === 2 ? 4 : 5, nb = form <= 1 ? 10 : form === 2 ? 14 : 18;
  let hv = 0;
  for (let k = hb - 1; k >= 0; k--) hv = hv * 256 + u8[at + k];
  hv = Math.floor(hv / 16);
  const regen = hv % (1 << nb), comp = Math.floor(hv / (1 << nb)) % (1 << nb);
  const streams = form === 0 ? 1 : 4;
  let p = at + hb;
  const end = p + comp;
  if (type === 2) { const h = readHuffman(u8, p); st.huff = h.table; p = h.end; } else if (!st.huff) throw new Error('treeless literals with no earlier Huffman tree');
  const lit = new Uint8Array(regen);
  if (streams === 1) huffStream(u8, p, end, st.huff, lit, 0, regen);
  else {
    const s1 = u8[p] | (u8[p + 1] << 8), s2 = u8[p + 2] | (u8[p + 3] << 8), s3 = u8[p + 4] | (u8[p + 5] << 8);
    p += 6;
    const part = Math.floor((regen + 3) / 4);
    const bounds = [p, p + s1, p + s1 + s2, p + s1 + s2 + s3, end];
    if (bounds[3] > end) throw new Error('broken literal streams');
    for (let k = 0; k < 4; k++) huffStream(u8, bounds[k], bounds[k + 1], st.huff, lit, k * part, k < 3 ? part : regen - 3 * part);
  }
  return { lit, end };
}

function readTableMode(mode, u8, p, kind, st) {
  const max = kind === 'll' ? 35 : kind === 'ml' ? 52 : 31, log = kind === 'of' ? 8 : 9;
  if (mode === 0) { st[kind] = predefined()[kind]; return p; }
  if (mode === 1) { st[kind] = rleTable(u8[p]); return p + 1; }
  if (mode === 2) { const r = readFSE(u8, p, max, log); st[kind] = r.table; return r.end; }
  if (!st[kind]) throw new Error('a repeated FSE table with none before it');
  return p;
}

function compressedBlock(u8, at, end, out, st) {
  const { lit, end: p0 } = readLiterals(u8, at, st);
  let p = p0;
  let nSeq = u8[p++];
  if (nSeq >= 128) nSeq = nSeq < 255 ? ((nSeq - 128) << 8) + u8[p++] : u8[p++] + (u8[p++] << 8) + 0x7f00;
  let li = 0;
  if (nSeq > 0) {
    const modes = u8[p++];
    p = readTableMode(modes >> 6, u8, p, 'll', st);
    p = readTableMode((modes >> 4) & 3, u8, p, 'of', st);
    p = readTableMode((modes >> 2) & 3, u8, p, 'ml', st);
    const r = new Backward(u8, p, end);
    const { ll, of, ml } = st;
    let sl = r.read(ll.al), so = r.read(of.al), sm = r.read(ml.al);
    const rep = st.rep;
    for (let k = 0; k < nSeq; k++) {
      const oc = of.sym[so], mc = ml.sym[sm], lc = ll.sym[sl];
      if (lc >= LL_CODES.length || mc >= ML_CODES.length || oc > 31) throw new Error('a broken sequence');
      let ov = 2 ** oc + r.read(oc);
      const mlen = ML_CODES[mc][0] + r.read(ML_CODES[mc][1]);
      const llen = LL_CODES[lc][0] + r.read(LL_CODES[lc][1]);
      let off;
      if (ov > 3) { off = ov - 3; rep[2] = rep[1]; rep[1] = rep[0]; rep[0] = off; } else {
        if (llen === 0) ov++;
        if (ov === 1) off = rep[0];
        else if (ov === 2) { off = rep[1]; rep[1] = rep[0]; rep[0] = off; } else if (ov === 3) { off = rep[2]; rep[2] = rep[1]; rep[1] = rep[0]; rep[0] = off; } else { off = rep[0] - 1; rep[2] = rep[1]; rep[1] = rep[0]; rep[0] = off; }
      }
      // literals, then the match
      if (li + llen > lit.length || out.n + llen + mlen > out.buf.length) throw new Error('a sequence runs past the data');
      out.buf.set(lit.subarray(li, li + llen), out.n); out.n += llen; li += llen;
      if (off <= 0 || off > out.n) throw new Error('a match before the start of the data');
      const b = out.buf;
      for (let i = 0, s = out.n - off; i < mlen; i++) b[out.n + i] = b[s + i];
      out.n += mlen;
      if (k < nSeq - 1) {
        sl = ll.base[sl] + r.read(ll.bits[sl]);
        sm = ml.base[sm] + r.read(ml.bits[sm]);
        so = of.base[so] + r.read(of.bits[so]);
      }
    }
    if (r.pos !== 0) throw new Error('a sequence stream of the wrong length');
  }
  if (out.n + lit.length - li > out.buf.length) throw new Error('literals run past the data');
  out.buf.set(lit.subarray(li), out.n); out.n += lit.length - li;
}

/**
 * Decompress Zstandard data (one or more frames) into `size` bytes.
 * @param {Uint8Array} u8
 * @param {number} size  the size of the decompressed data (XISF records it)
 * @returns {Uint8Array}
 */
export function zstdDecompress(u8, size) {
  const out = { buf: new Uint8Array(size), n: 0 };
  let p = 0;
  while (p < u8.length) {
    if (p + 4 > u8.length) throw new Error('zstd data cut short');
    const magic = (u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16) | (u8[p + 3] << 24)) >>> 0;
    if ((magic & 0xfffffff0) === 0x184d2a50) { p += 8 + ((u8[p + 4] | (u8[p + 5] << 8) | (u8[p + 6] << 16) | (u8[p + 7] << 24)) >>> 0); continue; }
    if (magic !== 0xfd2fb528) throw new Error('not zstd data (no frame magic number)');
    p += 4;
    const fhd = u8[p++];
    const fcsFlag = fhd >> 6, single = (fhd >> 5) & 1, check = (fhd >> 2) & 1, dictFlag = fhd & 3;
    if (fhd & 8) throw new Error('a zstd frame with its reserved bit set');
    if (!single) p++; // window descriptor
    const dictBytes = [0, 1, 2, 4][dictFlag];
    let dict = 0;
    for (let k = 0; k < dictBytes; k++) dict += u8[p + k] * 256 ** k;
    p += dictBytes;
    if (dict) throw new Error('zstd data that need a dictionary');
    p += [single ? 1 : 0, 2, 4, 8][fcsFlag];
    const st = { rep: [1, 4, 8], huff: null, ll: null, of: null, ml: null };
    for (;;) {
      if (p + 3 > u8.length) throw new Error('zstd data cut short');
      const h = u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16);
      p += 3;
      const last = h & 1, type = (h >> 1) & 3, bsize = h >>> 3;
      if (type === 0) {
        if (p + bsize > u8.length || out.n + bsize > size) throw new Error('a zstd block runs past the data');
        out.buf.set(u8.subarray(p, p + bsize), out.n); out.n += bsize; p += bsize;
      } else if (type === 1) {
        if (out.n + bsize > size) throw new Error('a zstd block runs past the data');
        out.buf.fill(u8[p], out.n, out.n + bsize); out.n += bsize; p += 1;
      } else if (type === 2) {
        if (p + bsize > u8.length) throw new Error('zstd data cut short');
        compressedBlock(u8, p, p + bsize, out, st); p += bsize;
      } else throw new Error('a reserved zstd block type');
      if (last) break;
    }
    if (check) p += 4;
  }
  return out.n === size ? out.buf : out.buf.subarray(0, out.n);
}
