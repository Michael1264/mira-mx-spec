/**
 * Zero-dependency web server for local development and the Online data tools.
 *
 *   node server.js          → http://localhost:8652 (or 8654 if 8652 is taken)
 *   node server.js 3000     → http://localhost:3000
 *   node server.js --exit-when-closed
 *                           → stops by itself once the last page is closed
 *
 * The ports are chosen to stay clear of Mira MX (8642, with 8644 as
 * its backup) and of the ports other programs usually take (8080 and 8000).
 *
 * It does these things:
 *   1. Serves the viewer's files. ES modules cannot be loaded from file:// URLs,
 *      so the viewer must be served over HTTP.
 *   2. Relays requests to astronomy archives at /proxy?url=... Browsers refuse
 *      most cross-site requests to these services (they don't send CORS
 *      headers), so the page asks this server to fetch them instead. Only
 *      HTTPS URLs on the hosts in ALLOWED_HOSTS are relayed; add more with the
 *      FITS_VIEWER_PROXY_HOSTS environment variable (comma-separated).
 *   3. Opens files by their full paths at /local-file?path=... (a part of one with a Range header): the files
 *      chosen in the computer's own Open dialog (5) or on the Open menu's
 *      recent list. A web page can't read files by path itself, so the viewer
 *      asks this server for them. Only absolute paths to FITS files are
 *      served, and only to the viewer itself: requests must carry an
 *      X-Mira-Viewer header (which other websites cannot add without
 *      permission this server never gives) and be addressed to localhost.
 *   4. Saves a file it opened by its path (3) in place, at POST
 *      /local-save?path=... (Save, for a changed header): only a FITS file
 *      this server served since it started, only with FITS bytes, written to
 *      a temporary file beside it that then replaces it; with the same guard
 *      as /local-file.
 *   5. Shows the computer's own file dialog for Open… at POST
 *      /local-pick-files and answers with the full paths of the files chosen
 *      ({paths}, or {canceled: true}), so the program knows where each file
 *      is (to open it again from the recent list, and to save it in place):
 *      Windows through PowerShell, macOS through AppleScript, Linux through
 *      zenity or kdialog. Same guard as /local-file.
 *   6. Tests the connections to the online services at POST /net-test
 *      (Settings › Test connections…): for each, the name lookup, a TCP
 *      connection to its IPv4 and IPv6 addresses, and a small request, timed.
 *      Same guard as /local-file.
 *   7. Shares files with other astronomy programs (SAMP): POST /samp-share
 *      keeps a file the page sends (same guard) and GET /samp/<id>/<name>
 *      serves it to the program the page told about it.
 *   8. For New file list…: lists a folder's subfolders and the files the
 *      program opens at /local-folder?path=... (names, sizes and dates only;
 *      with no path, places to start from), and shows the computer's own
 *      folder dialog at POST /local-pick-folder. Same guard as /local-file.
 *   9. Makes new files at POST /local-create?path=...: for batches and
 *      scripts (FITS files, CSV tables and text logs), only in a folder whose
 *      name begins with Batch or Script, inside a folder of files it served
 *      (3) or chosen in the folder dialog (8); for Frame calibration, Combine
 *      frames and cosmic-ray removal (FITS files), only in a folder named
 *      Masters, Calibrated, Cleaned or Combined, inside or above such a
 *      folder. Never replacing a file; same guard.
 *  10. Says whether another program still has a file open for writing at
 *      /local-busy?path=... ({busy, known}; Windows only), for Live
 *      processing. Same guard as /local-file.
 *   (4 to 10 are ported from Mira MX.)
 *
 * The server listens on 127.0.0.1 only, so other computers can't use it.
 *
 * Licenses (license.mjs, from Mira MX): the packaged program (Mira MX Spec.exe
 * and the macOS and Linux programs) runs only with a license for this computer;
 * until one is installed, or after it ends, every page shows license.html, where
 * a license file can be installed. Run from source (npm start) the license is
 * shown but not required, unless MIRA_LICENSE=required is set.
 *
 * Each open Mira MX Spec page keeps a connection to /alive (User's Guide
 * pages use /alive?guide). With --exit-when-closed the server stops itself
 * once no page has been connected for EXIT_GRACE_MS (long enough to reload a
 * page), or if no page connects within EXIT_START_MS of starting. The Start
 * files use this, so closing the browser tab also stops the server.
 */

import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, pipeline } from 'node:stream';
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { currentLicense, installLicense, licenseAllowsUse, licenseFolder, demoStatus, demoAllowsUse } from './license.mjs';

/**
 * The packaged program (a Node single executable application) carries the
 * app's files inside it; sea.getAsset reads them. Run from source, there is
 * no such module (or it says this isn't one).
 */
const sea = process.getBuiltinModule?.('node:sea');
export const SEA = !!sea?.isSea?.();
/**
 * Whether a program path is the program inside a macOS app (…/Mira MX Spec.app/Contents/MacOS/Mira MX Spec).
 * @param {string} execPath
 */
export function inMacApp(execPath) {
  return /\.app\/Contents\/MacOS\/[^/]+$/.test(String(execPath));
}
/**
 * The folder the packaged program's files on disk (the samples) are in: next to the program, or, in a macOS
 * app, the app's Contents/Resources folder.
 */
export function programFolder(execPath, platform = process.platform) {
  const dir = (platform === 'win32' ? path.win32 : path.posix).dirname(execPath);
  return platform === 'darwin' && inMacApp(execPath) ? path.posix.join(dir, '..', 'Resources') : dir;
}
/** Where files on disk are served from: the Mira MX Spec folder, or the packaged program's folder (for samples). */
const root = SEA ? programFolder(process.execPath) : process.env.MIRA_ROOT || path.dirname(fileURLToPath(import.meta.url));
/** A file built into the packaged program, by its path ('js/app.js'), or null. */
function builtInFile(pathname) {
  if (!SEA) return null;
  try { return Buffer.from(sea.getAsset(pathname.replace(/^\/+/, ''))); } catch { return null; }
}

/**
 * A demo build carries its end date instead of needing a license: the build
 * bakes globalThis.MIRA_DEMO = { expires: 'YYYY-MM-DD' } into the program.
 * MIRA_DEMO_EXPIRES set in the environment does the same, for testing from
 * source. A demo build is not tied to a computer.
 */
const DEMO = globalThis.MIRA_DEMO ?? (process.env.MIRA_DEMO_EXPIRES ? { expires: process.env.MIRA_DEMO_EXPIRES } : null);
/** The current access state: the demo clock for a demo build, otherwise the installed license. */
const access = () => (DEMO ? demoStatus(DEMO) : currentLicense());
/** Whether the current access state lets Mira MX Spec run. */
const accessAllowsUse = (s) => (DEMO ? demoAllowsUse(s) : licenseAllowsUse(s));

/** Open /alive connections, one per Mira MX Spec page. */
let pages = 0;
/** Open /alive?guide connections, one per User's Guide page (they keep the server running but are not program pages). */
let guidePages = 0;
/** Called when the number of open pages (program and guide) changes. */
let onPagesChange = () => {};
export const EXIT_GRACE_MS = 15000;
export const EXIT_START_MS = 120000;

/** Keep a page's /alive connection open (server-sent events) and count it. */
function alive(req, res, { guide = false } = {}) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write('retry: 2000\n\n');
  if (guide) guidePages++; else pages++;
  onPagesChange(pages + guidePages);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    if (guide) guidePages--; else pages--;
    onPagesChange(pages + guidePages);
  });
}

/**
 * Stop the process once no page is open: after `grace` ms with no page, or
 * `start` ms after starting if no page ever connects. Returns a function that
 * cancels this.
 */
export function exitWhenClosed({ grace = EXIT_GRACE_MS, start = EXIT_START_MS, exit = () => process.exit(0), log = console.log } = {}) {
  let timer = setTimeout(() => { log('No Mira MX Spec page connected; stopping.'); exit(); }, start);
  onPagesChange = (n) => {
    clearTimeout(timer);
    timer = null;
    if (n === 0) timer = setTimeout(() => { log('Mira MX Spec was closed; stopping.'); exit(); }, grace);
  };
  return () => { clearTimeout(timer); onPagesChange = () => {}; };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.fits': 'application/fits',
  '.fit': 'application/fits',
  '.fts': 'application/fits',
  '.fz': 'application/fits',
  '.gz': 'application/gzip', // served as-is; the app gunzips it itself
};

// Reach the archives over IPv4 first, and try IPv6 and IPv4 side by side ("happy eyeballs"),
// as browsers do: on a network whose IPv6 is broken, an archive with an IPv6 address
// (such as CDS) otherwise fails or hangs for the program while the browser reaches it (from Mira MX).
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* older Node */ }
try { net.setDefaultAutoSelectFamily?.(true); } catch { /* older Node */ }

