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

import { precisionFor, pixelArray } from './pixels.js';
import { BLOCK_SIZE, CARD_SIZE, parseCard, FITSHeader } from './fits-parser.js';
import { combineValues, isRejecting, stripNoise, exposureOf, darkScale } from './frames.js';
import { uncertaintyKind } from './variance.js';

/** The memory the bands of every frame may take at once (bytes). */
export const BAND_BUDGET = 128 * 1024 * 1024;

/** How frames are combined in COMBINE FRAMES (Mira MX's Combine by). */
export const COMBINE_FRAME_METHODS = Object.freeze({
  mean: 'Mean', median: 'Median', sum: 'Sum', 'clipped-mean': 'Sigma-clipped mean', winsorized: 'Winsorized sigma clipping', esd: 'Generalized ESD (outliers)',
});

/** How the frames are brought to a common level before they are combined (Mira MX's Normalize, for spectra). */
export const NORMALIZE = Object.freeze({ none: 'None', offset: 'Offset', exposure: 'Exposure time', median: 'Median scale' });

/** How much each frame counts in the mean methods (Mira MX's Weight by). */
export const WEIGHTS = Object.freeze({ none: 'Equally', noise: 'Noise', exposure: 'Exposure time' });

/** The methods whose values are weighted (the medians and Sum count every frame the same). */
export const WEIGHTED = new Set(['mean', 'clipped-mean', 'winsorized', 'esd']);

/** Extension names that are not the image itself (masks, uncertainties, weights). */
const AUX = /^(BPM|MASK|DQ|ERR|ERROR|SIGMA|UNC|UNCERT|STDDEV|STD|VAR|VARIANCE|IVAR|INVVAR|WHT|WEIGHT|RMS|EXPMAP|FLAGS?)$/i;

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
  let offset = 0, image = null;
  for (let hdu = 0; hdu < 12; hdu++) {
    let h;
    try { h = await readHeader(source, offset); } catch (err) { if (image) break; throw err; }
    const { cards, dataOffset } = h;
    const header = new FITSHeader(cards);
    if (hdu === 0 && header.get('SIMPLE') !== true) throw new Error(`${source.name} is not a FITS file.`);
    if (header.get('ZIMAGE') === true) { if (image) break; throw new Error(`${source.name} is tile-compressed.`); }
    const naxis = Number(header.get('NAXIS', 0)), axes = [];
    for (let k = 1; k <= naxis; k++) axes.push(Number(header.get(`NAXIS${k}`, 0)));
    const bitpix = Number(header.get('BITPIX'));
    const bytes = axes.length ? axes.reduce((a, b) => a * b, 1) * Math.abs(bitpix) / 8 : 0;
    const isImage = hdu === 0 || String(header.get('XTENSION') ?? '').trim() === 'IMAGE';
    const extname = String(header.get('EXTNAME') ?? '').trim();
    if (isImage && naxis >= 2 && axes[0] > 1 && axes[1] > 1) {
      const blank = header.get('BLANK');
      const f = {
        kind: 'file', source, name: source.name, width: axes[0], height: axes[1], bitpix,
        bscale: Number(header.get('BSCALE') ?? 1), bzero: Number(header.get('BZERO') ?? 0), blank: typeof blank === 'number' ? blank : null,
        dataOffset, header,
      };
      if (!image && !AUX.test(extname)) image = f;
      else if (image && !image.variance && uncertaintyKind(extname) && f.width === image.width && f.height === image.height) { image.variance = { ...f, uncertainty: uncertaintyKind(extname) }; break; }
    }
    const pcount = Number(header.get('PCOUNT') ?? 0), gcount = Number(header.get('GCOUNT') ?? 1);
    offset = dataOffset + Math.ceil(((bytes + pcount) * gcount) / BLOCK_SIZE) * BLOCK_SIZE;
  }
  if (image) return image;
  throw new Error(`${source.name} has no 2-D image in it.`);
}

