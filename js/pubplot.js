/**
 * Publication plots: one graph, drawn for a paper or a slide, from the data any of Mira's graphs sends it.
 * A graph is described once as series of x and y values with axis titles and units (a "spec"); this module draws
 * it on a 2D drawing context (a canvas for the screen and PNG, or an SvgContext for SVG) at a size in points
 * (1/72 inch), with a frame, ticks on all four sides (major and minor), labeled axes, an optional title, grid and
 * legend, in a journal's serif or sans-serif lettering. No DOM: the window that shows it is in app.js.
 *
 * Labels take light markup: x^{2} or x^2 (superscript), m_{V} or m_V (subscript); a plain "-" before a digit in
 * a tick label is drawn as a minus sign.
 */
// (tickParts from Mira MX's lightcurve.js)
/**
 * How to write a tick value v on an axis whose ticks are `step` apart, so that neighbouring ticks always read
 * differently: {fixed} with the decimals the step needs (up to 13 characters: 1002000, 100000000.001,
 * 5000000000005), or {mant, exp} (v = mant × 10^exp) with as many digits as the step needs, for large values in
 * coarse steps (3.1 × 10^12), tiny values, and fixed forms longer than 13 characters.
 */
function tickParts(v, step) {
  if (v === 0 || !Number.isFinite(v)) return { fixed: v === 0 ? '0' : String(v) };
  const a = Math.abs(v), s = Math.abs(step) > 0 ? Math.abs(step) : a;
  let dec = Math.max(0, Math.ceil(-Math.log10(s) - 1e-9));
  while (dec < 15 && Math.abs(Math.round(s * 10 ** dec) - s * 10 ** dec) > 1e-6) dec++;
  const fixed = (Object.is(+v.toFixed(dec), -0) ? 0 : v).toFixed(Math.min(dec, 20));
  if (!((a >= 1e6 && s >= 1e6) || a < 1e-4 || fixed.replace('-', '').length > 13)) return { fixed };
  let exp = Math.floor(Math.log10(a));
  const sig = Math.min(15, Math.max(3, Math.ceil(Math.log10(a / s) - 1e-9) + 1));
  let mant = (v / 10 ** exp).toPrecision(sig);
  if (Math.abs(+mant) >= 10) { exp++; mant = (v / 10 ** exp).toPrecision(sig); }
  return { mant, exp };
}


/** Size presets in inches: a journal's single and double columns, a slide, and a square panel. */
export const PUB_SIZES = {
  single: { label: 'One column (3.5 × 2.6 in)', w: 3.5, h: 2.6 },
  double: { label: 'Two columns (7 × 4.3 in)', w: 7, h: 4.3 },
  slide: { label: 'Slide (10 × 5.6 in)', w: 10, h: 5.6 },
  square: { label: 'Square (3.5 × 3.5 in)', w: 3.5, h: 3.5 },
  custom: { label: 'Custom', w: null, h: null },
};
export const PUB_FONTS = {
  serif: { label: 'Serif (Times)', css: '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif' },
  sans: { label: 'Sans serif (Helvetica)', css: 'Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif' },
};
export const PUB_STYLES = { line: 'Line', points: 'Points', both: 'Line + points', step: 'Step line' };
/** Point markers: filled and open shapes, and two made of strokes. */
export const PUB_MARKERS = {
  circle: '● Circle', 'circle-open': '○ Circle', square: '■ Square', 'square-open': '□ Square',
  triangle: '▲ Triangle', 'triangle-open': '△ Triangle', diamond: '◆ Diamond', 'diamond-open': '◇ Diamond',
  plus: '+ Plus', cross: '× Cross',
};
/** The markers the series take in turn, until one is chosen: filled shapes first, then open ones. */
export const PUB_MARKER_ORDER = ['circle', 'square', 'triangle', 'diamond', 'circle-open', 'square-open', 'triangle-open', 'diamond-open', 'plus', 'cross'];
/** Monochrome: the series are told apart by their dashes (in line widths) and markers instead of colors. */
export const PUB_DASHES = [[], [4, 2], [1, 1.6], [5, 1.6, 1, 1.6], [2.5, 2.5], [6, 2, 1, 2, 1, 2]];
export const PUB_COLOR_MODES = { color: 'Color', mono: 'Black (monochrome)' };
export const PUB_LEGEND = { off: 'Off', ur: 'Upper right', ul: 'Upper left', lr: 'Lower right', ll: 'Lower left', right: 'Right of the plot', below: 'Below the plot', beside: 'Beside each spectrum' };
/** Legends outside the plot box: the box gives up room for them, keeping at least 1 − PUB_LEGEND_OUTSIDE of its width (at
 *  the right) or height (below). */
export const PUB_LEGEND_OUTSIDE = 0.4;
/** The first series black, the others the Okabe–Ito colors, which colorblind readers and grayscale printing tell apart. */
export const PUB_COLORS = ['#000000', '#0072b2', '#d55e00', '#009e73', '#cc79a7', '#e69f00', '#56b4e9', '#f0e442'];

