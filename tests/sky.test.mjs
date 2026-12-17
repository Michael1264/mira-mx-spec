// The Star and Sky image tabs of Online data: VizieR answers, the slit on the finding chart.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  finderUrl, fitsSurvey, imageKind, slitFromHeader, slitCorners, scaleBar,
  vizierUrl, parseVizierTsv, nearestRow, STAR_CATALOGS, tychoToJohnson, standardUse, starSummary, starText, VIZIER_SERVERS,
} from '../js/sky.js';

const cat = (k) => STAR_CATALOGS.find((c) => c.key === k);

// The shape of VizieR's asu-tsv answer (comments, names, units, dashes, rows)
const TYC = `#
#   VizieR Astronomical Server vizier.cds.unistra.fr
#RESOURCE=yCat_1259
#Name: I/259
#Title: The Tycho-2 Catalogue (Hog+, 2000)

_r\tTYC1\tTYC2\tTYC3\tBTmag\tVTmag
arcmin\t\t\t\tmag\tmag
------\t----\t-----\t-\t------\t------
0.012\t3105\t2070\t1\t0.074\t0.031
0.200\t3105\t2071\t1\t11.20\t10.50

`;

test('VizieR addresses ask for the nearest rows of a catalog around a position', () => {
  const u = new URL(vizierUrl(VIZIER_SERVERS[0].url, 'I/259/tyc2', 279.2347, 38.7837, 5));
  assert.equal(u.hostname, 'vizier.cds.unistra.fr');
  assert.equal(u.searchParams.get('-source'), 'I/259/tyc2');
  assert.equal(u.searchParams.get('-c'), '279.234700 +38.783700');
  assert.equal(u.searchParams.get('-c.rs'), '5');
  assert.equal(u.searchParams.get('-sort'), '_r');
});

test('a tab-separated VizieR answer is read, and the nearest row is taken', () => {
  const t = parseVizierTsv(TYC);
  assert.deepEqual(t.columns, ['_r', 'TYC1', 'TYC2', 'TYC3', 'BTmag', 'VTmag']);
  assert.equal(t.rows.length, 2);
  const r = nearestRow(t, cat('tycho'));
  assert.ok(Math.abs(r.sep - 0.72) < 1e-9); // 0.012′ in arcseconds
  assert.equal(r.values.bt, 0.074);
  assert.equal(r.values.vt, 0.031);
  assert.equal(nearestRow(parseVizierTsv('#\n#nothing found\n'), cat('tycho')), null);
});

test('Tycho-2 BT and VT become Johnson V and B − V', () => {
  const j = tychoToJohnson(10.85, 10.0);
  assert.ok(Math.abs(j.v - (10 - 0.0765)) < 1e-9);
  assert.ok(Math.abs(j.bv - 0.7225) < 1e-9);
});

test('the spectral type says when a star makes a good telluric standard', () => {
  assert.match(standardUse('A0V'), /telluric/);
  assert.match(standardUse('B9.5 V'), /telluric/);
  assert.match(standardUse('A1Vn'), /telluric/);
  assert.equal(standardUse('A5V'), '');
  assert.equal(standardUse('B2 Ia'), '');
  assert.match(standardUse('G2V'), /solar analog/);
  assert.equal(standardUse('K0III'), '');
  assert.equal(standardUse(''), '');
});

