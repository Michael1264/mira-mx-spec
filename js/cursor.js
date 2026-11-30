/**
 * Plot cursor: a crosshair drawn in a chosen color (the same code as Mira
 * MX's image cursor). The dashed line and ring that mark the point
 * under the cursor on the plot use the same color.
 *
 * The browser's built-in crosshair can't be recolored, so the cursor is an SVG
 * image used through CSS (`cursor: url(...) x y, crosshair`). It has a small gap
 * in the middle so the pixel under the cursor stays visible, and a dark outline
 * so it reads on both bright and dark parts of an image.
 */

export const CURSOR_PRESETS = [
  { color: '#7fb4ff', label: 'Blue' },
  { color: '#3dff7a', label: 'Green' },
  { color: '#ffffff', label: 'White' },
  { color: '#ffe14d', label: 'Yellow' },
  { color: '#3de0ff', label: 'Cyan' },
  { color: '#ff5a5a', label: 'Red' },
  { color: '#ff5cf0', label: 'Magenta' },
];

export const DEFAULT_CURSOR_COLOR = CURSOR_PRESETS[0].color;

const SIZE = 32; // CSS pixels; browsers accept cursor images up to 128 px, 32 is the safe size
const HOT = 16; // hotspot (center)
const GAP = 4; // empty radius around the center

/** Normalize a color to #rrggbb, or null if it isn't one. */
export function normalizeColor(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return null;
}

/**
 * SVG markup of the crosshair in a color; with zoom, a magnifying glass with a
 * + in its lower right corner (the Expand cursor). With `tag` (a letter), a
 * small badge in the lower-right corner names the tool a click goes to, as in
 * Mira MX; the badge takes the place of the magnifying glass. With ADJUST_TAG,
 * the badge is a half-filled circle instead of a letter: Mouse adjust is on.
 */
export function cursorSvg(color, { zoom = false, tag = '' } = {}) {
  const c = normalizeColor(color) ?? DEFAULT_CURSOR_COLOR;
  const m = HOT + 0.5; // center of the hotspot pixel
  const arms = [
    [m, 1, m, m - GAP], [m, m + GAP, m, SIZE - 1], // vertical
    [1, m, m - GAP, m], [m + GAP, m, SIZE - 1, m], // horizontal
  ].map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`
    + `<path d="${arms}" stroke="#000" stroke-opacity="0.7" stroke-width="3.5" stroke-linecap="round" fill="none"/>`
    + `<path d="${arms}" stroke="${c}" stroke-width="1.5" stroke-linecap="round" fill="none"/>`
    + `<circle cx="${m}" cy="${m}" r="0.9" fill="${c}" stroke="#000" stroke-opacity="0.7" stroke-width="0.8"/>`
    + (tag === ADJUST_TAG ? adjustBadge(c) : tag ? badge(c, tag) : zoom ? magnifier(c) : '')
    + '</svg>';
}

/** A small magnifying glass with a +, in the empty lower right quarter of the crosshair. */
function magnifier(c) {
  const lens = '<circle cx="24.4" cy="24.4" r="3.9" fill="none"/>';
  const rest = 'M27.3 27.3L30.8 30.8M24.4 22.6V26.2M22.6 24.4H26.2';
  return `<g stroke="#000" stroke-opacity="0.7" stroke-width="3.2" stroke-linecap="round" fill="none">${lens}<path d="${rest}"/></g>`
    + `<g stroke="${c}" stroke-width="1.4" stroke-linecap="round" fill="none">${lens}<path d="${rest}"/></g>`;
}

const escapeXml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

/**
 * The badge of a tagged cursor (Mira MX's): the tag in the cursor's color on a
 * dark rounded box, in the lower-right corner, clear of the arms.
 */
function badge(c, tag) {
  const t = String(tag).slice(0, 2);
  const w = t.length > 1 ? 13 : 10, x = SIZE - 0.5 - w, y = 19.5;
  return `<rect x="${x}" y="${y}" width="${w}" height="11.5" rx="2.5" fill="#000" fill-opacity="0.78" stroke="${c}" stroke-opacity="0.55" stroke-width="0.8"/>`
    + `<text x="${x + w / 2}" y="${y + 9}" text-anchor="middle" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="${t.length > 1 ? 8 : 9.5}" font-weight="700" fill="${c}">${escapeXml(t)}</text>`;
}

/** The tag for Mouse adjust: its badge is a small half-filled circle (contrast and brightness), as in Mira MX. */
export const ADJUST_TAG = 'adjust';

/** The half-filled circle, outlined in black like the arms, centered on (x, y). */
function halfCircle(c, x, y, r) {
  const half = `M${x} ${y - r}A${r} ${r} 0 0 0 ${x} ${y + r}Z`;
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="#000" stroke-opacity="0.7" stroke-width="2.6"/>`
    + `<path d="${half}" fill="${c}"/>`
    + `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${c}" stroke-width="1.1"/>`;
}

/** The Mouse adjust badge of the cursor: the half-filled circle on the dark rounded box of the letter badges. */
function adjustBadge(c) {
  const w = 11, h = 11.5, x = SIZE - 0.5 - w, y = 19.5;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2.5" fill="#000" fill-opacity="0.78" stroke="${c}" stroke-opacity="0.55" stroke-width="0.8"/>`
    + halfCircle(c, x + w / 2, y + h / 2, 3.4);
}

/** SVG of the Mouse adjust badge alone (12 x 12), for the badge beside the Mouse adjust control. */
export function adjustBadgeSvg(color) {
  const c = normalizeColor(color) ?? DEFAULT_CURSOR_COLOR;
  return '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12">'
    + `<rect x="0.5" y="0.5" width="11" height="11" rx="2.5" fill="#000" fill-opacity="0.85" stroke="${c}" stroke-opacity="0.8" stroke-width="0.8"/>`
    + halfCircle(c, 6, 6, 3.4)
    + '</svg>';
}

/** CSS `cursor` value for the crosshair (with a tool's badge when `tag` is given), falling back to the system crosshair. */
export function cursorCss(color, { zoom = false, tag = '' } = {}) {
  const uri = `data:image/svg+xml,${encodeURIComponent(cursorSvg(color, { zoom, tag }))}`;
  return `url("${uri}") ${HOT} ${HOT}, ${zoom ? 'zoom-in' : tag === ADJUST_TAG ? 'move' : 'crosshair'}`;
}
