/**
 * Rectify a long-slit frame: resample it with a 2-D wavelength solution
 * (wavecal.js fitSolution2D) so that each column holds one wavelength on
 * every row, on one linear wavelength grid. Tilted and curved arc and sky
 * lines become straight; rows stay rows (positions along the slit are not
 * moved). No DOM dependencies (unit-tested).
 *
 * Resampling: bilinear, or bicubic (cubic convolution, Keys 1981, a = −0.5),
 * at the fractional pixel where each output wavelength falls in the row.
 * Values are multiplied by the change in pixel width (dx/dk), so the flux
 * in a line is kept.
 */

import { pixel, nDispOf, nSpatOf } from './extract.js';
import { evaluate2D } from './wavecal.js';
import { imageHDU, writeFITSFile } from './fits-hdu-writer.js';
import { KEEP_KEYWORDS } from './export.js';

export const RECTIFY_METHODS = { bilinear: 'Bilinear', bicubic: 'Bicubic' };

/** Cubic convolution weights for the 4 pixels at offsets −1, 0, 1, 2 from floor(x), t = x − floor(x). */
export function cubicWeights(t, a = -0.5) {
  const w = (x) => {
    x = Math.abs(x);
    if (x <= 1) return (a + 2) * x ** 3 - (a + 3) * x ** 2 + 1;
    if (x < 2) return a * x ** 3 - 5 * a * x ** 2 + 8 * a * x - 4 * a;
    return 0;
  };
  return [w(1 + t), w(t), w(1 - t), w(2 - t)];
}

/** The value at fractional (d, s), pixel centers on whole numbers; NaN outside the frame. */
export function sample(frame, d, s, method = 'bilinear') {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  if (!(d >= -0.5 && d <= nD - 0.5 && s >= -0.5 && s <= nS - 0.5)) return NaN;
  const at = (ss, dd) => pixel(frame, Math.max(0, Math.min(nS - 1, ss)), Math.max(0, Math.min(nD - 1, dd)));
  const d0 = Math.floor(d), s0 = Math.floor(s), td = d - d0, ts = s - s0;
  if (method === 'bicubic') {
    const wd = cubicWeights(td), ws = cubicWeights(ts);
    let v = 0;
    for (let j = 0; j < 4; j++) {
      if (!ws[j]) continue;
      let row = 0;
      for (let i = 0; i < 4; i++) if (wd[i]) row += wd[i] * at(s0 - 1 + j, d0 - 1 + i);
      v += ws[j] * row;
    }
    return v;
  }
  const a = at(s0, d0), b = at(s0, d0 + 1), c = at(s0 + 1, d0), e = at(s0 + 1, d0 + 1);
  return (a * (1 - td) + b * td) * (1 - ts) + (c * (1 - td) + e * td) * ts;
}

/**
 * The rectified frame: the same size, with a linear wavelength scale over
 * the range of the middle row. Where a row doesn't reach a wavelength (a few
 * columns at the ends), the value is blank (NaN).
 * @param {import('./spectrum.js').Frame2D} frame
 * @param {import('./wavecal.js').Solution2D} sol
 * @param {{method?: 'bilinear'|'bicubic', unit?: string}} [o]
 */
export function rectifyFrame(frame, sol, { method = 'bilinear', unit = 'Å' } = {}) {
  const nD = nDispOf(frame), nS = nSpatOf(frame);
  if (sol.nPix !== nD || sol.nSpat !== nS) throw new Error(`The solution is for a ${sol.nPix} × ${sol.nSpat} frame, not ${nD} × ${nS}.`);
  const mid = (nS - 1) / 2;
  const start = evaluate2D(sol, 0, mid), end = evaluate2D(sol, nD - 1, mid);
  const step = (end - start) / (nD - 1);
  const data = new (frame.data instanceof Float64Array ? Float64Array : Float32Array)(frame.width * frame.height); // (the frame's precision)
  const put = frame.dispAxis === 1 ? (s, d, v) => { data[s * frame.width + d] = v; } : (s, d, v) => { data[d * frame.width + s] = v; };
  const lam = new Float64Array(nD);
  for (let s = 0; s < nS; s++) {
    for (let d = 0; d < nD; d++) lam[d] = evaluate2D(sol, d, s);
    const asc = lam[nD - 1] > lam[0];
    let i = 0;
    for (let k = 0; k < nD; k++) {
      const w = start + step * k;
      // The pixel interval of this row holding w (the row's wavelengths are monotonic)
      if (asc) { while (i < nD - 2 && lam[i + 1] < w) i++; } else { while (i < nD - 2 && lam[i + 1] > w) i++; }
      const dl = lam[i + 1] - lam[i];
      const x = i + (w - lam[i]) / dl;
      const v = sample(frame, x, s, method);
      put(s, k, Number.isFinite(v) ? v * Math.abs(step / dl) : NaN);
    }
  }
  return {
    ...frame, data,
    wave: { values: Float64Array.from({ length: nD }, (_, k) => start + step * k), unit, label: 'Wavelength', scale: 'linear', description: `rectified (${RECTIFY_METHODS[method] ?? method}), linear, ${+step.toPrecision(6)} ${unit}/pixel` },
    rectified: { method, start, step, rms: sol.rms },
  };
}

/**
 * A rectified frame as a FITS file: the image, with a linear wavelength scale
 * (CTYPEn = 'WAVE', CRVALn, CDELTn, CRPIXn, CUNITn) on the dispersion axis,
 * the main keywords of the original header, and HISTORY lines.
 * @returns {ArrayBuffer}
 */
export function rectifiedFITS(frame, { history = [] } = {}) {
  const r = frame.rectified;
  const n = frame.dispAxis === 1 ? 1 : 2;
  const kept = [];
  for (const k of KEEP_KEYWORDS) {
    const v = frame.header?.get?.(k);
    if (v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '')) kept.push([k, v, frame.header.getComment(k)]);
  }
  const unit = frame.wave.unit === 'Å' ? 'Angstrom' : frame.wave.unit;
  const cards = [
    ...kept,
    ['DISPAXIS', n, 'dispersion axis'],
    [`CTYPE${n}`, 'WAVE', 'wavelength'], [`CUNIT${n}`, unit, ''],
    [`CRVAL${n}`, r.start, 'wavelength at the reference pixel'], [`CRPIX${n}`, 1, 'reference pixel'], [`CDELT${n}`, r.step, 'wavelength step per pixel'],
    ['HISTORY', undefined, `Rectified by Mira MX Spec (${RECTIFY_METHODS[r.method] ?? r.method} resampling)`],
    ...history.map((h) => ['HISTORY', undefined, String(h).slice(0, 72)]),
  ];
  return writeFITSFile([imageHDU({ data: frame.data, axes: [frame.width, frame.height], bitpix: frame.data instanceof Float64Array ? -64 : -32, cards })]);
}
