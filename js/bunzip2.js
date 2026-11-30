/**
 * A bzip2 decoder, for .bz2 files such as the frames of the Sloan Digital Sky
 * Survey. Written for Mira from the bzip2 format (Seward 1996): Huffman-coded
 * move-to-front symbols with run lengths (RUNA, RUNB), the inverse
 * Burrows–Wheeler transform (Burrows and Wheeler 1994), and the final
 * run-length step; each block's CRC is checked. Concatenated streams (as
 * written by parallel compressors) are decoded one after another.
 * No DOM; unit-tested against Python's bz2 module.
 */

/** Whether the bytes start like a bzip2 stream ("BZh1" to "BZh9"). */
export function isBzip2(buffer) {
  const b = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  return b.length === 4 && b[0] === 0x42 && b[1] === 0x5a && b[2] === 0x68 && b[3] >= 0x31 && b[3] <= 0x39;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t[i] = c >>> 0;
  }
  return t;
})();

class BitReader {
  constructor(bytes) { this.b = bytes; this.pos = 0; this.bit = 0; this.cur = 0; this.left = 0; }
  bits(n) {
    let v = 0;
    while (n > 0) {
      if (this.left === 0) {
        if (this.pos >= this.b.length) throw new Error('the .bz2 file ends too soon');
        this.cur = this.b[this.pos++]; this.left = 8;
      }
      const take = Math.min(n, this.left);
      v = (v * (1 << take)) + ((this.cur >>> (this.left - take)) & ((1 << take) - 1));
      this.left -= take; n -= take;
    }
    return v;
  }
  bit1() { return this.bits(1); }
  /** Skip to the next whole byte (between concatenated streams). */
  align() { this.left = 0; }
  get done() { return this.pos >= this.b.length && this.left === 0; }
}

/** Canonical Huffman decoding tables from code lengths (limit/base/perm, as in the format). */
function huffTable(lengths, alphaSize) {
  let minLen = 32, maxLen = 0;
  for (let i = 0; i < alphaSize; i++) { minLen = Math.min(minLen, lengths[i]); maxLen = Math.max(maxLen, lengths[i]); }
  const perm = new Int32Array(alphaSize);
  let pp = 0;
  for (let len = minLen; len <= maxLen; len++) for (let s = 0; s < alphaSize; s++) if (lengths[s] === len) perm[pp++] = s;
  const count = new Int32Array(maxLen + 2);
  for (let s = 0; s < alphaSize; s++) count[lengths[s]]++;
  const limit = new Int32Array(maxLen + 2), base = new Int32Array(maxLen + 2);
  let code = 0, idx = 0;
  for (let len = minLen; len <= maxLen; len++) {
    base[len] = idx - code; // perm index = code + base
    code += count[len]; idx += count[len];
    limit[len] = code - 1;
    code <<= 1;
  }
  return { minLen, maxLen, limit, base, perm, count };
}

function decodeSym(br, t) {
  let len = t.minLen, code = br.bits(len);
  while (len <= t.maxLen) {
    if (t.count[len] && code <= t.limit[len] && code >= t.limit[len] - t.count[len] + 1) return t.perm[code + t.base[len]];
    code = (code << 1) | br.bit1(); len++;
  }
  throw new Error('a .bz2 block has a bad Huffman code');
}

/**
 * Decompress a bzip2 file.
 * @param {ArrayBuffer} buffer
 * @returns {ArrayBuffer}
 */
