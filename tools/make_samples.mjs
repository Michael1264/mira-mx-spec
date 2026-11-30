/**
 * Make the synthetic sample spectra in samples/ (run: npm run samples).
 *
 * Every file is made from a simple model with a fixed random seed, so running
 * it again gives the same bytes. The models are meant to look like real data
 * and to exercise every way of storing a spectrum that the app reads:
 *
 *   spectrum-linear.fits      1-D image, linear wavelength (CRVAL1/CDELT1): an A-type star
 *   spectrum-loglinear.fits   1-D image, log-linear wavelength (IRAF DC-FLAG = 1): a star-forming galaxy
 *   spectrum-table.fits       BINTABLE with WAVELENGTH, FLUX, ERROR columns, uneven sampling: a quasar at z = 2
 *   spectrum-segments.fits    BINTABLE, one row per detector segment, array columns (HST x1d style)
 *   spectrum-bands.fits       NAXIS1 × 1 × 4 image with BANDIDn (IRAF equispec): spectrum, raw, sky, sigma
 *   spectrum-rows.fits        NAXIS1 × 16 image, one spectrum per row (APIDn): a sequence of 16 stars from 30000 K to 3200 K
 *   longslit-raw.fits         2-D long-slit frame, no wavelength solution: a star, a faint galaxy and night-sky lines
 *   arc-raw.fits              2-D arc-lamp frame (He, Ne, Hg) with the same dispersion, for wavelength calibration
 *   arc-raw-2.fits            the same arc taken 67 minutes later, after the spectrograph flexed by 1 pixel
 *   arc-raw-3.fits            the same arc 2 hours 10 minutes after the first, flexed by 1.58 pixels
 *   arc-raw-3_calibrated.fits the third arc through optics with a cubic term (needs a fit of order 3), its calibration in the header
 *
 * The 2-D frames share the dispersion λ(x) = 4500 + 2.2 x + 1.5e-5 x² Å (x = 0-based column),
 * recorded in their HISTORY cards so a calibration can be checked against it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageHDU, binTableHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import { findLines, autoIdentify, fitSolution, traceArcLines, fitSolution2D, meanDispersion } from '../js/wavecal.js';
import { solutionCards as wsCards } from '../js/wavehdr.js';
import { LINE_LISTS } from '../js/linelists.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'samples');
fs.mkdirSync(outDir, { recursive: true });

// ---- helpers ---------------------------------------------------------------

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

const gaussian = (x, x0, sigma) => Math.exp(-0.5 * ((x - x0) / sigma) ** 2);
const lorentz = (x, x0, gamma) => 1 / (1 + ((x - x0) / gamma) ** 2);

/** Planck function shape (arbitrary scale), λ in Å. */
const planck = (lam, T) => { const l = lam * 1e-8; return 1 / (l ** 5 * (Math.exp(1.4388 / (l * T)) - 1)); };

function save(name, hdus) {
  fs.writeFileSync(path.join(outDir, name), new Uint8Array(writeFITSFile(hdus)));
  console.log('wrote samples/' + name);
}

const common = [['ORIGIN', 'Mira MX Spec', 'synthetic sample'], ['DATE', '2026-11-07', 'file creation date']];

// ---- 1. A-type star, linear wavelength ---------------------------------------

function aStar(lam) {
  const balmer = [[6562.8, 9], [4861.3, 10], [4340.5, 10], [4101.7, 9], [3970.1, 8], [3889.1, 6], [3835.4, 5]];
  const metals = [[3933.7, 0.5, 1.2], [5175.0, 0.15, 1.5], [5889.95, 0.2, 0.8], [5895.92, 0.15, 0.8]];
  let depth = 1;
  for (const [l0, w] of balmer) depth *= 1 - 0.7 * (0.6 * lorentz(lam, l0, w) + 0.4 * gaussian(lam, l0, w * 0.6));
  for (const [l0, d, s] of metals) depth *= 1 - d * gaussian(lam, l0, s);
  // Balmer jump below 3646 Å
  const jump = lam < 3646 ? 0.55 : 1;
  return planck(lam, 9500) * depth * jump;
}

