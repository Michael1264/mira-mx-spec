/**
 * Make the synthetic samples for FLUX CALIBRATION, TELLURIC CORRECTION, COMBINE SPECTRA and RADIAL VELOCITY
 * in samples/reduced/ (run: npm run samples:reduced). Fixed seeds: running it again gives the same bytes.
 *
 *   standard-observed.fits   a hot standard star (20 000 K, Balmer lines) as recorded: counts through the
 *                            instrument's response, the extinction at airmass 1.25 and the telluric bands, 300 s
 *   standard-table.fits      its flux table (erg cm⁻² s⁻¹ Å⁻¹ in 20 Å steps), as Online › Standards gives one
 *   telluric-standard.fits   a B star at airmass 1.12, observed for its telluric bands
 *   target-1/2/3.fits        a solar-type star moving at +42.7 km/s (topocentric), three 900 s exposures at
 *                            airmass 1.10, 1.16 and 1.24; the second has a cosmic ray at 5500 Å
 *   template.fits            the same kind of star at rest, at high S/N, for the radial velocity
 *
 * The truth is in each file's HISTORY: the response is R(λ) = 2e14 exp(−((λ − 5600)/1500)²/2) counts s⁻¹ per
 * erg cm⁻² s⁻¹ Å⁻¹, and the extinction is the model of a site 1500 m high (spectools.js), so a calibration can be
 * checked against them.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageHDU, binTableHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import { extinctionModel } from '../js/spectools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'samples', 'reduced');
fs.mkdirSync(outDir, { recursive: true });

function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
}
const save = (name, hdus) => { fs.writeFileSync(path.join(outDir, name), new Uint8Array(writeFITSFile(hdus))); console.log(`wrote samples/reduced/${name}`); };
const planck = (lam, T) => { const l = lam * 1e-8; return 1 / (l ** 5 * (Math.exp(1.4388 / (l * T)) - 1)); };
const C = 299792.458;

const lam0 = 4000, dl = 1.0, n = 3801; // 4000–7800 Å
const wave = Float64Array.from({ length: n }, (_, i) => lam0 + i * dl);
const response = (w) => 2e14 * Math.exp(-0.5 * ((w - 5600) / 1500) ** 2);
const HEIGHT = 1500;
const ext = (w, X) => 10 ** (-0.4 * extinctionModel(w, { height: HEIGHT }) * X);

// The atmosphere's lines: O₂ B and A bands and water vapor, as optical depths at airmass 1
function tau(w) {
  let t = 0;
  for (let c = 6868; c < 6955; c += 2.6) t += 0.35 * Math.exp(-0.5 * ((w - c) / 0.8) ** 2);
  for (let c = 7594; c < 7700; c += 3.0) t += 0.55 * Math.exp(-0.5 * ((w - c) / 0.9) ** 2);
  for (let c = 7165; c < 7335; c += 4.1) t += 0.12 * Math.exp(-0.5 * ((w - c) / 1.0) ** 2);
  for (let c = 6475; c < 6595; c += 5.3) t += 0.05 * Math.exp(-0.5 * ((w - c) / 0.8) ** 2);
  for (let c = 5885; c < 5985; c += 6.1) t += 0.04 * Math.exp(-0.5 * ((w - c) / 0.8) ** 2);
  return t;
}
const telluric = (w, X) => Math.exp(-tau(w) * X);

const balmer = [[4101.7, 9, 0.45], [4340.5, 10, 0.5], [4861.3, 12, 0.5], [6562.8, 13, 0.45]];
const hotLines = (w, depth = 1) => 1 - depth * balmer.reduce((s, [c, wd, d]) => s + d / (1 + ((w - c) / wd) ** 2), 0);

// A solar-type star: many metal lines (fixed list), at rest
const g0 = rng(5);
const metal = [];
for (let i = 0; i < 420; i++) { const c = 4010 + i * 8.9 + 3 * g0(); metal.push([c, Math.min(0.7, (0.08 + 0.3 * Math.abs(g0())) * (5000 / c) ** 3)]); } // fewer strong lines in the red, as in the Sun
const solar = (w) => {
  let s = 0;
  for (const [c, d] of metal) { const x = w - c; if (x > -6 && x < 6) s += d * Math.exp(-0.5 * (x / 0.75) ** 2); }
  return planck(w, 5800) / planck(5500, 5800) * Math.max(0.05, 1 - s) * (1 - 0.6 / (1 + ((w - 6562.8) / 1.5) ** 2) - 0.5 / (1 + ((w - 4861.3) / 1.2) ** 2));
};

const site = [['SITELAT', 31.9583, '[deg] site latitude'], ['SITELONG', -111.5967, '[deg] site longitude (east +)'], ['SITEELEV', HEIGHT, '[m] site height'], ['OBSERVAT', 'Synthetic', '']];
const axis = [['CTYPE1', 'WAVE', 'air wavelength'], ['CUNIT1', 'Angstrom', ''], ['CRVAL1', lam0, ''], ['CRPIX1', 1, ''], ['CDELT1', dl, '']];
const common = [['ORIGIN', 'Mira MX Spec', 'synthetic sample'], ['DATE', '2026-12-17', 'file creation date']];

/** Counts recorded: the flux (erg cm⁻² s⁻¹ Å⁻¹) through the atmosphere and the instrument, with photon and read noise. */
function observe(flux, X, t, seed, gain = 1.5, rn = 6) {
  const g = rng(seed);
  const counts = new Float32Array(n), err = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const w = wave[i];
    const c = flux(w) * ext(w, X) * telluric(w, X) * response(w) * t;
    const s = Math.sqrt(Math.max(c, 0) / gain + (rn / gain) ** 2);
    counts[i] = c + s * g(); err[i] = s;
  }
  return { counts, err };
}
function spectrumFile(name, { counts, err }, cards) {
  save(name, [imageHDU({ data: counts, axes: [n], bitpix: -32, cards: [...axis, ['BUNIT', 'ADU', ''], ...cards, ...common] }), imageHDU({ data: err, axes: [n], bitpix: -32, primary: false, extname: 'ERROR', cards: [...axis, ['BUNIT', 'ADU', '']] })]);
}

