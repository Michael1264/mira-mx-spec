/**
 * The Header window: the FITS header of an HDU of the open file (at first
 * the one the current spectrum comes from), with commands to
 * filter it, check its keywords, edit, add and delete cards, add degree
 * versions of sexagesimal angle keywords, compare it with another open
 * file's header, copy a line or the whole header, and save it as text.
 *
 * Changes are made to the header the program has open (the file on disk is not
 * changed until Save), through ctx.applyCards, so the spectra are read again
 * with them at once. Copy to others makes a line, or the change just made
 * (Add, Edit, Delete, Degree keywords), in the same HDU of the other open
 * files (the files of the overlays), each file's change its own step for
 * Undo; Undo and Redo then step every file whose last change was the same.
 * Undo and Redo (Ctrl+Z, Ctrl+Y) step through the header's changes
 * (ctx.undo, ctx.redo, ctx.history). Ported from Mira MX's Header window.
 */

import { checkHeader, SOURCES } from './keyword-check.js';
import { buildCard, valueType, protectedReason, degreeKeywordChanges, compareHeaders, cardsWithSet, cardsWithout } from './header-tools.js';
import { formatCard } from './fits-writer.js';
import { parseCard } from './fits-parser.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const COMMENTARY = new Set(['COMMENT', 'HISTORY', '']);
const STANDARD = new Set(['fits', 'wcs', 'time', 'tile']);

/**
 * @param {Object} ctx
 * @param {() => {hdu: any, fileName: string, fileBytes: number|null, key: any}|null} ctx.current  The HDU shown
 * @param {() => {label: string, hdu: any, key: any}[]} ctx.others  Other open files, for Compare
 * @param {(hdu: any, cards: any[], label: string) => void} ctx.applyCards  Replace the HDU's header cards (label: the change, for Undo)
 * @param {(hdu: any) => string|null} [ctx.undo]  Undo the HDU's last header change; returns its label
 * @param {(hdu: any) => string|null} [ctx.redo]  Redo the change last undone
 * @param {(hdu: any) => {undo: string|null, redo: string|null}} [ctx.history]  What Undo and Redo would do
 * @param {(name: string, blob: Blob) => Promise<{ok: boolean, message: string}>} ctx.offerFile
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 * @param {() => void} [ctx.saveFits]  Save the file (Save), with the other files a change was copied to
 * @param {() => void} [ctx.copied]  a change was copied to other files (Save's label follows)
 */