{
  const r = rng(1);
  const n = 3401, lam0 = 3800, dl = 1.0;
  const ref = planck(5500, 9500);
  const flux = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lam = lam0 + dl * i;
    const f = (aStar(lam) / ref) * 2.5e-13;
    flux[i] = f * (1 + 0.01 * r.gauss());
  }
  save('spectrum-linear.fits', [imageHDU({
    data: flux, axes: [n], bitpix: -32, cards: [
      ['OBJECT', 'Synthetic A0 V star', 'object name'],
      ['CTYPE1', 'WAVE', 'vacuum wavelength'], ['CUNIT1', 'Angstrom', ''],
      ['CRVAL1', lam0, 'wavelength at reference pixel'], ['CRPIX1', 1, 'reference pixel'], ['CDELT1', dl, 'Angstrom per pixel'],
      ['BUNIT', 'erg/cm2/s/Angstrom', 'flux units'], ['EXPTIME', 600, 'seconds'], ...common,
    ],
  })]);
}

// ---- 2. Star-forming galaxy, log-linear (IRAF DC-FLAG = 1) --------------------

{
  const r = rng(2);
  const z = 0.02;
  const l0 = Math.log10(3600), dlog = 1e-4;
  const n = Math.round((Math.log10(7500) - l0) / dlog) + 1;
  const lines = [[3727.1, 3.0], [4861.3, 1.0], [4958.9, 0.7], [5006.8, 2.1], [6300.3, 0.1], [6548.1, 0.25], [6562.8, 3.2], [6583.5, 0.75], [6716.4, 0.35], [6730.8, 0.27]];
  const flux = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lam = 10 ** (l0 + dlog * i);
    let f = 1 + 0.25 * Math.exp(-(lam - 4200) / 1500) - (lam < 4000 * (1 + z) ? 0.15 : 0); // continuum with a 4000 Å break
    for (const [rest, a] of lines) { const obs = rest * (1 + z); f += a * 1.6 * gaussian(lam, obs, obs * 1.2e-4 * 2.2); }
    flux[i] = (f + 0.03 * r.gauss()) * 1e-16;
  }
  save('spectrum-loglinear.fits', [imageHDU({
    data: flux, axes: [n], bitpix: -32, cards: [
      ['OBJECT', 'Synthetic emission-line galaxy', ''], ['REDSHIFT', z, 'model redshift'],
      ['CTYPE1', 'LINEAR', ''], ['CRVAL1', l0, 'log10(wavelength / Angstrom) at CRPIX1'], ['CRPIX1', 1, ''],
      ['CDELT1', dlog, 'log10 wavelength step'], ['CD1_1', dlog, ''], ['DC-FLAG', 1, 'log-linear dispersion (IRAF)'],
      ['BUNIT', 'erg/cm2/s/Angstrom', ''], ...common,
    ],
  })]);
}

// ---- 3. Quasar at z = 2, table with uneven sampling -------------------------

{
  const r = rng(3);
  const z = 2.0;
  const wave = [], flux = [], err = [];
  let lam = 3600;
  const broad = [[1215.67, 6.0, 0.012], [1240.8, 1.0, 0.01], [1549.1, 2.2, 0.012], [1908.7, 1.0, 0.012], [2798.8, 1.2, 0.01]];
  while (lam < 9000) {
    let f = (lam / 5000) ** -0.5;
    for (const [rest, a, wfrac] of broad) { const obs = rest * (1 + z); f += a * 0.35 * gaussian(lam, obs, obs * wfrac); }
    // Lyman-alpha forest: random narrow absorbers blueward of Lyα
    if (lam < 1215.67 * (1 + z)) f *= 0.75 + 0.25 * Math.cos(lam * 0.9) ** 8 * (0.6 + 0.4 * r.uniform());
    const sigma = 0.04 * (lam < 4000 ? 2 : 1);
    wave.push(lam); flux.push((f + sigma * r.gauss()) * 1e-17); err.push(sigma * 1e-17);
    lam += 2.0 + 0.6 * r.uniform(); // uneven steps, as after merging exposures
  }
  save('spectrum-table.fits', [
    imageHDU({ data: null, cards: [['OBJECT', 'Synthetic quasar z=2.0', ''], ...common] }),
    binTableHDU({
      extname: 'SPECTRUM',
      columns: [
        { name: 'WAVELENGTH', unit: 'Angstrom', data: wave },
        { name: 'FLUX', unit: 'erg/cm2/s/Angstrom', format: 'E', data: flux },
        { name: 'ERROR', unit: 'erg/cm2/s/Angstrom', format: 'E', data: err },
      ],
    }),
  ]);
}

