// Times of observation (obs-time.js, from Mira MX), the site's longitude check
// (site-check.js), the barycentric correction (barycentric.js) and the keyword plot.
import test from 'node:test';
import assert from 'node:assert/strict';

import { FITSHeader } from '../js/fits-parser.js';
import { readObsTime } from '../js/obs-time.js';
import { checkSiteLongitude } from '../js/site-check.js';
import { baryCorrection, headerBary, baryVelocity, earthVelocity, moonGeocentric, C_KMS } from '../js/barycentric.js';
import { bjdFromUtc, ttFromUtc } from '../js/timescale.js';
import { obsTime } from '../js/wavetrend.js';
import { keywordSeries, numericKeywords, keywordSeriesCSV, X_IMAGE_NUMBER } from '../js/keyword-plot.js';

const H = (o) => new FITSHeader(Object.entries(o).map(([keyword, value]) => ({ keyword, value, comment: '' })));

test('observation times: DATE-OBS with TIME-OBS, + EXPTIME/2, MJD-OBS, DATE-AVG', () => {
  const t = readObsTime(H({ 'DATE-OBS': '2024-03-01', 'TIME-OBS': '02:00:00', EXPTIME: 600 }));
  assert.ok(Math.abs(t.mid - (2460370.5 + (2 * 3600 + 300) / 86400)) < 1e-8);
  assert.equal(t.exposure, 600);
  assert.equal(readObsTime(H({ 'DATE-AVG': '2024-01-01T00:10:00' })).from.mid, 'DATE-AVG');
  assert.ok(Math.abs(readObsTime(H({ 'MJD-OBS': 60310.25 })).start - 2460310.75) < 1e-9);
  const o = obsTime(H({ 'DATE-OBS': '2024-01-01T00:00:00', EXPTIME: 120 }));
  assert.equal(o.from, 'DATE-OBS + EXPTIME/2');
  assert.ok(Math.abs(o.mjd - (60310 + 60 / 86400)) < 1e-8);
});

test('the site longitude written west positive is caught by the sidereal time', () => {
  // Kitt Peak, 111.6° W, written as +111.6; LST worked out for the real site
  const jd = 2460370.5 + 3 / 24;
  const gmst = (280.46061837 + 360.98564736629 * (jd - 2451545)) % 360;
  const lst = (((gmst - 111.6) % 360) + 360) % 360 / 15;
  const r = checkSiteLongitude(H({ 'DATE-OBS': '2024-03-01T03:00:00', SITELAT: 31.96, SITELONG: 111.6, LST: lst }));
  assert.equal(r.status, 'corrected');
  assert.ok(Math.abs(r.lon + 111.6) < 1e-9);
});

test('barycentric correction: the Earth\'s orbit, its rotation, and the sign', () => {
  // A star at the ecliptic pole: almost nothing from the orbit
  for (const jd of [2460000.5, 2460100.5, 2460250.5]) assert.ok(Math.abs(baryCorrection(jd, 270, 66.5607).bc) < 0.02);
  // On the ecliptic: up to the Earth's orbital speed, 29.3–30.3 km/s
  let mx = 0;
  for (let d = 0; d < 366; d += 2) mx = Math.max(mx, Math.abs(baryCorrection(2460000.5 + d, 0, 0).bc));
  assert.ok(mx > 29.9 && mx < 30.4, `largest ${mx}`);
  // Near the March equinox the Earth moves toward ecliptic longitude 270° (RA 18 h, Dec −23.4°): BC is about +29.8 km/s
  const eq = baryCorrection(2460389.6, 270, -23.4393).bc;
  assert.ok(eq > 29 && eq < 30.5, `equinox ${eq}`);
  // The orbital part is the rate of change of the light-time term of BJD
  const jd = 2460500.5, ra = 83.82, dec = -5.39, h = 0.05; // a long step: a JD near 2.46 million holds only ~50 µs
  const lt = (j) => (bjdFromUtc(j, ra, dec) - ttFromUtc(j)) * 86400; // seconds, TDB−TT under 2 ms
  const rate = ((lt(jd + h) - lt(jd - h)) / (2 * h * 86400)) * C_KMS;
  assert.ok(Math.abs(rate - baryCorrection(jd, ra, dec).earth) < 0.03, `${rate} vs ${baryCorrection(jd, ra, dec).earth}`);
  // The rotation: at most 0.465 km/s × cos(latitude)
  let rot = 0;
  for (let k = 0; k < 48; k++) rot = Math.max(rot, Math.abs(baryCorrection(jd + k / 48, 0, 0, { lat: 60, lon: 10, height: 0 }).rotation));
  assert.ok(rot > 0.22 && rot < 0.234, `rotation ${rot}`);
  // The Moon: about 60 Earth radii away
  const m = moonGeocentric(2460500.5), r = Math.hypot(...m) * 149597870.7 / 6378.137;
  assert.ok(r > 55 && r < 64, `Moon at ${r} Earth radii`);
  assert.ok(Math.abs(Math.hypot(...earthVelocity(ttFromUtc(jd))) - 29.8) < 0.6);
  // Velocities add relativistically
  assert.ok(Math.abs(baryVelocity(100, 20) - (120 + (100 * 20) / C_KMS)) < 1e-9);
});

