/**
 * Unit tests for the online services (run: npm test). They use saved answers
 * from the services (tests/fixtures) and a fake fetch, so they need no network.
 * The ESO, NED and NIST fixtures are real answers saved on 2026-11-07; the
 * Sesame, SDSS and MAST ones are written in the format those services use.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  setTransport, fetchRemote, parseSesame, parseNedLookup, sesameUrl, resolveName, simbadLookup, separation,
  sdssQuery, sdssFileUrl, parseSdss, mastSearchRequest, mastInvoke, parseMastSearch, pickMastProduct,
  esoSearchUrl, parseEsoSsap, nistUrl, parseNist, strongestLines,
  parseDirectoryListing, parseStandardList, parseStandardTable, starName, STANDARD_SETS, OnlineError,
} from '../js/remote.js';
import { velocity, measurementsToCSV } from '../js/measure.js';
import { isAllowedUrl, start, DEFAULT_PORT, BACKUP_PORT } from '../server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');

const SESAME_M82 = `<?xml version="1.0" encoding="UTF-8"?>
<Sesame xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<Target option="S">
  <name>M82</name>
  <Resolver name="S=Simbad (CDS, via client/server)">
    <otype>AGN</otype>
    <jpos>09:55:52.43 +69:40:46.9</jpos>
    <jradeg>148.96845833</jradeg>
    <jdedeg>69.67970278</jdedeg>
    <Vel><v>263.000</v><e>2</e><q>A</q></Vel>
    <oname>M  82</oname>
  </Resolver>
</Target>
</Sesame>`;

test('Sesame: position, type, and redshift from the velocity', () => {
  const r = parseSesame(SESAME_M82);
  assert.equal(r.name, 'M  82');
  assert.equal(r.type, 'AGN');
  assert.ok(Math.abs(r.ra - 148.968458) < 1e-5 && Math.abs(r.dec - 69.679703) < 1e-5);
  assert.ok(Math.abs(r.v - 263) < 1e-9);
  assert.ok(Math.abs(r.z - 263 / 299792.458) < 1e-12);
  assert.equal(r.resolver, 'Simbad');
  assert.equal(parseSesame('<Sesame><Target><INFO>*** Nothing found ***</INFO></Target></Sesame>'), null);
  assert.equal(sesameUrl(' M 82 ', 'S'), 'https://cds.unistra.fr/cgi-bin/nph-sesame/-ox/S?M%2082');
});

test('Sesame: redshift from other ways of writing the velocity', () => {
  const plain = SESAME_M82.replace('<Vel><v>263.000</v><e>2</e><q>A</q></Vel>', '<Vel>263.000 [2] A</Vel>');
  assert.ok(Math.abs(parseSesame(plain).v - 263) < 1e-9);
  const attrs = SESAME_M82.replace('<v>263.000</v>', '<v unit="km/s">263.000</v>');
  assert.ok(Math.abs(parseSesame(attrs).z - 263 / 299792.458) < 1e-12);
  const zOnly = SESAME_M82.replace('<Vel><v>263.000</v><e>2</e><q>A</q></Vel>', '<z>0.000877 [0.000007]</z>');
  assert.ok(Math.abs(parseSesame(zOnly).z - 0.000877) < 1e-12);
  const zNested = SESAME_M82.replace('<Vel><v>263.000</v><e>2</e><q>A</q></Vel>', '<z><v>0.00073</v><e>0.00009</e><q>E</q><r>2009ApJS..182..543A</r></z>');
  assert.ok(Math.abs(parseSesame(zNested).z - 0.00073) < 1e-12);
  assert.ok(Math.abs(parseSesame(zNested).v - 0.00073 * 299792.458) < 1e-6);
  const none = SESAME_M82.replace('<Vel><v>263.000</v><e>2</e><q>A</q></Vel>', '');
  assert.ok(Number.isNaN(parseSesame(none).z));
});

test('NED lookup: position, type, and redshift; nothing found', () => {
  const r = parseNedLookup(JSON.parse(fixture('ned-ngc1068.json')));
  assert.equal(r.name, 'Messier 077');
  assert.ok(Math.abs(r.ra - 40.6696) < 1e-4);
  assert.ok(r.z > 0.003 && r.z < 0.004, `z = ${r.z}`);
  assert.equal(parseNedLookup(JSON.parse(fixture('ned-none.json'))), null);
});

test('names fall back to NED when Sesame fails', async () => {
  const calls = [];
  setTransport(async (url) => {
    calls.push(url);
    if (url.includes('sesame')) return new Response('', { status: 503 });
    return new Response(fixture('ned-ngc1068.json'));
  });
  const r = await resolveName('NGC 1068');
  assert.equal(r.resolver, 'NED');
  assert.match(r.fallback, /HTTP 503/);
  assert.equal(calls.length, 4); // CDS, then its Harvard mirror, the MAST resolver and NED at once
});

test('names fall back to the STScI MAST resolver, and CDS gets a head start', async () => {
  const calls = [];
  setTransport(async (url, o) => {
    calls.push(url);
    if (url.includes('mastresolver')) return new Response(JSON.stringify({ resolvedCoordinate: [{ canonicalName: 'MESSIER 042', ra: 83.82208, decl: -5.39111, resolver: 'SIMBAD' }] }));
    // CDS, its mirror and NED never answer (until stopped)
    return new Promise((_, reject) => o?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
  });
  const r = await resolveName('M42', undefined, { headStartMs: 30 });
  assert.equal(r.resolver, 'SIMBAD via STScI MAST');
  assert.ok(Math.abs(r.dec + 5.39111) < 1e-9);
  assert.match(r.fallback, /did not answer within/);
  // Nothing answers at all: a clear message after the time limit
  setTransport(async (url, o) => new Promise((_, reject) => o?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))));
  await assert.rejects(resolveName('M42', undefined, { headStartMs: 10, timeoutMs: 60 }), /none of CDS Sesame/);
});

test('error pages are shown by their title', async () => {
  const { errorBodyText } = await import('../js/remote.js');
  assert.equal(errorBodyText('<!DOCTYPE html><html><head><style>body{x:1}</style><title>503 Service Unavailable &mdash; down</title></head><body>…</body></html>'), '503 Service Unavailable — down');
  assert.equal(errorBodyText('plain <b>text</b>'), 'plain text');
});

test('SIMBAD lookups try the Harvard mirror when CDS cannot be reached', async () => {
  const calls = [];
  setTransport(async (url) => {
    calls.push(url);
    if (url.includes('cds.unistra.fr')) return new Response('Could not reach the archive', { status: 504 });
    return new Response(SESAME_M82);
  });
  const r = await simbadLookup('M82');
  assert.equal(r.resolver, 'SIMBAD');
  assert.equal(r.type, 'AGN');
  assert.ok(calls[1].startsWith('https://vizier.cfa.harvard.edu/viz-bin/nph-sesame/-ox/S?'));
});

test('fetchRemote goes through the proxy when the local server is there', async () => {
  const seen = [];
  setTransport(async (url) => { seen.push(url); return new Response('{"ok":1}'); }, 'proxy');
  const j = await fetchRemote('https://ned.ipac.caltech.edu/srs/ObjectLookup?name=M82', 'json');
  assert.deepEqual(j, { ok: 1 });
  assert.equal(seen[0], `proxy?url=${encodeURIComponent('https://ned.ipac.caltech.edu/srs/ObjectLookup?name=M82')}`);
  setTransport(async () => new Response('<html>Oops</html>', { status: 500 }), 'proxy');
  await assert.rejects(fetchRemote('https://ned.ipac.caltech.edu/x', 'json'), (e) => e instanceof OnlineError && /HTTP 500/.test(e.message));
});

test('SDSS: query, results, and the spectrum file on the archive server', () => {
  const q = sdssQuery(185, 15.5, 30, 20);
  assert.match(q, /^SELECT TOP 20 /);
  assert.match(q, /fGetNearbySpecObjEq\(185\.000000, 15\.500000, 0\.5000\)/);
  assert.equal(sdssFileUrl({ plate: 266, mjd: 51630, fiberID: 1, run2d: '26' }),
    'https://dr17.sdss.org/sas/dr17/sdss/spectro/redux/26/spectra/lite/0266/spec-0266-51630-0001.fits');
  assert.equal(sdssFileUrl({ plate: 10000, mjd: 57346, fiberID: 12, run2d: 'v5_13_2' }),
    'https://dr17.sdss.org/sas/dr17/eboss/spectro/redux/v5_13_2/spectra/lite/10000/spec-10000-57346-0012.fits');
  const json = [{ TableName: 'Table1', Rows: [
    { plate: 266, mjd: 51630, fiberID: 1, run2d: '26', survey: 'sdss', instrument: 'SDSS', class: 'GALAXY', subClass: 'STARFORMING', z: 0.0213, zErr: 1e-5, ra: 185, dec: 15.5, wavemin: 3800, wavemax: 9200, snMedian: 12.3, distance: 0.05 },
  ] }];
  const [r] = parseSdss(json);
  assert.equal(r.archive, 'SDSS');
  assert.equal(r.name, 'SDSS 266-51630-1');
  assert.equal(r.target, 'GALAXY STARFORMING');
  assert.ok(Math.abs(r.sep - 3) < 1e-9);
  assert.equal(r.z, 0.0213);
  assert.match(r.url, /spec-0266-51630-0001\.fits$/);
});

test('MAST: the search request, waiting while it runs, results, and choosing the file', async () => {
  const req = mastSearchRequest(148.9705, 69.6795, 36, 25);
  assert.equal(req.service, 'Mast.Caom.Filtered.Position');
  assert.equal(req.pagesize, 25);
  assert.equal(req.params.position, '148.970500, 69.679500, 0.010000');
  assert.deepEqual(req.params.filters.find((f) => f.paramName === 'dataproduct_type').values, ['spectrum']);

  let n = 0;
  setTransport(async () => new Response(JSON.stringify(++n < 3 ? { status: 'EXECUTING' } : { status: 'COMPLETE', data: [
    { obsid: '24000000', obs_collection: 'HST', instrument_name: 'STIS/CCD', filters: 'G430L', target_name: 'M82', s_ra: 148.9706, s_dec: 69.6795, em_min: 290, em_max: 570, t_exptime: 1200, obs_id: 'o6c401010' },
  ] })));
  const json = await mastInvoke(req, undefined, { wait: 1 });
  assert.equal(n, 3);
  const [r] = parseMastSearch(json, { ra: 148.9705, dec: 69.6795 });
  assert.equal(r.waveMin, 2900);
  assert.equal(r.instrument, 'STIS/CCD G430L');
  assert.ok(r.sep < 0.2);

  const p = pickMastProduct([
    { productFilename: 'o6c401010_raw.fits', productType: 'SCIENCE', productSubGroupDescription: 'RAW', dataURI: 'mast:HST/product/o6c401010_raw.fits' },
    { productFilename: 'o6c401010_x1d.fits', productType: 'SCIENCE', productSubGroupDescription: 'X1D', dataURI: 'mast:HST/product/o6c401010_x1d.fits' },
    { productFilename: 'o6c401010_sx1.fits', productType: 'SCIENCE', productSubGroupDescription: 'SX1', dataURI: 'mast:HST/product/o6c401010_sx1.fits' },
    { productFilename: 'o6c401010_x1d.jpg', productType: 'PREVIEW', dataURI: 'mast:HST/product/o6c401010_x1d.jpg' },
  ]);
  assert.equal(p.name, 'o6c401010_x1d.fits');
  assert.equal(p.url, 'https://mast.stsci.edu/api/v0.1/Download/file?uri=mast%3AHST%2Fproduct%2Fo6c401010_x1d.fits');
  assert.equal(pickMastProduct([{ productFilename: 'a_raw.fits', productType: 'SCIENCE', productSubGroupDescription: 'RAW' }]), null);
});

test('ESO: the SSAP search and its results', () => {
  assert.equal(esoSearchUrl(40.6696, -0.0133, 72, 5),
    'https://archive.eso.org/ssap?REQUEST=queryData&POS=40.669600%2C-0.013300&SIZE=0.020000&MAXREC=5');
  const rows = parseEsoSsap(fixture('eso-ssap.xml'), { ra: 40.6696, dec: -0.0133 });
  assert.equal(rows.length, 5);
  const r = rows[0];
  assert.equal(r.archive, 'ESO');
  assert.match(r.url, /^https:\/\/dataportal\.eso\.org\/dataPortal\/file\/ADP\./);
  assert.ok(r.waveMin > 3000 && r.waveMax < 30000, `${r.waveMin}–${r.waveMax}`);
  assert.ok(rows.every((x, i) => i === 0 || x.sep >= rows[i - 1].sep));
});

test('NIST: the query and the line list', () => {
  const u = new URL(nistUrl('He I; Ne I', 5800.4, 5899.6));
  assert.equal(u.searchParams.get('spectra'), 'He I; Ne I');
  assert.equal(u.searchParams.get('low_w'), '5800');
  assert.equal(u.searchParams.get('upp_w'), '5900');
  assert.equal(u.searchParams.get('format'), '3');
  const { lines, vacuum } = parseNist(fixture('nist-hene.txt'));
  assert.equal(vacuum, false);
  assert.ok(lines.length >= 8);
  const ne = lines.find((l) => Math.abs(l.wave - 5852.4878) < 1e-3);
  assert.equal(ne.name, 'Ne I');
  assert.equal(ne.intensity, 20000);
  const he = lines.find((l) => l.name === 'He I' && Math.abs(l.wave - 5875.6) < 0.2);
  assert.ok(he, 'He I 5876 is in the list');
  assert.ok(lines.every((l, i) => i === 0 || l.wave >= lines[i - 1].wave));
  // Forbidden lines are bracketed; missing observed wavelengths fall back to Ritz values
  const o3 = parseNist('obs_wl_air(A)\tritz_wl_air(A)\tintens\tAki(s^-1)\tAcc\tType\t\n""\t"5006.843"\t""\t"1.81e-02"\tB\tM1\t\n', 'O III');
  assert.deepEqual(o3.lines.map((l) => [l.wave, l.name, l.forbidden]), [[5006.843, '[O III]', true]]);
  assert.throws(() => parseNist('<!DOCTYPE html><html><body>Unrecognized spectrum Xx I.</body></html>'), OnlineError);
  // Keep the strong lines of each spectrum
  const kept = strongestLines(lines, 0.1);
  assert.ok(kept.length < lines.length && kept.some((l) => l.name === 'Ne I'));
});

test('standard stars: the directory listing, star names, and flux tables', () => {
  const list = parseStandardList(fixture('eso-xshooter-dir.html'), STANDARD_SETS['eso-xshooter']);
  assert.ok(list.length >= 6, `${list.length} stars`);
  assert.ok(list.every((s) => /^f.*\.dat$/i.test(s.name)));
  assert.ok(list.some((s) => s.star === 'GD71'));
  assert.equal(starName('fbd28d4211.dat'), 'BD+28 4211');
  assert.equal(starName('fcd_34d241.dat'), 'CD-34 241');
  assert.equal(starName('fg93_48.dat'), 'G93 48');
  assert.equal(starName('fagk_81d266_005.dat'), 'AGK+81 266');
  assert.equal(starName('falpha_lyr_004.dat'), 'ALPHA LYR');
  assert.equal(starName('hd009051_stis_002.fits'), 'HD009051 (stis 002)');
  const t = parseStandardTable(fixture('eso-fgd50-head.dat'), 1e-16);
  assert.equal(t.wave.length, 20);
  assert.ok(Math.abs(t.wave[0] - 971.072) < 1e-9);
  assert.ok(Math.abs(t.flux[0] - 0.50629e4 * 1e-16) < 1e-20);
  const dir = parseDirectoryListing('<a href="../">up</a><a href="sub/">sub</a><a href="x.fits">x</a><a href="https://other.org/y.fits">y</a>', 'https://ftp.eso.org/pub/a/');
  assert.deepEqual(dir.map((e) => e.name), ['sub/', 'x.fits']);
});

test('distance on the sky', () => {
  assert.ok(Math.abs(separation(10, 20, 10, 20 + 1 / 3600) - 1) < 1e-6);
  assert.ok(Math.abs(separation(0, 0, 180, 0) - 180 * 3600) < 1e-3);
});

test('velocities relative to a redshift', () => {
  assert.ok(Math.abs(velocity(6563.8, 6562.8) - 45.68) < 0.01);
  // A line at exactly the object's redshift has no velocity
  const z = 0.02;
  assert.ok(Math.abs(velocity(6562.8 * (1 + z), 6562.8, z)) < 1e-9);
  assert.ok(Math.abs(velocity(6562.8 * (1 + z) * (1 + 100 / 299792.458), 6562.8, z) - 100) < 1e-6);
  const csv = measurementsToCSV([{ spectrum: 's', waveUnit: 'Å', rest: 6562.8, z, m: { x0: 1, x1: 2, kind: 'emission', continuum: 1, center: 6562.8 * (1 + z), fwhm: 3, flux: 1, fluxErr: 0.1, ew: -1, ewErr: 0.1, gauss: null } }]);
  assert.match(csv.split('\n')[1], /,rest,z,velocity_kms,/);
  assert.match(csv.split('\n')[2], /,6562\.8,0\.02,0,/);
});

test('server: archive hosts relayed, others refused, and its own ports', async () => {
  for (const u of ['https://skyserver.sdss.org/dr17/x', 'https://dr17.sdss.org/sas/x.fits', 'https://mast.stsci.edu/api/v0/invoke', 'https://archive.eso.org/ssap',
    'https://dataportal.eso.org/dataPortal/file/ADP.1', 'https://physics.nist.gov/cgi-bin/ASD/lines1.pl', 'https://cds.unistra.fr/cgi-bin/nph-sesame', 'https://ned.ipac.caltech.edu/srs/ObjectLookup']) {
    assert.ok(isAllowedUrl(u), u);
  }
  for (const u of ['http://archive.eso.org/ssap', 'https://evil.example.com/', 'https://sdss.org.evil.com/', 'https://user:pw@mast.stsci.edu/']) assert.ok(!isAllowedUrl(u), u);
  assert.equal(DEFAULT_PORT, 8652);
  assert.equal(BACKUP_PORT, 8654);
  assert.ok(![8642, 8644, 8080].includes(DEFAULT_PORT) && ![8642, 8644, 8080].includes(BACKUP_PORT));
  // With the usual port taken, the backup is used; a port asked for by number has no backup
  const taken = await start(18652);
  const next = await start(0, { candidates: [18652, 18654] });
  assert.equal(next.port, 18654);
  await assert.rejects(start(18652), (e) => e.code === 'EADDRINUSE');
  taken.server.close();
  next.server.close();
});

test('the server counts open pages and stops once the last one closes', async () => {
  const { listen, exitWhenClosed } = await import('../server.js');
  const server = await listen(0);
  const base = `http://127.0.0.1:${server.address().port}/`;
  let exited = 0;
  const cancel = exitWhenClosed({ grace: 150, start: 10_000, exit: () => { exited++; }, log: () => {} });
  try {
    const status = async () => (await (await fetch(base + 'proxy-status')).json()).pages;
    assert.equal(await status(), 0);
    const page = new AbortController();
    const res = await fetch(base + 'alive', { signal: page.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    assert.equal(await status(), 1);
    const guide = new AbortController();
    await fetch(base + 'alive?guide', { signal: guide.signal });
    assert.equal(await status(), 1, 'guide pages are not program pages');
    page.abort();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(exited, 0, 'an open guide page keeps the server running');
    guide.abort();
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(exited, 1);
    assert.equal(await status(), 0);
  } finally {
    cancel();
    server.closeAllConnections?.();
    server.close();
  }
});

test('each measured line keeps its own fitting model in the CSV', () => {
  const fit = (c) => ({ center: c, centerErr: 0.1, fwhm: 3, fwhmErr: 0.1, flux: 1, fluxErr: 0.1, ew: -1, ewErr: 0.1, chi2r: 1, notes: [] });
  const m = (c) => ({ x0: 1, x1: 2, kind: 'emission', continuum: 1, center: c, fwhm: 3, flux: 1, fluxErr: 0.1, ew: -1, ewErr: 0.1, gauss: null, fits: { gaussian: fit(c + 0.5), lorentzian: fit(c + 1) } });
  const rows = [
    { spectrum: 's', waveUnit: 'Å', rest: NaN, model: 'gaussian', m: m(5000) },
    { spectrum: 's', waveUnit: 'Å', rest: NaN, model: 'lorentzian', m: m(6000) },
    { spectrum: 's', waveUnit: 'Å', rest: NaN, model: 'none', m: m(7000) },
  ];
  const lines = measurementsToCSV(rows, 'voigt').trim().split('\n').filter((l) => !l.startsWith('#')).slice(1);
  assert.match(lines[0], /,Gaussian,5000\.5,/);
  assert.match(lines[1], /,Lorentzian,6001,/);
  assert.match(lines[2], /,,,/);
});

// ------------------------------------------------------------ several services for one answer (from Mira MX)

test('unreachableDetail says in a few words why a service could not be reached', async () => {
  const { unreachableDetail, unreachable } = await import('../js/remote.js');
  assert.match(unreachableDetail('vizier.cds.unistra.fr answered with an error (HTTP 504): Could not reach the archive: ENOTFOUND'), /name could not be looked up/);
  assert.match(unreachableDetail('x answered with an error (HTTP 504): Could not reach the archive: ECONNREFUSED'), /refused/);
  assert.equal(unreachableDetail('x answered with an error (HTTP 504): Could not reach the archive: fetch failed'), 'no connection (fetch)');
  assert.equal(unreachableDetail('x answered with an error (HTTP 504): The archive did not respond in time'), 'no answer in time');
  assert.equal(unreachableDetail('vizier.cds.unistra.fr answered with an error (HTTP 404): Page unavailable — CDS'), 'the server answered HTTP 404, page unavailable');
  assert.equal(unreachableDetail('x answered with an error (HTTP 503).'), 'the server answered HTTP 503, a server error');
  assert.ok(unreachable(new Error('x answered with an error (HTTP 404): Page unavailable')));
  assert.ok(!unreachable(new Error('x answered with an error (HTTP 400): bad query')));
});

test('firstAnswer takes the first good answer and asks the backups when the first service fails', async () => {
  const { firstAnswer } = await import('../js/remote.js');
  const calls = [];
  setTransport(async (url) => {
    calls.push(url);
    if (url.startsWith('https://a.example/')) return new Response('<html><title>Page unavailable</title></html>', { status: 404 });
    return new Response(`answer from ${new URL(url).hostname}`);
  });
  const later = [];
  const r = await firstAnswer([
    { label: 'A', url: 'https://a.example/q' },
    { label: 'B', url: 'https://b.example/q', startAfter: 60000 },
    { label: 'C', url: 'https://c.example/q', startAfter: 60000 },
  ], (src, text) => text, { onLater: (s, why) => later.push([s.map((x) => x.label).join(','), why]) });
  assert.match(r.result, /answer from [bc]\.example/);
  assert.deepEqual(later, [['B,C', 'failed']]); // asked at once, not after a minute
  assert.match(r.problems[0], /^A: could not be reached \(the server answered HTTP 404, page unavailable\)/);
  assert.equal(calls.length, 3);
});

test('firstAnswer gives up on a silent service after its time and reports every problem', async () => {
  const { firstAnswer } = await import('../js/remote.js');
  setTransport((url, { signal } = {}) => new Promise((resolve, reject) => {
    if (url.startsWith('https://b.example/')) { resolve(new Response('x', { status: 503 })); return; }
    // Silent for 5 s (a timer that keeps the test running, as AbortSignal.timeout's does not)
    const late = setTimeout(() => resolve(new Response('too late')), 5000);
    signal?.addEventListener('abort', () => { clearTimeout(late); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); }, { once: true });
  }));
  const r = await firstAnswer([
    { label: 'A', url: 'https://a.example/q', timeoutMs: 50 },
    { label: 'B', url: 'https://b.example/q', startAfter: 20 },
  ], (src, text) => text);
  assert.equal(r.result, null);
  assert.equal(r.src, null);
  assert.equal(r.problems.length, 2);
  assert.match(r.problems.join(' | '), /A: no answer within 0 s/);
  assert.match(r.problems.join(' | '), /B: could not be reached \(the server answered HTTP 503, a server error\)/);
});

test('firstAnswer stops at once when the program on this computer cannot be reached', async () => {
  const { firstAnswer } = await import('../js/remote.js');
  setTransport(async () => { throw new TypeError('Failed to fetch'); }, 'proxy');
  await assert.rejects(firstAnswer([{ label: 'A', url: 'https://a.example/q' }, { label: 'B', url: 'https://b.example/q' }], (s, t) => t), (e) => e.local === true);
  setTransport(async () => new Response(''), 'direct');
});

test('the proxy may reach the VizieR mirrors', () => {
  for (const u of ['https://vizier.idia.ac.za/viz-bin/asu-tsv?-source=I/259/tyc2', 'https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=I/259/tyc2']) assert.ok(isAllowedUrl(u), u);
});
