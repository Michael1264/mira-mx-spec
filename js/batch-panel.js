/**
 * The Batch window (BATCH PROCESSING section, Process tab; from Mira MX): build a pipeline
 * of steps, choose the files (a folder, or the spectra shown), and run it,
 * writing the results into a folder whose name begins with Batch. The steps
 * themselves are in batch.js; this file is the window and the files.
 *
 * Folders are reached through Mira MX Spec's own program when it runs from it
 * (by path, with the computer's folder dialog), else through the browser's
 * folder dialog (Chrome and Edge). chooseWorkFolder is shared with the Script
 * window.
 */

import {
  BATCH_STEPS, BATCH_GROUPS, BATCH_EXTENSION, DEFAULT_OUTPUT_FOLDER, newStep, defaultPipeline, visibleParams, describeStep,
  pipelineProblems, formatPipeline, parsePipeline, nameMatches, readItem, runPipeline, batchLogText, pipelineToScript, pipelineFiles,
} from './batch.js';
import { FOLDER_IMAGE_NAME as IMAGE_NAME } from './io.js'; // folders: PNG previews left out
import { localFilesAvailable, localFileBlob, listLocalFolder, createLocalFile, pickLocalFolder, localFileBusy } from './local-files.js';
import { createWatcher, fileReady } from './file-watch.js';

/** Live processing: how long a new file must stay unchanged before it is taken, and how often the folder is looked at. */
const WATCH_SETTLE_MS = 3000, WATCH_POLL_MS = 2000;

const $ = (id) => document.getElementById(id);
const STORE = 'mira-spec-batch-pipeline';

