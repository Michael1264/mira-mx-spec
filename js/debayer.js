/**
 * Debayering (demosaicing): a one-shot color camera has a mosaic of red, green
 * and blue filters over its pixels, in a repeating 2 × 2 cell (the Bayer
 * pattern: two greens on one diagonal, red and blue on the other; Bayer 1976,
 * US Patent 3,971,065). Each pixel records one color; the other two are
 * worked out from its neighbors. No DOM dependencies (unit-tested).
 *
 * The pattern is read from the header: BAYERPAT (or COLORTYP), such as
 * 'RGGB', names the colors of the first 2 × 2 cell in the order the camera
 * read it out (row by row: the first two letters are the first row). The
 * offsets XBAYROFF and YBAYROFF (MaxIm DL's convention; BAYOFFX, BAYOFFY too)
 * say where in the image that cell starts. Most cameras read out top row
 * first, and most capture programs write the rows in that order, so the cell
 * starts at FITS pixel (1, 1); ROWORDER = 'BOTTOM-UP' says the rows were
 * written the other way up, so the cell starts at the last row (as Siril and
 * N.I.N.A. use ROWORDER).
 *
 * Methods:
 *  - bilinear: each missing color is the mean of the nearest pixels of that
 *    color (the 2 or 4 around it). Simple and photometrically clean: a
 *    smooth sky stays smooth, and a star's light in each color is kept.
 *  - malvar: Malvar, He & Cutler (2004, Proc. IEEE ICASSP, iii-485), the
 *    bilinear estimate corrected by the gradient of the pixel's own color
 *    (Laplacian), with their 5 × 5 linear filters: sharper edges and
 *    fewer color fringes on stars, but it can overshoot (and go negative)
 *    beside sharp stars.
 *  - superpixel: each 2 × 2 cell becomes one pixel (red, the mean of the two
 *    greens, blue): half the width and height, but no interpolation at all,
 *    so each output pixel's colors come from the same small area and their
 *    noise is independent; the usual choice for color photometry.
 *
 * Each output pixel is a weighted sum of input pixels, Σ wᵢ xᵢ, so a variance
 * image is carried through as Σ wᵢ² Vᵢ (independent pixels). Blank (NaN)
 * pixels are left out of the means (and the Malvar–He–Cutler filter falls
 * back to the bilinear means near them).
 */

export const DEBAYER_METHODS = {
  bilinear: 'Bilinear',
  malvar: 'Malvar–He–Cutler (sharper)',
  superpixel: 'Superpixel (half size)',
};
export const DEBAYER_PATTERNS = { header: 'From the header', RGGB: 'RGGB', BGGR: 'BGGR', GRBG: 'GRBG', GBRG: 'GBRG' };
export const DEBAYER_OUTPUTS = { three: 'Three images (red, green, blue)', cube: 'One color cube (3 planes)' };
export const DEBAYER_DEFAULTS = Object.freeze({ method: 'bilinear', pattern: 'header', output: 'three', all: false });
export const DEBAYER_COLORS = ['Red', 'Green', 'Blue'];

/** Header keywords that hold the Bayer pattern, and its offsets. */
const PATTERN_KEYS = ['BAYERPAT', 'COLORTYP', 'CFAPATT', 'BAYER'];
const XOFF_KEYS = ['XBAYROFF', 'BAYOFFX', 'XBAYOFF'];
const YOFF_KEYS = ['YBAYROFF', 'BAYOFFY', 'YBAYOFF'];

const VALID = /^[RGB]{4}$/;
/** Whether a 2 × 2 pattern is a Bayer one: two greens on a diagonal, red and blue on the other. */
export function isBayerPattern(p) {
  const s = String(p ?? '').toUpperCase();
  if (!VALID.test(s)) return false;
  return (s[0] === 'G' && s[3] === 'G' && ((s[1] === 'R' && s[2] === 'B') || (s[1] === 'B' && s[2] === 'R')))
    || (s[1] === 'G' && s[2] === 'G' && ((s[0] === 'R' && s[3] === 'B') || (s[0] === 'B' && s[3] === 'R')));
}

