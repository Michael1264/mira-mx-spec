/**
 * Reference lines for wavelength calibration: air wavelengths in ångströms
 * (NIST Atomic Spectra Database values, rounded to 0.01 Å), with the element.
 * Add a list here and it appears in the Calibration panel.
 */

const HE = [3888.65, 4026.19, 4471.48, 4713.15, 4921.93, 5015.68, 5047.74, 5875.62, 6678.15, 7065.19, 7281.35].map((w) => [w, 'He I']);
const NE = [
  5852.49, 5881.90, 5944.83, 5975.53, 6029.99, 6074.34, 6096.16, 6143.06, 6163.59, 6217.28, 6266.50, 6304.79, 6334.43,
  6382.99, 6402.25, 6506.53, 6532.88, 6598.95, 6678.28, 6717.04, 6929.47, 7032.41, 7173.94, 7245.17, 7438.90, 8082.46, 8377.61,
].map((w) => [w, 'Ne I']);
const AR = [
  6965.43, 7067.22, 7147.04, 7272.94, 7383.98, 7503.87, 7635.11, 7723.76, 7948.18, 8006.16, 8014.79, 8115.31, 8264.52,
  8408.21, 8424.65, 8521.44, 9122.97,
].map((w) => [w, 'Ar I']);
const HG = [4046.56, 4077.83, 4358.33, 5460.74, 5769.60, 5790.66].map((w) => [w, 'Hg I']);
const SKY = [
  [4358.34, 'Hg I (street light)'], [5460.74, 'Hg I (street light)'], [5577.34, '[O I]'], [5889.95, 'Na I D2'], [5895.92, 'Na I D1'],
  [6300.30, '[O I]'], [6363.78, '[O I]'], [6863.96, 'O₂ B band'], [7316.28, 'OH'], [7340.89, 'OH'], [7750.64, 'OH'], [7794.11, 'OH'],
  [7821.50, 'OH'], [7913.71, 'OH'], [7993.33, 'OH'], [8344.60, 'OH'], [8399.17, 'OH'], [8430.17, 'OH'], [8827.10, 'OH'], [8885.85, 'OH'],
];

const sorted = (list) => [...list].sort((a, b) => a[0] - b[0]);

/** @type {Record<string, {label: string, lines: [number, string][]}>} */
export const LINE_LISTS = {
  heneargh: { label: 'He + Ne + Ar + Hg', lines: sorted([...HE, ...NE, ...AR, ...HG]) },
  henehg: { label: 'He + Ne + Hg', lines: sorted([...HE, ...NE, ...HG]) },
  hene: { label: 'He + Ne', lines: sorted([...HE, ...NE]) },
  neon: { label: 'Neon', lines: sorted(NE) },
  argon: { label: 'Argon', lines: sorted(AR) },
  helium: { label: 'Helium', lines: sorted(HE) },
  mercury: { label: 'Mercury', lines: sorted(HG) },
  sky: { label: 'Night sky', lines: sorted(SKY) },
};
