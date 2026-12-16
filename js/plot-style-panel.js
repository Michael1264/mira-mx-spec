/**
 * The Plot style window: one window for every graph's style (line, symbols, error bars) and the White background
 * of PNGs and prints. A window that draws graphs opens it with its own style; each change is drawn at once.
 */
import { LINE_TYPES, LINE_WIDTHS, SYMBOLS, SYMBOL_SIZES, normalizeStyle } from './plot-style.js';

/**
 * Hidden groups (caps false) are the parts a graph does not draw: the planner draws only its curves' thickness, the
 * image quality window only uses White background.
 * @param {{white: () => boolean, useForAll: (style: object) => void}} ctx  (White background is a .graph-white box:
 *   app.js keeps every such box and the setting in step)
 */
export function initPlotStyleDialog(ctx) {
  const $ = (id) => document.getElementById(id);
  const el = {
    dlg: $('plotStyleDialog'), sub: $('psSub'), note: $('psNote'),
    line: $('psLine'), width: $('psWidth'), fill: $('psFill'), symbol: $('psSymbol'), size: $('psSize'), filled: $('psFilled'), errors: $('psErrors'), errorsRow: $('psErrorsRow'),
    white: $('psWhite'), lineGroup: $('psLineGroup'), symbolGroup: $('psSymbolGroup'),
  };
  for (const [k, v] of Object.entries(LINE_TYPES)) el.line.add(new Option(v, k));
  for (const w of LINE_WIDTHS) el.width.add(new Option(`${w} px`, String(w)));
  for (const [k, v] of Object.entries(SYMBOLS)) el.symbol.add(new Option(v, k));
  for (const z of SYMBOL_SIZES) el.size.add(new Option(z === 'auto' ? 'Auto' : `${z} px`, String(z)));
  let owner = null;

  const show = () => {
    const s = normalizeStyle(owner.get(), owner.defaults);
    el.line.value = s.line; el.width.value = String(s.width); el.fill.checked = s.fill;
    el.symbol.value = s.symbol; el.size.value = String(s.size); el.filled.checked = s.filled; el.errors.checked = s.errors;
    el.white.checked = ctx.white();
    const caps = { line: true, lineType: true, fill: true, symbols: true, errors: false, ...owner.caps };
    el.lineGroup.hidden = !caps.line;
    el.line.closest('label').hidden = !caps.lineType;
    el.fill.closest('label').hidden = !caps.fill;
    el.symbolGroup.hidden = !caps.symbols;
    el.errorsRow.hidden = !caps.errors;
    $('psReset').hidden = $('psAll').hidden = !caps.line && !caps.symbols;
    if (owner.only) $('psAll').hidden = true; // (the one graph that has a style)
    el.width.disabled = caps.lineType && s.line === 'none';
    el.fill.disabled = s.line === 'none';
    el.size.disabled = el.filled.disabled = s.symbol === 'none';
    el.note.textContent = owner.note ?? '';
  };
  const read = () => normalizeStyle({
    line: el.line.value, width: el.width.value, fill: el.fill.checked, symbol: el.symbol.value,
    size: el.size.value === 'auto' ? 'auto' : Number(el.size.value), filled: el.filled.checked, errors: el.errors.checked,
  }, owner.defaults);
  const changed = () => { if (!owner) return; owner.set(read()); show(); };
  for (const k of ['line', 'width', 'fill', 'symbol', 'size', 'filled', 'errors']) el[k].addEventListener('change', changed);
  $('psReset').addEventListener('click', () => { if (!owner) return; owner.set(normalizeStyle(null, owner.defaults)); show(); });
  $('psAll').addEventListener('click', () => { if (!owner) return; ctx.useForAll(read()); show(); });
  $('psClose').addEventListener('click', () => el.dlg.close());

  return {
    /**
     * Open for one window's graph.
     * @param {{title: string, get: () => object, set: (style: object) => void, defaults?: object,
     *   caps?: {line?: boolean, lineType?: boolean, fill?: boolean, symbols?: boolean, errors?: boolean}, note?: string}} o
     */
    open(o) {
      owner = o; // (o.only: the one graph with a style, so Use for all plots is left out)
      el.sub.textContent = o.title;
      show();
      if (!el.dlg.open) el.dlg.showModal();
    },
    get openFor() { return el.dlg.open ? owner : null; },
  };
}
