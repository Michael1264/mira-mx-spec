// The graphics card's spectrum drawing (js/gl-plot.js): the vertices it sends to the card, and its fingerprints
import test from 'node:test';
import assert from 'node:assert/strict';
import { lineVertices, bandVertices, fingerprint } from '../js/gl-plot.js';
import { stepCorners } from '../js/plot-style.js';

test('joined line: points less the references, blank points NaN', () => {
  const v = lineVertices([10, 11, 12, 13], [5, NaN, 7, 8], false, 10, 5);
  assert.deepEqual(Array.from(v.slice(0, 2)), [0, 0]);
  assert.ok(Number.isNaN(v[2]) && Number.isNaN(v[3]));
  assert.deepEqual(Array.from(v.slice(4)), [2, 2, 3, 3]);
});

test('steps: the same corners as the 2-D drawing (stepCorners), runs split at blanks', () => {
  const wave = [1, 2, 4, 5, 6, 8], flux = [1, 2, 3, NaN, 5, 6];
  const v = lineVertices(wave, flux, true, 0, 0);
  const runs = stepCorners(wave.map((x, i) => (Number.isFinite(flux[i]) ? { x, y: flux[i] } : null)));
  const corners = [];
  for (let i = 0; i < wave.length; i++) if (!Number.isNaN(v[4 * i])) corners.push([v[4 * i], v[4 * i + 1]], [v[4 * i + 2], v[4 * i + 3]]);
  assert.deepEqual(corners, runs.flat());
  assert.ok(Number.isNaN(v[12]) && Number.isNaN(v[15])); // the blank point's corners
});

test('error band: flux − error and flux + error, blank where either is', () => {
  const v = bandVertices([1, 2, 3], [10, 20, NaN], [1, NaN, 1], 1, 10);
  assert.deepEqual(Array.from(v.slice(0, 3)), [0, -1, 1]);
  assert.ok(v.slice(3).every(Number.isNaN));
});

test('32-bit numbers kept relative to the first point keep small steps on large values', () => {
  const wave = [1e9, 1e9 + 0.5, 1e9 + 1];
  const v = lineVertices(wave, [1, 1, 1], false, wave[0], 1);
  assert.deepEqual([v[0], v[2], v[4]], [0, 0.5, 1]);
});

test('fingerprint: changes with any value of a spectrum, the same for the same values', () => {
  const a = Float64Array.from({ length: 5000 }, (_, i) => Math.sin(i));
  const h = fingerprint(a);
  assert.equal(fingerprint(Float64Array.from(a)), h);
  a[1234] += 1e-12;
  assert.notEqual(fingerprint(a), h);
  assert.notEqual(fingerprint([1, 2, 3]), fingerprint([1, 2, 4]));
});
