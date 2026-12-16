/**
 * Printing: a sheet with the plot (and the 2-D frame when it is shown), the
 * spectrum's details, and the line measurements, filled in just before the
 * browser's Print dialog opens. The page itself is hidden while printing
 * (css/style.css, @media print), so only the sheet is printed.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * A color made dark enough to print on white paper: its hue and saturation
 * kept, its lightness at most `maxL` (0–1). Colors that are not #rgb, #rrggbb,
 * or rgb()/rgba() are returned as they are. White becomes black.
 * @param {string} color @param {number} [maxL] @returns {string}
 */
export function inkColor(color, maxL = 0.42) {
  if (typeof color !== 'string') return color;
  let r, g, b, a = 1;
  const c = color.trim();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (m) {
    const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else if ((m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(c))) {
    [r, g, b] = [m[1], m[2], m[3]].map(Number);
    if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]);
  } else return color;
  // White (Settings › Spectrum colors, All black or white) is black on paper
  if (r === 255 && g === 255 && b === 255) return a === 1 ? '#000000' : `rgba(0, 0, 0, ${a})`;
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let L = (max + min) / 2;
  if (L <= maxL) return color;
  const d = max - min;
  const S = d === 0 ? 0 : d / (1 - Math.abs(2 * L - 1));
  let H = 0;
  if (d) H = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  H *= 60;
  L = maxL;
  const C = (1 - Math.abs(2 * L - 1)) * S, X = C * (1 - Math.abs(((H / 60) % 2) - 1)), m0 = L - C / 2;
  const [r1, g1, b1] = H < 60 ? [C, X, 0] : H < 120 ? [X, C, 0] : H < 180 ? [0, C, X] : H < 240 ? [0, X, C] : H < 300 ? [X, 0, C] : [C, 0, X];
  const to = (v) => Math.round(Math.min(1, Math.max(0, v + m0)) * 255);
  return a === 1 ? `#${[r1, g1, b1].map((v) => to(v).toString(16).padStart(2, '0')).join('')}` : `rgba(${to(r1)}, ${to(g1)}, ${to(b1)}, ${a})`;
}

/**
 * The sheet's HTML.
 * @param {{
 *   title: string, sub?: string,
 *   images?: {src: string, caption?: string, alt?: string}[],
 *   details?: [string, string][],
 *   table?: {title: string, head: string[], rows: string[][], note?: string, className?: string},
 *   foot?: string, empty?: string,
 * }} m
 * @returns {string}
 */
export function sheetHTML(m) {
  const out = [`<div class="print-head"><h1>${esc(m.title)}</h1>${m.sub ? `<p class="print-sub">${esc(m.sub)}</p>` : ''}</div>`];
  if (m.empty) out.push(`<p class="print-empty">${esc(m.empty)}</p>`);
  for (const im of m.images ?? []) {
    out.push(`<figure class="print-figure">${im.caption ? `<figcaption>${esc(im.caption)}</figcaption>` : ''}<img class="print-image" src="${esc(im.src)}" alt="${esc(im.alt ?? im.caption ?? '')}"></figure>`);
  }
  if (m.details?.length) {
    out.push(`<dl class="print-details">${m.details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`);
  }
  const t = m.table;
  if (t?.rows.length) {
    // A table's rows (className print-rows): a long value may wrap
    const long = t.className === 'print-rows' ? (c) => (String(c).length > 16 ? ' class="long"' : '') : () => '';
    out.push(`${t.title ? `<h2>${esc(t.title)}</h2>` : ''}<table class="print-table${t.className ? ` ${esc(t.className)}` : ''}"><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td${long(c)}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    if (t.note) out.push(`<p class="print-note">${esc(t.note)}</p>`);
  }
  if (m.foot) out.push(`<p class="print-foot">${esc(m.foot)}</p>`);
  return out.join('\n');
}

/**
 * Fill the sheet and open the browser's Print dialog once its pictures are ready.
 * @param {HTMLElement} sheet @param {Parameters<typeof sheetHTML>[0]} model
 */
export async function printSheet(sheet, model) {
  fillSheet(sheet, model);
  await Promise.all([...sheet.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
  window.print();
}

/** Fill the sheet without printing (for the browser's own Print command). */
export function fillSheet(sheet, model) {
  sheet.innerHTML = sheetHTML(model);
}
