/**
 * SAMP, the Simple Application Messaging Protocol of the IVOA (version 1.3,
 * 2012; Taylor, Boch & Taylor 2015, Astron. Comput. 11, 81), through its Web
 * Profile: a web page talks to the hub (run by TOPCAT, Aladin, DS9 or JSAMP's
 * own hub) by XML-RPC over HTTP at http://localhost:21012/, with the method
 * names samp.webhub.*. The hub asks the user whether to let the page in;
 * then messages are sent with notify, and messages for Mira are picked up
 * with pullCallbacks, a long poll. Every SAMP value is a string, a list or a
 * map. Own code, from the standard's text. No DOM (unit-tested with a hub
 * stand-in).
 *
 * MTypes Mira takes: image.load.fits, table.load.fits, table.load.votable,
 * coord.pointAt.sky, samp.app.ping, and the hub's samp.hub.event.* and
 * samp.hub.disconnect. Mira sends image.load.fits, table.load.votable and
 * coord.pointAt.sky.
 */

export const SAMP_WEB_HUB = 'http://localhost:21012/';

// ------------------------------------------------------------ XML-RPC

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unesc = (t) => t.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()];
});

/** A SAMP value as XML-RPC: strings (numbers and booleans become strings, as SAMP has only strings), lists and maps. */
export function encodeValue(v) {
  if (Array.isArray(v)) return `<value><array><data>${v.map(encodeValue).join('')}</data></array></value>`;
  if (v && typeof v === 'object') return `<value><struct>${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `<member><name>${esc(k)}</name>${encodeValue(x)}</member>`).join('')}</struct></value>`;
  if (typeof v === 'boolean') return `<value><string>${v ? '1' : '0'}</string></value>`;
  return `<value><string>${esc(v ?? '')}</string></value>`;
}

/** An XML-RPC call. */
export function encodeCall(method, params) {
  return `<?xml version="1.0"?>\n<methodCall><methodName>${esc(method)}</methodName><params>${params.map((p) => `<param>${encodeValue(p)}</param>`).join('')}</params></methodCall>`;
}

/** A small XML reader for XML-RPC: elements, text and entities (no attributes are needed). */
function parseXml(text) {
  const root = { name: '#root', children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([\w.:-]+)\s*>|<\s*([\w.:-]+)([^>]*?)(\/?)>|([^<]+)/gi;
  let m;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] != null) top.text += m[1];
    else if (m[2]) { if (stack.length > 1) stack.pop(); }
    else if (m[3]) {
      const el = { name: m[3].replace(/^.*:/, ''), children: [], text: '' };
      top.children.push(el);
      if (!m[5]) stack.push(el);
    } else if (m[6] != null) top.text += unesc(m[6]);
  }
  return root;
}
const child = (el, name) => el.children.find((c) => c.name === name);

function decodeValueEl(v) {
  const t = v.children[0];
  if (!t) return v.text; // a value without a type is a string
  switch (t.name) {
    case 'string': return t.text;
    case 'int': case 'i4': case 'i8': case 'double': return Number(t.text.trim());
    case 'boolean': return t.text.trim() === '1';
    case 'nil': return null;
    case 'base64': return t.text.trim();
    case 'dateTime.iso8601': return t.text.trim();
    case 'array': return (child(t, 'data')?.children ?? []).filter((c) => c.name === 'value').map(decodeValueEl);
    case 'struct': {
      const o = {};
      for (const mem of t.children.filter((c) => c.name === 'member')) {
        const n = child(mem, 'name'), val = child(mem, 'value');
        if (n) o[n.text] = val ? decodeValueEl(val) : '';
      }
      return o;
    }
    default: return t.text;
  }
}

/** An XML-RPC response's value; a fault is thrown as an Error. */
export function decodeResponse(text) {
  const resp = child(parseXml(text), 'methodResponse');
  if (!resp) throw new Error('the hub’s answer isn’t XML-RPC');
  const fault = child(resp, 'fault');
  if (fault) {
    const f = decodeValueEl(child(fault, 'value'));
    throw Object.assign(new Error(f?.faultString || 'the hub refused the request'), { fault: f });
  }
  const v = child(child(child(resp, 'params') ?? { children: [] }, 'param') ?? { children: [] }, 'value');
  return v ? decodeValueEl(v) : '';
}

/** An XML-RPC call's method and values (for the hub stand-in in tests). */
export function decodeCall(text) {
  const c = child(parseXml(text), 'methodCall');
  if (!c) throw new Error('not an XML-RPC call');
  return { method: child(c, 'methodName')?.text.trim() ?? '', params: (child(c, 'params')?.children ?? []).map((p) => decodeValueEl(child(p, 'value'))) };
}

/** An XML-RPC response holding a value (for the stand-in). */
export function encodeResponse(v) {
  return `<?xml version="1.0"?>\n<methodResponse><params><param>${encodeValue(v)}</param></params></methodResponse>`;
}

// ------------------------------------------------------------ VOTable for sending

