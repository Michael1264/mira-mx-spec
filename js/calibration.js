/**
 * calibration.js – image calibration: master bias, dark and flat frames, and
 * calibrated science images, planned from the headers of a folder of images
 * and made a strip of rows at a time (image-combine.js), so only a few rows
 * of each frame are in memory at once.
 *
 * Frames are told apart by their image-type keyword (IMAGETYP, or OBSTYPE,
 * FRAMETYP…), whose values the person assigns to roles: bias, dark, flat,
 * pixel flat, illumination flat, light, or ignore.
 *
 * Masters are kept in folders named Masters. For each folder of light frames,
 * the nearest calibration is used, looking first in that folder and then in
 * each folder above it up to the folder chosen: an existing master in that
 * level's Masters folder, or calibration frames found at or below that level
 * (from which a master is made and saved in that level's Masters folder, so
 * other folders reuse it). Masters match lights by image size and binning;
 * darks also by exposure time (when no dark has the exposure time, the
 * longest dark is scaled by the ratio of exposure times, which needs a master
 * bias); flats also by filter.
 *
 * Before they are combined, the frames are brought to a common level, so
 * that each pixel's values differ only by noise and the clipping compares
 * like with like: bias frames are offset so their central medians match the
 * frames' average (a drifting bias level; normBias, the default), dark frames
 * too when asked (normDark; off by default, as in IRAF and PixInsight), and
 * flat frames are always scaled so their central medians are 1.
 *
 * Flats are made in one step (flat frames, each corrected and normalized by
 * its central median, combined) or in two (a pixel flat from dome or lamp
 * frames, times an illumination correction from twilight frames: the ratio
 * of the twilight flat to the pixel flat, smoothed so that only its
 * large-scale pattern is kept).
 *
 * Before anything else, each raw frame can have its overscan subtracted and be
 * trimmed: the overscan (BIASSEC) is a strip of columns or rows that the
 * camera reads beyond the light-sensitive area, holding only the bias level of
 * that readout. A smooth function fitted to it is subtracted (its mean or
 * median, or a low-order polynomial or cubic spline along it; never the
 * overscan pixels or lines themselves, which would add their read noise), and the
 * image is cut to TRIMSEC (or DATASEC). Masters and lights are then all in the
 * trimmed geometry, and the WCS reference pixel moves with the trim.
 *
 * With Variance image on (the default), every master and calibrated light
 * also gets a VARIANCE image extension: the variance of each pixel from the
 * noise model of variance.js (the raw counts' Poisson noise and read noise,
 * from the gain and read noise in the header or typed in), carried through
 * the combining of the masters and through the subtraction of the master
 * bias and dark and the division by the flat, each master adding its own
 * variance.
 *
 * Shutter map (optional): a mechanical shutter takes time to open and close,
 * so each pixel is exposed for t + δt(x, y), not the exposure time t; an
 * iris shutter exposes the center longest. That matters in short exposures,
 * above all the flats, whose pattern then spoils every image. The map δt is
 * fitted per pixel from shutter frames (a steady lamp at several exposure
 * times: S = a·t + c, δt = c/a; Zissell 2000), or from ordinary flats of
 * several exposure times (twilight flats, each normalized by its central
 * median: N = N∞·(1 + δt/t), fitted against 1/t; Pollacco et al. 2006), which
 * gives δt relative to the center. The fit is made on binned frames and the
 * map smoothed, since a shutter's pattern is smooth. Flat frames and lights
 * are then multiplied by t/(t + δt) after the bias and dark.
 *
 * Fringe map (optional): in red and near-infrared filters, the night sky's
 * emission lines interfere in thin CCDs and add a pattern of fringes, which
 * is light added to the image, so it is subtracted, not divided out. A
 * fringe map is made for each filter from fringe frames (night-sky frames,
 * dithered), or from the lights themselves in the filters named: each frame
 * fully calibrated, its smooth background subtracted, stars masked, divided
 * by its sky level, and the frames combined. Each light then has the fringe
 * frame subtracted, scaled by the amplitude fitted to it by least squares.
 *
 * Calibrated light = ((raw − bias − dark × t_light/t_dark) × t/(t + δt)) / flat − a × fringe, written as
 * 32-bit floating point to a Calibrated folder beside the raw images, with
 * the original header and HISTORY cards saying what was applied. Optionally,
 * as a last step, its bad pixels are repaired with a pixel mask (pixmask.js),
 * placed in the trimmed image through its LTV offset or the mask's TRIMSEC;
 * a light is then held whole in memory while it is repaired.
 *
 * Debayering (optional, last of all): raw frames of a one-shot color camera
 * (a Bayer pattern of color filters over the pixels; debayer.js) are saved as
 * three images, NAME-R, NAME-G and NAME-B (each with its variance), or as one
 * color cube, instead of one raw image. The pattern comes from each light's
 * header (or is chosen), shifted by its trim.
 *
 * No DOM: the reading and writing of files is passed in (`io`).
 */

import { imageShape, scanFITSHeaders } from './fits-parser.js';
import { pixelsLike, floatBitpix } from './pixels.js';
import { FITSTable } from './fits-table.js';
import { normalizeFlat } from './frames.js';
import { dispersionAxis } from './spectrum.js';
import { combineFrames, frameStatistic, openImageFile, fileSource, arraySource, correctedSource, COMBINE_METHODS } from './image-combine.js';
import { imageCards, headerBytes } from './fits-save.js';
import { parseCard, BLOCK_SIZE } from './fits-parser.js';
import { formatCard } from './fits-writer.js';
import { maskPlacement, maskForImage, repairImage, headerLtv, MASK_REPAIR } from './pixmask.js';
import { noiseOf, uncertaintyKind, toVariance, varianceCards, withExtend, modelMasterVariance } from './variance.js';
import { resolvePattern, shiftTable, tablePattern, debayer, debayeredCards, DEBAYER_METHODS, DEBAYER_COLORS } from './debayer.js';

/** The roles a frame can have. */
export const FRAME_ROLES = {
  bias: 'Bias',
  dark: 'Dark',
  flat: 'Flat',
  pixel: 'Pixel flat (dome, lamp)',
  illum: 'Illumination flat (twilight)',
  shutter: 'Shutter frames (lamp, several exposures)',
  fringe: 'Fringe frames (night sky)',
  light: 'Light (science)',
  skip: 'Ignore',
};

/**
 * The kinds of master frame: their file-name prefixes, MASTTYPE values (the
 * keyword that marks a master; IMAGETYP keeps the frames' own value, for
 * other programs and archives), and the IMAGETYP values masters had before
 * MASTTYPE (still recognized).
 */
export const MASTER_KINDS = {
  bias: { prefix: 'bias', masttype: 'Bias', oldType: 'Master Bias', label: 'master bias' },
  dark: { prefix: 'dark', masttype: 'Dark', oldType: 'Master Dark', label: 'master dark' },
  flat: { prefix: 'flat', masttype: 'Flat', oldType: 'Master Flat', label: 'master flat' },
  pixel: { prefix: 'pixflat', masttype: 'Pixel Flat', oldType: 'Master Pixel Flat', label: 'master pixel flat' },
  illum: { prefix: 'illum', masttype: 'Illumination Flat', oldType: 'Master Illumination Flat', label: 'master illumination flat' },
  flat2: { prefix: 'flat2', masttype: 'Flat', oldType: 'Master Flat', label: 'two-step master flat' },
  shutter: { prefix: 'shutter', masttype: 'Shutter Map', oldType: 'Master Shutter Map', label: 'shutter map' },
  fringe: { prefix: 'fringe', masttype: 'Fringe Map', oldType: 'Master Fringe', label: 'fringe map' },
};

/** The MASTTYPE of a pixel mask (pixmask.js), which calibration finds in a Masters folder. */
export const MASK_MASTTYPE = 'Pixel Mask';

/**
 * The master kind a MASTTYPE or IMAGETYP value names (case and a leading
 * "Master" ignored): 'Flat', 'Master Dark', 'Shutter Map', 'Master Fringe'…,
 * or null. A two-step flat is told by FLATMETH, not by this.
 */
export function masterKindOf(value) {
  const v = String(value ?? '').trim().toLowerCase().replace(/^master\s+/, '').replace(/\s+/g, ' ');
  if (!v) return null;
  for (const [k, m] of Object.entries(MASTER_KINDS)) {
    if (k === 'flat2') continue;
    if (v === m.masttype.toLowerCase() || v === m.oldType.toLowerCase().replace(/^master\s+/, '')) return k;
  }
  if (/illum/.test(v)) return 'illum';
  const role = guessRole(v);
  return ['bias', 'dark', 'flat', 'pixel', 'illum', 'shutter', 'fringe'].includes(role) ? role : null;
}

/** Header keywords holding the kind of frame, in the order they are looked for. */
export const TYPE_KEYWORDS = ['IMAGETYP', 'OBSTYPE', 'FRAMETYP', 'IMAGETYPE', 'FRAME', 'EXPTYPE'];

/** The folders Mira writes to (lower case). */
export const MASTERS_FOLDER = 'Masters';
export const CALIBRATED_FOLDER = 'Calibrated';

/** Default settings. */
export const DEFAULT_CALIBRATION = {
  method: 'clipped-median',
  sigma: 3,
  flatMethod: 'one',
  smooth: 64,
  scaleDarks: true,
  saturation: null,
  minFlat: 0.05,
  overscanOrder: 3,
  overscanPieces: 4,
  normBias: true,
  normDark: false,
  darkOptimize: false,
  variance: true,
  gain: null,
  readNoise: null,
  shutterFrom: 'auto',
  shutterSmooth: 32,
  fringeLights: '',
  fringeSmooth: 128,
  // Mira MX Spec: a master flat is normalized along the dispersion (spectra) or to 1 at its center (images)
  flatNorm: 'dispersion',
};

/** Where the shutter map comes from. */
export const SHUTTER_SOURCES = { auto: 'Shutter frames, else the flats', lamp: 'Shutter frames (lamp)', flats: 'Flats of several exposure times' };

/** The frame-type keyword and value of a header ({keyword: null, value: ''} when there is none). */
export function frameType(header) {
  for (const k of TYPE_KEYWORDS) {
    const v = header.get(k);
    if (typeof v === 'string' && v.trim()) return { keyword: k, value: v.trim() };
  }
  return { keyword: null, value: '' };
}

/** The role a frame-type value most likely means. */
export function guessRole(value) {
  const v = String(value ?? '').toLowerCase();
  if (!v) return 'light';
  if (/master/.test(v)) return 'skip';
  if (/shutter/.test(v)) return 'shutter';
  if (/fring/.test(v)) return 'fringe';
  if (/bias|zero|offset/.test(v)) return 'bias';
  if (/dark/.test(v)) return 'dark';
  if (/flat/.test(v)) {
    if (/dome|lamp|screen|panel|lightbox|internal/.test(v)) return 'pixel';
    if (/sky|twi|dusk|dawn/.test(v)) return 'illum';
    return 'flat';
  }
  if (/light|object|science|^sci|expos|target|focus/.test(v)) return 'light';
  return 'skip';
}

