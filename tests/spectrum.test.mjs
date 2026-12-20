/**
 * Unit tests for reading spectra (run: npm test).
 * Each test builds a small FITS file in memory with js/fits-hdu-writer.js, so
 * they also check that writer; the last tests read the files in samples/.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseFITS } from '../js/fits-parser.js';
import { imageHDU, binTableHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import {
  findSpectra, readSpectrum, read2DFrame, wavelengthAxis, normalizeUnit, pickSpectrumColumns,
  spatialProfile, quickAperture, sumExtract, dispersionAxis,
} from '../js/spectrum.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} ≉ ${b}`);
const fitsOf = (hdus) => parseFITS(writeFITSFile(hdus));
const ramp = (n, f = (i) => i) => Float32Array.from({ length: n }, (_, i) => f(i));

test('normalizeUnit tidies common wavelength units', () => {
  assert.equal(normalizeUnit('Angstrom'), 'Å');
  assert.equal(normalizeUnit('angstroms'), 'Å');
  assert.equal(normalizeUnit('nm'), 'nm');
  assert.equal(normalizeUnit('micron'), 'µm');
  assert.equal(normalizeUnit('erg/cm2/s/A'), 'erg/cm2/s/A');
});

test('linear wavelength scale from CRVAL1 / CDELT1 / CRPIX1', () => {
  const { hdus } = fitsOf([imageHDU({ data: ramp(10), axes: [10], cards: [['CRVAL1', 5000], ['CDELT1', 2], ['CRPIX1', 3], ['CUNIT1', 'Angstrom']] })]);
  const a = wavelengthAxis(hdus[0].header, 10);
  assert.equal(a.scale, 'linear');
  assert.equal(a.unit, 'Å');
  close(a.values[2], 5000); // pixel 3 (1-based) is the reference
  close(a.values[0], 4996);
  close(a.values[9], 5014);
});

test('CD1_1 stands in for CDELT1', () => {
  const { hdus } = fitsOf([imageHDU({ data: ramp(4), axes: [4], cards: [['CRVAL1', 100], ['CD1_1', 0.5]] })]);
  close(wavelengthAxis(hdus[0].header, 4).values[3], 101.5);
});

test('IRAF DC-FLAG = 1 gives a log10 wavelength scale', () => {
  const { hdus } = fitsOf([imageHDU({ data: ramp(5), axes: [5], cards: [['CRVAL1', 3.6], ['CDELT1', 0.001], ['DC-FLAG', 1]] })]);
  const a = wavelengthAxis(hdus[0].header, 5);
  assert.equal(a.scale, 'log');
  close(a.values[0], 10 ** 3.6);
  close(a.values[4], 10 ** 3.604);
});

test('WAVE-LOG follows FITS WCS Paper III', () => {
  const { hdus } = fitsOf([imageHDU({ data: ramp(3), axes: [3], cards: [['CTYPE1', 'WAVE-LOG'], ['CRVAL1', 5000], ['CDELT1', 1], ['CRPIX1', 1]] })]);
  const a = wavelengthAxis(hdus[0].header, 3);
  close(a.values[0], 5000);
  close(a.values[2], 5000 * Math.exp(2 / 5000));
});

test('SDSS COEFF0 / COEFF1', () => {
  const { hdus } = fitsOf([imageHDU({ data: ramp(3), axes: [3], cards: [['COEFF0', 3.5], ['COEFF1', 1e-4]] })]);
  const a = wavelengthAxis(hdus[0].header, 3);
  close(a.values[0], 10 ** 3.5);
  close(a.values[2], 10 ** 3.5002);
});

test('no wavelength keywords gives 1-based pixel numbers', () => {
  const { hdus } = fitsOf([imageHDU({ data: ramp(3), axes: [3] })]);
  const a = wavelengthAxis(hdus[0].header, 3);
  assert.equal(a.scale, 'pixel');
  assert.deepEqual(Array.from(a.values), [1, 2, 3]);
});

test('a 1-D image is found and read with its flux', () => {
  const fits = fitsOf([imageHDU({ data: ramp(50, (i) => i * 2), axes: [50], cards: [['OBJECT', 'Vega'], ['CRVAL1', 4000], ['CDELT1', 1], ['BUNIT', 'ADU']] })]);
  const found = findSpectra(fits);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, '1d');
  const s = readSpectrum(fits, found[0]);
  assert.equal(s.name, 'Vega');
  assert.equal(s.flux.length, 50);
  assert.equal(s.flux[10], 20);
  close(s.wave[10], 4010);
  assert.equal(s.fluxUnit, 'ADU');
});

test('NAXIS1 × 1 counts as 1-D', () => {
  const fits = fitsOf([imageHDU({ data: ramp(20), axes: [20, 1] })]);
  assert.equal(findSpectra(fits)[0].kind, '1d');
});

test('equispec bands are listed by BANDID', () => {
  const n = 8;
  const fits = fitsOf([imageHDU({ data: ramp(n * 3, (i) => Math.floor(i / n)), axes: [n, 1, 3], cards: [['BANDID1', 'spectrum - x'], ['BANDID2', 'raw - y'], ['BANDID3', 'sigma - z']] })]);
  const found = findSpectra(fits);
  assert.deepEqual(found.map((f) => f.kind), ['band', 'band', 'band']);
  assert.match(found[2].label, /sigma/);
  assert.equal(readSpectrum(fits, found[2]).flux[0], 2);
});

test('a short stack of rows is several 1-D spectra; a tall image is a 2-D frame', () => {
  const stack = fitsOf([imageHDU({ data: ramp(100 * 3, (i) => Math.floor(i / 100)), axes: [100, 3] })]);
  const rows = findSpectra(stack);
  assert.equal(rows.length, 3);
  assert.equal(readSpectrum(stack, rows[1]).flux[5], 1);

  const frame = fitsOf([imageHDU({ data: ramp(64 * 32), axes: [64, 32] })]);
  const f = findSpectra(frame);
  assert.equal(f.length, 1);
  assert.equal(f[0].kind, '2d');
});

test('dispersion axis: DISPAXIS, else a wavelength CTYPE, else the longer axis', () => {
  assert.equal(dispersionAxis(fitsOf([imageHDU({ data: ramp(40 * 80), axes: [40, 80], cards: [['DISPAXIS', 1]] })]).hdus[0]), 1);
  assert.equal(dispersionAxis(fitsOf([imageHDU({ data: ramp(80 * 40), axes: [80, 40], cards: [['CTYPE2', 'WAVE']] })]).hdus[0]), 2);
  assert.equal(dispersionAxis(fitsOf([imageHDU({ data: ramp(40 * 80), axes: [40, 80] })]).hdus[0]), 2);
});

test('a table with wavelength, flux and error columns', () => {
  const wave = [6000, 6001.5, 6003.5, 6004];
  const fits = fitsOf([
    imageHDU({ data: null, cards: [['OBJECT', 'Star']] }),
    binTableHDU({ extname: 'SPEC', columns: [
      { name: 'lambda', unit: 'nm', data: wave },
      { name: 'flux', format: 'E', data: [1, 2, 3, 4] },
      { name: 'sigma', format: 'E', data: [0.1, 0.1, 0.2, 0.2] },
    ] }),
  ]);
  const [src] = findSpectra(fits);
  assert.equal(src.kind, 'table');
  const s = readSpectrum(fits, src);
  assert.deepEqual(Array.from(s.wave), wave);
  assert.equal(s.waveUnit, 'nm');
  assert.equal(s.scale, 'tabulated');
  close(s.error[2], 0.2);
  assert.equal(s.name, 'Star'); // OBJECT from the primary header
});

test('inverse variance becomes a 1-σ error; loglam becomes wavelength', () => {
  const fits = fitsOf([
    imageHDU({ data: null }),
    binTableHDU({ columns: [
      { name: 'loglam', data: [3.6, 3.7] },
      { name: 'flux', data: [5, 6] },
      { name: 'ivar', data: [4, 0] },
    ] }),
  ]);
  const s = readSpectrum(fits, findSpectra(fits)[0]);
  close(s.wave[0], 10 ** 3.6);
  close(s.error[0], 0.5);
  assert.ok(Number.isNaN(s.error[1]));
});

test('a catalog table is not taken for a spectrum', () => {
  const fits = fitsOf([imageHDU({ data: null }), binTableHDU({ columns: [{ name: 'RA', data: [1, 2] }, { name: 'DEC', data: [3, 4] }] })]);
  assert.equal(findSpectra(fits).length, 0);
});

test('array columns: each row is one spectrum', () => {
  const fits = fitsOf([
    imageHDU({ data: null }),
    binTableHDU({ columns: [
      { name: 'WAVELENGTH', repeat: 3, unit: 'Angstrom', data: [[1, 2, 3], [4, 5, 6]] },
      { name: 'FLUX', repeat: 3, format: 'E', data: [[10, 20, 30], [40, 50, 60]] },
    ] }),
  ]);
  const found = findSpectra(fits);
  assert.deepEqual(found.map((f) => f.kind), ['table-row', 'table-row']);
  const s = readSpectrum(fits, found[1]);
  assert.deepEqual(Array.from(s.wave), [4, 5, 6]);
  assert.deepEqual(Array.from(s.flux), [40, 50, 60]);
});

test('pickSpectrumColumns falls back to a wavelength unit', () => {
  const cols = [
    { index: 0, name: 'X1', unit: 'Angstrom' },
    { index: 1, name: 'F', unit: '' },
  ];
  assert.deepEqual(pickSpectrumColumns(cols), { wave: 0, flux: 1, error: -1, ivar: -1 });
});

test('2-D frame: spatial profile, quick aperture and summed extraction', () => {
  const W = 50, H = 40;
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = 10 + (Math.abs(y - 20) <= 1 ? 100 : 0);
  const fits = fitsOf([imageHDU({ data, axes: [W, H], cards: [['DISPAXIS', 1], ['CRVAL1', 5000], ['CDELT1', 2]] })]);
  const frame = read2DFrame(fits, findSpectra(fits)[0]);
  assert.equal(frame.dispAxis, 1);
  close(frame.wave.values[1], 5002);
  const prof = spatialProfile(frame);
  assert.equal(prof.length, H);
  assert.equal(prof[20], 110);
  const ap = quickAperture(prof);
  assert.deepEqual([ap.lo, ap.hi, ap.peak], [19, 21, 19]);
  const ex = sumExtract(frame, ap.lo, ap.hi);
  assert.equal(ex.length, W);
  assert.equal(ex[0], 330);
});

test('every sample file opens and holds what its name says', () => {
  const expect = {
    'spectrum-linear.fits': ['1d'], 'spectrum-loglinear.fits': ['1d'], 'spectrum-table.fits': ['table'],
    'spectrum-segments.fits': ['table-row', 'table-row'], 'spectrum-bands.fits': ['band', 'band', 'band', 'band'],
    'spectrum-rows.fits': Array(16).fill('row'),
    'longslit-raw.fits': ['2d'], 'arc-raw.fits': ['2d'], 'arc-raw-2.fits': ['2d'], 'arc-raw-3.fits': ['2d'],
  };
  for (const [name, kinds] of Object.entries(expect)) {
    const file = path.join(root, 'samples', name);
    if (!fs.existsSync(file)) continue; // run `npm run samples` to make them
    const b = fs.readFileSync(file);
    const fits = parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    const found = findSpectra(fits);
    assert.deepEqual(found.map((f) => f.kind), kinds, name);
    for (const f of found) {
      if (f.kind === '2d') continue;
      const s = readSpectrum(fits, f, name);
      assert.ok(s.flux.some(Number.isFinite), name);
      assert.equal(s.wave.length, s.flux.length, name);
    }
  }
  const b = fs.readFileSync(path.join(root, 'samples', 'spectrum-loglinear.fits'));
  const s = readSpectrum(parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), { hdu: 0, kind: '1d', id: 'h0', label: '', length: 0 });
  close(s.wave[0], 3600, 1e-9);
  assert.equal(s.scale, 'log');
});

// ---------------------------------------------------------------------------
// Smoothing and saving (step 2)

import { smooth, oddWidth } from '../js/smooth.js';
import { spectrumToCSV, spectrumToFITS, isEvenlySpaced, fitsUnit, safeFileName } from '../js/export.js';

test('oddWidth rounds to an odd number of at least 3', () => {
  assert.deepEqual([1, 3, 4, 5.4, 6].map(oddWidth), [3, 3, 5, 5, 7]);
});

test('boxcar averages the window and carries the errors', () => {
  const y = [0, 0, 3, 0, 0];
  const { flux, error } = smooth(y, [1, 1, 1, 1, 1], { method: 'boxcar', width: 3 });
  assert.deepEqual(Array.from(flux), [0, 1, 1, 1, 0]);
  close(error[2], Math.sqrt(3) / 3);
  close(error[0], Math.sqrt(2) / 2); // only two points at the edge
});

test('Gaussian smoothing keeps the total flux of a spike', () => {
  const y = new Float64Array(41); y[20] = 1;
  const { flux } = smooth(y, null, { method: 'gaussian', width: 4 });
  close(flux.reduce((a, b) => a + b, 0), 1, 1e-3);
  assert.ok(flux[20] < 1 && flux[20] > 0.2);
  assert.ok(flux[19] === flux[21]);
});

test('Savitzky–Golay leaves a quadratic unchanged (order 2), even at the ends', () => {
  const y = Array.from({ length: 30 }, (_, i) => 0.5 * i * i - 3 * i + 2);
  const { flux } = smooth(y, null, { method: 'savgol', width: 7, order: 2 });
  for (let i = 0; i < y.length; i++) close(flux[i], y[i], 1e-8);
});

test('median removes a single hot pixel', () => {
  const { flux } = smooth([1, 1, 1, 100, 1, 1, 1], null, { method: 'median', width: 3 });
  assert.equal(flux[3], 1);
});

test('blank points stay blank and are left out of neighbours', () => {
  const { flux } = smooth([2, NaN, 4], null, { method: 'boxcar', width: 3 });
  assert.ok(Number.isNaN(flux[1]));
  assert.equal(flux[0], 2);
  assert.equal(flux[2], 4);
});

test('isEvenlySpaced', () => {
  assert.ok(isEvenlySpaced(Float64Array.from({ length: 100 }, (_, i) => 4000 + 0.1 * i)));
  assert.ok(!isEvenlySpaced([1, 2, 4]));
  assert.ok(!isEvenlySpaced(Float64Array.from({ length: 10 }, (_, i) => 10 ** (3.6 + 1e-3 * i))));
});

test('fitsUnit and safeFileName', () => {
  assert.equal(fitsUnit('Å'), 'Angstrom');
  assert.equal(safeFileName('NGC 1068 [rows 3–9] (smoothed)', 'csv'), 'NGC_1068_smoothed.csv');
});

const spec = (wave, flux, error = null) => ({
  name: 'Test star', wave: Float64Array.from(wave), flux: Float64Array.from(flux), error: error && Float64Array.from(error),
  waveUnit: 'Å', waveLabel: 'Wavelength', fluxUnit: 'ADU', scale: 'linear', header: null, source: null, description: '',
});

test('CSV has a commented header and one row per point', () => {
  const text = spectrumToCSV(spec([1, 2], [3, NaN], [0.1, 0.2]), { note: 'Smoothed: x' });
  const lines = text.trim().split('\n');
  assert.equal(lines[0], '# Test star');
  assert.equal(lines[1], '# Smoothed: x');
  assert.equal(lines[3], 'wavelength,flux,error');
  assert.equal(lines[5], '2,,0.2');
});

test('an evenly spaced spectrum saves as a 1-D image that reads back the same', () => {
  const wave = Array.from({ length: 20 }, (_, i) => 5000 + 0.5 * i);
  const flux = wave.map((w) => w / 1000);
  const fits = parseFITS(spectrumToFITS(spec(wave, flux, flux.map(() => 0.25)), { history: ['Smoothed: boxcar'] }));
  assert.equal(fits.hdus.length, 2);
  assert.equal(fits.hdus[1].name, 'ERROR');
  const [src] = findSpectra(fits);
  assert.equal(src.kind, '1d');
  const s = readSpectrum(fits, src);
  close(s.wave[7], wave[7]);
  close(s.flux[7], flux[7], 1e-6);
  assert.equal(s.waveUnit, 'Å');
  assert.equal(s.name, 'Test star');
  assert.match(fits.hdus[0].header.toString(), /HISTORY Smoothed: boxcar/);
});

test('an unevenly spaced spectrum saves as a table that reads back the same', () => {
  const wave = [4000, 4001, 4003, 4006];
  const fits = parseFITS(spectrumToFITS(spec(wave, [1, 2, 3, 4], [0.1, 0.1, 0.1, 0.1])));
  const [src] = findSpectra(fits);
  assert.equal(src.kind, 'table');
  const s = readSpectrum(fits, src);
  assert.deepEqual(Array.from(s.wave), wave);
  close(s.error[3], 0.1);
});

// ---------------------------------------------------------------------------
// Extraction and wavelength calibration (step 3)

import { polyfit } from '../js/polyfit.js';
import { traceSpectrum, extractSpectrum, flatTrace, detectorFromHeader } from '../js/extract.js';
import { findLines, autoIdentify, fitSolution, solutionWaves, matchLines, resampleLinear, evenGrid, traceArcLines, fitSolution2D, evaluate2D, waves2D, tiltPixels } from '../js/wavecal.js';
import { LINE_LISTS } from '../js/linelists.js';

test('polyfit recovers a cubic and rejects an outlier', () => {
  const x = Array.from({ length: 40 }, (_, i) => i * 10);
  const f = (v) => 3 - 0.02 * v + 1e-4 * v * v - 1e-7 * v ** 3;
  const y = x.map(f);
  y[17] += 50;
  const fit = polyfit(x, y, 3, { reject: 3 });
  assert.equal(fit.used[17], false);
  for (const v of [0, 123, 390]) close(fit.evaluate(v), f(v), 1e-8);
});

/** A small frame: a Gaussian source along a tilted trace, flat sky, no noise. */
function synthFrame({ W = 200, H = 60, amp = 1000, sigma = 1.5, sky = 100, y0 = 25, slope = 0.02 } = {}) {
  const data = new Float32Array(W * H);
  for (let x = 0; x < W; x++) {
    const c = y0 + slope * x;
    for (let y = 0; y < H; y++) {
      // pixel-integrated Gaussian, so the true total per column is `amp`
      const erf = (z) => { const t = 1 / (1 + 0.3275911 * Math.abs(z)); const r = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z); return z >= 0 ? r : -r; };
      const cdf = (v) => 0.5 * (1 + erf((v - c) / (sigma * Math.SQRT2)));
      data[y * W + x] = sky + amp * (cdf(y + 0.5) - cdf(y - 0.5));
    }
  }
  return { data, width: W, height: H, dispAxis: 1, wave: { values: Float64Array.from({ length: W }, (_, i) => i + 1) }, header: null };
}