test('barycentric correction from a header, and what stops it', () => {
  const b = headerBary(H({ 'DATE-OBS': '2024-03-20T12:00:00', EXPTIME: 0, RA: '18:00:00', DEC: '-23:26:00', SITELAT: 31.96, SITELONG: -111.6 }));
  assert.ok(b.ok && b.bc > 29 && b.bc < 31, JSON.stringify(b));
  assert.equal(b.from.target, 'RA/DEC');
  assert.ok(b.site && !b.note);
  const g = headerBary(H({ 'DATE-OBS': '2024-03-20T12:00:00', OBJCTRA: '18 00 00', OBJCTDEC: '-23 26 00' }));
  assert.ok(g.ok && /rotation/.test(g.note));
  assert.ok(Math.abs(g.bc - b.bc) < 0.5);
  assert.ok(!headerBary(H({ RA: 10, DEC: 10 })).ok);
  assert.match(headerBary(H({ 'DATE-OBS': '2024-03-20T12:00:00' })).why, /target/);
  assert.equal(headerBary(H({ 'DATE-OBS': '2024-03-20T12:00:00', RA: 10, DEC: 10, SPECSYS: 'BARYCENT' })).frame, 'BARYCENT');
});

test('keyword plot: a keyword across spectra, and its CSV', () => {
  const items = [1.2, 1.5, 2.1].map((a, i) => ({ name: `s${i + 1}`, header: H({ AIRMASS: a, 'DATE-OBS': `2024-03-01T0${i}:00:00`, NAXIS: 1 }) }));
  assert.deepEqual(numericKeywords(items.map((x) => x.header)), ['AIRMASS']);
  const s = keywordSeries(items, { y: 'AIRMASS', x: X_IMAGE_NUMBER });
  assert.equal(s.points.length, 3);
  assert.equal(s.xLabel, 'Spectrum number');
  assert.match(keywordSeriesCSV(s), /^spectrum,name,Spectrum number,AIRMASS\n1,"s1",1,1\.2/);
  assert.equal(keywordSeries(items, { y: 'AIRMASS', x: 'DATE-OBS' }).xKind, 'datetime');
});

test('line velocities in the CSV are barycentric when a correction was added', async () => {
  const { measurementsToCSV, velocity } = await import('../js/measure.js');
  const m = { x0: 6550, x1: 6575, kind: 'emission', continuum: 1, center: 6564.0, fwhm: 3, flux: 5, fluxErr: 0.1, ew: -5, ewErr: 0.1, fits: {} };
  const csv = measurementsToCSV([{ spectrum: 's', rest: 6562.8, z: 0, m, model: 'none', bc: -13.5 }], 'none', { heading: true, names: false });
  const [, head, row] = csv.trim().split('\n');
  const cols = head.split(','), vals = row.split(',');
  const v = Number(vals[cols.indexOf('velocity_kms')]);
  assert.ok(Math.abs(v - baryVelocity(velocity(6564.0, 6562.8), -13.5)) < 1e-3);
  assert.equal(Number(vals[cols.indexOf('barycorr_kms')]), -13.5);
});