const num = (header, ...keys) => {
  for (const k of keys) {
    const v = header.get(k);
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
};

/**
 * What calibration matching needs from a frame's header: size, binning,
 * filter, exposure time, detector temperature, and the master kind when it
 * is a master made by Mira.
 */
export function frameInfo(header, hdu) {
  const { width, height } = imageShape(hdu);
  let xbin = num(header, 'XBINNING', 'BINX', 'XBIN');
  let ybin = num(header, 'YBINNING', 'BINY', 'YBIN');
  const ccdsum = String(header.get('CCDSUM') ?? '').trim().split(/\s+/).filter(Boolean).map(Number).filter((v) => v > 0);
  if (xbin === undefined && Number.isFinite(ccdsum[0])) xbin = ccdsum[0];
  if (ybin === undefined && Number.isFinite(ccdsum[1])) ybin = ccdsum[1];
  const filter = String(header.get('FILTER') ?? header.get('FILTER1') ?? header.get('FILTNAME') ?? header.get('FILTERS') ?? '').trim();
  return {
    width,
    height,
    xbin: xbin ?? 1,
    ybin: ybin ?? xbin ?? 1,
    filter,
    exptime: num(header, 'EXPTIME', 'EXPOSURE', 'EXP_TIME', 'ITIME'),
    temp: num(header, 'CCD-TEMP', 'CCDTEMP', 'CCD_TEMP', 'DET-TEMP', 'DETTEMP', 'TEMPERAT'),
    ...masterOf(header),
    // A pixel mask (MASTTYPE 'Pixel Mask', or saved by Mira before MASTTYPE: EXTNAME 'BPM'): found in a Masters folder, never calibrated
    mask: masterKindOfMask(header),
    biasSubtracted: header.get('MIRABSUB') === true,
  };
}

/** Whether a header is a pixel mask's. */
function masterKindOfMask(header) {
  const mt = String(header.get('MASTTYPE') ?? '').trim().toLowerCase();
  if (mt) return mt === MASK_MASTTYPE.toLowerCase();
  return String(header.get('EXTNAME') ?? '').trim().toUpperCase() === 'BPM';
}

/**
 * Whether a header is a master's, and of what kind: {master, typeKind}.
 * master, in this order: MASTTYPE (written by Mira); MIRAMAST (masters made
 * before MASTTYPE); an IMAGETYP naming a master, as other programs write
 * ('Master Flat'); an IMAGETYP of a calibration frame with NCOMBINE over 1 (a
 * combined frame). typeKind: the calibration kind its IMAGETYP names, which
 * makes a frame in a Masters folder a master even when it is a single frame.
 */
export function masterOf(header) {
  const str = (k) => { const v = header.get(k); return typeof v === 'string' ? v.trim() : ''; };
  const imagetyp = frameType(header).value;
  const typeKind = masterKindOf(imagetyp);
  const twoStep = (k) => (k === 'flat' && /two/i.test(str('FLATMETH')) ? 'flat2' : k);
  let master = null;
  if (str('MASTTYPE')) master = twoStep(masterKindOf(str('MASTTYPE')));
  else if (MASTER_KINDS[str('MIRAMAST').toLowerCase()]) master = str('MIRAMAST').toLowerCase();
  else if (/master/i.test(imagetyp)) master = typeKind;
  else if (typeKind && ['bias', 'dark', 'flat', 'pixel', 'illum'].includes(typeKind) && Number(header.get('NCOMBINE')) > 1) master = typeKind;
  return { master: master ?? null, typeKind: typeKind ?? null };
}

// ---------------------------------------------------------------- folders

/** Folder of a path ('' for the top folder): paths use '/' and are relative to the folder chosen. */
export const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const parentDir = (d) => (d === '' ? null : dirOf(d));
const depth = (d) => (d === '' ? 0 : d.split('/').length);
const join = (d, name) => (d ? `${d}/${name}` : name);
/** Whether folder a is folder b or above it. */
export const isAncestorOrSelf = (a, b) => a === '' || a === b || b.startsWith(`${a}/`);
/** The deepest folder that holds both a and b. */
export function commonDir(a, b) {
  const x = a ? a.split('/') : [];
  const y = b ? b.split('/') : [];
  let n = 0;
  while (n < x.length && n < y.length && x[n].toLowerCase() === y[n].toLowerCase()) n++;
  return x.slice(0, n).join('/');
}
const lastSegment = (d) => d.slice(d.lastIndexOf('/') + 1);
/** Whether a folder is one Mira writes to (frames there are not raw frames). */
export const isMastersDir = (d) => lastSegment(d).toLowerCase() === MASTERS_FOLDER.toLowerCase();
export const inCalibratedDir = (d) => d.split('/').some((s) => s.toLowerCase() === CALIBRATED_FOLDER.toLowerCase());

/** The file name a calibrated light gets: its own, as an uncompressed .fits file. */
export function calibratedName(name) {
  return `${name.replace(/(\.gz)$/i, '').replace(/\.fz$/i, '').replace(/\.(fits?|fts)$/i, '')}.fits`;
}

const exposureText = (t) => `${Number(t.toFixed(3))}s`;
const safe = (s) => String(s).replace(/[^A-Za-z0-9+.-]+/g, '_').replace(/^_+|_+$/g, '') || 'none';

/** The file name of a master. */
export function masterName(kind, info) {
  const parts = [MASTER_KINDS[kind].prefix];
  if (kind === 'dark') parts.push(exposureText(info.exptime ?? 0));
  if (kind === 'flat' || kind === 'pixel' || kind === 'illum' || kind === 'flat2' || kind === 'fringe') parts.push(safe(info.filter || 'nofilter'));
  parts.push(`${info.xbin}x${info.ybin}`, `${info.width}x${info.height}`);
  return `${parts.join('_')}.fits`;
}

export const sameExposure = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(0.01, 0.005 * Math.max(a, b));
const sameGeometry = (a, b) => a.width === b.width && a.height === b.height && a.xbin === b.xbin && a.ybin === b.ybin;
const sameFilter = (a, b) => a.filter.toLowerCase() === b.filter.toLowerCase();
/** How many different exposure times frames have. */
const distinctExposures = (frames) => { const ts = []; for (const f of frames) if (!ts.some((t) => sameExposure(t, f.info.exptime))) ts.push(f.info.exptime); return ts.length; };

/** The raw-frame roles a master kind is made from, most suitable first. */
const SOURCE_ROLES = { bias: ['bias'], dark: ['dark'], flat: ['flat', 'illum', 'pixel'], pixel: ['pixel', 'flat'], illum: ['illum'], shutter: ['shutter'], fringe: ['fringe'] };
const FLAT_ROLES = ['flat', 'illum', 'pixel'];

function matches(kind, a, b, { anyExposure = false } = {}) {
  if (!sameGeometry(a, b)) return false;
  if (kind === 'dark') return anyExposure || sameExposure(a.exptime, b.exptime);
  if (kind === 'flat' || kind === 'pixel' || kind === 'illum' || kind === 'flat2' || kind === 'fringe') return sameFilter(a, b);
  return true;
}

// ---------------------------------------------------------------- planning

/**
 * @typedef {Object} Frame
 * @property {string} path     relative to the folder chosen, with '/'
 * @property {string} name
 * @property {string} dir
 * @property {string} role     a key of FRAME_ROLES ('master' for Mira's masters)
 * @property {Object} info     from frameInfo
 * @property {any} [ref]       whatever io needs to read it
 */

/**
 * Plan the calibration of a folder of frames: which masters exist, which are
 * to be made (from which frames, saved where), and how each light is
 * calibrated.
 * @param {Frame[]} frames
 * @param {Object} [opts]
 * @param {'one'|'two'} [opts.flatMethod='one']
 * @param {boolean} [opts.scaleDarks=true]  scale the longest dark when none has a light's exposure time
 * @param {boolean} [opts.bias=true]  use bias frames
 * @param {boolean} [opts.dark=true]  use dark frames
 * @param {boolean} [opts.flat=true]  use flat frames
 * @param {boolean} [opts.shutter=false]  correct for the shutter (a shutter map)
 * @param {'auto'|'lamp'|'flats'} [opts.shutterFrom='auto']  the map from shutter frames, from flats of several exposure times, or the first there is
 * @param {boolean} [opts.fringe=false]  subtract fringe frames
 * @param {string} [opts.fringeLights='']  filters (comma or space separated) whose fringe frames may be made from the lights
 * @returns {{masters: Object[], lights: Object[], notes: string[]}}
 */
/** The master kind of a frame found: a master anywhere, or, in a Masters folder, a frame whose IMAGETYP names a calibration kind. */
const existingKind = (f) => f.info.master ?? (isMastersDir(f.dir) && f.info.typeKind && f.info.typeKind !== 'shutter' && f.info.typeKind !== 'fringe' ? f.info.typeKind : null);

export function planCalibration(frames, opts = {}) {
  const o = { flatMethod: 'one', scaleDarks: true, bias: true, dark: true, flat: true, shutter: false, shutterFrom: 'auto', fringe: false, fringeLights: '', ...opts };
  const fringeFilters = new Set(String(o.fringeLights ?? '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean));
  const raw = frames.filter((f) => !inCalibratedDir(f.dir) && !isMastersDir(f.dir) && !f.info.master && !f.info.mask && f.role !== 'skip');
  const existing = frames.filter((f) => !inCalibratedDir(f.dir) && existingKind(f))
    .map((f) => ({ kind: existingKind(f), level: isMastersDir(f.dir) ? parentDir(f.dir) : f.dir, path: f.path, info: f.info, frame: f, existing: true, biasSubtracted: f.info.biasSubtracted }));
  const masters = [];
  const notes = new Set();

  /** The nearest existing or planned master of a kind matching info, at or above dir. */
  const nearestMaster = (kind, info, dir, mopts) => {
    let best = null;
    for (const m of [...existing, ...masters]) {
      if (m.kind !== kind || !isAncestorOrSelf(m.level, dir) || !matches(kind, m.info, info, mopts)) continue;
      const better = !best || depth(m.level) > depth(best.level)
        || (depth(m.level) === depth(best.level) && kind === 'dark' && mopts?.anyExposure && (m.info.exptime ?? 0) > (best.info.exptime ?? 0))
        || (depth(m.level) === depth(best.level) && m.existing && !best.existing && !(kind === 'dark' && mopts?.anyExposure && (m.info.exptime ?? 0) < (best.info.exptime ?? 0)));
      if (better) best = m;
    }
    return best;
  };

  /** The nearest raw frames for a master of a kind: {level, frames} or null. */
  const nearestFrames = (kind, info, dir, mopts) => {
    for (const role of SOURCE_ROLES[kind]) {
      const cand = raw.filter((f) => f.role === role && matches(kind, f.info, info, mopts));
      if (!cand.length) continue;
      let level = null;
      for (const f of cand) {
        const c = commonDir(f.dir, dir);
        if (level === null || depth(c) > depth(level)) level = c;
      }
      let picked = cand.filter((f) => commonDir(f.dir, dir) === level);
      if (kind === 'dark' && mopts?.anyExposure) {
        // Scaling: the longest exposure there
        const tmax = Math.max(...picked.map((f) => f.info.exptime ?? 0));
        picked = picked.filter((f) => sameExposure(f.info.exptime, tmax));
      }
      return { level, frames: picked, role };
    }
    return null;
  };

  /** A master for kind, info, as seen from folder dir: found or planned. */
  const need = (kind, info, dir, mopts) => {
    const m = nearestMaster(kind, info, dir, mopts);
    const f = nearestFrames(kind, info, dir, mopts);
    if (m && (!f || depth(m.level) >= depth(f.level))) return m;
    if (!f) return null;
    const minfo = { ...f.frames[0].info, filter: f.frames[0].info.filter, exptime: kind === 'dark' ? f.frames[0].info.exptime : kind === 'bias' ? 0 : undefined };
    const job = { kind, level: f.level, info: minfo, frames: f.frames, role: f.role, existing: false };
    job.path = join(join(f.level, MASTERS_FOLDER), masterName(kind, minfo));
    // A master planned with the same file name is the same master
    const same = masters.find((x) => x.path === job.path);
    if (same) return same;
    masters.push(job);
    resolveInputs(job);
    return job;
  };

  /** The dark for an exposure time seen from dir: {master, factor} or null. */
  const darkFor = (info, dir, bias) => {
    if (!o.dark || !Number.isFinite(info.exptime)) return null;
    const matched = need('dark', info, dir);
    if (matched) return { master: matched, factor: 1 };
    if (!o.scaleDarks || !bias) return null;
    const any = need('dark', info, dir, { anyExposure: true });
    if (!any || !any.biasSubtracted || !(any.info.exptime > 0)) return null;
    return { master: any, factor: info.exptime / any.info.exptime };
  };

  /** Corrections of one frame (a flat or a light) at a folder: bias and dark. */
  const corrections = (info, dir) => {
    const bias = o.bias ? need('bias', info, dir) : null;
    const dark = darkFor(info, dir, bias);
    return { bias: dark && !dark.master.biasSubtracted ? null : bias, dark };
  };

  function resolveInputs(job) {
    if (job.kind === 'bias') return;
    if (job.kind === 'dark') {
      job.bias = o.bias ? need('bias', job.info, job.level) : null;
      job.biasSubtracted = !!job.bias;
      return;
    }
    // Flats: each frame's own bias and dark (twilight flats differ in exposure), and the shutter map
    job.perFrame = job.frames.map((f) => corrections(f.info, job.level));
    if (job.kind !== 'shutter') job.shutter = shutterFor(job.info, job.level);
  }

  /**
   * The shutter map for a frame's geometry seen from dir: found, or planned
   * from shutter frames or from flats of several exposure times (at least
   * two exposure times in one filter, with at least three frames).
   */
  const shutterFor = (info, dir) => {
    if (!o.shutter) return null;
    const m = nearestMaster('shutter', info, dir);
    let f = o.shutterFrom !== 'flats' ? nearestFrames('shutter', info, dir) : null;
    if (f) f.method = 'lamp';
    if (!f && o.shutterFrom !== 'lamp') {
      const cand = raw.filter((x) => FLAT_ROLES.includes(x.role) && sameGeometry(x.info, info) && Number.isFinite(x.info.exptime) && x.info.exptime > 0);
      let level = null;
      for (const x of cand) { const c = commonDir(x.dir, dir); if (level === null || depth(c) > depth(level)) level = c; }
      const picked = cand.filter((x) => commonDir(x.dir, dir) === level);
      const byFilter = new Map();
      for (const x of picked) { const k = x.info.filter.toLowerCase(); if (!byFilter.has(k)) byFilter.set(k, []); byFilter.get(k).push(x); }
      const usable = [...byFilter.values()].filter((g) => g.length >= 3 && distinctExposures(g) >= 2);
      if (usable.length) f = { level, frames: usable.flat(), role: 'flats', method: 'flats' };
    }
    if (m && (!f || depth(m.level) >= depth(f.level))) return m;
    if (!f) return null;
    const minfo = { ...f.frames[0].info, filter: '', exptime: undefined };
    const path = join(join(f.level, MASTERS_FOLDER), masterName('shutter', minfo));
    const same = masters.find((x) => x.path === path);
    if (same) return same;
    const job = { kind: 'shutter', level: f.level, info: minfo, frames: f.frames, role: f.role, method: f.method, existing: false, path };
    masters.push(job);
    job.perFrame = job.frames.map((x) => corrections(x.info, job.level));
    return job;
  };

  /** The fringe map for a light seen from dir: found, or planned from fringe frames, or from the lights in the filters named. */
  const fringeFor = (info, dir) => {
    if (!o.fringe) return null;
    const m = nearestMaster('fringe', info, dir);
    let f = nearestFrames('fringe', info, dir);
    if (!f && fringeFilters.has(info.filter.toLowerCase())) {
      const cand = raw.filter((x) => x.role === 'light' && matches('fringe', x.info, info));
      let level = null;
      for (const x of cand) { const c = commonDir(x.dir, dir); if (level === null || depth(c) > depth(level)) level = c; }
      const picked = cand.filter((x) => commonDir(x.dir, dir) === level);
      if (picked.length >= 3) f = { level, frames: picked, role: 'light' };
    }
    if (m && (!f || depth(m.level) >= depth(f.level))) return m;
    if (!f) return null;
    const minfo = { ...f.frames[0].info, exptime: undefined };
    const path = join(join(f.level, MASTERS_FOLDER), masterName('fringe', minfo));
    const same = masters.find((x) => x.path === path);
    if (same) return same;
    const job = { kind: 'fringe', level: f.level, info: minfo, frames: f.frames, role: f.role, existing: false, path };
    masters.push(job);
    // Each frame calibrated in full first: bias, dark, shutter and flat
    job.perFrame = job.frames.map((x) => ({ ...corrections(x.info, job.level), flat: flatFor(x.info, job.level), shutter: shutterFor(x.info, job.level) }));
    return job;
  };

  /** The flat for a light seen from dir. */
  const flatFor = (info, dir) => {
    if (!o.flat) return null;
    if (o.flatMethod !== 'two') return need('flat', info, dir);
    const done = nearestMaster('flat2', info, dir);
    const pixel = need('pixel', info, dir);
    const illum = need('illum', info, dir);
    if (!pixel && !illum) return done ?? null;
    if (!pixel || !illum) {
      notes.add(!illum
        ? `No illumination (twilight) flats for filter ${info.filter || '(none)'}: the pixel flat is used alone.`
        : `No pixel (dome or lamp) flats for filter ${info.filter || '(none)'}: the twilight flat is used alone.`);
      return pixel ?? illum;
    }
    const level = depth(pixel.level) >= depth(illum.level) ? pixel.level : illum.level;
    if (done && depth(done.level) >= depth(level)) return done;
    const minfo = { ...pixel.info };
    const path = join(join(level, MASTERS_FOLDER), masterName('flat2', minfo));
    let job = masters.find((x) => x.path === path);
    if (!job) {
      job = { kind: 'flat2', level, info: minfo, frames: [], existing: false, path, pixel, illum };
      masters.push(job);
    }
    return job;
  };

  const lights = [];
  for (const f of raw.filter((x) => x.role === 'light')) {
    const c = corrections(f.info, f.dir);
    const flat = flatFor(f.info, f.dir);
    const shutter = shutterFor(f.info, f.dir);
    const fringe = fringeFor(f.info, f.dir);
    const light = {
      frame: f, path: f.path, dir: f.dir, bias: c.bias, dark: c.dark, flat, shutter, fringe,
      out: join(join(f.dir, CALIBRATED_FOLDER), calibratedName(f.name)),
      notes: [],
    };
    if (o.bias && !c.bias && !(c.dark && !c.dark.master.biasSubtracted)) light.notes.push('no bias');
    if (o.dark && !c.dark) light.notes.push(Number.isFinite(f.info.exptime) ? `no dark for ${exposureText(f.info.exptime)}` : 'no exposure time for a dark');
    if (c.dark && c.dark.factor !== 1) light.notes.push(`dark scaled ×${c.dark.factor.toFixed(3)}`);
    if (o.flat && !flat) light.notes.push(`no flat for ${f.info.filter || 'no filter'}`);
    if (o.shutter && !shutter) light.notes.push('no shutter map (no shutter frames, nor flats of several exposure times)');
    if (o.shutter && shutter && !Number.isFinite(f.info.exptime)) light.notes.push('no exposure time for the shutter map');
    if (o.fringe && !fringe && fringeFilters.has(f.info.filter.toLowerCase())) light.notes.push(`no fringe map for ${f.info.filter} (fringe frames, or at least 3 lights)`);
    const dt = c.dark?.master.info.temp;
    if (Number.isFinite(dt) && Number.isFinite(f.info.temp) && Math.abs(dt - f.info.temp) > 2) light.notes.push(`dark ${dt.toFixed(1)} °C, light ${f.info.temp.toFixed(1)} °C`);
    lights.push(light);
  }
  // Masters in the order they have to be made
  const order = { bias: 0, dark: 1, shutter: 1.5, pixel: 2, illum: 3, flat: 2, flat2: 4, fringe: 5 };
  masters.sort((a, b) => order[a.kind] - order[b.kind]);
  const usedExisting = new Set();
  for (const l of lights) for (const m of [l.bias, l.dark?.master, l.flat, l.shutter, l.fringe]) if (m?.existing) usedExisting.add(m);
  for (const m of masters) for (const x of dependencies(m)) if (x?.existing) usedExisting.add(x);
  return { masters, existing: [...usedExisting], lights, notes: [...notes] };
}

// ---------------------------------------------------------------- overscan

/**
 * How the overscan is used. The overscan is never subtracted pixel by pixel or
 * line by line: that would add its read noise to every pixel (as stripes). A
 * smooth function fitted to it is subtracted instead: its mean or median (one
 * level per image), or a low-order polynomial or a cubic spline along it (for
 * a bias that changes during the readout).
 */
export const OVERSCAN_MODES = {
  none: 'None',
  mean: 'Mean',
  median: 'Median',
  poly: 'Polynomial along the overscan',
  spline: 'Spline along the overscan',
};

/**
 * A FITS image section such as '[2049:2080,1:2048]' (1-based, inclusive, x
 * then y; either end first) as 0-based inclusive bounds {x0, x1, y0, y1}, or
 * null when it isn't one.
 */
export function parseSection(text) {
  const m = /^\s*\[\s*(\d+)\s*:\s*(\d+)\s*,\s*(\d+)\s*:\s*(\d+)\s*\]\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  const [a, b, c, d] = m.slice(1).map(Number);
  if (!a || !b || !c || !d) return null;
  return { x0: Math.min(a, b) - 1, x1: Math.max(a, b) - 1, y0: Math.min(c, d) - 1, y1: Math.max(c, d) - 1 };
}

/** A section as FITS writes it: '[x1:x2,y1:y2]', 1-based. */
export const sectionText = (r) => `[${r.x0 + 1}:${r.x1 + 1},${r.y0 + 1}:${r.y1 + 1}]`;

/**
 * The overscan and trim of a raw frame, from the sections given or else its
 * header (BIASSEC; TRIMSEC, else DATASEC): {bias, trim, lines, mode} or null
 * when the overscan isn't used or there is no valid overscan section. `lines`
 * is 'rows' when the overscan is a band of columns (one value per row) and
 * 'columns' when it is a band of rows.
 */
export function overscanOf(header, width, height, { mode = 'none', biassec = '', trimsec = '' } = {}) {
  if (!mode || mode === 'none') return null;
  const inside = (r) => r && r.x1 < width && r.y1 < height;
  const bias = parseSection(biassec || header.get('BIASSEC'));
  if (!inside(bias)) return null;
  let trim = parseSection(trimsec || header.get('TRIMSEC') || header.get('DATASEC'));
  if (!inside(trim)) trim = null;
  const lines = bias.x1 - bias.x0 < bias.y1 - bias.y0 ? 'rows' : 'columns';
  return { bias, trim, lines, mode };
}

/** Raw frames with their overscan and trim, sized as trimmed (Mira's masters are left as they are). */
export function withOverscan(frames, opts = {}) {
  return frames.map((f) => {
    if (f.info.master || isMastersDir(f.dir)) return { ...f, overscan: null };
    const os = overscanOf(f.header, f.info.rawWidth ?? f.info.width, f.info.rawHeight ?? f.info.height, opts);
    const rawWidth = f.info.rawWidth ?? f.info.width, rawHeight = f.info.rawHeight ?? f.info.height;
    const t = os?.trim;
    return { ...f, overscan: os, info: { ...f.info, rawWidth, rawHeight, width: t ? t.x1 - t.x0 + 1 : rawWidth, height: t ? t.y1 - t.y0 + 1 : rawHeight } };
  });
}

const medianOf = (v, n) => {
  if (!n) return NaN;
  const s = v.subarray(0, n).sort();
  return n % 2 ? s[n >> 1] : 0.5 * (s[(n >> 1) - 1] + s[n >> 1]);
};

/**
 * A least-squares polynomial with `terms` terms (1 = a constant, 2 = a line…)
 * through (x, y), refitted up to three times leaving out points more than 3σ off
 * (σ from the median absolute residual).
 * @returns {(x: number) => number}
 */
export function fitAlong(xs, ys, terms) {
  const n = xs.length;
  if (!n) return () => NaN;
  const lo = Math.min(...xs), hi = Math.max(...xs);
  const c = (lo + hi) / 2, h = Math.max(1, (hi - lo) / 2);
  const k = Math.max(1, Math.min(terms, n));
  const use = new Uint8Array(n).fill(1);
  let coef = new Float64Array(k);
  const value = (x) => { const t = (x - c) / h; let v = 0; for (let j = k - 1; j >= 0; j--) v = v * t + coef[j]; return v; };
  for (let it = 0; it < 4; it++) {
    const A = Array.from({ length: k }, () => new Float64Array(k + 1));
    for (let i = 0; i < n; i++) {
      if (!use[i] || !Number.isFinite(ys[i])) continue;
      const t = (xs[i] - c) / h;
      const p = new Float64Array(k);
      p[0] = 1;
      for (let j = 1; j < k; j++) p[j] = p[j - 1] * t;
      for (let r = 0; r < k; r++) { for (let q = 0; q < k; q++) A[r][q] += p[r] * p[q]; A[r][k] += p[r] * ys[i]; }
    }
    // Gaussian elimination with partial pivoting
    for (let col = 0; col < k; col++) {
      let piv = col;
      for (let r = col + 1; r < k; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      [A[col], A[piv]] = [A[piv], A[col]];
      if (!A[col][col]) continue;
      for (let r = 0; r < k; r++) {
        if (r === col) continue;
        const f = A[r][col] / A[col][col];
        for (let q = col; q <= k; q++) A[r][q] -= f * A[col][q];
      }
    }
    coef = Float64Array.from(A.map((row, j) => (row[j] ? row[k] / row[j] : 0)));
    // σ of the residuals, robustly (1.4826 × their median absolute value), so that one bad line can't hide
    const res = [];
    for (let i = 0; i < n; i++) if (use[i] && Number.isFinite(ys[i])) res.push(Math.abs(ys[i] - value(xs[i])));
    res.sort((a, b) => a - b);
    let sd = res.length ? 1.4826 * (res.length % 2 ? res[res.length >> 1] : 0.5 * (res[res.length / 2 - 1] + res[res.length / 2])) : 0;
    if (!(sd > 0)) sd = Math.sqrt(res.reduce((t, r) => t + r * r, 0) / Math.max(1, res.length - k));
    let changed = false;
    for (let i = 0; i < n; i++) {
      const ok = Number.isFinite(ys[i]) && Math.abs(ys[i] - value(xs[i])) <= 3 * sd;
      if (!!use[i] !== ok && sd > 0) { use[i] = ok ? 1 : 0; changed = true; }
    }
    if (!changed) break;
  }
  return value;
}

/**
 * A natural cubic spline through knots (x ascending), extended linearly past
 * the first and last knots.
 * @returns {(x: number) => number}
 */
export function cubicSpline(xs, ys) {
  const n = xs.length;
  if (n === 0) return () => NaN;
  if (n === 1) return () => ys[0];
  // Second derivatives (natural: zero at the ends), by the tridiagonal algorithm
  const m = new Float64Array(n), u = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const sig = (xs[i] - xs[i - 1]) / (xs[i + 1] - xs[i - 1]);
    const p = sig * m[i - 1] + 2;
    m[i] = (sig - 1) / p;
    u[i] = (6 * ((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) - (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1])) / (xs[i + 1] - xs[i - 1]) - sig * u[i - 1]) / p;
  }
  m[n - 1] = 0;
  for (let i = n - 2; i >= 0; i--) m[i] = m[i] * m[i + 1] + u[i];
  const slope = (i) => { // the derivative at knot i (for extending past the ends)
    const j = i === 0 ? 0 : n - 2;
    const h = xs[j + 1] - xs[j];
    return i === 0 ? (ys[1] - ys[0]) / h - (h * (2 * m[0] + m[1])) / 6 : (ys[n - 1] - ys[n - 2]) / h + (h * (m[n - 2] + 2 * m[n - 1])) / 6;
  };
  const s0 = slope(0), s1 = slope(n - 1);
  return (x) => {
    if (x <= xs[0]) return ys[0] + s0 * (x - xs[0]);
    if (x >= xs[n - 1]) return ys[n - 1] + s1 * (x - xs[n - 1]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const k = (lo + hi) >> 1; if (xs[k] > x) hi = k; else lo = k; }
    const h = xs[hi] - xs[lo], A = (xs[hi] - x) / h, B = (x - xs[lo]) / h;
    return A * ys[lo] + B * ys[hi] + ((A ** 3 - A) * m[lo] + (B ** 3 - B) * m[hi]) * h * h / 6;
  };
}

/** The mean of values, leaving out those more than 3σ from the median (σ from the median absolute deviation), such as cosmic rays. */
function clippedMean(v, n) {
  if (!n) return NaN;
  const s = v.subarray(0, n);
  const med = medianOf(Float32Array.from(s), n);
  const dev = Float32Array.from(s, (x) => Math.abs(x - med));
  const sd = 1.4826 * medianOf(dev, n);
  let t = 0, k = 0;
  for (let i = 0; i < n; i++) if (!(sd > 0) || Math.abs(s[i] - med) <= 3 * sd) { t += s[i]; k++; }
  return k ? t / k : med;
}

/**
 * A frame source with the overscan subtracted and trimmed (see overscanOf),
 * read strip by strip from a raw frame source. What is subtracted is a smooth
 * function fitted to the overscan, never its pixels: the overscan is read once
 * (for a band of columns, every row of it; for a band of rows, those rows),
 * reduced to one value per line (the median of the line's overscan pixels),
 * and fitted along the lines: by the mean or median of all the overscan's
 * pixels (one level), by a polynomial of `order` terms with outlying lines
 * left out, or by a natural cubic spline through the medians of `pieces`
 * equal stretches of lines. Values at or above `saturation` become blank
 * first (saturation is a raw level).
 * @param {{width: number, height: number, read: Function}} raw
 * @param {ReturnType<typeof overscanOf>} os
 * @param {{order?: number, pieces?: number, saturation?: number}} [opts]
 */
export function overscanSource(raw, os, { order = 3, pieces = 4, saturation } = {}) {
  const T = os.trim ?? { x0: 0, y0: 0, x1: raw.width - 1, y1: raw.height - 1 };
  const B = os.bias;
  const W = raw.width;
  const width = T.x1 - T.x0 + 1, height = T.y1 - T.y0 + 1;
  const sat = Number.isFinite(saturation) ? saturation : Infinity;
  const rowsBand = os.lines === 'rows'; // a band of columns: one value per row
  let prep = null;
  const prepare = async () => {
    // One value per line (row or column) of the overscan, and all its pixels
    const lineIdx = [], lineVal = [];
    const pix = new Float32Array((B.x1 - B.x0 + 1) * (B.y1 - B.y0 + 1));
    let np = 0;
    const scratch = new Float32Array(Math.max(B.x1 - B.x0 + 1, B.y1 - B.y0 + 1));
    if (rowsBand) {
      for (let y = B.y0; y <= B.y1; y += 256) {
        const y1 = Math.min(B.y1 + 1, y + 256);
        const strip = await raw.read(y, y1);
        for (let r = 0; r < y1 - y; r++) {
          let k = 0;
          for (let x = B.x0; x <= B.x1; x++) { const v = strip[r * W + x]; if (v === v && v < sat) { scratch[k++] = v; pix[np++] = v; } }
          if (k) { lineIdx.push(y + r); lineVal.push(medianOf(scratch, k)); }
        }
      }
    } else {
      const rows = await raw.read(B.y0, B.y1 + 1);
      const nr = B.y1 - B.y0 + 1;
      for (let x = B.x0; x <= B.x1; x++) {
        let k = 0;
        for (let r = 0; r < nr; r++) { const v = rows[r * W + x]; if (v === v && v < sat) { scratch[k++] = v; pix[np++] = v; } }
        if (k) { lineIdx.push(x); lineVal.push(medianOf(scratch, k)); }
      }
    }
    if (os.mode === 'mean') { const c = clippedMean(pix, np); return () => c; }
    if (os.mode === 'median') { const c = medianOf(pix, np); return () => c; }
    if (os.mode === 'poly') return fitAlong(lineIdx, lineVal, order);
    // Spline: knots at the medians of equal stretches of lines
    const n = lineIdx.length;
    const k = Math.max(1, Math.min(Math.round(pieces), Math.floor(n / 3) || 1));
    const kx = [], ky = [];
    for (let j = 0; j < k; j++) {
      const a = Math.floor((j * n) / k), b = Math.floor(((j + 1) * n) / k);
      if (b <= a) continue;
      kx.push((lineIdx[a] + lineIdx[b - 1]) / 2);
      ky.push(medianOf(Float32Array.from(lineVal.slice(a, b)), b - a));
    }
    return cubicSpline(kx, ky);
  };
  return {
    width,
    height,
    overscan: os,
    wide: !!raw.wide,
    read: async (y0, y1) => {
      if (!prep) prep = prepare();
      const f = await prep;
      const ry0 = T.y0 + y0, ry1 = T.y0 + y1;
      const strip = await raw.read(ry0, ry1);
      const out = pixelsLike(strip, (y1 - y0) * width); // (the raw frame's precision)
      // For a band of rows, the fitted value of each column (the same for every row)
      const colv = rowsBand ? null : Float64Array.from({ length: width }, (_, i) => f(T.x0 + i));
      for (let r = 0; r < ry1 - ry0; r++) {
        const off = r * W, o = r * width;
        const v = rowsBand ? f(ry0 + r) : 0;
        for (let x = T.x0; x <= T.x1; x++) {
          const raw0 = strip[off + x];
          out[o + x - T.x0] = raw0 >= sat ? NaN : raw0 - (rowsBand ? v : colv[x - T.x0]);
        }
      }
      return out;
    },
  };
}

/** One line of HISTORY describing a frame's overscan and trim. */
export function overscanNote(os, { order = 3, pieces = 4 } = {}) {
  if (!os) return null;
  const how = os.mode === 'mean' ? 'its mean' : os.mode === 'median' ? 'its median'
    : os.mode === 'poly' ? `a ${order}-term polynomial fitted along the ${os.lines}` : `a cubic spline of ${pieces} pieces fitted along the ${os.lines}`;
  return `Mira MX Spec: overscan ${sectionText(os.bias)} subtracted (${how})${os.trim ? `; trimmed to ${sectionText(os.trim)}` : ''}`;
}

// ---------------------------------------------------------------- making

/**
 * Smooth an image by the median of blocks of about `block` × `block` pixels,
 * interpolated bilinearly between block centers (and extrapolated linearly
 * from the outermost ones to the edges): only the large-scale pattern
 * is kept, and stars or defects inside a block don't move its median.
 */
export function smoothByBlocks(data, width, height, block) {
  const b = Math.max(2, Math.round(block));
  const nx = Math.max(1, Math.round(width / b));
  const ny = Math.max(1, Math.round(height / b));
  const grid = new Float64Array(nx * ny).fill(NaN);
  const vals = new Float32Array(Math.ceil(width / nx + 1) * Math.ceil(height / ny + 1));
  for (let j = 0; j < ny; j++) {
    const y0 = Math.floor((j * height) / ny), y1 = Math.floor(((j + 1) * height) / ny);
    for (let i = 0; i < nx; i++) {
      const x0 = Math.floor((i * width) / nx), x1 = Math.floor(((i + 1) * width) / nx);
      let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = data[y * width + x]; if (Number.isFinite(v)) vals[n++] = v; }
      if (n) { const s = vals.subarray(0, n).sort(); grid[j * nx + i] = n % 2 ? s[n >> 1] : 0.5 * (s[(n >> 1) - 1] + s[n >> 1]); }
    }
  }
  // Blocks with no values take their neighbors' mean
  for (let pass = 0; pass < nx + ny && grid.some((v) => Number.isNaN(v)); pass++) {
    const copy = grid.slice();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (!Number.isNaN(copy[j * nx + i])) continue;
      let s = 0, n = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di, c = j + dj;
        if (a >= 0 && a < nx && c >= 0 && c < ny && !Number.isNaN(copy[c * nx + a])) { s += copy[c * nx + a]; n++; }
      }
      if (n) grid[j * nx + i] = s / n;
    }
  }
  // Bilinear between block centers, extended linearly past the outer centers
  // (to the edges) so that a gradient carries on to the edge of the image
  const cell = (g, n) => {
    if (n === 1) return [0, 0, 0];
    const i0 = Math.min(n - 2, Math.max(0, Math.floor(g)));
    return [i0, i0 + 1, g - i0];
  };
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const [j0, j1, fy] = cell(((y + 0.5) * ny) / height - 0.5, ny);
    for (let x = 0; x < width; x++) {
      const [i0, i1, fx] = cell(((x + 0.5) * nx) / width - 0.5, nx);
      const a = grid[j0 * nx + i0] * (1 - fx) + grid[j0 * nx + i1] * fx;
      const c = grid[j1 * nx + i0] * (1 - fx) + grid[j1 * nx + i1] * fx;
      out[y * width + x] = a * (1 - fy) + c * fy;
    }
  }
  return out;
}

