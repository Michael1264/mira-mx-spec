/**
 * Pixel masks: which pixels of a detector are bad (hot, cold, dead, a bad
 * column or row, a charge trap), and their repair in images.
 *
 * A mask is {width, height, data: Uint8Array, ltv: {x, y}}: data[y * width + x]
 * is 1 for a bad pixel and 0 for a good one, rows from the bottom as in FITS,
 * and ltv is the IRAF physical-to-image offset of the frame it describes
 * (physical pixel = image pixel − LTV), so a mask made from untrimmed frames
 * finds its place in trimmed images.
 *
 * Masks are found from calibration frames (a dark or bias for hot and cold
 * pixels, a flat for pixels whose sensitivity is wrong), marked by hand, read
 * from a mask image (nonzero = bad, the convention of IRAF and most pipelines),
 * or read from a list of defects in the format of IRAF's fixpix and ccdproc
 * ("x1 x2 y1 y2", 1-based and inclusive, one defect per line).
 *
 * Repair follows the method of IRAF's fixpix: each bad pixel is interpolated
 * linearly between the nearest good pixels across the narrower dimension of
 * its defect, so a bad column is bridged along the rows and a bad row along
 * the columns. Mira's own code, written from the published descriptions (ported from Mira MX).
 * No DOM; unit-tested.
 */
import { pixelArray, pixelsLike } from './pixels.js';

/** How bad pixels are repaired. */
export const MASK_REPAIR = Object.freeze({
  interp: 'Interpolate across the defect',
  median: 'Median of the good neighbors',
  blank: 'Set to blank (NaN)',
});

/** What Find defects looks for in the image shown. */
export const MASK_FIND = Object.freeze({
  flat: 'Hot and dead pixels (a flat)',
  dark: 'Hot and cold pixels (a dark or bias)',
});

export const MASK_DEFAULTS = Object.freeze({
  find: 'flat', sigma: 6, percent: 10, grow: 0, lines: true, markShape: 'box', show: true, zeroBad: false, repair: 'interp', all: false,
});

/** A new, empty mask. */
export function newMask(width, height, ltv = { x: 0, y: 0 }) {
  return { width, height, data: new Uint8Array(width * height), ltv: { x: ltv.x || 0, y: ltv.y || 0 } };
}

/** The number of bad pixels. */
export function countBad(data) {
  let n = 0;
  for (let i = 0; i < data.length; i++) if (data[i]) n++;
  return n;
}

/** The columns and rows in which every pixel is bad (0-based). */
export function wholeLines(data, w, h) {
  const colBad = new Int32Array(w), rowBad = new Int32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[y * w + x]) { colBad[x]++; rowBad[y]++; }
  const columns = [], rows = [];
  for (let x = 0; x < w; x++) if (colBad[x] === h) columns.push(x);
  for (let y = 0; y < h; y++) if (rowBad[y] === w) rows.push(y);
  return { columns, rows };
}

/** A short description of a mask: "1,234 bad pixels (0.05%), including 2 whole columns". */
export function maskSummary(mask) {
  const n = countBad(mask.data);
  const { columns, rows } = wholeLines(mask.data, mask.width, mask.height);
  const pct = (100 * n) / Math.max(1, mask.width * mask.height);
  const lines = [columns.length && `${columns.length} whole column${columns.length === 1 ? '' : 's'}`, rows.length && `${rows.length} whole row${rows.length === 1 ? '' : 's'}`].filter(Boolean);
  return {
    pixels: n, columns, rows,
    text: `${n.toLocaleString('en-US')} bad pixel${n === 1 ? '' : 's'} (${pct < 0.01 && n ? pct.toPrecision(1) : pct.toFixed(2)}%)${lines.length ? `, including ${lines.join(' and ')}` : ''}`,
  };
}

