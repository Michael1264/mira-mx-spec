/**
 * Combining frames on disk, a band of rows at a time (after Mira MX's
 * combine-files.js), so that the number and size of the frames are not limited
 * by memory: each file's header is read, then for each band only those rows of
 * every file are read, calibrated with the masters, scaled, and combined with
 * the method, rejection and weights chosen, and the band is kept before the
 * next is read. Uncompressed FITS files are read in pieces; other frames (a
 * compressed file, or one already in memory) are given whole, as arrays.
 *
 * No DOM: the reading of files is passed in, as sources
 * {name, read(start, end) → Promise<ArrayBuffer>} (end exclusive; a read past
 * the end of the file returns what there is).
 */

import { BLOCK_SIZE, CARD_SIZE, parseCard, FITSHeader } from './fits-parser.js';
import { combineValues, isRejecting, stripNoise, exposureOf, darkScale } from './frames.js';

/** The memory the bands of every frame may take at once (bytes). */
export const BAND_BUDGET = 128 * 1024 * 1024;

/** How the frames are weighted in the mean methods. */
export const WEIGHTS = Object.freeze({ none: 'None', exposure: 'Exposure time', noise: 'Inverse noise variance' });

/** Rows per band so that n frames' bands of width W, as 32-bit values, fit in the budget (at least 1). */
export function bandRows(n, width, height, budget = BAND_BUDGET) {
  return Math.max(1, Math.min(height, Math.floor(budget / (Math.max(1, n) * Math.max(1, width) * 4 * 2))));
}

/** The header that starts at `offset`: its cards and where its data begin. */
async function readHeader(source, offset) {
  const cards = [];
  let at = offset;
  for (let chunk = 0; chunk < 100; chunk++) {
    const buf = new Uint8Array(await source.read(at, at + 10 * BLOCK_SIZE));
    if (buf.length < CARD_SIZE) throw new Error(`${source.name}: the header ends before its END card.`);
    for (let i = 0; i + CARD_SIZE <= buf.length; i += CARD_SIZE) {
      const line = String.fromCharCode(...buf.subarray(i, i + CARD_SIZE));
      const c = parseCard(line);
      if (c.keyword === 'END') {
        const len = at - offset + i + CARD_SIZE;
        return { cards, dataOffset: offset + Math.ceil(len / BLOCK_SIZE) * BLOCK_SIZE };
      }
      cards.push(c);
    }
    at += buf.length - (buf.length % CARD_SIZE);
  }
  throw new Error(`${source.name}: no END card in the header.`);
}

/**
 * Open an uncompressed FITS file for reading in bands: the first HDU with a 2-D image
 * (the primary, or an extension after an empty primary). Throws when it isn't one.
 * @returns {Promise<{kind: 'file', source, name: string, width: number, height: number, bitpix: number, bscale: number, bzero: number, blank: number|null, dataOffset: number, header: FITSHeader}>}
 */
export async function openFitsSource(source) {
  let offset = 0;
  for (let hdu = 0; hdu < 8; hdu++) {
    const { cards, dataOffset } = await readHeader(source, offset);
    const header = new FITSHeader(cards);
    if (hdu === 0 && header.get('SIMPLE') !== true) throw new Error(`${source.name} is not a FITS file.`);
    if (header.get('ZIMAGE') === true) throw new Error(`${source.name} is tile-compressed.`);
    const naxis = Number(header.get('NAXIS', 0)), axes = [];
    for (let k = 1; k <= naxis; k++) axes.push(Number(header.get(`NAXIS${k}`, 0)));
    const bitpix = Number(header.get('BITPIX'));
    const bytes = axes.length ? axes.reduce((a, b) => a * b, 1) * Math.abs(bitpix) / 8 : 0;
    const isImage = hdu === 0 || String(header.get('XTENSION') ?? '').trim() === 'IMAGE';
    if (isImage && naxis >= 2 && axes[0] > 1 && axes[1] > 1) {
      const blank = header.get('BLANK');
      return {
        kind: 'file', source, name: source.name, width: axes[0], height: axes[1], bitpix,
        bscale: Number(header.get('BSCALE') ?? 1), bzero: Number(header.get('BZERO') ?? 0), blank: typeof blank === 'number' ? blank : null,
        dataOffset, header,
      };
    }
    const pcount = Number(header.get('PCOUNT') ?? 0), gcount = Number(header.get('GCOUNT') ?? 1);
    offset = dataOffset + Math.ceil(((bytes + pcount) * gcount) / BLOCK_SIZE) * BLOCK_SIZE;
  }
  throw new Error(`${source.name} has no 2-D image in it.`);
}