// ---- 4. Two detector segments, one row each (HST x1d style) -------------------

{
  const r = rng(4);
  const n = 1024;
  const seg = [[1150, 1450], [1450, 1750]];
  const rows = seg.map(([a, b]) => {
    const w = [], f = [], e = [];
    for (let i = 0; i < n; i++) {
      const lam = a + ((b - a) * i) / (n - 1);
      let v = 2 + 0.5 * Math.sin(lam / 40);
      for (const [l0, d] of [[1206.5, 0.8], [1260.4, 0.6], [1302.2, 0.7], [1334.5, 0.7], [1393.8, 0.6], [1402.8, 0.5], [1526.7, 0.5], [1548.2, 0.6], [1550.8, 0.5], [1670.8, 0.6]]) v *= 1 - d * gaussian(lam, l0, 0.25);
      w.push(lam); f.push((v + 0.08 * r.gauss()) * 1e-14); e.push(0.08e-14);
    }
    return { w, f, e };
  });
  save('spectrum-segments.fits', [
    imageHDU({ data: null, cards: [['OBJECT', 'Synthetic UV star (two segments)', ''], ['INSTRUME', 'SYNTH', ''], ...common] }),
    binTableHDU({
      extname: 'SCI',
      columns: [
        { name: 'SEGMENT', format: 'A', repeat: 4, data: ['FUVA', 'FUVB'] },
        { name: 'WAVELENGTH', repeat: n, unit: 'Angstrom', data: rows.map((s) => s.w) },
        { name: 'FLUX', repeat: n, format: 'E', unit: 'erg/s/cm**2/Angstrom', data: rows.map((s) => s.f) },
        { name: 'ERROR', repeat: n, format: 'E', unit: 'erg/s/cm**2/Angstrom', data: rows.map((s) => s.e) },
      ],
    }),
  ]);
}

// ---- 5. IRAF equispec bands --------------------------------------------------

{
  const r = rng(5);
  const n = 1500, lam0 = 5800, dl = 0.6;
  const data = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const lam = lam0 + dl * i;
    const star = 5000 * (aStar(lam) / aStar(6000));
    const sky = 300 + 900 * gaussian(lam, 6300.3, 1.2) + 300 * gaussian(lam, 6363.8, 1.2) + 1200 * gaussian(lam, 5889.95, 1.1) + 1100 * gaussian(lam, 5895.92, 1.1);
    const sig = Math.sqrt(star + sky + 25);
    const spec = star + sig * r.gauss();
    data[i] = spec; data[n + i] = spec + sky; data[2 * n + i] = sky; data[3 * n + i] = sig;
  }
  save('spectrum-bands.fits', [imageHDU({
    data, axes: [n, 1, 4], bitpix: -32, cards: [
      ['OBJECT', 'Synthetic star (equispec bands)', ''],
      ['CTYPE1', 'LINEAR', ''], ['CRVAL1', lam0, ''], ['CRPIX1', 1, ''], ['CDELT1', dl, ''], ['CD1_1', dl, ''], ['DC-FLAG', 0, 'linear'],
      ['BANDID1', 'spectrum - background median, weights variance, clean no', ''],
      ['BANDID2', 'raw - background median, weights none, clean no', ''],
      ['BANDID3', 'background - background median', ''],
      ['BANDID4', 'sigma - background median, weights variance, clean no', ''],
      ['BUNIT', 'ADU', ''], ...common,
    ],
  })]);
}

// ---- 5b. Sixteen spectra as the rows of one image ----------------------------

