/**
 * The Frame calibration window (Mira MX's Image calibration window): choose a folder (the browser's folder dialog,
 * with permission to save files in it) or a Mira File List (files read and
 * written by path through Mira's own program), assign the frame-type values
 * found to roles, and make master bias, dark and flat frames and calibrated
 * images (calibration.js). Masters go to Masters folders and calibrated
 * images to Calibrated folders beside the images.
 */

import {
  FRAME_ROLES, MASTER_KINDS, DEFAULT_CALIBRATION, SHUTTER_SOURCES, scanFrames, typeValues, assignRoles, planCalibration, runCalibration,
  isMastersDir, inCalibratedDir, MASTERS_FOLDER, OVERSCAN_MODES, withOverscan, parseSection, lightMaskPlacement, CAL_MASK_REPAIR, calibrationLogText, calibrationLogName,
  frameColumnKeys, frameColumnLabel, frameCellText, readFramesTable,
} from './calibration.js';
import { FOLDER_IMAGE_NAME } from './io.js';
import { countBad, headerLtv } from './pixmask.js';
import { COMBINE_METHODS, openImageFile } from './image-combine.js';
import { noiseOf } from './variance.js';
import { DEBAYER_METHODS, DEBAYER_PATTERNS } from './debayer.js';

const DEFAULT_DEBAYER = { make: 'off', method: 'bilinear', pattern: 'header' };
import { parseFileList, isAbsolutePath } from './filelist.js';
import { localFilesAvailable, localFileBlob, listLocalFolder, createLocalFile, pickLocalFolder } from './local-files.js';

const $ = (id) => document.getElementById(id);
const FITS_NAME = FOLDER_IMAGE_NAME; // TIFF, XISF and camera raw images are read as FITS (io.js); PNG previews left out
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The folder chosen last, kept in the browser (IndexedDB) so it can be offered again. */
const store = {
  async db() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('mira-calibration', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('handles');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  },
  async get(key) {
    try {
      const db = await this.db();
      return await new Promise((resolve) => { const r = db.transaction('handles').objectStore('handles').get(key); r.onsuccess = () => resolve(r.result ?? null); r.onerror = () => resolve(null); });
    } catch { return null; }
  },
  async set(key, value) {
    try {
      const db = await this.db();
      await new Promise((resolve) => { const t = db.transaction('handles', 'readwrite'); t.objectStore('handles').put(value, key); t.oncomplete = resolve; t.onerror = resolve; });
    } catch { /* not kept */ }
  },
};

/**
 * @param {Object} ctx
 * @param {(msg: string, isError?: boolean) => void} ctx.setStatus
 * @param {() => void} [ctx.onChange]  the settings changed (to save them)
 * @param {() => any} [ctx.getMask]  the PIXEL MASK section's mask, or null
 * @param {(name: string, blob: Blob, opts?: {startIn?: FileSystemHandle}) => Promise<{ok: boolean|null, message: string}>} [ctx.offerFile]  save a file (the log)
 * @param {(file: File, hint?: object) => Promise<void>} [ctx.openMask]  open a mask file as that section's mask (a list sized by the hint)
 */