/** Whether an output folder's name is allowed: it must begin with Batch or Script, one level, no odd characters. */
export function outputFolderError(name, kind = 'Batch') {
  const n = String(name ?? '').trim();
  if (!n) return `Type the name of the folder for the results (it begins with ${kind}).`;
  if (/[\\/:*?"<>|]/.test(n) || n.startsWith('.')) return 'The folder’s name can’t have \\ / : * ? " < > | in it or begin with a dot.';
  if (!new RegExp(`^${kind}`, 'i').test(n)) return `The folder’s name must begin with “${kind}” (${kind}, ${kind} Hα, ${kind}-2…), so Mira MX Spec never writes anywhere else.`;
  return '';
}

/**
 * Choose a folder and make its reading and writing. list() gives the files Mira MX Spec opens, each read only
 * when its blob() is asked for.
 * @returns {Promise<null|{name: string, path: string|null, list: () => Promise<{name: string, blob: () => Promise<Blob>}[]>, file: (name: string) => Promise<Blob|null>, write: (sub: string, name: string, bytes: Uint8Array) => Promise<string>}>}
 */
export async function chooseWorkFolder({ key = 'mira-spec-batch-folder', id = 'mira-spec-batch', title = 'Mira MX Spec: choose the folder of files', setStatus = () => {} } = {}) {
  const last = () => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
  if (await localFilesAvailable()) {
    let p;
    try { p = await pickLocalFolder({ title, start: last() }); } catch (err) { setStatus(`${err.message ?? err} The folder dialog couldn’t be shown.`, true); return null; }
    if (!p) return null;
    try { localStorage.setItem(key, p); } catch { /* not kept */ }
    const root = p.replace(/\\/g, '/').replace(/\/+$/, '');
    const abs = (name) => `${root}/${name}`;
    return {
      name: root.slice(root.lastIndexOf('/') + 1) || root,
      path: root,
      list: async () => {
        const listing = await listLocalFolder(root);
        if (!listing) throw new Error(`${root} is not there`);
        const out = [];
        for (const f of listing.files ?? []) if (IMAGE_NAME.test(f.name) && !f.name.startsWith('.')) out.push({ name: f.name, blob: () => localFileBlob(abs(f.name)) });
        return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      },
      file: async (name) => { try { return await localFileBlob(abs(name)); } catch { return null; } },
      // For Live processing: the files with their sizes and times, without reading them; and whether one is still open elsewhere
      entries: async () => {
        const listing = await listLocalFolder(root);
        if (!listing) throw new Error(`${root} is not there`);
        return (listing.files ?? []).filter((f) => IMAGE_NAME.test(f.name) && !f.name.startsWith('.')).map((f) => ({ name: f.name, size: f.size, mtime: f.mtime }));
      },
      busy: (name) => localFileBusy(abs(name)),
      write: async (sub, name, bytes) => {
        try { await createLocalFile(abs(`${sub}/${name}`), new Blob([bytes])); } catch (err) {
          if (/already there/.test(err.message)) throw new Error(`${sub}/${name} is already there (Mira MX Spec never replaces a file: choose another folder for the results)`);
          throw err;
        }
        return `${sub}/${name}`;
      },
    };
  }
  if (typeof window.showDirectoryPicker !== 'function' || window.self !== window.top) {
    setStatus('This browser can’t let Mira MX Spec read and write the files of a folder (Chrome and Edge can, or start Mira MX Spec from its program). Use the spectra shown instead.', true);
    return null;
  }
  let dir;
  try { dir = await window.showDirectoryPicker({ id, mode: 'readwrite' }); } catch (err) {
    if (err?.name !== 'AbortError') setStatus(`The browser would not open the folder (${err?.message ?? err}).`, true);
    return null;
  }
  return {
    name: dir.name,
    path: null,
    list: async () => {
      const out = [];
      for await (const [name, h] of dir.entries()) if (h.kind === 'file' && IMAGE_NAME.test(name) && !name.startsWith('.')) out.push({ name, blob: () => h.getFile() });
      return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    },
    file: async (name) => { try { return await (await dir.getFileHandle(name)).getFile(); } catch { return null; } },
    entries: async () => {
      const out = [];
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== 'file' || !IMAGE_NAME.test(name) || name.startsWith('.')) continue;
        try { const f = await h.getFile(); out.push({ name, size: f.size, mtime: f.lastModified }); } catch { out.push({ name, size: null, mtime: null }); }
      }
      return out;
    },
    busy: null, // (the browser can't tell)
    write: async (sub, name, bytes) => {
      const d = await dir.getDirectoryHandle(sub, { create: true });
      let exists = false;
      try { await d.getFileHandle(name); exists = true; } catch { /* new */ }
      if (exists) throw new Error(`${sub}/${name} is already there (Mira MX Spec never replaces a file: choose another folder for the results)`);
      const w = await (await d.getFileHandle(name, { create: true })).createWritable();
      await w.write(bytes);
      await w.close();
      return `${sub}/${name}`;
    },
  };
}

