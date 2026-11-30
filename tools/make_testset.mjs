/**
 * Make a long-slit test set for wavelength calibration and extraction
 * (run: npm run testset). Writes samples/testset/:
 *
 *   arc-01.fits … arc-06.fits    He-Ne-Ar-Hg arc lamp frames, at random airmasses from 1.08 to 1.84
 *   star-01.fits … star-06.fits  a G2 V star with sky (continuum and emission lines) and noise,
 *                                at airmass 1.05 to 2.00, so two of them lie beyond the arcs
 *   truth.csv                    each frame's time, airmass and true wavelength drift
 *   README.txt                   how the frames were made
 *
 * The spectrograph drifts as the telescope tracks the star down to the west:
 * every wavelength lands D(X) Å redder, a smooth curve in airmass X that
 * rises quickly at first and then levels off,
 *   D(X) = 4 (1 − e^(−k u)) / (1 − e^(−k)),  u = (X − 1.08) / 0.76, k = 1.8,
 * so 0 Å at airmass 1.08 and 4 Å at 1.84, −0.35 Å at 1.05 and 4.25 Å at 2.0.
 * One arc alone is off by up to 4.2 Å; a cubic in airmass through the six
 * arcs, extrapolated, is within 0.1 Å at the middle of every star frame.
 *
 * Same seed, same bytes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import { LINE_LISTS } from '../js/linelists.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'samples', 'testset');
fs.mkdirSync(outDir, { recursive: true });

function rng(seed) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(uniform() + 1e-12)) * Math.cos(2 * Math.PI * uniform());
  return { uniform, gauss };
}
const gaussian = (x, x0, s) => Math.exp(-0.5 * ((x - x0) / s) ** 2);
const planck = (lam, T) => { const l = lam * 1e-8; return 1 / (l ** 5 * (Math.exp(1.4388 / (l * T)) - 1)); };

// ---- The spectrograph ---------------------------------------------------------

export const NX = 1600, NY = 160;
/** Wavelength (Å) at column x (0-based) of the middle row, with no drift. */
export const lambda0 = (x) => 3900 + 3.4 * x + 1.5e-4 * x * x;
const dLambda0 = (x) => 3.4 + 3e-4 * x;
const columnOf0 = (lam) => { let x = (lam - 3900) / 3.6; for (let k = 0; k < 6; k++) x -= (lambda0(x) - lam) / dLambda0(x); return x; };
/** Lines tilt and curve along the slit: a wavelength falls SHIFT(y) columns right of where it falls at the middle row. */
const SHIFT = (y) => 0.012 * (y - 80) + 5e-5 * (y - 80) ** 2;
const LSF = 1.2; // line spread σ, pixels
/** The drift (Å) at airmass X. */
export const drift = (X) => { const k = 1.8, u = (X - 1.08) / 0.76; return (4 * (1 - Math.exp(-k * u))) / (1 - Math.exp(-k)); };
/** True wavelength at (x, y) for a frame at airmass X. */
export const trueLambda = (x, y, X) => lambda0(x - SHIFT(y)) + drift(X);
/** Column where wavelength lam falls on row y at airmass X. */
const columnAt = (lam, y, X) => columnOf0(lam - drift(X)) + SHIFT(y);
/** Instrument throughput (optics and CCD) */
const throughput = (lam) => Math.exp(-0.5 * ((lam - 6200) / 1900) ** 2) * (1 - 0.35 * Math.exp(-0.5 * ((lam - 9400) / 300) ** 2));
const slitEdge = (y) => Math.min(1, Math.max(0, (y - 3) / 5), Math.max(0, (NY - 4 - y) / 5));

function drawLines(img, lines, X, profileAt) {
  for (const [lam, amp] of lines) {
    for (let y = 0; y < NY; y++) {
      const x0 = columnAt(lam, y, X);
      if (x0 < -8 || x0 > NX + 8) continue;
      const a = amp * profileAt(y);
      if (!a) continue;
      for (let x = Math.max(0, Math.floor(x0 - 6)); x <= Math.min(NX - 1, Math.ceil(x0 + 6)); x++) img[y * NX + x] += a * gaussian(x, x0, LSF);
    }
  }
}

function addNoise(img, r, bias = 1000, read = 5) {
  for (let i = 0; i < img.length; i++) {
    const v = img[i];
    img[i] = bias + v + Math.sqrt(Math.max(v, 0) + read * read) * r.gauss();
  }
}