test('traceSpectrum follows a tilted spectrum', () => {
  const f = synthFrame();
  const t = traceSpectrum(f, { center: 26, halfWidth: 5, order: 1 });
  for (const d of [0, 100, 199]) close(t.center[d], 25 + 0.02 * d, 0.02);
});

test('sum and optimal extraction recover the flux and remove the sky', () => {
  const f = synthFrame();
  const t = traceSpectrum(f, { center: 26, halfWidth: 5, order: 1 });
  for (const method of ['sum', 'optimal']) {
    const e = extractSpectrum(f, t.center, { lower: 6, upper: 6, sky: 'median', skyInner: 10, skyOuter: 20, method, gain: 2, readNoise: 4 });
    for (const d of [10, 100, 190]) close(e.flux[d], 1000, 0.005);
    close(e.sky[50], 1200, 1e-6); // 100 per pixel × 12 pixels
    assert.ok(e.error[50] > 0);
  }
});

test('optimal extraction rejects a cosmic ray that a sum keeps', () => {
  const f = synthFrame();
  const t = flatTrace(f, 25 + 0.02 * 80);
  f.data[26 * f.width + 80] += 5000;
  const sum = extractSpectrum(f, t.center, { lower: 6, upper: 6, sky: 'median', skyInner: 10, skyOuter: 20, method: 'sum', gain: 1, readNoise: 5 });
  const opt = extractSpectrum(f, t.center, { lower: 6, upper: 6, sky: 'median', skyInner: 10, skyOuter: 20, method: 'optimal', gain: 1, readNoise: 5 });
  assert.ok(sum.flux[80] > 5500);
  close(opt.flux[80], 1000, 0.05);
  assert.ok(opt.rejected >= 1);
});

test('detectorFromHeader reads GAIN / RDNOISE / BIASLEV with fallbacks', () => {
  const { hdus } = fitsOf([imageHDU({ data: ramp(4), axes: [4], cards: [['GAIN', 1.8], ['RDNOISE', 6.5]] })]);
  assert.deepEqual(detectorFromHeader(hdus[0].header), { gain: 1.8, readNoise: 6.5, bias: 0 });
});

test('findLines finds Gaussian lines to a small fraction of a pixel', () => {
  const pos = [50.3, 120.75, 300.1];
  const y = Float64Array.from({ length: 400 }, (_, i) => 10 + pos.reduce((s, p) => s + 500 * Math.exp(-0.5 * ((i - p) / 1.4) ** 2), 0));
  const peaks = findLines(y);
  assert.equal(peaks.length, 3);
  peaks.forEach((p, k) => close(p.pix, pos[k], 0.02));
});

test('matchLines pairs each line with at most one peak', () => {
  const ids = matchLines([{ pix: 10 }, { pix: 10.4 }, { pix: 30 }], [[110, 'a'], [130, 'b']], (x) => 100 + x, 2);
  assert.deepEqual(ids.map((l) => [l.pix, l.wave]), [[10, 110], [30, 130]]);
});

test('the sample arc calibrates itself (rms under 0.05 Å) with no starting guess', () => {
  const file = path.join(root, 'samples', 'arc-raw.fits');
  if (!fs.existsSync(file)) return;
  const b = fs.readFileSync(file);
  const fits = parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  const frame = read2DFrame(fits, findSpectra(fits)[0]);
  const ex = extractSpectrum(frame, flatTrace(frame, 128).center, { lower: 120, upper: 120, sky: 'none' });
  const ids = autoIdentify(findLines(ex.flux), LINE_LISTS.henehg.lines, 1024, { order: 3 });
  assert.ok(ids.length >= 20, `${ids.length} lines`);
  const sol = fitSolution(ids, 3, 1024);
  assert.ok(sol.rms < 0.05, `rms ${sol.rms}`);
  // The lines tilt along the slit: a whole-slit solution is right near the middle row only
  const disp = (x) => 4500 + 2.2 * x + 1.5e-5 * x * x, SHIFT = (y) => 0.015 * (y - 128) + 4e-5 * (y - 128) ** 2;
  const w = solutionWaves(sol);
  for (const x of [0, 400, 1023]) close(w[x], disp(x), 0.25 / 6000);
  assert.ok(Math.abs(w[400] - disp(400 - SHIFT(200))) > 2, 'the 1-D solution is off at row 200');
});