/**
 * @param {Object} ctx
 * @param {() => {name: string, read: () => Promise<object>}[]} ctx.openSpectra  the spectra shown, as sources
 * @param {(bytes: Uint8Array, name: string, item: object) => Promise<void>} ctx.open  show a spectrum in Mira MX Spec
 * @param {(name: string, blob: Blob) => Promise<{ok: boolean|null, message: string}>} ctx.offerFile
 * @param {(text: string, name: string) => void} ctx.openScript  show a script in the Script window
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initBatchPanel(ctx) {
  const el = {
    dlg: $('batchDialog'), sub: $('btSub'), name: $('btName'), folderBtn: $('btFolder'), folderName: $('btFolderName'), folderRow: $('btFolderRow'),
    pattern: $('btPattern'), key: $('btKey'), value: $('btValue'), steps: $('btSteps'), addOp: $('btAddOp'), add: $('btAdd'),
    out: $('btOut'), addName: $('btAddName'), outBtn: $('btOutFolder'), outName: $('btOutName'), settings: $('btSettings'),
    log: $('btLog'), status: $('btStatus'), progress: $('btProgress'), run: $('btRun'), open: $('btOpenFile'), openInput: $('btOpenInput'),
    watch: $('btWatch'), watchRow: $('btWatchRow'),
    save: $('btSave'), view: $('btView'), script: $('btScript'), openCount: $('btOpenCount'), clear: $('btClear'),
  };
  const inputs = [...document.querySelectorAll('input[name="btInput"]')];
  let pipeline = load();
  let cleared = null, clearing = false; // the batch before Clear (as text), for Undo clear
  let selected = 0;
  let folder = null, outFolder = null;
  let viewing = false; // the right-hand pane shows the batch file instead of a step's settings
  // Where the batch came from: a file opened or saved (with its text then, to tell whether it has changed since), or a new batch
  const ORIGIN = 'mira-spec-batch-origin';
  const shape = (p) => JSON.stringify({ name: p.name, steps: p.steps, input: p.input, output: p.output });
  let origin = (() => { try { return JSON.parse(localStorage.getItem(ORIGIN) ?? 'null'); } catch { return null; } })();
  function setOrigin(file, how) {
    origin = file ? { file, how, text: shape(pipeline) } : null;
    try { if (origin) localStorage.setItem(ORIGIN, JSON.stringify(origin)); else localStorage.removeItem(ORIGIN); } catch { /* not kept */ }
  }
  function originText() {
    if (!origin) return 'not saved yet';
    const same = origin.text === shape(pipeline);
    return `${origin.how === 'saved' ? 'saved as' : 'opened from'} ${origin.file}${same ? '' : ', changed since'}`;
  }
  const masters = new Map(); // master frames and arcs chosen with a file dialog: name → File
  let running = false, stop = false;

  const say = (t, kind = '') => { el.status.textContent = t; el.status.dataset.kind = kind; };
  const inputKind = () => inputs.find((r) => r.checked)?.value ?? 'folder';

  function load() {
    try { const t = localStorage.getItem(STORE); if (t) return parsePipeline(t).pipeline; } catch { /* the default */ }
    return defaultPipeline();
  }
  function keep() {
    try { localStorage.setItem(STORE, formatPipeline(pipeline)); } catch { /* not kept */ }
    if (el.sub) el.sub.textContent = `${pipeline.name} · ${originText()}`;
    if (viewing) renderSettings();
    if (cleared && !clearing) resetClear(); // the batch changed after Clear: no undo any more
  }

  // The Add step list, by group
  for (const g of BATCH_GROUPS) {
    const og = document.createElement('optgroup');
    og.label = g;
    for (const [op, def] of Object.entries(BATCH_STEPS)) if (def.group === g) og.append(new Option(def.label, op));
    el.addOp.append(og);
  }

  function renderAll() {
    el.name.value = pipeline.name;
    el.pattern.value = pipeline.input.pattern ?? '*';
    el.watch.checked = !!pipeline.input.watch;
    el.key.value = pipeline.input.keyword ?? '';
    el.value.value = pipeline.input.value ?? '';
    el.out.value = pipeline.output.folder ?? DEFAULT_OUTPUT_FOLDER;
    el.addName.value = pipeline.output.add ?? '';
    renderSteps();
    renderSettings();
    renderInput();
  }

  function renderInput() {
    const open = inputKind() === 'open';
    el.folderRow.hidden = open;
    el.watchRow.hidden = open;
    el.pattern.disabled = open;
    const n = ctx.openSpectra().length;
    el.openCount.textContent = `(${n})`;
    el.outBtn.hidden = !open;
    el.outName.textContent = open
      ? (outFolder ? `in ${outFolder.name}` : 'Choose where… picks the folder it goes in (only needed when a step saves files)')
      : (folder ? `inside ${folder.name}` : 'inside the folder of files');
    el.sub.textContent = `${pipeline.name} · ${originText()}`;
    // The name is asked for only while making a new batch: an opened or saved batch has its name already (shown above)
    el.name.closest('label').hidden = !!origin;
    el.run.disabled = running ? false : open ? !n : !folder;
  }

  function renderSteps() {
    el.steps.replaceChildren(...pipeline.steps.map((s, i) => {
      const def = BATCH_STEPS[s.op];
      const li = document.createElement('li');
      li.className = `batch-step${i === selected ? ' selected' : ''}${s.on ? '' : ' off'}`;
      li.tabIndex = 0;
      const on = Object.assign(document.createElement('input'), { type: 'checkbox', checked: s.on, title: 'Run this step (uncheck to skip it)' });
      on.addEventListener('click', (e) => { e.stopPropagation(); s.on = on.checked; keep(); renderSteps(); });
      const txt = document.createElement('span');
      txt.className = 'batch-step-text';
      const b = document.createElement('b');
      b.textContent = `${i + 1}. ${def?.label ?? s.op}`;
      const d = document.createElement('span');
      d.className = 'batch-step-desc';
      d.textContent = describeStep(s);
      txt.append(b, d);
      const btn = (label, title, fn, disabled = false) => { const x = Object.assign(document.createElement('button'), { type: 'button', className: 'btn icon small', textContent: label, title, disabled }); x.addEventListener('click', (e) => { e.stopPropagation(); fn(); }); return x; };
      const tools = document.createElement('span');
      tools.className = 'batch-step-tools';
      tools.append(
        btn('↑', 'Move up', () => move(i, -1), i === 0),
        btn('↓', 'Move down', () => move(i, 1), i === pipeline.steps.length - 1),
        btn('✕', 'Remove this step', () => remove(i)),
      );
      li.append(on, txt, tools);
      const pick = () => { selected = i; viewing = false; renderSteps(); renderSettings(); };
      li.addEventListener('click', pick);
      li.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
        else if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); move(i, -1); }
        else if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); move(i, 1); }
        else if (e.key === 'Delete') { e.preventDefault(); remove(i); }
      });
      return li;
    }));
    if (!pipeline.steps.length) {
      const li = document.createElement('li');
      li.className = 'batch-empty';
      li.textContent = 'No steps yet: choose one below and click Add step.';
      el.steps.append(li);
    }
  }

  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= pipeline.steps.length) return;
    [pipeline.steps[i], pipeline.steps[j]] = [pipeline.steps[j], pipeline.steps[i]];
    selected = j;
    keep(); renderSteps(); renderSettings();
    el.steps.children[j]?.focus();
  }
  function remove(i) {
    pipeline.steps.splice(i, 1);
    selected = Math.min(selected, pipeline.steps.length - 1);
    keep(); renderSteps(); renderSettings();
  }

  function renderSettings() {
    const s = pipeline.steps[selected];
    el.settings.replaceChildren();
    el.view.textContent = viewing ? 'Hide file' : 'View file';
    if (viewing) {
      const text = formatPipeline(pipeline);
      el.settings.append(Object.assign(document.createElement('h3'), { className: 'solar-h', textContent: 'The batch file' }));
      el.settings.append(Object.assign(document.createElement('p'), { className: 'panel-hint', textContent: `The text Save… writes to a .mirabatch file (plain JSON, which any text editor opens), and Open… reads back: the batch’s name, its steps in order with their settings, the files chosen and where the results go. ${originText()[0].toUpperCase()}${originText().slice(1)}. Click a step to see its settings again.` }));
      const pre = Object.assign(document.createElement('pre'), { className: 'batch-filetext', textContent: text, tabIndex: 0 });
      const copy = Object.assign(document.createElement('button'), { className: 'btn small', type: 'button', textContent: 'Copy' });
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(text); say('Copied the batch file’s text.', 'ok'); } catch { say('The clipboard is not available here: select the text and press Ctrl+C.', 'error'); }
      });
      el.settings.append(pre, copy);
      pre.scrollTop = 0;
      return;
    }
    if (!s) {
      el.settings.append(Object.assign(document.createElement('p'), { className: 'panel-hint', textContent: 'Choose a step to see its settings.' }));
      return;
    }
    const def = BATCH_STEPS[s.op];
    el.settings.append(Object.assign(document.createElement('h3'), { className: 'solar-h', textContent: def.label }));
    el.settings.append(Object.assign(document.createElement('p'), { className: 'panel-hint', textContent: def.hint }));
    const rows = document.createElement('div');
    rows.className = 'batch-fields';
    for (const q of visibleParams(s)) rows.append(field(s, q));
    if (!visibleParams(s).length) rows.append(Object.assign(document.createElement('p'), { className: 'panel-hint', textContent: 'This step has no settings.' }));
    el.settings.append(rows);
  }

  function changed(s, rerender) {
    keep();
    const li = el.steps.children[selected];
    li?.querySelector('.batch-step-desc') && (li.querySelector('.batch-step-desc').textContent = describeStep(s));
    if (rerender) renderSettings();
  }

  function field(s, q) {
    const wrap = document.createElement('label');
    wrap.className = q.type === 'check' ? 'check' : 'field';
    if (q.hint) wrap.title = q.hint;
    const v = s.params[q.key];
    if (q.type === 'check') {
      const c = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !!v });
      c.addEventListener('change', () => { s.params[q.key] = c.checked; changed(s, true); });
      wrap.append(c, Object.assign(document.createElement('span'), { textContent: q.label }));
      return wrap;
    }
    wrap.append(Object.assign(document.createElement('span'), { textContent: q.label }));
    if (q.type === 'select') {
      const sel = document.createElement('select');
      for (const [k, label] of Object.entries(q.options)) sel.append(new Option(label, k));
      sel.value = String(v);
      sel.addEventListener('change', () => { s.params[q.key] = sel.value; changed(s, true); });
      wrap.append(sel);
    } else if (q.type === 'file') {
      const row = document.createElement('span');
      row.className = 'batch-file';
      const name = Object.assign(document.createElement('span'), { className: 'batch-file-name' });
      const show = () => {
        const n = s.params[q.key];
        name.textContent = n ? `${n}${masters.has(n) ? '' : ' (from the folder of files)'}` : 'none';
      };
      show();
      const input = Object.assign(document.createElement('input'), { type: 'file', hidden: true, accept: '.fits,.fit,.fts,.fz,.gz' });
      input.addEventListener('change', () => {
        const f = input.files?.[0];
        if (!f) return;
        masters.set(f.name, f);
        s.params[q.key] = f.name; show(); changed(s, false);
      });
      const choose = Object.assign(document.createElement('button'), { type: 'button', className: 'btn small', textContent: 'Choose…', title: `Choose the ${q.label.toLowerCase()} file` });
      choose.addEventListener('click', (e) => { e.preventDefault(); input.click(); });
      const clear = Object.assign(document.createElement('button'), { type: 'button', className: 'btn icon small', textContent: '✕', title: 'None' });
      clear.addEventListener('click', (e) => { e.preventDefault(); s.params[q.key] = ''; show(); changed(s, false); });
      row.append(name, choose, clear, input);
      wrap.append(row);
    } else {
      const inp = Object.assign(document.createElement('input'), { type: q.type === 'number' ? 'number' : 'text', value: v ?? '' });
      if (q.type === 'number') { inp.inputMode = 'decimal'; for (const k of ['min', 'max', 'step']) if (q[k] !== undefined) inp[k] = q[k]; }
      if (q.placeholder) inp.placeholder = q.placeholder;
      if (q.type === 'text') inp.spellcheck = false;
      inp.addEventListener('input', () => { s.params[q.key] = q.type === 'number' && inp.value !== '' ? Number(inp.value) : inp.value; changed(s, false); });
      wrap.append(inp);
    }
    return wrap;
  }

  // ---------------------------------------------------------------- the files
  async function chooseInput() {
    const f = await chooseWorkFolder({ key: 'mira-spec-batch-folder', id: 'mira-spec-batch', title: 'Mira MX Spec: choose the folder of files for the batch', setStatus: say });
    if (!f) return;
    folder = f;
    try {
      const all = await f.list();
      const n = all.filter((x) => nameMatches(x.name, el.pattern.value)).length;
      el.folderName.textContent = `${f.name}: ${n} of ${all.length} file${all.length === 1 ? '' : 's'} match`;
    } catch (err) { el.folderName.textContent = `${f.name} (${err.message ?? err})`; }
    renderInput();
  }
  async function chooseOutput() {
    const f = await chooseWorkFolder({ key: 'mira-spec-batch-out', id: 'mira-spec-batch-out', title: 'Mira MX Spec: choose where the batch’s folder of results goes', setStatus: say });
    if (f) { outFolder = f; renderInput(); }
  }
  async function countMatches() {
    if (!folder) return;
    try {
      const all = await folder.list();
      el.folderName.textContent = `${folder.name}: ${all.filter((x) => nameMatches(x.name, el.pattern.value)).length} of ${all.length} files match`;
    } catch { /* keep */ }
  }

  function logLine(text, kind = '') {
    const li = document.createElement('li');
    li.textContent = text;
    if (kind) li.dataset.kind = kind;
    el.log.append(li);
    if (el.log.children.length > 2000) el.log.firstElementChild.remove();
    el.log.scrollTop = el.log.scrollHeight;
  }

  async function run() {
    if (running) { stop = true; el.run.disabled = true; say('Stopping after this step…'); return; }
    const problems = pipelineProblems(pipeline);
    if (problems.length) { say(problems.join(' '), 'error'); return; }
    const open = inputKind() === 'open';
    const writes = pipeline.steps.some((s) => s.on && (s.op === 'save' || BATCH_STEPS[s.op]?.table));
    const sub = String(pipeline.output.folder ?? '').trim();
    if (writes) { const e = outputFolderError(sub); if (e) { say(e, 'error'); el.out.focus(); return; } }
    const target = open ? outFolder : folder;
    if (!open && !folder) { say('Choose the folder of files first.', 'error'); return; }
    if (open && writes && !outFolder) { say('Choose where the folder of results goes (Choose where…), or only Show in Mira MX Spec.', 'error'); return; }
    const watching = !open && !!pipeline.input.watch;
    if (watching && !folder.entries) { say('This folder can’t be watched: choose it again.', 'error'); return; }
    const used = new Set(pipelineFiles(pipeline));
    const wanted = (name) => nameMatches(name, pipeline.input.pattern) && !used.has(name);
    let sources, watcher = null;
    try {
      if (open) sources = ctx.openSpectra();
      else if (watching) {
        // Only the files saved from now on: those already there are left alone
        watcher = createWatcher({ settle: WATCH_SETTLE_MS });
        watcher.skip((await folder.entries()).filter((x) => wanted(x.name)));
      } else {
        sources = (await folder.list()).filter((x) => wanted(x.name))
          .map((x) => ({ name: x.name, read: async () => readItem(await x.blob(), x.name) }));
      }
    } catch (err) { say(`The files couldn’t be listed: ${err.message ?? err}.`, 'error'); return; }
    if (!watching && !sources.length) { say(open ? 'No spectra are shown.' : `No file in ${folder.name} matches “${pipeline.input.pattern}”.`, 'error'); return; }
    running = true; stop = false;
    el.run.textContent = 'Stop'; el.run.classList.remove('primary');
    el.log.replaceChildren();
    el.progress.hidden = watching; el.progress.max = sources?.length ?? 1; el.progress.value = 0;
    const lines = [];
    const log = (t, kind) => { lines.push(t); logLine(t, kind); };
    if (watching) {
      const sleep = async (ms) => { for (let t = 0; t < ms && !stop; t += 200) await new Promise((r) => setTimeout(r, 200)); };
      let processed = 0;
      const showWatch = () => {
        const c = watcher.counts();
        say(`Live processing: watching ${folder.name} for new files${pipeline.input.pattern !== '*' ? ` (${pipeline.input.pattern})` : ''}: ${processed} processed${c.waiting ? `, ${c.waiting} being written` : ''}${c.failed ? `, ${c.failed} set aside` : ''}. Stop ends the watch.`);
      };
      log(`Live processing: watching ${folder.name} from ${new Date().toLocaleTimeString()}: each new file is processed once the program writing it has finished.`);
      // The files as they arrive and are ready, until Stop
      sources = (async function* () {
        while (!stop) {
          let entries = [];
          try { entries = (await folder.entries()).filter((x) => wanted(x.name)); } catch (err) { log(`The folder couldn’t be read: ${err.message ?? err}.`, 'error'); }
          for (const name of watcher.poll(entries)) {
            if (stop) return;
            const file = await folder.file(name);
            const r = file ? await fileReady({ name, file }, { busy: folder.busy }) : { ready: false, why: 'it is no longer there' };
            if (!r.ready) {
              if (watcher.later(name, r.why)) log(`${name}: set aside, not ready after ${watcher.maxTries} looks (${r.why}).`, 'error');
              continue;
            }
            watcher.done(name);
            processed++;
            yield { name, read: () => readItem(file, name) };
          }
          showWatch();
          await sleep(WATCH_POLL_MS);
        }
      })();
    }
    const written = [];
    const t0 = new Date();
    if (!watching) say(`Running ${pipeline.name} on ${sources.length} file${sources.length === 1 ? '' : 's'}…`);
    let res;
    try {
      res = await runPipeline(pipeline, sources, {
        write: async (name, bytes) => { if (!target) throw new Error('no folder to write in'); const n = await target.write(sub, name, bytes); written.push(n); return n; },
        open: async (bytes, name, item) => ctx.open(bytes, name, item),
        file: async (name) => {
          const f = masters.get(name) ?? (folder ? await folder.file(name) : null);
          return f ? readItem(f, name) : null;
        },
        log,
        progress: (i, n, name) => { if (n == null) { if (name) say(`New file ${i + 1}: ${name}…`); return; } el.progress.value = i; if (name) say(`${i + 1} of ${n}: ${name}…`); },
        canceled: () => stop,
      });
    } catch (err) {
      log(`The batch stopped: ${err.message ?? err}.`, 'error');
    }
    if (res && target && written.length) {
      try { await target.write(sub, 'batch-log.txt', new TextEncoder().encode(batchLogText(pipeline, lines, { folder: target.name, when: t0 }))); } catch (err) {
        // A log already there (an earlier run): name this one by its time
        try { await target.write(sub, `batch-log-${t0.toISOString().slice(0, 19).replace(/[-:T]/g, '')}.txt`, new TextEncoder().encode(batchLogText(pipeline, lines, { folder: target.name, when: t0 }))); } catch { /* the log is in the window */ }
      }
    }
    running = false;
    el.run.textContent = 'Run'; el.run.classList.add('primary'); el.run.disabled = false;
    el.progress.hidden = true;
    if (res) {
      const where = written.length ? ` Results in ${target.name}/${sub}.` : '';
      const msg = `${res.stopped ? (watching ? 'Live processing ended' : 'Stopped') : 'Finished'}: ${res.done} done${res.failed ? `, ${res.failed} failed` : ''}${res.skipped ? `, ${res.skipped} skipped` : ''}, in ${res.seconds.toFixed(1)} s.${where}`;
      say(msg, res.failed ? 'error' : 'ok');
      ctx.setStatus(`Batch ${pipeline.name}: ${msg}`, !!res.failed);
    }
    renderInput();
  }

  // ---------------------------------------------------------------- events
  el.name.addEventListener('input', () => { pipeline.name = el.name.value.trim() || 'Batch'; el.sub.textContent = pipeline.name; keep(); });
  el.pattern.addEventListener('input', () => { pipeline.input.pattern = el.pattern.value.trim() || '*'; keep(); });
  el.watch.addEventListener('change', () => { pipeline.input.watch = el.watch.checked; keep(); });
  el.pattern.addEventListener('change', countMatches);
  el.key.addEventListener('input', () => { pipeline.input.keyword = el.key.value.trim(); keep(); });
  el.value.addEventListener('input', () => { pipeline.input.value = el.value.value; keep(); });
  el.out.addEventListener('input', () => { pipeline.output.folder = el.out.value.trim(); keep(); });
  el.addName.addEventListener('input', () => { pipeline.output.add = el.addName.value; keep(); });
  for (const r of inputs) r.addEventListener('change', renderInput);
  el.folderBtn.addEventListener('click', chooseInput);
  el.outBtn.addEventListener('click', chooseOutput);
  el.add.addEventListener('click', () => {
    const at = Math.min(pipeline.steps.length, selected + 1);
    // Before a final Save by default, so a new processing step acts before the spectrum is saved
    const lastSave = pipeline.steps.length && pipeline.steps[pipeline.steps.length - 1].op === 'save' && selected === pipeline.steps.length - 1 && !['save', 'open'].includes(el.addOp.value);
    const i = lastSave ? pipeline.steps.length - 1 : at;
    pipeline.steps.splice(i, 0, newStep(el.addOp.value));
    selected = i;
    keep(); renderSteps(); renderSettings();
  });
  el.run.addEventListener('click', run);
  el.save.addEventListener('click', async () => {
    const name = `${(pipeline.name || 'batch').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60)}${BATCH_EXTENSION}`;
    const r = await ctx.offerFile(name, new Blob([formatPipeline(pipeline)], { type: 'application/json' }));
    if (r.ok) { setOrigin(name, 'saved'); renderInput(); if (viewing) renderSettings(); }
    say(r.message, r.ok ? 'ok' : r.ok === false ? 'error' : '');
  });
  el.open.addEventListener('click', () => el.openInput.click());
  el.view.addEventListener('click', () => { viewing = !viewing; renderSettings(); });
  // Clear: back to a new batch (one Save step); the folder of files and where results go stay chosen.
  // One level of undo: the button then reads "Undo clear" until the batch is changed.
  const resetClear = () => { cleared = null; el.clear.textContent = 'Clear'; el.clear.title = el.clear.dataset.title; };
  el.clear.dataset.title = el.clear.title;
  el.clear.addEventListener('click', () => {
    if (running) return;
    if (cleared) {
      try { pipeline = parsePipeline(cleared).pipeline; } catch { /* kept as cleared */ }
      selected = 0; resetClear(); keep(); renderAll();
      say('Put the batch back as it was before Clear.', 'ok');
      return;
    }
    const before = formatPipeline(pipeline);
    pipeline = defaultPipeline(); selected = 0;
    setOrigin(null);
    clearing = true; keep(); renderAll(); clearing = false;
    el.log.replaceChildren();
    cleared = before;
    el.clear.textContent = 'Undo clear';
    el.clear.title = 'Put back the batch as it was before Clear';
    say('Cleared: a new batch, with one Save step. Undo clear puts the old one back.', '');
  });
  el.openInput.addEventListener('change', async () => {
    const f = el.openInput.files?.[0];
    el.openInput.value = '';
    if (!f) return;
    try {
      if (f.size > 1_000_000) throw new Error('This file is too large to be a batch file.');
      const got = parsePipeline(await f.text());
      pipeline = got.pipeline; selected = 0;
      setOrigin(f.name, 'opened');
      keep(); renderAll();
      const need = pipelineFiles(pipeline).filter((n) => !masters.has(n));
      say(`Opened ${f.name}.${got.warnings.length ? ` ${got.warnings.join(' ')}` : ''}${need.length ? ` The files ${need.join(', ')} are read from the folder of files, or choose them again.` : ''}`, got.warnings.length ? '' : 'ok');
    } catch (err) { say(err.message, 'error'); }
  });
  el.script.addEventListener('click', () => {
    ctx.openScript(pipelineToScript(pipeline), `${(pipeline.name || 'batch').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60)}.js`);
  });

  renderAll();

  return {
    open() { renderAll(); if (!el.dlg.open) el.dlg.showModal(); },
    get running() { return running; },
    refresh: renderInput,
  };
}
