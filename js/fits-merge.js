/**
 * Merge FITS: write HDUs chosen from several files (images, tables,
 * tile-compressed images) and spectra as shown in Mira into one new FITS
 * file, in the order given. No DOM dependencies (unit-tested).
 * Ported from Mira MX, with spectra in place of its catalogs.
 *
 * Data units are copied byte for byte, with the header each HDU has in the file. Headers are rewritten only where the new
 * place in the file requires it (FITS Standard 4.0, §4.4.1 and §7.1):
 *  - the primary HDU starts SIMPLE, BITPIX, NAXIS, NAXISn, EXTEND = T;
 *  - an image extension starts XTENSION = 'IMAGE', BITPIX, NAXIS, NAXISn,
 *    PCOUNT = 0, GCOUNT = 1;
 *  - tables and tile-compressed images keep their BINTABLE or TABLE header
 *    (they can only be extensions, so an empty primary HDU comes first);
 *  - CHECKSUM and DATASUM are dropped (they no longer match), and an
 *    extension that inherited its file's primary keywords (INHERIT = T) gets
 *    copies of them, since its new primary HDU is a different one.
 * Each HDU gets a HISTORY card saying where it came from.
 *
 * A spectrum as shown (calibrated, smoothed, normalized) is written as Save
 * FITS writes it (export.js spectrumToFITS): a 1-D image, with an ERROR image
 * extension when it has errors, or, for uneven wavelengths, a SPECTRUM table
 * that takes the keywords of the empty primary HDU it is saved with.
*/

import { BLOCK_SIZE, CARD_SIZE, parseCard } from './fits-parser.js';
import { formatCard } from './fits-writer.js';
import { parseFITS } from './fits-parser.js';

/** A DATE value: UTC, to the second. */
export const fitsDate = (d) => d.toISOString().slice(0, 19);

const card = (k, v, c = '') => parseCard(formatCard(k, v, c));
/** Keywords that describe the HDU's structure and its place in the file. */
const STRUCTURE = /^(SIMPLE|XTENSION|BITPIX|NAXIS\d{0,3}|EXTEND|PCOUNT|GCOUNT|GROUPS|END|CHECKSUM|DATASUM|INHERIT)$/;
/** Primary keywords not to copy into an extension that inherited them. */
const NOT_INHERITED = /^(SIMPLE|XTENSION|BITPIX|NAXIS\d{0,3}|EXTEND|PCOUNT|GCOUNT|GROUPS|END|CHECKSUM|DATASUM|INHERIT|DATE|EXTNAME|EXTVER|EXTLEVEL|BSCALE|BZERO|BLANK|BUNIT|DATAMIN|DATAMAX|COMMENT|HISTORY|)$/;

