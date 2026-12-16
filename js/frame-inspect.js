/**
 * Frame inspection (from Mira MX's row and column plots, pixel table, magnifier
 * and region histogram), for the 2-D frame above the plot. The values are the
 * frame's own, never the displayed picture, so they don't depend on the
 * stretch or color map.
 *
 * Coordinates: x and y are 0-based pixels of the frame as stored in the file
 * (x along NAXIS1); the frame view works in dispersion and spatial pixels, and
 * frameXY / frameDS convert between the two. The functions above the drawing
 * code have no DOM (they are unit-tested).
 */

/** File pixel (x, y) of dispersion and spatial pixels (d, s). */
export const frameXY = (frame, d, s) => (frame.dispAxis === 1 ? { x: d, y: s } : { x: s, y: d });
/** Dispersion and spatial pixels (d, s) of file pixel (x, y). */
export const frameDS = (frame, x, y) => (frame.dispAxis === 1 ? { d: x, s: y } : { d: y, s: x });

/** The value at dispersion and spatial pixels (d, s), NaN off the frame. */
export function frameValue(frame, d, s) {
  const { data, width, height } = frame;
  const { x, y } = frameXY(frame, d, s);
  return x >= 0 && x < width && y >= 0 && y < height ? data[y * width + x] : NaN;
}

/**
 * The row plot: the values along the dispersion at spatial pixel s, for dispersion pixels from…to (inclusive).
 * @returns {{values: Float64Array, from: number, to: number, s: number}}
 */
export function rowValues(frame, s, from, to) {
  const n = Math.max(0, to - from + 1);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) values[i] = frameValue(frame, from + i, s);
  return { values, from, to, s };
}

/**
 * The column plot: the values across the slit (every spatial pixel) at dispersion pixel d.
 * @returns {{values: Float64Array, from: number, to: number, d: number}}
 */
export function columnValues(frame, d) {
  const nS = frame.dispAxis === 1 ? frame.height : frame.width;
  const values = new Float64Array(nS);
  for (let s = 0; s < nS; s++) values[s] = frameValue(frame, d, s);
  return { values, from: 0, to: nS - 1, d };
}

/** Width and height of the pixel table: the default, and the choices (as in Mira MX). */
export const PIXEL_TABLE_SIZE = 5;
export const PIXEL_TABLE_SIZES = [5, 7, 9];

/**
 * The values of the n × n file pixels centered on (x, y), rows from the highest y down (as an unrotated image shows them).
 * @returns {{x: number, y: number, n: number, columns: number[], rows: {y: number, cells: {x: number, value: number, inside: boolean}[]}[]}}
 */
export function pixelTable(image, x, y, n = PIXEL_TABLE_SIZE) {
  const { data, width, height } = image;
  const cx = Math.floor(x), cy = Math.floor(y);
  const h = Math.floor(n / 2);
  const columns = Array.from({ length: n }, (_, i) => cx - h + i);
  const rows = [];
  for (let j = n - 1; j >= 0; j--) {
    const row = cy - h + j;
    rows.push({
      y: row,
      cells: columns.map((col) => {
        const inside = col >= 0 && col < width && row >= 0 && row < height;
        return { x: col, value: inside ? data[row * width + col] : NaN, inside };
      }),
    });
  }
  return { x: cx, y: cy, n, columns, rows };
}

/** Tab-separated text of a pixel table (1-based FITS pixel numbers), for a spreadsheet. */
export function pixelTableText(t, format = String) {
  const cell = (c) => (!c.inside ? '' : Number.isNaN(c.value) ? 'NaN' : format(c.value));
  return [
    `# ${t.n} x ${t.n} pixels centered on ${t.x + 1}, ${t.y + 1}; rows are y, columns are x`,
    ['y \\ x', ...t.columns.map((c) => c + 1)].join('\t'),
    ...t.rows.map((r) => [r.y + 1, ...r.cells.map(cell)].join('\t')),
  ].join('\n');
}

/** Square widths of the region histogram, in pixels, and its vertical scales (as in Mira MX). */
export const REGION_WIDTHS = [15, 25, 50, 100];
export const REGION_SCALES = { linear: 'Linear', log: 'Log' };
const MAX_BINS = 60;

/** Statistics of the finite values (blank ones counted apart). */
export function regionStats(values) {
  const finite = [];
  let blank = 0;
  for (let k = 0; k < values.length; k++) {
    const v = values[k];
    if (Number.isFinite(v)) finite.push(v); else blank++;
  }
  const n = finite.length;
  if (!n) return { n: 0, blank, min: NaN, max: NaN, mean: NaN, median: NaN, std: NaN, sum: 0, integer: false };
  finite.sort((a, b) => a - b);
  let sum = 0, integer = true;
  for (const v of finite) { sum += v; if (integer && !Number.isInteger(v)) integer = false; }
  const mean = sum / n;
  let ss = 0;
  for (const v of finite) ss += (v - mean) * (v - mean);
  const mid = n >> 1;
  const median = n % 2 ? finite[mid] : (finite[mid - 1] + finite[mid]) / 2;
  return { n, blank, min: finite[0], max: finite[n - 1], mean, median, std: n > 1 ? Math.sqrt(ss / (n - 1)) : 0, sum, integer };
}