test('the summary prefers Tycho-2 for bright stars and APASS for faint ones', () => {
  const bright = starSummary({ mk: { sep: 0.3, values: { sptype: 'A0Va', ref: '2003AJ....126.2048G', name: '' } }, tycho: { sep: 0.7, values: { bt: 0.074, vt: 0.031 } }, apass: { sep: 1, values: { v: 0.5, b: 0.6 } }, gaia: null, twomass: null });
  assert.equal(bright.sptype, 'A0Va');
  assert.ok(Math.abs(bright.v - (0.031 - 0.09 * 0.043)) < 1e-9);
  assert.match(bright.use, /telluric/);
  assert.equal(bright.rows.length, 3);
  const faint = starSummary({ apass: { sep: 1, values: { v: 12.3, b: 13.0 } }, tycho: { sep: 2, values: { bt: 13.5, vt: 12.4 } } });
  assert.equal(faint.v, 12.3);
  assert.ok(Math.abs(faint.bv - 0.7) < 1e-9);
  const g = starSummary({ gaia: { sep: 0.1, values: { g: 9, bp: 9.5, rp: 8.3, plx: 10, teff: 5800 } } });
  assert.match(g.rows[0][1], /distance 100 pc · Teff 5800 K/);
  assert.match(starText('Vega', bright).split('\n')[2], /^Skiff \(2014\) spectral types\tType A0Va/);
});

test('the finding chart is asked north up, and its FITS comes from a band of a color survey', () => {
  const u = new URL(finderUrl({ hips: 'CDS/P/DSS2/color', ra: 10.68471, dec: 41.26875, fovArcmin: 8 }));
  assert.equal(u.searchParams.get('fov'), String(8 / 60));
  assert.equal(u.searchParams.get('rotation_angle'), '0');
  assert.equal(u.searchParams.get('format'), 'jpg');
  assert.equal(fitsSurvey('CDS/P/DSS2/color'), 'CDS/P/DSS2/red');
  assert.equal(fitsSurvey('CDS/P/2MASS/K'), 'CDS/P/2MASS/K');
  assert.equal(fitsSurvey('Some/P/other/color'), null);
  assert.equal(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer).kind, 'jpg');
  assert.equal(imageKind(new TextEncoder().encode('SIMPLE  =                    T').buffer).kind, 'fits');
  const e = imageKind(new TextEncoder().encode('<html><body>Error: unknown HiPS</body></html>').buffer);
  assert.equal(e.kind, 'error'); assert.equal(e.message, 'Error: unknown HiPS');
});

test('the slit is drawn at its position angle, east of north with east to the left', () => {
  // PA 0: along north–south, so the long side is vertical
  const k0 = slitCorners(0, 2, 60, 1);
  assert.ok(Math.abs(Math.abs(k0[0].y) - 30) < 1e-9 && Math.abs(Math.abs(k0[0].x) - 1) < 1e-9);
  // PA 90: east–west, so the long side is horizontal; the end toward the east is on the left (x < 0)
  const k90 = slitCorners(90, 2, 60, 1);
  assert.ok(Math.abs(Math.abs(k90[0].x) - 30) < 1e-9);
  assert.ok(k90[0].x < 0);
  const s = slitFromHeader({ get: (k) => ({ POSANG: 45.5, SLITWID: '1.5"' })[k] });
  assert.deepEqual({ pa: s.pa, width: s.width, length: s.length, key: s.paFrom.key }, { pa: 45.5, width: 1.5, length: null, key: 'POSANG' });
  assert.deepEqual(scaleBar(8), { arcmin: 2, label: '2′' });
  assert.deepEqual(scaleBar(2), { arcmin: 0.5, label: '30″' });
});

test('vizierTsvProblem: a web page or an unreachable database instead of the table is worth asking a mirror', async () => {
  const { vizierTsvProblem, VIZIER_SERVERS } = await import('../js/sky.js');
  assert.equal(VIZIER_SERVERS.map((s) => new URL(s.url).hostname).join(' '), 'vizier.cds.unistra.fr vizier.idia.ac.za vizier.cfa.harvard.edu');
  assert.equal(vizierTsvProblem('<!DOCTYPE html><html><head><title>Page unavailable — CDS</title><style>:root{}</style></head></html>'), 'VizieR sent a web page instead of the table (Page unavailable — CDS)');
  assert.equal(vizierTsvProblem('#\n# Postgres connect error\n'), 'its database is not reachable');
  assert.equal(vizierTsvProblem('#\n#   VizieR Astronomical Server vizier.cds.unistra.fr\n_r\tTYC\n'), '');
});
