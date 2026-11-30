// Extraction errors from a frame's variance image (the VARIANCE extension Frame calibration writes), as Mira MX's
// photometry takes its errors from the variance image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSpectrum } from '../js/extract.js';

function frameWith({ dispAxis = 1 } = {}) {
  const nD = 40, nS = 31, c = 15;
  const width = dispAxis === 1 ? nD : nS, height = dispAxis === 1 ? nS : nD;
  const data = new Float32Array(width * height), variance = new Float32Array(width * height);
  for (let d = 0; d < nD; d++) {
    for (let s = 0; s < nS; s++) {
      const v = 1000 * Math.exp(-0.5 * ((s - c) / 1.5) ** 2);
      const i = dispAxis === 1 ? s * width + d : d * width + s;
      data[i] = v;
      variance[i] = 9 + 0.02 * v + 0.5 * (d % 3); // differs from any gain and read noise model, and from column to column
    }
  }
  return { frame: { data, width, height, dispAxis }, variance, nD, nS, c };
}

test('extraction: a variance image gives each pixel its own noise (summed and optimal), across either dispersion axis', () => {
  for (const dispAxis of [1, 2]) {
    const { frame, variance, nD, c } = frameWith({ dispAxis });
    const center = new Float64Array(nD).fill(c);
    const base = { lower: 3, upper: 3, sky: 'none', gain: 2, readNoise: 5 };
    const r = extractSpectrum(frame, center, { ...base, method: 'sum', variance });
    assert.equal(r.fromVariance, true);
    for (const d of [0, 7, 20]) {
      // The aperture c−3 … c+3: rows 12 to 18, the edge rows half inside
      let v = 0;
      for (let s = 12; s <= 18; s++) { const w = s === 12 || s === 18 ? 0.5 : 1; const i = dispAxis === 1 ? s * frame.width + d : d * frame.width + s; v += w * w * variance[i]; }
      assert.ok(Math.abs(r.error[d] - Math.sqrt(v)) < 1e-6 * Math.sqrt(v), `axis ${dispAxis}, column ${d}: ${r.error[d]} vs ${Math.sqrt(v)}`);
    }
    // Without it, the gain and read noise model, which gives other errors
    const g = extractSpectrum(frame, center, { ...base, method: 'sum' });
    assert.equal(g.fromVariance, false);
    assert.ok(Math.abs(g.error[7] - r.error[7]) > 0.05 * r.error[7]);
    assert.deepEqual([...g.flux], [...r.flux]); // the flux is the same either way
    // Optimal: weighted by the variance image; its error is 1/sqrt(Σ P²/V) over the aperture
    const o = extractSpectrum(frame, center, { ...base, method: 'optimal', variance });
    assert.equal(o.fromVariance, true);
    let tot = 0, ip = 0;
    const at = (s, d) => (dispAxis === 1 ? s * frame.width + d : d * frame.width + s);
    for (let s = 12; s <= 18; s++) tot += frame.data[at(s, 7)];
    for (let s = 12; s <= 18; s++) { const P = frame.data[at(s, 7)] / tot; ip += (P * P) / variance[at(s, 7)]; }
    assert.ok(Math.abs(o.error[7] - 1 / Math.sqrt(ip)) < 1e-3 / Math.sqrt(ip), `optimal ${o.error[7]} vs ${1 / Math.sqrt(ip)}`);
    assert.ok(Math.abs(o.flux[7] - tot) < 1e-3 * tot, `optimal flux ${o.flux[7]} vs ${tot}`); // whole pixels: rows 12 to 18
  }
});

test('extraction: a variance image of the wrong size is not used; blank variances leave their pixels out', () => {
  const { frame, variance, nD, c } = frameWith();
  const center = new Float64Array(nD).fill(c);
  const r = extractSpectrum(frame, center, { lower: 3, upper: 3, sky: 'none', method: 'sum', variance: variance.subarray(1) });
  assert.equal(r.fromVariance, false);
  const v2 = Float32Array.from(variance);
  v2[15 * frame.width + 5] = NaN; // the peak pixel of column 5
  const a = extractSpectrum(frame, center, { lower: 3, upper: 3, sky: 'none', method: 'sum', variance: v2 });
  const b = extractSpectrum(frame, center, { lower: 3, upper: 3, sky: 'none', method: 'sum', variance });
  assert.ok(Number.isFinite(a.flux[5]) && Number.isFinite(a.error[5]));
  assert.ok(Math.abs(a.flux[5] - b.flux[5]) < 0.5 * b.flux[5]); // scaled up from the rest of the aperture
});