function median(a, n = a.length) {
  if (!n) return NaN;
  const s = Array.prototype.slice.call(a, 0, n).sort((p, q) => p - q);
  return n % 2 ? s[n >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

/**
 * A smooth version of the image: the median of each box of `box` pixels,
 * interpolated bilinearly between the box centers, so a gradient, vignetting
 * or amplifier glow is followed while single pixels and narrow columns are not.
 */
export function smoothBackground(data, w, h, box = 32) {
  const bx = Math.max(1, Math.round(w / box)), by = Math.max(1, Math.round(h / box));
  const grid = new Float64Array(bx * by);
  const buf = new Float64Array(Math.ceil(w / bx + 1) * Math.ceil(h / by + 1));
  for (let j = 0; j < by; j++) {
    const y0 = Math.floor((j * h) / by), y1 = Math.floor(((j + 1) * h) / by);
    for (let i = 0; i < bx; i++) {
      const x0 = Math.floor((i * w) / bx), x1 = Math.floor(((i + 1) * w) / bx);
      // Large boxes are sampled at every other pixel each way, which leaves the median as good and is four times as quick
      const st = (x1 - x0) * (y1 - y0) > 600 ? 2 : 1;
      let n = 0;
      for (let y = y0; y < y1; y += st) for (let x = x0 + ((y - y0) / st) % st; x < x1; x += st) { const v = data[y * w + x]; if (Number.isFinite(v)) buf[n++] = v; }
      grid[j * bx + i] = median(buf, n);
    }
  }
  // Boxes with no finite pixels take the median of the others
  const finite = Array.from(grid).filter(Number.isFinite);
  const fill = finite.length ? median(finite) : 0;
  for (let k = 0; k < grid.length; k++) if (!Number.isFinite(grid[k])) grid[k] = fill;
  // Bilinear between the box centers, and extended linearly beyond the outer
  // centers to the edges (a vignetted corner keeps falling off); in the image's precision
  const out = pixelsLike(data, w * h);
  const cell = (g, n) => { const i0 = n > 1 ? Math.min(n - 2, Math.max(0, Math.floor(g))) : 0; return [i0, Math.min(n - 1, i0 + 1), n > 1 ? g - i0 : 0]; };
  for (let y = 0; y < h; y++) {
    const [j0, j1, fy] = cell(((y + 0.5) * by) / h - 0.5, by);
    for (let x = 0; x < w; x++) {
      const [i0, i1, fx] = cell(((x + 0.5) * bx) / w - 0.5, bx);
      out[y * w + x] = (1 - fy) * ((1 - fx) * grid[j0 * bx + i0] + fx * grid[j0 * bx + i1]) + fy * ((1 - fx) * grid[j1 * bx + i0] + fx * grid[j1 * bx + i1]);
    }
  }
  return out;
}

/** Grow the bad pixels by `n` pixels in every direction (a square of side 2n + 1). */
export function growMask(data, w, h, n) {
  if (!(n > 0)) return data;
  let cur = data;
  for (let k = 0; k < n; k++) {
    const out = cur.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!cur[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) out[yy * w + xx] = 1;
      }
    }
    cur = out;
  }
  return cur;
}

/**
 * Find the bad pixels of a calibration frame.
 * kind 'dark': a dark or bias; a pixel is bad when it stands more than `sigma`
 *   standard deviations above (hot) or below (cold) the smooth level around
 *   it, the standard deviation found robustly (1.4826 × the median absolute
 *   deviation) over the whole frame.
 * kind 'flat': a flat field exposed to about half of saturation, in which the
 *   even light makes every defect stand out: a pixel is bad when its value
 *   over the smooth level around it is more than `percent` % from 1, above
 *   (hot pixels and columns, which add their dark current) or below (dead or
 *   insensitive pixels and columns, and charge traps).
 * Pixels that are not finite (blank) are bad too. With `lines`, a column or row
 * in which at least half the pixels are bad is marked bad from end to end, as
 * a defective column usually is; `grow` then widens every defect.
 * @returns {{data: Uint8Array, hot: number, cold: number, blank: number, columns: number, rows: number, sigma?: number, level: number}}
 */
