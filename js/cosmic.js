/**
 * Cosmic-ray removal from a single image by Laplacian edge detection
 * (L.A.Cosmic; van Dokkum 2001, PASP 113, 1420). Written from the paper's
 * description; no code from any other program.
 *
 * A cosmic ray deposits charge in one or a few pixels with edges far sharper
 * than anything the telescope can image, since every real source is blurred
 * by the seeing. The method finds those edges:
 *
 *   1. The image is subsampled 2 × 2, convolved with the Laplacian kernel
 *      ¼[0 −1 0; −1 4 −1; 0 −1 0], negative values are set to 0, and the
 *      result is block-averaged back to the original pixels: L⁺. (Subsampling
 *      keeps a single bright pixel from producing negative wings that would
 *      cancel the edges of its neighbors.)
 *   2. The noise of each pixel is N = √(g·M₅(I) + σ_rn²) / g, with g the gain
 *      (e⁻/ADU), σ_rn the read noise (e⁻) and M₅ a 5 × 5 median.
 *   3. S = L⁺ / (2N) is the edge strength in units of the noise; S′ = S −
 *      M₅(S) removes what smooth extended objects contribute.
 *   4. A pixel is a cosmic ray when S′ > σ_lim and L⁺ / F > f_lim, where the
 *      fine-structure image F = M₃(I) − M₇(M₃(I)) is large for stars (whose
 *      cores are sharp but still spread over a few pixels) and small for
 *      cosmic rays. f_lim ≈ 2 suits well-sampled stars; about 5 is needed
 *      when stars are undersampled (FWHM under about 2 pixels).
 *   5. Pixels next to cosmic rays are added at a lower limit (σ_frac · σ_lim),
 *      catching their fainter edges. (Mira also asks them to pass the contrast
 *      test of step 4, which the paper leaves open, so a cosmic ray that lands
 *      on a star does not take the star's core with it.)
 *   6. Cosmic-ray pixels are replaced by the median of the good pixels around
 *      them, and the whole is repeated on the cleaned image, so large cosmic
 *      rays are taken away layer by layer, until nothing new is found.
 *
 * The image must still hold its sky (not sky-subtracted) and be in ADU for the
 * noise model to hold. Blank (NaN) pixels stay blank and are never used.
 *
 * Ported from Mira MX (js/cosmic.js, the single-image method). In Mira MX
 * Spec it cleans a raw 2-D frame (long-slit spectrum or arc) before the
 * spectrum is extracted; the paper describes the method for spectra as well
 * as images. "Star contrast" protects anything the seeing has blurred: the
 * spectrum's trace, and the sky and arc lines, which are spread along the slit.
 */
import { pixelArray, pixelsLike, widest } from './pixels.js';

export const COSMIC_DEFAULTS = Object.freeze({
  sigClip: 4.5,   // σ_lim: detection limit, in units of the noise
  objLim: 2,      // f_lim: contrast with the fine structure (2 well sampled, ~5 undersampled)
  sigFrac: 0.3,   // neighbors are added above σ_frac · σ_lim
  iterations: 4,  // at most this many passes
  gain: 1,        // e⁻/ADU
  readNoise: 5,   // e⁻
  // saturation: the level at which the image saturates (ADU), or none; saturated stars are then left alone
});

/** How far around a saturated star (pixels) nothing is taken for a cosmic ray. */
export const SATURATED_MARGIN = 2;

/** The median of a sample of the image (every value at most 200 000 of them), for its sky. */
function sampleMedian(data) {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const sample = [];
  for (let i = 0; i < data.length; i += step) { const v = data[i]; if (v === v) sample.push(v); }
  if (!sample.length) return 0;
  sample.sort((a, b) => a - b);
  return sample[sample.length >> 1];
}