/**
 * The Bayer pattern of an image from its header, or null.
 * @param {{get(k: string): any, has?(k: string): boolean}} header
 * @returns {{pattern: string, xoff: number, yoff: number, bottomUp: boolean, from: string}|null}
 */
export function bayerFromHeader(header) {
  if (!header?.get) return null;
  for (const k of PATTERN_KEYS) {
    const v = String(header.get(k) ?? '').trim().toUpperCase().replace(/[^RGB]/g, '');
    if (isBayerPattern(v)) {
      const num = (keys) => { for (const kk of keys) { const n = Number(header.get(kk)); if (Number.isFinite(n)) return Math.round(n); } return 0; };
      const order = String(header.get('ROWORDER') ?? '').trim().toUpperCase();
      return { pattern: v, xoff: num(XOFF_KEYS), yoff: num(YOFF_KEYS), bottomUp: order === 'BOTTOM-UP', from: k };
    }
  }
  return null;
}

/**
 * The color (0 red, 1 green, 2 blue) at each parity of the stored pixels:
 * table[y & 1][x & 1], for x, y 0-based in the stored image (row 0 = FITS row 1).
 * @param {string} pattern  e.g. 'RGGB', in readout order from the cell's start
 * @param {{xoff?: number, yoff?: number, bottomUp?: boolean, height?: number}} [o]
 */
export function cfaTable(pattern, { xoff = 0, yoff = 0, bottomUp = false, height = 0 } = {}) {
  const p = String(pattern).toUpperCase();
  if (!isBayerPattern(p)) throw new Error(`${pattern} is not a Bayer pattern (two greens on one diagonal, red and blue on the other).`);
  const idx = { R: 0, G: 1, B: 2 };
  const t = [[0, 0], [0, 0]];
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 2; x++) {
      const row = (bottomUp ? height - 1 - y : y) + yoff;
      const col = x + xoff;
      t[y][x] = idx[p[((row & 1) << 1) | (col & 1)]];
    }
  }
  return t;
}

/** The table of an image cut out of a larger one at (dx, dy): the color at (x, y) is the original's at (x + dx, y + dy). */
export const shiftTable = (t, dx, dy) => [0, 1].map((y) => [0, 1].map((x) => t[(y + dy) & 1][(x + dx) & 1]));

/** The pattern of the stored image's first cell (row 0, column 0 first), as letters. */
export const tablePattern = (t) => [t[0][0], t[0][1], t[1][0], t[1][1]].map((c) => 'RGB'[c]).join('');

/**
 * The pattern to use: the chosen one (in stored order, no offsets), or the header's.
 * @returns {{table: number[][], pattern: string, from: string}|{error: string}}
 */
export function resolvePattern(choice, header, height) {
  if (choice && choice !== 'header') return { table: cfaTable(choice), pattern: choice, from: 'chosen' };
  const h = bayerFromHeader(header);
  if (!h) return { error: 'The header has no Bayer pattern (BAYERPAT): choose the pattern.' };
  const table = cfaTable(h.pattern, { xoff: h.xoff, yoff: h.yoff, bottomUp: h.bottomUp, height });
  const extras = [h.xoff || h.yoff ? `offset ${h.xoff}, ${h.yoff}` : '', h.bottomUp ? 'rows bottom-up' : ''].filter(Boolean).join(', ');
  return { table, pattern: tablePattern(table), from: `${h.from} = ${h.pattern}${extras ? ` (${extras})` : ''}` };
}

// The four kinds of site: red, blue, green in a row with red, green in a row with blue
const R = 0, B = 1, GR = 2, GB = 3;

/** The kind of site at each parity. */
function siteTable(t) {
  const s = [[0, 0], [0, 0]];
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
    const c = t[y][x];
    s[y][x] = c === 0 ? R : c === 2 ? B : t[y][x ^ 1] === 0 ? GR : GB;
  }
  return s;
}