test('long-slit arc: lines followed along the slit give λ(column, row)', () => {
  const file = path.join(root, 'samples', 'arc-raw.fits');
  if (!fs.existsSync(file)) return;
  const b = fs.readFileSync(file);
  const fits = parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  const frame = read2DFrame(fits, findSpectra(fits)[0]);
  const ex = extractSpectrum(frame, flatTrace(frame, 128).center, { lower: 128, upper: 128, sky: 'none' });
  const sol = fitSolution(autoIdentify(findLines(ex.flux), LINE_LISTS.henehg.lines, 1024, { order: 3 }), 3, 1024);
  const points = traceArcLines(frame, sol.lines.filter((l) => l.used));
  assert.ok(points.length > 300, `${points.length} points`);
  const s2 = fitSolution2D(points, 3, 2, 1024, 256, { minResidual: 0.2 });
  assert.ok(s2.nLines >= 20 && s2.rms < 0.3, `${s2.nLines} lines, rms ${s2.rms}`);
  const disp = (x) => 4500 + 2.2 * x + 1.5e-5 * x * x, SHIFT = (y) => 0.015 * (y - 128) + 4e-5 * (y - 128) ** 2;
  for (const y of [15, 60, 128, 200, 240]) for (const x of [0, 400, 1023]) close(evaluate2D(s2, x, y), disp(x - SHIFT(y)), 0.15 / 6000);
  close(tiltPixels(s2), SHIFT(255) - SHIFT(0), 0.05);
  // A spectrum along a drifting trace gets the wavelengths of its own rows
  const center = Float64Array.from({ length: 1024 }, (_, d) => 190 + 0.01 * (d - 512));
  const w = waves2D(s2, center);
  for (const x of [10, 512, 1000]) close(w[x], disp(x - SHIFT(center[x])), 0.15 / 6000);
  assert.equal(fitSolution2D(points.slice(0, 3), 3, 2, 1024, 256), null);
});

test('resampleLinear onto an even grid', () => {
  const wave = [0, 1, 3, 6], flux = [0, 1, 3, 6];
  const r = resampleLinear(wave, flux, null, evenGrid(wave));
  assert.deepEqual(Array.from(r.wave), [0, 2, 4, 6]);
  assert.deepEqual(Array.from(r.flux), [0, 2, 4, 6]);
});

// ---------------------------------------------------------------------------
// Step 4: continuum and line measurement

import { fitContinuum, measureLine, fitGaussian, velocity, estimateNoise } from '../js/measure.js';

/** A seeded normal deviate generator, so the tests are repeatable. */
function gaussRand(seed = 1) {
  let s = seed >>> 0;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) + 0.5) / 4294967296;
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

const gaussLine = (w, amp, c, fwhm) => amp * Math.exp(-0.5 * ((w - c) / (fwhm / 2.35482)) ** 2);

test('fitContinuum follows a curved continuum under absorption lines (polynomial and spline)', () => {
  const n = 2000, rnd = gaussRand(3);
  const wave = Float64Array.from({ length: n }, (_, i) => 4000 + i);
  const cont = Float64Array.from(wave, (w) => 100 + 0.02 * (w - 5000) - 1e-5 * (w - 5000) ** 2);
  const flux = Float64Array.from(wave, (w, i) => cont[i] - gaussLine(w, 40, 4861, 20) - gaussLine(w, 30, 4340, 15) - gaussLine(w, 50, 5500, 8) + 0.5 * rnd());
  for (const method of ['poly', 'spline']) {
    const { continuum, used } = fitContinuum(wave, flux, { method, order: method === 'poly' ? 3 : 6 });
    let worst = 0;
    for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(continuum[i] - cont[i]));
    assert.ok(worst < 1.0, `${method}: worst continuum error ${worst}`);
    assert.equal(used[861], false, `${method}: the Hβ core is rejected`);
  }
  // Regions: fitting only line-free stretches gives the same answer
  const { continuum } = fitContinuum(wave, flux, { order: 3, regions: [[4000, 4250], [4450, 4800], [4950, 5450], [5560, 6000]] });
  assert.ok(Math.abs(continuum[861] - cont[861]) < 0.5);
});

test('measureLine recovers center, FWHM, flux and EW of an emission and an absorption line', () => {
  const n = 600, rnd = gaussRand(7);
  const wave = Float64Array.from({ length: n }, (_, i) => 6400 + 0.5 * i);
  const noise = 0.2;
  // Emission: 20 above a continuum of 10, FWHM 4 Å, at 6563.0 → flux 20·σ√2π
  const flux = Float64Array.from(wave, (w) => 10 + gaussLine(w, 20, 6563, 4) - gaussLine(w, 5, 6600, 3) + noise * rnd());
  const error = new Float64Array(n).fill(noise);
  const trueFlux = 20 * (4 / 2.35482) * Math.sqrt(2 * Math.PI);
  const em = measureLine(wave, flux, error, null, 6550, 6576);
  assert.equal(em.kind, 'emission');
  close(em.center, 6563, 0.05 / 6563);
  close(em.fwhm, 4, 0.05);
  close(em.flux, trueFlux, 0.03);
  close(em.ew, -trueFlux / 10, 0.03);
  assert.ok(em.fluxErr > 0 && em.fluxErr < 2);
  const g = em.gauss;
  assert.ok(Math.abs(g.center - 6563) < 3 * g.centerErr + 0.01, `center ${g.center} ± ${g.centerErr}`);
  assert.ok(Math.abs(g.fwhm - 4) < 3 * g.fwhmErr + 0.01, `fwhm ${g.fwhm} ± ${g.fwhmErr}`);
  assert.ok(Math.abs(g.flux - trueFlux) < 3 * g.fluxErr + 0.05, `flux ${g.flux} ± ${g.fluxErr}`);
  assert.ok(g.chi2r > 0.5 && g.chi2r < 1.6, `chi2r ${g.chi2r}`);

  // Absorption against a given continuum: EW = 5·σ√2π / 10
  const contArr = new Float64Array(n).fill(10);
  const ab = measureLine(wave, flux, error, contArr, 6590, 6610);
  assert.equal(ab.kind, 'absorption');
  close(ab.center, 6600, 0.1 / 6600);
  const trueEW = (5 * (3 / 2.35482) * Math.sqrt(2 * Math.PI)) / 10;
  assert.ok(Math.abs(ab.ew - trueEW) < 3 * ab.ewErr, `EW ${ab.ew} ± ${ab.ewErr}`);
  assert.ok(Math.abs(ab.gauss.ew - trueEW) < 3 * ab.gauss.ewErr, `Gaussian EW ${ab.gauss.ew} ± ${ab.gauss.ewErr}`);
});

