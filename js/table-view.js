/**
 * Table view: shows a FITS table HDU in place of the image.
 *
 *   Table mode — a scrolling grid (only the rows in view are built, so a
 *   million-row event list scrolls smoothly) with sticky column headings and
 *   units, click-to-sort, a row filter (table-expr.js), Copy and Save CSV,
 *   and a popup with the full values of an array cell.
 *   Plot mode — one column against another, or counts per bin of one
 *   column (a light curve or spectrum), or the values of an array column in
 *   one row (a spectrum stored as a vector, such as IUE's NET or FLUX, against
 *   its wavelengths), as a line, a step line (filled or not) or dots
 *   (plot-styles.js), with
 *   a linear or log Y axis; drag a box to zoom, along an axis's numbers or with the wheel to zoom one axis or
 *   both (plot-zoom.js), double-click to reset; Save PNG.
 *
 * The sidebar's Table section (index.html) picks the columns, the plot
 * style, and runs Make image (bin an event list into a picture) and Show on
 * image (mark a catalog's RA / Dec on the open image). app.js does what
 * those produce: opening the new image, drawing the marks.
 */

import { attachPlotZoom } from './plot-zoom.js';
import { formatCell, vectorAxes, qualityColumn, binEvents, binnedWCSCards, findXYColumns, findRaDecColumns, findPixelColumns, skyPositions } from './fits-table.js';
import { compileFilter } from './table-expr.js';
import { writeFITS } from './fits-writer.js';
import { PLOT_STYLES, DOT_SHAPES, plotStyleKey, dotSize, stepRuns, fillBase } from './plot-styles.js';

