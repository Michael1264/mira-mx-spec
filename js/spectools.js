/**
 * Working on reduced 1-D spectra (December 2026, from the gap analysis): flux calibration with a
 * spectrophotometric standard star and the atmospheric extinction, telluric correction with a telluric
 * standard, combining spectra onto one wavelength grid, and radial velocities by cross-correlation.
 * Mira's own code. No DOM (unit-tested in tests/spectools.test.mjs).
 *
 * A spectrum here is {wave, flux, error?, waveUnit}: wavelengths in any length unit ('Å', 'nm', 'µm'…),
 * converted to Å where a table or a band needs it.
 */

import { fitContinuum } from './measure.js';

export const C_KMS = 299792.458;

// ------------------------------------------------------------------ units and interpolation

/** Ångströms per unit of a wavelength unit, or null for a unit that isn't a length (pixel, Hz…). */
export function angstromsPer(unit) {
  const u = String(unit ?? '').trim().replace(/^angstroms?$/i, 'Å').replace(/^A$/, 'Å').replace(/^um$|^micron(s)?$/i, 'µm').replace(/^μm$/, 'µm');
  return { 'Å': 1, nm: 10, 'µm': 1e4, mm: 1e7, cm: 1e8, m: 1e10 }[u] ?? null;
}

/** The wavelengths of a spectrum in Å (a new array); throws for a spectrum with no wavelengths. */
export function wavesInAngstroms(s, what = 'the spectrum') {
  const k = angstromsPer(s.waveUnit ?? 'Å');
  if (!k) throw new Error(`${what} has no wavelengths in a length unit (it is in ${s.waveUnit || 'pixels'}): calibrate it first`);
  return Float64Array.from(s.wave, (w) => w * k);
}

/** Wavelengths sorted ascending, with the other arrays in the same order (copies). */
function ascending(wave, ...arrays) {
  const n = wave.length;
  if (n < 2 || wave[n - 1] >= wave[0]) return [Float64Array.from(wave), ...arrays.map((a) => (a ? Float64Array.from(a) : a))];
  const rev = (a) => (a ? Float64Array.from({ length: n }, (_, i) => a[n - 1 - i]) : a);
  return [rev(wave), ...arrays.map(rev)];
}

/**
 * Linear interpolation of (wave, values) at each of `at` (wave ascending or descending); NaN outside the
 * data or between a blank and its neighbor.
 */
export function interpolate(wave, values, at) {
  const [w, v] = ascending(wave, values);
  const n = w.length;
  const out = new Float64Array(at.length);
  for (let i = 0; i < at.length; i++) {
    const x = at[i];
    if (!(x >= w[0] && x <= w[n - 1])) { out[i] = NaN; continue; }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (w[mid] <= x) lo = mid; else hi = mid; }
    const t = w[hi] === w[lo] ? 0 : (x - w[lo]) / (w[hi] - w[lo]);
    out[i] = v[lo] + (v[hi] - v[lo]) * t;
  }
  return out;
}

/**
 * Cubic (Catmull–Rom) interpolation, for shifting narrow lines by a fraction of a step without making them
 * shallower, as linear interpolation does; linear at the ends, NaN outside.
 */
export function interpolateCubic(wave, values, at) {
  const [w, v] = ascending(wave, values);
  const n = w.length;
  const out = new Float64Array(at.length);
  for (let i = 0; i < at.length; i++) {
    const x = at[i];
    if (!(x >= w[0] && x <= w[n - 1])) { out[i] = NaN; continue; }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (w[mid] <= x) lo = mid; else hi = mid; }
    const t = w[hi] === w[lo] ? 0 : (x - w[lo]) / (w[hi] - w[lo]);
    if (lo === 0 || hi === n - 1) { out[i] = v[lo] + (v[hi] - v[lo]) * t; continue; }
    const p0 = v[lo - 1], p1 = v[lo], p2 = v[hi], p3 = v[hi + 1];
    out[i] = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  }
  return out;
}

