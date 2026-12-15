// 64-bit pixels (from Mira MX, December 2026): 32- and 64-bit integer and 64-bit float frames held, combined,
// calibrated, and saved with every digit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFITS, readImagePlane, planePrecision } from '../js/fits-parser.js';
import { writeFITS } from '../js/fits-writer.js';
import { precisionFor, referenceLevel, relativeFloat32 } from '../js/pixels.js';

const bufOf = (ab) => (ab instanceof ArrayBuffer ? ab : ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength));

test('pixels: precisionFor keeps 32 bits only where every stored value survives', () => {
  assert.equal(precisionFor({ bitpix: 16 }), 32);
  assert.equal(precisionFor({ bitpix: 16, bzero: 32768 }), 32);
  assert.equal(precisionFor({ bitpix: -32 }), 32);
  for (const bitpix of [32, 64, -64]) assert.equal(precisionFor({ bitpix }), 64);
  assert.equal(precisionFor({ bitpix: 16, bzero: 1e8 }), 64);
});

test('pixels: BITPIX −64, 32 and 64 frames are read as 64-bit values, exactly', () => {
  const vals = [1e8 + 1, 1e8 + 2, 2 ** 31 - 1, -(2 ** 31)];
  for (const bitpix of [-64, 32, 64]) {
    const buf = bufOf(writeFITS({ data: vals, axes: [2, 2], bitpix }));
    const h = parseFITS(buf).hdus[0];
    assert.equal(planePrecision(h), 64);
    const d = readImagePlane(buf, h).data;
    assert.ok(d instanceof Float64Array, `BITPIX ${bitpix}`);
    assert.deepEqual([...d], vals);
  }
  const buf = bufOf(writeFITS({ data: [1, 2, 3, 4], axes: [2, 2], bitpix: 16 }));
  assert.ok(readImagePlane(buf, parseFITS(buf).hdus[0]).data instanceof Float32Array, '16-bit stays 32-bit');
});

test('pixels: the graphics card’s 32-bit differences keep steps of 1 on 1e8', () => {
  const a = Float64Array.from({ length: 9 }, (_, i) => 1e8 + i);
  const off = referenceLevel(a), r = relativeFloat32(a, off);
  for (let i = 0; i < 9; i++) assert.equal(r[i] + off, 1e8 + i);
});

test('pixels: combining 64-bit frames gives 64-bit values, exactly; 32-bit frames stay 32-bit', async () => {
  const { combineFrames, arraySource } = await import('../js/image-combine.js');
  const W = 6, H = 4;
  const frames = [0, 1, 2, 3, 100].map((k) => ({ source: arraySource(Float64Array.from({ length: W * H }, (_, i) => 1e8 + i + k), W, H) }));
  for (const method of ['mean', 'median']) {
    const r = await combineFrames(frames, { method });
    assert.ok(r.data instanceof Float64Array, method);
    const want = method === 'mean' ? 1e8 + 21.2 : 1e8 + 2;
    for (let i = 0; i < W * H; i++) assert.ok(Math.abs(r.data[i] - (want + i)) < 1e-6, `${method} pixel ${i}: ${r.data[i]}`);
  }
  const r32 = await combineFrames(frames.map((f, k) => ({ source: arraySource(Float32Array.from({ length: W * H }, (_, i) => i + k), W, H) })), { method: 'mean' });
  assert.ok(r32.data instanceof Float32Array);
});

test('pixels: frame calibration of 64-bit frames writes BITPIX −64 masters and calibrated frames, every digit kept', async () => {
  const { scanFrames, assignRoles, planCalibration, runCalibration } = await import('../js/calibration.js');
  const { openImageFile } = await import('../js/image-combine.js');
  const W = 24, H = 16;
  const files = new Map();
  const bias = (x, y) => 1e8 + ((x + y) % 3);
  for (let i = 0; i < 3; i++) {
    const data = Float64Array.from({ length: W * H }, (_, j) => bias(j % W, (j / W) | 0));
    files.set(`Cal/bias${i}.fits`, new Uint8Array(writeFITS({ data, axes: [W, H], bitpix: -64, cards: [['IMAGETYP', 'Bias Frame'], ['EXPTIME', 0]] })));
  }
  const light = Float64Array.from({ length: W * H }, (_, j) => bias(j % W, (j / W) | 0) + 7 + (j % 2));
  files.set('T/light.fits', new Uint8Array(writeFITS({ data: light, axes: [W, H], bitpix: -64, cards: [['IMAGETYP', 'Light Frame'], ['EXPTIME', 10]] })));
  const io = {
    open: async (f) => { const blob = new Blob([files.get(f.path)]); const { hdus } = await openImageFile(blob); return { blob, hdu: hdus[0] }; },
    create: async (p) => { const chunks = []; return { write: async (b) => { chunks.push(b.slice()); }, close: async () => { files.set(p, new Uint8Array(await new Blob(chunks).arrayBuffer())); } }; },
  };
  const frames = (await scanFrames([...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) })))).frames;
  const res = await runCalibration(planCalibration(assignRoles(frames, {}), {}), io, { method: 'median', variance: false });
  assert.equal(res.failed.length, 0, String(res.failed));
  const read = (key) => { const buf = bufOf(files.get([...files.keys()].find((p) => p.includes(key)))); const h = parseFITS(buf).hdus[0]; return { h, d: readImagePlane(buf, h).data }; };
  const m = read('Masters');
  assert.equal(m.h.bitpix, -64);
  for (let j = 0; j < W * H; j++) assert.equal(m.d[j], bias(j % W, (j / W) | 0));
  const c = read('Calibrated');
  assert.equal(c.h.bitpix, -64);
  for (let j = 0; j < W * H; j++) assert.equal(c.d[j], 7 + (j % 2), `pixel ${j}`);
});

test('pixels: batch frames keep 64-bit values and save as BITPIX −64', async () => {
  const { makeFrame, itemBytes } = await import('../js/batch.js');
  const it = makeFrame({ name: 'a.fits', data: Float64Array.from({ length: 4 }, (_, i) => 1e8 + i), width: 2, height: 2 });
  assert.ok(it.data instanceof Float64Array);
  const buf = bufOf(itemBytes(it));
  const h = parseFITS(buf).hdus[0];
  assert.equal(h.bitpix, -64);
  assert.deepEqual([...readImagePlane(buf, h).data], [1e8, 1e8 + 1, 1e8 + 2, 1e8 + 3]);
});
