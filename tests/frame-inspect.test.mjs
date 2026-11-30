// Frame inspection (row and column plots, pixel table, region histogram) and
// contrast and brightness by mouse, from Mira MX.
import test from 'node:test';
import assert from 'node:assert/strict';

import { frameXY, frameDS, frameValue, rowValues, columnValues, pixelTable, pixelTableText, regionHistogram, regionHistogramText, plotScale, chooseBins, regionStats } from '../js/frame-inspect.js';
import { adjustByDrag } from '../js/frame-view.js';

/** A 6 × 4 frame whose value is 10·y + x. */
function frame(dispAxis = 1) {
  const width = 6, height = 4, data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = 10 * y + x;
  return { data, width, height, dispAxis };
}

test('dispersion and spatial pixels map to file pixels on either axis', () => {
  const f1 = frame(1), f2 = frame(2);
  assert.deepEqual(frameXY(f1, 3, 1), { x: 3, y: 1 });
  assert.deepEqual(frameXY(f2, 3, 1), { x: 1, y: 3 });
  assert.deepEqual(frameDS(f2, 1, 3), { d: 3, s: 1 });
  assert.equal(frameValue(f1, 3, 1), 13);
  assert.equal(frameValue(f2, 3, 1), 31);
  assert.ok(Number.isNaN(frameValue(f1, 9, 0)));
});

test('the row plot runs along the dispersion and the column plot across the slit', () => {
  const r = rowValues(frame(1), 2, 1, 4);
  assert.deepEqual([...r.values], [21, 22, 23, 24]);
  const c = columnValues(frame(1), 5);
  assert.deepEqual([...c.values], [5, 15, 25, 35]);
  // Dispersion along y: a row is a file column
  const r2 = rowValues(frame(2), 1, 0, 3);
  assert.deepEqual([...r2.values], [1, 11, 21, 31]);
  assert.deepEqual([...columnValues(frame(2), 2).values], [20, 21, 22, 23, 24, 25]);
});

test('the pixel table lists rows from the top, blank off the frame', () => {
  const t = pixelTable(frame(1), 0, 3, 3);
  assert.deepEqual(t.columns, [-1, 0, 1]);
  assert.deepEqual(t.rows.map((r) => r.y), [4, 3, 2]);
  assert.equal(t.rows[0].cells[1].inside, false);
  assert.equal(t.rows[1].cells[1].value, 30);
  const text = pixelTableText(t).split('\n');
  assert.equal(text[1], 'y \\ x\t0\t1\t2');
  assert.equal(text[3], '4\t\t30\t31');
});

test('the region histogram counts the square, with one bin per value for small integers', () => {
  const h = regionHistogram(frame(1), 2, 1, 3);
  assert.equal(h.stats.n, 9);
  assert.equal(h.stats.mean, 12);
  assert.equal(h.center, 12);
  assert.equal(h.counts.reduce((a, b) => a + b, 0), 9);
  assert.equal(h.bins.width, 1);
  const edge = regionHistogram(frame(1), 0, 0, 3);
  assert.equal(edge.stats.n, 4);
  assert.equal(edge.stats.blank, 5);
  assert.match(regionHistogramText(edge), /blank or off the frame 5/);
  const many = chooseBins(regionStats(Float64Array.from({ length: 400 }, (_, i) => i * 0.37)));
  assert.equal(many.count, 20);
});

test('the plot scale maps the lowest value to 0 and the highest to 1, also on log', () => {
  const s = plotScale([2, 5, NaN, 12]);
  assert.equal(s.f(2), 0); assert.equal(s.f(12), 1);
  const l = plotScale([2, 5, 12], true);
  assert.equal(l.f(2), 0); assert.ok(Math.abs(l.f(12) - 1) < 1e-12); assert.ok(l.f(5) > 0.5);
  assert.equal(plotScale([NaN]), null);
});

test('a drag changes the contrast up and down and the brightness left and right, as in Mira MX', () => {
  assert.deepEqual(adjustByDrag(1, 0, 0, 0, 500, 200), { contrast: 1, brightness: 0 });
  assert.equal(adjustByDrag(1, 0, 0, -50, 500, 200).contrast, Math.round(Math.exp(0.75) * 100) / 100);
  assert.equal(adjustByDrag(1, 0, 0, 50, 500, 200).contrast, Math.round(Math.exp(-0.75) * 100) / 100);
  assert.equal(adjustByDrag(1, 0, 250, 0, 500, 200).brightness, 1);
  assert.equal(adjustByDrag(1, 0.5, -500, 0, 500, 200).brightness, -1);
  assert.equal(adjustByDrag(0, 0, 0, -10, 500, 200).contrast > 0, true);
  assert.equal(adjustByDrag(9, 0, 0, -400, 500, 200).contrast, 10);
});