const finiteMedian = (a) => {
  const v = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

// ------------------------------------------------------------------ atmospheric extinction

/**
 * Extinction in magnitudes per airmass at a wavelength (Å), from a model of the atmosphere:
 *   Rayleigh scattering by the air (Hansen & Travis 1974), scaled to the site's pressure by its height
 *     (scale height 7.99 km): k_R = 1.0857 · 0.008569 λ⁻⁴ (1 + 0.0113 λ⁻² + 0.00013 λ⁻⁴) · e^(−h/7996), λ in µm;
 *   aerosols (dust, haze), a power law k_A = aerosol · (λ / 5500 Å)^(−alpha), by default 0.05 mag at sea level,
 *     less higher up (scale height 1.5 km);
 *   ozone's Chappuis band, a broad band near 6000 Å, 0.045 mag at its peak for 300 Dobson units.
 * The model gives the right shape and about the right size (0.15–0.25 mag at 5500 Å at sea level, 0.1 on a
 * high mountain); a table measured at the site (`table`) is better when there is one.
 * @param {number} lamA  wavelength in Å
 * @param {{height?: number, aerosol?: number, alpha?: number, ozone?: number}} [o]
 */
export function extinctionModel(lamA, { height = 0, aerosol = null, alpha = 1.3, ozone = 300 } = {}) {
  const um = lamA / 1e4;
  const rayleigh = 1.0857 * 0.008569 * um ** -4 * (1 + 0.0113 * um ** -2 + 0.00013 * um ** -4) * Math.exp(-Math.max(0, height) / 7996);
  // Unless given, the aerosols at 5500 Å: 0.05 mag at sea level, thinning above the haze (scale height 1.5 km)
  const k0 = Number.isFinite(aerosol) && aerosol !== null ? Math.max(0, aerosol) : 0.05 * Math.exp(-Math.max(0, height) / 1500);
  const aer = k0 * (lamA / 5500) ** -alpha;
  const oz = 0.045 * (Math.max(0, ozone) / 300) * Math.exp(-0.5 * ((lamA - 6020) / 700) ** 2);
  return rayleigh + aer + oz;
}

/**
 * Extinction (mag per airmass) at each wavelength (Å): from a table {wave (Å), k} when given (held at its end
 * values beyond it), else from extinctionModel.
 */
export function extinctionCurve(waveA, opts = {}) {
  if (opts.table?.wave?.length >= 2) {
    const [w, k] = ascending(opts.table.wave, opts.table.k);
    const at = Float64Array.from(waveA, (x) => Math.min(w[w.length - 1], Math.max(w[0], x)));
    return interpolate(w, k, at);
  }
  return Float64Array.from(waveA, (x) => extinctionModel(x, opts));
}

/**
 * An extinction table from text: two columns, wavelength and mag per airmass, separated by spaces, tabs,
 * commas or semicolons (IRAF's onedstds extinction files, a CSV). Lines that don't start with two numbers
 * (headings, # comments) are skipped. Wavelengths below 100 are taken as µm, below 2000 as nm.
 */
export function parseExtinctionTable(text) {
  const wave = [], k = [];
  for (const line of String(text).split(/\r?\n/)) {
    const p = line.trim().split(/[\s,;]+/);
    const w = Number(p[0]), v = Number(p[1]);
    if (p.length >= 2 && Number.isFinite(w) && Number.isFinite(v) && w > 0) { wave.push(w); k.push(v); }
  }
  if (wave.length < 2) throw new Error('an extinction table needs at least two lines of wavelength and mag per airmass');
  const top = Math.max(...wave);
  const f = top < 100 ? 1e4 : top < 2000 ? 10 : 1;
  return { wave: Float64Array.from(wave, (w) => w * f), k: Float64Array.from(k) };
}

// ------------------------------------------------------------------ flux calibration

/** Hydrogen lines of hot standard stars (Å, in air), left out of the response fit with these half-widths. */
export const STELLAR_LINES = [
  [3797.9, 12], [3835.4, 15], [3889.1, 18], [3970.1, 22], [4101.7, 28], [4340.5, 32], [4861.3, 35], [6562.8, 35],
  [8502.5, 10], [8545.4, 10], [8598.4, 10], [8665.0, 10], [8750.5, 10], [8862.8, 12], [9014.9, 12], [9229.0, 14], [9545.97, 16],
  [4471.5, 8], [5875.6, 8], // He I, for hot (O, B) stars
];

/** The strong telluric bands (Å): where the atmosphere's oxygen and water vapor absorb. */
export const TELLURIC_BANDS = [
  { from: 5880, to: 5990, name: 'H₂O' },
  { from: 6270, to: 6330, name: 'O₂ γ' },
  { from: 6470, to: 6600, name: 'H₂O (around Hα)' },
  { from: 6865, to: 6960, name: 'O₂ B' },
  { from: 7160, to: 7340, name: 'H₂O' },
  { from: 7590, to: 7710, name: 'O₂ A' },
  { from: 8120, to: 8350, name: 'H₂O' },
  { from: 8920, to: 9850, name: 'H₂O' },
];

const inBand = (w, bands) => bands.some((b) => w >= b.from && w <= b.to);
const nearLine = (w, lines) => lines.some(([c, h]) => Math.abs(w - c) <= h);

/**
 * The airmass, exposure time and height of the site a spectrum's header gives, for flux calibration.
 * @param {{get: (k: string) => any}|null} header
 */
export function observingFacts(header) {
  const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  const get = (k) => num(header?.get?.(k));
  let airmass = null, airmassFrom = '';
  for (const k of ['AIRMASS', 'SECZ', 'AIRM']) if (get(k) >= 1) { airmass = get(k); airmassFrom = k; break; }
  if (airmass === null) for (const k of ['ZD', 'ZDIST', 'ZENDIST']) if (get(k) >= 0 && get(k) < 89) { airmass = 1 / Math.cos((get(k) * Math.PI) / 180); airmassFrom = k; break; }
  if (airmass === null) for (const k of ['ALT', 'ALT_OBJ', 'OBJCTALT', 'ALTITUDE']) if (get(k) > 1 && get(k) <= 90) { airmass = 1 / Math.sin((get(k) * Math.PI) / 180); airmassFrom = k; break; }
  let exptime = null, exptimeFrom = '';
  for (const k of ['EXPTIME', 'EXPOSURE', 'XPOSURE', 'ITIME', 'TELAPSE']) if (get(k) > 0) { exptime = get(k); exptimeFrom = k; break; }
  let height = null;
  for (const k of ['OBSGEO-H', 'ALT-OBS', 'SITEELEV', 'OBSALT', 'SITEALT']) if (Number.isFinite(get(k)) && get(k) > -500 && get(k) < 6000) { height = get(k); break; }
  return { airmass, airmassFrom, exptime, exptimeFrom, height };
}

/**
 * The instrument's response from a spectrophotometric standard star: the counts per second it recorded at each
 * wavelength, corrected for the extinction at its airmass, over the flux the star's table gives,
 *   R(λ) = [C(λ) / t] · 10^(0.4 k(λ) X) / F_std(λ),
 * fitted by a smooth curve (a cubic spline of `pieces` equal pieces, or a polynomial, to log R with 3σ
 * clipping), leaving out the star's hydrogen lines and the telluric bands. As IRAF's standard and sensfunc do.
 * @param {{wave: ArrayLike<number>, flux: ArrayLike<number>, waveUnit?: string}} observed  the standard as observed (counts)
 * @param {{wave: ArrayLike<number>, flux: ArrayLike<number>, waveUnit?: string}} table     its flux table (erg cm⁻² s⁻¹ Å⁻¹)
 * @param {object} o
 * @param {number} [o.exptime=1]   seconds
 * @param {number} [o.airmass=1]
 * @param {boolean} [o.extinction=true]
 * @param {object} [o.ext]          options of extinctionCurve
 * @param {'spline'|'poly'} [o.method='spline']
 * @param {number} [o.order=12]     spline pieces or polynomial order
 * @param {boolean} [o.maskLines=true]
 * @param {boolean} [o.maskTelluric=true]
 * @returns {{waveA: Float64Array, ratio: Float64Array, used: boolean[], response: Float64Array, rms: number, points: number}}
 */
export function fluxResponse(observed, table, { exptime = 1, airmass = 1, extinction = true, ext = {}, method = 'spline', order = 12, maskLines = true, maskTelluric = true } = {}) {
  const waveA = wavesInAngstroms(observed, 'the standard star');
  const tableA = wavesInAngstroms(table, 'the flux table');
  const fStd = interpolate(tableA, table.flux, waveA);
  const k = extinction ? extinctionCurve(waveA, ext) : null;
  const t = exptime > 0 ? exptime : 1;
  const X = airmass >= 1 ? airmass : 1;
  const n = waveA.length;
  const ratio = new Float64Array(n);
  const logR = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const c = observed.flux[i] / t * (k ? 10 ** (0.4 * k[i] * X) : 1);
    const r = c / fStd[i];
    ratio[i] = r > 0 && Number.isFinite(r) ? r : NaN;
    const masked = (maskLines && nearLine(waveA[i], STELLAR_LINES)) || (maskTelluric && inBand(waveA[i], TELLURIC_BANDS));
    logR[i] = masked || !(ratio[i] > 0) ? NaN : Math.log10(ratio[i]);
  }
  const points = logR.reduce((s, v) => s + (Number.isFinite(v) ? 1 : 0), 0);
  if (points < 10) throw new Error('the standard star and its table overlap in fewer than 10 usable points: check that the table covers the spectrum and the spectrum has wavelengths');
  const fit = fitContinuum(waveA, logR, { method: method === 'poly' ? 'poly' : 'spline', order: Math.max(1, Math.min(method === 'poly' ? 15 : 60, Math.round(order))), low: 3, high: 3 });
  // Where the table doesn't reach, the response isn't known
  const lo = Math.min(tableA[0], tableA[tableA.length - 1]), hi = Math.max(tableA[0], tableA[tableA.length - 1]);
  const response = Float64Array.from(fit.continuum, (v, i) => (waveA[i] >= lo && waveA[i] <= hi ? 10 ** v : NaN));
  return { waveA, ratio, used: fit.used.map((u, i) => u && Number.isFinite(logR[i])), response, rms: fit.rms * Math.LN10, points };
}

