/**
 * User settings: every preference Mira MX Spec remembers, its default and
 * its allowed values, and the checks applied to settings read from the
 * browser's storage or from a settings file. No DOM dependencies (tested);
 * app.js reads and applies the values.
 *
 * Settings are preferences, not the state of the current spectrum: the open
 * file, the view, continuum regions, line measurements and wavelength
 * solutions belong to the data and are not saved.
 */

import { SMOOTHERS } from './smooth.js';
import { LINE_STYLES, SPECTRUM_STYLE_DEFAULT } from './plot.js';
import { normalizeStyle } from './plot-style.js';
import { PUB_DEFAULTS, PUB_LEGEND_SIZES } from './pubplot.js';
import { normalizeColor, DEFAULT_CURSOR_COLOR } from './cursor.js';
import { SEARCH_BOXES, CENTROID_METHODS, CENTROID_DETECT } from './centroid.js';
import { FIT_MODELS } from './profiles.js';
import { COMBINE_METHODS } from './frames.js';
import { MASK_FIND, MASK_REPAIR } from './pixmask.js';
import { DEFAULT_SLIT_PA_KEYS, checkSlitPaKeys } from './sky.js';

export const SETTINGS_VERSION = 1;
export const SETTINGS_APP = 'Mira MX Spec';
export const STORAGE_KEY = 'miraMxSpec.settings';
/** Where settings were kept before the program was renamed from Mira FITS Spec; read once if STORAGE_KEY is empty. */
export const OLD_STORAGE_KEY = 'miraFitsSpec.settings';
/**
 * Startup settings (from Mira MX): a copy of the settings, kept apart from the
 * ones remembered as you work, that Mira MX Spec opens with every time until
 * they are forgotten (the Startup row of the gear button's Settings).
 */
export const STARTUP_KEY = 'miraMxSpec.startupSettings';
/** Earlier names of this program, whose settings files are still accepted. */
export const SETTINGS_APP_OLD = ['Mira FITS Spec'];

/** Sidebar tabs, in order: key → label. */
export const SIDEBAR_TABS = { data: 'Data', tools: 'Tools', analyze: 'Analyze', process: 'Process' };
/** The Process tab's sections, folded to their titles at first, as in Mira MX; its "Show settings for all tools" unfolds them. */
export const PROCESS_SECTIONS = ['reducePanel', 'pmPanel', 'combinePanel', 'crPanel', 'arithPanel', 'fluxPanel', 'tellPanel', 'specCombinePanel', 'batchPanel', 'scriptPanel', 'plannerPanel'];
/** The Tools tab's sections, in order: each tool's section, folded to its title until the tool is turned on. */
export const TOOL_TAB_SECTIONS = ['linePanel', 'contPanel', 'centroidPanel', 'smoothPanel', 'calPanel', 'extractPanel', 'inspectPanel'];
/** The Analyze tab's sections, folded to their titles at first. */
export const ANALYZE_SECTIONS = ['kwplotPanel', 'statsPanel', 'rvPanel'];
/** Every sidebar section (each can be folded). */
export const SIDEBAR_SECTIONS = [
  'dataPanel', 'cubePanel', 'infoPanel', 'displayPanel', 'framePanel', 'overlayPanel', 'printPanel', 'sampPanel', 'cursorReadoutPanel',
  'linePanel', 'contPanel', 'centroidPanel', 'smoothPanel', 'calPanel', 'extractPanel', 'inspectPanel',
  'kwplotPanel', 'statsPanel', 'rvPanel',
  'reducePanel', 'pmPanel', 'combinePanel', 'crPanel', 'arithPanel', 'fluxPanel', 'tellPanel', 'specCombinePanel', 'batchPanel', 'scriptPanel', 'plannerPanel',
];

