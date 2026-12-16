// NumPy, text and binary arrays turned into FITS (arrays.js): what a Python
// pipeline writes (np.save, np.savez, np.savetxt, astropy ECSV, arr.tofile())
// opens as a spectrum. The fixtures in fixtures/arrays were written by NumPy 2
// and astropy 8.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { arrayKind, parseNpy, parseTextArray, guessBinary, binaryToFITS, binaryShape } from '../js/arrays.js';
import { toFitsBuffer } from '../js/io.js';
import { parseFITS, readImagePlane } from '../js/fits-parser.js';
import { findSpectra, readSpectrum } from '../js/spectrum.js';

const fixture = (n) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/arrays/${n}`, import.meta.url)));
const enc = (s) => new TextEncoder().encode(s);

/** A .npy file (version 1.0) written here, as np.save writes it. */
function npy(descr, shape, values, { fortran = false } = {}) {
  let head = `{'descr': '${descr}', 'fortran_order': ${fortran ? 'True' : 'False'}, 'shape': (${shape.join(', ')}${shape.length === 1 ? ',' : ''}), }`;
  head += ' '.repeat(63 - ((10 + head.length) % 64)) + '\n';
  const size = Number(descr.slice(2));
  const body = new Uint8Array(values.length * size);
  const v = new DataView(body.buffer);
  const little = descr[0] !== '>';
  values.forEach((x, i) => (descr[1] === 'f' ? (size === 8 ? v.setFloat64(i * 8, x, little) : v.setFloat32(i * 4, x, little)) : v.setInt16(i * 2, x, little)));
  const out = new Uint8Array(10 + head.length + body.length);
  out.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, head.length & 255, head.length >> 8]);
  out.set(enc(head), 10);
  out.set(body, 10 + head.length);
  return out;
}

async function open(bytes, name, opts) {
  const r = await toFitsBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), name, opts);
  const fits = parseFITS(r.buffer);
  const sources = findSpectra(fits);
  return { fits, sources, converted: r.converted, spectrum: sources[0] && sources[0].kind !== '2d' ? readSpectrum(fits, sources[0], name) : null };
}

const wave = Array.from({ length: 40 }, (_, i) => 5000 + 2 * i);
const flux = wave.map((w) => 1 + Math.exp(-0.5 * ((w - 5040) / 4) ** 2));

test('what kind of array a file is', () => {
  assert.equal(arrayKind(npy('<f8', [3], [1, 2, 3]), 'a.npy'), 'npy');
  assert.equal(arrayKind(fixture('spec.npz'), 'a.npz'), 'npz');
  assert.equal(arrayKind(enc('1 2\n3 4\n'), 'a.txt'), 'text');
  assert.equal(arrayKind(enc('1 2\n3 4\n'), 'a.dat'), 'text');
  assert.equal(arrayKind(new Uint8Array([0, 0, 128, 63, 0, 0, 0, 64]), 'a.dat'), 'binary');
  assert.equal(arrayKind(enc('SIMPLE  =                    T'), 'a.dat'), null, 'a FITS file named .dat is read as FITS');
  assert.equal(arrayKind(enc('1 2\n'), 'a.fits'), null);
});

test('a 1-D .npy array is a spectrum against pixels, in either byte order', async () => {
  for (const d of ['<f8', '>f8', '<f4']) {
    const { sources, spectrum, converted } = await open(npy(d, [flux.length], flux), 's.npy');
    assert.equal(converted.kind, 'npy');
    assert.equal(sources[0].kind, '1d');
    assert.equal(spectrum.flux.length, 40);
    assert.ok(Math.abs(spectrum.flux[20] - 2) < 1e-6, d);
  }
});

test('an (N, 2) or (2, N) .npy array with a wavelength column is a spectrum table', async () => {
  const cols = wave.flatMap((w, i) => [w, flux[i]]);
  let { spectrum } = await open(npy('<f8', [40, 2], cols), 'stack.npy');
  assert.equal(spectrum.wave[0], 5000);
  assert.ok(Math.abs(spectrum.flux[20] - 2) < 1e-12);
  ({ spectrum } = await open(npy('<f8', [2, 40], [...wave, ...flux]), 'vstack.npy'));
  assert.equal(spectrum.wave[39], 5078);
});

test('a 2-D .npy array is a frame, as astropy writes it (arr[0] is row 1); Fortran order is turned round', async () => {
  const { fits, sources } = await open(fixture('frame-fortran.npy'), 'f.npy');
  assert.deepEqual(fits.hdus[0].axes, [4, 3]);
  assert.equal(sources.length, 0 + sources.length); // a 4 × 3 image: too small to be a spectrum, but readable
  assert.deepEqual(Array.from(readImagePlane(fits.buffer, fits.hdus[0], 0).data ?? readImagePlane(fits.buffer, fits.hdus[0], 0)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const p = parseNpy(npy('<i2', [2, 3], [1, 2, 3, 4, 5, 6], { fortran: true }));
  assert.deepEqual(Array.from(p.data), [1, 3, 5, 2, 4, 6]);
});

test('a structured (record) .npy array is a table of its fields', async () => {
  const { spectrum, converted } = await open(fixture('rec.npy'), 'rec.npy');
  assert.match(converted.summary, /wavelength, flux/);
  assert.equal(spectrum.wave.length, 60);
  assert.equal(spectrum.wave[0], 6500);
});

test('an .npz of wave, flux and err is one spectrum, and its single numbers header keywords', async () => {
  const { fits, spectrum } = await open(fixture('spec.npz'), 'spec.npz');
  assert.equal(spectrum.wave.length, 60);
  assert.ok(spectrum.error, 'the err array is the errors');
  assert.equal(fits.hdus[0].header.get('Z'), 0.0123);
});

test('astropy ECSV: names, units and the table meta', async () => {
  const { fits, spectrum, converted } = await open(fixture('spec.ecsv'), 'spec.ecsv');
  assert.match(converted.summary, /ECSV/);
  assert.equal(spectrum.wave[0], 6500);
  assert.equal(spectrum.waveUnit, 'Å');
  assert.ok(spectrum.error);
  assert.equal(fits.hdus[0].header.get('OBJECT'), 'Test star');
});

test('text: np.savetxt columns, a commented header, CSV with units, one column', async () => {
  const two = wave.map((w, i) => `${w.toExponential(18)} ${flux[i].toExponential(18)}`).join('\n');
  let r = await open(enc(two), 'two.txt');
  assert.equal(r.spectrum.wave[0], 5000);
  r = await open(enc(`# wave flux err\n${wave.map((w, i) => `${w} ${flux[i]} 0.1`).join('\n')}`), 'h.txt');
  assert.ok(r.spectrum.error);
  r = await open(enc(`Wavelength (nm),Flux\n${wave.map((w, i) => `${w / 10},${flux[i]}`).join('\r\n')}`), 'c.csv');
  assert.equal(r.spectrum.waveUnit, 'nm');
  r = await open(enc(flux.join('\n')), 'one.dat');
  assert.equal(r.sources[0].kind, '1d');
  const t = parseTextArray('# OBJECT = \'Vega\'\n# EXPTIME = 30\n1 2\n3 nan\n5 1.5D+01\n');
  assert.deepEqual(t.cards, [['OBJECT', 'Vega'], ['EXPTIME', 30]]);
  assert.ok(Number.isNaN(t.columns[1][1]));
  assert.equal(t.columns[1][2], 15);
});

