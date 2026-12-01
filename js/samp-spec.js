/**
 * The OTHER PROGRAMS (SAMP) section (Data tab, below PRINT AND EXPORT, as in
 * Mira MX, where it replaced a window in November 2026): connecting to a SAMP hub (TOPCAT,
 * Aladin, SPLAT, DS9 and JSAMP run one), sending the spectrum shown (as a
 * spectrum to programs that take spectra, such as SPLAT, or as a table to
 * TOPCAT), the table shown in the Table window (the rows its filter keeps,
 * in the order shown, as Mira MX's The table sends) and the object's sky position, and opening the spectra, FITS files
 * and VOTable spectra other programs send. The protocol is samp.js (shared
 * with Mira MX); the section follows Mira MX's samp-panel.js.
 */

import { SampClient } from './samp.js';
import { parseVOTable } from './votable.js';
import { binTableHDU, imageHDU, writeFITSFile } from './fits-hdu-writer.js';

const $ = (id) => document.getElementById(id);

/** What Mira MX Spec takes from other programs (and the hub's own messages, which samp.js handles). */
export const SPEC_SUBSCRIPTIONS = ['spectrum.load.ssa-generic', 'table.load.fits', 'image.load.fits', 'table.load.votable', 'samp.app.ping',
  'samp.hub.event.shutdown', 'samp.hub.disconnect', 'samp.hub.event.register', 'samp.hub.event.unregister', 'samp.hub.event.metadata', 'samp.hub.event.subscriptions'];

// ------------------------------------------------------------ VOTable spectra (no DOM, tested)

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const numbers = (v) => (Array.isArray(v) ? v.map(Number) : typeof v === 'string' ? v.trim().split(/\s+/).map(Number) : [Number(v)]);

/**
 * The spectrum in a VOTable (a spectrum service's answer, or what SPLAT or
 * VOSpec send): the spectral column by its UCD (em.wl, em.freq, em.energy,
 * spect.dopplerVeloc) or name, the flux by UCD (phot.flux…, phot.count) or
 * name, and its error (stat.error). One row per point, or one row holding
 * the arrays. Null if no spectrum is found.
 * @param {{fields: {name: string, ucd: string, unit: string}[], rows: any[][]}} table  from parseVOTable
 * @returns {{wave: Float64Array, flux: Float64Array, error: Float64Array|null, waveName: string, waveUnit: string, fluxUnit: string}|null}
 */
export function voTableSpectrum(table) {
  const F = table.fields;
  const find = (test) => F.findIndex((f, i) => test(f, i));
  const ucd = (f) => String(f.ucd ?? '').toLowerCase();
  const err = (f) => /stat\.error/.test(ucd(f)) || /^(err(or)?|sigma|flux_?err(or)?|e_flux|uncertainty)$/i.test(f.name);
  let wi = find((f) => /^em\.(wl|freq|energy|wavenumber)(;|$)/.test(ucd(f)) && !err(f));
  if (wi < 0) wi = find((f) => /spect\.dopplerveloc/.test(ucd(f)) && !err(f));
  if (wi < 0) wi = find((f) => /^(wave(length)?|lambda|wl|freq(uency)?|spectral_?axis)$/i.test(f.name));
  let fi = find((f, i) => i !== wi && /phot\.(flux|count|fluxdens)/.test(ucd(f)) && !err(f));
  if (fi < 0) fi = find((f, i) => i !== wi && /^(flux(_?density)?|intensity|counts?|spectrum|f_?lambda|f_?nu)$/i.test(f.name));
  if (wi < 0 || fi < 0) return null;
  const ei = find((f, i) => i !== wi && i !== fi && err(f) && (/phot\.(flux|count)/.test(ucd(f)) || !ucd(f) || /^stat\.error$/.test(ucd(f))));
  const rows = table.rows;
  let wave, flux, error = null;
  if (rows.length === 1 && numbers(rows[0][fi]).length > 1) {
    wave = numbers(rows[0][wi]); flux = numbers(rows[0][fi]);
    if (ei >= 0) error = numbers(rows[0][ei]);
  } else {
    wave = rows.map((r) => (isNum(r[wi]) ? r[wi] : Number(r[wi] ?? NaN)));
    flux = rows.map((r) => (isNum(r[fi]) ? r[fi] : r[fi] === null ? NaN : Number(r[fi])));
    if (ei >= 0) error = rows.map((r) => (isNum(r[ei]) ? r[ei] : r[ei] === null ? NaN : Number(r[ei])));
  }
  if (wave.length < 2 || wave.length !== flux.length) return null;
  return {
    wave: Float64Array.from(wave), flux: Float64Array.from(flux), error: error && error.length === flux.length ? Float64Array.from(error) : null,
    waveName: F[wi].name, waveUnit: F[wi].unit ?? '', fluxUnit: F[fi].unit ?? '',
  };
}