/** The median of the finite values of an array (sampled to at most `max`). */
function finiteMedian(a, max = 200000) {
  const step = Math.max(1, Math.floor(a.length / max));
  const v = [];
  for (let i = 0; i < a.length; i += step) if (a[i] === a[i] && a[i] !== Infinity && a[i] !== -Infinity) v.push(a[i]);
  if (!v.length) return NaN;
  v.sort((x, y) => x - y);
  return v.length % 2 ? v[v.length >> 1] : 0.5 * (v[v.length / 2 - 1] + v[v.length / 2]);
}

/** The robust spread (1.4826 × median absolute deviation) of an array's finite values. */
function madOf(a, center = finiteMedian(a)) {
  const step = Math.max(1, Math.floor(a.length / 200000));
  const d = [];
  for (let i = 0; i < a.length; i += step) if (a[i] === a[i]) d.push(Math.abs(a[i] - center));
  if (!d.length) return NaN;
  d.sort((x, y) => x - y);
  return 1.4826 * d[d.length >> 1];
}

/** Block means of an image (factor × factor pixels; blank pixels left out). */
export function binByMean(data, width, height, factor) {
  const W = Math.floor(width / factor), H = Math.floor(height / factor);
  const out = new Float32Array(W * H);
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    let s = 0, n = 0;
    for (let dy = 0; dy < factor; dy++) { const row = (Y * factor + dy) * width + X * factor; for (let dx = 0; dx < factor; dx++) { const v = data[row + dx]; if (v === v) { s += v; n++; } } }
    out[Y * W + X] = n ? s / n : NaN;
  }
  return { data: out, width: W, height: H };
}

