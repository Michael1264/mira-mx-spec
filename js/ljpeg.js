/**
 * Lossless JPEG (ITU-T T.81 | ISO/IEC 10918-1, Annex H, "process 14"):
 * each sample predicted from its neighbors (one of seven predictors), and
 * the difference Huffman coded. DNG files (compression 7) and Canon CR2 raw
 * images store their sensor data this way. Own code, from the standard.
 *
 * `decodeLJPEG` returns the samples of every component interleaved, row by
 * row (width × components samples a row), as the raw formats lay them out.
 * `encodeLJPEG` writes the same (for tests and samples), with Huffman tables
 * built from the data. No DOM (unit-tested).
 */

/** Huffman decoding tables from a DHT segment's 16 counts and its values. */
function huffTable(counts, values) {
  // Canonical codes (Annex C): for each length, codes counting up
  const lookup = new Map(); // (length << 16) | code → value
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < counts[len - 1]; i++) lookup.set((len << 16) | code++, values[k++]);
    code <<= 1;
  }
  // A fast table for codes of up to 9 bits: [value, length], or null
  const FAST = 9, fast = new Int32Array(1 << FAST).fill(-1);
  code = 0; k = 0;
  for (let len = 1; len <= FAST; len++) {
    for (let i = 0; i < counts[len - 1]; i++) {
      const v = values[k++];
      const shift = FAST - len;
      for (let j = 0; j < 1 << shift; j++) fast[(code << shift) | j] = (v << 8) | len;
      code++;
    }
    code <<= 1;
  }
  return { lookup, fast, FAST };
}

class BitReader {
  constructor(b, pos, end) { this.b = b; this.pos = pos; this.end = end; this.acc = 0; this.n = 0; this.marker = false; this.short = 0; }
  fill() {
    while (this.n <= 24) {
      let byte = 0;
      if (this.marker || this.pos >= this.end) this.short += 8; // past the end of the data
      else {
        byte = this.b[this.pos++];
        if (byte === 0xff) {
          const next = this.b[this.pos];
          if (next === 0) this.pos++; // a stuffed zero
          else { this.marker = true; this.pos--; byte = 0; } // a marker: no more data in this segment
        }
      }
      this.acc = ((this.acc << 8) | byte) >>> 0;
      this.n += 8;
    }
  }
  peek(k) { if (this.n < k) this.fill(); return (this.acc >>> (this.n - k)) & ((1 << k) - 1); }
  skip(k) { this.n -= k; }
  bits(k) { if (k === 0) return 0; if (k > 16) { const hi = this.bits(k - 16); return (hi << 16) | this.bits(16); } const v = this.peek(k); this.skip(k); return v; }
  /** After a restart marker: drop the bits left, and step past RSTn. */
  restart() {
    this.acc = 0; this.n = 0;
    if (this.marker || (this.b[this.pos] === 0xff && this.b[this.pos + 1] >= 0xd0 && this.b[this.pos + 1] <= 0xd7)) {
      while (this.pos < this.end && this.b[this.pos] !== 0xff) this.pos++;
      if (this.b[this.pos + 1] >= 0xd0 && this.b[this.pos + 1] <= 0xd7) this.pos += 2;
    }
    this.marker = false;
  }
  decode(t) {
    const p = this.peek(t.FAST);
    const f = t.fast[p];
    if (f >= 0) { this.skip(f & 0xff); return f >> 8; }
    for (let len = t.FAST + 1; len <= 16; len++) {
      const c = this.peek(len);
      const v = t.lookup.get((len << 16) | c);
      if (v !== undefined) { this.skip(len); return v; }
    }
    throw new Error('lossless JPEG: a Huffman code not in its table (the data are damaged)');
  }
}

/**
 * Decode a lossless JPEG stream.
 * @param {Uint8Array} b
 * @param {number} [start=0]
 * @param {number} [end=b.length]
 * @returns {{data: Uint16Array, width: number, height: number, components: number, precision: number, predictor: number}}
 *   data: height rows of width × components samples, components interleaved
 */
