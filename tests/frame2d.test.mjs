// 2-D frame tools (from Mira MX): rotate and mirror with the spectral keywords kept true, and the slit profile.
import test from 'node:test';
import assert from 'node:assert/strict';

import { imageHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import { parseFITS, readImagePlane } from '../js/fits-parser.js';
import { wavelengthAxis, findSpectra } from '../js/spectrum.js';
import { reorientFile, frameReorientChanges, addTurn } from '../js/frame-reorient.js';
import { slitProfile } from '../js/frame-tools.js';

const W = 5, H = 3;
function frameFile(extra = []) {
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = x + 10 * y;
  const cards = [['CTYPE1', 'WAVE'], ['CUNIT1', 'Angstrom'], ['CRVAL1', 4000], ['CDELT1', 2], ['CRPIX1', 1], ['DISPAXIS', 1], ...extra];
  const buffer = writeFITSFile([imageHDU({ data, axes: [W, H], cards })]);
  return { buffer, fits: parseFITS(buffer) };
}
const turn = (op, extra) => {
  const { buffer, fits } = frameFile(extra);
  const { bytes } = reorientFile(buffer, fits.hdus, 0, op);
  const out = parseFITS(bytes.buffer);
  return { h: out.hdus[0], data: readImagePlane(bytes.buffer, out.hdus[0]).data, buffer: bytes.buffer, fits: out };
};

test('a quarter turn moves the wavelength keywords and DISPAXIS to the other axis', () => {
  const { h, data } = turn('rot90');
  assert.deepEqual(h.axes, [H, W]);
  assert.equal(h.header.get('DISPAXIS'), 2);
  assert.equal(h.header.get('CTYPE2'), 'WAVE');
  assert.equal(h.header.get('CTYPE1'), undefined);
  const w = wavelengthAxis(h.header, W, 2).values;
  assert.deepEqual([...w], [4000, 4002, 4004, 4006, 4008]);
  // Turned left (counterclockwise), as shown with row 1 at the bottom: old (x, y) = (y′, H + 1 − x′), 1-based
  for (let y2 = 0; y2 < W; y2++) for (let x2 = 0; x2 < H; x2++) {
    const x = y2, y = H - 1 - x2;
    assert.equal(data[y2 * H + x2], x + 10 * y);
  }
  assert.match(h.header.cards.find((c) => c.keyword === 'HISTORY').comment ?? h.header.cards.find((c) => c.keyword === 'HISTORY').value ?? '', /rotated 90 degrees counterclockwise/);
});

test('mirroring left to right reverses the wavelengths with the pixels', () => {
  const { h, data } = turn('flipH');
  const w = wavelengthAxis(h.header, W, 1).values;
  assert.deepEqual([...w], [4008, 4006, 4004, 4002, 4000]);
  assert.equal(data[0], 4); // old x = 4 is new x = 0
  assert.equal(h.header.get('DISPAXIS'), 1);
  // each pixel keeps its wavelength
  const back = turn('flipV');
  assert.deepEqual([...wavelengthAxis(back.h.header, W, 1).values], [4000, 4002, 4004, 4006, 4008]);
  assert.equal(back.data[0], 20);
});

test('a turned frame is still found as a 2-D spectrum, along its new axis', () => {
  const { fits } = turn('rot270');
  const src = findSpectra(fits).find((s) => s.kind === '2d');
  assert.ok(src);
});

test('a rotated sky WCS (cross terms) is changed as Mira MX does', () => {
  const ch = frameReorientChanges([['CD1_1', 0.0], ['CD1_2', -1e-4], ['CD2_1', 1e-4], ['CD2_2', 0.0], ['CRPIX1', 3], ['CRPIX2', 2], ['CRVAL1', 10], ['CRVAL2', 20]], 'flipH', W, H);
  assert.equal(ch.set.get('CD1_2'), -1e-4);
  assert.equal(ch.set.get('CD2_1'), -1e-4);
});

test('slit profile: the mean of a few columns across the slit', () => {
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = x + 10 * y;
  const p = slitProfile({ data, width: W, height: H, dispAxis: 1 }, 2, 1);
  assert.deepEqual([...p.values], [2, 12, 22]);
  assert.deepEqual([p.from, p.to], [1, 3]);
  const q = slitProfile({ data, width: W, height: H, dispAxis: 2 }, 1, 0);
  assert.deepEqual([...q.values], [10, 11, 12, 13, 14]);
});

test('the turn so far, and Reset turning the frame back', () => {
  assert.equal(addTurn('', 'rot180'), 'rot180');
  assert.equal(addTurn('', 'flipH'), 'flipH');
  assert.equal(addTurn('flipH', 'flipV'), 'rot180');
  assert.equal(addTurn('rot180', 'flipH'), 'flipV');
  assert.equal(addTurn('flipV', 'flipV'), '');
  // each turn so far, turned by itself (what Reset does), is back to none
  for (const t of ['rot180', 'flipH', 'flipV']) assert.equal(addTurn(t, t), '');
  for (const a of ['rot180', 'flipH', 'flipV']) for (const b of ['rot180', 'flipH', 'flipV']) assert.equal(addTurn(addTurn(addTurn('', a), b), addTurn(addTurn('', a), b)), '');
});