/**
 * A binned image brought back to full size, bilinear between the centers of
 * its pixels (held at the outer centers out to the edges).
 */
export function unbin(data, w, h, factor, width, height) {
  const out = new Float32Array(width * height);
  const cell = (g, n) => { const c = Math.min(n - 1, Math.max(0, g)); const i0 = Math.min(n - 2, Math.floor(c)); return n < 2 ? [0, 0, 0] : [i0, i0 + 1, c - i0]; };
  for (let y = 0; y < height; y++) {
    const [j0, j1, fy] = cell((y + 0.5) / factor - 0.5, h);
    for (let x = 0; x < width; x++) {
      const [i0, i1, fx] = cell((x + 0.5) / factor - 0.5, w);
      const a = data[j0 * w + i0] * (1 - fx) + data[j0 * w + i1] * fx;
      const b = data[j1 * w + i0] * (1 - fx) + data[j1 * w + i1] * fx;
      out[y * width + x] = a * (1 - fy) + b * fy;
    }
  }
  return out;
}

/**
 * Fit a shutter map to frames of a uniform source at several exposure
 * times, pixel by pixel, by weighted least squares.
 *  - method 'lamp' (shutter frames of a steady lamp): S = a·t + c, so
 *    δt = c/a, in seconds (Zissell 2000; with two exposure times this is his
 *    formula); weights 1/S, the counts' Poisson noise.
 *  - method 'flats' (flats whose level differs from frame to frame, such as
 *    twilight flats): each frame divided by its level (its central median),
 *    N = N∞·(1 + δt/t), fitted against 1/t (Pollacco et al. 2006). Exactly,
 *    since the level itself was exposed for t + δc (δc at the center),
 *    N = N∞·(t + δt)/(t + δc) = N∞·(1 + (δt − δc)·u) with u = 1/(t + δc):
 *    δc is found first, as the value that fits all pixels best (it bends
 *    N against 1/t when δc/t is not small), then N = a + b·u is fitted with
 *    weights ∝ the level, and δt − δc = b/a. The map is relative to the
 *    center: its central median is 0.
 * Frames are grouped by filter (the flat's pattern differs from filter to
 * filter); each group needs two exposure times or more, and the groups' maps
 * are averaged, weighted by how well each constrains the fit.
 * @param {{data: Float32Array, exptime: number, filter?: string}[]} frames  same-size images, bias (and dark) subtracted
 * @param {'lamp'|'flats'} method
 * The correction of a frame of exposure t is then (t + δc)/(t + δc + δt),
 * δc = 0 for a lamp's absolute map: the center keeps its level.
 * @returns {{delta: Float32Array, groups: {filter: string, n: number, tmin: number, tmax: number, center: number|null}[], relative: boolean, center: number}|null}
 */
export function fitShutterMap(frames, width, height, method = 'flats') {
  const n = width * height;
  const groups = new Map();
  for (const f of frames) { const k = String(f.filter ?? '').toLowerCase(); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
  const sum = new Float64Array(n), wsum = new Float64Array(n);
  const used = [];
  const central = (d) => { const x0 = Math.floor(width / 4), x1 = Math.ceil(3 * width / 4), y0 = Math.floor(height / 4), y1 = Math.ceil(3 * height / 4); const v = []; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) v.push(d[y * width + x]); return finiteMedian(Float32Array.from(v)); };
  for (const [key, g] of groups) {
    const ts = [];
    for (const f of g) if (!ts.some((t) => sameExposure(t, f.exptime))) ts.push(f.exptime);
    if (ts.length < 2 || g.length < 2) continue;
    const level = g.map((f) => central(f.data));
    if (!level.every((v) => v > 0)) continue;
    const ws = g.map((f, k) => (method === 'lamp' ? 1 / level[k] : level[k]));
    // Flats: the center's own extra exposure δc, from the fit of every 1 in `stride` pixels
    let dc = 0;
    if (method !== 'lamp' && ts.length >= 3) {
      const tmin = Math.min(...ts), stride = Math.max(1, Math.floor(n / 20000));
      const chi2 = (d) => {
        const u = g.map((f) => 1 / (f.exptime + d));
        let total = 0;
        for (let i = 0; i < n; i += stride) {
          let S = 0, Sx = 0, Sy = 0, Sxx = 0, Sxy = 0, Syy = 0;
          for (let k = 0; k < g.length; k++) { const v = g[k].data[i]; if (!(v === v)) continue; const y = v / level[k], w = ws[k], x = u[k]; S += w; Sx += w * x; Sy += w * y; Sxx += w * x * x; Sxy += w * x * y; Syy += w * y * y; }
          const den = S * Sxx - Sx * Sx;
          if (!(den > 0)) continue;
          const b = (S * Sxy - Sx * Sy) / den, a = (Sy - b * Sx) / S;
          total += Syy - a * Sy - b * Sxy;
        }
        return total;
      };
      const lo = -0.5 * tmin, step = tmin / 20, vals = [];
      for (let j = 0; j <= 50; j++) vals.push(chi2(lo + j * step));
      let best = 0;
      vals.forEach((v, j) => { if (v < vals[best]) best = j; });
      dc = lo + best * step;
      if (best > 0 && best < vals.length - 1) { const [a0, a1, a2] = [vals[best - 1], vals[best], vals[best + 1]]; const den = a0 - 2 * a1 + a2; if (den > 0) dc += 0.5 * step * (a0 - a2) / den; }
    }
    // x of each frame
    const xs = g.map((f) => (method === 'lamp' ? f.exptime : 1 / (f.exptime + dc)));
    // How well the group pins down the slope: Σw (x − x̄)², scaled to be comparable between groups
    const W = ws.reduce((t, w) => t + w, 0), xm = xs.reduce((t, x, k) => t + ws[k] * x, 0) / W;
    let info = 0; for (let k = 0; k < g.length; k++) info += ws[k] * (xs[k] - xm) ** 2;
    if (!(info > 0)) continue;
    for (let i = 0; i < n; i++) {
      let S = 0, Sx = 0, Sy = 0, Sxx = 0, Sxy = 0;
      for (let k = 0; k < g.length; k++) {
        const v = g[k].data[i];
        if (!(v === v)) continue;
        const y = method === 'lamp' ? v : v / level[k], w = ws[k], x = xs[k];
        S += w; Sx += w * x; Sy += w * y; Sxx += w * x * x; Sxy += w * x * y;
      }
      const den = S * Sxx - Sx * Sx;
      if (!(den > 0)) continue;
      const slope = (S * Sxy - Sx * Sy) / den, icpt = (Sy - slope * Sx) / S;
      const d = method === 'lamp' ? icpt / slope : slope / icpt;
      if (!Number.isFinite(d)) continue;
      // Each group's weight: its information, relative to the frames' typical value at this pixel
      const wg = method === 'lamp' ? info * slope * slope : info;
      sum[i] += wg * d; wsum[i] += wg;
    }
    used.push({ filter: g[0].filter ?? '', n: g.length, tmin: Math.min(...ts), tmax: Math.max(...ts), center: method === 'lamp' ? null : dc });
  }
  if (!used.length) return null;
  // The center's own extra exposure (flats): the groups' values, weighted by their frames
  const withC = used.filter((g) => Number.isFinite(g.center));
  const center = method === 'lamp' ? 0 : withC.length ? withC.reduce((t, g) => t + g.n * g.center, 0) / withC.reduce((t, g) => t + g.n, 0) : 0;
  const delta = new Float32Array(n);
  for (let i = 0; i < n; i++) delta[i] = wsum[i] > 0 ? sum[i] / wsum[i] : NaN;
  if (method !== 'lamp') {
    const c = central(delta);
    if (Number.isFinite(c)) for (let i = 0; i < n; i++) delta[i] -= c;
  }
  return { delta, groups: used, relative: method !== 'lamp', center };
}

/**
 * A light's fringe amplitude: the factor a by which the fringe map F best
 * matches the light's rows L (calibrated, before the fringes), by least
 * squares, after the light's smooth background (block medians) is taken
 * away; stars and other pixels more than 3σ above the background are left
 * out. With its standard error, and the light's sky level there.
 * @returns {{a: number, sigma: number, n: number, sky: number}|null}
 */
export function fitFringeScale(L, F, width, height, block = 128) {
  const bg = smoothByBlocks(L, width, height, block);
  const R = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) R[i] = L[i] - bg[i];
  const sig = madOf(R, 0);
  if (!(sig > 0)) return null;
  let sff = 0, srf = 0, n = 0;
  for (let i = 0; i < L.length; i++) {
    const r = R[i], f = F[i];
    if (!(r === r && f === f) || r > 3 * sig || r < -5 * sig) continue;
    sff += f * f; srf += r * f; n++;
  }
  if (!(sff > 0) || n < 10) return null;
  const a = srf / sff;
  let ss = 0;
  for (let i = 0; i < L.length; i++) { const r = R[i], f = F[i]; if (!(r === r && f === f) || r > 3 * sig || r < -5 * sig) continue; ss += (r - a * f) ** 2; }
  return { a, sigma: Math.sqrt(ss / Math.max(1, n - 1) / sff), n, sky: finiteMedian(bg) };
}

/**
 * One frame's fringes, as a fraction of its sky: the calibrated frame less
 * its smooth background (block medians), with stars and other bright
 * pixels (more than 3σ above the background, and their neighbors) blank,
 * divided by its sky level.
 * @returns {{data: Float32Array, sky: number}|null}
 */
export function fringeResidual(data, width, height, block = 128) {
  const bg = smoothByBlocks(data, width, height, block);
  const sky = finiteMedian(bg);
  if (!(sky > 0)) return null;
  const R = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) R[i] = data[i] - bg[i];
  const sig = madOf(R, 0);
  const bad = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) if (!(R[i] === R[i]) || R[i] > 3 * sig) bad[i] = 1;
  const out = new Float32Array(data.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    let masked = bad[i];
    if (!masked) for (let dy = -1; dy <= 1 && !masked; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < width && yy < height && bad[yy * width + xx]) { masked = 1; break; } }
    out[i] = masked ? NaN : R[i] / sky;
  }
  return { data: out, sky };
}

/** Big-endian floating-point bytes of an array: 64-bit for BITPIX −64, else 32-bit (default: the array's own precision). */
export function floatBytes(data, bitpix = floatBitpix(data)) {
  const bpp = bitpix === -64 ? 8 : 4;
  const out = new Uint8Array(data.length * bpp);
  const view = new DataView(out.buffer);
  if (bpp === 8) for (let i = 0; i < data.length; i++) view.setFloat64(i * 8, data[i], false);
  else for (let i = 0; i < data.length; i++) view.setFloat32(i * 4, data[i], false);
  return out;
}

/** The BITPIX of a list of header cards. */
const bitpixOf = (cards) => Number(cards.find((c) => c.keyword === 'BITPIX')?.value ?? -32);

const card = (k, v, c = '') => parseCard(formatCard(k, v, c));
/** The COMMENT after CALSTAT that spells out its letters. */
const CALSTAT_COMMENT = card('COMMENT', undefined, 'CALSTAT: O overscan, B bias, D dark, S shutter, F flat, R fringe, M mask');
const SET_BY_MIRA = /^(MASTTYPE|FLATMETH|MIRAMAST|MIRABSUB|NCOMBINE|CALSTAT)$/;
const SECTIONS = /^(BIASSEC|TRIMSEC|DATASEC)$/;

/**
 * Header cards of a new image made from a frame's header (floating point:
 * `bitpix` −32, or −64 for 64-bit values). With an overscan, the section
 * keywords are dropped (the image is all data now) and the WCS reference
 * pixel moves with the trim.
 */