// Kernels [dx, dy, weight], per site kind, per output color (null: the pixel itself)
const cross = (w) => [[1, 0, w], [-1, 0, w], [0, 1, w], [0, -1, w]];
const diag = (w) => [[1, 1, w], [-1, 1, w], [1, -1, w], [-1, -1, w]];
const horiz = (w) => [[1, 0, w], [-1, 0, w]];
const vert = (w) => [[0, 1, w], [0, -1, w]];

const BILINEAR = {
  [R]: [null, cross(0.25), diag(0.25)],
  [B]: [diag(0.25), cross(0.25), null],
  [GR]: [horiz(0.5), null, vert(0.5)],
  [GB]: [vert(0.5), null, horiz(0.5)],
};

// Malvar, He & Cutler (2004), Fig. 2: the filters in eighths
const e8 = (list) => list.map(([dx, dy, w]) => [dx, dy, w / 8]);
const G_AT_RB = e8([[0, 0, 4], ...cross(2), [2, 0, -1], [-2, 0, -1], [0, 2, -1], [0, -2, -1]]);
// the color whose neighbors are left and right of a green site
const ROWWISE = e8([[0, 0, 5], ...horiz(4), [2, 0, -1], [-2, 0, -1], ...diag(-1), [0, 2, 0.5], [0, -2, 0.5]]);
// … above and below it
const COLWISE = e8([[0, 0, 5], ...vert(4), [0, 2, -1], [0, -2, -1], ...diag(-1), [2, 0, 0.5], [-2, 0, 0.5]]);
// red at blue, blue at red
const OPPOSITE = e8([[0, 0, 6], ...diag(2), [2, 0, -1.5], [-2, 0, -1.5], [0, 2, -1.5], [0, -2, -1.5]]);
const MALVAR = {
  [R]: [null, G_AT_RB, OPPOSITE],
  [B]: [OPPOSITE, G_AT_RB, null],
  [GR]: [ROWWISE, null, COLWISE],
  [GB]: [COLWISE, null, ROWWISE],
};

/** Reflect an index into [0, n), keeping its parity (about the edge pixels). */
const reflect = (i, n) => {
  if (n < 2) return 0;
  for (;;) {
    if (i < 0) i = -i;
    else if (i >= n) i = 2 * (n - 1) - i;
    else return i;
  }
};

/**
 * Debayer an image.
 * @param {ArrayLike<number>} data  width × height, row 0 first
 * @param {number[][]} table  cfaTable()
 * @param {{method?: 'bilinear'|'malvar'|'superpixel', variance?: ArrayLike<number>|null}} [o]
 * @returns {{planes: Float32Array[], width: number, height: number, variance: Float32Array[]|null}}
 *   planes red, green, blue
 */
export function debayer(data, width, height, table, { method = 'bilinear', variance = null } = {}) {
  if (!(width >= 2 && height >= 2)) throw new Error('The image is too small to demosaic (it needs at least 2 × 2 pixels).');
  if (method === 'superpixel') return superpixel(data, width, height, table, variance);
  const W = width, H = height, n = W * H;
  const sites = siteTable(table);
  const kernels = method === 'malvar' ? MALVAR : BILINEAR;
  const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const vplanes = variance ? [new Float32Array(n), new Float32Array(n), new Float32Array(n)] : null;
  const V = variance;
  // Offsets into the stored array for interior pixels
  const compiled = {};
  for (const kind of [R, B, GR, GB]) {
    compiled[kind] = kernels[kind].map((k) => (k ? { off: Int32Array.from(k, ([dx, dy]) => dy * W + dx), w: Float64Array.from(k, (q) => q[2]), k } : null));
  }
  const bil = {};
  for (const kind of [R, B, GR, GB]) bil[kind] = BILINEAR[kind];
  const margin = method === 'malvar' ? 2 : 1;
  /** The bilinear mean over the finite neighbors (weights renormalized), and its variance. */
  const fallback = (x, y, kind, c) => {
    let s = 0, sw = 0, sv = 0;
    const list = bil[kind][c];
    for (let j = 0; j < list.length; j++) {
      const xx = reflect(x + list[j][0], W), yy = reflect(y + list[j][1], H);
      const v = data[yy * W + xx];
      if (v === v && v !== Infinity && v !== -Infinity) { s += v; sw += 1; if (V) sv += V[yy * W + xx]; }
    }
    return sw ? [s / sw, sv / (sw * sw)] : [NaN, NaN];
  };
  for (let y = 0; y < H; y++) {
    const srow = sites[y & 1];
    const inner = y >= margin && y < H - margin;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const kind = srow[x & 1];
      const kk = compiled[kind];
      const interior = inner && x >= margin && x < W - margin;
      for (let c = 0; c < 3; c++) {
        const K = kk[c];
        if (!K) {
          planes[c][i] = data[i];
          if (vplanes) vplanes[c][i] = V[i];
          continue;
        }
        let s = 0, sv = 0;
        const { off, w } = K;
        if (interior) {
          for (let j = 0; j < off.length; j++) { s += w[j] * data[i + off[j]]; if (V) sv += w[j] * w[j] * V[i + off[j]]; }
        } else {
          for (let j = 0; j < off.length; j++) {
            const q = reflect(y + K.k[j][1], H) * W + reflect(x + K.k[j][0], W);
            s += w[j] * data[q]; if (V) sv += w[j] * w[j] * V[q];
          }
        }
        if (!(s === s && s !== Infinity && s !== -Infinity)) [s, sv] = fallback(x, y, kind, c);
        planes[c][i] = s;
        if (vplanes) vplanes[c][i] = sv;
      }
    }
  }
  return { planes, width: W, height: H, variance: vplanes };
}

