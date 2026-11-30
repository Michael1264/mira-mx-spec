/**
 * Merge FITS dialog: every HDU of the files open in Mira (and of files added
 * here), plus each spectrum in the Spectra list as it is shown, in one list.
 * Check the HDUs to keep, drag them (or use ▲ ▼) into the order wanted, and
 * save them together as a new FITS file (fits-merge.js).
 */

import { parseFITS } from './fits-parser.js';
import { maybeDecompress } from './io.js';
import { mergeFITS, hduKind, canMerge, describeHDU, spectrumItems } from './fits-merge.js';

/**
 * @param {Object} ctx
 * @param {() => {name: string, buffer: ArrayBuffer, hdus: any[]}[]} ctx.openFiles  the open files, once each
 * @param {() => {key: object, name: string, points: number, note: string, fits: () => ArrayBuffer}[]} ctx.spectra
 *   the spectra in the Spectra list, as shown; fits() saves one as Save FITS does
 * @param {(name: string, blob: Blob) => Promise<string>} ctx.offerFile  save; resolves with a message
 */
export function initMergeDialog(ctx) {
  const $ = (id) => document.getElementById(id);
  const el = {
    dialog: $('mergeDialog'), summary: $('mergeSummary'), body: $('mergeTable').tBodies[0],
    files: $('mergeFiles'), all: $('mergeAll'), none: $('mergeNone'),
    emptyPrimary: $('mergeEmptyPrimary'), names: $('mergeNames'), name: $('mergeName'),
    plan: $('mergePlan'), save: $('mergeSave'), status: $('mergeStatus'),
  };

  /** The list, in order: {id, kind: 'hdu', file, hdu, use} or {id, kind: 'spectrum', spec, parts, use} */
  let items = [];
  const added = []; // files added in the dialog: {name, buffer, hdus}
  let seq = 0;

  const status = (text, kind = '') => { el.status.textContent = text; el.status.dataset.kind = kind; };

  /** Bring the list up to date with the open files, the added files and the spectra, keeping order and choices. */
  function sync() {
    const files = [...ctx.openFiles(), ...added];
    const buffers = new Set(files.map((f) => f.buffer));
    const specs = ctx.spectra?.() ?? [];
    const keys = new Map(specs.map((sp) => [sp.key, sp]));
    items = items.filter((it) => (it.kind === 'hdu' ? buffers.has(it.file.buffer) : keys.has(it.spec.key)));
    // A spectrum is saved again each time the window opens, as it is shown now
    for (const it of items) if (it.kind === 'spectrum') { it.spec = keys.get(it.spec.key); it.parts = null; }
    for (const f of files) {
      for (const hdu of f.hdus) {
        if (items.some((it) => it.kind === 'hdu' && it.file.buffer === f.buffer && it.hdu.index === hdu.index)) continue;
        // Header-only primary HDUs are offered but not checked
        items.push({ id: ++seq, kind: 'hdu', file: f, hdu, use: canMerge(hdu) && hduKind(hdu) !== 'empty' });
      }
    }
    // Spectra as shown are offered, not checked: the files already hold the data as read
    for (const sp of specs) {
      if (!items.some((it) => it.kind === 'spectrum' && it.spec.key === sp.key)) items.push({ id: ++seq, kind: 'spectrum', spec: sp, parts: null, use: false });
    }
  }

  /** A spectrum's HDUs (made when first needed). */
  function partsOf(it) {
    if (!it.parts) {
      const buffer = it.spec.fits();
      it.buffer = buffer;
      it.parts = spectrumItems(buffer, it.spec.name);
    }
    return it.parts;
  }
  /** How many HDUs an item becomes. */
  const size = (it) => (it.kind === 'spectrum' ? partsOf(it).length : 1);
  /** Is the first HDU an item writes an image (or header only), so it can be the primary HDU? */
  const startsAsImage = (it) => ['image', 'empty'].includes(hduKind(it.kind === 'spectrum' ? partsOf(it)[0].hdu : it.hdu));

  /** What each checked item becomes in the merged file (and whether an empty primary comes first). */
  function plan() {
    const chosen = items.filter((it) => it.use);
    const first = chosen[0];
    const firstImage = !!first && startsAsImage(first);
    const ownPrimary = !!first && (el.emptyPrimary.checked || !firstImage);
    const becomes = new Map();
    let n = ownPrimary ? 1 : 0;
    for (const it of chosen) {
      const k = size(it), at = n;
      n += k;
      const name = (i) => (i === 0 ? 'Primary HDU' : `Extension ${i}`);
      becomes.set(it.id, k === 1 ? name(at) : at === 0 ? `Primary HDU and Extension 1${k > 2 ? `–${k - 1}` : ''}` : `Extensions ${at}–${at + k - 1}`);
    }
    return { chosen, ownPrimary, becomes, forced: !!first && !firstImage };
  }

  function render() {
    const { becomes } = plan();
    const rows = items.map((it, i) => {
      const tr = document.createElement('tr');
      tr.dataset.id = String(it.id);
      const usable = it.kind === 'spectrum' || canMerge(it.hdu);
      tr.classList.toggle('off', !it.use);
      tr.classList.toggle('unusable', !usable);
      // Use
      const tdUse = document.createElement('td');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = it.use;
      box.disabled = !usable;
      box.setAttribute('aria-label', `Use ${label(it)}`);
      box.addEventListener('change', () => { it.use = box.checked; render(); });
      tdUse.append(box);
      // Move: drag grip, up, down
      const tdMove = document.createElement('td');
      const move = document.createElement('div');
      move.className = 'merge-move';
      const grip = document.createElement('span');
      grip.className = 'merge-grip';
      grip.textContent = '⠿';
      grip.title = 'Drag up or down to move';
      grip.addEventListener('pointerdown', (e) => startDrag(e, tr, it));
      const up = button('▲', `Move ${label(it)} up`, i === 0, () => moveItem(i, i - 1));
      const down = button('▼', `Move ${label(it)} down`, i === items.length - 1, () => moveItem(i, i + 1));
      move.append(grip, up, down);
      tdMove.append(move);
      // HDU, contents, becomes
      const tdName = document.createElement('td');
      const tdWhat = document.createElement('td');
      if (it.kind === 'spectrum') {
        tdName.append(text('Spectrum as shown: '), strong(it.spec.name));
        const parts = partsOf(it);
        tdWhat.textContent = `${parts.map((p) => describeHDU(p.hdu)).join(' + ')}${it.spec.note ? ` (${it.spec.note})` : ''}`;
      } else {
        const ext = it.hdu.index === 0 ? 'primary' : it.hdu.name ? it.hdu.name : '';
        tdName.append(span(it.file.name, 'merge-file'), text(` · HDU ${it.hdu.index}`), ...(ext ? [text(' · '), strong(ext)] : []), ...(it.hdu.edited ? [text(' (edited)')] : []));
        tdWhat.textContent = describeHDU(it.hdu) + (it.hdu.truncated ? ' — file cut short' : '');
      }
      const tdBecomes = document.createElement('td');
      tdBecomes.className = 'merge-becomes';
      tdBecomes.textContent = becomes.get(it.id) ?? '';
      tr.append(tdUse, tdMove, tdName, tdWhat, tdBecomes);
      tr.addEventListener('keydown', (e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const j = items.indexOf(it), k = e.key === 'ArrowUp' ? j - 1 : j + 1;
        if (k >= 0 && k < items.length) { moveItem(j, k); el.body.querySelector(`tr[data-id="${it.id}"] input`)?.focus(); }
      });
      return tr;
    });
    el.body.replaceChildren(...rows);
    if (!items.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.textContent = 'No HDUs yet: open FITS files in Mira, or use Add files….';
      tr.append(td);
      el.body.append(tr);
    }
    updatePlan();
  }

  function updatePlan() {
    const { chosen, ownPrimary, becomes, forced } = plan();
    const files = new Set(chosen.filter((it) => it.kind === 'hdu').map((it) => it.file.buffer)).size;
    const nSpec = chosen.filter((it) => it.kind === 'spectrum').length;
    el.summary.textContent = `${chosen.length} of ${items.length} chosen`;
    el.save.disabled = chosen.length === 0;
    if (!chosen.length) { el.plan.textContent = 'Check the HDUs to put in the new file.'; return; }
    const bytes = chosen.reduce((t, it) => t + (it.kind === 'hdu' ? it.hdu.dataBytes : partsOf(it).reduce((u, p) => u + p.hdu.dataBytes, 0)), 0);
    const total = chosen.reduce((t, it) => t + size(it), 0) + (ownPrimary ? 1 : 0);
    const from = [files ? `${files} file${files === 1 ? '' : 's'}` : '', nSpec ? `${nSpec} spectr${nSpec === 1 ? 'um' : 'a'} as shown` : ''].filter(Boolean).join(' and ');
    const lines = [`${total} HDU${total === 1 ? '' : 's'} from ${from}, about ${formatBytes(bytes)} of data.`];
    if (ownPrimary) lines.push(forced ? 'A header-only primary HDU comes first: the first HDU chosen is a table or a compressed image, which can only be an extension.' : 'A header-only primary HDU comes first.');
    else lines.push(`The primary HDU is ${label(chosen[0])}.`);
    el.plan.textContent = lines.join(' ');
    void becomes;
  }

  function label(it) {
    return it.kind === 'spectrum' ? `the spectrum ${it.spec.name} as shown` : `${it.file.name} HDU ${it.hdu.index}`;
  }

  function moveItem(from, to) {
    if (to < 0 || to >= items.length || from === to) return;
    const [it] = items.splice(from, 1);
    items.splice(to, 0, it);
    render();
  }

  /** Drag a row by its grip: it moves as the pointer passes the middle of the rows above or below. */
  function startDrag(e, tr, it) {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    tr.classList.add('dragging');
    const onMove = (ev) => {
      const rows = [...el.body.rows];
      const i = rows.indexOf(tr);
      const prev = rows[i - 1], next = rows[i + 1];
      // (the neighbor moves, not the dragged row: moving it would end the pointer capture)
      if (prev && ev.clientY < prev.getBoundingClientRect().top + prev.offsetHeight / 2) {
        el.body.insertBefore(prev, tr.nextSibling);
      } else if (next && ev.clientY > next.getBoundingClientRect().top + next.offsetHeight / 2) {
        el.body.insertBefore(next, tr);
      } else return;
      // Keep the list in the order shown
      const order = [...el.body.rows].map((r) => Number(r.dataset.id));
      items.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      const { becomes } = plan();
      for (const row of el.body.rows) row.cells[4].textContent = becomes.get(Number(row.dataset.id)) ?? '';
      const wrap = el.body.closest('.table-wrap');
      const r = tr.getBoundingClientRect(), w = wrap.getBoundingClientRect();
      if (r.top < w.top + 30) wrap.scrollTop -= 20; else if (r.bottom > w.bottom - 10) wrap.scrollTop += 20;
    };
    const onUp = () => {
      grip.removeEventListener('pointermove', onMove);
      grip.removeEventListener('pointerup', onUp);
      grip.removeEventListener('pointercancel', onUp);
      render();
      void it;
    };
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onUp);
  }

  /** The merged file, or null (with the reason shown). */
  function build() {
    const { chosen } = plan();
    try {
      const list = chosen.map((it) => (it.kind === 'spectrum'
        ? { kind: 'spectrum', buffer: (partsOf(it), it.buffer), name: it.spec.name }
        : { kind: 'hdu', buffer: it.file.buffer, hdu: it.hdu, hdus: it.file.hdus, fileName: it.file.name }));
      const out = mergeFITS(list, { emptyPrimary: el.emptyPrimary.checked, nameExtensions: el.names.checked });
      return { ...out, name: fileName() };
    } catch (err) {
      console.error(err);
      status(`Could not merge: ${err.message}`, 'error');
      return null;
    }
  }

  function fileName() {
    let n = el.name.value.trim().replace(/[\\/:*?"<>|]+/g, '_') || 'merged.fits';
    if (!/\.(fits?|fts)$/i.test(n)) n += '.fits';
    return n;
  }

  // ---------------------------------------------------------- events

  el.files.addEventListener('change', async () => {
    const list = [...el.files.files];
    el.files.value = '';
    for (const f of list) {
      try {
        status(`Reading ${f.name}…`);
        const buffer = await maybeDecompress(await f.arrayBuffer());
        added.push({ name: f.name, buffer, hdus: parseFITS(buffer).hdus });
      } catch (err) {
        status(`${f.name} could not be read: ${err.message}`, 'error');
        sync(); render();
        return;
      }
    }
    status(list.length ? `Added ${list.length} file${list.length === 1 ? '' : 's'}.` : '');
    sync(); render();
  });
  el.all.addEventListener('click', () => { for (const it of items) if (it.kind === 'spectrum' || canMerge(it.hdu)) it.use = true; render(); });
  el.none.addEventListener('click', () => { for (const it of items) it.use = false; render(); });
  el.emptyPrimary.addEventListener('change', render);
  el.names.addEventListener('change', updatePlan);
  el.save.addEventListener('click', async () => {
    const out = build();
    if (!out) return;
    const msg = await ctx.offerFile(out.name, new Blob([out.bytes], { type: 'application/fits' }));
    const ok = !/could not|failed|cancel/i.test(msg);
    if (ok) for (const it of plan().chosen) if (it.kind === 'spectrum') it.spec.saved?.();
    status([msg, ...out.notes].join(' '), ok ? 'ok' : '');
  });

  return {
    open() {
      sync();
      status('');
      render();
      el.dialog.showModal();
    },
  };
}

function button(textContent, title, disabled, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn small';
  b.textContent = textContent;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}
const text = (t) => document.createTextNode(t);
const strong = (t) => { const s = document.createElement('strong'); s.textContent = t; return s; };
const span = (t, cls) => { const s = document.createElement('span'); s.textContent = t; s.className = cls; return s; };
function formatBytes(n) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
