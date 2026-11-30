/**
 * Offline answers: what Mira MX Spec fetches from the online services, kept
 * in the browser (IndexedDB), so it can be used again without the internet,
 * at a dark site, on a laptop with no connection, or when a service is down.
 * After Mira MX's offline catalogs (catalog-cache.js), which keep catalog
 * stars by field; here each answer is kept by its address.
 *
 * Two kinds of answer:
 *   - fixed: laboratory line lists (NIST), standard-star tables (ESO,
 *     CALSPEC) and archive spectra files, which don't change, are answered
 *     from the cache first, so they come at once and work offline;
 *   - live: name and redshift lookups, archive searches and JPL Horizons
 *     ephemerides are asked online first, and the kept answer is used only
 *     when the service can't be reached.
 * The answers used longest ago go first when the cache passes its size, and
 * the cache can be saved to a file and read back on another computer.
 * No DOM; the policy and the stores are unit-tested.
 */

/** The options (Settings › Offline answers): keep what is fetched, and answer fixed data from the cache first. */
export const cacheOptions = { keep: true, first: true };
export function setCacheOptions(o) {
  if (!o) return;
  if (typeof o.keep === 'boolean') cacheOptions.keep = o.keep;
  if (typeof o.first === 'boolean') cacheOptions.first = o.first;
}

/** At most this many bytes are kept in all; one answer at most ANSWER_MAX. */
export const CACHE_MAX_BYTES = 300 * 1024 * 1024;
export const ANSWER_MAX = 60 * 1024 * 1024;

/**
 * How an address is kept: 'fixed' (answered from the cache first), 'live' (online first, the cache when the
 * service can't be reached), or null (not kept).
 */
export function cachePolicy(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase(), path = u.pathname, q = u.search;
  const on = (h) => host === h || host.endsWith(`.${h}`);
  // Laboratory lines and standard stars
  if (on('nist.gov')) return 'fixed';
  if (on('eso.org') && /\/(standards|observing\/dfo\/quality\/UVES\/stdstars|sci\/observing\/tools\/standards)/i.test(path)) return 'fixed';
  if (on('stsci.edu') && /calspec/i.test(path + q)) return 'fixed';
  // Archive spectra files (the searches are live)
  if (on('sdss.org') && /\.(fits|fit)(\.gz)?$/i.test(path)) return 'fixed';
  if (on('stsci.edu') && /\/(download|api\/v0\.1\/Download\/file)/i.test(path)) return 'fixed';
  if (on('eso.org') && /dataPortal\/file|\/datalink|\/file\//i.test(path + q)) return 'fixed';
  // Lookups, searches and ephemerides
  if (on('cds.unistra.fr') || on('u-strasbg.fr') || on('vizier.cfa.harvard.edu') || on('ipac.caltech.edu')) return 'live';
  if (on('sdss.org') || on('stsci.edu') || on('eso.org')) return 'live';
  if (on('ssd.jpl.nasa.gov')) return 'live';
  return null;
}

const DB = 'mira-mx-spec-answers', VERSION = 1;

/** The browser's store: an entry {url, as, size, time, used} and its data, apart. */
export function indexedDbStore() {
  const open = () => new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('This browser can’t keep data (no IndexedDB).')); return; }
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'url' });
      if (!db.objectStoreNames.contains('data')) db.createObjectStore('data');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('The browser’s storage could not be opened.'));
  });
  const run = async (stores, mode, fn) => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        let out;
        Promise.resolve(fn(t, (v) => { out = v; })).catch(reject);
        t.oncomplete = () => resolve(out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error ?? new Error('The browser would not keep the answer (out of storage space?).'));
      });
    } finally { db.close(); }
  };
  const req = (r, set) => { r.onsuccess = () => set(r.result); };
  return {
    entries: () => run(['entries'], 'readonly', (t, set) => req(t.objectStore('entries').getAll(), set)).then((v) => v ?? []),
    entry: (url) => run(['entries'], 'readonly', (t, set) => req(t.objectStore('entries').get(url), set)),
    data: (url) => run(['data'], 'readonly', (t, set) => req(t.objectStore('data').get(url), set)),
    put: (entry, data) => run(['entries', 'data'], 'readwrite', (t) => { t.objectStore('entries').put(entry); if (data !== undefined) t.objectStore('data').put(data, entry.url); }),
    touch: (entry) => run(['entries'], 'readwrite', (t) => { t.objectStore('entries').put(entry); }),
    remove: (url) => run(['entries', 'data'], 'readwrite', (t) => { t.objectStore('entries').delete(url); t.objectStore('data').delete(url); }),
    clear: () => run(['entries', 'data'], 'readwrite', (t) => { t.objectStore('entries').clear(); t.objectStore('data').clear(); }),
  };
}

/** A store in memory (for tests, and when the browser keeps nothing). */
export function memoryStore() {
  const entries = new Map(), data = new Map();
  return {
    entries: async () => [...entries.values()].map((e) => ({ ...e })),
    entry: async (url) => (entries.has(url) ? { ...entries.get(url) } : undefined),
    data: async (url) => data.get(url),
    put: async (e, d) => { entries.set(e.url, { ...e }); if (d !== undefined) data.set(e.url, d); },
    touch: async (e) => { if (entries.has(e.url)) entries.set(e.url, { ...e }); },
    remove: async (url) => { entries.delete(url); data.delete(url); },
    clear: async () => { entries.clear(); data.clear(); },
  };
}

