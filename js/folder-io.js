/**
 * A folder of frames chosen to read and to write results in (from Mira MX's
 * chooseFolder in cosmic-files.js): with the program running (the usual way),
 * the computer's own folder dialog, and files read and made by their paths
 * through the program's server, which makes new files only in folders named
 * Masters, Calibrated, Cleaned or Combined and never replaces one; otherwise
 * the browser's folder dialog (Chrome and Edge), with the browser's own
 * permission to edit files in the folder.
 *
 * Each file is given as a source for combine-files.js: {name, path?, read(start,
 * end), whole()}; a result is written with create(subfolder, name), which never
 * replaces a file.
 */

import { localFilesAvailable, pickLocalFolder, listLocalFolder, readLocalRange, readLocalFile, createLocalFile } from './local-files.js';

/** FITS files (also compressed) read from a folder. */
export const FITS_FILE = /\.(fits?|fts)(\.(gz|fz|bz2))?$|\.fz$/i;

/** Folders whose files are results, not frames: left out when a folder's files are listed. */
export const RESULT_FOLDERS = /^(masters|calibrated|cleaned|combined)$/i;

/** A source for a file chosen in the browser (a File). */
export const fileSource = (file, name = file.name) => ({ name, read: (a, b) => file.slice(a, b).arrayBuffer(), whole: () => file.arrayBuffer() });

/** A source for a file read by its path through the program. */
export const pathSource = (p, name = p.split(/[\\/]/).pop()) => ({ name, path: p, read: (a, b) => readLocalRange(p, a, b), whole: () => readLocalFile(p) });

/**
 * Choose a folder.
 * @param {{setStatus: (msg: string, bad?: boolean) => void}} ctx
 * @param {{title?: string, id?: string, key?: string, instead?: string, deep?: boolean}} [o]
 *   key: where the last folder is remembered; deep: also list the files of subfolders (not the result folders)
 * @returns {Promise<null|{name: string, native: boolean, list: () => Promise<{name: string, rel: string, source: object}[]>, exists: (sub: string, name: string, rel?: string) => Promise<boolean>, create: (sub: string, name: string, bytes: Uint8Array, rel?: string) => Promise<string>}>}
 */
export async function chooseFolder(ctx, o = {}) {
  const key = o.key ?? 'mira-spec-folder';
  const last = () => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
  if (await localFilesAvailable()) {
    let p;
    try {
      p = await pickLocalFolder({ title: o.title ?? 'Mira MX Spec: choose a folder', start: last() });
    } catch (err) {
      ctx.setStatus(`${err.message ?? err} The folder dialog couldn’t be shown.`, true);
      return null;
    }
    if (!p) { ctx.setStatus('No folder was chosen.'); return null; }
    try { localStorage.setItem(key, p); } catch { /* not kept */ }
    return nativeFolder(p, o);
  }
  if (typeof window.showDirectoryPicker !== 'function' || window.self !== window.top) {
    ctx.setStatus(`This browser can’t let Mira MX Spec save files in a folder (Chrome and Edge can, or start Mira MX Spec from its program). ${o.instead ?? ''}`.trim(), true);
    return null;
  }
  let root;
  try {
    root = await window.showDirectoryPicker({ id: o.id ?? 'mira-spec-folder', mode: 'readwrite' });
  } catch (err) {
    if (err?.name !== 'AbortError') ctx.setStatus(`The browser would not open the folder (${err?.message ?? err}).`, true);
    return null;
  }
  return browserFolder(root, o);
}

/** A folder read and written by its path through the program's server. */
export function nativeFolder(p, o = {}) {
  const root = p.replace(/\\/g, '/').replace(/\/+$/, '');
  const join = (...parts) => parts.filter(Boolean).join('/');
  return {
    name: root.slice(root.lastIndexOf('/') + 1) || root,
    path: root,
    native: true,
    list: async () => {
      const out = [];
      const walk = async (rel, depth) => {
        const listing = await listLocalFolder(join(root, rel));
        if (!listing) { if (!rel) throw new Error(`${root} is not there.`); return; }
        for (const f of listing.files ?? []) if (FITS_FILE.test(f.name) && !f.name.startsWith('.')) out.push({ name: f.name, rel, source: pathSource(join(root, rel, f.name), f.name) });
        if (o.deep && depth < 6) for (const d of listing.dirs ?? []) { const dn = typeof d === 'string' ? d : d.name; if (!RESULT_FOLDERS.test(dn) && !dn.startsWith('.')) await walk(join(rel, dn), depth + 1); }
      };
      await walk('', 0);
      return out.sort((x, y) => (x.rel + '/' + x.name).localeCompare(y.rel + '/' + y.name, undefined, { numeric: true }));
    },
    exists: async (sub, name, rel = '') => {
      // (the folder above is listed first, so a Combined folder not made yet isn't asked for)
      const up = await listLocalFolder(join(root, rel)).catch(() => null);
      const dir = (up?.dirs ?? []).map((d) => (typeof d === 'string' ? d : d.name)).find((d) => d.toLowerCase() === sub.toLowerCase());
      if (!dir) return false;
      const l = await listLocalFolder(join(root, rel, dir)).catch(() => null);
      return !!l?.files?.some((f) => f.name.toLowerCase() === name.toLowerCase());
    },
    create: async (sub, name, bytes, rel = '') => {
      const where = join(root, rel, sub, name);
      await createLocalFile(where, new Blob([bytes]));
      return join(rel, sub, name);
    },
  };
}

/** A folder read and written through the browser's File System Access handles. */
export function browserFolder(root, o = {}) {
  const dirAt = async (rel, create = false) => {
    let d = root;
    for (const part of rel.split('/').filter(Boolean)) d = await d.getDirectoryHandle(part, { create });
    return d;
  };
  return {
    name: root.name,
    native: false,
    list: async () => {
      const out = [];
      const walk = async (dir, rel, depth) => {
        for await (const [name, h] of dir.entries()) {
          if (name.startsWith('.')) continue;
          if (h.kind === 'file' && FITS_FILE.test(name)) out.push({ name, rel, source: fileSource(await h.getFile(), name) });
          else if (h.kind === 'directory' && o.deep && depth < 6 && !RESULT_FOLDERS.test(name)) await walk(h, rel ? `${rel}/${name}` : name, depth + 1);
        }
      };
      await walk(root, '', 0);
      return out.sort((x, y) => (x.rel + '/' + x.name).localeCompare(y.rel + '/' + y.name, undefined, { numeric: true }));
    },
    exists: async (sub, name, rel = '') => {
      try { await (await (await dirAt(rel)).getDirectoryHandle(sub)).getFileHandle(name); return true; } catch { return false; }
    },
    create: async (sub, name, bytes, rel = '') => {
      const dir = await (await dirAt(rel)).getDirectoryHandle(sub, { create: true });
      let exists = false;
      try { await dir.getFileHandle(name); exists = true; } catch { /* new */ }
      if (exists) throw Object.assign(new Error(`${sub}/${name} is already there.`), { status: 409 });
      const ws = await (await dir.getFileHandle(name, { create: true })).createWritable();
      try { await ws.write(bytes); await ws.close(); } catch (err) { try { await ws.abort(); } catch { /* gone */ } throw err; }
      return [rel, sub, name].filter(Boolean).join('/');
    },
  };
}