const ROW_H = 24;           // px, every grid row
const OVERSCAN = 12;        // extra rows built above and below the view
const MAX_DEFAULT_COLS = 40;
const COPY_LIMIT = 200000;  // rows copied to the clipboard at most
const PLOT_POINTS = 200000; // points drawn at most (evenly thinned beyond)
export const PRINT_ROWS_PER_PAGE = 40; // rows of the grid on a printed page, about
export const PRINT_ASK_PAGES = 50;     // a grid of more pages asks first
export const PRINT_FIRST_ROWS = 2000;  // what Print the first … rows prints
/** The plot's colors on paper. */
const PRINT_COLORS = { ink: '#111111', dim: '#555555', grid: '#d6d6d6', accent: '#1d4f91', bg: '#ffffff' };

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export class TableView {
  /**
   * @param {HTMLElement} host  the viewport: the table area is added to it
   * @param {{setStatus: (msg: string, err?: boolean) => void,
   *          offerFile: (name: string, blob: Blob) => Promise<{ok: boolean|null, message: string}>,
   *          openImage: (buffer: ArrayBuffer, name: string) => Promise<void>,
   *          showMarks: (marks: {label: string, kind: 'sky'|'pixel', ra?: Float64Array, dec?: Float64Array, x?: Float64Array, y?: Float64Array, columns: string}|null) => void}} ctx
   */
  constructor(host, ctx) {
    this.host = host;
    this.ctx = ctx;
    this.table = null;
    this.mode = 'table';
    this.visible = [];      // column indices shown in the grid
    this.sort = null;       // {col, dir: 1 | -1}
    this.filter = '';
    this.rows = null;       // Uint32Array of row numbers (filtered, sorted), or null for all in order
    this.plot = { x: -1, y: 'count', bin: '', style: 'line', ylog: false, zoom: null, vx: null, row: null };
    this._build();
  }

  get active() { return !!this.table; }
  get count() { return this.rows ? this.rows.length : this.table?.nrows ?? 0; }
  rowAt(k) { return this.rows ? this.rows[k] : k; }

  // ------------------------------------------------------------ building the DOM

  _build() {
    const area = this.area = el('div', 'table-area');
    area.hidden = true;
    area.innerHTML = `
      <div class="table-strip">
        <div class="table-title"><span class="table-name"></span><span class="table-sub"></span></div>
        <div class="segmented table-mode" role="radiogroup" aria-label="View">
          <button type="button" role="radio" data-mode="table">Table</button>
          <button type="button" role="radio" data-mode="plot">Plot</button>
        </div>
        <label class="table-filter" title="Rows to show, e.g. energy > 500 and ccd_id == 7 (and, or, not, == != < <= > >=, + − * /, 'text')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <span class="sr-only">Filter rows</span>
          <input type="text" class="mono" placeholder="Filter rows, e.g. energy > 500 and ccd_id == 7" spellcheck="false" autocomplete="off">
        </label>
        <span class="table-count mono"></span>
        <span class="plot-only plot-axes">
          <label>X <select class="plot-x"></select></label>
          <label>Y <select class="plot-y"></select></label>
          <label class="plot-row-field" title="The table row whose array is plotted (blank: the first row that passes the filter)">Row <input type="number" class="plot-row mono" min="1" step="1" placeholder="1"></label>
          <label class="plot-bin-field">Bin <input type="text" class="plot-bin mono" placeholder="auto" title="Bin width in X units (blank: about 200 bins)"></label>
        </span>
        <span class="table-spacer"></span>
        <span class="table-only">
          <button class="btn small table-copy" type="button" title="Copy the shown columns of the filtered rows as tab-separated text">Copy</button>
          <button class="btn small table-csv" type="button" title="Save the shown columns of the filtered rows as a CSV file">Save CSV…</button>
        </span>
        <span class="plot-only">
          <button class="btn small accent-outline table-make" type="button" title="Bin an event list's coordinates into an image">Make image…</button>
          <button class="btn small table-show" type="button">Show on image</button>
          <button class="btn small plot-png" type="button" title="Save the plot as a PNG picture">Save PNG…</button>
          <button class="btn small plot-pub" type="button" title="Open the plot in the Publication plot window, for a paper or a slide: labeled axes, ticks on all sides, a journal's lettering and size (Save SVG, Save PNG, Print)">Publication plot…</button>
        </span>
        <button class="btn small table-print" type="button" title="Print the plot, or the rows shown (Ctrl+P); the print dialog can also save a PDF">Print…</button>
      </div>
      <div class="table-grid-wrap table-only" tabindex="0" aria-label="Table rows">
        <table class="table-grid mono"><thead><tr></tr></thead><tbody></tbody></table>
      </div>
      <div class="table-plot-wrap plot-only">
        <canvas class="table-plot" role="img"></canvas>
        <div class="plot-zoom-box" hidden></div>
      </div>
      <div class="table-popup" hidden role="dialog" aria-label="Cell values">
        <div class="table-popup-head"><span class="table-popup-title"></span><button class="btn icon table-popup-close" type="button" aria-label="Close">✕</button></div>
        <div class="table-popup-sub"></div>
        <pre class="table-popup-body mono"></pre>
      </div>
      <dialog class="header-dialog make-dialog" aria-label="Make image from events">
        <form method="dialog" class="dialog-head"><h2>Make image from events</h2><span class="dialog-sub"></span><button class="btn icon" value="close" aria-label="Close">✕</button></form>
        <div class="make-body">
          <div class="make-grid">
            <label class="field"><span>X column</span><select class="make-x"></select></label>
            <label class="field"><span>Y column</span><select class="make-y"></select></label>
            <label class="field"><span>Bin (pixels)</span><select class="make-bin"><option>1</option><option selected>2</option><option>4</option><option>8</option><option>16</option><option>32</option></select></label>
            <label class="field"><span>Rows</span><select class="make-rows"></select></label>
          </div>
          <p class="panel-hint make-note">Counts the events in each bin. The image gets a WCS from the columns' TCRVL/TCDLT keywords and opens in the Images list.</p>
          <div class="make-actions"><button class="btn make-cancel" type="button">Cancel</button><button class="btn primary make-go" type="button">Make image</button></div>
        </div>
      </dialog>
      <dialog class="header-dialog print-ask-dialog" aria-label="Print the table">
        <form method="dialog" class="dialog-head"><h2>Print the table</h2><span class="dialog-sub"></span><button class="btn icon" value="cancel" aria-label="Close">✕</button></form>
        <div class="print-ask-body">
          <p class="print-ask-text"></p>
          <div class="print-ask-actions">
            <button class="btn" type="button" data-print="cancel">Cancel</button>
            <button class="btn" type="button" data-print="first"></button>
            <button class="btn primary" type="button" data-print="all">Print all</button>
          </div>
        </div>
      </dialog>`;
    this.host.append(area);
    const q = (s) => area.querySelector(s);
    this.els = {
      name: q('.table-name'), sub: q('.table-sub'), count: q('.table-count'), filter: q('.table-filter input'),
      modeBtns: [...area.querySelectorAll('.table-mode button')],
      gridWrap: q('.table-grid-wrap'), head: q('thead tr'), body: q('tbody'),
      plotWrap: q('.table-plot-wrap'), canvas: q('.table-plot'), zoomBox: q('.plot-zoom-box'),
      plotX: q('.plot-x'), plotY: q('.plot-y'), plotBin: q('.plot-bin'), binField: q('.plot-bin-field'),
      plotRow: q('.plot-row'), rowField: q('.plot-row-field'),
      popup: q('.table-popup'), popTitle: q('.table-popup-title'), popSub: q('.table-popup-sub'), popBody: q('.table-popup-body'),
      make: q('.make-dialog'), makeX: q('.make-x'), makeY: q('.make-y'), makeBin: q('.make-bin'), makeRows: q('.make-rows'), makeSub: q('.make-dialog .dialog-sub'),
      showBtn: q('.table-show'), makeBtn: q('.table-make'),
    };
    const E = this.els;
    E.modeBtns.forEach((b) => b.addEventListener('click', () => this.setMode(b.dataset.mode)));
    let filterTimer = 0;
    E.filter.addEventListener('input', () => { clearTimeout(filterTimer); filterTimer = setTimeout(() => this.setFilter(E.filter.value), 350); });
    E.filter.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(filterTimer); this.setFilter(E.filter.value); } e.stopPropagation(); });
    E.gridWrap.addEventListener('scroll', () => this._scheduleRows());
    new ResizeObserver(() => { if (this.active) { this._scheduleRows(); if (this.mode === 'plot') this.drawPlot(); } }).observe(E.gridWrap);
    new ResizeObserver(() => { if (this.active && this.mode === 'plot') this.drawPlot(); }).observe(E.plotWrap);
    E.gridWrap.addEventListener('keydown', (e) => this._gridKeys(e));
    q('.table-copy').addEventListener('click', () => this.copyRows());
    q('.table-csv').addEventListener('click', () => this.saveCSV());
    q('.plot-png').addEventListener('click', () => this.savePNG());
    q('.plot-pub').addEventListener('click', () => { if (this.mode !== 'plot') this.setMode('plot'); this.ctx.openPub?.(this.pubSpec()); });
    q('.table-print').addEventListener('click', () => this.print());
    E.ask = q('.print-ask-dialog');
    E.ask.addEventListener('click', (e) => {
      const b = e.target.closest('[data-print]');
      if (b) { E.ask.close(); this._askChoice?.(b.dataset.print); this._askChoice = null; }
    });
    E.ask.addEventListener('close', () => { this._askChoice?.('cancel'); this._askChoice = null; });
    q('.table-popup-close').addEventListener('click', () => { E.popup.hidden = true; });
    E.plotX.addEventListener('change', () => {
      const v = E.plotX.value;
      if (v.startsWith('v:')) this.plot.vx = v.slice(2); else this.plot.x = Number(v);
      this.plot.zoom = null; this.drawPlot();
    });
    E.plotY.addEventListener('change', () => {
      this.plot.y = E.plotY.value === 'count' ? 'count' : Number(E.plotY.value);
      this.plot.zoom = null; this._fillPlotX(); this._syncPlotControls(); this.drawPlot();
    });
    E.plotRow.addEventListener('change', () => {
      const n = Math.round(Number(E.plotRow.value));
      this.plot.row = E.plotRow.value.trim() === '' || !(n >= 1) ? null : Math.min(n, this.table?.nrows ?? 1) - 1;
      this.plot.zoom = null; this.drawPlot();
    });
    E.plotRow.addEventListener('keydown', (e) => e.stopPropagation());
    E.plotBin.addEventListener('change', () => { this.plot.bin = E.plotBin.value.trim(); this.drawPlot(); });
    E.plotBin.addEventListener('keydown', (e) => e.stopPropagation());
    E.makeBtn.addEventListener('click', () => this.openMakeImage());
    E.showBtn.addEventListener('click', () => this.showOnImage());
    q('.make-cancel').addEventListener('click', () => E.make.close());
    q('.make-go').addEventListener('click', () => this.makeImage());
    this._attachPlotZoom();
    // Sidebar Table section (in index.html)
    $('tableColsAll')?.addEventListener('click', () => this.setVisible(this.table ? this.table.columns.map((c) => c.index) : []));
    $('tableColsNone')?.addEventListener('click', () => this.setVisible([]));
    $('tablePlotStyle')?.addEventListener('change', (e) => { this.plot.style = plotStyleKey(e.target.value); this._syncDotFields(); this.drawPlot(); });
    for (const id of ['tableDotShape', 'tableDotSize']) $(id)?.addEventListener('change', () => this.drawPlot());
    $('tablePlotYlog')?.addEventListener('change', (e) => { this.plot.ylog = e.target.value === 'log'; this.drawPlot(); });
    $('tableSkipFlagged')?.addEventListener('change', () => { this.plot.zoom = null; this.drawPlot(); });
    $('tableMakeBtn')?.addEventListener('click', () => this.openMakeImage());
    $('tableShowBtn')?.addEventListener('click', () => this.showOnImage());
    $('tableClearMarks')?.addEventListener('click', () => { this.ctx.showMarks(null); this.ctx.setStatus('Table marks cleared'); });
  }

  // ------------------------------------------------------------ showing a table

  /** Show a table (or null to hide the table area). */
  show(table, { fileName = '' } = {}) {
    this.table = table;
    this.area.hidden = !table;
    this.els.popup.hidden = true;
    const panel = $('tablePanel');
    if (panel) panel.hidden = !table;
    if (!table) {
      // Let go of the table and everything worked out from it, so its memory is freed
      this.rows = null; this.sort = null; this.filter = ''; this.plot = { x: -1, y: 'count', bin: '', style: 'line', ylog: false, zoom: null, vx: null, row: null };
      this._vaxes = null; this._qcol = null;
      this.xy = null; this.radec = null; this.pix = null; this.visible = [];
      return;
    }
    this.fileName = fileName;
    this.sort = null;
    this.filter = '';
    this.rows = null;
    this.els.filter.value = '';
    this.els.filter.classList.remove('bad');
    // Columns shown at first: all of them, up to a sensible number
    this.visible = table.columns.slice(0, MAX_DEFAULT_COLS).map((c) => c.index);
    const xy = findXYColumns(table);
    const numeric = table.columns.filter((c) => c.numeric);
    const time = numeric.find((c) => /^time$/i.test(c.name));
    // A table of a few rows holding arrays (spectra) plots its first array, a calibrated flux if there is one
    const vectors = table.columns.filter((c) => c.vector);
    const vy = vectors.length && (table.nrows <= 20 || !numeric.length) ? (vectors.find((c) => /^flux$/i.test(c.name)) ?? vectors[0]) : null;
    this.plot = { x: (time ?? numeric[0])?.index ?? -1, y: vy ? vy.index : 'count', bin: '', style: plotStyleKey($('tablePlotStyle')?.value ?? 'line'), ylog: $('tablePlotYlog')?.value === 'log', zoom: null, vx: null, row: null };
    this.xy = xy;
    this.radec = findRaDecColumns(table);
    this.els.name.textContent = table.name;
    this.els.sub.textContent = `${table.kind === 'ascii' ? 'TABLE' : 'BINTABLE'} · HDU ${table.hdu.index} · ${table.columns.length} column${table.columns.length === 1 ? '' : 's'}`;
    this._fillPlotSelects();
    this._fillColumnPanel();
    this.pix = findPixelColumns(table);
    this._fillMarkFields();
    this.els.showBtn.disabled = !this.radec && !this.pix;
    this.els.showBtn.title = this.radec || this.pix ? 'Mark each row’s position on the image (Mark by, in the Table section, chooses the columns)' : 'Needs RA and Dec columns, or X and Y pixel columns';
    this.els.makeBtn.disabled = numeric.length < 2;
    if ($('tableShowBtn')) { $('tableShowBtn').disabled = this.els.showBtn.disabled; $('tableShowBtn').title = this.els.showBtn.title; }
    if ($('tableMakeBtn')) $('tableMakeBtn').disabled = this.els.makeBtn.disabled;
    this.els.body.replaceChildren(); // no rows left over from the previous table
    this.setMode(this.mode);
    this._renderHead();
    this.els.gridWrap.scrollTop = 0;
    this._updateCount();
    this._renderRows();
  }

  setMode(mode) {
    this.mode = mode === 'plot' ? 'plot' : 'table';
    this.area.classList.toggle('plotting', this.mode === 'plot');
    this.els.modeBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === this.mode)));
    for (const id of ['tablePlotFields']) { const e = $(id); if (e) e.hidden = this.mode !== 'plot'; }
    if (this.mode === 'plot') requestAnimationFrame(() => this.drawPlot());
    else this._scheduleRows();
    this.ctx.modeChanged?.(this.mode);
  }

  setVisible(list) {
    this.visible = [...new Set(list)].sort((a, b) => a - b);
    this._fillColumnPanel();
    this._renderHead();
    this._renderRows();
  }

  _fillColumnPanel() {
    const box = $('tableColumns');
    if (!box || !this.table) return;
    const on = new Set(this.visible);
    box.replaceChildren(...this.table.columns.map((c) => {
      const lab = el('label', 'table-col-check');
      lab.title = `${c.name}${c.unit ? ` [${c.unit}]` : ''} · ${c.tform}${c.isArray ? ' (array)' : ''}`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = on.has(c.index);
      cb.addEventListener('change', () => this.setVisible(cb.checked ? [...this.visible, c.index] : this.visible.filter((i) => i !== c.index)));
      lab.append(cb, el('span', 'mono', c.name));
      return lab;
    }));
    const shown = $('tableColsShown');
    if (shown) shown.textContent = `${this.visible.length} of ${this.table.columns.length} shown`;
  }

  // ------------------------------------------------------------ filter and sort

  /** Value getter for a column, for filtering and sorting. */
  _getter(c) {
    const t = this.table;
    const nums = t.numbers(c.index);
    if (nums) return (r) => nums[r];
    const strs = t.strings(c.index);
    if (strs) return (r) => strs[r];
    return (r) => t.cell(r, c.index);
  }

  setFilter(src) {
    if (!this.table) return;
    src = String(src ?? '').trim();
    const t = this.table;
    const t0 = performance.now();
    let test;
    try {
      ({ test } = compileFilter(src, (name) => {
        const c = t.column(name);
        return c ? { name: c.name, get: this._getter(c) } : null;
      }));
    } catch (err) {
      this.els.filter.classList.add('bad');
      this.els.filter.title = err.message;
      this.ctx.setStatus(`Filter: ${err.message}`, true);
      return;
    }
    this.els.filter.classList.remove('bad');
    this.els.filter.title = '';
    this.filter = src;
    let rows = null;
    if (src) {
      const keep = new Uint32Array(t.nrows);
      let n = 0;
      for (let r = 0; r < t.nrows; r++) if (test(r)) keep[n++] = r;
      rows = keep.slice(0, n);
    }
    this.rows = rows;
    if (this.sort) this._applySort(); // keeps the chosen order
    this.plot.zoom = null;
    this._updateCount();
    this.els.gridWrap.scrollTop = 0;
    this._renderRows();
    if (this.mode === 'plot') this.drawPlot();
    const ms = Math.round(performance.now() - t0);
    this.ctx.setStatus(src ? `Filter: ${this.count.toLocaleString()} of ${t.nrows.toLocaleString()} rows match (${ms} ms)` : 'Filter cleared: all rows shown');
  }

  sortBy(colIndex) {
    const c = this.table.columns[colIndex];
    if (!c || (c.isArray && c.code !== 'A') || c.type === 'complex' || c.type === 'bits') {
      this.ctx.setStatus(`${c?.name ?? 'This column'} can't be sorted (arrays and complex values have no single order)`);
      return;
    }
    this.sort = this.sort?.col === colIndex ? (this.sort.dir === 1 ? { col: colIndex, dir: -1 } : null) : { col: colIndex, dir: 1 };
    const t0 = performance.now();
    if (this.sort) this._applySort();
    else if (this.filter) { this.setFilter(this.filter); return; } // back to file order
    else this.rows = null;
    this._renderHead();
    this._renderRows();
    if (this.mode === 'plot') this.drawPlot();
    this.ctx.setStatus(this.sort ? `Sorted by ${c.name}, ${this.sort.dir === 1 ? 'ascending' : 'descending'} (${Math.round(performance.now() - t0)} ms)` : 'Back to file order');
  }

  _applySort() {
    const t = this.table, { col, dir } = this.sort;
    const c = t.columns[col];
    const rows = this.rows ? Uint32Array.from(this.rows) : Uint32Array.from({ length: t.nrows }, (_, i) => i);
    const nums = t.numbers(col);
    if (nums) {
      // Blanks (NaN) go last either way
      rows.sort((a, b) => {
        const x = nums[a], y = nums[b];
        if (x !== x) return y !== y ? a - b : 1;
        if (y !== y) return -1;
        return x === y ? a - b : (x < y ? -dir : dir);
      });
    } else {
      const get = this._getter(c);
      const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      rows.sort((a, b) => (coll.compare(String(get(a) ?? ''), String(get(b) ?? '')) * dir) || a - b);
    }
    this.rows = rows;
  }

  _updateCount() {
    const t = this.table;
    const all = t.nrows.toLocaleString();
    this.els.count.innerHTML = '';
    if (this.rows && this.filter) {
      this.els.count.append(`${all} rows · `, el('span', 'accent-text', `${this.count.toLocaleString()} shown`));
    } else {
      this.els.count.textContent = `${all} row${t.nrows === 1 ? '' : 's'}${t.truncated ? ' (file cut short)' : ''}`;
    }
  }

  // ------------------------------------------------------------ the grid

  _renderHead() {
    const t = this.table;
    const cells = [el('th', 'row-num', '#')];
    for (const i of this.visible) {
      const c = t.columns[i];
      const th = el('th');
      th.scope = 'col';
      const sorted = this.sort?.col === i;
      const name = el('span', 'col-name', `${c.name}${sorted ? (this.sort.dir === 1 ? ' ▲' : ' ▼') : ''}`);
      th.append(name, el('span', 'col-unit', c.unit || (c.isArray ? c.tform : ' ')));
      th.title = `${c.name}${c.unit ? ` [${c.unit}]` : ''} · ${c.tform} · click to sort`;
      th.classList.toggle('sorted', sorted);
      th.tabIndex = 0;
      th.addEventListener('click', () => this.sortBy(i));
      th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); this.sortBy(i); } });
      if (sorted) th.setAttribute('aria-sort', this.sort.dir === 1 ? 'ascending' : 'descending');
      cells.push(th);
    }
    this.els.head.replaceChildren(...cells);
  }

  _scheduleRows() {
    if (this._rowFrame || !this.active) return;
    this._rowFrame = requestAnimationFrame(() => { this._rowFrame = 0; this._renderRows(); });
  }

  /** Build only the rows in view, with spacers standing in for the rest. */
  _renderRows() {
    if (!this.active || this.mode !== 'table') return;
    const wrap = this.els.gridWrap, n = this.count;
    const headH = this.els.head.parentElement.offsetHeight || 36;
    const first = Math.max(0, Math.floor((wrap.scrollTop - headH) / ROW_H) - OVERSCAN);
    const last = Math.min(n, Math.ceil((wrap.scrollTop + wrap.clientHeight) / ROW_H) + OVERSCAN);
    const cols = this.visible.length + 1;
    const spacer = (h) => { const tr = el('tr', 'spacer'); const td = el('td'); td.colSpan = cols; td.style.height = `${h}px`; tr.append(td); return tr; };
    const out = [spacer(first * ROW_H)];
    const t = this.table;
    for (let k = first; k < last; k++) {
      const r = this.rowAt(k);
      const tr = el('tr');
      tr.append(el('td', 'row-num', String(r + 1)));
      for (const i of this.visible) {
        const c = t.columns[i];
        const v = t.cell(r, i);
        const td = el('td');
        const text = formatCell(v, c);
        if ((Array.isArray(v) && c.type !== 'bits' && v.length > 1) || (Array.isArray(v) && c.type === 'bits' && v.length > 16)) {
          const b = el('button', 'cell-array', text);
          b.type = 'button';
          b.title = `${c.name}, row ${r + 1}: ${v.length} values — click for all of them`;
          b.addEventListener('click', (e) => this._openCell(r, i, e));
          td.append(b);
        } else {
          td.textContent = text;
          if (c.type === 'text' || c.type === 'logical') td.className = 'text';
          if (v === null) { td.className = 'blank'; td.title = 'blank (TNULL)'; }
        }
        tr.append(td);
      }
      out.push(tr);
    }
    out.push(spacer(Math.max(0, (n - last) * ROW_H)));
    this.els.body.replaceChildren(...out);
    if (!n) {
      const tr = el('tr'); const td = el('td', 'empty', this.filter ? 'No rows match the filter' : 'This table has no rows');
      td.colSpan = cols; tr.append(td);
      this.els.body.replaceChildren(tr);
    }
  }

  _gridKeys(e) {
    const w = this.els.gridWrap;
    const page = w.clientHeight - 40;
    const moves = { ArrowDown: ROW_H, ArrowUp: -ROW_H, PageDown: page, PageUp: -page, Home: -Infinity, End: Infinity };
    if (!(e.key in moves)) return;
    e.preventDefault();
    e.stopPropagation();
    const d = moves[e.key];
    w.scrollTop = d === Infinity ? w.scrollHeight : d === -Infinity ? 0 : w.scrollTop + d;
  }

  _openCell(row, colIndex, ev) {
    const c = this.table.columns[colIndex];
    const v = this.table.cell(row, colIndex);
    const E = this.els;
    E.popTitle.textContent = `${c.name} · row ${row + 1}`;
    const kind = c.isVar ? 'variable-length array' : c.type === 'bits' ? 'bits' : 'array';
    E.popSub.textContent = `${c.tform}${c.unit ? ` [${c.unit}]` : ''} — ${v.length} ${c.type === 'bits' ? 'bits' : 'values'} (${kind})`;
    let body;
    if (c.type === 'bits') {
      body = v.join('').replace(/(.{4})/g, '$1 ').replace(/(.{20})/g, '$1\n').trim();
      const set = v.map((b, k) => (b ? k : -1)).filter((k) => k >= 0);
      E.popSub.textContent += set.length ? ` · set: ${set.slice(0, 12).join(', ')}${set.length > 12 ? ' …' : ''}` : ' · none set';
    } else {
      const shown = v.slice(0, 2000).map((x, k) => `${String(k).padStart(5)}  ${formatCell(x, c)}`);
      body = shown.join('\n') + (v.length > 2000 ? `\n… ${v.length - 2000} more` : '');
    }
    E.popBody.textContent = body;
    E.popup.hidden = false;
    const ar = this.area.getBoundingClientRect(), br = ev.currentTarget.getBoundingClientRect();
    const w = 320;
    E.popup.style.left = `${Math.max(8, Math.min(ar.width - w - 8, br.left - ar.left - w + br.width))}px`;
    E.popup.style.top = `${Math.max(48, Math.min(ar.height - 260, br.bottom - ar.top + 4))}px`;
  }

  // ------------------------------------------------------------ copy and CSV

  _textRows(sep, quote) {
    const t = this.table, cols = this.visible.map((i) => t.columns[i]);
    const n = this.count;
    const cellText = (r, c) => {
      const v = t.cell(r, c.index);
      if (Array.isArray(v)) return c.type === 'bits' ? v.join('') : v.map((x) => formatCell(x, c)).join(';');
      return formatCell(v, c);
    };
    const lines = [cols.map((c) => quote(c.unit ? `${c.name} [${c.unit}]` : c.name)).join(sep)];
    return { lines, cols, n, cellText };
  }

  async copyRows() {
    if (!this.table) return;
    const { lines, cols, n, cellText } = this._textRows('\t', (s) => s);
    const m = Math.min(n, COPY_LIMIT);
    for (let k = 0; k < m; k++) { const r = this.rowAt(k); lines.push(cols.map((c) => cellText(r, c)).join('\t')); }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      this.ctx.setStatus(`Copied ${m.toLocaleString()} row${m === 1 ? '' : 's'} × ${cols.length} columns${m < n ? ` (the first ${COPY_LIMIT.toLocaleString()}; Save CSV… gives them all)` : ''}`);
    } catch {
      this.ctx.setStatus('The clipboard is not available here; use Save CSV… instead.', true);
    }
  }

  async saveCSV() {
    if (!this.table) return;
    const q = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const { lines, cols, n, cellText } = this._textRows(',', q);
    for (let k = 0; k < n; k++) { const r = this.rowAt(k); lines.push(cols.map((c) => q(cellText(r, c))).join(',')); }
    const base = (this.fileName || 'table').replace(/\.(fits?|fts|evt)(\.(gz|fz))?$/i, '');
    const name = `${base}-${this.table.name.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'table'}.csv`;
    const { ok, message } = await this.ctx.offerFile(name, new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv' }));
    this.ctx.setStatus(`${ok ? `${n.toLocaleString()} rows × ${cols.length} columns. ` : ''}${message}`, ok === false);
  }

  // ------------------------------------------------------------ plot

  _fillPlotSelects() {
    const t = this.table, E = this.els;
    const numeric = t.columns.filter((c) => c.numeric || (c.type === 'logical' && !c.isArray));
    const vectors = t.columns.filter((c) => c.vector);
    const opt = (c) => new Option(c.unit ? `${c.name} [${c.unit}]` : c.name, String(c.index));
    const yOpts = [new Option('count per bin', 'count'), ...numeric.map(opt)];
    if (vectors.length) {
      const g = document.createElement('optgroup');
      g.label = 'Arrays (one row at a time)';
      g.append(...vectors.map((c) => { const o = opt(c); o.textContent += c.isVar ? ' · array' : ` · ${c.repeat} values`; return o; }));
      yOpts.push(g);
    }
    E.plotY.replaceChildren(...yOpts);
    E.plotY.value = String(this.plot.y);
    E.plotBin.value = '';
    E.plotRow.value = '';
    this._fillPlotX();
    this._syncPlotControls();
  }

  /** Is the plot's Y an array column (one row's values plotted against X values for its elements)? */
  _vectorY() {
    return this.plot.y !== 'count' && !!this.table?.columns[this.plot.y]?.vector;
  }

  /** The X list: scalar columns, or for an array Y the ways to give its elements X values (vectorAxes). */
  _fillPlotX() {
    const t = this.table, E = this.els;
    if (this._vectorY()) {
      this._vaxes = vectorAxes(t, this.plot.y);
      E.plotX.replaceChildren(...this._vaxes.map((a) => {
        const o = new Option(a.unit ? `${a.name} [${a.unit}]` : a.name, `v:${a.key}`);
        if (a.detail) o.title = a.detail;
        return o;
      }));
      if (!this._vaxes.some((a) => a.key === this.plot.vx)) this.plot.vx = this._vaxes[0]?.key ?? 'index';
      E.plotX.value = `v:${this.plot.vx}`;
      E.plotX.title = this._vaxes.find((a) => a.key === this.plot.vx)?.detail ?? '';
      return;
    }
    this._vaxes = null;
    const numeric = t.columns.filter((c) => c.numeric || (c.type === 'logical' && !c.isArray));
    E.plotX.replaceChildren(...numeric.map((c) => new Option(c.unit ? `${c.name} [${c.unit}]` : c.name, String(c.index))));
    if (this.plot.x >= 0) E.plotX.value = String(this.plot.x);
    E.plotX.title = '';
  }

  _syncPlotControls() {
    this.els.binField.hidden = this.plot.y !== 'count';
    this.els.rowField.hidden = !this._vectorY();
    // Leave out flagged points: shown when the plotted array has a quality array beside it
    this._qcol = this._vectorY() ? qualityColumn(this.table, this.plot.y) : null;
    const qf = $('tableSkipFlaggedField');
    if (qf) qf.hidden = !this._qcol;
    if (this._qcol && $('tableSkipFlaggedText')) $('tableSkipFlaggedText').textContent = `Leave out flagged points (${this._qcol.name} ≠ 0)`;
    this.els.plotRow.max = String(this.table?.nrows ?? 1);
    this._syncDotFields();
  }

  /** The dot shape and size are shown with the Dots style. */
  _syncDotFields() {
    const f = $('tableDotField');
    if (f) f.hidden = this.plot.style !== 'dots';
  }

  /** The plot's data: {xs, ys, label…} for the filtered rows, thinned if very many. */
  _plotData() {
    const t = this.table, P = this.plot;
    if (this._vectorY()) {
      // One row's array: the chosen row, else the first row passing the filter
      const r = P.row ?? (this.count ? this.rowAt(0) : -1);
      const ax = this._vaxes?.find((a) => a.key === P.vx) ?? this._vaxes?.[0];
      if (r < 0 || !ax) return { empty: true, xc: { name: 'element', unit: '' } };
      const yc = t.columns[P.y];
      const ys = t.vector(r, P.y);
      const xs = ax.values(r, ys.length);
      // Flagged elements become gaps (NaN), so the line isn't drawn across them
      let flagged = 0;
      if (this._qcol && $('tableSkipFlagged')?.checked) {
        const q = t.vector(r, this._qcol.index) ?? [];
        for (let k = 0; k < ys.length; k++) if (k < q.length && q[k] !== 0 && q[k] === q[k]) { ys[k] = NaN; flagged++; }
      }
      return { xs, ys, xc: { name: ax.name, unit: ax.unit }, yc, yLabel: yc.unit ? `${yc.name} [${yc.unit}]` : yc.name, total: ys.length, row: r, vector: true, flagged, qname: this._qcol?.name };
    }
    const xc = t.columns[P.x];
    if (!xc) return null;
    const xsAll = t.numbers(P.x);
    const n = this.count;
    if (P.y === 'count') {
      let lo = Infinity, hi = -Infinity;
      for (let k = 0; k < n; k++) { const v = xsAll[this.rowAt(k)]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } }
      if (P.zoom) { lo = Math.max(lo, P.zoom.x0); hi = Math.min(hi, P.zoom.x1); }
      if (!(hi >= lo)) return { empty: true, xc };
      let bin = Number(P.bin);
      if (!(bin > 0)) bin = niceStep((hi - lo || 1) / 200);
      const nb = Math.min(100000, Math.max(1, Math.floor((hi - lo) / bin) + 1));
      const counts = new Float64Array(nb);
      for (let k = 0; k < n; k++) {
        const v = xsAll[this.rowAt(k)];
        if (!(v >= lo && v <= hi)) continue;
        counts[Math.min(nb - 1, Math.floor((v - lo) / bin))]++;
      }
      const xs = new Float64Array(nb);
      for (let i = 0; i < nb; i++) xs[i] = lo + (i + 0.5) * bin;
      return { xs, ys: counts, xc, yLabel: `counts per ${formatShort(bin)}${xc.unit ? ` ${xc.unit}` : ''}`, bin, lo, binned: true, total: n };
    }
    const yc = t.columns[P.y];
    const ysAll = t.numbers(P.y);
    const step = Math.max(1, Math.ceil(n / PLOT_POINTS));
    const m = Math.ceil(n / step);
    const xs = new Float64Array(m), ys = new Float64Array(m);
    for (let k = 0, j = 0; k < n; k += step, j++) { const r = this.rowAt(k); xs[j] = xsAll[r]; ys[j] = ysAll[r]; }
    return { xs, ys, xc, yc, yLabel: yc.unit ? `${yc.name} [${yc.unit}]` : yc.name, thinned: step > 1 ? step : 0, total: n };
  }

  drawPlot() {
    if (!this.active || this.mode !== 'plot') return;
    const cv = this.els.canvas, wrap = this.els.plotWrap;
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(wrap.clientWidth * dpr)), H = Math.max(1, Math.round(wrap.clientHeight * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const css = getComputedStyle(this.area);
    this._axes = this._renderPlot(cv, W, H, dpr, {
      ink: css.getPropertyValue('--text').trim() || '#dde3ee',
      dim: css.getPropertyValue('--text-dim').trim() || '#8a94a8',
      grid: css.getPropertyValue('--border').trim() || '#283044',
      accent: css.getPropertyValue('--accent').trim() || '#ffbe50',
      bg: css.getPropertyValue('--plot-bg').trim() || '#0b0e14',
    }) || null;
  }

  /** Draw the plot on a canvas of W × H device pixels (dpr device pixels to a screen pixel) in the colors given; returns its axes (null when there is nothing to plot). */
  _renderPlot(cv, W, H, dpr, { ink, dim, grid, accent, bg }) {
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const d = this._plotData();
    const msg = (s) => { ctx.fillStyle = dim; ctx.font = `${13 * dpr}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.fillText(s, W / 2, H / 2); };
    if (!d) return msg('This table has no numeric columns to plot');
    if (d.empty || !d.xs.length) return msg(this.filter ? 'No rows match the filter' : 'No values to plot');
    const P = this.plot;
    let L = 70 * dpr;
    const R = 18 * dpr, T = 30 * dpr, B = 46 * dpr;
    let pw = W - L - R;
    const ph = H - T - B;
    // Ranges (log Y leaves out values ≤ 0)
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < d.xs.length; i++) {
      const x = d.xs[i], y = d.ys[i];
      if (!(x === x && y === y)) continue;
      if (P.ylog && !(y > 0)) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (P.zoom) { x0 = P.zoom.x0; x1 = P.zoom.x1; if (P.zoom.y0 !== undefined) { y0 = P.zoom.y0; y1 = P.zoom.y1; } }
    if (!(x1 >= x0 && y1 >= y0)) return msg(P.ylog ? 'No positive values for a log axis' : 'No values to plot');
    if (d.binned && !P.ylog && !P.zoom) y0 = 0;
    if (x1 === x0) { x0 -= 0.5; x1 += 0.5; }
    if (y1 === y0) { y0 -= P.ylog ? y0 / 2 : 0.5; y1 += P.ylog ? y1 : 0.5; }
    if (!P.zoom || P.zoom.y0 === undefined) {
      if (P.ylog) { y1 *= 1.3; y0 /= 1.3; } else { const pad = (y1 - y0) * 0.06; y1 += pad; if (!(d.binned && y0 === 0)) y0 -= pad; }
    }
    const fy = P.ylog ? (v) => Math.log10(v) : (v) => v;
    const Y0 = fy(y0), Y1 = fy(y1);
    const X = (v) => L + ((v - x0) / (x1 - x0)) * pw;
    const Y = (v) => T + ph - ((fy(v) - Y0) / (Y1 - Y0)) * ph;

    // Big values that vary little (times in seconds since an epoch): label as offsets from a round base
    const offsetBase = (lo, hi) => {
      const span = hi - lo, mag = Math.max(Math.abs(lo), Math.abs(hi));
      if (!(span > 0) || mag / span < 1000) return 0;
      const unit = 10 ** Math.ceil(Math.log10(span));
      return Math.floor(lo / unit) * unit;
    };
    const xb = offsetBase(x0, x1), yb = P.ylog ? 0 : offsetBase(y0, y1);
    const yt = P.ylog ? logTicks(y0, y1) : ticks(y0, y1, Math.max(3, Math.floor(ph / (60 * dpr))));
    // Room on the left for the widest Y tick label (such as 1.00e-13) and the axis title
    ctx.font = `${11 * dpr}px ui-monospace, Consolas, monospace`;
    let tw = 0;
    for (const v of yt) tw = Math.max(tw, ctx.measureText(formatShort(v - yb)).width);
    L = Math.max(70 * dpr, Math.ceil(tw + 36 * dpr));
    pw = W - L - R;
    const axes = { L, T, pw, ph, x0, x1, y0, y1, ylog: P.ylog, dpr };
    // Grid and ticks
    ctx.font = `${11 * dpr}px ui-monospace, Consolas, monospace`;
    ctx.lineWidth = 1 * dpr;
    ctx.strokeStyle = grid; ctx.fillStyle = dim;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const v of ticks(x0, x1, Math.max(3, Math.floor(pw / (110 * dpr))))) {
      const x = X(v);
      ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, T + ph); ctx.stroke();
      ctx.fillText(formatShort(v - xb), x, T + ph + 6 * dpr);
    }
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const v of yt) {
      const y = Y(v);
      if (y < T - 1 || y > T + ph + 1) continue;
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke();
      ctx.fillText(formatShort(v - yb), L - 6 * dpr, y);
    }
    ctx.strokeStyle = dim;
    ctx.strokeRect(L + 0.5, T + 0.5, pw - 1, ph - 1);
    // Axis labels
    ctx.fillStyle = ink; ctx.font = `${12 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    const minus = (b) => (b ? ` − ${formatBase(b)}` : '');
    ctx.fillText(`${d.xc.name}${minus(xb)}${d.xc.unit ? ` [${d.xc.unit}]` : ''}`, L + pw / 2, H - 6 * dpr);
    ctx.save(); ctx.translate(16 * dpr, T + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle'; ctx.fillText(`${d.yLabel}${minus(yb)}`, 0, 0); ctx.restore();
    ctx.fillStyle = dim; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = `${12 * dpr}px system-ui, sans-serif`;
    const what = d.vector
      ? `Row ${(d.row + 1).toLocaleString()} of ${this.table.nrows.toLocaleString()} · ${d.total.toLocaleString()} values${d.flagged ? ` · ${d.flagged.toLocaleString()} flagged by ${d.qname} left out` : ''}`
      : `${this.filter ? `${this.filter} · ` : ''}${d.total.toLocaleString()} row${d.total === 1 ? '' : 's'}${d.thinned ? ` (every ${d.thinned}th drawn)` : ''}`;
    ctx.fillText(what, L, 8 * dpr);
    if (P.zoom) { ctx.textAlign = 'right'; ctx.fillText('zoomed · double-click to reset', L + pw, 8 * dpr); }

    // The data
    ctx.save();
    ctx.beginPath(); ctx.rect(L, T, pw, ph); ctx.clip();
    ctx.strokeStyle = accent; ctx.fillStyle = accent;
    ctx.lineWidth = 1.6 * dpr; ctx.lineJoin = 'round';
    const style = plotStyleKey(P.style);
    const keep = P.ylog ? (y) => y > 0 : () => true;
    if (style === 'dots') {
      const { d: size, alpha } = dotSize($('tableDotSize')?.value ?? 'auto', d.xs.length);
      const shape = $('tableDotShape')?.value || 'disc';
      const r = (size / 2) * dpr;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = Math.max(1, Math.min(2, size / 4)) * dpr;
      if (shape !== 'square') ctx.beginPath();
      for (let i = 0; i < d.xs.length; i++) {
        const x = d.xs[i], y = d.ys[i];
        if (!(x === x && y === y) || !keep(y)) continue;
        const px = X(x), py = Y(y);
        if (shape === 'square') ctx.fillRect(px - r, py - r, 2 * r, 2 * r);
        else if (shape === 'plus') { ctx.moveTo(px - r, py); ctx.lineTo(px + r, py); ctx.moveTo(px, py - r); ctx.lineTo(px, py + r); }
        else if (shape === 'cross') { const q = r * 0.75; ctx.moveTo(px - q, py - q); ctx.lineTo(px + q, py + q); ctx.moveTo(px - q, py + q); ctx.lineTo(px + q, py - q); }
        else { ctx.moveTo(px + r, py); ctx.arc(px, py, r, 0, 2 * Math.PI); }
      }
      if (shape === 'disc') ctx.fill();
      else if (shape !== 'square') ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (style === 'step' || style === 'stepfill') {
      const runs = stepRuns(d.xs, d.ys, { bin: d.binned ? d.bin : 0, keep });
      if (style === 'stepfill') {
        const base = fillBase(Y, T, T + ph, P.ylog);
        ctx.globalAlpha = 0.3;
        ctx.beginPath();
        for (const run of runs) {
          ctx.moveTo(X(run[0][0]), base);
          for (const [a, b, y] of run) { const yy = Y(y); ctx.lineTo(X(a), yy); ctx.lineTo(X(b), yy); }
          ctx.lineTo(X(run[run.length - 1][1]), base);
          ctx.closePath();
        }
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      for (const run of runs) {
        run.forEach(([a, b, y], k) => { const yy = Y(y); if (k) ctx.lineTo(X(a), yy); else ctx.moveTo(X(a), yy); ctx.lineTo(X(b), yy); });
      }
      ctx.stroke();
    } else {
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < d.xs.length; i++) {
        const x = d.xs[i], y = d.ys[i];
        if (!(x === x && y === y) || !keep(y)) { pen = false; continue; }
        if (pen) ctx.lineTo(X(x), Y(y)); else ctx.moveTo(X(x), Y(y));
        pen = true;
      }
      ctx.stroke();
    }
    ctx.restore();
    cv.setAttribute('aria-label', d.vector ? `Plot of ${d.yLabel} against ${d.xc.name}, row ${d.row + 1}` : `Plot of ${d.yLabel} against ${d.xc.name} for ${d.total.toLocaleString()} rows`);

    return axes;
  }

  _attachPlotZoom() {
    const cv = this.els.canvas, box = this.els.zoomBox;
    let start = null;
    const local = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    cv.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this._axes) return;
      start = local(e);
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (!start) return;
      const p = local(e);
      Object.assign(box.style, { left: `${Math.min(start.x, p.x)}px`, top: `${Math.min(start.y, p.y)}px`, width: `${Math.abs(p.x - start.x)}px`, height: `${Math.abs(p.y - start.y)}px` });
      box.hidden = false;
    });
    cv.addEventListener('pointerup', (e) => {
      if (!start) return;
      const p = local(e), s = start;
      start = null;
      box.hidden = true;
      if (Math.abs(p.x - s.x) < 6 && Math.abs(p.y - s.y) < 6) return; // a click, not a drag
      const A = this._axes, k = A.dpr;
      const vx = (px) => A.x0 + ((px * k - A.L) / A.pw) * (A.x1 - A.x0);
      const Yinv = (py) => {
        const f = 1 - (py * k - A.T) / A.ph;
        return A.ylog ? 10 ** (Math.log10(A.y0) + f * (Math.log10(A.y1) - Math.log10(A.y0))) : A.y0 + f * (A.y1 - A.y0);
      };
      // A flat drag zooms X only, a narrow one Y only
      const zoom = Math.abs(p.x - s.x) >= 6 ? { x0: vx(Math.min(s.x, p.x)), x1: vx(Math.max(s.x, p.x)) } : { x0: A.x0, x1: A.x1 };
      if (Math.abs(p.y - s.y) >= 6) { zoom.y0 = Yinv(Math.max(s.y, p.y)); zoom.y1 = Yinv(Math.min(s.y, p.y)); }
      this.plot.zoom = zoom;
      this.drawPlot();
    });
    cv.addEventListener('dblclick', () => { this.plot.zoom = null; this.drawPlot(); });
    // Drag along an axis's numbers or turn the wheel to zoom one axis or both (plot-zoom.js)
    attachPlotZoom(cv, {
      geometry: () => {
        const A = this._axes;
        if (!A || this.mode !== 'plot') return null;
        const k = A.dpr;
        return {
          left: A.L / k, top: A.T / k, right: (A.L + A.pw) / k, bottom: (A.T + A.ph) / k, x0: A.x0, x1: A.x1, zoom: this.plot.zoom,
          ix: (px) => A.x0 + ((px * k - A.L) / A.pw) * (A.x1 - A.x0),
          iy: (py) => { const f = 1 - (py * k - A.T) / A.ph; return A.ylog ? 10 ** (Math.log10(A.y0) + f * (Math.log10(A.y1) - Math.log10(A.y0))) : A.y0 + f * (A.y1 - A.y0); },
        };
      },
      apply: (z) => { this.plot.zoom = z; this.drawPlot(); },
    });
  }

  // ------------------------------------------------------------ printing

  /** The rows a grid print would have, and its pages, about. */
  printSize() {
    const n = this.count;
    return { rows: n, pages: Math.max(1, Math.ceil(n / PRINT_ROWS_PER_PAGE)) };
  }

  /** Does printing the grid ask first (more than PRINT_ASK_PAGES pages)? */
  get printAsks() { return this.mode === 'table' && this.printSize().pages > PRINT_ASK_PAGES; }

  /**
   * The print page of what is shown: the plot (drawn for paper, with a caption),
   * or the rows of the grid (filtered, sorted, the columns shown).
   * @param {{limit?: number}} [opts]  the grid's rows printed at most
   * @returns {{title: string, sub: string, images: {src: string, alt: string}[], details: [string, string][], table: {title: string, head: string[], rows: string[][], className: string}|null, empty?: string}}
   *   the print sheet's model (print.js sheetHTML)
   */
  printInfo({ limit = Infinity } = {}) {
    const t = this.table;
    const file = this.fileName || 'Table';
    const details = [];
    const add = (k, v) => { if (v) details.push([k, v]); };
    add('Table', `${t.name} (${t.kind === 'ascii' ? 'TABLE' : 'BINTABLE'}, HDU ${t.hdu.index})`);
    add('Filter', this.filter);
    const sortText = this.sort ? `${t.columns[this.sort.col]?.name}, ${this.sort.dir === 1 ? 'ascending' : 'descending'}` : '';
    if (this.mode === 'plot') {
      const W = 2400, H = 1500, dpr = 3;
      const cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      const axes = this._renderPlot(cv, W, H, dpr, PRINT_COLORS);
      const P = this.plot, d = this._plotData();
      const col = (i) => { const c = t.columns[i]; return c ? `${c.name}${c.unit ? ` [${c.unit}]` : ''}` : ''; };
      const xName = d?.xc ? `${d.xc.name}${d.xc.unit ? ` [${d.xc.unit}]` : ''}` : col(P.x);
      add('X', xName);
      add('Y', P.y === 'count' ? `count per bin (${d?.bin ? `bin ${formatShort(d.bin)}${d.xc?.unit ? ` ${d.xc.unit}` : ''}` : 'auto'})` : col(P.y));
      if (d?.vector) add('Row', `${(d.row + 1).toLocaleString()} of ${t.nrows.toLocaleString()}${d.flagged ? ` · ${d.flagged.toLocaleString()} flagged values left out (${d.qname} ≠ 0)` : ''}`);
      else add('Rows', `${this.count.toLocaleString()} of ${t.nrows.toLocaleString()}${d?.thinned ? ` (every ${d.thinned}th drawn)` : ''}`);
      const style = plotStyleKey(P.style);
      const shape = $('tableDotShape')?.value || 'disc', size = $('tableDotSize')?.value || 'auto';
      add('Plot as', `${PLOT_STYLES[style]}${style === 'dots' ? ` (${DOT_SHAPES[shape]?.replace(/^\S+\s/, '').toLowerCase() ?? shape}, ${size === 'auto' ? 'auto size' : `${size} px`})` : ''} · Y scale ${P.ylog ? 'log' : 'linear'}`);
      if (P.zoom && axes) add('Zoomed to', `X ${formatShort(axes.x0)} to ${formatShort(axes.x1)}, Y ${formatShort(axes.y0)} to ${formatShort(axes.y1)}`);
      const sub = d && !d.empty ? `Plot of ${d.yLabel} against ${d.xc.name}` : `Plot of ${t.name}`;
      return { title: file, sub, images: axes ? [{ src: cv.toDataURL('image/png'), alt: sub }] : [], empty: axes ? '' : 'Nothing to plot.', details, table: null };
    }
    // The grid: the rows shown, in their order, with the columns shown
    const { cols, n, cellText } = this._textRows('', (x) => x);
    const m = Math.min(n, limit);
    add('Sorted by', sortText);
    add('Columns', `${cols.length} of ${t.columns.length}`);
    add('Rows', m < n ? `the first ${m.toLocaleString()} of ${n.toLocaleString()} shown (Save CSV… saves them all)` : `${n.toLocaleString()}${n < t.nrows ? ` of ${t.nrows.toLocaleString()}` : ''}`);
    const head = cols.map((c) => (c.unit ? `${c.name} [${c.unit}]` : c.name));
    const rows = new Array(m);
    for (let k = 0; k < m; k++) { const r = this.rowAt(k); rows[k] = cols.map((c) => cellText(r, c)); }
    return { title: file, sub: `${t.name}: ${m.toLocaleString()} row${m === 1 ? '' : 's'}${m < n ? ` of ${n.toLocaleString()}` : ''}`, details, table: { title: '', head, rows, className: 'print-rows' }, empty: m ? '' : 'No rows to print.' };
  }

  /** Print what is shown, asking first when the grid would run to many pages. */
  async print() {
    if (!this.active) return;
    let limit = Infinity;
    if (this.printAsks) {
      const { rows, pages } = this.printSize();
      const first = Math.min(rows, PRINT_FIRST_ROWS);
      const E = this.els;
      E.ask.querySelector('.print-ask-text').textContent = `This prints ${rows.toLocaleString()} rows, about ${pages.toLocaleString()} pages. The print preview may take a while to appear, and Mira waits until it does. A filter keeps fewer rows; Save CSV… saves them all.`;
      E.ask.querySelector('[data-print="first"]').textContent = `Print the first ${first.toLocaleString()} rows`;
      const choice = await new Promise((res) => { this._askChoice = res; E.ask.showModal(); });
      if (choice === 'cancel') return;
      if (choice === 'first') limit = PRINT_FIRST_ROWS;
      if (choice === 'all' || rows > PRINT_FIRST_ROWS) {
        this.ctx.setStatus(`Laying out ${Math.min(rows, limit).toLocaleString()} rows for printing…`);
        await new Promise((r) => setTimeout(r, 40)); // let the status show
      }
    }
    if (this.mode === 'plot') this.drawPlot();
    await this.ctx.printPage?.(this.printInfo({ limit }));
  }

  /** The plot as the Publication plot window's data (pubplot.js): the values drawn, with the zoom as its limits. */
  pubSpec() {
    if (!this.active) return null;
    const d = this._plotData(), P = this.plot;
    if (!d || d.empty || !d.xs.length) return null;
    const style = P.style === 'dots' ? 'points' : P.style === 'line' ? 'line' : 'step';
    const shape = { disc: 'circle', ring: 'circle-open', square: 'square', plus: 'plus', cross: 'cross' }[$('tableDotShape')?.value] ?? 'circle';
    const base = (this.fileName || 'table').replace(/\.(fits?|fts|evt)(\.(gz|fz))?$/i, '');
    const name = d.vector ? `Row ${d.row + 1}` : (d.yc?.name ?? 'counts');
    return {
      source: `${this.fileName || 'Table'}${d.vector ? ` · row ${d.row + 1}` : ''}`, file: `${base}-plot`,
      xLabel: `${d.xc.name}${d.xc.unit ? ` (${d.xc.unit})` : ''}`, yLabel: d.binned ? d.yLabel : d.yc?.unit ? `${d.yc.name} (${d.yc.unit})` : d.yLabel,
      xMin: P.zoom ? P.zoom.x0 : null, xMax: P.zoom ? P.zoom.x1 : null,
      yMin: P.zoom?.y0 ?? (d.binned && !P.ylog ? 0 : null), yMax: P.zoom?.y1 ?? null, logY: !!P.ylog,
      series: [{ name, x: Array.from(d.xs), y: Array.from(d.ys), style, ...(style === 'points' ? { marker: shape } : {}) }],
    };
  }

  async savePNG() {
    if (!this.active) return;
    if (this.mode !== 'plot') this.setMode('plot');
    this.drawPlot();
    const blob = await new Promise((res) => this.els.canvas.toBlob(res, 'image/png'));
    const base = (this.fileName || 'table').replace(/\.(fits?|fts|evt)(\.(gz|fz))?$/i, '');
    const { ok, message } = await this.ctx.offerFile(`${base}-plot.png`, blob);
    this.ctx.setStatus(message, ok === false);
  }

  // ------------------------------------------------------------ make image, show on image

  openMakeImage() {
    const t = this.table, E = this.els;
    if (!t) return;
    const numeric = t.columns.filter((c) => c.numeric);
    const opt = (c) => new Option(c.unit ? `${c.name} [${c.unit}]` : c.name, String(c.index));
    E.makeX.replaceChildren(...numeric.map(opt));
    E.makeY.replaceChildren(...numeric.map(opt));
    const xy = this.xy ?? { x: numeric[0], y: numeric[1] };
    if (xy.x) E.makeX.value = String(xy.x.index);
    if (xy.y) E.makeY.value = String(xy.y.index);
    E.makeRows.replaceChildren(
      new Option(this.filter ? `Filtered (${this.count.toLocaleString()})` : `All (${t.nrows.toLocaleString()})`, 'shown'),
      ...(this.filter ? [new Option(`All (${t.nrows.toLocaleString()})`, 'all')] : []),
    );
    E.makeSub.textContent = `${t.name} · ${t.nrows.toLocaleString()} rows`;
    E.make.showModal();
  }

  async makeImage() {
    const t = this.table, E = this.els;
    const xc = t.columns[Number(E.makeX.value)], yc = t.columns[Number(E.makeY.value)];
    const bin = Number(E.makeBin.value);
    const rows = E.makeRows.value === 'all' ? null : this.rows;
    let b;
    try {
      b = binEvents(t.numbers(xc.index), t.numbers(yc.index), { bin, rows });
    } catch (err) {
      this.ctx.setStatus(`Make image: ${err.message}`, true);
      return;
    }
    E.make.close();
    const wcs = binnedWCSCards(xc, yc, bin, b.x0, b.y0);
    const h = t.hdu.header;
    const keep = ['OBJECT', 'TELESCOP', 'INSTRUME', 'DATE-OBS', 'EXPOSURE', 'EQUINOX', 'RADESYS']
      .filter((k) => h.has(k)).map((k) => [k, h.get(k)]);
    const cards = [
      ...keep, ...wcs,
      ['BUNIT', 'count', 'events per pixel'],
      ['EVTBIN', bin, `${xc.name}/${yc.name} units per pixel`],
      ['NEVENTS', b.used, 'events binned'],
      ['COMMENT', undefined, `Binned by Mira MX from ${t.name} columns ${xc.name}, ${yc.name}`],
      ...(this.filter && rows ? [['HISTORY', undefined, `Filter: ${this.filter}`.slice(0, 72)]] : []),
    ];
    const buffer = writeFITS({ data: b.data, axes: [b.width, b.height], bitpix: -32, cards });
    const base = (this.fileName || 'events').replace(/\.(fits?|fts|evt)(\.(gz|fz))?$/i, '');
    await this.ctx.openImage(buffer, `${base}-${xc.name}${yc.name}-bin${bin}.fits`);
    this.ctx.setStatus(`Made a ${b.width} × ${b.height} image from ${b.used.toLocaleString()} events (bin ${bin})${wcs.some(([k]) => k === 'CTYPE1') ? ' with a sky WCS' : ' (no sky WCS keywords on those columns)'}, and its ${xc.name}, ${yc.name} values as WCS P; it is in the Images list`);
  }

  /** The Mark by choices (sky and / or pixel columns) and the first-pixel number, in the Table section. */
  _fillMarkFields() {
    const box = $('tableMarkFields'), sel = $('tableMarkBy');
    if (!box || !sel) return;
    const opts = [];
    if (this.radec) opts.push(['sky', `RA / Dec (${this.radec.ra.name}, ${this.radec.dec.name})`]);
    if (this.pix) opts.push(['pixel', `Pixels (${this.pix.x.name}, ${this.pix.y.name})`]);
    sel.replaceChildren(...opts.map(([v, label]) => { const o = document.createElement('option'); o.value = v; o.textContent = label; return o; }));
    box.hidden = !opts.length;
    sel.disabled = opts.length < 2;
    if (this.pix) $('tablePixOrigin').value = this.pix.zeroBased ? '0' : '1';
    const sync = () => { $('tablePixOriginField').hidden = sel.value !== 'pixel'; };
    sel.onchange = sync;
    sync();
  }

  showOnImage() {
    const t = this.table;
    if (!t || (!this.radec && !this.pix)) return;
    const by = $('tableMarkBy')?.value || (this.radec ? 'sky' : 'pixel');
    const n = this.count;
    const label = `${t.name}${this.filter ? ` (${this.filter})` : ''}`;
    if (by === 'pixel' && this.pix) {
      // Stored 0-based, like the image's own pixel indices
      const origin = Number($('tablePixOrigin')?.value ?? 1);
      const xs = t.numbers(this.pix.x.index), ys = t.numbers(this.pix.y.index);
      const x = new Float64Array(n), y = new Float64Array(n);
      for (let k = 0; k < n; k++) { const r = this.rowAt(k); x[k] = xs[r] - origin; y[k] = ys[r] - origin; }
      this.ctx.showMarks({ label, kind: 'pixel', x, y, columns: `${this.pix.x.name} / ${this.pix.y.name}` });
      return;
    }
    const sky = skyPositions(t, this.radec);
    const a = new Float64Array(n), d = new Float64Array(n);
    for (let k = 0; k < n; k++) { const r = this.rowAt(k); a[k] = sky.ra[r]; d[k] = sky.dec[r]; }
    this.ctx.showMarks({ label, kind: 'sky', ra: a, dec: d, columns: `${this.radec.ra.name} / ${this.radec.dec.name}`, hasPixels: !!this.pix });
  }
}

// ------------------------------------------------------------ axis helpers

function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

function ticks(lo, hi, n) {
  const step = niceStep((hi - lo) / n);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function logTicks(lo, hi) {
  const out = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) out.push(10 ** e);
  return out;
}

/** A round base value in full (no exponent), e.g. 450939000. */
function formatBase(v) {
  return Math.abs(v) < 1e16 ? String(+v.toFixed(6)) : v.toExponential(6);
}

function formatShort(v) {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e7 || a < 1e-3)) return v.toExponential(2).replace('e+', 'e');
  return String(+v.toPrecision(6));
}