/** Each 2 × 2 cell as one pixel: red, the mean of the greens, blue. */
function superpixel(data, width, height, table, V) {
  const W = width >> 1, H = height >> 1, n = W * H;
  const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const vplanes = V ? [new Float32Array(n), new Float32Array(n), new Float32Array(n)] : null;
  // where each color sits in a cell starting at an even row and column
  const at = { 0: [], 1: [], 2: [] };
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) at[table[y][x]].push(y * width + x);
  const ok = (v) => v === v && v !== Infinity && v !== -Infinity;
  for (let Y = 0; Y < H; Y++) {
    for (let X = 0; X < W; X++) {
      const base = 2 * Y * width + 2 * X, o = Y * W + X;
      for (let c = 0; c < 3; c++) {
        let s = 0, m = 0, sv = 0;
        for (const d of at[c]) { const v = data[base + d]; if (ok(v)) { s += v; m++; if (V) sv += V[base + d]; } }
        planes[c][o] = m ? s / m : NaN;
        if (vplanes) vplanes[c][o] = m ? sv / (m * m) : NaN;
      }
    }
  }
  return { planes, width: W, height: H, variance: vplanes };
}

/**
 * A check of the pattern from the data: the two green sites of a cell see the
 * same light, so their medians should be alike, while red and blue differ.
 * When the diagonal the pattern calls green differs clearly more than the
 * other one, the pattern is likely wrong (shifted by a pixel).
 * @returns {{medians: number[][], suspect: boolean, message: string}}
 */
export function checkPattern(data, width, height, table, maxSamples = 200000) {
  const vals = [[[], []], [[], []]];
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / maxSamples)));
  for (let y = 0; y + 1 < height; y += 2 * step) {
    for (let x = 0; x + 1 < width; x += 2 * step) {
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const v = data[(y + dy) * width + x + dx];
        if (v === v && v !== Infinity && v !== -Infinity) vals[dy][dx].push(v);
      }
    }
  }
  const med = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(); return s[s.length >> 1]; };
  const m = vals.map((row) => row.map(med));
  const mainDiag = Math.abs(m[0][0] - m[1][1]), otherDiag = Math.abs(m[0][1] - m[1][0]);
  const greenMain = table[0][0] === 1;
  const gDiff = greenMain ? mainDiag : otherDiag, rbDiff = greenMain ? otherDiag : mainDiag;
  const level = Math.max(...m.flat().map(Math.abs).filter(Number.isFinite), 1e-30);
  const suspect = Number.isFinite(gDiff) && gDiff > 0.02 * level && gDiff > 3 * rbDiff;
  return {
    medians: m, suspect,
    message: suspect ? 'The pixels this pattern calls green don’t look alike, while the other two do: the pattern is probably one pixel off (try GRBG or GBRG for RGGB or BGGR, and the other way round).' : '',
  };
}