/**
 * A small VOTable (1.3, TABLEDATA) of stars: name, right ascension and
 * declination (ICRS, degrees, with their UCDs, so TOPCAT and Aladin find the
 * positions) and magnitude columns.
 * @param {Array<{id?: string, ra: number, dec: number, mags?: {band: string, value: number}[]}>} stars
 */
export function starsVOTable(stars, name = 'Mira stars') {
  const bands = [...new Set(stars.flatMap((s) => (s.mags ?? []).map((m) => m.band)))];
  const fname = (b) => `${String(b).replace(/′/g, 'p').replace(/[^\w]/g, '_')}mag`;
  const fields = [
    '<FIELD name="name" datatype="char" arraysize="*" ucd="meta.id;meta.main"/>',
    '<FIELD name="ra" datatype="double" unit="deg" ucd="pos.eq.ra;meta.main"/>',
    '<FIELD name="dec" datatype="double" unit="deg" ucd="pos.eq.dec;meta.main"/>',
    ...bands.map((b) => `<FIELD name="${esc(fname(b))}" datatype="double" unit="mag" ucd="phot.mag"/>`),
  ];
  const rows = stars.map((s) => `<TR><TD>${esc(s.id ?? '')}</TD><TD>${s.ra.toFixed(8)}</TD><TD>${s.dec.toFixed(8)}</TD>${bands.map((b) => { const m = (s.mags ?? []).find((x) => x.band === b); return `<TD>${m && Number.isFinite(m.value) ? m.value : ''}</TD>`; }).join('')}</TR>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<VOTABLE version="1.3" xmlns="http://www.ivoa.net/xml/VOTable/v1.3">\n<RESOURCE><TABLE name="${esc(name)}">\n<COOSYS ID="icrs" system="ICRS"/>\n${fields.join('\n')}\n<DATA><TABLEDATA>\n${rows.join('\n')}\n</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>\n`;
}

// ------------------------------------------------------------ the client

/** What Mira takes from other programs. */
export const SAMP_SUBSCRIPTIONS = ['image.load.fits', 'table.load.fits', 'table.load.votable', 'coord.pointAt.sky', 'samp.app.ping',
  'samp.hub.event.shutdown', 'samp.hub.disconnect', 'samp.hub.event.register', 'samp.hub.event.unregister', 'samp.hub.event.metadata', 'samp.hub.event.subscriptions'];

/**
 * A SAMP client through the Web Profile.
 * @param {{name?: string, metadata?: object, hubUrl?: string, fetch?: typeof fetch, onMessage?: (mtype: string, params: object, sender: string) => (object|Promise<object>|void), onClients?: () => void, onClose?: (reason: string) => void, poll?: number}} o
 */
export class SampClient {
  constructor(o = {}) {
    this.name = o.name ?? 'Mira MX';
    this.metadata = { 'samp.name': this.name, ...(o.metadata ?? {}) };
    this.hubUrl = o.hubUrl ?? SAMP_WEB_HUB;
    this.fetch = o.fetch ?? ((...a) => globalThis.fetch(...a));
    this.onMessage = o.onMessage ?? (() => {});
    this.onClients = o.onClients ?? (() => {});
    this.onClose = o.onClose ?? (() => {});
    this.poll = o.poll ?? 10;
    this.reg = null;
    this.running = false;
  }

  get connected() { return !!this.reg; }

  async rpc(method, ...params) {
    let res;
    try {
      res = await this.fetch(this.hubUrl, { method: 'POST', headers: { 'Content-Type': 'text/xml' }, body: encodeCall(method, params) });
    } catch (err) {
      throw Object.assign(new Error('no SAMP hub answered at localhost:21012'), { noHub: true, cause: err });
    }
    if (!res.ok) throw new Error(`the SAMP hub answered with an error (HTTP ${res.status})`);
    return decodeResponse(await res.text());
  }

  /** Register with the hub (it asks the user first), say what Mira is and takes, and start picking up messages. */
  async register() {
    if (this.reg) return this.reg;
    const reg = await this.rpc('samp.webhub.register', { 'samp.name': this.name });
    if (!reg?.['samp.private-key']) throw new Error('the SAMP hub didn’t register Mira');
    this.reg = reg;
    const k = reg['samp.private-key'];
    await this.rpc('samp.webhub.declareMetadata', k, this.metadata);
    await this.rpc('samp.webhub.allowReverseCallbacks', k, '1');
    await this.rpc('samp.webhub.declareSubscriptions', k, Object.fromEntries(SAMP_SUBSCRIPTIONS.map((m) => [m, {}])));
    this.running = true;
    this.loop();
    return reg;
  }

  /** Leave the hub. */
  async unregister() {
    const reg = this.reg;
    this.running = false;
    this.reg = null;
    if (reg) { try { await this.rpc('samp.webhub.unregister', reg['samp.private-key']); } catch { /* the hub may be gone */ } }
  }

  /** The hub's URL for reading a URL a message names (the hub reads file:// and other URLs a web page can't). */
  translate(url) {
    const t = this.reg?.['samp.url-translator'];
    return t && !/^(data|blob):/i.test(url) ? t + url : url;
  }

  async loop() {
    let fails = 0;
    while (this.running && this.reg) {
      const k = this.reg['samp.private-key'];
      let calls;
      try {
        calls = await this.rpc('samp.webhub.pullCallbacks', k, String(this.poll));
        fails = 0;
      } catch (err) {
        if (!this.running) return;
        if (++fails >= 3) { this.reg = null; this.running = false; this.onClose(err.noHub ? 'the SAMP hub stopped answering' : err.message); return; }
        await new Promise((r) => setTimeout(r, 1000 * fails));
        continue;
      }
      for (const c of Array.isArray(calls) ? calls : []) await this.dispatch(c);
    }
  }

  async dispatch(c) {
    const name = String(c?.['samp.methodName'] ?? '').replace(/^samp\.(web)?client\./, '');
    const p = c?.['samp.params'] ?? [];
    if (name === 'receiveNotification') await this.handle(p[0], p[1], null);
    else if (name === 'receiveCall') await this.handle(p[0], p[2], p[1]);
  }

  async handle(sender, msg, msgId) {
    const mtype = msg?.['samp.mtype'] ?? '', params = msg?.['samp.params'] ?? {};
    let response = { 'samp.status': 'samp.ok', 'samp.result': {} };
    if (mtype.startsWith('samp.hub.')) {
      if (mtype === 'samp.hub.event.shutdown' || mtype === 'samp.hub.disconnect') {
        this.reg = null; this.running = false;
        this.onClose(mtype === 'samp.hub.disconnect' ? (params.reason || 'the hub let Mira go') : 'the SAMP hub shut down');
        return;
      }
      this.onClients();
    } else if (mtype !== 'samp.app.ping') {
      try {
        const r = await this.onMessage(mtype, params, sender);
        if (r && typeof r === 'object') response['samp.result'] = r;
      } catch (err) {
        response = { 'samp.status': 'samp.error', 'samp.error': { 'samp.errortxt': err?.message ?? String(err) } };
      }
    }
    if (msgId != null && this.reg) {
      try { await this.rpc('samp.webhub.reply', this.reg['samp.private-key'], msgId, response); } catch { /* the caller may be gone */ }
    }
  }

  /** The other programs on the hub: [{id, name, mtypes}], with what each takes. */
  async clients() {
    if (!this.reg) return [];
    const k = this.reg['samp.private-key'];
    const ids = await this.rpc('samp.webhub.getRegisteredClients', k);
    const out = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      if (id === this.reg['samp.hub-id']) continue;
      let meta = {}, subs = {};
      try { meta = await this.rpc('samp.webhub.getMetadata', k, id); } catch { /* none */ }
      try { subs = await this.rpc('samp.webhub.getSubscriptions', k, id); } catch { /* none */ }
      out.push({ id, name: meta?.['samp.name'] || id, mtypes: Object.keys(subs ?? {}) });
    }
    return out;
  }

  /** Send a message to one program (by id) or to every program that takes it; the ids it went to. */
  async notify(mtype, params, to = null) {
    if (!this.reg) throw new Error('Mira isn’t connected to a SAMP hub');
    const k = this.reg['samp.private-key'], msg = { 'samp.mtype': mtype, 'samp.params': params };
    if (to) { await this.rpc('samp.webhub.notify', k, to, msg); return [to]; }
    const r = await this.rpc('samp.webhub.notifyAll', k, msg);
    return Array.isArray(r) ? r : [];
  }
}