test('without errors in the file, the noise is estimated and the direct flux and EW errors match the scatter', () => {
  const n = 600, noise = 0.2, trueSigma = 3 / 2.35482;
  const wave = Float64Array.from({ length: n }, (_, i) => 6400 + 0.5 * i);
  const ews = [], errs = [], noises = [];
  for (let seed = 1; seed <= 200; seed++) {
    const rnd = gaussRand(seed);
    const flux = Float64Array.from(wave, (w) => 10 - gaussLine(w, 5, 6600, 3) + noise * rnd());
    const m = measureLine(wave, flux, null, new Float64Array(n).fill(10), 6590, 6610);
    ews.push(m.ew); errs.push(m.ewErr); noises.push(m.noise);
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const sd = Math.sqrt(mean(ews.map((v) => (v - mean(ews)) ** 2)));
  close(mean(noises), noise, 0.08);
  close(mean(errs), sd, 0.2);
  close(mean(ews), (5 * trueSigma * Math.sqrt(2 * Math.PI)) / 10, 0.02);
  // With errors in the file, nothing is estimated
  const m = measureLine(wave, Float64Array.from(wave, () => 10), new Float64Array(n).fill(0.1), null, 6590, 6610);
  assert.ok(Number.isNaN(m.noise));
  assert.ok(Number.isNaN(estimateNoise(new Float64Array(8), 2, 5)));
});

test('fitGaussian works without errors and measureLine refuses a window with too few points', () => {
  const x = Array.from({ length: 41 }, (_, i) => i - 20);
  const y = x.map((v) => 3 * Math.exp(-0.5 * ((v - 1.3) / 2.5) ** 2) + 0.2);
  const g = fitGaussian(x, y, x.map(() => NaN), { amp: 2, center: 0, sigma: 3 }, NaN, { fitOffset: true });
  const g0 = fitGaussian(x, y.map((v) => v - 0.2), x.map(() => NaN), { amp: 2, center: 0, sigma: 3 });
  close(g0.amp, 3, 1e-5); close(g0.sigma, 2.5, 1e-5); assert.equal(g0.offset, 0);
  close(g.amp, 3, 1e-5); close(g.center, 1.3, 1e-5); close(g.sigma, 2.5, 1e-5); close(g.offset, 0.2, 1e-5);
  assert.equal(measureLine([1, 2, 3, 4], [1, 2, 1, 1], null, null, 1.5, 2.5), null);
  close(velocity(6563.0 * 1.001, 6563.0), 299.792458, 1e-9);
});

test('centroid: finds the line near the cursor, by moments and by a Gaussian fit', async () => {
  const { findLineCentroid } = await import('../js/centroid.js');
  const n = 400;
  const wave = Float64Array.from({ length: n }, (_, i) => 5000 + 0.5 * i);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const flux = wave.map((w) => 10 + 0.002 * (w - 5000) + 8 * Math.exp(-0.5 * ((w - 5080.3) / 1.2) ** 2) - 4 * Math.exp(-0.5 * ((w - 5150) / 1.5) ** 2) + 0.2 * rnd());
  const m = findLineCentroid(wave, flux, null, 5079, { method: 'moments' });
  assert.ok(m.ok, m.reason);
  assert.ok(Math.abs(m.center - 5080.3) < 0.1, `moments center ${m.center}`);
  assert.equal(m.kind, 'emission');
  assert.ok(m.autoBox && m.box >= 7);
  const g = findLineCentroid(wave, flux, null, 5082, { method: 'gaussian' });
  assert.equal(g.method, 'gaussian');
  assert.ok(Math.abs(g.center - 5080.3) < 0.05, `gaussian center ${g.center}`);
  assert.ok(Math.abs(g.fwhm - 2.8257) < 0.2, `fwhm ${g.fwhm}`);
  assert.ok(g.centerErr > 0 && g.centerErr < 0.1);
  assert.ok(Math.abs(g.pixel - 161.6) < 0.2, `pixel ${g.pixel}`);
  const a = findLineCentroid(wave, flux, null, 5151, { method: 'gaussian', box: 25 });
  assert.equal(a.kind, 'absorption');
  assert.ok(Math.abs(a.center - 5150) < 0.1, `absorption ${a.center}`);
  // Nothing but noise: no line
  const none = findLineCentroid(wave, flux, null, 5120, { box: 15, detect: 5 });
  assert.equal(none.ok, false);
  assert.equal(findLineCentroid(wave, flux, null, 4000), null);
});

test('profiles: the Voigt function, and each fitting model recovers a line of its own shape', async () => {
  const { voigt, voigtFwhm, fitProfile, FIT_MODELS } = await import('../js/profiles.js');
  // The Voigt profile has unit area, and its FWHM matches the approximation
  for (const [s, g] of [[1, 0.01], [1, 1], [2, 0.3]]) {
    let I = 0; for (let x = -300; x <= 300; x += 0.005) I += voigt(x, s, g) * 0.005;
    assert.ok(Math.abs(I - 1) < 0.005, `area ${I}`);
    const pk = voigt(0, s, g); let x = 0; while (voigt(x, s, g) > pk / 2) x += 1e-4;
    assert.ok(Math.abs(2 * x - voigtFwhm(s, g)) < 0.002 * voigtFwhm(s, g));
  }
  let seed = 11;
  const rnd = () => { let t = 0; for (let i = 0; i < 12; i++) { seed = (seed * 16807) % 2147483647; t += seed / 2147483647; } return t - 6; };
  const x = Array.from({ length: 201 }, (_, i) => 4800 + i * 0.5);
  const err = x.map(() => 0.05);
  const H3 = (w) => (2 * Math.SQRT2 * w ** 3 - 3 * Math.SQRT2 * w) / Math.sqrt(6), H4 = (w) => (4 * w ** 4 - 12 * w * w + 3) / Math.sqrt(24);
  const truth = {
    gaussian: (v) => -5 * Math.exp(-0.5 * ((v - 4850) / 3) ** 2),
    lorentzian: (v) => -5 / (1 + ((v - 4850) / 3) ** 2),
    voigt: (v) => -60 * voigt(v - 4850, 2, 1.5),
    pseudovoigt: (v) => { const d2 = ((v - 4850) / 6) ** 2; return -5 * (0.4 / (1 + 4 * d2) + 0.6 * Math.exp(-4 * Math.LN2 * d2)); },
    gausshermite: (v) => { const w = (v - 4850) / 3; return 5 * Math.exp(-w * w / 2) * (1 + 0.1 * H3(w) + 0.05 * H4(w)); },
    gauss2: (v) => 4 * Math.exp(-0.5 * ((v - 4845) / 2) ** 2) + 3 * Math.exp(-0.5 * ((v - 4856) / 2.5) ** 2),
    gauss3: (v) => [[4, 4835, 2], [3, 4848, 2.5], [2, 4862, 2]].reduce((s, [a, c, w]) => s + a * Math.exp(-0.5 * ((v - c) / w) ** 2), 0),
    gauss4: (v) => [[4, 4825, 2], [3, 4840, 2.5], [-2.5, 4855, 2], [2, 4870, 3]].reduce((s, [a, c, w]) => s + a * Math.exp(-0.5 * ((v - c) / w) ** 2), 0),
    gauss5: (v) => [[4, 4820, 2], [3, 4833, 2.5], [2, 4848, 2], [3.5, 4862, 3], [1.5, 4878, 2]].reduce((s, [a, c, w]) => s + a * Math.exp(-0.5 * ((v - c) / w) ** 2), 0),
    lorentz2: (v) => -4 / (1 + ((v - 4845) / 2) ** 2) - 3 / (1 + ((v - 4856) / 2.5) ** 2),
    voigt2: (v) => -40 * voigt(v - 4845, 1.5, 1) - 30 * voigt(v - 4856, 2, 1),
  };
  assert.deepEqual(Object.keys(FIT_MODELS), ['none', ...Object.keys(truth)]);
  for (const [model, f] of Object.entries(truth)) {
    const y = x.map((v) => f(v) + 0.05 * rnd());
    const pk = y.reduce((b, v, i) => (Math.abs(v) > Math.abs(y[b]) ? i : b), 0);
    let flux = 0; for (let v = 4700; v <= 5000; v += 0.01) flux += f(v) * 0.01;
    const fit = fitProfile(model, x, y, err, { amp: y[pk], center: x[pk], sigma: 3 }, 10);
    assert.ok(fit, model);
    assert.ok(fit.chi2r < 1.5, `${model} χ²ᵣ ${fit.chi2r}`);
    assert.ok(Math.abs(fit.flux - flux) < 4 * fit.fluxErr + 0.005 * Math.abs(flux), `${model} flux ${fit.flux} ± ${fit.fluxErr}, true ${flux}`);
    assert.ok(Math.abs(fit.ew + fit.flux / 10) < 1e-9);
  }
  // The two components of a blend are found
  const y2 = x.map((v) => truth.gauss2(v) + 0.05 * rnd());
  const two = fitProfile('gauss2', x, y2, err, { amp: 4, center: 4845, sigma: 2 });
  assert.ok(Math.abs(two.params[1] - 4845) < 0.1 && Math.abs(two.params[4] - 4856) < 0.1, two.params.join());
  // The double Lorentzian and double Voigt find their components too
  for (const [model, f, centers] of [['lorentz2', truth.lorentz2, [4845, 4856]], ['voigt2', truth.voigt2, [4845, 4856]]]) {
    const yy = x.map((v) => f(v) + 0.05 * rnd());
    const fit = fitProfile(model, x, yy, err, { amp: -4, center: 4845, sigma: 2 }, 10);
    assert.ok(fit && fit.components.every((c, i) => Math.abs(c.center - centers[i]) < 0.1), `${model} ${fit?.components.map((c) => c.center)}`);
    assert.ok(Math.abs(fit.components[0].ew + fit.components[1].ew - fit.ew) < 1e-6 && fit.components.every((c) => c.ew > 0 && c.ewErr > 0 && c.fwhm > 0));
  }
  // Each component gets its own flux and equivalent width, which add up to the blend's
  const two10 = fitProfile('gauss2', x, y2, err, { amp: 4, center: 4845, sigma: 2 }, 10);
  const [c1, c2] = two10.components;
  assert.ok(Math.abs(c1.flux - 4 * 2 * Math.sqrt(2 * Math.PI)) < 0.3 && Math.abs(c2.flux - 3 * 2.5 * Math.sqrt(2 * Math.PI)) < 0.3, `${c1.flux} ${c2.flux}`);
  assert.ok(Math.abs(c1.ew + c1.flux / 10) < 1e-9 && Math.abs(c1.ew + c2.ew - two10.ew) < 1e-6 && c1.ewErr > 0 && c2.ewErr > 0);
  assert.ok(two10.brief.every((b) => /EW/.test(b)) && two10.notes.every((s) => /EW/.test(s)));
  // Three to five Gaussians: each component found, bluest first, the fluxes adding up
  for (const [model, centers] of [['gauss3', [4835, 4848, 4862]], ['gauss4', [4825, 4840, 4855, 4870]], ['gauss5', [4820, 4833, 4848, 4862, 4878]]]) {
    const yy = x.map((v) => truth[model](v) + 0.05 * rnd());
    const pk = yy.reduce((b, v, i) => (Math.abs(v) > Math.abs(yy[b]) ? i : b), 0);
    const fit = fitProfile(model, x, yy, err, { amp: yy[pk], center: x[pk], sigma: 3 }, 10);
    assert.ok(fit && fit.components.length === centers.length, model);
    assert.ok(fit.components.every((c, i) => Math.abs(c.center - centers[i]) < 0.2), `${model} ${fit.components.map((c) => c.center.toFixed(2))}`);
    assert.ok(Math.abs(fit.components.reduce((t, c) => t + c.flux, 0) - fit.flux) < 1e-6 * Math.abs(fit.flux) + 1e-9);
  }
  // W50 and W20, model-free: for a Gaussian, 2.3548 σ and 3.5882 σ, emission or absorption
  for (const sign of [1, -1]) {
    const wm = measureLine(x, x.map((v) => 10 + sign * 5 * Math.exp(-0.5 * ((v - 4850) / 3) ** 2)), null, null, 4810, 4890, { gaussian: false });
    assert.ok(Math.abs(wm.w50.width - 2.3548 * 3) < 0.05 && Math.abs(wm.w20.width - 3.5882 * 3) < 0.05, `${wm.w50.width} ${wm.w20.width}`);
    assert.ok(Math.abs((wm.w50.lo + wm.w50.hi) / 2 - 4850) < 0.01);
  }
  // A line cut off by the window has no W20
  const cut = measureLine(x, x.map((v) => 10 + 5 * Math.exp(-0.5 * ((v - 4850) / 3) ** 2)), null, x.map(() => 10), 4846, 4890, { gaussian: false });
  assert.ok(Number.isNaN(cut.w20.width));
  // measureLine fits the models it is asked for
  const m = measureLine(x, x.map((v) => 10 + truth.voigt(v)), null, null, 4810, 4890, { models: ['voigt', 'lorentzian'] });
  assert.ok(Math.abs(m.fits.voigt.center - 4850) < 0.01 && m.fits.lorentzian && !('gaussian' in m.fits));
});

import { loess } from '../js/loess.js';

test('LOESS: exact for its degree, smooths noise, ignores outliers when robust, and fits a continuum', () => {
  const x = Array.from({ length: 200 }, (_, i) => i);
  // A parabola is reproduced exactly by degree 2, a line by degree 1
  const par = x.map((v) => 3 + 0.02 * v - 0.0004 * v * v);
  const f2 = loess(x, par, { q: 21, degree: 2 }).fit;
  assert.ok(f2.every((v, i) => Math.abs(v - par[i]) < 1e-9));
  const lin = x.map((v) => 1 + 0.5 * v);
  assert.ok(loess(x, lin, { q: 15, degree: 1 }).fit.every((v, i) => Math.abs(v - lin[i]) < 1e-9));
  // Noise is reduced, and the errors carried through shrink to match
  let seed = 3;
  const rnd = () => { let t = 0; for (let i = 0; i < 12; i++) { seed = (seed * 16807) % 2147483647; t += seed / 2147483647; } return t - 6; };
  const noisy = x.map(() => 10 + rnd());
  const { flux, error } = smooth(noisy, x.map(() => 1), { method: 'loess', width: 21, degree: 1 });
  const sd = (a) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); };
  assert.ok(sd(Array.from(flux)) < 0.45 && error[100] > 0.15 && error[100] < 0.4, `${sd(Array.from(flux))} ${error[100]}`);
  // A spike pulls the plain fit but not the robust one
  const spiky = lin.slice(); spiky[100] += 200;
  const plain = loess(x, spiky, { q: 15, degree: 1 }).fit, robust = loess(x, spiky, { q: 15, degree: 1, robust: 2 }).fit;
  assert.ok(Math.abs(plain[102] - lin[102]) > 5 && Math.abs(robust[102] - lin[102]) < 0.5, `${plain[102]} ${robust[102]}`);
  // As a continuum, with sigma clipping, it follows a curved continuum under absorption lines
  const wave = Array.from({ length: 1500 }, (_, i) => 4000 + i * 2);
  const cont = wave.map((w) => 100 + 30 * Math.sin((w - 4000) / 600));
  const fl = wave.map((w, i) => cont[i] * (1 - 0.5 * Math.exp(-0.5 * ((w - 5000) / 6) ** 2) - 0.4 * Math.exp(-0.5 * ((w - 6200) / 6) ** 2)) + 0.3 * rnd());
  const fitc = fitContinuum(wave, fl, { method: 'loess', span: 0.15, degree: 2 });
  const worst = Math.max(...fitc.continuum.map((c, i) => Math.abs(c - cont[i])));
  assert.ok(worst < 1, `worst ${worst}`);
});