export function decodeLJPEG(b, start = 0, end = b.length) {
  let p = start;
  if (b[p] !== 0xff || b[p + 1] !== 0xd8) throw new Error('lossless JPEG: no start-of-image marker');
  p += 2;
  const tables = [];
  let frame = null, restart = 0;
  for (;;) {
    while (p < end && b[p] !== 0xff) p++;
    while (p < end && b[p] === 0xff) p++;
    if (p >= end) throw new Error('lossless JPEG: the stream ends before its image data');
    const m = b[p++];
    if (m === 0xd9) throw new Error('lossless JPEG: no image data');
    const len = (b[p] << 8) | b[p + 1];
    const seg = p + 2, next = p + len;
    if (m === 0xc3) {
      const comps = [];
      for (let i = 0; i < b[seg + 5]; i++) comps.push({ id: b[seg + 6 + 3 * i], h: b[seg + 7 + 3 * i] >> 4, v: b[seg + 7 + 3 * i] & 15 });
      frame = { precision: b[seg], height: (b[seg + 1] << 8) | b[seg + 2], width: (b[seg + 3] << 8) | b[seg + 4], comps };
      if (comps.some((c) => c.h !== 1 || c.v !== 1)) throw new Error('lossless JPEG: subsampled components (as in Canon sRAW and mRAW), which Mira doesn’t read');
    } else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      throw new Error('this JPEG stream is not lossless (it is a lossy or progressive JPEG)');
    } else if (m === 0xc4) {
      let q = seg;
      while (q < next) {
        const id = b[q] & 15, counts = b.subarray(q + 1, q + 17);
        const total = counts.reduce((a, c) => a + c, 0);
        tables[id] = huffTable(counts, b.subarray(q + 17, q + 17 + total));
        q += 17 + total;
      }
    } else if (m === 0xdd) {
      restart = (b[seg] << 8) | b[seg + 1];
    } else if (m === 0xda) {
      if (!frame) throw new Error('lossless JPEG: image data before the frame header');
      const ns = b[seg], sel = [];
      for (let i = 0; i < ns; i++) sel.push({ id: b[seg + 1 + 2 * i], table: b[seg + 2 + 2 * i] >> 4 });
      const after = seg + 1 + 2 * ns;
      const predictor = b[after], pt = b[after + 2] & 15;
      return decodeScan(b, next, end, frame, sel.map((s) => tables[s.table]), predictor, pt, restart);
    }
    p = next;
  }
}

function decodeScan(b, pos, end, frame, tabs, predictor, pt, restart) {
  const { width: W, height: H, precision: P } = frame;
  const C = tabs.length;
  if (tabs.some((t) => !t)) throw new Error('lossless JPEG: a Huffman table is missing');
  const rowLen = W * C;
  const out = new Uint16Array(rowLen * H);
  const br = new BitReader(b, pos, end);
  const first = 1 << (P - pt - 1), mask = (1 << P) - 1;
  // T.81 H.1.2.1: the first sample of the image (and of each restart interval) is predicted by 2^(P−Pt−1);
  // the rest of that first line by the sample to the left; the first sample of later lines by the one above
  let mcu = 0, useFirst = true, firstLine = true;
  for (let y = 0; y < H; y++) {
    const o = y * rowLen, up = o - rowLen;
    for (let x = 0; x < W; x++) {
      if (restart && mcu > 0 && mcu % restart === 0) { br.restart(); useFirst = true; firstLine = true; }
      const startHere = useFirst;
      for (let c = 0; c < C; c++) {
        const s = br.decode(tabs[c]);
        let diff = 0;
        if (s === 16) diff = 32768;
        else if (s > 0) { diff = br.bits(s); if (diff < (1 << (s - 1))) diff -= (1 << s) - 1; }
        const i = o + x * C + c;
        let pred;
        if (startHere) pred = first;
        else if (firstLine) pred = x === 0 ? out[up + c] : out[i - C];
        else if (x === 0) pred = out[up + c];
        else {
          const ra = out[i - C], rb = out[up + x * C + c], rc = out[up + (x - 1) * C + c];
          switch (predictor) {
            case 1: pred = ra; break;
            case 2: pred = rb; break;
            case 3: pred = rc; break;
            case 4: pred = ra + rb - rc; break;
            case 5: pred = ra + ((rb - rc) >> 1); break;
            case 6: pred = rb + ((ra - rc) >> 1); break;
            case 7: pred = (ra + rb) >> 1; break;
            default: pred = 0;
          }
        }
        out[i] = (pred + diff) & mask;
      }
      useFirst = false;
      mcu++;
    }
    firstLine = false;
  }
  // Bits read past the end of the data (more than the few left in the accumulator): the stream is cut short or damaged
  if (br.short - br.n > 32) throw new Error('lossless JPEG: the image data end too soon (the file is damaged or cut short)');
  return { data: out, width: W, height: H, components: C, precision: P, predictor };
}

// ---------------------------------------------------------------- encoding (tests and samples)

