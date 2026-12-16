/**
 * Data cubes with a spectral (or other) third axis: the axis's values from
 * the header's WCS, the spectrum through a pixel, and moment maps. Own code,
 * after the FITS WCS papers: the third axis's world coordinate is
 * CRVAL3 + (k − CRPIX3) × CDELT3 (or CD3_3, or PC3_3 × CDELT3) for 1-based
 * plane k, with CTYPE3 saying what it is (FREQ, VRAD, VOPT, VELO, WAVE, …)
 * and CUNIT3 its unit (Greisen & Calabretta 2002; Greisen et al. 2006).
 * The moments of the spectrum I(v) at each pixel, over the channels chosen
 * and only where I is above the threshold (the usual masked moments of
 * radio astronomy): 0th Σ I |Δv|, the integrated intensity; 1st Σ I v / Σ I,
 * the intensity-weighted mean (velocity); 2nd √(Σ I (v − v̄)² / Σ I), the
 * dispersion. And Gaussian fit maps (from Mira MX): one Gaussian fitted at
 * each pixel (gaussfit.js). No DOM (unit-tested).
 */

import { fitLines } from './gaussfit.js';

const TYPES = {
  FREQ: { name: 'Frequency', unit: 'Hz' }, ENER: { name: 'Energy', unit: 'J' }, WAVN: { name: 'Wavenumber', unit: '1/m' },
  VRAD: { name: 'Radio velocity', unit: 'm/s' }, VOPT: { name: 'Optical velocity', unit: 'm/s' }, VELO: { name: 'Velocity', unit: 'm/s' }, VELOCITY: { name: 'Velocity', unit: 'm/s' }, FELO: { name: 'Velocity', unit: 'm/s' },
  WAVE: { name: 'Wavelength', unit: 'm' }, AWAV: { name: 'Wavelength in air', unit: 'm' }, ZOPT: { name: 'Redshift', unit: '' }, BETA: { name: 'β', unit: '' },
  STOKES: { name: 'Stokes', unit: '' },
};

/** A unit for display: m/s → km/s, Hz → GHz or MHz, m → µm, nm or Å; with the factor values are multiplied by. */
function displayUnit(unit, values) {
  const u = String(unit).trim();
  const span = values.length ? Math.max(...values.map(Math.abs)) : 0;
  if (/^m\/s$/i.test(u)) return { unit: 'km/s', factor: 1e-3 };
  if (/^km\/s$/i.test(u)) return { unit: 'km/s', factor: 1 };
  if (/^Hz$/.test(u)) return span >= 1e9 ? { unit: 'GHz', factor: 1e-9 } : span >= 1e6 ? { unit: 'MHz', factor: 1e-6 } : span >= 1e3 ? { unit: 'kHz', factor: 1e-3 } : { unit: 'Hz', factor: 1 };
  if (/^m$/.test(u)) return span >= 1e-6 ? { unit: 'µm', factor: 1e6 } : span >= 1e-8 ? { unit: 'nm', factor: 1e9 } : { unit: 'Å', factor: 1e10 };
  if (/^(Angstrom|angstrom|A)$/.test(u)) return { unit: 'Å', factor: 1 };
  return { unit: u, factor: 1 };
}

/**
 * The third axis of a cube: each plane's value (in the header's unit), and
 * the same scaled for display, with what the axis is. Without a WCS for the
 * axis, the plane numbers (1, 2, 3, …).
 * @param {{get: (k: string) => any}} header
 * @param {number} n  planes
 * @returns {{values: Float64Array, shown: Float64Array, unit: string, rawUnit: string, name: string, ctype: string, step: number, wcs: boolean}}
 */
export function spectralAxis(header, n) {
  const g = (k) => header.get(k);
  const ctype = String(g('CTYPE3') ?? '').trim().toUpperCase();
  const crval = Number(g('CRVAL3')), crpix = Number(g('CRPIX3') ?? 1);
  let cdelt = Number(g('CD3_3'));
  if (!Number.isFinite(cdelt)) cdelt = Number(g('CDELT3') ?? NaN) * (Number.isFinite(Number(g('PC3_3'))) ? Number(g('PC3_3')) : 1);
  const values = new Float64Array(n);
  if (!(Number.isFinite(crval) && Number.isFinite(cdelt) && cdelt !== 0)) {
    for (let k = 0; k < n; k++) values[k] = k + 1;
    return { values, shown: Float64Array.from(values), unit: '', rawUnit: '', name: 'Plane', ctype: '', step: 1, wcs: false };
  }
  for (let k = 0; k < n; k++) values[k] = crval + (k + 1 - (Number.isFinite(crpix) ? crpix : 1)) * cdelt;
  const base = ctype.split('-')[0];
  const t = TYPES[base];
  const rawUnit = String(g('CUNIT3') ?? '').trim() || t?.unit || '';
  const d = displayUnit(rawUnit, Array.from(values));
  return { values, shown: values.map((v) => v * d.factor), unit: d.unit, rawUnit, name: t?.name ?? (base || 'Axis 3'), ctype, step: cdelt, wcs: true };
}