export function findDefects(data, w, h, { kind = 'flat', sigma = 6, percent = 10, lines = true, grow = 0, box = 32 } = {}) {
  const bg = smoothBackground(data, w, h, box);
  const out = new Uint8Array(w * h);
  let hot = 0, cold = 0, blank = 0, s = null;
  const sample = [];
  for (let i = 0; i < bg.length; i += 97) sample.push(bg[i]);
  const level = median(sample);
  if (kind === 'flat') {
    const p = percent / 100;
    for (let i = 0; i < out.length; i++) {
      const v = data[i];
      if (!Number.isFinite(v)) { out[i] = 1; blank++; continue; }
      const r = bg[i] !== 0 ? v / bg[i] : 0;
      if (r > 1 + p) { out[i] = 1; hot++; } else if (r < 1 - p) { out[i] = 1; cold++; }
    }
  } else {
    // A robust standard deviation from a sample of the residuals
    const step = Math.max(1, Math.floor(out.length / 200000));
    const res = [];
    for (let i = 0; i < out.length; i += step) { const v = data[i]; if (Number.isFinite(v)) res.push(v - bg[i]); }
    const med = median(res);
    const mad = median(res.map((r) => Math.abs(r - med)));
    s = 1.4826 * mad || Math.sqrt(res.reduce((t, r) => t + (r - med) ** 2, 0) / Math.max(1, res.length - 1)) || 1;
    for (let i = 0; i < out.length; i++) {
      const v = data[i];
      if (!Number.isFinite(v)) { out[i] = 1; blank++; continue; }
      const r = v - bg[i] - med;
      if (r > sigma * s) { out[i] = 1; hot++; } else if (r < -sigma * s) { out[i] = 1; cold++; }
    }
  }
  let columns = 0, rows = 0;
  if (lines) {
    const colBad = new Int32Array(w), rowBad = new Int32Array(h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (out[y * w + x]) { colBad[x]++; rowBad[y]++; }
    for (let x = 0; x < w; x++) if (colBad[x] * 2 >= h && h > 1) { columns++; for (let y = 0; y < h; y++) out[y * w + x] = 1; }
    for (let y = 0; y < h; y++) if (rowBad[y] * 2 >= w && w > 1) { rows++; for (let x = 0; x < w; x++) out[y * w + x] = 1; }
  }
  return { data: growMask(out, w, h, grow), hot, cold, blank, columns, rows, sigma: s ?? undefined, level };
}

/** Mark (value 1) or clear (0) a box of pixels, 0-based and inclusive, clipped to the mask. Returns the number of pixels changed. */
export function setBox(mask, x1, x2, y1, y2, value = 1) {
  const { width: w, height: h, data } = mask;
  const xa = Math.max(0, Math.min(x1, x2)), xb = Math.min(w - 1, Math.max(x1, x2));
  const ya = Math.max(0, Math.min(y1, y2)), yb = Math.min(h - 1, Math.max(y1, y2));
  let n = 0;
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) { const i = y * w + x; if (data[i] !== value) { data[i] = value; n++; } }
  return n;
}

/**
 * Read a list of defects: one per line, "x1 x2 y1 y2" (a box, as IRAF's fixpix
 * and ccdproc read them) or "x y" (one pixel), 1-based and inclusive,
 * separated by spaces, tabs or commas. "#" starts a comment.
 * @returns {{boxes: {x1: number, x2: number, y1: number, y2: number}[], bad: number[]}}  0-based boxes, and the numbers of lines that could not be read
 */