function newCards(header, info, extra, history, os = null, bitpix = -32) {
  const cards = header.cards.filter((c) => !SET_BY_MIRA.test(c.keyword) && !(c.keyword === 'COMMENT' && /^CALSTAT:/.test(c.comment ?? '')) && !(os && SECTIONS.test(c.keyword)));
  const crop = os?.trim ? { x0: os.trim.x0, y0: os.trim.y0 } : null;
  const base = imageCards(cards, { bitpix, axes: [info.width, info.height], keepScaling: false, singlePlane: true, crop, history });
  const at = base.findIndex((c) => c.keyword === 'DATE') + 1;
  base.splice(at, 0, ...extra);
  return base;
}

/** Write rows strip by strip in the header's BITPIX (−32 or −64), with the padding at the end. */
async function writeStrips(writer, strips, bitpix = -32) {
  let bytes = 0;
  for await (const s of strips) { const b = floatBytes(s, bitpix); bytes += b.length; await writer.write(b); }
  const pad = (BLOCK_SIZE - (bytes % BLOCK_SIZE)) % BLOCK_SIZE;
  if (pad) await writer.write(new Uint8Array(pad));
}

/** Write an image's header and then its rows, and, when given, a VARIANCE extension after it, then any more extensions' bytes (the FRAMES table). */
async function writeImage(writer, cards, strips, variance = null, more = []) {
  await writer.write(headerBytes(cards));
  await writeStrips(writer, strips, bitpixOf(cards));
  if (variance) { await writer.write(headerBytes(variance.cards)); await writeStrips(writer, variance.strips, bitpixOf(variance.cards)); }
  for (const b of more) await writer.write(b);
  await writer.close();
}

// ---------------------------------------------------------------- the frames of a master

/**
 * The columns of a master's table of frames, in the FRAMES extension (all of
 * them) and as shown (those that fit the kind of master): the frame, when it
 * was taken, its filter, exposure time and detector temperature, the median
 * of its central area before it was combined (after the bias and dark, for a
 * flat), how it was normalized (an offset added, for bias and dark frames; a
 * factor, for flats), and its difference from the master over the central
 * area (frame − master, or frame ÷ master for flats, each after its
 * normalization), which shows a frame unlike the others.
 */
export const FRAME_COLUMNS = [
  { key: 'file', ttype: 'FILE', label: 'Frame', unit: '' },
  { key: 'date', ttype: 'DATE-OBS', label: 'Date (DATE-OBS)', unit: '' },
  { key: 'filter', ttype: 'FILTER', label: 'Filter', unit: '' },
  { key: 'exptime', ttype: 'EXPTIME', label: 'Exposure (s)', unit: 's' },
  { key: 'temp', ttype: 'CCD-TEMP', label: 'Temp (°C)', unit: 'C' },
  { key: 'median', ttype: 'MEDIAN', label: 'Median', unit: 'adu' },
  { key: 'offset', ttype: 'OFFSET', label: 'Offset', unit: 'adu' },
  { key: 'scale', ttype: 'SCALE', label: 'Scale', unit: '' },
  { key: 'resid', ttype: 'RESIDUAL', label: 'Frame − master', unit: '' },
  { key: 'flagged', ttype: 'FLAGGED', label: 'Stands out', unit: '' },
];

/** The keys of the columns shown for a kind of master. */
export function frameColumnKeys(kind, rows = []) {
  const has = (k) => rows.some((r) => r[k] != null && r[k] === r[k] && r[k] !== '');
  return frameKeysFor(kind, has).filter((k) => k !== 'date' || has('date'));
}

function frameKeysFor(kind, has) {
  if (kind === 'bias') return ['file', 'date', 'temp', 'median', 'offset', 'resid', 'flagged'].filter((k) => k !== 'temp' || has('temp'));
  if (kind === 'dark') return ['file', 'date', 'exptime', 'temp', 'median', 'offset', 'resid', 'flagged'].filter((k) => (k !== 'temp' || has('temp')) && (k !== 'offset' || has('offset')));
  if (kind === 'flat' || kind === 'pixel' || kind === 'illum') return ['file', 'date', 'filter', 'exptime', 'median', 'scale', 'resid', 'flagged'];
  if (kind === 'flat2') return ['file'];
  return ['file', 'date', 'filter', 'exptime'];
}

/** A column's heading for a kind of master. */
export function frameColumnLabel(key, kind) {
  const isFlat = kind === 'flat' || kind === 'pixel' || kind === 'illum';
  if (key === 'resid') return isFlat ? 'Frame ÷ master' : 'Frame − master';
  if (key === 'median') return isFlat ? 'Median (after bias, dark)' : 'Median';
  if (key === 'file' && kind === 'flat2') return 'Masters multiplied';
  return FRAME_COLUMNS.find((c) => c.key === key)?.label ?? key;
}

/** A value of the table as text. */
export function frameCellText(key, v) {
  if (v == null || v !== v) return '';
  if (key === 'flagged') return v ? 'yes' : '';
  if (typeof v === 'string') return v;
  if (key === 'scale') return v.toPrecision(5);
  if (key === 'resid') return Math.abs(v) < 5e-5 ? '0.0000' : Math.abs(v) < 10 ? v.toFixed(4) : v.toFixed(2);
  if (key === 'exptime') return String(Number(v.toFixed(4)));
  if (key === 'temp') return v.toFixed(1);
  return Math.abs(v) < 0.005 ? '0.00' : v.toFixed(2);
}

/**
 * Mark the frames that stand out from the master: a difference (or a ratio
 * less 1) further from the frames' median than 5 robust standard deviations
 * of their differences and than a floor (0.5 adu or 0.1% of the master's
 * level for bias and dark frames, 0.3% for flats), so that frames which differ
 * only by noise are not marked. Needs 3 frames or more.
 */
