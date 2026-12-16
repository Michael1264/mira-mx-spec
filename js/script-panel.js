/**
 * The Script window (SCRIPTING section, Process tab; from Mira MX): JavaScript that
 * uses Mira MX Spec's tools through the `mira` object. A script runs in a Web
 * Worker of its own, so it can't reach the page, its settings or its files,
 * and Stop ends it at once; everything it asks of Mira MX Spec (reading and
 * writing spectra in the chosen folder, the spectra shown, the batch steps,
 * measurements) is a message the window answers here. The calls are
 * asynchronous: use await.
 *
 * mira.watch is Live processing in a script (from Mira MX): it waits for new files in
 * the folder and gives each one, once the program writing it has finished, to a
 * function of the script's, until Stop.
 *
 * The worker is made from a Blob of PRELUDE (the mira object and console)
 * followed by the script, so no eval is needed.
 */

import {
  BATCH_STEPS, readItem, runStep, itemToScript, itemFromScript, itemBytes, itemCSV, outputName, nameMatches, toCSV,
  spectrumStatistics, valueStatistics, headerOf, makeSpectrum,
} from './batch.js';
import { chooseWorkFolder, outputFolderError } from './batch-panel.js';
import { headerBary } from './barycentric.js';
import { highlight } from './script-highlight.js';
import { createWatcher, fileReady } from './file-watch.js';

const $ = (id) => document.getElementById(id);
const STORE = 'mira-spec-script-text';

/**
 * Runs in the worker before the script: the mira object, console, and the
 * plumbing of the calls. Plain ES5-style code in a string, so it survives
 * minifying the module it is in.
 */
const PRELUDE = String.raw`'use strict';
var __pending = new Map(), __next = 1;
function __call(name, args) {
  return new Promise(function (resolve, reject) {
    var id = __next++;
    __pending.set(id, { resolve: resolve, reject: reject });
    self.postMessage({ type: 'call', id: id, name: name, args: args });
  });
}
self.onmessage = function (e) {
  var m = e.data;
  if (m && m.type === 'reply') {
    var p = __pending.get(m.id);
    if (!p) return;
    __pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
  }
};
function __text(v) {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return v.message;
  if (v && v.kind === 'spectrum' && v.flux) return 'spectrum ' + (v.name || '') + ' (' + v.flux.length + ' points)';
  if (v && v.kind === 'frame' && v.data) return 'frame ' + (v.name || '') + ' (' + v.width + ' × ' + v.height + ')';
  if (ArrayBuffer.isView(v)) return v.constructor.name + '(' + v.length + ')';
  try { return JSON.stringify(v, function (k, x) { return ArrayBuffer.isView(x) ? x.constructor.name + '(' + x.length + ')' : x; }); } catch (err) { return String(v); }
}
function __print(kind, args) { self.postMessage({ type: 'print', kind: kind, text: Array.prototype.map.call(args, __text).join(' ') }); }
var console = {
  log: function () { __print('', arguments); },
  info: function () { __print('', arguments); },
  warn: function () { __print('warn', arguments); },
  error: function () { __print('error', arguments); },
  table: function (rows) { self.postMessage({ type: 'table', rows: JSON.parse(JSON.stringify(rows, function (k, x) { return ArrayBuffer.isView(x) ? x.constructor.name + '(' + x.length + ')' : x; })) }); },
};
var mira = {
  version: '1',
  program: 'Mira MX Spec',
  files: function (pattern) { return __call('files', [pattern || '*']); },
  read: function (name) { return __call('read', [name]); },
  save: function (item, options) { return __call('save', [item, options || {}]); },
  writeTable: function (name, rows) { return __call('writeTable', [name, rows]); },
  writeText: function (name, text) { return __call('writeText', [name, String(text)]); },
  run: function (step, item, settings) { return __call('run', [step, item, settings || {}]); },
  measure: function (step, item, settings) { return __call('measure', [step, item, settings || {}]); },
  steps: function () { return __call('steps', []); },
  spectra: function () { return __call('spectra', []); },
  spectrum: function (n) { return __call('spectrum', [n == null ? null : n]); },
  add: function (item) { return __call('add', [item]); },
  stats: function (item, from, to) { return __call('stats', [item, from == null ? null : from, to == null ? null : to]); },
  line: function (item, from, to, options) { return __call('line', [item, from, to, options || {}]); },
  bary: function (item) { return __call('bary', [item]); },
  status: function (text) { self.postMessage({ type: 'status', text: String(text) }); },
  progress: function (done, total, text) { self.postMessage({ type: 'progress', done: done, total: total, text: text == null ? '' : String(text) }); },
  sleep: function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); },
  watch: async function (pattern, fn, options) {
    // Live processing: each new file of the folder, once the program writing it has finished, given to fn(item, name); until Stop
    if (typeof pattern === 'function') { options = fn; fn = pattern; pattern = '*'; }
    if (typeof fn !== 'function') throw new Error('mira.watch needs a function to call for each new file');
    var o = options || {};
    await __call('watchStart', [pattern || '*', { settle: o.settle, existing: !!o.existing }]);
    for (;;) {
      var names = await __call('watchPoll', []);
      for (var i = 0; i < names.length; i++) {
        var item;
        try { item = await __call('read', [names[i]]); } catch (err) { __print('error', [names[i] + ': could not be read (' + (err && err.message || err) + ')']); await __call('watchDone', [names[i], false]); continue; }
        var ok = true;
        try { await fn(item, names[i]); } catch (err) { ok = false; __print('error', [names[i] + ': ' + (err && err.message || err)]); }
        await __call('watchDone', [names[i], ok]);
      }
      await new Promise(function (r) { setTimeout(r, Math.max(250, Number(o.interval) || 1000)); });
    }
  },
  newSpectrum: function (wave, flux, name, error) {
    if (!flux || wave.length !== flux.length) throw new Error('newSpectrum needs as many wavelengths as fluxes');
    return { kind: 'spectrum', name: name || 'spectrum.fits', wave: Float64Array.from(wave), flux: Float64Array.from(flux), error: error ? Float64Array.from(error) : null, waveUnit: 'Å', waveLabel: 'Wavelength', fluxUnit: '', header: {}, cards: [], history: [] };
  },
  copy: function (item, name) {
    var c = function (a) { return a == null ? a : a.constructor.from(a); };
    var out = Object.assign({}, item, { name: name || item.name, header: Object.assign({}, item.header), cards: (item.cards || []).slice(), history: (item.history || []).slice() });
    ['data', 'wave', 'flux', 'error', 'slitCenter'].forEach(function (k) { if (item[k]) out[k] = c(item[k]); });
    return out;
  },
  at: function (spectrum, wavelength) {
    var w = spectrum.wave, f = spectrum.flux, n = w.length, x = Number(wavelength);
    if (!n) return NaN;
    var up = w[n - 1] >= w[0];
    for (var i = 0; i < n - 1; i++) {
      var a = w[i], b = w[i + 1];
      if ((up ? x >= a && x <= b : x <= a && x >= b)) return a === b ? f[i] : f[i] + (f[i + 1] - f[i]) * (x - a) / (b - a);
    }
    return NaN;
  },
};
Object.freeze(mira);
`;

