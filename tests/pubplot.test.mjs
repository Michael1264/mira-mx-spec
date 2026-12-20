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

import { fitLegend, PUB_LEGEND_SIZES } from '../js/pubplot.js';

test('Legend (pt): a legend larger than half the plot is drawn smaller, or left out', () => {
  // the rule: at most half the plot box's width and height; smaller in steps down to 0.7 of the size (never under 5 pt)
  const box = (rows, chars) => (ls) => ({ w: ls * (3 + chars * 0.5), h: ls * 1.4 * rows });
  const fits = fitLegend(box(2, 10), 8, 100, 75);
  assert.deepEqual([fits.size, fits.shrunk, fits.hidden], [8, false, false]);
  const shrunk = fitLegend(box(8, 10), 8, 100, 75);        // 8 rows at 8 pt: 89.6 pt tall, over 75
  assert.ok(shrunk.shrunk && !shrunk.hidden && shrunk.size < 8 && shrunk.size >= 5.6 && shrunk.h <= 75, JSON.stringify(shrunk));
  const hidden = fitLegend(box(30, 10), 8, 100, 75);
  assert.ok(hidden.hidden && hidden.size >= 5.6 - 1e-9);
  assert.equal(fitLegend(box(30, 10), 6, 100, 75).size, 5, 'never under 5 pt');
  assert.ok(fitLegend(box(2, 200), 8, 100, 75).hidden, 'too wide: left out');
  assert.equal(PUB_LEGEND_SIZES[0], 'auto');
  assert.equal(PUB_DEFAULTS.legendSize, 'auto');
  // in the plot: the text measures with the lettering's size
  const draw = (n, o = {}, W = 252, H = 187.2) => {
    const calls = [];
    const ctx = new Proxy({ font: '9px serif' }, {
      get: (t, k) => (k in t ? t[k] : k === 'measureText' ? (s) => ({ width: String(s).length * 0.55 * Number(/([\d.]+)px/.exec(t.font)?.[1] ?? 9) }) : (...a) => { calls.push([k, ...a]); }),
      set: (t, k, v) => { t[k] = v; return true; },
    });
    const series = [...Array(n)].map((_, k) => ({ name: `Comparison star C${k + 1}`, x: [0, 1, 2], y: [k, k + 1, k] }));
    const r = drawPubPlot(ctx, { series }, { ...PUB_DEFAULTS, legend: 'ur', ...o }, W, H);
    return { r, names: calls.filter((c) => c[0] === 'fillText').map((c) => c[1]) };
  };
  const two = draw(2);
  assert.deepEqual([two.r.legend.hidden, two.r.legend.shrunk], [false, false]);
  assert.ok(Math.abs(two.r.legend.size - PUB_DEFAULTS.fontSize * 0.9) < 1e-9, 'Auto: 0.9 of the lettering');
  assert.ok(two.names.includes('Comparison star C2'));
  const many = draw(30);
  assert.ok(many.r.legend.hidden && many.r.legend.count === 30);
  assert.ok(!many.names.includes('Comparison star C1'), 'a legend that does not fit is not drawn');
  const small = draw(4, { legendSize: 6 });
  assert.equal(small.r.legend.asked, 6);
  assert.ok(!small.r.legend.hidden && small.r.legend.size <= 6);
  assert.equal(draw(4, { legend: 'off' }).r.legend, null);
  assert.equal(draw(4, { legend: 'beside' }).r.legend, null, 'names beside the spectra: no legend box');
  // Right of the plot and below it: the plot box gives up the room, the legend is framed outside it
  const inside = draw(6, { legendSize: 6 }).r;
  const right = draw(6, { legend: 'right', legendSize: 6 }, 504, 309.6).r;
  assert.ok(!right.legend.hidden && right.legend.place === 'right');
  const wide = draw(6, { legend: 'ur', legendSize: 6 }, 504, 309.6).r;
  assert.ok(right.plot.w < wide.plot.w && right.plot.w >= wide.plot.w * 0.6 - 1e-6, `${right.plot.w} vs ${wide.plot.w}`);
  assert.equal(right.plot.h, wide.plot.h);
  const below = draw(6, { legend: 'below', legendSize: 6 }).r;
  assert.ok(!below.legend.hidden && below.plot.h < inside.plot.h && below.plot.w === inside.plot.w);
  // many entries: below fits them in rows where inside they don't
  assert.ok(draw(12).r.legend.hidden);
  assert.ok(!draw(12, { legend: 'below' }, 504, 309.6).r.legend.hidden);
  // a long name wraps beside the plot
  const long = draw(3, { legend: 'right', names: ['A very long comparison star name with many words', 'B', 'C'] }, 504, 309.6);
  assert.ok(!long.r.legend.hidden);
  assert.ok(long.names.some((t) => t.startsWith('A very long')) && !long.names.includes('A very long comparison star name with many words'), 'wrapped');
});
