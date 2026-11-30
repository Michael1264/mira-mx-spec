/**
 * New file list: a window for making a Mira File List (.axf) by browsing
 * folders and picking files. Ported from Mira MX. A web page can't learn where a picked file
 * lives, so the folders are listed by the program's own server (server.js,
 * /local-folder, read only), which gives full paths. The list is saved
 * with the browser's Save As dialog where it has one (Chrome, Edge), or to
 * its downloads, under the name given.
 */

import { pickLocalFolder } from './local-files.js';
import { formatFileList } from './filelist.js';

const FOLDER_KEY = 'mira-list-folder';

/** "12.3 MB" */
export function sizeText(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** A file name for the list: letters, digits, spaces, - _ . kept; ends in .axf. */
export function listFileName(name, fallback = 'spectra') {
  let s = String(name ?? '').trim().replace(/\.axf$/i, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/^[.\s]+|[.\s]+$/g, '');
  if (!s) s = fallback;
  return `${s}.axf`;
}

/** Add paths to a list, keeping its order and leaving out ones already in it (ignoring case on Windows paths). */
export function addPaths(list, paths) {
  const key = (p) => (/^[A-Za-z]:[\\/]|^\\\\/.test(p) ? p.toLowerCase() : p);
  const seen = new Set(list.map(key));
  const out = list.slice();
  let added = 0;
  for (const p of paths) { const k = key(p); if (!seen.has(k)) { seen.add(k); out.push(p); added++; } }
  return { list: out, added, skipped: paths.length - added };
}

/**
 * @param {Object} ctx
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 * @param {(name: string, blob: Blob) => Promise<{ok: boolean|null, message: string}>} ctx.offerFile  Save As dialog or downloads
 * @param {(files: File[]) => Promise<void>} ctx.openFiles
 * @param {() => Promise<boolean>} ctx.localFilesAvailable
 */
export function initListMaker(ctx) {
  const $ = (id) => document.getElementById(id);
  const dlg = $('listMakerDialog');
  const el = {
    places: $('lmPlaces'), browse: $('lmBrowse'), up: $('lmUp'), path: $('lmPath'), folder: $('lmFolder'), note: $('lmFolderNote'),
    selectAll: $('lmSelectAll'), add: $('lmAdd'), entries: $('lmEntries'), clear: $('lmClear'),
    name: $('lmName'), open: $('lmOpen'), save: $('lmSave'), summary: $('lmSummary'), message: $('lmMessage'),
  };
  const state = { folder: null, list: [], sep: '/' };

  const say = (text, kind = '') => { el.message.textContent = text; el.message.className = `lm-message ${kind}`; };
  const join = (dir, name) => (dir.endsWith(state.sep) ? dir + name : dir + state.sep + name);
  let anchor = -1; // the image clicked last, for Shift+click
  const remember = (p) => { try { localStorage.setItem(FOLDER_KEY, p); } catch { /* not kept */ } };
  const recalled = () => { try { return localStorage.getItem(FOLDER_KEY) || ''; } catch { return ''; } };

  async function fetchFolder(p) {
    const r = await fetch(`local-folder?path=${encodeURIComponent(p ?? '')}`, { headers: { 'X-Mira-Viewer': '1' }, cache: 'no-store' });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `The folder could not be read (${r.status}).`);
    return body;
  }

  function renderPlaces(places) {
    el.places.replaceChildren(new Option('Places…', ''), ...places.map((pl) => new Option(`${pl.name}  ${pl.name === pl.path ? '' : pl.path}`.trim(), pl.path)));
    el.places.value = '';
  }

  function renderFolder(f) {
    el.folder.replaceChildren();
    anchor = -1;
    el.path.value = f.path ?? '';
    // A long path shows its end (the folder's own name)
    requestAnimationFrame(() => { el.path.scrollLeft = el.path.scrollWidth; });
    el.up.disabled = !f.parent;
    for (const d of f.dirs) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'lm-row-item lm-dir';
      row.innerHTML = '<span class="lm-icon" aria-hidden="true">▸</span><span class="lm-name"></span>';
      row.querySelector('.lm-name').textContent = d;
      row.title = `Open the folder ${d}`;
      row.addEventListener('click', () => go(join(f.path, d)));
      el.folder.append(row);
    }
    for (const fi of f.files) {
      const row = document.createElement('label');
      row.className = 'lm-row-item lm-file';
      row.innerHTML = '<input type="checkbox"><span class="lm-name"></span><span class="lm-size"></span>';
      row.querySelector('input').value = join(f.path, fi.name);
      row.querySelector('.lm-name').textContent = fi.name;
      row.querySelector('.lm-size').textContent = sizeText(fi.size);
      row.title = `${fi.name}${fi.mtime ? ` · ${new Date(fi.mtime).toLocaleString()}` : ''} (double-click to add it to the list)`;
      row.addEventListener('dblclick', (e) => { e.preventDefault(); addToList([join(f.path, fi.name)]); });
      el.folder.append(row);
    }
    const n = f.files.length;
    el.note.textContent = f.path ? `${n} file${n === 1 ? '' : 's'}${f.dirs.length ? `, ${f.dirs.length} folder${f.dirs.length === 1 ? '' : 's'}` : ''}${f.more ? ' (the first 5,000)' : ''}` : '';
    if (f.path && !n && !f.dirs.length) {
      const p = document.createElement('p'); p.className = 'lm-empty'; p.textContent = 'No files Mira MX Spec opens, and no folders, here.'; el.folder.append(p);
    }
    if (!f.path) {
      const p = document.createElement('p'); p.className = 'lm-empty'; p.textContent = 'Choose a place to start from, or type a folder’s full path above.'; el.folder.append(p);
    }
    el.selectAll.disabled = el.add.disabled = !n;
  }

  async function go(p) {
    try {
      const f = await fetchFolder(p);
      state.folder = f; state.sep = f.sep || state.sep;
      renderPlaces(f.places ?? []);
      renderFolder(f);
      if (f.path) remember(f.path);
      say('');
      return true;
    } catch (err) {
      say(err.message, 'error');
      return false;
    }
  }

  function renderList() {
    el.entries.replaceChildren();
    state.list.forEach((p, i) => {
      const li = document.createElement('li');
      const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
      li.innerHTML = '<span class="lm-path"><span class="lm-filepart"></span><span class="lm-dirpart"></span></span><span class="lm-btns"><button type="button" class="btn icon tiny" data-act="up" aria-label="Move up">↑</button><button type="button" class="btn icon tiny" data-act="down" aria-label="Move down">↓</button><button type="button" class="btn icon tiny" data-act="remove" aria-label="Remove">✕</button></span>';
      li.querySelector('.lm-dirpart').textContent = p.slice(0, Math.max(1, cut));
      li.querySelector('.lm-filepart').textContent = p.slice(cut + 1);
      li.title = p;
      li.querySelector('[data-act="up"]').disabled = i === 0;
      li.querySelector('[data-act="down"]').disabled = i === state.list.length - 1;
      li.addEventListener('click', (e) => {
        const act = e.target.closest('button')?.dataset.act;
        if (!act) return;
        if (act === 'remove') state.list.splice(i, 1);
        else {
          const j = act === 'up' ? i - 1 : i + 1;
          [state.list[i], state.list[j]] = [state.list[j], state.list[i]];
        }
        renderList();
      });
      el.entries.append(li);
    });
    const n = state.list.length;
    el.summary.textContent = n ? `${n} file${n === 1 ? '' : 's'} in the list` : '';
    el.open.disabled = el.save.disabled = el.clear.disabled = !n;
    if (!n) { const li = document.createElement('li'); li.className = 'lm-empty'; li.textContent = 'Tick files on the left and click Add to list, or double-click a file.'; el.entries.append(li); }
  }

  function addToList(paths) {
    const r = addPaths(state.list, paths);
    state.list = r.list;
    renderList();
    say(`${r.added} file${r.added === 1 ? '' : 's'} added${r.skipped ? `; ${r.skipped} already in the list` : ''}.`);
    if (!el.name.value.trim() && state.folder?.path) {
      const parts = state.folder.path.split(/[\\/]/).filter(Boolean);
      el.name.value = parts[parts.length - 1] || 'spectra';
    }
  }

  // Shift+click ticks (or clears) every image from the last one clicked to this one, as in File Explorer
  el.folder.addEventListener('click', (e) => {
    const row = e.target.closest('.lm-file');
    if (!row) return;
    const boxes = [...el.folder.querySelectorAll('.lm-file input')];
    const i = boxes.indexOf(row.querySelector('input'));
    if (e.shiftKey && anchor >= 0 && anchor < boxes.length && anchor !== i) {
      e.preventDefault(); // the browser doesn't toggle the box itself
      const on = boxes[anchor].checked, from = Math.min(anchor, i), to = Math.max(anchor, i);
      // After the click: a canceled click on a checkbox puts it back as it was once the handlers have run
      setTimeout(() => { for (let k = from; k <= to; k++) boxes[k].checked = on; });
      return;
    }
    anchor = i;
  });
  el.places.addEventListener('change', () => { if (el.places.value) go(el.places.value); });
  el.browse.addEventListener('click', async () => {
    el.browse.disabled = true;
    say('Choose a folder in the folder dialog (if it isn’t in front, look for it on the taskbar).');
    try {
      const p = await pickLocalFolder({ title: 'Mira MX Spec: choose a folder', start: state.folder?.path || recalled() });
      if (p) await go(p); else say('');
    } catch (err) {
      say(err.message, 'error');
    }
    el.browse.disabled = false;
  });
  el.up.addEventListener('click', () => { if (state.folder?.parent) go(state.folder.parent); });
  el.path.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(el.path.value.trim()); } });
  el.selectAll.addEventListener('click', () => {
    const boxes = [...el.folder.querySelectorAll('input[type=checkbox]')];
    const all = boxes.every((b) => b.checked);
    for (const b of boxes) b.checked = !all;
  });
  el.add.addEventListener('click', () => {
    const picked = [...el.folder.querySelectorAll('input[type=checkbox]:checked')].map((b) => b.value);
    if (!picked.length) { say('Tick the files to add first.', 'error'); return; }
    addToList(picked);
    for (const b of el.folder.querySelectorAll('input[type=checkbox]')) b.checked = false;
  });
  el.clear.addEventListener('click', () => { state.list = []; renderList(); say(''); });
  el.name.addEventListener('change', () => { el.name.value = listFileName(el.name.value).replace(/\.axf$/i, ''); });

  const listFile = () => new File([formatFileList(state.list)], listFileName(el.name.value), { type: 'text/plain' });
  el.save.addEventListener('click', async () => {
    if (!state.list.length) return;
    const f = listFile();
    const r = await ctx.offerFile(f.name, f);
    if (r.ok === null) { say('Not saved.'); return; }
    say(r.message, r.ok ? 'ok' : 'error');
    ctx.setStatus(`${r.message} It lists ${state.list.length} file${state.list.length === 1 ? '' : 's'}; open it with Open….`);
  });
  el.open.addEventListener('click', async () => {
    if (!state.list.length) return;
    dlg.close();
    await ctx.openFiles([listFile()]);
  });

  return {
    async open() {
      if (!(await ctx.localFilesAvailable())) {
        ctx.setStatus('Making a file list needs Mira MX Spec running from its own server (Start Mira MX Spec), which reads your folders; it isn’t available here.', true);
        return;
      }
      renderList();
      say('');
      if (!dlg.open) dlg.showModal();
      const last = recalled();
      if (!(last && await go(last))) await go('');
    },
  };
}