{
  const r = rng(8);
  const n = 1701, lam0 = 3800, dl = 2.0, rows = 16;
  // A temperature sequence, hottest first, with the spectral types they roughly match
  const temps = [30000, 20000, 15000, 11000, 9500, 8500, 7500, 6800, 6200, 5800, 5400, 5000, 4600, 4200, 3700, 3200];
  const types = ['B0 V', 'B3 V', 'B5 V', 'B9 V', 'A0 V', 'A5 V', 'F0 V', 'F5 V', 'F8 V', 'G2 V', 'G8 V', 'K0 V', 'K3 V', 'K5 V', 'M0 V', 'M3 V'];
  const balmer = [[6562.8, 9], [4861.3, 10], [4340.5, 10], [4101.7, 9], [3970.1, 8], [3889.1, 6], [3835.4, 5]];
  const star = (lam, T) => {
    // Balmer lines strongest near 9500 K; metal lines (Ca II K, Mg b, Na D) and TiO bands grow in cooler stars
    const hStrength = 0.75 * Math.exp(-0.5 * ((Math.log10(T) - Math.log10(9500)) / 0.2) ** 2);
    const cool = Math.min(1, Math.max(0, (7000 - T) / 3500));
    let depth = 1;
    for (const [l0, w] of balmer) depth *= 1 - hStrength * (0.6 * lorentz(lam, l0, w) + 0.4 * gaussian(lam, l0, w * 0.6));
    for (const [l0, d, sg] of [[3933.7, 0.85, 3], [3968.5, 0.7, 3], [4226.7, 0.5, 1.5], [4305, 0.35, 3], [5175.0, 0.45, 3], [5889.95, 0.55, 1.5], [5895.92, 0.5, 1.5]]) depth *= 1 - d * cool * gaussian(lam, l0, sg);
    const tio = Math.min(1, Math.max(0, (4200 - T) / 1000));
    for (const edge of [4955, 5167, 5448, 5847, 6159, 6651, 7054]) if (lam > edge) depth *= 1 - 0.35 * tio * Math.exp(-(lam - edge) / 60);
    return planck(lam, T) * depth;
  };
  const data = new Float32Array(n * rows);
  const cards = [];
  for (let k = 0; k < rows; k++) {
    const T = temps[k], ref = planck(5500, T);
    for (let i = 0; i < n; i++) {
      const f = star(lam0 + dl * i, T) / ref;
      data[k * n + i] = 1000 * f * (1 + 0.01 * r.gauss());
    }
    cards.push([`APID${k + 1}`, `${types[k]}, ${T} K`, `row ${k + 1}`]);
  }
  save('spectrum-rows.fits', [imageHDU({
    data, axes: [n, rows], bitpix: -32, cards: [
      ['OBJECT', 'Synthetic stellar sequence', ''],
      ['CTYPE1', 'WAVE', ''], ['CUNIT1', 'Angstrom', ''], ['CRVAL1', lam0, ''], ['CRPIX1', 1, ''], ['CDELT1', dl, ''],
      ['CTYPE2', 'LINEAR', 'one spectrum per row'], ['CRVAL2', 1, ''], ['CRPIX2', 1, ''], ['CDELT2', 1, ''],
      ...cards, ['BUNIT', 'ADU', 'normalized to 1000 at 5500 Angstrom'], ...common,
    ],
  })]);
}

// ---- 6 & 7. Long-slit frame and arc, sharing one dispersion -------------------

const NX = 1024, NY = 256;
const dispersion = (x) => 4500 + 2.2 * x + 1.5e-5 * x * x;
/** Column (0-based, fractional) where wavelength lam falls. */
const columnOf = (lam) => { let x = (lam - 4500) / 2.2; for (let k = 0; k < 5; k++) x -= (dispersion(x) - lam) / (2.2 + 3e-5 * x); return x; };
const LSF = 1.3; // line spread, pixels (σ)
/**
 * The lines tilt and curve along the slit, as in a real spectrograph: a
 * wavelength falls SHIFT(y) columns to the right of where it falls at the
 * middle row, about −1.3 at the bottom and +2.6 at the top (3.8 across the slit).
 * So λ(x, y) = dispersion(x − SHIFT(y)).
 */
