/**
 * Checks that every online service Mira MX Spec uses answers as expected:
 *
 *   node tools/check_online.mjs
 *
 * It starts the program's server on a free port and sends each request through
 * its relay, exactly as the browser does, then prints one line per service.
 */
import { listen } from '../server.js';
import * as R from '../js/remote.js';

const server = await listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;
R.setTransport((url, opts) => fetch(new URL(url, base), opts), 'proxy');

let failures = 0;
async function check(name, fn) {
  const t0 = Date.now();
  try {
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer within 4 minutes')), 240_000); });
    const out = await Promise.race([fn(), limit]).finally(() => clearTimeout(timer));
    console.log(`ok    ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${out}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${err.message}`);
  }
}

const fitsHead = (buf) => new TextDecoder().decode(new Uint8Array(buf, 0, 6));
const m82 = { ra: 148.9685, dec: 69.6797 };

await check('SIMBAD (Sesame): M82', async () => {
  const xml = await R.fetchSesame('M82', 'S');
  const r = R.parseSesame(xml);
  if (!r) throw new Error('SIMBAD did not find M82');
  if (!Number.isFinite(r.z)) {
    // Show what Sesame sent, so the parser can be taught its format.
    const block = /<Resolver\b[\s\S]*?<\/Resolver>/i.exec(xml)?.[0] ?? xml;
    throw new Error(`no redshift in the answer:\n${block.slice(0, 1500)}`);
  }
  return `${r.name}, ${r.type}, z = ${r.z.toFixed(6)} (${r.v.toFixed(0)} km/s)`;
});
await check('NED: M82', async () => { const r = await R.nedLookup('M82'); return `${r.name}, ${r.type}, z = ${r.z}`; });
// 3C 273 itself is too bright for SDSS, so search the field around it.
await check('SDSS search within 15′ of 3C 273', async () => {
  const rows = await R.searchSdss({ ra: 187.2779, dec: 2.0524 }, 900, 5);
  if (!rows.length) throw new Error('no spectra');
  const buf = await R.fetchRemote(rows[0].url, 'arrayBuffer');
  return `${rows.length} spectra; ${rows[0].name} (${rows[0].note}), file ${buf.byteLength} bytes, ${fitsHead(buf)}`;
});
await check('MAST search near M82', async () => {
  const rows = await R.searchMast(m82, 60, 10);
  if (!rows.length) throw new Error('no spectra');
  for (const r of rows.slice(0, 5)) {
    try {
      const f = await R.recordFileUrl(r);
      const buf = await R.fetchRemote(f.url, 'arrayBuffer');
      return `${rows.length} spectra; ${r.name}: ${f.name}, ${buf.byteLength} bytes, ${fitsHead(buf)}`;
    } catch { /* try the next one */ }
  }
  return `${rows.length} spectra, but none of the first five had a 1-D file`;
});
await check('ESO search near NGC 1068', async () => {
  const rows = await R.searchEso({ ra: 40.6696, dec: -0.0133 }, 10, 5);
  if (!rows.length) throw new Error('no spectra');
  const buf = await R.fetchRemote(rows[0].url, 'arrayBuffer');
  return `${rows.length} spectra; ${rows[0].name}, ${buf.byteLength} bytes, ${fitsHead(buf)}`;
});
await check('NIST: He I, 3800-7300 Å', async () => { const r = await R.nistLines('He I', 3800, 7300); return `${r.lines.length} lines`; });
for (const key of Object.keys(R.STANDARD_SETS)) {
  await check(`Standards: ${R.STANDARD_SETS[key].label}`, async () => {
    const stars = await R.listStandards(key);
    if (!stars.length) throw new Error('no stars listed');
    const s = stars[0];
    if (R.STANDARD_SETS[key].fits) {
      const buf = await R.fetchRemote(s.url, 'arrayBuffer');
      return `${stars.length} stars; ${s.star}: ${buf.byteLength} bytes, ${fitsHead(buf)}`;
    }
    const t = R.parseStandardTable(await R.fetchRemote(s.url), R.STANDARD_SETS[key].scale);
    return `${stars.length} stars; ${s.star}: ${t.wave.length} points`;
  });
}

server.close();
console.log(failures ? `\n${failures} service(s) failed.` : '\nEvery service answered.');
process.exit(failures ? 1 : 0);
