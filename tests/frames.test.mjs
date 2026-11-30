// Reducing 2-D frames: combining with rejection, master bias, dark and flat
// frames, calibrating a frame with them, and frame arithmetic (from Mira MX).
import test from 'node:test';
import assert from 'node:assert/strict';

import { FITSHeader, parseFITS, readImagePlane } from '../js/fits-parser.js';
import { combineFrames, buildMasters, calibrateFrame, normalizeFlat, exposureOf, darkScale, COMBINE_METHODS } from '../js/frames.js';
import { compileImageExpression } from '../js/image-math.js';
import { imageFile } from '../js/fits-save.js';

function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()); }
const W = 120, H = 40;
const header = (cards) => new FITSHeader(cards.map(([keyword, value]) => ({ keyword, value, comment: '' })));
function frame(fn, cards = [], seed = 1, noise = 0) {
  const r = rng(seed), data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = fn(x, y) + noise * gauss(r);
  return { data, width: W, height: H, header: header(cards), name: `f${seed}` };
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

test('combining: each method gives the level, and the rejecting ones leave out a cosmic ray', () => {
  const frames = [1, 2, 3, 4, 5, 6, 7].map((s) => frame(() => 100, [], s, 2));
  frames[3].data[500] = 5000;
  for (const method of Object.keys(COMBINE_METHODS)) {
    const r = combineFrames(frames, { method });
    assert.ok(Math.abs(mean(Array.from(r.data)) - 100) < 0.5, method);
    if (method !== 'mean') assert.ok(Math.abs(r.data[500] - 100) < 10, `${method}: ${r.data[500]}`);
  }
  assert.ok(combineFrames(frames, { method: 'mean' }).data[500] > 700);
  assert.ok(combineFrames(frames, { method: 'clipped-mean' }).rejected >= 1);
  assert.throws(() => combineFrames([frames[0], { ...frames[1], width: 10 }]), /same size/);
});

test('combining: scaled by exposure time or by median', () => {
  const a = frame(() => 100, [['EXPTIME', 10]], 1), b = frame(() => 300, [['EXPTIME', 30]], 2);
  const r = combineFrames([a, b], { method: 'mean', scale: 'exposure' });
  assert.ok(Math.abs(r.data[0] - 200) < 1e-3); // both at the mean exposure, 20 s
  const m = combineFrames([a, b], { method: 'mean', scale: 'median' });
  assert.ok(Math.abs(m.data[0] - 200) < 1e-3);
  assert.throws(() => combineFrames([a, frame(() => 1)], { scale: 'exposure' }), /exposure/);
  assert.equal(exposureOf(header([['EXPOSURE', 5]])), 5);
  assert.equal(exposureOf(header([])), null);
});

test('masters and calibration take off the bias and the scaled dark and divide by the flat', () => {
  // The detector: bias 500 with a slope, dark 2 ADU/s, pixel response ±5% in a pattern
  const biasLvl = (x, y) => 500 + 0.2 * x;
  const resp = (x, y) => 1 + 0.05 * Math.sin(x * 1.7 + y * 0.9);
  const lamp = (x) => 1000 + 20 * x; // the flat lamp's own spectrum along the dispersion
  const slit = (y) => (y >= 5 && y < 35 ? 1 : 0.01); // the slit lights rows 5–34
  const bias = [1, 2, 3, 4, 5].map((s) => frame(biasLvl, [['IMAGETYP', 'Bias']], s, 3));
  const dark = [6, 7, 8].map((s) => frame((x, y) => biasLvl(x, y) + 2 * 100, [['EXPTIME', 100]], s, 3));
  const flat = [9, 10, 11].map((s, k) => frame((x, y) => biasLvl(x, y) + 2 * 5 + (k + 1) * lamp(x) * slit(y) * resp(x, y), [['EXPTIME', 5]], s, 1));
  const m = buildMasters({ bias, dark, flat }, { method: 'median', dispAxis: 1, flatMode: 'dispersion' });
  assert.ok(Math.abs(m.dark.data[W * 20 + 60] - 200) < 8);
  assert.equal(m.dark.exposure, 100);
  assert.equal(m.flat.lit, 30);
  assert.equal(m.flat.data[W * 1 + 50], 1); // unlit rows: no correction
  // The normalized flat holds the response, not the lamp's spectrum
  let worst = 0;
  for (let y = 8; y < 32; y++) for (let x = 20; x < 100; x++) worst = Math.max(worst, Math.abs(m.flat.data[y * W + x] / resp(x, y) - 1));
  assert.ok(worst < 0.03, `flat off by ${worst}`);

  const sky = (x, y) => 50 + (y === 20 ? 400 : 0);
  const sci = frame((x, y) => biasLvl(x, y) + 2 * 50 + sky(x, y) * resp(x, y), [['EXPTIME', 50]], 12, 0);
  const r = calibrateFrame(sci, m);
  assert.deepEqual(r.steps, ['bias', 'dark ×0.5', 'flat']);
  assert.equal(r.darkFactor, 0.5);
  // The masters' own noise (about 2 ADU) is left; on average the sky and the trace come back
  const ratio = (y) => mean(Array.from({ length: 80 }, (_, i) => r.data[y * W + 20 + i] / sky(20 + i, y)));
  for (const y of [10, 20, 30]) assert.ok(Math.abs(ratio(y) - 1) < 0.02, `row ${y}: ${ratio(y)}`);
  // The pixel response is gone from the trace: its scatter along the row is the noise only
  const row = Array.from({ length: 80 }, (_, i) => r.data[20 * W + 20 + i]), m20 = mean(row);
  assert.ok(Math.sqrt(mean(row.map((v) => (v - m20) ** 2))) < 6, 'trace scatter');
  assert.throws(() => calibrateFrame({ ...sci, width: 10, height: 10 }, m), /master/);
});

test('a dark without a bias is not scaled; the median flat keeps the lamp', () => {
  const dark = [1, 2, 3].map((s) => frame(() => 700, [['EXPTIME', 100]], s));
  const m = buildMasters({ dark });
  assert.ok(m.dark.withBias);
  assert.equal(darkScale(m.dark, 10), 1);
  const f = frame((x) => 1000 + 20 * x);
  const n = normalizeFlat(f, 1, 'median');
  assert.ok(n.data[W - 1] > 1.5 * n.data[0]);
  // Dispersion along the columns (DISPAXIS = 2)
  const g = frame((x, y) => (1000 + 50 * y) * (1 + 0.05 * Math.sin(x)));
  const d = normalizeFlat(g, 2, 'dispersion');
  assert.ok(Math.abs(d.data[20 * W + 7] - (1 + 0.05 * Math.sin(7))) < 0.03);
});

test('frame arithmetic and the frame file round trip', () => {
  const a = frame((x) => x), b = frame(() => 10, [['EXPTIME', 2]]);
  const frames = { A: a, B: b };
  const c = compileImageExpression('(a - B) / B.EXPTIME', (n) => frames[n.toUpperCase()]);
  const out = c.evaluate(new Float32Array(W * H));
  assert.equal(out[W + 30], 10);
  assert.throws(() => compileImageExpression('A - C', (n) => frames[n.toUpperCase()] ?? null), /no image C/);
  const bytes = imageFile([], out, [W, H], { extra: [['NCOMBINE', 3, 'frames combined']], history: ['Frame arithmetic by Mira MX Spec: (A - B) / B.EXPTIME'] });
  const fits = parseFITS(bytes.buffer);
  assert.equal(fits.hdus[0].header.get('NCOMBINE'), 3);
  assert.equal(readImagePlane(fits.buffer, fits.hdus[0]).data[W + 30], 10);
});

test('frame arithmetic: the variance of the result by first-order error propagation (A - 2B, A / B)', async () => {
  const imgs = { A: { data: new Float32Array([100, 200]), variance: new Float32Array([4, 9]) }, B: { data: new Float32Array([10, 20]), variance: new Float32Array([1, 2]) } };
  const c = compileImageExpression('A - 2*B', (n) => imgs[n] ?? null);
  assert.ok(c.withVariance);
  const v = c.evaluateVariance(new Float32Array(2));
  assert.ok(Math.abs(v[0] - 8) < 1e-3 && Math.abs(v[1] - 17) < 1e-3, `${v}`);
  const r = compileImageExpression('A / B', (n) => imgs[n] ?? null).evaluateVariance(new Float32Array(2));
  // var(A/B) = var(A)/B² + A² var(B)/B⁴
  assert.ok(Math.abs(r[0] - (4 / 100 + 10000 / 10000)) < 1e-3, `${r[0]}`);
  // Without a variance image for every frame, none
  assert.equal(compileImageExpression('A + 1', (n) => (n === 'A' ? { data: imgs.A.data } : null)).withVariance, false);
});