/** Lines in the worker's source before the script's first line (the prelude and the wrapper's opening line). */
const PRELUDE_LINES = PRELUDE.split('\n').length + 1;

/** The worker's source for a script. */
export function workerSource(code) {
  return `${PRELUDE}\n(async function () {\n${code}\n})().then(function () { self.postMessage({ type: 'done' }); }, function (err) { self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err), stack: err && err.stack ? String(err.stack) : '' }); });\n`;
}

/** The script's line of an error in the worker, from its stack (null when not found). */
export function scriptLine(stack, offset = PRELUDE_LINES) {
  const m = /(?:blob:[^\s)]*|<anonymous>|worker[^\s)]*):(\d+):(\d+)/.exec(String(stack ?? ''));
  if (!m) return null;
  const line = Number(m[1]) - offset;
  return line >= 1 ? line : null;
}

/** The examples in the window's Examples list. */
export const SCRIPT_EXAMPLES = {
  stats: {
    label: 'S/N of every spectrum in the folder',
    code: `// The median flux and signal-to-noise ratio of every file in the folder, into a table
const rows = [];
for (const name of await mira.files()) {
  const s = await mira.read(name);
  if (s.kind !== 'spectrum') { console.warn(name, 'is a 2-D frame: skipped'); continue; }
  const st = await mira.stats(s);
  rows.push({ file: name, object: s.header.OBJECT, date: s.header['DATE-OBS'], median: st.median, snr: st.snr });
}
console.table(rows);
await mira.writeTable('snr.csv', rows); // in the folder's Script folder
`,
  },
  reduce: {
    label: 'Extract, calibrate and save long-slit frames',
    code: `// Each 2-D frame: cosmic rays removed, the spectrum extracted, wavelengths from an arc,
// moved to the barycenter, and saved as name_1d.fits
const arc = await mira.read('arc.fits');  // an arc saved with its calibration (WAVESOL in its header)
const files = (await mira.files('*.fits')).filter((f) => f !== 'arc.fits');
for (const [i, name] of files.entries()) {
  mira.progress(i, files.length, name);
  let s = await mira.read(name);
  if (s.kind !== 'frame') continue;
  s = await mira.run('cosmic', s);
  s = (await mira.run('extract', s, { lower: 5, upper: 5, sky: 'median' }));
  s = await mira.run('wavelength', s, { from: 'arc', arc });
  s = await mira.run('barycentric', s);
  console.log(name, '→', await mira.save(s, { add: '_1d' }));
}
`,
  },
  watch: {
    label: 'Live processing: reduce each new frame as it arrives',
    code: `// Live processing (similar to Mira Pro x64's File Event Scripting): each new long-slit frame saved
// into the folder is reduced as soon as the camera program has finished writing it: cosmic rays
// removed, the spectrum extracted, wavelengths from the arc, and saved in the Script folder as
// name_1d.fits, with its S/N printed. Files already in the folder are left alone. Stop ends the watch.
const arc = await mira.read('arc.fits');  // an arc saved with its calibration (WAVESOL in its header)
await mira.watch('*.fit*', async (s, name) => {
  if (s.kind !== 'frame') { console.warn(name, 'is a spectrum already: left alone'); return; }
  s = await mira.run('cosmic', s);
  s = await mira.run('extract', s, { lower: 5, upper: 5, sky: 'median' });
  s = await mira.run('wavelength', s, { from: 'arc', arc });
  const saved = await mira.save(s, { add: '_1d' });
  const st = await mira.stats(s);
  console.log(\`\${name} → \${saved}: S/N \${Number(st.snr).toFixed(1)}\`);
});
`,
  },
  halpha: {
    label: 'Hα velocity of every spectrum',
    code: `// The Hα line measured in each spectrum, with its barycentric velocity
const rows = [];
for (const name of await mira.files()) {
  const s = await mira.read(name);
  if (s.kind !== 'spectrum' || s.waveUnit === 'pixel') continue;
  const m = await mira.line(s, 6550, 6575, { rest: 6562.8, bary: true });
  rows.push({ file: name, center: m.center, ew: m.ew, fwhm: m.fwhm, velocity: m.velocity_bary || m.velocity });
}
console.table(rows);
await mira.writeTable('halpha.csv', rows);
`,
  },
  shown: {
    label: 'Work on the spectra shown',
    code: `// Normalize every spectrum shown by its continuum and add the result to the Spectra list
for (const info of await mira.spectra()) {
  const s = await mira.spectrum(info.index);
  const n = await mira.run('normalize', s, { method: 'spline', order: 5 });
  n.name = info.name.replace(/\\.[^.]+$/, '') + '-norm.fits';
  await mira.add(n);
}
`,
  },
  points: {
    label: 'Make a new spectrum point by point',
    code: `// The spectrum shown, divided by a blackbody of 9500 K (a rough flux correction), as a new spectrum
const s = await mira.spectrum();
const T = 9500, h = 6.626e-34, c = 2.998e8, k = 1.381e-23;
const planck = (A) => { const l = A * 1e-10; return 1 / (l ** 5 * (Math.exp(h * c / (l * k * T)) - 1)); };
const ref = planck(5500);
const out = mira.copy(s, s.name.replace(/\\.[^.]+$/, '') + '-bb.fits');
for (let i = 0; i < out.flux.length; i++) out.flux[i] = s.flux[i] / (planck(s.wave[i]) / ref);
out.history.push('Divided by a 9500 K blackbody by a script');
console.log('flux at 5500 Å:', mira.at(out, 5500));
await mira.add(out);
`,
  },
  steps: {
    label: 'List the steps a script can run',
    code: `// Every batch step, with its settings and their defaults
for (const s of await mira.steps()) console.log(s.op + ':', s.label, '(' + s.takes + ')', JSON.stringify(s.settings));
`,
  },
};

