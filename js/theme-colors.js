/**
 * Colors drawn on the plots' background: the series colors were chosen to show on the dark theme's near-black
 * plots, and the lighter ones (amber, light green, pale blue) are faint on the light theme's white. In the light
 * theme, onPlot() darkens a light color to a lightness of 42%, keeping its hue and saturation. No DOM needed
 * for darken(); onPlot() reads the theme from the root element.
 */

/** A color ('#rgb', '#rrggbb', 'rgb()' or 'rgba()') as [r, g, b, a] in 0–255 (a in 0–1), or null. */
export function parseColor(c) {
  const s = String(c ?? '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [...m[1]].map((h) => parseInt(h + h, 16)).concat(1);
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(m[2] ? parseInt(m[2], 16) / 255 : 1);
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(s);
  if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4]];
  return null;
}

/** A color with its HSL lightness lowered to at most `maxL` (0–1); colors that can't be read are returned as they are. */
export function darken(c, maxL = 0.42) {
  const p = parseColor(c);
  if (!p) return c;
  const [r, g, b] = p.slice(0, 3).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (l <= maxL) return c;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  // back to RGB at the new lightness
  const L = maxL, C = (1 - Math.abs(2 * L - 1)) * Math.min(1, s), X = C * (1 - Math.abs(((h / 60) % 2) - 1)), m0 = L - C / 2;
  const [r1, g1, b1] = h < 60 ? [C, X, 0] : h < 120 ? [X, C, 0] : h < 180 ? [0, C, X] : h < 240 ? [0, X, C] : h < 300 ? [X, 0, C] : [C, 0, X];
  const to = (v) => Math.round((v + m0) * 255);
  return p[3] < 1 ? `rgba(${to(r1)}, ${to(g1)}, ${to(b1)}, ${p[3]})` : `rgb(${to(r1)}, ${to(g1)}, ${to(b1)})`;
}

/** Whether the window shows the light theme. */
export const lightTheme = () => typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'light';

/** A color's relative luminance (WCAG: 0 black, 1 white), or null if it can't be read. */
export function luminance(c) {
  const p = parseColor(c);
  if (!p) return null;
  const lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]);
}

/**
 * A color made dark enough to read on white: the lightest version of it (lower HSL lightness, the same hue and
 * saturation) whose relative luminance is at most `maxLum` (0.2: about 4:1 against white). HSL lightness alone
 * misjudges it (a 42% green is still bright, a 42% blue already dark), so the luminance decides.
 */
export function inkOnWhite(c, maxLum = 0.2) {
  const lum = luminance(c);
  if (lum == null || lum <= maxLum) return c;
  // The lightest version (in steps of 2% lightness) whose luminance is within the limit
  for (let L = 0.9; L >= 0.1; L -= 0.02) {
    const out = darken(c, L);
    if ((luminance(out) ?? 0) <= maxLum) return out;
  }
  return darken(c, 0.1);
}

/** A series color as drawn on a plot: made dark enough to read on white in the light theme (maxLum: a fainter limit for background marks). */
export const onPlot = (c, maxLum = 0.2) => (lightTheme() ? inkOnWhite(c, maxLum) : c);

/**
 * A pixel of a graph drawn on a dark background, as it would be on white (Print's White background): grays (the
 * background, grid and lettering) have their lightness turned over, so near-black becomes white and light gray text
 * dark gray; colored pixels (the data, color maps) keep their hue and are darkened only when too light to show on
 * white. Returns [r, g, b] in 0–255.
 */
export function onWhitePixel(r, g, b) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < 0.3 || d < 0.12) {
    // a gray: lightness turned over (the dark theme's #0b0e14 background becomes white), a touch of its tint kept
    const L = Math.min(1, (1 - l) * 1.07);
    const v = (c) => Math.round(Math.max(0, Math.min(255, (L + (c - l) * 0.3) * 255)));
    return [v(R), v(G), v(B)];
  }
  if (l <= 0.55) return [r, g, b];
  const out = parseColor(darken(`rgb(${r}, ${g}, ${b})`, 0.48));
  return out ? out.slice(0, 3) : [r, g, b];
}

/** Whether a canvas's background (its corners) is dark: then White background turns it over. */
export function darkBackground(data, width, height) {
  let sum = 0, n = 0;
  for (const [x, y] of [[1, 1], [width - 2, 1], [1, height - 2], [width - 2, height - 2]]) {
    const i = (Math.max(0, y) * width + Math.max(0, x)) * 4;
    if (data[i + 3] === 0) continue;
    sum += (data[i] + data[i + 1] + data[i + 2]) / 3; n++;
  }
  return n > 0 && sum / n < 110;
}
