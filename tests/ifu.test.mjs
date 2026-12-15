// IFU cubes: recognizing them, collapsing, the brightest spaxel, and aperture spectra.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFITS } from '../js/fits-parser.js';
import { imageHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import { findSpectra, readSpectrum } from '../js/spectrum.js';
import { isCube, apertureSpaxels, cubeSpectrum, collapseCube, brightestSpaxel, planesBetween } from '../js/ifu.js';

const W = 12, H = 10, N = 30;
const makeCube = (cards = [['CTYPE3', 'WAVE'], ['CUNIT3', 'Angstrom'], ['CRVAL3', 5000], ['CRPIX3', 1], ['CD3_3', 2]], planes = N) => {
  const data = new Float32Array(W * H * planes);
  for (let k = 0; k < planes; k++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    data[(k * H + y) * W + x] = 1 + (x === 7 && y === 3 ? 50 + k : 0) + (k === 10 ? 2 : 0);
  }
  data[(5 * H + 0) * W + 0] = NaN;
  return parseFITS(writeFITSFile([imageHDU({ data, axes: [W, H, planes], bitpix: -32, cards: [['OBJECT', 'cube'], ...cards] })]));
};

test('cubes are told from stacks of frames', () => {
  assert.ok(isCube(makeCube().hdus[0]));
  assert.ok(isCube(makeCube([]).hdus[0])); // no spectral axis, but 30 planes
  assert.ok(!isCube(makeCube([], 5).hdus[0])); // 5 planes, no spectral axis: frames
  assert.ok(!isCube(makeCube([['DISPAXIS', 1]]).hdus[0]));
  const src = findSpectra(makeCube())[0];
  assert.equal(src.kind, 'cube');
  assert.match(src.label, /IFU cube 12 × 10 × 30/);
});

test('aperture spaxels, collapsing and the brightest spaxel', () => {
  assert.equal(apertureSpaxels(5, 5, 0, W, H).length, 1);
  assert.equal(apertureSpaxels(5, 5, 1, W, H).length, 5);
  assert.equal(apertureSpaxels(5, 5, 2, W, H).length, 13);
  assert.equal(apertureSpaxels(0, 0, 1, W, H).length, 3); // cut by the edges
  const fits = makeCube();
  const img = collapseCube(fits.buffer, fits.hdus[0]);
  assert.ok(Math.abs(img.data[0] - (1 + 2 / 29)) < 1e-6); // the blank plane is left out of the mean
  const band = collapseCube(fits.buffer, fits.hdus[0], 10, 10);
  assert.equal(band.data[1], 3);
  // The star wins, not the single hot spaxel (the 3 × 3 median)
  const star = { 12: 30, 7: 20, 11: 20, 13: 20, 17: 20, 6: 10, 8: 10, 16: 10, 18: 10, 24: 1000 }; // and a hot spaxel in the corner
  const blob = { width: 5, height: 5, data: Float32Array.from({ length: 25 }, (_, i) => star[i] ?? 1) };
  assert.deepEqual(brightestSpaxel(blob), { x: 2, y: 2 });
  assert.deepEqual(planesBetween(Float64Array.from([1, 2, 3, 4]), 3.5, 1.5), { k0: 1, k1: 2 });
  assert.equal(planesBetween(Float64Array.from([1, 2]), 5, 6), null);
});

test('the spectrum of an aperture, summed or averaged, with wavelengths from the third axis', () => {
  const fits = makeCube();
  const hdu = fits.hdus[0];
  const one = cubeSpectrum(fits.buffer, hdu, { x: 7, y: 3, r: 0 });
  assert.equal(one.flux[4], 55);
  const sum = cubeSpectrum(fits.buffer, hdu, { x: 7, y: 3, r: 1 });
  assert.equal(sum.spaxels, 5);
  assert.equal(sum.flux[4], 55 + 4);
  const mean = cubeSpectrum(fits.buffer, hdu, { x: 7, y: 3, r: 1, combine: 'mean' });
  assert.equal(mean.flux[4], 59 / 5);
  // A blank spaxel is made up for in a sum
  const edge = cubeSpectrum(fits.buffer, hdu, { x: 0, y: 0, r: 1 });
  assert.equal(edge.flux[5], 3);
  const s = readSpectrum(fits, { ...findSpectra(fits)[0], x: 7, y: 3, r: 0 });
  assert.equal(s.wave[0], 5000);
  assert.equal(s.wave[N - 1], 5000 + 2 * (N - 1));
  assert.equal(s.waveUnit, 'Å');
  assert.equal(s.flux[0], 51);
  assert.match(s.name, /spaxel 8, 4/);
});

test('moment maps: the flux, mean wavelength and width of a line', async () => {
  const { momentMaps } = await import('../js/cube.js');
  const W = 3, H = 2, n = 61, wave = Float64Array.from({ length: n }, (_, k) => 6500 + k);
  const centers = [6520, 6530, 6540, 6525, 6535, 6545], sig = [2, 3, 4, 2, 3, 4], amp = 10;
  const plane = (k) => Float32Array.from(centers, (c, i) => amp * Math.exp(-0.5 * ((wave[k] - c) / sig[i]) ** 2));
  const m = momentMaps(plane, W, H, wave);
  for (let i = 0; i < W * H; i++) {
    assert.ok(Math.abs(m.m0[i] - amp * sig[i] * Math.sqrt(2 * Math.PI)) < 0.05, `m0 ${i}`);
    assert.ok(Math.abs(m.m1[i] - centers[i]) < 0.01, `m1 ${i}`);
    assert.ok(Math.abs(m.m2[i] - sig[i]) < 0.02, `m2 ${i}`);
  }
  const clipped = momentMaps(() => new Float32Array(W * H).fill(1), W, H, wave, { threshold: 2 });
  assert.ok(Number.isNaN(clipped.m1[0]) && clipped.m0[0] === 0);
});

test('Gaussian fit maps (from Mira MX): the center at each spaxel, blank where there is no line', async () => {
  const { fitMaps } = await import('../js/cube.js');
  const W = 6, H = 4, n = 60, wave = Float64Array.from({ length: n }, (_, k) => 6540 + k);
  const center = (i) => 6565 + (i % W) * 1.5; // a velocity gradient across the field
  const plane = (k) => Float32Array.from({ length: W * H }, (_, i) => (i === 0 ? 0.01 * Math.sin(k * 7) : 2 + 10 * Math.exp(-0.5 * ((wave[k] - center(i)) / 2) ** 2) + 0.05 * Math.sin(k * 3 + i)));
  const m = await fitMaps(plane, W, H, wave, { threshold: 1 });
  assert.ok(Number.isNaN(m.center[0]), 'no line: blank');
  for (let i = 1; i < W * H; i++) {
    assert.ok(Math.abs(m.center[i] - center(i)) < 0.05, `center ${i}: ${m.center[i]}`);
    assert.ok(Math.abs(m.fwhm[i] - 2 * 2.3548) < 0.1, `fwhm ${i}: ${m.fwhm[i]}`);
    assert.ok(Math.abs(m.peak[i] - 10) < 0.2 && m.centerErr[i] > 0 && m.centerErr[i] < 0.05);
  }
  assert.equal(m.fitted, W * H - 1);
});