/** Hosts (and their subdomains) the proxy may contact. */
export const ALLOWED_HOSTS = [
  'cds.unistra.fr', // CDS: Sesame name resolver (SIMBAD)
  'u-strasbg.fr', // CDS legacy domain
  'vizier.cfa.harvard.edu', // CDS mirror at Harvard (Sesame, VizieR), when CDS is unreachable
  'vizier.idia.ac.za', // VizieR mirror (IDIA, South Africa), when CDS is unreachable
  'ipac.caltech.edu', // NED: names and redshifts
  'sdss.org', // SDSS: SkyServer searches and the spectra (SAS)
  'stsci.edu', // MAST (Hubble, JWST, IUE spectra) and CALSPEC standards
  'eso.org', // ESO archive spectra and standard-star tables
  'nist.gov', // NIST Atomic Spectra Database
  'ssd.jpl.nasa.gov', // JPL Horizons: ephemerides of asteroids, comets and planets (Solar system tab)
  ...[process.env.MX_SPEC_PROXY_HOSTS, process.env.FITS_SPEC_PROXY_HOSTS, process.env.FITS_VIEWER_PROXY_HOSTS].join(',').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
];

/** True if the proxy may fetch this URL. */
export function isAllowedUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

const PROXY_TIMEOUT_MS = 180_000; // MAST searches can take a few minutes
const MAX_REDIRECTS = 5;

async function proxy(req, res, target) {
  if (!isAllowedUrl(target)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end(`The proxy does not relay requests to ${target}`);
    return;
  }
  // Stop asking the archive when the page gives up (Stop, a mirror that answered first, or the tab closed),
  // so a service that doesn't answer doesn't hold a connection for minutes (from Mira MX)
  const gaveUp = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gaveUp.abort(); });
  try {
    let url = target;
    let upstream;
    // Follow redirects ourselves so every hop is checked against the allowlist
    for (let hop = 0; ; hop++) {
      upstream = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.any ? AbortSignal.any([AbortSignal.timeout(PROXY_TIMEOUT_MS), gaveUp.signal]) : AbortSignal.timeout(PROXY_TIMEOUT_MS),
        headers: { 'User-Agent': 'Mira-MX-Spec (local dev server)' },
      });
      const location = upstream.headers.get('location');
      if (upstream.status >= 300 && upstream.status < 400 && location) {
        url = new URL(location, url).href;
        if (hop >= MAX_REDIRECTS || !isAllowedUrl(url)) {
          res.writeHead(502, { 'Content-Type': 'text/plain' }).end(`Redirect to ${url} was not followed`);
          return;
        }
        continue;
      }
      break;
    }
    const headers = {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Proxied-Url': url,
    };
    const length = upstream.headers.get('content-length');
    if (length && !upstream.headers.get('content-encoding')) headers['Content-Length'] = length;
    res.writeHead(upstream.status, headers);
    // pipeline, not pipe: when the page stops reading (Stop, a newer search, the tab closed), the archive's
    // stream is aborted and errors, and with pipe that error had no listener and stopped the program (Mira MX)
    if (upstream.body) pipeline(Readable.fromWeb(upstream.body), res, () => {});
    else res.end();
  } catch (err) {
    if (gaveUp.signal.aborted) { res.end(); return; }
    const msg = err.name === 'TimeoutError' ? 'The archive did not respond in time' : `Could not reach the archive: ${err.cause?.code ?? err.message}`;
    if (!res.headersSent) res.writeHead(504, { 'Content-Type': 'text/plain' });
    res.end(msg);
  }
}

// ---------------------------------------------------------------- connection test

/** How long the connection test waits for each step. */
const NET_TEST_CONNECT_MS = 8000, NET_TEST_ANSWER_MS = 25000;

/** Open a TCP connection to address:port and close it: {ms} or {ms, error}. */
function tcpConnectTime(address, port, timeoutMs = NET_TEST_CONNECT_MS, netApi = net) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const sock = netApi.connect({ host: address, port, autoSelectFamily: false });
    const end = (r) => { sock.destroy(); resolve({ ms: Math.round(performance.now() - t0), ...r }); };
    sock.setTimeout(timeoutMs, () => end({ error: `no connection within ${Math.round(timeoutMs / 1000)} s` }));
    sock.once('connect', () => end({}));
    sock.once('error', (err) => end({ error: err.code ?? err.message }));
  });
}

/**
 * Test one online service as the program reaches it (from Mira MX): look up its name (every address, IPv4 and IPv6),
 * open a TCP connection to its first IPv4 and first IPv6 address, then ask it `url` as the proxy does. Each
 * step is timed, so a slow or failing name lookup, a blocked or broken IPv6 route, and a service that is up
 * but slow or closed (a web page instead of data) can be told apart.
 */
export async function testConnection(url, { dnsApi = dns.promises, fetchFn = fetch, netApi = net } = {}) {
  const host = new URL(url).hostname;
  const out = { host };
  let t0 = performance.now();
  let addrs;
  try {
    addrs = await dnsApi.lookup(host, { all: true });
    out.lookup = { ms: Math.round(performance.now() - t0), addresses: addrs.map((a) => a.address) };
  } catch (err) {
    out.lookup = { ms: Math.round(performance.now() - t0), error: err.code ?? err.message };
    return out;
  }
  for (const fam of [4, 6]) {
    const a = addrs.find((x) => x.family === fam);
    if (a) out[`ipv${fam}`] = { address: a.address, ...(await tcpConnectTime(a.address, 443, NET_TEST_CONNECT_MS, netApi)) };
  }
  t0 = performance.now();
  try {
    // Redirects to the hosts the proxy may reach are followed, as the proxy follows them (CDS sends its name
    // resolver's requests to a mirror when it is down)
    const signal = AbortSignal.timeout(NET_TEST_ANSWER_MS);
    let at = url, r;
    const via = [];
    for (let hop = 0; ; hop++) {
      r = await fetchFn(at, { redirect: 'manual', signal, headers: { 'User-Agent': 'Mira-MX-Spec (connection test)' } });
      const loc = r.headers.get('location');
      if (r.status >= 300 && r.status < 400 && loc && hop < MAX_REDIRECTS) {
        const next = new URL(loc, at).href;
        if (isAllowedUrl(next)) { at = next; via.push(new URL(next).hostname); continue; }
      }
      break;
    }
    const text = await r.text();
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1]?.replace(/\s+/g, ' ').trim();
    out.answer = {
      ms: Math.round(performance.now() - t0), status: r.status, type: (r.headers.get('content-type') ?? '').split(';')[0],
      bytes: text.length, data: /<VOTABLE\b|<vosi:availability|<availability|<\?xml/i.test(text.slice(0, 2000)) && !/<html\b/i.test(text.slice(0, 2000)),
      ...(title ? { title: title.slice(0, 120) } : {}), ...(r.headers.get('location') ? { location: r.headers.get('location') } : {}),
      ...(via.length && via.at(-1) !== host ? { via: via.at(-1) } : {}),
    };
  } catch (err) {
    out.answer = { ms: Math.round(performance.now() - t0), error: err.name === 'TimeoutError' ? `no answer within ${NET_TEST_ANSWER_MS / 1000} s` : (err.cause?.code ?? err.message) };
  }
  return out;
}

/**
 * POST /net-test {targets: [{label, url}]}: the connection test of each target (allowed hosts only), at once,
 * with what the program runs on (Node's version, the DNS servers, whether a proxy is set in the environment).
 */
function netTestRequest(req, res) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') {
    sendJSON(res, 403, { error: 'The connection test is only run for the viewer itself.' });
    req.resume();
    return;
  }
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 100000) req.destroy(); });
  req.on('end', async () => {
    let q = {};
    try { q = JSON.parse(body || '{}'); } catch { /* none */ }
    const targets = (Array.isArray(q.targets) ? q.targets : []).filter((t) => t && typeof t.url === 'string' && isAllowedUrl(t.url)).slice(0, 20);
    const t0 = performance.now();
    const results = await Promise.all(targets.map(async (t) => ({ label: String(t.label ?? '').slice(0, 80), url: t.url, ...(await testConnection(t.url)) })));
    let servers = [];
    try { servers = dns.getServers(); } catch { /* none */ }
    sendJSON(res, 200, {
      when: new Date().toISOString(), ms: Math.round(performance.now() - t0),
      node: process.version, platform: `${process.platform} ${os.release()}`,
      dnsServers: servers, proxyEnv: ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'].some((k) => process.env[k]),
      results,
    });
  });
}

/** File names the /local-file endpoint will serve: FITS images, optionally compressed. */
const LOCAL_FITS = /\.(fits?|fts|fz)(\.gz)?$/i;
const LOCAL_MAX_BYTES = 4 * 1024 ** 3;

/** Whether /local-file may serve this path (absolute, FITS file name). */
export function isServableLocalPath(p, pathApi = path) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return false;
  if (!pathApi.isAbsolute(p)) return false;
  return LOCAL_FITS.test(pathApi.basename(p));
}

