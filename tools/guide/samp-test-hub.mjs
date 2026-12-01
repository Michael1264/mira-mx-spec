// A stand-in SAMP Web Profile hub, for trying the OTHER PROGRAMS (SAMP) section and for the guide's figure of it:
// one other program, "TOPCAT", that takes FITS tables, VOTables and spectra and reads what is sent from Mira MX Spec's server.
// It prints each message and what it fetched. Not a real hub: use TOPCAT or Aladin Desktop for real work (Appendix C of the guide).
//   node tools/guide/samp-test-hub.mjs
import http from 'node:http';
import * as SAMP from '../../js/samp.js';
import { parseFITS } from '../../js/fits-parser.js';
const srv = http.createServer(async (req, res) => {
  const cors = { 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Private-Network': 'true' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  let body = ''; for await (const c of req) body += c;
  const { method, params } = SAMP.decodeCall(body);
  const ok = (v) => { res.writeHead(200, { ...cors, 'Content-Type': 'text/xml' }); res.end(SAMP.encodeResponse(v)); };
  switch (method) {
    case 'samp.webhub.register': return ok({ 'samp.private-key': 'pk1', 'samp.self-id': 'c9', 'samp.hub-id': 'hub', 'samp.url-translator': 'http://localhost:21012/translator/pk1?' });
    case 'samp.webhub.pullCallbacks': setTimeout(() => ok([]), 2000); return;
    case 'samp.webhub.getRegisteredClients': return ok(['hub', 'c1']);
    case 'samp.webhub.getMetadata': return ok({ 'samp.name': params[1] === 'c1' ? 'TOPCAT' : 'Hub' });
    case 'samp.webhub.getSubscriptions': return ok({ 'table.load.fits': {}, 'table.load.votable': {}, 'spectrum.load.ssa-generic': {}, 'coord.pointAt.sky': {} });
    case 'samp.webhub.notifyAll': case 'samp.webhub.notify': {
      const msg = params[params.length - 1];
      const p = msg['samp.params'];
      console.log('NOTIFY', msg['samp.mtype'], JSON.stringify({ name: p.name, url: p.url, ra: p.ra, dec: p.dec }));
      if (p.url) {
        const r = await fetch(p.url); const buf = await r.arrayBuffer();
        let rows = '';
        try { const h = parseFITS(buf).hdus[1]?.header; if (h) rows = ` NAXIS2=${h.get('NAXIS2')}`; } catch { /* not FITS */ }
        console.log('FETCHED', r.status, buf.byteLength, `bytes${rows}`);
      }
      return ok(method === 'samp.webhub.notifyAll' ? ['c1'] : '');
    }
    default: return ok('');
  }
});
srv.listen(21012, () => console.log('hub up'));
