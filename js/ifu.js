/**
 * IFU data cubes (two spatial axes and a spectral third axis, as from MUSE,
 * KCWI, SINFONI or a radio line cube): recognizing them, the image made by
 * collapsing a range of planes (white light, or a narrow band), the
 * brightest spaxel, and the spectrum of a circular aperture of spaxels.
 * Reading the spectrum through each spaxel uses cube.js (shared with
 * Mira MX). No DOM (unit-tested).
 */

import { imageShape, readImagePlane } from './fits-parser.js';
import { pixelSpectrum } from './cube.js';

/** CTYPE3 values that name a spectral axis (FITS WCS Paper III, and IRAF's LINEAR). */
const SPECTRAL_CTYPE = /^(WAVE|AWAV|FREQ|ENER|WAVN|VRAD|VOPT|VELO|FELO|ZOPT|BETA|LAMBDA|LINEAR)/;
/** A cube with no spectral CTYPE3 needs at least this many planes to be taken as one. */
export const MIN_CUBE_PLANES = 20;

/**
 * Is this image HDU an IFU cube? Three axes of at least 2 pixels, and a
 * spectral CTYPE3, or no DISPAXIS (which would make it a stack of frames)
 * and at least MIN_CUBE_PLANES planes.
 */
export function isCube(hdu) {
  if (!hdu?.isImage || hdu.axes.length < 3 || hdu.axes.slice(3).some((n) => n > 1)) return false;
  const { width, height, planes } = imageShape(hdu);
  if (width < 2 || height < 2 || planes < 2) return false;
  const ctype = String(hdu.header.get('CTYPE3') ?? '').trim().toUpperCase();
  if (SPECTRAL_CTYPE.test(ctype)) return true;
  return planes >= MIN_CUBE_PLANES && hdu.header.get('DISPAXIS') === undefined;
}

/** The spaxels (0-based x, y) within radius r of (x, y), inside the image. */
export function apertureSpaxels(x, y, r, width, height) {
  const out = [];
  const R = Math.max(0, r), n = Math.ceil(R);
  for (let dy = -n; dy <= n; dy++) {
    for (let dx = -n; dx <= n; dx++) {
      const px = x + dx, py = y + dy;
      if (dx * dx + dy * dy <= R * R + 1e-9 && px >= 0 && py >= 0 && px < width && py < height) out.push([px, py]);
    }
  }
  return out;
}

/**
 * The spectrum of an aperture: at each plane, the sum (or mean) of the
 * spaxels within radius r of (x, y) that have a value there (blank spaxels
 * are left out; a sum is scaled up to the whole aperture for them).
 * @returns {{flux: Float64Array, spaxels: number}}
 */
export function cubeSpectrum(buffer, hdu, { x, y, r = 0, combine = 'sum' }) {
  const { width, height, planes } = imageShape(hdu);
  const cells = apertureSpaxels(x, y, r, width, height);
  const cache = new Map();
  const readPlane = (k) => { if (!cache.has(k)) cache.set(k, readImagePlane(buffer, hdu, k).data); return cache.get(k); };
  const sum = new Float64Array(planes), count = new Float64Array(planes);
  for (const [px, py] of cells) {
    const s = pixelSpectrum(buffer, hdu, px, py, readPlane);
    for (let k = 0; k < planes; k++) if (Number.isFinite(s[k])) { sum[k] += s[k]; count[k]++; }
  }
  const flux = new Float64Array(planes);
  for (let k = 0; k < planes; k++) {
    flux[k] = count[k] === 0 ? NaN : combine === 'mean' ? sum[k] / count[k] : sum[k] * (cells.length / count[k]);
  }
  return { flux, spaxels: cells.length };
}

/**
 * The image of planes k0 … k1 (inclusive): each spaxel's mean over the
 * planes where it has a value (NaN where it has none).
 * @returns {{data: Float32Array, width: number, height: number, k0: number, k1: number}}
 */
export function collapseCube(buffer, hdu, k0 = 0, k1 = Infinity) {
  const { width, height, planes } = imageShape(hdu);
  const lo = Math.max(0, Math.min(planes - 1, Math.round(Math.min(k0, k1)))), hi = Math.max(0, Math.min(planes - 1, Math.round(Math.max(k0, k1))));
  const N = width * height;
  const sum = new Float64Array(N), count = new Uint32Array(N);
  for (let k = lo; k <= hi; k++) {
    const d = readImagePlane(buffer, hdu, k).data;
    for (let i = 0; i < N; i++) { const v = d[i]; if (v === v) { sum[i] += v; count[i]++; } }
  }
  const data = new Float32Array(N);
  for (let i = 0; i < N; i++) data[i] = count[i] ? sum[i] / count[i] : NaN;
  return { data, width, height, k0: lo, k1: hi };
}

/**
 * The brightest spaxel of an image (0-based), after a 3 × 3 median so a
 * single hot spaxel or cosmic ray doesn't win; null if the image is blank.
 */
export function brightestSpaxel({ data, width, height }) {
  let best = null, bestV = -Infinity;
  const v = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      v.length = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const px = x + dx, py = y + dy;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const d = data[py * width + px];
        if (d === d) v.push(d);
      }
      if (v.length < 5) continue;
      v.sort((a, b) => a - b);
      const m = v[v.length >> 1];
      if (m > bestV) { bestV = m; best = { x, y }; }
    }
  }
  return best;
}

/** The planes (0-based, inclusive) whose wavelengths lie between w0 and w1; null if none do. */
export function planesBetween(wave, w0, w1) {
  const lo = Math.min(w0, w1), hi = Math.max(w0, w1);
  let k0 = -1, k1 = -1;
  for (let k = 0; k < wave.length; k++) if (wave[k] >= lo && wave[k] <= hi) { if (k0 < 0) k0 = k; k1 = k; }
  return k0 < 0 ? null : { k0, k1 };
}