/** Header bytes from cards (raw text, possibly several lines), with END, padded to whole blocks of spaces. */
function headerBytes(cards) {
  const lines = cards.map((c) => (typeof c === 'string' ? c : c.raw).split('\n')).flat();
  const text = lines.map((l) => l.padEnd(CARD_SIZE).slice(0, CARD_SIZE)).join('') + 'END'.padEnd(CARD_SIZE);
  const out = new Uint8Array(Math.ceil(text.length / BLOCK_SIZE) * BLOCK_SIZE).fill(0x20);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/** What kind of HDU it is, for the dialog and the plan: 'image', 'compressed', 'table', 'empty' or 'other'. */
export function hduKind(hdu) {
  if (hdu.compressed) return 'compressed';
  if (hdu.isImage) return 'image';
  if (hdu.type === 'BINTABLE' || hdu.type === 'TABLE') return 'table';
  if ((hdu.type === 'PRIMARY' || hdu.type === 'IMAGE') && hdu.dataBytes === 0) return 'empty';
  return 'other';
}

/** Can this HDU be copied into a merged file? (Not random groups, unknown extensions, or data cut short.) */
export function canMerge(hdu) {
  return hduKind(hdu) !== 'other' && !hdu.truncated;
}

/** Short description: "IMAGE 1092 × 736 int16", "BINTABLE 9 columns × 640 rows", "empty". */
export function describeHDU(hdu) {
  const kind = hduKind(hdu);
  const type = { 8: 'uint8', 16: 'int16', 32: 'int32', 64: 'int64', '-32': 'float32', '-64': 'float64' }[hdu.bitpix] ?? `BITPIX ${hdu.bitpix}`;
  if (kind === 'image' || kind === 'compressed') return `${kind === 'compressed' ? `IMAGE (${hdu.compression ?? 'compressed'})` : 'IMAGE'} ${hdu.axes.join(' × ')} ${type}`;
  if (kind === 'table') {
    const cols = Number(hdu.header.get('TFIELDS', 0)), rows = hdu.axes[1] ?? 0;
    return `${hdu.type} ${cols} column${cols === 1 ? '' : 's'} × ${rows.toLocaleString()} row${rows === 1 ? '' : 's'}`;
  }
  if (kind === 'empty') return 'no data (header only)';
  return `${hdu.type} (can't be merged)`;
}

/** The cards an HDU has in Mira: its header as edited, or for a tile-compressed image its stored BINTABLE header. */
function sourceCards(hdu) {
  return (hdu.compressed ? hdu.tableHeader : hdu.header).cards;
}

/**
 * Header cards for an image (or header-only) HDU placed as the primary HDU or as an image extension.
 * @param {object[]} cards  the HDU's cards
 */
function imageCards(cards, hdu, { primary }) {
  const naxis = hdu.dataBytes === 0 ? 0 : hdu.axes.length;
  const head = primary
    ? [card('SIMPLE', true, 'conforms to FITS standard'), card('BITPIX', hdu.bitpix, 'array data type'), card('NAXIS', naxis, 'number of array dimensions')]
    : [card('XTENSION', 'IMAGE', 'image extension'), card('BITPIX', hdu.bitpix, 'array data type'), card('NAXIS', naxis, 'number of array dimensions')];
  for (let i = 0; i < naxis; i++) head.push(card(`NAXIS${i + 1}`, hdu.axes[i]));
  if (primary) head.push(card('EXTEND', true, 'FITS dataset may contain extensions'));
  else head.push(card('PCOUNT', 0, 'number of parameters'), card('GCOUNT', 1, 'number of groups'));
  return [...head, ...cards.filter((c) => !STRUCTURE.test(c.keyword))];
}

/** Header cards for a table or tile-compressed image: its own header, less checksums and INHERIT. */
function tableCards(cards) {
  return cards.filter((c) => !/^(CHECKSUM|DATASUM|INHERIT|END)$/.test(c.keyword));
}

/** Insert a card after the last card matching `after` (the structural cards), else at the start. */
function insertAfter(cards, newCard, after = STRUCTURE) {
  let at = 0;
  for (let i = 0; i < cards.length && (after.test(cards[i].keyword) || /^(TTYPE|TFORM|TUNIT|TNULL|TSCAL|TZERO|TDISP|TDIM|TFIELDS|THEAP|TBCOL|Z[A-Z0-9]+)/.test(cards[i].keyword)); i++) at = i + 1;
  cards.splice(at, 0, newCard);
}

/** A name for EXTNAME from a file name: "M51 r band.fits" → "M51_r_band". */
export function extnameFromFile(fileName) {
  return String(fileName ?? '').replace(/\.(fits?|fts|fz|gz)$/i, '').replace(/\.(fits?|fts)$/i, '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 68) || 'HDU';
}

/**
 * The HDUs of a spectrum saved as FITS (a buffer from spectrumToFITS), as
 * merge items: its image (and ERROR extension), or its SPECTRUM table with
 * the keywords of the empty primary HDU it came with.
 */
export function spectrumItems(buffer, name) {
  const { hdus } = parseFITS(buffer);
  const keep = hdus[0].dataBytes > 0 ? hdus : hdus.slice(1);
  return keep.map((hdu) => ({ kind: 'hdu', buffer, hdu, hdus, fileName: name, spectrum: true, inherit: hdu.index > 0 && hdus[0].dataBytes === 0 }));
}

/**
 * Write a merged FITS file.
 * @param {object[]} items  in order; each one of
 *   {kind: 'hdu', buffer, hdu, hdus, fileName}  an HDU of an open or added file (hdus: all of that file's HDUs, for INHERIT)
 *   {kind: 'spectrum', buffer, name}  a spectrum as shown in Mira (buffer from spectrumToFITS)
 * @param {object} [o]
 * @param {boolean} [o.emptyPrimary=false]  start with a header-only primary HDU even when the first item is an image
 * @param {boolean} [o.nameExtensions=true]  give extensions without EXTNAME the name of their file
 * @param {Date} [o.now]
 * @returns {{bytes: Uint8Array, layout: {type: string, name: string, from: string}[], notes: string[]}}
 */
export function mergeFITS(items, { emptyPrimary = false, nameExtensions = true, now = new Date() } = {}) {
  if (!items.length) throw new Error('Choose at least one HDU to merge.');
  items = items.flatMap((it) => (it.kind === 'spectrum' ? spectrumItems(it.buffer, it.name) : [it]));
  const parts = [], layout = [], notes = [];
  const first = items[0];
  const firstIsImage = first.kind === 'hdu' && ['image', 'empty'].includes(hduKind(first.hdu));
  const ownPrimary = emptyPrimary || !firstIsImage;
  const history = (text) => card('HISTORY', undefined, text.slice(0, 72));
  const date = card('DATE', fitsDate(now), 'UTC date and time the file was written');

  if (ownPrimary) {
    const cards = [card('SIMPLE', true, 'conforms to FITS standard'), card('BITPIX', 8, 'array data type'), card('NAXIS', 0, 'no data in the primary HDU'), card('EXTEND', true, 'FITS dataset may contain extensions'),
      date, history(`Merged by Mira MX Spec: ${items.length} HDU${items.length === 1 ? '' : 's'} in the extensions`)];
    parts.push(headerBytes(cards));
    layout.push({ type: 'PRIMARY', name: '', from: 'new (header only)' });
  }

  items.forEach((it, n) => {
    const primary = !ownPrimary && n === 0;
    const { buffer, hdu, hdus = [], fileName = '' } = it;
    const kind = hduKind(hdu);
    if (!canMerge(hdu)) throw new Error(`HDU ${hdu.index} of ${fileName} can't be merged (${describeHDU(hdu)}).`);
    let cards = sourceCards(hdu);
    // Keywords an extension took from its own file's primary HDU
    if (hdu.index > 0 && (it.inherit || hdu.header.get('INHERIT', false) === true) && hdus[0]) {
      const have = new Set(cards.map((c) => c.keyword));
      const inherited = hdus[0].header.cards.filter((c) => !NOT_INHERITED.test(c.keyword) && !have.has(c.keyword));
      if (inherited.length) {
        cards = [...cards, ...(it.inherit ? [] : [card('COMMENT', undefined, `Keywords inherited from the primary HDU of ${fileName}`.slice(0, 72))]), ...inherited];
        if (!it.inherit) notes.push(`${fileName} HDU ${hdu.index}: ${inherited.length} keyword${inherited.length === 1 ? '' : 's'} inherited from its primary HDU copied in.`);
      }
    }
    if (hdu.compressed && hdu.edited) notes.push(`${fileName} HDU ${hdu.index}: header edits aren't kept for a tile-compressed image.`);
    cards = kind === 'table' || kind === 'compressed' ? tableCards(cards) : imageCards(cards, hdu, { primary });
    if (primary) {
      cards = cards.filter((c) => c.keyword !== 'DATE');
      insertAfter(cards, date);
    }
    let name = String(hdu.compressed ? hdu.tableHeader.get('EXTNAME', '') : hdu.header.get('EXTNAME', '')).trim();
    if (!primary && !name && nameExtensions) {
      name = extnameFromFile(fileName);
      insertAfter(cards, card('EXTNAME', name, 'name of the extension (its file)'));
    }
    if (!it.spectrum) cards.push(history(`From ${fileName} HDU ${hdu.index}`));
    // A spectrum's table: the HISTORY of the primary HDU it was saved with (what was done to it)
    else if (it.inherit) cards.push(...hdus[0].header.cards.filter((c) => c.keyword === 'HISTORY'));
    const src = new Uint8Array(buffer, hdu.dataOffset, Math.min(hdu.dataBytes, buffer.byteLength - hdu.dataOffset));
    parts.push(headerBytes(cards), padded(src));
    layout.push({ type: primary ? 'PRIMARY' : kind === 'table' ? hdu.type : kind === 'compressed' ? 'BINTABLE' : 'IMAGE', name, from: it.spectrum ? `${fileName} (as shown)` : `${fileName} HDU ${hdu.index}` });
  });

  const total = parts.reduce((t, p) => t + p.length, 0);
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return { bytes, layout, notes };
}

/** Data padded with zeros to whole blocks. */
function padded(data) {
  const out = new Uint8Array(Math.ceil(data.length / BLOCK_SIZE) * BLOCK_SIZE);
  out.set(data);
  return out;
}