/** Rows printed with console.table → text: a header line of the column names, then one line per row, the columns separated by tabs. */
export function tableText(rows) {
  if (!Array.isArray(rows) || !rows.length) return JSON.stringify(rows) ?? '';
  const cols = [];
  for (const r of rows) for (const k of Object.keys(r ?? {})) if (!cols.includes(k)) cols.push(k);
  const cell = (v) => (v == null ? '' : String(v).replace(/[\t\r\n]+/g, ' '));
  return [cols.map(cell).join('\t'), ...rows.map((r) => cols.map((c) => cell(r?.[c])).join('\t'))].join('\n');
}

/**
 * @param {Object} ctx
 * @param {() => {name: string, read: () => Promise<object>, index: number, current: boolean}[]} ctx.openSpectra  the spectra shown
 * @param {(bytes: Uint8Array, name: string, item: object) => Promise<number|null>} ctx.open  show a spectrum in Mira MX Spec
 * @param {(name: string, blob: Blob) => Promise<{ok: boolean|null, message: string}>} ctx.offerFile
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initScriptPanel(ctx) {
  const el = {
    dlg: $('scriptDialog'), sub: $('scSub'), code: $('scCode'), console: $('scConsole'), run: $('scRun'), clear: $('scClear'),
    open: $('scOpenFile'), openInput: $('scOpenInput'), save: $('scSave'), examples: $('scExamples'), folderBtn: $('scFolder'),
    folderName: $('scFolderName'), out: $('scOut'), status: $('scStatus'), progress: $('scProgress'), lines: $('scLines'),
    hl: $('scHl'), errLine: $('scErrLine'), copy: $('scCopy'), paste: $('scPaste'), newBtn: $('scNew'), copyOut: $('scCopyOut'), saveOut: $('scSaveOut'),
  };
  let errorLine = 0; // the line a script stopped on, marked until the script is edited
  let fileName = 'script.js';
  let folder = null;
  let worker = null, url = null;
  let t0 = 0;

  const say = (t, kind = '') => { el.status.textContent = t; el.status.dataset.kind = kind; };
  try { el.code.value = localStorage.getItem(STORE) ?? SCRIPT_EXAMPLES.stats.code; } catch { el.code.value = SCRIPT_EXAMPLES.stats.code; }
  const keep = () => { try { localStorage.setItem(STORE, el.code.value); } catch { /* not kept */ } };

  el.examples.append(new Option('Examples…', ''));
  for (const [k, ex] of Object.entries(SCRIPT_EXAMPLES)) el.examples.append(new Option(ex.label, k));

  function print(text, kind = '') {
    const div = document.createElement('div');
    div.className = 'script-line';
    if (kind) div.dataset.kind = kind;
    div.textContent = text;
    el.console.append(div);
    while (el.console.children.length > 3000) el.console.firstElementChild.remove();
    el.console.scrollTop = el.console.scrollHeight;
  }
  function printTable(rows) {
    if (!Array.isArray(rows) || !rows.length) { print(JSON.stringify(rows)); return; }
    const cols = [];
    for (const r of rows) for (const k of Object.keys(r ?? {})) if (!cols.includes(k)) cols.push(k);
    const wrap = document.createElement('div');
    wrap.className = 'script-table-wrap';
    const t = document.createElement('table');
    t.className = 'script-table';
    const head = t.createTHead().insertRow();
    for (const c of cols) head.append(Object.assign(document.createElement('th'), { textContent: c }));
    const body = t.createTBody();
    for (const r of rows.slice(0, 1000)) { const tr = body.insertRow(); for (const c of cols) tr.insertCell().textContent = r?.[c] == null ? '' : String(r[c]); }
    wrap.append(t);
    wrap.rows = rows; // every row, for Copy output and Save output (the table shows the first 1000)
    el.console.append(wrap);
    if (rows.length > 1000) print(`… ${rows.length - 1000} more rows`);
    el.console.scrollTop = el.console.scrollHeight;
  }

  /** The line numbers and the colored copy of the text, then their scroll. */
  function renderLines() {
    const n = el.code.value.split('\n').length;
    el.lines.innerHTML = Array.from({ length: n }, (_, i) => (i + 1 === errorLine ? `<span class="bad">${i + 1}</span>` : String(i + 1))).join('\n');
    el.hl.innerHTML = `${highlight(el.code.value)}\n`;
    syncScroll();
  }
  /** Keep the colored copy, the line numbers and the error marker under the text as it scrolls. */
  function syncScroll() {
    const pre = el.hl.parentElement;
    pre.scrollTop = el.code.scrollTop; pre.scrollLeft = el.code.scrollLeft;
    el.lines.scrollTop = el.code.scrollTop;
    el.errLine.hidden = !errorLine;
    if (errorLine) {
      const cs = getComputedStyle(el.code);
      el.errLine.style.top = `${parseFloat(cs.paddingTop) + (errorLine - 1) * parseFloat(cs.lineHeight) - el.code.scrollTop}px`;
    }
  }
  // (an error found at the very end, such as a { never closed, is reported on the line after the last: mark the last)
  const markError = (n) => { errorLine = n > 0 ? Math.min(n, el.code.value.split('\n').length) : 0; renderLines(); };
  /** Type text at the caret through the browser's own editing, so Undo still works. */
  function insertText(text) {
    if (!(document.execCommand && document.execCommand('insertText', false, text))) {
      el.code.setRangeText(text, el.code.selectionStart, el.code.selectionEnd, 'end');
      el.code.dispatchEvent(new Event('input'));
    }
  }

  // ---------------------------------------------------------------- the calls a script makes
  const needFolder = () => { if (!folder) throw new Error('choose a folder in the Script window first (Choose folder…)'); return folder; };
  const outSub = () => {
    const s = el.out.value.trim();
    const e = outputFolderError(s, 'Script');
    if (e) throw new Error(e);
    return s;
  };
  const write = async (name, bytes) => {
    const n = String(name ?? '').trim();
    if (!n || /[\\/:*?"<>|]/.test(n) || n.startsWith('.')) throw new Error(`“${name}” isn’t a file name Mira MX Spec can write (no folders, no \\ / : * ? " < > |)`);
    return needFolder().write(outSub(), n, bytes);
  };
  const toItem = (obj) => itemFromScript(obj);
  const out = (item) => itemToScript(item);
  const scriptItems = (r) => (r.items.length === 1 ? out(r.items[0]) : r.items.map(out));
  const needSpectrum = (item, what) => { if (item.kind !== 'spectrum') throw new Error(`mira.${what} needs a spectrum, and that is a 2-D frame (mira.run('extract', frame) gives its spectrum)`); return item; };
  const env = () => ({
    write,
    open: async (bytes, name, item) => { await ctx.open(bytes, name, item); },
    file: async (v) => {
      if (v && typeof v === 'object') return toItem(v);
      const f = folder ? await folder.file(String(v)) : null;
      return f ? readItem(f, String(v)) : null;
    },
  });
  // Live processing (mira.watch): the files of the folder as they arrive, each taken once it is complete
  let watcher = null, watchPattern = '*', watchCount = 0, watchFailed = 0;
  const watchStatus = () => {
    const c = watcher.counts();
    say(`Live processing: watching ${folder.name}: ${watchCount} processed${watchFailed ? ` (${watchFailed} with errors)` : ''}${c.waiting ? `, ${c.waiting} being written` : ''}${c.failed ? `, ${c.failed} set aside` : ''}. Stop ends the watch.`);
  };
  const calls = {
    async watchStart(pattern, o) {
      const f = needFolder();
      if (!f.entries) throw new Error('this folder can’t be watched: choose it again (Choose folder…)');
      if (watcher) throw new Error('mira.watch is already watching the folder: a script can watch it only once');
      watchPattern = String(pattern || '*'); watchCount = 0; watchFailed = 0;
      watcher = createWatcher({ settle: Math.max(500, Number(o?.settle) || 3000) });
      const now = (await f.entries()).filter((x) => nameMatches(x.name, watchPattern));
      if (!o?.existing) watcher.skip(now);
      print(`Live processing: watching ${f.name} for new files${watchPattern !== '*' ? ` (${watchPattern})` : ''}${o?.existing ? `, starting with the ${now.length} already there` : ''} from ${new Date().toLocaleTimeString()}. Stop ends the watch.`, '');
      watchStatus();
      return true;
    },
    async watchPoll() {
      if (!watcher) throw new Error('call mira.watch first');
      const f = needFolder();
      let entries = [];
      try { entries = (await f.entries()).filter((x) => nameMatches(x.name, watchPattern)); } catch (err) { print(`The folder couldn’t be read: ${err.message ?? err}.`, 'error'); }
      const ready = [];
      for (const name of watcher.poll(entries)) {
        const file = await f.file(name);
        const r = file ? await fileReady({ name, file }, { busy: f.busy }) : { ready: false, why: 'it is no longer there' };
        if (r.ready) { watcher.done(name); ready.push(name); }
        else if (watcher.later(name, r.why)) print(`${name}: set aside, not ready after ${watcher.maxTries} looks (${r.why}).`, 'error');
      }
      watchStatus();
      return ready;
    },
    async watchDone(name, ok = true) {
      watchCount++;
      if (!ok) watchFailed++;
      if (watcher) watchStatus();
      return true;
    },
    async files(pattern) {
      return (await needFolder().list()).map((f) => f.name).filter((n) => nameMatches(n, pattern));
    },
    async read(name) {
      const f = await needFolder().file(String(name));
      if (!f) throw new Error(`${name} isn’t in ${folder.name}`);
      return out(await readItem(f, String(name)));
    },
    async save(obj, o) {
      const item = toItem(obj);
      const csv = o.format === 'csv' && item.kind === 'spectrum';
      const name = o.name ? String(o.name) : outputName(item, String(o.add ?? ''), csv ? '.csv' : '.fits');
      item.history.push(`Saved by a Mira MX Spec script ${new Date().toISOString().slice(0, 19)}`);
      return write(name, csv ? new TextEncoder().encode(itemCSV(item)) : itemBytes(item, { table: o.format === 'table' }));
    },
    async writeTable(name, rows) {
      if (!Array.isArray(rows)) throw new Error('writeTable needs an array of rows (objects)');
      return write(/\.csv$/i.test(name) ? name : `${name}.csv`, new TextEncoder().encode(toCSV(rows)));
    },
    async writeText(name, text) { return write(/\.(txt|csv)$/i.test(name) ? name : `${name}.txt`, new TextEncoder().encode(text)); },
    async run(op, obj, params) {
      if (BATCH_STEPS[op]?.table) throw new Error(`${op} is a measurement: use mira.measure`);
      if (op === 'save' || op === 'open') throw new Error(`use mira.${op === 'save' ? 'save' : 'add'} instead`);
      return scriptItems(await runStep(op, toItem(obj), params, env()));
    },
    async measure(op, obj, params) {
      if (!BATCH_STEPS[op]?.table) throw new Error(`${op} isn’t a measurement (they are: ${Object.keys(BATCH_STEPS).filter((k) => BATCH_STEPS[k].table).join(', ')})`);
      return (await runStep(op, toItem(obj), params, env())).rows;
    },
    async steps() {
      return Object.entries(BATCH_STEPS).map(([op, d]) => ({
        op, label: d.label, kind: d.table ? 'measure' : d.group === 'Output' ? 'output' : 'run', takes: d.kind === 'any' ? 'spectrum or frame' : d.kind,
        settings: Object.fromEntries(d.params.map((q) => [q.key, q.value])),
      }));
    },
    async spectra() {
      return ctx.openSpectra().map((s, i) => ({ index: i + 1, name: s.name, current: s.current }));
    },
    async spectrum(n) {
      const list = ctx.openSpectra();
      const i = n == null ? Math.max(0, list.findIndex((s) => s.current)) : Number(n) - 1;
      const s = list[i];
      if (!s) throw new Error(n == null ? 'no spectrum is shown' : `there is no spectrum ${n} (${list.length} shown)`);
      return out(await s.read());
    },
    async add(obj) {
      const item = toItem(obj);
      const i = await ctx.open(itemBytes(item), /\.(fits?|fts)$/i.test(item.name) ? item.name : `${item.name.replace(/\.[^.]*$/, '')}.fits`, item);
      return i == null ? null : i + 1;
    },
    async stats(obj, from, to) {
      const item = toItem(obj);
      if (item.kind === 'frame') return valueStatistics(item.data);
      const s = spectrumStatistics(item, from, to);
      return { ...s, points: s.points };
    },
    async line(obj, from, to, o) {
      const item = needSpectrum(toItem(obj), 'line');
      const rows = (await runStep('line', item, { from, to, rest: o.rest ?? '', bary: !!o.bary, gaussian: o.gaussian === false ? 'no' : 'yes', keywords: '' }, env())).rows;
      return rows[0] ?? null;
    },
    async bary(obj) {
      const b = headerBary(headerOf(toItem(obj)));
      return b.ok ? { ok: true, correction: b.bc, bjd: b.bjd, mid: b.midIso, frame: b.frame, site: !!b.site, note: b.note } : { ok: false, why: b.why, frame: b.frame };
    },
  };

  async function answer(m) {
    try {
      if (!Object.hasOwn(calls, m.name)) throw new Error(`mira.${m.name} isn’t a Mira call`);
      const result = await calls[m.name](...(m.args ?? []));
      worker?.postMessage({ type: 'reply', id: m.id, result });
    } catch (err) {
      worker?.postMessage({ type: 'reply', id: m.id, error: err?.message ?? String(err) });
    }
  }

  // ---------------------------------------------------------------- running
  function finish(text, kind) {
    worker?.terminate(); worker = null;
    if (watcher) {
      text = `Live processing ended: ${watchCount} processed${watchFailed ? ` (${watchFailed} with errors)` : ''}${text === 'Stopped' ? '' : `; ${text.toLowerCase()}`}`;
      watcher = null;
    }
    if (url) URL.revokeObjectURL(url);
    url = null;
    el.run.textContent = 'Run'; el.run.classList.add('primary');
    el.progress.hidden = true;
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    say(`${text} (${secs} s).`, kind);
    ctx.setStatus(`Script ${fileName}: ${text.toLowerCase()} in ${secs} s.`, kind === 'error');
  }

  async function run() {
    if (worker) { finish('Stopped', ''); print('Stopped.', 'warn'); return; }
    keep();
    const code = el.code.value;
    el.console.replaceChildren();
    try {
      url = URL.createObjectURL(new Blob([workerSource(code)], { type: 'text/javascript' }));
      worker = new Worker(url);
    } catch (err) {
      say(`The script couldn’t be started here (${err.message ?? err}).`, 'error');
      return;
    }
    t0 = performance.now();
    el.run.textContent = 'Stop'; el.run.classList.remove('primary');
    say('Running…');
    worker.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === 'call') answer(m);
      else if (m.type === 'print') print(m.text, m.kind);
      else if (m.type === 'table') printTable(m.rows);
      else if (m.type === 'status') ctx.setStatus(m.text);
      else if (m.type === 'progress') {
        el.progress.hidden = false; el.progress.max = Math.max(1, Number(m.total) || 1); el.progress.value = Math.min(Number(m.done) || 0, el.progress.max);
        say(`${(Number(m.done) || 0) + 1} of ${m.total}${m.text ? `: ${m.text}` : ''}…`);
      } else if (m.type === 'done') finish('Finished', 'ok');
      else if (m.type === 'error') {
        const line = scriptLine(m.stack);
        print(`${line ? `Line ${line}: ` : ''}${m.message}`, 'error');
        finish(`Stopped by an error${line ? ` on line ${line}` : ''}`, 'error');
        if (line) { markError(line); selectLine(line); }
      }
    };
    worker.onerror = (e) => {
      e.preventDefault();
      const line = e.lineno ? e.lineno - PRELUDE_LINES : null;
      print(`${line > 0 ? `Line ${line}: ` : ''}${String(e.message || 'The script has an error.').replace(/^Uncaught /, '')}`, 'error');
      finish(`Stopped by an error${line > 0 ? ` on line ${line}` : ''}`, 'error');
      if (line > 0) { markError(line); selectLine(line); }
    };
  }

  function selectLine(n) {
    const lines = el.code.value.split('\n');
    if (n > lines.length) return;
    const start = lines.slice(0, n - 1).reduce((t, l) => t + l.length + 1, 0);
    el.code.focus();
    el.code.setSelectionRange(start, start + lines[n - 1].length);
    el.code.scrollTop = Math.max(0, (n - 4) * parseFloat(getComputedStyle(el.code).lineHeight || '18'));
    syncScroll();
  }

  // ---------------------------------------------------------------- events
  el.run.addEventListener('click', run);
  el.clear.addEventListener('click', () => el.console.replaceChildren());
  el.code.addEventListener('input', () => { errorLine = 0; keep(); renderLines(); });
  el.code.addEventListener('scroll', syncScroll);
  el.code.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); return; }
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // Two spaces, or with several lines selected, indent them all; Shift+Tab takes two
      // spaces away at the lines' start. (Through insertText, so Undo works.)
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b, value: v } = el.code;
      if (!e.shiftKey && !v.slice(a, b).includes('\n')) { insertText('  '); return; }
      const ls = v.lastIndexOf('\n', a - 1) + 1;
      const block = v.slice(ls, b);
      const next = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
      if (next === block) return;
      el.code.setSelectionRange(ls, b);
      insertText(next);
      el.code.setSelectionRange(ls, ls + next.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      // A new line keeps the indentation of the line above, two spaces more after { [ or (
      e.preventDefault();
      const { selectionStart: a, value: v } = el.code;
      const ls = v.lastIndexOf('\n', a - 1) + 1;
      const indent = /^[ \t]*/.exec(v.slice(ls, a))[0];
      insertText(`\n${indent}${/[{[(]\s*$/.test(v.slice(ls, a)) ? '  ' : ''}`);
    }
  });
  el.examples.addEventListener('change', () => {
    const ex = SCRIPT_EXAMPLES[el.examples.value];
    el.examples.value = '';
    if (!ex) return;
    el.code.value = ex.code; fileName = 'script.js'; el.sub.textContent = ex.label; errorLine = 0;
    keep(); renderLines();
  });
  el.folderBtn.addEventListener('click', async () => {
    const f = await chooseWorkFolder({ key: 'mira-spec-script-folder', id: 'mira-spec-script', title: 'Mira MX Spec: choose the folder the script works on', setStatus: say });
    if (!f) return;
    folder = f;
    try { const n = (await f.list()).length; el.folderName.textContent = `${f.name} (${n} file${n === 1 ? '' : 's'})`; } catch { el.folderName.textContent = f.name; }
  });
  el.save.addEventListener('click', async () => {
    const r = await ctx.offerFile(fileName, new Blob([el.code.value], { type: 'text/javascript' }));
    say(r.message, r.ok ? 'ok' : r.ok === false ? 'error' : '');
  });
  // Copy output and Save output: what the script printed, as text
  function outputText() {
    const out = [];
    for (const n of el.console.children) {
      if (n.rows) out.push(tableText(n.rows));
      else if (!/^… \d+ more rows$/.test(n.textContent)) {
        // warnings and errors are shown in color; in text they are labeled
        const label = n.textContent === 'Stopped.' ? '' : n.dataset.kind === 'warn' ? 'Warning: ' : n.dataset.kind === 'error' ? 'Error: ' : '';
        out.push(label + n.textContent);
      }
    }
    return out.join('\n');
  }
  el.copyOut.addEventListener('click', async () => {
    const text = outputText();
    if (!text) { say('There is no output to copy: run the script first.', 'error'); return; }
    try { await navigator.clipboard.writeText(text); say('Copied the output. Tables paste into a spreadsheet as columns.', 'ok'); return; } catch { /* refused: select it instead */ }
    const range = document.createRange(); range.selectNodeContents(el.console);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    say(ok ? 'Copied the output.' : 'The browser did not allow copying. The output is selected: press Ctrl+C (⌘C on a Mac) to copy it.', ok ? 'ok' : '');
  });
  el.saveOut.addEventListener('click', async () => {
    const text = outputText();
    if (!text) { say('There is no output to save: run the script first.', 'error'); return; }
    const r = await ctx.offerFile(`${fileName.replace(/\.[^.]*$/, '') || 'script'}-output.txt`, new Blob([`${text}\n`], { type: 'text/plain' }));
    say(r.message, r.ok ? 'ok' : r.ok === false ? 'error' : '');
  });

  // New: an empty editor; the old script stays in the editor's undo, so Ctrl+Z brings it back
  el.newBtn.addEventListener('click', () => {
    el.code.focus();
    if (el.code.value) {
      el.code.select();
      if (!(document.execCommand && document.execCommand('delete'))) { el.code.value = ''; el.code.dispatchEvent(new Event('input')); }
    }
    el.code.scrollTop = 0; syncScroll();
    fileName = 'script.js'; el.sub.textContent = 'New script'; errorLine = 0; renderLines();
    el.console.replaceChildren();
    say('New script. Ctrl+Z puts the old one back; Examples… has scripts to start from.', '');
  });
  // Copy and Paste: the whole script through the clipboard, to move it between browsers or computers
  el.copy.addEventListener('click', async () => {
    const text = el.code.value;
    if (!text.trim()) { say('There is no script to copy.', 'error'); return; }
    const lines = text.split('\n').length;
    const done = () => say(`Copied the script (${lines} line${lines === 1 ? '' : 's'}). Paste it into the Script window of another browser, or into an email or message.`, 'ok');
    try { await navigator.clipboard.writeText(text); done(); return; } catch { /* the clipboard refused: copy the selection instead */ }
    el.code.focus(); el.code.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    if (ok) done();
    else say('The browser did not allow copying. The whole script is selected: press Ctrl+C (⌘C on a Mac) to copy it.', '');
  });
  el.paste.addEventListener('click', async () => {
    let text = null;
    try { text = await navigator.clipboard.readText(); } catch { text = null; }
    el.code.focus();
    el.code.select();
    if (text == null) {
      // reading the clipboard was refused (or is not offered): the browser's own paste still works
      say('The browser did not allow reading the clipboard. The script is selected: press Ctrl+V (⌘V on a Mac) to paste over it.', '');
      return;
    }
    if (!text.trim()) { el.code.setSelectionRange(0, 0); say('The clipboard holds no text.', 'error'); return; }
    if (text.length > 2_000_000) { el.code.setSelectionRange(0, 0); say('The text on the clipboard is too large to be a script.', 'error'); return; }
    insertText(text.replace(/\r\n?/g, '\n'));
    el.code.setSelectionRange(0, 0); el.code.scrollTop = 0; syncScroll();
    fileName = 'script.js'; el.sub.textContent = 'Pasted script';
    say('Pasted the script (Ctrl+Z puts the old one back). Run only scripts you trust: a script can read and write the files of the folder you choose.', '');
  });
  el.open.addEventListener('click', () => el.openInput.click());
  el.openInput.addEventListener('change', async () => {
    const f = el.openInput.files?.[0];
    el.openInput.value = '';
    if (!f) return;
    if (f.size > 2_000_000) { say('This file is too large to be a script.', 'error'); return; }
    el.code.value = await f.text(); fileName = f.name; el.sub.textContent = f.name; errorLine = 0;
    keep(); renderLines();
    say(`Opened ${f.name}. Run only scripts you trust: a script can read and write the files of the folder you choose.`, '');
  });
  renderLines();

  return {
    open() { renderLines(); if (!el.dlg.open) el.dlg.showModal(); el.code.focus(); },
    /** Show a script (from the Batch window's Make a script). */
    show(text, name = 'script.js') {
      el.code.value = text; fileName = name; el.sub.textContent = name; errorLine = 0;
      keep(); renderLines();
      if (!el.dlg.open) el.dlg.showModal();
    },
    get running() { return !!worker; },
  };
}

export { PRELUDE, PRELUDE_LINES, makeSpectrum };