// ---- The night: the star setting from near the zenith --------------------------

const LAT = 32.0, DEC = 30.0, RA = '14:15:39.7';
const rad = Math.PI / 180;
/** Hour angle (hours, west) at which the star has airmass X. */
const hourAngle = (X) => {
  const c = (1 / X - Math.sin(LAT * rad) * Math.sin(DEC * rad)) / (Math.cos(LAT * rad) * Math.cos(DEC * rad));
  return Math.acos(Math.min(1, c)) / rad / 15;
};
const TRANSIT = Date.parse('2026-11-08T01:00:00Z'); // the star crosses the meridian
const SIDEREAL = 0.99727; // hours of clock time per hour of hour angle
/** DATE-OBS of an exposure of exptime seconds whose middle is at airmass X. */
const dateObs = (X, exptime) => new Date(TRANSIT + hourAngle(X) * SIDEREAL * 3600e3 - exptime * 500).toISOString().slice(0, 19);

const r0 = rng(2026);
// Arcs at random airmasses from 1.08 to 1.84 (the two ends included, so the drift spans 4 Å)
const ARC_X = [1.08, 1.84, ...Array.from({ length: 4 }, () => 1.08 + 0.76 * r0.uniform())].map((x) => +x.toFixed(3)).sort((a, b) => a - b);
// Stars from 1.05 to 2.00
const STAR_X = [1.05, 2.0, ...Array.from({ length: 4 }, () => 1.12 + 0.8 * r0.uniform())].map((x) => +x.toFixed(3)).sort((a, b) => a - b);
const ARC_EXP = 10, STAR_EXP = 300;

const common = (X, exptime) => [
  ['DATE-OBS', dateObs(X, exptime), 'start of the exposure (UT)'], ['EXPTIME', exptime, 'seconds'], ['AIRMASS', X, 'airmass at mid-exposure'],
  ['RA', RA, 'right ascension (J2000)'], ['DEC', '+30:00:00', 'declination (J2000)'], ['LATITUDE', LAT, 'observatory latitude (deg)'],
  ['DISPAXIS', 1, 'dispersion along rows (x)'], ['BUNIT', 'ADU', ''], ['GAIN', 1.0, 'e-/ADU'], ['RDNOISE', 5.0, 'read noise (e-)'],
  ['ORIGIN', 'Mira MX Spec', 'synthetic test set'], ['DATE', '2026-11-11', 'file creation date'],
];
const truthCards = (X) => [
  ['HISTORY', undefined, ' Synthetic: lambda(x, y) = 3900 + 3.4 X + 1.5e-4 X^2 + D Angstrom,'],
  ['HISTORY', undefined, ' X = x - 0.012 (y - 80) - 5e-5 (y - 80)^2 (tilted, curved lines),'],
  ['HISTORY', undefined, ` x, y = 0-based column, row. Drift D = ${drift(X).toFixed(4)} A at this airmass,`],
  ['HISTORY', undefined, ' D = 4 (1 - exp(-1.8 u)) / (1 - exp(-1.8)), u = (AIRMASS - 1.08) / 0.76.'],
  ['HISTORY', undefined, ' Line spread sigma 1.2 px. Bias 1000 ADU, read noise 5 e-, gain 1.'],
];

function save(name, data, cards) {
  fs.writeFileSync(path.join(outDir, name), new Uint8Array(writeFITSFile([imageHDU({ data, axes: [NX, NY], bitpix: -32, cards })])));
  console.log('wrote samples/testset/' + name);
}

// ---- Arcs ---------------------------------------------------------------------

/** Lamp strengths: each element its own level, each line a fixed pseudo-random factor (so every arc has the same pattern). */
const ELEMENT = { 'He I': 900, 'Ne I': 1400, 'Ar I': 2200, 'Hg I': 3000 };
const STRONG = new Set([4358.33, 5460.74, 5852.49, 6402.25, 6965.43, 7503.87, 7635.11, 7948.18, 8115.31, 8424.65, 9122.97, 5875.62, 6678.28]);
const arcLines = LINE_LISTS.heneargh.lines.map(([lam, el]) => {
  const h = Math.abs(Math.sin(lam * 12.9898) * 43758.5453) % 1;
  return [lam, (ELEMENT[el] ?? 1000) * (0.25 + 0.75 * h) * (STRONG.has(lam) ? 2.5 : 1)];
});

