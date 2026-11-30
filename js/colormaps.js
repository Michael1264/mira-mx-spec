/**
 * Color maps as 256-entry RGB lookup tables.
 *
 * To add a color map, add an entry to COLORMAPS with either `stops`
 * (evenly spaced hex colors, or [position, '#rrggbb'] pairs) or a `fn(t)`
 * returning [r, g, b] in 0-255. It appears in the UI automatically.
 */

export const COLORMAPS = {
  gray: { label: 'Gray', stops: ['#000000', '#ffffff'] },
  heat: { label: 'Heat', stops: [[0, '#000000'], [0.34, '#e60000'], [0.65, '#ffd200'], [1, '#ffffff']] },
  cool: { label: 'Cool', stops: [[0, '#000000'], [0.4, '#003caa'], [0.75, '#64beff'], [1, '#ffffff']] },
  viridis: {
    label: 'Viridis',
    stops: ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'],
  },
  inferno: {
    label: 'Inferno',
    stops: ['#000004', '#1b0c41', '#4a0c6b', '#781c6d', '#a52c60', '#cf4446', '#ed6925', '#fb9b06', '#f7d13d', '#fcffa4'],
  },
  turbo: {
    label: 'Turbo',
    stops: ['#30123b', '#4145ab', '#4675ed', '#39a2fc', '#1bcfd4', '#24eca6', '#61fc6c', '#a4fc3b',
      '#d1e834', '#f3c63a', '#fe9b2d', '#f36315', '#d93806', '#b11901', '#7a0403'],
  },
  cubehelix: {
    label: 'Cubehelix',
    // Green (1985), default parameters: start 0.5, rotations -1.5, hue 1, gamma 1
    fn(t) {
      const a = (1 * t * (1 - t)) / 2;
      const phi = 2 * Math.PI * (0.5 / 3 + -1.5 * t);
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      return [
        255 * (t + a * (-0.14861 * c + 1.78277 * s)),
        255 * (t + a * (-0.29227 * c - 0.90649 * s)),
        255 * (t + a * (1.97294 * c)),
      ];
    },
  },
};

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const cache = new Map();

/**
 * @param {string} name   Key of COLORMAPS
 * @param {boolean} [invert=false]
 * @returns {Uint8ClampedArray} 256 × [r, g, b]
 */
export function getColormapLUT(name, invert = false) {
  const key = `${name}:${invert}`;
  if (cache.has(key)) return cache.get(key);

  const cmap = COLORMAPS[name] ?? COLORMAPS.gray;
  const lut = new Uint8ClampedArray(256 * 3);

  if (cmap.fn) {
    for (let i = 0; i < 256; i++) lut.set(cmap.fn(i / 255), i * 3);
  } else {
    const stops = cmap.stops.map((s, i, arr) =>
      Array.isArray(s) ? [s[0], hexToRgb(s[1])] : [i / (arr.length - 1), hexToRgb(s)]);
    let j = 0;
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
      const [t0, c0] = stops[j];
      const [t1, c1] = stops[j + 1];
      const f = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0;
      for (let k = 0; k < 3; k++) lut[i * 3 + k] = c0[k] + (c1[k] - c0[k]) * f;
    }
  }

  if (invert) {
    const inv = new Uint8ClampedArray(lut.length);
    for (let i = 0; i < 256; i++) inv.set(lut.subarray((255 - i) * 3, (255 - i) * 3 + 3), i * 3);
    cache.set(key, inv);
    return inv;
  }
  cache.set(key, lut);
  return lut;
}

/** Contrast and brightness ranges offered in the UI (1 and 0 leave the color map unchanged). */
export const CONTRAST_RANGE = [0, 10];
export const BRIGHTNESS_RANGE = [-1, 1];

/**
 * Where a position on the color map (0–1) lands after contrast and
 * brightness: contrast stretches the map about its middle, brightness
 * slides it (positive is brighter). Works like DS9's contrast and bias.
 */
export function adjustColorPosition(t, contrast = 1, brightness = 0) {
  const u = (t - 0.5) * contrast + 0.5 + brightness;
  return u < 0 ? 0 : u > 1 ? 1 : u;
}

const adjustedCache = new Map();

/**
 * Color map with contrast and brightness applied: entry i holds the color
 * that position i/255 maps to.
 * @returns {Uint8ClampedArray} 256 × [r, g, b]
 */
export function getDisplayLUT(name, invert = false, contrast = 1, brightness = 0) {
  const base = getColormapLUT(name, invert);
  if (contrast === 1 && brightness === 0) return base;
  const key = `${name}:${invert}:${contrast}:${brightness}`;
  const hit = adjustedCache.get(key);
  if (hit) return hit;
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const j = Math.round(adjustColorPosition(i / 255, contrast, brightness) * 255) * 3;
    lut[i * 3] = base[j]; lut[i * 3 + 1] = base[j + 1]; lut[i * 3 + 2] = base[j + 2];
  }
  if (adjustedCache.size > 64) adjustedCache.clear(); // dragging a slider makes many
  adjustedCache.set(key, lut);
  return lut;
}

/** Paint a horizontal preview strip of a color map into a canvas. */
export function drawColormapBar(canvas, name, invert = false, contrast = 1, brightness = 0) {
  const lut = getDisplayLUT(name, invert, contrast, brightness);
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const img = ctx.createImageData(w, h);
  for (let x = 0; x < w; x++) {
    const c = Math.round((x / Math.max(1, w - 1)) * 255) * 3;
    for (let y = 0; y < h; y++) {
      const o = (y * w + x) * 4;
      img.data[o] = lut[c];
      img.data[o + 1] = lut[c + 1];
      img.data[o + 2] = lut[c + 2];
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}
