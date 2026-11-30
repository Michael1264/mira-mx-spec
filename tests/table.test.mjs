// The Table window's spectra: columns chosen in the table viewer (tableSource), and array spectra with a start and a step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFITS } from '../js/fits-parser.js';
import { imageHDU, binTableHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import { findSpectra, readSpectrum, tableSource } from '../js/spectrum.js';
import { FITSTable, vectorAxes, qualityColumn } from '../js/fits-table.js';
import { compileFilter } from '../js/table-expr.js';

const n = 50;
const iue = () => {
  const net = Array.from({ length: n }, (_, k) => 10 + k), q = Array.from({ length: n }, (_, k) => (k >= 45 ? -800 : 0));
  return parseFITS(writeFITSFile([imageHDU({ data: null, cards: [['OBJECT', 'HD 1234']] }), binTableHDU({ extname: 'MXLO', columns: [
    { name: 'NPOINTS', format: 'J', data: [n] }, { name: 'WAVELENGTH', unit: 'ANGSTROM', data: [1150] }, { name: 'DELTAW', unit: 'ANGSTROM', data: [1.5] },
    { name: 'FLUX', format: 'E', repeat: n, data: [net] }, { name: 'SIGMA', format: 'E', repeat: n, data: [net.map((v) => v / 10)] }, { name: 'QUALITY', format: 'J', repeat: n, data: [q] }] })]));
};

test('an array spectrum gets its wavelengths from a start and a step column (IUE)', () => {
  const fits = iue();
  const t = new FITSTable(fits.buffer, fits.hdus[1]);
  assert.deepEqual(vectorAxes(t, 3).map((a) => a.key), ['lin:1:2', 'col:4', 'col:5', 'index']);
  assert.equal(qualityColumn(t, 3).name, 'QUALITY');
  const [src] = findSpectra(fits);
  assert.equal(src.kind, 'table-row');
  assert.equal(src.axis, 'lin:1:2');
  const s = readSpectrum(fits, src);
  assert.equal(s.wave[0], 1150);
  assert.equal(s.wave[n - 1], 1150 + 1.5 * (n - 1));
  assert.equal(s.waveUnit, 'Å');
  assert.ok(Math.abs(s.error[3] - 1.3) < 1e-6); // SIGMA is found as the errors
});

test('Open as spectrum: an array against element numbers, with flagged points left out', () => {
  const fits = iue();
  const src = tableSource(fits, 1, { y: 3, row: 0, axis: 'index', error: -1, quality: 5 });
  const s = readSpectrum(fits, src);
  assert.equal(s.wave[0], 1);
  assert.equal(s.waveUnit, 'pixel');
  assert.ok(Number.isNaN(s.flux[45]) && Number.isNaN(s.flux[49]));
  assert.equal(s.flux[44], 54);
  assert.match(src.label, /row 1: FLUX vs element/);
  assert.throws(() => tableSource(fits, 1, { y: 3, row: 4 }), /no row 5/);
  assert.throws(() => tableSource(fits, 0, { y: 0 }), /not a table/);
});

test('Open as spectrum: any two columns of a table that is not recognized as a spectrum', () => {
  const T1 = Array.from({ length: 20 }, (_, k) => 400 + k), V2 = T1.map((v) => v * 2), E3 = T1.map(() => 0.5);
  const fits = parseFITS(writeFITSFile([imageHDU({ data: null }), binTableHDU({ extname: 'DATA', columns: [
    { name: 'T1', unit: 'nm', data: T1 }, { name: 'V2', unit: 'adu', data: V2 }, { name: 'E3', data: E3 }] })]));
  const src = tableSource(fits, 1, { x: 0, y: 1, error: 2 });
  assert.equal(src.kind, 'table');
  const s = readSpectrum(fits, src);
  assert.equal(s.wave[19], 419);
  assert.equal(s.waveUnit, 'nm');
  assert.equal(s.flux[19], 838);
  assert.equal(s.error[0], 0.5);
  assert.notEqual(src.id, tableSource(fits, 1, { x: 0, y: 1 }).id);
  assert.throws(() => tableSource(fits, 1, { x: 9, y: 1 }), /numeric column for the wavelength/);
});

test('the table filter (shared with Mira MX)', () => {
  const vals = { a: [1, 5, 9], b: ['x', 'y', 'x'] };
  const { test: keep } = compileFilter("a > 2 and b == 'x'", (name) => (vals[name] ? { name, get: (r) => vals[name][r] } : null));
  assert.deepEqual([0, 1, 2].filter(keep), [2]);
  assert.throws(() => compileFilter('c > 1', (name) => (vals[name] ? { name, get: (r) => vals[name][r] } : null)));
});