/**
 * The saturated stars of an image, which L.A.Cosmic leaves alone: their flat
 * tops and bleed columns have edges as sharp as a cosmic ray's, so without
 * this each saturated star is taken for several cosmic rays. (Leaving
 * saturated stars out of the search is also done by astroscrappy, McCully et
 * al. 2018; this is Mira's own test.) Each 8-connected group of pixels at or
 * above `level` is a star when enough of the pixels 2 to 3 pixels beyond it
 * are bright, more than 10 times the sky noise above the sky: at least 10% of
 * them, and at least 6. A star's wings surround its saturated core (beside a
 * long bleed column there is only sky, so not all of them are bright), while a
 * cosmic ray that saturates a few pixels has only sky around it, and is still
 * found. The stars' pixels and those
 * within SATURATED_MARGIN of them are marked in `keep`.
 *
 * @param {ArrayLike<number>} data
 * @param {number} w
 * @param {number} h
 * @param {number} level  the saturation level (ADU)
 * @param {(level: number) => number} noiseOf  the noise of one pixel at a level
 * @returns {{keep: Uint8Array, stars: number}}
 */
export function saturatedStars(data, w, h, level, noiseOf) {
  const n = w * h;
  const keep = new Uint8Array(n);
  if (!(level > 0)) return { keep, stars: 0 };
  const label = new Int32Array(n); // group number + 1, of the saturated pixels and of the pixels near them
  const dist = new Uint8Array(n).fill(255);
  const queue = [];
  let groups = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] || !(data[i] >= level)) continue;
    groups++;
    label[i] = groups; dist[i] = 0;
    const stack = [i];
    while (stack.length) {
      const p = stack.pop(), px = p % w, py = (p - px) / w;
      queue.push(p);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx, yy = py + dy;
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
        const q = yy * w + xx;
        if (!label[q] && data[q] >= level) { label[q] = groups; dist[q] = 0; stack.push(q); }
      }
    }
  }
  if (!groups) return { keep, stars: 0 };
  // Grow every group by 3 pixels (8-connected steps), each pixel joining the nearest group
  for (let k = 0; k < queue.length; k++) {
    const p = queue[k];
    if (dist[p] >= 3) continue;
    const px = p % w, py = (p - px) / w;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = px + dx, yy = py + dy;
      if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
      const q = yy * w + xx;
      if (dist[q] === 255) { dist[q] = dist[p] + 1; label[q] = label[p]; queue.push(q); }
    }
  }
  const rings = Array.from({ length: groups }, () => []);
  for (const p of queue) if (dist[p] >= 2 && data[p] === data[p]) rings[label[p] - 1].push(data[p]);
  const sky = sampleMedian(data);
  const bright = sky + 10 * noiseOf(sky);
  const star = new Uint8Array(groups + 1);
  let stars = 0;
  for (let g = 0; g < groups; g++) {
    const r = rings[g];
    if (!r.length) { star[g + 1] = 1; stars++; continue; } // saturated out to the edges: nothing to judge by, so keep it
    let lit = 0;
    for (const v of r) if (v > bright) lit++;
    if (lit >= 6 && lit >= 0.1 * r.length) { star[g + 1] = 1; stars++; }
  }
  for (const p of queue) if (star[label[p]] && dist[p] <= SATURATED_MARGIN) keep[p] = 1;
  return { keep, stars };
}

/**
 * The level at which an image saturates: its SATURATE (or SATLEVEL) keyword, else its
 * highest value when at least 10 pixels share it (a flat top), else null.
 */
export function saturationLevel(header, data) {
  const v = header?.get?.('SATURATE') ?? header?.get?.('SATLEVEL');
  if (typeof v === 'number' && v > 0) return v;
  if (!data) return null;
  let max = -Infinity, k = 0;
  for (const x of data) { if (x > max) { max = x; k = 1; } else if (x === max) k++; }
  return k >= 10 ? max : null;
}