/** Bins for a sample: one per value for integers of a small range, else about √n (8 to 60). */
export function chooseBins(stats) {
  const { n, min, max, integer } = stats;
  if (!n) return { lo: 0, width: 1, count: 0 };
  if (max === min) return { lo: min - 0.5, width: 1, count: 1 };
  if (integer && max - min + 1 <= MAX_BINS) return { lo: min - 0.5, width: 1, count: max - min + 1 };
  const count = Math.max(8, Math.min(MAX_BINS, Math.round(Math.sqrt(n))));
  if (integer) {
    const width = Math.ceil((max - min + 1) / count);
    return { lo: min - 0.5, width, count: Math.ceil((max - min + 1) / width) };
  }
  return { lo: min, width: (max - min) / count, count };
}

/** Count the finite values into bins; the top edge belongs to the last bin. */
export function binValues(values, bins) {
  const counts = new Uint32Array(bins.count);
  if (!bins.count) return counts;
  for (let k = 0; k < values.length; k++) {
    const v = values[k];
    if (!Number.isFinite(v)) continue;
    let i = Math.floor((v - bins.lo) / bins.width);
    if (i >= bins.count) i = bins.count - 1;
    if (i < 0) i = 0;
    counts[i]++;
  }
  return counts;
}

/** Histogram and statistics of the n × n file pixels centered on (x, y). */
export function regionHistogram(image, x, y, n) {
  const { data, width, height } = image;
  const x0 = Math.floor(x) - Math.floor(n / 2), y0 = Math.floor(y) - Math.floor(n / 2);
  const values = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const col = x0 + i, row = y0 + j;
      values[j * n + i] = row >= 0 && row < height && col >= 0 && col < width ? data[row * width + col] : NaN;
    }
  }
  const stats = regionStats(values);
  const bins = chooseBins(stats);
  const counts = binValues(values, bins);
  return { x: Math.floor(x), y: Math.floor(y), n, x0, y0, stats, bins, counts, center: values[Math.floor(n / 2) * n + Math.floor(n / 2)] };
}

/** Tab-separated text of a region histogram, for a spreadsheet. */
export function regionHistogramText(h, format = String) {
  const s = h.stats;
  const lines = [
    `# Region ${h.n} x ${h.n} pixels centered on ${h.x + 1}, ${h.y + 1} (FITS pixels ${h.x0 + 1}-${h.x0 + h.n}, ${h.y0 + 1}-${h.y0 + h.n})`,
    `# Pixels ${s.n}${s.blank ? `, blank or off the frame ${s.blank}` : ''}`,
    `# Mean ${format(s.mean)}  Median ${format(s.median)}  Std dev ${format(s.std)}  Min ${format(s.min)}  Max ${format(s.max)}`,
    'bin_low\tbin_high\tcount',
  ];
  for (let i = 0; i < h.counts.length; i++) {
    const lo = h.bins.lo + i * h.bins.width;
    lines.push(`${format(lo)}\t${format(lo + h.bins.width)}\t${h.counts[i]}`);
  }
  return lines.join('\n');
}

/** Magnifier zoom factors (relative to the frame as shown) and loupe sizes, as in Mira MX. */
export const MAGNIFIER_FACTORS = [3, 5, 9, 15, 25];
export const MAGNIFIER_SIZES = { s: ['Small', 128], m: ['Medium', 176], l: ['Large', 256] };

/** Plot scale: [lo, hi] of the finite values, and the mapping of a value to 0…1 (log: shifted so the lowest sits on the axis). */
export function plotScale(values, log = false) {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!(hi >= lo)) return null;
  if (hi === lo) { lo -= 0.5; hi += 0.5; }
  if (!log) return { lo, hi, f: (v) => (v - lo) / (hi - lo) };
  const top = Math.log10(1 + hi - lo);
  return { lo, hi, f: (v) => Math.log10(1 + Math.max(0, v - lo)) / top };
}

// ---------------------------------------------------------------- drawing

const cssVar = (el, n, f) => getComputedStyle(el).getPropertyValue(n).trim() || f;

/**
 * A small line plot of values against pixel index, with the pixel under the cursor marked.
 * @param {HTMLCanvasElement} canvas
 * @param {{values: Float64Array, from: number}} series  from: the pixel number (0-based) of values[0]
 * @param {{marker?: number, log?: boolean, step?: boolean, label?: string, format?: (v: number) => string, textRight?: number}} o
 */
