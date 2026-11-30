/**
 * Mira File List (.axf): a text file naming one or more images by their full
 * path, one per line.
 *
 * Reading is lenient: blank lines and comments (#, ;, //, !) are skipped,
 * quotes around a path are removed, file:// URLs are turned into paths, a
 * title line such as "Mira File List" (no path separator and no file
 * extension) is ignored, and anything after a tab is ignored.
 *
 * A web page can't open files by path, so app.js asks the viewer's server
 * (server.js, /local-file) for them, and asks the user to pick any it can't
 * get; picked files are matched to the list by file name.
 */

export const FILE_LIST_EXTENSION = '.axf';

/** True for a .axf file name. */
export const isFileList = (name) => /\.axf$/i.test(name ?? '');

/** The file name at the end of a Windows or POSIX path. */
export function baseName(p) {
  return String(p).split(/[\\/]/).filter(Boolean).pop() ?? '';
}

/** Absolute path: C:\…, C:/…, \\server\share\…, or /… */
export function isAbsolutePath(p) {
  return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p) || p.startsWith('/');
}

/**
 * @param {string} text
 * @returns {{entries: {path: string, name: string, line: number}[], ignored: number}}
 */
export function parseFileList(text) {
  const entries = [];
  let ignored = 0;
  String(text).replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).forEach((raw, i) => {
    let s = raw.split('\t')[0].trim();
    if (!s) return;
    if (/^(#|;|\/\/|!)/.test(s)) { ignored++; return; }
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim();
    if (/^file:\/\//i.test(s)) {
      try {
        const u = new URL(s);
        s = decodeURIComponent(u.pathname);
        if (/^\/[A-Za-z]:\//.test(s)) s = s.slice(1); // file:///C:/… → C:/…
        if (u.host) s = `\\\\${u.host}${s.replace(/\//g, '\\')}`; // file://server/share/… → UNC
      } catch { /* keep as written */ }
    }
    // A title or note rather than a path: no folder separator and no extension
    if (!/[\\/]/.test(s) && !/\.[A-Za-z0-9]{1,6}$/.test(s)) { ignored++; return; }
    entries.push({ path: s, name: baseName(s), line: i + 1 });
  });
  return { entries, ignored };
}

/**
 * Match picked files to list entries by file name (ignoring case), in list
 * order; each picked file is used once.
 * @param {{name: string}[]} entries
 * @param {File[]} picked
 * @returns {Map<number, File>} entry index → file
 */
export function matchPickedFiles(entries, picked) {
  const pool = [...picked];
  const out = new Map();
  entries.forEach((e, i) => {
    const k = pool.findIndex((f) => f.name.toLowerCase() === e.name.toLowerCase());
    if (k >= 0) out.set(i, pool.splice(k, 1)[0]);
  });
  return out;
}

/** Text of a file list naming these paths. */
export function formatFileList(paths) {
  return `# Mira File List\n${paths.join('\n')}\n`;
}
