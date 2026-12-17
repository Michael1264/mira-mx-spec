/**
 * The Star and Sky image tabs of Online data: a star's spectral type and
 * magnitudes from VizieR, and a finding chart of the object from a sky survey
 * (CDS hips2fits, as in Mira MX), with the slit drawn on it.
 */

import { fetchRemote, OnlineError, firstAnswer } from './remote.js';
import {
  FINDER_SURVEYS, FINDER_FIELDS, finderUrl, fitsSurvey, imageKind, slitFromHeader, slitCorners, scaleBar,
  VIZIER_SERVERS, VIZIER_TIMEOUT_MS, VIZIER_MIRRORS_AFTER_MS, STAR_CATALOGS, vizierUrl, parseVizierTsv, vizierTsvProblem, nearestRow, starSummary, starText,
} from './sky.js';
import { formatRA, formatDec } from './wcs.js';

/**
 * @param {Object} ctx
 * @param {ReturnType<typeof import('./online.js').initOnline>} ctx.online
 * @param {() => ({get: (k: string) => any}|null)} ctx.currentHeader
 * @param {(name: string, blob: Blob) => Promise<boolean>} ctx.offerFile
 * @param {() => {key: string, kind: string, offset: number}[]} ctx.slitKeys  Settings › Slit angle keywords
 * @param {() => (number|null)} ctx.dispAxis   the dispersion axis of the frame shown, if any (for the WCS)
 * @param {() => void} ctx.openSlitKeys        open Settings › Slit angle keywords
 */