/** Rows y0 … y1 − 1 of a frame, as 32-bit values (NaN for BLANK). */
export async function readRows(frame, y0, y1) {
  const W = frame.width, n = (y1 - y0) * W;
  if (frame.kind === 'array') return frame.data.subarray(y0 * W, y1 * W);
  const bpp = Math.abs(frame.bitpix) / 8, start = frame.dataOffset + y0 * W * bpp;
  const buf = await frame.source.read(start, start + n * bpp);
  const v = new DataView(buf), out = new Float32Array(n);
  const { bitpix, bscale, bzero, blank } = frame, have = Math.floor(buf.byteLength / bpp);
  for (let i = 0; i < n; i++) {
    if (i >= have) { out[i] = NaN; continue; }
    const at = i * bpp;
    let r;
    switch (bitpix) {
      case 8: r = v.getUint8(at); break;
      case 16: r = v.getInt16(at, false); break;
      case 32: r = v.getInt32(at, false); break;
      case 64: r = Number(v.getBigInt64(at, false)); break;
      case -32: r = v.getFloat32(at, false); break;
      default: r = v.getFloat64(at, false);
    }
    out[i] = bitpix > 0 && blank !== null && r === blank ? NaN : r * bscale + bzero;
  }
  return out;
}

/** The median and robust σ (1.4826 × MAD) of up to about 20,000 values. */
function robust(values) {
  const step = Math.max(1, Math.floor(values.length / 20000)), v = [];
  for (let i = 0; i < values.length; i += step) if (Number.isFinite(values[i])) v.push(values[i]);
  if (!v.length) return { median: NaN, sigma: NaN };
  v.sort((a, b) => a - b);
  const m = v[v.length >> 1], dev = v.map((x) => Math.abs(x - m)).sort((a, b) => a - b);
  return { median: m, sigma: 1.4826 * dev[dev.length >> 1] };
}

/** Calibrate rows y0 … y1 − 1 of a frame in place with the masters (as calibrateFrame does for a whole frame). */
function calibrateRows(rows, y0, W, masters, df) {
  const { bias, dark, flat } = masters, off = y0 * W;
  const b = bias?.data, d = dark?.data, f = flat?.data;
  for (let i = 0; i < rows.length; i++) {
    let x = rows[i];
    if (b) x -= b[off + i];
    if (d) x -= df * d[off + i];
    if (f) { const g = f[off + i]; if (g > 0) x /= g; }
    rows[i] = x;
  }
}

/**
 * Combine frames a band of rows at a time.
 * @param {object[]} frames  from openFitsSource, or {kind: 'array', name, data, width, height, header}
 * @param {object} o
 * @param {string} [o.method]   a key of COMBINE_METHODS
 * @param {number} [o.sigma]    the clipping limit
 * @param {'none'|'exposure'|'median'} [o.scale]
 * @param {'none'|'exposure'|'noise'} [o.weight]  for the mean methods (the medians are not weighted)
 * @param {{bias?, dark?, flat?}|null} [o.masters]  calibrate each frame first
 * @param {number} [o.budget]
 * @param {(done: number) => void} [o.onProgress]
 * @returns {Promise<{data: Float32Array, width: number, height: number, scales: number[], weights: number[], rejected: number, bands: number, steps: string[]|null}>}
 */