export function drawLinePlot(canvas, series, o = {}) {
  const dpr = window.devicePixelRatio || 1;
  const Wc = canvas.clientWidth, Hc = canvas.clientHeight;
  if (!Wc || !Hc) return;
  if (canvas.width !== Math.round(Wc * dpr) || canvas.height !== Math.round(Hc * dpr)) { canvas.width = Math.round(Wc * dpr); canvas.height = Math.round(Hc * dpr); }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = cssVar(canvas, '--plot-bg', '#0b0e14'); g.fillRect(0, 0, Wc, Hc);
  const vals = series?.values;
  if (!vals?.length) return;
  const sc = plotScale(vals, o.log);
  const L = 4, R = 4, T = 14, B = 4, pw = Wc - L - R, ph = Hc - T - B, n = vals.length;
  const X = (i) => L + ((i + 0.5) / n) * pw, Y = (v) => T + ph - (sc ? sc.f(v) : 0) * ph;
  if (o.marker != null && o.marker >= series.from && o.marker < series.from + n) {
    g.strokeStyle = cssVar(canvas, '--plot-cursor', '#7fb4ff'); g.setLineDash([3, 3]); g.lineWidth = 1;
    const mx = Math.round(X(o.marker - series.from)) + 0.5;
    g.beginPath(); g.moveTo(mx, T); g.lineTo(mx, T + ph); g.stroke(); g.setLineDash([]);
  }
  if (sc) {
    g.strokeStyle = cssVar(canvas, '--plot-line', '#ffbe50'); g.lineWidth = 1.2; g.beginPath();
    let pen = false;
    const w = pw / n;
    for (let i = 0; i < n; i++) {
      const v = vals[i];
      if (!Number.isFinite(v)) { pen = false; continue; }
      const y = Y(v);
      if (o.step) {
        const x0 = L + i * w, x1 = x0 + w;
        if (pen) g.lineTo(x0, y); else g.moveTo(x0, y);
        g.lineTo(x1, y);
      } else if (pen) g.lineTo(X(i), y); else g.moveTo(X(i), y);
      pen = true;
    }
    g.stroke();
  }
  g.fillStyle = cssVar(canvas, '--plot-text', '#8a94a8'); g.font = '10px system-ui, sans-serif'; g.textBaseline = 'top';
  g.textAlign = 'left'; g.fillText(o.label ?? '', L, 1);
  // (o.textRight: room at the right of the top line, for a button over the plot)
  if (sc) { g.textAlign = 'right'; const fmt = o.format ?? String; g.fillText(`${fmt(sc.lo)} – ${fmt(sc.hi)}${o.log ? ' (log)' : ''}`, Wc - R - (o.textRight ?? 0), 1); }
}

/** Draw a region histogram: bars, with the bin of the center pixel and the mean marked. */
export function drawRegionHistogram(canvas, h, log = false) {
  const dpr = window.devicePixelRatio || 1;
  const Wc = canvas.clientWidth, Hc = canvas.clientHeight;
  if (!Wc || !Hc) return;
  if (canvas.width !== Math.round(Wc * dpr) || canvas.height !== Math.round(Hc * dpr)) { canvas.width = Math.round(Wc * dpr); canvas.height = Math.round(Hc * dpr); }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = cssVar(canvas, '--plot-bg', '#0b0e14'); g.fillRect(0, 0, Wc, Hc);
  if (!h?.counts.length) return;
  const L = 4, R = 4, T = 4, B = 4, pw = Wc - L - R, ph = Hc - T - B;
  let top = 0;
  for (const c of h.counts) top = Math.max(top, c);
  const f = (c) => (log ? Math.log10(1 + c) / Math.log10(1 + top) : c / top);
  const bw = pw / h.counts.length;
  const ci = Number.isFinite(h.center) ? Math.min(h.counts.length - 1, Math.max(0, Math.floor((h.center - h.bins.lo) / h.bins.width))) : -1;
  for (let i = 0; i < h.counts.length; i++) {
    const bh = f(h.counts[i]) * ph;
    g.fillStyle = i === ci ? cssVar(canvas, '--plot-cursor', '#7fb4ff') : cssVar(canvas, '--hist-bar', '#6b7a99');
    g.fillRect(L + i * bw + 0.5, T + ph - bh, Math.max(1, bw - 1), bh);
  }
  if (Number.isFinite(h.stats.mean)) {
    const mx = L + ((h.stats.mean - h.bins.lo) / (h.bins.width * h.counts.length)) * pw;
    g.strokeStyle = cssVar(canvas, '--plot-line', '#ffbe50'); g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(Math.round(mx) + 0.5, T); g.lineTo(Math.round(mx) + 0.5, T + ph); g.stroke(); g.setLineDash([]);
  }
}