export function parseDefectList(text) {
  const boxes = [], bad = [];
  String(text ?? '').split(/\r?\n/).forEach((line, k) => {
    const t = line.replace(/#.*/, '').trim();
    if (!t) return;
    const v = t.split(/[\s,]+/).map(Number);
    if (!v.every((x) => Number.isInteger(x) && x >= 1)) { bad.push(k + 1); return; }
    if (v.length === 4) boxes.push({ x1: Math.min(v[0], v[1]) - 1, x2: Math.max(v[0], v[1]) - 1, y1: Math.min(v[2], v[3]) - 1, y2: Math.max(v[2], v[3]) - 1 });
    else if (v.length === 2) boxes.push({ x1: v[0] - 1, x2: v[0] - 1, y1: v[1] - 1, y2: v[1] - 1 });
    else bad.push(k + 1);
  });
  return { boxes, bad };
}

/** A mask of the size given from a list of 0-based boxes (those beyond the size are cut off). */
export function maskFromBoxes(boxes, w, h, ltv) {
  const m = newMask(w, h, ltv);
  for (const b of boxes) setBox(m, b.x1, b.x2, b.y1, b.y2, 1);
  return m;
}

/**
 * The defects of a mask as a list that fixpix, ccdproc and Mira read: whole
 * columns and rows first, then boxes made by joining runs of bad pixels along
 * the rows with the same runs on the rows above. 1-based, inclusive.
 */
export function defectList(mask, header = []) {
  const { width: w, height: h } = mask;
  const data = mask.data.slice();
  const lines = [...header.map((t) => `# ${t}`), '# x1 x2 y1 y2 (1-based, inclusive): one defect per line, as IRAF fixpix and ccdproc read them'];
  const { columns, rows } = wholeLines(data, w, h);
  for (const x of columns) { lines.push(`${x + 1} ${x + 1} 1 ${h}`); for (let y = 0; y < h; y++) data[y * w + x] = 0; }
  for (const y of rows) { lines.push(`1 ${w} ${y + 1} ${y + 1}`); data.fill(0, y * w, (y + 1) * w); }
  // Runs along each row, extended upward while the next row has the same run
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (!data[y * w + x]) { x++; continue; }
      let x2 = x;
      while (x2 + 1 < w && data[y * w + x2 + 1]) x2++;
      let y2 = y;
      const sameRun = (yy) => {
        for (let xx = x; xx <= x2; xx++) if (!data[yy * w + xx]) return false;
        return (x === 0 || !data[yy * w + x - 1]) && (x2 === w - 1 || !data[yy * w + x2 + 1]);
      };
      while (y2 + 1 < h && sameRun(y2 + 1)) y2++;
      for (let yy = y; yy <= y2; yy++) data.fill(0, yy * w + x, yy * w + x2 + 1);
      lines.push(`${x + 1} ${x2 + 1} ${y + 1} ${y2 + 1}`);
      x = x2 + 1;
    }
  }
  return `${lines.join('\n')}\n`;
}

/** A mask from a mask image: nonzero (or NaN) values are bad, or, with zeroBad, zero values are. */
export function maskFromImage(data, w, h, { zeroBad = false, ltv } = {}) {
  const m = newMask(w, h, ltv);
  for (let i = 0; i < w * h; i++) {
    const v = data[i];
    const isZero = v === 0;
    m.data[i] = Number.isNaN(v) ? 1 : (zeroBad ? (isZero ? 1 : 0) : (isZero ? 0 : 1));
  }
  return m;
}

/** The IRAF physical-to-image offset of a header (LTV1, LTV2), 0 when absent. */
export function headerLtv(header) {
  const num = (k) => { const v = Number(header?.get?.(k)); return Number.isFinite(v) ? v : 0; };
  return { x: num('LTV1'), y: num('LTV2') };
}

/**
 * Where a mask's pixels fall in an image of size w × h whose offset is ltv:
 * the mask pixel of image pixel (x, y) is (x + dx, y + dy). Through the LTV
 * offsets of both when they place the image within the mask; else, when the
 * mask is larger, through its section (TRIMSEC or DATASEC, 0-based bounds) if
 * that section is the image's size; else pixel for pixel when the sizes match.
 * @returns {{dx: number, dy: number, how: 'same'|'ltv'|'section'}|null}  null when the mask does not cover the image
 */
export function maskPlacement(mask, w, h, ltv = { x: 0, y: 0 }, section = null) {
  const dx = Math.round(mask.ltv.x - ltv.x), dy = Math.round(mask.ltv.y - ltv.y);
  const covers = (ox, oy) => ox >= 0 && oy >= 0 && ox + w <= mask.width && oy + h <= mask.height;
  if ((dx || dy) && covers(dx, dy)) return { dx, dy, how: 'ltv' };
  if (mask.width === w && mask.height === h) return { dx: 0, dy: 0, how: 'same' };
  if (section && section.x1 - section.x0 + 1 === w && section.y1 - section.y0 + 1 === h && covers(section.x0, section.y0)) return { dx: section.x0, dy: section.y0, how: 'section' };
  return null;
}