/** The kinds of file /local-file serves: those Open… opens (OPEN_FILE_KINDS): FITS, TIFF, PNG, XISF, camera raw images, NumPy, text and binary arrays, and Mira File Lists. */
const LOCAL_OPEN = /\.((fits?|fts|fz)(\.(gz|bz2))?|tiff?|png|xisf|dng|cr2|cr3|nef|nrw|arw|raf|orf|rw2|pef|crw|srw|axf|(npy|npz|txt|dat|csv|tsv|tab|asc|ascii|ecsv|xy)(\.gz)?|bin)$/i;

/** Whether /local-file may serve this path (absolute, of a kind Mira MX Spec opens). */
export function isOpenableLocalPath(p, pathApi = path) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return false;
  if (!pathApi.isAbsolute(p)) return false;
  return LOCAL_OPEN.test(pathApi.basename(p));
}

/** True when the request is addressed to this machine (guards against DNS rebinding). */
/** The user's own spectral lines (Edit lines…), kept as CSV in Mira MX Spec's folder of the user's settings (beside the
 * license), so the list comes back at start whatever the browser keeps. */
export const userLinesPath = (folder = licenseFolder()) => path.join(folder, 'spectral-lines.csv');
const USER_LINES_MAX = 1 << 20;

/** GET: the list as CSV (204, no content, when the user has none: the list as shipped); POST: keep the CSV sent (empty: forget it). */
function userLinesRequest(req, res, file = userLinesPath()) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') { sendJSON(res, 403, { error: 'Only for the viewer itself.' }); req.resume(); return; }
  if (req.method === 'GET') {
    fs.promises.readFile(file, 'utf8').then(
      (text) => { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store' }).end(text); },
      () => { res.writeHead(204, { 'Cache-Control': 'no-store' }).end(); }); // (none: the list as shipped)
    return;
  }
  if (req.method !== 'POST') { sendJSON(res, 405, { error: 'GET or POST.' }); req.resume(); return; }
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > USER_LINES_MAX) { sendJSON(res, 413, { error: 'Too large.' }); req.destroy(); return; } chunks.push(c); });
  req.on('end', async () => {
    if (res.headersSent) return;
    const text = Buffer.concat(chunks).toString('utf8');
    try {
      if (!text.trim()) await fs.promises.rm(file, { force: true });
      else {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.saving-${process.pid}`;
        await fs.promises.writeFile(tmp, text, 'utf8');
        await fs.promises.rename(tmp, file);
      }
      sendJSON(res, 200, { ok: true, path: file });
    } catch {
      sendJSON(res, 500, { error: 'The list could not be kept.' });
    }
  });
}

function isLocalHost(req) {
  const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/**
 * Whether another program still has a file open for writing (a camera program saving it): on Windows, an attempt to
 * open it for writing (nothing is written) is refused while a program that doesn't share writing has it open.
 * Elsewhere, and when the file is read-only, it can't be told: { busy: false, known: false }.
 */
export async function fileBusy(file, { platform = process.platform, fsApi = fs.promises } = {}) {
  if (platform !== 'win32') return { busy: false, known: false };
  try {
    const h = await fsApi.open(file, 'r+');
    await h.close();
    return { busy: false, known: true };
  } catch (err) {
    if (err.code === 'EBUSY') return { busy: true, known: true };
    if (err.code === 'EPERM' || err.code === 'EACCES') {
      // A read-only file refuses writing too: then nothing can be told
      try { await fsApi.access(file, fs.constants.W_OK); return { busy: true, known: true }; } catch { return { busy: false, known: false }; }
    }
    if (err.code === 'ENOENT') return { busy: false, known: true, gone: true };
    return { busy: false, known: false };
  }
}

/** GET /local-busy?path=…: { busy, known } for a file Mira MX Spec may open (see fileBusy). */
async function localBusyRequest(req, res, p) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') { res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Only for the viewer itself.'); return; }
  if (!isOpenableLocalPath(p)) { res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Only full paths to files Mira MX Spec opens.'); return; }
  sendJSON(res, 200, await fileBusy(path.normalize(p)));
}

function serveLocalFile(req, res, p) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Local files are only served to the viewer itself.');
    return;
  }
  if (!isOpenableLocalPath(p)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Only absolute paths to FITS files (.fits, .fit, .fts, .fz, optionally .gz or .bz2), TIFF, PNG, XISF and camera raw images, NumPy, text and binary arrays, and Mira File Lists can be opened.');
    return;
  }
  const file = path.normalize(p);
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end(`Not found: ${file}`);
      return;
    }
    if (stat.size > LOCAL_MAX_BYTES) {
      res.writeHead(413, { 'Content-Type': 'text/plain' }).end('The file is too large to open in the browser.');
      return;
    }
    // A part of the file (Range: bytes=a-b), for combining frames a band of rows at a time
    const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range) {
      const a = Number(range[1]), b = Math.min(stat.size - 1, range[2] === '' ? stat.size - 1 : Number(range[2]));
      if (a >= stat.size || b < a) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end(); return; }
      res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${stat.size}`, 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file, { start: a, end: b }).on('error', () => res.destroy()).pipe(res);
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    openedLocalFiles.add(file); // (only files opened whole may be replaced by /local-save)
    servedFolders.add(path.dirname(file)); // (a batch's results may be made beside it: /local-create)
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

/** Files /local-file has served since the server started: the only ones /local-save may replace. */
const openedLocalFiles = new Set();

/** Folders of the files /local-file has served, and folders chosen in the computer's folder dialog: /local-create writes only in them. */
const servedFolders = new Set();

function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
}

/** Whether bytes look like a FITS file (SIMPLE  = ...) or a gzip-compressed one. */
export function looksLikeFits(buf) {
  if (!buf || buf.length < 9) return false;
  if (buf[0] === 0x1f && buf[1] === 0x8b) return true;
  return buf.length >= 2880 && buf.length % 2880 === 0 && Buffer.from(buf.subarray(0, 9)).toString('latin1') === 'SIMPLE  =';
}

/**
 * Replace a file opened by its path with new bytes (Save). Only a file this
 * server served (/local-file), that is still there, can be replaced: it never
 * makes new files or writes anywhere else. The bytes go to a temporary file
 * beside it, which then takes its place, so a failed save leaves the old file
 * as it was.
 */
export async function replaceLocalFile(p, bytes, { opened = openedLocalFiles, fsApi = fs.promises, pathApi = path } = {}) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  if (!isServableLocalPath(p, pathApi)) throw fail(403, 'Only FITS files (.fits, .fit, .fts, .fz, optionally .gz) can be saved.');
  const file = pathApi.normalize(p);
  if (!opened.has(file)) throw fail(403, 'Only files opened by their path can be saved in place; use File as FITS….');
  if (!looksLikeFits(bytes)) throw fail(400, 'That is not a FITS file.');
  let stat;
  try { stat = await fsApi.stat(file); } catch { throw fail(404, 'The file is no longer there; use File as FITS….'); }
  if (!stat.isFile()) throw fail(404, 'The file is no longer there; use File as FITS….');
  const tmp = pathApi.join(pathApi.dirname(file), `.${pathApi.basename(file)}.mira-saving-${process.pid}-${Date.now()}`);
  try {
    await fsApi.writeFile(tmp, bytes, { flag: 'wx' });
    await fsApi.rename(tmp, file);
  } catch (err) {
    await fsApi.unlink(tmp).catch(() => {});
    if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EBUSY') throw fail(403, 'The program isn’t allowed to change the file (it may be read-only, or open in another program).');
    if (err.code === 'ENOSPC') throw fail(507, 'The drive is full.');
    throw fail(500, `The file could not be saved: ${err.message}`);
  }
  return { path: file, bytes: bytes.length };
}

function saveLocalFile(req, res, p) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') {
    sendJSON(res, 403, { error: 'Files are only saved for the viewer itself.' });
    req.resume();
    return;
  }
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > LOCAL_MAX_BYTES) { sendJSON(res, 413, { error: 'The file is too large to save.' }); req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on('end', async () => {
    if (res.headersSent) return;
    try {
      sendJSON(res, 200, await replaceLocalFile(p, Buffer.concat(chunks)));
    } catch (err) {
      sendJSON(res, err.status ?? 500, { error: err.status ? err.message : 'The file could not be saved.' });
    }
  });
}

/** The folders Frame calibration, Combine frames and cosmic-ray removal make FITS files in (lower case), as Mira MX's. */
const CREATE_FOLDERS = new Set(['masters', 'calibrated', 'cleaned', 'combined']);

/** Output folders of batches and scripts (Batch, Batch 2, Script…), which hold spectra, tables and logs. */
const OUTPUT_FOLDER = /^(batch|script)/i;
const OUTPUT_FILE = /\.(fits?|fts|csv|txt)$/i;
const TEXT_FILE = /\.(csv|txt)$/i;