/** The median of the first n values of a scratch array (it is reordered). */
function medianOf(a, n) {
  if (n === 0) return NaN;
  const k = n >> 1;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break;
  }
  if (n % 2) return a[k];
  // Even count: the mean of the two middle values (the lower one is the largest of the lower half)
  let lower = -Infinity;
  for (let i = 0; i < k; i++) if (a[i] > lower) lower = a[i];
  return (lower + a[k]) / 2;
}

/**
 * The median of the (2r+1)² square around (x, y), using only finite values
 * (and, with a mask, only unmasked pixels); NaN when there are none.
 */
function boxMedian(data, w, h, x, y, r, scratch, mask = null) {
  let n = 0;
  const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r), x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
  for (let yy = y0; yy <= y1; yy++) {
    const row = yy * w;
    for (let xx = x0; xx <= x1; xx++) {
      const v = data[row + xx];
      if (v === v && !(mask && mask[row + xx])) scratch[n++] = v;
    }
  }
  return medianOf(scratch, n);
}

/** A (2r+1)² median filter of the whole image. */
export function medianImage(data, w, h, r) {
  const out = pixelsLike(data, w * h); // (the image's precision)
  const scratch = new Float64Array((2 * r + 1) ** 2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = boxMedian(data, w, h, x, y, r, scratch);
  return out;
}

/**
 * L⁺: the Laplacian of the image subsampled 2 × 2, negative values set to 0,
 * block-averaged back. For the four subpixels of pixel (x, y), the kernel
 * reaches the pixel itself twice and one horizontal and one vertical
 * neighbor, so each subpixel's value is ¼(2I − I_h − I_v). Neighbors outside
 * the image or blank count as the pixel itself.
 */
export function laplacianPlus(data, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, c = data[i];
      if (c !== c) continue;
      const nb = (xx, yy) => {
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) return c;
        const v = data[yy * w + xx];
        return v === v ? v : c;
      };
      const l = nb(x - 1, y), r = nb(x + 1, y), d = nb(x, y - 1), u = nb(x, y + 1);
      const s = Math.max(0, 2 * c - l - d) + Math.max(0, 2 * c - r - d) + Math.max(0, 2 * c - l - u) + Math.max(0, 2 * c - r - u);
      out[i] = s / 16;
    }
  }
  return out;
}

/** The number of 8-connected groups of masked pixels. */
export function countGroups(mask, w, h) {
  const seen = new Uint8Array(w * h);
  let groups = 0;
  const stack = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue;
    groups++;
    seen[i] = 1; stack.push(i);
    while (stack.length) {
      const p = stack.pop(), px = p % w, py = (p - px) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx, yy = py + dy;
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
        const q = yy * w + xx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
  }
  return groups;
}

/**
 * The 8-connected groups of masked pixels, for marking them on the image:
 * [{x, y, r, n}], each group's center (0-based pixels), the radius that
 * covers its pixels from that center, and its number of pixels. At most
 * `limit` groups are listed (the largest first when there are more).
 */
export function groupCenters(mask, w, h, limit = Infinity) {
  const seen = new Uint8Array(w * h);
  const out = [];
  const stack = [], pts = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue;
    seen[i] = 1; stack.push(i); pts.length = 0;
    let sx = 0, sy = 0;
    while (stack.length) {
      const p = stack.pop(), px = p % w, py = (p - px) / w;
      pts.push(p); sx += px; sy += py;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx, yy = py + dy;
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
        const q = yy * w + xx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    const n = pts.length, cx = sx / n, cy = sy / n;
    let r2 = 0;
    for (const p of pts) { const px = p % w, py = (p - px) / w; r2 = Math.max(r2, (px - cx) ** 2 + (py - cy) ** 2); }
    out.push({ x: cx, y: cy, r: Math.sqrt(r2) + 0.5, n });
  }
  if (out.length > limit) { out.sort((a, b) => b.n - a.n); out.length = limit; }
  return out;
}

