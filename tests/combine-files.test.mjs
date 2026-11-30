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
