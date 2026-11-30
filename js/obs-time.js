/**
 * When an image was taken: the one place Mira MX Spec reads the start, middle and end
 * of an exposure, its length, from a FITS header. Every tool that needs the
 * time (light curves, JPL Horizons, moving objects, the keyword plot, Gaia
 * calibration, the readout) asks here, so they agree.
 *
 * Each quantity has an ordered list of keywords, and the first one a header
 * has is used: the FITS standard's (version 4.0, section 9.1: DATE-OBS,
 * DATE-BEG, DATE-END, DATE-AVG, MJD-OBS, MJD-BEG, MJD-END, MJD-AVG, XPOSURE,
 * TIMESYS) first, then the common ones of other software and observatories
 * (DATE_OBS, MJD_OBS, JD, TIME-OBS, UT, EXPTIME, ZTF's SHUTOPEN, SHUTCLSD and
 * OBSMJD, …), then the user's own (added in the Missing time keywords window
 * or Settings → Time keywords…), each for the instrument it was added for
 * unless it was added for any image. Headers are only read, never changed.
 *
 * A time typed for an image in the Missing time keywords window (and not
 * written to its header) is kept with the header object itself, for this
 * session, and comes before everything.
 *
 * Times are returned as JD (UTC); a header whose TIMESYS is TT (or TDB, TDT)
 * is converted. No DOM.
 */

import { ttFromUtc } from './timescale.js';

const SEC = 1 / 86400;

/**
 * The built-in keywords for each quantity, in the order they are tried.
 * kind: how the value is read: 'iso' (an ISO date and time), 'mjd', 'jd', or 'sec'.
 * withTime: for a DATE-OBS holding only a date, the keywords that may hold its time.
 */
export const BUILTIN_TIME_KEYS = {
  mid: [
    { key: 'MJD-AVG', kind: 'mjd', note: 'FITS standard' },
    { key: 'DATE-AVG', kind: 'iso', note: 'FITS standard' },
  ],
  start: [
    { key: 'MJD-BEG', kind: 'mjd', note: 'FITS standard' },
    { key: 'DATE-BEG', kind: 'iso', note: 'FITS standard' },
    { key: 'MJD-OBS', kind: 'mjd', note: 'FITS standard' },
    { key: 'MJD_OBS', kind: 'mjd', note: 'common' },
    { key: 'JD', kind: 'jd', note: 'common' },
    { key: 'DATE-OBS', kind: 'iso', withTime: ['TIME-OBS', 'UT', 'UTSTART'], note: 'FITS standard' },
    { key: 'DATE_OBS', kind: 'iso', withTime: ['TIME-OBS', 'UT', 'UTSTART'], note: 'common' },
    { key: 'SHUTOPEN', kind: 'iso', note: 'ZTF: shutter open' },
    { key: 'OBSMJD', kind: 'mjd', note: 'ZTF: when the exposure was commanded' },
    { key: 'OBSJD', kind: 'jd', note: 'ZTF: when the exposure was commanded' },
  ],
  end: [
    { key: 'MJD-END', kind: 'mjd', note: 'FITS standard' },
    { key: 'DATE-END', kind: 'iso', note: 'FITS standard' },
    { key: 'SHUTCLSD', kind: 'iso', note: 'ZTF: shutter closed' },
  ],
  exposure: [
    { key: 'XPOSURE', kind: 'sec', note: 'FITS standard' },
    { key: 'EXPTIME', kind: 'sec', note: 'common' },
    { key: 'EXPOSURE', kind: 'sec', note: 'common' },
    { key: 'ITIME', kind: 'sec', note: 'common' },
    { key: 'EXP_TIME', kind: 'sec', note: 'common' },
  ],
};

/** The quantities, with words for them. */
export const TIME_ROLES = {
  start: 'start of the exposure',
  mid: 'middle of the exposure',
  end: 'end of the exposure',
  exposure: 'exposure time (seconds)',
};

// ------------------------------------------------------------ the user's own

/**
 * The user's own keywords: {keyword, role, instrument (null: any image), added (ISO date)}.
 * Kept by app.js in the browser, apart from the settings (see Settings → Time keywords…).
 */
let userKeys = [];

