// Offline answers (after Mira MX's offline catalogs): which answers are kept and how, and the store.
import test from 'node:test';
import assert from 'node:assert/strict';

import { cachePolicy, cachedFetch, memoryStore, keep, lookup, prune, cacheSummary, exportCache, importCache, setCacheOptions } from '../js/answer-cache.js';

test('which answers are fixed, live, or not kept', () => {
  assert.equal(cachePolicy('https://physics.nist.gov/cgi-bin/ASD/lines1.pl?spectra=H+I'), 'fixed');
  assert.equal(cachePolicy('https://ftp.eso.org/pub/stecf/standards/okestan/fhr718.dat'), 'fixed');
  assert.equal(cachePolicy('https://archive.stsci.edu/hlsps/reference-atlases/cdbs/calspec/bd_28d4211_stis_004.fits'), 'fixed');
  assert.equal(cachePolicy('https://dr17.sdss.org/sas/dr17/sdss/spectro/redux/26/spectra/lite/0266/spec-0266-51602-0001.fits'), 'fixed');
  assert.equal(cachePolicy('https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:HST/product/o4qx04010_x1d.fits'), 'fixed');
  assert.equal(cachePolicy('https://cds.unistra.fr/cgi-bin/nph-sesame/-ox?M42'), 'live');
  assert.equal(cachePolicy('https://ned.ipac.caltech.edu/srs/ObjectLookup?name=M82'), 'live');
  assert.equal(cachePolicy('https://skyserver.sdss.org/dr17/SkyServerWS/SearchTools/SqlSearch?cmd=x'), 'live');
  assert.equal(cachePolicy('https://archive.eso.org/ssap?POS=1,2'), 'live');
  assert.equal(cachePolicy('https://ssd.jpl.nasa.gov/api/horizons.api?COMMAND=4'), 'live');
  assert.equal(cachePolicy('https://example.com/x'), null);
  assert.equal(cachePolicy('not a url'), null);
});

const offline = (e) => !!e.offline;
const down = () => Promise.reject(Object.assign(new Error('unreachable'), { offline: true }));

test('fixed answers come from the cache first; live ones only when the service is down', async () => {
  setCacheOptions({ keep: true, first: true });
  const s = memoryStore();
  let calls = 0;
  const nist = 'https://physics.nist.gov/cgi-bin/ASD/lines1.pl?a=1';
  const r1 = await cachedFetch(nist, 'text', async () => { calls++; return 'lines'; }, offline, s);
  assert.deepEqual([r1.data, r1.from], ['lines', 'online']);
  await new Promise((r) => setTimeout(r, 5)); // kept in the background
  const r2 = await cachedFetch(nist, 'text', async () => { calls++; return 'new'; }, offline, s);
  assert.deepEqual([r2.data, r2.from, calls], ['lines', 'cache', 1]);

  const ned = 'https://ned.ipac.caltech.edu/srs/ObjectLookup?name=M82';
  await cachedFetch(ned, 'text', async () => 'z=0.0007', offline, s);
  await new Promise((r) => setTimeout(r, 5));
  const r3 = await cachedFetch(ned, 'text', async () => 'z=0.00068', offline, s);
  assert.equal(r3.from, 'online'); // live: asked again
  await new Promise((r) => setTimeout(r, 5));
  const r4 = await cachedFetch(ned, 'text', down, offline, s);
  assert.deepEqual([r4.data, r4.from], ['z=0.00068', 'cache']);
  // a real error (not "can't reach") is not hidden by the cache
  await assert.rejects(cachedFetch(ned, 'text', () => Promise.reject(new Error('bad name')), offline, s), /bad name/);
  // nothing kept and offline: the error stands
  await assert.rejects(cachedFetch('https://ned.ipac.caltech.edu/other', 'text', down, offline, s), /unreachable/);

  // with Keep off nothing new is kept; with Use first off a fixed answer is asked online
  setCacheOptions({ keep: false, first: false });
  const r5 = await cachedFetch(nist, 'text', async () => 'fresh', offline, s);
  assert.deepEqual([r5.data, r5.from], ['fresh', 'online']);
  setCacheOptions({ keep: true, first: true });
});

test('the answers used longest ago go first, and the cache travels in a file', async () => {
  const s = memoryStore();
  const a = 'https://physics.nist.gov/a', b = 'https://physics.nist.gov/b';
  await keep(a, 'text', 'x'.repeat(100), s, { now: 1 });
  await keep(b, 'arrayBuffer', new Uint8Array([1, 2, 3, 250]).buffer, s, { now: 2 });
  assert.equal((await lookup(b, 'arrayBuffer', s)).entry.size, 4);
  assert.equal(await lookup(b, 'text', s), null); // kept as bytes, not text
  assert.equal((await cacheSummary(s)).count, 2);
  const text = await exportCache(s);
  const t = memoryStore();
  assert.equal(await importCache(text, t), 2);
  assert.deepEqual([...new Uint8Array((await lookup(b, 'arrayBuffer', t)).data)], [1, 2, 3, 250]);
  assert.equal(await importCache(text, t), 0); // already there
  await assert.rejects(importCache('{"format":"other"}', t), /answers file/);
  // over the size: a's 200 bytes were used longest ago (a was looked up before b only in s, not t)
  await t.touch({ ...(await t.entry(b)), used: 10 });
  await t.touch({ ...(await t.entry(a)), used: 5 });
  await prune(t, 50);
  assert.deepEqual((await t.entries()).map((e) => e.url), [b]);
});
