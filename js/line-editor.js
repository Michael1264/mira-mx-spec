/**
 * Edit lines… (from Mira MX, December 2026): the user's own list of spectral lines, the Common lines that LINE
 * MEASUREMENT marks and fits and offers as Rest λ. Change, delete and add lines, copy and paste them as CSV, or put
 * back the list as shipped. The list is kept in this browser at once and, when Mira MX Spec's program serves the
 * page, in spectral-lines.csv in the program's settings folder (beside the license), so it comes back whatever the
 * browser keeps.
 *
 * A line is [rest wavelength in Å (in air, as the shipped list), name]; it may be typed in Å, nm or µm.
 * The parts without the DOM (parseLinesCsv, linesCsv, makeLines) are unit-tested.
 */
import { REST_LINES } from './measure.js';

/** The units a rest wavelength may be typed in: Å per unit. */
export const LINE_UNITS = { 'Å': 1, nm: 10, 'µm': 1e4 };

/** The list as shipped: [λ (Å), name]. */
export const SHIPPED_LINES = REST_LINES.map(([w, n]) => [w, n]);

/** The list in use (the user's own, or the list as shipped). */
export let LINES = SHIPPED_LINES.slice();
const listeners = new Set();
/** Put a list in use; those listening are told. */
export function setLines(list) {
  LINES = list.slice();
  for (const fn of listeners) { try { fn(LINES); } catch (err) { console.error(err); } }
}
export function onLinesChanged(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** Å of a value typed in a unit (NaN when it is not a positive number or the unit is unknown). */
export function lineAngstrom(value, unit) {
  const v = Number(String(value ?? '').trim().replace(',', '.'));
  const f = LINE_UNITS[unit];
  return f && v > 0 && Number.isFinite(v) ? v * f : NaN;
}

/** Rows {name, value, unit} → the list ([λ Å, name], sorted by wavelength), leaving out rows that cannot be used. */
export function makeLines(rows) {
  const out = [];
  for (const r of rows ?? []) {
    const name = String(r?.name ?? '').trim().slice(0, 80), w = lineAngstrom(r?.value, r?.unit ?? 'Å');
    if (name && w > 0) out.push([w, name, r.unit ?? 'Å', Number(String(r.value).replace(',', '.'))]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out.map(([w, name, unit, value]) => Object.assign([w, name], { unit, value }));
}

/** The list as rows {name, value, unit} (in the unit each was typed in; Å for the shipped lines). */
export const linesTyped = (list) => list.map((l) => ({ name: l[1], value: l.value ?? l[0], unit: l.unit ?? 'Å' }));

export function isShippedLines(list) {
  return list.length === SHIPPED_LINES.length && list.every((l, i) => l[1] === SHIPPED_LINES[i][1] && Math.abs(l[0] - SHIPPED_LINES[i][0]) <= 1e-9 * l[0]);
}

/**
 * Read lines pasted as CSV or from a spreadsheet: one line each, "name, value, unit" (tab-separated too; a name with
 * commas in double quotes; the unit may also follow the value, as "656.28 nm"; Å when none). A first row that is a
 * heading is skipped; lines starting with # are comments. → {rows: [{name, value, unit}], bad: [line numbers not read]}
 */
export function parseLinesCsv(text) {
  const rows = [], bad = [];
  const split = (line) => {
    if (line.includes('\t')) return line.split('\t').map((f) => f.trim());
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true;
      else if (c === ',' || c === ';') { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    out.push(cur.trim());
    return out;
  };
  const unitOf = (u) => {
    const t = String(u ?? '').trim().toLowerCase().replace('μ', 'µ');
    if (['å', 'a', 'angstrom', 'angstroms', 'ångström', 'aa'].includes(t)) return 'Å';
    if (['nm', 'nanometer', 'nanometers'].includes(t)) return 'nm';
    if (['µm', 'um', 'micron', 'microns'].includes(t)) return 'µm';
    return null;
  };
  String(text ?? '').split(/\r?\n/).forEach((line, k) => {
    if (!line.trim() || line.trim().startsWith('#')) return;
    let f = split(line);
    // A line with no commas or tabs: the name, then the value (and its unit) after a space
    if (f.length === 1) { const m = /^(.*\S)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*(?:[A-Za-zÅµμ]+)?)$/.exec(f[0].trim()); if (m) f = [m[1], m[2]]; }
    // The value is the last field that reads as a number (a unit may follow it, or be the next field); the fields
    // before it are the name (so a name with commas reads even without quotes)
    const num = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([A-Za-zÅµμ]+)?$/;
    let at = -1;
    for (let j = f.length - 1; j >= 1; j--) if (num.test(f[j])) { at = j; break; }
    let name = f[0], value = f[1], unit = f[2];
    if (at >= 1) {
      const m = num.exec(f[at]);
      name = f.slice(0, at).join(line.includes('\t') ? ' ' : ','); value = m[1]; unit = m[2] || f[at + 1];
    }
    const u = unit ? unitOf(unit) : 'Å';
    const v = Number(String(value ?? '').replace(',', '.'));
    if (name && u && lineAngstrom(v, u) > 0) rows.push({ name: name.slice(0, 80), value: v, unit: u });
    else if (!(rows.length === 0 && bad.length === 0 && !(v > 0))) bad.push(k + 1); // (a heading row is skipped)
  });
  return { rows, bad };
}

/** The list as CSV: name, value, unit. */
export function linesCsv(list = LINES) {
  const q = (t) => (/[",;\t]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
  return ['name,value,unit', ...linesTyped(list).map((r) => `${q(r.name)},${r.value},${r.unit}`)].join('\n');
}

// ---------------------------------------------------------------- keeping the list

/** Where the user's list is kept in this browser (absent: the list as shipped, so its updates reach the user). */
const STORE = 'miraSpec.spectralLines';
const FILE_URL = '/user-lines';
const fileHeaders = { 'X-Mira-Viewer': '1' };

/**
 * Put the user's list in use at start: the one kept in this browser at once, then the program's file when it has
 * one (the file wins: it outlasts the browser's storage). A list in the browser but not yet in a file is written to
 * one.
 */
export async function loadLines() {
  let browser = null;
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    const list = makeLines(raw?.lines);
    if (list.length) { setLines(list); browser = list; }
  } catch { /* storage unavailable or unreadable */ }
  try {
    const r = await fetch(FILE_URL, { headers: fileHeaders, cache: 'no-store' });
    if (r.ok && /text\/csv/.test(r.headers.get('Content-Type') ?? '')) {
      const list = makeLines(parseLinesCsv(await r.text()).rows);
      if (list.length) { setLines(list); keepBrowser(list); refill(); }
    } else if (r.status === 204 && browser && !isShippedLines(browser)) keepFile(browser);
  } catch { /* no Mira MX Spec program serving this page: the browser keeps the list */ }
}

function keepBrowser(list) {
  try {
    if (isShippedLines(list)) localStorage.removeItem(STORE);
    else localStorage.setItem(STORE, JSON.stringify({ lines: linesTyped(list) }));
  } catch { /* storage unavailable */ }
}
let fileTimer = 0;
function keepFile(list) {
  clearTimeout(fileTimer);
  const body = isShippedLines(list) ? '' : linesCsv(list) + '\n';
  fileTimer = setTimeout(() => {
    fetch(FILE_URL, { method: 'POST', headers: { ...fileHeaders, 'Content-Type': 'text/csv; charset=utf-8' }, body }).catch(() => { /* no program: the browser keeps it */ });
  }, 400);
}
function keep(list) { keepBrowser(list); keepFile(list); }

/** The user's list for a settings file ([{name, value, unit}]), or null when it is the list as shipped. */
export const linesForSettings = () => (isShippedLines(LINES) ? null : linesTyped(LINES));

/** Put a settings file's list in use and keep it; returns how many lines it has (0: none usable, nothing changed). */
export function linesFromSettings(rows) {
  const list = makeLines(rows);
  if (!list.length) return 0;
  setLines(list);
  keep(list);
  refill();
  return list.length;
}

// ---------------------------------------------------------------- the window

let ctx = null, el = null, rows = [];
const SIZE_STORE = 'miraSpec.lineEditorSize';

/** Wire the editor (once): ctx = {confirm(title, text, okLabel) → Promise<boolean>}. */
export function initLineEditor(c) {
  ctx = c;
  const $ = (id) => document.getElementById(id);
  el = {
    dlg: $('lineEdDialog'), table: $('lineEdTable'), status: $('lineEdStatus'), sub: $('lineEdSub'),
    add: $('lineEdAdd'), copy: $('lineEdCopy'), paste: $('lineEdPaste'), reset: $('lineEdReset'), done: $('lineEdDone'),
    pastePane: $('lineEdPastePane'), pasteText: $('lineEdPasteText'), pasteAdd: $('lineEdPasteAdd'), pasteReplace: $('lineEdPasteReplace'), pasteCancel: $('lineEdPasteCancel'),
  };
  if (!el.dlg) return;
  el.add.addEventListener('click', () => {
    rows.push({ name: '', value: '', unit: 'Å' });
    render();
    el.table.querySelector('tbody tr:last-child input')?.focus();
  });
  el.done.addEventListener('click', () => el.dlg.close());
  // (the size it is resized to is kept for next time)
  let sizeTimer = 0;
  new ResizeObserver(() => {
    if (!el.dlg.open) return;
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      try { const r = el.dlg.getBoundingClientRect(); if (r.width > 0) localStorage.setItem(SIZE_STORE, JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) })); } catch { /* */ }
    }, 300);
  }).observe(el.dlg);
  el.copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(linesCsv()); say(`Copied ${LINES.length} lines as CSV (name, value, unit).`, 'ok'); }
    catch { say('The clipboard is not available here.', 'error'); }
  });
  el.paste.addEventListener('click', () => { el.pastePane.hidden = !el.pastePane.hidden; if (!el.pastePane.hidden) el.pasteText.focus(); });
  el.pasteCancel.addEventListener('click', () => { el.pastePane.hidden = true; el.pasteText.value = ''; });
  const takePaste = (replace) => {
    const { rows: got, bad } = parseLinesCsv(el.pasteText.value);
    if (!got.length) { say(bad.length ? `No lines read: each needs a name and a wavelength (line ${bad.slice(0, 5).join(', ')}).` : 'Paste lines first: name, wavelength and unit on each.', 'error'); return; }
    rows = replace ? got : [...rows, ...got];
    el.pastePane.hidden = true; el.pasteText.value = '';
    commit(true);
    say(`${replace ? 'Replaced the list with' : 'Added'} ${got.length} line${got.length === 1 ? '' : 's'}${bad.length ? `; not read: line ${bad.slice(0, 6).join(', ')}${bad.length > 6 ? '…' : ''}` : ''}.`, bad.length ? 'warn' : 'ok');
  };
  el.pasteAdd.addEventListener('click', () => takePaste(false));
  el.pasteReplace.addEventListener('click', () => takePaste(true));
  el.reset.addEventListener('click', async () => {
    const ok = await ctx?.confirm?.('Reset the lines?', `Put back the list as shipped (${SHIPPED_LINES.length} lines)? The lines you changed or added are removed.`, 'Reset');
    if (!ok) return;
    setLines(SHIPPED_LINES);
    keep(SHIPPED_LINES);
    refill();
    say('The list is as shipped.', 'ok');
  });
}