ARC_X.forEach((X, i) => {
  const img = new Float32Array(NX * NY);
  drawLines(img, arcLines.map(([l, a]) => [l, a * throughput(l)]), X, slitEdge);
  addNoise(img, rng(100 + i));
  save(`arc-${String(i + 1).padStart(2, '0')}.fits`, img, [
    ['OBJECT', 'He-Ne-Ar-Hg arc', ''], ['IMAGETYP', 'comp', 'comparison lamp'], ...common(X, ARC_EXP), ...truthCards(X),
  ]);
});

// ---- The G2 V star ----------------------------------------------------------------

/** Absorption lines of a G2 V star: [λ, depth, σ in Å]. */
const STAR_LINES = [
  [3933.66, 0.85, 6], [3968.47, 0.8, 6], [4101.74, 0.35, 4], [4226.73, 0.45, 2], [4300.0, 0.3, 12], [4340.47, 0.4, 4],
  [4383.55, 0.35, 1.5], [4861.33, 0.4, 3.5], [4957.6, 0.2, 1.5], [5167.32, 0.35, 1.5], [5172.68, 0.4, 1.5], [5183.60, 0.45, 1.5],
  [5269.54, 0.3, 1.5], [5328.04, 0.2, 1.5], [5889.95, 0.55, 1.5], [5895.92, 0.5, 1.5], [6122.22, 0.2, 1.2], [6162.17, 0.2, 1.2],
  [6562.80, 0.55, 3.5], [8498.02, 0.35, 3], [8542.09, 0.55, 4], [8662.14, 0.5, 4],
];
// Weaker metal lines, a fixed random sprinkle (deeper in the blue)
const rs = rng(77);
for (let k = 0; k < 160; k++) {
  const lam = 3950 + 5200 * rs.uniform() ** 1.4;
  STAR_LINES.push([lam, 0.06 + 0.12 * rs.uniform() * (lam < 5500 ? 1.6 : 0.8), 1.0 + rs.uniform()]);
}
const starFlux = (lam) => {
  let f = planck(lam, 5778) / planck(5500, 5778);
  for (const [l, d, s] of STAR_LINES) if (Math.abs(lam - l) < 6 * s) f *= 1 - d * gaussian(lam, l, s);
  return f;
};
/** Atmospheric extinction (mag per airmass) and telluric bands (optical depth per airmass). */
const extinction = (lam) => 0.11 * (lam / 5500) ** -4 + 0.03 + 0.05 * gaussian(lam, 5900, 400);
const telluric = (lam) => 0.9 * gaussian(lam, 7605, 9) + 0.3 * gaussian(lam, 6875, 6) + 0.12 * gaussian(lam, 7200, 60) + 0.15 * gaussian(lam, 8230, 70) + 0.35 * gaussian(lam, 9350, 120);
/** Night-sky emission: Hg street lights, [O I], Na I, and OH bands [λ, ADU per 300 s at the peak]. */
const SKY_LINES = [
  [4046.56, 25], [4358.34, 60], [5460.74, 90], [5577.34, 700], [5769.60, 25], [5790.66, 25], [5889.95, 160], [5895.92, 120],
  [6300.30, 300], [6363.78, 100], [6498.73, 40], [6533.04, 50], [6553.61, 45], [6863.96, 90], [7316.28, 160], [7340.89, 150],
  [7369.25, 120], [7401.69, 90], [7750.64, 170], [7794.11, 180], [7821.50, 160], [7913.71, 200], [7993.33, 230], [8344.60, 400],
  [8399.17, 380], [8430.17, 330], [8761.32, 300], [8827.10, 520], [8885.85, 450], [8919.64, 260], [8958.10, 300], [9001.36, 280],
];