const bool = () => ({ check: (v) => (typeof v === 'boolean' ? v : undefined), describe: 'true or false' });
const oneOf = (values) => ({ check: (v) => (values.includes(v) ? v : undefined), describe: `one of ${values.join(', ')}` });
const number = (min, max, { integer = false } = {}) => ({
  check: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v)) ? v : undefined),
  describe: `${integer ? 'a whole number' : 'a number'} from ${min} to ${max}`,
});
const color = () => ({ check: (v) => normalizeColor(v) ?? undefined, describe: 'a color such as #7fb4ff' });
const text = (max = 80) => ({ check: (v) => (typeof v === 'string' && v.length <= max ? v : undefined), describe: `text of at most ${max} characters` });
const object = () => ({ check: (v) => (v && typeof v === 'object' && !Array.isArray(v) ? structuredClone(v) : undefined), describe: 'a list of names and values' });
const slitKeys = () => ({ check: (v) => checkSlitPaKeys(v) ?? undefined, describe: 'a list of keywords, each with how it is read and an offset' });
/** The frame inspection tools the Inspect button turns on and off together. */
export const INSPECT_TOOLS = ['inspectRowcol', 'inspectTable', 'inspectMag', 'inspectHist'];

const sections = () => ({
  check: (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? SIDEBAR_SECTIONS.filter((s) => v.includes(s)) : undefined),
  describe: 'a list of section names',
});

