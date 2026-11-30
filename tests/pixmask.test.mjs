import test from 'node:test';
import assert from 'node:assert/strict';
import { findDefects, repairImage, defectList, parseDefectList, maskFromBoxes, maskPlacement, newMask } from '../js/pixmask.js';

test('pixel mask: a dead column and a hot pixel are found in a flat and repaired', () => {
  const w = 64, h = 48, flat = new Float32Array(w * h).fill(1000);
  for (let y = 0; y < h; y++) flat[y * w + 10] = 400;
  flat[20 * w + 30] = 3000;
  const r = findDefects(flat, w, h, { kind: 'flat', percent: 10 });
  assert.equal(r.columns, 1);
  assert.equal(r.data[20 * w + 30], 1);
  const light = new Float32Array(w * h).map((_, i) => i % w);
  for (let y = 0; y < h; y++) light[y * w + 10] = 0;
  const fixed = repairImage(light, w, h, r.data, { method: 'interp' });
  assert.equal(fixed.data[5 * w + 10], 10);
  assert.equal(fixed.repaired, h + 1);
});

test('pixel mask: a defect list round-trips, and a trimmed frame is placed by LTV', () => {
  const m = maskFromBoxes([{ x1: 3, x2: 3, y1: 0, y2: 9 }, { x1: 5, x2: 6, y1: 2, y2: 2 }], 10, 10);
  const back = maskFromBoxes(parseDefectList(defectList(m)).boxes, 10, 10);
  assert.deepEqual([...back.data], [...m.data]);
  assert.deepEqual(maskPlacement(newMask(100, 100), 80, 60, { x: -10, y: -20 }), { dx: 10, dy: 20, how: 'ltv' });
  assert.equal(maskPlacement(newMask(100, 100), 80, 60), null);
});