STAR_X.forEach((X, i) => {
  const r = rng(200 + i);
  const img = new Float32Array(NX * NY);
  // The star's trace: a little tilted and curved, and it moves along the slit with airmass (guiding)
  const yc = 78 + 6 * (X - 1.5);
  const trace = (x) => yc + 0.004 * (x - 800) + 2.5e-6 * (x - 800) ** 2;
  const seeing = 1.4 + 0.5 * (X - 1) ** 0.6; // σ in rows, worse at high airmass
  const skyScale = 1 + 0.35 * (X - 1); // brighter sky lower down
  for (let x = 0; x < NX; x++) {
    const ty = trace(x);
    const lam = trueLambda(x, ty, X);
    const t = throughput(lam);
    const star = 9000 * t * starFlux(lam) * 10 ** (-0.4 * extinction(lam) * X) * Math.exp(-telluric(lam) * X) * dLambda0(x) / 3.6;
    for (let y = 0; y < NY; y++) {
      const ly = trueLambda(x, y, X);
      const sky = 22 * skyScale * throughput(ly) * (0.6 + 0.4 * (ly / 6000)) * slitEdge(y);
      img[y * NX + x] = sky + (star * gaussian(y, ty, seeing)) / (seeing * Math.sqrt(2 * Math.PI));
    }
  }
  drawLines(img, SKY_LINES.map(([l, a]) => [l, a * skyScale * throughput(l)]), X, slitEdge);
  addNoise(img, r);
  save(`star-${String(i + 1).padStart(2, '0')}.fits`, img, [
    ['OBJECT', 'HD 123456 (G2 V)', 'synthetic solar analog'], ['IMAGETYP', 'object', ''], ['SPTYPE', 'G2V', ''], ...common(X, STAR_EXP), ...truthCards(X),
  ]);
});

// ---- truth.csv and README.txt ---------------------------------------------------

const rows = [['file', 'type', 'DATE-OBS', 'mid-exposure (UT)', 'airmass', 'drift (A)', 'lambda at column 800, row 80 (A)']];
const add = (file, type, X, exp) => rows.push([file, type, dateObs(X, exp), new Date(Date.parse(dateObs(X, exp) + 'Z') + exp * 500).toISOString().slice(11, 19), X.toFixed(3), drift(X).toFixed(4), trueLambda(800, 80, X).toFixed(4)]);
ARC_X.forEach((X, i) => add(`arc-${String(i + 1).padStart(2, '0')}.fits`, 'arc', X, ARC_EXP));
STAR_X.forEach((X, i) => add(`star-${String(i + 1).padStart(2, '0')}.fits`, 'star', X, STAR_EXP));
rows.sort((a, b) => (a[0] === 'file' ? -1 : b[0] === 'file' ? 1 : a[2].localeCompare(b[2])));
fs.writeFileSync(path.join(outDir, 'truth.csv'), rows.map((r) => r.join(',')).join('\n') + '\n');

fs.writeFileSync(path.join(outDir, 'README.txt'), `Mira MX Spec long-slit test set (synthetic; made by tools/make_testset.mjs)

12 frames of ${NX} x ${NY} pixels, dispersion along rows (DISPAXIS = 1), in time order in truth.csv:
  arc-01 ... arc-06   He-Ne-Ar-Hg arc lamp, 10 s, airmass ${ARC_X.join(', ')}
  star-01 ... star-06 a G2 V star, 300 s, airmass ${STAR_X.join(', ')}
The star sets from near the zenith (latitude ${LAT}, declination +${DEC}), so airmass rises with time.

Wavelength at 0-based column x and row y, at airmass X:
  lambda = 3900 + 3.4 u + 1.5e-4 u^2 + D(X) Angstrom,  u = x - 0.012 (y - 80) - 5e-5 (y - 80)^2
  (3900 to 9720 A, about 3.4 to 3.9 A per pixel; the lines tilt and curve along the slit)
The drift D is the same for every wavelength and grows smoothly with airmass:
  D(X) = 4 (1 - exp(-1.8 u)) / (1 - exp(-1.8)),  u = (X - 1.08) / 0.76
  0 A at airmass 1.08, 4 A at 1.84; star-01 (1.05) and star-06 (2.00) lie beyond the arcs.

Arcs: He I, Ne I, Ar I and Hg I lines of the "He + Ne + Ar + Hg" list, the same pattern in every arc.
Star: a 5778 K continuum with Ca II H and K, the Balmer lines, the G band, Mg b, Na D, the Ca II triplet
and about 160 weaker metal lines; atmospheric extinction and telluric bands (O2 B and A, H2O) that deepen
with airmass; the trace tilts and curves a little and moves along the slit with airmass; seeing worsens
with airmass. Sky: a continuum that fills the slit, and emission lines (Hg street lights 4047, 4358, 5461;
[O I] 5577, 6300, 6364; Na D; OH bands in the red) that brighten with airmass.
Noise: Poisson and 5 e- read noise, gain 1, bias 1000 ADU.

The sky lines are at known wavelengths, so they check the calibration of each star frame.
`);
console.log('arcs at', ARC_X.join(', '), '\nstars at', STAR_X.join(', '));