/** Whether bytes look like text (no NUL bytes in the first 64 kB). */
const looksLikeText = (buf) => !!buf && !buf.subarray(0, 65536).includes(0);

/** Whether folder `a` is folder `b` or one of the folders above it. */
function isAncestorOrSelf(a, b, pathApi = path) {
  const rel = pathApi.relative(a, b);
  return rel === '' || (!rel.startsWith('..') && !pathApi.isAbsolute(rel));
}

/**
 * Create a new file (from Mira MX): for a batch or a script, a FITS file, a
 * CSV table or a text file (a log), only in a folder whose name begins with
 * Batch or Script (made if it isn't there), inside a folder of a file this
 * server served or a folder chosen in the computer's folder dialog (or one
 * of their subfolders); for Frame calibration, Combine frames and cosmic-ray
 * removal, a FITS file in a folder named Masters, Calibrated, Cleaned or
 * Combined, inside such a folder or at or above one (a Masters folder
 * above the night's subfolders); never replacing a file that is there.
 */
export async function createLocalFile(p, bytes, { served = servedFolders, fsApi = fs.promises, pathApi = path } = {}) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  if (typeof p !== 'string' || !p || p.includes('\0') || !pathApi.isAbsolute(p)) throw fail(403, 'Files are made only by their full paths.');
  const file = pathApi.normalize(p);
  const folder = pathApi.dirname(file);
  const parent = pathApi.dirname(folder);
  const name = pathApi.basename(file);
  // A Masters, Calibrated, Cleaned or Combined folder (FITS files only) may be at or above the folder of a file served, as in Mira MX
  const made = CREATE_FOLDERS.has(pathApi.basename(folder).toLowerCase());
  if (!made && !OUTPUT_FOLDER.test(pathApi.basename(folder))) throw fail(403, 'New files can only be made in a Masters, Calibrated, Cleaned, Combined, Batch or Script folder.');
  if (made ? !/\.(fits?|fts)$/i.test(name) || name.startsWith('.') : !OUTPUT_FILE.test(name) || name.startsWith('.')) throw fail(403, made ? 'Only FITS files can be made in a Masters, Calibrated, Cleaned or Combined folder.' : 'Only FITS files, CSV tables and text files can be made in a batch or script folder.');
  if (![...served].some((d) => isAncestorOrSelf(d, parent, pathApi) || (made && isAncestorOrSelf(parent, d, pathApi)))) throw fail(403, 'New files can only be made beside files Mira MX Spec has opened by their path, or in a folder chosen in its folder dialog.');
  if (made && TEXT_FILE.test(name)) throw fail(403, 'Only FITS files can be made there.');
  if (TEXT_FILE.test(name) ? !looksLikeText(bytes) : !looksLikeFits(bytes)) throw fail(400, `That is not a ${TEXT_FILE.test(name) ? 'text file' : 'FITS file'}.`);
  try {
    await fsApi.mkdir(folder);
  } catch (err) {
    if (err.code !== 'EEXIST') throw fail(err.code === 'ENOENT' ? 404 : 403, err.code === 'ENOENT' ? 'The folder is no longer there.' : 'Mira MX Spec isn’t allowed to make the folder.');
  }
  try {
    await fsApi.writeFile(file, bytes, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') throw fail(409, `${name} is already there.`);
    if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EBUSY') throw fail(403, 'Mira MX Spec isn’t allowed to write in that folder.');
    if (err.code === 'ENOSPC') throw fail(507, 'The drive is full.');
    throw fail(500, `The file could not be written: ${err.message}`);
  }
  return { path: file, bytes: bytes.length };
}

function createLocalFileRequest(req, res, p) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') {
    sendJSON(res, 403, { error: 'Files are only made for the viewer itself.' });
    req.resume();
    return;
  }
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > LOCAL_MAX_BYTES) { sendJSON(res, 413, { error: 'The file is too large.' }); req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on('end', async () => {
    if (res.headersSent) return;
    try {
      sendJSON(res, 200, await createLocalFile(p, Buffer.concat(chunks)));
    } catch (err) {
      sendJSON(res, err.status ?? 500, { error: err.status ? err.message : 'The file could not be written.' });
    }
  });
}

/**
 * PowerShell is started with no console window, and Windows then also asks
 * the program to keep its first window hidden. This throwaway invisible
 * window takes that, so the dialog shown after it appears as usual.
 */
const WIN_FIRST_WINDOW = "$first = New-Object System.Windows.Forms.Form -Property @{ ShowInTaskbar = $false; Opacity = 0; FormBorderStyle = 'None' }; $first.Show(); $first.Close()";

/** The kinds of file Open… shows in the system's file dialog: [description, extensions]. */
export const OPEN_FILE_KINDS = [
  ['FITS files', ['fits', 'fit', 'fts', 'fz', 'fits.gz', 'fit.gz', 'fts.gz', 'fits.bz2']],
  ['TIFF, PNG and XISF images', ['tif', 'tiff', 'png', 'xisf']],
  ['Camera raw images', ['dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'raf', 'orf', 'rw2', 'pef', 'crw', 'srw']],
  ['NumPy, text and binary arrays', ['npy', 'npz', 'txt', 'dat', 'csv', 'tsv', 'tab', 'asc', 'ascii', 'ecsv', 'xy', 'bin']],
  ['Mira File Lists', ['axf']],
];

/**
 * The command that shows the system's file dialog for Open…: several files
 * may be chosen, starting in MIRA_START when it is a folder, with the title
 * in MIRA_TITLE (environment variables, so nothing in them is read as a
 * command). Prints the full path of each file chosen, one a line; prints
 * nothing when canceled. null when the platform has no dialog to use.
 * @param {string} platform  process.platform
 * @param {(cmd: string) => boolean} [has]  whether a command exists (Linux)
 */
export function fileDialogCommand(platform, has = () => false) {
  const all = OPEN_FILE_KINDS.flatMap(([, ext]) => ext);
  if (platform === 'win32') {
    const pattern = (ext) => ext.map((e) => `*.${e}`).join(';');
    const filter = [...OPEN_FILE_KINDS, ['All files', ['*']]].map(([d, ext]) => `${d}|${ext[0] === '*' ? '*.*' : pattern(ext)}`).join('|');
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      WIN_FIRST_WINDOW,
      "$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }",
      '$owner.Show(); $owner.Activate()',
      '$d = New-Object System.Windows.Forms.OpenFileDialog',
      '$d.Title = $env:MIRA_TITLE; $d.Multiselect = $true; $d.Filter = $env:MIRA_FILTER; $d.CheckFileExists = $true',
      'if ($env:MIRA_START -and (Test-Path -LiteralPath $env:MIRA_START -PathType Container)) { $d.InitialDirectory = $env:MIRA_START }',
      '$ok = $d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK',
      '$owner.Close()',
      'if ($ok) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write(($d.FileNames -join [char]10)) }',
    ].join('; ');
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', script], env: { MIRA_FILTER: filter } };
  }
  if (platform === 'darwin') {
    return { cmd: 'osascript', args: ['-e', 'try', '-e', 'set chosen to choose file with prompt (system attribute "MIRA_TITLE") with multiple selections allowed',
      '-e', 'set out to ""', '-e', 'repeat with f in chosen', '-e', 'set out to out & POSIX path of f & linefeed', '-e', 'end repeat', '-e', 'return out',
      '-e', 'on error number -128', '-e', 'return ""', '-e', 'end try'] };
  }
  const glob = all.map((e) => `*.${e}`).join(' ');
  if (has('zenity')) return { cmd: 'zenity', args: ['--file-selection', '--multiple', '--separator=\n', '--title=Mira MX Spec: open', `--file-filter=Files Mira MX Spec opens | ${glob}`, '--file-filter=All files | *'] };
  if (has('kdialog')) return { cmd: 'kdialog', args: ['--getopenfilename', process.env.HOME || '/', `${glob}|Files Mira MX Spec opens`, '--multiple', '--separate-output', '--title', 'Mira MX Spec: open'] };
  return null;
}

/** Whether a command is on the PATH (for the Linux dialogs). */
function commandExists(cmd) {
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return dirs.some((d) => { try { fs.accessSync(path.join(d, cmd), fs.constants.X_OK); return true; } catch { return false; } });
}

let dialogOpen = false;

/**
 * Run a system dialog command and resolve with what it printed, or null when
 * it was canceled. Only one dialog is shown at a time.
 */
function runDialog(command, { title = '', start = '', what = 'dialog', spawnFn = spawn } = {}) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  if (dialogOpen) return Promise.reject(fail(409, `A ${what} is already open: look for it on the taskbar.`));
  dialogOpen = true;
  return new Promise((resolve, reject) => {
    let out = '';
    let child;
    const done = (fn) => { dialogOpen = false; fn(); };
    try {
      child = spawnFn(command.cmd, command.args, {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(command.env ?? {}), MIRA_TITLE: String(title).slice(0, 200), MIRA_START: String(start ?? '').slice(0, 1000) },
      });
    } catch (err) { done(() => reject(fail(500, `The ${what} could not be shown: ${err.message}`))); return; }
    let errText = '';
    child.stdout.on('data', (b) => { out += b.toString('utf8'); });
    child.stderr?.on('data', (b) => { if (errText.length < 2000) errText += b.toString('utf8'); });
    let failed = false;
    child.on('error', (err) => { failed = true; done(() => reject(fail(500, `The ${what} could not be shown: ${err.message}`))); });
    child.on('close', (code) => {
      if (failed) return;
      const text = out.replace(/^\uFEFF/, '').trim();
      // zenity and kdialog end with 1 when canceled; PowerShell and osascript end with 0
      const canceled = !text && (code === 0 || code === null || (command.cmd !== 'powershell.exe' && command.cmd !== 'osascript' && code === 1));
      if (text || canceled) { done(() => resolve(text || null)); return; }
      const why = errText.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      done(() => reject(fail(500, `The ${what} could not be shown${why ? ` (${why.slice(0, 160)})` : ''}.`)));
    });
  });
}