/** The look a publication plot starts with (kept with the settings). */
export const PUB_DEFAULTS = {
  size: 'single', w: 3.5, h: 2.6, font: 'serif', fontSize: 9, lineWidth: 0.8, markerSize: 2.5,
  ticks: 'in', minor: true, mirror: true, grid: false, legend: 'ur', legendSize: 'auto', dpi: 600, colors: 'color',
};
/** The legend's lettering (and the names beside the spectra): Auto (a little smaller than the plot's, 0.9 of it) or a size in points. */
export const PUB_LEGEND_SIZES = ['auto', 5, 6, 7, 8, 9, 10, 11, 12, 14];
/** A legend inside the plot box may take at most this share of its width and height; any legend too large for its
 *  room is drawn smaller, down to PUB_LEGEND_SHRINK of its size (and never under 5 pt), or else not at all, so it never
 *  hides the data. */
export const PUB_LEGEND_ROOM = 0.5, PUB_LEGEND_SHRINK = 0.7;

/**
 * The legend's layout for its room: the layout at the lettering asked for (or Auto), made smaller in steps when it is
 * wider than maxW or taller than maxH; hidden: true when it still doesn't fit.
 * @param {(size: number) => {w: number, h: number}} measure  the legend laid out at a lettering size
 */
export function fitLegend(measure, asked, maxW, maxH) {
  const floor = Math.max(5, asked * PUB_LEGEND_SHRINK);
  for (let size = asked; ; size = Math.max(floor, size * 0.92)) {
    const lay = measure(size);
    if (lay.w <= maxW + 1e-9 && lay.h <= maxH + 1e-9) return { ...lay, size, asked, shrunk: size < asked - 1e-9, hidden: false };
    if (size <= floor) return { ...lay, size, asked, shrunk: false, hidden: true };
  }
}

/** A series name split into lines no wider than maxW, at spaces (not inside {…} markup); a single word may be wider. */
function wrapName(ctx, name, size, family, maxW) {
  const words = [];
  let cur = '', depth = 0;
  for (const ch of String(name)) {
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === ' ' && depth === 0) { if (cur) words.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) words.push(cur);
  const width = (t) => richWidth(ctx, parseRich(t), size, family);
  const lines = [];
  for (const w of words) {
    const next = lines.length ? `${lines[lines.length - 1]} ${w}` : w;
    if (lines.length && width(next) <= maxW) lines[lines.length - 1] = next;
    else lines.push(w);
  }
  return lines.length ? lines : [''];
}

/**
 * The legend laid out at lettering ls: { w, h, items: [{ i, x, y, lines }] }, x and y from the box's top-left (y: the
 * middle of the entry's first line). place: 'inside' (one column), 'right' (columns of names wrapped to fit maxW, as
 * many as maxH needs, up to two) or 'below' (rows across maxW).
 */
function layoutLegend(ctx, names, ls, family, place, maxW, maxH) {
  const pad = ls * 0.5, sw = ls * 2, g = ls * 0.4 / 0.9, textH = ls / 0.9, sep = ls * 0.25 / 0.9, step = ls * 1.15, colGap = ls * 1.2;
  const width = (t) => richWidth(ctx, parseRich(t), ls, family);
  const entries = (wrapW) => names.map((n, i) => {
    const lines = wrapW ? wrapName(ctx, n, ls, family, wrapW) : [n];
    return { i, lines, w: sw + g + Math.max(...lines.map(width)), h: textH + (lines.length - 1) * step };
  });
  const box = (cols) => {
    const items = [];
    let w = 0, h = 0;
    cols.forEach((col, c) => {
      const cw = Math.max(0, ...col.map((e) => e.w));
      let y = pad;
      for (const e of col) { items.push({ i: e.i, lines: e.lines, x: pad + w, y: y + textH / 2 }); y += e.h + sep; }
      h = Math.max(h, y - sep + pad);
      w += cw + (c < cols.length - 1 ? colGap : 0);
    });
    return { w: w + pad * 2, h, items };
  };
  if (place === 'inside') return box([entries(0)]);
  if (place === 'right') {
    let best = null;
    for (const n of [1, 2]) {
      const wrapW = (maxW - pad * 2 - (n - 1) * colGap) / n - sw - g;
      const es = entries(Math.max(ls * 3, wrapW));
      // (into n columns of about equal height, in order)
      const total = es.reduce((a, e) => a + e.h + sep, 0), cols = [[]];
      let acc = 0;
      for (const e of es) {
        if (cols.length < n && acc > 0 && acc + e.h / 2 > total / n) { cols.push([]); acc = 0; }
        cols[cols.length - 1].push(e); acc += e.h + sep;
      }
      best = box(cols);
      if (best.h <= maxH) break;
    }
    return best;
  }
  // below: rows across the room, entries in columns of the widest entry's width
  const es = entries(Math.max(ls * 3, maxW - pad * 2 - sw - g));
  const cw = Math.max(...es.map((e) => e.w));
  const perRow = Math.max(1, Math.floor((maxW - pad * 2 + colGap) / (cw + colGap)));
  const items = [];
  let y = pad;
  for (let r = 0; r * perRow < es.length; r++) {
    const row = es.slice(r * perRow, (r + 1) * perRow);
    row.forEach((e, k) => items.push({ i: e.i, lines: e.lines, x: pad + k * (cw + colGap), y: y + textH / 2 }));
    y += Math.max(...row.map((e) => e.h)) + sep;
  }
  const cols = Math.min(perRow, es.length);
  return { w: pad * 2 + cols * cw + (cols - 1) * colGap, h: y - sep + pad, items };
}

