/**
 * Online astronomy services for Mira MX Spec:
 *
 *   Spectra:    SDSS (SkyServer search, files from the Science Archive Server),
 *               MAST (Hubble, JWST and IUE spectra), ESO archive (SSAP)
 *   Redshifts:  SIMBAD (through the CDS Sesame resolver) and NED
 *   Lines:      NIST Atomic Spectra Database
 *   Standards:  ESO's standard-star tables and the STScI CALSPEC library
 *
 * Browsers block most cross-site requests to these services, so when the page
 * is served by server.js every request goes through its /proxy endpoint, as in
 * Mira MX (whose remote.js this follows). The pure helpers here (URL
 * builders and response parsers) are unit-tested.
 */

import { parseVOTable, findField } from './votable.js';
import { cachedFetch } from './answer-cache.js';

// ------------------------------------------------------------ transport

let fetchImpl = (...args) => fetch(...args);
let mode = null; // 'proxy' | 'direct'

/** For tests: replace fetch and skip proxy detection. */
export function setTransport(fn, transportMode = 'direct') {
  fetchImpl = fn;
  mode = transportMode;
}

/** Work out whether the local proxy (server.js) is available. */
export async function detectTransport() {
  if (mode) return mode;
  try {
    const r = await fetchImpl('proxy-status', { cache: 'no-store' });
    if (r.ok && (await r.json()).proxy) return (mode = 'proxy');
  } catch { /* not served by server.js */ }
  return (mode = 'direct');
}

export class OnlineError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OnlineError';
  }
}

/**
 * Fetch a remote URL (through the proxy when available).
 * @param {string} url
 * @param {'text'|'arrayBuffer'|'json'} [as='text']
 * @param {AbortSignal} [signal]
 */
/**
 * The words of an error answer: for an HTML page, its title (or first
 * heading) — not its style sheet and scripts, which a plain tag-strip would
 * leave as text — and for anything else the text with tags removed. Entities
 * such as &amp;mdash; are decoded.
 */
export function errorBodyText(body) {
  const t = String(body ?? '');
  const decode = (x) => x.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…' }[e.toLowerCase()] ?? m;
  });
  const clean = (x) => decode(x.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (/<(!doctype|html|head|body)\b/i.test(t)) {
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(t)?.[1] ?? '';
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(t)?.[1] ?? '';
    const pick = clean(title) || clean(h1);
    if (pick) return pick;
    return clean(t.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
  }
  return clean(t);
}

/** Whether the program on this computer answers this page within `ms` (a request stuck behind others does not). */
export async function localServerAnswers(ms = 4000) {
  try {
    const r = await fetchImpl('proxy-status', { cache: 'no-store', signal: AbortSignal.timeout(ms) });
    return r.ok;
  } catch { return false; }
}

/** Where the last answer came from: {from: 'cache'|'online', when?, url}, for the tools to say "from the offline cache". */
export let lastAnswer = { from: 'online', url: '' };
let cacheOff = false;
/** For tests: fetch without the offline cache. */
export function useAnswerCache(on) { cacheOff = !on; }

/** Whether a failure means the service couldn't be reached (so a kept answer may stand in). */
const offlineError = (err) => !!err && (err.local || err.status >= 500);

export async function fetchRemote(url, as = 'text', signal) {
  // Kept answers (answer-cache.js): fixed data from the cache first, live data when the service can't be reached
  const kind = as === 'arrayBuffer' ? 'arrayBuffer' : 'text';
  const r = cacheOff || typeof indexedDB === 'undefined'
    ? { data: await fetchOnline(url, kind, signal), from: 'online' }
    : await cachedFetch(url, kind, () => fetchOnline(url, kind, signal), offlineError);
  lastAnswer = { from: r.from, when: r.when, url, at: Date.now() };
  if (as !== 'json') return r.data;
  try {
    return JSON.parse(r.data);
  } catch {
    throw new OnlineError(`${new URL(url).hostname} did not send the expected data: ${String(r.data).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)}`);
  }
}

/** Fetch a remote URL online (through the proxy when available): its text or bytes. */
async function fetchOnline(url, as, signal) {
  await detectTransport();
  const target = mode === 'proxy' ? `proxy?url=${encodeURIComponent(url)}` : url;
  const host = new URL(url).hostname;
  let res;
  try {
    res = await fetchImpl(target, { signal });
  } catch (err) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') throw err;
    const e = new OnlineError(
      mode === 'proxy'
        ? 'Could not reach the local server. Is "npm start" still running?'
        : `Your browser blocked the request to ${host}. Online data needs Mira MX Spec to run from its own server: open a terminal in the project folder, run "npm start", and use http://localhost:8652.`,
    );
    e.local = true; // the problem is here, not at the archive
    throw e;
  }
  if (!res.ok) {
    // An error page's title, not its style sheet and scripts (errorBodyText, from Mira MX)
    const body = errorBodyText(await res.text().catch(() => ''));
    if (mode === 'proxy' && res.status === 403 && /^The proxy does not relay requests/.test(body)) {
      // The program refused the address: a copy started before an update that added the service keeps its old list
      const e = new OnlineError(`The program does not pass requests on to ${host}. It is probably an older copy, started before Mira MX Spec was updated: close every Mira MX Spec tab, wait 2 minutes, and start it again.`);
      e.local = true;
      throw e;
    }
    throw Object.assign(new OnlineError(`${host} answered with an error (HTTP ${res.status})${body ? `: ${body.slice(0, 240)}` : '.'}`), { status: res.status });
  }
  if (as === 'arrayBuffer') return res.arrayBuffer();
  return res.text();
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
});