/**
 * Flux-calibrate a spectrum with a response: F(λ) = [C(λ) / t] · 10^(0.4 k(λ) X) / R(λ), its errors the same.
 * The response is interpolated to the spectrum's wavelengths; outside it the flux is blank.
 * @param {{wave, flux, error?, waveUnit?}} s
 * @param {{wave, flux, waveUnit?}} response   R(λ) as a spectrum (as fluxResponse's, saved)
 * @returns {{flux: Float64Array, error: Float64Array|null, blank: number}}
 */
export function applyResponse(s, response, { exptime = 1, airmass = 1, extinction = true, ext = {} } = {}) {
  const waveA = wavesInAngstroms(s);
  const R = interpolate(wavesInAngstroms(response, 'the response'), response.flux, waveA);
  const k = extinction ? extinctionCurve(waveA, ext) : null;
  const t = exptime > 0 ? exptime : 1;
  const X = airmass >= 1 ? airmass : 1;
  const flux = new Float64Array(s.flux.length);
  const error = s.error ? new Float64Array(s.flux.length) : null;
  let blank = 0;
  for (let i = 0; i < flux.length; i++) {
    const f = (k ? 10 ** (0.4 * k[i] * X) : 1) / t / R[i];
    if (!(R[i] > 0) || !Number.isFinite(f)) { flux[i] = NaN; if (error) error[i] = NaN; blank++; continue; }
    flux[i] = s.flux[i] * f;
    if (error) error[i] = Math.abs(s.error[i] * f);
  }
  return { flux, error, blank };
}

