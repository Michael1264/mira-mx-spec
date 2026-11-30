// The slit's position angle from the header: the keyword list of Settings, rotator offsets, the WCS, ESO HIERARCH keywords.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

import { slitPaFromHeader, slitPaFromWcs, slitFromHeader, slitAngle, checkSlitPaKeys, normalizeSlitKey, DEFAULT_SLIT_PA_KEYS } from '../js/sky.js';
import { FITSHeader, parseCard, hierarchCard } from '../js/fits-parser.js';
import { validateSettings, defaultSettings } from '../js/settings.js';

const hdr = (o) => ({ get: (k) => o[k] });
const card = (text) => parseCard(text.padEnd(80));
const fitsHeader = (lines) => new FITSHeader(lines.map(card));
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);

test('the first keyword of the list that the header has is used, and named', () => {
  const p = slitPaFromHeader(hdr({ PA: 30, SKYPA: 10, SLITPA: 45 }));
  assert.equal(p.key, 'SLITPA'); assert.equal(p.pa, 45); assert.equal(p.kind, 'sky');
  assert.equal(slitPaFromHeader(hdr({ PA: 30, SKYPA: 10 })).key, 'PA');
  assert.equal(slitPaFromHeader(hdr({ SKYPA: '12.5' })).pa, 12.5);
  // blank and non-numeric values are passed over
  assert.equal(slitPaFromHeader(hdr({ SLITPA: '', POSANGLE: 'n/a', SKYPA: 7 })).key, 'SKYPA');
  assert.equal(slitPaFromHeader(hdr({ OBJECT: 'M42' })), null);
  assert.equal(slitPaFromHeader(null), null);
});

test('the user’s order wins', () => {
  const keys = [{ key: 'skypa', kind: 'sky', offset: 0 }, { key: 'SLITPA', kind: 'sky', offset: 0 }];
  assert.equal(slitPaFromHeader(hdr({ SLITPA: 45, SKYPA: 10 }), { keys }).key, 'SKYPA');
});

test('a slit has two ends: angles are kept from 0 to 180', () => {
  assert.equal(slitAngle(-8.2), 171.8);
  assert.equal(slitAngle(180), 0);
  assert.equal(slitAngle(270), 90);
  assert.equal(slitAngle(-180), 0);
  const p = slitPaFromHeader(hdr({ POSANGLE: -30 }));
  assert.equal(p.pa, 150); assert.equal(p.raw, -30);
});

test('a rotator angle has the instrument offset added', () => {
  const keys = [{ key: 'ROTPOSN', kind: 'rotator', offset: 90 }];
  const p = slitPaFromHeader(hdr({ ROTPOSN: 30 }), { keys });
  assert.equal(p.pa, 120); assert.equal(p.raw, 30); assert.match(p.note, /rotator angle, ROTPOSN \+ 90°/);
  assert.equal(slitPaFromHeader(hdr({ ROTPOSN: 30 }), { keys: [{ key: 'ROTPOSN', kind: 'rotator', offset: -45 }] }).pa, 165);
  // With the default list (no offset), a rotator angle is used as it is, and says so
  const d = slitPaFromHeader(hdr({ ROTANGLE: 12 }));
  assert.equal(d.pa, 12); assert.match(d.note, /no instrument offset/);
  // PARANG comes after the rotator keywords, and is marked as an assumption
  const pa = slitPaFromHeader(hdr({ PARANG: -40 }));
  assert.equal(pa.key, 'PARANG'); assert.equal(pa.pa, 140); assert.match(pa.note, /parallactic/);
  assert.equal(slitPaFromHeader(hdr({ PARANG: -40, ROTPA: 5 })).key, 'ROTPA');
});

