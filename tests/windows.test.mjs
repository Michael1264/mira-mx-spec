// Movable windows and the theme (ported from Mira MX).
import test from 'node:test';
import assert from 'node:assert/strict';

import { clampPosition } from '../js/dialog-move.js';
import { defaultSettings, validateSettings } from '../js/settings.js';

test('a moved window keeps part of its title bar on the screen', () => {
  assert.deepEqual(clampPosition(100, 50, 600, 40, 1400, 900), { left: 100, top: 50 });
  assert.deepEqual(clampPosition(-2000, -30, 600, 40, 1400, 900), { left: 160 - 600, top: 0 });
  assert.deepEqual(clampPosition(5000, 5000, 600, 40, 1400, 900), { left: 1400 - 160, top: 900 - 40 });
});

test('the theme setting: dark by default, only the three choices', () => {
  assert.equal(defaultSettings().theme, 'dark');
  assert.equal(validateSettings({ theme: 'light' }).settings.theme, 'light');
  assert.equal(validateSettings({ theme: 'purple' }).settings.theme, 'dark');
});