/**
 * Show the system's file dialog (Open…) and resolve with the full paths of
 * the files chosen, or null when it is canceled. Rejects with 501 when there
 * is no dialog and 409 when one is open.
 */
export async function pickFiles({ title = 'Open', start = '', platform = process.platform, spawnFn = spawn, has = commandExists, pathApi = path } = {}) {
  const command = fileDialogCommand(platform, has);
  if (!command) throw Object.assign(new Error('This computer has no file dialog the program can show (on Linux it needs zenity or kdialog).'), { status: 501 });
  const text = await runDialog(command, { title, start, what: 'file dialog', spawnFn });
  if (!text) return null;
  return text.split(/\r?\n/).map((l) => l.replace(/^\uFEFF/, '').trim()).filter((p) => p && pathApi.isAbsolute(p));
}

/** What shows the file dialog for /local-pick-files (replaced in the tests). */
let filePicker = (o) => pickFiles(o);
export function setFilePicker(fn) { filePicker = fn ?? ((o) => pickFiles(o)); }

/** POST /local-pick-files {title, start}: the system's file dialog; answers {paths: [...]} or {canceled: true}. */
function pickFilesRequest(req, res) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') {
    sendJSON(res, 403, { error: 'The file dialog is only shown for the viewer itself.' });
    req.resume();
    return;
  }
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 4000) req.destroy(); });
  req.on('end', async () => {
    let q = {};
    try { q = JSON.parse(body || '{}'); } catch { /* defaults */ }
    try {
      const paths = await filePicker({ title: typeof q.title === 'string' ? q.title : 'Open', start: typeof q.start === 'string' ? q.start : '' });
      const ok = (paths ?? []).filter((x) => isOpenableLocalPath(x));
      sendJSON(res, 200, ok.length ? { paths: ok, skipped: (paths ?? []).length - ok.length } : paths?.length ? { paths: [], skipped: paths.length } : { canceled: true });
    } catch (err) {
      sendJSON(res, err.status ?? 500, { error: err.message });
    }
  });
}


// ---- Folders, for New file list… (from Mira MX)

const WIN_FOLDER_DIALOG_CS = `
using System;
using System.Runtime.InteropServices;
public static class MiraFolderDialog {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] private class FileOpenDialog {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    void Compare(IShellItem psi, uint hint, out int piOrder);
  }
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
    void SetFileTypeIndex(uint iFileType);
    void GetFileTypeIndex(out uint piFileType);
    void Advise(IntPtr pfde, out uint pdwCookie);
    void Unadvise(uint dwCookie);
    void SetOptions(uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  private static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, out IShellItem ppv);
  public static string Pick(string title, string start, IntPtr owner) {
    IFileDialog d = (IFileDialog)new FileOpenDialog();
    uint options;
    d.GetOptions(out options);
    d.SetOptions(options | 0x20u | 0x40u | 0x800u); // FOS_PICKFOLDERS, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST
    if (!String.IsNullOrEmpty(title)) d.SetTitle(title);
    if (!String.IsNullOrEmpty(start)) {
      try { Guid iid = typeof(IShellItem).GUID; IShellItem folder; SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out folder); d.SetFolder(folder); } catch { }
    }
    int hr = d.Show(owner);
    if (hr != 0) {
      if (hr == unchecked((int)0x800704C7)) return null; // canceled
      Marshal.ThrowExceptionForHR(hr);
    }
    IShellItem item;
    d.GetResult(out item);
    string path;
    item.GetDisplayName(0x80058000u, out path); // SIGDN_FILESYSPATH
    return path;
  }
}
`;

/**
 * PowerShell is started with no console window (windowsHide: Windows gives a console program started by
 * Mira's windowless program a console of its own, which would flash on the screen), and Windows then also
 * asks the program to keep its first window hidden. This throwaway invisible window takes that, so the
 * dialog or message shown after it appears as usual.
 */

/**
 * The command that shows the system's folder dialog on a platform, with the
 * title and the starting folder passed in environment variables (so nothing
 * in them is read as a command). Prints the chosen folder; prints nothing when
 * the dialog is canceled. null when the platform has no dialog Mira can use
 * (Linux without zenity or kdialog).
 * @param {string} platform  process.platform
 * @param {(cmd: string) => boolean} [has]  whether a command exists (Linux)
 */
export function folderDialogCommand(platform, has = () => false) {
  if (platform === 'win32') {
    // The modern folder dialog (the one File Explorer's Open dialog is built on: address bar, search, recent
    // folders), through the Windows shell's IFileOpenDialog with FOS_PICKFOLDERS, compiled by PowerShell from
    // WIN_FOLDER_DIALOG_CS; if that can't be done (a locked-down PowerShell), the older Browse For Folder dialog.
    // A topmost, invisible owner window brings the dialog in front of the browser.
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      WIN_FIRST_WINDOW,
      "$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }",
      '$owner.Show(); $owner.Activate()',
      '$picked = $null; $modern = $false',
      'try { Add-Type -TypeDefinition $env:MIRA_DIALOG_CS -Language CSharp -ErrorAction Stop; $picked = [MiraFolderDialog]::Pick($env:MIRA_TITLE, $env:MIRA_START, $owner.Handle); $modern = $true } catch { $modern = $false }',
      'if (-not $modern) { $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = $env:MIRA_TITLE; $d.ShowNewFolderButton = $false; if ($env:MIRA_START -and (Test-Path -LiteralPath $env:MIRA_START -PathType Container)) { $d.SelectedPath = $env:MIRA_START }; if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $picked = $d.SelectedPath } }',
      '$owner.Close()',
      'if ($picked) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write($picked) }',
    ].join('; ');
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', script], env: { MIRA_DIALOG_CS: WIN_FOLDER_DIALOG_CS } };
  }
  if (platform === 'darwin') {
    return { cmd: 'osascript', args: ['-e', 'try', '-e', 'POSIX path of (choose folder with prompt (system attribute "MIRA_TITLE"))', '-e', 'on error number -128', '-e', 'return ""', '-e', 'end try'] };
  }
  if (has('zenity')) return { cmd: 'zenity', args: ['--file-selection', '--directory', '--title=Mira MX Spec: choose a folder'] };
  if (has('kdialog')) return { cmd: 'kdialog', args: ['--getexistingdirectory', process.env.HOME || '/', '--title', 'Mira MX Spec: choose a folder'] };
  return null;
}

/** The path a folder dialog printed, without a byte-order mark or a trailing separator (except a drive's or the root's). */
export function cleanPickedPath(text) {
  let p = String(text ?? '').replace(/^\uFEFF/, '').trim();
  while (p.length > 1 && /[\\/]$/.test(p) && !/^[A-Za-z]:[\\/]$/.test(p)) p = p.slice(0, -1);
  return p;
}

/**
 * Show the system's folder dialog and resolve with the folder chosen, or null
 * when it is canceled. Rejects with status 501 when there is no dialog to
 * show and 409 when one is already open.
 */
export async function pickFolder({ title = 'Choose a folder', start = '', platform = process.platform, spawnFn = spawn, has = commandExists } = {}) {
  const command = folderDialogCommand(platform, has);
  if (!command) throw Object.assign(new Error('This computer has no folder dialog the program can show (on Linux it needs zenity or kdialog).'), { status: 501 });
  const text = await runDialog(command, { title, start, what: 'folder dialog', spawnFn });
  return text ? cleanPickedPath(text) : null;
}

/** What shows the folder dialog for /local-pick-folder (replaced in the tests). */
let folderPicker = (o) => pickFolder(o);
export function setFolderPicker(fn) { folderPicker = fn ?? ((o) => pickFolder(o)); }

