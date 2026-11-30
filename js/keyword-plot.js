/**
 * Keyword plot: plot the value of a FITS header keyword across the open
 * images — a light curve from a keyword that holds a measurement, or a trend
 * such as airmass or CCD temperature over a night. The value can be plotted
 * against the image number (the order in the IMAGES list), another numeric
 * keyword, or a date/time keyword such as DATE-OBS.
 *
 * This module gathers the numbers and draws the plot; app.js supplies the
 * card and the controls.
 */

/** Structural and bookkeeping keywords that are never worth plotting. */
const SKIP = new Set([
  'SIMPLE', 'BITPIX', 'NAXIS', 'EXTEND', 'PCOUNT', 'GCOUNT', 'BZERO', 'BSCALE', 'BLANK',
  'TFIELDS', 'THEAP', 'EXTVER', 'EXTLEVEL', 'GROUPS', 'END',
]);

/** Is this a keyword whose value we would plot (not structural, not an axis/table-column descriptor)? */
function plottable(keyword) {
  return keyword && !SKIP.has(keyword) && !/^(NAXIS|TBCOL|TFORM|TTYPE|TUNIT|TDISP|TSCAL|TZERO|TNULL|TDIM|PV|PC|CD|CRPIX|CRVAL|CDELT|CROTA|CUNIT|CTYPE)\d/.test(keyword);
}

/**
 * Parse a FITS date/time string to a sortable number.
 *   "YYYY-MM-DDThh:mm:ss[.sss]" or "YYYY-MM-DD"  → milliseconds since the epoch (UTC)
 *   "hh:mm:ss[.sss]"                             → seconds since midnight
 * Returns { n, kind: 'datetime' | 'time' }, or null if it is not a date/time.
 */
export function parseFitsTime(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}(?:\.\d+)?))?$/.exec(s);
  if (m) {
    const [, Y, Mo, D, h = '0', mi = '0', se = '0'] = m;
    const base = Date.UTC(+Y, +Mo - 1, +D, +h, +mi, 0);
    return Number.isFinite(base) ? { n: base + Math.round(parseFloat(se) * 1000), kind: 'datetime' } : null;
  }
  m = /^(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(s);
  if (m) {
    const sec = +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]);
    return Number.isFinite(sec) ? { n: sec, kind: 'time' } : null;
  }
  return null;
}

/**
 * The keywords that have a finite numeric value in at least one of the
 * headers, sorted alphabetically.
 */
export function numericKeywords(headers) {
  const set = new Set();
  for (const h of headers) {
    for (const c of h.cards) {
      if (typeof c.value === 'number' && Number.isFinite(c.value) && plottable(c.keyword)) set.add(c.keyword);
    }
  }
  return [...set].sort();
}

/** The keywords whose value parses as a date or time in at least one header. */
export function timeKeywords(headers) {
  const set = new Set();
  for (const h of headers) {
    for (const c of h.cards) {
      if (typeof c.value === 'string' && plottable(c.keyword) && parseFitsTime(c.value)) set.add(c.keyword);
    }
  }
  return [...set].sort();
}

/** The special x-axis value: the image's position in the list, 1..N. */
export const X_IMAGE_NUMBER = '__index__';

/** Resolve a header value to a number for plotting: a plain number, or a parsed date/time. */
function resolveValue(header, key) {
  const v = header.get(key);
  if (typeof v === 'number' && Number.isFinite(v)) return { n: v, kind: null, raw: v };
  const t = parseFitsTime(v);
  return t ? { n: t.n, kind: t.kind, raw: v } : null;
}

/**
 * Build the series of points for a keyword across images.
 * @param {{name: string, header: {get: (k: string) => any}}[]} images  in list order
 * @param {{y: string, x?: string}} opts  keyword for the y axis; x keyword, or X_IMAGE_NUMBER
 * @returns {{points: {x: number, y: number, xRaw: any, yRaw: any, name: string, index: number}[],
 *   skipped: number, xLabel: string, yLabel: string, xIsIndex: boolean,
 *   xKind: 'datetime'|'time'|null, yKind: 'datetime'|'time'|null}}
 */
export function keywordSeries(images, { y, x = X_IMAGE_NUMBER }) {
  const points = [];
  let skipped = 0, xKind = null, yKind = null;
  images.forEach((im, i) => {
    const yr = resolveValue(im.header, y);
    const xr = x === X_IMAGE_NUMBER ? { n: i + 1, kind: null, raw: i + 1 } : resolveValue(im.header, x);
    if (!yr || !xr) { skipped++; return; }
    if (yr.kind) yKind = yr.kind;
    if (xr.kind) xKind = xr.kind;
    points.push({ x: xr.n, y: yr.n, xRaw: xr.raw, yRaw: yr.raw, name: im.name, index: i + 1 });
  });
  return { points, skipped, xLabel: x === X_IMAGE_NUMBER ? 'Spectrum number' : x, yLabel: y, xIsIndex: x === X_IMAGE_NUMBER, xKind, yKind };
}

const pad = (n) => String(n).padStart(2, '0');

/** A short, non-exponential-when-possible label for a plain number. */
function fmtNum(v) {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a !== 0 && (a < 1e-3 || a >= 1e6)) return v.toExponential(2);
  const s = (Math.round(v * 1e6) / 1e6).toString();
  return s.length > 10 ? v.toPrecision(6).replace(/\.?0+$/, '') : s;
}