/** The plane nearest a value of the axis (as shown). */
export function planeAt(axis, shownValue) {
  let best = 0;
  for (let k = 1; k < axis.shown.length; k++) if (Math.abs(axis.shown[k] - shownValue) < Math.abs(axis.shown[best] - shownValue)) best = k;
  return best;
}

/**
 * The noise of a cube's channels: the robust σ (1.4826 × median absolute deviation) of pixels sampled from its first and last tenth of planes (usually free of the line).
 * @param {(k: number) => ArrayLike<number>} readPlane
 */
export function cubeNoise(readPlane, n) {
  const ks = new Set();
  const m = Math.max(1, Math.round(n / 10));
  for (let k = 0; k < m; k++) { ks.add(k); ks.add(n - 1 - k); }
  const v = [];
  for (const k of ks) {
    const d = readPlane(k);
    const step = Math.max(1, Math.floor(d.length / 4000));
    for (let i = 0; i < d.length; i += step) if (d[i] === d[i]) v.push(d[i]);
  }
  if (!v.length) return NaN;
  v.sort((a, b) => a - b);
  const med = v[v.length >> 1];
  const dev = v.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
  return 1.4826 * dev[dev.length >> 1];
}

/**
 * Moment maps over planes k0 … k1 (inclusive): 0, 1 and 2 from the values of
 * each pixel above `threshold` (all values when it is null).
 * @param {(k: number) => ArrayLike<number>} readPlane
 * @param {number} W
 * @param {number} H
 * @param {Float64Array} values  the axis's value for each plane (the unit of the moments)
 * @returns {{m0: Float64Array, m1: Float64Array, m2: Float64Array, used: number}}
 */
export function momentMaps(readPlane, W, H, values, { k0 = 0, k1 = values.length - 1, threshold = null } = {}) {
  const N = W * H;
  const s0 = new Float64Array(N), s1 = new Float64Array(N), s2 = new Float64Array(N);
  const lo = Math.max(0, Math.min(k0, k1)), hi = Math.min(values.length - 1, Math.max(k0, k1));
  // Each channel's width: half the distance to its neighbors on either side
  const width = (k) => Math.abs(((values[Math.min(values.length - 1, k + 1)] - values[Math.max(0, k - 1)]) / (Math.min(values.length - 1, k + 1) - Math.max(0, k - 1))) || 1);
  const thr = Number.isFinite(threshold) ? threshold : -Infinity;
  for (let k = lo; k <= hi; k++) {
    const d = readPlane(k), v = values[k], dv = width(k);
    for (let i = 0; i < N; i++) {
      const I = d[i];
      if (!(I > thr) || I !== I) continue;
      s0[i] += I * dv; s1[i] += I * v * dv; s2[i] += I * v * v * dv;
    }
  }
  const m0 = new Float64Array(N), m1 = new Float64Array(N), m2 = new Float64Array(N); // (64-bit: a mean frequency of 1.42 GHz keeps its hertz)
  for (let i = 0; i < N; i++) {
    m0[i] = s0[i];
    if (s0[i] > 0) { const mean = s1[i] / s0[i]; m1[i] = mean; m2[i] = Math.sqrt(Math.max(0, s2[i] / s0[i] - mean * mean)); }
    else { m1[i] = NaN; m2[i] = NaN; }
  }
  return { m0, m1, m2, used: hi - lo + 1 };
}

/**
 * The spectrum through pixel (x, y) (0-based): each plane's value, read
 * straight from the file's bytes for an uncompressed image (scaled by
 * BSCALE and BZERO, BLANK as NaN), else plane by plane through `readPlane`.
 */
