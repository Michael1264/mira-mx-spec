/**
 * The Solar system tab of Online data (from Mira MX's Horizons pane, for
 * spectra): where an asteroid, comet or planet was at the middle of the
 * exposure, from JPL Horizons, and the shift of the sunlight it reflects,
 * which can go into LINE MEASUREMENT's redshift.
 */

import { fetchEphemeris, exposureFromHeader, jdFromIso, isoFromJd, midExposure, reflectedShift, ephemerisCsv } from './horizons.js';
import { siteFromHeader } from './sidereal.js';
import { lastAnswer } from './remote.js';

/**
 * @param {Object} ctx
 * @param {() => ({get: (k: string) => any}|null)} ctx.currentHeader  the spectrum's header (its HDU, then the primary)
 * @param {() => string} ctx.spectrumName
 * @param {(z: number, from?: string) => void} ctx.setRedshift
 * @param {(name: string, blob: Blob) => Promise<boolean>} ctx.offerFile
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 */
export function initSolarPane(ctx) {
  const $ = (id) => document.getElementById(id);
  const el = {
    target: $('hzTarget'), code: $('hzCode'), start: $('hzStart'), exp: $('hzExp'), fromSpec: $('hzFromSpec'),
    get: $('hzGet'), useZ: $('hzUseZ'), useState: $('hzUseState'), csv: $('hzCsv'), wrap: $('hzResultsWrap'), body: $('hzResults').querySelector('tbody'), note: $('hzNote'),
  };
  let last = null; // {target, row, shift, name, start, exposure, mid}
  let busy = null;

  const say = (text, kind = '') => { el.note.textContent = text; el.note.className = `panel-note mono${kind ? ` ${kind}` : ''}`; };

  function fromSpectrum(quiet = false) {
    const h = ctx.currentHeader();
    if (!h) { if (!quiet) say('Open a spectrum first, or type the object and time.', 'warn'); return; }
    const obj = String(h.get('OBJECT') ?? '').trim();
    if (obj && (!quiet || !el.target.value)) el.target.value = obj.replace(/^\((\d+)\)\s*/, '$1 ');
    const { start, exposure } = exposureFromHeader(h);
    if (start != null) el.start.value = isoFromJd(start, { tenths: true });
    if (exposure > 0) el.exp.value = String(exposure);
    if (!quiet) say(start == null ? 'The header has no time the exposure started: type it.' : '');
  }

  async function get() {
    const target = el.target.value.trim();
    if (!target) { say('Type the object: an asteroid’s number or name, a comet’s designation, or a planet.', 'warn'); return; }
    const start = jdFromIso(el.start.value);
    if (start == null) { say('Type when the exposure started, as 2026-11-07T22:03:30 (UT).', 'warn'); return; }
    const exposure = Number(el.exp.value) > 0 ? Number(el.exp.value) : 0;
    const mid = midExposure(start, exposure);
    const h = ctx.currentHeader();
    const code = el.code.value.trim();
    const site = !code && h ? siteFromHeader(h) : null;
    busy?.abort();
    busy = new AbortController();
    el.get.disabled = true;
    say(`Asking JPL Horizons for ${target} at ${isoFromJd(mid, { tenths: true })} UT…`);
    try {
      const r = await fetchEphemeris({ target, times: [mid], code, site: site ? { lon: site.lon, lat: site.lat } : null }, busy.signal);
      const row = r.rows[0];
      const shift = reflectedShift(row);
      last = { target: r.target || target, row, shift, name: ctx.spectrumName(), start, exposure, mid };
      const f = (x, d) => (x == null ? '—' : x.toFixed(d));
      el.body.replaceChildren();
      const tr = document.createElement('tr');
      for (const v of [isoFromJd(mid, { tenths: true }).replace('T', ' '), f(row.ra, 5), f(row.dec, 5), f(row.mag, 2), f(row.r, 5), f(row.rdot, 3), f(row.delta, 5), f(row.deldot, 3), f(row.phase, 2), f(row.elong, 2)]) {
        const td = document.createElement('td'); td.textContent = v; tr.append(td);
      }
      el.body.append(tr);
      el.wrap.hidden = false;
      el.useZ.disabled = !shift;
      el.useZ.title = useZTitle; el.useState.hidden = true;
      el.csv.disabled = false;
      const seen = r.observer ? ` seen from ${r.observer}` : code ? ` seen from observatory ${code}` : site ? ' seen from the site in the header' : ' seen from the center of the Earth';
      const kept = lastAnswer.from === 'cache' ? ` From the offline answers (JPL Horizons couldn’t be reached)${lastAnswer.when ? `, kept ${new Date(lastAnswer.when).toLocaleString()}` : ''}.` : '';
      say(`${last.target}${seen}.${kept}${shift ? ` Reflected sunlight is shifted by ṙ + Δ̇ = ${shift.v.toFixed(3)} km/s (z = ${shift.z.toExponential(4)}).` : ''}`);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      say(`${err.message}${err.reply ? `\n\n${err.reply}` : ''}`, 'warn');
    } finally {
      el.get.disabled = false;
    }
  }

  el.fromSpec.addEventListener('click', () => fromSpectrum(false));
  el.get.addEventListener('click', get);
  for (const i of [el.target, el.code, el.start, el.exp]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); get(); } });
  const useZTitle = el.useZ.title;
  el.useZ.addEventListener('click', () => {
    if (!last?.shift) return;
    ctx.setRedshift(last.shift.z, `JPL Horizons: ${last.target}, ṙ + Δ̇ = ${last.shift.v.toFixed(3)} km/s`);
    ctx.setStatus(`Redshift set to ${last.shift.z.toExponential(4)}: the shift of sunlight reflected by ${last.target} (ṙ + Δ̇ = ${last.shift.v.toFixed(3)} km/s)`);
    // Grayed out once done (as Mira MX's apply-once buttons), until another answer or another redshift is typed
    el.useZ.disabled = true;
    el.useZ.title = 'Done: LINE MEASUREMENT’s redshift is this one. Get another position, or change the redshift, to use it again.';
    el.useState.textContent = `✓ LINE MEASUREMENT’s redshift is z = ${last.shift.z.toExponential(4)}`;
    el.useState.hidden = false;
  });
  const zBox = document.getElementById('lineZ');
  zBox?.addEventListener('input', () => { if (last?.shift && el.useZ.disabled) { el.useZ.disabled = false; el.useZ.title = useZTitle; el.useState.hidden = true; } });
  el.csv.addEventListener('click', async () => {
    if (!last) return;
    const csv = ephemerisCsv([{ ...last.row, name: last.name, start: last.start, exposure: last.exposure, mid: last.mid }]);
    await ctx.offerFile(`${last.target.replace(/[^A-Za-z0-9._-]+/g, '_')}-horizons.csv`, new Blob([csv], { type: 'text/csv' }));
  });
  // The tab takes the spectrum's object and time when it is first shown
  document.getElementById('tabSolar')?.addEventListener('click', () => { if (!el.target.value && !el.start.value) fromSpectrum(true); });
  return { fromSpectrum };
}