/** Replace the user's keywords (validated: bad entries are dropped). */
export function setUserTimeKeys(list) {
  userKeys = (Array.isArray(list) ? list : []).map(cleanUserKey).filter(Boolean);
  return userKeys.slice();
}
export const userTimeKeys = () => userKeys.map((k) => ({ ...k }));

function cleanUserKey(k) {
  if (!k || typeof k !== 'object') return null;
  const keyword = String(k.keyword ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,8}$/.test(keyword) || !TIME_ROLES[k.role]) return null;
  const instrument = typeof k.instrument === 'string' && k.instrument.trim() ? k.instrument.trim() : null;
  return { keyword, role: k.role, instrument, added: typeof k.added === 'string' ? k.added : '' };
}

/** Add one of the user's keywords (replacing one for the same keyword, role and instrument). Returns the list. */
export function addUserTimeKey(k) {
  const c = cleanUserKey({ added: new Date().toISOString().slice(0, 10), ...k });
  if (!c) throw new Error('A keyword is 1 to 8 letters, digits, hyphens or underscores, with a role of start, mid, end or exposure.');
  userKeys = userKeys.filter((u) => !(u.keyword === c.keyword && u.role === c.role && (u.instrument ?? '').toUpperCase() === (c.instrument ?? '').toUpperCase()));
  userKeys.push(c);
  return userTimeKeys();
}

/** Remove one of the user's keywords (by its index in the list). */
export function removeUserTimeKey(index) {
  userKeys.splice(index, 1);
  return userTimeKeys();
}

/**
 * Merge another list into the user's (Restore adds a settings file's keywords
 * to those kept, rather than replacing them).
 */
export function mergeUserTimeKeys(list) {
  for (const k of Array.isArray(list) ? list : []) { const c = cleanUserKey(k); if (c) addUserTimeKey(c); }
  return userTimeKeys();
}

/** The instrument a header names (INSTRUME, else TELESCOP), as written, or ''. */
export function instrumentOf(header) {
  for (const k of ['INSTRUME', 'TELESCOP']) {
    const v = header?.get?.(k);
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

const sameInstrument = (a, b) => a.trim().toUpperCase() === b.trim().toUpperCase();

// ------------------------------------------------------------ typed times

/** Times typed for images (not written to their headers), kept with the header objects for this session. */
const typed = new WeakMap();

/** Give a header a typed start (JD, UTC) and/or exposure time (s); null clears one. */
export function setTypedTime(header, { start, exposure } = {}) {
  if (!header || typeof header !== 'object') return;
  const t = { ...(typed.get(header) ?? {}) };
  if (start !== undefined) { if (Number.isFinite(start)) t.start = start; else delete t.start; }
  if (exposure !== undefined) { if (exposure > 0) t.exposure = exposure; else delete t.exposure; }
  if (Object.keys(t).length) typed.set(header, t); else typed.delete(header);
}
export const typedTime = (header) => (header && typeof header === 'object' ? { ...(typed.get(header) ?? {}) } : {});

// ------------------------------------------------------------ reading values

/** JD (UTC, unless the header's TIMESYS says otherwise) of an ISO date and time, or null. */
export function jdFromIsoText(iso) {
  const s = String(iso ?? '').trim();
  if (!/^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?)?([zZ]|[+-]\d\d:?\d\d)?$/.test(s)) return null;
  const t0 = s.replace(' ', 'T');
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t0) ? t0 : `${t0}${t0.includes('T') ? 'Z' : 'T00:00:00Z'}`);
  if (!Number.isFinite(t)) return null;
  // Date.parse keeps milliseconds; take any further digits of the seconds from the text
  const frac = /:\d\d\.(\d{4,})/.exec(t0);
  return t / 86400000 + 2440587.5 + (frac ? (Number(`0.${frac[1]}`) - Math.floor(Number(`0.${frac[1]}`) * 1000) / 1000) * SEC : 0);
}

/** Whether an ISO text holds a time of day (not only a date). */
const hasClock = (s) => /\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(String(s ?? ''));

/**
 * A value read as a time (JD) or an exposure (s), by its kind; 'auto' reads
 * text as ISO and numbers above 2 400 000 as JD, from 10 000 to 200 000 as MJD.
 */