/** A VOTable spectrum as a small FITS file (a binary table), so it opens like any other file. */
export function voTableSpectrumFITS(spec, name = 'spectrum') {
  const columns = [
    { name: /^freq/i.test(spec.waveName) ? 'FREQUENCY' : 'WAVELENGTH', unit: spec.waveUnit, data: spec.wave },
    { name: 'FLUX', unit: spec.fluxUnit, data: spec.flux },
  ];
  if (spec.error) columns.push({ name: 'ERROR', unit: spec.fluxUnit, data: spec.error });
  return writeFITSFile([
    imageHDU({ data: null, cards: [['OBJECT', String(name).slice(0, 68), 'object name'], ['HISTORY', undefined, 'Received by SAMP as a VOTable; converted by Mira MX Spec']] }),
    binTableHDU({ extname: 'SPECTRUM', columns }),
  ]);
}

// ------------------------------------------------------------ the section

/**
 * @param {Object} ctx
 * @param {() => {name: string, file: ArrayBuffer, table: ArrayBuffer, ra?: number, dec?: number}|null} ctx.spectrum  the spectrum shown, as FITS (as a spectrum, and as a binary table)
 * @param {() => {name: string, bytes: Uint8Array, rows: number}|null} [ctx.table]  the table shown in the Table window, as a FITS file of the rows its filter keeps
 * @param {() => {ra: number, dec: number, name: string}|null} ctx.target  the object's position, from the header
 * @param {(name: string, blob: Blob) => Promise<string|null>} ctx.share  a URL other programs can read the file at (null when the program's own server isn't running)
 * @param {(buffer: ArrayBuffer, name: string) => Promise<void>} ctx.open
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initSampPanel(ctx) {
  const el = {
    panel: $('sampPanel'), sub: $('spSub'), connect: $('spConnect'), clients: $('spClients'), to: $('spTo'),
    spec: $('spSpectrum'), specTable: $('spSpecTable'), table: $('spTable'), pos: $('spPos'), rx: $('spRx'), status: $('spStatus'),
  };
  /** The section's status line; the status bar too while the section is out of sight (another tab, or folded), as for a file another program sent. */
  const say = (t, kind = '') => {
    el.status.textContent = t; el.status.dataset.kind = kind;
    const seen = el.status.checkVisibility ? el.status.checkVisibility() : el.status.offsetParent !== null;
    if (t && !seen) ctx.setStatus(t, kind === 'error');
  };
  let client = null, programs = [], busy = false;

  const nameOf = (id) => programs.find((p) => p.id === id)?.name ?? id;
  const fileName = (url, fallback) => { try { return decodeURIComponent(new URL(url).pathname.split('/').pop()) || fallback; } catch { return fallback; } };

  async function read(url) {
    const r = await fetch(client.translate(url));
    if (!r.ok) throw new Error(`the file couldn’t be read (HTTP ${r.status})`);
    return r.arrayBuffer();
  }

  /** Open what a URL holds: a FITS file, or a VOTable spectrum (converted to FITS). */
  async function openUrl(url, name, who) {
    say(`Reading ${name} from ${who}…`);
    const buf = await read(url);
    const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 400)));
    if (/^SIMPLE  =/.test(head) || new Uint8Array(buf, 0, 2).join() === '31,139') {
      await ctx.open(buf, /\.(fits?|fts|fz|gz)$/i.test(name) ? name : `${name}.fits`);
    } else if (/<\?xml|<VOTABLE/i.test(head)) {
      const spec = voTableSpectrum(parseVOTable(new TextDecoder().decode(buf)));
      if (!spec) throw new Error(`${name} is a table without a spectrum Mira MX Spec can find (a wavelength and a flux column)`);
      const base = name.replace(/\.(vot|xml)$/i, '');
      await ctx.open(voTableSpectrumFITS(spec, base), `${base}.fits`);
    } else throw new Error(`${name} is neither a FITS file nor a VOTable`);
    say(`Opened ${name} from ${who}.`, 'ok');
  }

  async function onMessage(mtype, p, sender) {
    const who = nameOf(sender);
    if (!el.rx.checked) throw new Error('Mira MX Spec isn’t taking files now');
    if (mtype === 'spectrum.load.ssa-generic') {
      const meta = p.meta ?? {};
      const title = meta['vox:image_title'] || meta['Target.Name'] || meta['ssa:Target.Name'] || p.name;
      await openUrl(p.url, title || fileName(p.url, 'spectrum.fits'), who);
      return {};
    }
    if (mtype === 'table.load.fits' || mtype === 'image.load.fits' || mtype === 'table.load.votable') {
      await openUrl(p.url, p.name || fileName(p.url, mtype === 'table.load.votable' ? 'table.vot' : 'file.fits'), who);
      return {};
    }
    throw new Error(`Mira MX Spec doesn’t take ${mtype}`);
  }

  async function refreshClients() {
    if (!client?.connected) { programs = []; render(); return; }
    try { programs = await client.clients(); } catch { programs = []; }
    render();
  }

  function render() {
    const on = !!client?.connected;
    el.sub.textContent = on ? 'connected' : 'not connected';
    el.sub.title = on ? `Connected to ${client.reg['samp.hub-id'] ?? 'the hub'} as ${client.reg['samp.self-id'] ?? 'Mira MX Spec'}` : '';
    el.connect.textContent = on ? 'Disconnect' : 'Connect';
    el.clients.textContent = on ? (programs.length ? `Programs on the hub: ${programs.map((p) => p.name).join(', ')}` : 'No other program is on the hub.') : '';
    const keep = el.to.value;
    el.to.textContent = '';
    el.to.append(new Option('Every program that takes it', ''));
    for (const p of programs) el.to.append(new Option(p.name, p.id));
    el.to.value = programs.some((p) => p.id === keep) ? keep : '';
    el.spec.disabled = el.specTable.disabled = el.table.disabled = el.pos.disabled = !on || busy;
  }

  el.connect.addEventListener('click', async () => {
    if (busy) return;
    if (client?.connected) { await client.unregister(); client = null; say('Disconnected from the SAMP hub.'); render(); return; }
    busy = true; render();
    say('Asking the SAMP hub to let Mira MX Spec in (answer the hub’s question)…');
    client = new SampClient({
      name: 'Mira MX Spec',
      metadata: { 'samp.description.text': 'Mira MX Spec: astronomical spectra from FITS files: viewing, extraction, calibration and measurement' },
      onMessage,
      onClients: () => refreshClients(),
      onClose: (why) => { say(`Disconnected: ${why}.`, 'error'); client = null; render(); },
    });
    // Declare what Spec takes (samp.js declares Mira MX's list, which is then replaced)
    const register = client.register.bind(client);
    client.register = async () => {
      const reg = await register();
      await client.rpc('samp.webhub.declareSubscriptions', reg['samp.private-key'], Object.fromEntries(SPEC_SUBSCRIPTIONS.map((m) => [m, {}])));
      return reg;
    };
    try {
      await client.register();
      say('Connected.', 'ok');
      await refreshClients();
    } catch (err) {
      client = null;
      const local = /^http:\/\/(127\.0\.0\.1|localhost)/.test(location.origin);
      say(err.noHub
        ? `No SAMP hub answered at localhost:21012. Start TOPCAT, Aladin Desktop, SPLAT or DS9 (with its SAMP hub) first.${local ? '' : ' The browser may also keep a page on the web from reaching programs on this computer: use Mira MX Spec on your computer (Start Mira MX Spec) for SAMP.'}`
        : `Could not connect: ${err.message}.`, 'error');
    } finally { busy = false; render(); }
  });

  async function send(mtype, params, what) {
    const to = el.to.value || null;
    const got = await client.notify(mtype, params, to);
    say(got.length ? `Sent ${what} to ${got.map(nameOf).join(', ')}.` : `No program on the hub takes ${what} (${mtype}).`, got.length ? 'ok' : 'error');
    return got;
  }

  async function shared(name, data, type) {
    const url = await ctx.share(name, new Blob([data], { type }));
    if (!url) throw new Error('other programs read what Mira MX Spec sends from its own server, which isn’t running here: use Mira MX Spec on your computer (Start Mira MX Spec)');
    return url;
  }

  el.spec.addEventListener('click', async () => {
    const s = ctx.spectrum();
    if (!s) { say('Show a spectrum to send it.', 'error'); return; }
    try {
      const url = await shared(s.fileName, s.file, 'application/fits');
      const meta = { 'Access.Reference': url, 'Access.Format': 'application/fits', 'Target.Name': s.name, 'vox:image_title': s.name };
      if (Number.isFinite(s.ra) && Number.isFinite(s.dec)) meta['Target.Pos'] = `${s.ra} ${s.dec}`;
      await send('spectrum.load.ssa-generic', { url, meta, name: s.name, 'spectrum-id': url }, s.name);
    } catch (err) { say(`Could not send the spectrum: ${err.message}.`, 'error'); }
  });
  el.specTable.addEventListener('click', async () => {
    const s = ctx.spectrum();
    if (!s) { say('Show a spectrum to send it.', 'error'); return; }
    try {
      const name = s.fileName.replace(/\.fits$/i, '-table.fits');
      const url = await shared(name, s.table, 'application/fits');
      await send('table.load.fits', { url, name: s.name, 'table-id': url }, `${s.name} as a table`);
    } catch (err) { say(`Could not send the table: ${err.message}.`, 'error'); }
  });
  el.table.addEventListener('click', async () => {
    const t = ctx.table?.();
    if (!t) { say('Show a FITS table in the Table window (Table in the toolbar) to send it.', 'error'); return; }
    try {
      const url = await shared(t.name, t.bytes, 'application/fits');
      await send('table.load.fits', { url, name: t.name, 'table-id': url }, `${t.name} (${t.rows.toLocaleString('en-US')} row${t.rows === 1 ? '' : 's'})`);
    } catch (err) { say(`Could not send the table: ${err.message}.`, 'error'); }
  });
  el.pos.addEventListener('click', async () => {
    const t = ctx.target();
    if (!t) { say('The spectrum’s header gives no sky position (RA and DEC, or OBJCTRA and OBJCTDEC).', 'error'); return; }
    try { await send('coord.pointAt.sky', { ra: t.ra.toFixed(7), dec: t.dec.toFixed(7) }, `the position of ${t.name || 'the object'}`); } catch (err) { say(`Could not send the position: ${err.message}.`, 'error'); }
  });

  window.addEventListener('pagehide', () => { client?.unregister(); });
  render();

  return {
    get connected() { return !!client?.connected; },
  };
}