const SHIFT = (y) => 0.015 * (y - 128) + 4e-5 * (y - 128) ** 2;

function drawLines(img, lines, profileAt, flex = 0, colOf = columnOf) {
  for (const [lam, amp] of lines) {
    const xc = colOf(lam) + flex;
    if (xc < -10 || xc > NX + 10) continue;
    for (let y = 0; y < NY; y++) {
      const x0 = xc + SHIFT(y);
      for (let x = Math.max(0, Math.floor(x0 - 6)); x <= Math.min(NX - 1, Math.ceil(x0 + 6)); x++) {
        img[y * NX + x] += amp * gaussian(x, x0, LSF) * profileAt(y, x);
      }
    }
  }
}

/**
 * Flexure: the spectrograph bends as the telescope tracks, moving the whole
 * spectrum along the dispersion, by flexAt(t) = 0.018 t − 4.5e-5 t² pixels
 * at t minutes after the middle of the first arc, slowing down through the
 * night. Arcs at 21:30 (no shift), 22:36:55 (1.00 px) and 23:40 (1.58 px)
 * UT; the science frame from 21:56 to 22:11 (mid-exposure 22:03:30, 0.55 px),
 * halfway between the first two arcs in time and in airmass, where a straight
 * line between them gives 0.50 px and a parabola through all three 0.55 px.
 */
const T0 = Date.parse('2026-11-07T21:30:02.5Z');
const flexAt = (start, exptime) => { const t = (Date.parse(`${start}Z`) + exptime * 500 - T0) / 60000; return 0.018 * t - 4.5e-5 * t * t; };
const FLEX = { arc1: flexAt('2026-11-07T21:30:00', 5), science: flexAt('2026-11-07T21:56:00', 900), arc2: flexAt('2026-11-07T22:36:55', 5), arc3: flexAt('2026-11-07T23:40:00', 5) };
const obsCards = (date, airmass) => [['DATE-OBS', date, 'start of the exposure (UT)'], ['AIRMASS', airmass, 'airmass at mid-exposure']];

const solutionCards = [
  ['DISPAXIS', 1, 'dispersion along rows (x)'],
  ['HISTORY', undefined, ' Synthetic dispersion: lambda(x, y) = 4500 + 2.2 X + 1.5e-5 X^2 Angstrom,'],
  ['HISTORY', undefined, ' X = x - 0.015 (y - 128) - 4e-5 (y - 128)^2: the lines tilt and curve'],
  ['HISTORY', undefined, ' along the slit. x, y = 0-based column and row. Line spread sigma = 1.3 px.'],
];