/** The value of L⁺ at one pixel (see laplacianPlus). */
function lpAt(data, w, h, i) {
  const c = data[i];
  if (c !== c) return 0;
  const x = i % w, y = (i - x) / w;
  const nb = (xx, yy) => {
    if (xx < 0 || xx >= w || yy < 0 || yy >= h) return c;
    const v = data[yy * w + xx];
    return v === v ? v : c;
  };
  const l = nb(x - 1, y), r = nb(x + 1, y), d = nb(x, y - 1), u = nb(x, y + 1);
  return (Math.max(0, 2 * c - l - d) + Math.max(0, 2 * c - r - d) + Math.max(0, 2 * c - l - u) + Math.max(0, 2 * c - r - u)) / 16;
}

/** A low value of the image (its 0.1% point, from a sample), for a floor under the noise. */
function lowLevel(data) {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const sample = [];
  for (let i = 0; i < data.length; i += step) { const v = data[i]; if (v === v) sample.push(v); }
  if (!sample.length) return 0;
  sample.sort((a, b) => a - b);
  return sample[Math.floor(sample.length * 0.001)];
}

/**
 * Find and remove cosmic rays.
 *
 * Everything is worked out only where it can matter: a pixel can pass
 * S′ > σ_lim only if L⁺ > 2σ_lim·N, and N is never below the noise of the
 * image's lowest level, so only pixels with L⁺ above that are examined
 * (cosmic rays, star cores, sharp edges), with the medians computed around
 * them. A pass after the first looks only within 6 pixels of the pixels the
 * previous pass replaced, since nothing else has changed. The result is the
 * same as computing every image in full.
 *
 * @param {ArrayLike<number>} data  one image plane (row-major), in ADU with its sky
 * @param {number} w
 * @param {number} h
 * @param {Partial<typeof COSMIC_DEFAULTS>} [opts]
 * @returns {{data: Float32Array, mask: Uint8Array, pixels: number, groups: number, iterations: number, perIteration: number[], saturatedStars: number}}
 *   the cleaned image, the mask of replaced pixels (1), how many pixels and groups, the pixels each pass found,
 *   and how many saturated stars were left alone (opts.saturation; see saturatedStars)
 */