export function readTimeValue(v, kind) {
  if (kind === 'sec') return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : (typeof v === 'string' && /^\s*\d+(\.\d*)?\s*$/.test(v) ? Number(v) : null);
  if (typeof v === 'string') {
    if (kind === 'iso' || kind === 'auto') return jdFromIsoText(v);
    const n = Number(v);
    if (!v.trim() || !Number.isFinite(n)) return null;
    v = n;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (kind === 'mjd') return v + 2400000.5;
  if (kind === 'jd') return v;
  if (kind === 'auto') return v > 2400000 && v < 2600000 ? v : v > 10000 && v < 200000 ? v + 2400000.5 : null;
  return null;
}

/** The first keyword of a role a header has, as {jd or seconds, key, user}. */
function first(header, role, typedT) {
  if (typedT && typedT[role] !== undefined) return { value: typedT[role], key: 'typed', user: true };
  const get = (k) => header?.get?.(k);
  for (const e of BUILTIN_TIME_KEYS[role]) {
    let v = get(e.key);
    if (v === undefined || v === null || v === '') continue;
    // A DATE-OBS holding only a date, with the time in TIME-OBS (or UT, UTSTART)
    if (e.withTime && typeof v === 'string' && !hasClock(v)) {
      const t = e.withTime.map(get).find((x) => typeof x === 'string' && /^\d\d?:\d\d/.test(x.trim()));
      if (t && /^\d{4}-\d\d-\d\d$/.test(v.trim())) v = `${v.trim()}T${t.trim().replace(/^(\d):/, '0$1:')}`;
    }
    const value = readTimeValue(v, e.kind);
    if (value !== null) return { value, key: e.key, user: false, dateOnly: e.kind === 'iso' && !hasClock(v), text: typeof v === 'string' ? v.trim() : null };
  }
  const inst = instrumentOf(header);
  for (const u of userKeys) {
    if (u.role !== role || (u.instrument && !sameInstrument(u.instrument, inst))) continue;
    const value = readTimeValue(get(u.keyword), role === 'exposure' ? 'sec' : 'auto');
    if (value !== null) return { value, key: u.keyword, user: true, text: typeof get(u.keyword) === 'string' ? get(u.keyword).trim() : null };
  }
  return null;
}

/**
 * When an image was taken, from its header.
 * @returns {{start: number|null, mid: number|null, end: number|null, exposure: number|null,
 *   from: {start: string|null, mid: string|null, end: string|null, exposure: string|null},
 *   user: boolean, dateOnly: boolean, timesys: string, startText: string|null}}
 *   JDs in UTC; `from` names the keyword each came from ('typed' for a typed
 *   value, 'start + exposure/2' and the like for one worked out); `user` is true
 *   when one of the user's keywords (or a typed value) was used; `dateOnly`
 *   when the start is a date without a time of day; `startText` the start as
 *   written (a DATE-OBS completed by TIME-OBS included) when it was text.
 */
export function readObsTime(header) {
  const tt = typedTime(header);
  const sys = String(header?.get?.('TIMESYS') ?? 'UTC').trim().toUpperCase() || 'UTC';
  const toUtc = (jd, f) => (jd == null || f?.key === 'typed' || !(sys === 'TT' || sys === 'TDB' || sys === 'TDT') ? jd : utcFromTt(jd));
  const s = first(header, 'start', tt), m = first(header, 'mid', tt), e = first(header, 'end', tt), x = first(header, 'exposure', tt);
  let start = toUtc(s?.value ?? null, s), mid = toUtc(m?.value ?? null, m), end = toUtc(e?.value ?? null, e);
  let exposure = x && x.value > 0 ? x.value : null;
  const from = { start: s?.key ?? null, mid: m?.key ?? null, end: e?.key ?? null, exposure: exposure ? x.key : null };
  if (exposure == null && start != null && end != null && end > start) { exposure = (end - start) / SEC; from.exposure = `${from.end} − ${from.start}`; }
  if (mid == null) {
    if (start != null && end != null && end >= start) { mid = (start + end) / 2; from.mid = `(${from.start} + ${from.end}) / 2`; }
    else if (start != null) { mid = start + (exposure ?? 0) / 2 * SEC; from.mid = exposure ? `${from.start} + exposure/2` : from.start; }
    else if (end != null) { mid = end - (exposure ?? 0) / 2 * SEC; from.mid = exposure ? `${from.end} − exposure/2` : from.end; }
  }
  if (start == null && mid != null) { start = mid - (exposure ?? 0) / 2 * SEC; from.start = exposure ? `${from.mid} − exposure/2` : from.mid; }
  if (end == null && start != null && exposure) { end = start + exposure * SEC; from.end = `${from.start} + exposure`; }
  return { start, mid, end, exposure, from, user: !!(s?.user || m?.user || e?.user || x?.user), dateOnly: !!s?.dateOnly && !m, timesys: sys, startText: s?.text ?? null };
}

/** UTC from TT (inverting ttFromUtc: microseconds in two or three passes). */
function utcFromTt(jdTt) {
  let jd = jdTt;
  for (let k = 0; k < 6; k++) { const dt = jdTt - ttFromUtc(jd); jd += dt; if (Math.abs(dt) < 1e-11) break; }
  return jd;
}

/** ISO date and time (UTC) of a JD, to the millisecond (trailing zeros of the fraction dropped). */
export function isoOfJd(jd) {
  const ms = Math.round((jd - 2440587.5) * 86400000);
  return new Date(ms).toISOString().slice(0, 23).replace(/\.?0+$/, '').replace(/T(\d\d:\d\d)$/, 'T$1:00');
}

/** Words for where a time came from: "SHUTOPEN", "SHUTOPEN, your list", "typed". */
export function sourceWords(r, role = 'start') {
  const k = r?.from?.[role];
  if (!k) return '';
  if (k === 'typed') return 'typed';
  const mine = userKeys.some((u) => u.keyword === k && u.role === role);
  return mine ? `${k}, your list` : k;
}

/**
 * Cards in a header whose values read as a date and time (or, for the
 * exposure, as a number of seconds): the candidates the Missing time keywords
 * window offers. Text that is an ISO date with a time of day; numbers in the
 * JD or MJD range whose keyword or comment speaks of a date or time; for the
 * exposure, positive numbers whose keyword or comment speaks of exposure,
 * integration or seconds.
 * @returns {{keyword: string, value: any, comment: string, jd?: number, seconds?: number}[]}
 */
export function timeCandidates(header, role) {
  const out = [], seen = new Set();
  for (const c of header?.cards ?? []) {
    const k = c.keyword;
    if (!k || k === 'END' || k === 'COMMENT' || k === 'HISTORY' || seen.has(k)) continue;
    const v = c.value, comment = String(c.comment ?? '');
    if (role === 'exposure') {
      if (typeof v !== 'number' || !(v > 0) || v > 1e6) continue;
      if (/^(MJD|JD|DATE|BIT)/.test(k) || /start|begin|\bend\b|julian|\bmjd\b|\bjd\b/i.test(comment)) continue;
      if (!/expos|exptime|integ|itime|\[s\]|\(s\)|\bseconds\b|\bsec\b/i.test(`${k} ${comment}`)) continue;
      out.push({ keyword: k, value: v, comment, seconds: v });
    } else {
      // Heliocentric and barycentric times are not when the light reached the telescope
      if (/^(HJD|BJD|HMJD|BMJD)/.test(k) || /helio|bary/i.test(comment)) continue;
      let jd = null;
      if (typeof v === 'string' && hasClock(v)) jd = jdFromIsoText(v);
      else if (typeof v === 'number' && /jd|mjd|julian|date|time|epoch/i.test(`${k} ${comment}`)) jd = readTimeValue(v, 'auto');
      if (jd === null || jd < 2400000 || jd > 2600000) continue;
      out.push({ keyword: k, value: v, comment, jd });
    }
    seen.add(k);
  }
  // The likeliest first: a date and time written out, named or described as the start (or the shutter opening);
  // last, the file's own dates (created, written, processed)
  const score = (c) => (typeof c.value === 'string' ? 2 : 0)
    + (/start|open|beg|obs|expos/i.test(`${c.keyword} ${c.comment}`) ? 2 : 0)
    - (/end|clos|stop/i.test(`${c.keyword} ${c.comment}`) ? 1 : 0)
    - (/creat|file|writ|process|modif|^date$/i.test(`${c.keyword} ${c.comment}`) ? 4 : 0);
  return out.map((c, i) => ({ c, i, s: score(c) })).sort((a, b) => b.s - a.s || a.i - b.i).map((o) => o.c);
}