/**
 * WCS cards for an image binned by `factor` (superpixel: 2): CRPIX moved so
 * pixel edges line up, CD and CDELT multiplied by the factor, and SIP
 * distortion coefficients (in pixel offsets) rescaled, A_p_q × f^(p+q−1).
 * @param {Array<[string, any, string?]>} cards
 */
export function binWcsCards(cards, factor) {
  return cards.map(([k, v, c = '']) => {
    if (typeof v !== 'number') return [k, v, c];
    if (/^CRPIX[12][A-Z]?$/.test(k)) return [k, (v - 0.5) / factor + 0.5, c];
    if (/^(CD[12]_[12]|CDELT[12])[A-Z]?$/.test(k)) return [k, v * factor, c];
    const sip = /^(A|B|AP|BP)_(\d)_(\d)$/.exec(k);
    if (sip) return [k, v * factor ** (+sip[2] + +sip[3] - 1), c];
    return [k, v, c];
  });
}

/** Keywords not carried into a debayered image: the pattern (it no longer applies) and the image's shape. */
export const DROP_AFTER_DEBAYER = /^(BAYERPAT|COLORTYP|CFAPATT|BAYER|XBAYROFF|YBAYROFF|BAYOFFX|BAYOFFY|XBAYOFF|YBAYOFF|SIMPLE|BITPIX|NAXIS\d*|EXTEND|BZERO|BSCALE|BLANK|END|PCOUNT|GCOUNT|XTENSION|CHECKSUM|DATASUM)$/;

/**
 * The cards of a debayered image: the source's (without the Bayer keywords,
 * rescaled for a superpixel image), the method, and HISTORY.
 * @param {Array<[string, any, string?]>} cards  the source's header cards (no structural ones)
 * @param {{method: string, pattern: string, from: string, source: string, color?: number|null, planes?: boolean}} o
 */
export function debayeredCards(cards, { method, pattern, from, source, color = null, planes = false }) {
  let out = cards.filter(([k]) => !DROP_AFTER_DEBAYER.test(k) && !(color != null && k === 'FILTER') && !(planes && /^FILTER\d$/.test(k)));
  const filter = cards.find(([k]) => k === 'FILTER');
  if (method === 'superpixel') {
    // IRAF's physical-pixel offsets no longer apply to the half-size grid
    out = binWcsCards(out.filter(([k]) => !/^(LTV[12]|LTM[12]_[12])$/.test(k)), 2).map(([k, v, c]) => (/^(XBINNING|YBINNING)$/.test(k) && typeof v === 'number' ? [k, v * 2, c] : [k, v, c]));
  }
  if (color != null) {
    out.push(['FILTER', DEBAYER_COLORS[color], 'color plane of a one-shot color camera']);
    if (filter && String(filter[1]).trim()) out.push(['CFAFILT', String(filter[1]).slice(0, 68), 'filter in front of the color camera']);
  }
  if (planes) DEBAYER_COLORS.forEach((name, k) => out.push([`FILTER${k + 1}`, name, `plane ${k + 1}: ${name.toLowerCase()}`]));
  out.push(['DEBAYER', method, { bilinear: 'bilinear interpolation', malvar: 'Malvar, He & Cutler (2004)', superpixel: '2x2 cells as one pixel' }[method] ?? '']);
  out.push(['CFAPAT', pattern, 'Bayer pattern from the first stored pixel']);
  out.push(['HISTORY', undefined, `Demosaiced by Mira MX (${{ bilinear: 'bilinear', malvar: 'Malvar-He-Cutler', superpixel: 'superpixel, 2x2 cells' }[method] ?? method}), pattern ${pattern}`.slice(0, 72)]);
  out.push(['HISTORY', undefined, `  pattern from ${from}`.slice(0, 72)]);
  out.push(['HISTORY', undefined, source.slice(0, 72)]);
  return out;
}