export function laCosmic(data, w, h, opts = {}) {
  const o = { ...COSMIC_DEFAULTS };
  for (const [k, v] of Object.entries(opts)) if (v != null && Number.isFinite(Number(v))) o[k] = Number(v);
  const g = o.gain > 0 ? o.gain : 1, rn2 = Math.max(0, o.readNoise) ** 2;
  const n = w * h;
  const img = pixelArray(data).from(data); // (64-bit values stay 64-bit)
  const mask = new Uint8Array(n);
  const s5 = new Float64Array(25), s7 = new Float64Array(49);
  const perIteration = [];
  const noiseOf = (level) => Math.max(Math.sqrt(Math.max(0, g * (level === level ? level : 0)) + rn2) / g, 1e-6);
  const floor = noiseOf(Math.min(lowLevel(img), Infinity));
  const sat = o.saturation > 0 ? saturatedStars(img, w, h, o.saturation, noiseOf) : null;
  const keep = sat?.keep; // saturated stars, never taken for cosmic rays
  let region = null; // pixels to examine (null: all)
  let masked = [];   // every pixel replaced so far

  for (let it = 0; it < Math.max(1, Math.round(o.iterations)); it++) {
    const lpC = new Map(), sC = new Map(), spC = new Map(), m3C = new Map();
    const lp = (i) => { let v = lpC.get(i); if (v === undefined) { v = lpAt(img, w, h, i); lpC.set(i, v); } return v; };
    const S = (i) => {
      let v = sC.get(i);
      if (v === undefined) {
        const x = i % w;
        v = img[i] === img[i] ? lp(i) / (2 * noiseOf(boxMedian(img, w, h, x, (i - x) / w, 2, s5))) : 0;
        sC.set(i, v);
      }
      return v;
    };
    const s25 = new Float64Array(25);
    const sPrime = (i) => {
      let v = spC.get(i);
      if (v === undefined) {
        const x = i % w, y = (i - x) / w;
        let k = 0;
        for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) s25[k++] = S(yy * w + xx);
        v = S(i) - medianOf(s25, k);
        spC.set(i, v);
      }
      return v;
    };
    const m3At = (x, y) => { const i = y * w + x; let v = m3C.get(i); if (v === undefined) { v = boxMedian(img, w, h, x, y, 1, s5); m3C.set(i, v); } return v; };

    // L⁺ / F > f_lim, with the fine-structure image F = M₃(I) − M₇(M₃(I)) at this pixel
    const sharperThanStars = (i) => {
      const x = i % w, y = (i - x) / w;
      let k = 0;
      for (let yy = Math.max(0, y - 3); yy <= Math.min(h - 1, y + 3); yy++) {
        for (let xx = Math.max(0, x - 3); xx <= Math.min(w - 1, x + 3); xx++) { const v = m3At(xx, yy); if (v === v) s7[k++] = v; }
      }
      const F = Math.max(m3At(x, y) - medianOf(s7, k), 0.01);
      return lp(i) / F > o.objLim;
    };
    const found = new Uint8Array(n);
    const foundList = [];
    const test = (i) => {
      if (mask[i] || found[i] || img[i] !== img[i] || keep?.[i]) return;
      if (lp(i) <= 2 * o.sigClip * floor || S(i) <= o.sigClip || sPrime(i) <= o.sigClip) return;
      if (sharperThanStars(i)) { found[i] = 1; foundList.push(i); }
    };
    if (region) for (const i of region) test(i);
    else for (let i = 0; i < n; i++) {
      // the cheap test first, inline, before anything is cached
      if (!mask[i] && lpAt(img, w, h, i) > 2 * o.sigClip * floor) test(i);
    }
    // Neighbors of every cosmic-ray pixel: first at the full limit, then at σ_frac · σ_lim
    for (const limit of [o.sigClip, o.sigFrac * o.sigClip]) {
      const seeds = masked.concat(foundList), add = [];
      const seen = new Set();
      for (const p of seeds) {
        const px = p % w, py = (p - px) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = px + dx, yy = py + dy;
          if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
          const q = yy * w + xx;
          if (mask[q] || found[q] || seen.has(q) || keep?.[q]) continue;
          seen.add(q);
          // (the contrast test too, so a cosmic ray that lands on a star doesn't take the star's core with it)
          if (img[q] === img[q] && sPrime(q) > limit && sharperThanStars(q)) add.push(q);
        }
      }
      for (const q of add) { found[q] = 1; foundList.push(q); }
    }
    perIteration.push(foundList.length);
    if (!foundList.length) break;
    for (const i of foundList) mask[i] = 1;
    masked = masked.concat(foundList);
    // Replace every cosmic-ray pixel by the median of the good pixels around it (5 × 5, else 7 × 7)
    const values = masked.map((i) => {
      const x = i % w, y = (i - x) / w;
      let v = boxMedian(img, w, h, x, y, 2, s5, mask);
      if (v !== v) v = boxMedian(img, w, h, x, y, 3, s7, mask);
      return v;
    });
    masked.forEach((i, k) => { if (values[k] === values[k]) img[i] = values[k]; });
    // The next pass looks within 6 pixels of what changed
    const near = new Set();
    for (const p of foundList) {
      const px = p % w, py = (p - px) / w;
      for (let yy = Math.max(0, py - 6); yy <= Math.min(h - 1, py + 6); yy++) for (let xx = Math.max(0, px - 6); xx <= Math.min(w - 1, px + 6); xx++) near.add(yy * w + xx);
    }
    region = near;
  }
  return { data: img, mask, pixels: masked.length, groups: countGroups(mask, w, h), iterations: perIteration.length, perIteration, saturatedStars: sat?.stars ?? 0 };
}