/** Format a time/datetime axis value (span in the same units decides date vs clock). */
function fmtTime(v, kind, span) {
  if (kind === 'time') { const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60); return `${pad(h)}:${pad(m)}`; }
  if (kind === 'datetime') {
    const d = new Date(v);
    return span < 36 * 3600e3 ? `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  return fmtNum(v);
}

/** The raw value as shown in the hover tooltip and CSV (the header's own text for a date/time). */
export function rawText(raw) {
  return typeof raw === 'string' ? raw : fmtNum(raw);
}

/** "Nice" axis bounds [lo, hi] a little outside the data (equal values get a padded range). */
function bounds(vals) {
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (!(hi > lo)) { const p = Math.abs(lo) || 1; lo -= p * 0.5; hi += p * 0.5; }
  else { const pad = (hi - lo) * 0.06; lo -= pad; hi += pad; }
  return [lo, hi];
}

/**
 * Draw the plot on a canvas 2D context sized W×H (device pixels).
 * `colors` supplies ink, dim, grid, point and line colors.
 */
export function drawKeywordPlot(ctx, W, H, series, colors, dpr = 1) {
  const { points, xLabel, yLabel, xIsIndex, xKind, yKind } = series;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.font = `${11 * dpr}px ui-monospace, Consolas, monospace`;
  ctx.textBaseline = 'alphabetic';
  if (!points.length) {
    ctx.fillStyle = colors.dim;
    ctx.textAlign = 'center';
    ctx.font = `${12 * dpr}px system-ui, sans-serif`;
    ctx.fillText('No spectrum has a value for this keyword', W / 2, H / 2);
    return null;
  }
  const left = 70 * dpr, right = 14 * dpr, top = 10 * dpr, bottom = 34 * dpr;
  const pw = W - left - right, ph = H - top - bottom;
  const [xlo, xhi] = bounds(points.map((p) => p.x));
  const [ylo, yhi] = bounds(points.map((p) => p.y));
  const tx = (v) => left + ((v - xlo) / (xhi - xlo)) * pw;
  const ty = (v) => top + ph - ((v - ylo) / (yhi - ylo)) * ph;
  const xSpan = xhi - xlo, ySpan = yhi - ylo;
  const tick = (v) => fmtNum(+v.toPrecision(5)); // ticks to five figures (Mira MX Spec), so they stay clear of the axis title
  const xTick = (v) => (xKind ? fmtTime(v, xKind, xSpan) : xIsIndex ? String(Math.round(v)) : tick(v));
  const yTick = (v) => (yKind ? fmtTime(v, yKind, ySpan) : tick(v));

  // Axes frame
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1 * dpr;
  ctx.strokeRect(left + 0.5 * dpr, top + 0.5 * dpr, pw, ph);

  // Ticks: low, middle, high on each axis
  ctx.fillStyle = colors.dim;
  const ticks = (lo, hi) => [lo, (lo + hi) / 2, hi];
  ctx.textAlign = 'right';
  for (const v of ticks(ylo, yhi)) {
    const y = ty(v);
    ctx.strokeStyle = colors.grid;
    ctx.beginPath(); ctx.moveTo(left - 3 * dpr, y + 0.5 * dpr); ctx.lineTo(left, y + 0.5 * dpr); ctx.stroke();
    ctx.fillText(yTick(v), left - 6 * dpr, y + 3.5 * dpr);
  }
  ctx.textAlign = 'center';
  for (const v of ticks(xlo, xhi)) {
    const x = tx(v);
    ctx.beginPath(); ctx.moveTo(x + 0.5 * dpr, top + ph); ctx.lineTo(x + 0.5 * dpr, top + ph + 3 * dpr); ctx.stroke();
    ctx.fillText(xTick(v), x, top + ph + 15 * dpr);
  }

  // Connect the points when the x axis has a natural order: the image number, or time
  if ((xIsIndex || xKind) && points.length > 1) {
    const line = xIsIndex ? points : [...points].sort((a, b) => a.x - b.x);
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1.25 * dpr;
    ctx.beginPath();
    line.forEach((p, i) => (i ? ctx.lineTo(tx(p.x), ty(p.y)) : ctx.moveTo(tx(p.x), ty(p.y))));
    ctx.stroke();
  }
  // Points
  ctx.fillStyle = colors.point;
  for (const p of points) { ctx.beginPath(); ctx.arc(tx(p.x), ty(p.y), 2.6 * dpr, 0, 2 * Math.PI); ctx.fill(); }

  // Axis titles
  ctx.fillStyle = colors.ink;
  ctx.textAlign = 'center';
  ctx.font = `${11 * dpr}px system-ui, sans-serif`;
  ctx.fillText(xLabel + (xKind ? ' (UTC)' : ''), left + pw / 2, H - 4 * dpr);
  ctx.save();
  ctx.translate(11 * dpr, top + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(yLabel, 0, 0);
  ctx.restore();

  // Return the plot geometry so the card can find the point nearest the cursor
  return { tx, ty, left, right, top, bottom, pw, ph };
}

/** The series as CSV text (image number, name, x, y), using the header's own values. */
export function keywordSeriesCSV(series) {
  const rows = [['spectrum', 'name', series.xLabel, series.yLabel].join(',')];
  for (const p of series.points) rows.push([p.index, `"${String(p.name).replace(/"/g, '""')}"`, rawText(p.xRaw), rawText(p.yRaw)].join(','));
  return rows.join('\n');
}