// ------------------------------------------------------------------ telluric correction

/**
 * The atmosphere's transmission from a telluric standard (a hot star with few lines of its own, observed close
 * in time and airmass): its spectrum over its continuum inside the telluric bands, and 1 outside them.
 * The continuum is fitted with the bands (and, with maskLines, the star's hydrogen lines) left out; with
 * maskLines the transmission is also 1 across those lines, so they aren't taken for the atmosphere's.
 * A spectrum that is already a transmission (normalized, or a model of the atmosphere) is used as it is.
 * The variance of ln T at each point comes with it (lnVar), so the depth can be found without the standard's
 * noise making it look shallower.
 * @returns {{waveA: Float64Array, trans: Float64Array, measured: Float64Array, lnVar: Float64Array}}
 */
export function telluricTransmission(tel, { normalized = false, maskLines = true, pieces = 10 } = {}) {
  const waveA = wavesInAngstroms(tel, 'the telluric standard');
  const n = waveA.length;
  let cont;
  if (normalized) cont = new Float64Array(n).fill(1);
  else {
    const f = Float64Array.from(tel.flux, (v, i) => (inBand(waveA[i], TELLURIC_BANDS) || nearLine(waveA[i], STELLAR_LINES) ? NaN : v));
    if (f.filter(Number.isFinite).length < 10) throw new Error('the telluric standard has too few points outside the telluric bands to fit its continuum');
    cont = fitContinuum(waveA, f, { method: 'spline', order: pieces, low: 2.5, high: 3 }).continuum;
  }
  const trans = new Float64Array(n);
  const measured = new Float64Array(n); // 1 where the transmission comes from the standard (and has its noise)
  for (let i = 0; i < n; i++) {
    const w = waveA[i];
    if (!inBand(w, TELLURIC_BANDS) || (maskLines && !normalized && nearLine(w, STELLAR_LINES))) { trans[i] = 1; continue; }
    measured[i] = 1;
    const t = tel.flux[i] / cont[i];
    trans[i] = Number.isFinite(t) ? Math.min(1.2, Math.max(0.02, t)) : 1;
  }
  // The variance of ln T at each point, so the noise of the standard doesn't make the bands look shallower:
  // from its errors when it has them, else from the scatter between neighbors outside the bands (in pieces of
  // 150 points, as the counts change along the spectrum), larger in the lines as the counts are fewer
  const lnVar = new Float64Array(n);
  if (!normalized) {
    let rel = null;
    if (tel.error && tel.error.length === n) rel = Float64Array.from(tel.error, (e, i) => e / Math.abs(tel.flux[i]));
    else {
      const centers = [], sig = [];
      for (let s = 2; s < n - 2; s += 150) {
        const d = [];
        for (let i = s; i < Math.min(n - 2, s + 150); i++) {
          if (inBand(waveA[i], TELLURIC_BANDS) || nearLine(waveA[i], STELLAR_LINES)) continue;
          const v = (2 * tel.flux[i] - tel.flux[i - 2] - tel.flux[i + 2]) / cont[i];
          if (Number.isFinite(v)) d.push(Math.abs(v));
        }
        if (d.length >= 20) { centers.push(waveA[Math.min(n - 1, s + 75)]); sig.push((1.482602 / Math.sqrt(6)) * finiteMedian(d)); }
      }
      if (centers.length) {
        const at = Float64Array.from(waveA, (w) => Math.min(centers[centers.length - 1], Math.max(centers[0], w)));
        const s = centers.length > 1 ? interpolate(centers, sig, at) : new Float64Array(n).fill(sig[0]);
        rel = Float64Array.from(s, (v, i) => v / Math.sqrt(Math.max(0.02, trans[i]))); // relative noise grows as 1/√counts
      }
    }
    if (rel) for (let i = 0; i < n; i++) lnVar[i] = measured[i] && Number.isFinite(rel[i]) ? rel[i] ** 2 : 0;
  }
  return { waveA, trans, measured, lnVar };
}

/** The transmission at λ − shift (Å) for each wavelength, raised to a power; 1 where it isn't known. */
function shiftedTrans(T, waveA, shift, power) {
  const at = Float64Array.from(waveA, (w) => w - shift);
  const t = interpolateCubic(T.waveA, T.trans, at);
  return Float64Array.from(t, (v) => (Number.isFinite(v) ? Math.max(0.02, v) ** power : 1));
}

/** x less its running mean over ±half points (a high-pass filter that keeps narrow lines and drops the continuum). */
function highPass(x, half) {
  const n = x.length, out = new Float64Array(n);
  const cs = new Float64Array(n + 1), cn = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { const ok = Number.isFinite(x[i]); cs[i + 1] = cs[i] + (ok ? x[i] : 0); cn[i + 1] = cn[i] + (ok ? 1 : 0); }
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half), hi = Math.min(n, i + half + 1);
    const m = cn[hi] - cn[lo];
    out[i] = Number.isFinite(x[i]) && m ? x[i] - (cs[hi] - cs[lo]) / m : NaN;
  }
  return out;
}

/**
 * How well the transmission at a shift matches the spectrum's telluric lines: in the bands, the narrow part of
 * ln F against the narrow part of ln T. Their correlation says how well the lines line up; the slope of ln F on
 * ln T is the power (depth) that matches them, a least-squares fit that the noise does not pull toward 0.
 */
