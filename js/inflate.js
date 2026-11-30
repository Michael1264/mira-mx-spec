/**
 * Small synchronous DEFLATE decoder (RFC 1951) with zlib (RFC 1950) and
 * gzip (RFC 1952) wrappers. Based on the design of Joergen Ibsen's "tinf".
 *
 * The browser's DecompressionStream is asynchronous and costly per call, while a
 * tile-compressed FITS image can hold thousands of tiny gzip streams (fpack's
 * default is one tile per image row), so tiles are decoded with this instead.
 */

class Tree {
  constructor() {
    this.table = new Uint16Array(16); // number of codes of each length
    this.trans = new Uint16Array(288); // code → symbol
  }
}

const lengthBits = new Uint8Array(30);
const lengthBase = new Uint16Array(30);
const distBits = new Uint8Array(30);
const distBase = new Uint16Array(30);
const clcIndex = new Uint8Array([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);

function buildBitsBase(bits, base, delta, first) {
  for (let i = 0; i < delta; i++) bits[i] = 0;
  for (let i = 0; i < 30 - delta; i++) bits[i + delta] = (i / delta) | 0;
  for (let sum = first, i = 0; i < 30; i++) {
    base[i] = sum;
    sum += 1 << bits[i];
  }
}
buildBitsBase(lengthBits, lengthBase, 4, 3);
buildBitsBase(distBits, distBase, 2, 1);
lengthBits[28] = 0; // length 258 is a special case
lengthBase[28] = 258;

const fixedLit = new Tree();
const fixedDist = new Tree();
(() => {
  fixedLit.table[7] = 24;
  fixedLit.table[8] = 152;
  fixedLit.table[9] = 112;
  let i = 0;
  for (; i < 24; i++) fixedLit.trans[i] = 256 + i;
  for (let s = 0; s < 144; s++) fixedLit.trans[i++] = s;
  for (let s = 280; s < 288; s++) fixedLit.trans[i++] = s;
  for (let s = 144; s < 256; s++) fixedLit.trans[i++] = s;
  fixedDist.table[5] = 32;
  for (let s = 0; s < 32; s++) fixedDist.trans[s] = s;
})();

const offs = new Uint16Array(16);
function buildTree(t, lengths, off, num) {
  t.table.fill(0);
  for (let i = 0; i < num; i++) t.table[lengths[off + i]]++;
  t.table[0] = 0;
  for (let sum = 0, i = 0; i < 16; i++) {
    offs[i] = sum;
    sum += t.table[i];
  }
  for (let i = 0; i < num; i++) {
    if (lengths[off + i]) t.trans[offs[lengths[off + i]]++] = i;
  }
}

class Decoder {
  constructor(source, start, sizeHint) {
    this.src = source;
    this.i = start;
    this.tag = 0;
    this.bitcount = 0;
    this.out = new Uint8Array(Math.max(1024, sizeHint | 0));
    this.len = 0;
  }

  ensure(extra) {
    if (this.len + extra <= this.out.length) return;
    let cap = this.out.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const n = new Uint8Array(cap);
    n.set(this.out.subarray(0, this.len));
    this.out = n;
  }

  getBit() {
    if (!this.bitcount--) {
      this.tag = this.src[this.i++] | 0;
      this.bitcount = 7;
    }
    const bit = this.tag & 1;
    this.tag >>>= 1;
    return bit;
  }

  refill() {
    while (this.bitcount < 24) {
      this.tag |= (this.src[this.i++] | 0) << this.bitcount;
      this.bitcount += 8;
    }
  }

  bits(num, base) {
    if (!num) return base;
    this.refill();
    const val = this.tag & (0xffff >>> (16 - num));
    this.tag >>>= num;
    this.bitcount -= num;
    return val + base;
  }

  symbol(t) {
    this.refill();
    let sum = 0, cur = 0, len = 0, tag = this.tag;
    do {
      cur = 2 * cur + (tag & 1);
      tag >>>= 1;
      len++;
      sum += t.table[len];
      cur -= t.table[len];
    } while (cur >= 0 && len < 16);
    this.tag = tag;
    this.bitcount -= len;
    return t.trans[sum + cur];
  }
}

const codeTree = new Tree();
const codeLengths = new Uint8Array(288 + 32);
const dynLit = new Tree();
const dynDist = new Tree();

function decodeTrees(d) {
  const hlit = d.bits(5, 257);
  const hdist = d.bits(5, 1);
  const hclen = d.bits(4, 4);
  codeLengths.fill(0);
  for (let i = 0; i < hclen; i++) codeLengths[clcIndex[i]] = d.bits(3, 0);
  buildTree(codeTree, codeLengths, 0, 19);

  for (let num = 0; num < hlit + hdist;) {
    const sym = d.symbol(codeTree);
    if (sym === 16) {
      const prev = codeLengths[num - 1];
      for (let n = d.bits(2, 3); n; n--) codeLengths[num++] = prev;
    } else if (sym === 17) {
      for (let n = d.bits(3, 3); n; n--) codeLengths[num++] = 0;
    } else if (sym === 18) {
      for (let n = d.bits(7, 11); n; n--) codeLengths[num++] = 0;
    } else {
      codeLengths[num++] = sym;
    }
  }
  buildTree(dynLit, codeLengths, 0, hlit);
  buildTree(dynDist, codeLengths, hlit, hdist);
}

function inflateBlock(d, lt, dt) {
  for (;;) {
    let sym = d.symbol(lt);
    if (sym === 256) return;
    if (sym < 256) {
      d.ensure(1);
      d.out[d.len++] = sym;
    } else {
      sym -= 257;
      if (sym > 28) throw new Error('Corrupt deflate stream (bad length code).');
      const length = d.bits(lengthBits[sym], lengthBase[sym]);
      const dsym = d.symbol(dt);
      const from = d.len - d.bits(distBits[dsym], distBase[dsym]);
      if (from < 0) throw new Error('Corrupt deflate stream (bad distance).');
      d.ensure(length);
      const out = d.out;
      for (let k = 0; k < length; k++) out[d.len++] = out[from + k];
    }
  }
}

function inflateStored(d) {
  // Give back whole bytes held in the bit buffer; the rest is padding.
  while (d.bitcount >= 8) {
    d.i--;
    d.bitcount -= 8;
  }
  d.bitcount = 0;
  d.tag = 0;
  const s = d.src;
  const length = s[d.i] | (s[d.i + 1] << 8);
  const inv = s[d.i + 2] | (s[d.i + 3] << 8);
  if (length !== (~inv & 0xffff)) throw new Error('Corrupt deflate stream (stored block length).');
  d.i += 4;
  d.ensure(length);
  d.out.set(s.subarray(d.i, d.i + length), d.len);
  d.len += length;
  d.i += length;
}

/**
 * Inflate a raw DEFLATE stream.
 * @param {Uint8Array} src
 * @param {number} [start=0]
 * @param {number} [sizeHint]  Expected output size (avoids re-allocation)
 * @returns {Uint8Array}
 */
export function inflateRaw(src, start = 0, sizeHint = src.length * 4) {
  const d = new Decoder(src, start, sizeHint);
  let final;
  do {
    final = d.getBit();
    const type = d.bits(2, 0);
    if (type === 0) inflateStored(d);
    else if (type === 1) inflateBlock(d, fixedLit, fixedDist);
    else if (type === 2) { decodeTrees(d); inflateBlock(d, dynLit, dynDist); }
    else throw new Error('Corrupt deflate stream (bad block type).');
    if (d.i > src.length + 4) throw new Error('Deflate stream is truncated.');
  } while (!final);
  return d.out.subarray(0, d.len);
}

/**
 * Inflate gzip, zlib or raw DEFLATE data, detecting the wrapper from the first bytes.
 * @param {Uint8Array} src
 * @param {number} [sizeHint]
 */
export function inflate(src, sizeHint) {
  if (src[0] === 0x1f && src[1] === 0x8b) {
    if (src[2] !== 8) throw new Error('Unsupported gzip compression method.');
    const flags = src[3];
    let p = 10;
    if (flags & 4) p += 2 + (src[p] | (src[p + 1] << 8)); // FEXTRA
    if (flags & 8) { while (src[p++]); } // FNAME
    if (flags & 16) { while (src[p++]); } // FCOMMENT
    if (flags & 2) p += 2; // FHCRC
    return inflateRaw(src, p, sizeHint);
  }
  if ((src[0] & 0x0f) === 8 && ((src[0] << 8) | src[1]) % 31 === 0) {
    if (src[1] & 0x20) throw new Error('zlib preset dictionaries are not supported.');
    return inflateRaw(src, 2, sizeHint);
  }
  return inflateRaw(src, 0, sizeHint);
}