/** TeX names for Greek letters and the symbols astronomers use, as \\alpha or \\odot in a label. */
export const PUB_SYMBOLS = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  odot: '⊙', sun: '⊙', oplus: '⊕', earth: '⊕', AA: 'Å', deg: '°', degree: '°', circ: '°', arcmin: '′', arcsec: '″', prime: '′',
  pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', sim: '~', propto: '∝',
  infty: '∞', partial: '∂', nabla: '∇', sqrt: '√', int: '∫', sum: 'Σ', langle: '⟨', rangle: '⟩', rightarrow: '→', to: '→', leftarrow: '←',
  hbar: 'ħ', ell: 'ℓ', micro: 'µ', minus: '−', dagger: '†', star: '⋆', bullet: '•',
};
/** A label with its TeX names (\\alpha, \\odot, \\AA…) turned into their characters; an unknown name stays as typed. */
export function texSymbols(text) {
  return String(text ?? '').replace(/\\([A-Za-z]+)(?:\{\})?/g, (m, name) => PUB_SYMBOLS[name] ?? m);
}

const MINUS = '−';

/** The stacks in a plot: how many groups its series fall in (a spectrum with its continuum and fits is one group). */
export function pubGroups(spec) {
  let n = 0;
  spec.series.forEach((s, i) => { n = Math.max(n, (Number.isInteger(s.group) ? s.group : i) + 1); });
  return n;
}

const groupOf = (s, i) => (Number.isInteger(s.group) ? s.group : i);

/** Each group's median: of its first series' finite values (its spectrum's, not its continuum's), or 1 if none. */
export function groupMedians(spec) {
  const med = new Map();
  spec.series.forEach((s, i) => {
    const g = groupOf(s, i);
    if (med.has(g)) return;
    const v = Array.from(s.y).filter(Number.isFinite).sort((a, b) => a - b);
    const m = v.length ? (v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : NaN;
    med.set(g, Number.isFinite(m) && m !== 0 ? m : 1);
  });
  return med;
}

/**
 * The series as drawn in a stack: with Normalize (o.normalize) each group divided by its median, so spectra of
 * very different brightness can be compared; then each group raised by `offset` above the next one, the first group
 * at the top (o.offset, in Y units; none on a log Y axis).
 */
export function stackSeries(spec, o = {}) {
  let series = spec.series;
  if (o.normalize) {
    const med = groupMedians(spec);
    series = series.map((s, i) => { const m = med.get(groupOf(s, i)); return { ...s, y: Array.from(s.y, (v) => v / m), ...(s.yerr ? { yerr: Array.from(s.yerr, (e) => e / Math.abs(m)) } : {}) }; });
  }
  const off = Number(o.offset);
  if (!(off !== 0 && Number.isFinite(off)) || o.logY) return series;
  const n = pubGroups(spec);
  return series.map((s, i) => {
    const d = (n - 1 - groupOf(s, i)) * off;
    return d ? { ...s, y: Array.from(s.y, (v) => v + d) } : s;
  });
}

/**
 * An offset that sets the spectra of a stack one above the other without touching: the largest spread of a group's
 * values inside the X limits (from the 0.5th to the 99.5th percentile, so a cosmic ray or a dead pixel doesn't
 * count), with a little room; rounded to two significant digits.
 */
export function autoOffset(spec, { xMin = null, xMax = null, normalize = false } = {}) {
  if (normalize) spec = { ...spec, series: stackSeries(spec, { normalize: true }) };
  const lo = Number.isFinite(xMin) ? xMin : -Infinity, hi = Number.isFinite(xMax) ? xMax : Infinity;
  const a = Math.min(lo, hi), b = Math.max(lo, hi);
  const groups = new Map();
  spec.series.forEach((s, i) => {
    const g = Number.isInteger(s.group) ? s.group : i;
    const vals = groups.get(g) ?? [];
    for (let k = 0; k < s.y.length; k++) if (Number.isFinite(s.y[k]) && s.x[k] >= a && s.x[k] <= b) vals.push(s.y[k]);
    groups.set(g, vals);
  });
  let spread = 0;
  for (const vals of groups.values()) {
    if (vals.length < 2) continue;
    vals.sort((p, q) => p - q);
    const at = (f) => vals[Math.min(vals.length - 1, Math.max(0, Math.round(f * (vals.length - 1))))];
    spread = Math.max(spread, at(0.995) - at(0.005));
  }
  if (!(spread > 0)) return 0;
  return +(spread * 1.1).toPrecision(2);
}

/** Light markup → runs of text, each normal (0), superscript (1) or subscript (−1). */
export function parseRich(text) {
  const out = [];
  const s = texSymbols(text);
  let i = 0, buf = '';
  const flush = () => { if (buf) { out.push({ text: buf, shift: 0 }); buf = ''; } };
  while (i < s.length) {
    const c = s[i];
    if ((c === '^' || c === '_') && i + 1 < s.length) {
      const shift = c === '^' ? 1 : -1;
      let part;
      if (s[i + 1] === '{') {
        const end = s.indexOf('}', i + 2);
        if (end < 0) { buf += c; i++; continue; }
        part = s.slice(i + 2, end); i = end + 1;
      } else {
        // One character, or a signed number (10^-3)
        const m = /^[-+−]?\d+(?:\.\d+)?|^./u.exec(s.slice(i + 1));
        part = m[0]; i += 1 + part.length;
      }
      flush();
      out.push({ text: part.replace(/^-/, MINUS), shift });
      continue;
    }
    buf += c; i++;
  }
  flush();
  return out;
}

/** Ticks covering [lo, hi]: major at a nice step (about `count` of them), minor between them. */
export function linearTicks(lo, hi, count = 5) {
  if (!(Number.isFinite(lo) && Number.isFinite(hi)) || hi <= lo) return { major: [], minor: [], step: 1 };
  const raw = (hi - lo) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const m = [1, 2, 2.5, 5, 10].find((f) => f * mag >= raw * 0.999) ?? 10;
  const step = m * mag;
  const sub = m === 2 ? 4 : m === 2.5 ? 5 : m === 5 ? 5 : 5; // minor ticks per major step
  const major = [], minor = [];
  const eps = step * 1e-9;
  for (let k = Math.ceil((lo - eps) / step); k * step <= hi + eps; k++) major.push(+(k * step).toPrecision(15));
  const ms = step / sub;
  for (let k = Math.ceil((lo - eps) / ms); k * ms <= hi + eps; k++) {
    const v = +(k * ms).toPrecision(15);
    if (!major.some((t) => Math.abs(t - v) < ms * 1e-6)) minor.push(v);
  }
  return { major, minor, step };
}

/** Decade ticks for a log axis (values > 0): major at the powers of 10, minor at 2 to 9 times them. */
export function logTicks(lo, hi) {
  if (!(lo > 0 && hi > lo)) return { major: [], minor: [], step: 1 };
  const a = Math.floor(Math.log10(lo)), b = Math.ceil(Math.log10(hi));
  const major = [], minor = [];
  for (let e = a; e <= b; e++) {
    const v = 10 ** e;
    if (v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9)) major.push(v);
    for (let k = 2; k <= 9; k++) { const w = k * v; if (w >= lo && w <= hi) minor.push(w); }
  }
  return { major, minor, step: 10 };
}