/** POST /local-pick-folder {title, start}: the system's folder dialog; answers {path} or {canceled: true}. */
function pickFolderRequest(req, res) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') {
    sendJSON(res, 403, { error: 'The folder dialog is only shown for the viewer itself.' });
    req.resume();
    return;
  }
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 4000) req.destroy(); });
  req.on('end', async () => {
    let q = {};
    try { q = JSON.parse(body || '{}'); } catch { /* defaults */ }
    try {
      const p = await folderPicker({ title: typeof q.title === 'string' ? q.title : 'Choose a folder', start: typeof q.start === 'string' ? q.start : '' });
      if (p) servedFolders.add(path.normalize(p)); // (a batch or script may make its Batch or Script folder in it)
      sendJSON(res, 200, p ? { path: p } : { canceled: true });
    } catch (err) {
      sendJSON(res, err.status ?? 500, { error: err.message });
    }
  });
}

/** The files a file list can name: those Open… opens, except file lists themselves, and text and binary arrays (a folder of frames often holds notes and logs as .txt or .dat; NumPy and ECSV files are listed). */
const LIST_FILES = /\.((fits?|fts|fz)(\.(gz|bz2))?|tiff?|png|xisf|dng|cr2|cr3|nef|nrw|arw|raf|orf|rw2|pef|crw|srw|npy|npz|ecsv)$/i;

/**
 * The subfolders and the files Mira MX Spec opens (not file lists) of a folder, for making a Mira File List
 * (read only; names, sizes and dates, never file contents). With no path:
 * places to start from (the home folder, the samples folder, and on Windows
 * each drive that exists).
 * @returns {Promise<{path: string|null, parent: string|null, sep: string, places: {name, path}[], dirs: string[], files: {name, size, mtime}[], more: boolean}>}
 */
export async function localFolder(p, { pathApi = path, fsApi = fs.promises, home = os.homedir(), platform = process.platform } = {}) {
  const places = [];
  if (home) places.push({ name: 'Home', path: home });
  const samples = pathApi.join(root, 'samples');
  try { if ((await fsApi.stat(samples)).isDirectory()) places.push({ name: 'Samples', path: samples }); } catch { /* none */ }
  if (platform === 'win32') {
    for (const d of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      try { await fsApi.access(`${d}:\\`); places.push({ name: `${d}:`, path: `${d}:\\` }); } catch { /* no such drive */ }
    }
  } else places.push({ name: '/', path: '/' });
  if (!p) return { path: null, parent: null, sep: pathApi.sep, places, dirs: [], files: [], more: false };
  if (typeof p !== 'string' || p.includes('\0') || !pathApi.isAbsolute(p)) {
    const e = new Error('Give the full path of a folder.'); e.status = 400; throw e;
  }
  const dir = pathApi.resolve(p);
  const items = await fsApi.readdir(dir, { withFileTypes: true });
  const dirs = [], files = [];
  const LIMIT = 5000;
  for (const it of items) {
    if (it.name.startsWith('.')) continue;
    let isDir = it.isDirectory(), isFile = it.isFile();
    if (it.isSymbolicLink()) {
      try { const st = await fsApi.stat(pathApi.join(dir, it.name)); isDir = st.isDirectory(); isFile = st.isFile(); } catch { continue; }
    }
    if (isDir) dirs.push(it.name);
    else if (isFile && LIST_FILES.test(it.name)) files.push(it.name);
  }
  const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  dirs.sort(byName); files.sort(byName);
  const shown = files.slice(0, LIMIT);
  const withInfo = await Promise.all(shown.map(async (name) => {
    try { const st = await fsApi.stat(pathApi.join(dir, name)); return { name, size: st.size, mtime: st.mtimeMs }; } catch { return { name, size: null, mtime: null }; }
  }));
  const up = pathApi.dirname(dir);
  return { path: dir, parent: up !== dir ? up : null, sep: pathApi.sep, places, dirs: dirs.slice(0, LIMIT), files: withInfo, more: files.length > LIMIT || dirs.length > LIMIT };
}

async function serveLocalFolder(req, res, p) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') {
    sendJSON(res, 403, { error: 'Folders are only listed for the viewer itself.' });
    return;
  }
  try {
    sendJSON(res, 200, await localFolder(p));
  } catch (err) {
    const status = err.status ?? (err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 404 : err.code === 'EACCES' || err.code === 'EPERM' ? 403 : 500);
    const message = err.status ? err.message : err.code === 'ENOENT' ? 'There is no such folder.' : err.code === 'ENOTDIR' ? 'That is a file, not a folder.' : err.code === 'EACCES' || err.code === 'EPERM' ? 'Mira MX Spec isn’t allowed to read that folder.' : 'The folder could not be read.';
    sendJSON(res, status, { error: message });
  }
}

function serveFile(req, res, pathname) {
  if (pathname.endsWith('/')) pathname += 'index.html';
  const inside = builtInFile(pathname);
  if (inside) {
    res.writeHead(200, { 'Content-Type': MIME[path.extname(pathname).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': inside.length, 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : inside);
    return;
  }
  const file = path.normalize(path.join(root, pathname));
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end(`Not found: ${pathname}`);
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store', // always serve the latest edits during development
    });
    pipeline(fs.createReadStream(file), res, () => {});
  });
}

/** Must a license (or, for a demo build, a current demo date) be present for Mira MX Spec to run? (Always for the packaged program.) */
export const LICENSE_REQUIRED = SEA || process.env.MIRA_LICENSE === 'required' || !!DEMO;
/** Files served without a license: the license page and what it shows. */
const UNLICENSED_FILES = new Set(['/license.html', '/img/logo.png']);
/** The User's Guide (guide/) can be read without a license too: it is the same as the guide on the website. */
const unlicensedFile = (pathname) => UNLICENSED_FILES.has(pathname) || pathname.startsWith('/guide/');

/** GET /license: the license's state. POST /license: install a license file (its text as the body). */
function licenseRequest(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') { sendJSON(res, 200, { ...access(), required: LICENSE_REQUIRED }); return; }
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') { sendJSON(res, 403, { error: 'Licenses can only be installed from Mira MX Spec itself.' }); return; }
  let body = '', size = 0;
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > 64 * 1024) { sendJSON(res, 413, { error: 'That file is too large to be a license.' }); req.destroy(); return; }
    body += chunk;
  });
  req.on('end', () => {
    if (res.headersSent) return;
    let s;
    try { s = installLicense(body); } catch (err) { sendJSON(res, 500, { error: `The license could not be saved: ${err.message}` }); return; }
    sendJSON(res, 200, { ...s, installed: licenseAllowsUse(s) || s.state === 'not-yet', required: LICENSE_REQUIRED });
  });
}

const NEEDS_LICENSE = 'Mira MX Spec needs a license on this computer.';

// ------------------------------------------------------------ files shared with other programs (SAMP)

/**
 * Files Mira MX Spec sends to other programs by SAMP (spectrum.load.ssa-generic,
 * table.load.fits and the like name a URL the receiver reads): kept in memory
 * here and served at /samp/<id>/<name> to programs on this computer, the
 * newest SAMP_SHARE_MAX of them (and at most SAMP_SHARE_BYTES in all). From
 * Mira MX; only the program's own pages may share (the X-Mira-Viewer header).
 */
export const SAMP_SHARE_MAX = 24;
export const SAMP_SHARE_BYTES = 512 * 1024 ** 2;
const sampShared = new Map();
let sampCount = 0;

function sampShare(req, res, name) {
  if (!isLocalHost(req) || req.headers['x-mira-viewer'] !== '1') { sendJSON(res, 403, { error: 'Only Mira MX Spec’s own pages can share files.' }); req.resume(); return; }
  const chunks = [];
  let size = 0;
  req.on('data', (c) => { size += c.length; if (size > SAMP_SHARE_BYTES) { sendJSON(res, 413, { error: 'The file is too large to share.' }); req.destroy(); return; } chunks.push(c); });
  req.on('end', () => {
    if (res.headersSent) return;
    const safe = String(name).replace(/[^\w.+-]+/g, '_').slice(0, 120) || 'file';
    const id = `${Date.now().toString(36)}${(++sampCount).toString(36)}`;
    const type = /\.(vot|xml)$/i.test(safe) ? 'application/x-votable+xml' : 'application/fits';
    sampShared.set(id, { body: Buffer.concat(chunks), name: safe, type });
    // The newest only, within the byte limit
    let total = [...sampShared.values()].reduce((t, f) => t + f.body.length, 0);
    for (const [k, f] of sampShared) {
      if (sampShared.size <= SAMP_SHARE_MAX && total <= SAMP_SHARE_BYTES) break;
      if (k === id) continue;
      total -= f.body.length; sampShared.delete(k);
    }
    sendJSON(res, 200, { path: `/samp/${id}/${encodeURIComponent(safe)}` });
  });
}

function serveSampShared(req, res, pathname) {
  const m = /^\/samp\/([a-z0-9]+)\//.exec(pathname);
  const f = m && sampShared.get(m[1]);
  if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }).end('Not shared (Mira MX Spec keeps only the files it sent most recently).'); return; }
  res.writeHead(200, { 'Content-Type': f.type, 'Content-Length': f.body.length, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : f.body);
}

