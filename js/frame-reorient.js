/**
 * Rotate and mirror a 2-D spectral frame (FRAME DISPLAY), in its file: the
 * pixels are moved as stored (no resampling) by Mira MX's reorient.js, and
 * the header is changed to match. No DOM dependencies (unit-tested).
 *
 * Spectra are read from axis-aligned keywords (CRVALn, CDELTn or CDn_n,
 * CRPIXn, CTYPEn, CUNITn, and DISPAXIS), so when the header's WCS has no
 * cross terms each axis's keywords move with its pixels: after a quarter
 * turn the wavelength keywords of axis 1 become those of axis 2, and a
 * mirrored axis gets a negative step. A WCS with cross terms (a rotated sky
 * WCS) is changed as Mira MX does (a CD or PC matrix).
 */

import { BLOCK_SIZE, parseCard, parseFITS } from './fits-parser.js';
import { formatCard } from './fits-writer.js';
import { hduBytes } from './fits-save.js';
import { reorientMap, reorientChanges, applyReorient, reorientBytes, reorientWords, composeReorient } from './reorient.js';

export { reorientWords };

const LETTERS = ['', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const clean = (v) => (Math.abs(v) < 1e-15 ? 0 : v);

/**
 * What the turn changes in a header ({set, remove, notes}, as reorient.js's reorientChanges gives), with the
 * axis keywords moved with their pixels when the WCS is axis-aligned, and DISPAXIS too.
 * @param {Array<[string, any, string?]>} cards  [keyword, value, comment]
 */
export function frameReorientChanges(cards, op, W, H) {
  const ch = reorientChanges(cards, op, W, H);
  const m = reorientMap(op, W, H);
  const values = new Map();
  for (const [k, v] of cards) if (k && !values.has(k)) values.set(k, v);
  const get = (k) => values.get(k);
  const num = (k) => (typeof get(k) === 'number' ? get(k) : undefined);
  // Old pixel axis i (0-based) is new axis j, with sign s: p_i = s·p′_j + t_i
  const to = [0, 1].map((i) => { const j = m.A[i][0] !== 0 ? 0 : 1; return { j, s: m.A[i][j] }; });

  for (const L of LETTERS) {
    const any = ['CRPIX', 'CRVAL', 'CDELT', 'CTYPE', 'CUNIT'].some((p) => get(`${p}1${L}`) !== undefined || get(`${p}2${L}`) !== undefined)
      || ['CD', 'PC'].some((p) => [11, 12, 21, 22].some((ij) => get(`${p}${String(ij)[0]}_${String(ij)[1]}${L}`) !== undefined));
    if (!any) continue;
    const cross = ['CD', 'PC'].some((p) => (num(`${p}1_2${L}`) ?? 0) !== 0 || (num(`${p}2_1${L}`) ?? 0) !== 0) || (!L && (num('CROTA2') ?? 0) !== 0);
    if (cross) continue; // Mira MX's matrix, as reorientChanges gave it
    // Undo what reorientChanges wrote for this WCS, then move each axis's keywords
    for (const k of [...ch.set.keys()]) if (new RegExp(`^(CRPIX[12]|CD[12]_[12]|PC[12]_[12])${L}$`).test(k)) ch.set.delete(k);
    const kw = {};
    for (let i = 0; i < 2; i++) {
      const n = i + 1, { j, s } = to[i], n2 = j + 1;
      for (const p of ['CTYPE', 'CUNIT', 'CRVAL']) if (get(`${p}${n}${L}`) !== undefined) kw[`${p}${n2}${L}`] = get(`${p}${n}${L}`);
      if (num(`CDELT${n}${L}`) !== undefined) kw[`CDELT${n2}${L}`] = clean(s * num(`CDELT${n}${L}`));
      if (num(`CD${n}_${n}${L}`) !== undefined) kw[`CD${n2}_${n2}${L}`] = clean(s * num(`CD${n}_${n}${L}`));
      if (num(`PC${n}_${n}${L}`) !== undefined) kw[`PC${n2}_${n2}${L}`] = num(`PC${n}_${n}${L}`);
      if (num(`CRPIX${n}${L}`) !== undefined || get(`CRVAL${n}${L}`) !== undefined) kw[`CRPIX${n2}${L}`] = clean(s * ((num(`CRPIX${n}${L}`) ?? 0) - m.t[i]));
    }
    // Keywords of an axis that has none after the turn go (a quarter turn of a header with axis 1's only)
    for (const p of ['CTYPE', 'CUNIT', 'CRVAL', 'CDELT', 'CRPIX']) {
      for (const n of [1, 2]) {
        const k = `${p}${n}${L}`;
        if (k in kw) ch.set.set(k, kw[k]);
        else if (get(k) !== undefined) { ch.set.delete(k); ch.remove.add(k); }
      }
    }
    for (const p of ['CD', 'PC']) {
      for (const n of [1, 2]) {
        const k = `${p}${n}_${n}${L}`;
        if (k in kw) ch.set.set(k, kw[k]);
        else if (get(k) !== undefined) { ch.set.delete(k); ch.remove.add(k); }
      }
    }
  }
  // The dispersion axis goes with its pixels
  const d = Number(get('DISPAXIS'));
  if (d === 1 || d === 2) {
    const d2 = to[d - 1].j + 1;
    if (d2 !== d) ch.set.set('DISPAXIS', d2);
  }
  return ch;
}

/**
 * The file with HDU `index` (an image of 2 or more axes, not tile-compressed) turned or mirrored: every other
 * HDU as it is (with its edited header, when it was edited), this one's pixels moved and its header changed
 * to match, with a HISTORY line. Returns the new file's bytes and notes.
 * @param {ArrayBuffer} buffer  the file as read
 * @param {any[]} hdus  its HDUs (parseFITS), headers as edited
 * @param {number} index
 * @param {string} op  rot90, rot270, rot180, flipH or flipV (as shown: row 1 at the bottom)
 * @param {string} [program]
 * @returns {{bytes: Uint8Array, notes: string[]}}
 */
export function reorientFile(buffer, hdus, index, op, program = 'Mira MX Spec') {
  const h = hdus[index];
  if (!h || !(h.axes?.length >= 2)) throw new Error('that HDU is not a 2-D image');
  if (h.compressed) throw new Error('the frame is tile-compressed (.fz): save it uncompressed with File as FITS… and open that copy to rotate or mirror it');
  const [W, H] = h.axes;
  const planes = h.axes.slice(2).reduce((p, n) => p * n, 1);
  const src = new Uint8Array(buffer);
  const mk = (k, v, c) => parseCard(formatCard(k, v, c));
  const keep = (cards) => cards.filter((c) => !/^(CHECKSUM|DATASUM|END)$/.test(c.keyword));
  let notes = [];
  const parts = hdus.map((g) => {
    const dataEnd = g.dataOffset + Math.ceil(g.dataBytes / BLOCK_SIZE) * BLOCK_SIZE;
    if (g !== h) {
      if (g.edited && !g.compressed) return hduBytes(keep(g.header.cards), src.slice(g.dataOffset, g.dataOffset + g.dataBytes));
      const part = new Uint8Array(dataEnd - g.headerOffset);
      part.set(src.subarray(g.headerOffset, Math.min(dataEnd, src.length)));
      return part;
    }
    const ch = frameReorientChanges(h.header.cards.map((c) => [c.keyword, c.value, c.comment]), op, W, H);
    notes = ch.notes;
    const cards = applyReorient(keep(h.header.cards), ch, (c) => c.keyword, (c, v) => mk(c.keyword, v, c.comment), mk);
    cards.push(mk('HISTORY', undefined, `Frame ${reorientWords(op)} by ${program}`));
    const data = src.subarray(h.dataOffset, h.dataOffset + h.dataBytes);
    return hduBytes(cards, reorientBytes(data, W, H, planes, Math.abs(h.bitpix) / 8, op));
  });
  const bytes = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  parseFITS(bytes.buffer); // throws if something went wrong
  return { bytes, notes };
}

/**
 * The turn of a frame so far ('' for none, or rot180, flipH or flipV) after one more of the buttons' turns. The
 * three turns and none make a group in which each is its own inverse, so turning a frame by its turn so far
 * brings it back (Reset).
 */
const TURN_STATE = { '': { q: 0, m: false }, rot180: { q: 2, m: false }, flipH: { q: 0, m: true }, flipV: { q: 2, m: true } };
export function addTurn(sofar, op) {
  const r = composeReorient(TURN_STATE[sofar] ?? TURN_STATE[''], op);
  const q = ((r.q % 4) + 4) % 4;
  return Object.keys(TURN_STATE).find((k) => TURN_STATE[k].q === q && TURN_STATE[k].m === r.m) ?? '';
}