/** Angular distance in arcseconds. */
export function separation(ra1, dec1, ra2, dec2) {
  const r = Math.PI / 180;
  const s = Math.sin(((dec2 - dec1) * r) / 2) ** 2 + Math.cos(dec1 * r) * Math.cos(dec2 * r) * Math.sin(((ra2 - ra1) * r) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(s))) * 180 * 3600) / Math.PI;
}

export const C_KMS = 299792.458;

// ------------------------------------------------------------ names and redshifts

export const SESAME_URL = 'https://cds.unistra.fr/cgi-bin/nph-sesame/-ox';
/** The CDS mirror at Harvard, used when CDS itself can't be reached. */
export const SESAME_MIRROR = 'https://vizier.cfa.harvard.edu/viz-bin/nph-sesame/-ox';

/**
 * Parse Sesame XML output (the first resolver that found the object).
 * @returns {{ra: number, dec: number, name: string, type: string, z: number, v: number, resolver: string}|null}
 */
export function parseSesame(xml) {
  const block = /<Resolver\b[\s\S]*?<\/Resolver>/i.exec(xml)?.[0] ?? xml;
  const tag = (t, src = block) => /** @type {string|undefined} */ (new RegExp(`<${t}(?:\\s[^>]*)?>\\s*([^<]*?)\\s*</${t}>`, 'i').exec(src)?.[1]);
  const ra = Number(tag('jradeg')), dec = Number(tag('jdedeg'));
  if (!Number.isFinite(ra) || !Number.isFinite(dec) || tag('jradeg') === undefined) return null;
  const vel = /<Vel\b[^>]*>([\s\S]*?)<\/Vel>/i.exec(block)?.[1] ?? '';
  // The velocity is usually <Vel><v>263</v>…</Vel>, but some Sesame servers write it as plain text.
  const v = firstNumber(tag('v', vel) ?? vel.replace(/<[^>]*>/g, ' '));
  // A redshift is written <z>0.00073</z> or, by current Sesame, <z><v>0.00073</v><e>…</e>…</z>.
  const zBlock = /<z\b[^>]*>([\s\S]*?)<\/z>/i.exec(block)?.[1];
  const zTag = zBlock === undefined ? tag('redshift') : (tag('v', zBlock) ?? zBlock.replace(/<[^>]*>/g, ' '));
  let z = firstNumber(zTag);
  if (!Number.isFinite(z) && Number.isFinite(v)) z = v / C_KMS;
  const resolver = /<Resolver\s+name="([^"]*)"/i.exec(block)?.[1] ?? 'Sesame';
  return {
    ra, dec,
    name: tag('oname') ?? '',
    type: tag('otype') ?? '',
    z,
    v: Number.isFinite(v) ? v : Number.isFinite(z) ? z * C_KMS : NaN,
    resolver: resolver.replace(/^\w+=/, '').split(/[\s(,]/)[0] || 'Sesame',
  };
}

/** The first number in a piece of text ("263 [2] A" → 263), or NaN. */
function firstNumber(text) {
  const m = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(String(text ?? ''));
  return m ? Number(m[0]) : NaN;
}

/** Sesame URL; `which` is a string of resolver letters (S = SIMBAD, N = NED, V = VizieR). */
export function sesameUrl(name, which = 'SNV', base = SESAME_URL) {
  return `${base}/${which}?${encodeURIComponent(name.trim())}`;
}

/** Ask Sesame at CDS, and at its Harvard mirror if CDS can't be reached. */
export async function fetchSesame(name, which, signal) {
  try {
    return await fetchRemote(sesameUrl(name, which), 'text', signal);
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    try {
      return await fetchRemote(sesameUrl(name, which, SESAME_MIRROR), 'text', signal);
    } catch (err2) {
      if (err2.name === 'AbortError') throw err2;
      throw new OnlineError(`${err.message} The mirror failed too: ${err2.message}`);
    }
  }
}

export const NED_LOOKUP_URL = 'https://ned.ipac.caltech.edu/srs/ObjectLookup';

/** Parse NED's ObjectLookup JSON. @returns {{ra, dec, name, type, z, zErr, resolver}|null} */
export function parseNedLookup(json) {
  const p = json?.Preferred;
  if (!p || json.ResultCode === 0 || !p.Position) return null;
  const z = Number(p.Redshift?.Value);
  return {
    ra: Number(p.Position.RA),
    dec: Number(p.Position.Dec),
    name: String(p.Name ?? json.Interpreted?.Name ?? '').trim(),
    type: String(p.ObjType?.Value ?? ''),
    z: p.Redshift && p.Redshift.Value !== null && Number.isFinite(z) ? z : NaN,
    zErr: Number(p.Redshift?.Uncertainty ?? NaN),
    resolver: 'NED',
  };
}

/** SIMBAD position, type and redshift (through Sesame). */
export async function simbadLookup(name, signal) {
  const r = parseSesame(await fetchSesame(name, 'S', signal));
  if (!r) throw new OnlineError(`SIMBAD has no object called "${name}".`);
  return { ...r, resolver: 'SIMBAD' };
}

/** NED position, type and redshift. */
export async function nedLookup(name, signal) {
  const r = parseNedLookup(await fetchRemote(`${NED_LOOKUP_URL}?name=${encodeURIComponent(name.trim())}`, 'json', signal));
  if (!r) throw new OnlineError(`NED has no object called "${name}".`);
  return r;
}