function telluricMatch(waveA, lnF, T, shift, half) {
  const lnT = highPass(Float64Array.from(shiftedTrans(T, waveA, shift, 1), Math.log), half);
  const back = Float64Array.from(waveA, (w) => w - shift);
  const vars = T.lnVar ? interpolate(T.waveA, T.lnVar, back) : null;
  const pts = [];
  for (let i = 0; i < waveA.length; i++) {
    if (!inBand(waveA[i], TELLURIC_BANDS)) continue;
    const x = lnT[i], y = lnF[i];
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y, vars && Number.isFinite(vars[i]) ? vars[i] : 0]);
  }
  let sxy = 0, sxx = 0, syy = 0, noise = 0;
  for (const [x, y, v] of pts) { sxy += x * y; sxx += x * x; syy += y * y; noise += v; }
  // The standard's own noise adds to Σx² without adding to Σxy: take it off, so the slope isn't too shallow
  const signal = Math.max(0.1 * sxx, sxx - noise);
  const power = signal > 0 ? sxy / signal : NaN;
  return { corr: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : -Infinity, power };
}

/**
 * Divide a spectrum by the atmosphere's transmission T(λ − shift)^power. The shift (Å) lines the telluric lines
 * up (flexure, a different wavelength solution); the power scales their depth to the spectrum's airmass
 * (Beer–Lambert: depth ∝ airmass; X_science / X_standard is the usual choice). With auto, the shift is the one
 * at which the narrow lines of the spectrum and the transmission (each less its running mean) correlate best
 * inside the telluric bands; with fitDepth the power is found too, as the least-squares slope of ln F on ln T
 * there (with the standard's noise taken off, so it isn't too shallow). The star's own lines in the bands add
 * scatter to that slope, so the airmasses' ratio is often the better depth.
 * @param {{wave, flux, error?, waveUnit?}} s
 * @param {{waveA: Float64Array, trans: Float64Array}} T  from telluricTransmission
 * @param {{shift?: number, power?: number, auto?: boolean, fitDepth?: boolean, maxShift?: number}} [o]
 * @returns {{flux: Float64Array, error: Float64Array|null, shift: number, power: number, trans: Float64Array}}
 */
export function telluricCorrect(s, T, { shift = 0, power = 1, auto = true, fitDepth = auto, maxShift = null } = {}) {
  const waveA = wavesInAngstroms(s);
  const inAny = waveA.some((w) => inBand(w, TELLURIC_BANDS));
  if (!inAny) throw new Error('the spectrum covers none of the telluric bands (5880–9850 Å)');
  let sh = Number.isFinite(shift) ? shift : 0, pw = power > 0 ? power : 1;
  if (auto) {
    const step = Math.abs(waveA[waveA.length - 1] - waveA[0]) / (waveA.length - 1) || 1;
    const lim = maxShift ?? 3 * step;
    const half = Math.max(3, Math.round(8 / step)); // the narrow part: within about ±8 Å
    const lnF = highPass(Float64Array.from(s.flux, (v) => (v > 0 ? Math.log(v) : NaN)), half);
    // The shift that lines the lines up best, in tenths of a step, then in fortieths about it
    let best = -Infinity;
    for (let a = -lim; a <= lim + 1e-9; a += step / 10) { const m = telluricMatch(waveA, lnF, T, a, half); if (m.corr > best) { best = m.corr; sh = a; } }
    const s0 = sh;
    for (let a = s0 - step / 10; a <= s0 + step / 10 + 1e-9; a += step / 40) { const m = telluricMatch(waveA, lnF, T, a, half); if (m.corr > best) { best = m.corr; sh = a; } }
    if (fitDepth) {
      const m = telluricMatch(waveA, lnF, T, sh, half);
      if (!(m.power > 0)) throw new Error('the telluric lines of the standard aren’t found in the spectrum: check that both have the same wavelength scale');
      pw = Math.min(5, m.power);
    }
  }
  const trans = shiftedTrans(T, waveA, sh, pw);
  const flux = Float64Array.from(s.flux, (v, i) => v / trans[i]);
  const error = s.error ? Float64Array.from(s.error, (v, i) => v / trans[i]) : null;
  return { flux, error, shift: sh, power: pw, trans };
}

// ------------------------------------------------------------------ combining spectra

export const COMBINE_METHODS = Object.freeze({ mean: 'Mean', median: 'Median', weighted: 'Weighted mean (1/σ²)', clipped: 'Sigma-clipped mean' });
export const COMBINE_SCALES = Object.freeze({ none: 'None', median: 'Match the medians', exptime: 'Divide by the exposure time' });
export const COMBINE_GRIDS = Object.freeze({ first: 'The first spectrum’s', overlap: 'Where all overlap', union: 'All of them' });

/**
 * Combine spectra (of the same object, such as several exposures) into one: each is interpolated onto one
 * wavelength grid, scaled when asked, and the values at each wavelength combined. The errors of the result
 * come from the errors of the spectra when they all have them, else from the scatter between them.
 * @param {{wave, flux, error?, waveUnit?, exptime?: number}[]} list   two or more
 * @param {object} [o]
 * @param {'first'|'overlap'|'union'} [o.grid='first']
 * @param {'mean'|'median'|'weighted'|'clipped'} [o.method='mean']
 * @param {'none'|'median'|'exptime'} [o.scale='none']
 * @param {number} [o.sigma=3]  rejection for the sigma-clipped mean
 * @returns {{wave: Float64Array, waveUnit: string, flux: Float64Array, error: Float64Array|null, count: Int32Array, scales: number[], rejected: number}}
 */