/** A tick label: as many decimals as the step needs, the same for every tick, with a true minus sign. */
export function formatTick(v, step) {
  // Neighbouring ticks always read differently (lightcurve.js tickParts): fixed decimals, or a mantissa × 10^n
  const p = tickParts(v, step);
  if (p.fixed !== undefined) return p.fixed.replace('-', MINUS);
  return `${p.mant.replace('-', MINUS)}×10^{${String(p.exp).replace('-', MINUS)}}`;
}

/** The range of the data in the series (finite values, positive ones only for a log axis), padded a little for a linear axis. */
export function dataRange(series, key, { log = false, pad = 0.04, within = null } = {}) {
  let lo = Infinity, hi = -Infinity;
  for (const s of series) {
    const vals = s[key] ?? [];
    for (let i = 0; i < vals.length; i++) {
      let v = vals[i];
      if (!Number.isFinite(v) || (log && !(v > 0))) continue;
      if (within && !(s.x[i] >= within[0] && s.x[i] <= within[1])) continue; // only the points inside the X limits
      const e = key === 'y' && s.yerr ? s.yerr[i] : 0;
      if (lo > v - (e || 0)) lo = v - (e || 0);
      if (hi < v + (e || 0)) hi = v + (e || 0);
    }
  }
  if (!(hi >= lo)) return log ? [1, 10] : [0, 1];
  if (log) return [lo, hi];
  if (hi === lo) return [lo - 1, hi + 1];
  const span = hi - lo;
  return [lo - span * pad, hi + span * pad];
}

/** Rich text: its width at a font size, or drawn at (x, y) with the given alignment. Super/subscripts at 70% size. */
function richWidth(ctx, runs, size, family) {
  let w = 0;
  for (const r of runs) { ctx.font = `${r.shift ? size * 0.7 : size}px ${family}`; w += ctx.measureText(r.text).width; }
  return w;
}
function drawRich(ctx, text, x, y, { size, family, align = 'left', baseline = 'alphabetic' }) {
  const runs = parseRich(text);
  const w = richWidth(ctx, runs, size, family);
  let cx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  // Baseline: 'middle' and 'top' set from the font size, so mixed runs share one baseline
  const by = baseline === 'middle' ? y + size * 0.35 : baseline === 'top' ? y + size * 0.78 : y;
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  for (const r of runs) {
    const fs = r.shift ? size * 0.7 : size;
    ctx.font = `${fs}px ${family}`;
    ctx.fillText(r.text, cx, by - (r.shift === 1 ? size * 0.38 : r.shift === -1 ? -size * 0.18 : 0));
    cx += ctx.measureText(r.text).width;
  }
  return w;
}