/** Rows y0 … y1 − 1 of a frame's variance (σ²), from its VARIANCE, σ or inverse-variance extension; null when it has none. */
export async function readVarianceRows(frame, y0, y1) {
  const v = frame.variance;
  if (!v) return null;
  const r = Float32Array.from(await readRows(v, y0, y1));
  if (v.uncertainty === 'sigma') for (let i = 0; i < r.length; i++) r[i] *= r[i];
  else if (v.uncertainty === 'ivar') for (let i = 0; i < r.length; i++) r[i] = r[i] > 0 ? 1 / r[i] : NaN;
  return r;
}

/** Rows y0 … y1 − 1 of a frame (NaN for BLANK): 64-bit values when 32 bits would lose any (pixels.js, from Mira MX), else 32-bit. */
export async function readRows(frame, y0, y1) {
  const W = frame.width, n = (y1 - y0) * W;
  if (frame.kind === 'array') return frame.data.subarray(y0 * W, y1 * W);
  const bpp = Math.abs(frame.bitpix) / 8, start = frame.dataOffset + y0 * W * bpp;
  const buf = await frame.source.read(start, start + n * bpp);
  const v = new DataView(buf), out = new (precisionFor(frame) === 64 ? Float64Array : Float32Array)(n);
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
 * Combine frames a band of rows at a time, as Mira MX's Combine and Combine
 * files… do: each frame is calibrated with the masters (when given), brought
 * to a common level (Normalize), and combined pixel by pixel with the method,
 * the rejection and the weights chosen. When every frame has a variance image
 * (a VARIANCE, σ or inverse-variance extension), the result has one too: the
 * variance of the combined value from the values kept, each frame's scaled by
 * its normalization squared (and by its weight).
 * @param {object[]} frames  from openFitsSource, or {kind: 'array', name, data, width, height, header, variance?: {kind: 'array', data}}
 * @param {object} o
 * @param {string} [o.method]   a key of COMBINE_FRAME_METHODS or COMBINE_METHODS
 * @param {number} [o.sigma]    the clipping limit
 * @param {'none'|'offset'|'exposure'|'median'} [o.normalize]  (o.scale, its old name, is read too)
 * @param {'none'|'noise'|'exposure'} [o.weight]  for the mean methods
 * @param {{bias?, dark?, flat?}|null} [o.masters]  calibrate each frame first
 * @param {boolean} [o.variance]  make the variance image when every frame has one (default true)
 * @param {number} [o.budget]
 * @param {(done: number) => void|Promise<void>} [o.onProgress]
 * @param {() => boolean} [o.canceled]
 * @returns {Promise<{data: Float32Array, variance: Float32Array|null, width: number, height: number, scales: number[], offsets: number[], weights: number[]|null, medians: number[], sigmas: number[], rejected: number, bands: number, steps: string[]|null, canceled?: boolean}>}
 */
export async function combineBands(frames, o = {}) {
  const { method = 'median', sigma = 3, weight = 'none', masters = null, budget = BAND_BUDGET } = o;
  const normalize = o.normalize ?? o.scale ?? 'none';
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
    const r0 = await readRows(frames[j], sy0, sy1), r = pixelArray(r0).from(r0);
    if (cal) calibrateRows(r, sy0, W, masters, dfs[j]);
    samples.push(robust(r));
  }
  let scales = new Array(n).fill(1), offsets = new Array(n).fill(0);
  if (n > 1 && normalize === 'median') {
    const meds = samples.map((x) => x.median);
    if (!meds.every((m) => m > 0)) throw new Error('A frame has no positive median, so the frames cannot be scaled by their medians.');
    const mean = meds.reduce((a, b) => a + b, 0) / n; scales = meds.map((m) => mean / m);
  } else if (n > 1 && normalize === 'exposure') {
    const t = frames.map((f) => exposureOf(f.header));
    if (!t.every((x) => x > 0)) throw new Error('A frame has no exposure time (EXPTIME) in its header, so the frames cannot be scaled by exposure.');
    const mean = t.reduce((a, b) => a + b, 0) / n; scales = t.map((x) => mean / x);
  } else if (n > 1 && normalize === 'offset') {
    const meds = samples.map((x) => x.median);
    if (!meds.every(Number.isFinite)) throw new Error('A frame has no values in its middle, so the frames cannot be offset to one level.');
    const mean = meds.reduce((a, b) => a + b, 0) / n; offsets = meds.map((m) => mean - m);
  }
  const useW = WEIGHTED.has(method) && weight !== 'none' && n > 1;
  let weights = null;
  if (useW && weight === 'exposure') {
    const t = frames.map((f) => exposureOf(f.header));
    if (!t.every((x) => x > 0)) throw new Error('A frame has no exposure time (EXPTIME) in its header, so the frames cannot be weighted by exposure.');
    weights = t;
  } else if (useW && weight === 'noise') {
    // 1/(a σ)², σ the frame's noise and a its scale: inverse-variance weights (Mira MX's Weight by Noise)
    const sd = samples.map((x, j) => x.sigma * scales[j]);
    if (!sd.every((x) => x > 0)) throw new Error('The noise of a frame could not be measured, so the frames cannot be weighted by it.');
    weights = sd.map((x) => 1 / (x * x));
  }
  if (weights) { const ws = weights.reduce((a, b) => a + b, 0); weights = weights.map((x) => (x * n) / ws); } // a mean of 1
  const withVar = o.variance !== false && frames.every((f) => f.variance);
  const rows = bandRows(n * (withVar ? 2 : 1), W, H, budget);
  // 64-bit when any frame's values are (a stack of BITPIX −64 or 32-bit integer frames keeps every digit)
  const out = new (frames.some((f) => (f.kind === 'array' ? f.data instanceof Float64Array : precisionFor(f) === 64)) ? Float64Array : Float32Array)(W * H), vout = withVar ? new Float32Array(W * H) : null;
  const v = new Float32Array(n), wt = new Float32Array(n), wv = new Float32Array(n), dev = new Float32Array(n), keepFlags = new Uint8Array(n), work = new Float64Array(n);
  let rejected = 0, bands = 0;
  for (let y0 = 0; y0 < H; y0 += rows) {
    if (o.canceled?.()) return { data: out, variance: vout, width: W, height: H, scales, offsets, weights, medians: samples.map((x) => x.median), sigmas: samples.map((x) => x.sigma), rejected, bands, steps: null, canceled: true };
    const y1 = Math.min(H, y0 + rows), len = (y1 - y0) * W;
    const strips = [], vstrips = [];
    for (let j = 0; j < n; j++) {
      const r0 = await readRows(frames[j], y0, y1), r = pixelArray(r0).from(r0);
      const vr = withVar ? await readVarianceRows(frames[j], y0, y1) : null;
      if (cal) {
        calibrateRows(r, y0, W, masters, dfs[j]);
        // Dividing by the flat divides the variance by its square (the masters' own noise is left out)
        const f = masters.flat?.data;
        if (vr && f) for (let i = 0; i < len; i++) { const g = f[y0 * W + i]; if (g > 0) vr[i] /= g * g; }
      }
      const a = scales[j], b = offsets[j];
      if (a !== 1 || b !== 0) for (let i = 0; i < len; i++) r[i] = r[i] * a + b;
      if (vr && a !== 1) for (let i = 0; i < len; i++) vr[i] *= a * a;
      strips.push(r); vstrips.push(vr);
    }
    const noise = isRejecting(method) ? stripNoise(strips) : 0;
    const opts = { sigma, noise, dev, keepFlags, work, wt: weights ? wt : null, w: withVar ? wv : null, frames: n };
    for (let i = 0; i < len; i++) {
      let k = 0;
      for (let j = 0; j < n; j++) {
        const x = strips[j][i];
        if (x === x && x !== Infinity && x !== -Infinity) { v[k] = x; if (weights) wt[k] = weights[j]; if (withVar) wv[k] = vstrips[j][i]; k++; }
      }
      const r = n === 1 ? { value: k ? v[0] : NaN, kept: k, variance: k && withVar ? wv[0] : NaN } : combineValues(v, k, method, opts);
      out[y0 * W + i] = r.value;
      if (vout) vout[y0 * W + i] = r.variance ?? NaN;
      rejected += k - r.kept;
    }
    bands++;
    if (o.onProgress) await o.onProgress(y1 / H);
  }
  const steps = cal ? [...(masters.bias ? ['bias'] : []), ...(masters.dark ? ['dark'] : []), ...(masters.flat ? ['flat'] : [])] : null;
  return { data: out, variance: vout, width: W, height: H, scales, offsets, weights, medians: samples.map((x) => x.median), sigmas: samples.map((x) => x.sigma), rejected, bands, steps };
}

