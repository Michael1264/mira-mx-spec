/**
 * Intensity stretches: functions mapping normalized value t ∈ [0, 1] to [0, 1].
 *
 * To add a stretch, add an entry to STRETCHES; it appears in the UI automatically.
 */

const ASINH_A = 10;
const LOG_A = 1000;

export const STRETCHES = {
  linear: { label: 'Linear', fn: (t) => t },
  sqrt: { label: 'Square root', fn: (t) => Math.sqrt(t) },
  log: { label: 'Log', fn: (t) => Math.log10(LOG_A * t + 1) / Math.log10(LOG_A + 1) },
  asinh: { label: 'Asinh', fn: (t) => Math.asinh(ASINH_A * t) / Math.asinh(ASINH_A) },
  squared: { label: 'Squared', fn: (t) => t * t },
  sinh: { label: 'Sinh', fn: (t) => Math.sinh(3 * t) / Math.sinh(3) },
};

export const STRETCH_TABLE_SIZE = 4096;
const cache = new Map();

/**
 * Pre-computed table mapping a 12-bit normalized input to a color-map index (0-255).
 * The renderer uses it so no transcendental functions run per pixel.
 * @param {string} name
 * @returns {Uint8Array}
 */
export function getStretchTable(name) {
  if (cache.has(name)) return cache.get(name);
  const fn = (STRETCHES[name] ?? STRETCHES.linear).fn;
  const table = new Uint8Array(STRETCH_TABLE_SIZE);
  for (let i = 0; i < STRETCH_TABLE_SIZE; i++) {
    const y = fn(i / (STRETCH_TABLE_SIZE - 1));
    table[i] = Math.round(Math.min(1, Math.max(0, y)) * 255);
  }
  cache.set(name, table);
  return table;
}

/**
 * Histogram equalization ("Boost"): a table like getStretchTable's that maps
 * each of the 4096 normalized input levels between min and max to the share
 * of the image's pixels at or below it, so every output level is about equally
 * common. Values outside the limits pile up in the end levels, which are
 * pinned to black and white. Large images are sampled.
 * @param {ArrayLike<number>} data
 * @param {number} min
 * @param {number} max
 * @returns {Uint8Array}
 */
export function equalizeTable(data, min, max, maxSamples = 2_000_000) {
  const top = STRETCH_TABLE_SIZE - 1;
  const range = max - min;
  const k = range !== 0 && Number.isFinite(range) ? top / range : 0;
  const counts = new Float64Array(STRETCH_TABLE_SIZE);
  const step = Math.max(1, Math.floor(data.length / maxSamples));
  for (let j = 0; j < data.length; j += step) {
    const v = data[j];
    if (v !== v) continue;
    let i = (v - min) * k;
    i = i < 0 ? 0 : i > top ? top : i | 0;
    counts[i]++;
  }
  const table = new Uint8Array(STRETCH_TABLE_SIZE);
  let total = 0;
  for (let i = 0; i <= top; i++) total += counts[i];
  // cdf − cdf(first level), so the lowest level is black and the highest white
  const base = counts[0], span = total - base;
  if (!(span > 0)) { for (let i = 0; i <= top; i++) table[i] = Math.round((i / top) * 255); return table; }
  let c = 0;
  for (let i = 0; i <= top; i++) {
    c += counts[i];
    table[i] = Math.round(((c - base) / span) * 255);
  }
  return table;
}