/** The gain (e⁻/ADU) and read noise (e⁻) a FITS header gives, or null for each it doesn't. */
export function headerNoise(header) {
  const first = (keys) => {
    for (const k of keys) {
      const v = Number(header?.get?.(k));
      if (header?.has?.(k) && Number.isFinite(v) && v > 0) return v;
    }
    return null;
  };
  return {
    gain: first(['GAIN', 'EGAIN', 'CCDGAIN', 'GAIN_E', 'ATODGAIN']),
    readNoise: first(['RDNOISE', 'READNOIS', 'READNOISE', 'READNOI', 'RON', 'RDNOISE1', 'READ_NOI']),
  };
}


// ------------------------------------------------------------ comparing images (Newberry 2012)

export const COMPARE_DEFAULTS = Object.freeze({
  sigma: 4,         // p: a value more than p·σ above the median of the others is a cosmic ray
  tolerance: 0.2,   // f: brightness differences allowed between images in bright pixels (seeing), as a fraction of the signal
  cycles: 3,        // at most this many values removed at each pixel
  sigFrac: 0.5,     // neighbors of a cosmic ray are tested at this fraction of p
  gain: 1,          // e⁻/ADU, for the photon noise of bright pixels
});

/** Median of v[0..n) (reordered); the mean of the two middle values for even n. */
function medianN(v, n) {
  return medianOf(v, n);
}

/**
 * The scale factors Fk of Newberry (2012): each image's clipped median over
 * its central 10% × 10%, compared with the first image's, so that Fk·Vk is on
 * the first image's scale.
 * @param {number[]} centralMedians  the clipped median of each image's central region
 */
export function scaleFactors(centralMedians) {
  const ref = centralMedians[0];
  return centralMedians.map((m) => (Number.isFinite(m) && m !== 0 && Number.isFinite(ref) ? ref / m : 1));
}