export function flagFrames(rows, kind, masterMedian) {
  const isFlat = kind === 'flat' || kind === 'pixel' || kind === 'illum';
  const v = rows.map((r) => (r.resid == null || r.resid !== r.resid ? NaN : isFlat ? r.resid - 1 : r.resid));
  const ok = v.filter((x) => x === x);
  for (const r of rows) r.flagged = false;
  if (ok.length < 3) return 0;
  const med = (a) => { const s = Float64Array.from(a).sort(); const n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
  const c = med(ok), s = 1.4826 * med(ok.map((x) => Math.abs(x - c)));
  const floor = isFlat ? 0.003 : Math.max(0.5, 0.001 * Math.abs(masterMedian || 0));
  const thr = Math.max(5 * s, floor);
  let n = 0;
  rows.forEach((r, i) => { if (v[i] === v[i] && Math.abs(v[i] - c) > thr) { r.flagged = true; n++; } });
  return n;
}

/** The table of frames as lines of text, columns aligned (for the log). */
export function frameTableText(table) {
  const keys = frameColumnKeys(table.kind, table.rows);
  const cells = [keys.map((k) => frameColumnLabel(k, table.kind)), ...table.rows.map((r) => keys.map((k) => frameCellText(k, r[k])))];
  const w = keys.map((_, j) => Math.max(...cells.map((row) => row[j].length)));
  return cells.map((row) => row.map((c, j) => (j === 0 ? c.padEnd(w[j]) : c.padStart(w[j]))).join('  ').trimEnd());
}

/** The FRAMES binary table extension of a master (header and data, padded to whole blocks). */
export function framesTableBytes(table) {
  const rows = table.rows;
  const strLen = (k) => Math.max(1, ...rows.map((r) => new TextEncoder().encode(String(r[k] ?? '')).length));
  const cols = FRAME_COLUMNS.map((c) => {
    if (c.key === 'flagged') return { ...c, form: 'L', width: 1 };
    if (['file', 'date', 'filter'].includes(c.key)) { const n = strLen(c.key); return { ...c, form: `${n}A`, width: n }; }
    return { ...c, form: 'D', width: 8 };
  });
  const rowBytes = cols.reduce((t, c) => t + c.width, 0);
  const isFlat = table.kind === 'flat' || table.kind === 'pixel' || table.kind === 'illum';
  const cards = [
    card('XTENSION', 'BINTABLE', 'binary table extension'), card('BITPIX', 8), card('NAXIS', 2),
    card('NAXIS1', rowBytes, 'bytes per row'), card('NAXIS2', rows.length, 'frames'), card('PCOUNT', 0), card('GCOUNT', 1),
    card('TFIELDS', cols.length),
  ];
  cols.forEach((c, i) => {
    cards.push(card(`TTYPE${i + 1}`, c.ttype, c.key === 'resid' ? (isFlat ? 'frame / master, central median' : 'frame - master, central median') : c.key === 'median' ? (isFlat ? 'central median after bias and dark' : 'central median') : c.key === 'scale' ? 'flat frames: factor applied' : c.key === 'offset' ? 'bias and dark frames: offset added' : ''));
    cards.push(card(`TFORM${i + 1}`, c.form));
    if (c.unit && !(c.key === 'resid' && isFlat)) cards.push(card(`TUNIT${i + 1}`, c.unit));
  });
  cards.push(card('EXTNAME', 'FRAMES', 'the frames this master was made from'));
  cards.push(card('MASTTYPE', MASTER_KINDS[table.kind]?.masttype ?? '', 'the master'));
  if (Number.isFinite(table.masterMedian)) cards.push(card('MASTMED', +table.masterMedian.toPrecision(8), "master's central median"));
  const head = headerBytes(cards);
  const data = new Uint8Array(Math.ceil((rowBytes * rows.length) / BLOCK_SIZE) * BLOCK_SIZE);
  const view = new DataView(data.buffer);
  let at = 0;
  for (const r of rows) {
    for (const c of cols) {
      const v = r[c.key];
      if (c.form === 'L') data[at] = v ? 84 : 70; // 'T' / 'F'
      else if (c.form === 'D') view.setFloat64(at, v == null ? NaN : Number(v), false);
      else { data.fill(32, at, at + c.width); data.set(new TextEncoder().encode(String(v ?? '')).subarray(0, c.width), at); }
      at += c.width;
    }
  }
  const out = new Uint8Array(head.length + data.length);
  out.set(head, 0); out.set(data, head.length);
  return out;
}

/** A frame's row of its master's table, from its header (the statistics are filled in as the master is made). */
function frameMeta(f, header) {
  const date = header.get('DATE-OBS');
  return { file: f.name ?? f.path, date: typeof date === 'string' ? date.trim() : '', filter: f.info.filter ?? '', exptime: f.info.exptime ?? NaN, temp: f.info.temp ?? NaN, median: NaN, offset: NaN, scale: NaN, resid: NaN, flagged: false };
}

/** The FRAMES table of a master file, or null: {kind, rows, masterMedian}. */
export async function readFramesTable(blob) {
  const hdus = await scanFITSHeaders(blob);
  const h = hdus.find((x) => x.type === 'BINTABLE' && String(x.header.get('EXTNAME') ?? '').trim().toUpperCase() === 'FRAMES');
  if (!h) return null;
  const ab = await blob.slice(h.headerOffset, h.dataOffset + h.dataBytes).arrayBuffer();
  const t = new FITSTable(ab, { ...h, headerOffset: 0, dataOffset: h.dataOffset - h.headerOffset });
  const byTtype = Object.fromEntries(FRAME_COLUMNS.map((c) => [c.ttype, c.key]));
  const rows = [];
  for (let i = 0; i < t.nrows; i++) {
    const r = {};
    for (const c of t.columns) { const k = byTtype[c.name.toUpperCase()]; if (!k) continue; let v = t.cell(i, c.index); if (typeof v === 'string') v = v.trim(); r[k] = v; }
    rows.push(r);
  }
  return { kind: masterKindOf(h.header.get('MASTTYPE')) ?? 'flat', rows, masterMedian: Number(h.header.get('MASTMED')) };
}

/** Strips of 256 rows of a whole image. */
function* stripsOf(data, width, height) { for (let y = 0; y < height; y += 256) yield data.subarray(y * width, Math.min(height, y + 256) * width); }

/** The history line of a variance image. */
const varianceNote = (nz) => `Mira MX Spec: VARIANCE extension: gain ${+nz.gain.toPrecision(4)} e/ADU (${nz.gainFrom}), read noise ${+nz.readNoise.toPrecision(4)} e (${nz.readNoiseFrom})`;

/** The masters a master is made with. */
export function dependencies(m) {
  return [m.bias, m.pixel, m.illum, m.shutter, ...(m.perFrame ?? []).flatMap((p) => [p.bias, p.dark?.master, p.flat, p.shutter])].filter(Boolean);
}

/** Frames with their roles from the roles chosen for each frame-type value. */
export function assignRoles(frames, roles) {
  return frames.map((f) => ({ ...f, role: f.info.master ? 'master' : (roles[f.type.value] ?? guessRole(f.type.value)) }));
}

/**
 * Make the masters and calibrate the lights of a plan.
 *
 * @param {ReturnType<typeof planCalibration>} plan
 * @param {Object} io
 * @param {(frame: Frame) => Promise<{blob: Blob, hdu: any}>} io.open  a frame's file and image HDU
 * @param {(path: string) => Promise<{write(bytes: Uint8Array): Promise<void>, close(): Promise<void>, abort?(): Promise<void>}>} io.create
 *   a new file (rejects when it can't be made, such as when it is already there)
 * @param {Object} [opts]
 * @param {Set<string>|string[]} [opts.steps]  which to do: 'bias', 'dark', 'flat' (master, pixel, illumination and two-step flats), 'shutter', 'fringe', 'lights' (default all); the masters a step needs are made too
 * @param {string} [opts.method]  combine method of the masters
 * @param {number} [opts.sigma]
 * @param {number} [opts.smooth]  block size of the illumination correction, pixels
 * @param {number|null} [opts.saturation]  raw values at or above this are left out
 * @param {number} [opts.minFlat]  calibrated pixels are blank where the flat is below this
 * @param {number} [opts.overscanOrder]  terms of the polynomial fitted along the overscan
 * @param {number} [opts.overscanPieces]  pieces of the spline fitted along the overscan
 * @param {number} [opts.budget]
 * @param {(msg: string, kind?: string) => void} [opts.log]
 * @param {(done: number) => void} [opts.progress]
 * @param {() => boolean} [opts.canceled]
 *   (opts.log(msg, kind): kind '', 'ok', 'warn', 'error', or 'detail' for each image's HISTORY lines, which the window keeps for the saved log only)
 * @param {{mask: {width: number, height: number, data: Uint8Array, ltv: {x: number, y: number}, name?: string, section?: object|null}, method: string}|null} [opts.mask]
 *   repair each light’s bad pixels with this pixel mask as a last step (method interp, median or blank)
 * @returns {Promise<{made: string[], calibrated: string[], failed: string[]}>}
 */
export async function runCalibration(plan, io, opts = {}) {
  const o = { ...DEFAULT_CALIBRATION, ...opts };
  const steps = new Set(o.steps ?? ['bias', 'dark', 'flat', 'shutter', 'fringe', 'lights']);
  const log = o.log ?? (() => {});
  // The HISTORY of each master and calibrated image, as 'detail' lines: kept in the saved log, not shown in the window
  const logDetails = (history) => { for (const h of history) log(`    ${h.replace(/^Mira MX Spec:? ?/, '').trim()}`, 'detail'); };
  const made = [], calibrated = [], failed = [];
  const stepOf = (kind) => (kind === 'bias' || kind === 'dark' || kind === 'shutter' || kind === 'fringe' ? kind : 'flat');
  // The masters asked for, and those they (or the lights) need that aren't made yet
  const wanted = new Set(plan.masters.filter((m) => steps.has(stepOf(m.kind))));
  const addNeeds = (m) => {
    if (!m || m.existing || m.made || wanted.has(m)) return;
    wanted.add(m);
    for (const d of dependencies(m)) addNeeds(d);
  };
  for (const m of [...wanted]) for (const d of dependencies(m)) addNeeds(d);
  if (steps.has('lights')) for (const l of plan.lights) for (const d of [l.bias, l.dark?.master, l.flat, l.shutter, l.fringe]) addNeeds(d);
  const jobs = plan.masters.filter((m) => wanted.has(m) && !m.made);
  const lights = steps.has('lights') ? plan.lights : [];
  const total = jobs.reduce((t, m) => t + Math.max(1, m.frames.length), 0) + lights.length;
  let done = 0;
  const tick = (n = 1) => { done += n; o.progress?.(total ? done / total : 1); };

  // Sources, opened once each
  const sources = new Map();
  const sourceOf = async (frame) => {
    if (!sources.has(frame.path)) {
      const { blob, hdu } = await io.open(frame);
      const raw = fileSource(blob, hdu);
      const source = frame.overscan ? overscanSource(raw, frame.overscan, { order: o.overscanOrder, pieces: o.overscanPieces, saturation: o.saturation }) : raw;
      sources.set(frame.path, { source, hdu });
    }
    return sources.get(frame.path);
  };
  /** A master as a frame source: read from its file (made earlier in this run, or found). */
  const masterSource = async (m) => {
    if (!m) return null;
    if (!m.existing && !m.made) throw new Error(`${m.path} has not been made`);
    return (await sourceOf(m.frame ?? { path: m.path, name: m.path.slice(m.path.lastIndexOf('/') + 1), dir: dirOf(m.path), ref: m.ref })).source;
  };
  const copts = { budget: o.budget, saturation: Number.isFinite(o.saturation) ? o.saturation : undefined };
  /** A shutter map's correction for a frame of exposure t: its source and the center's extra exposure (SHUTCEN). */
  const shutterFix = async (m, t) => {
    const src = await masterSource(m);
    const { hdu } = await sourceOf(m.frame ?? masterFrame(m));
    const c = Number(m.header ? m.header.cards.find((x) => x.keyword === 'SHUTCEN')?.value : hdu.header.get('SHUTCEN'));
    return { source: src, exptime: t, center: Number.isFinite(c) ? c : 0 };
  };

  // ---- the variance
  const typed = { gain: Number(o.gain) > 0 ? Number(o.gain) : null, readNoise: o.readNoise != null && o.readNoise !== '' && Number(o.readNoise) >= 0 ? Number(o.readNoise) : null };
  /** The gain and read noise of a frame (header, or typed), or null when either is unknown. */
  const noiseFor = (header) => { const nz = noiseOf(header, typed); return nz.gain > 0 && nz.readNoise != null ? nz : null; };
  const masterFrame = (m) => m.frame ?? { path: m.path, name: m.path.slice(m.path.lastIndexOf('/') + 1), dir: dirOf(m.path), ref: m.ref };
  const varSources = new Map();
  const warnedModel = new Set();
  /**
   * The variance of a master as a frame source: its VARIANCE extension (made
   * by Mira), else, for a master saved without one, the noise model from
   * NCOMBINE (a flat's noise is then left out: null).
   */
  const masterVariance = async (m, fallbackNoise) => {
    if (!o.variance || !m) return null;
    if (varSources.has(m.path)) return varSources.get(m.path);
    const frame = masterFrame(m);
    const { source, hdu } = await sourceOf(frame);
    let opened = await io.open(frame);
    let { blob, hdus } = opened;
    if (!hdus) ({ blob, hdus } = await openImageFile(opened.blob));
    const vh = hdus.find((h) => h !== hdu && uncertaintyKind(h.header.get('EXTNAME')) && (() => { try { const s = imageShape(h); return s.width === source.width && s.height === source.height; } catch { return false; } })());
    let res = null;
    if (vh) {
      const raw = fileSource(blob, vh), kind = uncertaintyKind(vh.header.get('EXTNAME'));
      res = kind === 'var' ? raw : { width: raw.width, height: raw.height, read: async (a, b) => toVariance(await raw.read(a, b), kind) };
    } else {
      const kind = String(m.kind ?? '');
      const k = kind === 'bias' ? 'bias' : kind === 'dark' ? 'dark' : 'flat';
      const nz = noiseFor(hdu.header) ?? fallbackNoise;
      if (k !== 'flat' && nz) {
        const n = Number(hdu.header.get('NCOMBINE')) || 1;
        res = { width: source.width, height: source.height, read: async (a, b) => modelMasterVariance(k, await source.read(a, b), { gain: nz.gain, readNoise: nz.readNoise, n }) };
      }
      if (!warnedModel.has(m.path)) {
        warnedModel.add(m.path);
        log(k === 'flat' || !nz
          ? `  ${m.path} has no variance image (made before Mira MX Spec wrote them, or elsewhere): its noise is left out of the variance`
          : `  ${m.path} has no variance image: its variance is estimated from the noise model and the ${Number(hdu.header.get('NCOMBINE')) || 1} frames combined`, 'warn');
      }
    }
    varSources.set(m.path, res);
    return res;
  };

  for (const m of jobs) {
    if (o.canceled?.()) break;
    const label = MASTER_KINDS[m.kind].label;
    try {
      const frames = [];
      const history = [];
      let combined, combinedVar = null, masterNoise = null;
      if (m.kind === 'flat2') {
        log(`Making the ${label} for ${m.info.filter || 'no filter'} (${m.path})…`);
        const pix = await masterSource(m.pixel);
        const ill = await masterSource(m.illum);
        const P = await pix.read(0, pix.height);
        const I = await ill.read(0, ill.height);
        const pv = await masterVariance(m.pixel, null);
        const flat2Var = pv ? await pv.read(0, pix.height) : null;
        const ratio = new Float32Array(P.length);
        for (let i = 0; i < P.length; i++) ratio[i] = P[i] > o.minFlat ? I[i] / P[i] : NaN;
        const smooth = smoothByBlocks(ratio, m.info.width, m.info.height, o.smooth);
        const F = pixelsLike(P); // (the pixel flat's precision)
        for (let i = 0; i < P.length; i++) F[i] = P[i] * smooth[i];
        const med = await frameStatistic({ source: { width: m.info.width, height: m.info.height, read: async (a, b) => F.slice(a * m.info.width, b * m.info.width) } });
        for (let i = 0; i < F.length; i++) F[i] /= med;
        combined = F;
        // The pixel flat's variance, scaled the same way (the smoothed illumination adds little noise)
        if (flat2Var) { for (let i = 0; i < F.length; i++) flat2Var[i] *= (smooth[i] / med) ** 2; combinedVar = flat2Var; }
        m.frameTable = { kind: 'flat2', rows: [{ file: m.pixel.path }, { file: m.illum.path }], masterMedian: NaN };
        history.push(`Mira MX Spec two-step flat: pixel flat ${m.pixel.path}`, `  x illumination ${m.illum.path} / pixel flat,`, `  smoothed in ${o.smooth}-pixel blocks; normalized to 1`);
        tick();
      } else if (m.kind === 'shutter') {
        log(`Making the ${label} from ${m.frames.length} ${m.method === 'lamp' ? 'shutter frames' : 'flats of several exposure times'} (${m.path})…`);
        const W = m.info.width, H = m.info.height;
        // Fitted on binned frames (the map is smooth), at most 512 binned pixels across
        const F = Math.max(1, Math.ceil(Math.max(W, H) / 512));
        const binned = [];
        let noBias = false;
        const metas = [];
        for (const [i, f] of m.frames.entries()) {
          const { source, hdu: fh } = await sourceOf(f);
          metas.push(frameMeta(f, fh.header));
          const fr = { source, subtract: [] };
          const c = m.perFrame[i];
          const b = await masterSource(c.bias);
          if (b) fr.subtract.push({ source: b });
          const d = c.dark ? await masterSource(c.dark.master) : null;
          if (d) fr.subtract.push({ source: d, factor: c.dark.factor });
          if (!b && !(c.dark && !c.dark.master.biasSubtracted) && !f.overscan) noBias = true;
          const full = await correctedSource(fr, copts).read(0, H);
          binned.push({ data: binByMean(full, W, H, F).data, exptime: f.info.exptime, filter: f.info.filter });
          tick();
        }
        if (noBias) log(`  ${m.path}: some frames have no bias level removed (no master bias or overscan), so the map is wrong: the bias level counts as light`, 'warn');
        const wb = Math.floor(W / F), hb = Math.floor(H / F);
        const fit = fitShutterMap(binned, wb, hb, m.method === 'lamp' ? 'lamp' : 'flats');
        if (!fit) throw new Error('no filter has frames of two or more exposure times');
        const smooth = smoothByBlocks(fit.delta, wb, hb, Math.max(2, Math.round(o.shutterSmooth / F)));
        const resid = new Float32Array(smooth.length);
        for (let i = 0; i < resid.length; i++) resid[i] = fit.delta[i] - smooth[i];
        const scatter = madOf(resid, 0);
        const sorted = Float32Array.from(smooth).filter((v) => v === v).sort();
        const lo = sorted[Math.floor(0.02 * (sorted.length - 1))], hi = sorted[Math.floor(0.98 * (sorted.length - 1))];
        combined = unbin(smooth, wb, hb, F, W, H);
        m.frameTable = { kind: 'shutter', rows: metas, masterMedian: NaN };
        m.shutterInfo = { relative: fit.relative, lo, hi, method: m.method, center: fit.center };
        const ms = (v) => `${(v * 1000).toFixed(1)} ms`;
        for (const g of fit.groups) log(`  ${g.filter || 'no filter'}: ${g.n} frames, ${Number(g.tmin.toFixed(3))} to ${Number(g.tmax.toFixed(3))} s`);
        log(`  δt ${ms(lo)} to ${ms(hi)}${fit.relative ? ` relative to the center (whose own extra exposure is about ${ms(fit.center)})` : ''} (2% to 98% of the image); scatter of the unsmoothed fit ${ms(scatter)} per ${F > 1 ? `${F} × ${F}-pixel bin` : 'pixel'}`);
        const tmin = Math.min(...plan.lights.filter((l) => l.shutter === m && l.frame.info.exptime > 0).map((l) => l.frame.info.exptime));
        if (Number.isFinite(tmin)) { const e = Math.max(Math.abs(lo), Math.abs(hi)) / tmin; log(`  in the shortest light (${Number(tmin.toFixed(3))} s) it changes the exposure by up to ${(100 * e).toFixed(2)}% (${(2.5 * Math.log10(1 + e)).toFixed(3)} mag)`); }
        history.push(`Mira MX Spec shutter map (seconds): ${m.method === 'lamp' ? 'S = a t + c per pixel, dt = c/a (shutter frames; Zissell 2000)' : 'N = N0 (1 + dt/t) per pixel from flats (Pollacco et al. 2006); relative to the center'}`);
        history.push(`  fitted in ${F} x ${F} bins, smoothed in ${o.shutterSmooth}-pixel blocks; dt ${ms(lo)} to ${ms(hi)}`);
        for (const g of fit.groups) history.push(`  ${g.filter || 'no filter'}: ${g.n} frames, ${Number(g.tmin.toFixed(3))} to ${Number(g.tmax.toFixed(3))} s`);
        const usedB = new Set(m.perFrame.flatMap((c) => [c.bias?.path, c.dark?.master.path]).filter(Boolean));
        for (const u of usedB) history.push(`  subtracted: ${u}`);
        for (const f of m.frames) history.push(`  ${f.path}`);
      } else if (m.kind === 'fringe') {
        const W = m.info.width, H = m.info.height;
        // Every frame is held in memory while they are combined: at most about 600 MB of them
        const maxN = Math.max(3, Math.floor(6e8 / (W * H * 4)));
        const use = m.frames.slice(0, maxN);
        log(`Making the ${label} for ${m.info.filter || 'no filter'} from ${use.length} ${m.role === 'light' ? 'lights' : 'fringe frames'} (${m.path})…`);
        if (use.length < m.frames.length) log(`  only the first ${use.length} of ${m.frames.length} frames are used (memory)`, 'warn');
        const resids = [];
        const metas = [];
        for (const [i, f] of use.entries()) {
          const { source, hdu: fh } = await sourceOf(f);
          metas.push(frameMeta(f, fh.header));
          const fr = { source, subtract: [] };
          const c = m.perFrame[i];
          const b = await masterSource(c.bias);
          if (b) fr.subtract.push({ source: b });
          const d = c.dark ? await masterSource(c.dark.master) : null;
          if (d) fr.subtract.push({ source: d, factor: c.dark.factor });
          if (c.shutter && f.info.exptime > 0) fr.shutter = await shutterFix(c.shutter, f.info.exptime);
          if (c.flat) fr.divide = await masterSource(c.flat);
          else if (i === 0) log(`  ${m.path}: no flat for ${m.info.filter || 'no filter'}, so its frames are not flat-fielded and the fringe map holds their flat-field pattern too`, 'warn');
          const full = await correctedSource(fr, { ...copts, minDivisor: o.minFlat }).read(0, H);
          const r = fringeResidual(full, W, H, o.fringeSmooth);
          if (r) resids.push(r.data); else log(`  ${f.name} left out: no sky level above 0`, 'warn');
          tick();
        }
        if (resids.length < 2) throw new Error('fewer than two of its frames could be used');
        const rr = await combineFrames(resids.map((data) => ({ source: arraySource(data, W, H) })), { budget: o.budget, method: o.method, sigma: o.sigma });
        const Fm = rr.data;
        const sm = smoothByBlocks(Fm, W, H, o.fringeSmooth);
        for (let i = 0; i < Fm.length; i++) { const v = Fm[i] - sm[i]; Fm[i] = v === v ? v : 0; }
        combined = Fm;
        m.frameTable = { kind: 'fringe', rows: metas, masterMedian: NaN };
        const rms = madOf(Fm, 0);
        log(`  fringes ±${(100 * rms).toFixed(2)}% of the sky (robust rms over the image)`);
        history.push(`Mira MX Spec fringe map (fraction of the sky): ${COMBINE_METHODS[o.method].toLowerCase()} of ${resids.length} frames,`, `  each calibrated, less its background (${o.fringeSmooth}-pixel blocks), stars blank, / its sky`);
        for (const f of use) history.push(`  ${f.path}`);
      } else {
        log(`Making the ${label} from ${m.frames.length} frame${m.frames.length === 1 ? '' : 's'} (${m.path})…`);
        const biasSrc = m.kind === 'dark' ? await masterSource(m.bias) : null;
        let withVar = o.variance;
        for (const [i, f] of m.frames.entries()) {
          const { source, hdu: fh } = await sourceOf(f);
          const fr = { source, subtract: [], meta: frameMeta(f, fh.header) };
          if (m.shutter && f.info.exptime > 0) fr.shutter = await shutterFix(m.shutter, f.info.exptime);
          const nz = withVar ? noiseFor(fh.header) : null;
          if (withVar && !nz) { withVar = false; log(`  ${f.name} has no gain or read noise in its header: no variance image for this master (type them in the window)`, 'warn'); }
          if (nz) { fr.noise = m.kind === 'bias' ? { ...nz, noSignal: true } : nz; masterNoise ??= nz; }
          if (nz && i === 0 && m.kind !== 'bias' && !biasSrc && !(m.perFrame?.[0]?.bias) && !f.overscan) log(`  ${m.path}: no bias level is removed from its frames, so its variance counts the bias level as signal (too large)`, 'warn');
          if (biasSrc) fr.subtract.push({ source: biasSrc, variance: await masterVariance(m.bias, nz) });
          if (m.perFrame) {
            const c = m.perFrame[i];
            const b = await masterSource(c.bias);
            if (b) fr.subtract.push({ source: b, variance: await masterVariance(c.bias, nz) });
            const d = c.dark ? await masterSource(c.dark.master) : null;
            if (d) fr.subtract.push({ source: d, factor: c.dark.factor, variance: await masterVariance(c.dark.master, nz), poisson: !!b });
            // Normalized by its central median, so flats of any level combine
            const med = await frameStatistic(fr, null, 'median', copts);
            if (!(med > 0)) { log(`  ${f.name} left out: its median is ${Number.isFinite(med) ? med.toFixed(1) : 'blank'} after the corrections`, 'warn'); continue; }
            fr.scale = 1 / med;
            fr.meta.median = med; fr.meta.scale = 1 / med;
          }
          frames.push(fr);
        }
        if (!frames.length) throw new Error('none of its frames could be used');
        // Bias and dark frames: offset to the frames' average level (their central medians), so a drift in the bias level is taken out
        let normNote = '';
        // Each bias or dark frame's central median, for the table of frames (and the offsets)
        if (!m.perFrame) for (const fr of frames) fr.meta.median = await frameStatistic(fr, null, 'median', copts);
        if (!m.perFrame && frames.length > 1 && (m.kind === 'bias' ? o.normBias !== false : m.kind === 'dark' ? !!o.normDark : false)) {
          const meds = frames.map((fr) => fr.meta.median);
          if (meds.every(Number.isFinite)) {
            const ref = meds.reduce((a, b) => a + b, 0) / meds.length;
            frames.forEach((fr, k) => { fr.offset = ref - meds[k]; fr.meta.offset = fr.offset; });
            const offs = meds.map((v) => ref - v), lo = Math.min(...offs), hi = Math.max(...offs);
            normNote = `  each frame offset to the frames' mean level ${ref.toFixed(2)} (${lo >= 0 ? '+' : ''}${lo.toFixed(2)} to ${hi >= 0 ? '+' : ''}${hi.toFixed(2)})`;
            log(`  frames offset to their mean level, ${ref.toFixed(2)}: offsets ${lo.toFixed(2)} to ${hi.toFixed(2)}`);
          }
        }
        const r = await combineFrames(frames, { ...copts, method: o.method, sigma: o.sigma, onProgress: undefined, variance: withVar });
        combined = r.data;
        combinedVar = withVar ? r.variance : null;
        if (!withVar) masterNoise = null;
        if (m.perFrame) {
          const med = await frameStatistic({ source: { width: r.width, height: r.height, read: async (a, b) => combined.slice(a * r.width, b * r.width) } });
          for (let i = 0; i < combined.length; i++) combined[i] /= med;
          if (combinedVar) { const m2 = med * med; for (let i = 0; i < combinedVar.length; i++) combinedVar[i] /= m2; }
        }
        // Each frame against the master, over the central area: frame − master (bias, dark), or frame ÷ master (flats), after its normalization
        {
          const msrc = arraySource(combined, r.width, r.height);
          const masterMedian = await frameStatistic({ source: msrc }, null, 'median', copts);
          for (const fr of frames) {
            const vs = m.perFrame ? { ...fr, divide: msrc } : { ...fr, subtract: [...fr.subtract, { source: msrc }] };
            fr.meta.resid = await frameStatistic(vs, null, 'median', copts);
          }
          m.frameTable = { kind: m.kind, rows: frames.map((fr) => fr.meta), masterMedian };
        }
        history.push(`Mira MX Spec ${label}: ${COMBINE_METHODS[o.method].toLowerCase()} of ${frames.length} frames${o.method.startsWith('clipped') || o.method === 'winsorized' ? ` (${o.sigma} sigma)` : o.method === 'esd' ? ' (alpha 0.05)' : ''}`);
        if (normNote) history.push(normNote);
        if (m.bias) history.push(`  bias subtracted: ${m.bias.path}`);
        if (m.perFrame) {
          const used = new Set(m.perFrame.flatMap((c) => [c.bias?.path, c.dark ? `${c.dark.master.path}${c.dark.factor !== 1 ? ' (scaled)' : ''}` : null]).filter(Boolean));
          for (const u of used) history.push(`  subtracted: ${u}`);
          history.push('  each frame normalized by its central median; result normalized to 1');
        }
        if (m.shutter) history.push(`  each frame x (t + c)/(t + c + dt): ${m.shutter.path}`);
        if (r.rejected) history.push(`  ${r.rejected} values rejected by clipping`);
        const osNote = overscanNote(m.frames[0]?.overscan, { order: o.overscanOrder, pieces: o.overscanPieces });
        if (osNote) history.push(`  each frame: ${osNote.replace(/^Mira MX Spec: /, '')}`);
        for (const f of m.frames) history.push(`  ${f.path}`);
        tick(Math.max(1, m.frames.length));
      }
      const first = m.kind === 'flat2' ? m.pixel : m.frames[0];
      const header = first.frame?.header ?? first.header ?? (await sourceOf(first.frame ?? first)).hdu.header;
      // Mira MX Spec: a spectroscopic flat holds the lamp's spectrum and the slit's profile; divide them out
      if ((m.kind === 'flat' || m.kind === 'flat2') && o.flatNorm !== 'center') {
        const w = m.info.width, h = m.info.height;
        const axis = dispersionAxis({ header, axes: [w, h], naxis: 2 });
        const before = Float32Array.from(combined);
        const nf = normalizeFlat({ data: combined, width: w, height: h }, axis, 'dispersion');
        combined = nf.data;
        if (combinedVar) for (let i = 0; i < combinedVar.length; i++) { const r = before[i] ? combined[i] / before[i] : 0; combinedVar[i] *= r * r; }
        history.push(`  normalized along the dispersion (axis ${axis}) by the lamp spectrum`);
        log(`  normalized along the dispersion (axis ${axis}); ${nf.lit} of ${nf.nSpat} positions along the slit lit`);
      }
      const extra = [
        card('MASTTYPE', MASTER_KINDS[m.kind].masttype, 'master frame made by Mira MX Spec'),
        card('NCOMBINE', m.kind === 'flat2' ? 2 : m.kind === 'shutter' || m.kind === 'fringe' ? m.frames.length : frames.length, 'frames used'),
      ];
      if (m.kind === 'flat' || m.kind === 'flat2') extra.push(card('FLATMETH', m.kind === 'flat2' ? 'two-step' : 'one-step', m.kind === 'flat2' ? 'pixel flat x illumination correction' : 'flat frames combined'));
      if (m.kind === 'shutter') extra.push(card('BUNIT', 's', 'extra exposure of each pixel (seconds)'), card('SHUTMETH', m.method === 'lamp' ? 'lamp' : 'flats', 'shutter frames (lamp) or flats'), card('SHUTREL', !!m.shutterInfo?.relative, 'relative to the center of the image'), card('SHUTCEN', +(m.shutterInfo?.center ?? 0).toPrecision(6), '[s] the center\'s own extra exposure'));
      if (m.kind === 'fringe') extra.push(card('BUNIT', '', 'fraction of the sky level'), card('FRNGSMTH', o.fringeSmooth, 'background block size (pixels)'));
      if (m.kind === 'dark') extra.push(card('MIRABSUB', !!m.bias, 'bias subtracted from this dark'), card('EXPTIME', m.info.exptime, 'exposure time of the dark frames (s)'));
      if (m.kind === 'bias') extra.push(card('EXPTIME', 0, 'bias'));
      if (combinedVar) history.push(masterNoise ? varianceNote(masterNoise) : 'Mira MX Spec: VARIANCE extension (from the pixel flat)');
      let cards = newCards(header, m.info, extra, history.flatMap((h) => (h.length > 72 ? [h.slice(0, 72), `  ${h.slice(72)}`] : [h])), first.overscan ?? null, floatBitpix(combined));
      const table = m.frameTable ?? null;
      const flagged = table ? flagFrames(table.rows, table.kind, table.masterMedian) : 0;
      if (combinedVar || table) cards = withExtend(cards);
      const writer = await io.create(m.path);
      const w = m.info.width, h = m.info.height;
      await writeImage(writer, cards, stripsOf(combined, w, h), combinedVar ? { cards: varianceCards(cards, w, h, { comment: `variance of each pixel of the ${label}` }), strips: stripsOf(combinedVar, w, h) } : null, table ? [framesTableBytes(table)] : []);
      m.made = true;
      m.header = { cards };
      made.push(m.path);
      log(`  saved ${m.path}`, 'ok');
      if (table) {
        log(frameTableText(table).map((l) => `    ${l}`).join('\n'), 'frames', { ...table, path: m.path, label });
        if (flagged) log(`  ${flagged} frame${flagged === 1 ? '' : 's'} of ${m.path} stand${flagged === 1 ? 's' : ''} out from the master: ${table.rows.filter((r) => r.flagged).map((r) => r.file).join(', ')} (see its table of frames)`, 'warn');
      }
      logDetails(history);
    } catch (err) {
      failed.push(m.path);
      log(`  ${m.path} could not be made: ${err.message ?? err}`, 'error');
    }
  }

  for (const l of lights) {
    if (o.canceled?.()) break;
    try {
      const { source, hdu } = await sourceOf(l.frame);
      const fr = { source, subtract: [] };
      const history = [];
      const applied = [];
      // The variance: from the light's gain and read noise, and its masters' variances
      const nz = o.variance ? noiseFor(hdu.header) : null;
      if (o.variance && !nz) log(`  ${l.path}: no gain or read noise in its header, so no variance image (type them in the window)`, 'warn');
      if (nz) fr.noise = nz;
      const osNote = overscanNote(l.frame.overscan, { order: o.overscanOrder, pieces: o.overscanPieces });
      if (osNote) { history.push(osNote); applied.push('O'); }
      const b = await masterSource(l.bias).catch(() => { throw new Error(`its master bias (${l.bias.path}) could not be made`); });
      if (b) { fr.subtract.push({ source: b, variance: nz ? await masterVariance(l.bias, nz) : null }); history.push(`Mira MX Spec: bias subtracted: ${l.bias.path}`); applied.push('B'); }
      if (l.dark) {
        const d = await masterSource(l.dark.master).catch(() => { throw new Error(`its master dark (${l.dark.master.path}) could not be made`); });
        // Dark optimization: the factor fitted to this light (needs the bias, so the dark holds dark current only)
        let factor = l.dark.factor, optNote = '';
        if (o.darkOptimize && b) {
          const w = source.width, h = source.height;
          const rows = Math.max(3, Math.min(h, Math.floor(2e6 / w)));
          const y0 = Math.max(0, Math.floor((h - rows) / 2)), y1 = y0 + rows;
          const raw = await source.read(y0, y1), B = await b.read(y0, y1), D = await d.read(y0, y1);
          const Lb = new Float32Array(raw.length);
          for (let i = 0; i < raw.length; i++) Lb[i] = raw[i] - B[i];
          const opt = optimizeDarkScale(Lb, D, w, y1 - y0, { raw, saturation: o.saturation });
          if (opt) {
            factor = opt.k;
            optNote = ` (optimized; ${l.dark.factor.toFixed(4)} by exposure)`;
            log(`  ${l.path}: dark scaled by ${opt.k.toFixed(4)} ± ${opt.sigma.toFixed(4)} (optimized; the exposure ratio is ${l.dark.factor.toFixed(4)})`);
          } else log(`  ${l.path}: the dark has too little pattern to optimize its scale; the exposure ratio, ${l.dark.factor.toFixed(4)}, is used`, 'warn');
        } else if (o.darkOptimize && !b && !warnedModel.has('dopt')) { warnedModel.add('dopt'); log('  Dark optimization needs a master bias: the darks are used as they are.', 'warn'); }
        // A dark with the bias in it (no master bias) takes the bias level away too: its counts are then not part of the signal
        fr.subtract.push({ source: d, factor, variance: nz ? await masterVariance(l.dark.master, nz) : null, poisson: !!b });
        history.push(`Mira MX Spec: dark subtracted${factor !== 1 ? ` x ${factor.toFixed(4)}` : ''}${optNote}: ${l.dark.master.path}`);
        applied.push('D');
      }
      if (l.flat) {
        fr.divide = await masterSource(l.flat).catch(() => { throw new Error(`its master flat (${l.flat.path}) could not be made`); });
        if (nz) fr.divideVariance = await masterVariance(l.flat, nz);
        history.push(`Mira MX Spec: divided by flat: ${l.flat.path}`);
        applied.push('F');
      }
      if (l.shutter) {
        const t = l.frame.info.exptime;
        if (t > 0) {
          fr.shutter = await shutterFix(l.shutter, t).catch(() => { throw new Error(`its shutter map (${l.shutter.path}) could not be made`); });
          history.push(`Mira MX Spec: shutter corrected, x (t + c)/(t + c + dt), t = ${Number(t.toFixed(4))} s, c = ${Number(fr.shutter.center.toFixed(4))} s: ${l.shutter.path}`);
          applied.splice(applied.indexOf('F') >= 0 ? applied.indexOf('F') : applied.length, 0, 'S');
        } else log(`  ${l.path}: no exposure time, so no shutter correction`, 'warn');
      }
      if (l.fringe) {
        const fs = await masterSource(l.fringe).catch(() => { throw new Error(`its fringe map (${l.fringe.path}) could not be made`); });
        const w = source.width, h = source.height;
        const rows = Math.min(h, Math.max(4 * o.fringeSmooth, Math.floor(4e6 / w)));
        const y0 = Math.max(0, Math.floor((h - rows) / 2)), y1 = Math.min(h, y0 + rows);
        const Lr = await correctedSource(fr, { ...copts, minDivisor: o.minFlat }).read(y0, y1);
        const fit = fitFringeScale(Lr, await fs.read(y0, y1), w, y1 - y0, o.fringeSmooth);
        if (fit) {
          const a = Math.max(0, fit.a);
          fr.fringe = { source: fs, factor: a };
          history.push(`Mira MX Spec: fringes subtracted x ${a.toPrecision(5)} (+-${fit.sigma.toPrecision(2)}): ${l.fringe.path}`);
          applied.push('R');
          log(`  ${l.path}: fringe amplitude ${a.toPrecision(4)} ± ${fit.sigma.toPrecision(2)}${fit.sky > 0 ? ` (${(a / fit.sky).toFixed(2)} × its sky)` : ''}`);
        } else log(`  ${l.path}: the fringe amplitude could not be fitted; no fringes subtracted`, 'warn');
      }
      if (nz && !b && !l.dark && !l.frame.overscan) log(`  ${l.path}: no bias level is removed, so its variance counts the bias level as signal (too large)`, 'warn');
      if (nz) history.push(varianceNote(nz));
      const info = l.frame.info;
      // The pixel mask, as a last step: where it falls in the light as calibrated (trimmed)
      const place = o.mask ? lightMaskPlacement(o.mask.mask, l.frame, hdu.header) : null;
      if (o.mask && !place) log(`  ${l.path}: the pixel mask (${o.mask.mask.width} × ${o.mask.mask.height}) doesn’t fit this image (${info.width} × ${info.height}); its bad pixels are not repaired`, 'warn');
      // Debayering, as the very last step: the pattern of this light (shifted by its trim)
      let bayer = null;
      if (o.debayer) {
        const rawH = Number(hdu.header.get('NAXIS2')) || info.height;
        const pat = resolvePattern(o.debayer.pattern, hdu.header, rawH);
        if (pat.error) log(`  ${l.path}: no Bayer pattern in its header, so it is not demosaiced (choose the pattern to demosaic it anyway)`, 'warn');
        else {
          const trim = l.frame.overscan?.trim;
          const table = shiftTable(pat.table, trim?.x0 ?? 0, trim?.y0 ?? 0);
          bayer = { table, pattern: tablePattern(table), from: pat.from };
        }
      }
      if (place || bayer) {
        const w = info.width, h = info.height;
        const full = new (source.wide ? Float64Array : Float32Array)(w * h); // (the light's precision)
        const fullV = nz ? new Float32Array(w * h) : null;
        let failedRead = null;
        await combineFrames([fr], { ...copts, method: 'mean', minDivisor: o.minFlat, keep: false, variance: !!nz, onStrip: async (y0, rows, vrows) => { full.set(rows, y0 * w); if (fullV) fullV.set(vrows, y0 * w); } }).catch((e) => { failedRead = e; });
        if (failedRead) throw failedRead;
        let data = full, dataV = fullV, res = null;
        const extra = [];
        if (place) {
          const maskHere = maskForImage(o.mask.mask, w, h, place);
          res = repairImage(full, w, h, maskHere, { method: o.mask.method });
          // Repaired pixels get the variance of their neighbors, the same way (blanked ones are blank)
          const resV = fullV ? repairImage(fullV, w, h, maskHere, { method: o.mask.method }) : null;
          data = res.data; dataV = resV ? resV.data : null;
          applied.push('M');
          history.push(`Mira MX Spec: bad pixels ${o.mask.method === 'blank' ? 'blanked' : 'repaired'} with ${o.mask.mask.name ?? 'a pixel mask'}: ${res.repaired} px`);
          if (place.how !== 'same') history.push(`  mask placed at offset ${place.dx}, ${place.dy} (${place.how === 'ltv' ? 'LTV' : 'TRIMSEC'})`);
          extra.push(
            card('BPM', String(o.mask.mask.name ?? 'pixel mask').slice(0, 68), 'bad pixel mask used'),
            card('BPMNPIX', res.repaired, 'bad pixels repaired'),
            card('BPMMETH', o.mask.method, { interp: 'interpolated across the defect', median: 'median of good neighbors', blank: 'set to blank (NaN)' }[o.mask.method] ?? ''),
          );
        }
        extra.unshift(card('CALSTAT', applied.join(''), 'calibration by Mira MX Spec (letters in COMMENT)'), CALSTAT_COMMENT);
        let cards = newCards(hdu.header, info, extra, history.flatMap((hh) => (hh.length > 72 ? [hh.slice(0, 72), `  ${hh.slice(72)}`] : [hh])), l.frame.overscan, floatBitpix(data));
        const repairedNote = res ? `; ${res.repaired.toLocaleString('en-US')} bad pixels ${o.mask.method === 'blank' ? 'blanked' : 'repaired'}` : '';
        if (!bayer) {
          if (dataV) cards = withExtend(cards);
          const writer = await io.create(l.out);
          await writeImage(writer, cards, stripsOf(data, w, h), dataV ? { cards: varianceCards(cards, w, h, { comment: 'variance of each pixel of the calibrated image' }), strips: stripsOf(dataV, w, h) } : null);
          calibrated.push(l.out);
          log(`Calibrated ${l.path} → ${l.out} (${applied.join('')}${repairedNote})${dataV ? ', with its variance' : ''}`, 'ok');
        } else {
          const db = debayer(data, w, h, bayer.table, { method: o.debayer.method, variance: dataV });
          const W = db.width, H = db.height;
          const rest = cards.filter((c) => !/^(SIMPLE|BITPIX|NAXIS\d*|EXTEND)$/.test(c.keyword)).map((c) => [c.keyword, c.value, c.comment ?? '']);
          const dinfo = { method: o.debayer.method, pattern: bayer.pattern, from: bayer.from, source: `From ${l.path}`.slice(0, 72) };
          const head = (axes, list, ext) => [
            card('SIMPLE', true, 'conforms to the FITS standard'), card('BITPIX', -32, 'bits per data value'), card('NAXIS', axes.length, 'number of axes'),
            ...axes.map((n, i) => card(`NAXIS${i + 1}`, n, `length of axis ${i + 1}`)),
            ...(ext ? [card('EXTEND', true, 'extensions may follow')] : []),
            ...list.map(([k, v, c]) => card(k, v, c)),
          ];
          const outs = [];
          if (o.debayer.make === 'cube') {
            const n = W * H, cube = new Float32Array(3 * n);
            db.planes.forEach((pl, c) => cube.set(pl, c * n));
            const cc = head([W, H, 3], debayeredCards(rest, { ...dinfo, planes: true }), false);
            const writer = await io.create(l.out);
            await writeImage(writer, cc, stripsOf(cube, W, 3 * H), null);
            outs.push(l.out);
          } else {
            for (let c = 0; c < 3; c++) {
              const path = l.out.replace(/(\.[^./]+)?$/, (ext) => `-${'RGB'[c]}${ext || '.fits'}`);
              const V = db.variance?.[c] ?? null;
              const cc = head([W, H], debayeredCards(rest, { ...dinfo, color: c }), !!V);
              const writer = await io.create(path);
              await writeImage(writer, cc, stripsOf(db.planes[c], W, H), V ? { cards: varianceCards(cc, W, H, { comment: `variance of each pixel of the calibrated ${DEBAYER_COLORS[c].toLowerCase()} image` }), strips: stripsOf(V, W, H) } : null);
              outs.push(path);
            }
          }
          calibrated.push(...outs);
          log(`Calibrated ${l.path} → ${outs.join(', ')} (${applied.join('')}${repairedNote}; demosaiced, ${bayer.pattern}, ${DEBAYER_METHODS[o.debayer.method].toLowerCase()})${dataV && o.debayer.make !== 'cube' ? ', with their variance' : ''}`, 'ok');
        }
        logDetails(history);
        sources.delete(l.frame.path);
        tick();
        continue;
      }
      // The calibrated values keep the light's precision: 64-bit when its values are (pixels.js)
      const lightBitpix = source.wide ? -64 : -32;
      let cards = newCards(hdu.header, info, [card('CALSTAT', applied.join(''), 'calibration by Mira MX Spec (letters in COMMENT)'), CALSTAT_COMMENT], history.flatMap((h) => (h.length > 72 ? [h.slice(0, 72), `  ${h.slice(72)}`] : [h])), l.frame.overscan, lightBitpix);
      if (nz) cards = withExtend(cards);
      const writer = await io.create(l.out);
      let failedWrite = null;
      await writer.write(headerBytes(cards));
      // The image, then (in a second pass, so only a strip is in memory) its variance
      for (const pass of nz ? ['data', 'variance'] : ['data']) {
        if (pass === 'variance') await writer.write(headerBytes(varianceCards(cards, info.width, info.height, { comment: 'variance of each pixel of the calibrated image' })));
        let bytes = 0;
        await combineFrames([fr], {
          ...copts, method: 'mean', minDivisor: o.minFlat, keep: false, variance: pass === 'variance',
          onStrip: async (y0, rows, vrows) => { const bb = pass === 'variance' ? floatBytes(vrows, -32) : floatBytes(rows, lightBitpix); bytes += bb.length; await writer.write(bb); },
        }).catch((e) => { failedWrite = e; });
        if (failedWrite) break;
        const pad = (BLOCK_SIZE - (bytes % BLOCK_SIZE)) % BLOCK_SIZE;
        if (pad) await writer.write(new Uint8Array(pad));
      }
      if (failedWrite) { await writer.abort?.(); throw failedWrite; }
      await writer.close();
      calibrated.push(l.out);
      log(`Calibrated ${l.path} → ${l.out}${applied.length ? ` (${applied.join('')})` : ' (nothing applied)'}${nz ? ', with its variance' : ''}`, 'ok');
      logDetails(history);
    } catch (err) {
      failed.push(l.out);
      log(`${l.path} could not be calibrated: ${err.message ?? err}`, 'error');
    }
    sources.delete(l.frame.path);
    tick();
  }
  return { made, calibrated, failed };
}

/**
 * Dark optimization: the factor k by which a master dark D (bias subtracted)
 * best removes its pixel-to-pixel pattern (hot pixels, warm columns, glow)
 * from a light L (bias subtracted), as an alternative to the ratio of exposure
 * times when the temperatures differ or the dark current drifts. Both are
 * high-pass filtered (each pixel less the mean of its eight neighbors), so
 * the sky, gradients and the dark's own level drop out; stars and cosmic rays
 * (bright in the light but not in the dark) and saturated pixels are left
 * out; then k = Σ L·D / Σ D² by least squares, with its standard error. When
 * the dark has too little pattern to fit (σ(k) above a quarter of k, or k ≤ 0),
 * null is returned and the nominal factor stays.
 * @param {Float32Array} L  rows of the light, bias subtracted
 * @param {Float32Array} D  the same rows of the master dark
 * @param {{saturation?: number}} [o]  raw light values at or above this are left out (L must then be raw − bias: pass the raw too)
 * @returns {{k: number, sigma: number, n: number}|null}
 */
export function optimizeDarkScale(L, D, width, height, { raw = null, saturation } = {}) {
  const hp = (a) => {
    const out = new Float32Array(a.length).fill(NaN);
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const s = a[i - width - 1] + a[i - width] + a[i - width + 1] + a[i - 1] + a[i + 1] + a[i + width - 1] + a[i + width] + a[i + width + 1];
      out[i] = a[i] - s / 8;
    }
    return out;
  };
  const Lh = hp(L), Dh = hp(D);
  const mad = (a) => {
    const v = Array.from(a).filter(Number.isFinite);
    if (!v.length) return NaN;
    v.sort((p, q) => p - q);
    const med = v[v.length >> 1];
    const dev = v.map((x) => Math.abs(x - med)).sort((p, q) => p - q);
    return 1.4826 * dev[dev.length >> 1];
  };
  const sL = mad(Lh), sD = mad(Dh);
  if (!(sL > 0)) return null;
  let sxy = 0, sxx = 0, n = 0;
  const keep = new Uint8Array(L.length);
  for (let i = 0; i < L.length; i++) {
    const l = Lh[i], d = Dh[i];
    if (!Number.isFinite(l) || !Number.isFinite(d)) continue;
    if (raw && Number.isFinite(saturation) && raw[i] >= saturation) continue;
    // A star or cosmic ray: bright in the light, not in the dark
    if (l > 5 * sL && !(d > 5 * (sD || 0))) continue;
    keep[i] = 1; sxy += l * d; sxx += d * d; n++;
  }
  if (!(sxx > 0) || n < 100) return null;
  const k = sxy / sxx;
  let rss = 0;
  for (let i = 0; i < L.length; i++) if (keep[i]) { const r = Lh[i] - k * Dh[i]; rss += r * r; }
  const sigma = Math.sqrt(rss / (n - 1) / sxx);
  if (!(k > 0) || !(sigma < 0.25 * k)) return null;
  return { k, sigma, n };
}