export function combineSpectra(list, { grid = 'first', method = 'mean', scale = 'none', sigma = 3 } = {}) {
  if (!list || list.length < 2) throw new Error('choose at least two spectra to combine');
  const unit = list[0].waveUnit ?? 'Å';
  const k0 = angstromsPer(unit);
  // Every spectrum's wavelengths in the first's unit
  const waves = list.map((s, i) => {
    if (!k0) { if (s.wave.length !== list[0].wave.length) throw new Error('spectra in pixels can only be combined when they are the same length'); return Float64Array.from(s.wave); }
    const k = angstromsPer(s.waveUnit ?? 'Å');
    if (!k) throw new Error(`spectrum ${i + 1} has no wavelengths`);
    return Float64Array.from(s.wave, (w) => (w * k) / k0);
  });
  const lo = waves.map((w) => Math.min(w[0], w[w.length - 1])), hi = waves.map((w) => Math.max(w[0], w[w.length - 1]));
  let gw;
  if (grid === 'first' || !k0) gw = Float64Array.from(waves[0]);
  else {
    const a = grid === 'overlap' ? Math.max(...lo) : Math.min(...lo), b = grid === 'overlap' ? Math.min(...hi) : Math.max(...hi);
    if (!(b > a)) throw new Error('the spectra don’t overlap in wavelength');
    const step = Math.min(...waves.map((w, i) => (hi[i] - lo[i]) / (w.length - 1)));
    const n = Math.min(2_000_000, Math.floor((b - a) / step) + 1);
    gw = Float64Array.from({ length: n }, (_, i) => a + i * step);
  }
  const n = gw.length, m = list.length;
  const F = list.map((s, j) => interpolate(waves[j], s.flux, gw));
  const allErr = list.every((s) => s.error);
  const E = allErr ? list.map((s, j) => interpolate(waves[j], s.error, gw)) : null;
  // Scales: by exposure, or to the first's median where they all overlap
  const scales = list.map(() => 1);
  if (scale === 'exptime') list.forEach((s, j) => { if (!(s.exptime > 0)) throw new Error(`spectrum ${j + 1} has no exposure time (EXPTIME)`); scales[j] = 1 / s.exptime; });
  else if (scale === 'median') {
    const common = Array.from({ length: n }, (_, i) => F.every((f) => Number.isFinite(f[i])));
    const med = F.map((f) => finiteMedian(f.filter((_, i) => common[i])));
    if (!Number.isFinite(med[0])) throw new Error('the spectra don’t overlap, so their medians can’t be matched');
    med.forEach((v, j) => { scales[j] = Math.abs(v) > 0 ? med[0] / v : 1; });
  }
  for (let j = 0; j < m; j++) if (scales[j] !== 1) { for (let i = 0; i < n; i++) { F[j][i] *= scales[j]; if (E) E[j][i] *= Math.abs(scales[j]); } }

  const flux = new Float64Array(n), error = new Float64Array(n), count = new Int32Array(n);
  let rejected = 0;
  const vals = [], errs = [];
  for (let i = 0; i < n; i++) {
    vals.length = 0; errs.length = 0;
    for (let j = 0; j < m; j++) {
      const v = F[j][i];
      if (!Number.isFinite(v)) continue;
      if (E && !(E[j][i] > 0)) continue;
      vals.push(v); if (E) errs.push(E[j][i]);
    }
    let use = vals.map((_, q) => q);
    if (method === 'clipped' && vals.length >= 3) {
      for (let it = 0; it < 3; it++) {
        const md = finiteMedian(use.map((q) => vals[q]));
        const mad = 1.4826 * finiteMedian(use.map((q) => Math.abs(vals[q] - md)));
        const keep = use.filter((q) => {
          let s = mad;
          // With errors: each value's own error and the median's (so a few values' uncertain median doesn't reject good ones)
          if (E) s = Math.sqrt(errs[q] ** 2 + (1.2533 ** 2) * use.reduce((a, o) => a + errs[o] ** 2, 0) / use.length ** 2);
          return !(s > 0) || Math.abs(vals[q] - md) <= sigma * s;
        });
        if (keep.length === use.length || keep.length < 2) break;
        rejected += use.length - keep.length;
        use = keep;
      }
    }
    const c = use.length;
    count[i] = c;
    if (!c) { flux[i] = NaN; error[i] = NaN; continue; }
    const v = use.map((q) => vals[q]);
    if (method === 'median') flux[i] = finiteMedian(v);
    else if (method === 'weighted' && E) {
      let sw = 0, swv = 0;
      for (const q of use) { const w = 1 / errs[q] ** 2; sw += w; swv += w * vals[q]; }
      flux[i] = swv / sw;
      error[i] = 1 / Math.sqrt(sw);
      continue;
    } else flux[i] = v.reduce((s, x) => s + x, 0) / c;
    // Errors: propagated when every spectrum has them, else the scatter of the values (standard error of the mean)
    let e;
    if (E) e = Math.sqrt(use.reduce((s, q) => s + errs[q] ** 2, 0)) / c;
    else if (c >= 2) { const mu = v.reduce((s, x) => s + x, 0) / c; e = Math.sqrt(v.reduce((s, x) => s + (x - mu) ** 2, 0) / (c - 1) / c); } else e = NaN;
    error[i] = method === 'median' ? 1.2533 * e : e;
  }
  const anyErr = error.some(Number.isFinite);
  return { wave: gw, waveUnit: unit, flux, error: anyErr ? error : null, count, scales, rejected };
}