export function createServer() {
  return http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    if (url.pathname === '/license') { licenseRequest(req, res); return; }
    if (url.pathname === '/user-lines') { userLinesRequest(req, res); return; }
    const unlicensed = LICENSE_REQUIRED && !accessAllowsUse(access());
    if (req.method === 'POST' && (url.pathname === '/local-save' || url.pathname === '/local-create' || url.pathname === '/local-pick-files' || url.pathname === '/local-pick-folder' || url.pathname === '/samp-share') && unlicensed) { sendJSON(res, 403, { error: NEEDS_LICENSE }); req.resume(); return; }
    if (req.method === 'POST' && url.pathname === '/samp-share') { sampShare(req, res, url.searchParams.get('name') ?? 'spectrum.fits'); return; }
    if (url.pathname.startsWith('/samp/') && (req.method === 'GET' || req.method === 'HEAD')) { serveSampShared(req, res, url.pathname); return; }
    if (req.method === 'POST' && url.pathname === '/local-save') { saveLocalFile(req, res, url.searchParams.get('path') ?? ''); return; }
    if (req.method === 'POST' && url.pathname === '/local-create') { createLocalFileRequest(req, res, url.searchParams.get('path') ?? ''); return; }
    if (req.method === 'POST' && url.pathname === '/local-pick-files') { pickFilesRequest(req, res); return; }
    if (req.method === 'POST' && url.pathname === '/local-pick-folder') { pickFolderRequest(req, res); return; }
    if (req.method === 'POST' && url.pathname === '/net-test') { netTestRequest(req, res); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      req.resume();
      return;
    }
    // Without a license for this computer (or a current demo date), every page is the license page
    if (unlicensed && url.pathname !== '/alive' && url.pathname !== '/proxy-status' && !unlicensedFile(url.pathname)) {
      if (url.pathname === '/' || url.pathname.endsWith('.html')) { serveFile(req, res, '/license.html'); return; }
      res.writeHead(403, { 'Content-Type': 'text/plain' }).end(NEEDS_LICENSE);
      return;
    }
    if (url.pathname === '/proxy-status') {
      // pages: how many program pages are open (the Start files use it to
      // tell whether to open another one).
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ proxy: true, hosts: ALLOWED_HOSTS, localFiles: true, fileDialog: !!fileDialogCommand(process.platform, commandExists), folderDialog: !!folderDialogCommand(process.platform, commandExists), pages }));
      return;
    }
    if (url.pathname === '/alive') {
      alive(req, res, { guide: url.searchParams.has('guide') });
      return;
    }
    if (url.pathname === '/local-busy') {
      localBusyRequest(req, res, url.searchParams.get('path') ?? '');
      return;
    }
    if (url.pathname === '/local-folder') {
      serveLocalFolder(req, res, url.searchParams.get('path') ?? '');
      return;
    }
    if (url.pathname === '/local-file') {
      serveLocalFile(req, res, url.searchParams.get('path') ?? '');
      return;
    }
    if (url.pathname === '/proxy') {
      proxy(req, res, url.searchParams.get('url') ?? '');
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    serveFile(req, res, pathname);
  });
}

/** The usual port, and the one tried when it is taken. */
export const DEFAULT_PORT = 8652;
export const BACKUP_PORT = 8654;

/** Listen on 127.0.0.1; resolves with the server, rejects (e.g. EADDRINUSE) if it can't. */
export function listen(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/**
 * Start on the port given (no fallback), or on DEFAULT_PORT, then BACKUP_PORT
 * if that is taken. Resolves with {server, port}.
 */
export async function start(requested, { candidates = [DEFAULT_PORT, BACKUP_PORT] } = {}) {
  const ports = requested ? [requested] : candidates;
  for (const [k, port] of ports.entries()) {
    try {
      return { server: await listen(port), port };
    } catch (err) {
      if (err.code !== 'EADDRINUSE' || k === ports.length - 1) throw err;
      console.log(`Port ${port} is in use; trying ${ports[k + 1]}.`);
    }
  }
}

/**
 * What is on a port: 'mira' (Mira MX Spec, with how many pages are open), 'other' (some
 * other program answers), or 'free' (nothing listening).
 */
export async function probePort(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/proxy-status`, { signal: AbortSignal.timeout(2000) });
    const info = await r.json().catch(() => null);
    return info?.proxy ? { state: 'mira', pages: info.pages ?? 0 } : { state: 'other' };
  } catch (err) {
    return err?.cause?.code === 'ECONNREFUSED' || err?.code === 'ECONNREFUSED' ? { state: 'free' } : { state: 'other' };
  }
}

/** The packaged program inside a macOS app (Mira MX Spec.app), which runs with no Terminal window. */
const MAC_APP = SEA && process.platform === 'darwin' && inMacApp(process.execPath);
/**
 * Whether the packaged program runs without a window of its own, so what it would print goes to a log file
 * and anything the customer must read is shown in a message box: on Windows (built as a Windows GUI
 * program), in a macOS app, and on Linux when started from its applications-menu launcher (--desktop) or
 * otherwise without a terminal.
 */
export function windowlessProgram({ sea = SEA, platform = process.platform, macApp = MAC_APP, argv = process.argv, tty = !!process.stdout.isTTY } = {}) {
  if (!sea) return false;
  if (platform === 'win32') return true;
  if (platform === 'darwin') return macApp;
  return argv.includes('--desktop') || !tty;
}
const GUI_PROGRAM = windowlessProgram();

/**
 * The command that shows a message box: PowerShell's on Windows, AppleScript's alert on a Mac, and zenity's
 * or kdialog's on Linux (or a desktop notification with notify-send); null when there's none. On Windows and
 * the Mac the text goes in the MIRA_MESSAGE environment variable, so nothing in it is read as a command (on
 * Linux it is one argument, never seen by a shell).
 * @param {string} text
 * @param {'Information'|'Warning'|'Error'} icon
 */
export function messageBoxCommand(text, icon = 'Information', platform = process.platform, has = commandExists) {
  const env = { MIRA_MESSAGE: String(text) };
  if (platform === 'win32') {
    return { cmd: 'powershell.exe', env, args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      `Add-Type -AssemblyName System.Windows.Forms; ${WIN_FIRST_WINDOW}; [void][System.Windows.Forms.MessageBox]::Show($env:MIRA_MESSAGE, 'Mira MX Spec', 'OK', '${icon}')`] };
  }
  if (platform === 'darwin') {
    const as = { Information: 'informational', Warning: 'warning', Error: 'critical' }[icon] ?? 'informational';
    return { cmd: 'osascript', env, args: ['-e', 'activate', '-e', `display alert "Mira MX Spec" message (system attribute "MIRA_MESSAGE") as ${as} buttons {"OK"} default button "OK"`] };
  }
  if (has('zenity')) {
    // zenity reads its text as Pango markup
    const markup = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return { cmd: 'zenity', env, args: [{ Information: '--info', Warning: '--warning', Error: '--error' }[icon] ?? '--info', '--title=Mira MX Spec', '--width=420', `--text=${markup}`] };
  }
  if (has('kdialog')) return { cmd: 'kdialog', env, args: ['--title', 'Mira MX Spec', { Information: '--msgbox', Warning: '--sorry', Error: '--error' }[icon] ?? '--msgbox', String(text)] };
  if (has('notify-send')) return { cmd: 'notify-send', env, args: ['Mira MX Spec', String(text)] };
  return null;
}

/** Show a message in a message box (see messageBoxCommand); resolves when it is closed. */
export function messageBox(text, { spawnFn = spawn, icon = 'Information', platform = process.platform, has = commandExists } = {}) {
  return new Promise((resolve) => {
    const command = messageBoxCommand(text, icon, platform, has);
    if (!command) { resolve(); return; }
    try {
      const child = spawnFn(command.cmd, command.args, { windowsHide: true, stdio: 'ignore', env: { ...process.env, ...command.env } });
      child.on('error', () => resolve());
      child.on('exit', () => resolve());
    } catch { resolve(); }
  });
}

/** Open a web address in the default browser. */
export function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd.exe', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const fallback = () => {
    console.log(`Open ${url} in your browser.`);
    if (GUI_PROGRAM) messageBox(`Mira MX Spec is running. Open ${url} in your web browser.`);
  };
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', fallback);
    child.unref();
  } catch { fallback(); }
}

/** Start the server (on `port`, else 8652 then 8654); resolves once it is listening. */
export async function startServer({ port = 0, autoExit = false } = {}) {
  const r = await start(port);
  console.log(`Mira MX Spec running at http://127.0.0.1:${r.port}/`);
  console.log('Online data requests are relayed for: ' + ALLOWED_HOSTS.join(', '));
  if (autoExit) {
    exitWhenClosed();
    console.log(`It stops by itself ${EXIT_GRACE_MS / 1000} s after the last Mira MX Spec page is closed (or press Ctrl+C).`);
  } else console.log('Press Ctrl+C to stop.');
  return r;
}

/** Keep the window open so a message can be read, then exit. */
function waitThenExit(code, { ms = 0 } = {}) {
  if (ms) { setTimeout(() => process.exit(code), ms); return; }
  if (!process.stdin.isTTY) { process.exit(code); return; }
  console.log('\nPress Enter to close this window.');
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
}

/** Tell the customer why Mira MX Spec stopped (in a message box when the program has no window), then exit. */
async function stopWith(message, code = 1) {
  console.log(message);
  if (GUI_PROGRAM) { await messageBox(message, { icon: code ? 'Warning' : 'Information' }); process.exit(code); }
  waitThenExit(code);
}

/** Without a window, send what the program prints to mira-spec.log in the settings folder (the license's folder). */
function logToFile() {
  try {
    fs.mkdirSync(licenseFolder(), { recursive: true });
    const out = fs.createWriteStream(path.join(licenseFolder(), 'mira-spec.log'));
    const write = (...a) => out.write(`${new Date().toISOString()}  ${a.map(String).join(' ')}\n`);
    console.log = console.error = console.warn = write;
  } catch { /* no log, then */ }
  process.on('uncaughtException', async (err) => {
    console.log(`Stopped by an error: ${err?.stack ?? err}`);
    await messageBox(`Mira MX Spec stopped because of an error: ${err?.message ?? err}`, { icon: 'Error' });
    process.exit(1);
  });
}

/**
 * The packaged program: like the start files, open Mira MX Spec in the browser,
 * starting the server unless it is already running. The port is 8652, or
 * the one given with --port (or the PORT environment variable). It stops by
 * itself once the last Mira MX Spec page is closed (or if none opens within 2
 * minutes), so on Windows it needs no window.
 */
export async function runProgram(argv = process.argv.slice(2)) {
  if (MAC_APP && !process.env.MIRA_APP_CHILD && await startAppChild(argv)) return;
  if (GUI_PROGRAM) logToFile();
  if (SEA && process.platform === 'linux') {
    if (argv.includes('--remove-launcher')) { console.log(removeLinuxLauncher()); process.exit(0); }
    const added = installLinuxLauncher();
    if (added) { console.log(added); if (GUI_PROGRAM) messageBox(added); }
  }
  const i = argv.indexOf('--port');
  const port = Number((i >= 0 ? argv[i + 1] : undefined) ?? process.env.PORT ?? DEFAULT_PORT);
  const url = `http://127.0.0.1:${port}/`;
  if (!(port > 0 && port < 65536)) { await stopWith(`"${argv[i + 1]}" is not a port number. Use a number such as --port 8656.`); return; }
  const there = await probePort(port);
  if (there.state === 'mira') {
    // Already running: open it (again) in the browser
    console.log(there.pages > 0 ? 'Mira MX Spec is already open; opening another tab.' : 'Mira MX Spec is already running; opening it.');
    openBrowser(url); waitThenExit(0, { ms: 1500 }); return;
  }
  if (there.state === 'other') {
    await stopWith(`Another program is already using port ${port}, so Mira MX Spec can't start.\n\nClose that program, or start Mira MX Spec on another port, for example with --port 8656 (see "About the localhost port" in the User's Guide).`);
    return;
  }
  try {
    await startServer({ port, autoExit: true });
  } catch (err) {
    await stopWith(err.code === 'EADDRINUSE' ? `Port ${port} is in use, so Mira MX Spec can't start. Start it on another port, for example with --port 8656.` : `Mira MX Spec could not start: ${err.message}`);
    return;
  }
  openBrowser(url);
}

/**
 * In a macOS app, the program starts a copy of itself to run Mira MX Spec and ends at once. macOS opens an app only
 * once: opening it again while it runs only brings it forward, and the app has no window to bring
 * forward, so opening it again would do nothing. With the app ended at once, opening it again starts it
 * again, and it opens Mira MX Spec in the browser, as on Windows and Linux. Resolves true once the copy is
 * running, false if it couldn't be started (then this process runs Mira MX Spec itself).
 */
function startAppChild(argv) {
  return new Promise((resolve) => {
    try {
      const child = spawn(process.execPath, argv, { detached: true, stdio: 'ignore', env: { ...process.env, MIRA_APP_CHILD: '1' } });
      child.once('error', () => resolve(false));
      child.once('spawn', () => { child.unref(); resolve(true); setTimeout(() => process.exit(0), 50); });
    } catch { resolve(false); }
  });
}

/** The Linux applications-menu entry's name and file names (the demo's are its own, so both can be installed). */
const LAUNCHER = DEMO ? { id: 'mira-mx-spec-demo', name: 'Mira MX Spec Demo' } : { id: 'mira-mx-spec', name: 'Mira MX Spec' };

/**
 * A program path as the Exec line of a .desktop file wants it: in double quotes, with ", `, $ and \
 * escaped by a backslash, then (as in every value) each backslash doubled, and % written %%.
 */
export function desktopExecQuote(file) {
  if (/[\n\r]/.test(file)) throw new Error('The program path has a line break');
  return `"${file.replace(/[\\"`$]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;
}

