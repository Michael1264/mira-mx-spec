// Reduced 1-D spectra (spectools.js): flux calibration with a standard star and the extinction, telluric
// correction, combining spectra, and radial velocities by cross-correlation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  angstromsPer, interpolate, extinctionModel, extinctionCurve, parseExtinctionTable, observingFacts,
  fluxResponse, applyResponse, telluricTransmission, telluricCorrect, combineSpectra, crossCorrelate, addVelocities, C_KMS,
} from '../js/spectools.js';

/** A seeded normal deviate. */
function rng(seed) {
  let s = seed >>> 0;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

const grid = (a, b, n) => Float64Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const header = (o) => ({ get: (k) => o[k] });

test('units and interpolation', () => {
  assert.equal(angstromsPer('nm'), 10);
  assert.equal(angstromsPer('Angstrom'), 1);
  assert.equal(angstromsPer('um'), 1e4);
  assert.equal(angstromsPer('pixel'), null);
  const v = interpolate([3, 2, 1], [30, 20, 10], [1.5, 2.5, 4]);
  assert.equal(v[0], 15); assert.equal(v[1], 25); assert.ok(Number.isNaN(v[2]));
});

test('the extinction model has the size and shape of a real atmosphere', () => {
  const k55 = extinctionModel(5500);
  assert.ok(k55 > 0.15 && k55 < 0.25, `k(5500) = ${k55}`);
  assert.ok(extinctionModel(3500) > 2.5 * extinctionModel(7000));
  assert.ok(extinctionModel(5500, { height: 4200 }) < 0.7 * k55, 'less air on a mountain');
  const t = parseExtinctionTable('# KPNO\n3500 0.60\n5000 0.20\n8000 0.05\n');
  const k = extinctionCurve([3000, 4250, 9000], { table: t });
  assert.ok(Math.abs(k[0] - 0.6) < 1e-12 && Math.abs(k[1] - 0.4) < 1e-12 && Math.abs(k[2] - 0.05) < 1e-12);
  assert.equal(parseExtinctionTable('0.35, 0.6\n0.8, 0.05').wave[0], 3500, 'µm turned into Å');
});

test('observing facts from a header', () => {
  const f = observingFacts(header({ AIRMASS: 1.31, EXPTIME: 600, SITEELEV: 2100 }));
  assert.deepEqual([f.airmass, f.exptime, f.height], [1.31, 600, 2100]);
  assert.ok(Math.abs(observingFacts(header({ ALT: 30 })).airmass - 2) < 1e-9);
});

// A smooth star, an instrument response, and Balmer absorption in the observed star
const wave = grid(3800, 7400, 1800);
const starFlux = (w) => 1e-13 * (w / 5000) ** -2.5;
const trueR = (w) => 2e14 * Math.exp(-0.5 * ((w - 5600) / 1400) ** 2);
const balmer = (w) => 1 - 0.5 * Math.exp(-0.5 * ((w - 4861.3) / 6) ** 2) - 0.5 * Math.exp(-0.5 * ((w - 4340.5) / 6) ** 2) - 0.5 * Math.exp(-0.5 * ((w - 6562.8) / 7) ** 2);

test('flux calibration: the response from a standard star, then a science spectrum calibrated with it', () => {
  const ext = { height: 1500 };
  const kStd = extinctionCurve(wave, ext);
  const t = 30, X = 1.4;
  const observed = { wave, waveUnit: 'Å', flux: Float64Array.from(wave, (w, i) => starFlux(w) * balmer(w) * trueR(w) * t * 10 ** (-0.4 * kStd[i] * X)) };
  // A coarse table, as the standards' are (50 Å steps), in nm to test the units
  const tw = grid(3700, 7500, 77);
  const table = { wave: Float64Array.from(tw, (w) => w / 10), waveUnit: 'nm', flux: Float64Array.from(tw, starFlux) };
  const r = fluxResponse(observed, table, { exptime: t, airmass: X, ext, order: 12 });
  let worst = 0;
  for (let i = 0; i < wave.length; i++) worst = Math.max(worst, Math.abs(r.response[i] / trueR(wave[i]) - 1));
  assert.ok(worst < 0.01, `response within 1% everywhere (worst ${worst})`);
  assert.ok(!r.used[wave.findIndex((w) => w > 4861)], 'Hβ left out of the fit');

  // A science spectrum at another airmass and exposure time
  const sci = { wave, waveUnit: 'Å', flux: Float64Array.from(wave, (w, i) => 3 * starFlux(w) * trueR(w) * 900 * 10 ** (-0.4 * kStd[i] * 1.1)), error: new Float64Array(wave.length).fill(5) };
  const resp = { wave: r.waveA, flux: r.response, waveUnit: 'Å' };
  const cal = applyResponse(sci, resp, { exptime: 900, airmass: 1.1, ext });
  for (const i of [100, 900, 1700]) assert.ok(Math.abs(cal.flux[i] / (3 * starFlux(wave[i])) - 1) < 0.01);
  assert.ok(cal.error[0] > 0 && cal.blank === 0);
  assert.throws(() => fluxResponse({ wave, flux: observed.flux, waveUnit: 'pixel' }, table), /no wavelengths/);
});

// A telluric spectrum: O₂ A and B bands of narrow lines, and water lines
function transmission(w) {
  let tau = 0;
  for (let c = 7595; c < 7690; c += 3.1) tau += 0.6 * Math.exp(-0.5 * ((w - c) / 0.9) ** 2);
  for (let c = 6870; c < 6950; c += 2.7) tau += 0.4 * Math.exp(-0.5 * ((w - c) / 0.8) ** 2);
  for (let c = 7170; c < 7330; c += 4.3) tau += 0.15 * Math.exp(-0.5 * ((w - c) / 0.9) ** 2);
  return Math.exp(-tau);
}

test('telluric correction: shift and depth found, the bands made flat', () => {
  const w = grid(6400, 7900, 3000); // 0.5 Å steps
  const hot = { wave: w, waveUnit: 'Å', flux: Float64Array.from(w, (x) => (1 + (x - 7000) / 4000) * transmission(x)) };
  const shift = 0.35, power = 1.5;
  const sci = { wave: w, waveUnit: 'Å', flux: Float64Array.from(w, (x) => (2 - (x - 7000) / 3000) * transmission(x - shift) ** power) };
  const T = telluricTransmission(hot);
  const r = telluricCorrect(sci, T, { auto: true });
  assert.ok(Math.abs(r.shift - shift) < 0.06, `shift ${r.shift}`);
  assert.ok(Math.abs(r.power - power) < 0.1, `power ${r.power}`);
  let worst = 0;
  for (let i = 0; i < w.length; i++) if (w[i] > 7600 && w[i] < 7680) worst = Math.max(worst, Math.abs(r.flux[i] / (2 - (w[i] - 7000) / 3000) - 1));
  assert.ok(worst < 0.03, `A band flat to 3% (worst ${worst})`);
  let before = 1;
  for (let i = 0; i < w.length; i++) if (w[i] > 7600 && w[i] < 7680) before = Math.min(before, sci.flux[i] / (2 - (w[i] - 7000) / 3000));
  assert.ok(before < 0.7, `the band was deep before (${before})`);
  // With noise, and lines of the star's own, the depth isn't pulled toward 0
  const g = rng(8);
  const noisy = { wave: w, waveUnit: 'Å', flux: Float64Array.from(w, (x) => (2 - (x - 7000) / 3000) * (1 - 0.3 * Math.exp(-0.5 * ((x % 9.7) - 4.85) ** 2 / 0.5)) * transmission(x) ** 0.95 * (1 + 0.03 * g())) };
  const hotNoisy = { ...hot, flux: Float64Array.from(hot.flux, (v) => v * (1 + 0.01 * g())) };
  const rn = telluricCorrect(noisy, telluricTransmission(hotNoisy), { auto: true });
  assert.ok(Math.abs(rn.power - 0.95) < 0.1, `power with noise ${rn.power}`);
  assert.ok(Math.abs(rn.shift) < 0.1, `shift with noise ${rn.shift}`);
  // Fixed values are used as given
  const f = telluricCorrect(sci, T, { auto: false, shift: 0, power: 1 });
  assert.equal(f.shift, 0); assert.equal(f.power, 1);
  assert.throws(() => telluricCorrect({ wave: grid(4000, 5000, 100), flux: new Float64Array(100).fill(1) }, T), /none of the telluric bands/);
});

test('combining spectra: grids, scaling, errors and rejection', () => {
  const g = rng(3);
  const w = grid(5000, 6000, 1001);
  const truth = (x) => 10 + 3 * Math.exp(-0.5 * ((x - 5500) / 3) ** 2);
  const make = (k, sh = 0) => ({ wave: Float64Array.from(w, (x) => x + sh), waveUnit: 'Å', flux: Float64Array.from(w, (x) => k * (truth(x + sh) + 0.5 * g())), error: new Float64Array(w.length).fill(0.5 * k) });
  const list = [make(1), make(1, 0.3), make(2, -0.2), make(1)];
  list[3].flux[500] += 50; // a cosmic ray
  const r = combineSpectra(list, { method: 'clipped', scale: 'median', grid: 'first' });
  assert.ok(Math.abs(r.scales[2] - 0.5) < 0.01, `the bright one scaled down (${r.scales[2]})`);
  assert.ok(Math.abs(r.flux[500] - truth(w[500])) < 1.5, 'the cosmic ray rejected');
  assert.ok(r.rejected >= 1);
  // Noise falls as √n
  const res = [];
  for (let i = 20; i < 400; i++) res.push(r.flux[i] - truth(w[i]));
  const sd = Math.sqrt(res.reduce((s, v) => s + v * v, 0) / res.length);
  assert.ok(sd < 0.35, `scatter ${sd} (one spectrum: 0.5)`);
  assert.ok(Math.abs(r.error[100] - 0.25) < 0.03, `error ${r.error[100]}`);
  // An even grid over the overlap, in another unit
  const nm = { ...make(1), wave: Float64Array.from(w, (x) => (x + 100) / 10), waveUnit: 'nm' };
  const o = combineSpectra([make(1), nm], { grid: 'overlap', method: 'median' });
  assert.ok(Math.abs(o.wave[0] - 5100) < 1e-6 && Math.abs(o.wave[o.wave.length - 1] - 6000) < 1);
  assert.equal(o.waveUnit, 'Å');
  assert.throws(() => combineSpectra([make(1)]), /at least two/);
});

test('radial velocity by cross-correlation, with an error that matches the scatter', () => {
  const w = grid(4000, 6800, 5600); // 0.5 Å steps, about 25–37 km/s
  const lines = [];
  const g0 = rng(11);
  for (let i = 0; i < 120; i++) lines.push([4050 + Math.abs(g0()) * 0 + i * 22.7 + 5 * g0(), 0.1 + 0.5 * Math.abs(g0())]);
  const star = (x) => 1 - lines.reduce((s, [c, d]) => s + d * Math.exp(-0.5 * ((x - c) / 0.9) ** 2), 0);
  const tmpl = { wave: w, waveUnit: 'Å', flux: Float64Array.from(w, (x) => 5 * (1 + (x - 5000) / 8000) * star(x)) };
  const v0 = 57.3;
  const vs = [];
  let lastErr = 0;
  for (let k = 0; k < 6; k++) {
    const g = rng(100 + k);
    const spec = { wave: w, waveUnit: 'Å', flux: Float64Array.from(w, (x) => 2 * star(x / (1 + v0 / C_KMS)) * (1 + 0.02 * g())) };
    const r = crossCorrelate(spec, tmpl, { vmin: -300, vmax: 300 });
    vs.push(r.v); lastErr = r.error;
    assert.ok(r.r > 5, `a clear peak (r = ${r.r})`);
  }
  const mean = vs.reduce((s, v) => s + v, 0) / vs.length;
  assert.ok(Math.abs(mean - v0) < 1, `v = ${mean} (true ${v0})`);
  assert.ok(lastErr > 0 && lastErr < 5, `error ${lastErr} km/s`);
  // A blueshift in nm
  const blue = { wave: Float64Array.from(w, (x) => x / 10), waveUnit: 'nm', flux: Float64Array.from(w, (x) => star(x / (1 - 120 / C_KMS))) };
  assert.ok(Math.abs(crossCorrelate(blue, tmpl, { vmin: -400, vmax: 400 }).v + 120) < 2);
  assert.ok(Math.abs(addVelocities(100, -100) + 100 * 100 / C_KMS) < 1e-9);
});

test('batch steps: Flux calibration and Telluric correction', async () => {
  const { makeSpectrum, runStep, getCard } = await import('../js/batch.js');
  const w = grid(6400, 7900, 3000);
  const resp = makeSpectrum({ wave: w, flux: Float64Array.from(w, () => 2e14), cards: [['MIRARESP', 'T', '']] });
  const sci = makeSpectrum({ wave: w, flux: Float64Array.from(w, (x) => 1e-14 * 2e14 * 100 * 10 ** (-0.4 * extinctionModel(x) * 1.3) * transmission(x) ** 1.3), fluxUnit: 'ADU', cards: [['EXPTIME', 100, ''], ['AIRMASS', 1.3, '']] });
  const f = await runStep('fluxcal', sci, { response: resp, extinction: true, height: 0 });
  const out = f.items[0];
  assert.equal(out.fluxUnit, 'erg/cm2/s/Angstrom');
  assert.equal(getCard(out, 'FLUXCAL'), 'T');
  const i = w.findIndex((x) => x > 6600);
  assert.ok(Math.abs(out.flux[i] / 1e-14 - 1) < 1e-6, `continuum calibrated (${out.flux[i]})`);
  const tel = makeSpectrum({ wave: w, flux: Float64Array.from(w, (x) => 5 * transmission(x)), cards: [['AIRMASS', 1.0, '']] });
  const t = await runStep('telluric', out, { standard: tel, shift: true, depth: 'airmass' });
  assert.ok(Math.abs(getCard(t.items[0], 'TELLPOW') - 1.3) < 1e-9);
  const j = w.findIndex((x) => x > 7620);
  assert.ok(Math.abs(t.items[0].flux[j] / 1e-14 - 1) < 0.03, `A band divided out (${t.items[0].flux[j]})`);
});

test('radial velocity: no bias with where the peak falls between grid points', () => {
  const w = grid(4000, 6800, 5601); // 0.5 Å steps, lines 2.1 px wide (FWHM)
  const g0 = rng(21);
  const lines = Array.from({ length: 200 }, (_, i) => [4020 + i * 13.9 + 4 * g0(), 0.1 + 0.4 * Math.abs(g0())]);
  const star = (x) => 1 - lines.reduce((s, [c, d]) => s + d * Math.exp(-0.5 * ((x - c) / 0.45) ** 2), 0);
  const tmpl = { wave: w, waveUnit: 'Å', flux: Float64Array.from(w, star) };
  for (const v0 of [-151.3, -20.2, 13.7, 42.7, 88.1, 163.9]) {
    const s = { wave: w, waveUnit: 'Å', flux: Float64Array.from(w, (x) => star(x / (1 + v0 / C_KMS))) };
    const r = crossCorrelate(s, tmpl, { vmin: -500, vmax: 500 });
    assert.ok(Math.abs(r.v - v0) < 0.05, `v = ${r.v} for ${v0}`);
  }
});

test('radial velocity: no bias from strong lines near the ends at 10 Å a pixel', () => {
  // A low-resolution galaxy (FWHM 25 Å, pixel-integrated): Ca H and K sit near the blue end; a taper there pulled v by ~60 km/s
  const erf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
  const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
  const lines = [[3933.7, 15], [3968.5, 12], [4101.7, 3], [4300, 6], [4340.5, 3], [4861.3, 3], [5175, 5], [5270, 2], [5335, 1.5], [5893, 3], [6562.8, 2], [8498, 1.5], [8542, 3], [8662, 2.5]];
  for (let i = 0; i < 300; i++) lines.push([3720 + i * 17.3 + 4 * Math.sin(i * 7.1), 0.6 * (5000 / (3720 + i * 17.3)) ** 2]);
  const D = 10, n = 520, sInst = 25 / 2.3548;
  const make = (V) => {
    const z = 1 + V / C_KMS;
    const wave = Float64Array.from({ length: n }, (_, i) => 3800 + (i + 0.5) * D);
    const flux = Float64Array.from(wave, (w) => {
      let a = 0;
      for (const [c0, ew] of lines) { const c = c0 * z; if (Math.abs(c - w) > 120) continue; const s = Math.hypot(1.5 * z, c * 150 / C_KMS, sInst); a += ew * z * (Phi((w + D / 2 - c) / s) - Phi((w - D / 2 - c) / s)); }
      return (1 + 0.0002 * (w - 5000)) * (1 - a / D);
    });
    return { wave, waveUnit: 'Å', flux };
  };
  const tmpl = make(0);
  for (const V of [3000, 11700, 20400, 29100]) {
    const r = crossCorrelate(make(V), tmpl, { vmin: 0, vmax: 35000 });
    assert.ok(Math.abs(r.v - V) < 15, `v ${r.v.toFixed(1)} for ${V}`);
  }
});

test('radial velocity: a run of zeros (a gap between CCDs) is left out', () => {
  const w = grid(5000, 5600, 3001);
  const lines = Array.from({ length: 40 }, (_, i) => 5010 + i * 14.6 + 3 * Math.sin(i));
  const make = (V) => Float64Array.from(w, (x) => { const y = x / (1 + V / C_KMS); return 1 - lines.reduce((s, c) => s + 0.4 * Math.exp(-0.5 * ((y - c) / 0.5) ** 2), 0); });
  const tmpl = { wave: w, waveUnit: 'Å', flux: make(0) };
  const spec = { wave: w, waveUnit: 'Å', flux: make(25) };
  for (let i = 1500; i < 1600; i++) spec.flux[i] = 0;
  const r = crossCorrelate(spec, tmpl, { vmin: -100, vmax: 100 });
  assert.ok(Math.abs(r.v - 25) < 0.3, `v ${r.v}`);
});