/** Huffman code lengths for the 17 difference categories from their counts (package-merge would be optimal; this simple build caps lengths at 16). */
function codeLengths(freq) {
  const syms = freq.map((f, s) => ({ s, f })).filter((o) => o.f > 0);
  if (syms.length === 1) return Object.fromEntries([[syms[0].s, 1]]);
  // Build a Huffman tree
  let nodes = syms.map((o) => ({ f: o.f, s: o.s }));
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.f - b.f);
    const a = nodes.shift(), b2 = nodes.shift();
    nodes.push({ f: a.f + b2.f, l: a, r: b2 });
  }
  const len = {};
  const walk = (n, d) => { if (n.s !== undefined) len[n.s] = Math.max(1, d); else { walk(n.l, d + 1); walk(n.r, d + 1); } };
  walk(nodes[0], 0);
  // Cap at 15 bits (the all-ones code of length 16 is reserved): lengthen short codes to make room
  for (const s of Object.keys(len)) if (len[s] > 15) len[s] = 15;
  for (;;) { // the Kraft sum must not exceed 1
    let k = 0; for (const s of Object.keys(len)) k += 2 ** -len[s];
    if (k <= 1) break;
    const s = Object.keys(len).filter((t) => len[t] < 15).sort((a, b) => len[b] - len[a])[0];
    len[s]++;
  }
  return len;
}

/**
 * Encode samples as lossless JPEG (for tests): height rows of width ×
 * components samples, interleaved.
 * @param {ArrayLike<number>} data
 * @param {{width: number, height: number, components?: number, precision?: number, predictor?: number}} o
 */
export function encodeLJPEG(data, { width: W, height: H, components: C = 1, precision: P = 16, predictor = 1 } = {}) {
  const mask = (1 << P) - 1, first = 1 << (P - 1);
  const diffs = new Int32Array(W * H * C);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < C; c++) {
    const i = (y * W + x) * C + c, up = i - W * C;
    let pred;
    if (y === 0 && x === 0) pred = first;
    else if (y === 0) pred = data[i - C];
    else if (x === 0) pred = data[up];
    else {
      const ra = data[i - C], rb = data[up], rc = data[up - C];
      pred = [0, ra, rb, rc, ra + rb - rc, ra + ((rb - rc) >> 1), rb + ((ra - rc) >> 1), (ra + rb) >> 1][predictor];
    }
    let d = (data[i] - pred) & mask; // modulo 2^P
    if (P === 16 ? d >= 32768 : d >= (1 << (P - 1))) d -= 1 << P;
    if (P === 16 && d === -32768) d = 32768;
    diffs[i] = d;
  }
  const cat = (d) => (d === 32768 ? 16 : d === 0 ? 0 : 32 - Math.clz32(Math.abs(d)));
  // One table for all components
  const freq = new Array(17).fill(0);
  for (const d of diffs) freq[cat(d)]++;
  const len = codeLengths(freq);
  const counts = new Array(16).fill(0), values = [];
  for (let l = 1; l <= 16; l++) for (let s = 0; s <= 16; s++) if (len[s] === l) { counts[l - 1]++; values.push(s); }
  const codes = {}; { let code = 0, k = 0; for (let l = 1; l <= 16; l++) { for (let i = 0; i < counts[l - 1]; i++) codes[values[k++]] = { code: code++, len: l }; code <<= 1; } }
  const out = [];
  const put16 = (v) => out.push(v >> 8, v & 255);
  out.push(0xff, 0xd8);
  out.push(0xff, 0xc4); put16(2 + 17 + values.length); out.push(0x00, ...counts, ...values);
  out.push(0xff, 0xc3); put16(8 + 3 * C); out.push(P); put16(H); put16(W); out.push(C);
  for (let c = 0; c < C; c++) out.push(c + 1, 0x11, 0);
  out.push(0xff, 0xda); put16(6 + 2 * C); out.push(C);
  for (let c = 0; c < C; c++) out.push(c + 1, 0x00);
  out.push(predictor, 0, 0);
  let acc = 0, n = 0;
  const emit = (v, l) => {
    for (let k = l - 1; k >= 0; k--) {
      acc = (acc << 1) | ((v >> k) & 1); n++;
      if (n === 8) { out.push(acc); if (acc === 0xff) out.push(0); acc = 0; n = 0; }
    }
  };
  for (const d of diffs) {
    const s = cat(d), h = codes[s];
    emit(h.code, h.len);
    if (s > 0 && s < 16) emit(d > 0 ? d : d + (1 << s) - 1, s);
  }
  if (n) { acc = (acc << (8 - n)) | ((1 << (8 - n)) - 1); out.push(acc); if (acc === 0xff) out.push(0); }
  out.push(0xff, 0xd9);
  return Uint8Array.from(out);
}