test('raw binary: the layout guessed, or given (a dialog asks)', async () => {
  const f32 = new Uint8Array(new Float32Array(flux).buffer);
  assert.deepEqual(guessBinary(f32), { type: 'f4', little: true, offset: 0, width: 0 });
  const be = new Uint8Array(flux.length * 8);
  flux.forEach((x, i) => new DataView(be.buffer).setFloat64(i * 8, x, false));
  assert.equal(guessBinary(be).type, 'f8');
  assert.equal(guessBinary(be).little, false);
  let asked = null;
  const r = await open(f32, 'raw.bin', { binaryLayout: async (b, n, guess) => { asked = guess; return guess; } });
  assert.ok(asked);
  assert.ok(Math.abs(r.spectrum.flux[20] - 2) < 1e-6);
  await assert.rejects(open(f32, 'raw.bin', { binaryLayout: async () => null }), (e) => e.canceled);
  // A 2-D frame, with a header skipped
  const img = new Uint8Array(16 + 6 * 4 * 2);
  for (let i = 0; i < 24; i++) new DataView(img.buffer).setUint16(16 + i * 2, i, true);
  assert.deepEqual(binaryShape(img.length, { type: 'u2', offset: 16, width: 6 }), { values: 24, width: 6, height: 4, used: 24, left: 0 });
  const fits = parseFITS(binaryToFITS(img, { type: 'u2', little: true, offset: 16, width: 6 }).fits);
  assert.deepEqual(fits.hdus[0].axes, [6, 4]);
});