{
  const r = rng(6);
  const img = new Float32Array(NX * NY);
  const bias = 1000;
  // star: trace drifts slowly across the slit (slope and curvature from refraction and
  // the optics); galaxy: faint, extended, emission lines. Both are on the same slit, so
  // the galaxy follows the same distortion: its trace stays GALAXY_OFFSET rows above the star's.
  const traceY = (x) => 120 + 0.012 * (x - 512) + 3e-6 * (x - 512) ** 2;
  const GALAXY_OFFSET = 72;
  const galaxyY = (x) => traceY(x) + GALAXY_OFFSET;
  for (let x = 0; x < NX; x++) {
    const ty = traceY(x);
    // The star's spectrum follows the tilt of the lines at its own row
    const lam = dispersion(x - SHIFT(ty) - FLEX.science);
    const throughput = Math.exp(-0.5 * ((lam - 5600) / 1100) ** 2);
    const star = 1800 * throughput * aStar(lam) / aStar(5600);
    const galaxy = 60 * throughput;
    for (let y = 0; y < NY; y++) {
      const slitEdge = Math.min(1, Math.max(0, (y - 4) / 6), Math.max(0, (NY - 5 - y) / 6));
      const sky = 40 * throughput * slitEdge;
      img[y * NX + x] = sky + star * gaussian(y, ty, 2.0) / (2.0 * Math.sqrt(2 * Math.PI)) * 5 + galaxy * gaussian(y, galaxyY(x), 7);
    }
  }
  const slit = (y) => Math.min(1, Math.max(0, (y - 4) / 6), Math.max(0, (NY - 5 - y) / 6));
  drawLines(img, [[5577.34, 900], [5889.95, 260], [5895.92, 200], [6300.30, 420], [6363.78, 140], [4358.34, 120], [5460.74, 180], [6498.7, 60], [6553.6, 50], [6604.1, 70], [6863.9, 110]], slit, FLEX.science);
  // Galaxy emission at z = 0.015: Hβ, [O III], Hα, [N II], [S II]
  const zg = 0.015;
  drawLines(img, [[4861.3, 35], [5006.8, 70], [6548.1, 18], [6562.8, 110], [6583.5, 45], [6716.4, 20], [6730.8, 16]].map(([l, a]) => [l * (1 + zg), a]), (y, x) => gaussian(y, galaxyY(x), 5), FLEX.science);
  for (let i = 0; i < img.length; i++) {
    const v = img[i];
    img[i] = bias + v + Math.sqrt(Math.max(v, 0) + 25) * r.gauss();
  }
  save('longslit-raw.fits', [imageHDU({
    data: img, axes: [NX, NY], bitpix: -32, cards: [
      ['OBJECT', 'Synthetic star + galaxy, long slit', ''], ['IMAGETYP', 'object', ''], ['EXPTIME', 900, 'seconds'],
      ['BUNIT', 'ADU', ''], ['BIASLEV', bias, 'approximate bias level'], ...obsCards('2026-11-07T21:56:00', 1.225), ...solutionCards,
      ['HISTORY', undefined, ` Flexure: the spectrum is ${FLEX.science.toFixed(3)} px to the right of arc-raw.fits,`],
      ['HISTORY', undefined, ' halfway between arc-raw.fits and arc-raw-2.fits in time and airmass.'], ...common,
    ],
  })]);
}

/** He, Ne and Hg lines (air wavelengths, Å) with rough relative strengths. */
export const ARC_LINES = [
  [4358.33, 300], [4471.48, 120], [4713.15, 60], [4921.93, 80], [5015.68, 140], [5460.74, 500], [5769.60, 120], [5790.66, 130],
  [5852.49, 400], [5875.62, 350], [5881.90, 250], [5944.83, 260], [6029.99, 120], [6074.34, 220], [6143.06, 380], [6163.59, 230],
  [6217.28, 200], [6266.50, 300], [6304.79, 180], [6334.43, 380], [6382.99, 350], [6402.25, 600], [6506.53, 400], [6532.88, 200],
  [6598.95, 220], [6678.28, 300], [6717.04, 150],
];

function makeArc(file, seed, flex, date, airmass, note) {
  const r = rng(seed);
  const img = new Float32Array(NX * NY);
  const slit = (y) => Math.min(1, Math.max(0, (y - 4) / 6), Math.max(0, (NY - 5 - y) / 6));
  drawLines(img, ARC_LINES.map(([l, a]) => [l, a * 20]), slit, flex);
  for (let i = 0; i < img.length; i++) {
    const v = img[i];
    img[i] = 1000 + v + Math.sqrt(Math.max(v, 0) + 25) * r.gauss();
  }
  save(file, [imageHDU({
    data: img, axes: [NX, NY], bitpix: -32, cards: [
      ['OBJECT', 'He-Ne-Hg arc', ''], ['IMAGETYP', 'comp', 'comparison lamp'], ['EXPTIME', 5, 'seconds'],
      ['BUNIT', 'ADU', ''], ...obsCards(date, airmass), ...solutionCards, ...note.map((h) => ['HISTORY', undefined, h]), ...common,
    ],
  })]);
}
makeArc('arc-raw.fits', 7, FLEX.arc1, '2026-11-07T21:30:00', 1.30, []);
makeArc('arc-raw-2.fits', 8, FLEX.arc2, '2026-11-07T22:36:55', 1.15, [` Flexure: the lines are ${FLEX.arc2.toFixed(3)} px to the right of arc-raw.fits.`]);
makeArc('arc-raw-3.fits', 9, FLEX.arc3, '2026-11-07T23:40:00', 1.09, [` Flexure: the lines are ${FLEX.arc3.toFixed(3)} px to the right of arc-raw.fits.`]);

