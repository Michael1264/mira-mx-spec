/**
 * Settings › Slit angle keywords: the keywords the slit's position angle is
 * read from (sky.js slitPaFromHeader), in the order they are tried, each with
 * how it is read and an offset; the user can change, add, remove and reorder
 * them. The column "In the open file" shows what each gives for the header of
 * the spectrum or frame shown, and which one is used.
 */

import { SLIT_PA_KINDS, DEFAULT_SLIT_PA_KEYS, checkSlitPaKeys, normalizeSlitKey, slitPaFromHeader } from './sky.js';

const $ = (id) => /** @type {any} */ (document.getElementById(id));

/**
 * @param {Object} ctx
 * @param {() => {key: string, kind: string, offset: number}[]} ctx.get   the list in the settings
 * @param {(keys: {key: string, kind: string, offset: number}[]) => void} ctx.set  keep a changed list (saved with the settings)
 * @param {() => ({get: (k: string) => any}|null)} ctx.currentHeader
 * @param {() => (number|null)} ctx.dispAxis   the dispersion axis of the frame shown, if any
 */
export function initSlitKeysPanel(ctx) {
  const el = { dlg: $('slitKeysDialog'), body: $('slitKeysTable').querySelector('tbody'), sub: $('slitKeysSub'), note: $('slitKeysNote'), add: $('slitKeysAdd'), defaults: $('slitKeysDefaults') };
  /** The rows as edited: keywords may be blank or half typed until they are kept. */
  let rows = [];

  /** The rows that are complete, as the settings keep them (null if one is not allowed). */
  const cleaned = () => checkSlitPaKeys(rows.filter((r) => r.kind === 'wcs' || normalizeSlitKey(r.key)).map((r) => ({ ...r, key: r.kind === 'wcs' ? 'WCS' : normalizeSlitKey(r.key) })));
  const keep = () => {
    const clean = cleaned();
    if (clean) ctx.set(clean);
    return clean;
  };

  function render() {
    const h = ctx.currentHeader();
    const used = h ? slitPaFromHeader(h, { keys: cleaned() ?? [], dispAxis: ctx.dispAxis() }) : null;
    el.body.replaceChildren(...rows.map((r, i) => {
      const tr = document.createElement('tr');
      const td = (child, cls = '') => { const c = document.createElement('td'); if (cls) c.className = cls; if (child) c.append(child); tr.append(c); return c; };
      td(document.createTextNode(String(i + 1)));
      const key = Object.assign(document.createElement('input'), { type: 'text', value: r.kind === 'wcs' ? 'WCS' : r.key, spellcheck: false, disabled: r.kind === 'wcs', title: 'The FITS keyword (ESO long keywords without HIERARCH)' });
      key.setAttribute('aria-label', `Keyword ${i + 1}`);
      key.addEventListener('change', () => { r.key = normalizeSlitKey(key.value); keep(); render(); });
      td(key);
      const kind = document.createElement('select');
      kind.setAttribute('aria-label', `How keyword ${i + 1} is read`);
      for (const [k, label] of Object.entries(SLIT_PA_KINDS)) kind.add(new Option(label, k));
      kind.value = r.kind;
      kind.addEventListener('change', () => { r.kind = kind.value; if (r.kind === 'wcs') { r.key = 'WCS'; r.offset = 0; } else if (r.key === 'WCS') r.key = ''; keep(); render(); });
      td(kind);
      const off = Object.assign(document.createElement('input'), { type: 'number', step: 'any', value: String(r.offset ?? 0), disabled: r.kind === 'wcs', title: 'Degrees added to the keyword\'s value (the instrument offset of a rotator angle)' });
      off.setAttribute('aria-label', `Offset of keyword ${i + 1}`);
      off.addEventListener('change', () => { const v = Number(off.value); r.offset = Number.isFinite(v) ? Math.max(-360, Math.min(360, v)) : 0; keep(); render(); });
      td(off);
      // What this row gives for the open file
      let found = '—';
      if (h && (r.kind === 'wcs' || normalizeSlitKey(r.key))) {
        const one = slitPaFromHeader(h, { keys: checkSlitPaKeys([{ ...r, key: r.kind === 'wcs' ? 'WCS' : normalizeSlitKey(r.key) }]) ?? [], dispAxis: ctx.dispAxis() });
        if (one) found = `${fmt(one.pa)}°${one.raw !== null && one.raw !== one.pa ? ` (value ${fmt(one.raw)})` : ''}`;
      }
      const isUsed = used && (r.kind === 'wcs' ? used.kind === 'wcs' : used.key === normalizeSlitKey(r.key) && used.kind === r.kind) && !rows.slice(0, i).some((q) => q.kind === r.kind && normalizeSlitKey(q.key) === normalizeSlitKey(r.key));
      td(document.createTextNode(isUsed ? `${found} ← used` : found), 'found');
      tr.classList.toggle('used', !!isUsed);
      const order = td(null, 'order');
      const btn = (text, label, disabled, fn) => { const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn small', textContent: text, title: label, disabled }); b.setAttribute('aria-label', `${label}: ${r.key || 'keyword'} ${i + 1}`); b.addEventListener('click', fn); order.append(b); };
      btn('↑', 'Try earlier', i === 0, () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; keep(); render(); });
      btn('↓', 'Try later', i === rows.length - 1, () => { [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; keep(); render(); });
      btn('✕', 'Remove', false, () => { rows.splice(i, 1); keep(); render(); });
      return tr;
    }));
    el.sub.textContent = `${rows.length} keyword${rows.length === 1 ? '' : 's'}, tried in order`;
    el.note.textContent = !h ? 'Open a spectrum or frame to see what each keyword gives for it.'
      : used ? `The open file's slit angle: ${fmt(used.pa)}° from ${used.key}${used.note ? ` (${used.note})` : ''}.`
        : 'The open file has none of these keywords: its slit angle must be typed on the Sky image tab.';
  }

  const fmt = (v) => String(Math.round(v * 100) / 100);

  el.add.addEventListener('click', () => {
    rows.push({ key: '', kind: 'sky', offset: 0 });
    render();
    el.body.querySelector('tr:last-child input[type="text"]')?.focus();
  });
  let armed = 0;
  el.defaults.addEventListener('click', () => {
    if (Date.now() - armed > 4000) { armed = Date.now(); el.note.textContent = 'Click Defaults again to return the list to the keywords Mira MX Spec starts with.'; return; }
    armed = 0;
    rows = structuredClone(DEFAULT_SLIT_PA_KEYS);
    keep(); render();
  });
  el.dlg.addEventListener('close', () => keep());

  return {
    open() {
      rows = structuredClone(ctx.get());
      render();
      if (!el.dlg.open) el.dlg.showModal();
    },
  };
}