/**
 * Draw the plot on `ctx`, whose units are points, over a W × H area at the origin.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{series: Array<{name?: string, x: number[], y: number[], yerr?: number[], style?: string, color?: string}>}} spec
 * @param {{title?: string, xLabel?: string, yLabel?: string, xMin?: number|null, xMax?: number|null, yMin?: number|null,
 *          yMax?: number|null, logX?: boolean, logY?: boolean, font: string, fontSize: number, lineWidth: number,
 *          markerSize: number, ticks: 'in'|'out', minor: boolean, mirror: boolean, grid: boolean, legend: string,
 *          styles?: string[], colors?: string[], names?: string[], legendSize?: 'auto'|number}} o
 * @returns {{plot: {x: number, y: number, w: number, h: number}, legend: null|{size: number, asked: number, shrunk: boolean, hidden: boolean, count: number}}}
 *          where the axes are, and the legend box as drawn (null without one): its lettering, made smaller to fit, or hidden
 */
export function drawPubPlot(ctx, spec, o, W, H) {
  const family = (PUB_FONTS[o.font] ?? PUB_FONTS.serif).css;
  const fs = o.fontSize, lw = o.lineWidth;
  // The legend's lettering (Legend (pt); Auto: 0.9 of the plot's), also used for the names beside the spectra
  const lsAsked = o.legendSize !== 'auto' && Number.isFinite(Number(o.legendSize)) && Number(o.legendSize) > 0 ? Number(o.legendSize) : fs * 0.9;
  const mono = o.colors === 'mono';
  const series = stackSeries(spec, o).map((s, i) => ({
    ...s,
    name: o.names?.[i] ?? s.name ?? `Series ${i + 1}`,
    style: o.styles?.[i] ?? s.style ?? 'line',
    color: mono ? '#000000' : PUB_COLORS[i % PUB_COLORS.length],
    marker: o.markers?.[i] ?? PUB_MARKER_ORDER[i % PUB_MARKER_ORDER.length],
    dash: mono ? PUB_DASHES[i % PUB_DASHES.length].map((d) => d * o.lineWidth) : s.dashed ? [5, 3].map((d) => d * o.lineWidth) : [],
  }));
  ctx.save();
  if (!o.transparent) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H); } // (transparent: Save SVG with no background)

  // Ranges and ticks
  let [x0, x1] = dataRange(series, 'x', { log: o.logX, pad: 0 });
  if (Number.isFinite(o.xMin)) x0 = o.xMin;
  if (Number.isFinite(o.xMax)) x1 = o.xMax;
  // With X limits, the Y range fits the data inside them (all of it if none is)
  const limited = Number.isFinite(o.xMin) || Number.isFinite(o.xMax);
  let [y0, y1] = limited && dataRange(series, 'y', { log: o.logY, within: [Math.min(x0, x1), Math.max(x0, x1)] }) || [];
  if (!limited || (y0 === (o.logY ? 1 : 0) && y1 === (o.logY ? 10 : 1))) [y0, y1] = dataRange(series, 'y', { log: o.logY });
  if (Number.isFinite(o.yMin)) y0 = o.yMin;
  if (Number.isFinite(o.yMax)) y1 = o.yMax;
  if (o.logX && !(x0 > 0)) x0 = x1 / 1000;
  if (o.logY && !(y0 > 0)) y0 = y1 / 1000;
  if (!(x1 > x0)) x1 = x0 + 1;
  if (!(y1 > y0)) y1 = y0 + 1;

  // Margins from the lettering: tick labels, axis titles, title
  const tickLen = fs * 0.45, minorLen = tickLen * 0.55, gap = fs * 0.35;
  const out = o.ticks === 'out' ? tickLen : 0;
  const pre = (lo, hi, len, log, per) => (log ? logTicks(lo, hi) : linearTicks(lo, hi, Math.max(2, Math.round(len / (fs * per)))));
  // A first guess at the plot's size sets the tick counts; the margins follow from the labels
  let xt = pre(x0, x1, W * 0.75, o.logX, 5), yt = pre(y0, y1, H * 0.7, o.logY, 3);
  const label = (v, t, log) => (log ? `10^{${String(Math.round(Math.log10(v))).replace('-', MINUS)}}` : formatTick(v, t.step));
  ctx.font = `${fs}px ${family}`;
  const yLabW = Math.max(0, ...yt.major.map((v) => richWidth(ctx, parseRich(label(v, yt, o.logY)), fs, family)));
  const left = fs * 0.4 + (o.yLabel ? fs * 1.25 : 0) + yLabW + gap + out;
  const bottom = fs * 0.3 + (o.xLabel ? fs * 1.3 : 0) + fs * 1.05 + gap + out;
  const top = (o.title ? fs * 1.9 : fs * 0.6) + (o.mirror ? 0 : 0);
  const lastX = xt.major.length ? richWidth(ctx, parseRich(label(xt.major[xt.major.length - 1], xt, o.logX)), fs, family) : 0;
  let right = Math.max(fs * 0.6, lastX / 2 + fs * 0.2);
  // Names beside the spectra: room on the right for the longest
  const beside = o.legend === 'beside' && series.length > 1 ? series.filter((s, i) => series.findIndex((t, j) => groupOf(t, j) === groupOf(s, i)) === i) : [];
  if (beside.length) right = Math.max(right, fs * 0.5 + Math.max(...beside.map((s) => richWidth(ctx, parseRich(s.name), lsAsked, family))) + fs * 0.4);
  // The legend box (with two or more series), its lettering lsAsked: inside the plot box, or beside or below it, where
  // the box gives up the room it takes
  let legend = null, legendLay = null, rightM = right, bottomM = bottom;
  const place = o.legend === 'right' || o.legend === 'below' ? o.legend : 'inside';
  const gapL = fs * 0.5, edge = fs * 0.3;
  if (o.legend !== 'off' && o.legend !== 'beside' && series.length > 1) {
    const names = series.map((s) => s.name);
    const w0 = Math.max(10, W - left - right), h0 = Math.max(10, H - top - bottom);
    // (beside the plot: at most 40% of the plot box's width and 30% of the figure's, so long names wrap)
    const [maxW, maxH] = place === 'right' ? [Math.min(w0 * PUB_LEGEND_OUTSIDE, W * 0.3) - gapL - edge, h0]
      : place === 'below' ? [w0, h0 * PUB_LEGEND_OUTSIDE - gapL - edge] : [w0 * PUB_LEGEND_ROOM, h0 * PUB_LEGEND_ROOM];
    const fit = fitLegend((ls) => layoutLegend(ctx, names, ls, family, place, maxW, maxH), lsAsked, maxW, maxH);
    legend = { size: fit.size, asked: lsAsked, shrunk: fit.shrunk, hidden: fit.hidden, count: series.length, place };
    if (!fit.hidden) {
      legendLay = fit;
      if (place === 'right') rightM = Math.max(right, gapL) + fit.w + edge;
      if (place === 'below') bottomM = bottom + gapL + fit.h;
    }
  }
  const plot = { x: left, y: top, w: Math.max(10, W - left - rightM), h: Math.max(10, H - top - bottomM) };
  xt = pre(x0, x1, plot.w, o.logX, 5); yt = pre(y0, y1, plot.h, o.logY, 3);
  // The ticks at the plot's size can need wider labels (5 → 5.0): then the left margin widens to them
  const yLabW2 = Math.max(0, ...yt.major.map((v) => richWidth(ctx, parseRich(label(v, yt, o.logY)), fs, family)));
  if (yLabW2 > yLabW) { plot.x += yLabW2 - yLabW; plot.w = Math.max(10, plot.w - (yLabW2 - yLabW)); }

  const X = o.logX ? (v) => plot.x + (Math.log10(v / x0) / Math.log10(x1 / x0)) * plot.w : (v) => plot.x + ((v - x0) / (x1 - x0)) * plot.w;
  // (Reverse Y: the larger values at the bottom, as magnitudes and airmass are drawn)
  const fracY = o.logY ? (v) => Math.log10(v / y0) / Math.log10(y1 / y0) : (v) => (v - y0) / (y1 - y0);
  const Y = o.invertY ? (v) => plot.y + fracY(v) * plot.h : (v) => plot.y + plot.h - fracY(v) * plot.h;
  const inX = (v) => v >= x0 - (x1 - x0) * 1e-9 && v <= x1 + (x1 - x0) * 1e-9;
  const inY = (v) => v >= y0 - (y1 - y0) * 1e-9 && v <= y1 + (y1 - y0) * 1e-9;

  // Grid
  if (o.grid) {
    ctx.strokeStyle = '#d0d0d0'; ctx.lineWidth = lw * 0.5;
    ctx.beginPath();
    for (const v of xt.major) if (inX(v)) { ctx.moveTo(X(v), plot.y); ctx.lineTo(X(v), plot.y + plot.h); }
    for (const v of yt.major) if (inY(v)) { ctx.moveTo(plot.x, Y(v)); ctx.lineTo(plot.x + plot.w, Y(v)); }
    ctx.stroke();
  }

  // The data, clipped to the axes
  ctx.save();
  ctx.beginPath(); ctx.rect(plot.x, plot.y, plot.w, plot.h); ctx.clip();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const s of series) {
    const ok = (i) => Number.isFinite(s.x[i]) && Number.isFinite(s.y[i]) && (!o.logX || s.x[i] > 0) && (!o.logY || s.y[i] > 0);
    ctx.strokeStyle = s.color; ctx.fillStyle = s.color;
    if (s.yerr) {
      ctx.lineWidth = lw * 0.7;
      ctx.beginPath();
      for (let i = 0; i < s.x.length; i++) {
        const e = s.yerr[i];
        if (!ok(i) || !(e > 0)) continue;
        const lo = o.logY ? Math.max(s.y[i] - e, y0 * 1e-3) : s.y[i] - e;
        ctx.moveTo(X(s.x[i]), Y(lo)); ctx.lineTo(X(s.x[i]), Y(s.y[i] + e));
      }
      ctx.stroke();
    }
    if (s.style === 'line' || s.style === 'both' || s.style === 'step') {
      ctx.lineWidth = lw;
      ctx.setLineDash(s.dash);
      ctx.beginPath();
      let pen = false;
      const n = s.x.length;
      for (let i = 0; i < n; i++) {
        if (!ok(i)) { pen = false; continue; }
        const px = X(s.x[i]), py = Y(s.y[i]);
        if (s.style === 'step') {
          // Each value flat across its sample, halfway to its neighbors
          const xa = i > 0 && Number.isFinite(s.x[i - 1]) ? X((s.x[i - 1] + s.x[i]) / 2) : px - (i + 1 < n ? (X(s.x[i + 1]) - px) / 2 : 0);
          const xb = i + 1 < n && Number.isFinite(s.x[i + 1]) ? X((s.x[i] + s.x[i + 1]) / 2) : px + (i > 0 ? (px - X(s.x[i - 1])) / 2 : 0);
          if (pen) ctx.lineTo(xa, py); else ctx.moveTo(xa, py);
          ctx.lineTo(xb, py);
        } else if (pen) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        pen = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (s.style === 'points' || s.style === 'both') {
      const pts = [];
      for (let i = 0; i < s.x.length; i++) if (ok(i)) pts.push(X(s.x[i]), Y(s.y[i]));
      drawMarkers(ctx, s.marker, pts, o.markerSize / 2, lw, s.color);
    }
  }
  ctx.restore();

  // Frame and ticks (on all four sides with Mirror)
  ctx.strokeStyle = '#000000'; ctx.lineWidth = lw;
  ctx.strokeRect(plot.x, plot.y, plot.w, plot.h);
  const dir = o.ticks === 'out' ? -1 : 1;
  ctx.lineWidth = lw * 0.8;
  ctx.beginPath();
  const tickX = (v, len) => {
    const x = X(v);
    ctx.moveTo(x, plot.y + plot.h); ctx.lineTo(x, plot.y + plot.h - dir * len);
    if (o.mirror) { ctx.moveTo(x, plot.y); ctx.lineTo(x, plot.y + dir * len); }
  };
  const tickY = (v, len) => {
    const y = Y(v);
    ctx.moveTo(plot.x, y); ctx.lineTo(plot.x + dir * len, y);
    if (o.mirror) { ctx.moveTo(plot.x + plot.w, y); ctx.lineTo(plot.x + plot.w - dir * len, y); }
  };
  for (const v of xt.major) if (inX(v)) tickX(v, tickLen);
  for (const v of yt.major) if (inY(v)) tickY(v, tickLen);
  if (o.minor) {
    for (const v of xt.minor) if (inX(v)) tickX(v, minorLen);
    for (const v of yt.minor) if (inY(v)) tickY(v, minorLen);
  }
  ctx.stroke();

  // Tick labels and axis titles
  ctx.fillStyle = '#000000';
  for (const v of xt.major) if (inX(v)) drawRich(ctx, label(v, xt, o.logX), X(v), plot.y + plot.h + out + gap, { size: fs, family, align: 'center', baseline: 'top' });
  for (const v of yt.major) if (inY(v)) drawRich(ctx, label(v, yt, o.logY), plot.x - out - gap, Y(v), { size: fs, family, align: 'right', baseline: 'middle' });
  if (o.xLabel) drawRich(ctx, o.xLabel, plot.x + plot.w / 2, H - fs * 0.3 - (bottomM - bottom), { size: fs, family, align: 'center' }); // (above a legend below)
  if (o.yLabel) {
    ctx.save();
    ctx.translate(fs * 0.4 + fs * 0.8, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    drawRich(ctx, o.yLabel, 0, 0, { size: fs, family, align: 'center' });
    ctx.restore();
  }
  if (o.title) drawRich(ctx, o.title, plot.x + plot.w / 2, fs * 1.2, { size: fs * 1.1, family, align: 'center' });

  // Names beside the spectra: each group's name at the right, level with the end of its curve
  if (beside.length) {
    const xa = Math.min(x0, x1), xb = Math.max(x0, x1), from = xb - (xb - xa) * 0.08;
    const placed = [];
    for (const s of beside) {
      const tail = [];
      for (let i = 0; i < s.x.length; i++) if (s.x[i] >= from && s.x[i] <= xb && Number.isFinite(s.y[i]) && (!o.logY || s.y[i] > 0)) tail.push(s.y[i]);
      if (!tail.length) for (let i = s.x.length - 1; i >= 0 && !tail.length; i--) if (inX(s.x[i]) && Number.isFinite(s.y[i])) tail.push(s.y[i]);
      if (!tail.length) continue;
      tail.sort((p, q) => p - q);
      const rh = lsAsked / 0.9;
      let cy = Math.min(plot.y + plot.h - rh * 0.5, Math.max(plot.y + rh * 0.5, Y(tail[tail.length >> 1])));
      // Apart from the names already placed
      for (const p of placed.sort((a, b) => a - b)) if (Math.abs(cy - p) < rh) cy = p + (cy >= p ? rh : -rh);
      placed.push(cy);
      ctx.fillStyle = s.color;
      drawRich(ctx, s.name, plot.x + plot.w + fs * 0.4, cy, { size: lsAsked, family, baseline: 'middle' });
    }
  }

  // The legend, framed, inside the plot box at its corner, or beside or below it
  if (legendLay) {
    const { size: ls, w: bw, h: bh, items } = legendLay;
    const pad = ls * 0.5, sw = ls * 2, step = ls * 1.15;
    const bx = place === 'right' ? W - edge - bw : place === 'below' ? plot.x + (plot.w - bw) / 2
      : o.legend === 'ul' || o.legend === 'll' ? plot.x + pad : plot.x + plot.w - bw - pad;
    const byy = place === 'right' ? plot.y : place === 'below' ? H - edge - bh
      : o.legend === 'ul' || o.legend === 'ur' ? plot.y + pad : plot.y + plot.h - bh - pad;
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#000000'; ctx.lineWidth = lw * 0.6;
    ctx.fillRect(bx, byy, bw, bh); ctx.strokeRect(bx, byy, bw, bh);
    for (const it of items) {
      const s = series[it.i], x = bx + it.x, cy = byy + it.y;
      ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = lw;
      if (s.style !== 'points') { ctx.setLineDash(s.dash); ctx.beginPath(); ctx.moveTo(x, cy); ctx.lineTo(x + sw, cy); ctx.stroke(); ctx.setLineDash([]); }
      if (s.style === 'points' || s.style === 'both') drawMarkers(ctx, s.marker, [x + sw / 2, cy], o.markerSize / 2, lw, s.color);
      ctx.fillStyle = '#000000';
      it.lines.forEach((t, k) => drawRich(ctx, t, x + sw + ls * 0.4 / 0.9, cy + k * step, { size: ls, family, baseline: 'middle' }));
    }
  }
  ctx.restore();
  return { plot, legend };
}

/**
 * Markers of one shape at the points [x0, y0, x1, y1, …], radius r: filled shapes as one filled path, open ones and
 * the plus and cross as one stroked path (on white inside, so a line under an open marker doesn't show through).
 */
export function drawMarkers(ctx, marker, pts, r, lw, color) {
  const shape = String(marker || 'circle').replace('-open', '');
  const open = /-open$/.test(marker) || shape === 'plus' || shape === 'cross';
  const path = () => {
    ctx.beginPath();
    for (let k = 0; k < pts.length; k += 2) {
      const x = pts[k], y = pts[k + 1];
      if (shape === 'square') { const a = r * 0.9; ctx.rect(x - a, y - a, 2 * a, 2 * a); }
      else if (shape === 'triangle') { const a = r * 1.25; ctx.moveTo(x, y - a); ctx.lineTo(x + a * 0.866, y + a * 0.5); ctx.lineTo(x - a * 0.866, y + a * 0.5); ctx.closePath(); }
      else if (shape === 'diamond') { const a = r * 1.25; ctx.moveTo(x, y - a); ctx.lineTo(x + a * 0.8, y); ctx.lineTo(x, y + a); ctx.lineTo(x - a * 0.8, y); ctx.closePath(); }
      else if (shape === 'plus') { const a = r * 1.2; ctx.moveTo(x - a, y); ctx.lineTo(x + a, y); ctx.moveTo(x, y - a); ctx.lineTo(x, y + a); }
      else if (shape === 'cross') { const a = r * 0.9; ctx.moveTo(x - a, y - a); ctx.lineTo(x + a, y + a); ctx.moveTo(x - a, y + a); ctx.lineTo(x + a, y - a); }
      else { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2); }
    }
  };
  ctx.save();
  ctx.setLineDash([]);
  path();
  if (open) {
    if (shape !== 'plus' && shape !== 'cross') { ctx.fillStyle = '#ffffff'; ctx.fill(); }
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(0.4, lw * 0.8); ctx.stroke();
  } else { ctx.fillStyle = color; ctx.fill(); }
  ctx.restore();
}

/** The plotted values as CSV: one x column and a y (and error) column per series, or x,y pairs when the x values differ. */
export function pubCsv(spec, o = {}) {
  const q = (t) => (/[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
  const xl = (o.xLabel ?? spec.xLabel ?? 'x').replace(/[\^_]\{?|\}/g, '');
  const sameX = spec.series.every((s) => s.x.length === spec.series[0].x.length && s.x.every((v, i) => v === spec.series[0].x[i]));
  const names = spec.series.map((s, i) => (o.names?.[i] ?? s.name ?? `y${i + 1}`).replace(/[\^_]\{?|\}/g, ''));
  const lines = [];
  if (sameX) {
    lines.push([xl, ...spec.series.flatMap((s, i) => (s.yerr ? [names[i], `${names[i]} error`] : [names[i]]))].map(q).join(','));
    spec.series[0].x.forEach((x, k) => lines.push([x, ...spec.series.flatMap((s) => (s.yerr ? [s.y[k], s.yerr[k]] : [s.y[k]]))].map((v) => (Number.isFinite(v) ? String(v) : '')).join(',')));
  } else {
    lines.push(['series', xl, 'y', 'error'].map(q).join(','));
    spec.series.forEach((s, i) => s.x.forEach((x, k) => lines.push([q(names[i]), x, s.y[k], s.yerr?.[k] ?? ''].map((v) => (typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : v)).join(','))));
  }
  return lines.join('\n') + '\n';
}
