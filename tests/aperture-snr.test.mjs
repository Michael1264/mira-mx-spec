// Aperture profile and S/N (aperture-snr.js): the profile along the trace, the best summed and optimal apertures,
// and sky bands that stop short of another source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSpectrum } from '../js/extract.js';
import { collapseProfile, optimizeAperture, snrModel } from '../js/aperture-snr.js';

/** A seeded normal deviate. */
function rng(seed) {
  let s = seed >>> 0;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/** A tilted spectrum (Gaussian, σ) on a flat sky, with photon and read noise; optionally a second star. */
function makeFrame({ sigma = 2, amp = 300, sky = 400, gain = 2, rn = 5, other = null, nD = 300, nS = 81, dispAxis = 1 } = {}) {
  const width = dispAxis === 1 ? nD : nS, height = dispAxis === 1 ? nS : nD;
  const data = new Float32Array(width * height);
  const center = new Float64Array(nD);
  const g = rng(7);
  for (let d = 0; d < nD; d++) {
    const c = 38.3 + 0.01 * d; // tilted, crossing pixel boundaries
    center[d] = c;
    for (let s = 0; s < nS; s++) {
      let v = sky + amp * Math.exp(-0.5 * ((s - c) / sigma) ** 2);
      if (other) v += other.amp * Math.exp(-0.5 * ((s - c - other.at) / sigma) ** 2);
      const e = v * gain;
      const noisy = (e + Math.sqrt(e + rn * rn) * g()) / gain;
      data[dispAxis === 1 ? s * width + d : d * width + s] = noisy;
    }
  }
  return { frame: { data, width, height, dispAxis }, center, gain, rn };
}

const medianOf = (a) => { const v = [...a].filter(Number.isFinite).sort((x, y) => x - y); return v[v.length >> 1]; };

test('aperture S/N: the profile is centred on the trace, and the predicted S/N is what the extraction gives', () => {
  for (const dispAxis of [1, 2]) {
    const { frame, center, gain, rn } = makeFrame({ dispAxis });
    const prof = collapseProfile(frame, center);
    // Peak at offset 0
    let ip = 0;
    for (let i = 0; i < prof.x.length; i++) if (prof.value[i] > (prof.value[ip] || -Infinity)) ip = i;
    assert.ok(Math.abs(prof.x[ip]) <= 0.5, `peak at ${prof.x[ip]}`);
    for (const method of ['sum', 'optimal']) {
      const o = { lower: 3, upper: 3, skyInner: 12, skyOuter: 30, sky: 'median', method, gain, readNoise: rn, bias: 0 };
      const predicted = snrModel(prof, o).snr(3, 3)[method];
      const r = extractSpectrum(frame, center, o);
      const measured = medianOf(Array.from(r.flux, (f, i) => f / r.error[i]));
      assert.ok(Math.abs(predicted / measured - 1) < 0.1, `${method}, axis ${dispAxis}: predicted ${predicted}, extracted ${measured}`);
    }
  }
});

test('aperture S/N: a faint star on a bright sky is best summed over about ±1.4σ; optimal holds the wings', () => {
  const sigma = 2;
  const { frame, center, gain, rn } = makeFrame({ sigma, amp: 60, sky: 2000 });
  const prof = collapseProfile(frame, center);
  const r = optimizeAperture(prof, { lower: 5, upper: 5, skyInner: 10, skyOuter: 30, sky: 'median', method: 'sum', gain, readNoise: rn, bias: 0 });
  const hw = (r.sum.lower + r.sum.upper) / 2;
  assert.ok(hw >= 1.0 * sigma && hw <= 2.0 * sigma, `sum half-width ${hw}`);
  const ohw = (r.optimal.lower + r.optimal.upper) / 2;
  assert.ok(ohw > hw, `optimal ${ohw} wider than sum ${hw}`);
  assert.ok(r.optimal.snr >= r.sum.snr * 0.99, `optimal ${r.optimal.snr} vs sum ${r.sum.snr}`);
  // The sky starts past the wings and runs to the end of the slit
  assert.ok(r.sky.skyInner >= 2.5 * sigma && r.sky.skyInner <= 6 * sigma, `sky from ${r.sky.skyInner}`);
  assert.equal(r.sky.limitedBy, 'slit');
  assert.ok(r.sky.skyOuter >= 35, `sky to ${r.sky.skyOuter}`);
  // The S/N found is better than a much too wide aperture
  assert.ok(r.sum.snr > r.model.snr(8, 8).sum * 1.2);
});

test('aperture S/N: a bright star is best summed wider than a faint one', () => {
  const faint = makeFrame({ amp: 60, sky: 2000 }), bright = makeFrame({ amp: 20000, sky: 200 });
  const opt = (m) => optimizeAperture(collapseProfile(m.frame, m.center), { lower: 5, upper: 5, skyInner: 10, skyOuter: 30, sky: 'median', method: 'sum', gain: m.gain, readNoise: m.rn, bias: 0 }).sum;
  const a = opt(faint), b = opt(bright);
  assert.ok(b.lower + b.upper > a.lower + a.upper + 1, `bright ${b.lower + b.upper}, faint ${a.lower + a.upper}`);
});

test('aperture S/N: the sky bands stop short of another star on the slit', () => {
  const { frame, center, gain, rn } = makeFrame({ amp: 500, sky: 300, other: { amp: 400, at: 22 } });
  const r = optimizeAperture(collapseProfile(frame, center), { lower: 5, upper: 5, skyInner: 10, skyOuter: 30, sky: 'median', method: 'sum', gain, readNoise: rn, bias: 0 });
  assert.equal(r.sky.limitedBy, 'source');
  assert.ok(r.sky.skyOuter <= 22 - 4 && r.sky.skyOuter > r.sky.skyInner, `sky ${r.sky.skyInner}–${r.sky.skyOuter}`);
});