/** Open the editor. */
export function openLineEditor() {
  if (!el?.dlg) return;
  refill();
  el.pastePane.hidden = true;
  say('', '');
  if (!el.dlg.open) {
    const d = el.dlg;
    try {
      const sz = JSON.parse(localStorage.getItem(SIZE_STORE) ?? 'null');
      if (sz?.w > 0 && sz?.h > 0) { d.style.width = `${Math.min(sz.w, innerWidth - 16)}px`; d.style.height = `${Math.min(sz.h, innerHeight - 16)}px`; }
    } catch { /* */ }
    d.showModal();
  }
}

function say(text, kind) { if (el?.status) { el.status.textContent = text; el.status.dataset.kind = kind || ''; } }

/** The rows from the list in use (sorted by wavelength). */
function refill() {
  if (!el?.dlg) return;
  rows = linesTyped(LINES).map((r) => ({ ...r, value: String(r.value) }));
  render();
}

/** The rows' state: whether each can be used, and those that look like another line. */
function check() {
  const out = rows.map((r) => { const w = lineAngstrom(r.value, r.unit), name = String(r.name ?? '').trim(); return { ok: !!name && w > 0, w, name, warn: '' }; });
  out.forEach((a, i) => {
    if (!a.ok) return;
    out.forEach((b, j) => {
      if (j === i || !b.ok) return;
      if (a.name === b.name) a.warn = 'Another line has this name';
      else if (Math.abs(a.w - b.w) <= 0.005) a.warn = `Within 0.005 Å of ${b.name}`;
    });
  });
  return out;
}

