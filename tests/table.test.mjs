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

import { readFileSync } from 'node:fs';
import { tableFitsFile } from '../js/fits-table.js';
test('a table as a FITS file of its own, with the rows kept, as Mira MX sends it to other programs (SAMP: The table)', () => {
  const read = (name) => { const b = readFileSync(new URL(`./fixtures/${name}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
  const files = [read('tables/bintable_types.fits'), read('tables/ascii_table.fits'), read('../../samples/spectrum-table.fits'), iue().buffer];
  for (const [f, buf] of files.entries()) {
    const t = new FITSTable(buf, parseFITS(buf).hdus[1]);
    const keep = t.nrows > 3 ? [t.nrows - 1, 0, 2] : t.nrows > 1 ? [t.nrows - 1, 0] : [0];
    for (const rows of [null, keep]) {
      const out = tableFitsFile(t, rows);
      assert.equal(out.length % 2880, 0, `file ${f}: whole blocks`);
      const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
      const { hdus } = parseFITS(ab);
      assert.equal(hdus.length, 2);
      assert.equal(hdus[0].header.get('NAXIS'), 0);
      assert.equal(hdus[1].header.get('THEAP'), undefined);
      const u = new FITSTable(ab, hdus[1]);
      assert.equal(u.name, t.name);
      assert.equal(u.nrows, rows ? rows.length : t.nrows);
      assert.deepEqual(u.columns.map((c) => [c.name, c.unit, c.tform]), t.columns.map((c) => [c.name, c.unit, c.tform]));
      for (let k = 0; k < u.nrows; k++) {
        const r = rows ? rows[k] : k;
        for (const c of t.columns) {
          const a = c.isVar || c.vector ? Array.from(t.vector(r, c.index) ?? []) : t.cell(r, c.index);
          const b = c.isVar || c.vector ? Array.from(u.vector(k, c.index) ?? []) : u.cell(k, c.index);
          assert.deepEqual(b, a, `file ${f} row ${r} ${c.name}`);
        }
      }
    }
  }
});

test('The table sends the rows the Table window shows: a filter keeps some, a sort orders them', () => {
  const buf = readFileSync(new URL('./fixtures/tables/bintable_types.fits', import.meta.url));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
  const t = new FITSTable(ab, parseFITS(ab).hdus[1]);
  const col = t.columns.find((c) => c.numeric && !c.isArray && !c.isVar);
  const keep = [...Array(t.nrows).keys()].filter((r) => compileFilter(`${col.name} >= ${t.cell(1, col.index)}`, (name) => (name === col.name ? { name, get: (q) => t.cell(q, col.index) } : null)).test(r)).sort((a, b) => t.cell(b, col.index) - t.cell(a, col.index));
  const u = new FITSTable(tableFitsFile(t, keep).buffer, parseFITS(tableFitsFile(t, keep).buffer).hdus[1]);
  assert.equal(u.nrows, keep.length);
  assert.deepEqual([...Array(u.nrows).keys()].map((k) => u.cell(k, col.index)), keep.map((r) => t.cell(r, col.index)));
});

import { PLOT_STYLES, plotStyleKey, dotSize, stepRuns, fillBase } from '../js/plot-styles.js';
test('table plot styles: step runs, fill base, dot sizes, old names', () => {
  assert.deepEqual(Object.keys(PLOT_STYLES), ['line', 'step', 'stepfill', 'dots']);
  assert.equal(plotStyleKey('histogram'), 'step');
  assert.equal(plotStyleKey('points'), 'dots');
  assert.equal(plotStyleKey('nonsense'), 'line');
  // Uneven X, out of order: steps in X order, each reaching halfway to its neighbors, the ends as far out as in
  assert.deepEqual(stepRuns([3, 0, 1], [30, 0, 10]), [[[-0.5, 0.5, 0], [0.5, 2, 10], [2, 4, 30]]]);
  // A blank Y (or one a log axis can't show) makes a gap
  assert.equal(stepRuns([0, 1, 2, 3], [1, NaN, 2, 3]).length, 2);
  assert.equal(stepRuns([0, 1, 2], [1, 0, 2], { keep: (y) => y > 0 }).length, 2);
  // A histogram: each step is its bin; touching bins make one run, a missing bin a gap
  assert.deepEqual(stepRuns([0.5, 1.5, 2.5], [4, 0, 2], { bin: 1 }), [[[0, 1, 4], [1, 2, 0], [2, 3, 2]]]);
  assert.equal(stepRuns([0.5, 1.5, 2.5], [4, 0, 2], { bin: 1, keep: (y) => y > 0 }).length, 2);
  assert.deepEqual(stepRuns([5], [7]), [[[5, 5, 7]]]);
  assert.deepEqual(stepRuns([], []), []);
  // The fill ends at zero, or at the edge nearest zero
  assert.equal(fillBase((v) => 100 - v, 0, 200, false), 100);
  assert.equal(fillBase((v) => 300 - v, 0, 200, false), 200);
  assert.equal(fillBase((v) => -50 - v, 0, 200, false), 0);
  assert.equal(fillBase((v) => 100 - v, 0, 200, true), 200);
  // Auto keeps the old points' look; a chosen size is kept
  assert.deepEqual(dotSize('auto', 100), { d: 2.6, alpha: 0.9 });
  assert.deepEqual(dotSize('auto', 25000), { d: 1.4, alpha: 0.55 });
  assert.equal(dotSize('6', 100).d, 6);
});