export function initCalibrationDialog(ctx) {
  const dlg = $('calDialog');
  const el = {
    sub: $('calSub'), folder: $('calFolder'), list: $('calFileList'), listInput: $('calListInput'), reopen: $('calReopen'), rescan: $('calRescan'), source: $('calSource'), pathRow: $('calPathRow'), path: $('calPath'), pathGo: $('calPathGo'),
    types: $('calTypes'), typesNote: $('calTypesNote'), method: $('calMethod'), sigma: $('calSigma'),
    scaleDarks: $('calScaleDarks'), flatOne: $('calFlatOne'), flatTwo: $('calFlatTwo'), smooth: $('calSmooth'), smoothRow: $('calSmoothRow'), flatNorm: $('calFlatNorm'),
    useBias: $('calUseBias'), useDark: $('calUseDark'), useFlat: $('calUseFlat'), sat: $('calSat'), minFlat: $('calMinFlat'), replace: $('calReplace'), variance: $('calVar'), normBias: $('calNormBias'), normDark: $('calNormDark'), darkOpt: $('calDarkOpt'), gain: $('calGain'), readNoise: $('calRn'), varNote: $('calVarNote'),
    useShutter: $('calUseShutter'), shutterFrom: $('calShutterFrom'), shutterFromField: $('calShutterFromField'), shutterSmooth: $('calShutterSmooth'), shutterSmoothField: $('calShutterSmoothField'),
    useFringe: $('calUseFringe'), fringeLights: $('calFringeLights'), fringeLightsField: $('calFringeLightsField'), fringeSmooth: $('calFringeSmooth'), fringeSmoothField: $('calFringeSmoothField'),
    debayer: $('calDebayer'), debayerMethod: $('calDebayerMethod'), debayerPattern: $('calDebayerPattern'), debayerMethodField: $('calDebayerMethodField'), debayerPatternField: $('calDebayerPatternField'),
    useMask: $('calUseMask'), maskRepair: $('calMaskRepair'), maskFile: $('calMaskFile'), maskNote: $('calMaskNote'),
    overscan: $('calOverscan'), osOrder: $('calOsOrder'), osOrderField: $('calOsOrderField'), osPieces: $('calOsPieces'), osPiecesField: $('calOsPiecesField'), osSections: $('calOsSections'),
    biassec: $('calBiassec'), trimsec: $('calTrimsec'), osNote: $('calOsNote'),
    progress: $('calProgress'), cancel: $('calCancel'), log: $('calLog'), notes: $('calNotes'),
    buttons: { bias: $('calMakeBias'), dark: $('calMakeDark'), flat: $('calMakeFlat'), shutter: $('calMakeShutter'), fringe: $('calMakeFringe'), lights: $('calRun') },
    tables: { bias: $('calBiasTable'), dark: $('calDarkTable'), flat: $('calFlatTable'), shutter: $('calShutterTable'), fringe: $('calFringeTable'), lights: $('calLights') },
    frames: {},
  };
  // Under each page's list of masters, the frames of the one clicked
  for (const step of ['bias', 'dark', 'flat', 'shutter', 'fringe']) {
    const box = document.createElement('div');
    box.className = 'cal-frames';
    box.hidden = true;
    el.tables[step].closest('.red-scroll').after(box);
    el.frames[step] = box;
  }
  const tabs = { bias: 'calTabBias', dark: 'calTabDark', flat: 'calTabFlat', shutter: 'calTabShutter', fringe: 'calTabFringe', full: 'calTabFull' };
  const panes = { bias: 'calPaneBias', dark: 'calPaneDark', flat: 'calPaneFlat', shutter: 'calPaneShutter', fringe: 'calPaneFringe', full: 'calPaneFull' };

  const settings = { ...DEFAULT_CALIBRATION, roles: {}, use: { bias: true, dark: true, flat: true, shutter: false, fringe: false }, overscan: { mode: 'none', order: 3, pieces: 4, biassec: '', trimsec: '' }, mask: { use: false, method: 'interp' }, debayer: { ...DEFAULT_DEBAYER } };
  /** The images: mode 'folder' (a directory handle) or 'list' (paths through the server). */
  const state = { mode: null, root: null, name: '', frames: [], problems: [], plan: null, running: false, cancel: false };

  for (const [k, label] of Object.entries(COMBINE_METHODS)) el.method.add(new Option(label, k));
  for (const [k, label] of Object.entries(OVERSCAN_MODES)) el.overscan.add(new Option(label, k));

  const changed = () => ctx.onChange?.();
  /** The processing log: shown in the window, and kept with each line's time so it can be saved as text. */
  const logLines = [];
  const logButtons = () => { $('calLogSave').disabled = $('calLogClear').disabled = !logLines.length; };
  const log = (msg, kind = '', data = null) => {
    logLines.push({ time: new Date(), kind, msg: String(msg) });
    logButtons();
    if (kind === 'detail') return;   // the HISTORY of each image: in the saved log only
    if (kind === 'frames' && data) {
      // A master's table of frames: folded, under the line that saved it
      const d = document.createElement('details');
      d.className = 'cal-line cal-frames-log';
      const s = document.createElement('summary');
      const n = data.rows.filter((r) => r.flagged).length;
      s.textContent = `Frames of ${data.path} (${data.rows.length}${n ? `; ${n} stand${n === 1 ? 's' : ''} out` : ''})`;
      d.append(s, frameTableElement(data));
      el.log.append(d);
      el.log.scrollTop = el.log.scrollHeight;
      return;
    }
    const line = document.createElement('div');
    line.className = `cal-line${kind ? ` cal-${kind}` : ''}`;
    line.textContent = msg;
    el.log.append(line);
    el.log.scrollTop = el.log.scrollHeight;
    logButtons();
  };
  const clearLog = () => { el.log.textContent = ''; logLines.length = 0; logButtons(); };
  /** The settings a run uses, in words, for the log. */
  function settingsLines(mask) {
    const os = settings.overscan;
    const osText = os.mode === 'none' ? 'none' : `${OVERSCAN_MODES[os.mode]}${os.mode === 'poly' ? ` (${os.order} terms)` : os.mode === 'spline' ? ` (${os.pieces} pieces)` : ''}${os.biassec ? `, overscan ${os.biassec}` : ''}${os.trimsec ? `, trim to ${os.trimsec}` : ''}`;
    const use = ['bias', 'dark', 'flat'].filter((k) => settings.use[k]);
    if (settings.use.shutter) use.push(`shutter (map from ${SHUTTER_SOURCES[settings.shutterFrom].toLowerCase()}, smoothed ${settings.shutterSmooth} px)`);
    if (settings.use.fringe) use.push(`fringes (background ${settings.fringeSmooth} px${settings.fringeLights ? `; from the lights in ${settings.fringeLights}` : ''})`);
    return [
      `Settings: overscan ${osText}; masters combined by ${COMBINE_METHODS[settings.method].toLowerCase()}${settings.method.startsWith('clipped') || settings.method === 'winsorized' ? ` (${settings.sigma} sigma)` : ''}${` (${[settings.normBias !== false ? 'biases' : '', settings.normDark ? 'darks' : ''].filter(Boolean).join(' and ') || 'no frames'} offset to a common level, flats scaled)`}; ${settings.flatMethod === 'two' ? `two-step flats (smoothing ${settings.smooth} px)` : 'one-step flats'}, ${settings.flatNorm === 'center' ? 'normalized to 1 at the center' : 'normalized along the dispersion'}; ${settings.scaleDarks ? 'the longest dark scaled when none matches' : 'darks not scaled'}.`,
      `  Variance image: ${settings.variance === false ? 'off' : `on (gain ${settings.gain ?? 'from the headers'}${settings.gain ? ' e/ADU' : ''}, read noise ${settings.readNoise ?? 'from the headers'}${settings.readNoise != null ? ' e' : ''})`}.`,
      `  Corrections: ${use.length ? use.join(', ') : 'none'}; saturation ${settings.saturation ?? 'none'}; min flat ${settings.minFlat}; pixel mask ${mask ? `${mask.name} (${countBad(mask.data).toLocaleString('en-US')} bad pixels; ${CAL_MASK_REPAIR[settings.mask.method].toLowerCase()})` : 'not used'}; demosaic ${settings.debayer.make === 'off' ? 'no' : `into ${settings.debayer.make === 'cube' ? 'a color cube' : 'three images'} (${DEBAYER_METHODS[settings.debayer.method].toLowerCase()}, pattern ${settings.debayer.pattern === 'header' ? 'from the headers' : settings.debayer.pattern})`}.`,
    ];
  }
  /** Save the log as a text file. */
  async function saveLog() {
    if (!logLines.length) return;
    const now = new Date();
    const where = state.mode === 'list' ? `${state.name} (a Mira File List in ${state.root})` : state.mode === 'path' ? state.root : state.name;
    const text = calibrationLogText(logLines, { images: where, saved: now });
    const name = calibrationLogName(now);
    if (!ctx.offerFile) { log('Saving the log is not available here.', 'error'); return; }
    // Start in the night's folder, where the masters and calibrated images go
    const res = await ctx.offerFile(name, new Blob([text], { type: 'text/plain' }), state.mode === 'folder' && state.root ? { startIn: state.root } : {});
    ctx.setStatus(res.message, res.ok === false);
  }
  $('calLogSave').addEventListener('click', saveLog);
  $('calLogClear').addEventListener('click', clearLog);

  function showTab(t) {
    for (const [k, id] of Object.entries(tabs)) { const b = $(id); b.setAttribute('aria-selected', String(k === t)); b.tabIndex = k === t ? 0 : -1; $(panes[k]).hidden = k !== t; }
  }
  for (const [k, id] of Object.entries(tabs)) $(id).addEventListener('click', () => showTab(k));
  $('calTabs').addEventListener('keydown', (e) => {
    const keys = Object.keys(tabs);
    const i = keys.findIndex((k) => $(tabs[k]).getAttribute('aria-selected') === 'true');
    const j = e.key === 'ArrowRight' ? (i + 1) % keys.length : e.key === 'ArrowLeft' ? (i + keys.length - 1) % keys.length : -1;
    if (j >= 0) { e.preventDefault(); showTab(keys[j]); $(tabs[keys[j]]).focus(); }
  });

  function showSettings() {
    el.method.value = settings.method;
    el.sigma.value = String(settings.sigma);
    el.normBias.checked = settings.normBias !== false;
    el.normDark.checked = !!settings.normDark;
    el.darkOpt.checked = !!settings.darkOptimize;
    el.scaleDarks.checked = settings.scaleDarks;
    el.flatOne.checked = settings.flatMethod !== 'two';
    el.flatTwo.checked = settings.flatMethod === 'two';
    el.smooth.value = String(settings.smooth);
    el.flatNorm.value = settings.flatNorm === 'center' ? 'center' : 'dispersion';
    el.smoothRow.hidden = settings.flatMethod !== 'two';
    el.useBias.checked = settings.use.bias;
    el.useDark.checked = settings.use.dark;
    el.useFlat.checked = settings.use.flat;
    el.useShutter.checked = !!settings.use.shutter;
    el.useFringe.checked = !!settings.use.fringe;
    el.shutterFrom.value = settings.shutterFrom in SHUTTER_SOURCES ? settings.shutterFrom : 'auto';
    el.shutterSmooth.value = String(settings.shutterSmooth);
    el.fringeLights.value = settings.fringeLights ?? '';
    el.fringeSmooth.value = String(settings.fringeSmooth);
    el.debayer.value = settings.debayer.make; el.debayerMethod.value = settings.debayer.method; el.debayerPattern.value = settings.debayer.pattern;
    showOptionalFields();
    el.sat.value = settings.saturation ? String(settings.saturation) : '';
    el.minFlat.value = String(settings.minFlat);
    el.variance.checked = settings.variance !== false;
    el.gain.value = settings.gain != null ? String(settings.gain) : '';
    el.readNoise.value = settings.readNoise != null ? String(settings.readNoise) : '';
    showVarNote();
    el.useMask.checked = settings.mask.use;
    el.maskRepair.value = settings.mask.method;
    showMaskNote();
    el.overscan.value = settings.overscan.mode;
    el.osOrder.value = String(settings.overscan.order);
    el.osPieces.value = String(settings.overscan.pieces);
    el.biassec.value = settings.overscan.biassec;
    el.trimsec.value = settings.overscan.trimsec;
    showOverscanFields();
  }

  function showOverscanFields() {
    const on = settings.overscan.mode !== 'none';
    el.osOrderField.hidden = settings.overscan.mode !== 'poly';
    el.osPiecesField.hidden = settings.overscan.mode !== 'spline';
    el.osSections.hidden = !on;
  }

  /** What the headers say about the overscan, for the note under the choice. */
  function renderOverscanNote() {
    const raw = state.frames.filter((f) => !f.info.master && !f.info.mask && !isMastersDir(f.dir) && !inCalibratedDir(f.dir));
    if (!raw.length) { el.osNote.textContent = ''; return; }
    const count = (k) => { const m = new Map(); for (const f of raw) { const v = String(f.header.get(k) ?? '').trim(); if (v) m.set(v, (m.get(v) ?? 0) + 1); } return m; };
    const say = (k) => { const m = count(k); return m.size ? `${k} ${[...m].map(([v, c]) => `${v}${m.size > 1 || c < raw.length ? ` (${c})` : ''}`).join(', ')}` : null; };
    const parts = ['BIASSEC', 'TRIMSEC', 'DATASEC'].map(say).filter(Boolean);
    const bad = [el.biassec, el.trimsec].filter((i) => i.value.trim() && !parseSection(i.value)).length;
    el.osNote.textContent = (parts.length ? `In the headers: ${parts.join('; ')}.` : 'The headers have no BIASSEC: type the overscan region to use one.')
      + (bad ? ' A region typed is not in the form [x1:x2,y1:y2].' : '');
  }

  const num = (inp, lo, hi, fallback) => { const v = parseFloat(inp.value); return Number.isFinite(v) && v >= lo && v <= hi ? v : fallback; };
  el.method.addEventListener('change', () => { settings.method = el.method.value; changed(); });
  el.normBias.addEventListener('change', () => { settings.normBias = el.normBias.checked; changed(); });
  el.normDark.addEventListener('change', () => { settings.normDark = el.normDark.checked; changed(); });
  el.darkOpt.addEventListener('change', () => { settings.darkOptimize = el.darkOpt.checked; changed(); });
  el.sigma.addEventListener('change', () => { settings.sigma = num(el.sigma, 1.5, 10, settings.sigma); el.sigma.value = String(settings.sigma); changed(); });
  el.scaleDarks.addEventListener('change', () => { settings.scaleDarks = el.scaleDarks.checked; changed(); replan(); });
  for (const r of [el.flatOne, el.flatTwo]) r.addEventListener('change', () => { settings.flatMethod = el.flatTwo.checked ? 'two' : 'one'; el.smoothRow.hidden = settings.flatMethod !== 'two'; changed(); replan(); });
  el.flatNorm.addEventListener('change', () => { settings.flatNorm = el.flatNorm.value; changed(); });
  el.smooth.addEventListener('change', () => { settings.smooth = Math.round(num(el.smooth, 4, 1024, settings.smooth)); el.smooth.value = String(settings.smooth); changed(); });
  for (const k of ['bias', 'dark', 'flat', 'shutter', 'fringe']) {
    const box = el[`use${k[0].toUpperCase()}${k.slice(1)}`];
    box.addEventListener('change', () => { settings.use[k] = box.checked; showOptionalFields(); changed(); replan(); });
  }
  /** The shutter and fringe settings, shown only while they are used. */
  function showOptionalFields() {
    el.debayerMethodField.hidden = el.debayerPatternField.hidden = settings.debayer.make === 'off';
  }
  el.debayerMethod.replaceChildren(...Object.entries(DEBAYER_METHODS).map(([v, label]) => new Option(label, v)));
  el.debayerPattern.replaceChildren(...Object.entries(DEBAYER_PATTERNS).map(([v, label]) => new Option(label, v)));
  el.debayer.addEventListener('change', () => { settings.debayer.make = el.debayer.value; showOptionalFields(); changed(); });
  el.debayerMethod.addEventListener('change', () => { settings.debayer.method = el.debayerMethod.value; changed(); });
  el.debayerPattern.addEventListener('change', () => { settings.debayer.pattern = el.debayerPattern.value; changed(); });
  el.shutterFrom.replaceChildren(...Object.entries(SHUTTER_SOURCES).map(([v, label]) => new Option(label, v)));
  el.shutterFrom.addEventListener('change', () => { settings.shutterFrom = el.shutterFrom.value; changed(); replan(); });
  el.shutterSmooth.addEventListener('change', () => { settings.shutterSmooth = Math.round(num(el.shutterSmooth, 4, 1024, settings.shutterSmooth)); el.shutterSmooth.value = String(settings.shutterSmooth); changed(); });
  el.fringeLights.addEventListener('change', () => { settings.fringeLights = el.fringeLights.value.trim().slice(0, 60); el.fringeLights.value = settings.fringeLights; changed(); replan(); });
  el.fringeSmooth.addEventListener('change', () => { settings.fringeSmooth = Math.round(num(el.fringeSmooth, 16, 1024, settings.fringeSmooth)); el.fringeSmooth.value = String(settings.fringeSmooth); changed(); });
  el.sat.addEventListener('change', () => { const v = parseFloat(el.sat.value); settings.saturation = Number.isFinite(v) && v > 0 ? v : null; el.sat.value = settings.saturation ? String(settings.saturation) : ''; changed(); });
  el.overscan.addEventListener('change', () => { settings.overscan.mode = el.overscan.value; showOverscanFields(); changed(); replan(); });
  el.osOrder.addEventListener('change', () => { settings.overscan.order = Math.round(num(el.osOrder, 1, 6, settings.overscan.order)); el.osOrder.value = String(settings.overscan.order); changed(); });
  el.osPieces.addEventListener('change', () => { settings.overscan.pieces = Math.round(num(el.osPieces, 1, 30, settings.overscan.pieces)); el.osPieces.value = String(settings.overscan.pieces); changed(); });
  for (const [inp, key] of [[el.biassec, 'biassec'], [el.trimsec, 'trimsec']]) {
    inp.addEventListener('change', () => { const v = inp.value.trim(); settings.overscan[key] = !v || parseSection(v) ? v : settings.overscan[key]; changed(); renderOverscanNote(); replan(); });
  }
  // The pixel mask, as a last step of calibrating the lights
  function showMaskNote() {
    const m = ctx.getMask?.() ?? null;
    if (!m) {
      el.maskNote.textContent = settings.mask.use ? 'No pixel mask yet: open one here, or make one in the PIXEL MASK section on the Process tab.' : '';
      el.maskNote.classList.toggle('cal-warn', settings.mask.use);
      return;
    }
    const lights = state.plan?.lights ?? [];
    const fit = lights.filter((l) => lightMaskPlacement(m, l.frame, l.frame.header ?? { get: () => undefined }));
    const n = countBad(m.data);
    const fits = !lights.length ? '' : fit.length === lights.length ? `; it fits all ${lights.length} light${lights.length === 1 ? '' : 's'}` : `; it fits ${fit.length} of the ${lights.length} lights (the others are calibrated without repair)`;
    el.maskNote.textContent = `Pixel mask: ${m.name}, ${m.width} × ${m.height}, ${n.toLocaleString('en-US')} bad pixels${fits}.${settings.mask.use ? '' : ' Check Repair bad pixels to use it.'}`;
    el.maskNote.classList.toggle('cal-warn', settings.mask.use && lights.length > 0 && fit.length < lights.length);
  }
  el.useMask.addEventListener('change', () => { settings.mask.use = el.useMask.checked; showMaskNote(); changed(); });
  el.maskRepair.addEventListener('change', () => { settings.mask.method = el.maskRepair.value in CAL_MASK_REPAIR ? el.maskRepair.value : 'interp'; changed(); });
  el.maskFile.addEventListener('change', async () => {
    const f = el.maskFile.files?.[0];
    el.maskFile.value = '';
    if (!f) return;
    // A list of defects is sized to the raw frames (its coordinates are the detector's, before trimming)
    const h = state.plan?.lights[0]?.frame.header ?? state.frames[0]?.header ?? null;
    const hint = h && Number(h.get('NAXIS1')) > 0 ? { width: Number(h.get('NAXIS1')), height: Number(h.get('NAXIS2')), ltv: headerLtv(h), section: parseSection(h.get('TRIMSEC') || h.get('DATASEC')) } : null;
    await ctx.openMask?.(f, hint);
    if (ctx.getMask?.()) { settings.mask.use = true; el.useMask.checked = true; changed(); }
    showMaskNote();
  });
  el.minFlat.addEventListener('change', () => { settings.minFlat = num(el.minFlat, 0, 0.9, settings.minFlat); el.minFlat.value = String(settings.minFlat); changed(); });
  /** Under the variance row: the gain and read noise the images give, or what is missing. */
  function showVarNote() {
    if (!el.varNote) return;
    if (settings.variance === false) { el.varNote.textContent = 'No variance images: photometry estimates its errors from the Gain of the APERTURE PHOTOMETRY section.'; return; }
    const h = state.plan?.lights[0]?.frame.header ?? state.frames.find((f) => f.role !== 'skip')?.header ?? null;
    const nz = h ? noiseOf(h, { gain: settings.gain, readNoise: settings.readNoise }) : null;
    if (!nz) { el.varNote.textContent = 'Each image’s gain and read noise come from its header unless typed here.'; return; }
    const g = nz.gain != null ? `gain ${+nz.gain.toPrecision(4)} e⁻/ADU (${nz.gainFrom === 'typed' ? 'typed' : nz.gainFrom})` : 'no gain in the header: type it';
    const r = nz.readNoise != null ? `read noise ${+nz.readNoise.toPrecision(4)} e⁻ (${nz.readNoiseFrom === 'typed' ? 'typed' : nz.readNoiseFrom})` : 'no read noise in the header: type it';
    el.varNote.textContent = `For the first image: ${g}; ${r}.${nz.gain == null || nz.readNoise == null ? ' Images without both get no variance image.' : ''}`;
  }
  el.variance.addEventListener('change', () => { settings.variance = el.variance.checked; showVarNote(); changed(); });
  el.gain.addEventListener('change', () => { const v = Number(el.gain.value); settings.gain = el.gain.value.trim() && v > 0 ? Math.min(1000, v) : null; el.gain.value = settings.gain != null ? String(settings.gain) : ''; showVarNote(); changed(); });
  el.readNoise.addEventListener('change', () => { const v = Number(el.readNoise.value); settings.readNoise = el.readNoise.value.trim() && v >= 0 ? Math.min(10000, v) : null; el.readNoise.value = settings.readNoise != null ? String(settings.readNoise) : ''; showVarNote(); changed(); });

  // ------------------------------------------------------------ choosing the images

  const folderDialogUsable = () => typeof window.showDirectoryPicker === 'function' && window.self === window.top;

  const PATH_KEY = 'mira-calibration-folder';
  const lastPath = () => { try { return localStorage.getItem(PATH_KEY) || ''; } catch { return ''; } };

  async function chooseFolder() {
    // With Mira's own program: the computer's folder dialog, and the folder read and written by its path
    if (!state.browserDialog && await localFilesAvailable()) {
      log('Choose the folder in the folder dialog (if it isn’t in front, look for it on the taskbar).');
      let p;
      try {
        p = await pickLocalFolder({ title: 'Mira MX Spec: choose the folder of frames to calibrate', start: lastPath() });
      } catch (err) {
        // The computer's dialog couldn't be shown: the browser's is offered next (it must start from a click)
        state.browserDialog = folderDialogUsable();
        log(`${err.message ?? err} Type the folder’s full path under Folder path instead${state.browserDialog ? ', or click Choose folder… again to use the browser’s folder dialog' : ''}.`, 'error');
        el.path.focus();
        return;
      }
      if (!p) { log('No folder was chosen.'); return; }
      try { localStorage.setItem(PATH_KEY, p); } catch { /* not kept */ }
      await usePath(p);
      return;
    }
    if (!folderDialogUsable()) {
      log(typeof window.showDirectoryPicker !== 'function'
        ? 'This browser can’t let Mira MX Spec save files in a folder (Chrome and Edge can). Open a Mira File List with Mira MX Spec running from its own program instead.'
        : 'The folder dialog isn’t available in this embedded page. Open Mira MX Spec in its own browser tab.', 'error');
      return;
    }
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'mira-calibration', mode: 'readwrite' });
    } catch (err) {
      if (err?.name !== 'AbortError') log(`The browser would not open the folder (${err?.name ?? 'error'}: ${err?.message ?? err}). The browser refuses some folders, such as your home folder, Documents, Downloads or Desktop themselves (a folder inside them works), and folders of system files.`, 'error');
      return;
    }
    await store.set('folder', handle);
    await useFolder(handle);
  }

  async function reopenFolder() {
    if (await localFilesAvailable() && lastPath()) { await usePath(lastPath()); return; }
    const handle = await store.get('folder');
    if (!handle) { el.reopen.hidden = true; return; }
    try {
      if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') {
        log(`Mira MX Spec wasn’t allowed to save files in ${handle.name}; choose the folder again to allow it.`, 'warn');
        return;
      }
    } catch (err) { log(`${handle.name} could not be opened again: ${err.message ?? err}`, 'error'); return; }
    await useFolder(handle);
  }

  async function useFolder(handle) {
    Object.assign(state, { mode: 'folder', root: handle, name: handle.name });
    await scan();
  }

  /** A folder named by its path, read and written through Mira's program. */
  async function usePath(p) {
    el.path.value = p;
    const root = p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    Object.assign(state, { mode: 'path', root, name: root.slice(root.lastIndexOf('/') + 1) || root });
    await scan();
  }

  /** Every FITS file in a folder by its path and its subfolders (not the Calibrated ones), relative to the top. */
  async function pathFiles(rel = '', depth = 0, out = []) {
    if (depth > 8 || out.length > 20000) return out;
    const listing = await listLocalFolder(absPath(rel));
    if (!listing) { if (!rel) throw new Error(`${state.root} is not there.`); return out; }
    for (const f of listing.files ?? []) {
      if (!FITS_NAME.test(f.name)) continue;
      const path = rel ? `${rel}/${f.name}` : f.name;
      try { out.push({ path, file: await localFileBlob(absPath(path)) }); } catch (err) { state.problems.push(`${path}: ${err.message}`); }
    }
    for (const d0 of listing.dirs ?? []) {
      const d = typeof d0 === 'string' ? d0 : d0.name;
      if (d.startsWith('.')) continue;
      const path = rel ? `${rel}/${d}` : d;
      if (inCalibratedDir(path)) continue;
      await pathFiles(path, depth + 1, out);
    }
    return out;
  }

  async function openList(file) {
    let entries;
    try { entries = parseFileList(await file.text()).entries; } catch (err) { log(`${file.name}: ${err.message}`, 'error'); return; }
    if (!entries.length) { log(`${file.name} doesn’t name any images.`, 'error'); return; }
    if (!(await localFilesAvailable())) {
      log(`The images ${file.name} names can be read and saved by their paths only when Mira MX Spec runs from its own program (Start Mira MX Spec, or npm start). Choose their folder instead.`, 'error');
      return;
    }
    const paths = entries.map((e) => e.path).filter((p) => isAbsolutePath(p)).map((p) => p.replace(/\\/g, '/'));
    if (!paths.length) { log(`${file.name} names no images by their full paths.`, 'error'); return; }
    // The folder that holds them all is the top folder
    let root = paths[0].slice(0, paths[0].lastIndexOf('/')).split('/');
    for (const p of paths) {
      const d = p.slice(0, p.lastIndexOf('/')).split('/');
      let n = 0;
      while (n < root.length && n < d.length && root[n].toLowerCase() === d[n].toLowerCase()) n++;
      root = root.slice(0, n);
    }
    Object.assign(state, { mode: 'list', root: root.join('/') || '/', name: file.name, listPaths: paths });
    await scan();
  }

  /** The absolute path of a path relative to the File List's top folder. */
  const absPath = (rel) => (!rel ? state.root : state.root.endsWith('/') ? state.root + rel : `${state.root}/${rel}`);
  const relPath = (abs) => abs.slice(state.root.length).replace(/^\/+/, '');

  /** Every FITS file in the folder chosen and its subfolders: {path, file, ref}. */
  async function folderFiles(handle, prefix = '', depth = 0, out = []) {
    if (depth > 8 || out.length > 20000) return out;
    for await (const [name, h] of handle.entries()) {
      if (name.startsWith('.')) continue;
      const path = prefix ? `${prefix}/${name}` : name;
      if (h.kind === 'directory') {
        if (inCalibratedDir(path)) continue;
        await folderFiles(h, path, depth + 1, out);
      } else if (FITS_NAME.test(name)) {
        out.push({ path, file: await h.getFile(), ref: h });
      }
    }
    return out;
  }

  /** The files of the File List, and the masters in the Masters folders at and above their folders. */
  async function listFiles() {
    const out = [];
    const dirs = new Set();
    for (const p of state.listPaths) {
      const rel = relPath(p);
      try { out.push({ path: rel, file: await localFileBlob(p) }); } catch (err) { state.problems.push(`${rel}: ${err.message}`); continue; }
      for (let d = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''; ; d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '') {
        dirs.add(d);
        if (d === '') break;
      }
    }
    for (const d of dirs) {
      // Only folders that have a Masters folder (so that no folder that isn't there is asked for)
      let here = null;
      try { here = await listLocalFolder(absPath(d)); } catch { /* none */ }
      const mname = (here?.dirs ?? []).map((x) => (typeof x === 'string' ? x : x.name)).find((x) => x.toLowerCase() === MASTERS_FOLDER.toLowerCase());
      if (!mname) continue;
      const mdir = d ? `${d}/${mname}` : mname;
      let listing = null;
      try { listing = await listLocalFolder(absPath(mdir)); } catch { /* none */ }
      for (const f of listing?.files ?? []) {
        if (!FITS_NAME.test(f.name)) continue;
        try { out.push({ path: `${mdir}/${f.name}`, file: await localFileBlob(absPath(`${mdir}/${f.name}`)) }); } catch { /* skip */ }
      }
    }
    return out;
  }

  async function scan({ quiet = false } = {}) {
    if (!state.mode) return;
    setBusy(true);
    state.problems = [];
    if (!quiet) { clearLog(); log(`Reading the headers of the images in ${state.name}…`); }
    try {
      const files = state.mode === 'folder' ? await folderFiles(state.root) : state.mode === 'path' ? await pathFiles() : await listFiles();
      const { frames, problems } = await scanFrames(files, (d) => { el.progress.value = d; });
      state.frames = frames;
      state.problems.push(...problems);
      const masters = frames.filter((f) => f.info.master).length;
      if (!quiet) log(`${frames.length} image${frames.length === 1 ? '' : 's'} found${masters ? `, ${masters} of them masters made by Mira MX Spec` : ''}.`, 'ok');
      for (const p of state.problems.slice(0, 20)) log(`  ${p}`, 'warn');
      if (state.problems.length > 20) log(`  …and ${state.problems.length - 20} more that could not be read`, 'warn');
    } catch (err) {
      log(`The images could not be read: ${err.message ?? err}`, 'error');
    }
    setBusy(false);
    el.source.textContent = state.mode === 'folder' ? `Folder: ${state.name} (masters and calibrated images are saved in it)`
      : state.mode === 'path' ? `Folder: ${state.root} (masters and calibrated images are saved in it)`
        : `File List: ${state.name}, in ${state.root} (masters and calibrated images are saved beside the images)`;
    el.sub.textContent = state.name;
    el.rescan.hidden = false;
    el.replace.disabled = state.mode !== 'folder';
    el.replace.closest('label').title = state.mode === 'folder'
      ? 'Replace calibrated images already in the Calibrated folders (masters already made are always used, not replaced)'
      : 'Mira MX Spec’s program never replaces files: delete earlier calibrated images first to make them again';
    renderTypes();
    replan();
  }

  // ------------------------------------------------------------ frame types and the plan

  function renderTypes() {
    const body = el.types.tBodies[0];
    body.textContent = '';
    const values = typeValues(state.frames);
    for (const t of values) {
      const tr = body.insertRow();
      tr.insertCell().textContent = t.value || '(none)';
      tr.cells[0].title = t.keyword ? `${t.keyword} = '${t.value}'` : 'No IMAGETYP, OBSTYPE or FRAMETYP in the header';
      tr.insertCell().textContent = String(t.count);
      const sel = document.createElement('select');
      for (const [k, label] of Object.entries(FRAME_ROLES)) sel.add(new Option(label, k));
      sel.value = settings.roles[t.value] ?? t.role;
      sel.setAttribute('aria-label', `Role of frames whose type is ${t.value || 'missing'}`);
      sel.addEventListener('change', () => { settings.roles[t.value] = sel.value; changed(); replan(); });
      tr.insertCell().append(sel);
    }
    const kw = [...new Set(values.map((t) => t.keyword).filter(Boolean))];
    el.typesNote.textContent = values.length
      ? `From ${kw.length ? kw.join(' and ') : 'no type keyword'}. Choose what each value means; Mira MX Spec remembers your choices.`
      : '';
  }

  function replan() {
    if (!state.frames.length) { state.plan = null; renderPlan(); return; }
    const frames = withOverscan(assignRoles(state.frames, settings.roles), settings.overscan);
    renderOverscanNote();
    state.plan = planCalibration(frames, { flatMethod: settings.flatMethod, scaleDarks: settings.scaleDarks, ...settings.use, shutterFrom: settings.shutterFrom, fringeLights: settings.fringeLights });
    renderPlan();
    showVarNote();
  }

  const statusOf = (m) => (m.existing ? 'found' : m.made ? 'made' : m.kind === 'flat2' ? 'to make' : `to make from ${m.frames.length}`);
  function describeMaster(m) {
    const i = m.info;
    if (m.kind === 'shutter') return `${MASTER_KINDS.shutter.label}${m.existing ? '' : m.method === 'lamp' ? ', from shutter frames' : ', from flats of several exposures'}, ${i.xbin}×${i.ybin}, ${i.width}×${i.height}`;
    const what = m.kind === 'dark' ? `${Number((i.exptime ?? 0).toFixed(3))} s` : m.kind === 'bias' ? '' : (i.filter || 'no filter');
    return `${MASTER_KINDS[m.kind].label}${what ? `, ${what}` : ''}, ${i.xbin}×${i.ybin}, ${i.width}×${i.height}`;
  }

  /** A master's table of frames as an HTML table (the columns that fit its kind; frames that stand out marked). */
  function frameTableElement(table) {
    const keys = frameColumnKeys(table.kind, table.rows);
    const t = document.createElement('table');
    t.className = 'red-table cal-frames-table';
    const hr = t.createTHead().insertRow();
    for (const k of keys) { const th = document.createElement('th'); th.textContent = frameColumnLabel(k, table.kind); if (k !== 'file' && k !== 'date' && k !== 'filter') th.className = 'num'; hr.append(th); }
    const body = t.createTBody();
    for (const r of table.rows) {
      const tr = body.insertRow();
      if (r.flagged) { tr.classList.add('cal-flagged'); tr.title = 'This frame differs from the master more than the others do: check it (a light leak, a wrong frame, a changing bias…)'; }
      for (const k of keys) { const c = tr.insertCell(); c.textContent = frameCellText(k, r[k]); if (k !== 'file' && k !== 'date' && k !== 'filter') c.className = 'num'; }
    }
    if (Number.isFinite(table.masterMedian)) {
      const cap = t.createCaption();
      cap.textContent = `The master's central median: ${frameCellText('median', table.masterMedian)}`;
    }
    return t;
  }

  /** Below a page's list of masters: the frames of the master clicked (made, found in its file, or to be made). */
  async function showMasterFrames(step, m, tr) {
    const box = el.frames[step];
    for (const row of el.tables[step].tBodies[0].rows) row.classList.toggle('cal-picked', row === tr);
    box.hidden = false;
    box.textContent = '';
    const head = document.createElement('p');
    head.className = 'red-note';
    box.append(head);
    if (m.frameTable) { head.textContent = `The frames of ${m.path}:`; box.append(frameTableElement(m.frameTable)); return; }
    if (m.existing) {
      head.textContent = `Reading the table of frames in ${m.path}…`;
      try {
        const opened = await makeIo().open(m.frame);
        const table = await readFramesTable(opened.blob);
        if (!table) { head.textContent = `${m.path} has no table of its frames (made by another program, or by Mira MX Spec before it wrote one): its HISTORY cards list the frames.`; return; }
        m.frameTable = table;
        head.textContent = `The frames of ${m.path}:`;
        box.append(frameTableElement(table));
      } catch (err) { head.textContent = `Could not read ${m.path}: ${err.message ?? err}`; }
      return;
    }
    // To be made: the frames it will be made from
    const rows = m.kind === 'flat2' ? [{ file: m.pixel.path }, { file: m.illum.path }]
      : m.frames.map((f) => ({ file: f.path, date: '', filter: f.info.filter, exptime: f.info.exptime, temp: f.info.temp }));
    head.textContent = `${m.path} is to be made from ${m.kind === 'flat2' ? 'these two masters' : `these ${rows.length} frame${rows.length === 1 ? '' : 's'}`}; their statistics are listed once it is made:`;
    box.append(frameTableElement({ kind: m.kind === 'flat2' ? 'flat2' : 'shutter', rows, masterMedian: NaN }));
  }

  function renderPlan() {
    const plan = state.plan;
    const all = plan ? [...plan.existing, ...plan.masters] : [];
    const kinds = { bias: ['bias'], dark: ['dark'], flat: ['flat', 'pixel', 'illum', 'flat2'], shutter: ['shutter'], fringe: ['fringe'] };
    for (const [step, ks] of Object.entries(kinds)) {
      const body = el.tables[step].tBodies[0];
      body.textContent = '';
      const rows = all.filter((m) => ks.includes(m.kind));
      el.frames[step].hidden = true;
      for (const m of rows) {
        const tr = body.insertRow();
        tr.classList.add('cal-pickable');
        tr.title = 'Click to list the frames of this master';
        tr.addEventListener('click', () => showMasterFrames(step, m, tr));
        tr.insertCell().textContent = describeMaster(m);
        const c = tr.insertCell(); c.textContent = m.path; c.className = 'cal-path'; c.title = m.path;
        tr.insertCell().textContent = statusOf(m);
        if (m.existing) tr.classList.add('cal-found');
      }
      if (!rows.length) {
        const off = (step === 'shutter' && !settings.use.shutter) ? 'Check Correct for the shutter on the Full calibration page to make and use a shutter map.'
          : (step === 'fringe' && !settings.use.fringe) ? 'Check Subtract fringes on the Full calibration page to make and use fringe maps.' : null;
        const tr = body.insertRow(); const c = tr.insertCell(); c.colSpan = 3; c.className = 'cal-empty'; c.textContent = off ?? (plan ? 'None needed by the lights, or no frames of this kind.' : 'Choose a folder or a File List.');
      }
      el.buttons[step].disabled = state.running || !plan || !plan.masters.some((m) => ks.includes(m.kind));
    }
    const body = el.tables.lights.tBodies[0];
    body.textContent = '';
    for (const l of plan?.lights ?? []) {
      const tr = body.insertRow();
      const c = tr.insertCell(); c.textContent = l.path; c.className = 'cal-path'; c.title = `${l.path} → ${l.out}`;
      // Short names (the file of each master is in its tooltip)
      const cell = (m, text) => { const td = tr.insertCell(); td.textContent = m ? text : '—'; if (m) td.title = `${m.path} (${statusOf(m)})`; };
      cell(l.bias, 'bias');
      cell(l.dark?.master, l.dark ? `${Number((l.dark.master.info.exptime ?? 0).toFixed(3))} s${l.dark.factor !== 1 ? ` ×${l.dark.factor.toFixed(3)}` : ''}` : '');
      cell(l.flat, l.flat ? `${l.flat.info.filter || 'no filter'}${l.flat.kind === 'flat2' ? ', two-step' : l.flat.kind === 'pixel' ? ', pixel' : l.flat.kind === 'illum' ? ', twilight' : ''}` : '');
      // The folder each master belongs to (the one holding its Masters folder)
      const where = (m) => (m ? (m.level ?? '') || 'top folder' : null);
      const notes = [...l.notes];
      if (settings.overscan.mode !== 'none') notes.unshift(l.frame.overscan ? (l.frame.overscan.trim ? `trimmed to ${l.frame.info.width}×${l.frame.info.height}` : 'overscan; not trimmed (no TRIMSEC or DATASEC)') : 'no overscan region');
      if (l.shutter) notes.push(`shutter map${l.shutter.existing ? '' : l.shutter.method === 'lamp' ? ' (shutter frames)' : ' (from the flats)'}`);
      if (l.fringe) notes.push(`fringes (${l.fringe.existing ? 'fringe map' : l.fringe.role === 'light' ? 'from the lights' : 'fringe frames'})`);
      const folders = [...new Set([l.bias, l.dark?.master, l.flat, l.shutter, l.fringe].map(where).filter((x) => x !== null))];
      if (folders.length) notes.push(`masters of ${folders.join(', ')}`);
      tr.insertCell().textContent = notes.join('; ');
      if (l.notes.length) tr.classList.add('cal-warn-row');
      tr.cells[4].className = 'cal-notes';
    }
    if (!plan?.lights.length) { const tr = body.insertRow(); const c = tr.insertCell(); c.colSpan = 5; c.className = 'cal-empty'; c.textContent = plan ? 'No light frames: give a frame type the role Light.' : 'Choose a folder or a File List.'; }
    el.buttons.lights.disabled = state.running || !plan?.lights.length;
    el.notes.textContent = plan?.notes.join('\n') ?? '';    showMaskNote();
  }

  // ------------------------------------------------------------ reading and writing

  /** Reading frames and making files, for the folder or the File List. */
  function makeIo() {
    if (state.mode === 'folder') {
      const root = state.root;
      const dirHandle = async (dir, create) => {
        let h = root;
        for (const seg of dir ? dir.split('/') : []) h = await h.getDirectoryHandle(seg, { create });
        return h;
      };
      return {
        open: async (frame) => {
          const fh = frame.ref?.getFile ? frame.ref : await (await dirHandle(frame.dir ?? frame.path.slice(0, Math.max(0, frame.path.lastIndexOf('/'))), false)).getFileHandle(frame.path.slice(frame.path.lastIndexOf('/') + 1));
          const { blob, hdus } = await openImageFile(await fh.getFile());
          return { blob, hdus, hdu: hdus.find((h) => h.index === frame.hduIndex) ?? hdus[0] };
        },
        create: async (path) => {
          const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
          const name = path.slice(path.lastIndexOf('/') + 1);
          const d = await dirHandle(dir, true);
          let exists = false;
          try { await d.getFileHandle(name); exists = true; } catch { /* new */ }
          if (exists && !(el.replace.checked && !isMastersDir(dir))) throw new Error(`${name} is already there`);
          const ws = await (await d.getFileHandle(name, { create: true })).createWritable();
          return { write: (b) => ws.write(b), close: () => ws.close(), abort: () => ws.abort() };
        },
      };
    }
    return {
      open: async (frame) => {
        const { blob, hdus } = await openImageFile(await localFileBlob(absPath(frame.path)), frame.path);
        return { blob, hdus, hdu: hdus.find((h) => h.index === frame.hduIndex) ?? hdus[0] };
      },
      create: async (path) => {
        const chunks = [];
        return {
          write: async (b) => { chunks.push(b); },
          close: async () => { await createLocalFile(absPath(path), new Blob(chunks)); chunks.length = 0; },
          abort: async () => { chunks.length = 0; },
        };
      },
    };
  }

  function setBusy(on) {
    state.running = on;
    el.progress.hidden = !on;
    if (on) el.progress.value = 0;
    el.cancel.hidden = !on;
    for (const b of [el.folder, el.list, el.reopen, el.rescan]) b.disabled = on;
    if (!on) renderPlan(); else for (const b of Object.values(el.buttons)) b.disabled = true;
  }

  async function run(steps) {
    if (!state.plan || state.running) return;
    if (state.mode === 'folder') {
      try {
        if ((await state.root.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await state.root.requestPermission({ mode: 'readwrite' })) !== 'granted') {
          log(`Mira MX Spec wasn’t allowed to save files in ${state.name}.`, 'error');
          return;
        }
      } catch { /* older browsers: try anyway */ }
    }
    if (steps.includes('lights') && settings.mask.use && !ctx.getMask?.()) {
      // No mask open: a pixel mask in a Masters folder (MASTTYPE 'Pixel Mask'), the nearest to the lights first, one that fits them
      const masks = state.frames.filter((f) => f.info.mask && isMastersDir(f.dir)).sort((a, b) => b.dir.split('/').length - a.dir.split('/').length);
      const light = state.plan?.lights[0]?.frame;
      for (const f of masks) {
        try {
          const opened = await makeIo().open(f);
          const h = light?.header ?? null;
          const hint = h && Number(h.get('NAXIS1')) > 0 ? { width: Number(h.get('NAXIS1')), height: Number(h.get('NAXIS2')), ltv: headerLtv(h), section: parseSection(h.get('TRIMSEC') || h.get('DATASEC')) } : null;
          await ctx.openMask?.(new File([opened.blob], f.name), hint);
          const m = ctx.getMask?.();
          if (m && (!light || lightMaskPlacement(m, light, light.header ?? { get: () => undefined }))) { log(`Using the pixel mask found in ${f.path}.`, 'ok'); showMaskNote(); break; }
        } catch (err) { log(`  ${f.path} could not be read as a pixel mask: ${err.message ?? err}`, 'warn'); }
      }
    }
    const mask = steps.includes('lights') && settings.mask.use ? ctx.getMask?.() ?? null : null;
    if (steps.includes('lights') && settings.mask.use && !mask) {
      log('Repair bad pixels with the pixel mask is checked, but there is no mask: open one with Open mask…, make one in the PIXEL MASK section on the Process tab, put one (MASTTYPE Pixel Mask) in a Masters folder, or clear the box.', 'error');
      return;
    }
    state.cancel = false;
    setBusy(true);
    const t0 = performance.now();
    log(`${new Date().toLocaleString('en-US')}: ${steps.includes('lights') ? 'calibrating' : `making the ${steps.map((s) => ({ bias: 'master bias', dark: 'master dark', flat: 'master flat', shutter: 'shutter map', fringe: 'fringe map' })[s] ?? s).join(', ')}`} (${state.name}).`);
    for (const line of settingsLines(mask)) log(line);
    if (mask) log(`Bad pixels will be ${settings.mask.method === 'blank' ? 'blanked' : 'repaired'} with ${mask.name} (${countBad(mask.data).toLocaleString('en-US')} bad pixels) after the bias, dark and flat.`);
    const r = await runCalibration(state.plan, makeIo(), {
      mask: mask ? { mask, method: settings.mask.method } : null,
      steps, method: settings.method, sigma: settings.sigma, overscanOrder: settings.overscan.order, overscanPieces: settings.overscan.pieces, smooth: settings.smooth, flatNorm: settings.flatNorm, saturation: settings.saturation, minFlat: settings.minFlat,
      variance: settings.variance !== false, gain: settings.gain, readNoise: settings.readNoise, normBias: settings.normBias !== false, normDark: !!settings.normDark, darkOptimize: !!settings.darkOptimize,
      shutterSmooth: settings.shutterSmooth, fringeSmooth: settings.fringeSmooth,
      debayer: settings.debayer.make !== 'off' ? { ...settings.debayer } : null,
      log, progress: (d) => { el.progress.value = d; }, canceled: () => state.cancel,
    });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const parts = [];
    if (r.made.length) parts.push(`${r.made.length} master${r.made.length === 1 ? '' : 's'} made`);
    if (r.calibrated.length) parts.push(`${r.calibrated.length} image${r.calibrated.length === 1 ? '' : 's'} calibrated`);
    if (r.failed.length) parts.push(`${r.failed.length} failed`);
    log(`${state.cancel ? 'Stopped' : 'Done'}: ${parts.join(', ') || 'nothing to do'} (${secs} s).`, r.failed.length ? 'warn' : 'ok');
    ctx.setStatus(`Frame calibration: ${parts.join(', ') || 'nothing to do'}.`, r.failed.length > 0);
    setBusy(false);
    await scan({ quiet: true });
  }

  el.folder.addEventListener('click', chooseFolder);
  el.reopen.addEventListener('click', reopenFolder);
  el.rescan.addEventListener('click', () => scan());
  // A folder by its typed path (through Mira's program), for when no folder dialog can be shown or one is quicker
  const typedPath = async () => {
    const p = el.path.value.trim().replace(/^["']+|["']+$/g, '').trim();
    if (!p) { log('Type the folder’s full path first.', 'warn'); el.path.focus(); return; }
    if (!/^([A-Za-z]:[\\/]|\\\\|\/)/.test(p)) { log(`${p} is not a full path: start it with the drive (such as C:\\) or with /.`, 'error'); return; }
    try { localStorage.setItem(PATH_KEY, p); } catch { /* not kept */ }
    await usePath(p);
  };
  el.path.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); typedPath(); } });
  el.pathGo.addEventListener('click', typedPath);
  el.list.addEventListener('click', () => { el.listInput.value = ''; el.listInput.click(); });
  el.listInput.addEventListener('change', () => { const f = el.listInput.files?.[0]; if (f) openList(f); });
  el.buttons.bias.addEventListener('click', () => run(['bias']));
  el.buttons.dark.addEventListener('click', () => run(['dark']));
  el.buttons.flat.addEventListener('click', () => run(['flat']));
  el.buttons.shutter.addEventListener('click', () => run(['shutter']));
  el.buttons.fringe.addEventListener('click', () => run(['fringe']));
  el.buttons.lights.addEventListener('click', () => run(['bias', 'dark', 'flat', 'shutter', 'fringe', 'lights']));
  el.cancel.addEventListener('click', () => { state.cancel = true; el.cancel.disabled = true; setTimeout(() => { el.cancel.disabled = false; }, 500); });
  dlg.addEventListener('cancel', (e) => { if (state.running) e.preventDefault(); });

  showSettings();
  renderPlan();

  return {
    async open() {
      showSettings();
      if (!dlg.open) dlg.showModal();
      const server = await localFilesAvailable();
      el.pathRow.hidden = !server;
      if (!state.mode) {
        const p = server ? lastPath() : '';
        const h = !p && folderDialogUsable() ? await store.get('folder') : null;
        const name = p ? p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : h?.name;
        el.reopen.hidden = !name;
        if (name) { el.reopen.textContent = `Reopen ${name}`; el.reopen.title = `Use ${p || name} again`; }
      }
    },
    get settings() { return structuredClone({ ...settings }); },
    apply(s) {
      if (!s) return;
      Object.assign(settings, structuredClone(s));
      settings.use = { bias: true, dark: true, flat: true, shutter: false, fringe: false, ...(s.use ?? {}) };
      settings.roles = { ...(s.roles ?? {}) };
      settings.overscan = { mode: 'none', order: 3, pieces: 4, biassec: '', trimsec: '', ...(s.overscan ?? {}) };
      settings.mask = { use: false, method: 'interp', ...(s.mask ?? {}) };
      // Mira MX Spec: no demosaicing (spectra are not taken with color cameras)
      settings.debayer = { ...DEFAULT_DEBAYER, ...(s.debayer ?? {}), make: 'off' };
      if (s.normBias === undefined && s.normalize) settings.normBias = s.normalize !== 'none';
      delete settings.normalize;
      showSettings();
      if (state.frames.length) { renderTypes(); replan(); }
    },
    /** The PIXEL MASK section's mask changed: say what the window will do with it. */
    maskChanged: () => showMaskNote(),
    /** For tests: use a folder handle without the dialog. */
    useFolder,
  };
}