/** key → [type, default] */
export const SCHEMA = {
  smoothOn: [bool(), false],
  smoothMethod: [oneOf(Object.keys(SMOOTHERS).filter((k) => k !== 'none')), 'boxcar'],
  smoothWidth: [number(2, 501, { integer: true }), 5],
  smoothOrder: [number(2, 4, { integer: true }), 2],
  smoothDegree: [oneOf([1, 2]), 2],
  smoothRobust: [bool(), false],
  smoothShowOriginal: [bool(), true],
  centroidOn: [bool(), false],
  centroidBox: [oneOf(SEARCH_BOXES), 'f2'],
  centroidMethod: [oneOf(Object.keys(CENTROID_METHODS)), 'moments'],
  centroidDetect: [oneOf(CENTROID_DETECT), 5],
  lineStyle: [oneOf(Object.keys(LINE_STYLES)), 'line'],
  plotLayout: [oneOf(['single', 'overlay', 'stacked', 'tiled']), 'overlay'],
  showErrors: [bool(), true],
  contMethod: [oneOf(['poly', 'spline', 'loess']), 'poly'],
  contOrder: [number(0, 15, { integer: true }), 3],
  contPieces: [number(1, 60, { integer: true }), 8],
  contSpan: [number(0.02, 1), 0.3],
  contDegree: [oneOf([1, 2]), 2],
  contRobust: [bool(), false],
  contLow: [number(0.5, 10), 2],
  contHigh: [number(0.5, 10), 3],
  lineModel: [oneOf(Object.keys(FIT_MODELS)), 'gaussian'],
  // Refit (LINE MEASUREMENT): the selected line or all lines, and whether choosing a model refits at once
  lineRefitScope: [oneOf(['selected', 'all']), 'selected'],
  lineRefitAuto: [bool(), true],
  statsOver: [oneOf(['view', 'all']), 'view'],
  // The spectra's Plot style (null: from Draw as and Error band, as before December 2026), White background of PNG,
  // SVG and Copy plot, and the Publication plot window's look (null: its defaults)
  plotStyle: [{ check: (v) => (v === null ? null : v && typeof v === 'object' && !Array.isArray(v) ? normalizeStyle(v, SPECTRUM_STYLE_DEFAULT) : undefined), describe: 'a plot style' }, null],
  graphWhite: [bool(), false],
  pubplot: [{ check: (v) => (v === null ? null : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(PUB_DEFAULTS).map(([k, d]) => [k, k === 'legendSize' ? (PUB_LEGEND_SIZES.includes(v[k]) ? v[k] : d) : typeof v[k] === typeof d ? v[k] : d])) : undefined), describe: 'the look of a publication plot' }, null],
  axisKind: [oneOf(['', 'wave', 'freq', 'wavenumber', 'energy', 'vrad', 'vopt', 'velo', 'z']), ''],
  axisUnit: [{ check: (v) => (typeof v === 'string' && v.length <= 8 ? v : undefined), describe: 'a unit' }, ''],
  axisRest: [number(0, 1e12), 0],
  axisAir: [oneOf(['auto', 'air', 'vacuum']), 'auto'],
  statsN: [number(0, 50), 3],
  lineIgnoreRegions: [bool(), false],
  lineMeasureAll: [bool(), false],
  smoothAll: [bool(), false],
  contAll: [bool(), false],
  lineInSidebar: [bool(), false],
  cursorInSidebar: [bool(), false],
  centroidInSidebar: [bool(), false],
  kwplotInSidebar: [bool(), false],
  kwY: [text(), ''],
  kwX: [text(), ''],
  lineCardCollapsed: [bool(), false],
  cursorColor: [color(), DEFAULT_CURSOR_COLOR],
  cursorReadout: [bool(), true],
  // Auto-fit flux (the ▾ beside Fit): the flux axis fitted to the wavelengths shown each time they change
  autoFitY: [bool(), false],
  sidebarTab: [oneOf(Object.keys(SIDEBAR_TABS)), 'data'],
  // Every section of Tools, Analyze and Process folded at first, but EXTRACTION, whose Extract button starts pressed
  sidebarFolded: [sections(), [...TOOL_TAB_SECTIONS.filter((id) => id !== 'extractPanel'), ...ANALYZE_SECTIONS, ...PROCESS_SECTIONS]],
  csvHeading: [bool(), true],
  theme: [oneOf(['dark', 'light', 'system']), 'dark'],
  // Spectrum colors: each spectrum its own color, in turn (cycle), or all in one ink, white on dark and black on light (mono)
  spectrumColors: [oneOf(['cycle', 'mono']), 'cycle'],
  cacheKeep: [bool(), true],
  cacheFirst: [bool(), true],
  // FRAME DISPLAY: how a 2-D frame is shown
  frameScale: [oneOf(['zscale', 'minmax', '99.5', '99', '98', '95', '90']), 'zscale'],
  frameStretch: [oneOf(['linear', 'sqrt', 'log', 'asinh', 'squared', 'sinh']), 'linear'],
  frameColormap: [oneOf(['gray', 'heat', 'cool', 'viridis', 'inferno', 'turbo', 'cubehelix']), 'gray'],
  frameInvert: [bool(), false],
  frameProfile: [bool(), true],
  frameBoost: [bool(), false],
  frameContrast: [number(0, 10), 1],
  frameBrightness: [number(-1, 1), 0],
  // FRAME INSPECTION: row and column plots, pixel table, magnifier, region histogram (from Mira MX)
  inspectRowcol: [bool(), false],
  inspectRowcolLog: [bool(), false],
  inspectRowcolStep: [oneOf(['normal', 'step']), 'normal'],
  inspectTable: [bool(), false],
  inspectTableSize: [number(5, 9, { integer: true }), 5], // 5 × 5 or 7 × 7 (9 × 9, offered before December 2026, is read as 7 × 7)
  inspectMag: [bool(), false],
  inspectMagZoom: [number(3, 25, { integer: true }), 5],
  inspectMagSize: [oneOf(['s', 'm', 'l']), 'm'],
  inspectHist: [bool(), false],
  inspectHistWidth: [number(15, 100, { integer: true }), 25],
  inspectHistScale: [oneOf(['linear', 'log']), 'linear'],
  inspectInSidebar: [bool(), false],
  // The tools the Inspect button (and Enable Frame Inspection) turns on: those on when it last turned them off
  inspectLast: [{ check: (v) => (Array.isArray(v) && v.every((x) => INSPECT_TOOLS.includes(x)) ? [...v] : undefined), describe: `a list of ${INSPECT_TOOLS.join(', ')}` }, ['inspectRowcol', 'inspectTable']],
  askUnsaved: [bool(), true],
  rectMethod: [oneOf(['bilinear', 'bicubic']), 'bilinear'],
  // Cosmic rays (L.A.Cosmic) in 2-D frames; gain and read noise 0 = from the header
  crOn: [bool(), false],
  crSigClip: [number(2, 20), 4.5],
  crObjLim: [number(1, 20), 2],
  crSigFrac: [number(0.05, 1), 0.3],
  crIterations: [number(1, 10, { integer: true }), 4],
  crGain: [number(0, 1000), 0],
  crReadNoise: [number(0, 1000), 0],
  crMarks: [bool(), true],
  // Compare frames (Newberry 2012, from Mira MX): several exposures of the same target compared pixel by pixel
  crMethod: [oneOf(['single', 'compare']), 'single'],
  crCmpSigma: [number(2, 20), 4],
  crTolerance: [number(0, 2), 0.2],
  crCycles: [number(1, 10, { integer: true }), 3],
  lineBary: [bool(), false],
  cubeRadius: [oneOf([0, 1, 1.5, 2, 3, 4, 5, 8, 12]), 2],
  cubeCombine: [oneOf(['sum', 'mean']), 'sum'],
  cubeImage: [oneOf(['all', 'view', 'm0', 'm1', 'm2', 'gpeak', 'gcenter', 'gfwhm', 'gerr']), 'all'],
  cubeClip: [number(0, 50), 3],
  cubeContSub: [bool(), true],
  // Pixel mask (from Mira MX's pixmask.js): bad pixels and columns found, opened or saved, and repaired in 2-D frames
  pmOn: [bool(), false],
  pmFind: [oneOf(Object.keys(MASK_FIND)), 'flat'],
  pmSigma: [number(3, 100), 6],
  pmPercent: [number(2, 90), 10],
  pmGrow: [number(0, 5, { integer: true }), 0],
  pmLines: [bool(), true],
  pmRepair: [oneOf(Object.keys(MASK_REPAIR)), 'interp'],
  pmShow: [bool(), true],
  pmZeroBad: [bool(), false],
  pmShape: [oneOf(['box', 'column', 'row']), 'box'],
  calibOn: [bool(), true],
  calibCombine: [oneOf(Object.keys(COMBINE_METHODS)), 'median'],
  calibSigma: [number(1, 10), 3],
  calibFlatNorm: [oneOf(['dispersion', 'median']), 'dispersion'],
  combineMethod: [oneOf(['mean', 'median', 'sum', 'clipped-mean', 'winsorized', 'esd']), 'clipped-mean'],
  combineSigma: [number(1, 10), 3],
  combineNorm: [oneOf(['none', 'offset', 'exposure', 'median']), 'none'],
  combineWeight: [oneOf(['none', 'noise', 'exposure']), 'noise'],
  combineCalib: [bool(), true],
  extractOn: [bool(), true],
  calTrend: [bool(), false],
  calPredict: [bool(), true],
  calReject: [number(0, 10), 3],
  calRejectPix: [number(0, 10), 0.5],
  calTrendKey: [oneOf(['time', 'airmass']), 'time'],
  calTrendOrder: [number(1, 6, { integer: true }), 1],
  calTrendBeyond: [oneOf(['nearest', 'extrapolate']), 'nearest'],
  // The keywords the slit's position angle is read from (Online data › Sky image), first found first
  slitPaKeys: [slitKeys(), DEFAULT_SLIT_PA_KEYS],
  // The Frame calibration window's choices (as Mira MX's Image calibration window), and its flats normalized along the dispersion
  calibration: [object(), { method: 'clipped-median', sigma: 3, flatMethod: 'one', smooth: 64, flatNorm: 'dispersion', scaleDarks: true, saturation: null, minFlat: 0.05, normBias: true, normDark: false, darkOptimize: false, variance: true, gain: null, readNoise: null, shutterFrom: 'auto', shutterSmooth: 32, fringeLights: '', fringeSmooth: 128, use: { bias: true, dark: true, flat: true, shutter: false, fringe: false }, overscan: { mode: 'none', order: 3, pieces: 4, biassec: '', trimsec: '' }, mask: { use: false, method: 'interp' }, debayer: { make: 'off', method: 'bilinear', pattern: 'header' }, roles: {} }],
};

