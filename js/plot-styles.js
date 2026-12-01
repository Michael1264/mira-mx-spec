/**
 * Styles of the table plot (the TABLE section's Plot as list): no DOM, unit-tested.
 *
 * - Line: the points joined in the order shown (drawn in table-view.js).
 * - Step line: each point a flat step, with an upright rise or fall between
 *   neighbors (`stepRuns`). A histogram's steps are its bins; any other
 *   step reaches halfway to the neighboring points in X, so unevenly spaced
 *   points (a light curve) step correctly.
 * - Filled step: the step line filled beneath, down to zero (`fillBase`).
 * - Dots: a mark at each point, of the shape and size chosen (`dotSize`).
 */

/** Style key → label, in the order of the Plot as list. */
export const PLOT_STYLES = { line: 'Line', step: 'Step line', stepfill: 'Filled step', dots: 'Dots' };

/** Dot shape key → label. */
export const DOT_SHAPES = { disc: '● Filled circle', ring: '○ Open circle', square: '■ Square', plus: '+ Plus', cross: '× Cross' };

/** Dot sizes (diameter in screen pixels) offered besides Auto. */
export const DOT_SIZES = [1, 2, 3, 4, 6, 8, 12];

/** A style saved or typed under an older name → its key now (Histogram became Step line, Points became Dots). */
export function plotStyleKey(s) {
  if (s === 'histogram') return 'step';
  if (s === 'points') return 'dots';
  return s in PLOT_STYLES ? s : 'line';
}

/**
 * The size and opacity of the dots: Auto keeps the old points' look (small
 * and see-through for more than 20,000 points); a chosen size is kept.
 * @param {'auto'|number|string} size  diameter in screen pixels, or 'auto'
 * @param {number} n  the number of points drawn
 * @returns {{d: number, alpha: number}}  diameter in screen pixels and opacity
 */
export function dotSize(size, n) {
  const many = n > 20000;
  const d = Number(size);
  if (size === 'auto' || !(d > 0)) return { d: many ? 1.4 : 2.6, alpha: many ? 0.55 : 0.9 };
  return { d: Math.min(40, d), alpha: many ? 0.7 : 0.9 };
}

/**
 * The steps of a step line, in X order, split into runs at gaps.
 * @param {ArrayLike<number>} xs
 * @param {ArrayLike<number>} ys
 * @param {{bin?: number, keep?: (y: number) => boolean}} [opts]
 *   bin: the width of a histogram's bins (each step is its bin; a missing bin
 *   between two steps is a gap); keep: which y values are drawn (others make
 *   a gap, such as values ≤ 0 on a log axis)
 * @returns {Array<Array<[number, number, number]>>}  runs of steps [left, right, y]
 */
export function stepRuns(xs, ys, { bin = 0, keep = () => true } = {}) {
  const n = Math.min(xs.length, ys.length);
  // The points with a number for X, in X order (a stable order for equal X)
  const idx = [];
  for (let i = 0; i < n; i++) if (xs[i] === xs[i] && Number.isFinite(xs[i])) idx.push(i);
  idx.sort((a, b) => xs[a] - xs[b] || a - b);
  const m = idx.length;
  if (!m) return [];
  // Edges halfway between neighbors (a histogram: its bins' edges)
  const left = new Float64Array(m), right = new Float64Array(m);
  if (bin > 0) {
    for (let k = 0; k < m; k++) { const x = xs[idx[k]]; left[k] = x - bin / 2; right[k] = x + bin / 2; }
  } else {
    for (let k = 0; k < m; k++) {
      const x = xs[idx[k]];
      const prev = k > 0 ? xs[idx[k - 1]] : NaN, next = k < m - 1 ? xs[idx[k + 1]] : NaN;
      left[k] = k > 0 ? (prev + x) / 2 : NaN;
      right[k] = k < m - 1 ? (x + next) / 2 : NaN;
    }
    // The end steps reach as far out as they do in: half the gap to their one neighbor
    if (m === 1) { left[0] = right[0] = xs[idx[0]]; } else {
      left[0] = 2 * xs[idx[0]] - right[0];
      right[m - 1] = 2 * xs[idx[m - 1]] - left[m - 1];
    }
  }
  const runs = [];
  let run = null;
  for (let k = 0; k < m; k++) {
    const y = ys[idx[k]];
    if (!(y === y) || !keep(y)) { run = null; continue; }
    // A histogram's steps touch; a gap between them (no bin there) starts a new run
    if (run && bin > 0 && left[k] - run[run.length - 1][1] > bin * 1e-6) run = null;
    if (!run) { run = []; runs.push(run); }
    run.push([left[k], right[k], y]);
  }
  return runs;
}

/**
 * Where a filled step's fill ends, on the screen: at zero, or at the edge of
 * the plot nearest zero when zero is off the plot (always the bottom for a
 * log axis).
 * @param {(v: number) => number} Y  value → screen y
 * @param {number} top  the plot's top edge on the screen
 * @param {number} bottom  the plot's bottom edge on the screen
 * @param {boolean} ylog
 */
export function fillBase(Y, top, bottom, ylog) {
  if (ylog) return bottom;
  const z = Y(0);
  return Number.isFinite(z) ? Math.min(bottom, Math.max(top, z)) : bottom;
}
