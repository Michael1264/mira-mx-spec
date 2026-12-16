/**
 * Pixel precision. An image's values are held as 32-bit floats when that keeps every value its file stores
 * (8- and 16-bit integers, 32-bit floats, and most scaled integers), and as 64-bit floats when it wouldn't
 * (32- and 64-bit integers, 64-bit floats, and scaling 32 bits can't hold): precision follows the data.
 * 64-bit floats hold 32-bit integers exactly, and 64-bit integers exactly up to 2^53 (about 9 × 10^15).
 *
 * The helpers here let code make arrays of the same precision as the values it works from, write files in it,
 * and hand 64-bit values to the graphics card (which works in 32 bits) without losing small differences on a
 * large level. Mira's own code; no libraries.
 */

/**
 * 64 when 32-bit floats would lose a value stored as {bitpix, bscale, bzero}, else 32 (see fits-parser.js
 * planePrecision): 32- and 64-bit integers and 64-bit floats are 64; 8- and 16-bit integers are 32 when every
 * scaled step is kept (exactly for whole-number scaling within 2^24, within 1/16 step for other scaling within
 * 2^20 steps); 32-bit floats are 32 unless scaled.
 */
export function precisionFor({ bitpix, bscale = 1, bzero = 0 }) {
  if (bitpix === 32 || bitpix === 64 || bitpix === -64) return 64;
  if (bitpix === -32) return bscale === 1 && bzero === 0 ? 32 : 64;
  const top = bitpix === 8 ? 255 : 32768, s = Math.abs(bscale) || 1;
  const largest = Math.abs(bzero) + top * s;
  if (Number.isInteger(bscale) && Number.isInteger(bzero)) return largest <= 2 ** 24 ? 32 : 64;
  return largest / s <= 2 ** 20 ? 32 : 64;
}

/** Whether an array of values is 64-bit. */
export const isWide = (a) => a instanceof Float64Array;

/** The array type for values like `a` (64-bit if `a` is). */
export const pixelArray = (a) => (a instanceof Float64Array ? Float64Array : Float32Array);

/** A new array of n values with the precision of `a` (zeros). */
export function pixelsLike(a, n = a.length) {
  return new (pixelArray(a))(n);
}

/** The array type for a result made from several arrays: 64-bit if any of them is. */
export function widest(...arrays) {
  return arrays.some((a) => a instanceof Float64Array) ? Float64Array : Float32Array;
}

/** The FITS BITPIX for writing floating-point values like `a`: −64 for 64-bit values, −32 otherwise. */
export const floatBitpix = (a) => (a instanceof Float64Array ? -64 : -32);

/** Largest integer 64-bit floats hold exactly: 2^53. */
export const EXACT_64 = 2 ** 53;

/**
 * A level near the middle of the values (the median of up to `samples` evenly spaced finite ones), computed in
 * 64 bits. Subtracting it before going to 32 bits keeps the small differences of values on a large level (a
 * level of 100,000,000 with steps of 1, say), which 32 bits alone would round away.
 */
export function referenceLevel(a, samples = 4097) {
  const n = a.length;
  if (!n) return 0;
  const step = Math.max(1, Math.floor(n / samples));
  const v = [];
  for (let i = 0; i < n; i += step) { const x = a[i]; if (Number.isFinite(x)) v.push(x); }
  if (!v.length) return 0;
  v.sort((p, q) => p - q);
  return v[v.length >> 1];
}

/**
 * 64-bit values as 32-bit floats less `offset` (blank pixels stay NaN), into `out` if given. For the graphics
 * card: what it draws or adds then has the 32-bit precision of the differences, not of the level.
 */
export function relativeFloat32(a, offset, out = new Float32Array(a.length)) {
  for (let i = 0; i < a.length; i++) out[i] = a[i] - offset;
  return out;
}