export function bunzip2(buffer) {
  const br = new BitReader(new Uint8Array(buffer));
  const chunks = [];
  let total = 0;
  let out = null, outLen = 0;
  const emit = (byte) => {
    if (outLen === out.length) { chunks.push(out); total += out.length; out = new Uint8Array(out.length * 2); outLen = 0; }
    out[outLen++] = byte;
  };
  out = new Uint8Array(1 << 20);
  let streams = 0;
  while (true) {
    // Stream header
    if (br.done) break;
    const h = br.bits(24);
    if (h !== 0x425a68) { if (streams) break; throw new Error('not a bzip2 file'); }
    const level = br.bits(8) - 0x30;
    if (level < 1 || level > 9) throw new Error('bad .bz2 block size');
    const maxBlock = level * 100000;
    const tt = new Uint32Array(maxBlock);
    streams++;
    while (true) {
      const m1 = br.bits(24), m2 = br.bits(24);
      if (m1 === 0x177245 && m2 === 0x385090) { br.bits(32); br.align(); break; } // end of stream (combined CRC)
      if (m1 !== 0x314159 || m2 !== 0x265359) throw new Error('bad .bz2 block header');
      const blockCRC = br.bits(32) >>> 0;
      if (br.bit1()) throw new Error('randomized .bz2 blocks are not supported');
      const origPtr = br.bits(24);
      // Symbols in use
      const used = br.bits(16);
      const seqToUnseq = [];
      for (let i = 0; i < 16; i++) if (used & (0x8000 >>> i)) {
        const bits = br.bits(16);
        for (let j = 0; j < 16; j++) if (bits & (0x8000 >>> j)) seqToUnseq.push(i * 16 + j);
      }
      if (!seqToUnseq.length) throw new Error('a .bz2 block has no symbols');
      const alphaSize = seqToUnseq.length + 2;
      const nTrees = br.bits(3);
      if (nTrees < 2 || nTrees > 6) throw new Error('bad .bz2 tree count');
      const nSel = br.bits(15);
      if (nSel < 1) throw new Error('bad .bz2 selector count');
      const mtfSel = [0, 1, 2, 3, 4, 5].slice(0, nTrees);
      const selectors = new Uint8Array(nSel);
      for (let i = 0; i < nSel; i++) {
        let j = 0;
        while (br.bit1()) { j++; if (j >= nTrees) throw new Error('bad .bz2 selector'); }
        const v = mtfSel[j]; mtfSel.splice(j, 1); mtfSel.unshift(v); selectors[i] = v;
      }
      const tables = [];
      for (let t = 0; t < nTrees; t++) {
        const lengths = new Uint8Array(alphaSize);
        let len = br.bits(5);
        for (let s = 0; s < alphaSize; s++) {
          while (true) {
            if (len < 1 || len > 20) throw new Error('bad .bz2 code length');
            if (!br.bit1()) break;
            len += br.bit1() ? -1 : 1;
          }
          lengths[s] = len;
        }
        tables.push(huffTable(lengths, alphaSize));
      }
      // Huffman and move-to-front decoding, with RUNA/RUNB runs, counting each byte
      const EOB = alphaSize - 1;
      const mtf = new Uint8Array(256);
      for (let i = 0; i < 256; i++) mtf[i] = i;
      const counts = new Int32Array(256);
      let n = 0, group = -1, left = 0, table = null;
      let run = 0, runWeight = 1;
      while (true) {
        if (left === 0) {
          group++;
          if (group >= nSel) throw new Error('a .bz2 block ran out of selectors');
          table = tables[selectors[group]]; left = 50;
        }
        left--;
        const sym = decodeSym(br, table);
        if (sym <= 1) { run += (sym + 1) * runWeight; runWeight *= 2; continue; }
        if (run) {
          const byte = seqToUnseq[mtf[0]];
          if (n + run > maxBlock) throw new Error('a .bz2 block is too long');
          counts[byte] += run;
          for (let k = 0; k < run; k++) tt[n++] = byte;
          run = 0; runWeight = 1;
        }
        if (sym === EOB) break;
        const idx = sym - 1;
        const v = mtf[idx];
        mtf.copyWithin(1, 0, idx); mtf[0] = v;
        const byte = seqToUnseq[v];
        if (n >= maxBlock) throw new Error('a .bz2 block is too long');
        counts[byte]++;
        tt[n++] = byte;
      }
      if (origPtr >= n) throw new Error('bad .bz2 origin pointer');
      // Inverse Burrows–Wheeler transform: the high 24 bits of tt[] link each position to the next
      const start = new Int32Array(256);
      for (let i = 0, s = 0; i < 256; i++) { start[i] = s; s += counts[i]; }
      for (let i = 0; i < n; i++) { const byte = tt[i] & 0xff; tt[start[byte]++] |= i << 8; }
      // Undo the first run-length step (4 equal bytes, then a count) while checking the CRC
      let crc = 0xffffffff;
      let pos = tt[origPtr] >>> 8, last = -1, same = 0;
      for (let k = 0; k < n; k++) {
        const e = tt[pos]; const byte = e & 0xff; pos = e >>> 8;
        if (same === 4) {
          for (let r = 0; r < byte; r++) { emit(last); crc = (crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ last) & 0xff]; }
          same = 0; last = -1; continue;
        }
        if (byte === last) same++; else { same = 1; last = byte; }
        emit(byte); crc = (crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff];
      }
      if (((~crc) >>> 0) !== blockCRC) throw new Error('a .bz2 block failed its CRC check (the file is damaged)');
    }
  }
  const result = new Uint8Array(total + outLen);
  let o = 0;
  for (const c of chunks) { result.set(c, o); o += c.length; }
  result.set(out.subarray(0, outLen), o);
  return result.buffer;
}