export function initSkyPane(ctx) {
  const $ = (id) => /** @type {any} */ (document.getElementById(id));
  const { online } = ctx;
  const el = {
    radius: $('starRadius'), lookup: $('starLookup'), copy: $('starCopy'), summary: $('starSummary'), wrap: $('starResultsWrap'), body: $('starResults').querySelector('tbody'),
    survey: $('skySurvey'), surveys: $('skySurveys'), field: $('skyField'), get: $('skyGet'),
    slitOn: $('skySlitOn'), pa: $('skySlitPa'), width: $('skySlitWidth'), length: $('skySlitLength'), slitFromSpec: $('skySlitFromSpec'), paFrom: $('skySlitPaFrom'), slitKeys: $('skySlitKeys'),
    wrapChart: $('skyChartWrap'), chart: $('skyChart'), png: $('skySavePng'), fits: $('skySaveFits'), credit: $('skyCredit'),
  };
  const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

  // ---------------------------------------------------------- Star

  let lastStar = null; // {label, summary}

  /**
   * One catalog's nearest row: VizieR at CDS first; its mirrors (IDIA, then Harvard) are asked as well when CDS
   * fails, or hasn't answered within VIZIER_MIRRORS_AFTER_MS, and the first good answer is taken. Each server
   * has VIZIER_TIMEOUT_MS, so one that doesn't answer can't hold the lookup for minutes (as in Mira MX).
   */
  async function askCatalog(cat, pos, radius, signal) {
    const sources = VIZIER_SERVERS.map((server, i) => ({
      label: server.label, url: vizierUrl(server.url, cat.source, pos.ra, pos.dec, radius),
      ...(i ? { startAfter: VIZIER_MIRRORS_AFTER_MS } : {}),
    }));
    const r = await firstAnswer(sources, (src, text) => {
      const problem = vizierTsvProblem(text);
      if (problem) throw Object.assign(new Error(problem), { answered: true });
      const table = parseVizierTsv(text);
      if (table.error && !table.rows.length) throw Object.assign(new Error(table.error), { answered: true });
      return nearestRow(table, cat);
    }, {
      signal, timeoutMs: VIZIER_TIMEOUT_MS,
      onLater: (later, why) => { if (!signal.aborted) online.status(`VizieR at CDS ${why === 'slow' ? `has not answered within ${VIZIER_MIRRORS_AFTER_MS / 1000} s` : 'could not be reached'}: asking ${later.map((x) => x.label).join(' and ')} as well…`); },
    });
    if (!r.src) throw new OnlineError(`${cat.label}: no VizieR server answered (${r.problems.join('; ')}).`);
    return { row: r.result, via: r.src.label };
  }

  el.lookup.addEventListener('click', () => online.busy(el.lookup, 'Looking up…', async () => {
    const signal = online.begin('star-facts');
    try {
      const pos = await online.targetPosition(signal);
      const radius = Math.min(60, Math.max(0.5, Number(el.radius.value) || 5));
      online.status(`Asking VizieR about ${pos.label}…`);
      const answers = await Promise.allSettled(STAR_CATALOGS.map((c) => askCatalog(c, pos, radius, signal)));
      if (signal.aborted) return;
      const found = {}, failed = [], mirrors = new Set();
      STAR_CATALOGS.forEach((c, i) => {
        const a = answers[i];
        if (a.status === 'fulfilled') {
          found[c.key] = a.value.row;
          if (a.value.via !== VIZIER_SERVERS[0].label) mirrors.add(a.value.via);
        } else { found[c.key] = null; failed.push(c.label); }
      });
      if (failed.length === STAR_CATALOGS.length) throw answers[0].reason;
      const s = starSummary(found, fmt);
      const label = `${pos.label} (${formatRA(pos.ra)} ${formatDec(pos.dec)})`;
      lastStar = { label, summary: s };
      renderStar(s);
      const missing = STAR_CATALOGS.filter((c) => !found[c.key] && !failed.includes(c.label)).map((c) => c.label);
      online.status(s.rows.length
        ? `${pos.label}: ${s.rows.length} catalog${s.rows.length === 1 ? '' : 's'} within ${radius}″${missing.length ? `; none in ${missing.join(', ')}` : ''}${failed.length ? `; ${failed.join(', ')} could not be reached` : ''}${mirrors.size ? ` (from ${[...mirrors].join(' and ')})` : ''}`
        : `No star in these catalogs within ${radius}″ of ${pos.label}. Check the position, or make the radius larger.`, s.rows.length ? '' : 'warn');
    } catch (err) { online.fail(err); }
  }));

  function renderStar(s) {
    const head = [s.sptype ? `Type ${s.sptype}` : 'No published spectral type', Number.isFinite(s.v) ? `V ${fmt(s.v)}` : '', Number.isFinite(s.bv) ? `B−V ${fmt(s.bv)}` : ''].filter(Boolean).join(' · ');
    el.summary.replaceChildren(document.createTextNode(head));
    if (s.use) el.summary.append(Object.assign(document.createElement('span'), { className: 'use', textContent: `${s.sptype}: ${s.use}.` }));
    el.summary.hidden = false;
    el.body.replaceChildren(...s.rows.map(([cat, values, sep]) => {
      const tr = document.createElement('tr');
      for (const t of [cat, values, Number.isFinite(sep) ? sep.toFixed(1) : '']) tr.append(Object.assign(document.createElement('td'), { textContent: t }));
      return tr;
    }));
    el.wrap.hidden = !s.rows.length;
    el.copy.disabled = !s.rows.length;
  }

  el.copy.addEventListener('click', () => {
    if (!lastStar) return;
    navigator.clipboard?.writeText(starText(lastStar.label, lastStar.summary)).then(() => online.status('Copied the star’s facts (tab-separated)'), () => online.status('Could not copy to the clipboard', 'error'));
  });

  // ---------------------------------------------------------- Sky image

  for (const s of FINDER_SURVEYS) el.surveys.append(Object.assign(document.createElement('option'), { value: s.id, label: s.label }));
  for (const f of FINDER_FIELDS) el.field.add(new Option(`${f}′`, String(f)));
  el.field.value = '8';
  // Clicking the survey box shows the whole list; the survey comes back if none is chosen (as in Mira MX)
  let surveyBefore = el.survey.value;
  el.survey.addEventListener('focus', () => { surveyBefore = el.survey.value; el.survey.value = ''; });
  el.survey.addEventListener('blur', () => { if (!el.survey.value.trim()) el.survey.value = surveyBefore; });

  /** @type {{img: HTMLImageElement, pos: any, hips: string, fov: number, url: string}|null} */
  let chart = null;

  /** Say where the position angle came from: a keyword (and how it was read), or typed. */
  function showPaFrom(p) {
    el.paFrom.firstChild.textContent = p ? `PA from ${p.key}${p.raw !== null && p.raw !== p.pa ? ` = ${p.raw}` : ''}${p.note ? ` (${p.note})` : ''}. ` : 'PA typed. ';
    el.paFrom.classList.toggle('from-header', !!p);
  }
  el.slitKeys.addEventListener('click', () => ctx.openSlitKeys());
  el.pa.addEventListener('input', () => showPaFrom(null));

  function slitFromSpectrum(quiet = false) {
    const s = slitFromHeader(ctx.currentHeader(), { keys: ctx.slitKeys(), dispAxis: ctx.dispAxis() });
    if (s.pa != null) { el.pa.value = String(s.pa); showPaFrom(s.paFrom); }
    if (s.width != null) el.width.value = String(s.width);
    if (s.length != null) el.length.value = String(s.length);
    const got = [s.pa != null && 'position angle', s.width != null && 'width', s.length != null && 'length'].filter(Boolean);
    if (!quiet) {
      const where = s.paFrom ? ` (the angle, ${s.pa}°, from ${s.paFrom.key})` : '; none of the slit angle keywords is in it (Keywords…)';
      online.status(got.length ? `The slit's ${got.join(', ')} from the header${where}` : 'The header gives no slit position angle, width or length: type them, or add the header\'s keyword with Keywords….', got.length ? '' : 'warn');
    }
  }
  el.slitFromSpec.addEventListener('click', () => slitFromSpectrum(false));

  el.get.addEventListener('click', () => online.busy(el.get, 'Getting…', async () => {
    const signal = online.begin('sky');
    try {
      const pos = await online.targetPosition(signal);
      const hips = el.survey.value.trim() || FINDER_SURVEYS[0].id;
      const fov = Number(el.field.value) || 8;
      const url = finderUrl({ hips, ra: pos.ra, dec: pos.dec, fovArcmin: fov });
      online.status(`Getting ${fov}′ of ${hips} around ${pos.label} from CDS hips2fits…`);
      const buffer = await fetchRemote(url, 'arrayBuffer', signal);
      const k = imageKind(buffer);
      if (k.kind === 'error') throw new OnlineError(`hips2fits: ${k.message}`);
      const img = new Image();
      const blobUrl = URL.createObjectURL(new Blob([buffer], { type: k.kind === 'png' ? 'image/png' : 'image/jpeg' }));
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new OnlineError('hips2fits sent an image the browser could not read.')); img.src = blobUrl; });
      if (signal.aborted) return;
      chart = { img, pos, hips, fov, url };
      el.wrapChart.hidden = false;
      el.png.disabled = el.fits.disabled = false;
      el.credit.textContent = `${hips} through CDS hips2fits (Strasbourg). Check the survey's terms of use before publishing the chart: DSS images are copyrighted.`;
      drawChart();
      online.status(`${pos.label}: ${fov}′ of ${hips}`);
    } catch (err) { online.fail(err); }
  }));

  for (const e of [el.slitOn, el.pa, el.width, el.length]) e.addEventListener('input', () => drawChart());
  new ResizeObserver(() => drawChart()).observe(el.chart);

  /** Draw the chart: the image, the slit, a cross on the object, the compass, the scale bar and the labels. */
  function drawChart(canvas = el.chart, size = null) {
    if (!chart) return;
    const W = size ?? Math.round((canvas.clientWidth || 400) * (window.devicePixelRatio || 1));
    if (!W) return;
    if (canvas.width !== W || canvas.height !== W) { canvas.width = W; canvas.height = W; }
    const g = canvas.getContext('2d');
    const u = W / 400; // line widths and text scale with the chart
    g.drawImage(chart.img, 0, 0, W, W);
    const c = W / 2, pixPerArcsec = W / (chart.fov * 60);
    const ink = '#ffd34d';
    g.lineWidth = 1.5 * u;
    g.strokeStyle = ink;
    if (el.slitOn.checked) {
      const pa = Number(el.pa.value) || 0, wid = Math.max(0, Number(el.width.value) || 0), len = Math.max(0, Number(el.length.value) || 0);
      if (len > 0) {
        const k = slitCorners(pa, Math.max(wid, 1.5 / pixPerArcsec * u), len, pixPerArcsec);
        g.beginPath(); k.forEach((p, i) => (i ? g.lineTo(c + p.x, c + p.y) : g.moveTo(c + p.x, c + p.y))); g.closePath(); g.stroke();
      }
    }
    // A cross with a gap, so the object stays visible
    const gap = 8 * u, arm = 16 * u;
    g.strokeStyle = '#ff5c5c';
    g.beginPath();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.moveTo(c + dx * gap, c + dy * gap); g.lineTo(c + dx * (gap + arm), c + dy * (gap + arm)); }
    g.stroke();
    // Compass: N up, E left
    const cx = W - 34 * u, cy = W - 40 * u, L = 22 * u;
    g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.font = `${12 * u}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, cy - L); g.moveTo(cx, cy); g.lineTo(cx - L, cy); g.stroke();
    g.fillText('N', cx, cy - L - 8 * u); g.fillText('E', cx - L - 8 * u, cy);
    // Scale bar
    const sb = scaleBar(chart.fov), bw = sb.arcmin * 60 * pixPerArcsec;
    g.beginPath(); g.moveTo(14 * u, W - 18 * u); g.lineTo(14 * u + bw, W - 18 * u); g.stroke();
    g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(sb.label, 14 * u, W - 22 * u);
    // Labels
    g.textBaseline = 'top';
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(0, 0, W, 34 * u);
    g.fillStyle = '#fff';
    g.fillText(`${chart.pos.label}   ${formatRA(chart.pos.ra)} ${formatDec(chart.pos.dec)}`, 8 * u, 4 * u);
    g.fillStyle = '#ccc'; g.font = `${10 * u}px system-ui, sans-serif`;
    const slit = el.slitOn.checked ? `   slit PA ${Number(el.pa.value) || 0}°, ${Number(el.width.value) || 0}″ × ${Number(el.length.value) || 0}″` : '';
    g.fillText(`${chart.hips}, ${chart.fov}′ field${slit}`, 8 * u, 19 * u);
  }

  const fileBase = () => (chart ? `finder ${chart.pos.label}`.replace(/[\\/:*?"<>|]+/g, '_').trim() : 'finder');
  el.png.addEventListener('click', () => {
    if (!chart) return;
    const off = document.createElement('canvas');
    drawChart(off, 1000);
    off.toBlob((blob) => { if (blob) ctx.offerFile(`${fileBase()}.png`, blob); }, 'image/png');
  });
  el.fits.addEventListener('click', () => online.busy(el.fits, 'Getting…', async () => {
    if (!chart) return;
    const signal = online.begin('sky-fits');
    try {
      const hips = fitsSurvey(chart.hips);
      if (!hips) throw new OnlineError(`${chart.hips} is a color picture, with no values to save as FITS: choose one of its bands as the survey.`);
      online.status(`Getting ${hips} as FITS…`);
      const buffer = await fetchRemote(finderUrl({ hips, ra: chart.pos.ra, dec: chart.pos.dec, fovArcmin: chart.fov, format: 'fits' }), 'arrayBuffer', signal);
      const k = imageKind(buffer);
      if (k.kind !== 'fits') throw new OnlineError(`hips2fits: ${k.message ?? 'the answer was not a FITS file'}`);
      await ctx.offerFile(`${fileBase()} ${hips.split('/').slice(2).join('-')}.fits`.replace(/[\\/:*?"<>|]+/g, '_'), new Blob([buffer], { type: 'application/fits' }));
      online.status(`${hips} saved as FITS${hips !== chart.hips ? ` (the values behind the ${chart.hips} picture)` : ''}`);
    } catch (err) { online.fail(err); }
  }));

  // The slit from the header when a tab is first opened
  $('tabSky').addEventListener('click', () => { if (!chart) slitFromSpectrum(true); });
}
