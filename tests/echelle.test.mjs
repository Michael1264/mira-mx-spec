// Echelle orders: find, trace, scattered light and extraction on a synthetic frame like a small echelle's
// (tilted, curved orders with flat-topped profiles, closer together toward the top, faint at the top and ends).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findOrders, reduceEchelle, extractOrders, scatteredLight, orderApertures, ordersFITS } from '../js/echelle.js';
import { parseFITS, FITSHeader } from '../js/fits-parser.js';
import { findSpectra, readSpectrum } from '../js/spectrum.js';

/** A seeded random number generator (mulberry32) and Gaussian noise. */
function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
}

const W = 600, H = 400, K = 12;
/** True centers: spacing shrinking from 40 to 24 rows, a tilt of 20 rows across, and some curvature. */
const truth = (k, d) => {
  const y0 = 30 + 40 * k - (16 * k * k) / (2 * (K - 1));
  const u = (d - W / 2) / (W / 2);
  return y0 - 10 * u + (2 + 0.2 * k) * u * u;
};
/** A flat-topped order 10 rows wide with soft edges. */
const profile = (x) => 1 / (1 + Math.exp((Math.abs(x) - 5) / 0.6));
const blaze = (k, d) => (k === K - 1 ? 0.06 : 1 - 0.07 * k) * Math.exp(-0.5 * ((d - W / 2) / (W / 2.2)) ** 2);
const scat = (s, d) => 40 + 30 * Math.exp(-0.5 * ((s - 150) / 120) ** 2) + 0.02 * d;

function makeFrame({ noise = true } = {}) {
  const g = rng(7);
  const data = new Float32Array(W * H);
  for (let s = 0; s < H; s++) {
    for (let d = 0; d < W; d++) {
      let v = 1000 + scat(s, d);
      for (let k = 0; k < K; k++) v += 3000 * blaze(k, d) * profile(s - truth(k, d));
      data[s * W + d] = noise ? v + Math.sqrt(Math.max(v - 1000, 0) + 100) * g() : v;
    }
  }
  return { data, width: W, height: H, dispAxis: 1, header: new FITSHeader([{ keyword: 'OBJECT', value: 'synthetic', comment: '' }]) };
}

test('echelle: every order is found in the middle, with its width', () => {
  const f = makeFrame();
  const r = findOrders(f);
  assert.equal(r.orders.length, K, `found ${r.orders.length}: ${r.orders.map((o) => o.center.toFixed(1))}`);
  r.orders.forEach((o, k) => {
    assert.ok(Math.abs(o.center - truth(k, (W - 1) / 2)) < 0.3, `order ${k}: ${o.center} vs ${truth(k, (W - 1) / 2)}`);
    assert.ok(Math.abs(o.width - 10) < 1, `order ${k} width ${o.width}`);
  });
});

test('echelle: the traces follow the tilted, curved orders to a tenth of a pixel, together or one by one', () => {
  const f = makeFrame();
  for (const global of [true, false]) {
    const r = reduceEchelle(f, { global });
    assert.equal(r.orders.length, K);
    if (global) assert.ok(r.global && r.global.rms < 0.1, `global rms ${r.global?.rms}`);
    r.orders.forEach((o, k) => {
      let worst = 0;
      for (let d = 20; d < W - 20; d += 5) worst = Math.max(worst, Math.abs(o.center[d] - truth(k, d)));
      // The faint top order is noisier
      assert.ok(worst < (k === K - 1 ? 0.35 : 0.12), `${global ? 'global' : 'own'} fit, order ${k}: off by ${worst.toFixed(3)}`);
    });
  }
});

test('echelle: a strip of columns can be left out of the trace', () => {
  const f = makeFrame();
  // Shift the last 40 columns down 5 rows (a readout fault), and trace without them
  for (let s = 0; s < H; s++) for (let d = W - 40; d < W; d++) f.data[s * W + d] = s + 5 < H ? f.data[(s + 5) * W + d] : 1000;
  const r = reduceEchelle(f, { columns: [0, W - 41] });
  assert.equal(r.orders.length, K);
  for (const o of r.orders) assert.ok(o.dMax <= W - 41);
  for (let k = 0; k < K - 1; k++) assert.ok(Math.abs(r.orders[k].center[W - 60] - truth(k, W - 60)) < 0.15);
});

test('echelle: the scattered light between the orders is modelled, and the orders extracted with it gone', () => {
  const f = makeFrame({ noise: false });
  const r = reduceEchelle(f);
  const ap = orderApertures(r.orders, 1.25);
  const { model } = scatteredLight(f, r.orders, ap, {});
  // Under the orders (which the model never sees), within a few counts of the truth
  for (const d of [60, 300, 540]) {
    for (let k = 1; k < K - 1; k++) {
      const s = Math.round(truth(k, d));
      const want = 1000 + scat(s, d);
      assert.ok(Math.abs(model[s * W + d] - want) < 4, `column ${d}, order ${k}: ${model[s * W + d].toFixed(1)} vs ${want.toFixed(1)}`);
    }
  }
  // The flux: the profile's integral (10.0 rows) times the blaze
  for (const method of ['sum', 'optimal']) {
    const x = extractOrders(f, r.orders, { method, gain: 1, readNoise: 5, bias: 1000 });
    assert.equal(x.spectra.length, K);
    for (const k of [0, 5, 10]) {
      for (const d of [100, 300, 500]) {
        const want = 3000 * blaze(k, d) * 10;
        const got = x.spectra[k].flux[d];
        assert.ok(Math.abs(got / want - 1) < 0.02, `${method}, order ${k}, column ${d}: ${got.toFixed(0)} vs ${want.toFixed(0)}`);
      }
    }
    // Without the scattered light subtracted, every order has too much
    const raw = extractOrders(f, r.orders, { method: 'sum', scattered: false });
    assert.ok(raw.spectra[5].flux[300] > x.spectra[5].flux[300] + 10 * 1000);
  }
});

test('echelle: an order cut by the frame edge is blank where its aperture runs off', () => {
  const f = makeFrame({ noise: false });
  // Drop the bottom 25 rows: order 0 (at row 30 in the middle, lower toward the right) is cut
  const cut = { ...f, height: H - 25, data: f.data.slice(25 * W) };
  const r = reduceEchelle(cut);
  const x = extractOrders(cut, r.orders, {});
  const first = x.spectra[0];
  assert.ok(first.flux.some((v) => Number.isNaN(v)), 'the cut order has blank columns');
  assert.ok(x.spectra[3].flux.every(Number.isFinite), 'whole orders have none');
});

test('echelle: the orders file opens as one spectrum per order, with errors', () => {
  const f = makeFrame();
  const r = reduceEchelle(f);
  const x = extractOrders(f, r.orders, { gain: 1, readNoise: 5, bias: 1000 });
  const bytes = ordersFITS(f, r.orders, x, { history: ['test'] });
  const fits = parseFITS(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.equal(fits.hdus[0].header.get('NORDERS'), K);
  const srcs = findSpectra(fits);
  assert.equal(srcs.length, K);
  assert.match(srcs[2].label, /ORDERS · order 3/);
  const sp = readSpectrum(fits, srcs[2], 'orders.fits');
  assert.equal(sp.name, 'synthetic [order 3]');
  assert.equal(sp.flux.length, W);
  assert.ok(Math.abs(sp.flux[300] - x.spectra[2].flux[300]) < 1e-3 * Math.abs(x.spectra[2].flux[300]));
  assert.ok(sp.error[300] > 0 && sp.error[300] < 0.1 * sp.flux[300]);
});
