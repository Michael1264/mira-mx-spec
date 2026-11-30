/**
 * The recent files of the Open menu: what was opened with Open… (through the
 * computer's own file dialog, shown by the program's server, which gives each
 * file's full path), newest first. One Open is one entry: a file, or a set of
 * files opened together (the first opened, the others added as overlays; reopened
 * together). (Mira MX also lists Mira File Lists, .axf; the code keeps that kind.) Kept in the browser apart
 * from the settings, so Defaults and the startup settings leave the list alone.
 * No DOM dependencies. Ported from Mira MX.
 */

export const RECENT_STORE = 'mira-mx-spec-recent-files';
/** How many entries the menu keeps by default, and at most; 0 turns the list off. */
export const RECENT_DEFAULT = 10;
export const RECENT_CHOICES = [0, 5, 8, 10, 15, 20];

/** The file name of a path (either separator). */
export function pathName(p) { return String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? ''; }
/** The folder of a path (either separator), without a trailing separator; '' when none. */
export function pathFolder(p) {
  const s = String(p ?? '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (i < 0) return '';
  const dir = s.slice(0, i);
  return /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir || '/';
}

/** Whether a path is a Windows one (a drive letter or backslashes): those compare without regard to case. */
const windowsPath = (p) => /^[A-Za-z]:[\\/]|^\\\\/.test(p);
const same = (p) => (windowsPath(p) ? p.replace(/\//g, '\\').toLowerCase() : p);

/** The entry for an Open of these paths: {kind, paths, when}; kind 'list' for one .axf, 'file' for one file, 'set' for several. */
export function entryFor(paths, when = Date.now()) {
  const list = [...new Set((paths ?? []).filter((p) => typeof p === 'string' && p))];
  const kind = list.length > 1 ? 'set' : /\.axf$/i.test(list[0] ?? '') ? 'list' : 'file';
  return { kind, paths: list, when };
}

/** A key that is the same for two entries of the same files (in any order for a set). */
export function recentKey(e) {
  const ps = (e?.paths ?? []).map(same);
  return `${e?.kind}\n${(e?.kind === 'set' ? [...ps].sort() : ps).join('\n')}`;
}

/** The list with `entry` first (an older entry of the same files taken out), at most `max` long. */
export function addRecent(list, entry, max = RECENT_DEFAULT) {
  if (!entry?.paths?.length || !(max > 0)) return (list ?? []).slice(0, Math.max(0, max));
  const key = recentKey(entry);
  const { missing: _m, ...fresh } = entry;
  return [fresh, ...(list ?? []).filter((e) => recentKey(e) !== key)].slice(0, max);
}

/** The list without the entry whose key is `key`. */
export const removeRecent = (list, key) => (list ?? []).filter((e) => recentKey(e) !== key);

/** The list with the entry `key` marked as not found (or found again). */
export const markRecent = (list, key, missing) => (list ?? []).map((e) => (recentKey(e) === key ? { ...e, missing: !!missing || undefined } : e));

/** Read the stored list (text from localStorage): {entries, folder}; bad entries are dropped. */
export function parseRecent(text) {
  let j = null;
  try { j = JSON.parse(text ?? 'null'); } catch { j = null; }
  const entries = Array.isArray(j?.entries) ? j.entries.filter((e) => e && ['file', 'set', 'list'].includes(e.kind) && Array.isArray(e.paths) && e.paths.length && e.paths.every((p) => typeof p === 'string' && p))
    .map((e) => ({ kind: e.kind, paths: e.paths.slice(0, 500), when: Number(e.when) || 0, ...(e.missing ? { missing: true } : {}) })) : [];
  return { entries, folder: typeof j?.folder === 'string' ? j.folder : '' };
}

/** The text to store. */
export const recentText = ({ entries = [], folder = '' } = {}) => JSON.stringify({ entries, folder });

/** A short form of a folder for the menu: its last few parts, with … for the rest. */
export function shortFolder(dir, maxLen = 48) {
  if (!dir || dir.length <= maxLen) return dir;
  const sep = dir.includes('\\') ? '\\' : '/';
  const parts = dir.split(/[\\/]/);
  const head = parts[0]; // a drive (C:), or '' for a path from the root (/…)
  let tail = parts[parts.length - 1];
  for (let i = parts.length - 2; i > 0; i--) {
    const next = `${parts[i]}${sep}${tail}`;
    if (head.length + next.length + 4 > maxLen) break;
    tail = next;
  }
  return `${head}${sep}…${sep}${tail}`;
}

/**
 * What the menu shows for an entry: {title, folder, tip}: the file's name (a set: how many files, and the
 * first and last names), its folder (shortened), and the full paths for the tooltip.
 */
export function describeRecent(e) {
  const names = e.paths.map(pathName);
  const dirs = [...new Set(e.paths.map(pathFolder))];
  const title = e.kind === 'set' ? `${names.length} files: ${names[0]} … ${names[names.length - 1]}` : names[0];
  const folder = dirs.length === 1 ? shortFolder(dirs[0]) : `${dirs.length} folders`;
  const shown = e.paths.slice(0, 12).join('\n') + (e.paths.length > 12 ? `\n… and ${e.paths.length - 12} more` : '');
  const kind = e.kind === 'list' ? 'Mira File List' : e.kind === 'set' ? 'opened together' : '';
  return { title, folder, tip: `${kind ? `${kind}\n` : ''}${shown}${e.missing ? '\n(not found when last opened)' : ''}` };
}
