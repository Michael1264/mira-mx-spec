// Cosmic rays in 2-D frames (L.A.Cosmic, ported from Mira MX): cosmic rays put
// into the long-slit and arc samples are found, while the trace and the sky and
// arc lines are left alone; and the cleaned frame is saved with its header.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseFITS } from '../js/fits-parser.js';
import { findSpectra, read2DFrame } from '../js/spectrum.js';
import { laCosmic, headerNoise, groupCenters } from '../js/cosmic.js';
import { imageFile } from '../js/fits-save.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frameOf = (name) => {
  const b = fs.readFileSync(path.join(here, '..', 'samples', name));
  const fits = parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  return read2DFrame(fits, findSpectra(fits).find((s) => s.kind === '2d'));
};

/** A seeded random number generator, so the test is the same every time. */
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32); }

/** Add n cosmic rays (single pixels, pairs and short streaks, 500 to 20 000 ADU above the frame). */
function addHits(f, n, seed) {
  const data = Float32Array.from(f.data), r = rng(seed), hits = [];
  for (let k = 0; k < n; k++) {
    const x = 3 + Math.floor(r() * (f.width - 6)), y = 3 + Math.floor(r() * (f.height - 6));
    const len = 1 + Math.floor(r() * 3), amp = 500 + r() * 19500, dx = r() < 0.5 ? 1 : 0;
    for (let j = 0; j < len; j++) { const i = (y + (dx ? 0 : j)) * f.width + x + (dx ? j : 0); data[i] += amp; hits.push(i); }
  }
  return { data, hits };
}

for (const name of ['longslit-raw.fits', 'arc-raw.fits']) {
  test(`L.A.Cosmic on ${name}: nothing found as read, and cosmic rays put in are removed`, () => {
    const f = frameOf(name);
    const n = headerNoise(f.header);
    const opts = { gain: n.gain ?? 1, readNoise: n.readNoise ?? 5 };
    assert.equal(laCosmic(f.data, f.width, f.height, opts).pixels, 0, 'the trace and the lines are not cosmic rays');
    const { data, hits } = addHits(f, 60, name.length);
    const r = laCosmic(data, f.width, f.height, opts);
    const found = hits.filter((i) => r.mask[i]).length;
    assert.ok(found / hits.length > 0.9, `found ${found} of ${hits.length}`);
    // what was not a hit is barely touched: few false pixels, and the cleaned values close to the original
    const hitSet = new Set(hits);
    let extra = 0;
    for (let i = 0; i < r.mask.length; i++) if (r.mask[i] && !hitSet.has(i)) extra++;
    assert.ok(extra < hits.length, `${extra} other pixels replaced`);
    let worst = 0;
    for (const i of hits) if (r.mask[i]) worst = Math.max(worst, Math.abs(r.data[i] - f.data[i]) / Math.max(50, Math.abs(f.data[i])));
    assert.ok(worst < 1.5, `worst replaced value off by ${worst}`);
    assert.ok(groupCenters(r.mask, f.width, f.height).length <= r.groups + 1);
  });
}

test('the cleaned frame and its mask are saved with the header', () => {
  const f = frameOf('longslit-raw.fits');
  const { data } = addHits(f, 10, 7);
  const r = laCosmic(data, f.width, f.height, {});
  const bytes = imageFile(f.header.cards, r.data, [f.width, f.height], { extra: [['COSMPIX', r.pixels, 'pixels replaced']], history: ['Cosmic rays removed'] });
  const g = parseFITS(bytes.buffer.slice(0));
  const h = g.hdus[0];
  assert.equal(h.header.get('COSMPIX'), r.pixels);
  assert.equal(h.header.get('OBJECT'), f.header.get('OBJECT'));
  assert.deepEqual(h.axes, [f.width, f.height]);
  const back = read2DFrame(g, findSpectra(g).find((s) => s.kind === '2d'));
  assert.equal(back.data[1234], r.data[1234]);
  const m = parseFITS(imageFile(f.header.cards, r.mask, [f.width, f.height], { bitpix: 8, keep: false, extname: 'MASK' }).buffer.slice(0)).hdus[0];
  assert.equal(m.bitpix, 8);
  assert.equal(m.header.get('EXTNAME'), 'MASK');
  assert.equal(m.header.get('OBJECT'), undefined);
});

test('compare frames (Newberry 2012): a hit in one exposure is replaced, a star in all is kept', async () => {
  const { compareCosmic, arraySource } = await import('../js/cosmic.js');
  const W = 40, H = 30, n = 5, imgs = [];
  for (let k = 0; k < n; k++) {
    const d = new Float32Array(W * H).map((_, i) => 100 + ((i * 7919 + k * 31) % 11) - 5);
    d[15 * W + 20] = 5000; // a star in every frame
    imgs.push(d);
  }
  imgs[2][5 * W + 8] = 3000; // a cosmic ray in frame 3 only
  const outs = imgs.map(() => new Float32Array(W * H));
  const res = await compareCosmic(imgs.map((d) => arraySource(d, W, H)), { sky: 100, skyNoise: 4, onStrip: (k, y0, rows) => outs[k].set(rows, y0 * W) });
  assert.ok(res.pixels[2] >= 1);
  assert.ok(outs[2][5 * W + 8] < 120);
  assert.equal(outs[0][15 * W + 20], 5000);
});
