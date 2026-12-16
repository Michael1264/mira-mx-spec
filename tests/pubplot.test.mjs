// Publication plot: stacks of spectra (offsets, the automatic spacing) and the Legend's names beside the spectra
import test from 'node:test';
import assert from 'node:assert/strict';
import { stackSeries, autoOffset, pubGroups, drawPubPlot, PUB_DEFAULTS, PUB_LEGEND } from '../js/pubplot.js';

const spec = {
  series: [
    { name: 'A', x: [1, 2, 3], y: [0, 1, 0], group: 0 },
    { name: 'A: continuum', x: [1, 3], y: [0, 0], group: 0 },
    { name: 'B', x: [1, 2, 3], y: [0, 2, 0], group: 1 },
    { name: 'C', x: [1, 2, 3], y: [5, 5, 5], group: 2 },
  ],
};

test('groups: a spectrum with its curves is one', () => {
  assert.equal(pubGroups(spec), 3);
  assert.equal(pubGroups({ series: [{ x: [1], y: [1] }, { x: [1], y: [1] }] }), 2); // no group: each series its own
});

test('a stack raises each group above the next, the first at the top', () => {
  const s = stackSeries(spec, { offset: 10 });
  assert.deepEqual(s[0].y, [20, 21, 20]);
  assert.deepEqual(s[1].y, [20, 20]); // the continuum moves with its spectrum
  assert.deepEqual(s[2].y, [10, 12, 10]);
  assert.deepEqual(s[3].y, [5, 5, 5]);
  assert.equal(stackSeries(spec, { offset: 0 }), spec.series);
  assert.equal(stackSeries(spec, { offset: 10, logY: true }), spec.series); // not on a log axis
  assert.deepEqual(spec.series[0].y, [0, 1, 0]); // the data are not changed
});

test('the automatic offset is the largest spread, with room, inside the X limits', () => {
  assert.equal(autoOffset(spec), 2.2);
  assert.equal(autoOffset(spec, { xMin: 2.5, xMax: 3 }), 0); // one value a group: no spread
  assert.equal(autoOffset({ series: [{ x: [1], y: [1] }] }), 0);
});

test('drawing a stack with names beside it and a reversed Y axis', () => {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === 'measureText' ? (s) => ({ width: String(s).length * 5 }) : (...a) => { calls.push([k, ...a]); }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  assert.ok(PUB_LEGEND.beside);
  const r = drawPubPlot(ctx, spec, { ...PUB_DEFAULTS, legend: 'beside', offset: 10, invertY: true }, 252, 187);
  assert.ok(r.plot.w > 10 && r.plot.h > 10);
  const names = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  for (const n of ['A', 'B', 'C']) assert.ok(names.includes(n), `${n} beside its spectrum`);
  assert.ok(!names.includes('A: continuum'), 'a curve of a spectrum is not named again');
});

test('Normalize divides each group by its spectrum median, before the offset', () => {
  const sp = { series: [
    { name: 'bright', x: [1, 2, 3], y: [100, 200, 300], group: 0 },
    { name: 'bright: continuum', x: [1, 3], y: [200, 200], group: 0 },
    { name: 'faint', x: [1, 2, 3], y: [1, 2, 3], yerr: [0.2, 0.2, 0.2], group: 1 },
  ] };
  const s = stackSeries(sp, { normalize: true, offset: 1 });
  assert.deepEqual(s[0].y, [1.5, 2, 2.5]);
  assert.deepEqual(s[1].y, [2, 2]);
  assert.deepEqual(s[2].y, [0.5, 1, 1.5]);
  assert.deepEqual(s[2].yerr, [0.1, 0.1, 0.1]);
  assert.equal(autoOffset(sp, { normalize: true }), 1.1);
});