/** The mask's bad pixels for an image of size w × h, placed with (dx, dy) (see maskPlacement). */
export function maskForImage(mask, w, h, { dx = 0, dy = 0 } = {}) {
  if (!dx && !dy && mask.width === w && mask.height === h) return mask.data;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const my = y + dy;
    if (my < 0 || my >= mask.height) continue;
    for (let x = 0; x < w; x++) {
      const mx = x + dx;
      if (mx >= 0 && mx < mask.width) out[y * w + x] = mask.data[my * mask.width + mx];
    }
  }
  return out;
}

/**
 * Repair an image's bad pixels.
 * 'interp': as IRAF's fixpix, each bad pixel is interpolated linearly between
 *   the nearest good pixels along its row or its column, whichever crosses the
 *   narrower width of bad pixels; at an edge, where only one side has a good
 *   pixel, the nearest good pixel's value is used.
 * 'median': the median of the good pixels in the 3 × 3 box around it, growing
 *   to 5 × 5 and beyond (up to 15 × 15) until at least 3 are found.
 * 'blank': NaN, so measurements and combining leave it out.
 * Values are taken from the good pixels only. Blank (NaN) pixels in the image
 * are not counted as defects unless the mask marks them.
 * @returns {{data: Float32Array, repaired: number, unrepaired: number}}
 */
export function repairImage(data, w, h, bad, { method = 'interp' } = {}) {
  const out = pixelArray(data).from(data); // (the image's precision)
  let repaired = 0, unrepaired = 0;
  const good = (i) => !bad[i] && Number.isFinite(data[i]);
  const vals = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!bad[i]) continue;
      if (method === 'blank') { out[i] = NaN; repaired++; continue; }
      if (method === 'median') {
        let v = NaN;
        for (let r = 1; r <= 7 && Number.isNaN(v); r++) {
          vals.length = 0;
          for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
            const j = yy * w + xx;
            if (good(j)) vals.push(data[j]);
          }
          if (vals.length >= 3 || (r === 7 && vals.length)) v = median(vals);
        }
        if (Number.isNaN(v)) { out[i] = NaN; unrepaired++; } else { out[i] = v; repaired++; }
        continue;
      }
      // Nearest good pixels along the row and the column
      let xl = x - 1; while (xl >= 0 && !good(y * w + xl)) xl--;
      let xr = x + 1; while (xr < w && !good(y * w + xr)) xr++;
      let yd = y - 1; while (yd >= 0 && !good(yd * w + x)) yd--;
      let yu = y + 1; while (yu < h && !good(yu * w + x)) yu++;
      const rowBoth = xl >= 0 && xr < w, colBoth = yd >= 0 && yu < h;
      const rowGap = xr - xl, colGap = yu - yd; // the width of bad pixels crossed, plus 1
      let v = NaN;
      if (rowBoth && (!colBoth || rowGap <= colGap)) {
        const a = data[y * w + xl], b = data[y * w + xr];
        v = a + ((b - a) * (x - xl)) / (xr - xl);
      } else if (colBoth) {
        const a = data[yd * w + x], b = data[yu * w + x];
        v = a + ((b - a) * (y - yd)) / (yu - yd);
      } else {
        // At an edge: the nearest good pixel along the row or the column
        const cands = [];
        if (xl >= 0) cands.push([x - xl, data[y * w + xl]]);
        if (xr < w) cands.push([xr - x, data[y * w + xr]]);
        if (yd >= 0) cands.push([y - yd, data[yd * w + x]]);
        if (yu < h) cands.push([yu - y, data[yu * w + x]]);
        if (cands.length) v = cands.sort((p, q) => p[0] - q[0])[0][1];
      }
      if (Number.isNaN(v)) { out[i] = NaN; unrepaired++; } else { out[i] = v; repaired++; }
    }
  }
  return { data: out, repaired, unrepaired };
}

/** The indices of the bad pixels (for drawing a mask quickly). */
export function badIndices(data) {
  const n = countBad(data);
  const out = new Uint32Array(n);
  let k = 0;
  for (let i = 0; i < data.length; i++) if (data[i]) out[k++] = i;
  return out;
}