test('robust LOESS continuum sags less under a crowded line forest', () => {
  let seed = 7; const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const wave = Array.from({ length: 1500 }, (_, i) => 4000 + i * 2);
  const cont = wave.map((w) => 100 + 30 * Math.sin((w - 4000) / 600));
  const lines = Array.from({ length: 120 }, () => [4000 + 3000 * (r() + 0.5), 0.1 + 0.5 * (r() + 0.5), 3 + 6 * (r() + 0.5)]);
  const fl = wave.map((w, i) => cont[i] * lines.reduce((p, [c, d, sg]) => p * (1 - d * Math.exp(-0.5 * ((w - c) / sg) ** 2)), 1) + 0.6 * r());
  const bias = (robust) => { const f = fitContinuum(wave, fl, { method: 'loess', span: 0.3, degree: 2, robust }); return f.continuum.reduce((s, c, i) => s + c - cont[i], 0) / wave.length; };
  const plain = bias(false), robust = bias(true);
  assert.ok(robust > plain && Math.abs(robust) < Math.abs(plain) / 2, `${plain} ${robust}`);
});

test('axes always get at least two ticks', async () => {
  const { niceTicks } = await import('../js/plot.js');
  for (const [lo, hi, n] of [[1050, 1990, 2], [3800, 7200, 3], [0.97, 1.01, 2], [1234, 1290, 2], [1e-15, 1.9e-15, 2], [5, 5.4, 2]]) {
    const t = niceTicks(lo, hi, n);
    assert.ok(t.ticks.length >= 2 && t.ticks.every((v) => v >= lo - 1e-12 && v <= hi + 1e-12), `${lo}-${hi}: ${t.ticks}`);
  }
});

