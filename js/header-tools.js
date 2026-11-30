/**
 * Header commands that change or compare FITS headers: the rules for editing
 * a card, the degree versions of sexagesimal angle keywords, and comparing
 * two headers. No DOM dependencies; the Header window (header-window.js)
 * uses these. Ported from Mira MX.
 */

import { formatCard } from './fits-writer.js';
import { parseCard } from './fits-parser.js';
import { checkCardFormat } from './keyword-check.js';

/**
 * An angle in degrees from a header value: a number, or text such as
 * "-05 23 34.5", "12:34:56" or "12h34m56s" (sexagesimal). With hours, the
 * value is in hours (RA) and is returned in degrees. Null when unreadable.
 */
export function parseAngle(value, { hours = false } = {}) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const s = value.trim().replace(/[\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g, '-');
  if (!s) return null;
  const parts = s.replace(/[hdms°'"′″:]/gi, ' ').trim().split(/\s+/);
  if (parts.length === 1) {
    const v = Number(parts[0]);
    return Number.isFinite(v) ? v : null;
  }
  const neg = /^-/.test(s);
  const [a, b = 0, c = 0] = parts.map((p) => Math.abs(Number(p)));
  if (![a, b, c].every(Number.isFinite)) return null;
  const v = (a + b / 60 + c / 3600) * (neg ? -1 : 1);
  return hours ? v * 15 : v;
}

/** Keywords that say how the data are stored: changing them would make the data unreadable. */
const PROTECTED = /^(SIMPLE|BITPIX|NAXIS\d{0,3}|EXTEND|XTENSION|PCOUNT|GCOUNT|GROUPS|TFIELDS|TFORM\d+|TBCOL\d+|TDIM\d+|THEAP|BSCALE|BZERO|BLANK|END|CONTINUE)$/;
/** Tiled image compression (FITS 4.0, §10). */
const COMPRESSION = /^(ZIMAGE|ZBITPIX|ZNAXIS\d{0,3}|ZTILE\d+|ZCMPTYPE|ZNAME\d+|ZVAL\d+|ZQUANTIZ|ZDITHER0|ZSIMPLE|ZTENSION|ZEXTEND|ZPCOUNT|ZGCOUNT|ZBLANK|ZSCALE|ZZERO)$/;

/** Why a keyword can't be edited or deleted, or '' when it can. */
export function protectedReason(keyword) {
  if (COMPRESSION.test(keyword)) return `${keyword} describes how the image is compressed; changing it would make the data unreadable.`;
  if (!PROTECTED.test(keyword)) return '';
  if (/^(BSCALE|BZERO|BLANK)$/.test(keyword)) return `${keyword} says how the stored numbers become pixel values; changing it would change every pixel.`;
  return `${keyword} describes how the data are stored; changing it would make the data unreadable.`;
}

/**
 * A new card from what was typed.
 * @param {{keyword: string, type: 'text'|'number'|'logical'|'comment'|'history', value: string, comment: string}} f
 * @returns {{card?: {keyword: string, value: any, comment: string, raw: string}, error?: string}}
 */
export function buildCard({ keyword, type, value, comment }) {
  const k = String(keyword ?? '').trim().toUpperCase();
  const c = String(comment ?? '').trim();
  if (type === 'comment' || type === 'history') {
    const kw = type === 'comment' ? 'COMMENT' : 'HISTORY';
    const text = String(value ?? '');
    if (text.length > 72) return { error: `A ${kw} card holds 72 characters; this text has ${text.length}.` };
    if (/[^\x20-\x7e]/.test(text)) return { error: 'Use plain ASCII characters only.' };
    return { card: parseCard(formatCard(kw, undefined, text)) };
  }
  if (!k) return { error: 'Type a keyword.' };
  if (k.length > 8) return { error: 'A keyword has at most 8 characters.' };
  if (!/^[A-Z0-9_-]+$/.test(k)) return { error: 'A keyword may use only A–Z, 0–9, hyphen and underscore.' };
  if (k === 'COMMENT' || k === 'HISTORY') return { error: `Choose “${k === 'COMMENT' ? 'Comment' : 'History'}” as the type for a ${k} card.` };
  const why = protectedReason(k);
  if (why) return { error: why };
  let v;
  if (type === 'number') {
    const t = String(value ?? '').trim();
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return { error: `“${t}” is not a number.` };
    v = Number(t);
  } else if (type === 'logical') {
    const t = String(value ?? '').trim().toUpperCase();
    if (!/^(T|F|TRUE|FALSE)$/.test(t)) return { error: 'A logical value is T or F.' };
    v = t.startsWith('T');
  } else {
    v = String(value ?? '');
    if (/[^\x20-\x7e]/.test(v)) return { error: 'Use plain ASCII characters only.' };
    if (v.replace(/'/g, "''").length > 68) return { error: 'A text value holds at most 68 characters on one card.' };
  }
  if (/[^\x20-\x7e]/.test(c)) return { error: 'Use plain ASCII characters only in the comment.' };
  const raw = formatCard(k, v, c);
  const errors = checkCardFormat(raw).filter((i) => i.level === 'error');
  if (errors.length) return { error: errors[0].text };
  return { card: parseCard(raw) };
}

/** What type a card's value is, for the editor. */
export function valueType(card) {
  if (card.keyword === 'COMMENT') return 'comment';
  if (card.keyword === 'HISTORY' || card.keyword === '') return 'history';
  if (typeof card.value === 'boolean') return 'logical';
  if (typeof card.value === 'number') return 'number';
  return 'text';
}

// ------------------------------------------------------------ degree keywords

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const fmt = (v, d) => Number(v.toFixed(d));

/**
 * Degree versions of sexagesimal angle keywords, under their standard names.
 * The observatory's latitude, longitude and height go to the FITS standard's
 * OBSGEO-B, OBSGEO-L (east positive) and OBSGEO-H; the nominal pointing goes
 * to RA_PNT and DEC_PNT (a HEASARC convention; the FITS standard records the
 * sky position only through a WCS). A target keyword that already holds a
 * number is left alone; one holding text (the wrong format) is replaced.
 * @param {import('./fits-parser.js').FITSHeader} header
 * @returns {{changes: {keyword: string, value: number, comment: string, from: string, action: 'add'|'replace', old?: any}[], skipped: string[]}}
 */
export function degreeKeywordChanges(header) {
  const changes = [], skipped = [];
  const has = (k) => header.has(k);
  const get = (k) => header.get(k);
  const target = (keyword, value, comment, from) => {
    if (has(keyword)) {
      const old = get(keyword);
      if (num(old) !== null) { skipped.push(`${keyword} is already in degrees (${old}).`); return; }
      changes.push({ keyword, value, comment, from, action: 'replace', old });
    } else changes.push({ keyword, value, comment, from, action: 'add' });
  };
  // The first source keyword present, as degrees
  const first = (keys, opts) => {
    for (const k of keys) {
      if (!has(k)) continue;
      const v = get(k);
      const d = parseAngle(v, opts);
      if (d !== null) return { key: k, deg: d, wasText: typeof v === 'string' };
    }
    return null;
  };

  const lat = first(['SITELAT', 'LAT-OBS', 'OBSLAT']);
  if (lat && Math.abs(lat.deg) <= 90) target('OBSGEO-B', fmt(lat.deg, 6), `[deg] observatory latitude, from ${lat.key}`, lat.key);
  else skipped.push('No site latitude (SITELAT or LAT-OBS) to convert.');
  // Longitude east positive, as SBFITSEXT and LONG-OBS give it (LONGITUD is often
  // west positive, so it is not used). Mira MX also checks its sign against the
  // sidereal time, hour angle or altitude; that check comes with the exposure
  // time reader.
  const lon = first(['SITELONG', 'LONG-OBS', 'OBSLONG']);
  if (lon && Math.abs(lon.deg) <= 360) {
    const l = lon.deg > 180 ? lon.deg - 360 : lon.deg;
    target('OBSGEO-L', fmt(l, 6), `[deg] observatory longitude (east +), from ${lon.key}`, lon.key);
  } else skipped.push('No site longitude (SITELONG or LONG-OBS) to convert.');
  const hKey = ['ALT-OBS', 'SITEELEV', 'ELEVATIO', 'OBSALT', 'SITEALT'].find((k) => has(k) && Number.isFinite(Number(get(k))));
  if (hKey) target('OBSGEO-H', fmt(Number(get(hKey)), 3), `[m] observatory height, from ${hKey}`, hKey);
  else if (lat || lon) skipped.push('OBSGEO-H was not added: the header has no site height (such as ALT-OBS). Add it by hand to complete OBSGEO-B/L/H.');

  // Pointing: OBJCTRA/OBJCTDEC hold RA in hours; RA/DEC only when they are sexagesimal text
  let ra = null, dec = null, from = '';
  if (has('OBJCTRA') && has('OBJCTDEC')) {
    const rv = get('OBJCTRA');
    ra = parseAngle(rv, { hours: typeof rv === 'string' }); dec = parseAngle(get('OBJCTDEC')); from = 'OBJCTRA/OBJCTDEC';
  } else if (typeof get('RA') === 'string' && typeof get('DEC') === 'string' && /[\s:]/.test(get('RA').trim())) {
    ra = parseAngle(get('RA'), { hours: true }); dec = parseAngle(get('DEC')); from = 'RA/DEC';
  }
  if (ra !== null && dec !== null && Math.abs(dec) <= 90) {
    const eq = num(get('EQUINOX'));
    const eqText = eq ? `equinox ${eq}` : 'equinox not stated';
    target('RA_PNT', fmt(((ra % 360) + 360) % 360, 6), `[deg] pointing RA, from ${from.split('/')[0]} (${eqText})`, from.split('/')[0]);
    target('DEC_PNT', fmt(dec, 6), `[deg] pointing Dec, from ${from.split('/')[1]} (${eqText})`, from.split('/')[1]);
  } else skipped.push('No pointing (OBJCTRA/OBJCTDEC, or RA/DEC as text) to convert.');
  return { changes, skipped };
}

// ------------------------------------------------------------ comparing headers

const COMMENTARY = new Set(['COMMENT', 'HISTORY', '']);

/**
 * Compare two headers keyword by keyword (commentary cards left out).
 * @returns {{rows: {keyword: string, a: any, b: any, status: 'same'|'differ'|'onlyA'|'onlyB'}[], counts: Record<string, number>}}
 */
export function compareHeaders(a, b) {
  const firstOf = (h) => {
    const m = new Map();
    for (const c of h.cards) if (!COMMENTARY.has(c.keyword) && c.value !== undefined && !m.has(c.keyword)) m.set(c.keyword, c.value);
    return m;
  };
  const ma = firstOf(a), mb = firstOf(b);
  const same = (x, y) => (typeof x === 'number' && typeof y === 'number' ? x === y || Math.abs(x - y) <= 1e-12 * Math.max(Math.abs(x), Math.abs(y)) : String(x).trim() === String(y).trim());
  const rows = [];
  for (const [k, v] of ma) rows.push(mb.has(k) ? { keyword: k, a: v, b: mb.get(k), status: same(v, mb.get(k)) ? 'same' : 'differ' } : { keyword: k, a: v, b: undefined, status: 'onlyA' });
  for (const [k, v] of mb) if (!ma.has(k)) rows.push({ keyword: k, a: undefined, b: v, status: 'onlyB' });
  const counts = { same: 0, differ: 0, onlyA: 0, onlyB: 0 };
  for (const r of rows) counts[r.status]++;
  return { rows, counts };
}

const COMMENTARY_KEYS = new Set(['COMMENT', 'HISTORY', '']);

/**
 * A header's cards with `card` set in them, for All images in the Header
 * window: a keyword card replaces the card of `oldKeyword` (its own keyword
 * unless it is being renamed) or is added at `at` (the end when null); a
 * commentary card replaces the card whose text is `match`, or is added when
 * there is no `match`. Skipped, with the reason, when the header lacks the
 * commentary card to replace or already has the new name of a renamed card.
 * @returns {{cards: object[], how: 'added'|'replaced'|'skipped', why?: string}}
 */
export function cardsWithSet(cards, card, { oldKeyword = card.keyword, at = null, match = null } = {}) {
  const list = [...cards];
  const put = (i) => { list.splice(i == null || i > list.length ? list.length : i, 0, card); return { cards: list, how: 'added' }; };
  if (COMMENTARY_KEYS.has(card.keyword)) {
    if (match == null) return put(at);
    const i = list.findIndex((c) => c.raw === match);
    if (i < 0) return { cards, how: 'skipped', why: 'it has no such card' };
    list[i] = card;
    return { cards: list, how: 'replaced' };
  }
  if (card.keyword !== oldKeyword && list.some((c) => c.keyword === card.keyword)) return { cards, how: 'skipped', why: `it already has ${card.keyword}` };
  const i = list.findIndex((c) => c.keyword === oldKeyword);
  if (i < 0) return put(at);
  list[i] = card;
  return { cards: list, how: 'replaced' };
}

/**
 * A header's cards without the card like `card`: the card of its keyword, or
 * for a commentary card, the card with the same text.
 * @returns {{cards: object[], how: 'deleted'|'skipped'}}
 */
export function cardsWithout(cards, card) {
  const i = COMMENTARY_KEYS.has(card.keyword) ? cards.findIndex((c) => c.raw === card.raw) : cards.findIndex((c) => c.keyword === card.keyword);
  if (i < 0) return { cards, how: 'skipped' };
  return { cards: cards.filter((_, k) => k !== i), how: 'deleted' };
}
