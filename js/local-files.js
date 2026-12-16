/**
 * Files on this computer named by their full paths, through the program's own
 * server (server.js): the computer's own Open dialog, reading a file by its
 * path, and saving it back in place. A web page can't open or save files by
 * path itself, so these work only when Mira MX Spec runs from its own server
 * (the Start files or npm start). Ported from Mira MX (js/local-files.js).
 */

const HEADERS = { 'X-Mira-Viewer': '1' };

/** The file name of a path (either separator). */
export const pathName = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';

/** Whether the server can show the computer's own Open dialog (and read files by path). */
export async function fileDialogAvailable() {
  try {
    const r = await fetch('proxy-status', { cache: 'no-store' });
    if (!r.ok) return false;
    const j = await r.json();
    return !!(j.localFiles && j.fileDialog);
  } catch { return false; }
}

/**
 * Show the computer's own file dialog for Open… and give the full paths of
 * the files chosen, or null when it is canceled. Throws when the dialog can't
 * be shown (err.status 501: no dialog on this computer).
 * @param {{title?: string, start?: string}} [o]  the dialog's title, and the folder it starts in
 * @returns {Promise<{paths: string[], skipped: number}|null>}
 */
export async function pickLocalFiles({ title = 'Open', start = '' } = {}) {
  const r = await fetch('local-pick-files', { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify({ title, start }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `The file dialog could not be shown (${r.status}).`), { status: r.status });
  if (j.canceled) return null;
  return { paths: j.paths ?? [], skipped: j.skipped ?? 0 };
}

/** Whether the server reads files by their paths (Mira MX Spec's own server, on this computer). */
export async function localFilesAvailable() {
  try {
    const r = await fetch('proxy-status', { cache: 'no-store' });
    return r.ok && !!(await r.json()).localFiles;
  } catch { return false; }
}

/** A file's bytes by its full path. Throws Error('not found') when it isn't there. */
export async function readLocalFile(p) {
  const r = await fetch(`local-file?path=${encodeURIComponent(p)}`, { headers: HEADERS, cache: 'no-store' });
  if (!r.ok) throw new Error(r.status === 404 ? 'not found' : (await r.text()) || `error ${r.status}`);
  return r.arrayBuffer();
}

/** File sizes learned from the server's Content-Range answers, so reads past the end are not asked for. */
const knownSizes = new Map();

/** Bytes start … end − 1 of a file, by its path (what there is, past its end). */
export async function readLocalRange(p, start, end) {
  const size = knownSizes.get(p);
  if (size != null) { end = Math.min(end, size); }
  if (end <= start) return new ArrayBuffer(0);
  const r = await fetch(`local-file?path=${encodeURIComponent(p)}`, { headers: { ...HEADERS, Range: `bytes=${start}-${end - 1}` }, cache: 'no-store' });
  const total = Number((r.headers.get('Content-Range') ?? '').split('/')[1]);
  if (total >= 0) knownSizes.set(p, total);
  if (r.status === 416) return new ArrayBuffer(0);
  if (!r.ok) throw new Error(r.status === 404 ? 'not found' : (await r.text()) || `error ${r.status}`);
  const buf = await r.arrayBuffer();
  return r.status === 206 ? buf : buf.slice(start, end); // a server that ignores Range sends it all
}

/** Replace a file opened by its path with these bytes (Save in place). Throws with the server's reason. */
export async function saveLocalFile(p, bytes) {
  const r = await fetch(`local-save?path=${encodeURIComponent(p)}`, { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/octet-stream' }, body: bytes });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}

/**
 * Show the computer's own folder dialog (through the program's server) and give the
 * full path of the folder chosen, or null when it is canceled.
 * @param {{title?: string, start?: string}} [o]  the dialog's title, and the folder it starts in (Windows)
 */
export async function pickLocalFolder({ title = 'Choose a folder', start = '' } = {}) {
  const r = await fetch('local-pick-folder', { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify({ title, start }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The folder dialog could not be shown (${r.status}).`);
  return j.path ?? null;
}

/** A folder's subfolders and the files Mira MX Spec opens ({path, dirs, files: [{name, size, mtime}]}), or null when it isn't there. */
export async function listLocalFolder(p) {
  const r = await fetch(`local-folder?path=${encodeURIComponent(p)}`, { headers: HEADERS, cache: 'no-store' });
  if (r.status === 404) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}

/** Whether another program still has a file open for writing ({busy, known}; Windows only), or null when it can't be asked. */
export async function localFileBusy(p) {
  try {
    const r = await fetch(`local-busy?path=${encodeURIComponent(p)}`, { headers: HEADERS, cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

/** A file by its full path, as a Blob (read whole when asked for). */
export async function localFileBlob(p) {
  return new Blob([await readLocalFile(p)]);
}

/**
 * Make a new file by its full path, for a batch or a script: only in a folder whose name begins with Batch or
 * Script, beside files opened by their paths, never replacing one (the server's rules). Throws with its reason.
 */
export async function createLocalFile(p, blob) {
  const r = await fetch(`local-create?path=${encodeURIComponent(p)}`, { method: 'POST', headers: HEADERS, body: blob });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `error ${r.status}`), { status: r.status });
  return j;
}