export function defaultSettings() {
  return Object.fromEntries(Object.entries(SCHEMA).map(([k, [, d]]) => [k, d && typeof d === 'object' ? structuredClone(d) : d]));
}

/**
 * Check settings read from storage or a file: known keys with allowed values
 * are kept, anything else falls back to its default.
 * @returns {{settings: object, rejected: string[]}} rejected: the keys that were not used, with why
 */
export function validateSettings(raw) {
  const settings = defaultSettings();
  const rejected = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { settings, rejected: ['the settings are not a list of names and values'] };
  for (const [k, v] of Object.entries(raw)) {
    // Before November 2026 smoothing was off when the method was "none"
    if (k === 'smoothMethod' && v === 'none') { if (!('smoothOn' in raw)) settings.smoothOn = false; continue; }
    if (k === 'smoothMethod' && typeof v === 'string' && v in SMOOTHERS && !('smoothOn' in raw)) settings.smoothOn = true;
    // Before November 2026 a Gaussian fit checkbox stood where Fitting Model is
    if (k === 'lineGauss') { if (typeof v === 'boolean' && !('lineModel' in raw)) settings.lineModel = v ? 'gaussian' : 'none'; continue; }
    // Before December 2026 Settings was a sidebar tab; it is the gear button now
    if (k === 'sidebarTab' && v === 'settings') { settings.sidebarTab = 'data'; continue; }
    // Before December 2026 the Tools and Analyze tabs hid the tools that were off unless these were checked; now every
    // tool's title is listed and its section folds and unfolds, as on the Process tab
    if (k === 'showAllTools' || k === 'showAllAnalyze') continue;
    // Before December 2026 Combine frames used FRAME CALIBRATION's Scale by and Weight by
    if (k === 'calibScale') { if (['none', 'exposure', 'median'].includes(v) && !('combineNorm' in raw)) settings.combineNorm = v; continue; }
    if (k === 'calibWeight') { if (['none', 'exposure', 'noise'].includes(v) && !('combineWeight' in raw)) settings.combineWeight = v; continue; }
    const spec = SCHEMA[k];
    if (!spec) { rejected.push(`${k} (not a Mira MX Spec setting)`); continue; }
    const ok = spec[0].check(v);
    if (ok === undefined) rejected.push(`${k} (must be ${spec[0].describe})`);
    else settings[k] = ok;
  }
  return { settings, rejected };
}

