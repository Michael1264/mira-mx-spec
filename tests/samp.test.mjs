// SAMP: spectra in VOTables, the spectrum as a table, sharing files through the server, and the client with a hub stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFITS } from '../js/fits-parser.js';
import { parseVOTable } from '../js/votable.js';
import { findSpectra, readSpectrum } from '../js/spectrum.js';
import { spectrumToFITS } from '../js/export.js';
import { SampClient, decodeCall, encodeResponse } from '../js/samp.js';
import { voTableSpectrum, voTableSpectrumFITS } from '../js/samp-spec.js';
import { listen } from '../server.js';

const vot = (fields, rows) => `<?xml version="1.0"?><VOTABLE version="1.3"><RESOURCE><TABLE>${fields}<DATA><TABLEDATA>${rows}</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>`;

test('a spectrum in a VOTable, found by UCD, opens as a FITS spectrum', () => {
  const rows = [0, 1, 2, 3].map((i) => `<TR><TD>${5000 + i}</TD><TD>${10 + i}</TD><TD>0.5</TD><TD>7</TD></TR>`).join('');
  const t = parseVOTable(vot('<FIELD name="a" datatype="double" unit="Angstrom" ucd="em.wl"/><FIELD name="b" datatype="double" unit="Jy" ucd="phot.flux.density;em.wl"/><FIELD name="c" datatype="double" ucd="stat.error;phot.flux.density;em.wl"/><FIELD name="d" datatype="int"/>', rows));
  const s = voTableSpectrum(t);
  assert.deepEqual([...s.wave], [5000, 5001, 5002, 5003]);
  assert.deepEqual([...s.flux], [10, 11, 12, 13]);
  assert.deepEqual([...s.error], [0.5, 0.5, 0.5, 0.5]);
  const fits = parseFITS(voTableSpectrumFITS(s, 'Star'));
  const sp = readSpectrum(fits, findSpectra(fits)[0]);
  assert.equal(sp.wave[3], 5003);
  assert.equal(sp.flux[1], 11);
  assert.equal(sp.fluxUnit, 'Jy');
  assert.equal(sp.name, 'Star');
  // By name, without UCDs; and no spectrum in a catalog
  const named = voTableSpectrum(parseVOTable(vot('<FIELD name="WAVELENGTH" datatype="double"/><FIELD name="FLUX" datatype="double"/>', '<TR><TD>1</TD><TD>2</TD></TR><TR><TD>2</TD><TD>3</TD></TR>')));
  assert.deepEqual([...named.flux], [2, 3]);
  assert.equal(voTableSpectrum(parseVOTable(vot('<FIELD name="ra" datatype="double" ucd="pos.eq.ra"/><FIELD name="dec" datatype="double" ucd="pos.eq.dec"/>', '<TR><TD>1</TD><TD>2</TD></TR>'))), null);
});

test('the spectrum as a table for TOPCAT, even when evenly spaced', () => {
  const s = { name: 'x', wave: Float64Array.from([1, 2, 3]), flux: Float64Array.from([4, 5, 6]), error: null, waveUnit: 'Å', fluxUnit: '', waveLabel: 'Wavelength', header: null };
  assert.equal(parseFITS(spectrumToFITS(s)).hdus[0].axes[0], 3); // a 1-D image
  const t = parseFITS(spectrumToFITS(s, { table: true }));
  assert.equal(t.hdus[1].header.get('XTENSION'), 'BINTABLE');
  assert.equal(readSpectrum(t, findSpectra(t)[0]).flux[2], 6);
});

test('files shared with other programs: only from the program’s own pages, served to anyone on this computer', async () => {
  const server = await listen(0);
  const base = `http://localhost:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/samp-share?name=a.fits`, { method: 'POST', body: 'xyz' })).status, 403);
    const r = await (await fetch(`${base}/samp-share?name=a b.fits`, { method: 'POST', headers: { 'X-Mira-Viewer': '1' }, body: 'SIMPLE' })).json();
    assert.match(r.path, /^\/samp\/[a-z0-9]+\/a_b\.fits$/);
    const got = await fetch(base + r.path);
    assert.equal(got.headers.get('content-type'), 'application/fits');
    assert.equal(await got.text(), 'SIMPLE');
    assert.equal((await fetch(`${base}/samp/zzz/none.fits`)).status, 404);
  } finally { server.close(); }
});

test('the SAMP client registers, sends to the hub, and takes a spectrum', async () => {
  const calls = [], queue = [{ 'samp.methodName': 'receiveCall', 'samp.params': ['c1', 'm1', { 'samp.mtype': 'spectrum.load.ssa-generic', 'samp.params': { url: 'http://x/s.vot' } }] }];
  const fetch = async (url, { body }) => {
    const { method, params } = decodeCall(body);
    calls.push({ method, params });
    const m = method.replace('samp.webhub.', '');
    const out = m === 'register' ? { 'samp.private-key': 'k', 'samp.hub-id': 'hub', 'samp.self-id': 'me' }
      : m === 'pullCallbacks' ? queue.splice(0) : m === 'notifyAll' ? ['c1'] : '';
    if (m === 'pullCallbacks' && !out.length) await new Promise((r) => setTimeout(r, 20));
    return { ok: true, text: async () => encodeResponse(out) };
  };
  const got = [];
  const c = new SampClient({ name: 'Mira MX Spec', fetch, onMessage: (mtype, p) => { got.push([mtype, p.url]); return {}; } });
  await c.register();
  assert.deepEqual(await c.notify('table.load.fits', { url: 'http://u' }), ['c1']);
  await new Promise((r) => setTimeout(r, 60));
  await c.unregister();
  assert.deepEqual(got, [['spectrum.load.ssa-generic', 'http://x/s.vot']]);
  assert.equal(calls[0].params[0]['samp.name'], 'Mira MX Spec');
  assert.ok(calls.some((x) => x.method === 'samp.webhub.reply' && x.params[1] === 'm1'));
});
