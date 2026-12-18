/**
 * The Echelle orders window (Extraction › Echelle orders…): find and trace the
 * orders of a cross-dispersed echelle frame, show them on the frame, and
 * extract them all (with the scattered light between the orders subtracted)
 * into a new file with one row per order (echelle.js).
 */

import { reduceEchelle, orderApertures, extractOrders, ordersFITS } from './echelle.js';
import { nDispOf } from './extract.js';

const $ = (id) => /** @type {any} */ (document.getElementById(id));
const fmt = (v, d = 3) => (Number.isFinite(v) ? String(+v.toPrecision(d)) : '—');

/**
 * @param {Object} ctx
 * @param {() => any} ctx.frame              the frame shown (null if none)
 * @param {() => string} ctx.fileName
 * @param {() => {gain: number, readNoise: number, bias: number}} ctx.detector  the Extraction section's gain, read noise and bias
 * @param {(ech: Object|null) => void} ctx.show  draw the orders on the frame (null: none)
 * @param {(bytes: Uint8Array, name: string) => Promise<void>} ctx.open  open a file made here
 * @param {(s: string, err?: boolean) => void} ctx.status
 */
export function initEchellePanel(ctx) {
  const el = {
    dlg: $('echDialog'), sub: $('echSub'), sigma: $('echSigma'), order: $('echOrder'), col0: $('echCol0'), col1: $('echCol1'),
    global: $('echGlobal'), find: $('echFind'), table: $('echTable'), scale: $('echScale'), method: $('echMethod'),
    scat: $('echScat'), points: $('echPoints'), extract: $('echExtract'), clear: $('echClear'), info: $('echInfo'),
  };
  /** The last orders found: {frame, orders, global, apertures, found, opts}. */
  let traced = null;

  const num = (input, fallback) => { const v = Number(input.value); return input.value.trim() !== '' && Number.isFinite(v) ? v : fallback; };

  function options() {
    const f = ctx.frame();
    const nD = f ? nDispOf(f) : 0;
    const c0 = num(el.col0, 1), c1 = num(el.col1, nD);
    return {
      sigma: Math.max(2, num(el.sigma, 8)),
      order: Number(el.order.value) || 3,
      global: el.global.checked,
      columns: [Math.max(0, Math.min(c0, c1) - 1), Math.min(nD - 1, Math.max(c0, c1) - 1)],
      scale: Math.max(0.3, num(el.scale, 1.25)),
    };
  }

  function draw() {
    if (!traced || traced.frame !== ctx.frame()) { ctx.show(null); return; }
    const ap = orderApertures(traced.orders, options().scale);
    traced.apertures = ap;
    ctx.show({ points: el.points.checked, orders: traced.orders.map((o, i) => ({ center: o.center, lower: ap[i].lower, upper: ap[i].upper, points: o.points })) });
  }

  function renderTable() {
    const tb = el.table.tBodies[0];
    tb.textContent = '';
    if (!traced) return;
    const mid = nDispOf(traced.frame) >> 1;
    for (const [i, o] of traced.orders.entries()) {
      const tr = tb.insertRow();
      const used = o.points.filter((p) => p.used).length;
      const cells = [
        String(i + 1), (o.center[mid] + 1).toFixed(1), fmt(o.width), `−${traced.apertures[i].lower} / +${traced.apertures[i].upper}`,
        `${used} of ${o.points.length}`, `${Math.round(o.dMin + 1)}–${Math.round(o.dMax + 1)}`, fmt(o.rms, 2),
      ];
      for (const c of cells) tr.insertCell().textContent = c;
    }
  }

  function find() {
    const f = ctx.frame();
    if (!f) return;
    const o = options();
    const t0 = performance.now();
    const r = reduceEchelle(f, o);
    traced = { frame: f, ...r, opts: o };
    draw();
    renderTable();
    const ms = Math.round(performance.now() - t0);
    const lines = [];
    if (!r.orders.length) lines.push('No orders found. Lower the detection σ, or check that the orders run along the rows (or turn the frame).');
    else {
      lines.push(`${r.orders.length} order${r.orders.length === 1 ? '' : 's'} traced (${r.found.orders.length} found in the middle${r.added ? `, ${r.added} more toward the ends` : ''}), numbered from the bottom`);
      if (r.global) lines.push(`Traces fitted together: order ${o.order} along the dispersion, rms ${fmt(r.global.rms, 2)} px, ${r.global.rejected} point${r.global.rejected === 1 ? '' : 's'} left out`);
      lines.push(`Column bins of ${r.bin}; ${ms} ms`);
    }
    el.info.textContent = lines.join('\n');
    el.extract.disabled = !r.orders.length;
    ctx.status(r.orders.length ? `${r.orders.length} echelle orders traced` : 'No echelle orders found', !r.orders.length);
  }

  async function extract() {
    const f = ctx.frame();
    if (!f) return;
    if (!traced || traced.frame !== f) find();
    if (!traced?.orders.length) return;
    const o = options();
    const det = ctx.detector();
    const r = extractOrders(f, traced.orders, {
      method: el.method.value, scale: o.scale, scattered: el.scat.checked,
      gain: det.gain, readNoise: det.readNoise, bias: det.bias, variance: f.variance && !f.rectified ? f.variance : undefined,
    });
    const name = `${ctx.fileName().replace(/\.(fits?|fts|fit)(\.gz)?$/i, '')} orders.fits`;
    const bytes = ordersFITS(f, traced.orders, r, {
      history: [
        `From ${ctx.fileName()}: ${traced.orders.length} orders, ${el.method.value === 'optimal' ? 'optimal extraction' : 'summed'}`,
        `apertures ${o.scale} x the half width at half maximum${el.scat.checked ? ', scattered light subtracted' : ''}`,
      ],
    });
    el.info.textContent += `\nExtracted ${traced.orders.length} orders into ${name}${r.rejected ? `; ${r.rejected} pixels rejected (cosmic rays)` : ''}`;
    await ctx.open(bytes, name);
  }

  el.find.addEventListener('click', find);
  el.extract.addEventListener('click', () => { extract().catch((err) => ctx.status(err.message, true)); });
  el.clear.addEventListener('click', () => { traced = null; draw(); renderTable(); el.info.textContent = ''; el.extract.disabled = false; });
  for (const input of [el.scale, el.points]) input.addEventListener('change', () => { draw(); renderTable(); });

  return {
    open() {
      if (!el.dlg.open) el.dlg.showModal();
      el.sub.textContent = ctx.fileName();
      if (!traced || traced.frame !== ctx.frame()) find();
    },
    /** A new frame: the orders found on the last one no longer apply. */
    frameChanged() {
      if (traced && traced.frame !== ctx.frame()) {
        traced = null; ctx.show(null); renderTable(); el.info.textContent = '';
        if (el.dlg.open) { el.sub.textContent = ctx.fileName(); find(); }
      }
    },
  };
}