// ------------------------------------------------------------------ radial velocities

/**
 * The radial velocity of a spectrum relative to a template, by cross-correlation (Tonry & Davis 1979): both
 * are put on one grid even in log λ (so a velocity is a shift), divided by their continua and less 1, and
 * correlated, on a grid a quarter of the spectrum's pixel apart (cubic interpolation, so the lines keep their shape whatever the shift); the peak is found by a Gaussian fitted to its top (the points above 70% of it). The
 * error comes from the peak's height and curvature (Zucker 2003); the Tonry–Davis r (the peak's height over
 * √2 × the rms of the correlation's antisymmetric part) says how clear the peak is (above 3–5: a good match).
 * @param {{wave, flux, waveUnit?}} spec
 * @param {{wave, flux, waveUnit?}} tmpl
 * @param {object} [o]
 * @param {number} [o.vmin=-1000]  km/s
 * @param {number} [o.vmax=1000]
 * @param {number} [o.from]        Å: the part of the spectrum used (default: all of the overlap)
 * @param {number} [o.to]
 * @param {number} [o.pieces=6]    continuum spline pieces
 * @param {boolean} [o.maskTelluric=true]
 * @returns {{v: number, error: number, r: number, height: number, fwhm: number, step: number, ccf: {v: Float64Array, c: Float64Array}, points: number}}
 */