/**
 * The text of a settings file. `extra`: what is kept apart from the settings but goes into the file too (the user's
 * spectral lines, as spectralLines), each left out when null.
 */
export function serializeSettings(settings, now = new Date(), extra = {}) {
  const { settings: clean } = validateSettings(settings);
  const more = Object.fromEntries(Object.entries(extra ?? {}).filter(([, v]) => v != null));
  return `${JSON.stringify({ app: SETTINGS_APP, version: SETTINGS_VERSION, saved: now.toISOString(), settings: clean, ...more }, null, 2)}\n`;
}

/** The file name a settings file is saved under. */
export function settingsFileName(now = new Date()) {
  const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return `mira-mx-spec-settings-${d}.json`;
}

/**
 * Read a settings file (or copied settings text).
 * @returns {{settings: object, rejected: string[]}}
 * @throws {Error} with a message for the user when the text is not Mira MX Spec settings
 */
export function parseSettingsFile(text) {
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('This is not a settings file: it is not JSON text.'); }
  if (!(json?.app === SETTINGS_APP || SETTINGS_APP_OLD.includes(json?.app)) || typeof json.settings !== 'object') {
    throw new Error(json?.app ? `These are settings of ${json.app}, not of ${SETTINGS_APP}.` : 'This is not a Mira MX Spec settings file.');
  }
  if (json.version > SETTINGS_VERSION) throw new Error('These settings come from a newer version of Mira MX Spec.');
  return validateSettings(json.settings);
}

/**
 * The record kept for the startup settings.
 * @param {object} settings  current settings (validated here)
 * @param {Date} [when]
 */
export function startupRecord(settings, when = new Date()) {
  return { saved: when.toISOString(), settings: validateSettings(settings).settings };
}

/**
 * The settings the program opens with: the startup settings when there are
 * any, otherwise those remembered from the last visit, otherwise the defaults.
 * @param {any} startup  the stored startup record (or null)
 * @param {any} last     the stored settings of the last visit (or null)
 * @returns {{settings: object, source: 'startup'|'last'|'defaults', saved: string|null}}
 */
export function openingSettings(startup, last) {
  if (startup && typeof startup === 'object' && startup.settings && typeof startup.settings === 'object') {
    const saved = typeof startup.saved === 'string' && !Number.isNaN(Date.parse(startup.saved)) ? startup.saved : null;
    return { settings: validateSettings(startup.settings).settings, source: 'startup', saved };
  }
  if (last) return { settings: validateSettings(last).settings, source: 'last', saved: null };
  return { settings: defaultSettings(), source: 'defaults', saved: null };
}
