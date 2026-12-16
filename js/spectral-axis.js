/**
 * The plot's wavelength axis shown in another spectral quantity (from Mira MX's spectral axis, December 2026, after
 * FITS WCS Paper III: Greisen, Calabretta, Valdes & Allen 2006, A&A 446, 747). The spectrum keeps its wavelengths;
 * only the axis's numbers, its title and the cursor's reading change, exactly (not linearly), through the frequency
 * ν = c/λ (λ in vacuum; air wavelengths are turned to vacuum with the refractive index of standard air) and,
 * for the velocities and the redshift, the rest frequency ν₀ of a rest wavelength:
 *   radio velocity     v = c (1 − ν/ν₀)
 *   optical velocity   v = c (ν₀/ν − 1) = c z
 *   relativistic       v = c (ν₀² − ν²) / (ν₀² + ν²)
 *   frequency ν, wavenumber 1/λ, energy E = hν.
 * Mira's own code. No DOM (unit-tested in tests/spectrum.test.mjs).
 */

export const C = 299792458; // m/s
const H = 6.62607015e-34; // J s
const EV = 1.602176634e-19; // J

/**
 * The refractive index of standard air (15 °C, 101 325 Pa, dry) at a vacuum wavelength λ (m): the IAU standard of
 * Morton (2000, ApJS 130, 403), after Edlén (1966), with which the air wavelengths of NIST and of the shipped line
 * list are given. (Paper III's eq. 65, after Cox 2000, is for 0 °C and gives wavelengths about 0.1 Å longer in the
 * red, so it is not used for optical spectra.)
 */
export function airIndex(lambda) {
  const s2 = (1e-6 / lambda) ** 2; // (1/λ in µm)²
  return 1 + 8.34254e-5 + 2.406147e-2 / (130 - s2) + 1.5998e-4 / (38.9 - s2);
}
/** Vacuum wavelength (m) of an air wavelength (m). */
export function airToVacuum(l) { let v = l; for (let i = 0; i < 4; i++) v = l * airIndex(v); return v; }
/** Air wavelength (m) of a vacuum wavelength (m). */
export const vacuumToAir = (v) => v / airIndex(v);

/** Meters per unit of a spectrum's wavelengths. */
export const WAVE_UNIT_M = { 'Å': 1e-10, nm: 1e-9, 'µm': 1e-6, mm: 1e-3, cm: 1e-2, m: 1 };

/** The axis choices: what is shown, its name, and its units (SI per unit). */
export const AXIS_KINDS = {
  wave: { name: 'Wavelength', units: { 'Å': 1e-10, nm: 1e-9, 'µm': 1e-6 } },
  freq: { name: 'Frequency', units: { THz: 1e12, GHz: 1e9, MHz: 1e6 } },
  wavenumber: { name: 'Wavenumber', units: { 'cm⁻¹': 100, 'µm⁻¹': 1e6 } },
  energy: { name: 'Energy', units: { keV: EV * 1e3, eV: EV, meV: EV * 1e-3 } },
  vrad: { name: 'Radio velocity', units: { 'km/s': 1e3 }, rest: true },
  vopt: { name: 'Optical velocity', units: { 'km/s': 1e3 }, rest: true },
  velo: { name: 'Relativistic velocity', units: { 'km/s': 1e3 }, rest: true },
  z: { name: 'Redshift z', units: { '': 1 }, rest: true },
};

/** The value (SI) of a kind at frequency ν (Hz), rest frequency ν₀. */
function fromNu(kind, nu, nu0) {
  switch (kind) {
    case 'wave': return C / nu;
    case 'freq': return nu;
    case 'wavenumber': return nu / C;
    case 'energy': return nu * H;
    case 'vrad': return C * (1 - nu / nu0);
    case 'vopt': return C * (nu0 / nu - 1);
    case 'velo': return (C * (nu0 * nu0 - nu * nu)) / (nu0 * nu0 + nu * nu);
    case 'z': return nu0 / nu - 1;
    default: return NaN;
  }
}
/** The frequency (Hz) of a value (SI) of a kind. */
function toNu(kind, S, nu0) {
  switch (kind) {
    case 'wave': return C / S;
    case 'freq': return S;
    case 'wavenumber': return S * C;
    case 'energy': return S / H;
    case 'vrad': return nu0 * (1 - S / C);
    case 'vopt': return nu0 / (1 + S / C);
    case 'velo': return nu0 * Math.sqrt((C - S) / (C + S));
    case 'z': return nu0 / (1 + S);
    default: return NaN;
  }
}

/** The unit chosen for a kind when none is: the one that keeps the numbers between about 1 and 1000. */
export function autoUnit(kind, si) {
  const units = AXIS_KINDS[kind]?.units ?? {};
  const keys = Object.keys(units);
  if (keys.length <= 1) return keys[0] ?? '';
  const a = Math.abs(si);
  for (const u of keys) if (a / units[u] >= 1) return u;
  return keys[keys.length - 1];
}

/**
 * A map between a spectrum's wavelengths and an axis kind, or null when it cannot be made (no wavelengths in a
 * length unit; a velocity without a rest wavelength).
 * @param {string} kind  a key of AXIS_KINDS
 * @param {{waveUnit: string, rest?: number, air?: boolean, unit?: string, sample?: number}} o
 *   rest: the rest wavelength, in the spectrum's unit (and medium); air: the wavelengths are in air;
 *   unit: the unit shown ('' or absent: chosen from `sample`, a wavelength of the spectrum)
 * @returns {{kind: string, name: string, unit: string, title: string, to: (w: number) => number, from: (v: number) => number}|null}
 */
export function makeAxisMap(kind, { waveUnit, rest = NaN, air = false, unit = '', sample = NaN } = {}) {
  const K = AXIS_KINDS[kind], m = WAVE_UNIT_M[waveUnit];
  if (!K || !m) return null;
  const vac = (w) => (air ? airToVacuum(w * m) : w * m);
  const nu0 = K.rest ? C / vac(rest) : NaN;
  if (K.rest && !(nu0 > 0 && Number.isFinite(nu0))) return null;
  const toSI = (w) => fromNu(kind, C / vac(w), nu0);
  const u = unit && unit in K.units ? unit : autoUnit(kind, Number.isFinite(sample) ? toSI(sample) : 1);
  const f = K.units[u] ?? 1;
  const to = (w) => toSI(w) / f;
  const from = (v) => { const l = C / toNu(kind, v * f, nu0); return (air ? vacuumToAir(l) : l) / m; };
  return { kind, name: K.name, unit: u, title: u ? `${K.name} (${u})` : K.name, to, from };
}

/** Whether a spectrum's header says its wavelengths are in air: CTYPE1 AWAV, or AIRORVAC = 'air'. */
export function headerSaysAir(header) {
  if (!header?.get) return false;
  const ct = String(header.get('CTYPE1') ?? '').trim().toUpperCase();
  const av = String(header.get('AIRORVAC') ?? header.get('VACUUM') ?? '').trim().toLowerCase();
  return ct.startsWith('AWAV') || av === 'air' || av === 'f' || av === 'false';
}