/** STScI's name resolver (SANTA, used by MAST): SIMBAD, SIMBAD at CfA, and NED. */
export const MAST_RESOLVER_URL = 'https://mastresolver.stsci.edu/Santa-war/query';

/** Parse the MAST resolver's JSON output (from Mira MX). @returns {{ra: number, dec: number, name: string, resolver: string}|null} */
export function parseMastResolver(text) {
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  const find = (o) => {
    if (!o || typeof o !== 'object') return null;
    if (Array.isArray(o)) { for (const x of o) { const r = find(x); if (r) return r; } return null; }
    // The resolver names the declination "decl"; "dec" is accepted too
    const dec = o.decl ?? o.dec;
    if (Number.isFinite(Number(o.ra)) && Number.isFinite(Number(dec)) && o.ra !== null && dec !== null && o.ra !== '' && dec !== '') return o;
    for (const v of Object.values(o)) { const r = find(v); if (r) return r; }
    return null;
  };
  const c = find(j.resolvedCoordinate ?? j);
  if (!c) return null;
  return { ra: Number(c.ra), dec: Number(c.decl ?? c.dec), name: String(c.canonicalName ?? '').trim(), resolver: String(c.resolver ?? 'MAST').trim() || 'MAST', z: NaN, v: NaN, type: '' };
}

/** How long a name lookup may take in all, and how long CDS Sesame has before the others are asked as well. */
export const NAME_TIMEOUT_MS = 25000;
export const SESAME_HEAD_START_MS = 6000;

/**
 * Position of an object (as in Mira MX): CDS Sesame (SIMBAD, NED, VizieR)
 * first. If it fails, or hasn't answered within SESAME_HEAD_START_MS, its
 * Harvard mirror, the STScI MAST resolver and NED are asked too, and the first
 * answer is taken; after NAME_TIMEOUT_MS in all the lookup gives up, so a
 * service that doesn't answer can't keep the window waiting for minutes.
 * @returns {Promise<{ra: number, dec: number, name: string, resolver: string, z?: number, v?: number, fallback?: string}>}
 */