/** The positions of a VOTable's rows (by UCD, else by name), for drawing as points: [{ra, dec, name}]. */
export function tablePositions(table) {
  const ucd = (re) => table.fields.findIndex((f) => re.test(f.ucd ?? ''));
  const named = (names) => table.fields.findIndex((f) => names.includes(String(f.name).toLowerCase()));
  let ri = ucd(/^pos\.eq\.ra(;meta\.main)?$/i), di = ucd(/^pos\.eq\.dec(;meta\.main)?$/i);
  if (ri < 0) ri = ucd(/pos\.eq\.ra/i);
  if (di < 0) di = ucd(/pos\.eq\.dec/i);
  if (ri < 0) ri = named(['ra', 'ra_icrs', 'raj2000', '_raj2000', 'radeg', 'ra_deg']);
  if (di < 0) di = named(['dec', 'de_icrs', 'dej2000', '_dej2000', 'decdeg', 'dec_deg', 'de']);
  if (ri < 0 || di < 0) return [];
  let ni = ucd(/meta\.id;meta\.main|^meta\.id$/i);
  if (ni < 0) ni = named(['name', 'id', 'source', 'main_id']);
  const out = [];
  for (const r of table.rows) {
    const ra = Number(r[ri]), dec = Number(r[di]);
    if (Number.isFinite(ra) && Number.isFinite(dec)) out.push({ ra, dec, name: ni >= 0 ? String(r[ni] ?? '').trim() : '' });
  }
  return out;
}