let store = null;
/** The store in use (the browser's, unless one is given). */
export function cacheStore() { return store ?? (store = indexedDbStore()); }
export function useCacheStore(s) { store = s; }

const sizeOf = (as, d) => (as === 'arrayBuffer' ? d.byteLength : String(d).length * 2);

/** A kept answer ({data, entry}), or null. Marks it used. */
export async function lookup(url, as, s = cacheStore()) {
  try {
    const e = await s.entry(url);
    if (!e || e.as !== as) return null;
    const data = await s.data(url);
    if (data === undefined) return null;
    s.touch({ ...e, used: Date.now() }).catch(() => {});
    return { data, entry: e };
  } catch { return null; }
}

/** Keep an answer, then let the ones used longest ago go while the cache is over its size. */
export async function keep(url, as, data, s = cacheStore(), { now = Date.now(), max = CACHE_MAX_BYTES } = {}) {
  const size = sizeOf(as, data);
  if (size > ANSWER_MAX) return false;
  try {
    await s.put({ url, as, size, time: now, used: now }, as === 'arrayBuffer' ? data.slice(0) : data);
    await prune(s, max);
    return true;
  } catch { return false; }
}

/** Let the answers used longest ago go until the cache holds at most `max` bytes. */
export async function prune(s = cacheStore(), max = CACHE_MAX_BYTES) {
  const all = (await s.entries()).sort((a, b) => a.used - b.used);
  let total = all.reduce((t, e) => t + e.size, 0);
  for (const e of all) {
    if (total <= max) break;
    await s.remove(e.url);
    total -= e.size;
  }
}

/** How many answers are kept and their size. */
export async function cacheSummary(s = cacheStore()) {
  const all = await s.entries();
  return { count: all.length, bytes: all.reduce((t, e) => t + e.size, 0), oldest: all.length ? Math.min(...all.map((e) => e.time)) : null };
}
export async function clearCache(s = cacheStore()) { await s.clear(); }

/**
 * Fetch through the cache: `online()` gets the answer from the service. A fixed answer comes from the cache when
 * it is kept (and Answer from the cache first is on); a live one is asked online, and the kept answer is used when
 * the service can't be reached (an error marked `offline`). What is fetched is kept (when Keep is on).
 * @param {string} url
 * @param {'text'|'arrayBuffer'} as
 * @param {() => Promise<any>} online
 * @param {(err: any) => boolean} isOffline  whether a failure means the service can't be reached
 * @returns {Promise<{data: any, from: 'cache'|'online', when?: number}>}
 */
export async function cachedFetch(url, as, online, isOffline, s = cacheStore()) {
  const policy = cachePolicy(url);
  if (!policy) return { data: await online(), from: 'online' };
  if (policy === 'fixed' && cacheOptions.first) {
    const hit = await lookup(url, as, s);
    if (hit) return { data: hit.data, from: 'cache', when: hit.entry.time };
  }
  try {
    const data = await online();
    if (cacheOptions.keep) keep(url, as, data, s).catch(() => {});
    return { data, from: 'online' };
  } catch (err) {
    if (err?.name === 'AbortError' || !isOffline(err)) throw err;
    const hit = await lookup(url, as, s);
    if (!hit) throw err;
    return { data: hit.data, from: 'cache', when: hit.entry.time };
  }
}

const b64 = {
  from(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); },
  to(text) { const s = atob(text); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; },
};

/** The whole cache as text, to save to a file. */
export async function exportCache(s = cacheStore()) {
  const out = [];
  for (const e of await s.entries()) {
    const d = await s.data(e.url);
    if (d === undefined) continue;
    out.push({ ...e, data: e.as === 'arrayBuffer' ? b64.from(d) : d });
  }
  return JSON.stringify({ format: 'mira-mx-spec-answers', version: 1, saved: new Date().toISOString(), answers: out });
}

/** Read a file saved by exportCache, adding the answers it holds that aren't kept yet. @returns {Promise<number>} answers added */
export async function importCache(text, s = cacheStore()) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('the file isn’t a Mira MX Spec answers file (not JSON)'); }
  if (j?.format !== 'mira-mx-spec-answers' || !Array.isArray(j.answers)) throw new Error('the file isn’t a Mira MX Spec answers file');
  const have = new Set((await s.entries()).map((e) => e.url));
  let n = 0;
  for (const a of j.answers) {
    if (!a?.url || have.has(a.url) || !cachePolicy(a.url) || (a.as !== 'text' && a.as !== 'arrayBuffer')) continue;
    const data = a.as === 'arrayBuffer' ? b64.to(a.data) : String(a.data);
    await s.put({ url: a.url, as: a.as, size: sizeOf(a.as, data), time: Number(a.time) || Date.now(), used: Date.now() }, data);
    n++;
  }
  await prune(s);
  return n;
}