export function initHeaderWindow(ctx) {
  const el = {
    dialog: $('headerDialog'), title: $('headerTitle'), search: $('headerSearch'), text: $('headerText'),
    check: $('checkHeaderBtn'), checkBar: $('headerCheck'), copy: $('copyHeaderBtn'),
    add: $('hdrAdd'), edit: $('hdrEdit'), del: $('hdrDelete'), copyLine: $('hdrCopyLine'),
    degrees: $('hdrDegrees'), compare: $('hdrCompare'), compareWith: $('hdrCompareWith'), compareOnly: $('hdrCompareOnly'),
    compareOnlyLabel: $('hdrCompareOnlyLabel'), saveText: $('hdrSaveText'), saveFits: $('hdrSaveFits'),
    editor: $('headerEditor'), edKeyword: $('hdrEdKeyword'), edType: $('hdrEdType'), edValue: $('hdrEdValue'),
    edComment: $('hdrEdComment'), edApply: $('hdrEdApply'), edCancel: $('hdrEdCancel'), edError: $('hdrEdError'), edTitle: $('hdrEdTitle'),
    preview: $('headerPreview'),
    step: $('hdrStep'), prev: $('hdrPrev'), next: $('hdrNext'), pos: $('hdrPos'),
    undo: $('hdrUndo'), redo: $('hdrRedo'), toAll: $('hdrToAll'),
  };
  const view = { check: false, show: 'all', compare: false, selected: -1, editing: null, deleteArmed: 0 };

  const hdu = () => ctx.current()?.hdu ?? null;
  /** The other open files' headers (Copy to other files). */
  const otherImages = () => (ctx.others?.() ?? []).filter((o) => o.copy && o.hdu !== hdu());
  /**
   * The change just made to the header shown, which Copy to other files can make
   * in the others, once: {hdu, label, what, fn(cards, header) → {cards, how, why},
   * own (each file gets values from its own header), source: [{key, now, will}]}.
   * Any other change, Undo, Redo, or showing another header forgets it.
   */
  let pending = null;
  const forgetPending = () => { pending = null; };
  /** A line was clicked since the last change: Copy to other files copies that line. */
  let picked = false;
  /** The last copy: {label, hdus}, so Undo and Redo of that change step the copies too. */
  let linked = null;
  /** Headers changed by Copy to other files (the Save button saves them with the file shown). */
  const copied = new Set();
  const cards = () => hdu()?.header.cards ?? [];
  const status = (msg, err = false) => ctx.setStatus(msg, err);

  // ---------------------------------------------------------- keyword check

  function checkResult() {
    const cur = ctx.current();
    const h = cur?.hdu;
    if (!h) return null;
    if (h._check?.header !== h.header) h._check = { header: h.header, result: checkHeader(h.header.cards, { primary: h.index === 0, decompressed: !!h.compressed, fileBytes: cur.fileBytes }) };
    return h._check.result;
  }

  function checkText(r) {
    const lines = [];
    for (const c of r.cards) {
      const lab = COMMENTARY.has(c.keyword) ? '' : SOURCES[c.source].label;
      c.raw.split('\n').forEach((l, k) => lines.push(`${(k ? '' : lab).padEnd(9)} ${l.replace(/\s+$/, '')}`));
      for (const i of c.issues) lines.push(`${''.padEnd(9)}   ${i.level === 'error' ? 'Error' : i.level === 'warn' ? 'Warning' : 'Note'}: ${i.text}`);
    }
    lines.push(`${''.padEnd(9)} END`);
    for (const i of r.headerIssues) lines.push(`${i.level === 'warn' ? 'Warning' : i.level === 'note' ? 'Note' : 'Error'}: ${i.text}`);
    return lines.join('\n');
  }

  function renderCheckBar(r) {
    const order = ['fits', 'wcs', 'time', 'tile', 'reg', 'common', 'sip', 'iraf', 'sbig', 'maxim', 'bolt', 'pinpoint', 'mira', 'miraFV', 'unknown'];
    const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
    const standard = [...STANDARD].reduce((t, k) => t + (r.counts[k] ?? 0), 0);
    const chip = (key, label, n, title) => `<button type="button" class="kw-chip" data-show="${key}" aria-pressed="${view.show === key}" title="${esc(title)}">${label} <b>${n}</b></button>`;
    const chips = [chip('all', 'All keywords', total, 'Show every card'), chip('nonstd', 'Not in the FITS standard', total - standard, 'Show only keywords that are not in the FITS standard'),
      chip('issues', 'Problems', r.issueCount, 'Show only cards with errors or warnings')];
    for (const k of order) if (r.counts[k]) chips.push(chip(k, `<span class="kw-tag kw-src-${k}" style="width:auto;margin:0">${SOURCES[k].label}</span> ${esc(SOURCES[k].name)}`, r.counts[k], SOURCES[k].name));
    el.checkBar.innerHTML = `<div class="kw-chips">${chips.join('')}</div>` +
      r.headerIssues.map((i) => `<p class="kw-file kw-issue kw-${i.level === 'warn' ? 'warn' : i.level === 'note' ? 'note' : 'error'}">${i.level === 'note' ? 'ⓘ' : '⚠'} ${esc(i.text)}</p>`).join('');
  }

  // ---------------------------------------------------------- rendering

  function render() {
    const h = hdu();
    if (!h) return;
    const cur = ctx.current();
    // ‹ › step to the file's previous or next HDU
    const at = ctx.position?.() ?? null;
    el.step.hidden = !at;
    if (at) {
      el.pos.textContent = `${at.i} / ${at.n}`;
      el.pos.title = `HDU ${at.i} of ${at.n} in this file`;
    }
    const file = cur?.fileName ?? '';
    const inner = [h.name, h.compressed ? 'decompressed' : ''].filter(Boolean).join(', ');
    const hduText = `HDU ${h.index}${inner ? ` (${inner})` : ''}`;
    // a long file name is shortened with … (CSS), never the HDU
    el.title.innerHTML = `<span>Header —&nbsp;</span>${file ? `<span class="hdr-file">${esc(file)}</span><span>&nbsp;·&nbsp;</span>` : ''}<span>${esc(hduText)}</span>` +
      // Changed in Mira and not saved: a mark in the title, not in the button row
      (h.dirty ? '<span class="hdr-edited" title="This header was changed here; the file on disk is unchanged until Save">Edited</span>' : '');
    el.title.title = `Header — ${file ? `${file} · ` : ''}${hduText}`;
    el.check.setAttribute('aria-pressed', String(view.check));
    el.compare.setAttribute('aria-pressed', String(view.compare));
    el.compareWith.hidden = el.compareOnlyLabel.hidden = !view.compare;
    el.checkBar.hidden = !view.check || view.compare;
    if (view.selected >= cards().length) view.selected = -1;
    updateButtons();
    if (view.compare) { renderCompare(cur); return; }
    const q = el.search.value.trim().toUpperCase();
    const re = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
    const r = view.check ? checkResult() : null;
    if (r) renderCheckBar(r);
    const show = view.show;
    const rows = [];
    cards().forEach((c, i) => {
      if (q && !c.raw.toUpperCase().includes(q)) return;
      const info = r?.cards[i];
      if (r && show !== 'all') {
        if (show === 'issues' && !info.issues.some((x) => x.level !== 'note')) return;
        if (show === 'nonstd' && (COMMENTARY.has(c.keyword) || STANDARD.has(info.source))) return;
        if (show !== 'issues' && show !== 'nonstd' && (COMMENTARY.has(c.keyword) || info.source !== show)) return;
      }
      const lines = c.raw.split('\n').map((line, k) => {
        const text = esc(line.replace(/\s+$/, ''));
        let tag = '';
        if (r) {
          const src = COMMENTARY.has(c.keyword) || k ? 'none' : info.source;
          const title = src === 'none' ? '' : `${SOURCES[info.source].name}${info.description ? `: ${info.description}` : ''}`;
          tag = `<span class="kw-tag kw-src-${src}" title="${esc(title)}">${src === 'none' ? '' : SOURCES[info.source].label}</span>`;
        }
        return `<div class="hdr-line">${tag}${re ? text.replace(re, (m) => `<mark>${m}</mark>`) : text}</div>`;
      }).join('');
      const issues = r ? info.issues.map((x) => `<div class="kw-issue kw-${x.level}">${x.level === 'error' ? '✖' : x.level === 'warn' ? '⚠' : 'ℹ'} ${esc(x.text)}</div>`).join('') : '';
      rows.push(`<div class="hdr-card${i === view.selected ? ' selected' : ''}" data-i="${i}">${lines}${issues}</div>`);
    });
    if (!q && show === 'all') rows.push(`<div class="hdr-line">${r ? '<span class="kw-tag kw-src-none"></span>' : ''}END</div>`);
    el.text.innerHTML = rows.length ? rows.join('') : '<span style="color:var(--text-dim)">No matching cards</span>';
  }

  /** The two headers side by side, keyword by keyword. */
  function renderCompare(cur) {
    const others = ctx.others();
    const keep = el.compareWith.value;
    el.compareWith.replaceChildren(...others.map((o, i) => { const opt = document.createElement('option'); opt.value = String(i); opt.textContent = o.label; return opt; }));
    if (!others.length) {
      el.text.innerHTML = '<span style="color:var(--text-dim)">This file has no other HDU, and no other file is open. Add another file with Add spectra… (Overlays section) to compare its header with this one.</span>';
      return;
    }
    if (keep && Number(keep) < others.length) el.compareWith.value = keep;
    const other = others[Number(el.compareWith.value) || 0];
    const { rows, counts } = compareHeaders(cur.hdu.header, other.hdu.header);
    const q = el.search.value.trim().toUpperCase();
    const fmtV = (v) => (v === undefined ? '<span class="cmp-missing">—</span>' : esc(typeof v === 'string' ? `'${v}'` : typeof v === 'boolean' ? (v ? 'T' : 'F') : String(v)));
    const shown = rows.filter((r) => (!el.compareOnly.checked || r.status !== 'same') && (!q || `${r.keyword} ${r.a ?? ''} ${r.b ?? ''}`.toUpperCase().includes(q)));
    const label = { same: '', differ: 'differs', onlyA: 'only here', onlyB: 'only there' };
    el.text.innerHTML = `<div class="cmp-summary">${counts.differ} different · ${counts.onlyA} only in this header · ${counts.onlyB} only in ${esc(other.label)} · ${counts.same} the same</div>` +
      `<table class="cmp-table"><thead><tr><th>Keyword</th><th>This header</th><th>${esc(other.label)}</th><th></th></tr></thead><tbody>` +
      shown.map((r) => `<tr class="cmp-${r.status}"><td>${esc(r.keyword)}</td><td>${fmtV(r.a)}</td><td>${fmtV(r.b)}</td><td class="cmp-status">${label[r.status]}</td></tr>`).join('') +
      '</tbody></table>';
  }

  function updateButtons() {
    const c = cards()[view.selected];
    const editable = c && c.keyword !== 'END' && !protectedReason(c.keyword);
    for (const b of [el.add, el.degrees, el.check]) b.disabled = view.compare;
    el.edit.disabled = view.compare || !editable;
    el.del.disabled = view.compare || !editable;
    el.copyLine.disabled = view.compare || !c;
    const hist = ctx.history?.(hdu()) ?? { undo: null, redo: null };
    // A line copied to the others is the next step to undo (or redo) until another change
    const mine = linked?.line && linked.from === hdu();
    const lineUndo = mine && !linked.undone ? linked.label : null, lineRedo = mine && linked.undone ? linked.label : null;
    el.undo.disabled = view.compare || !(lineUndo || hist.undo);
    el.redo.disabled = view.compare || !(lineRedo || hist.redo);
    el.undo.title = lineUndo ? `Undo ${lineUndo} in the other files (Ctrl+Z)` : hist.undo ? `Undo ${hist.undo} (Ctrl+Z)` : 'Nothing to undo: changes to this header are listed here as you make them (Ctrl+Z)';
    el.redo.title = lineRedo ? `Redo ${lineRedo} in the other files (Ctrl+Y)` : hist.redo ? `Redo ${hist.redo} (Ctrl+Y)` : 'Nothing to redo (Ctrl+Y)';
    el.edit.title = c && !editable ? protectedReason(c.keyword) : 'Edit the selected card (or double-click it)';
    el.del.title = c && !editable ? protectedReason(c.keyword) : 'Delete the selected card';
    if (!view.deleteArmed) el.del.textContent = 'Delete';
    if (el.toAll) {
      const n = otherImages().length;
      const src = view.compare || !n ? null : copySource();
      el.toAll.disabled = !src;
      el.toAll.title = src
        ? `${src.line ? `Copy the line selected (${src.what})` : `Make the change just made (${src.what})`} to the other open files: shows each file’s value now and what it will be, to tick the ones to change`
        : n ? (c && protectedReason(c.keyword) ? `${protectedReason(c.keyword)} It is not copied.` : 'Select a line to copy it to the other open files, or make a change (Add, Edit, Delete, Add degree keywords) to make the same change in them; each is shown first')
          : 'Open more than one file to copy a line or a change to the others';
    }
  }

  // ---------------------------------------------------------- changing the header

  function apply(newCards, message, label) {
    const h = hdu();
    ctx.applyCards(h, newCards, label);
    status(`${message} The file on disk is unchanged.`);
    render();
  }

  /** A card's value as shown in the copy table (its text, for a COMMENT or HISTORY card). */
  function shown(c) {
    if (!c) return 'none';
    if (COMMENTARY.has(c.keyword)) return c.comment.trim();
    return typeof c.value === 'string' ? `'${c.value}'` : c.value == null ? '(no value)' : typeof c.value === 'boolean' ? (c.value ? 'T' : 'F') : String(c.value);
  }

  /** What changes between two lists of cards: [{key, now, will}] ('none' where a card is not there, 'deleted' where it goes). */
  function cardChanges(before, after) {
    const keyed = (list) => new Map(list.filter((c) => !COMMENTARY.has(c.keyword) && c.keyword !== 'END').map((c) => [c.keyword, c]));
    const a = keyed(before), b = keyed(after), out = [];
    for (const [k, c] of b) {
      const o = a.get(k);
      if (o && o.raw === c.raw) continue;
      // the comment alone changed: show it
      const same = o && shown(o) === shown(c);
      out.push({ key: k, now: o ? shown(o) + (same ? ` / ${o.comment}` : '') : 'none', will: shown(c) + (same ? ` / ${c.comment}` : '') });
    }
    for (const [k, o] of a) if (!b.has(k)) out.push({ key: k, now: shown(o), will: 'deleted' });
    const count = (list) => { const m = new Map(); for (const c of list) if (COMMENTARY.has(c.keyword)) m.set(c.raw, (m.get(c.raw) ?? 0) + 1); return m; };
    const ca = count(before), cb = count(after);
    const line = (raw) => ({ key: raw.slice(0, 8).trim() || '(blank)', text: raw.slice(8).trim() });
    for (const [raw, n] of cb) for (let i = ca.get(raw) ?? 0; i < n; i++) out.push({ key: line(raw).key, now: 'none', will: line(raw).text });
    for (const [raw, n] of ca) for (let i = cb.get(raw) ?? 0; i < n; i++) out.push({ key: line(raw).key, now: line(raw).text, will: 'deleted' });
    return out;
  }

  /** Remember the change about to be made to the header shown, so Copy to other files can make it in the others. */
  function remember(label, after, fn, { own = false } = {}) {
    const h = hdu();
    const source = cardChanges(cards(), after);
    const what = source.length === 1 ? `${source[0].key} ${source[0].will === 'deleted' ? 'deleted' : `= ${source[0].will}`}` : label.replace(/^\w/, (x) => x.toUpperCase());
    pending = source.length ? { hdu: h, label, what, fn, own, source } : null;
    picked = false;
    linked = null;
  }

  /**
   * What Copy to other files copies: the change just made, unless another card
   * is selected, which is then copied as it is (the line selected). Null when neither.
   */
  function copySource() {
    const sel = view.selected >= 0 ? cards()[view.selected] : null;
    if (pending && pending.hdu === hdu() && !(picked && sel)) return pending;
    if (!sel || sel.keyword === 'END' || protectedReason(sel.keyword)) return null;
    const commentary = COMMENTARY.has(sel.keyword);
    const v = shown(sel);
    return {
      hdu: hdu(), line: true, label: `copying ${sel.keyword || 'a line'}`, own: false,
      what: commentary ? `${sel.keyword} ${v}` : `${sel.keyword} = ${v}`,
      // A COMMENT or HISTORY line is added where a file does not have the same text; a keyword is set to this card
      fn: (cs) => (commentary && cs.some((c) => c.raw === sel.raw) ? { cards: cs, how: 'already' } : cardsWithSet(cs, sel, commentary ? {} : { oldKeyword: sel.keyword })),
      source: [{ key: sel.keyword || '(blank)', now: commentary ? 'none' : v, will: v }],
    };
  }

  /** Words for the status line after a change: how to make it in the other files too. */
  function copyHint() {
    const n = otherImages().length;
    return pending && n ? ` To make the same change in the other ${n === 1 ? 'file' : `${n} files`}, click Copy to others…` : '';
  }

  /**
   * Copy to other files: a table of what the change would do in each other
   * open file (its value now and what it will be), each with a box to tick;
   * Apply makes it in the ticked files. Where the files already differ in
   * the keyword (a time, a WCS value), the boxes start cleared, with a warning.
   */
  function copyPreview() {
    const src = copySource();
    if (!src) return;
    const pending = src; // the change, or the line selected
    el.editor.hidden = true;
    const rows = otherImages().map((o) => {
      const r = pending.fn(o.hdu.header.cards, o.hdu.header);
      const changes = r.how === 'skipped' ? [] : cardChanges(o.hdu.header.cards, r.cards);
      return { o, r, changes, why: r.how === 'skipped' ? r.why || 'skipped' : changes.length ? '' : 'already so' };
    });
    // Do the files already differ in a keyword being given one value?
    const keys = pending.source.filter((c) => !COMMENTARY.has(c.key)).map((c) => c.key);
    const differ = pending.own ? [] : keys.filter((k) => {
      const vals = new Set([pending.source.find((c) => c.key === k)?.now, ...rows.map((x) => x.changes.find((c) => c.key === k)?.now ?? (x.why === 'already so' ? pending.source.find((c) => c.key === k)?.will : undefined))]);
      vals.delete('none'); vals.delete(undefined);
      return vals.size > 1;
    });
    const tick = !differ.length;
    // One line for what the table holds, so a long list need not be read row by row
    const live = rows.filter((x) => !x.why);
    const sorted = (vals) => (vals.every((v) => v !== '' && !Number.isNaN(Number(v))) ? [...vals].sort((a, b) => a - b) : [...vals].sort());
    const keyLine = (k) => {
      const now = live.map((x) => x.changes.find((c) => c.key === k)?.now).filter((v) => v !== undefined);
      const will = live.map((x) => x.changes.find((c) => c.key === k)?.will).filter((v) => v !== undefined);
      if (!now.length) return '';
      const distinct = (vals) => [...new Set(vals)];
      const dn = distinct(now), dw = distinct(will);
      const nowText = dn.length === 1 ? (dn[0] === 'none' ? `${now.length === live.length ? 'all have' : `${now.length} have`} no ${k}` : `${now.length === live.length ? 'all have' : `${now.length} have`} ${k} ${dn[0]}`)
        : `${k}: ${dn.length} different values now${dn.length > 2 ? ` (${sorted(dn.filter((v) => v !== 'none'))[0]} to ${sorted(dn.filter((v) => v !== 'none')).at(-1)})` : ` (${dn.join(', ')})`}`;
      const willText = dw.length === 1 ? (dw[0] === 'deleted' ? 'the files ticked will lose it' : `the files ticked will get ${dw[0]}`) : 'each file ticked will get its own value';
      return `${nowText}; ${willText}`;
    };
    const keyList = [...new Set(live.flatMap((x) => x.changes.map((c) => c.key)))];
    const counts = [`${live.length} of ${rows.length} file${rows.length === 1 ? '' : 's'} can change`,
      rows.filter((x) => x.why === 'already so').length ? `${rows.filter((x) => x.why === 'already so').length} already so` : '',
      rows.filter((x) => x.why && x.why !== 'already so').length ? `${rows.filter((x) => x.why && x.why !== 'already so').length} not changed` : ''].filter(Boolean).join(', ');
    const summary = live.length ? `${counts}: ${keyList.slice(0, 4).map(keyLine).filter(Boolean).join('. ')}${keyList.length > 4 ? ` (and ${keyList.length - 4} more keywords)` : ''}.` : `${counts}.`;
    const cell = (list, f) => list.map((c) => `<div><b>${esc(c.key)}</b> ${esc(c[f])}</div>`).join('');
    el.preview.innerHTML = `<h3>Copy to other files</h3>` +
      `<p class="panel-hint">${pending.line ? 'The line selected' : 'The change just made to this header'}: <b>${esc(pending.what)}</b>${pending.own ? ' (each file’s own values, from its own header)' : ''}. Tick the files to make it in (Shift+click ticks or clears a range); nothing changes until Apply.</p>` +
      `<p class="hdr-copy-sum">${esc(summary)}</p>` +
      (differ.length ? `<p class="hdr-copy-warn">${esc(differ.join(', '))} ${differ.length === 1 ? 'differs' : 'differ'} from file to file now. Giving every file one value is rarely meant (each exposure has its own time and pointing), so no file is ticked: tick only those that should have it.</p>` : '') +
      `<div class="hdr-copy-wrap"><table class="hdr-copy"><thead><tr><th></th><th>File</th><th>Now</th><th>Will be</th></tr></thead><tbody>` +
      rows.map((x, i) => `<tr${x.why ? ' class="dim"' : ''}><td><input type="checkbox" data-r="${i}"${x.why ? ' disabled' : tick ? ' checked' : ''} aria-label="${esc(x.o.label)}"></td><td>${esc(x.o.label)}</td>` +
        (x.why ? `<td colspan="2">${esc(x.why === 'already so' ? 'Already so: nothing to change' : `Not changed: ${x.why}`)}</td>` : `<td>${cell(x.changes, 'now')}</td><td>${cell(x.changes, 'will')}</td>`) + '</tr>').join('') +
      `</tbody></table></div>` +
      `<div class="deg-buttons"><button type="button" class="btn small" data-act="all">All</button><button type="button" class="btn small" data-act="none">None</button><span class="tools-sep" aria-hidden="true"></span><button type="button" class="btn small" data-act="cancel">Cancel</button><button type="button" class="btn small primary" data-act="apply"></button></div>`;
    const boxes = () => [...el.preview.querySelectorAll('input[data-r]:not(:disabled)')];
    const count = () => {
      const n = boxes().filter((b) => b.checked).length;
      const b = el.preview.querySelector('[data-act="apply"]');
      b.textContent = n ? `Apply to ${n} file${n === 1 ? '' : 's'}` : 'Apply';
      b.disabled = !n;
    };
    count();
    el.preview.hidden = false;
    el.preview.onchange = count;
    // Shift+click: every box between the last one clicked and this one takes this one's state
    let lastBox = -1;
    el.preview.onclick = (e) => {
      const box = e.target.closest('input[data-r]');
      if (box) {
        const i = Number(box.dataset.r);
        if (e.shiftKey && lastBox >= 0) {
          for (let k = Math.min(lastBox, i); k <= Math.max(lastBox, i); k++) {
            const b = el.preview.querySelector(`input[data-r="${k}"]:not(:disabled)`);
            if (b) b.checked = box.checked;
          }
          count();
        }
        lastBox = i;
        return;
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'all' || act === 'none') { for (const b of boxes()) b.checked = act === 'all'; count(); return; }
      if (act === 'cancel') { el.preview.hidden = true; status('Not copied: the other files are unchanged.'); return; }
      if (act !== 'apply') return;
      const chosen = rows.filter((x, i) => !x.why && el.preview.querySelector(`[data-r="${i}"]`)?.checked);
      el.preview.hidden = true;
      if (!chosen.length) return;
      for (const x of chosen) { ctx.applyCards(x.o.hdu, x.r.cards, pending.label); copied.add(x.o.hdu); }
      linked = { label: pending.label, hdus: chosen.map((x) => x.o.hdu), line: !!pending.line, from: hdu() };
      const what = pending.what;
      forgetPending();
      ctx.copied?.();
      status(`Copied ${what} to ${chosen.length} other file${chosen.length === 1 ? '' : 's'}: ${chosen.slice(0, 3).map((x) => x.o.label).join(', ')}${chosen.length > 3 ? ' …' : ''}. Undo undoes it in them too; Save saves them with this file. The files on disk are unchanged.`);
      render();
    };
    el.preview.querySelector('[data-act="apply"]')?.focus();
  }

  /** Undo ('undo') or redo ('redo') the last change to the header shown. */
  function history(dir) {
    const h = hdu();
    if (!h || view.compare || !ctx[dir]) return;
    if (!el.editor.hidden) closeEditor();
    el.preview.hidden = true;
    // A line copied from this header changed only the others: Undo takes it out of them (and Redo puts it back)
    if (linked?.line && linked.from === h && (dir === 'undo') !== !!linked.undone) {
      let n = 0;
      for (const o of linked.hdus) if (ctx.history?.(o)?.[dir] === linked.label && ctx[dir](o)) n++;
      linked.undone = dir === 'undo';
      pending = null;
      ctx.copied?.();
      status(`${dir === 'undo' ? 'Undid' : 'Redid'} ${linked.label} in ${n} other file${n === 1 ? '' : 's'}. The files on disk are unchanged.`);
      render();
      return;
    }
    const want = ctx.history?.(h)?.[dir] ?? null;
    const label = ctx[dir](h);
    if (!label) { status(dir === 'undo' ? 'Nothing to undo in this header.' : 'Nothing to redo in this header.'); return; }
    // A change copied to other files steps back (or forward) in them too
    let more = 0;
    if (want && linked?.label === want) for (const o of linked.hdus) if (ctx.history?.(o)?.[dir] === want && ctx[dir](o)) more++;
    pending = null;
    if (view.selected >= cards().length) view.selected = -1;
    const back = !hdu().edited ? ' The header is as read from the file again.' : '';
    status(`${dir === 'undo' ? 'Undid' : 'Redid'} ${label}${more ? ` in ${more + 1} files` : ''}.${back} The file on disk is unchanged.`);
    render();
  }

  function openEditor(mode) {
    const c = mode === 'edit' ? cards()[view.selected] : null;
    if (mode === 'edit' && (!c || protectedReason(c.keyword))) return;
    view.editing = { mode, index: view.selected };
    el.preview.hidden = true;
    el.edTitle.textContent = mode === 'edit' ? `Edit ${c.keyword || 'commentary'} card` : 'Add a card';
    const type = c ? valueType(c) : 'text';
    el.edType.value = type;
    el.edKeyword.value = c && !COMMENTARY.has(c.keyword) ? c.keyword : '';
    el.edValue.value = c ? (COMMENTARY.has(c.keyword) ? c.comment.replace(/^ /, '') : typeof c.value === 'boolean' ? (c.value ? 'T' : 'F') : String(c.value ?? '')) : '';
    el.edComment.value = c && !COMMENTARY.has(c.keyword) ? c.comment : '';
    el.edError.textContent = '';
    syncEditor();
    el.editor.hidden = false;
    (type === 'comment' || type === 'history' ? el.edValue : el.edKeyword).focus();
  }

  /** Hide the editor and give the keyboard back to the window (so Esc closes it). */
  function closeEditor() {
    el.editor.hidden = true;
    view.editing = null;
    el.search.focus();
  }

  function syncEditor() {
    const commentary = el.edType.value === 'comment' || el.edType.value === 'history';
    el.edKeyword.disabled = el.edComment.disabled = commentary;
    if (commentary) el.edKeyword.value = el.edType.value.toUpperCase();
    el.edValue.placeholder = { text: 'Text (without quotes)', number: 'A number, such as 42.57 or 1.2E-3', logical: 'T or F', comment: 'Comment text', history: 'History text' }[el.edType.value];
  }

  function applyEditor() {
    const { mode, index } = view.editing ?? {};
    const r = buildCard({ keyword: el.edKeyword.value, type: el.edType.value, value: el.edValue.value, comment: el.edComment.value });
    if (r.error) { el.edError.textContent = r.error; return; }
    const list = [...cards()];
    const k = r.card.keyword;
    if (!COMMENTARY.has(k)) {
      const dup = list.findIndex((c, i) => c.keyword === k && i !== (mode === 'edit' ? index : -1));
      if (dup >= 0) { el.edError.textContent = `${k} is already in the header (card ${dup + 1}); edit that card instead.`; return; }
    }
    const old = mode === 'edit' ? cards()[index] : null;
    if (mode === 'edit') { list[index] = r.card; view.selected = index; }
    else {
      const at = view.selected >= 0 ? view.selected + 1 : list.length;
      list.splice(at, 0, r.card);
      view.selected = at;
    }
    closeEditor();
    const name = k || 'a commentary card';
    const label = mode === 'edit' ? `changing ${name}` : `adding ${name}`;
    // Copy to other files: the same card, replaced where a file has it and added where it does not
    remember(label, list, (cs) => cardsWithSet(cs, r.card, old ? { oldKeyword: old.keyword, match: COMMENTARY.has(old.keyword) ? old.raw : null } : {}));
    apply(list, `${mode === 'edit' ? `Changed ${k || 'the card'}` : `Added ${k}`}.${copyHint()}`, label);
  }

  function deleteSelected() {
    const c = cards()[view.selected];
    if (!c || protectedReason(c.keyword)) return;
    if (!view.deleteArmed) {
      view.deleteArmed = setTimeout(() => { view.deleteArmed = 0; updateButtons(); }, 3000);
      el.del.textContent = 'Delete?';
      status(`Click Delete? again within 3 seconds to delete ${c.keyword || 'this commentary card'}.`);
      return;
    }
    clearTimeout(view.deleteArmed); view.deleteArmed = 0;
    const list = cards().filter((_, i) => i !== view.selected);
    view.selected = Math.min(view.selected, list.length - 1);
    const label = `deleting ${c.keyword || 'a commentary card'}`;
    remember(label, list, (cs) => cardsWithout(cs, c));
    apply(list, `Deleted ${c.keyword || 'a commentary card'}.${copyHint()}`, label);
  }

  /** Cards with degree keyword changes made, and a HISTORY card saying so. */
  function withDegrees(cardsIn, chosen) {
    const list = [...cardsIn];
    for (const c of chosen) {
      const card = parseCard(formatCard(c.keyword, c.value, c.comment));
      if (c.action === 'replace') list[list.findIndex((x) => x.keyword === c.keyword)] = card;
      else {
        // Next to the keyword it came from
        let at = list.findIndex((x) => x.keyword === c.from);
        at = at < 0 ? list.length : at + 1;
        while (at < list.length && /^(OBSGEO-|RA_PNT|DEC_PNT)/.test(list[at].keyword)) at++;
        list.splice(at, 0, card);
      }
    }
    list.push(parseCard(formatCard('HISTORY', undefined, `Mira MX Spec: degree keywords ${chosen.map((c) => c.keyword).join(', ')}`.slice(0, 72))));
    return list;
  }

  /** Show the degree keywords that would be added or replaced, to apply or cancel. */
  function previewDegrees() {
    const h = hdu();
    const { changes, skipped } = degreeKeywordChanges(h.header);
    el.editor.hidden = true;
    const val = (v) => esc(typeof v === 'string' ? `'${v}'` : String(v));
    el.preview.innerHTML = `<h3>Add degree keywords</h3>` +
      (changes.length
        ? `<p class="panel-hint">Degree versions of the header’s sexagesimal angles, under standard names: OBSGEO-B, OBSGEO-L and OBSGEO-H (FITS standard) and RA_PNT, DEC_PNT (HEASARC convention; FITS records sky positions only through a WCS).</p>` +
          `<ul class="deg-list">${changes.map((c, i) => `<li><label><input type="checkbox" data-c="${i}" checked> <b>${c.action === 'add' ? 'Add' : 'Replace'} ${esc(c.keyword)}</b> = ${c.value}${c.action === 'replace' ? ` (was ${val(c.old)})` : ''} <span class="deg-from">from ${esc(c.from)}</span></label></li>`).join('')}</ul>`
        : '<p>No sexagesimal angle keywords to convert.</p>') +
      (skipped.length ? `<ul class="deg-skipped">${skipped.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : '') +
      `<div class="deg-buttons"><button type="button" class="btn small" data-act="cancel">${changes.length ? 'Cancel' : 'Close'}</button>${changes.length ? '<button type="button" class="btn small primary" data-act="apply">Apply</button>' : ''}</div>`;
    el.preview.hidden = false;
    el.preview.onclick = (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'cancel') { el.preview.hidden = true; return; }
      if (act !== 'apply') return;
      const chosen = changes.filter((_, i) => el.preview.querySelector(`[data-c="${i}"]`)?.checked);
      if (!chosen.length) { el.preview.hidden = true; return; }
      const list = withDegrees(cards(), chosen);
      el.preview.hidden = true;
      // Copy to other files: each file's own degree keywords (from its own angles), for the keywords chosen
      const keys = new Set(chosen.map((c) => c.keyword));
      remember('adding degree keywords', list, (cs, header) => {
        const mine = degreeKeywordChanges(header).changes.filter((c) => keys.has(c.keyword));
        return mine.length ? { cards: withDegrees(cs, mine), how: 'changed' } : { how: 'skipped', why: 'it has no such angles' };
      }, { own: true });
      apply(list, `Added degree keywords ${chosen.map((c) => c.keyword).join(', ')}.${copyHint()}`, 'adding degree keywords');
    };
  }

  async function saveText() {
    const cur = ctx.current();
    const base = (cur.fileName || 'header').replace(/\.(fits?|fts)(\.(gz|fz))?$/i, '').replace(/\.(tiff?|png|ser|avi|xisf|dng|cr2|nef|nrw|arw)$/i, '');
    const text = view.check ? checkText(checkResult()) : `${cur.hdu.header.toString()}\nEND\n`;
    const { ok, message } = await ctx.offerFile(`${base}-hdu${cur.hdu.index}-header${view.check ? '-checked' : ''}.txt`, new Blob([text], { type: 'text/plain' }));
    status(message, ok === false);
  }

  async function copyText(text, what) {
    try { await navigator.clipboard.writeText(text); status(`${what} copied to the clipboard`); }
    catch { getSelection().selectAllChildren(el.text); status(`${what}: select it and press Ctrl+C to copy`); }
  }

  // ---------------------------------------------------------- events

  el.search.addEventListener('input', render);
  el.check.addEventListener('click', () => { view.check = !view.check; view.show = 'all'; render(); });
  el.checkBar.addEventListener('click', (e) => {
    const b = e.target.closest('.kw-chip');
    if (!b) return;
    view.show = b.dataset.show === view.show ? 'all' : b.dataset.show;
    render();
  });
  el.copy.addEventListener('click', () => copyText(view.check ? checkText(checkResult()) : hdu().header.toString(), 'Header'));
  el.copyLine.addEventListener('click', () => { const c = cards()[view.selected]; if (c) copyText(c.raw.split('\n').map((l) => l.replace(/\s+$/, '')).join('\n'), c.keyword || 'Card'); });
  el.text.addEventListener('click', (e) => {
    const row = e.target.closest('.hdr-card');
    if (!row) return;
    view.selected = Number(row.dataset.i);
    picked = true;
    for (const r of el.text.querySelectorAll('.hdr-card.selected')) r.classList.remove('selected');
    row.classList.add('selected');
    updateButtons();
  });
  el.text.addEventListener('dblclick', (e) => { if (e.target.closest('.hdr-card')) openEditor('edit'); });
  el.add.addEventListener('click', () => openEditor('add'));
  el.edit.addEventListener('click', () => openEditor('edit'));
  el.del.addEventListener('click', deleteSelected);
  el.degrees.addEventListener('click', previewDegrees);
  el.compare.addEventListener('click', () => { view.compare = !view.compare; el.editor.hidden = el.preview.hidden = true; render(); });
  el.compareWith.addEventListener('change', render);
  el.compareOnly.addEventListener('change', render);
  el.saveText.addEventListener('click', saveText);
  el.saveFits.addEventListener('click', () => ctx.saveFits?.());
  el.edType.addEventListener('change', syncEditor);
  el.edApply.addEventListener('click', applyEditor);
  el.edCancel.addEventListener('click', closeEditor);
  el.editor.addEventListener('keydown', (e) => {
    if (el.editor.hidden) return;
    if (e.key === 'Enter') { e.preventDefault(); applyEditor(); }
    // Esc leaves the editor first; a second Esc closes the window
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEditor(); }
  });

  function step(dir) {
    if (!ctx.step) return;
    if (!el.editor.hidden) closeEditor();
    view.selected = -1;
    pending = null; el.preview.hidden = true;
    ctx.step(dir);
    render();
  }
  el.prev.addEventListener('click', () => step(-1));
  el.next.addEventListener('click', () => step(1));
  el.toAll?.addEventListener('click', copyPreview);
  el.undo.addEventListener('click', () => history('undo'));
  el.redo.addEventListener('click', () => history('redo'));
  // Ctrl+Z, Ctrl+Y (and Ctrl+Shift+Z). In the card editor, and in the search
  // box once something is typed there, they undo the typing instead
  // (on the document: a button that becomes disabled when clicked drops the focus out of the window)
  document.addEventListener('keydown', (e) => {
    if (!el.dialog.open || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k !== 'z' && k !== 'y') return;
    if (el.editor.contains(e.target) || (e.target === el.search && el.search.value)) return;
    e.preventDefault();
    history(k === 'y' || e.shiftKey ? 'redo' : 'undo');
  });

  return {
    show() { this.open(); },
    open() {
      if (!hdu()) return;
      el.search.value = '';
      view.selected = -1; view.compare = false;
      if (pending && pending.hdu !== hdu()) pending = null;
      el.editor.hidden = el.preview.hidden = true;
      render();
      el.dialog.showModal();
      el.search.focus();
    },
    /** Show the header again (after it changed, or another file was shown). */
    refresh() { if (el.dialog.open) render(); },
    /** The headers Copy to other files has changed (Save saves those still unsaved with the file shown). */
    copiedTo: () => [...copied],
  };
}