// The standard star: 20 000 K, V ≈ 9.7 (about 1e-13 erg cm⁻² s⁻¹ Å⁻¹ at 5500 Å)
const stdFlux = (w) => 1e-13 * planck(w, 20000) / planck(5500, 20000);
spectrumFile('standard-observed.fits', observe((w) => stdFlux(w) * hotLines(w), 1.25, 300, 1), [
  ['OBJECT', 'Synthetic standard', ''], ['IMAGETYP', 'standard', ''], ['EXPTIME', 300, '[s]'], ['AIRMASS', 1.25, ''],
  ['DATE-OBS', '2026-12-17T03:12:00', ''], ['RA', '03:15:00', ''], ['DEC', '+21:30:00', ''], ...site,
  ['HISTORY', undefined, 'Truth: counts = F * 10^(-0.4 k X) * T_atm * R * EXPTIME, R = 2e14 exp(-((l-5600)/1500)^2/2)'],
  ['HISTORY', undefined, 'k: the extinction model of spectools.js for a site 1500 m high'],
]);
{
  const tw = Float64Array.from({ length: 191 }, (_, i) => 3900 + 20 * i);
  // A table's flux is averaged over its bins, so its lines are shallow
  const tf = Float64Array.from(tw, (w) => { let s = 0; for (let k = -10; k < 10; k++) s += stdFlux(w + k + 0.5) * hotLines(w + k + 0.5, 0.5); return s / 20; });
  save('standard-table.fits', [imageHDU({ cards: [['OBJECT', 'Synthetic standard', ''], ...common] }), binTableHDU({ extname: 'FLUXTABLE', columns: [
    { name: 'WAVELENGTH', format: 'D', unit: 'Angstrom', data: tw }, { name: 'FLUX', format: 'D', unit: 'erg/cm2/s/Angstrom', data: tf },
  ] })]);
}

// The telluric standard: a B star near the target
spectrumFile('telluric-standard.fits', observe((w) => 2e-14 * planck(w, 15000) / planck(5500, 15000) * hotLines(w, 0.8), 1.12, 120, 2), [
  ['OBJECT', 'Synthetic B star', ''], ['IMAGETYP', 'telluric', ''], ['EXPTIME', 120, '[s]'], ['AIRMASS', 1.12, ''],
  ['DATE-OBS', '2026-12-17T04:02:00', ''], ['RA', '04:40:00', ''], ['DEC', '+20:00:00', ''], ...site,
]);

// The target: a solar-type star at +42.7 km/s, three exposures
const V = 42.7;
const targetFlux = (w) => 1.2e-14 * solar(w / (1 + V / C));
[[1.10, '04:10:00'], [1.16, '04:26:00'], [1.24, '04:42:00']].forEach(([X, time], k) => {
  const o = observe(targetFlux, X, 900, 10 + k);
  if (k === 1) { const i = Math.round((5500 - lam0) / dl); o.counts[i] += 4000; o.counts[i + 1] += 1500; }
  spectrumFile(`target-${k + 1}.fits`, o, [
    ['OBJECT', 'Synthetic G star', ''], ['IMAGETYP', 'object', ''], ['EXPTIME', 900, '[s]'], ['AIRMASS', X, ''],
    ['DATE-OBS', `2026-12-17T${time}`, 'start of the exposure'], ['RA', '04:35:55.2', ''], ['DEC', '+16:30:33', ''], ...site,
    ['HISTORY', undefined, `Truth: moving at +${V} km/s relative to the observer (topocentric)`],
  ]);
});

// The template: the same star at rest, above the atmosphere, at high S/N
{
  const g = rng(99);
  const f = Float32Array.from(wave, (w) => solar(w) * (1 + 0.002 * g()));
  save('template.fits', [imageHDU({ data: f, axes: [n], bitpix: -32, cards: [...axis, ['OBJECT', 'Synthetic G star template', ''], ['BUNIT', '', 'relative flux'], ['SPECSYS', 'BARYCENT', 'at rest'], ...common] })]);
}