/** The clipped median of a set of values (3σ about the median, σ from the MAD, three times), or NaN. */
export function clippedMedian(values) {
  let v = Array.from(values).filter(Number.isFinite);
  for (let it = 0; it < 3 && v.length > 2; it++) {
    const s = v.slice().sort((p, q) => p - q);
    const m = s.length & 1 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    const dev = s.map((x) => Math.abs(x - m)).sort((p, q) => p - q);
    const sig = 1.4826 * (dev.length & 1 ? dev[dev.length >> 1] : (dev[dev.length / 2 - 1] + dev[dev.length / 2]) / 2);
    if (!(sig > 0)) break;
    const kept = v.filter((x) => Math.abs(x - m) <= 3 * sig);
    if (kept.length === v.length) break;
    v = kept;
  }
  if (!v.length) return NaN;
  const s = v.sort((p, q) => p - q);
  return s.length & 1 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/**
 * Find and replace cosmic rays and satellite trails by comparing images of
 * the same field (Newberry 2012, unpublished; the method of Mira for Windows; ported from Mira MX),
 * keeping every image separate. The images must line up pixel for pixel.
 *
 * At each pixel i, the values of the n images are put on one scale,
 * u = a_k·V_k,i + b_k (a scale F_k, and with Mira's addition a sky offset).
 * The median m and spread σ of the sample are found; the largest value, if
 * it lies more than p·σ ABOVE m, is a cosmic ray: it is removed, and the
 * median of the rest, put back on image k's scale ((m − b_k)/a_k), replaces
 * it. This repeats, up to `cycles` times. Only values above the median are
 * removed, since a cosmic ray only adds charge.
 *
 * Mira's additions: σ is never less than a noise model — the images' sky
 * noise, the photon noise of the signal above the sky, and a tolerance f times
 * the brightest signal within 2 pixels, for brightness differences between
 * images: better seeing makes a star's core brighter, worse seeing its wings,
 * and neither should be taken for a cosmic ray; a sky offset
 * in the normalization; and the pixels next to a cosmic ray are tested again
 * at a lower limit (sigFrac · p) to catch its fainter edges.
 *
 * The images are read a band of rows at a time, so a long series of large
 * images never has to be in memory at once.
 *
 * @param {{width: number, height: number, read: (y0: number, y1: number) => Promise<ArrayLike<number>>}[]} sources
 * @param {Object} opts
 * @param {number[]} [opts.a]  scale of each image (default 1)
 * @param {number[]} [opts.b]  offset of each image (default 0)
 * @param {number} [opts.sky]  the sky level on the common scale
 * @param {number|number[]} [opts.skyNoise]  the sky noise of one value on the common scale: of each
 *   image (an image noisier than the others is judged by its own noise), or one for all
 * @param {number} [opts.sigma] p
 * @param {number} [opts.tolerance] f
 * @param {number} [opts.cycles]
 * @param {number} [opts.sigFrac]
 * @param {number} [opts.gain]
 * @param {number} [opts.rows]  rows per band
 * @param {(k: number, y0: number, rows: Float32Array, mask: Uint8Array) => void|Promise<void>} opts.onStrip  each image's cleaned band, in order
 * @param {(done: number) => void|Promise<void>} [opts.onProgress]
 * @param {() => boolean} [opts.canceled]
 * @returns {Promise<{pixels: number[], width: number, height: number}>}  pixels replaced in each image
 */
export async function compareCosmic(sources, opts = {}) {
  const n = sources.length;
  if (n < 3) throw new Error('Comparing needs at least 3 images.');
  const { width: W, height: H } = sources[0];
  for (const s of sources) if (s.width !== W || s.height !== H) throw new Error(`The images aren't all ${W} × ${H}.`);
  const o = { ...COMPARE_DEFAULTS };
  for (const k of Object.keys(COMPARE_DEFAULTS)) if (opts[k] != null && Number.isFinite(Number(opts[k]))) o[k] = Number(opts[k]);
  const a = opts.a ?? new Array(n).fill(1), b = opts.b ?? new Array(n).fill(0);
  const sky = Number.isFinite(opts.sky) ? opts.sky : 0;
  const sn = Array.isArray(opts.skyNoise) ? opts.skyNoise : new Array(n).fill(opts.skyNoise);
  const skyNoise = sn.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  const gain = o.gain > 0 ? o.gain : 1;
  const rows = Math.max(1, opts.rows || Math.floor(48e6 / (W * (n * 6 + 12))));
  const pixels = new Array(n).fill(0);
  const v = new Float64Array(n), idx = new Int32Array(n), work = new Float64Array(n);
  // The noise expected of image k's value where the median is m: its own sky noise, the photon noise
  // of the signal above the sky (on the common scale), and the tolerance, a fraction of the brightest
  // signal nearby (seeing changes move light between a star's core and wings)
  const noiseAt = (k, m, peak) => {
    const signal = Math.max(0, m - sky);
    return Math.sqrt(skyNoise[k] * skyNoise[k] + signal * a[k] / gain + (o.tolerance * Math.max(signal, peak)) ** 2);
  };
  const spread = (vals, cnt, m) => {
    for (let j = 0; j < cnt; j++) work[j] = Math.abs(vals[j] - m);
    return 1.4826 * medianN(work, cnt);
  };

  for (let y0 = 0; y0 < H; y0 += rows) {
    if (opts.canceled?.()) break;
    const y1 = Math.min(H, y0 + rows);
    // Three rows more on each side: for the brightest signal nearby (±2) at the neighbors tested (±1)
    const e0 = Math.max(0, y0 - 3), e1 = Math.min(H, y1 + 3);
    const len = (e1 - e0) * W, EH = e1 - e0;
    const bands = [];
    for (const s of sources) { const r = await s.read(e0, e1); bands.push(pixelArray(r).from(r)); } // (each file's precision)
    const flag = new Uint8Array(len * n);  // flag[k·len + i]
    const med = new (widest(...bands))(len), spr = new Float32Array(len); // median and spread of the values kept (the median in 64 bits for 64-bit files)
    // The median of all the values at each pixel, and the brightest of those within 2 pixels (above the sky)
    const m0 = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      let cnt = 0;
      for (let k = 0; k < n; k++) { const x = bands[k][i]; if (x === x && x !== Infinity && x !== -Infinity) work[cnt++] = a[k] * x + b[k]; }
      m0[i] = cnt ? medianN(work, cnt) - sky : 0;
    }
    const peak = new Float32Array(len);
    for (let y = 0; y < EH; y++) for (let x = 0; x < W; x++) {
      let p = 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(EH - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(W - 1, x + 2); xx++) { const v2 = m0[yy * W + xx]; if (v2 > p) p = v2; }
      peak[y * W + x] = p;
    }
    for (let i = 0; i < len; i++) {
      let cnt = 0;
      for (let k = 0; k < n; k++) {
        const x = bands[k][i];
        if (x === x && x !== Infinity && x !== -Infinity) { v[cnt] = a[k] * x + b[k]; idx[cnt] = k; cnt++; }
      }
      if (cnt < 3) { med[i] = NaN; spr[i] = NaN; continue; }
      let m = 0, sp = 0;
      for (let cyc = 0; ; cyc++) {
        for (let j = 0; j < cnt; j++) work[j] = v[j];
        m = medianN(work, cnt);
        sp = spread(v, cnt, m);
        if (cyc >= o.cycles || cnt <= 2) break;
        // the value furthest above the median for its own image's noise, if more than p·σ above it
        let jmax = -1, best = 0;
        for (let j = 0; j < cnt; j++) {
          const z = (v[j] - m) / Math.max(sp, noiseAt(idx[j], m, peak[i]));
          if (z > best) { best = z; jmax = j; }
        }
        if (!(best > o.sigma)) break;
        flag[idx[jmax] * len + i] = 1;
        v[jmax] = v[cnt - 1]; idx[jmax] = idx[cnt - 1]; cnt--;
      }
      med[i] = m; spr[i] = sp;
    }
    // Neighbors of cosmic-ray pixels, in the same image, at the lower limit
    const lim = o.sigFrac * o.sigma;
    for (let k = 0; k < n; k++) {
      const base = k * len, add = [];
      for (let i = 0; i < len; i++) {
        if (!flag[base + i]) continue;
        const x = i % W, y = (i - x) / W;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || xx >= W || yy < 0 || yy >= EH) continue;
          const q = yy * W + xx;
          if (flag[base + q] || !(med[q] === med[q])) continue;
          const u = a[k] * bands[k][q] + b[k];
          if (u > med[q] + lim * Math.max(spr[q], noiseAt(k, med[q], peak[q]))) add.push(q);
        }
      }
      for (const q of add) flag[base + q] = 1;
    }
    // The cleaned band of each image: flagged values replaced by the median of the others, on its own scale
    const inner0 = (y0 - e0) * W, innerLen = (y1 - y0) * W;
    for (let k = 0; k < n; k++) {
      const out = bands[k].slice(inner0, inner0 + innerLen);
      const mask = new Uint8Array(innerLen);
      for (let j = 0; j < innerLen; j++) {
        const i = inner0 + j;
        if (!flag[k * len + i] || !(med[i] === med[i])) continue;
        out[j] = (med[i] - b[k]) / a[k];
        mask[j] = 1;
        pixels[k]++;
      }
      await opts.onStrip(k, y0, out, mask);
    }
    bands.length = 0;
    if (opts.onProgress) await opts.onProgress(y1 / H);
  }
  return { pixels, width: W, height: H };
}

/** A source for compareCosmic from data in memory. */
export function arraySource(data, width, height) {
  return { width, height, read: async (y0, y1) => data.subarray(y0 * width, y1 * width) };
}