export function pixelSpectrum(buffer, hdu, x, y, readPlane) {
  const [W, H] = hdu.axes, n = hdu.axes.slice(2).reduce((a, b) => a * b, 1);
  const out = new Float64Array(n);
  if (x < 0 || y < 0 || x >= W || y >= H) return out.fill(NaN);
  if (hdu.compressed || !Number.isFinite(hdu.dataOffset)) { for (let k = 0; k < n; k++) out[k] = readPlane(k)[y * W + x]; return out; }
  const bp = hdu.bitpix, b = Math.abs(bp) / 8, v = new DataView(buffer);
  const bs = Number(hdu.header.get('BSCALE') ?? 1), bz = Number(hdu.header.get('BZERO') ?? 0), blank = hdu.header.get('BLANK');
  for (let k = 0; k < n; k++) {
    const at = hdu.dataOffset + ((k * H + y) * W + x) * b;
    if (at + b > buffer.byteLength) { out[k] = NaN; continue; }
    let r;
    switch (bp) {
      case 8: r = v.getUint8(at); break;
      case 16: r = v.getInt16(at, false); break;
      case 32: r = v.getInt32(at, false); break;
      case 64: r = Number(v.getBigInt64(at, false)); break;
      case -32: r = v.getFloat32(at, false); break;
      default: r = v.getFloat64(at, false);
    }
    out[k] = bp > 0 && typeof blank === 'number' && r === blank ? NaN : bp > 0 ? r * bs + bz : r * bs + bz;
  }
  return out;
}

/** The unit of a moment map: the data's unit times the axis's for moment 0, the axis's for 1 and 2. */
export function momentUnit(order, bunit, axisUnit) {
  if (order === 0) return [bunit, axisUnit].filter(Boolean).join(' ').trim();
  return axisUnit;
}

/** The most values (channels × pixels) fitMaps holds at once. */
export const FIT_MAPS_MAX_VALUES = 120e6;

/**
 * Gaussian fit maps: at each pixel, one Gaussian on a baseline of `order` fitted to channels k0 … k1 (linefit.js),
 * giving the peak, the center (the axis's value: a velocity field that a second, fainter peak does not pull, as it
 * pulls moment 1), the FWHM, and the center's uncertainty. A pixel without two adjacent channels above `threshold`
 * (a value, or null for every pixel: so a single noise spike is not fitted), or whose fit fails, puts its center
 * outside the channels, is narrower than a channel or wider than the channels, or has a peak under 3 times its
 * uncertainty, is blank (NaN). Yields every `yieldEvery` rows, with `progress(row, H)`.
 * @param {(k: number) => ArrayLike<number>} readPlane
 * @returns {Promise<{peak: Float64Array, center: Float64Array, fwhm: Float64Array, centerErr: Float64Array, fitted: number, tried: number}>}
 */
export async function fitMaps(readPlane, W, H, values, { k0 = 0, k1 = values.length - 1, order = 0, threshold = null, progress = null, yieldEvery = 0 } = {}) {
  const a = Math.max(0, Math.min(k0, k1)), b = Math.min(values.length - 1, Math.max(k0, k1)), m = b - a + 1, N = W * H;
  if (m * N > FIT_MAPS_MAX_VALUES) throw new Error(`the channels chosen hold ${(m * N / 1e6).toFixed(0)} million values; choose fewer channels (at most ${FIT_MAPS_MAX_VALUES / 1e6} million values)`);
  const planes = [];
  for (let k = a; k <= b; k++) planes.push(readPlane(k));
  const x = Float64Array.from({ length: m }, (_, i) => values[a + i]);
  const lo = Math.min(x[0], x[m - 1]), hi = Math.max(x[0], x[m - 1]), dx = m > 1 ? (hi - lo) / (m - 1) : 0;
  const out = { peak: new Float64Array(N).fill(NaN), center: new Float64Array(N).fill(NaN), fwhm: new Float64Array(N).fill(NaN), centerErr: new Float64Array(N).fill(NaN), fitted: 0, tried: 0 };
  const thr = Number.isFinite(threshold) ? threshold : -Infinity;
  const y = new Float64Array(m);
  for (let row = 0; row < H; row++) {
    for (let col = 0; col < W; col++) {
      const i = row * W + col;
      let fin = 0, run = 0, best = 0;
      for (let j = 0; j < m; j++) {
        const v = planes[j][i];
        if (v === v && Number.isFinite(v)) { y[j] = v; fin++; run = v > thr ? run + 1 : 0; if (run > best) best = run; } else { y[j] = NaN; run = 0; }
      }
      if (best < (Number.isFinite(threshold) ? 2 : 1) || fin < order + 5) continue;
      out.tried++;
      const r = fitLines(x, y, { ncomp: 1, order, maxIter: 60 });
      if (!r.ok || !r.components.length) continue;
      const c = r.components[0];
      if (!(c.center >= lo && c.center <= hi) || !(c.fwhm >= dx && c.fwhm < hi - lo) || !Number.isFinite(c.err.center) || !(Math.abs(c.peak) >= 3 * c.err.peak)) continue;
      out.peak[i] = c.peak; out.center[i] = c.center; out.fwhm[i] = c.fwhm; out.centerErr[i] = c.err.center; out.fitted++;
    }
    if (progress) progress(row + 1, H);
    if (yieldEvery > 0 && (row + 1) % yieldEvery === 0) await new Promise((res) => setTimeout(res, 0));
  }
  return out;
}