/**
 * Where a pixel mask falls in a light frame as calibrated: the frame's size
 * after trimming, and its LTV offset after the trim (the raw header's LTV1 and
 * LTV2 less the trim's corner), so a mask of the untrimmed detector, or of
 * frames trimmed the same way, finds its place (see maskPlacement).
 */
export function lightMaskPlacement(mask, frame, header) {
  const raw = headerLtv(header);
  const t = frame.overscan?.trim;
  const ltv = t ? { x: raw.x - t.x0, y: raw.y - t.y0 } : raw;
  return maskPlacement(mask, frame.info.width, frame.info.height, ltv, mask.section ?? null);
}

/** How a pixel mask repairs bad pixels in calibration (the same choices as the PIXEL MASK section). */
export const CAL_MASK_REPAIR = MASK_REPAIR;

/**
 * The frames of a set of files, from their headers: each file's first image
 * HDU that isn't a mask or error map. Files that can't be read are reported.
 * @param {{path: string, file: Blob, ref?: any}[]} files  paths relative to the folder chosen
 * @param {(done: number) => void} [progress]
 */
export async function scanFrames(files, progress) {
  const frames = [];
  const problems = [];
  for (const [i, f] of files.entries()) {
    try {
      const { hdus } = await openImageFile(f.file);
      // The image itself, not a mask, variance or weight extension beside it; a pixel mask saved on its own (EXTNAME BPM
      // and MASTTYPE Pixel Mask in its primary HDU) is kept, so it can be found in a Masters folder
      const hdu = hdus.find((h) => !/^(BPM|MASK|DQ|ERR|ERROR|SIGMA|UNC|VAR|VARIANCE|WHT|WEIGHT|RMS|EXPMAP|FLAGS?)$/i.test(String(h.header.get('EXTNAME') ?? '').trim()))
        ?? (hdus.length && masterKindOfMask(hdus[0].header) ? hdus[0] : null);
      if (!hdu) { problems.push(`${f.path}: no image`); continue; }
      const type = frameType(hdu.header);
      const name = f.path.slice(f.path.lastIndexOf('/') + 1);
      frames.push({ path: f.path, name, dir: dirOf(f.path), type, info: frameInfo(hdu.header, hdu), header: hdu.header, hduIndex: hdu.index, ref: f.ref ?? f.file });
    } catch (err) {
      problems.push(`${f.path}: ${err.message ?? err}`);
    }
    progress?.((i + 1) / files.length);
  }
  return { frames, problems };
}