test('CSV without heading information is the numbers only', async () => {
  const { spectrumToCSV } = await import('../js/export.js');
  const { measurementsToCSV } = await import('../js/measure.js');
  const s = { name: 'star', wave: [4000, 4002], flux: [1.5, 2], waveUnit: 'Angstrom', waveLabel: 'Wavelength', fluxUnit: 'ADU' };
  const withHead = spectrumToCSV(s, { note: 'smoothed' });
  assert.match(withHead, /^# star\n# smoothed\n/);
  assert.match(withHead, /\nwavelength,flux\n4000,1.5\n/);
  assert.equal(spectrumToCSV(s, { note: 'smoothed', heading: false }), '4000,1.5\n4002,2\n');
  const rows = [{ spectrum: 'star', waveUnit: 'Angstrom', m: { x0: 4850, x1: 4870, kind: 'absorption', continuum: 1, center: 4861, fwhm: 5, flux: -2, fluxErr: 0.1, ew: 2, ewErr: 0.1 } }];
  const full = measurementsToCSV(rows, 'none').split('\n');
  assert.match(full[0], /^# wavelengths in Angstrom/);
  assert.match(full[1], /^spectrum,from,to,/);
  const bare = measurementsToCSV(rows, 'none', { heading: false }).split('\n');
  assert.equal(bare.length, 2);
  assert.equal(bare[0], full[2]);
  assert.match(bare[0], /^star,4850,4870,absorption,/);
});

test('the measurements CSV leaves out the spectrum column when asked', async () => {
  const { measurementsToCSV } = await import('../js/measure.js');
  const rows = [{ spectrum: 'star', waveUnit: 'Angstrom', m: { x0: 4850, x1: 4870, kind: 'absorption', continuum: 1, center: 4861, fwhm: 5, flux: -2, fluxErr: 0.1, ew: 2, ewErr: 0.1 } }];
  const [, head, row] = measurementsToCSV(rows, 'none', { names: false }).split('\n');
  assert.match(head, /^from,to,kind,/);
  assert.match(row, /^4850,4870,absorption,/);
  assert.equal(head.split(',').length, row.split(',').length);
});

import { mergeFITS, hduKind, canMerge, describeHDU, extnameFromFile, spectrumItems } from '../js/fits-merge.js';
import { readImagePlane } from '../js/fits-parser.js';
import { FITSTable } from '../js/fits-table.js';

test('merge: HDUs from several files into one, in the order chosen', () => {
  // A: a primary int16 spectrum with BZERO and a checksum
  const a = writeFITSFile([imageHDU({ data: [1, 2, 3, 4, 5, 6], axes: [6], bitpix: 16, cards: [['BZERO', 32768], ['OBJECT', 'Vega'], ['CHECKSUM', 'abc'], ['DATE', '2001-01-01']] })]);
  // B: a table in an extension
  const b = writeFITSFile([imageHDU({ data: null }), binTableHDU({ extname: 'SPECTRUM', columns: [{ name: 'WAVELENGTH', data: [5000, 5001] }, { name: 'FLUX', format: 'E', data: [1.5, -2] }] })]);
  // C: an image extension that inherits TELESCOP from its primary
  const c = writeFITSFile([imageHDU({ data: null, cards: [['TELESCOP', 'KPNO 0.9m']] }), imageHDU({ data: [10, 20, 30, 40], axes: [4], primary: false, cards: [['INHERIT', true]] })]);
  const fa = parseFITS(a), fb = parseFITS(b), fc = parseFITS(c);
  assert.deepEqual([fa.hdus[0], fb.hdus[0], fb.hdus[1], fc.hdus[1]].map(hduKind), ['image', 'empty', 'table', 'image']);
  assert.equal(describeHDU(fb.hdus[1]), 'BINTABLE 2 columns × 2 rows');
  assert.equal(describeHDU(fa.hdus[0]), 'IMAGE 6 int16');
  assert.ok(fb.hdus.every(canMerge));
  assert.equal(extnameFromFile('Vega blue.fits.gz'), 'Vega blue');

  const now = new Date('2026-11-10T17:00:00Z');
  const items = [
    { kind: 'hdu', buffer: a, hdu: fa.hdus[0], hdus: fa.hdus, fileName: 'a.fits' },
    { kind: 'hdu', buffer: b, hdu: fb.hdus[1], hdus: fb.hdus, fileName: 'b.fits' },
    { kind: 'hdu', buffer: c, hdu: fc.hdus[1], hdus: fc.hdus, fileName: 'order 2.fits' },
  ];
  const { bytes, layout, notes } = mergeFITS(items, { now });
  assert.equal(bytes.length % 2880, 0);
  const m = parseFITS(bytes.buffer);
  assert.deepEqual(layout.map((l) => l.type), ['PRIMARY', 'BINTABLE', 'IMAGE']);
  const h0 = m.hdus[0].header;
  assert.equal(h0.cards[0].keyword, 'SIMPLE');
  assert.equal(h0.get('EXTEND'), true);
  assert.equal(h0.get('DATE'), '2026-11-10T17:00:00');
  assert.equal(h0.get('BZERO'), 32768);
  assert.ok(!h0.has('CHECKSUM'));
  assert.deepEqual(Array.from(readImagePlane(m.buffer, m.hdus[0]).data), Array.from(readImagePlane(a, fa.hdus[0]).data));
  assert.ok(h0.cards.some((x) => x.keyword === 'HISTORY' && /From a\.fits HDU 0/.test(x.comment ?? x.value ?? x.raw)));
  const t = new FITSTable(m.buffer, m.hdus[1]);
  assert.deepEqual([t.cell(0, 0), t.cell(1, 0), t.cell(0, 1), t.cell(1, 1)], [5000, 5001, 1.5, -2]);
  const h2 = m.hdus[2].header;
  assert.deepEqual(h2.cards.slice(0, 6).map((x) => x.keyword), ['XTENSION', 'BITPIX', 'NAXIS', 'NAXIS1', 'PCOUNT', 'GCOUNT']);
  assert.equal(h2.get('TELESCOP'), 'KPNO 0.9m');
  assert.ok(!h2.has('INHERIT'));
  assert.equal(h2.get('EXTNAME'), 'order 2');
  assert.deepEqual(Array.from(readImagePlane(m.buffer, m.hdus[2]).data), [10, 20, 30, 40]);
  assert.equal(notes.length, 1);
  // A table first: an empty primary HDU comes first, and the image becomes an extension
  const r2 = parseFITS(mergeFITS([items[1], items[0]], { now }).bytes.buffer);
  assert.deepEqual(r2.hdus.map((h) => h.type), ['PRIMARY', 'BINTABLE', 'IMAGE']);
  assert.equal(r2.hdus[0].axes.length, 0);
  assert.equal(r2.hdus[2].header.get('EXTNAME'), 'a');
  assert.ok(!r2.hdus[2].header.has('EXTEND') && !r2.hdus[2].header.has('SIMPLE'));
  // Empty primary asked for; extension names left alone
  const r3 = parseFITS(mergeFITS([items[0]], { emptyPrimary: true, nameExtensions: false, now }).bytes.buffer);
  assert.deepEqual(r3.hdus.map((h) => h.type), ['PRIMARY', 'IMAGE']);
  assert.ok(!r3.hdus[1].header.has('EXTNAME'));
  assert.throws(() => mergeFITS([]), /at least one/);
});

test('merge: spectra as shown are written as Save FITS writes them', () => {
  const linear = { name: 'Vega', wave: Float64Array.from({ length: 5 }, (_, i) => 4000 + 2 * i), flux: Float32Array.from([1, 2, 3, 4, 5]), error: Float32Array.from([0.1, 0.1, 0.1, 0.1, 0.1]), waveUnit: 'Angstrom', waveLabel: 'Wavelength', fluxUnit: '' };
  const uneven = { name: 'Arc', wave: Float64Array.from([4000, 4001, 4003]), flux: Float32Array.from([7, 8, 9]), waveUnit: 'Angstrom', waveLabel: 'Wavelength', fluxUnit: '' };
  const bl = spectrumToFITS(linear), bu = spectrumToFITS(uneven);
  assert.equal(spectrumItems(bl, 'Vega').length, 2); // flux and ERROR
  assert.equal(spectrumItems(bu, 'Arc').length, 1); // the SPECTRUM table, without its empty primary
  const m = parseFITS(mergeFITS([{ kind: 'spectrum', buffer: bl, name: 'Vega' }, { kind: 'spectrum', buffer: bu, name: 'Arc' }]).bytes.buffer);
  assert.deepEqual(m.hdus.map((h) => h.type), ['PRIMARY', 'IMAGE', 'BINTABLE']);
  assert.equal(m.hdus[0].header.get('CRVAL1'), 4000);
  assert.equal(m.hdus[1].header.get('EXTNAME'), 'ERROR');
  // The table takes the keywords of the primary HDU it was saved with
  assert.equal(m.hdus[2].header.get('OBJECT'), 'Arc');
  assert.equal(m.hdus[2].header.get('EXTNAME'), 'SPECTRUM');
  assert.ok(m.hdus[2].header.cards.some((c) => c.keyword === 'HISTORY' && /Saved by Mira MX Spec from Arc/.test(c.raw)));
  // They read back as spectra
  const found = findSpectra(m);
  assert.ok(found.length >= 2);
  const s = readSpectrum(m, found.find((f) => f.hdu === 2 || f.hduIndex === 2) ?? found[found.length - 1], 'merged.fits');
  assert.deepEqual(Array.from(s.flux), [7, 8, 9]);
});

import { SavedSpectra, dataHash, listWords, unsavedQuestion } from '../js/unsaved.js';

test('unsaved changes: changed until saved as shown', () => {
  const a = { wave: [1, 2, 3], flux: [4, 5, 6] };
  const b = { wave: [1, 2, 3], flux: [4, 5, 6.5] };
  assert.equal(dataHash(a), dataHash({ wave: Float64Array.from([1, 2, 3]), flux: Float32Array.from([4, 5, 6]) }));
  assert.notEqual(dataHash(a), dataHash(b));
  const saved = new SavedSpectra();
  assert.equal(saved.changed('f1:0', dataHash(a), []), false); // as in the file
  assert.equal(saved.changed('f1:0', dataHash(a), ['smoothed']), true);
  saved.mark('f1:0', dataHash(a));
  assert.equal(saved.changed('f1:0', dataHash(a), ['smoothed']), false);
  assert.equal(saved.changed('f1:0', dataHash(b), ['smoothed']), true); // changed again since
  assert.equal(saved.changed('f1:1', dataHash(a), ['smoothed']), true); // another spectrum
  assert.equal(listWords(['extracted', 'calibrated', 'smoothed']), 'extracted, calibrated and smoothed');
  const q = unsavedQuestion([{ name: 'Vega', words: ['calibrated'] }], 'Close');
  assert.match(q.title, /Vega has changes/);
  assert.equal(q.ok, 'Close without saving');
  assert.match(unsavedQuestion([{ name: 'A', words: ['smoothed'] }, { name: 'B', words: ['normalized'] }], 'Open').title, /2 spectra/);
});

import { rectifyFrame, rectifiedFITS, cubicWeights, sample } from '../js/rectify.js';

test('rectifying a long-slit arc straightens its lines (bilinear and bicubic)', () => {
  const file = path.join(root, 'samples', 'arc-raw.fits');
  if (!fs.existsSync(file)) return;
  const b = fs.readFileSync(file);
  const fits = parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  const frame = read2DFrame(fits, findSpectra(fits)[0]);
  const ex = extractSpectrum(frame, flatTrace(frame, 128).center, { lower: 128, upper: 128, sky: 'none' });
  const sol = fitSolution(autoIdentify(findLines(ex.flux), LINE_LISTS.henehg.lines, 1024, { order: 3 }), 3, 1024);
  const s2 = fitSolution2D(traceArcLines(frame, sol.lines.filter((l) => l.used)), 3, 2, 1024, 256, { minResidual: 0.2 });
  // Cubic weights add up to 1 and interpolate
  for (const t of [0, 0.3, 0.75]) close(cubicWeights(t).reduce((a, c) => a + c, 0), 1, 1e-12);
  assert.deepEqual(cubicWeights(0), [0, 1, 0, 0]);
  close(sample(frame, 100, 50), frame.data[50 * 1024 + 100], 1e-6);
  for (const method of ['bilinear', 'bicubic']) {
    const r = rectifyFrame(frame, s2, { method });
    assert.equal(r.wave.scale, 'linear');
    const { start, step } = r.rectified;
    // The Hg 5460.74 line: the same column on every row, where its wavelength says
    const want = (5460.74 - start) / step;
    const centroid = (f, s) => {
      let c = Math.round(want);
      for (let d = c - 6; d <= c + 6; d++) if (f.data[s * 1024 + d] > f.data[s * 1024 + c]) c = d;
      let sw = 0, sx = 0;
      const base = Math.min(f.data[s * 1024 + c - 8], f.data[s * 1024 + c + 8]);
      for (let d = c - 4; d <= c + 4; d++) { const w = f.data[s * 1024 + d] - base; sw += w; sx += w * d; }
      return sx / sw;
    };
    for (const s of [20, 128, 235]) close(centroid(r, s), want, 0.15 / 1024);
    // The raw line leans: more than 3 columns between the bottom and the top
    assert.ok(Math.abs(centroid(frame, 235) - centroid(frame, 20)) > 3);
    // The flux in the line is kept
    const sum = (f, s, c) => { let t = 0; for (let d = Math.round(c) - 6; d <= Math.round(c) + 6; d++) t += f.data[s * 1024 + d] - 1000; return t; };
    close(sum(r, 200, want), sum(frame, 200, centroid(frame, 200)), 0.02);
    // Saved as FITS with a linear wavelength scale
    const back = parseFITS(rectifiedFITS(r, { history: ['test'] }));
    const f2 = read2DFrame(back, findSpectra(back)[0]);
    assert.equal(f2.wave.scale, 'linear');
    close(f2.wave.values[0], start, 1e-9);
    close(f2.wave.values[1023], start + 1023 * step, 1e-9);
  }
  assert.throws(() => rectifyFrame({ ...frame, width: 512 }, s2), /not 512/);
});

// ---------------------------------------------------------------------------
// Interpolating the wavelength calibration between arcs

import { mjdOf, obsTime, obsAirmass, trendValue, trendWeights, trendScatter, blendWaves, formatTrendValue } from '../js/wavetrend.js';
import { blend2D } from '../js/wavecal.js';

const fakeHeader = (cards) => ({ get: (k) => cards[k] });

test('trend: the time at mid-exposure and the airmass from the header', () => {
  close(mjdOf('2026-11-07T00:00:00'), 61351, 1e-12);
  close(mjdOf('2026-11-07', '06:00:00'), 61351.25, 1e-12);
  close(mjdOf('07/11/26'), 61351, 1e-12);
  assert.ok(Number.isNaN(mjdOf('tomorrow')));
  const t = obsTime(fakeHeader({ 'DATE-OBS': '2026-11-07T21:56:00', EXPTIME: 900 }));
  assert.equal(formatTrendValue('time', t.mjd), '2026-11-07 22:03:30 UT');
  assert.match(t.from, /EXPTIME/);
  close(obsTime(fakeHeader({ 'MJD-OBS': 61351.5 })).mjd, 61351.5, 1e-12);
  close(obsTime(fakeHeader({ 'DATE-AVG': '2026-11-07T12:00:00', 'DATE-OBS': '2026-11-07T00:00:00', EXPTIME: 60 })).mjd, 61351.5, 1e-12);
  assert.equal(obsTime(fakeHeader({})), null);
  assert.equal(obsAirmass(fakeHeader({ AIRMASS: 1.4 })).airmass, 1.4);
  close(obsAirmass(fakeHeader({ ALT: 30 })).airmass, 2, 1e-9);
  assert.ok(Number.isNaN(trendValue(fakeHeader({}), 'airmass')));
});

test('trend: weights between the arcs around a spectrum, and beyond them', () => {
  trendWeights([10, 20], 12.5).weights.forEach((w, i) => close(w, [0.75, 0.25][i], 1e-12));
  // In any order, more than 2 arcs: a least-squares polynomial; order 2 through 3 arcs passes through them all
  trendWeights([30, 10, 20], 25, 'nearest', 2).weights.forEach((w, i) => close(w, [0.375, -0.125, 0.75][i], 1e-9));
  const lin = trendWeights([10, 20, 30, 40], 27, 'nearest', 1);
  close(lin.weights.reduce((a, b) => a + b, 0), 1, 1e-12);
  close(lin.weights.reduce((t, w, i) => t + w * 2 * [10, 20, 30, 40][i], 0), 54, 1e-9); // a straight drift is followed exactly
  assert.equal(trendWeights([10, 20, 30], 15, 'nearest', 6).order, 2); // at most arcs − 1
  // Large values (MJD) at order 6 stay well conditioned
  const mjd = [61351.0, 61351.1, 61351.2, 61351.3, 61351.4, 61351.5, 61351.6];
  trendWeights(mjd, 61351.3, 'nearest', 6).weights.forEach((w, i) => close(w, i === 3 ? 1 : 0, 1e-6));
  close(trendScatter([10, 20, 30, 40], [1, 2, 3, 4], 1), 0, 1e-12);
  assert.ok(trendScatter([10, 20, 30, 40], [1, 4, 9, 16], 1) > 0.1);
  close(trendScatter([10, 20, 30, 40], [1, 4, 9, 16], 2), 0, 1e-9);
  const near = trendWeights([10, 20], 5), ext = trendWeights([10, 20], 25, 'extrapolate');
  assert.equal(near.beyond, 'before'); near.weights.forEach((w, i) => close(w, [1, 0][i], 1e-12));
  assert.equal(ext.beyond, 'after'); ext.weights.forEach((w, i) => close(w, [-0.5, 1.5][i], 1e-12));
  assert.deepEqual(trendWeights([10, 20], NaN).weights, [0.5, 0.5]);
  assert.deepEqual(Array.from(blendWaves([[1, 2], [3, 6]], [0.75, 0.25])), [1.5, 3]);
});

test('trend: a science frame between two arcs is calibrated for the flexure', () => {
  const files = ['arc-raw.fits', 'arc-raw-2.fits', 'longslit-raw.fits', 'arc-raw-3.fits'].map((n) => path.join(root, 'samples', n));
  if (!files.every((f) => fs.existsSync(f))) return;
  const open = (f) => { const b = fs.readFileSync(f); const fits = parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); return read2DFrame(fits, findSpectra(fits)[0]); };
  const [a1, a2, sci, a3] = files.map(open);
  const all = [a1, a2, a3].map((frame) => {
    const ex = extractSpectrum(frame, flatTrace(frame, 128).center, { lower: 128, upper: 128, sky: 'none' });
    const sol = fitSolution(autoIdentify(findLines(ex.flux), LINE_LISTS.henehg.lines, 1024, { order: 3 }), 3, 1024);
    return { sol, map: fitSolution2D(traceArcLines(frame, sol.lines.filter((l) => l.used)), 3, 2, 1024, 256, { minResidual: 0.2 }), t: trendValue(frame.header, 'time'), am: trendValue(frame.header, 'airmass') };
  });
  const arcs = all.slice(0, 2);
  const { weights } = trendWeights(arcs.map((a) => a.t), trendValue(sci.header, 'time'));
  close(weights[0], 0.5, 1e-4);
  assert.deepEqual(trendWeights(arcs.map((a) => a.am), trendValue(sci.header, 'airmass')).weights.map((w) => +w.toFixed(6)), [0.5, 0.5]);
  const disp = (x) => 4500 + 2.2 * x + 1.5e-5 * x * x, SHIFT = (y) => 0.015 * (y - 128) + 4e-5 * (y - 128) ** 2;
  const FLEX = 0.5518743; // flexure of the science frame (make_samples.mjs)
  const truth = (x, y) => disp(x - SHIFT(y) - FLEX);
  const m = blend2D(arcs.map((a) => a.map), weights);
  const w1 = blendWaves(arcs.map((a) => solutionWaves(a.sol)), weights);
  for (const x of [50, 512, 1000]) {
    // Either arc alone is about half a pixel (1.1 Å) off; between them, within 0.2 Å
    assert.ok(Math.abs(evaluate2D(arcs[0].map, x, 193) - truth(x, 193)) > 0.8);
    assert.ok(Math.abs(evaluate2D(arcs[1].map, x, 193) - truth(x, 193)) > 0.8);
    close(evaluate2D(m, x, 193), truth(x, 193), 0.2 / 6000);
    close(w1[x], truth(x, 127.5), 0.2 / 6000);
  }
  assert.equal(blend2D(arcs.map((a) => a.map), [0, 1]), arcs[1].map);
  // Three arcs and a parabola in time follow the slowing drift better than the straight line between two
  const w3 = trendWeights(all.map((a) => a.t), trendValue(sci.header, 'time'), 'nearest', 2);
  assert.equal(w3.order, 2);
  const m3 = blend2D(all.map((a) => a.map), w3.weights);
  const err = (mm) => Math.abs(evaluate2D(mm, 512, 193) - truth(512, 193));
  assert.ok(err(m3) < 0.1 && err(m3) < err(m), `parabola ${err(m3)} Å, line ${err(m)} Å`);
});

test('calibration: predicted wavelengths of the found lines not identified yet', async () => {
  const { predictUnidentified } = await import('../js/wavecal.js');
  // λ = 5000 + 2 x; two lines identified
  const ids = [{ pix: 100, wave: 5200 }, { pix: 600, wave: 6200 }];
  const sol = fitSolution(ids, 3, 1000);
  const peaks = [{ pix: 100 }, { pix: 300.2 }, { pix: 450 }, { pix: 600 }];
  const list = [[5600.5, 'A'], [5880, 'B']];
  const q = predictUnidentified(peaks, ids, sol, list);
  assert.equal(q.length, 2);
  close(q[0].wave, 5600.4, 1e-9);
  assert.equal(q[0].inList, true);
  assert.equal(q[0].nearest.name, 'A');
  close(q[1].wave, 5900, 1e-9);
  assert.equal(q[1].inList, false); // 20 Å from B: not in the list
  assert.deepEqual(predictUnidentified(peaks, ids, null, list), []);
});

test('centroid: search radius in pixels (r3…r15) and in FWHM (f2…f6)', async () => {
  const { findLineCentroid, SEARCH_BOXES, SEARCH_LABELS } = await import('../js/centroid.js');
  assert.deepEqual(SEARCH_BOXES, ['r3', 'r5', 'r9', 'r15', 'f2', 'f3', 'f4', 'f6']);
  assert.ok(SEARCH_BOXES.every((b) => SEARCH_LABELS[b]));
  const n = 400;
  const wave = Float64Array.from({ length: n }, (_, i) => 5000 + 0.5 * i);
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const flux = wave.map((w) => 10 + 8 * Math.exp(-0.5 * ((w - 5080.3) / 1.2) ** 2) + 0.1 * rnd());
  // A narrow line for the 3-pixel radius
  const narrow = wave.map((w) => 10 + 8 * Math.exp(-0.5 * ((w - 5080.3) / 0.4) ** 2) + 0.1 * rnd());
  for (const [box, width] of [['r3', 7], ['r5', 11], ['r9', 19], ['r15', 31]]) {
    const m = findLineCentroid(wave, box === 'r3' ? narrow : flux, null, 5080, { box });
    assert.ok(m.ok, `${box}: ${m.reason}`);
    assert.equal(m.box, width);
    assert.ok(Math.abs(m.center - 5080.3) < 0.25, `${box} center ${m.center}`); // a narrow window cuts the wings
  }
  // 2 × FWHM is the old automatic window; wider multiples give wider windows
  const f2 = findLineCentroid(wave, flux, null, 5080, { box: 'f2' });
  const auto = findLineCentroid(wave, flux, null, 5080, { box: 'auto' });
  const f6 = findLineCentroid(wave, flux, null, 5080, { box: 'f6' });
  assert.ok(f2.ok && f2.autoBox);
  assert.equal(f2.box, auto.box);
  assert.ok(f6.box > f2.box);
  assert.ok(Math.abs(f2.center - 5080.3) < 0.1);
});

test('wavehdr: a solution written into a header reads back the same, and an old one is replaced', async () => {
  const { solutionCards, readSolution, keptCards } = await import('../js/wavehdr.js');
  const { fitSolution, solutionWaves, fitSolution2D, evaluate2D } = await import('../js/wavecal.js');
  const nPix = 300, nSpat = 40;
  const lam = (x, s = 20) => 5000 + 1.7 * x + 2e-4 * x * x + 0.03 * (x / 100) * (s - 20) + 0.002 * (s - 20) ** 2;
  const lines = [10, 50, 90, 140, 200, 250, 290].map((pix) => ({ pix, wave: lam(pix), used: true }));
  const sol = fitSolution(lines, 2, nPix);
  const points = [];
  lines.forEach((l, line) => { for (let s = 0; s < nSpat; s += 3) points.push({ d: l.pix, s, wave: lam(l.pix, s), line }); });
  const map = fitSolution2D(points, 2, 2, nPix, nSpat);
  assert.ok(sol && map);
  const header = [['OBJECT', 'HgAr arc', ''], ['DATE-OBS', '2026-11-07T21:30:00', ''], ['HISTORY', undefined, ' an old note']];
  const cards = [...header, ...solutionCards(sol, map, { axis: 1, from: 'arc.fits' })];
  const data = new Float32Array(nPix * nSpat).fill(1);
  const fits = fitsOf([imageHDU({ data, axes: [nPix, nSpat], cards })]);
  const h = fits.hdus[0].header;
  assert.equal(h.get('WAVESOL'), 'POLY2D');
  const r = readSolution(h);
  assert.ok(r);
  assert.equal(r.axis, 1);
  const a = solutionWaves(sol), b = solutionWaves(r.sol);
  for (const i of [0, 77, 299]) close(b[i], a[i], 1e-12);
  for (const [d, s] of [[0, 0], [150, 20], [299, 39]]) close(evaluate2D(r.map, d, s), evaluate2D(map, d, s), 1e-12);
  // Saving again: the old WS cards and their HISTORY lines are dropped, the rest kept
  const kept = keptCards(h);
  assert.ok(kept.every(([k]) => !/^WS|^WAVESOL$/.test(k)));
  assert.ok(kept.some(([k, v]) => k === 'OBJECT' && v === 'HgAr arc'));
  assert.equal(kept.filter(([k]) => k === 'HISTORY').length, 1);
  assert.ok(!kept.some(([k]) => k === 'NAXIS1' || k === 'BITPIX'));
  // A 1-D solution alone
  const one = parseFITS(writeFITSFile([imageHDU({ data: new Float32Array(nPix), axes: [nPix], cards: solutionCards(sol) })])).hdus[0].header;
  const r1 = readSolution(one);
  assert.equal(one.get('WAVESOL'), 'POLY');
  assert.equal(r1.map, null);
  close(solutionWaves(r1.sol)[123], a[123], 1e-12);
  assert.equal(readSolution(fits.hdus[0].header.get ? { get: () => undefined } : null), null);
});

test('test set: six arcs calibrate themselves, and a cubic in airmass follows the drift to the star frames', async () => {
  const { findLines, autoIdentify, fitSolution, solutionWaves } = await import('../js/wavecal.js');
  const { trendWeights, blendWaves } = await import('../js/wavetrend.js');
  const { LINE_LISTS } = await import('../js/linelists.js');
  const dir = path.join(root, 'samples', 'testset');
  const drift = (X) => { const u = (X - 1.08) / 0.76; return (4 * (1 - Math.exp(-1.8 * u))) / (1 - Math.exp(-1.8)); };
  const lambda0 = (x) => 3900 + 3.4 * x + 1.5e-4 * x * x;
  const arcs = [];
  for (let i = 1; i <= 6; i++) {
    const fits = parseFITS(fs.readFileSync(path.join(dir, `arc-0${i}.fits`)).buffer);
    const fr = read2DFrame(fits, { hdu: 0 });
    const flux = new Float64Array(fr.width);
    for (let y = 70; y <= 90; y++) for (let x = 0; x < fr.width; x++) flux[x] += fr.data[y * fr.width + x] - 1000;
    const ids = autoIdentify(findLines(flux), LINE_LISTS.heneargh.lines, fr.width, { order: 3 });
    assert.ok(ids.length >= 40, `arc-0${i}: ${ids.length} lines`);
    const sol = fitSolution(ids, 4, fr.width);
    const X = fits.hdus[0].header.get('AIRMASS');
    const waves = solutionWaves(sol);
    for (const x of [100, 800, 1500]) close(waves[x], lambda0(x) + drift(X), 0.15 / 6000);
    arcs.push({ X, waves });
  }
  // The stars: 1.05 to 2.00, two of them beyond the arcs
  for (const X of [1.05, 1.242, 1.666, 2.0]) {
    const { weights } = trendWeights(arcs.map((a) => a.X), X, 'extrapolate', 3);
    close(blendWaves(arcs.map((a) => a.waves), weights)[800], lambda0(800) + drift(X), 0.15 / 6700);
    // One arc alone is far off
    if (X > 1.2) assert.ok(Math.abs(arcs[0].waves[800] - (lambda0(800) + drift(X))) > 1);
  }
});

test('calibration: the rejection level sets which lines are left out, and 0 keeps them all', async () => {
  const { fitSolution, fitSolution2D } = await import('../js/wavecal.js');
  const nPix = 1000;
  const lam = (x) => 4000 + 2 * x + 1e-4 * x * x;
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const lines = Array.from({ length: 30 }, (_, i) => { const pix = 15 + 32 * i; return { pix, wave: lam(pix) + 0.6 * rnd() }; });
  lines[10].wave += 1.5; // a misidentified line, 0.75 px off
  const used = (sol) => sol.lines.filter((l) => l.used).length;
  assert.equal(used(fitSolution(lines, 3, nPix)), 29); // 3σ by default
  assert.equal(fitSolution(lines, 3, nPix).lines[10].used, false);
  assert.equal(used(fitSolution(lines, 3, nPix, { reject: 0 })), 30);
  assert.ok(used(fitSolution(lines, 3, nPix, { reject: 1, rejectPix: 0.1 })) < 29);
  // Reject (pix): never leave out a line closer than this; 0.5 px by default
  assert.equal(used(fitSolution(lines, 3, nPix, { reject: 1 })), 29);
  assert.equal(fitSolution(lines, 3, nPix, { rejectPix: 1 }).lines[10].used, true); // 0.75 px off is kept
  // Along the slit
  const points = [];
  lines.forEach((l, line) => { for (let s = 0; s < 50; s += 5) points.push({ d: l.pix, s, wave: l.wave + 0.01 * (s - 25), line }); });
  const all = fitSolution2D(points, 3, 1, nPix, 50, { reject: 0, minResidual: 0.2 });
  assert.ok(all.points.every((p) => p.used));
  const some = fitSolution2D(points, 3, 1, nPix, 50, { reject: 3, minResidual: 0.2 });
  assert.ok(some.points.some((p) => !p.used));
});

import { fitMarkedLines, markedFitCsv } from '../js/linefit.js';

test('Fit marked lines: Hα and [N II] tied in velocity and width, or each on its own', () => {
  const z = 0.01, v = 120, sig = 60, C = 299792.458;
  const lines = [{ name: '[N II]', rest: 6548.05 }, { name: 'Hα', rest: 6562.80 }, { name: '[N II]b', rest: 6583.45 }, { name: '[S II]', rest: 6716.44 }];
  const peaks = [1.5, 8, 4.5];
  const wave = Array.from({ length: 1000 }, (_, i) => 6570 + i * 0.12); // Å, covering the three lines at z
  let seed = 5;
  const rnd = () => { let t = 0; for (let i = 0; i < 12; i++) { seed = (seed * 16807) % 2147483647; t += seed / 2147483647; } return t - 6; };
  const flux = wave.map((w) => 2 + 0.001 * (w - 6600) + lines.slice(0, 3).reduce((s, L, l) => {
    const vel = C * ((w / L.rest) / (1 + z) - 1);
    return s + peaks[l] * Math.exp(-0.5 * ((vel - v) / sig) ** 2);
  }, 0) + 0.03 * rnd());
  const fit = fitMarkedLines(wave, flux, { lines, z, tied: true });
  assert.ok(fit.ok, fit.message);
  assert.equal(fit.lines.length, 3);
  assert.deepEqual(fit.skipped.map((l) => l.name), ['[S II]']);
  assert.ok(Math.abs(fit.v - v) < 2 * fit.err.v + 0.5, `${fit.v} ± ${fit.err.v}`);
  assert.ok(Math.abs(fit.fwhm - sig * 2.35482) < 3 * fit.err.fwhm + 0.5, `${fit.fwhm}`);
  fit.lines.forEach((o, l) => assert.ok(Math.abs(o.peak - peaks[l]) < 4 * o.err.peak + 0.02, `${o.name} ${o.peak}`));
  // The flux in flux × Å is the peak × σ√(2π) at the line, and the strongest line has ratio 1
  const ha = fit.lines[1];
  assert.ok(Math.abs(ha.flux - ha.peak * (ha.center * ha.sigma / C) * Math.sqrt(2 * Math.PI)) < 1e-9 * ha.flux);
  assert.equal(ha.ratio, 1);
  assert.ok(Math.abs(ha.center - 6562.80 * (1 + z) * (1 + v / C)) < 0.05);
  // Untied: each line its own velocity, near the true one
  const un = fitMarkedLines(wave, flux, { lines, z, tied: false });
  assert.ok(un.ok && un.lines.every((o) => Math.abs(o.v - v) < 4 * o.err.v + 1), un.lines.map((o) => o.v).join());
  // nm works the same as Å
  const nm = fitMarkedLines(wave.map((w) => w / 10), flux, { lines, z, toRest: 10, tied: true });
  assert.ok(Math.abs(nm.v - fit.v) < 1e-6 && Math.abs(nm.lines[1].center * 10 - ha.center) < 1e-6);
  assert.match(markedFitCsv(fit, { spectrum: 'a', waveUnit: 'Å' }), /\nspectrum,line,rest,z,tied,velocity_kms/);
  // No marked line in range
  assert.equal(fitMarkedLines(wave, flux, { lines: [lines[3]], z }).ok, false);
});

test('Fit marked lines: the Na D doublet over a wide view is not fitted as one broad line', () => {
  // (samples/spectrum-bands.fits seen over 5800–6280 Å: started from a flat baseline, the fit used to end in one broad
  // absorption between the two lines, the others in emission)
  const file = path.join(root, 'samples', 'spectrum-bands.fits');
  if (!fs.existsSync(file)) return; // run `npm run samples` to make it
  const b = fs.readFileSync(file);
  const fits = parseFITS(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  const s = readSpectrum(fits, findSpectra(fits)[0], 'spectrum-bands.fits');
  const lines = [{ name: 'He I', rest: 5875.62 }, { name: 'Na D2', rest: 5889.95 }, { name: 'Na D1', rest: 5895.92 }];
  for (const [w0, w1] of [[5800, 6255], [5800, 6283], [5800, 6299], [5855, 6035]]) {
    const k0 = s.wave.findIndex((w) => w >= w0), k1 = s.wave.findLastIndex((w) => w <= w1);
    for (const tied of [true, false]) {
      const fit = fitMarkedLines(s.wave, s.flux, { lines, tied, k0, k1 });
      assert.ok(fit.ok, fit.message);
      for (const o of fit.lines.slice(1)) assert.ok(Math.abs(o.fwhm - 100) < 30 && Math.abs(o.v) < 10 && o.peak < -500, `${w0}–${w1} ${tied} ${o.name}: v ${o.v}, FWHM ${o.fwhm}, peak ${o.peak}`);
    }
  }
});

import { parseLinesCsv, linesCsv, makeLines, isShippedLines, SHIPPED_LINES, lineAngstrom } from '../js/line-editor.js';

test('Edit lines: CSV read and written, units turned to Å, the shipped list recognized', () => {
  const { rows, bad } = parseLinesCsv('name,value,unit\nHe II 4686, 4685.68, Å\n"[Fe X], coronal", 637.454, nm\nPa β\t1.28181\tum\nH I 21 cm, 211061140, Å\nnonsense here\n# a comment\nBr γ 2.16553 µm');
  assert.deepEqual(rows.map((r) => r.unit), ['Å', 'nm', 'µm', 'Å', 'µm']);
  assert.equal(rows[1].name, '[Fe X], coronal');
  assert.deepEqual(bad, [6]);
  const list = makeLines(rows);
  assert.deepEqual(list.map((l) => l[1]), ['He II 4686', '[Fe X], coronal', 'Pa β', 'Br γ', 'H I 21 cm']);
  assert.ok(Math.abs(list[1][0] - 6374.54) < 1e-9 && Math.abs(lineAngstrom('1.28181', 'µm') - 12818.1) < 1e-6);
  // Written and read back, each in the unit it was typed in
  const again = makeLines(parseLinesCsv(linesCsv(list)).rows);
  assert.deepEqual(again.map((l) => [l[0], l[1], l.unit]), list.map((l) => [l[0], l[1], l.unit]));
  assert.ok(isShippedLines(makeLines(SHIPPED_LINES.map(([w, name]) => ({ name, value: w, unit: 'Å' })))));
  assert.ok(!isShippedLines(list));
});

import { rangeStats } from '../js/spec-stats.js';

test('Statistics over a range: robust σ, noise, points beyond N σ, and the integral', () => {
  const wave = Array.from({ length: 1001 }, (_, i) => 5000 + i);
  let seed = 9;
  const rnd = () => { let t = 0; for (let i = 0; i < 12; i++) { seed = (seed * 16807) % 2147483647; t += seed / 2147483647; } return t - 6; };
  const flux = wave.map((w) => 10 + 0.5 * rnd() + (w === 5500 ? 20 : 0));
  const st = rangeStats(wave, flux, null, 4000, 6000, { n: 5 });
  assert.equal(st.points, 1001);
  assert.ok(Math.abs(st.sigma - 0.5) < 0.05 && Math.abs(st.noise - 0.5) < 0.06, `${st.sigma} ${st.noise}`);
  assert.ok(Math.abs(st.median - 10) < 0.05 && Math.abs(st.snr - 20) < 3);
  assert.equal(st.above, 1); assert.equal(st.maxAt, 5500);
  assert.ok(Math.abs(st.integral - (10 * 1000 + 20)) < 40 && st.integralErr > 0);
  // A part of the range, and errors from the file
  const part = rangeStats(wave, flux, wave.map(() => 0.5), 5100.5, 5200.5);
  assert.equal(part.points, 100); assert.equal(part.from, 5101); assert.equal(part.errorsFrom, 'file');
  assert.ok(Math.abs(part.integralErr - 0.5 * Math.sqrt(98 + 0.5)) < 0.05, `${part.integralErr}`);
  assert.equal(rangeStats(wave, flux, null, 1, 2).points, 0);
});

import { makeAxisMap, airToVacuum, vacuumToAir, headerSaysAir } from '../js/spectral-axis.js';

test('Spectral axis: exact conversions from wavelength, and back', () => {
  const C = 299792.458;
  // Frequency of 5000 Å in vacuum: 599.585 THz
  const f = makeAxisMap('freq', { waveUnit: 'Å', sample: 5000 });
  assert.equal(f.unit, 'THz');
  assert.ok(Math.abs(f.to(5000) - 599.584916) < 1e-5 && Math.abs(f.from(f.to(5123.4)) - 5123.4) < 1e-9);
  // Velocities relative to Hα (vacuum 6564.61 Å): radio, optical and relativistic differ as they should
  const w = 6564.61 * 1.01;
  const vopt = makeAxisMap('vopt', { waveUnit: 'Å', rest: 6564.61 }).to(w);
  const vrad = makeAxisMap('vrad', { waveUnit: 'Å', rest: 6564.61 }).to(w);
  const velo = makeAxisMap('velo', { waveUnit: 'Å', rest: 6564.61 }).to(w);
  assert.ok(Math.abs(vopt - 0.01 * C) < 1e-6, `${vopt}`);
  assert.ok(Math.abs(vrad - C * (1 - 1 / 1.01)) < 1e-6);
  assert.ok(Math.abs(velo - C * (1.01 ** 2 - 1) / (1.01 ** 2 + 1)) < 1e-6);
  assert.ok(Math.abs(makeAxisMap('z', { waveUnit: 'nm', rest: 656.461 }).to(656.461 * 1.5) - 0.5) < 1e-12);
  for (const kind of ['vrad', 'vopt', 'velo', 'z', 'wavenumber', 'energy']) {
    const m = makeAxisMap(kind, { waveUnit: 'nm', rest: 500, air: true, sample: 600 });
    assert.ok(Math.abs(m.from(m.to(612.345)) - 612.345) < 1e-9, kind);
  }
  // Air to vacuum: Hα 6562.80 Å in air is 6564.61 Å in vacuum
  assert.ok(Math.abs(airToVacuum(6562.80e-10) * 1e10 - 6564.61) < 0.01);
  assert.ok(Math.abs(vacuumToAir(airToVacuum(5e-7)) - 5e-7) < 1e-18);
  // Air wavelengths: the same line at rest reads 0 km/s, whatever the medium, when the rest is in the same medium
  assert.ok(Math.abs(makeAxisMap('vopt', { waveUnit: 'Å', rest: 6562.80, air: true }).to(6562.80)) < 1e-9);
  // Energy and wavenumber
  assert.ok(Math.abs(makeAxisMap('energy', { waveUnit: 'Å', unit: 'eV' }).to(12398.4198) - 1) < 1e-6);
  assert.ok(Math.abs(makeAxisMap('wavenumber', { waveUnit: 'µm', unit: 'cm⁻¹' }).to(2) - 5000) < 1e-9);
  assert.equal(makeAxisMap('vrad', { waveUnit: 'Å' }), null);
  assert.equal(makeAxisMap('freq', { waveUnit: 'pixel' }), null);
  const hdr = (o) => ({ get: (k) => o[k] });
  assert.ok(headerSaysAir(hdr({ CTYPE1: 'AWAV' })) && headerSaysAir(hdr({ AIRORVAC: 'air' })) && !headerSaysAir(hdr({ CTYPE1: 'WAVE' })));
});

test('Profile fits: no component narrower than two points, so none plunges between points far past the data', async () => {
  // (as two sky-line residuals a pixel wide in samples/longslit-raw.fits: a Double Lorentzian left free fitted
  // components 0.1 px wide, thousands of ADU deeper than the data, with huge errors)
  const { fitProfile } = await import('../js/profiles.js');
  const x = Array.from({ length: 50 }, (_, i) => 606 + i);
  let seed = 7;
  const rnd = () => { let t = 0; for (let i = 0; i < 12; i++) { seed = (seed * 16807) % 2147483647; t += seed / 2147483647; } return t - 6; };
  const y = x.map((v) => (v === 631 ? -600 : v === 633 ? -850 : v === 632 ? -150 : 0) + 100 * rnd());
  const err = x.map(() => NaN);
  for (const model of ['gaussian', 'lorentzian', 'gauss2', 'lorentz2', 'voigt2']) {
    const g = fitProfile(model, x, y, err, { amp: -850, center: 633, sigma: 0.8 });
    assert.ok(g, model);
    for (const c of g.components ?? [g]) assert.ok(c.fwhm >= 2 - 1e-6, `${model} FWHM ${c.fwhm}`);
    let deepest = 0;
    for (let v = 606; v <= 655; v += 0.01) deepest = Math.min(deepest, g.at(v));
    assert.ok(deepest > -1.5 * 850, `${model} reaches ${deepest}`);
  }
});
