/**
 * Rotate and Mirror (FRAME DISPLAY; ported from Mira MX): an image turned by a multiple of 90° or
 * mirrored, with its header kept true to it. No DOM dependencies
 * (unit-tested).
 *
 * The pixels are moved as they are stored (the bytes of each value), so the
 * data type, BZERO, BSCALE and BLANK stay exactly as they were and nothing
 * is resampled. Directions are as the image is shown: row 1 at the bottom,
 * so "left" (counterclockwise) turns the top edge to the left.
 *
 * Every old pixel (x, y) (FITS, 1-based) is a new pixel (x′, y′) with
 *   (x, y) = A·(x′, y′) + t,
 * A a signed permutation (orthogonal, so A⁻¹ = Aᵀ). The header follows:
 *   - each WCS (the primary and the alternates A–Z): CRPIX′ = A⁻¹(CRPIX − t),
 *     and the linear part times A: CD′ = CD·A, or PC′ = PC·A (CDELT kept);
 *     a WCS given by CDELT and CROTA2 is written as PC′ (CROTA2 removed);
 *   - SIP distortion (A, B and AP, BP), which works on pixel offsets
 *     u = A·u′: the pair for u′ is A⁻¹·(f, g)(A·u′) (platesolve.js);
 *     TPV and other distortions work after the linear part and need nothing;
 *   - IRAF's LTV/LTM (logical = LTM·physical + LTV): LTM′ = A⁻¹·LTM,
 *     LTV′ = A⁻¹(LTV − t);
 *   - pixel sections (DATASEC, BIASSEC, TRIMSEC): their corners moved;
 *   - labels (0-based pixel positions): moved with their pixels.
 * A Bayer pattern (BAYERPAT) is not changed: debayer before turning a raw
 * color frame.
 */