export function crossCorrelate(spec, tmpl, { vmin = -1000, vmax = 1000, from = null, to = null, pieces = 6, maskTelluric = true } = {}) {
  const sw = wavesInAngstroms(spec), tw = wavesInAngstroms(tmpl, 'the template');
  const [sa, sf] = ascending(sw, spec.flux), [ta, tf] = ascending(tw, tmpl.flux);
  let lo = Math.max(sa[0], ta[0]), hi = Math.min(sa[sa.length - 1], ta[ta.length - 1]);
  if (Number.isFinite(from) && from !== null) lo = Math.max(lo, Math.min(from, to ?? from));
  if (Number.isFinite(to) && to !== null) hi = Math.min(hi, Math.max(to, from ?? to));
  if (!(hi > lo)) throw new Error('the spectrum and the template don’t overlap in wavelength (in the range chosen)');
  // The grid's step: a quarter of the spectrum's typical step in log λ, so the correlation's peak is drawn by many
  // points and found without a bias that depends on where it falls between two of them
  const medStep = Math.log(sa[sa.length - 1] / sa[0]) / (sa.length - 1);
  const dl = medStep / 4;
  const n = Math.floor(Math.log(hi / lo) / dl) + 1;
  // The spectrum's own points in the overlap: what the error counts (the grid's are not independent)
  let nPix = 0;
  for (const w of sa) if (w >= lo && w <= hi) nPix++;
  if (nPix < 32) throw new Error('too few points in the overlap to cross-correlate');
  const grid = { start: Math.log(lo), step: dl, n };
  // Gaps: runs of 3 or more zeros, or of points that are not numbers (as between the CCDs of an echelle), are left out,
  // with two pixels to spare on each side (the cubic reaches one beyond)
  const gaps = (wa, fl) => {
    const out = [];
    for (let i = 0; i < fl.length;) {
      if (fl[i] === 0 || !Number.isFinite(fl[i])) {
        let j = i;
        while (j + 1 < fl.length && (fl[j + 1] === 0 || !Number.isFinite(fl[j + 1]))) j++;
        if (j - i >= 2 || !Number.isFinite(fl[i])) out.push({ from: wa[Math.max(0, i - 2)], to: wa[Math.min(fl.length - 1, j + 2)] });
        i = j + 1;
      } else i++;
    }
    return out;
  };
  // At low resolution (pixels of 2 Å or more) the telluric lines spread past the bands: they're widened by 3 pixels a side.
  // (Not at higher resolution, where moving the bands' edges only moves where lines are cut.)
  const pixA = (sa[sa.length - 1] - sa[0]) / (sa.length - 1);
  const pad = pixA >= 2 ? 3 * pixA : 0;
  const tellBands = TELLURIC_BANDS.map((b) => ({ from: b.from - pad, to: b.to + pad }));
  const prep = (wa, fl) => {
    const holes = gaps(wa, fl);
    const w = Float64Array.from({ length: n }, (_, i) => Math.exp(grid.start + i * dl));
    const r = interpolateCubic(wa, fl, w); // cubic: linear interpolation would smooth the lines by an amount that changes with the shift
    const f = Float64Array.from(r, (v, i) => ((maskTelluric && inBand(w[i], tellBands)) || (holes.length && inBand(w[i], holes)) ? NaN : v));
    const c = fitContinuum(w, f, { method: 'spline', order: pieces, low: 2, high: 3 }).continuum;
    const out = Float64Array.from(f, (v, i) => (Number.isFinite(v) && c[i] ? v / c[i] - 1 : 0));
    // No taper at the ends: the sums are direct, not by FFT, so nothing wraps around; and a taper weights a line
    // near an end more on one side than the other, which pulls the velocity (by about 60 km/s at 10 Å a pixel)
    const mean = out.reduce((s, v) => s + v, 0) / n;
    for (let i = 0; i < n; i++) out[i] -= mean;
    return out;
  };
  const a = prep(sa, sf), b = prep(ta, tf);
  const sd = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / n);
  const na = sd(a), nb = sd(b);
  if (!(na > 0) || !(nb > 0)) throw new Error('the spectrum or the template has no lines to correlate (flat after its continuum is removed)');
  const dv = C_KMS * dl;
  const k0 = Math.floor(vmin / dv), k1 = Math.ceil(vmax / dv);
  if (k1 - k0 < 4) throw new Error('the velocity range is narrower than a few steps of the spectrum');
  const lags = k1 - k0 + 1;
  const cc = new Float64Array(lags);
  for (let q = 0; q < lags; q++) {
    const k = k0 + q; // spectrum shifted to longer wavelengths by k steps: a(i) ≈ b(i − k)
    let s = 0;
    for (let i = Math.max(0, k); i < Math.min(n, n + k); i++) s += a[i] * b[i - k];
    cc[q] = s / (n * na * nb);
  }
  let p = 0;
  for (let q = 1; q < lags; q++) if (cc[q] > cc[p]) p = q;
  // A parabola through the peak and its neighbors
  // A Gaussian (a parabola in log) fitted to the top of the peak, the points above 70% of it (3 to 15)
  let off = 0;
  if (p > 0 && p < lags - 1) {
    let a = p, b = p;
    while (a > 0 && p - a < 7 && cc[a - 1] > 0.7 * cc[p]) a--;
    while (b < lags - 1 && b - p < 7 && cc[b + 1] > 0.7 * cc[p]) b++;
    if (p - a < 1) a = p - 1;
    if (b - p < 1) b = p + 1;
    const pos = cc.slice(a, b + 1).every((v) => v > 0);
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
    for (let k = a; k <= b; k++) {
      const x = k - p, y = pos ? Math.log(cc[k]) : cc[k];
      s0++; s1 += x; s2 += x * x; s3 += x ** 3; s4 += x ** 4; t0 += y; t1 += x * y; t2 += x * x * y;
    }
    // Least squares y = c0 + c1 x + c2 x²
    const M = [[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]], v = [t0, t1, t2];
    const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(M);
    if (D) {
      const col = (j) => M.map((row, i) => row.map((x, k) => (k === j ? v[i] : x)));
      const c1 = det(col(1)) / D, c2 = det(col(2)) / D;
      if (c2 < 0) off = Math.max(a - p, Math.min(b - p, -c1 / (2 * c2)));
    }
  }
  const kPeak = k0 + p + off;
  const v = C_KMS * (Math.exp(kPeak * dl) - 1);
  const height = cc[p];
  // FWHM of the peak (above the correlation's median level)
  const base = finiteMedian(cc);
  const half = base + (height - base) / 2;
  let l = p, r = p;
  while (l > 0 && cc[l] > half) l--;
  while (r < lags - 1 && cc[r] > half) r++;
  const xl = cc[l + 1] === cc[l] ? l : l + (half - cc[l]) / (cc[l + 1] - cc[l]);
  const xr = cc[r - 1] === cc[r] ? r : r - 1 + (cc[r - 1] - half) / (cc[r - 1] - cc[r]);
  const fwhm = Math.max(1, xr - xl) * dv;
  // Tonry–Davis r: the antisymmetric part of the correlation about the peak
  let ss = 0, m = 0;
  for (let j = 1; p - j >= 0 && p + j < lags; j++) { const d = (cc[p + j] - cc[p - j]) / 2; ss += d * d; m++; }
  const sigA = m ? Math.sqrt(ss / m) : NaN;
  const rTD = sigA > 0 ? height / (Math.SQRT2 * sigA) : Infinity;
  // The error from the peak's curvature and height (Zucker 2003, the maximum-likelihood form):
  //   σ_v² = −[N · (C''/C) · C² / (1 − C²)]⁻¹, N the points correlated; Tonry & Davis's (3/8) w / (1 + r) as a fallback
  let error = NaN;
  if (p > 0 && p < lags - 1 && height > 0 && height < 1) {
    const c2 = (cc[p - 1] - 2 * cc[p] + cc[p + 1]) / (dv * dv);
    const q = nPix * (c2 / height) * (height * height) / (1 - height * height);
    if (q < 0) error = Math.sqrt(-1 / q);
  }
  if (!Number.isFinite(error)) error = (3 / 8) * fwhm / (1 + rTD);
  return { v, error, r: rTD, height, fwhm, step: dv, ccf: { v: Float64Array.from({ length: lags }, (_, q) => C_KMS * (Math.exp((k0 + q) * dl) - 1)), c: cc }, points: nPix };
}

/** Velocities added relativistically: (1 + v/c) = (1 + a/c)(1 + b/c). */
export const addVelocities = (...vs) => C_KMS * (vs.reduce((s, x) => s * (1 + x / C_KMS), 1) - 1);