export async function resolveName(name, signal, { onFallback, timeoutMs = NAME_TIMEOUT_MS, headStartMs = SESAME_HEAD_START_MS } = {}) {
  if (signal?.aborted) throw new DOMException('The lookup was stopped.', 'AbortError');
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  const notFound = (msg) => Object.assign(new OnlineError(msg), { notFound: true });
  const fromSesame = (base) => fetchRemote(sesameUrl(name, 'SNV', base), 'text', ctl.signal).then((t) => {
    const r = parseSesame(t);
    if (r) return r;
    throw notFound(`No object called "${name}" was found in SIMBAD, NED or VizieR.`);
  });
  const cds = fromSesame(SESAME_URL);
  cds.catch(() => {}); // a late failure after another service has answered is not an error
  try {
    let headStart;
    const first = await Promise.race([
      cds.then((r) => ({ r }), (e) => ({ e })),
      new Promise((resolve) => { headStart = setTimeout(() => resolve(null), headStartMs); }),
    ]);
    clearTimeout(headStart);
    if (first?.r) return first.r;
    const cdsError = first?.e ?? null;
    if (cdsError && (cdsError.name === 'AbortError' || cdsError.local || !(cdsError instanceof OnlineError) || cdsError.notFound)) throw cdsError;
    const why = cdsError ? cdsError.message : `CDS Sesame did not answer within ${headStartMs / 1000} s`;
    onFallback?.(why);
    const tag = (p, via) => p.then((r) => ({ ...r, resolver: r.resolver === via ? via : `${r.resolver} via ${via}`, fallback: why }));
    const mast = fetchRemote(`${MAST_RESOLVER_URL}?name=${encodeURIComponent(name.trim())}&outputFormat=JSON`, 'text', ctl.signal).then((t) => {
      const r = parseMastResolver(t);
      if (r) return r;
      throw notFound(`No object called "${name}" was found by the STScI MAST resolver.`);
    });
    const ned = fetchRemote(`${NED_LOOKUP_URL}?name=${encodeURIComponent(name.trim())}`, 'json', ctl.signal).then((j) => {
      const r = parseNedLookup(j);
      if (r) return r;
      throw notFound(`NED has no object called "${name}".`);
    });
    const others = [tag(fromSesame(SESAME_MIRROR), 'the Harvard Sesame mirror'), tag(mast, 'STScI MAST'), tag(ned, 'NED')];
    try {
      return await Promise.any(cdsError ? others : [cds, ...others]);
    } catch (agg) {
      if (timedOut) throw agg;
      const errs = agg.errors ?? [];
      if (errs.some((e) => e?.name === 'AbortError')) throw errs.find((e) => e?.name === 'AbortError');
      if (errs.every((e) => e?.notFound)) throw notFound(`No object called "${name}" was found in SIMBAD, NED or VizieR.`);
      throw new OnlineError(`Could not look up "${name}": CDS Sesame failed (${why}), and so did its mirror, the STScI MAST resolver and NED (${errs.filter((e) => !e?.notFound).map((e) => e?.message).filter(Boolean)[0] ?? 'no answer'}). Type coordinates instead, such as 13 29 52.7 +47 11 43, or try again later.`);
    }
  } catch (err) {
    if (timedOut && !signal?.aborted) {
      // Nothing answered: first check that this page can reach the program at all
      if (mode === 'proxy' && !(await localServerAnswers())) {
        const e = new OnlineError(`Could not look up "${name}": this page could not reach the program on this computer either, so the lookup never got out of the computer. Reload the page (F5) and try again; if that does not help, close the tab and start Mira MX Spec again.`);
        e.local = true;
        throw e;
      }
      throw new OnlineError(`Could not look up "${name}": none of CDS Sesame, its mirror, the STScI MAST resolver and NED answered within ${Math.round(timeoutMs / 1000)} s. Type coordinates instead, such as 13 29 52.7 +47 11 43, or try again later.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    ctl.abort(); // stop the requests still going, if any
  }
}

// ------------------------------------------------------------ several services for one answer (from Mira MX)

/**
 * Whether an error means the service couldn't be reached or is down (rather
 * than that it refused the query). A 404 counts: on November 20, 2026 CDS
 * answered every VizieR query with a 404 "Page unavailable" page while its
 * mirrors worked, so a 404 is worth trying a mirror for.
 */
export function unreachable(err) {
  return err.name === 'TimeoutError' || err.name === 'AbortError'
    || /UND_ERR_CONNECT_TIMEOUT|UND_ERR_|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|HTTP 50[0234]|HTTP 404|HTTP 429|Page unavailable/i.test(err.message ?? '');
}

export function unreachableReason(err, timeoutMs = 45000) {
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return `no answer within ${Math.round(timeoutMs / 1000)} s`;
  if (!unreachable(err)) return err.message;
  const why = unreachableDetail(err.message ?? '');
  return `could not be reached${why ? ` (${why})` : ''}`;
}

/**
 * What went wrong, in a few words, from the error the page or the program on
 * this computer got: so a message tells a network that can't reach the service (its name
 * not found, the connection refused or timed out) from a service that is up
 * but failing (an HTTP error).
 */
export function unreachableDetail(message) {
  const m = String(message);
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return 'its name could not be looked up: check the internet connection';
  if (/ECONNREFUSED/.test(m)) return 'the connection was refused';
  if (/ECONNRESET/.test(m)) return 'the connection was cut off';
  if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/.test(m)) return 'the connection timed out';
  if (/did not respond in time/.test(m)) return 'no answer in time';
  // The program reports a network problem as HTTP 504 with the reason in its text
  const c = /Could not reach the archive: ([^\s;]+)/.exec(m);
  if (c) return `no connection (${c[1].replace(/[.,]$/, '')})`;
  const h = /HTTP (\d{3})/.exec(m);
  if (h) return `the server answered HTTP ${h[1]}${h[1] === '404' ? ', page unavailable' : h[1] === '429' ? ', too many requests' : /^5/.test(h[1]) ? ', a server error' : ''}`;
  if (/UND_ERR_[A-Z_]+/.test(m)) return /UND_ERR_[A-Z_]+/.exec(m)[0];
  if (/Page unavailable/.test(m)) return 'page unavailable';
  return '';
}

/** A signal that also aborts after `ms`. */
export function withTimeout(signal, ms) {
  const t = AbortSignal.timeout?.(ms);
  if (!t) return signal;
  return signal && AbortSignal.any ? AbortSignal.any([signal, t]) : t;
}

/**
 * Ask several services at once for the same thing, and take the first good
 * answer, stopping the others: so a service that is down or slow costs no
 * more time than the slowest of those asked, not the sum of their waits.
 * `use(src, text)` turns an answer into the result, or throws an error
 * marked `answered` when the service answered with something unusable.
 * A source fetches its `url`, or runs its own `run(signal)` (whose result goes to
 * `use` in place of the text). A source may have its own `timeoutMs`, and a `startAfter` (ms): it is asked
 * that long after the others, or as soon as every one asked so far has failed
 * (the backup services), with `onLater(sources, why, problems)` told when
 * (why: 'slow', none answered in time, or 'failed').
 * @returns {Promise<{result: any, src: object|null, problems: string[]}>}  result null when none answered
 */
export function firstAnswer(sources, use, { signal, timeoutMs = 45000, onLater = () => {} } = {}) {
  const n = sources.length;
  const problems = new Array(n);
  const stops = sources.map(() => new AbortController());
  return new Promise((resolve, reject) => {
    let left = n, done = false;
    const started = new Array(n).fill(false), settled = new Array(n).fill(false);
    let timer = null;
    const finish = (fn) => { done = true; clearTimeout(timer); stops.forEach((c) => c.abort()); fn(); };
    if (!n) { resolve({ result: null, src: null, problems: [] }); return; }
    const startLater = (why) => {
      const ids = sources.map((_, i) => i).filter((i) => !started[i]);
      if (!ids.length || done) return;
      clearTimeout(timer);
      onLater(ids.map((i) => sources[i]), why, problems.filter(Boolean));
      ids.forEach(start);
    };
    function start(i) {
      if (started[i] || done) return;
      started[i] = true;
      const src = sources[i], ms = src.timeoutMs ?? timeoutMs;
      const mine = signal && AbortSignal.any ? AbortSignal.any([signal, stops[i].signal]) : stops[i].signal;
      // (a source with run(signal) fetches for itself: several requests, say)
      (src.run ? src.run(withTimeout(mine, ms)) : fetchRemote(src.url, 'text', withTimeout(mine, ms)))
        .then((text) => { if (!done) { const r = use(src, text); finish(() => resolve({ result: r, src, problems: problems.filter(Boolean) })); } })
        .catch((err) => {
          if (done) return;
          // Stopped from outside, or the program on this computer not running: no point waiting for the others
          if (signal?.aborted || err.local) { finish(() => reject(err)); return; }
          problems[i] = `${src.label}: ${err.answered ? err.message : unreachableReason(err, ms)}`;
        })
        .finally(() => {
          settled[i] = true;
          if (done) return;
          if (--left === 0) { finish(() => resolve({ result: null, src: null, problems: problems.filter(Boolean) })); return; }
          // Every service asked so far has failed: ask the backups now
          if (started.every((s, k) => !s || settled[k])) startLater('failed');
        });
    }
    sources.forEach((src, i) => { if (!src.startAfter) start(i); });
    if (!started.some(Boolean)) startLater('failed');
    else {
      const wait = Math.min(...sources.filter((x) => x.startAfter).map((x) => x.startAfter));
      if (Number.isFinite(wait)) timer = setTimeout(() => startLater('slow'), wait);
    }
  });
}

// ------------------------------------------------------------ spectra: SDSS

export const SDSS_SQL_URL = 'https://skyserver.sdss.org/dr17/SkyServerWS/SearchTools/SqlSearch';
export const SDSS_SAS = 'https://dr17.sdss.org/sas/dr17';

/**
 * @typedef {Object} SpectrumRecord   One spectrum found in an archive
 * @property {string} archive        'SDSS', 'MAST', 'ESO'
 * @property {string} id             unique within the archive
 * @property {string} target
 * @property {string} instrument
 * @property {string} collection     survey, mission or program
 * @property {number} waveMin        Å
 * @property {number} waveMax        Å
 * @property {number} sep            arcsec from the search position
 * @property {number} [z]            archive's redshift (SDSS)
 * @property {string} [note]         class, resolving power, exposure…
 * @property {string} [url]          the file, when known without another query
 * @property {string} [obsid]        MAST: where to look for the file
 * @property {string} name           name to give the opened spectrum
 */

const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

export function sdssQuery(ra, dec, radiusArcsec, max = 50) {
  const arcmin = Math.max(0.01, radiusArcsec / 60);
  return `SELECT TOP ${Math.max(1, Math.floor(max))} s.plate, s.mjd, s.fiberID, s.run2d, s.survey, s.instrument, s.class, s.subClass, s.z, s.zErr, s.ra, s.dec, s.wavemin, s.wavemax, s.snMedian, n.distance`
    + ` FROM dbo.fGetNearbySpecObjEq(${ra.toFixed(6)}, ${dec.toFixed(6)}, ${arcmin.toFixed(4)}) AS n JOIN SpecObj AS s ON s.specObjID = n.specObjID ORDER BY n.distance`;
}

export function sdssSearchUrl(ra, dec, radiusArcsec, max) {
  return `${SDSS_SQL_URL}?${new URLSearchParams({ cmd: sdssQuery(ra, dec, radiusArcsec, max), format: 'json' })}`;
}

/** Spectrum file (spec-lite) on the SDSS Science Archive Server. */
export function sdssFileUrl({ plate, mjd, fiberID, run2d }) {
  const p = String(plate).padStart(4, '0'), f = String(fiberID).padStart(4, '0');
  const r = String(run2d).trim();
  const area = /^v/i.test(r) ? 'eboss' : 'sdss';
  return `${SDSS_SAS}/${area}/spectro/redux/${r}/spectra/lite/${p}/spec-${p}-${mjd}-${f}.fits`;
}

/** Rows of a SkyServer JSON answer: [{TableName, Rows: [...]}] (or a plain array of rows). */
export function skyServerRows(json) {
  if (Array.isArray(json) && json.length && Array.isArray(json[0]?.Rows)) return json[0].Rows;
  if (Array.isArray(json?.Rows)) return json.Rows;
  if (Array.isArray(json)) return json;
  return [];
}

/** @returns {SpectrumRecord[]} */
export function parseSdss(json) {
  return skyServerRows(json).map((r) => {
    const id = `${r.plate}-${r.mjd}-${r.fiberID}`;
    const cls = [r.class, r.subClass].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ');
    return {
      archive: 'SDSS', id,
      target: cls || 'object', instrument: String(r.instrument ?? '').trim(), collection: String(r.survey ?? '').trim(),
      waveMin: num(r.wavemin), waveMax: num(r.wavemax), sep: num(r.distance) * 60, z: num(r.z),
      note: [cls, Number.isFinite(num(r.z)) ? `z = ${num(r.z).toFixed(5)}` : '', Number.isFinite(num(r.snMedian)) ? `S/N ${num(r.snMedian).toFixed(1)}` : ''].filter(Boolean).join(', '),
      url: sdssFileUrl(r), name: `SDSS ${id}`,
    };
  });
}

export async function searchSdss(pos, radiusArcsec, max, signal) {
  return parseSdss(await fetchRemote(sdssSearchUrl(pos.ra, pos.dec, radiusArcsec, max), 'json', signal));
}

// ------------------------------------------------------------ spectra: MAST

export const MAST_API = 'https://mast.stsci.edu/api/v0/invoke';
export const MAST_DOWNLOAD = 'https://mast.stsci.edu/api/v0.1/Download/file';
/** Collections whose spectrum files Mira MX Spec reads (tables of wavelength and flux). */
export const MAST_COLLECTIONS = ['HST', 'JWST', 'IUE'];

export function mastUrl(request) {
  return `${MAST_API}?${new URLSearchParams({ request: JSON.stringify(request) })}`;
}

/** MAST answers 'EXECUTING' until a query is done; ask again until it is. */
export async function mastInvoke(request, signal, { tries = 60, wait = 3000 } = {}) {
  for (let k = 0; k < tries; k++) {
    const json = await fetchRemote(mastUrl(request), 'json', signal);
    if (json.status === 'EXECUTING') { await sleep(wait, signal); continue; }
    if (json.status === 'ERROR') throw new OnlineError(`MAST could not run the search${json.msg ? `: ${json.msg}` : '.'}`);
    return json;
  }
  throw new OnlineError('MAST is still working on the search. Try again in a minute.');
}

export function mastSearchRequest(ra, dec, radiusArcsec, max = 50) {
  return {
    service: 'Mast.Caom.Filtered.Position',
    format: 'json',
    pagesize: Math.max(1, Math.floor(max)),
    page: 1,
    params: {
      columns: 'obsid,obs_collection,instrument_name,filters,target_name,s_ra,s_dec,em_min,em_max,t_exptime,obs_id,proposal_id',
      filters: [
        { paramName: 'dataproduct_type', values: ['spectrum'] },
        { paramName: 'intentType', values: ['science'] },
        { paramName: 'obs_collection', values: MAST_COLLECTIONS },
      ],
      position: `${ra.toFixed(6)}, ${dec.toFixed(6)}, ${(radiusArcsec / 3600).toFixed(6)}`,
    },
  };
}

/** @returns {SpectrumRecord[]} */
export function parseMastSearch(json, pos) {
  return (json?.data ?? []).map((r) => ({
    archive: 'MAST', id: String(r.obs_id ?? r.obsid),
    target: String(r.target_name ?? ''), instrument: [r.instrument_name, r.filters].filter(Boolean).join(' '), collection: String(r.obs_collection ?? ''),
    waveMin: num(r.em_min) * 10, waveMax: num(r.em_max) * 10, // nm → Å
    sep: pos ? separation(pos.ra, pos.dec, num(r.s_ra), num(r.s_dec)) : NaN,
    note: Number.isFinite(num(r.t_exptime)) ? `${Math.round(num(r.t_exptime))} s` : '',
    obsid: String(r.obsid), name: `${r.obs_collection} ${r.obs_id} ${r.target_name ?? ''}`.trim(),
  })).sort((a, b) => a.sep - b.sep);
}

export async function searchMast(pos, radiusArcsec, max, signal) {
  return parseMastSearch(await mastInvoke(mastSearchRequest(pos.ra, pos.dec, radiusArcsec, max), signal), pos);
}

/** The best 1-D spectrum file among an observation's products. */
const MAST_KINDS = ['X1DSUM', 'X1D', 'SX1', 'X1DINTS', 'MXLO', 'MXHI', 'SPEC'];
export function pickMastProduct(products) {
  const fits = products.filter((p) => /\.fits?$/i.test(p.productFilename ?? '') && String(p.productType ?? '').toUpperCase() === 'SCIENCE');
  const rank = (p) => {
    const g = String(p.productSubGroupDescription ?? '').toUpperCase();
    const i = MAST_KINDS.indexOf(g);
    if (i >= 0) return i;
    return /x1d|sx1|_spec|mxlo|mxhi/i.test(p.productFilename) ? MAST_KINDS.length : 99;
  };
  const best = fits.filter((p) => rank(p) < 99).sort((a, b) => rank(a) - rank(b))[0];
  return best ? { name: best.productFilename, url: `${MAST_DOWNLOAD}?${new URLSearchParams({ uri: best.dataURI })}` } : null;
}

export async function mastProductUrl(obsid, signal) {
  const json = await mastInvoke({ service: 'Mast.Caom.Products', format: 'json', params: { obsid } }, signal);
  const p = pickMastProduct(json?.data ?? []);
  if (!p) throw new OnlineError('MAST has no 1-D spectrum file for that observation (it may still be private, or only have 2-D data).');
  return p;
}

// ------------------------------------------------------------ spectra: ESO

export const ESO_SSAP = 'https://archive.eso.org/ssap';

export function esoSearchUrl(ra, dec, radiusArcsec, max = 50) {
  return `${ESO_SSAP}?${new URLSearchParams({ REQUEST: 'queryData', POS: `${ra.toFixed(6)},${dec.toFixed(6)}`, SIZE: (radiusArcsec / 3600).toFixed(6), MAXREC: String(Math.max(1, Math.floor(max))) })}`;
}

/** @returns {SpectrumRecord[]} */
export function parseEsoSsap(xml, pos) {
  const t = parseVOTable(xml);
  const col = (...names) => findField(t.fields, names);
  const c = {
    url: col('access_url'), target: col('TARGETNAME', 'target_name'), inst: col('instrument_name'), coll: col('COLLECTION', 'obs_collection'),
    min: col('em_min'), max: col('em_max'), ra: col('s_ra'), dec: col('s_dec'), rp: col('SPECRP'), snr: col('SNR'), exp: col('t_exptime'), title: col('dataset_title'),
  };
  const get = (r, i) => (i >= 0 ? r[i] : null);
  return t.rows.map((r, k) => {
    const rp = num(get(r, c.rp)), snr = num(get(r, c.snr)), exp = num(get(r, c.exp));
    const url = String(get(r, c.url) ?? '');
    return {
      archive: 'ESO', id: url.split('/').pop() || String(k),
      target: String(get(r, c.target) ?? get(r, c.title) ?? ''), instrument: String(get(r, c.inst) ?? ''), collection: String(get(r, c.coll) ?? ''),
      waveMin: num(get(r, c.min)) * 1e10, waveMax: num(get(r, c.max)) * 1e10, // m → Å
      sep: pos ? separation(pos.ra, pos.dec, num(get(r, c.ra)), num(get(r, c.dec))) : NaN,
      note: [Number.isFinite(rp) ? `R ${Math.round(rp)}` : '', Number.isFinite(snr) ? `S/N ${snr.toFixed(0)}` : '', Number.isFinite(exp) ? `${Math.round(exp)} s` : ''].filter(Boolean).join(', '),
      url, name: `ESO ${get(r, c.inst) ?? ''} ${get(r, c.target) ?? ''}`.replace(/\s+/g, ' ').trim(),
    };
  }).filter((r) => r.url).sort((a, b) => a.sep - b.sep);
}

export async function searchEso(pos, radiusArcsec, max, signal) {
  return parseEsoSsap(await fetchRemote(esoSearchUrl(pos.ra, pos.dec, radiusArcsec, max), 'text', signal), pos);
}

export const ARCHIVES = {
  sdss: { label: 'SDSS', search: searchSdss },
  mast: { label: 'MAST (Hubble, JWST, IUE)', search: searchMast },
  eso: { label: 'ESO', search: searchEso },
};

/** The file of a spectrum record (MAST needs a second query to find it). */
export async function recordFileUrl(rec, signal) {
  if (rec.url) return { url: rec.url, name: rec.url.split('/').pop().split('?')[0] || rec.name };
  if (rec.archive === 'MAST' && rec.obsid) return mastProductUrl(rec.obsid, signal);
  throw new OnlineError('This spectrum has no file to download.');
}

// ------------------------------------------------------------ NIST lines

export const NIST_LINES_URL = 'https://physics.nist.gov/cgi-bin/ASD/lines1.pl';

/** NIST ASD query for the lines of some spectra ("He I; Ne I") between two wavelengths in Å (air above 2000 Å). */
export function nistUrl(spectra, low, high) {
  const p = new URLSearchParams({
    spectra: spectra.trim(), low_w: String(Math.floor(low)), upp_w: String(Math.ceil(high)), unit: '0', de: '0', format: '3', line_out: '0',
    remove_js: 'on', no_spaces: 'on', show_obs_wl: '1', show_calc_wl: '1', order_out: '0', show_av: '2', intens_out: 'on',
    allowed_out: '1', forbid_out: '1', A_out: '0', submit: 'Retrieve Data',
  });
  return `${NIST_LINES_URL}?${p}`;
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

/**
 * Parse NIST's tab-separated line list.
 * @returns {{lines: {wave: number, name: string, intensity: number, observed: boolean, forbidden: boolean}[], vacuum: boolean}}
 */
export function parseNist(text, defaultName = '') {
  if (/^\s*</.test(text)) {
    const msg = text.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const why = /Error Message:\s*([^.]*\.)/i.exec(msg)?.[1] ?? /(Unrecognized[^.]*\.|No lines are available[^.]*\.)/i.exec(msg)?.[1];
    throw new OnlineError(`NIST found no lines${why ? `: ${why.trim()}` : '. Check the spectrum names, such as "He I" or "Fe II".'}`);
  }
  const rows = text.split(/\r?\n/).filter((l) => l.trim());
  if (!rows.length) return { lines: [], vacuum: false };
  const head = rows[0].split('\t').map((h) => h.trim());
  const at = (re) => head.findIndex((h) => re.test(h));
  const iObs = at(/^obs_wl/), iRitz = at(/^ritz_wl/), iInt = at(/^intens/), iEl = at(/^element$/), iSp = at(/^sp_num$/), iType = at(/^Type$/i);
  const vacuum = /vac/.test(head[iObs] ?? head[iRitz] ?? '');
  const clean = (s) => (s ?? '').replace(/^"|"$/g, '').trim();
  // One entry per spectrum and wavelength (to 0.01 Å), keeping the highest intensity.
  // A line is forbidden ([O III]) only when no allowed (E1) transition of that
  // spectrum lies at the same wavelength (NIST lists, say, H I's E2 lines too).
  const seen = new Map();
  for (const line of rows.slice(1)) {
    const f = line.split('\t').map(clean);
    const obs = parseFloat(f[iObs]), ritz = parseFloat(f[iRitz]);
    const wave = Number.isFinite(obs) ? obs : ritz;
    if (!Number.isFinite(wave)) continue;
    const intensity = parseFloat((f[iInt] ?? '').replace(/[^\d.eE+-]/g, ' ').trim().split(' ')[0]);
    const sp = iSp >= 0 ? Number(f[iSp]) : 0;
    const name = iEl >= 0 ? `${f[iEl]} ${ROMAN[sp] ?? sp}` : defaultName;
    const forbidden = /M1|E2|M2|M3|E3/.test(iType >= 0 ? f[iType] : '');
    const key = `${name}|${wave.toFixed(2)}`;
    const prev = seen.get(key);
    const inten = Number.isFinite(intensity) ? intensity : NaN;
    if (!prev) { seen.set(key, { wave, base: name, intensity: inten, observed: Number.isFinite(obs), forbidden }); continue; }
    prev.forbidden = prev.forbidden && forbidden;
    if (Number.isFinite(inten) && !(inten <= prev.intensity)) prev.intensity = inten;
    if (!prev.observed && Number.isFinite(obs)) { prev.wave = obs; prev.observed = true; }
  }
  for (const l of seen.values()) { l.name = l.forbidden ? `[${l.base}]` : l.base; delete l.base; }
  return { lines: [...seen.values()].sort((a, b) => a.wave - b.wave), vacuum };
}

export async function nistLines(spectra, low, high, signal) {
  const names = spectra.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  const text = await fetchRemote(nistUrl(names.join('; '), low, high), 'text', signal);
  return parseNist(text, names.length === 1 ? names[0] : '');
}

/**
 * Keep the strongest lines: those at least `minRel` of the strongest of the
 * same spectrum (lines with no intensity are kept only when none has one).
 */
export function strongestLines(lines, minRel = 0.01, max = 400) {
  const top = new Map();
  for (const l of lines) if (Number.isFinite(l.intensity)) top.set(l.name, Math.max(top.get(l.name) ?? 0, l.intensity));
  const kept = lines.filter((l) => (top.has(l.name) ? l.intensity >= minRel * top.get(l.name) : true));
  if (kept.length <= max) return kept;
  return [...kept].sort((a, b) => (b.intensity || 0) - (a.intensity || 0)).slice(0, max).sort((a, b) => a.wave - b.wave);
}

// ------------------------------------------------------------ standard stars

export const ESO_STANDARDS = 'https://ftp.eso.org/pub/stecf/standards';
export const CALSPEC = 'https://archive.stsci.edu/hlsps/reference-atlases/cdbs/calspec';

/**
 * Standard-star collections. ESO's 'f' files list wavelength (Å) and flux,
 * in units of 1e-16 erg/cm²/s/Å except the X-shooter ones (erg/cm²/s/Å).
 */
export const STANDARD_SETS = {
  'eso-hst': { label: 'ESO: HST standards (Bohlin)', dir: `${ESO_STANDARDS}/hststan/`, scale: 1e-16 },
  'eso-wd': { label: 'ESO: white dwarf standards (CALSPEC)', dir: `${ESO_STANDARDS}/wdstan/`, scale: 1e-16 },
  'eso-ctio': { label: 'ESO: CTIO standards (Hamuy et al.)', dir: `${ESO_STANDARDS}/ctiostan/`, scale: 1e-16 },
  'eso-oke': { label: 'ESO: Oke (1990) standards', dir: `${ESO_STANDARDS}/okestan/`, scale: 1e-16 },
  'eso-xshooter': { label: 'ESO: X-shooter standards (Moehler et al. 2014)', dir: `${ESO_STANDARDS}/Xshooter/`, scale: 1 },
  calspec: { label: 'STScI CALSPEC (FITS)', dir: `${CALSPEC}/`, scale: 1, fits: true },
};

/**
 * Parse a web-server directory listing.
 * @returns {Array<{name: string, url: string, isDir: boolean}>}
 */
export function parseDirectoryListing(html, baseUrl) {
  const base = new URL(baseUrl);
  const entries = [];
  const seen = new Set();
  for (const m of html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    const href = m[1];
    if (/^[?#]|^mailto:|^javascript:/i.test(href)) continue;
    let url;
    try { url = new URL(href, base); } catch { continue; }
    if (url.host !== base.host) continue;
    if (!url.pathname.startsWith(base.pathname) || url.pathname === base.pathname) continue;
    const rel = decodeURIComponent(url.pathname.slice(base.pathname.length));
    if (!rel || rel.replace(/\/$/, '').includes('/')) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    entries.push({ name: rel, url: url.href, isDir: rel.endsWith('/') });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * A readable star name from a file name: fgd71.dat → GD71, fbd28d4211.dat →
 * BD+28 4211, fcd_34d241.dat → CD-34 241, hd009051_stis_002.fits → HD009051 (stis 002).
 */
export function starName(file) {
  const fits = /\.fits?$/i.test(file);
  let s = file.replace(/\.(dat|fits?)$/i, '');
  if (!fits && /^f/i.test(s)) s = s.slice(1).replace(/_\d{3}$/, ''); // wdstan files end in a version, _005
  let tail = '';
  if (fits) { const [star, ...rest] = s.split('_'); s = star; tail = rest.join(' '); }
  s = s.toUpperCase();
  const dm = /^(BD|CD|AGK)_?([+-]?)(\d+)D(\d+)$/.exec(s);
  if (dm) s = `${dm[1]}${dm[2] || (dm[1] === 'CD' ? '-' : '+')}${dm[3]} ${dm[4]}`;
  else if (!fits) s = s.replace(/_/g, ' ');
  return `${s}${tail ? ` (${tail})` : ''}`;
}

/** The stars of a collection. */
export function parseStandardList(html, set) {
  return parseDirectoryListing(html, set.dir)
    .filter((e) => !e.isDir && (set.fits ? /\.fits$/i.test(e.name) && !/(_mod_|model)/i.test(e.name) : /^f.*\.dat$/i.test(e.name)))
    .map((e) => ({ ...e, star: starName(e.name) }));
}

export async function listStandards(key, signal) {
  const set = STANDARD_SETS[key];
  return parseStandardList(await fetchRemote(set.dir, 'text', signal), set);
}

/** Parse an ESO 'f' file: columns wavelength (Å) and flux (× scale). */
export function parseStandardTable(text, scale = 1) {
  const wave = [], flux = [];
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/).map(Number);
    if (f.length < 2 || !Number.isFinite(f[0]) || !Number.isFinite(f[1])) continue;
    wave.push(f[0]);
    flux.push(f[1] * scale);
  }
  if (wave.length < 2) throw new OnlineError('The standard-star file has no wavelength and flux columns.');
  return { wave: Float64Array.from(wave), flux: Float64Array.from(flux) };
}