// transformSipPair and choose: from Mira MX's platesolve.js, which Mira MX Spec doesn't need otherwise
function choose(n, k) {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/**
 * A SIP polynomial pair (f, g), as Maps of "p_q" → coefficient of u^p v^q,
 * after a linear change of pixel offsets u = M·u′: the pair for u′ is
 * M⁻¹·(f, g)(M·u′), with terms of the same orders.
 */
function transformSipPair(f, g, M) {
  const [[m11, m12], [m21, m22]] = M;
  const det = m11 * m22 - m12 * m21;
  const N = [[m22 / det, -m12 / det], [-m21 / det, m11 / det]];
  /** (a·u′ + b·v′)^n as a Map "i_j" → coefficient */
  const power = (a, b, n) => {
    const out = new Map();
    for (let i = 0; i <= n; i++) out.set(`${i}_${n - i}`, choose(n, i) * a ** i * b ** (n - i));
    return out;
  };
  const substitute = (poly) => {
    const out = new Map();
    for (const [key, c] of poly) {
      if (!c) continue;
      const [p, q] = key.split('_').map(Number);
      const U = power(m11, m12, p), V = power(m21, m22, q);
      for (const [ku, cu] of U) for (const [kv, cv] of V) {
        const [i1, j1] = ku.split('_').map(Number), [i2, j2] = kv.split('_').map(Number);
        const k = `${i1 + i2}_${j1 + j2}`;
        out.set(k, (out.get(k) ?? 0) + c * cu * cv);
      }
    }
    return out;
  };
  const F = substitute(f), G = substitute(g);
  const keys = new Set([...F.keys(), ...G.keys()]);
  const f2 = new Map(), g2 = new Map();
  for (const k of keys) {
    const a = F.get(k) ?? 0, b = G.get(k) ?? 0;
    f2.set(k, N[0][0] * a + N[0][1] * b);
    g2.set(k, N[1][0] * a + N[1][1] * b);
  }
  return [f2, g2];
}

/** The operations, as the buttons name them. */
export const REORIENT_OPS = Object.freeze({
  rot90: 'Rotate 90° left',
  rot270: 'Rotate 90° right',
  rot180: 'Rotate 180°',
  flipH: 'Mirror left–right',
  flipV: 'Mirror top–bottom',
});

/** The words for HISTORY and the status line. */
const OP_WORDS = {
  rot90: 'rotated 90 degrees counterclockwise',
  rot270: 'rotated 90 degrees clockwise',
  rot180: 'rotated 180 degrees',
  flipH: 'mirrored left to right',
  flipV: 'mirrored top to bottom',
};
export const reorientWords = (op) => OP_WORDS[op] ?? op;

/**
 * The map of an operation on a W × H image: old (x, y) = A·new + t (FITS, 1-based), and the new size.
 * @returns {{A: number[][], t: number[], width: number, height: number}}
 */
export function reorientMap(op, W, H) {
  switch (op) {
    case 'rot90': return { A: [[0, 1], [-1, 0]], t: [0, H + 1], width: H, height: W };
    case 'rot270': return { A: [[0, -1], [1, 0]], t: [W + 1, 0], width: H, height: W };
    case 'rot180': return { A: [[-1, 0], [0, -1]], t: [W + 1, H + 1], width: W, height: H };
    case 'flipH': return { A: [[-1, 0], [0, 1]], t: [W + 1, 0], width: W, height: H };
    case 'flipV': return { A: [[1, 0], [0, -1]], t: [0, H + 1], width: W, height: H };
    default: throw new Error(`there is no operation “${op}”`);
  }
}

const mul = (A, B) => [[A[0][0] * B[0][0] + A[0][1] * B[1][0], A[0][0] * B[0][1] + A[0][1] * B[1][1]], [A[1][0] * B[0][0] + A[1][1] * B[1][0], A[1][0] * B[0][1] + A[1][1] * B[1][1]]];
const T = (A) => [[A[0][0], A[1][0]], [A[0][1], A[1][1]]];
const apply = (A, v) => [A[0][0] * v[0] + A[0][1] * v[1], A[1][0] * v[0] + A[1][1] * v[1]];
/** New FITS position of an old one: A⁻¹(p − t). */
const toNew = (m, x, y) => apply(T(m.A), [x - m.t[0], y - m.t[1]]);
/** -0 (and float dust) as 0, for the header. */
const clean = (v) => (Math.abs(v) < 1e-15 ? 0 : v);

/**
 * Move the pixels: `src` holds `planes` planes of W × H values of `bytesPer` bytes each, row-major with row 0
 * the first (the bottom); the result is the same values in the new order (W′ × H′ per plane).
 * @param {Uint8Array} src
 * @returns {Uint8Array}
 */
export function reorientBytes(src, W, H, planes, bytesPer, op) {
  const m = reorientMap(op, W, H);
  const W2 = m.width, H2 = m.height, n = W * H;
  const out = new Uint8Array(n * planes * bytesPer);
  // Old 0-based (x, y) of new 0-based (x′, y′): A·(x′ + 1, y′ + 1) + t − 1
  const [[a, b], [c, d]] = m.A;
  const ox = a + b + m.t[0] - 1, oy = c + d + m.t[1] - 1;
  for (let k = 0; k < planes; k++) {
    const base = k * n;
    for (let y2 = 0; y2 < H2; y2++) {
      for (let x2 = 0; x2 < W2; x2++) {
        const x = a * x2 + b * y2 + ox, y = c * x2 + d * y2 + oy;
        const from = (base + y * W + x) * bytesPer, to = (base + y2 * W2 + x2) * bytesPer;
        for (let e = 0; e < bytesPer; e++) out[to + e] = src[from + e];
      }
    }
  }
  return out;
}

/** The same for decoded values (a Float32Array or any typed array of one value per pixel). */
export function reorientValues(data, W, H, planes, op) {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const out = reorientBytes(bytes, W, H, planes, data.BYTES_PER_ELEMENT, op);
  return new data.constructor(out.buffer);
}

/** The WCS letters a header has ('' for the primary, then A–Z), from its CRPIX, CTYPE, CRVAL or CD/PC keywords. */
function wcsLetters(get) {
  const out = [];
  for (const s of ['', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
    if (['CRPIX1', 'CTYPE1', 'CRVAL1', 'CD1_1', 'PC1_1', 'CDELT1'].some((k) => get(k + s) !== undefined)) out.push(s);
  }
  return out;
}

const SECTION = /^\[\s*(\d+)\s*:\s*(\d+)\s*,\s*(\d+)\s*:\s*(\d+)\s*\]$/;

/**
 * What the turn changes in a header: {set: keyword → new value, remove: keywords, notes}, NAXIS1/NAXIS2
 * included (swapped by a quarter turn).
 * @param {Array<[string, any, string?]>} cards  [keyword, value, comment]
 * @param {string} op
 * @param {number} W  the image's width before
 * @param {number} H  its height before
 */
export function reorientChanges(cards, op, W, H) {
  const m = reorientMap(op, W, H);
  const A = m.A;
  const values = new Map();
  for (const [k, v] of cards) if (k && !values.has(k)) values.set(k, v);
  const get = (k) => values.get(k);
  const num = (k, d) => (typeof get(k) === 'number' ? get(k) : d);
  const set = new Map(), remove = new Set();
  const notes = [];

  for (const s of wcsLetters(get)) {
    if (typeof get(`CRPIX1${s}`) === 'number' || typeof get(`CRPIX2${s}`) === 'number') {
      const [x, y] = toNew(m, num(`CRPIX1${s}`, 0), num(`CRPIX2${s}`, 0));
      set.set(`CRPIX1${s}`, clean(x)); set.set(`CRPIX2${s}`, clean(y));
    }
    const has = (pre) => [`${pre}1_1`, `${pre}1_2`, `${pre}2_1`, `${pre}2_2`].some((k) => get(k + s) !== undefined);
    const matrix = (pre, diag) => [[num(`${pre}1_1${s}`, diag), num(`${pre}1_2${s}`, 0)], [num(`${pre}2_1${s}`, 0), num(`${pre}2_2${s}`, diag)]];
    const write = (pre, M) => { for (const i of [1, 2]) for (const j of [1, 2]) set.set(`${pre}${i}_${j}${s}`, clean(M[i - 1][j - 1])); };
    if (has('CD')) write('CD', mul(matrix('CD', 0), A));
    else if (has('PC')) write('PC', mul(matrix('PC', 1), A));
    else if (get(`CDELT1${s}`) !== undefined || get(`CDELT2${s}`) !== undefined) {
      // CDELT (and CROTA2, which the FITS standard has for the primary WCS only): the rotation goes into a PC matrix
      const rho = ((s ? 0 : num('CROTA2', 0)) * Math.PI) / 180, c1 = num(`CDELT1${s}`, 1), c2 = num(`CDELT2${s}`, 1);
      const PC = [[Math.cos(rho), -Math.sin(rho) * (c2 / c1)], [Math.sin(rho) * (c1 / c2), Math.cos(rho)]];
      write('PC', mul(PC, A));
      if (!s) { if (get('CROTA2') !== undefined) remove.add('CROTA2'); if (get('CROTA1') !== undefined) remove.add('CROTA1'); }
    }
  }

  // SIP distortion, forward (A, B) and inverse (AP, BP)
  for (const [fx, fy] of [['A', 'B'], ['AP', 'BP']]) {
    const order = Math.max(num(`${fx}_ORDER`, 0), num(`${fy}_ORDER`, 0));
    if (!(order >= 1)) continue;
    const read = (pre) => {
      const p = new Map();
      for (const [k, v] of values) { const mm = new RegExp(`^${pre}_(\\d+)_(\\d+)$`).exec(k); if (mm && typeof v === 'number') p.set(`${mm[1]}_${mm[2]}`, v); }
      return p;
    };
    const f0 = read(fx), g0 = read(fy);
    const [f, g] = transformSipPair(f0, g0, A);
    for (const [pre, poly, orig] of [[fx, f, f0], [fy, g, g0]]) {
      for (const [key, v] of poly) {
        const k = `${pre}_${key}`;
        // A term that was not there and comes out 0 stays out
        if (!orig.has(key) && Math.abs(v) < 1e-300) continue;
        set.set(k, clean(v));
      }
    }
  }

  // IRAF physical pixels: logical = LTM·physical + LTV
  if (['LTV1', 'LTV2', 'LTM1_1', 'LTM1_2', 'LTM2_1', 'LTM2_2'].some((k) => get(k) !== undefined)) {
    const L = [[num('LTM1_1', 1), num('LTM1_2', 0)], [num('LTM2_1', 0), num('LTM2_2', 1)]];
    const L2 = mul(T(A), L);
    const v = apply(T(A), [num('LTV1', 0) - m.t[0], num('LTV2', 0) - m.t[1]]);
    set.set('LTV1', clean(v[0])); set.set('LTV2', clean(v[1]));
    set.set('LTM1_1', clean(L2[0][0])); set.set('LTM1_2', clean(L2[0][1])); set.set('LTM2_1', clean(L2[1][0])); set.set('LTM2_2', clean(L2[1][1]));
  }

  // Pixel sections of this image
  for (const k of ['DATASEC', 'BIASSEC', 'TRIMSEC']) {
    const sec = typeof get(k) === 'string' ? SECTION.exec(get(k).trim()) : null;
    if (!sec) continue;
    const [x1, x2, y1, y2] = sec.slice(1).map(Number);
    const p = toNew(m, x1, y1), q = toNew(m, x2, y2);
    set.set(k, `[${Math.min(p[0], q[0])}:${Math.max(p[0], q[0])},${Math.min(p[1], q[1])}:${Math.max(p[1], q[1])}]`);
  }

  if (get('BAYERPAT') !== undefined || get('CFAPATT') !== undefined) notes.push('Its Bayer pattern keyword was not changed: debayer a raw color frame before turning it.');
  if (m.width !== W) { if (get('NAXIS1') !== undefined) set.set('NAXIS1', m.width); if (get('NAXIS2') !== undefined) set.set('NAXIS2', m.height); }
  return { set, remove, notes };
}

/**
 * Apply the changes to a header's cards, keeping each card that doesn't change as it is: the first card of a
 * keyword in `set` takes its new value (through `replace(item, value)`), keywords in `remove` go, and keywords
 * new to the header are added after its last WCS card (through `make(keyword, value, comment)`).
 * @template C
 * @param {C[]} items
 * @param {(item: C) => string} keyOf
 */
export function applyReorient(items, { set, remove }, keyOf, replace, make) {
  const out = [], done = new Set();
  let lastWcs = -1;
  for (const it of items) {
    const k = keyOf(it);
    if (k && remove.has(k)) continue;
    if (k && set.has(k) && !done.has(k)) { out.push(replace(it, set.get(k))); done.add(k); }
    else out.push(it);
    if (/^(CRPIX|CRVAL|CTYPE|CUNIT|CDELT|CD\d_|PC\d_|A_|B_|AP_|BP_|LTV|LTM)/.test(k ?? '')) lastWcs = out.length - 1;
  }
  const added = [...set.entries()].filter(([k]) => !done.has(k)).map(([k, v]) => make(k, v, /^PC/.test(k) ? 'linear part of the WCS (after Rotate and Mirror)' : ''));
  out.splice(lastWcs < 0 ? out.length : lastWcs + 1, 0, ...added);
  return out;
}

/** reorientChanges applied to [keyword, value, comment] triples: {cards, notes}. */
export function reorientCards(cards, op, W, H) {
  const ch = reorientChanges(cards, op, W, H);
  return { cards: applyReorient(cards, ch, (c) => c[0], (c, v) => [c[0], v, c[2]], (k, v, c) => [k, v, c]), notes: ch.notes };
}

/** Labels (0-based pixel positions) moved with their pixels. */
export function reorientLabels(labels, op, W, H) {
  const m = reorientMap(op, W, H);
  return (labels ?? []).map((L) => {
    const [x, y] = toNew(m, L.x + 1, L.y + 1);
    return { ...L, x: x - 1, y: y - 1 };
  });
}

/** The operations that make a turn of q quarter turns left after a left–right mirror when m (the mirror first). */
export function reorientOps(q, m) {
  const ops = m ? ['flipH'] : [];
  const k = ((q % 4) + 4) % 4;
  if (k) ops.push(['', 'rot90', 'rot180', 'rot270'][k]);
  return ops;
}

/** A button's operation added to the turn previewed: R·R^q F^m, and F·R^q = R^(−q)·F (a mirror reverses the turns). */
export function composeReorient({ q, m }, op) {
  switch (op) {
    case 'rot90': return { q: q + 1, m };
    case 'rot270': return { q: q + 3, m };
    case 'rot180': return { q: q + 2, m };
    case 'flipH': return { q: -q, m: !m };
    case 'flipV': return { q: 2 - q, m: !m }; // top–bottom = a left–right mirror and a half turn
    default: return { q, m };
  }
}

/** The HISTORY line. */
export const reorientHistory = (op) => `Image ${reorientWords(op)} by Mira MX Spec (WCS updated)`;
