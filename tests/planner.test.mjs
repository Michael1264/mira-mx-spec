// The Airmass planner's sums (planner.js, from Mira MX): the night's twilights, airmass, and a target's best time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OBSERVATORIES, nightOf, airmassAt, summary, plan, planTable, parseAngle, dateFromJd } from '../js/planner.js';

const kpno = OBSERVATORIES.find((o) => /Kitt Peak/.test(o.name));

test('the night at Kitt Peak on the June solstice', () => {
  const n = nightOf(2026, 6, 21, kpno);
  // Sunset about 19:35 MST (02:35 UTC on the 22nd), sunrise about 05:20 MST (12:20 UTC)
  const set = dateFromJd(n.sunSet), rise = dateFromJd(n.sunRise);
  assert.equal(set.toISOString().slice(0, 10), '2026-06-22');
  assert.ok(Math.abs(set.getUTCHours() * 60 + set.getUTCMinutes() - (2 * 60 + 35)) < 15, set.toISOString());
  assert.ok(Math.abs(rise.getUTCHours() * 60 + rise.getUTCMinutes() - (12 * 60 + 20)) < 15, rise.toISOString());
  assert.ok(n.astronomicalSet > n.nauticalSet && n.nauticalSet > n.civilSet && n.civilSet > n.sunSet);
});

test('airmass and a target’s best time', () => {
  assert.equal(airmassAt(90), 1);
  assert.ok(Math.abs(airmassAt(30) - 1.995) < 0.01);
  assert.equal(airmassAt(2), null);
  const vega = { name: 'Vega', ra: parseAngle('18 36 56.3') * 15, dec: parseAngle('+38 47 01') };
  const n = nightOf(2026, 6, 21, kpno);
  const s = summary(vega, kpno, n.nauticalSet, n.nauticalRise, { maxAirmass: 2 });
  // Vega passes almost overhead at Kitt Peak (dec 38.8°, latitude 32°): airmass about 1.01 at the meridian, around local midnight in June
  assert.ok(s.transit && Math.abs(s.transit.airmass - 1.006) < 0.01);
  assert.ok(s.good.hours > 6);
  const pl = plan([vega], kpno, n.nauticalSet, n.nauticalRise, 30);
  const lines = planTable(pl, 0, { utcOffsetHours: -7 });
  assert.match(lines[0], /\tAirmass\t/);
  assert.equal(lines.length, pl.times.length + 1);
});

test('Airmass planner: moonrise and moonset, and the Moon’s phase (from Mira MX)', async () => {
  const { nightOf, moonEvents, moonPhaseName, moonAt, MOON_RISE_ALT } = await import('../js/planner.js');
  const site = { lat: 31.958, lon: -111.6 };
  const n = nightOf(2026, 12, 2, site);
  const r = moonEvents(n.noon, n.noon + 1, site);
  assert.deepEqual(r.events.map((e) => e.kind), ['set', 'rise']);
  for (const e of r.events) assert.ok(Math.abs(moonAt(e.jd, site).alt - MOON_RISE_ALT) < 0.02);
  // astropy's Moon (DE ephemeris) is 0.833° below the horizon at 20:28 and 09:14 UTC (within a minute)
  const utc = (e) => new Date((e.jd - 2440587.5) * 86400000).toISOString().slice(11, 16);
  assert.ok(['20:27', '20:28', '20:29'].includes(utc(r.events[0])) && ['09:13', '09:14', '09:15'].includes(utc(r.events[1])));
  assert.equal(r.phase, 'waning crescent');
  assert.equal(moonPhaseName(0.5, true), 'first quarter');
  assert.equal(moonPhaseName(0.99, false), 'full Moon');
  assert.equal(moonPhaseName(0.7, true), 'waxing gibbous');
});