/** The text of the .desktop file that puts Mira MX Spec in the Linux applications menu. */
export function linuxDesktopEntry({ exec, id = LAUNCHER.id, name = LAUNCHER.name }) {
  return ['[Desktop Entry]', 'Type=Application', 'Version=1.0', `Name=${name}`, 'GenericName=FITS spectrum viewer',
    'Comment=View, extract, calibrate and measure astronomical spectra from FITS files', `Exec=${desktopExecQuote(exec)} --desktop`, `Icon=${id}`,
    'Terminal=false', 'Categories=Science;Astronomy;Graphics;Viewer;', 'StartupNotify=false', ''].join('\n');
}

/** Where the Linux applications-menu entry and its icon go (the XDG data folder, normally ~/.local/share). */
function linuxLauncherFiles(id = LAUNCHER.id) {
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return { desktop: path.join(data, 'applications', `${id}.desktop`), icon: path.join(data, 'icons', 'hicolor', '256x256', 'apps', `${id}.png`) };
}

/**
 * On Linux, put Mira MX Spec in the applications menu (a .desktop file and its icon in the user's own data folder),
 * so it can be started from there with no terminal. Run at each start, it keeps the entry pointing at the
 * program wherever it has been moved. Returns a sentence to tell the customer the first time, else ''.
 */
export function installLinuxLauncher({ exec = process.execPath, files = linuxLauncherFiles(), icon = builtInFile('program/mira.png') } = {}) {
  try {
    const text = linuxDesktopEntry({ exec });
    const had = fs.existsSync(files.desktop);
    if (had && fs.readFileSync(files.desktop, 'utf8') === text) return '';
    fs.mkdirSync(path.dirname(files.desktop), { recursive: true });
    fs.writeFileSync(files.desktop, text);
    if (icon) { fs.mkdirSync(path.dirname(files.icon), { recursive: true }); fs.writeFileSync(files.icon, icon); }
    return had ? '' : `${LAUNCHER.name} is now in your applications menu, so you can start it from there. (To take it out, run the program with --remove-launcher.)`;
  } catch (err) {
    console.log(`Mira MX Spec could not add itself to the applications menu: ${err.message}`);
    return '';
  }
}

/** Take Mira MX Spec out of the Linux applications menu (--remove-launcher). */
export function removeLinuxLauncher({ files = linuxLauncherFiles() } = {}) {
  const had = fs.existsSync(files.desktop);
  fs.rmSync(files.desktop, { force: true });
  fs.rmSync(files.icon, { force: true });
  return had ? `${LAUNCHER.name} was taken out of your applications menu.` : `${LAUNCHER.name} was not in your applications menu.`;
}

// Start only when run directly (the tests import this file); the packaged program calls runProgram
if (!SEA && !globalThis.MIRA_PROGRAM && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const autoExit = args.includes('--exit-when-closed');
  const requested = Number(args.find((a) => !a.startsWith('--')) || process.env.PORT || 0);
  start(requested).then(({ port }) => {
    console.log(`Mira MX Spec running at http://127.0.0.1:${port}/`);
    console.log('Online data requests are relayed for: ' + ALLOWED_HOSTS.join(', '));
    if (autoExit) {
      exitWhenClosed();
      console.log(`It stops by itself ${EXIT_GRACE_MS / 1000} s after the last Mira MX Spec page is closed (or press Ctrl+C).`);
    } else {
      console.log('Press Ctrl+C to stop.');
    }
  }).catch((err) => {
    console.error(err.code === 'EADDRINUSE'
      ? `Port ${requested || BACKUP_PORT} is in use too. Start Mira MX Spec on another port, for example: node server.js 8656`
      : `Mira MX Spec could not start: ${err.message}`);
    process.exit(1);
  });
}
