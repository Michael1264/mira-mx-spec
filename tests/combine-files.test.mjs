// Combining frames a band of rows at a time (js/combine-files.js), against the frames combined whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { combineBands, openFitsSource, bandRows } from '../js/combine-files.js';
import { combineFrames, combineValues } from '../js/frames.js';
import { imageFile } from '../js/fits-save.js';
import { FITSHeader } from '../js/fits-parser.js';

const memSource = (bytes, name) => ({ name, read: async (a, b) => bytes.buffer.slice(bytes.byteOffset + Math.min(a, bytes.length), bytes.byteOffset + Math.min(b, bytes.length)) });

// imageFile writes only 8-bit masks and 32-bit floats, so a 16-bit frame (BZERO 1000) is written here.
function int16File(d, W, H, extra) {
  const c = (k, v) => (k.padEnd(8) + '= ' + String(v).padStart(20)).padEnd(80);
  const cards = [c('SIMPLE', 'T'), c('BITPIX', 16), c('NAXIS', 2), c('NAXIS1', W), c('NAXIS2', H), c('BZERO', 1000), c('BSCALE', 1),
    ...extra.map(([k, v]) => c(k, v)), 'END'.padEnd(80)].join('');
  const hlen = Math.ceil(cards.length / 2880) * 2880, out = new Uint8Array(hlen + Math.ceil((W * H * 2) / 2880) * 2880);
  out.set(new TextEncoder().encode(cards.padEnd(hlen)));
  const view = new DataView(out.buffer, hlen);
  for (let i = 0; i < W * H; i++) view.setInt16(i * 2, Math.round(d[i]) - 1000, false);
  return out;
}

function frames(n, W, H, bitpix = -32) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const d = new Float32Array(W * H).map((_, i) => 1000 + (i % W) + 3 * Math.sin(i * (k + 1)) + (k === 2 && i === 77 ? 5000 : 0));
    const bytes = bitpix === 16 ? int16File(d, W, H, [['EXPTIME', 10 * (k + 1), '']])
      : imageFile([], d, [W, H], { bitpix, keep: false, extra: [['EXPTIME', 10 * (k + 1), '']] });
    out.push({ d, bytes, name: `f${k}.fits` });
  }
  return out;
}

test('combining in bands gives what combining whole frames gives', async () => {
  const W = 37, H = 23, fs = frames(5, W, H);
  const src = await Promise.all(fs.map((f) => openFitsSource(memSource(f.bytes, f.name))));
  assert.equal(src[0].width, W); assert.equal(src[0].height, H);
  for (const method of ['median', 'mean', 'clipped-mean', 'winsorized']) {
    const whole = combineFrames(fs.map((f) => ({ data: f.d, width: W, height: H, header: new FITSHeader([]) })), { method, sigma: 3 });
    const banded = await combineBands(src, { method, sigma: 3, budget: W * 4 * 2 * 5 * 4 }); // 4 rows a band
    assert.ok(banded.bands > 1);
    let maxd = 0;
    for (let i = 0; i < W * H; i++) maxd = Math.max(maxd, Math.abs(whole.data[i] - banded.data[i]));
    assert.ok(maxd < 1e-3, `${method}: ${maxd}`);
  }
  // the cosmic ray in frame 3 is left out by the median
  const med = await combineBands(src, { method: 'median' });
  assert.ok(med.data[77] < 1100);
});

test('weights: a weighted mean, by exposure time', async () => {
  const v = Float32Array.from([1, 2, 3]), wt = Float32Array.from([1, 1, 2]);
  assert.equal(combineValues(v, 3, 'mean', { wt }).value, (1 + 2 + 6) / 4);
  const W = 8, H = 6, fs = frames(3, W, H, 16);
  const src = await Promise.all(fs.map((f) => openFitsSource(memSource(f.bytes, f.name))));
  const r = await combineBands(src, { method: 'mean', weight: 'exposure' });
  assert.deepEqual(r.weights.map((x) => +x.toFixed(3)), [0.5, 1, 1.5]);
  const i = 13, expect = (Math.round(fs[0].d[i]) * 10 + Math.round(fs[1].d[i]) * 20 + Math.round(fs[2].d[i]) * 30) / 60;
  assert.ok(Math.abs(r.data[i] - expect) < 1e-3);
  assert.ok(bandRows(100, 4000, 4000) >= 1);
});