// ---- 8. An arc whose dispersion needs a cubic, saved with its calibration ------
/**
 * arc-raw-3_calibrated.fits: the third arc again, but through optics with a
 * cubic term, λ(x) = 4500 + 2.2 x + 1.5e-5 x² + 2.2e-8 (x − 512)³ Å (up to
 * ±2.9 Å at the ends), so a fit of order 2 leaves residuals of about 0.6 Å
 * and order 3 is needed. It carries its calibration in the header (WAVESOL,
 * WS keywords), fitted here with the program's own code: order 3 along the
 * dispersion and order 2 along the slit, so the program opens it in
 * wavelength and can rectify it.
 */
{
  const cubic = (x) => dispersion(x) + 2.2e-8 * (x - 512) ** 3;
  const colCubic = (lam) => { let x = columnOf(lam); for (let k = 0; k < 6; k++) x -= (cubic(x) - lam) / (2.2 + 3e-5 * x + 6.6e-8 * (x - 512) ** 2); return x; };
  const r = rng(19);
  const img = new Float32Array(NX * NY);
  const slit = (y) => Math.min(1, Math.max(0, (y - 4) / 6), Math.max(0, (NY - 5 - y) / 6));
  drawLines(img, ARC_LINES.map(([l, a]) => [l, a * 20]), slit, FLEX.arc3, colCubic);
  for (let i = 0; i < img.length; i++) { const v = img[i]; img[i] = 1000 + v + Math.sqrt(Math.max(v, 0) + 25) * r.gauss(); }
  // Calibrate it as the program does: the middle rows, auto-identified against He + Ne + Hg
  const flux = new Float64Array(NX);
  for (let y = 108; y <= 148; y++) for (let x = 0; x < NX; x++) flux[x] += img[y * NX + x] - 1000;
  const ids = autoIdentify(findLines(flux), LINE_LISTS.henehg.lines, NX, { order: 3 });
  // Reject (pix) 0.1: He I 5875.62, blended with Ne I 5881.90 and 0.38 px off, is left out
  const sol = fitSolution(ids, 3, NX, { rejectPix: 0.1 });
  const sol2 = fitSolution(ids, 2, NX, { rejectPix: 0.1 });
  const frame = { data: img, width: NX, height: NY, dispAxis: 1 };
  const map = fitSolution2D(traceArcLines(frame, sol.lines.filter((l) => l.used), { start: 128 }), 3, 2, NX, NY, { minResidual: 0.1 * Math.abs(meanDispersion(sol)) });
  console.log(`arc-raw-3_calibrated.fits: ${ids.length} lines; order 2 rms ${sol2.rms.toFixed(3)} A, order 3 rms ${sol.rms.toFixed(3)} A; along the slit rms ${map?.rms.toFixed(3)} A`);
  save('arc-raw-3_calibrated.fits', [imageHDU({
    data: img, axes: [NX, NY], bitpix: -32, cards: [
      ['OBJECT', 'He-Ne-Hg arc', ''], ['IMAGETYP', 'comp', 'comparison lamp'], ['EXPTIME', 5, 'seconds'],
      ['BUNIT', 'ADU', ''], ...obsCards('2026-11-07T23:40:00', 1.09), ['DISPAXIS', 1, 'dispersion along rows (x)'],
      ['HISTORY', undefined, ' Synthetic dispersion with a cubic term: lambda(x, y) = 4500 + 2.2 X'],
      ['HISTORY', undefined, ' + 1.5e-5 X^2 + 2.2e-8 (X - 512)^3 Angstrom, X = x - 0.015 (y - 128)'],
      ['HISTORY', undefined, ` - 4e-5 (y - 128)^2 - ${FLEX.arc3.toFixed(3)} (flexure). A fit of order 3 is needed.`],
      ...common,
      ...wsCards(sol, map, { axis: 1, from: 'arc-raw-3_calibrated.fits' }),
    ],
  })]);
}