/** The frame-type values of frames, with how many frames have each and the role guessed. */
export function typeValues(frames) {
  const map = new Map();
  for (const f of frames) {
    if (isMastersDir(f.dir) || inCalibratedDir(f.dir)) continue;
    const key = f.type.value || '';
    const e = map.get(key) ?? { value: key, keyword: f.type.keyword, count: 0, role: guessRole(key) };
    e.count++;
    map.set(key, e);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

const pad2 = (n) => String(n).padStart(2, '0');
const clockText = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

/**
 * The processing log as text, for saving: a short header (what it is, when it was saved, which images),
 * then one line per log entry with its local time and, for problems, ERROR or WARN.
 * @param {{time: Date, kind?: string, msg: string}[]} lines
 * @param {{images?: string, saved?: Date}} [info]
 * @returns {string}  lines ending in CR LF, so Notepad shows them too
 */
export function calibrationLogText(lines, { images = '', saved = new Date() } = {}) {
  const head = [
    'Mira MX Spec frame calibration log',
    `Saved ${saved.toLocaleString('en-US')} (${saved.toISOString()})`,
    `Images: ${images || '(none chosen)'}`,
    '',
  ];
  const body = lines.map((l) => `${clockText(l.time)}  ${l.kind === 'error' ? 'ERROR ' : l.kind === 'warn' ? 'WARN  ' : '      '}${l.msg}`);
  return `${[...head, ...body].join('\r\n')}\r\n`;
}

/** A file name for a log saved at a time: calibration-log-2026-11-20-2130.txt. */
export function calibrationLogName(d = new Date()) {
  return `calibration-log-${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.txt`;
}