// A float frame with a VARIANCE extension (primary + IMAGE extension)
function withVariance(d, vv, W, H, extra = []) {
  const prim = imageFile([], d, [W, H], { keep: false, extra: [['EXTEND', true, ''], ...extra] });
  const c = (k, v) => (k.padEnd(8) + '= ' + (typeof v === 'string' ? `'${v.padEnd(8)}'` : String(v)).padStart(20)).padEnd(80);
  const cards = [c('XTENSION', 'IMAGE'), c('BITPIX', -32), c('NAXIS', 2), c('NAXIS1', W), c('NAXIS2', H), c('PCOUNT', 0), c('GCOUNT', 1), c('EXTNAME', 'VARIANCE'), 'END'.padEnd(80)].join('');
  const hlen = Math.ceil(cards.length / 2880) * 2880, ext = new Uint8Array(hlen + Math.ceil((W * H * 4) / 2880) * 2880);
  ext.set(new TextEncoder().encode(cards.padEnd(hlen)));
  const view = new DataView(ext.buffer, hlen);
  for (let i = 0; i < W * H; i++) view.setFloat32(i * 4, vv[i], false);
  const out = new Uint8Array(prim.length + ext.length); out.set(prim); out.set(ext, prim.length);
  return out;
}

test('Sum, offsets, noise weights and the variance of the result', async () => {
  const { combinedCards, stackName, groupFrames } = await import('../js/combine-files.js');
  const W = 6, H = 4, N = W * H;
  const levels = [100, 110, 120], sig2 = [4, 9, 16];
  const fs = levels.map((L, k) => {
    const d = new Float32Array(N).map((_, i) => L + (i % 3)), vv = new Float32Array(N).fill(sig2[k]);
    return { d, bytes: withVariance(d, vv, W, H, [['EXPTIME', 10, ''], ['FILTER', 'R', '']]), name: `s${k}.fits` };
  });
  const src = await Promise.all(fs.map((f) => openFitsSource(memSource(f.bytes, f.name))));
  assert.ok(src.every((f) => f.variance), 'the VARIANCE extension is found');
  // Sum: the values and the variances add
  let r = await combineBands(src, { method: 'sum' });
  assert.ok(Math.abs(r.data[4] - (330 + 3 * (4 % 3))) < 1e-3);
  assert.ok(Math.abs(r.variance[4] - 29) < 1e-3);
  // Offset to one level: every frame moved to the mean median (110)
  r = await combineBands(src, { method: 'mean', normalize: 'offset' });
  assert.deepEqual(r.offsets.map((x) => +x.toFixed(3)), [10, 0, -10]);
  assert.ok(Math.abs(r.data[0] - 110) < 1e-3);
  assert.ok(Math.abs(r.variance[0] - 29 / 9) < 1e-4, 'the mean of three: Σσ²/9');
  // Weighted mean: Σw²σ²/(Σw)²
  r = await combineBands(src, { method: 'mean', weight: 'exposure' });
  assert.ok(Math.abs(r.variance[0] - 29 / 9) < 1e-4);
  const cards = combinedCards(src, r, { method: 'mean', normalize: 'none', weight: 'exposure' });
  const get = (k) => cards.extra.find((c) => c[0] === k)?.[1];
  assert.equal(get('NCOMBINE'), 3); assert.equal(get('STACKCMB'), 'mean'); assert.equal(get('TOTEXP'), 30); assert.equal(get('EXPTIME'), 10);
  assert.ok(cards.history.some((h) => /^Frame 2: s1\.fits \(weight 1\)$/.test(h)));
  assert.equal(stackName('m51_001.fits.gz', 5, 'esd'), 'm51_001-stack5-esd.fits');
  assert.equal(groupFrames(src).length, 1);
});