/** Use the rows: the list in use and kept at once (rows that cannot be used yet are left out). */
function commit(sortRows = false) {
  const list = makeLines(rows);
  setLines(list);
  keep(list);
  if (sortRows) { rows = [...rows].sort((a, b) => (lineAngstrom(a.value, a.unit) || Infinity) - (lineAngstrom(b.value, b.unit) || Infinity)); render(); }
  else mark();
  const st = check(), unused = st.filter((s) => !s.ok).length, warn = st.filter((s) => s.warn).length;
  el.sub.textContent = `${list.length} line${list.length === 1 ? '' : 's'}${isShippedLines(list) ? ' · as shipped' : ' · your list, kept for next time'}`;
  if (unused) say(`${unused} row${unused === 1 ? ' is' : 's are'} not used yet: a line needs a name and a positive wavelength.`, 'warn');
  else if (warn) say(`${warn} line${warn === 1 ? '' : 's'} look like another (see the ⚠).`, 'warn');
  else if (el.status.dataset.kind !== 'ok') say('', '');
}

/** Show each row's state (without rebuilding the table, so typing is not interrupted). */
function mark() {
  const st = check();
  el.table.querySelectorAll('tbody tr').forEach((tr, i) => {
    const s = st[i]; if (!s) return;
    tr.classList.toggle('bad', !s.ok && !!(String(rows[i].name).trim() || String(rows[i].value).trim()));
    const w = tr.querySelector('.le-warn');
    w.textContent = s.warn ? '⚠' : ''; w.title = s.warn;
  });
}