test('the slit direction comes from the WCS, along the axis across the dispersion', () => {
  // Unrotated, north up and east left: axis 2 runs north (PA 0), axis 1 runs east (PA 90)
  const base = { CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', NAXIS1: 2000, NAXIS2: 500, CD1_1: -1e-4, CD1_2: 0, CD2_1: 0, CD2_2: 1e-4 };
  assert.equal(slitPaFromWcs(hdr(base)).pa, 0); // dispersion along the longer axis 1
  assert.equal(slitPaFromWcs(hdr({ ...base, DISPAXIS: 2 })).pa, 90);
  assert.equal(slitPaFromWcs(hdr(base), 2).pa, 90);
  // Rotated 30° east of north: a step up the frame goes north and east
  const t = (30 * Math.PI) / 180, sc = 1e-4;
  const rot = { CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', NAXIS1: 2000, NAXIS2: 500, CD1_1: -sc * Math.cos(t), CD1_2: sc * Math.sin(t), CD2_1: sc * Math.sin(t), CD2_2: sc * Math.cos(t) };
  near(slitPaFromWcs(hdr(rot)).pa, 30);
  // The same with CROTA2 and CDELT (AIPS): CD1_2 = −CDELT2 sin ρ, so ρ = −30
  const crota = { CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', NAXIS1: 2000, NAXIS2: 500, CDELT1: -sc, CDELT2: sc, CROTA2: -30 };
  const w = slitPaFromWcs(hdr(crota));
  near(w.pa, 30); assert.equal(w.from, 'CROTA2');
  // PC matrix with CDELT
  const pc = { CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', NAXIS1: 2000, NAXIS2: 500, CDELT1: -sc, CDELT2: sc, PC1_1: Math.cos(t), PC1_2: -Math.sin(t), PC2_1: -Math.sin(t), PC2_2: Math.cos(t) };
  near(slitPaFromWcs(hdr(pc)).pa, 30);
  // No celestial axes, or "pixels" of 2° (binning kept in CDELT, as in raw FORS2 frames): no answer
  assert.equal(slitPaFromWcs(hdr({ CTYPE1: 'WAVE', CTYPE2: 'LINEAR', CD1_1: 1, CD2_2: 1 })), null);
  assert.equal(slitPaFromWcs(hdr({ CTYPE1: 'RA---TAN', CTYPE2: 'DEC--TAN', CDELT1: 2, CDELT2: 2, NAXIS1: 2048, NAXIS2: 1034 })), null);
  // WCS is last in the default list, and is named
  const p = slitPaFromHeader(hdr(rot));
  assert.equal(p.key, 'WCS'); assert.match(p.note, /slit along axis 2, CD matrix/);
});

test('ESO HIERARCH keywords are read by the name after HIERARCH', () => {
  const h = fitsHeader([
    'SIMPLE  =                    T',
    "HIERARCH ESO INS SLIT NAME = 'lSlit0_7arcsec' / SLIT name",
    'HIERARCH ESO INS SLIT POSANG = -8.200 / Slit posang (N=0 E=90)',
    'HIERARCH ESO INS SLIT LEN = 417.81 / Slit length in arcsec',
    'HIERARCH ESO INS SLIT WID = 0.70 / slit width in arcsec',
    'END',
  ]);
  assert.equal(h.get('ESO INS SLIT POSANG'), -8.2);
  assert.equal(h.get('eso ins slit name'), 'lSlit0_7arcsec');
  assert.equal(h.getComment('ESO INS SLIT POSANG'), 'Slit posang (N=0 E=90)');
  const s = slitFromHeader(h);
  assert.equal(s.pa, 171.8); assert.equal(s.paFrom.key, 'ESO INS SLIT POSANG');
  assert.equal(s.width, 0.7); assert.equal(s.length, 417.81);
  assert.equal(hierarchCard('HIERARCH ESO DET CHIP1 ID'), null);
  assert.equal(normalizeSlitKey(' hierarch  eso ada  posang '), 'ESO ADA POSANG');
});

test('the keyword list in the settings is checked, and kept by Restore', () => {
  assert.deepEqual(defaultSettings().slitPaKeys, DEFAULT_SLIT_PA_KEYS);
  assert.notEqual(defaultSettings().slitPaKeys, DEFAULT_SLIT_PA_KEYS); // a copy
  const mine = [{ key: 'HIERARCH ESO ADA POSANG', kind: 'sky', offset: 90 }, { key: 'WCS', kind: 'wcs' }];
  const { settings, rejected } = validateSettings({ slitPaKeys: mine });
  assert.deepEqual(rejected, []);
  assert.deepEqual(settings.slitPaKeys, [{ key: 'ESO ADA POSANG', kind: 'sky', offset: 90 }, { key: 'WCS', kind: 'wcs', offset: 0 }]);
  for (const bad of ['SLITPA', [{ key: 'PA', kind: 'guess' }], [{ key: '', kind: 'sky' }], [{ key: 'PA', kind: 'sky', offset: 1000 }], [{ key: 'P=A', kind: 'sky' }]]) {
    const r = validateSettings({ slitPaKeys: bad });
    assert.equal(r.rejected.length, 1, JSON.stringify(bad));
    assert.deepEqual(r.settings.slitPaKeys, DEFAULT_SLIT_PA_KEYS);
  }
  assert.equal(checkSlitPaKeys(new Array(41).fill({ key: 'PA', kind: 'sky' })), null);
});

// Headers of real long-slit frames from the ESO archive (public raw data), kept as text in tests/fixtures
const fixture = (name) => {
  const p = new URL(`./fixtures/${name}`, import.meta.url);
  if (!existsSync(p)) return null;
  const text = readFileSync(p, 'latin1');
  const cards = [];
  for (let i = 0; i + 80 <= text.length; i += 80) { const c = card(text.slice(i, i + 80)); cards.push(c); if (c.keyword === 'END') break; }
  return new FITSHeader(cards);
};

test('a raw FORS2 long-slit frame (NGC 718): the slit angle from ESO INS SLIT POSANG; its binning-only WCS is not used', () => {
  const h = fixture('fors2-lss-ngc718.hdr');
  assert.ok(h, 'fixture missing');
  const s = slitFromHeader(h);
  assert.equal(s.paFrom.key, 'ESO INS SLIT POSANG');
  near(s.pa, 171.8);
  assert.equal(s.width, 0.7);
  assert.equal(slitPaFromWcs(h), null);
});

test('a raw EFOSC2 long-slit frame in M42: ESO ADA POSANG + 90° agrees with the slit along x in the WCS', () => {
  const h = fixture('efosc2-ls-m42.hdr');
  assert.ok(h, 'fixture missing');
  // EFOSC2: the slit is along x, and ADA POSANG is the angle of the y axis (ESO's EFOSC2 Adaptor page)
  const ada = slitPaFromHeader(h, { keys: [{ key: 'ESO ADA POSANG', kind: 'rotator', offset: 90 }] });
  near(ada.pa, 178.69);
  const wcs = slitPaFromHeader(h, { keys: [{ key: 'WCS', kind: 'wcs' }], dispAxis: 2 });
  near(wcs.pa, ada.pa, 0.01);
  // With the default list it falls through to the WCS (ESO TEL PARANG is not PARANG)
  assert.equal(slitFromHeader(h, { dispAxis: 2 }).paFrom.key, 'WCS');
});