/** Frames grouped by size and FILTER, for combining a folder (as Mira MX groups them). */
export function groupFrames(items) {
  const groups = new Map();
  for (const it of items) {
    const filter = String(it.header?.get?.('FILTER') ?? '').trim();
    const key = `${it.width}×${it.height} ${filter || '(no filter)'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  return [...groups.entries()].map(([key, list]) => ({ key, list }));
}

/** The name of a combined file, as Mira MX names it: the first file's name, the number of frames and the method. */
export function stackName(firstName, n, method) {
  const base = String(firstName).replace(/\.(fits?|fts)(\.(gz|fz|bz2))?$/i, '');
  return `${base}-stack${n}-${method}.fits`;
}

/**
 * The keywords and HISTORY of a combined frame, as Mira MX writes them: the
 * exposure (EXPTIME, the frames' mean, or their total for Sum; TOTEXP, the
 * total), NCOMBINE, how the frames were combined (STACKCMB), normalized
 * (STACKNRM) and weighted (STACKWGT), the clipping limit (STACKSIG) or the
 * ESD test's settings, and a HISTORY line for each frame with its
 * normalization and weight.
 * @param {object[]} frames  the frames combined ({name, header})
 * @param {object} res       combineBands' result
 * @param {{method: string, sigma?: number, normalize?: string, weight?: string}} o
 * @returns {{extra: [string, any, string][], history: string[]}}
 */
export function combinedCards(frames, res, o) {
  const n = frames.length, method = o.method, norm = o.normalize ?? 'none';
  const exps = frames.map((f) => exposureOf(f.header));
  const extra = [];
  if (exps.every((t) => t > 0)) {
    const total = exps.reduce((a, b) => a + b, 0);
    extra.push(['EXPTIME', method === 'sum' ? total : +(total / n).toPrecision(10), method === 'sum' ? '[s] total of the frames combined' : '[s] mean of the frames combined']);
    extra.push(['TOTEXP', +total.toPrecision(10), '[s] total exposure of the frames combined']);
  }
  extra.push(['NCOMBINE', n, 'number of frames combined']);
  extra.push(['STACKCMB', method, 'how the frames were combined']);
  extra.push(['STACKNRM', norm, 'normalization before combining']);
  extra.push(['STACKWGT', res.weights ? o.weight : 'none', res.weights ? (o.weight === 'noise' ? 'weights 1/(scale * noise)**2' : 'weights in proportion to exposure') : 'frames weighted equally']);
  if (method === 'clipped-mean' || method === 'clipped-median' || method === 'winsorized') extra.push(['STACKSIG', o.sigma ?? 3, '[sigma] clipping limit']);
  if (method === 'esd') { extra.push(['STACKESDA', 0.05, 'generalized ESD: significance']); extra.push(['STACKESDM', 0.3, 'generalized ESD: most values rejected (fraction)']); }
  const history = [`${n} frames combined by Mira MX Spec, a band of rows at a time: ${(COMBINE_FRAME_METHODS[method] ?? method).toLowerCase()}`];
  if (norm !== 'none') history.push(`Normalized: ${{ offset: 'offset to one level', exposure: 'scaled by exposure time', median: 'scaled by median' }[norm] ?? norm}`);
  if (res.weights) history.push(`Weighted by ${WEIGHTS[o.weight]?.toLowerCase() ?? o.weight}`);
  for (const [k, f] of frames.slice(0, 200).entries()) {
    const parts = [];
    if (res.scales[k] !== 1 || res.offsets[k] !== 0) parts.push(`x ${+res.scales[k].toPrecision(5)} + ${+res.offsets[k].toPrecision(6)}`);
    if (res.weights) parts.push(`weight ${+res.weights[k].toPrecision(3)}`);
    const head = `Frame ${k + 1}: `, tail = parts.length ? ` (${parts.join(', ')})` : '';
    history.push(`${head}${String(f.name).slice(0, Math.max(12, 72 - head.length - tail.length))}${tail}`.slice(0, 72));
  }
  if (res.variance) history.push('VARIANCE extension: the variance of each combined value');
  return { extra, history };
}