function render() {
  // (the field being edited keeps the focus when its row moves)
  const a = document.activeElement, focusRow = a?.closest?.('#lineEdTable tbody tr')?._row, focusCol = a?.dataset?.col;
  el.table.innerHTML = '<thead><tr><th>Name</th><th>Rest wavelength (air)</th><th>Unit</th><th>Å</th><th></th><th></th></tr></thead><tbody></tbody>';
  const tb = el.table.querySelector('tbody');
  rows.forEach((r, i) => {
    const tr = document.createElement('tr');
    tr._row = r;
    const name = Object.assign(document.createElement('input'), { type: 'text', value: r.name, spellcheck: false, autocomplete: 'off', maxLength: 80 });
    name.setAttribute('aria-label', 'Name');
    const value = Object.assign(document.createElement('input'), { type: 'text', value: r.value, inputMode: 'decimal', spellcheck: false, autocomplete: 'off' });
    value.setAttribute('aria-label', 'Rest wavelength'); value.className = 'le-val';
    const unit = document.createElement('select'); unit.setAttribute('aria-label', 'Unit');
    unit.append(...Object.keys(LINE_UNITS).map((u) => new Option(u, u)));
    unit.value = r.unit;
    const ang = document.createElement('td'); ang.className = 'le-freq';
    const showA = () => { const w = lineAngstrom(r.value, r.unit); ang.textContent = w > 0 ? String(+w.toPrecision(9)) : ''; };
    showA();
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'btn icon small', textContent: '✕', title: 'Delete this line' });
    del.setAttribute('aria-label', `Delete ${r.name || 'this line'}`);
    del.addEventListener('click', () => { rows.splice(i, 1); render(); commit(); });
    name.addEventListener('input', () => { r.name = name.value; commit(); });
    value.addEventListener('input', () => { r.value = value.value; showA(); commit(); });
    unit.addEventListener('change', () => { r.unit = unit.value; showA(); commit(); });
    // (a row moves to its place by wavelength when its value is done, after the focus has moved)
    value.addEventListener('change', () => setTimeout(() => commit(true)));
    unit.addEventListener('change', () => setTimeout(() => commit(true)));
    const warn = document.createElement('td'); warn.className = 'le-warn';
    const cell = (n) => { const td = document.createElement('td'); td.append(n); return td; };
    name.dataset.col = 'name'; value.dataset.col = 'value'; unit.dataset.col = 'unit';
    tr.append(cell(name), cell(value), cell(unit), ang, warn, cell(del));
    tb.append(tr);
  });
  if (focusRow && focusCol) [...tb.rows].find((tr) => tr._row === focusRow)?.querySelector(`[data-col="${focusCol}"]`)?.focus();
  commit();
}