export async function combineBands(frames, o = {}) {
  const { method = 'median', sigma = 3, scale = 'none', weight = 'none', masters = null, budget = BAND_BUDGET } = o;
  const n = frames.length;
  if (!n) throw new Error('No frames to combine.');
  const { width: W, height: H } = frames[0];
  const odd = frames.filter((f) => f.width !== W || f.height !== H);
  if (odd.length) throw new Error(`The frames aren't all ${W} × ${H} (${odd.map((f) => `${f.name}: ${f.width} × ${f.height}`).slice(0, 3).join(', ')}).`);
  if (masters) for (const [k, mm] of Object.entries(masters)) if (mm?.data && (mm.width !== W || mm.height !== H)) throw new Error(`The master ${k} is ${mm.width} × ${mm.height} but the frames are ${W} × ${H}.`);
  const cal = masters && (masters.bias || masters.dark || masters.flat);
  const dfs = frames.map((f) => (cal && masters.dark ? darkScale(masters.dark, exposureOf(f.header)) : 1));
  // A sample of each frame (a band through its middle), calibrated: for the medians and the noise
  const sy0 = Math.max(0, Math.floor(H / 2) - 32), sy1 = Math.min(H, sy0 + 64);
  const samples = [];
  for (let j = 0; j < n; j++) {
    const r = Float32Array.from(await readRows(frames[j], sy0, sy1));
    if (cal) calibrateRows(r, sy0, W, masters, dfs[j]);
    samples.push(robust(r));
  }
  let scales = new Array(n).fill(1);
  if (n > 1 && scale === 'median') {
    const meds = samples.map((s) => s.median);
    if (!meds.every((m) => m > 0)) throw new Error('A frame has no positive median, so the frames cannot be scaled by their medians.');
    const mean = meds.reduce((a, b) => a + b, 0) / n; scales = meds.map((m) => mean / m);
  } else if (n > 1 && scale === 'exposure') {
    const t = frames.map((f) => exposureOf(f.header));
    if (!t.every((x) => x > 0)) throw new Error('A frame has no exposure time (EXPTIME) in its header, so the frames cannot be scaled by exposure.');
    const mean = t.reduce((a, b) => a + b, 0) / n; scales = t.map((x) => mean / x);
  }
  let weights = new Array(n).fill(1);
  if (n > 1 && weight === 'exposure') {
    const t = frames.map((f) => exposureOf(f.header));
    if (!t.every((x) => x > 0)) throw new Error('A frame has no exposure time (EXPTIME) in its header, so the frames cannot be weighted by exposure.');
    weights = t;
  } else if (n > 1 && weight === 'noise') {
    const s = samples.map((x, j) => x.sigma * scales[j]);
    if (!s.every((x) => x > 0)) throw new Error('The noise of a frame could not be measured, so the frames cannot be weighted by it.');
    weights = s.map((x) => 1 / (x * x));
  }
  const wsum = weights.reduce((a, b) => a + b, 0);
  weights = weights.map((w) => (w * n) / wsum); // normalized to a mean of 1
  const useW = weight !== 'none' && n > 1;
  const rows = bandRows(n, W, H, budget);
  const out = new Float32Array(W * H);
  const v = new Float32Array(n), wt = new Float32Array(n), dev = new Float32Array(n), keepFlags = new Uint8Array(n), work = new Float64Array(n);
  let rejected = 0, bands = 0;
  for (let y0 = 0; y0 < H; y0 += rows) {
    const y1 = Math.min(H, y0 + rows), len = (y1 - y0) * W;
    const strips = [];
    for (let j = 0; j < n; j++) {
      const r = Float32Array.from(await readRows(frames[j], y0, y1));
      if (cal) calibrateRows(r, y0, W, masters, dfs[j]);
      if (scales[j] !== 1) for (let i = 0; i < len; i++) r[i] *= scales[j];
      strips.push(r);
    }
    const noise = isRejecting(method) ? stripNoise(strips) : 0;
    const opts = { sigma, noise, dev, keepFlags, work, wt: useW ? wt : null };
    for (let i = 0; i < len; i++) {
      let k = 0;
      for (let j = 0; j < n; j++) { const x = strips[j][i]; if (x === x && x !== Infinity && x !== -Infinity) { v[k] = x; wt[k] = weights[j]; k++; } }
      const r = n === 1 ? { value: k ? v[0] : NaN, kept: k } : combineValues(v, k, method, opts);
      out[y0 * W + i] = r.value;
      rejected += k - r.kept;
    }
    bands++;
    if (o.onProgress) await o.onProgress(y1 / H);
  }
  const steps = cal ? [...(masters.bias ? ['bias'] : []), ...(masters.dark ? ['dark'] : []), ...(masters.flat ? ['flat'] : [])] : null;
  return { data: out, width: W, height: H, scales, weights, rejected, bands, steps };
}
