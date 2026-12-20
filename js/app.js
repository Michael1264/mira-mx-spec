/**
 * Mira MX Spec — application wiring: opening files, choosing a spectrum,
 * the sidebar panels, overlays, smoothing, saving, the 2-D quick look and the
 * header dialog.
 *
 * The FITS reading is shared with Mira MX (fits-parser.js and
 * friends); spectrum.js finds and reads spectra; plot.js draws them;
 * smooth.js and export.js are the pure (tested) processing and file code.
 */

import { parseFITS, FITSHeader, imageShape, readImagePlane } from './fits-parser.js';
import { toFitsBuffer, fetchBuffer } from './io.js';
import { BINARY_TYPES, binaryShape, binaryPreview } from './arrays.js';
import {
  findSpectra, readSpectrum, read2DFrame, spatialProfile, quickAperture, waveSummary,
} from './spectrum.js';
import { traceSpectrum, extractSpectrum, flatTrace, detectorFromHeader, nSpatOf, nDispOf } from './extract.js';
import { findLines, autoIdentify, fitSolution, solutionWaves, meanDispersion, resampleLinear, evenGrid, traceArcLines, fitSolution2D, waves2D, tiltPixels, blend2D, predictUnidentified } from './wavecal.js';
import { TREND_KEYS, obsTime, obsAirmass, trendValue, trendWeights, trendScatter, formatTrendValue, blendWaves } from './wavetrend.js';
import { LINE_LISTS } from './linelists.js';
import { polyFrom } from './polyfit.js';
import { SpectrumPlot, LINE_STYLES, SPECTRUM_STYLE_DEFAULT, indexRange } from './plot.js';
import { initAperturePanel } from './aperture-panel.js';
import { glPlot } from './gl-plot.js';
import { normalizeStyle, describeStyle, pubLook } from './plot-style.js';
import { initPlotStyleDialog } from './plot-style-panel.js';
import { SvgContext, svgDocument } from './svg-context.js';
import { parseColor, onWhitePixel } from './theme-colors.js';
import { drawPubPlot, pubCsv, pubGroups, autoOffset, groupMedians, PUB_SIZES, PUB_FONTS, PUB_STYLES, PUB_LEGEND, PUB_LEGEND_SIZES, PUB_COLORS, PUB_MARKERS, PUB_MARKER_ORDER, PUB_COLOR_MODES, PUB_DEFAULTS } from './pubplot.js';
import { makeDialogsMovable } from './dialog-move.js';
import { initListMaker } from './list-maker.js';
import { initSkyPane } from './sky-pane.js';
import { initSlitKeysPanel } from './slit-keys-panel.js';
import { initSolarPane } from './solar-pane.js';
import { setCacheOptions, cacheSummary, clearCache, exportCache, importCache } from './answer-cache.js';
import { addTurn, reorientFile, reorientWords } from './frame-reorient.js';
import { slitProfile, drawSlitProfile } from './frame-tools.js';
import { STRETCHES } from './stretch.js';
import { COLORMAPS } from './colormaps.js';
import { inkColor, printSheet, fillSheet } from './print.js';
import { FrameView, fractionalIndex } from './frame-view.js';
import {
  frameXY, rowValues, columnValues, pixelTable, pixelTableText, PIXEL_TABLE_SIZES, regionHistogram, regionHistogramText,
  REGION_WIDTHS, REGION_SCALES, MAGNIFIER_FACTORS, MAGNIFIER_SIZES, drawLinePlot, drawRegionHistogram,
} from './frame-inspect.js';
import { SMOOTHERS, smooth, oddWidth } from './smooth.js';
import { spectrumToCSV, spectrumToFITS, safeFileName, saveAllNames, fitsUnit } from './export.js';
import { fitContinuum, measureLine, velocity, C_KMS, REST_LINES, measurementsToCSV } from './measure.js';
import { FIT_MODELS } from './profiles.js';
import { fitMarkedLines, markedFitCsv } from './linefit.js';
import { rangeStats } from './spec-stats.js';
import { AXIS_KINDS, makeAxisMap, headerSaysAir } from './spectral-axis.js';
import { LINES, onLinesChanged, loadLines, initLineEditor, openLineEditor, linesForSettings, linesFromSettings } from './line-editor.js';
import { initOnline } from './online.js';
import { initHeaderWindow } from './header-window.js';
import { recordHeaderChange, stepHeaderHistory, headerHistoryLabels } from './header-history.js';
import { saveWholeFile, gzipBytes, imageFile, saveImage, headerBytes } from './fits-save.js';
import { laCosmic, headerNoise, saturationLevel, groupCenters, countGroups, compareCosmic, arraySource, clippedMedian, scaleFactors } from './cosmic.js';
import { combineBands, openFitsSource, readRows, combinedCards, groupFrames, stackName, COMBINE_FRAME_METHODS, NORMALIZE, WEIGHTS, WEIGHTED } from './combine-files.js';
import { chooseFolder } from './folder-io.js';
import { varianceCards, floatHduBytes, uncertaintyKind, toVariance } from './variance.js';
import { MASK_MASTTYPE, sectionText, parseSection } from './calibration.js';
import { MASK_REPAIR, newMask, setBox, maskSummary, findDefects, parseDefectList, maskFromBoxes, defectList, maskFromImage, headerLtv, maskPlacement, maskForImage, repairImage, badIndices } from './pixmask.js';
import { COMBINE_METHODS, isRejecting, combineFrames, buildMasters, calibrateFrame, checkSizes, exposureOf } from './frames.js';
import { compileImageExpression, letterIndex, imageLetter, IMAGE_MATH_FUNCTIONS } from './image-math.js';
import { dispersionAxis, tableSource, pickSpectrumColumns } from './spectrum.js';
import { FITSTable, isTableHDU, tableFitsFile } from './fits-table.js';
import { TableView, PRINT_FIRST_ROWS } from './table-view.js';
import { isFileList, parseFileList } from './filelist.js';
import { collapseCube, brightestSpaxel, planesBetween, apertureSpaxels } from './ifu.js';
import { momentMaps, momentUnit, fitMaps, FIT_MAPS_MAX_VALUES } from './cube.js';
import { initCardMover } from './card-move.js';
import { floatBitpix } from './pixels.js';
import { computeStats, computeLimits } from './stats.js';
import { getDisplayLUT } from './colormaps.js';
import { headerBary, baryVelocity, headerTarget } from './barycentric.js';
import { initSampPanel } from './samp-spec.js';
import { initPlanner } from './planner-panel.js';
import { detectTransport, resolveName } from './remote.js';
import { netTestTargets, netTestRows, netTestText } from './net-test.js';
import { isoOfJd, readObsTime, setUserTimeKeys, userTimeKeys } from './obs-time.js';
import { initTimeKeysPanel } from './timekeys-panel.js';
import { formatCard } from './fits-writer.js';
import { parseCard } from './fits-parser.js';
import { airmass, siteFromHeader } from './sidereal.js';
import { numericKeywords, timeKeywords, keywordSeries, drawKeywordPlot, keywordSeriesCSV, rawText, X_IMAGE_NUMBER } from './keyword-plot.js';
import { fileDialogAvailable, localFilesAvailable, pickLocalFiles, readLocalFile, readLocalRange, saveLocalFile, pathName } from './local-files.js';
import { RECENT_STORE, RECENT_DEFAULT, entryFor, recentKey, addRecent, removeRecent, markRecent, parseRecent, recentText, describeRecent, pathFolder } from './recent-files.js';
import { findLineCentroid, SEARCH_BOXES, SEARCH_LABELS, CENTROID_METHODS, CENTROID_DETECT } from './centroid.js';
import { Sidebar } from './sidebar.js';
import { setUpHelp } from './help.js';
import { initMergeDialog } from './merge-panel.js';
import { SavedSpectra, dataHash, unsavedQuestion, listWords } from './unsaved.js';
import { rectifyFrame, rectifiedFITS } from './rectify.js';
import { solutionCards, readSolution, keptCards } from './wavehdr.js';
import { imageHDU, writeFITSFile } from './fits-hdu-writer.js';
import { canMerge, hduKind } from './fits-merge.js';
import { ADJUST_TAG, CURSOR_PRESETS, DEFAULT_CURSOR_COLOR, adjustBadgeSvg, cursorCss, normalizeColor } from './cursor.js';
import { SCHEMA, STORAGE_KEY, OLD_STORAGE_KEY, STARTUP_KEY, startupRecord, openingSettings, defaultSettings, validateSettings, serializeSettings, settingsFileName, parseSettingsFile, INSPECT_TOOLS } from './settings.js';
import { LICENSE_TEXT, PRIVACY_TEXT } from './legal.js';
import { initBatchPanel } from './batch-panel.js';
import { initScriptPanel } from './script-panel.js';
import { initCalibrationDialog } from './calibration-panel.js';
import { itemFromSpectrum } from './batch.js';
import { initSpecTools } from './spectools-panel.js';

const $ = (id) => /** @type {any} */ (document.getElementById(id));

const els = {
  fileInput: $('fileInput'), fileName: $('fileName'),
  zoomInBtn: $('zoomInBtn'), zoomOutBtn: $('zoomOutBtn'), fitBtn: $('fitBtn'), fitYBtn: $('fitYBtn'), fitMenuBtn: $('fitMenuBtn'), fitPanel: $('fitPanel'), fitAllItem: $('fitAllItem'), autoFitY: $('autoFitY'), backBtn: $('backBtn'), redoBtn: $('redoBtn'),
  saveMenu: $('saveMenu'), saveBtn: $('saveBtn'), saveMain: $('saveMain'), savePanel: $('savePanel'),
  saveCsv: $('saveCsv'), saveFits: $('saveFits'), savePng: $('savePng'), copyCsv: $('copyCsv'), printBtn: $('printBtn'), printSheet: $('printSheet'), printPanel: $('printPanel'), copyPng: $('copyPng'), saveSame: $('saveSame'), saveAllTo: $('saveAllTo'), saveFileAs: $('saveFileAs'), recentBtn: $('recentBtn'), recentPanel: $('recentPanel'), crPanel: $('crPanel'), crOn: $('crOn'), crMarks: $('crMarks'), crNote: $('crNote'), crSave: $('crSave'), crSaveMask: $('crSaveMask'), reducePanel: $('reducePanel'), arithPanel: $('arithPanel'), calibSave: $('calibSave'), calibSaveMasters: $('calibSaveMasters'), calibNote: $('calibNote'), calibCombine: $('calibCombine'), calibSigma: $('calibSigma'), calibFlatNorm: $('calibFlatNorm'), calibOn: $('calibOn'), combineBtn: $('combineBtn'), arithList: $('arithList'), arithAdd: $('arithAdd'), arithClear: $('arithClear'), arithExpr: $('arithExpr'), arithNote: $('arithNote'), arithRun: $('arithRun'), openBtn: $('openBtn'),
  headerBtn: $('headerBtn'), tableBtn: $('tableBtn'), smoothBtn: $('smoothBtn'), calBtn: $('calBtn'), extractBtn: $('extractBtn'), exEnable: $('exEnable'), centroidBtn: $('centroidBtn'), centroidPanel: $('centroidPanel'),
  stage: $('stage'), framePane: $('framePane'), plotPane: $('plotPane'), dropHint: $('dropHint'),
  specSelect: $('specSelect'), showAllBtn: $('showAllBtn'), closeFileBtn: $('closeFileBtn'), mergeBtn: $('mergeBtn'),
  infoPanel: $('infoPanel'), infoList: $('infoList'),
  extractPanel: $('extractPanel'), exProfile: $('exProfile'), exCenter: $('exCenter'), exTrace: $('exTrace'), exLower: $('exLower'), exUpper: $('exUpper'),
  exSky: $('exSky'), exSkyInner: $('exSkyInner'), exSkyOuter: $('exSkyOuter'), exMethod: $('exMethod'),
  exRectBox: $('exRectBox'), exRectify: $('exRectify'), exRectMethod: $('exRectMethod'), exRectSave: $('exRectSave'),
  exGain: $('exGain'), exRN: $('exRN'), exBias: $('exBias'), exFind: $('exFind'), exWhole: $('exWhole'), exShowSky: $('exShowSky'), exInfo: $('exInfo'),
  calPanel: $('calPanel'), calHint: $('calHint'), calList: $('calList'), calOrder: $('calOrder'), calFind: $('calFind'), calAuto: $('calAuto'), calClear: $('calClear'),
  calPick: $('calPick'), calPickText: $('calPickText'), calPickWave: $('calPickWave'), calWaves: $('calWaves'), calPickAdd: $('calPickAdd'),
  calSlitRow: $('calSlitRow'), calAlongSlit: $('calAlongSlit'), calSlitOrder: $('calSlitOrder'),
  calTable: $('calTable'), calTableWrap: $('calTableWrap'), calInfo: $('calInfo'), calUse: $('calUse'), calDrop: $('calDrop'), calResample: $('calResample'),
  calPredict: $('calPredict'), calReject: $('calReject'), calRejectPix: $('calRejectPix'), calTrend: $('calTrend'), calTrendBox: $('calTrendBox'), calTrendKey: $('calTrendKey'), calTrendOrder: $('calTrendOrder'), calApply: $('calApply'), calRectify: $('calRectify'), calRectSave: $('calRectSave'), calHdrSave: $('calHdrSave'), calTrendBeyond: $('calTrendBeyond'), calArcList: $('calArcList'),
  smoothPanel: $('smoothPanel'), smoothMethod: $('smoothMethod'), smoothWidth: $('smoothWidth'), smoothWidthLabel: $('smoothWidthLabel'),
  smoothOrderField: $('smoothOrderField'), smoothOrder: $('smoothOrder'), smoothLoessFields: $('smoothLoessFields'), smoothDegree: $('smoothDegree'), smoothRobust: $('smoothRobust'), contDegreeField: $('contDegreeField'), contDegree: $('contDegree'), contRobustField: $('contRobustField'), contRobust: $('contRobust'), smoothShowOriginal: $('smoothShowOriginal'),
  expandBtn: $('expandBtn'), linesBtn: $('linesBtn'), regionsBtn: $('regionsBtn'), lineEnable: $('lineEnable'), regionEnable: $('regionEnable'), lineIgnoreRegions: $('lineIgnoreRegions'),
  contPanel: $('contPanel'), contMethod: $('contMethod'), contOrder: $('contOrder'), contOrderLabel: $('contOrderLabel'), contLow: $('contLow'), contHigh: $('contHigh'),
  contFit: $('contFit'), contClear: $('contClear'), contClearRegions: $('contClearRegions'), contNormalize: $('contNormalize'), contInfo: $('contInfo'),
  linePanel: $('linePanel'), lineModel: $('lineModel'), lineRest: $('lineRest'), restLines: $('restLines'), lineTable: $('lineTable'), lineCard: $('lineCard'), lineFold: $('lineFold'), lineMeasureAll: $('lineMeasureAll'), lineMeasureAllField: $('lineMeasureAllField'), smoothAll: $('smoothAll'), smoothAllField: $('smoothAllField'), contAll: $('contAll'), contAllField: $('contAllField'), lineInSidebar: $('lineInSidebar'), lineDock: $('lineDock'), lineCardTitle: $('lineCardTitle'), smoothEnable: $('smoothEnable'), calEnable: $('calEnable'),
  lineZ: $('lineZ'), lineMarkSet: $('lineMarkSet'), lineBary: $('lineBary'), lineBaryNote: $('lineBaryNote'), netTestBtn: $('netTestBtn'), netDialog: $('netDialog'), netTable: $('netTable'), netSummary: $('netSummary'), netNote: $('netNote'), netAgain: $('netAgain'), netCopy: $('netCopy'), kwY: $('kwY'), kwX: $('kwX'), kwCopy: $('kwCopy'), kwCanvas: $('kwCanvas'), kwHover: $('kwHover'), kwSummary: $('kwSummary'),
  lineInfo: $('lineInfo'), lineCopy: $('lineCopy'), lineSave: $('lineSave'), lineClear: $('lineClear'),
  displayPanel: $('displayPanel'), lineStyle: $('lineStyle'), showErrors: $('showErrors'),
  overlayPanel: $('overlayPanel'), plotTiles: $('plotTiles'), mainTile: $('mainTile'), mainTileName: $('mainTileName'), plotLayout: $('plotLayout'), overlayInput2: $('overlayInput2'), layerList: $('layerList'), pinBtn: $('pinBtn'), clearOverlaysBtn: $('clearOverlaysBtn'),
  normalize: $('normalize'), offsetStep: $('offsetStep'),
  cursorCard: $('cursorCard'), cursorBtn: $('cursorBtn'), cursorReadoutShow: $('cursorReadoutShow'), curXLabel: $('curXLabel'), curX: $('curX'), curY: $('curY'), curPix: $('curPix'), curFit: $('curFit'), curFitLabel: $('curFitLabel'),
  status: $('status'), hint: $('hintText'), busy: $('busy'), busyText: $('busyText'), busyBar: $('busyBar'),
  headerDialog: $('headerDialog'), headerTitle: $('headerTitle'), headerSearch: $('headerSearch'), headerText: $('headerText'), copyHeaderBtn: $('copyHeaderBtn'),
};

const plot = new SpectrumPlot($('plotCanvas'));
// The frame's columns line up with the plot, whose left margin changes to fit its labels
const frameView = new FrameView($('frameCanvas'), { get left() { return plot.margin.left; }, get right() { return plot.margin.right; } });
/** The main plot and the panels keep equal left margins, so their wavelength axes line up. */
const alignGroup = { needs: new Map(), left: 0 };
plot.alignGroup = alignGroup;
plot.onMarginChange = () => frameView.draw();

/** Colors for the current spectrum and the overlays, in order. */
const CURRENT_COLOR = '#ffbe50';
const OVERLAY_COLORS = ['#7fb4ff', '#5fe08a', '#ff7a7a', '#c792ff', '#5fe0c8', '#ff8a1f', '#e6e66a', '#ff9ad5'];
/**
 * Settings › Spectrum colors, All black or white: every spectrum drawn in white, which the light theme and paper
 * (inkColor) turn to black. Each spectrum keeps its own color underneath, so Each its own color brings them back.
 */
const MONO_COLOR = '#ffffff';
const monoSpectra = () => settings.spectrumColors === 'mono';
/** A spectrum's color as drawn on the plots. */
const drawnColor = (c) => (monoSpectra() ? MONO_COLOR : c);

// ---------------------------------------------------------------------------
// Settings remembered in this browser (all optional)

// (js/settings.js lists them, with their defaults and allowed values)

const settings = defaultSettings();
/** The stored startup settings ({saved, settings}), or null. */
function readStartup() {
  try { return JSON.parse(localStorage.getItem(STARTUP_KEY) ?? 'null'); } catch { return null; }
}
try { Object.assign(settings, openingSettings(readStartup(), JSON.parse(localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(OLD_STORAGE_KEY) ?? 'null')).settings); } catch { /* none saved, or storage blocked */ }
function saveSettings() {
  if (sidebar) Object.assign(settings, sidebar.settings);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch { /* storage blocked: settings last this visit only */ }
}
/** Set once the page is wired up (saveSettings may run before). */
let sidebar = null;
/** The Frame calibration window, set up with the sidebar. */
let calibration = null;

/** Application state. */
const state = {
  fileName: '',
  /** @type {{hdus: any[], buffer: ArrayBuffer}|null} */
  fits: null,
  /** @type {import('./spectrum.js').SpectrumSource[]} */
  sources: [],
  /** @type {import('./spectrum.js').SpectrumSource|null} */
  source: null,
  /** The current spectrum before wavelength calibration. @type {import('./spectrum.js').Spectrum|null} */
  uncal: null,
  /** The wavelength solution in use. @type {(import('./wavecal.js').Solution & {from: string})|null} */
  /** The arcs whose wavelength solutions are in use (one, or several to interpolate between) */
  arcs: [],
  /** The current spectrum as read (calibrated, before smoothing). @type {import('./spectrum.js').Spectrum|null} */
  raw: null,
  /** The current spectrum after smoothing (before dividing by a continuum). @type {import('./spectrum.js').Spectrum|null} */
  smoothed: null,
  /** The current spectrum as shown (smoothed and/or normalized when those are on). @type {import('./spectrum.js').Spectrum|null} */
  spectrum: null,
  /** @type {import('./spectrum.js').Frame2D|null} */
  frame: null,
  aperture: null,
  /**
   * Spectra shown with the current one; origin is the file it came from, so it can be made current again.
   * @type {{spectrum: import('./spectrum.js').Spectrum, color: string, visible: boolean, origin?: Origin|null}[]}
   */
  overlays: [],
  /** Where the current spectrum sits in the Spectra list, among the overlays (0 = first). */
  currentAt: 0,
};

/** FLUX CALIBRATION, TELLURIC CORRECTION, COMBINE SPECTRA and RADIAL VELOCITY (spectools-panel.js), set up at the end. */
let specTools = null;

// ---------------------------------------------------------------------------
// Status line and number formatting

/** The cards over the plot that can be moved (made with the cards, below). */
let cardMover = null;

/** The status bar's recent messages, newest first ({msg, time, isError}), for the Messages panel (click the status line; from Mira MX). */
const statusLog = [];

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.title = `${text}\n(click to see the whole message and the ones before it)`;
  els.status.classList.toggle('error', isError);
  if (text && statusLog[0]?.msg !== text) {
    statusLog.unshift({ msg: String(text), time: new Date(), isError });
    if (statusLog.length > 20) statusLog.length = 20;
  } else if (statusLog[0]) statusLog[0].isError = isError;
  if (!$('statusFull')?.hidden) renderStatusLog();
}

/** Fill the Messages panel from statusLog: the newest message first, each with its time. */
function renderStatusLog() {
  const two = (n) => String(n).padStart(2, '0');
  $('statusLog').replaceChildren(...statusLog.map((e) => {
    const li = document.createElement('li');
    if (e.isError) li.className = 'error';
    const t = document.createElement('time');
    t.textContent = `${two(e.time.getHours())}:${two(e.time.getMinutes())}:${two(e.time.getSeconds())}`;
    const m = document.createElement('span');
    m.textContent = e.msg;
    li.append(t, m);
    return li;
  }));
}

/** Show or hide the Messages panel (a click on the status line; Esc, ✕ or a click elsewhere closes it). */
function toggleStatusFull(show = $('statusFull').hidden) {
  $('statusFull').hidden = !show;
  if (show) renderStatusLog();
}
{
  els.status.addEventListener('click', () => toggleStatusFull());
  $('statusFullClose').addEventListener('click', () => toggleStatusFull(false));
  $('statusCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(statusLog[0]?.msg ?? ''); $('statusCopy').textContent = 'Copied'; setTimeout(() => { $('statusCopy').textContent = 'Copy'; }, 1200); }
    catch { const r = document.createRange(); r.selectNodeContents($('statusLog').firstElementChild ?? $('statusLog')); getSelection().removeAllRanges(); getSelection().addRange(r); }
  });
  document.addEventListener('pointerdown', (e) => { if (!$('statusFull').hidden && !$('statusFull').contains(e.target) && e.target !== els.status) toggleStatusFull(false); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('statusFull').hidden) { toggleStatusFull(false); e.stopPropagation(); } }, true);
}

/** A 64-bit value (pixels.js) with up to 15 significant digits, so 100000001 isn't shown as 1.0000e+8 (as Mira MX). */
function fmtWide(v) {
  if (!Number.isFinite(v)) return fmt(v);
  if (v === 0) return '0';
  const a = Math.abs(v);
  return a >= 1e15 || a < 1e-4 ? v.toExponential(14).replace(/\.?0+e/, 'e') : String(Number(v.toPrecision(15)));
}

function fmt(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(4);
  return String(+v.toPrecision(7));
}

// ---------------------------------------------------------------------------
// Opening files

/** The last layout chosen for a binary array, offered again for the next binary file of the same size. */
let lastBinary = null;

/**
 * Ask how a raw binary file's values are stored (arrays.js reads it): the
 * element type, byte order, bytes to skip, and the shape. Starts from the
 * guess (or the last layout, for a file of the same size), and shows the first
 * values as read. Resolves to the layout, or null when canceled.
 * @param {Uint8Array} bytes
 * @param {string} name
 * @param {import('./arrays.js').BinaryLayout} guess
 */
function askBinaryLayout(bytes, name, guess) {
  const dlg = $('binaryDialog');
  const q = { type: $('binType'), order: $('binOrder'), offset: $('binOffset'), width: $('binWidth'), height: $('binHeight'), preview: $('binPreview'), go: $('binGo'), cancel: $('binCancel') };
  if (!q.type.options.length) for (const [v, label] of BINARY_TYPES) q.type.add(new Option(`${label} (${v})`, v));
  const start = lastBinary && lastBinary.size === bytes.length ? lastBinary.layout : guess;
  q.type.value = start.type; q.order.value = start.little ? 'little' : 'big';
  q.offset.value = String(start.offset ?? 0); q.width.value = String(start.width ?? 0); q.height.value = String(start.height ?? 0);
  $('binSub').textContent = `${name} · ${bytes.length.toLocaleString()} bytes`;
  const layout = () => ({ type: q.type.value, little: q.order.value === 'little', offset: Math.max(0, Math.floor(+q.offset.value || 0)), width: Math.max(0, Math.floor(+q.width.value || 0)), height: Math.max(0, Math.floor(+q.height.value || 0)) });
  const show = () => {
    const l = layout();
    let text, bad = false;
    try {
      const sh = binaryShape(bytes.length, l);
      bad = sh.used < 2;
      const first = binaryPreview(bytes, l, 6).map((v) => fmt(v)).join(', ');
      text = bad ? 'Fewer than 2 values with this layout.'
        : `${sh.height > 1 ? `A 2-D frame, ${sh.width} × ${sh.height}` : `A 1-D spectrum, ${sh.width.toLocaleString()} points`}${sh.left ? ` (${sh.left} values left over)` : ''}. First values: ${first}…`;
    } catch (err) { text = err.message; bad = true; }
    q.preview.textContent = text;
    q.preview.classList.toggle('error', bad);
    q.go.disabled = bad;
  };
  show();
  return new Promise((resolve) => {
    const ctl = new AbortController();
    const done = (v) => { ctl.abort(); if (dlg.open) dlg.close(); resolve(v); };
    for (const el of [q.type, q.order, q.offset, q.width, q.height]) el.addEventListener('input', show, { signal: ctl.signal });
    q.go.addEventListener('click', () => { const l = layout(); lastBinary = { size: bytes.length, layout: l }; done(l); }, { signal: ctl.signal });
    q.cancel.addEventListener('click', () => done(null), { signal: ctl.signal });
    dlg.addEventListener('close', () => done(null), { signal: ctl.signal });
    dlg.showModal();
  });
}

/**
 * A file's bytes as parsed FITS: decompressed when gzip- or bzip2-compressed,
 * and turned into FITS when a TIFF, PNG, XISF or camera raw image (io.js, from
 * Mira MX), as a long-slit frame from a DSLR or CMOS camera may be. `converted`
 * says what such a file was ({kind, summary, notes}); it can't be written back.
 */
async function readFITS(buffer, name = '', kind = null) {
  const r = await toFitsBuffer(buffer, name, { binaryLayout: askBinaryLayout, kind });
  const fits = parseFITS(r.buffer);
  fits.converted = r.converted ?? (r.tiff ? { kind: 'tiff', summary: r.tiff.summary, notes: r.tiff.notes } : null);
  return fits;
}

async function openBuffer(buffer, name, handle = null, localPath = null, kind = null) {
  // The open file's spectra go: ask first if any of them has changes that aren't saved
  if (state.spectrum && !(await okToDrop([CURRENT, ...state.overlays.filter((o) => o.fromFile)], 'Open'))) { setStatus(`${name} not opened`); return; }
  setStatus(`Opening ${name}…`);
  try {
    const fits = await readFITS(buffer, name, kind);
    // A camera raw, TIFF, PNG or XISF image, or a .bz2 file, is never written over: Save makes a new FITS file
    const fixed = fits.converted || /\.bz2$/i.test(name);
    fits.fileHandle = fixed ? null : handle; // for Save, which writes the file back
    fits.localPath = fixed ? null : localPath; // opened by its path (the computer's own Open dialog): Save writes it back through the server
    const sources = findSpectra(fits);
    // The spectra shown with Show all came with the old file, and go with it
    if (state.overlays.some((o) => o.fromFile)) setSpectraList(spectraList().filter((e) => !e.fromFile));
    adoptFile({ fits, fileName: name, fileBytes: /\.gz$/i.test(name) || fits.converted ? null : buffer.byteLength, sources });
    if (!sources.length) {
      showNothing();
      setStatus(`${name}: no spectra found (${fits.hdus.length} HDU${fits.hdus.length === 1 ? '' : 's'}). Use Header${fits.hdus.some(isTableHDU) ? ' or Table' : ''} to see what it holds.`, true);
      return;
    }
    selectSource(sources[0]);
    markOpened(CURRENT);
    // An array file (NumPy, text, binary): what it was read as
    const arr = ['npy', 'npz', 'text', 'binary'].includes(fits.converted?.kind) ? ` (${fits.converted.summary}${fits.converted.notes?.length ? `; ${fits.converted.notes.join('; ')}` : ''})` : '';
    setStatus(`${name}: ${sources.length} spectr${sources.length === 1 ? 'um' : 'a'} found${arr}`);
    // Every spectrum in the file goes in the Spectra list (unless there are very many), drawn as Display as says
    const more = unshownInFile().length;
    if (more) {
      if (more < 24) {
        showAllInFile();
        if (isPanels()) plot.fitY();
        setStatus(`${name}: ${sources.length} spectra found, ${settings.plotLayout === 'single' ? 'all in the list (Page Down shows the next)' : `all shown${isPanels() ? ', each in a panel of its own' : ''}`}`);
      } else setStatus(`${name}: ${sources.length} spectra found; click Show all spectra in the file to show them all`);
    }
  } catch (err) {
    if (err.canceled) { setStatus(`${name} not opened`); return; }
    console.error(err);
    setStatus(`Could not open ${name}: ${err.message}`, true);
  }
}

/**
 * The file a spectrum came from.
 * @typedef {{fits: any, fileName: string, fileBytes: number|null, sources: import('./spectrum.js').SpectrumSource[], source?: import('./spectrum.js').SpectrumSource}} Origin
 */

/** Make a file the open one: its name, header, and the list of spectra in it. @param {Origin} o */
function adoptFile({ fits, fileName, fileBytes = null, sources }) {
  state.fits = fits;
  state.fileName = fileName;
  // Its size, for the keyword check (a FITS file is a whole number of 2880-byte blocks); unknown when gzipped
  state.fileBytes = fileBytes;
  state.sources = sources;
  els.fileName.textContent = fileName;
  els.fileName.title = fileName;
  document.title = `${fileName} — Mira MX Spec`;
  els.headerBtn.disabled = false;
  els.tableBtn.disabled = !fits.hdus.some(isTableHDU);
  els.dropHint.hidden = true;
  els.specSelect.innerHTML = '';
  for (const s of sources) els.specSelect.add(new Option(s.label, s.id));
  els.specSelect.disabled = sources.length < 2;
  // Several spectra: an open list, six rows high, that scrolls for more
  els.specSelect.size = sources.length > 1 ? Math.min(6, sources.length) : 0;
  els.specSelect.classList.toggle('spec-list', sources.length > 1);
  els.showAllBtn.hidden = sources.filter((x) => x.kind !== '2d').length < 2;
  syncCloseFile();
}

/** Where the current spectrum came from. @returns {Origin|null} */
const currentOrigin = () => (state.fits && state.source ? { fits: state.fits, fileName: state.fileName, fileBytes: state.fileBytes ?? null, sources: state.sources, source: state.source } : null);

/**
 * Open a file. handle, when the browser gives one (the system's Open dialog or a
 * file dragged in, in Chrome and Edge), lets Save write the file back.
 */
async function openFile(file, handle = null) {
  if (!file) return;
  if (isFileList(file.name)) { await openFileListText(await file.text(), file.name); return; }
  await openBuffer(await file.arrayBuffer(), file.name, handle);
}

/** Open several files (the file box, the browser's Open dialog, or a drop): the first opens, the others go in the Spectra list. */
async function openChosenFiles(files, firstHandle = null) {
  if (!files.length) return;
  await openFile(files[0], firstHandle);
  if (files.length > 1 && !isFileList(files[0].name)) await addOverlayFiles(files.slice(1).filter((f) => !isFileList(f.name)));
}

/**
 * A Mira File List (.axf, from Mira MX): files named by their full paths, one a
 * line. A web page can't open files by path, so the program's server reads them
 * (/local-file); the first opens and the others go in the Spectra list.
 */
async function openFileListText(text, name) {
  const { entries } = parseFileList(text);
  if (!entries.length) { setStatus(`${name} names no files`, true); return; }
  if (!nativeOpen && !(await localFilesAvailable())) {
    setStatus(`${name} is a file list: its files are opened by their paths, which needs Mira MX Spec's own server (Start Mira MX Spec)`, true);
    return;
  }
  await openPaths(entries.map((e) => e.path), { listName: name });
}

/** Choose a file to open: the system's Open dialog where the browser gives the file back to save (Chrome, Edge), else the file box. */
async function chooseFile() {
  setRecentMenu(false);
  if (nativeOpen) {
    // The computer's own Open dialog, through the program's server: it gives the files' paths,
    // for the recent list and to save in place
    let r;
    try {
      r = await pickLocalFiles({ title: 'Open', start: recent.folder });
    } catch (err) {
      if (err.status === 501) { nativeOpen = false; return chooseFile(); }
      setStatus(err.message, true);
      return;
    }
    if (!r) return;
    if (!r.paths.length) { setStatus('Only FITS files, TIFF, PNG, XISF and camera raw images, NumPy, text and binary arrays, and Mira File Lists can be opened', true); return; }
    await openPaths(r.paths);
    return;
  }
  if (typeof window.showOpenFilePicker !== 'function') { els.fileInput.click(); return; }
  let handles;
  try {
    handles = await window.showOpenFilePicker({
      multiple: true,
      types: [
        { description: 'FITS files', accept: { 'application/fits': ['.fits', '.fit', '.fts', '.fz', '.gz', '.bz2'] } },
        { description: 'TIFF, PNG, XISF and camera raw images', accept: { 'image/*': ['.tif', '.tiff', '.png', '.xisf', '.dng', '.cr2', '.cr3', '.nef', '.nrw', '.arw', '.raf', '.orf', '.rw2', '.pef'] } },
        { description: 'NumPy, text and binary arrays', accept: { 'application/octet-stream': ['.npy', '.npz', '.bin', '.dat'], 'text/plain': ['.txt', '.csv', '.tsv', '.tab', '.asc', '.ascii', '.ecsv', '.xy'] } },
        { description: 'Mira File Lists', accept: { 'text/plain': ['.axf'] } },
      ],
    });
  } catch (err) {
    if (err?.name !== 'AbortError') els.fileInput.click(); // not allowed here (a framed page): the file box
    return;
  }
  await openChosenFiles(await Promise.all(handles.map((h) => h.getFile())), handles[0]);
}
els.openBtn.addEventListener('click', (e) => {
  if ((!nativeOpen && typeof window.showOpenFilePicker !== 'function') || e.target === els.fileInput) return;
  e.preventDefault();
  chooseFile();
});

// ---------------------------------------------------------------------------
// Open… through the computer's own file dialog, and the recent files (from Mira MX)

/** Whether Open… shows the computer's own dialog (the program's server can show it). */
let nativeOpen = false;
let recent = { entries: [], folder: '' };
try { recent = parseRecent(localStorage.getItem(RECENT_STORE)); } catch { /* storage blocked */ }
const storeRecent = () => { try { localStorage.setItem(RECENT_STORE, recentText(recent)); } catch { /* storage blocked */ } };
fileDialogAvailable().then((ok) => { nativeOpen = ok; });

/**
 * Open files by their full paths: the first is opened, the others are added
 * as overlays. Adds them to the recent list (one entry for the set).
 */
async function openPaths(paths, { listName = '' } = {}) {
  // A file list chosen with Open…: its files, with the list in the recent files
  if (paths.length === 1 && isFileList(paths[0])) {
    let text;
    try { text = new TextDecoder().decode(await readLocalFile(paths[0])); } catch (err) { setStatus(`Could not open ${pathName(paths[0])}: ${err.message}`, true); return; }
    recent.entries = addRecent(recent.entries, entryFor(paths), RECENT_DEFAULT);
    storeRecent();
    const { entries } = parseFileList(text);
    if (!entries.length) { setStatus(`${pathName(paths[0])} names no files`, true); return; }
    return openPaths(entries.map((e) => e.path), { listName: pathName(paths[0]) });
  }
  paths = paths.filter((p) => !isFileList(p));
  if (!paths.length) return;
  const entry = entryFor(paths);
  const key = recentKey(entry);
  recent.folder = pathFolder(paths[0]) || recent.folder;
  let buffer;
  try {
    buffer = await readLocalFile(paths[0]);
  } catch (err) {
    setStatus(err.message === 'not found' ? `${paths[0]} was not found: it may have been moved, renamed or deleted` : `Could not open ${pathName(paths[0])}: ${err.message}`, true);
    recent.entries = markRecent(recent.entries, key, true);
    storeRecent();
    return;
  }
  recent.entries = addRecent(recent.entries, entry, RECENT_DEFAULT);
  storeRecent();
  await openBuffer(buffer, pathName(paths[0]), null, paths[0]);
  if (paths.length > 1 && state.fileName === pathName(paths[0])) {
    await addOverlayFiles(paths.slice(1).map((p) => ({ name: pathName(p), path: p, arrayBuffer: () => readLocalFile(p) })));
  }
  if (listName) setStatus(`${listName}: opened ${pathName(paths[0])}${paths.length > 1 ? `, and ${paths.length - 1} more in the Spectra list` : ''}`);
}

function setRecentMenu(open) {
  if (open) renderRecent();
  els.recentPanel.hidden = !open;
  els.recentBtn.setAttribute('aria-expanded', String(open));
}

function renderRecent() {
  const p = els.recentPanel;
  p.replaceChildren();
  // Opening arrays from other programs (as in Mira MX's Open menu)
  for (const [kind, label, tip] of [
    ['text', 'Open text array…', 'Open columns of numbers in a text file (CSV, TSV, np.savetxt, astropy ECSV), whatever the file is named'],
    ['binary', 'Open binary array…', 'Open a raw binary array (arr.tofile()), saying how its values are stored, whatever the file is named'],
  ]) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'drop-item'; b.setAttribute('role', 'menuitem'); b.textContent = label; b.title = tip;
    b.addEventListener('click', () => openArrayAs(kind)); // (Open asks about unsaved changes once the file is chosen)
    p.append(b);
  }
  if (!nativeOpen) return; // the recent files: only with the computer's own Open dialog
  const sep = document.createElement('div'); sep.className = 'drop-sep'; sep.setAttribute('role', 'separator');
  p.append(sep);
  const head = document.createElement('div');
  head.className = 'recent-head';
  head.textContent = 'Recent files';
  p.append(head);
  if (!recent.entries.length) {
    const none = document.createElement('div');
    none.className = 'recent-none';
    none.textContent = 'Files you open with Open… are listed here.';
    p.append(none);
    return;
  }
  for (const e of recent.entries) {
    const d = describeRecent(e);
    const row = document.createElement('div');
    row.className = `recent-row${e.missing ? ' missing' : ''}`;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'drop-item'; b.setAttribute('role', 'menuitem'); b.title = d.tip;
    const n = document.createElement('span'); n.className = 'recent-name'; n.textContent = d.title;
    const f = document.createElement('span'); f.className = 'recent-folder'; f.textContent = d.folder;
    b.append(n, f);
    b.addEventListener('click', async () => {
      setRecentMenu(false);
      if (state.spectrum && !(await okToDrop([CURRENT, ...state.overlays.filter((o) => o.fromFile)], 'Open'))) return;
      openPaths(e.paths);
    });
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'recent-x'; x.textContent = '✕'; x.title = 'Take this off the list'; x.setAttribute('aria-label', `Take ${d.title} off the list`);
    x.addEventListener('click', () => { recent.entries = removeRecent(recent.entries, recentKey(e)); storeRecent(); renderRecent(); });
    row.append(b, x);
    p.append(row);
  }
  const clear = document.createElement('button');
  clear.type = 'button'; clear.className = 'drop-item recent-clear'; clear.textContent = 'Clear the list';
  clear.addEventListener('click', () => { recent.entries = []; storeRecent(); renderRecent(); });
  p.append(clear);
}
els.recentBtn.addEventListener('click', () => setRecentMenu(els.recentPanel.hidden));

/**
 * Open text array… and Open binary array… (the Open ▾ menu, as in Mira MX): a file
 * read as that kind of array whatever its name (a .raw or .img from an
 * instrument, a file with no extension). A binary file asks for its layout.
 */
function openArrayAs(kind) {
  setRecentMenu(false);
  const input = Object.assign(document.createElement('input'), { type: 'file' });
  if (kind === 'text') input.accept = '.txt,.dat,.csv,.tsv,.tab,.asc,.ascii,.ecsv,.xy,.lis,.spec,text/plain,text/csv';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (file) await openBuffer(await file.arrayBuffer(), file.name, null, null, kind);
  });
  input.click();
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#openMenu')) setRecentMenu(false); });

/** Add every 1-D spectrum in each file (or a quick look of a 2-D frame) as an overlay. */
async function addOverlayFiles(files) {
  let added = 0;
  for (const file of files) {
    try {
      const buffer = await file.arrayBuffer();
      const fits = await readFITS(buffer, file.name);
      fits.localPath = fits.converted || /\.bz2$/i.test(file.name) ? null : file.path ?? null;
      const sources = findSpectra(fits);
      for (const src of sources) {
        let s;
        if (src.kind === '2d') {
          // Extract with the current settings, centred on the brightest spectrum
          const f0 = read2DFrame(fits, src);
          f0.variance = frameVarianceOf(fits, f0.width, f0.height);
          const f = cleanFrame(repairFrame(calibrateOther(f0)));
          const o = { ...ex, ...detectorFromHeader(f.header), whole: false, center: quickAperture(spatialProfile(f)).peak };
          s = extractFrame(f, src, o, file.name).spectrum;
        } else s = readSpectrum(fits, src, file.name);
        s = calibrate(s);
        if (!s.name || s.name === file.name) s.name = file.name;
        addOverlay(s, { fits, fileName: file.name, fileBytes: /\.gz$/i.test(file.name) ? null : buffer.byteLength, sources, source: src });
        markOpened(state.overlays.find((e) => e.spectrum === s) ?? (state.raw === s ? CURRENT : null));
        added++;
        if (added >= 24) break;
      }
    } catch (err) {
      console.error(err);
      setStatus(`Could not open ${file.name}: ${err.message}`, true);
      return;
    }
  }
  setStatus(added ? `Added ${added} overlay${added === 1 ? '' : 's'}` : 'No spectra found in those files', !added);
}

const nextOverlayColor = () => {
  const used = new Set(state.overlays.map((o) => o.color));
  return OVERLAY_COLORS.find((c) => !used.has(c)) ?? OVERLAY_COLORS[state.overlays.length % OVERLAY_COLORS.length];
};

/** @param {import('./spectrum.js').Spectrum} spectrum  @param {Origin|null} [origin] */
function addOverlay(spectrum, origin = null) {
  state.overlays.push({ spectrum, color: nextOverlayColor(), visible: true, origin });
  if (state.spectrum) refresh(true); else { // nothing open yet: the first overlay becomes the current spectrum
    const o = state.overlays.shift();
    state.currentAt = 0;
    if (o.origin) { adoptFile(o.origin); selectSource(o.origin.source); markOpened(CURRENT); return; }
    state.raw = o.spectrum;
    applySmoothing();
    showPanels();
    refresh(false);
  }
}

/** A marker for the current spectrum's place in the list. */
const CURRENT = Object.freeze({ current: true });

/** The Spectra list in its order: the overlays, with CURRENT where the current spectrum sits. */
function spectraList() {
  const at = Math.max(0, Math.min(state.currentAt, state.overlays.length));
  return [...state.overlays.slice(0, at), CURRENT, ...state.overlays.slice(at)];
}

/** Set the overlays and the current spectrum's place from a list made by spectraList. */
function setSpectraList(list) {
  state.currentAt = Math.max(0, list.indexOf(CURRENT));
  state.overlays = list.filter((o) => o !== CURRENT);
}

/**
 * Make an overlay the current spectrum. Every spectrum keeps its place in the
 * list and its panel: the current one becomes an overlay where it was.
 */
function makeCurrent(o) {
  if (!state.spectrum || !state.overlays.includes(o)) return;
  const leaving = { spectrum: state.raw ?? state.spectrum, color: o.color, visible: true, origin: currentOrigin(), fromFile: !!o.fromFile };
  setSpectraList(spectraList().map((e) => (e === CURRENT ? leaving : e === o ? CURRENT : e)));
  if (o.origin?.source) { adoptFile(o.origin); selectSource(o.origin.source, true); }
  else setCurrent(o.spectrum, true);
  // Same wavelengths, but the flux axis fitted to the new current spectrum
  if (state.spectrum) { plot.followX(plot.view.x0, plot.view.x1); syncFollowers(); }
  setStatus(`${o.spectrum.name} is now the current spectrum`);
}

/** The 1-D spectra in the open file that are not shown yet (not current, not an overlay). */
function unshownInFile() {
  if (!state.fits) return [];
  const shown = new Set(state.overlays.filter((o) => o.origin?.fits === state.fits).map((o) => o.origin.source?.id));
  if (state.source) shown.add(state.source.id);
  return state.sources.filter((x) => x.kind !== '2d' && !shown.has(x.id));
}

/** Add every other spectrum in the open file as an overlay, in file order around the current one. */
function showAllInFile() {
  const add = unshownInFile();
  if (!add.length) { setStatus('Every spectrum in this file is already shown'); return 0; }
  const origin = { fits: state.fits, fileName: state.fileName, fileBytes: state.fileBytes ?? null, sources: state.sources };
  const order = state.sources.map((x) => x.id);
  const list = spectraList();
  for (const src of add) {
    try {
      const s = calibrate(readSpectrum(state.fits, src, state.fileName));
      const entry = { spectrum: s, color: '', visible: true, origin: { ...origin, source: src }, fromFile: true };
      // Keep the file's order: before the first shown spectrum of this file that comes after it
      const at = list.findIndex((e) => {
        const id = e === CURRENT ? state.source?.id : e.origin?.fits === state.fits ? e.origin.source?.id : null;
        return id != null && order.indexOf(id) > order.indexOf(src.id);
      });
      list.splice(at < 0 ? list.length : at, 0, entry);
      setSpectraList(list);
      entry.color = nextOverlayColor();
    } catch (err) { console.error(err); }
  }
  refresh(true);
  setStatus(`Added ${add.length} spectr${add.length === 1 ? 'um' : 'a'} from ${state.fileName}`);
  return add.length;
}
els.showAllBtn.addEventListener('click', () => { if (showAllInFile() && isPanels()) plot.fitY(); });

/** Move the entry at `from` in the Spectra list to `to`, and redraw the panels in the new order. */
function moveInList(from, to) {
  const list = spectraList();
  if (from === to || from < 0 || from >= list.length) return;
  const [e] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(to, list.length)), 0, e);
  setSpectraList(list);
  refresh(true);
}

function showNothing() {
  state.source = state.uncal = state.raw = state.spectrum = state.frame = state.frameRaw = state.viewFrame = null;
  plot.setLayers([]);
  for (const f of followers) f.tile.remove();
  activeFollowers = [];
  els.plotTiles.className = 'plot-tiles';
  els.plotTiles.style.gridTemplateColumns = els.plotTiles.style.gridTemplateRows = '';
  frameView.setFrame(null);
  els.stage.classList.remove('with-frame');
  els.framePane.hidden = true;
  for (const p of [$('cubePanel'), $('framePanel'), els.infoPanel, els.extractPanel, $('calibFrameBox'), $('pmPanel'), els.crPanel, els.arithPanel, els.calPanel, els.smoothPanel, els.centroidPanel, els.contPanel, els.linePanel, els.displayPanel, els.overlayPanel, els.printPanel, $('kwplotPanel'), $('statsPanel'), $('inspectPanel'), $('fluxPanel'), $('tellPanel'), $('specCombinePanel'), $('rvPanel')]) p.hidden = true;
  $('cubeFrom').value = $('cubeTo').value = '';
  els.extractBtn.disabled = $('inspectBtn').disabled = true;
  lastOverlay = null;
  setToolsEnabled(false);
  cen.x = NaN; cen.held = false;
  els.lineCard.hidden = true;
  updateCentroid();
  updateCursorCard();
}

// ---------------------------------------------------------------------------
// Closing a file or a spectrum

const syncCloseFile = () => { els.closeFileBtn.disabled = !state.fits && !state.spectrum; updateMergeButton(); };

/** Forget the open file: no name, no header, an empty Spectrum list. */
function forgetFile() {
  state.fits = null; state.fileName = ''; state.fileBytes = null; state.sources = [];
  els.fileName.textContent = ''; els.fileName.title = '';
  document.title = 'Mira MX Spec';
  els.headerBtn.disabled = true;
  els.tableBtn.disabled = true;
  if ($('tableDialog').open) $('tableDialog').close();
  els.specSelect.innerHTML = '';
  els.specSelect.disabled = true;
  els.specSelect.size = 0;
  els.specSelect.classList.remove('spec-list');
  els.showAllBtn.hidden = true;
  syncCloseFile();
}

/**
 * Take the current spectrum off the plot, with the overlays `drop` picks, and
 * make its neighbour in the Spectra list the current one. With nothing left,
 * show the start screen. @returns the new current entry, or null
 */
function dropCurrent(drop = () => false, fileGone = false) {
  const list = spectraList();
  const at = list.indexOf(CURRENT);
  const rest = list.filter((e) => e !== CURRENT && !drop(e));
  // The neighbour from the same file if there is one, else any neighbour
  const fits = state.fits;
  const near = (ok) => list.slice(at + 1).find((e) => rest.includes(e) && ok(e)) ?? list.slice(0, at).reverse().find((e) => rest.includes(e) && ok(e));
  const next = (fits && near((e) => e.origin?.fits === fits)) || near(() => true);
  if (fileGone) forgetFile();
  if (!next) {
    state.overlays = []; state.currentAt = 0;
    forgetFile();
    showNothing();
    els.dropHint.hidden = false;
    return null;
  }
  setSpectraList(rest.map((e) => (e === next ? CURRENT : e)));
  if (next.origin?.source) { adoptFile(next.origin); selectSource(next.origin.source, true); }
  else setCurrent(next.spectrum, true);
  if (state.spectrum) { plot.followX(plot.view.x0, plot.view.x1); syncFollowers(); }
  return next;
}

/** Close the open file: the current spectrum and every overlay from the file go. */
function closeFile() {
  if (!state.fits && !state.spectrum) return;
  const fits = state.fits, name = state.fileName || state.spectrum?.name || 'the file';
  const next = dropCurrent((e) => !!fits && e.origin?.fits === fits, true);
  setStatus(next ? `Closed ${name}; ${next.spectrum.name} is now the current spectrum` : `Closed ${name}`);
}

/**
 * Close the current spectrum: its HDU leaves the Spectrum list, and the next
 * spectrum on the plot, or else the next one in the file, becomes current.
 */
function closeCurrent() {
  if (!state.spectrum) return;
  const name = state.spectrum.name, fits = state.fits, src = state.source;
  let i = -1;
  if (fits && src) { i = state.sources.indexOf(src); if (i >= 0) state.sources.splice(i, 1); }
  const back = i >= 0 ? ' (open the file again to get it back)' : '';
  if (state.overlays.length) {
    const next = dropCurrent();
    // The file stays open: list what is left of it
    if (fits && state.fits === fits) adoptFile({ fits, fileName: state.fileName, fileBytes: state.fileBytes, sources: state.sources });
    if (state.source) els.specSelect.value = state.source.id;
    setStatus(`Closed ${name}${back}; ${next.spectrum.name} is now the current spectrum`);
  } else if (fits && state.sources.length) {
    adoptFile({ fits, fileName: state.fileName, fileBytes: state.fileBytes, sources: state.sources });
    selectSource(state.sources[Math.min(Math.max(i, 0), state.sources.length - 1)]);
    markOpened(CURRENT);
    setStatus(`Closed ${name}${back}; ${state.spectrum?.name ?? 'the next spectrum'} is now the current spectrum`);
  } else {
    dropCurrent(() => false, true);
    setStatus(`Closed ${name}`);
  }
}
/** Ask before doing something: a dialog with Cancel and `ok`; `act` runs only on OK. */
function confirmFirst(title, text, ok, act, cancel = () => {}) {
  const dlg = $('confirmDialog');
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmOk').textContent = ok;
  dlg.returnValue = '';
  dlg.addEventListener('close', () => { if (dlg.returnValue === 'ok') act(); else cancel(); }, { once: true });
  dlg.showModal();
}

function askCloseFile() {
  if (!state.fits && !state.spectrum) return;
  const name = state.fileName || state.spectrum?.name || 'the file';
  const fits = state.fits;
  const others = state.overlays.filter((o) => !(fits && o.origin?.fits === fits)).length;
  const changed = changedIn([CURRENT, ...state.overlays.filter((o) => fits && o.origin?.fits === fits)]);
  if (changed.length && settings.askUnsaved) {
    const q = unsavedQuestion(changed, 'Close');
    confirmFirst(q.title, `${q.text}${others ? ` The ${others === 1 ? 'spectrum' : `${others} spectra`} from other files will stay.` : ''}`, q.ok, closeFile);
    return;
  }
  confirmFirst(`Close ${name}?`, `Its spectra will be removed from the plot and the lists.${others ? ` The ${others === 1 ? 'spectrum' : `${others} spectra`} from other files will stay.` : ''} Open the file again to get it back.`, 'Close file', closeFile);
}
els.closeFileBtn.addEventListener('click', askCloseFile);

function setToolsEnabled(on) {
  for (const b of [els.zoomInBtn, els.zoomOutBtn, els.fitBtn, els.fitYBtn, els.fitAllItem, els.saveBtn, els.saveMain, els.smoothBtn, els.centroidBtn]) b.disabled = !on;
  $('plotPubBtn').hidden = !on;
  els.smoothEnable.disabled = $('centroidShow').disabled = !on;
  if (!on) els.calEnable.disabled = true;
  if (!on) els.calBtn.disabled = true;
  for (const b of [els.expandBtn, els.linesBtn, els.regionsBtn]) b.disabled = !on;
  els.lineEnable.disabled = els.regionEnable.disabled = els.lineIgnoreRegions.disabled = !on;
  if (!on) setMode('zoom');
  els.backBtn.disabled = !on || plot.history.length === 0;
  els.redoBtn.disabled = !on || plot.future.length === 0;
  syncCloseFile();
}

function showPanels() {
  for (const p of [els.smoothPanel, els.centroidPanel, els.contPanel, els.linePanel, els.displayPanel, els.overlayPanel, els.printPanel, $('kwplotPanel'), $('statsPanel'), $('fluxPanel'), $('tellPanel'), $('specCombinePanel'), $('rvPanel')]) p.hidden = false;
  setToolsEnabled(true);
  updateCursorCard();
}

// ---------------------------------------------------------------------------
// Choosing a spectrum

/** @param {import('./spectrum.js').SpectrumSource} src */
function selectSource(src, keepView = false) {
  state.source = src;
  els.specSelect.value = src.id;
  try {
    if (src.kind === '2d') {
      state.frameRaw = read2DFrame(state.fits, src);
      // Its variance image (a VARIANCE, ERR or IVAR extension the frame's size, as Frame calibration writes), for the extraction's errors
      state.frameRaw.variance = frameVarianceOf(state.fits, state.frameRaw.width, state.frameRaw.height);
      state.frame = frameForView();
      els.exRectSave.disabled = !state.frame.rectified;
      els.stage.classList.add('with-frame');
      els.framePane.hidden = false;
      state.viewFrame = arcRectFrame() ?? state.frame;
      frameView.setFrame(state.viewFrame);
      els.extractPanel.hidden = false;
      $('framePanel').hidden = $('inspectPanel').hidden = $('inspectBtn').disabled = false;
      els.crPanel.hidden = false;
      $('calibFrameBox').hidden = els.arithPanel.hidden = $('pmPanel').hidden = false;
      $('combineAddOpen').disabled = false;
      $('cubePanel').hidden = true;
      els.extractBtn.disabled = false;
      initExtraction(state.frame);
      runExtraction(false);
      renderCosmic();
      renderCalib(); renderArith(); renderPixelMask();
    } else {
      state.frame = state.frameRaw = state.viewFrame = null;
      frameView.setFrame(null);
      els.stage.classList.remove('with-frame');
      els.framePane.hidden = true;
      els.extractPanel.hidden = true;
      $('framePanel').hidden = $('inspectPanel').hidden = $('inspectBtn').disabled = true;
      els.crPanel.hidden = true;
      clearInspection();
      $('calibFrameBox').hidden = els.arithPanel.hidden = $('pmPanel').hidden = true;
      $('combineAddOpen').disabled = true;
      frameView.setCosmicMarks(null); frameView.setBadPixels(null);
      els.extractBtn.disabled = true;
      lastOverlay = null;
      frameView.setOverlay(null);
      if (src.kind === 'cube') src = prepareCube(src);
      $('cubePanel').hidden = src.kind !== 'cube';
      setCurrent(readSpectrum(state.fits, src, state.fileName), keepView);
      if (src.kind === 'cube') drawCube();
    }
  } catch (err) {
    console.error(err);
    setStatus(`Could not read ${src.label}: ${err.message}`, true);
  }
}

/** Make `spectrum` the current one (keepView: same wavelengths, e.g. a new aperture). */
function setCurrent(spectrum, keepView = false) {
  state.uncal = spectrum;
  const calibrated = calibrate(spectrum);
  // The plot's x changes meaning when a calibration starts or stops
  if (keepView && state.raw && (state.raw.waveUnit !== calibrated.waveUnit)) keepView = false;
  state.raw = calibrated;
  if (cont.unit !== null && cont.unit !== calibrated.waveUnit) cont.regions = [];
  cont.unit = calibrated.waveUnit;
  frameView.waveValues = calibrated.pixelWaves ?? null;
  applySmoothing();
  showPanels();
  els.curXLabel.textContent = calibrated.waveUnit === 'pixel' ? 'X' : calibrated.waveLabel === 'Frequency' ? 'ν' : 'λ';
  showModeHint();
  refresh(keepView);
}

/**
 * An overlay as it is drawn and measured: smoothed, and with its own continuum
 * fitted (and divided by, when Normalize is ticked), like the current
 * spectrum, when Apply to all spectra is ticked in those sections.
 * @returns {{spectrum: any, fit: any, normalized: boolean}}
 */
const processedCache = new WeakMap();
function processed(o) {
  const r = o.spectrum;
  const sm = settings.smoothOn && settings.smoothAll;
  const ct = cont.on && settings.contAll && r.waveUnit === state.raw?.waveUnit;
  const key = processKey(o);
  if (key === null) return { spectrum: r, fit: null, normalized: false, original: null };
  const hit = processedCache.get(r);
  if (hit?.key === key) return hit;
  let s = r;
  if (sm) {
    const { flux, error } = smooth(r.flux, r.error, { method: settings.smoothMethod, width: settings.smoothWidth, order: settings.smoothOrder, degree: settings.smoothDegree, robust: settings.smoothRobust });
    s = { ...r, flux, error, name: `${r.name} (smoothed)` };
  }
  let fit = null;
  if (ct) {
    const opts = contOptions();
    const f = fitContinuum(s.wave, s.flux, opts);
    const need = opts.method === 'loess' ? opts.degree + 3 : opts.method === 'spline' ? opts.order + 3 : opts.order + 2;
    if (f.used.filter(Boolean).length >= need) fit = f;
  }
  const normalized = !!(fit && cont.normalize);
  if (normalized) s = divideBy(s, fit.continuum);
  // The unsmoothed spectrum, for Show the original (dimmed)
  const original = sm ? (normalized ? divideBy(r, fit.continuum) : r) : null;
  const out = { key, spectrum: s, fit, normalized, original };
  processedCache.set(r, out);
  return out;
}

/** The cache key of an overlay's processing, or null when it is drawn as it is. */
function processKey(o) {
  const sm = settings.smoothOn && settings.smoothAll;
  const ct = cont.on && settings.contAll && o.spectrum.waveUnit === state.raw?.waveUnit;
  if (!sm && !ct) return null;
  return JSON.stringify([sm && [settings.smoothMethod, settings.smoothWidth, settings.smoothOrder, settings.smoothDegree, settings.smoothRobust], ct && contOptions(), ct && cont.normalize]);
}
const needsWork = (o) => { const key = processKey(o); return key !== null && processedCache.get(o.spectrum)?.key !== key; };

// ---------------------------------------------------------------------------
// Busy indicator: a spinner, a count, and a progress bar in the status bar, and a busy cursor

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
function showBusy(text, k, n) {
  els.busy.hidden = false;
  els.busyText.textContent = text;
  els.busyBar.max = n;
  els.busyBar.value = k;
  document.body.classList.add('busy');
}
function hideBusy() {
  els.busy.hidden = true;
  document.body.classList.remove('busy');
}

/** Smooth and fit the overlays that need it one at a time, with the busy indicator, then redraw. */
let warmRun = 0;
async function warmThenRefresh(todo, keepView) {
  const run = ++warmRun;
  const sm = settings.smoothOn && settings.smoothAll, ct = cont.on && settings.contAll;
  const verb = sm && ct ? 'Smoothing and fitting' : sm ? 'Smoothing' : 'Fitting the continuum of';
  for (const [k, o] of todo.entries()) {
    showBusy(`${verb} ${k + 1} of ${todo.length}`, k + 1, todo.length);
    await nextFrame();
    if (run !== warmRun) return; // the settings changed: a newer run has taken over
    processed(o);
  }
  hideBusy();
  refresh(keepView);
}

/** The continuum curve to draw on a processed overlay. */
function overlayContCurves(p) {
  const s = p.spectrum, color = cssVar('--continuum', '#ff6fb5');
  if (p.normalized) return [{ wave: [s.wave[0], s.wave[s.wave.length - 1]], y: [1, 1], color, dash: [7, 4], width: 1 }];
  if (p.fit) return [{ wave: s.wave, y: p.fit.continuum, color, dash: [7, 4], width: 1.4 }];
  return [];
}

/** Rebuild the plot's layers from the current spectrum and the overlays. */
function refresh(keepView = true) {
  updateMergeButton();
  updateToolCursor();
  if (!state.spectrum) return;
  // Several overlays to smooth or fit first: do them in steps, then come back
  const todo = state.overlays.filter(needsWork);
  if (todo.length > 1) { warmThenRefresh(todo, keepView); return; }
  warmRun++;
  const smoothing = settings.smoothOn;
  const layers = [
    { spectrum: state.spectrum, color: drawnColor(CURRENT_COLOR), visible: true, original: smoothing && settings.smoothShowOriginal ? (isNormalized() ? divideBy(state.raw, cont.fit.continuum) : state.raw) : null },
    ...(multiPanel() || settings.plotLayout === 'single' ? [] : state.overlays.map((o) => { const p = processed(o); return { spectrum: p.spectrum, color: drawnColor(o.color), visible: o.visible, original: smoothing && settings.smoothShowOriginal ? p.original : null }; })),
  ];
  if (state.frame && ex.sky1d && els.exShowSky.checked) layers.push({ spectrum: calibrate(ex.sky1d), color: '#7fb4ff', visible: true });
  const step = Number(els.offsetStep.value) || 0;
  layers.forEach((l, k) => {
    l.scale = els.normalize.checked ? 1 / medianFlux(l.spectrum) : 1;
    l.offset = multiPanel() ? 0 : k * step;
  });
  layoutPlots();
  plot.setLayers(layers, { keepView });
  syncFollowers();
  frameView.setWaveRange(plot.view.x0, plot.view.x1);
  updatePlotExtras();
  updateCentroid();
  updateContinuumPanel();
  renderLines();
  updateInfo();
  renderLayerList();
  updateCalibrationPanel();
  setToolsEnabled(true);
}

// ---------------------------------------------------------------------------
// Stacked and side-by-side panels: the current spectrum in the main plot, each
// shown overlay in a panel of its own that follows the main plot's wavelengths

/** The overlays shown in panels of their own (none when Display as is Overlay). */
/** Stacked or side by side: a panel for each spectrum. */
const isPanels = () => settings.plotLayout === 'stacked' || settings.plotLayout === 'tiled';
const panelOverlays = () => (!isPanels() ? [] : state.overlays.filter((o) => o.visible !== false));
const multiPanel = () => panelOverlays().length > 0;

/** @type {{tile: HTMLDivElement, name: HTMLSpanElement, plot: SpectrumPlot, overlay: any}[]} */
const followers = [];
/** The followers in use. */
let activeFollowers = [];
let syncing = false;

function followerAt(k) {
  if (!followers[k]) {
    const tile = document.createElement('div');
    tile.className = 'plot-tile follower';
    const canvas = document.createElement('canvas');
    const name = document.createElement('span');
    name.className = 'tile-name';
    tile.append(canvas, name);
    const fp = new SpectrumPlot(canvas);
    const f = { tile, name, plot: fp, overlay: null };
    fp.alignGroup = alignGroup;
    syncFollowerMode(f);
    fp.onView = (v) => { if (!syncing) followFrom(fp, v); };
    fp.onClick = () => { if (f.overlay) makeCurrent(f.overlay); };
    followers[k] = f;
  }
  return followers[k];
}

/** A panel drags as the main plot does: a zoom box with Expand on, else a pan (Lines and Continuum act only on the current panel). */
function syncFollowerMode(f) {
  f.plot.mode = mode === 'zoom' ? 'zoom' : 'pan';
  f.plot.canvas.classList.toggle('mode-pan', mode !== 'zoom');
  f.plot.canvas.classList.toggle('mode-zoom', mode === 'zoom');
}

/**
 * A short name for each spectrum in a list: when they all share the same name
 * before a bracketed part (rows or bands of one file), just the bracketed part.
 * @param {string[]} names @returns {(name: string) => string}
 */
function shortNamer(names) {
  const split = (n) => { const m = /^(.*?) \[(.+)\]$/.exec(n ?? ''); return m ? [m[1], m[2]] : [n ?? '', null]; };
  const parts = names.map(split);
  const same = parts.length > 1 && parts.every(([b, x]) => x !== null && b === parts[0][0]);
  return (n) => (same ? split(n)[1] ?? n : n);
}

/** Lay out the main plot and the panels for Display as. */
function layoutPlots() {
  const shown = panelOverlays();
  const layout = shown.length ? settings.plotLayout : 'overlay';
  els.plotTiles.className = `plot-tiles${shown.length ? ` multi ${layout}` : ''}`;
  for (const f of followers) f.tile.remove();
  alignGroup.needs.clear();
  alignGroup.left = 0;
  const stacked = layout === 'stacked';
  // Panels in the order of the Spectra list, the current spectrum's (the main plot) in its place
  const order = spectraList().filter((e) => e === CURRENT || shown.includes(e));
  const short = shortNamer([state.spectrum?.name, ...shown.map((o) => o.spectrum.name)]);
  const lastIsMain = order[order.length - 1] === CURRENT;
  activeFollowers = shown.map((o, k) => {
    const f = followerAt(k);
    f.overlay = o;
    f.name.textContent = short(o.spectrum.name);
    f.name.style.color = monoSpectra() ? '' : o.color;
    f.tile.title = `${o.spectrum.name}\nClick to make it the current spectrum`;
    f.plot.plotStyle = plot.plotStyle;
    f.plot.axisMap = plot.axisMap;
    f.plot.showErrors = plot.showErrors;
    const p = processed(o);
    f.plot.layers = [{ spectrum: p.spectrum, color: drawnColor(o.color), visible: true, scale: els.normalize.checked ? 1 / medianFlux(p.spectrum) : 1, offset: 0, original: settings.smoothOn && settings.smoothShowOriginal ? p.original : null }];
    f.plot.curves = overlayContCurves(p);
    const last = order[order.length - 1] === o;
    f.plot.margin = { ...f.plot.margin, top: 16, bottom: stacked && !last ? 6 : 44 };
    f.plot.showXTitle = !stacked || last;
    f.plot.showXTicks = !stacked || last;
    return f;
  });
  for (const e of order) els.plotTiles.append(e === CURRENT ? els.mainTile : activeFollowers[shown.indexOf(e)].tile);
  const n = shown.length + 1;
  const cols = layout === 'tiled' ? Math.ceil(Math.sqrt(n)) : 1;
  els.plotTiles.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  // Stacked: the bottom panel also holds the wavelength labels, so it is taller by their height
  els.plotTiles.style.gridTemplateRows = stacked && n > 1
    ? `repeat(${n - 1}, minmax(0, 1fr)) calc((100% - 38px) / ${n} + 38px)`
    : `repeat(${Math.ceil(n / cols)}, minmax(0, 1fr))`;
  plot.margin = { ...plot.margin, top: shown.length ? 16 : 14, bottom: stacked && !lastIsMain ? 6 : 44 };
  plot.showXTitle = !stacked || lastIsMain;
  plot.showXTicks = !stacked || lastIsMain;
  els.mainTileName.textContent = shown.length ? `${short(state.spectrum?.name ?? '')} (current)` : '';
  els.mainTileName.style.color = monoSpectra() ? '' : CURRENT_COLOR;
  els.offsetStep.disabled = shown.length > 0;
}

/** Bring every panel (but `except`) to the main plot's wavelengths. */
function syncFollowers(except = null) {
  for (const f of activeFollowers) if (f.plot !== except) f.plot.followX(plot.view.x0, plot.view.x1);
}

/** A panel was zoomed or panned: the main plot and the other panels follow its wavelengths. */
function followFrom(fp, v) {
  syncing = true;
  try { plot.followX(v.x0, v.x1); } finally { syncing = false; }
  afterView(plot.view);
  syncFollowers(fp);
}

els.plotLayout.value = settings.plotLayout;
els.plotLayout.addEventListener('change', () => {
  settings.plotLayout = els.plotLayout.value;
  saveSettings();
  // Stacked or side by side with nothing to stack: show the other spectra in the file
  if (isPanels() && state.overlays.length === 0 && unshownInFile().length) showAllInFile();
  refresh(true);
  plot.fitY();
});

const medians = new WeakMap();
function medianFlux(s) {
  if (!medians.has(s)) {
    const v = Array.from(s.flux).filter(Number.isFinite).sort((a, b) => a - b);
    const m = v.length ? v[v.length >> 1] : 1;
    medians.set(s, m !== 0 && Number.isFinite(m) ? m : 1);
  }
  return medians.get(s);
}

function updateInfo() {
  const s = state.spectrum;
  if (!s) { els.infoPanel.hidden = true; return; }
  const w = waveSummary(s.wave);
  const u = s.waveUnit === 'pixel' ? '' : ` ${s.waveUnit}`;
  let finite = 0;
  for (const v of s.flux) if (Number.isFinite(v)) finite++;
  const rows = [
    ['Object', state.raw.name],
    ['Points', `${s.flux.length}${finite < s.flux.length ? ` (${s.flux.length - finite} blank)` : ''}`],
    [s.waveLabel, `${fmt(w.min)} – ${fmt(w.max)}${u}`],
    ['Scale', s.description],
    ['Mean step', `${fmt(w.mean)}${u}`],
    ['Flux unit', s.fluxUnit || '—'],
    ['Errors', s.error ? 'yes' : 'no'],
  ];
  if (settings.smoothOn) rows.push(['Smoothing', smoothingText()]);
  if (isNormalized()) rows.push(['Normalized', 'by the fitted continuum']);
  // When it was observed, and the barycentric correction
  const b = baryOf(s.header ?? currentHeader());
  if (Number.isFinite(b.mid)) rows.push(['Mid-exposure', `${isoOfJd(b.mid).replace('T', ' ')} UTC${b.exposure ? ` (${fmt(b.exposure)} s)` : ''}`, `From ${b.from.time ?? 'the header'}`]);
  rows.push(['Barycentric', b.ok ? `${signed(b.bc)} km/s${b.frame ? ` (wavelengths already ${b.frame === 'BARYCENT' ? 'barycentric' : 'heliocentric'})` : ''}` : '—',
    b.ok ? `Barycentric correction at mid-exposure: add it to measured velocities. BJD_TDB ${b.bjd.toFixed(6)}; ${baryFromText(b)}.${b.note ? ` ${b.note}` : ''}` : `Can't be worked out: ${b.why}`]);
  els.infoList.innerHTML = '';
  for (const [k, v, tip] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    if (tip) dd.title = tip;
    els.infoList.append(dt, dd);
  }
  renderBaryNote();
  els.infoPanel.hidden = false;
}

// ---------------------------------------------------------------------------
// Barycentric correction (barycentric.js) and the keyword plot (from Mira MX)

const baryMemo = new WeakMap();
/** The barycentric correction for a header (kept with the header object, which an edit replaces). */
function baryOf(header) {
  if (!header || typeof header !== 'object') return { ok: false, why: 'no header', from: {}, frame: null, note: '' };
  if (!baryMemo.has(header)) { let b; try { b = headerBary(header); } catch (err) { b = { ok: false, why: err.message, from: {}, frame: null, note: '' }; } baryMemo.set(header, b); }
  return baryMemo.get(header);
}
/** The correction to add to a spectrum's measured velocities, or null (off, not possible, or already barycentric). */
function baryFor(s) {
  if (!settings.lineBary || !s) return null;
  const b = baryOf(s.header ?? currentHeader());
  return b.ok && !b.frame ? b.bc : null;
}
const currentHeader = () => state.uncal?.header ?? state.frameRaw?.header ?? null;
const signed = (v, d = 3) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}`;
/** Where a correction's inputs came from, in words. */
function baryFromText(b) {
  const parts = [];
  if (b.from.time) parts.push(`time from ${b.from.time}`);
  if (b.from.target) parts.push(`target from ${b.from.target}`);
  if (b.from.site) parts.push(`site from the header (${b.from.site})`);
  return parts.join(', ');
}

/** The note under Barycentric velocities, for the current spectrum. */
function renderBaryNote() {
  els.lineBary.checked = settings.lineBary;
  const s = state.spectrum;
  if (!s) { els.lineBaryNote.textContent = ''; return; }
  const b = baryOf(s.header ?? currentHeader());
  let t;
  if (b.frame) t = `SPECSYS says the wavelengths are already ${b.frame === 'BARYCENT' ? 'barycentric' : 'heliocentric'}, so nothing is added.`;
  else if (!b.ok) t = `The correction can't be worked out for this spectrum: ${b.why}.${settings.lineBary ? ' Velocities are as measured.' : ''}`;
  else t = `${settings.lineBary ? 'Adding' : 'Correction for this spectrum:'} ${signed(b.bc)} km/s (${baryFromText(b)}).${b.note ? ` ${b.note}` : ''}`;
  els.lineBaryNote.textContent = t;
}
els.lineBary.addEventListener('change', async () => {
  settings.lineBary = els.lineBary.checked; saveSettings(); renderBaryNote();
  // The correction needs the time of the exposure: ask for it when the header gives none Mira MX Spec can read
  if (settings.lineBary && state.raw) {
    const h = currentHeader();
    if (h && readObsTime(h).mid == null) await ensureTimes([0], { need: ['start'], purpose: 'The barycentric correction needs the time of the exposure.' });
    renderBaryNote(); updateInfo();
  }
});

/** The keyword plot: values worked out from each header, offered besides its keywords. */
const KW_COMPUTED = {
  '@BC': ['Barycentric correction, km/s (computed)', (h) => { const b = baryOf(h); return b.ok ? b.bc : undefined; }],
  '@BJD': ['BJD_TDB at mid-exposure (computed)', (h) => { const b = baryOf(h); return b.ok ? b.bjd : undefined; }],
  '@MID': ['Mid-exposure (computed)', (h) => { const b = baryOf(h); return Number.isFinite(b.mid) ? isoOfJd(b.mid) : undefined; }],
  '@AIRMASS': ['Airmass (header or computed)', (h) => {
    const a = obsAirmass(h)?.airmass;
    if (a) return a;
    const b = baryOf(h);
    return b.ok && b.site ? airmass({ ra: b.target.ra, dec: b.target.dec, mjd: b.mid - 2400000.5, lat: b.site.lat, lon: b.site.lon }) ?? undefined : undefined;
  }],
};
const kwLabel = (k) => KW_COMPUTED[k]?.[0] ?? k;
/** The spectra in the list, each with a header that also answers the computed values. */
function kwSpectra() {
  return spectraList().map((e) => {
    const s = e === CURRENT ? state.raw : e.spectrum;
    const h = (e === CURRENT ? currentHeader() : s?.header) ?? new FITSHeader([]);
    const extra = Object.entries(KW_COMPUTED).map(([k, [, f]]) => ({ keyword: k, value: f(h) })).filter((c) => c.value !== undefined && c.value !== null);
    const map = new Map(extra.map((c) => [c.keyword, c.value]));
    return { name: s?.name ?? '?', header: { cards: [...h.cards, ...extra], get: (k) => (map.has(k) ? map.get(k) : h.get(k)) } };
  }).filter((x) => x.name !== '?');
}
let kwSeriesNow = null, kwGeom = null;
function fillKwSelect(sel, keys, keep, first = null) {
  sel.innerHTML = '';
  if (first) sel.add(new Option(first[1], first[0]));
  for (const k of keys) sel.add(new Option(kwLabel(k), k));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}
/** KEYWORD PLOT: the keywords the spectra in the list have, in its two lists. */
function fillKwControls() {
  const items = kwSpectra();
  const heads = items.map((i) => i.header);
  const num = numericKeywords(heads), times = timeKeywords(heads);
  // Airmass worked out only when some header lacks AIRMASS; RA, Dec and sidereal times are angles, not times of day
  const computed = Object.keys(KW_COMPUTED).filter((k) => heads.some((h) => h.get(k) !== undefined) && !(k === '@AIRMASS' && heads.every((h) => typeof h.get('AIRMASS') === 'number')));
  const angle = /(^|[^A-Z])(RA|DEC)([^A-Z]|$)|RA$|DEC$|^HA$|LST|SIDTIME|^ST$/;
  const plain = (list) => list.filter((k) => !k.startsWith('@'));
  fillKwSelect(els.kwY, [...computed.filter((k) => k !== '@MID'), ...plain(num)], els.kwY.value || settings.kwY || (computed.includes('@BC') ? '@BC' : plain(num).includes('AIRMASS') ? 'AIRMASS' : ''));
  fillKwSelect(els.kwX, [...computed.filter((k) => k === '@MID' || k === '@BJD'), ...plain(times).filter((k) => !angle.test(k)), ...plain(num)], els.kwX.value || settings.kwX || X_IMAGE_NUMBER, [X_IMAGE_NUMBER, 'Spectrum number (order in the list)']);
  $('kwPlot').disabled = !els.kwY.options.length;
  return items;
}
/** Plot: the card over the plot, or in the section with Open output in the sidebar. */
function openKwPlot() {
  fillKwControls();
  if (!els.kwY.value) { setStatus('The spectra have no numeric keyword to plot', true); return; }
  placeKwCard();
  $('kwCard').hidden = false;
  drawKw();
}
function placeKwCard() {
  const card = $('kwCard'), slot = $('kwplotCardSlot');
  if (!cardHomes.has(card)) cardHomes.set(card, { parent: card.parentNode, next: card.nextSibling });
  const home = cardHomes.get(card);
  if (settings.kwplotInSidebar && card.parentNode !== slot) slot.append(card);
  else if (!settings.kwplotInSidebar && card.parentNode !== home.parent) home.parent.insertBefore(card, home.next);
  card.classList.toggle('docked', !!settings.kwplotInSidebar);
  cardMover?.applyCard(card);
  $('kwplotInSidebar').checked = !!settings.kwplotInSidebar;
}
function drawKw() {
  if ($('kwCard').hidden) return;
  const items = kwSpectra();
  const c = els.kwCanvas, dpr = window.devicePixelRatio || 1;
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  if (!els.kwY.value) { kwSeriesNow = null; c.getContext('2d').clearRect(0, 0, W, H); return; }
  const series = keywordSeries(items, { y: els.kwY.value, x: els.kwX.value });
  series.yLabel = kwLabel(series.yLabel);
  if (!series.xIsIndex) series.xLabel = kwLabel(series.xLabel);
  const css = getComputedStyle(document.documentElement);
  const col = (v, d) => css.getPropertyValue(v).trim() || d;
  kwGeom = drawKeywordPlot(c.getContext('2d'), W, H, series, { ink: col('--text', '#dde3ee'), dim: col('--text-dim', '#8a94a8'), grid: col('--border', '#283044'), point: col('--accent', '#ffbe50'), line: col('--section-title', '#93b4dc') }, dpr);
  kwSeriesNow = series;
  $('kwTitle').textContent = `${series.yLabel}${series.xIsIndex ? '' : ` vs ${series.xLabel}`}`;
  els.kwCopy.disabled = !series.points.length;
  els.kwSummary.textContent = `${series.points.length} of ${items.length} spectr${items.length === 1 ? 'um' : 'a'}${series.skipped ? ` (${series.skipped} without a value)` : ''}`;
}
$('kwPlot').addEventListener('click', () => kwChanged(true));
$('kwClose').addEventListener('click', () => { $('kwCard').hidden = true; kwSeriesNow = null; });
$('kwplotInSidebar').addEventListener('change', () => { settings.kwplotInSidebar = $('kwplotInSidebar').checked; saveSettings(); placeKwCard(); drawKw(); });
/** A computed value (the times, the correction, the Airmass) needs each file's time: ask for those that lack one. */
async function kwChanged(open = false) {
  settings.kwY = els.kwY.value; settings.kwX = els.kwX.value; saveSettings();
  if (open) openKwPlot(); else drawKw();
  if (![els.kwY.value, els.kwX.value].some((v) => v?.startsWith('@'))) return;
  const files = timeFiles(), lacking = files.filter((f) => readObsTime(f.header).mid == null);
  if (lacking.length && await ensureTimes(lacking.map((f) => f.id), { need: ['start'], purpose: 'The computed values of the keyword plot need the time of each exposure.' })) { fillKwControls(); drawKw(); }
}
els.kwY.addEventListener('change', () => kwChanged(!$('kwCard').hidden));
els.kwX.addEventListener('change', () => kwChanged(!$('kwCard').hidden));
$('kwPub').addEventListener('click', () => {
  const k = kwSeriesNow;
  if (!k?.points.length) { setStatus('There is nothing to plot yet: choose a keyword and click Plot.', true); return; }
  // Dates as MJD, times of day in hours
  const conv = (kind) => (kind === 'datetime' ? (v) => v / 86400000 + 40587 : kind === 'time' ? (v) => v / 3600 : (v) => v);
  const unit = (kind) => (kind === 'datetime' ? ' (MJD)' : kind === 'time' ? ' (h)' : '');
  const cx = conv(k.xKind), cy = conv(k.yKind);
  // A little room at the ends, so the first and last points are not on the frame
  const xs = k.points.map((p) => cx(p.x)), lo = Math.min(...xs), hi = Math.max(...xs), pad = (hi - lo) * 0.04 || 0.5;
  openPubPlot({
    xMin: lo - pad, xMax: hi + pad,
    source: `${k.points.length} spectra`, file: `keyword-${String(k.yLabel).replace(/[^\w.-]+/g, '_')}`,
    xLabel: `${k.xLabel}${unit(k.xKind)}`, yLabel: `${k.yLabel}${unit(k.yKind)}`,
    series: [{ name: k.yLabel, x: k.points.map((p) => cx(p.x)), y: k.points.map((p) => cy(p.y)), style: k.xIsIndex ? 'both' : 'points' }],
  });
});
els.kwCopy.addEventListener('click', () => {
  if (!kwSeriesNow) return;
  navigator.clipboard?.writeText(keywordSeriesCSV(kwSeriesNow)).then(() => setStatus('Keyword plot values copied as CSV'), () => setStatus('Could not copy to the clipboard', true));
});
els.kwCanvas.addEventListener('mousemove', (e) => {
  if (!kwSeriesNow?.points.length || !kwGeom) return;
  const r = els.kwCanvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const x = (e.clientX - r.left) * dpr, y = (e.clientY - r.top) * dpr;
  let best = null, bd = Infinity;
  for (const p of kwSeriesNow.points) { const d = Math.hypot(kwGeom.tx(p.x) - x, kwGeom.ty(p.y) - y); if (d < bd) { bd = d; best = p; } }
  if (best && bd < 14 * dpr) els.kwHover.textContent = `${best.index}. ${best.name}: ${kwSeriesNow.yLabel} = ${rawText(best.yRaw)}${kwSeriesNow.xIsIndex ? '' : `, ${kwSeriesNow.xLabel} = ${rawText(best.xRaw)}`}`;
});

// ---------------------------------------------------------------------------
// Test connections (Settings; from Mira MX): the program tries each online service

let netTestLast = null;
async function runNetTest() {
  if (!els.netDialog.open) els.netDialog.showModal();
  const tb = els.netTable.tBodies[0];
  tb.innerHTML = '';
  els.netCopy.disabled = true; els.netAgain.disabled = true;
  els.netSummary.textContent = 'Testing…';
  try {
    const r = await fetch('net-test', { method: 'POST', headers: { 'X-Mira-Viewer': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ targets: netTestTargets() }) });
    if (r.status === 404) throw new Error('The connection test needs Mira MX Spec started with its Start file (or "npm start"), and an up-to-date copy of the program.');
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `error ${r.status}`);
    netTestLast = j;
    const rows = netTestRows(j);
    for (const row of rows) {
      const tr = document.createElement('tr');
      tr.className = row.ok ? 'ok' : 'bad';
      for (const v of [`${row.label}`, row.lookup, `${row.ipv4 || '—'} · ${row.ipv6 || '—'}`, row.answer]) { const td = document.createElement('td'); td.textContent = v; tr.append(td); }
      tr.title = row.host;
      const tr2 = document.createElement('tr');
      const td = document.createElement('td'); td.colSpan = 4; td.className = 'verdict'; td.textContent = row.verdict; tr2.append(td);
      tb.append(tr, tr2);
    }
    const good = rows.filter((x) => x.ok).length;
    els.netSummary.textContent = `${good} of ${rows.length} working · ${(j.ms / 1000).toFixed(1)} s`;
    els.netCopy.disabled = false;
  } catch (err) {
    els.netSummary.textContent = '';
    els.netNote.textContent = err.message === 'Failed to fetch' ? 'The program on this computer could not be reached: is Mira MX Spec still running?' : err.message;
  } finally { els.netAgain.disabled = false; }
}
els.netTestBtn.addEventListener('click', runNetTest);

// ---------------------------------------------------------------------------
// Time keywords (Settings › Time keywords…, and the Missing time keywords window), from Mira MX

/**
 * The user's own time keywords (obs-time.js) and the last choice of "Also write…"
 * with a keyword. Kept in the browser apart from the settings, so Defaults never
 * drops them.
 */
const TIME_KEYS_STORE = 'mira-mx-spec-time-keywords';
const timeKeysPrefs = { write: false };
function loadTimeKeys() {
  try {
    const raw = JSON.parse(localStorage.getItem(TIME_KEYS_STORE) ?? 'null');
    setUserTimeKeys(raw?.keys ?? []);
    timeKeysPrefs.write = raw?.write === true;
  } catch { setUserTimeKeys([]); }
}
function saveTimeKeys() {
  try { localStorage.setItem(TIME_KEYS_STORE, JSON.stringify({ keys: userTimeKeys(), write: timeKeysPrefs.write })); } catch { /* storage unavailable */ }
}
loadTimeKeys();
/** The files the time keywords window works on: the open file and the overlays' files, each by the header of its spectrum's HDU. */
const timeFiles = () => filesShown().map((f, i) => ({ id: i, name: f.fileName, header: f.fits.hdus[f.hdu]?.header, hdu: f.fits.hdus[f.hdu] })).filter((f) => f.header);
/** Set keywords in a file's header (marked unsaved, with Undo), and a HISTORY line. */
function setHeaderKeywords(hdu, entries, history = '', label = 'the time keywords') {
  const fresh = new Map(entries.map(([k, v, c = '']) => [k, parseCard(formatCard(k, v, c))]));
  const cards = [];
  for (const c of hdu.header.cards) {
    if (c.keyword === 'END') continue;
    if (!entries.some(([k]) => k === c.keyword)) { cards.push(c); continue; }
    if (fresh.has(c.keyword)) { cards.push(fresh.get(c.keyword)); fresh.delete(c.keyword); }
  }
  cards.push(...fresh.values());
  let line = '';
  for (const w of String(history).split(' ')) {
    if (line && `${line} ${w}`.length > 70) { cards.push(parseCard(formatCard('HISTORY', undefined, line))); line = w; } else line = line ? `${line} ${w}` : w;
  }
  if (line) cards.push(parseCard(formatCard('HISTORY', undefined, line)));
  applyHeaderCards(hdu, cards, label);
}
const timeKeys = initTimeKeysPanel({
  frames: () => timeFiles(),
  currentId: () => (state.fits ? 0 : null),
  write: (id, entries, history) => { const f = timeFiles().find((g) => g.id === id); if (f) setHeaderKeywords(f.hdu, entries, history); },
  save: saveTimeKeys,
  changed: () => { updateInfo(); renderBaryNote(); fillKwControls(); drawKw(); },
  writeChoice: () => timeKeysPrefs.write,
  setWriteChoice: (on) => { timeKeysPrefs.write = !!on; saveTimeKeys(); },
  setStatus,
});
/**
 * Make sure these files have the time (and/or exposure time) a tool needs, asking
 * in the Missing time keywords window for those that lack it.
 * @param {number[]} refs  indexes into timeFiles()
 * @param {{need: string[], purpose: string}} o
 */
function ensureTimes(refs, o) { return timeKeys.ensure(refs, o); }
$('timeKeysOpen').addEventListener('click', () => timeKeys.openList());
els.netAgain.addEventListener('click', runNetTest);
els.netCopy.addEventListener('click', () => {
  if (!netTestLast) return;
  navigator.clipboard?.writeText(netTestText(netTestLast)).then(() => setStatus('Connection test results copied'), () => setStatus('Could not copy to the clipboard', true));
});

// ---------------------------------------------------------------------------
// Smoothing

function smoothingText() {
  const { smoothMethod: m, smoothWidth: w, smoothOrder: o } = settings;
  if (m === 'none') return 'none';
  if (m === 'gaussian') return `Gaussian, FWHM ${w} px`;
  if (m === 'savgol') return `Savitzky–Golay, ${oddWidth(w)} px, order ${o}`;
  if (m === 'loess') return `LOESS, ${oddWidth(w)} px, degree ${settings.smoothDegree}${settings.smoothRobust ? ', robust' : ''}`;
  return `${SMOOTHERS[m]}, ${oddWidth(w)} px`;
}

/** Smooth the current spectrum, then fit and divide by the continuum when those are on. */
function applySmoothing() {
  const r = state.raw;
  if (!r) return;
  if (!settings.smoothOn) state.smoothed = r;
  else {
    const { flux, error } = smooth(r.flux, r.error, { method: settings.smoothMethod, width: settings.smoothWidth, order: settings.smoothOrder, degree: settings.smoothDegree, robust: settings.smoothRobust });
    state.smoothed = { ...r, flux, error, name: `${r.name} (smoothed)` };
  }
  applyContinuum();
}

for (const [k, v] of Object.entries(SMOOTHERS)) if (k !== 'none') els.smoothMethod.add(new Option(v, k));
els.smoothMethod.value = settings.smoothMethod;
els.smoothWidth.value = String(settings.smoothWidth);
els.smoothOrder.value = String(settings.smoothOrder);
els.smoothDegree.value = String(settings.smoothDegree);
els.smoothRobust.checked = settings.smoothRobust;
els.smoothShowOriginal.checked = settings.smoothShowOriginal;

function syncSmoothControls() {
  const m = settings.smoothMethod;
  els.smoothBtn.setAttribute('aria-pressed', String(settings.smoothOn));
  els.smoothEnable.checked = settings.smoothOn;
  els.smoothWidthLabel.textContent = m === 'gaussian' ? 'FWHM (px)' : 'Width (px)';
  els.smoothOrderField.hidden = m !== 'savgol';
  els.smoothLoessFields.hidden = m !== 'loess';
}
syncSmoothControls();

function onSmoothChange() {
  settings.smoothMethod = els.smoothMethod.value;
  settings.smoothWidth = Math.max(2, Math.min(501, Number(els.smoothWidth.value) || 5));
  settings.smoothOrder = Number(els.smoothOrder.value) || 2;
  settings.smoothDegree = Number(els.smoothDegree.value) === 1 ? 1 : 2;
  settings.smoothRobust = els.smoothRobust.checked;
  settings.smoothShowOriginal = els.smoothShowOriginal.checked;
  saveSettings();
  syncSmoothControls();
  applySmoothing();
  refresh(true);
}
for (const el of [els.smoothMethod, els.smoothWidth, els.smoothOrder, els.smoothDegree, els.smoothRobust, els.smoothShowOriginal]) el.addEventListener('change', onSmoothChange);

/** Turn smoothing on or off (the Smooth button, or S); its settings are on the Tools tab. */
function setSmoothing(on) {
  settings.smoothOn = on;
  saveSettings();
  syncSmoothControls();
  applySmoothing();
  refresh(true);
}
els.smoothBtn.addEventListener('click', () => setSmoothing(!settings.smoothOn));
els.smoothEnable.addEventListener('change', () => setSmoothing(els.smoothEnable.checked));

// ---------------------------------------------------------------------------
// Centroid: the center of the line near the cursor (toolbar Centroid, or E;
// L holds it). Its settings are in the CENTROID section of the Tools tab.

const cen = { x: NaN, result: null, held: false };
const cenEls = {
  btn: $('centroidBtn'), card: $('centroidCard'), title: $('centroidTitle'), copy: $('centroidCopy'),
  values: $('centroidValues'), note: $('centroidNote'), show: $('centroidShow'),
  box: $('centroidBox'), method: $('centroidMethod'), detect: $('centroidDetect'),
  xLabel: $('cenXLabel'), x: $('cenX'), pix: $('cenPix'), fit: $('cenFit'), fitLabel: $('cenFitLabel'), kind: $('cenKind'), fwhm: $('cenFwhm'),
  peakLabel: $('cenPeakLabel'), peak: $('cenPeak'), snr: $('cenSnr'),
};
for (const b of SEARCH_BOXES) cenEls.box.add(new Option(SEARCH_LABELS[b], b));
for (const [k, v] of Object.entries(CENTROID_METHODS)) cenEls.method.add(new Option(v, k));
for (const d of CENTROID_DETECT) cenEls.detect.add(new Option(`${d}σ`, String(d)));
cenEls.box.value = String(settings.centroidBox);
cenEls.method.value = settings.centroidMethod;
cenEls.detect.value = String(settings.centroidDetect);

function onCentroidSettings() {
  settings.centroidBox = cenEls.box.value;
  settings.centroidMethod = cenEls.method.value;
  settings.centroidDetect = Number(cenEls.detect.value);
  saveSettings();
  updateCentroid();
}
for (const el of [cenEls.box, cenEls.method, cenEls.detect]) el.addEventListener('change', onCentroidSettings);
cenEls.show.addEventListener('change', () => setCentroid(cenEls.show.checked));
cenEls.btn.addEventListener('click', () => setCentroid(!settings.centroidOn));

/** Turn the Centroid tool on or off. */
function setCentroid(on, { save = true } = {}) {
  settings.centroidOn = on;
  if (!on) cen.held = false;
  cenEls.btn.setAttribute('aria-pressed', String(on));
  cenEls.show.checked = on;
  if (save) saveSettings();
  updateCentroid();
}

/** Hold the centroid in place (L), or let it follow the cursor again. */
function holdCentroid() {
  if (!settings.centroidOn) return;
  cen.held = !cen.held;
  setStatus(cen.held ? 'Centroid held: press L to let it follow the cursor again' : 'Centroid follows the cursor');
  updateCentroid();
}

/** Measure the line near wavelength cen.x on the current spectrum, and show it. */
function updateCentroid() {
  const s = state.spectrum;
  const on = settings.centroidOn && !!s;
  cen.result = on && Number.isFinite(cen.x)
    ? findLineCentroid(s.wave, s.flux, s.error, cen.x, {
        box: settings.centroidBox, method: settings.centroidMethod, detect: settings.centroidDetect,
        continuum: isNormalized() ? new Float64Array(s.flux.length).fill(1) : cont.fit?.continuum ?? null,
      })
    : null;
  const r = cen.result;
  // In the sidebar the card stays shown, at the same size, so the sections below it don't move
  const docked = settings.centroidInSidebar;
  cenEls.card.hidden = !on && !docked;
  cenEls.card.classList.toggle('held', cen.held);
  const l0 = plot.layers[0];
  plot.centroid = r && l0 ? {
    x0: r.x0, x1: r.x1, x: r.ok ? r.center : NaN,
    y: r.ok ? (r.continuum + r.peak) * (l0.scale ?? 1) + (l0.offset ?? 0) : NaN,
    color: cssVar('--centroid-mark', '#5fe08a'),
  } : null;
  if (on) renderCentroidCard(s, r);
  else if (docked) renderCentroidOff();
  placeCards();
}

function renderCentroidCard(s, r) {
  const u = s.waveUnit === 'pixel' ? '' : ` ${s.waveUnit}`;
  const method = r?.method ?? settings.centroidMethod;
  cenEls.title.textContent = `Centroid · ${method === 'gaussian' ? 'Gaussian' : 'Moments'}${cen.held ? ' · held (L)' : ''}`;
  cenEls.title.title = r ? `${CENTROID_METHODS[method]}; search window ${r.box} points (${SEARCH_LABELS[settings.centroidBox] ?? settings.centroidBox}), ${settings.centroidDetect}σ detection` : '';
  cenEls.xLabel.textContent = s.waveUnit === 'pixel' ? 'Center' : 'λ';
  const ok = !!r?.ok;
  const docked = settings.centroidInSidebar;
  // In the sidebar the values (dashes when there are none) and the note line are always there
  cenEls.values.hidden = !ok && !docked;
  cenEls.copy.disabled = !ok;
  cenEls.note.hidden = ok && !docked;
  cenEls.note.textContent = ok ? '' : r ? r.reason : 'Move the cursor over a line.';
  cenEls.note.title = cenEls.note.textContent;
  const fw = ok ? fitWaveAt(r.pixel - 1) : NaN;
  showFitRow(cenEls.fitLabel, cenEls.fit, fw, fw && cal.sol ? r.centerErr * Math.abs(meanDispersion(cal.sol)) : NaN);
  if (!ok) { centroidDashes(); return; }
  cenEls.x.textContent = `${fmt(r.center)}${Number.isFinite(r.centerErr) ? ` ± ${+r.centerErr.toPrecision(2)}` : ''}${u}`;
  cenEls.pix.textContent = r.pixel.toFixed(2);
  cenEls.kind.textContent = r.kind === 'absorption' ? 'Absorption' : 'Emission';
  cenEls.fwhm.textContent = `${fmt(r.fwhm)}${u}`;
  cenEls.peakLabel.textContent = r.kind === 'absorption' ? 'Depth' : 'Peak';
  cenEls.peak.textContent = fmt(Math.abs(r.peak));
  cenEls.snr.textContent = r.snr.toFixed(1);
}

/** Dashes for every value. */
function centroidDashes() {
  for (const k of ['x', 'pix', 'kind', 'fwhm', 'peak', 'snr']) cenEls[k].textContent = '—';
}
/** The card in the sidebar while Centroid is off: dashes, and how to turn it on. */
function renderCentroidOff() {
  cenEls.title.textContent = 'Centroid · off';
  cenEls.title.title = '';
  cenEls.values.hidden = false;
  cenEls.copy.disabled = true;
  cenEls.note.hidden = false;
  cenEls.note.textContent = cenEls.note.title = 'Turn on Centroid (E) to measure the line under the cursor.';
  centroidDashes();
}

cenEls.copy.addEventListener('click', () => {
  const r = cen.result, s = state.spectrum;
  if (!r?.ok || !s) return;
  const u = s.waveUnit === 'pixel' ? 'pixel' : s.waveUnit;
  const head = ['spectrum', `center (${u})`, 'center error', 'pixel', `FWHM (${u})`, 'peak', 'continuum', 'S/N', 'line', 'method', 'window (points)'];
  const row = [s.name, r.center, r.centerErr, r.pixel.toFixed(3), r.fwhm, r.peak, r.continuum, r.snr.toFixed(2), r.kind, CENTROID_METHODS[r.method], r.box]
    .map((v) => (typeof v === 'number' ? (Number.isFinite(v) ? String(+v.toPrecision(9)) : '') : String(v)));
  navigator.clipboard.writeText(`${head.join('\t')}\n${row.join('\t')}\n`)
    .then(() => setStatus('Copied the centroid (tab-separated)'), () => setStatus('Could not copy to the clipboard', true));
});

// ---------------------------------------------------------------------------
// Mouse mode on the plot: zoom, measure a line, or mark continuum regions

let mode = 'zoom';
const MODE_HINTS = {
  none: 'Drag to pan · wheel zooms λ, Ctrl+wheel zooms flux · drag on an axis’s numbers zooms that axis · double-click to fit · Expand (Z) to drag a zoom box',
  zoom: 'Expand: drag a box from corner to corner to zoom into it · right-drag or Shift-drag pans · wheel zooms λ, Ctrl+wheel zooms flux · drag on an axis’s numbers zooms that axis · double-click to fit',
  measure: 'Lines: drag across a line, with a little continuum on each side · Shift-drag pans · click Lines again (M) to stop',
  measureRegions: 'Lines: drag across a line, or click between two continuum regions, and it is measured between them · Shift-drag pans · click Lines again (M) to stop',
  regions: 'Continuum: drag across line-free stretches to fit the continuum to · click a region to remove it · click Continuum again (R) to stop',
};
function setMode(m) {
  mode = m;
  plot.mode = m === 'zoom' ? 'zoom' : m === 'none' ? 'pan' : 'select';
  plot.selectColor = m === 'regions' ? cssVar('--region', '#5fe08a') : cssVar('--line-span', '#ffbe50');
  els.expandBtn.setAttribute('aria-pressed', String(m === 'zoom'));
  els.linesBtn.setAttribute('aria-pressed', String(m === 'measure'));
  els.regionsBtn.setAttribute('aria-pressed', String(m === 'regions'));
  els.lineEnable.checked = m === 'measure';
  els.regionEnable.checked = m === 'regions';
  try { updateContinuumPanel(); } catch { /* not set up yet */ }
  const c = $('plotCanvas');
  c.classList.toggle('mode-measure', m === 'measure');
  c.classList.toggle('mode-regions', m === 'regions');
  c.classList.toggle('mode-pan', m === 'none');
  c.classList.toggle('mode-zoom', m === 'zoom');
  for (const f of followers) syncFollowerMode(f);
  showModeHint();
}
/**
 * The tool a click on the plot goes to, as in Mira MX: Lines (M) measures, Continuum (R)
 * marks and removes regions, and Calibrate (W) identifies the line clicked while the
 * spectrum is still in pixels. With none of them, a click does nothing but pan or fit,
 * and Expand's drag zooms.
 * @returns {{tag: string, name: string, button: HTMLElement}|null}
 */
function plotClickTool() {
  if (mode === 'measure') return { tag: 'M', name: 'Lines: measure a line', button: els.linesBtn };
  if (mode === 'regions') return { tag: 'R', name: 'Continuum: mark or remove a region', button: els.regionsBtn };
  if (cal.on && !els.calPanel.hidden && state.uncal?.waveUnit === 'pixel') return { tag: 'W', name: 'Calibrate: identify the line clicked', button: els.calBtn };
  return null;
}
/** The tool a click on the frame goes to: Extract (A) puts the aperture where you click. */
function frameClickTool() {
  if (bpm?.marking && state.frame) return { tag: 'M', name: 'Pixel mask: mark defects', button: $('pmMark') };
  return settings.extractOn && state.frame ? { tag: 'A', name: 'Extract: put the aperture here', button: els.extractBtn } : null;
}
/**
 * Show which tool a click goes to: a letter on a badge by the crosshair, over the plot
 * and over the frame, and the same letter on that tool's toolbar button.
 */
var toolCursorKey = ''; // var: may be read before this line runs, at start-up
function updateToolCursor() {
  let p, f;
  try { p = plotClickTool(); f = frameClickTool(); } catch { return; } // at start-up, before the tools are set up
  // Mouse adjust takes the frame's drags: its badge (a half-filled circle) goes on the frame's cursor, and beside
  // the Mouse adjust control, while it is on
  const adjusting = !!mouseAdjust; // (var: undefined until it is set up)
  const fc = adjusting ? { tag: ADJUST_TAG } : f;
  const key = `${p?.tag ?? ''}|${fc?.tag ?? ''}|${f?.tag ?? ''}|${settings.cursorColor}`;
  if (key === toolCursorKey) return;
  toolCursorKey = key;
  for (const [canvas, t] of [[$('plotCanvas'), p], [$('frameCanvas'), fc]]) {
    if (!canvas) continue;
    if (t) { canvas.style.setProperty('--tool-cursor', cursorCss(settings.cursorColor, { tag: t.tag })); canvas.dataset.clickTool = t.tag; }
    else { canvas.style.removeProperty('--tool-cursor'); delete canvas.dataset.clickTool; }
  }
  const adjustLabel = $('frameMouseAdjust')?.closest('label');
  if (adjustLabel) {
    adjustLabel.classList.toggle('adjust-on', adjusting);
    if (adjusting) adjustLabel.setAttribute('aria-description', 'Drags on the frame go to Mouse adjust'); else adjustLabel.removeAttribute('aria-description');
  }
  for (const b of [els.linesBtn, els.regionsBtn, els.calBtn, els.extractBtn, $('pmMark')]) {
    const t = p?.button === b ? p : f?.button === b ? f : null;
    if (t) { b.dataset.clickTag = t.tag; b.setAttribute('aria-description', `Clicks on the ${t === f ? 'frame' : 'plot'} go to ${t.name}`); }
    else { delete b.dataset.clickTag; b.removeAttribute('aria-description'); }
  }
}
function showModeHint() { updateToolCursor(); if (state.spectrum || state.raw) els.hint.textContent = MODE_HINTS[mode === 'measure' && regionsConstrain() ? 'measureRegions' : mode]; }
const cssVar = (n, f) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f;
/** Turn a mode on, or off (leaving the mouse to pan) if it is already on. */
const toggleMode = (m) => setMode(mode === m ? 'none' : m);
els.expandBtn.addEventListener('click', () => toggleMode('zoom'));
els.linesBtn.addEventListener('click', () => toggleMode('measure'));
els.regionsBtn.addEventListener('click', () => toggleMode('regions'));
els.lineEnable.addEventListener('change', () => setMode(els.lineEnable.checked ? 'measure' : 'none'));
els.regionEnable.addEventListener('change', () => setMode(els.regionEnable.checked ? 'regions' : 'none'));
els.lineIgnoreRegions.checked = settings.lineIgnoreRegions;
els.lineIgnoreRegions.addEventListener('change', () => { settings.lineIgnoreRegions = els.lineIgnoreRegions.checked; saveSettings(); showModeHint(); });

plot.onSelect = (x0, x1) => {
  if (mode === 'measure') measure(x0, x1);
  else if (mode === 'regions') addRegion(x0, x1);
};

// ---------------------------------------------------------------------------
// Continuum

/** Continuum fitting: on once Fit is pressed, then refitted whenever the spectrum changes. */
const cont = {
  on: false,
  /** @type {[number, number][]} wavelength ranges to fit, or none for all */
  regions: [],
  /** @type {ReturnType<typeof fitContinuum>|null} */
  fit: null,
  normalize: false,
  unit: /** @type {string|null} */ (null),
  error: '',
};

els.contMethod.value = settings.contMethod;
els.contLow.value = String(settings.contLow);
els.contHigh.value = String(settings.contHigh);
function syncContControls() {
  const m = settings.contMethod, spline = m === 'spline', lo = m === 'loess';
  els.contOrderLabel.textContent = lo ? 'Span' : spline ? 'Pieces' : 'Order';
  els.contOrder.min = lo ? '0.02' : spline ? '1' : '0';
  els.contOrder.max = lo ? '1' : spline ? '60' : '15';
  els.contOrder.step = lo ? '0.05' : '1';
  els.contOrder.title = lo ? 'The fraction of the points used in each local fit: larger is smoother' : '';
  els.contOrder.value = String(lo ? settings.contSpan : spline ? settings.contPieces : settings.contOrder);
  els.contDegreeField.hidden = !lo;
  els.contDegree.value = String(settings.contDegree);
  els.contRobustField.hidden = !lo;
  els.contRobust.checked = settings.contRobust;
}
syncContControls();

const isNormalized = () => cont.on && cont.normalize && !!cont.fit;

/** A spectrum divided by c (flux and errors). */
function divideBy(s, c) {
  const flux = Float64Array.from(s.flux, (v, i) => (c[i] > 0 ? v / c[i] : NaN));
  const error = s.error ? Float64Array.from(s.error, (v, i) => (c[i] > 0 ? v / c[i] : NaN)) : null;
  return { ...s, flux, error, fluxUnit: '', fluxLabel: 'Normalized flux', name: `${s.name} (normalized)` };
}

function contOptions() {
  return {
    method: settings.contMethod,
    order: settings.contMethod === 'spline' ? settings.contPieces : settings.contOrder,
    span: settings.contSpan, degree: settings.contDegree, robust: settings.contRobust,
    low: settings.contLow, high: settings.contHigh,
    regions: cont.regions.length ? cont.regions : undefined,
  };
}

function applyContinuum() {
  const s = state.smoothed;
  cont.fit = null;
  cont.error = '';
  if (cont.on && s) {
    const o = contOptions();
    const f = fitContinuum(s.wave, s.flux, o);
    const nUsed = f.used.filter(Boolean).length;
    const need = o.method === 'loess' ? o.degree + 3 : o.method === 'spline' ? o.order + 3 : o.order + 2;
    if (nUsed < need) cont.error = cont.regions.length ? 'Too few points in the regions for this fit: add regions or lower the order' : 'Too few points for this fit';
    else cont.fit = f;
  }
  state.spectrum = isNormalized() ? divideBy(s, cont.fit.continuum) : s;
}

function updateContinuumPanel() {
  els.contClear.disabled = !cont.on;
  els.contClearRegions.disabled = cont.regions.length === 0;
  els.contNormalize.disabled = !cont.fit;
  els.contNormalize.checked = cont.normalize;
  const info = [];
  if (cont.error) info.push(cont.error);
  else if (cont.fit) {
    const n = cont.fit.used.filter(Boolean).length;
    const o = contOptions();
    info.push(`${o.method === 'loess' ? `LOESS, span ${o.span}, degree ${o.degree}${o.robust ? ', robust' : ''}` : o.method === 'spline' ? `Spline, ${o.order} pieces` : `Polynomial, order ${o.order}`}: ${n} of ${cont.fit.used.length} points kept,`);
    info.push(`rms ${fmt(cont.fit.rms)}${state.smoothed?.fluxUnit ? ` ${state.smoothed.fluxUnit}` : ''}`);
  } else info.push('No continuum fitted');
  if (cont.regions.length) info.push(`${cont.regions.length} region${cont.regions.length > 1 ? 's' : ''} (${mode === 'regions' ? 'click one on the plot to remove it' : 'shown in green; click Continuum in the toolbar to change them'})`);
  els.contInfo.textContent = info.join('\n');
  els.contInfo.classList.toggle('warn', !!cont.error);
}

function onContChange(e) {
  const methodChanged = e?.target === els.contMethod;
  settings.contMethod = els.contMethod.value;
  const raw = Number(els.contOrder.value), v = Math.round(raw);
  if (Number.isFinite(v) && !methodChanged) {
    if (settings.contMethod === 'loess') { if (raw > 0) settings.contSpan = Math.max(0.02, Math.min(1, Math.round(raw * 1000) / 1000)); }
    else if (settings.contMethod === 'spline') settings.contPieces = Math.max(1, Math.min(60, v));
    else settings.contOrder = Math.max(0, Math.min(15, v));
  }
  settings.contLow = Math.max(0.5, Number(els.contLow.value) || 2);
  settings.contHigh = Math.max(0.5, Number(els.contHigh.value) || 3);
  saveSettings();
  syncContControls();
  if (cont.on) { applyContinuum(); refresh(true); }
}
els.contMethod.addEventListener('change', onContChange);
for (const el of [els.contOrder, els.contLow, els.contHigh]) el.addEventListener('change', onContChange);
els.contRobust.addEventListener('change', () => { settings.contRobust = els.contRobust.checked; saveSettings(); if (cont.on) { applyContinuum(); refresh(true); } updateContinuumPanel(); });
els.contDegree.addEventListener('change', () => { settings.contDegree = Number(els.contDegree.value) === 1 ? 1 : 2; saveSettings(); if (cont.on) { applyContinuum(); refresh(true); } updateContinuumPanel(); });

function fitContinuumNow() {
  if (!state.smoothed) return;
  cont.on = true;
  applyContinuum();
  refresh(true);
  if (cont.error) setStatus(cont.error, true);
  else setStatus('Continuum fitted; it follows the spectrum as you change it');
}
els.contFit.addEventListener('click', fitContinuumNow);
els.contClear.addEventListener('click', () => {
  cont.on = false; cont.normalize = false;
  applyContinuum();
  refresh(true);
  plot.fitY();
});
els.contClearRegions.addEventListener('click', () => {
  cont.regions = [];
  applyContinuum();
  refresh(true);
});
els.contNormalize.addEventListener('change', () => {
  cont.normalize = els.contNormalize.checked;
  applyContinuum();
  refresh(true);
  plot.fitY();
});

function addRegion(x0, x1) {
  // Merge with any region it overlaps
  let lo = x0, hi = x1;
  cont.regions = cont.regions.filter(([a, b]) => {
    if (b < lo || a > hi) return true;
    lo = Math.min(lo, a); hi = Math.max(hi, b);
    return false;
  });
  cont.regions.push([lo, hi]);
  cont.regions.sort((a, b) => a[0] - b[0]);
  cont.on = true; // marking regions means you want a continuum
  applyContinuum();
  refresh(true);
}

function removeRegionAt(x) {
  const n = cont.regions.length;
  cont.regions = cont.regions.filter(([a, b]) => x < a || x > b);
  if (cont.regions.length === n) return false;
  applyContinuum();
  refresh(true);
  return true;
}

// ---------------------------------------------------------------------------
// Line measurement

/**
 * @typedef {Object} LineRow
 * @property {string} spectrum   name of the spectrum it was measured on
 * @property {string} waveUnit  @property {string} fluxUnit
 * @property {boolean} normalized
 * @property {number} rest
 * @property {import('./measure.js').LineMeasurement} m
 * @property {Record<string, {wave: Float64Array, y: Float64Array}>} curves  each model's fit, for drawing
 */
/** @type {LineRow[]} */
let lineRows = [];
/** The row clicked in the Line measurements card, which Refit fits again (null: the latest line). */
let selectedRow = null;
let lineBatch = 0; // (the lines of one drag, the current spectrum's and, with Apply to all spectra, the others', share a batch)
/** Measurements made since the card was last copied or saved (asked about when leaving the page). */
let linesUnsaved = false;

/** The Rest λ choices: the lines in use (Edit lines…), and those added from an online list. */
const onlineRestLines = [];
function fillRestLines() {
  els.restLines.innerHTML = '';
  const have = new Set();
  for (const [w, name] of [...LINES, ...onlineRestLines]) {
    const v = String(+Number(w).toFixed(3));
    if (have.has(v)) continue;
    have.add(v);
    const o = document.createElement('option'); o.value = v; o.label = name; els.restLines.append(o);
  }
}
fillRestLines();
for (const [k, v] of Object.entries(FIT_MODELS)) els.lineModel.add(new Option(v, k));
els.lineModel.value = settings.lineModel;
const FIT_KEYS = Object.keys(FIT_MODELS).filter((k) => k !== 'none');
/** The models fitted to a new line: all of them, but three to five Gaussians only when one of them is chosen (each
 * starts from the fit with one fewer, so those are fitted first). */
const MANY_GAUSS = ['gauss3', 'gauss4', 'gauss5'];
const fitKeysFor = (model = settings.lineModel) => FIT_KEYS.filter((k) => !MANY_GAUSS.includes(k) || MANY_GAUSS.indexOf(k) <= MANY_GAUSS.indexOf(model));
/** The chosen model's fit of a measurement, or null (None, or a fit that failed). */
const fitOf = (m, model = settings.lineModel) => (model === 'none' ? null : m.fits?.[model] ?? null);
const modelName = (model = settings.lineModel) => FIT_MODELS[model] ?? model;

/** Whether marked continuum regions bound the lines measured. */
const regionsConstrain = () => cont.regions.length > 0 && !settings.lineIgnoreRegions;

/**
 * The continuum regions on either side of x: the nearest one ending below it
 * and the nearest one starting above it (either may be null), or null when x
 * is inside a region.
 */
function regionsAround(x) {
  let left = null, right = null;
  for (const r of cont.regions) {
    if (x >= r[0] && x <= r[1]) return null;
    if (r[1] < x) left = r;
    else if (!right) right = r;
  }
  return { left, right };
}

/** A straight continuum through the mean of the points in two regions, over the whole spectrum. */
function continuumThrough(s, left, right) {
  const mean = ([a, b]) => {
    let n = 0, w = 0, f = 0;
    for (let i = 0; i < s.wave.length; i++) if (s.wave[i] >= a && s.wave[i] <= b && Number.isFinite(s.flux[i])) { n++; w += s.wave[i]; f += s.flux[i]; }
    return n ? [w / n, f / n] : null;
  };
  const p = mean(left), q = mean(right);
  if (!p || !q || q[0] === p[0]) return null;
  return Float64Array.from(s.wave, (x) => p[1] + ((q[1] - p[1]) * (x - p[0])) / (q[0] - p[0]));
}

/** Measure a line from a drag (x0, x1), or from a click at x0 (x1 undefined). */
async function measure(x0, x1) {
  const s = state.spectrum;
  if (!s) return;
  let c = isNormalized() ? new Float64Array(s.flux.length).fill(1) : cont.fit?.continuum ?? null;
  let gap = null;
  if (regionsConstrain()) {
    // Keep the line between the continuum regions on either side of it
    const g = regionsAround(x1 === undefined ? x0 : (x0 + x1) / 2);
    if (!g) { setStatus('That is inside a continuum region: measure a line between regions, or tick Ignore continuum regions', true); return; }
    if (x1 === undefined) {
      if (!g.left || !g.right) { setStatus('Click between two continuum regions, or drag across the line', true); return; }
      x0 = g.left[1]; x1 = g.right[0];
    } else {
      if (g.left) x0 = Math.max(x0, g.left[1]);
      if (g.right) x1 = Math.min(x1, g.right[0]);
    }
    gap = g;
    if (!c && g.left && g.right) c = continuumThrough(s, g.left, g.right);
  } else if (x1 === undefined) return;
  const row = measureRow(s, c, x0, x1, isNormalized());
  if (!row) { setStatus('Too few points in that range: drag across more of the line', true); return; }
  row.batch = ++lineBatch;
  selectedRow = null; // (a new line is the one selected)
  lineRows.push(row);
  linesUnsaved = true;
  // Measure all spectra: the same range in each visible overlay, with a continuum through the same regions if any
  let others = 0, missed = 0;
  const todo = settings.lineMeasureAll ? state.overlays.filter((o) => o.visible !== false) : [];
  if (todo.length) {
    // One spectrum at a time, so the page stays responsive and the busy indicator moves
    renderLines();
    updatePlotExtras();
    for (const [k, o] of todo.entries()) {
      showBusy(`Measuring ${k + 2} of ${todo.length + 1}`, k + 2, todo.length + 1);
      await nextFrame();
      const p = processed(o), os = p.spectrum;
      if (os.waveUnit !== s.waveUnit) { missed++; continue; }
      // Its own fitted continuum when Apply to all spectra is ticked in CONTINUUM; else a straight one
      const oc = p.normalized ? new Float64Array(os.flux.length).fill(1) : p.fit ? p.fit.continuum
        : gap?.left && gap?.right ? continuumThrough(os, gap.left, gap.right) : null;
      const r = measureRow(os, oc, x0, x1, p.normalized);
      if (r) { r.batch = row.batch; lineRows.push(r); others++; } else missed++;
    }
    hideBusy();
  }
  renderLines();
  updatePlotExtras();
  const g = fitOf(row.m);
  setStatus(`${row.m.kind === 'emission' ? 'Emission' : 'Absorption'} line at ${fmt(g ? g.center : row.m.center)}${unitSuffix(s)}${settings.lineModel !== 'none' && !g ? ` (the ${modelName()} fit did not converge; direct values shown)` : ''}${others ? `; also measured in ${others} other spectr${others === 1 ? 'um' : 'a'}` : ''}${missed ? `; ${missed} could not be measured there` : ''}`);
}

/** The curve of each model fitted to a measured line (with its continuum), for the plot. */
function fitCurves(m) {
  const curves = {};
  const n = 300, wave = Float64Array.from({ length: n }, (_, i) => m.x0 + ((m.x1 - m.x0) * i) / (n - 1));
  for (const [k, f] of Object.entries(m.fits ?? {})) if (f) curves[k] = { wave, y: Float64Array.from(wave, (x) => m.contAt(x) + f.at(x)) };
  return curves;
}

/** Measure spectrum s between x0 and x1 (continuum c, or null for a line between the ends) as a row of the card. */
function measureRow(s, c, x0, x1, normalized) {
  const m = measureLine(s.wave, s.flux, s.error, c, x0, x1, { gaussian: true, models: fitKeysFor() });
  if (!m) return null;
  const curves = fitCurves(m);
  const rest = Number(els.lineRest.value);
  return { model: settings.lineModel, spectrum: s.name, waveUnit: s.waveUnit, fluxUnit: s.fluxUnit, normalized, hasErrors: !!s.error, rest: rest > 0 ? rest : NaN, z: redshift(), bc: baryFor(s), m, curves };
}

const unitSuffix = (s) => (s.waveUnit && s.waveUnit !== 'pixel' ? ` ${s.waveUnit}` : '');

/** W50 and W20 of a measured line (model-free, between the outermost crossings of 50% and 20% of its peak). */
function widthsText(m, unit) {
  const u = unit && unit !== 'pixel' ? ` ${unit}` : '';
  const w = (x) => (Number.isFinite(x?.width) ? `${fmt(x.width)}${u}` : '— (the line is cut off)');
  return m.w50 ? `\nW50 ${w(m.w50)}, W20 ${w(m.w20)}` : '';
}

/** Value and error, with digits to suit the error. */
function pm(v, e) {
  if (!Number.isFinite(v)) return ['—', ''];
  if (!(e > 0) || !Number.isFinite(e)) return [fmt(v), ''];
  const a = Math.max(Math.abs(v), e);
  if (a >= 1e6 || a < 1e-3) return [v.toExponential(3), `±${e.toExponential(1)}`];
  const d = Math.max(0, Math.min(6, 1 - Math.floor(Math.log10(e))));
  return [v.toFixed(d), `±${e.toFixed(d)}`];
}

/** The spectrum's name is shown with each line, and saved in the CSV, only while Apply to all spectra is in use. */
const lineNamesShown = () => settings.lineMeasureAll && !els.lineMeasureAll.disabled;
function syncLineNames() { els.lineTable.classList.toggle('no-spec', !lineNamesShown()); }

function renderLines() {
  syncLineNames();
  const tb = els.lineTable.tBodies[0];
  tb.innerHTML = '';
  const cur = state.spectrum?.name;
  const short = shortNamer([...new Set(lineRows.map((r) => r.spectrum))]);
  const sel = selectedLineRow();
  lineRows.forEach((r, k) => {
    // Each line keeps the model it was measured with; Fitting Model applies to the next lines and the latest one
    const model = r.model ?? settings.lineModel;
    const { m } = r, g = fitOf(m, model);
    const tr = document.createElement('tr');
    const num = document.createElement('td'); num.textContent = String(k + 1);
    const kind = document.createElement('td'); kind.textContent = m.kind === 'absorption' ? 'Abs' : 'Em'; kind.title = m.kind;
    const spec = document.createElement('td'); spec.className = 'spec-col'; spec.textContent = short(r.spectrum); spec.title = r.spectrum;
    if (r.spectrum !== cur) tr.className = 'other';
    else if (r === sel) tr.className = 'latest';
    tr.title = `${r.spectrum}\n${m.kind}, ${fmt(m.x0)} – ${fmt(m.x1)}${r.waveUnit !== 'pixel' ? ` ${r.waveUnit}` : ''}${Number.isFinite(r.rest) ? `\nRest λ ${fmt(r.rest)}${r.z ? `, velocity relative to z = ${r.z}` : ''}${Number.isFinite(r.bc) ? `, barycentric (${signed(r.bc)} km/s added)` : ''}` : ''}${g ? `\n${modelName(model)} fit${r.hasErrors ? `: χ²ᵣ ${fmt(g.chi2r)}` : ''}${g.notes.length ? `\n${g.notes.join('\n')}` : ''}` : model !== 'none' ? `\nThe ${modelName(model)} fit did not converge: direct values shown` : ''}${Number.isFinite(m.noise) ? `\nDirect errors estimated from the scatter of the data (noise ${fmt(m.noise)} per point)` : ''}${widthsText(m, r.waveUnit)}\nClick to select it (for Refit) and show it`;
    const cell = ([v, e]) => { const td = document.createElement('td'); td.textContent = v; if (e) { const sm = document.createElement('small'); sm.textContent = e; td.append(sm); } return td; };
    const center = g ? g.center : m.center;
    const v0 = Number.isFinite(r.rest) ? velocity(center, r.rest, r.z) : NaN;
    const vel = Number.isFinite(r.rest) ? pm(Number.isFinite(r.bc) ? baryVelocity(v0, r.bc) : v0, g ? (C_KMS * g.centerErr) / r.rest / (1 + (r.z || 0)) : NaN) : ['', ''];
    if (model !== 'none' && !g) tr.classList.add('nofit');
    tr.append(
      num, spec, kind,
      cell(g ? pm(g.center, g.centerErr) : [fmt(m.center), '']),
      cell(g ? pm(g.fwhm, g.fwhmErr) : [fmt(m.fwhm), '']),
      cell([fmt(m.continuum), '']),
      cell(g ? pm(g.flux, g.fluxErr) : pm(m.flux, m.fluxErr)),
      cell(g ? pm(g.ew, g.ewErr) : pm(m.ew, m.ewErr)),
      cell(vel),
    );
    // The fitting model and its parameters
    const fitTd = document.createElement('td');
    fitTd.className = 'fit-col';
    fitTd.textContent = model === 'none' ? 'None' : g ? modelName(model) : `${modelName(model)}: no fit`;
    if (g) {
      const sm = document.createElement('small');
      const parts = [...g.brief, ...(r.hasErrors && Number.isFinite(g.chi2r) ? [`χ²ᵣ ${fmt(g.chi2r)}`] : [])];
      if (Number.isFinite(m.w50?.width)) parts.push(`W50 ${fmt(m.w50.width)}${Number.isFinite(m.w20?.width) ? `, W20 ${fmt(m.w20.width)}` : ''}`);
      // A Double Gaussian lists each component on its own line
      if (g.components) for (const part of parts) { const s = document.createElement('small'); s.textContent = part; fitTd.append(s); }
      else { sm.textContent = parts.join(' · '); fitTd.append(sm); }
    }
    tr.append(fitTd);
    const del = document.createElement('button');
    del.className = 'btn icon remove-x'; del.type = 'button'; del.textContent = '×'; del.title = 'Delete this fit (row)'; del.setAttribute('aria-label', `Delete the fit of the line at ${fmt(center)}`);
    del.addEventListener('click', (e) => { e.stopPropagation(); lineRows.splice(k, 1); if (selectedRow === r) selectedRow = null; renderLines(); updatePlotExtras(); });
    const c6 = document.createElement('td'); c6.append(del); tr.append(c6);
    tr.addEventListener('click', () => {
      // Select it (for Refit), and show it
      if (selectedRow !== r) {
        selectedRow = r;
        for (const row of tb.rows) row.classList.remove('latest');
        if (!tr.classList.contains('other')) tr.classList.add('latest');
      }
      if (r.spectrum !== cur) return;
      const w = m.x1 - m.x0;
      plot.showRange(m.x0 - w, m.x1 + w);
    });
    tb.append(tr);
  });
  // In the sidebar the card stays shown, at the same size, even with no lines yet
  els.lineCard.hidden = !settings.lineInSidebar && (lineRows.length === 0 || !state.spectrum);
  els.lineCopy.disabled = els.lineSave.disabled = lineRows.length === 0;
  els.lineCard.classList.toggle('folded', settings.lineCardCollapsed && lineRows.length > 1);
  els.lineFold.textContent = settings.lineCardCollapsed ? '▸' : '▾';
  els.lineFold.setAttribute('aria-expanded', String(!settings.lineCardCollapsed));
  // In the sidebar the fold button keeps its place while there is nothing to fold, so the card keeps its size
  els.lineFold.hidden = lineRows.length < 2 && !settings.lineInSidebar;
  els.lineFold.style.visibility = lineRows.length < 2 ? 'hidden' : '';
  els.lineCardTitle.textContent = `Line measurements · ${lineRows.length} line${lineRows.length === 1 ? '' : 's'}`;
  els.lineCardTitle.title = `New lines: ${settings.lineModel === 'none' ? 'direct values (no fit)' : `${modelName()} fit`}`;
  // Units in the column headings, from the latest line
  const lu = lineRows.at(-1);
  if (lu) {
    const wu = lu.waveUnit === 'pixel' ? 'px' : lu.waveUnit, fu = lu.normalized ? '' : lu.fluxUnit;
    $('lineHCenter').textContent = `Center (${wu})`;
    $('lineHFwhm').textContent = `FWHM (${wu})`;
    $('lineHFlux').textContent = 'Flux';
    $('lineHCont').title = `The continuum flux at the line's center${fu ? `, in ${fu}` : ''}`;
    $('lineHFlux').title = `In ${fu ? `${fu} × ` : ''}${wu}; negative for absorption`;
    $('lineHEw').textContent = `EW (${wu})`;
    $('lineHEw').title = 'Equivalent width: positive for absorption, negative for emission';
  }
  els.lineTable.parentElement.scrollTop = els.lineTable.parentElement.scrollHeight;

  const last = lineRows.at(-1);
  const info = [];
  if (last) {
    const { m } = last;
    const fu = last.normalized ? '' : last.fluxUnit;
    const wu = last.waveUnit === 'pixel' ? 'px' : last.waveUnit;
    info.push(`Latest (#${lineRows.length}): ${m.kind}, continuum ${fmt(m.continuum)}${fu ? ` ${fu}` : ''}. Flux in ${fu ? `${fu} × ` : ''}${wu}; EW positive for absorption.${Number.isFinite(m.noise) && (last.model ?? settings.lineModel) === 'none' ? ' No errors in the file: the ± values are estimated from the scatter of the data.' : ''}`);
    const model = last.model ?? settings.lineModel;
    const g = fitOf(m, model);
    if (g?.notes.length) info.push(`${modelName(model)}: ${g.notes.join('; ')}`);
    if (!g && model !== 'none') info.push(`The ${modelName(model)} fit did not converge; direct values shown`);
  }
  els.lineInfo.textContent = info.join('\n');
}

// Refit (LINE MEASUREMENT): fit the selected line (clicked in the card; the latest line until one is), or all lines,
// again with the Fitting Model. Each new fit is a new row just below the rows of the same measurement, so the fits can
// be compared and the ones not wanted deleted with their ×; a model a measurement already has a row for is not added
// again. With Refit on model change ticked, choosing a model refits at once; else it applies to the lines measured next.
/** The row selected in the Line measurements card: the latest line unless another was clicked. */
function selectedLineRow() { return lineRows.includes(selectedRow) ? selectedRow : lineRows.at(-1) ?? null; }
function refitLines(scope = settings.lineRefitScope) {
  const model = settings.lineModel;
  if (!lineRows.length) { setStatus('Measure a line first: drag across it with Lines on', true); return; }
  if (model === 'none') { setStatus('Choose a Fitting Model to refit with', true); return; }
  const sel = selectedLineRow();
  // The measurements to refit: the selected one (with those of the other spectra measured in the same drag), or all
  const ms = [];
  for (const r of lineRows) {
    if (scope !== 'all' && !(r.m === sel.m || (sel.batch != null && r.batch === sel.batch))) continue;
    if (!ms.includes(r.m)) ms.push(r.m);
  }
  let added = 0, failed = 0, have = 0, newSel = null;
  for (const m of ms) {
    const rows = lineRows.filter((r) => r.m === m);
    if (rows.some((r) => r.model === model)) { have++; if (scope !== 'all' && rows[0].spectrum === sel.spectrum) newSel ??= rows.find((r) => r.model === model); continue; }
    const tpl = rows.at(-1);
    // (three to five Gaussians are fitted only once chosen)
    if (m.fitMore && !(model in (m.fits ?? {}))) m.fitMore(fitKeysFor(model));
    const row = { ...tpl, model, curves: fitCurves(m) };
    lineRows.splice(lineRows.indexOf(tpl) + 1, 0, row);
    added++;
    if (!fitOf(m, model)) failed++;
    if (scope !== 'all' && tpl.spectrum === sel.spectrum) newSel = row;
  }
  if (newSel) selectedRow = newSel;
  if (added) linesUnsaved = true;
  renderLines();
  updatePlotExtras();
  const what = scope === 'all' ? `${added} line${added === 1 ? '' : 's'}` : 'the selected line';
  if (!added) setStatus(`${scope === 'all' ? 'Every line' : 'The selected line'} already has a ${modelName(model)} fit`);
  else {
    const g = scope !== 'all' && newSel ? fitOf(newSel.m, model) : null;
    setStatus(`Fitted ${what} again with ${modelName(model)}${g ? (g.components ? `: ${g.components.length} components at ${g.components.map((c) => fmt(c.center)).join(', ')}` : ` at ${fmt(g.center)}`) : ''}${failed ? ` (${failed} did not converge; direct values shown)` : ''}${have ? `; ${have} already had one` : ''}. The earlier fits are kept above (× deletes a row).`, failed > 0 && failed === added);
  }
}
els.lineModel.addEventListener('change', () => {
  settings.lineModel = els.lineModel.value;
  saveSettings();
  if (settings.lineRefitAuto && settings.lineModel !== 'none' && lineRows.length) refitLines();
  else { renderLines(); updatePlotExtras(); }
});
$('lineRefitBtn').addEventListener('click', () => refitLines());
$('lineRefitScope').value = settings.lineRefitScope;
$('lineRefitScope').addEventListener('change', () => { settings.lineRefitScope = $('lineRefitScope').value; saveSettings(); });
$('lineRefitAuto').checked = settings.lineRefitAuto;
$('lineRefitAuto').addEventListener('change', () => { settings.lineRefitAuto = $('lineRefitAuto').checked; saveSettings(); });
els.lineFold.addEventListener('click', () => { settings.lineCardCollapsed = !settings.lineCardCollapsed; saveSettings(); renderLines(); });
/** The Line measurements card sits over the plot, or in the sidebar's Line measurement section. */
const lineCardHome = { parent: els.lineCard.parentNode, next: els.lineCard.nextSibling };
function placeLineCard() {
  const inSidebar = settings.lineInSidebar;
  if (inSidebar && els.lineCard.parentNode !== els.lineDock) els.lineDock.append(els.lineCard);
  else if (!inSidebar && els.lineCard.parentNode !== lineCardHome.parent) lineCardHome.parent.insertBefore(els.lineCard, lineCardHome.next);
  els.lineCard.classList.toggle('docked', inSidebar);
  cardMover?.applyCard(els.lineCard);
  els.lineInSidebar.checked = inSidebar;
  renderLines();
}
els.lineInSidebar.addEventListener('change', () => { settings.lineInSidebar = els.lineInSidebar.checked; saveSettings(); placeLineCard(); });
placeLineCard();
els.lineMeasureAll.checked = settings.lineMeasureAll;
els.lineMeasureAll.addEventListener('change', () => { settings.lineMeasureAll = els.lineMeasureAll.checked; saveSettings(); syncLineNames(); updatePlotExtras(); });
for (const f of [els.lineMeasureAllField, els.smoothAllField, els.contAllField]) { f.dataset.title = f.title; f.classList.add('disabled'); f.querySelector('input').disabled = true; }
els.smoothAll.checked = settings.smoothAll;
els.smoothAll.addEventListener('change', () => { settings.smoothAll = els.smoothAll.checked; saveSettings(); refresh(true); });
els.contAll.checked = settings.contAll;
els.contAll.addEventListener('change', () => { settings.contAll = els.contAll.checked; saveSettings(); refresh(true); });
els.lineClear.addEventListener('click', () => {
  const dlg = $('lineCloseDialog');
  const n = lineRows.length;
  $('lineCloseText').textContent = `${n === 1 ? 'The measurement' : `All ${n} measurements`} in the card will be removed. Copy or save ${n === 1 ? 'it' : 'them'} first to keep ${n === 1 ? 'it' : 'them'}.`;
  dlg.returnValue = '';
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    lineRows = []; linesUnsaved = false; renderLines(); updatePlotExtras(); setStatus('Closed the line measurements');
  }, { once: true });
  dlg.showModal();
});
els.lineCopy.addEventListener('click', () => {
  navigator.clipboard?.writeText(measurementsToCSV(lineRows, settings.lineModel, { heading: settings.csvHeading, names: lineNamesShown() }))
    .then(() => { linesUnsaved = false; setStatus(`Copied ${lineRows.length} measurement${lineRows.length > 1 ? 's' : ''} as CSV`); })
    .catch(() => setStatus('The browser would not let the page copy; use Save CSV', true));
});
els.lineSave.addEventListener('click', async () => {
  if (await download(new Blob([measurementsToCSV(lineRows, settings.lineModel, { heading: settings.csvHeading, names: lineNamesShown() })], { type: 'text/csv' }), safeFileName(`${state.raw?.name ?? 'spectrum'} lines`, 'csv'))) linesUnsaved = false;
});

/** Continuum, regions, measured windows and fits on the plot. */
/** The measured lines of one spectrum: a shaded range and the fitted profile (on `layer`, if not the current one). */
function lineMarksOn(name, normalized, spans, curves, layer) {
  const seen = new Set(spans.map((sp) => `${sp.x0},${sp.x1}`));
  for (const r of lineRows) {
    if (r.spectrum !== name || r.normalized !== normalized) continue;
    const k = `${r.m.x0},${r.m.x1}`;
    if (!seen.has(k)) { spans.push({ x0: r.m.x0, x1: r.m.x1, color: cssVar('--line-span', '#ffbe50'), alpha: 0.08 }); seen.add(k); }
    const fc = r.curves?.[r.model ?? settings.lineModel];
    if (fc) curves.push({ wave: fc.wave, y: fc.y, color: cssVar('--line-fit', '#5fe0c8'), width: 1.6, layer });
  }
}

function updatePlotExtras() {
  const s = state.spectrum;
  const spans = [], curves = [];
  if (s) {
    for (const [a, b] of cont.regions) spans.push({ x0: a, x1: b, color: cssVar('--region', '#5fe08a'), alpha: 0.12 });
    if (cont.fit && !isNormalized()) curves.push({ wave: s.wave, y: cont.fit.continuum, color: cssVar('--continuum', '#ff6fb5'), dash: [7, 4], width: 1.4 });
    if (isNormalized()) curves.push({ wave: [s.wave[0], s.wave[s.wave.length - 1]], y: [1, 1], color: cssVar('--continuum', '#ff6fb5'), dash: [7, 4], width: 1 });
    lineMarksOn(s.name, isNormalized(), spans, curves);
    markedFitCurves(s, curves);
    // Apply to all spectra: the lines measured on the overlays drawn on the plot (Overlay)
    if (settings.lineMeasureAll && !multiPanel() && settings.plotLayout !== 'single') {
      state.overlays.forEach((o, k) => {
        if (o.visible === false) return;
        const p = processed(o);
        lineMarksOn(p.spectrum.name, p.normalized, spans, curves, k + 1);
      });
    }
  }
  plot.spans = spans;
  plot.curves = curves;
  // … and in the panels of Stacked and Side by side
  for (const f of activeFollowers) {
    const p = processed(f.overlay), fs = [], fc = overlayContCurves(p);
    // Apply to all spectra in CONTINUUM: the regions, which every spectrum is fitted in, shown on each panel
    if (settings.contAll && f.overlay.spectrum.waveUnit === s?.waveUnit) for (const [a, b] of cont.regions) fs.push({ x0: a, x1: b, color: cssVar('--region', '#5fe08a'), alpha: 0.12 });
    if (settings.lineMeasureAll) lineMarksOn(p.spectrum.name, p.normalized, fs, fc);
    f.plot.spans = fs;
    f.plot.curves = fc;
    f.plot.draw();
  }
  plot.lineMarks = s ? expectedLineMarks(s) : [];
  applyAxis();
  queueStats();
}

// ---------------------------------------------------------------------------
// Redshift and expected lines

/** Line lists that can be marked on the plot: key → {label, lines: [λ (Å, air), name][]} */
const markLists = { common: { label: 'Common lines', lines: [] } };
/** Common lines: the lines in use (Edit lines…), their names without a trailing wavelength. */
const commonMarks = () => LINES.map(([w, n]) => [w, n.replace(/ \d+$/, '')]);
markLists.common.lines = commonMarks();
onLinesChanged(() => {
  markLists.common.lines = commonMarks();
  fillRestLines();
  if (els.lineMarkSet.value === 'common') updatePlotExtras();
});
initLineEditor({ confirm: (title, text, ok) => new Promise((res) => confirmFirst(title, text, ok, () => res(true), () => res(false))) });
loadLines();
$('editLinesBtn').addEventListener('click', openLineEditor);

function redshift() {
  const z = Number(els.lineZ.value);
  return Number.isFinite(z) && z > -1 ? z : 0;
}

/** Where the chosen lines fall at the redshift, in the plot's units. */
function expectedLineMarks(s) {
  const list = markLists[els.lineMarkSet.value];
  const toUnit = { 'Å': 1, nm: 0.1, 'µm': 1e-4 }[s.waveUnit];
  if (!list || !toUnit) return [];
  const z = redshift();
  return list.lines.map(([w, name]) => ({ x: w * (1 + z) * toUnit, label: name }));
}

function setRedshift(z, from = '') {
  els.lineZ.value = String(+z.toPrecision(7));
  els.lineZ.title = `Redshift${from ? ` (from ${from})` : ''}: velocities are measured relative to it, and marked lines are shifted by it`;
  if (!els.lineMarkSet.value) els.lineMarkSet.value = 'common';
  renderLines();
  updatePlotExtras();
}

function setMarkList(label, lines) {
  markLists.online = { label, lines };
  let opt = [...els.lineMarkSet.options].find((o) => o.value === 'online');
  if (!opt) { opt = new Option(label, 'online'); els.lineMarkSet.add(opt); }
  opt.textContent = label;
  els.lineMarkSet.value = 'online';
  updatePlotExtras();
}

function addRestLines(lines) {
  onlineRestLines.push(...lines);
  fillRestLines();
}

// ---------------------------------------------------------------------------
// Fit marked lines (as Mira MX's Line fit): the marked lines in the part shown, fitted together

/** The latest fit: {fit, spectrum (name), waveUnit, fluxUnit, z, x0, x1}, drawn on the plot while it is the current spectrum's. */
let markedFit = null;
const TO_ANGSTROM = { 'Å': 1, nm: 10, 'µm': 1e4 };

function runMarkedFit() {
  const s = state.spectrum, dlg = $('markedFitDialog');
  if (!s) { setStatus('Open a spectrum first', true); return; }
  const list = markLists[els.lineMarkSet.value];
  const toRest = TO_ANGSTROM[s.waveUnit];
  if (!toRest) { setStatus('Fit marked lines needs wavelengths in Å, nm or µm', true); return; }
  if (!list) { setStatus('Choose the lines to mark first (Mark lines), then zoom to the lines to fit', true); return; }
  const { x0, x1 } = plot.view;
  let k0 = -1, k1 = -1;
  for (let k = 0; k < s.wave.length; k++) if (s.wave[k] >= Math.min(x0, x1) && s.wave[k] <= Math.max(x0, x1)) { if (k0 < 0) k0 = k; k1 = k; }
  const z = redshift();
  const fit = fitMarkedLines(s.wave, s.flux, { lines: (els.lineMarkSet.value === 'common' ? LINES : list.lines).map(([rest, name]) => ({ name, rest })), toRest, z, k0: Math.max(0, k0), k1, order: 1, tied: $('markedFitTied').checked });
  if (!fit.ok) { setStatus(fit.message, true); if (!dlg.open) return; }
  markedFit = fit.ok ? { fit, spectrum: s.name, waveUnit: s.waveUnit, fluxUnit: s.fluxUnit, z } : null;
  renderMarkedFit(fit);
  if (fit.ok) {
    if (!dlg.open) dlg.show();
    setStatus(`Fitted ${fit.lines.length} marked line${fit.lines.length === 1 ? '' : 's'}${fit.tied ? `: v ${pm(fit.v, fit.err.v).join(' ')} km/s, FWHM ${pm(fit.fwhm, fit.err.fwhm).join(' ')} km/s` : ''}`);
  }
  updatePlotExtras();
}

function renderMarkedFit(fit) {
  const tb = $('markedFitTable').tBodies[0];
  tb.innerHTML = '';
  const s = state.spectrum, wu = s?.waveUnit && s.waveUnit !== 'pixel' ? s.waveUnit : '';
  $('markedFitSub').textContent = fit.ok ? `${s?.name ?? ''} · ${fit.tied ? 'tied' : 'untied'} · z = ${markedFit?.z ?? 0}` : '';
  $('markedFitCopy').disabled = $('markedFitClear').disabled = !fit.ok;
  if (!fit.ok) { $('markedFitNote').textContent = fit.message; return; }
  const cell = (tr, [v, e]) => { const td = document.createElement('td'); td.textContent = v; if (e) { const sm = document.createElement('small'); sm.textContent = e; td.append(sm); } tr.append(td); };
  for (const o of fit.lines) {
    const tr = document.createElement('tr');
    cell(tr, [o.name, '']);
    cell(tr, [fmt(o.rest), '']);
    cell(tr, pm(o.v, o.err.v));
    cell(tr, pm(o.fwhm, o.err.fwhm));
    cell(tr, pm(o.center, o.err.center));
    cell(tr, pm(o.peak, o.err.peak));
    cell(tr, pm(o.flux, o.err.flux));
    cell(tr, [Number.isFinite(o.ratio) ? o.ratio.toFixed(3) : '—', '']);
    tb.append(tr);
  }
  const skipped = fit.skipped.length ? ` Not fitted (outside the part shown): ${fit.skipped.slice(0, 8).map((l) => l.name).join(', ')}${fit.skipped.length > 8 ? '…' : ''}.` : '';
  $('markedFitNote').textContent = `${fit.lines.length} line${fit.lines.length === 1 ? '' : 's'} fitted together on a straight-line baseline, ${fit.iterations} iterations, rms ${fmt(fit.rms)}${s?.fluxUnit ? ` ${s.fluxUnit}` : ''}. Velocities relative to z = ${markedFit?.z ?? 0}; center in ${wu || 'pixels'}; flux = peak integrated over wavelength${s?.fluxUnit && wu ? ` (${s.fluxUnit} × ${wu})` : ''}; ratio to the strongest line.${skipped}`;
}

/** The fit's curves for the plot: the whole model, and each line's Gaussian alone when there are several. */
function markedFitCurves(s, curves) {
  if (!markedFit || !s || markedFit.spectrum !== s.name) return;
  const { fit } = markedFit, n = 600;
  const w0 = Math.min(...fit.lines.map((o) => o.center)) - 4 * Math.max(...fit.lines.map((o) => o.center * o.sigma / C_KMS));
  const w1 = Math.max(...fit.lines.map((o) => o.center)) + 4 * Math.max(...fit.lines.map((o) => o.center * o.sigma / C_KMS));
  const wave = Float64Array.from({ length: n }, (_, i) => w0 + ((w1 - w0) * i) / (n - 1));
  curves.push({ wave, y: Float64Array.from(wave, (w) => fit.at(w)), color: cssVar('--marked-fit', '#c4a5ff'), width: 1.6 });
  if (fit.lines.length > 1) fit.lines.forEach((_, l) => curves.push({ wave, y: Float64Array.from(wave, (w) => fit.at(w, l)), color: cssVar('--marked-fit', '#c4a5ff'), width: 1, dash: [3, 3] }));
}

$('markedFitBtn').addEventListener('click', runMarkedFit);
$('markedFitAgain').addEventListener('click', runMarkedFit);
$('markedFitTied').addEventListener('change', () => { if ($('markedFitDialog').open) runMarkedFit(); });
$('markedFitClear').addEventListener('click', () => { markedFit = null; renderMarkedFit({ ok: false, message: 'Cleared.' }); updatePlotExtras(); });
// Delete fits…: the lines measured and the fit of the marked lines, after asking
$('lineDeleteFits').addEventListener('click', () => {
  const n = lineRows.length;
  if (!n && !markedFit) { setStatus('There are no fits to delete'); return; }
  const what = [n ? `${n === 1 ? 'the line measured' : `all ${n} lines measured`} (the Line measurements card)` : '', markedFit ? `the fit of ${markedFit.fit.lines.length} marked line${markedFit.fit.lines.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  confirmFirst('Delete the fits?', `This deletes ${what}, and takes their curves off the plot. It cannot be undone${n ? ': copy or save the measurements first to keep them' : ''}.`, 'Delete', () => {
    lineRows = []; linesUnsaved = false;
    markedFit = null;
    if ($('markedFitDialog').open) $('markedFitDialog').close();
    renderLines(); updatePlotExtras();
    setStatus('Deleted the fits');
  });
});
$('markedFitCopy').addEventListener('click', () => {
  if (!markedFit) return;
  navigator.clipboard?.writeText(markedFitCsv(markedFit.fit, markedFit))
    .then(() => setStatus(`Copied the fit of ${markedFit.fit.lines.length} lines as CSV`))
    .catch(() => setStatus('The browser would not let the page copy', true));
});

els.lineZ.addEventListener('input', () => { renderLines(); updatePlotExtras(); });
els.lineMarkSet.addEventListener('change', updatePlotExtras);

// ---------------------------------------------------------------------------
// Display

for (const [k, v] of Object.entries(LINE_STYLES)) els.lineStyle.add(new Option(v, k));
/**
 * The spectra's Plot style (from Mira MX's Plot style window): the line (joined, stepped or none, its thickness, filled
 * below), the symbols, and the error band. DISPLAY's Draw as and Error band are the same settings, in short.
 */
function setPlotStyle(st, { save = true } = {}) {
  const style = normalizeStyle(st, SPECTRUM_STYLE_DEFAULT);
  settings.plotStyle = style;
  settings.showErrors = style.errors;
  for (const p of [plot, ...activeFollowers.map((f) => f.plot)]) { p.plotStyle = style; p.showErrors = style.errors; }
  settings.lineStyle = plot.style;
  els.lineStyle.value = plot.style;
  els.showErrors.checked = style.errors;
  if (save) saveSettings();
  for (const f of activeFollowers) f.plot.draw();
  plot.draw();
}
setPlotStyle(settings.plotStyle ?? { ...SPECTRUM_STYLE_DEFAULT, line: settings.lineStyle === 'points' ? 'none' : settings.lineStyle, symbol: settings.lineStyle === 'points' ? 'square' : 'none', errors: settings.showErrors }, { save: false });
els.lineStyle.addEventListener('change', () => { plot.style = els.lineStyle.value; setPlotStyle(plot.plotStyle); });
els.showErrors.addEventListener('change', () => setPlotStyle({ ...plot.plotStyle, errors: els.showErrors.checked }));

let plotStyleDlg = null;
$('plotStyleBtn').addEventListener('click', () => {
  plotStyleDlg ??= initPlotStyleDialog({ white: () => settings.graphWhite, useForAll: (st) => setPlotStyle(st) });
  plotStyleDlg.open({
    title: 'The spectra', defaults: SPECTRUM_STYLE_DEFAULT, caps: { line: true, lineType: true, fill: true, symbols: true, errors: true },
    note: 'The current spectrum is drawn a little thicker than the overlays. Draw as and Error band in DISPLAY are the same choices.',
    get: () => plot.plotStyle, set: (st) => setPlotStyle(st), only: true,
  });
});
document.addEventListener('change', (e) => {
  if (e.target instanceof HTMLInputElement && e.target.classList.contains('graph-white')) { settings.graphWhite = e.target.checked; saveSettings(); }
});

// ---------------------------------------------------------------------------
// Overlays

function renderLayerList() {
  queueMicrotask(() => { fillKwControls(); drawKw(); specTools?.update(); });
  const scrolled = els.layerList.scrollTop; // keep a long list where it was
  els.layerList.innerHTML = '';
  const list = spectraList();
  const short = shortNamer(list.map((e) => (e === CURRENT ? state.spectrum?.name : e.spectrum.name)));
  list.forEach((entry, k) => {
    const o = entry === CURRENT ? { spectrum: state.spectrum, color: CURRENT_COLOR, visible: true, current: true } : entry;
    const li = document.createElement('li');
    if (o.current) li.className = 'current';
    li.dataset.index = String(k);
    // Reorder, as in Mira MX's IMAGES list: drag the row by its name, or Alt+↑/↓ on the name
    if (list.length > 1) {
      li.draggable = true;
      li.addEventListener('dragstart', (e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-mira-spectrum', String(k));
        li.classList.add('dragging');
      });
      li.addEventListener('dragend', () => { li.classList.remove('dragging'); clearDropMarks(); });
    }
    li.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('application/x-mira-spectrum')) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      const r = li.getBoundingClientRect(), below = e.clientY > r.top + r.height / 2;
      clearDropMarks();
      li.classList.add(below ? 'drop-below' : 'drop-above');
    });
    li.addEventListener('drop', (e) => {
      const from = Number(e.dataTransfer.getData('application/x-mira-spectrum'));
      if (!Number.isInteger(from)) return;
      e.preventDefault(); e.stopPropagation();
      const r = li.getBoundingClientRect(), below = e.clientY > r.top + r.height / 2;
      let to = k + (below ? 1 : 0);
      if (from < to) to--;
      clearDropMarks();
      moveInList(from, to);
    });
    const color = document.createElement('input');
    color.type = 'color'; color.value = o.color; color.title = monoSpectra() ? 'Line color (Settings › Spectrum colors draws every spectrum in black or white; this color comes back with Each its own color)' : 'Line color'; color.disabled = !!o.current;
    color.addEventListener('input', () => { o.color = color.value; refresh(true); });
    const vis = document.createElement('input');
    vis.type = 'checkbox'; vis.checked = o.visible !== false; vis.title = 'Show on the plot'; vis.disabled = !!o.current;
    vis.addEventListener('change', () => { o.visible = vis.checked; refresh(true); });
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = short(o.spectrum.name);
    name.title = o.spectrum.name;
    if (o.current) { const sm = document.createElement('small'); sm.textContent = ' (current)'; name.append(sm); }
    else {
      name.classList.add('pick');
      name.title = `${o.spectrum.name}\nClick to make it the current spectrum; drag to move it up or down`;
      name.addEventListener('click', () => makeCurrent(o));
    }
    name.tabIndex = 0;
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !o.current) { e.preventDefault(); makeCurrent(o); return; }
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault(); e.stopPropagation();
      const to = k + (e.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= list.length) return;
      moveInList(k, to);
      els.layerList.querySelector(`li[data-index="${to}"] .layer-name`)?.focus();
    });
    li.append(color, vis, name);
    // Changed and not saved as shown: a dot after the name
    const st = shownState(entry);
    if (st && isChanged(st)) {
      const dot = document.createElement('span');
      dot.className = 'unsaved-dot';
      dot.textContent = '●';
      dot.title = `Changes not saved: ${listWords(st.words)}. Save it with Save › Spectrum as FITS (when current) or Merge FITS to keep it as shown.`;
      dot.setAttribute('aria-label', 'Changes not saved');
      name.append(dot);
    }
    if (!o.current) {
      const del = document.createElement('button');
      del.className = 'btn icon remove-x'; del.type = 'button'; del.textContent = '×'; del.title = 'Remove from the plot'; del.setAttribute('aria-label', `Remove ${o.spectrum.name}`);
      del.addEventListener('click', async () => { if (await okToDrop([o], 'Remove')) { setSpectraList(spectraList().filter((e) => e !== o)); refresh(true); } });
      li.append(del);
    } else {
      const del = document.createElement('button');
      del.className = 'btn icon remove-x'; del.type = 'button'; del.textContent = '×';
      del.title = state.fits && state.source ? 'Close this spectrum: it leaves the plot and the Spectrum list' : 'Close this spectrum';
      del.setAttribute('aria-label', `Close ${o.spectrum.name}`);
      del.addEventListener('click', async () => { if (await okToDrop([CURRENT], 'Close')) closeCurrent(); });
      li.append(del);
    }
    els.layerList.append(li);
  });
  els.clearOverlaysBtn.disabled = state.overlays.length === 0;
  // Apply to all spectra: dimmed while there is only one spectrum
  const one = state.overlays.length === 0;
  for (const [f, i] of [[els.lineMeasureAllField, els.lineMeasureAll], [els.smoothAllField, els.smoothAll], [els.contAllField, els.contAll]]) {
    i.disabled = one;
    f.classList.toggle('disabled', one);
    f.title = one ? 'Open or add more spectra to use this' : f.dataset.title ?? f.title;
  }
  syncLineNames();
  els.layerList.scrollTop = scrolled;
}

function clearDropMarks() {
  for (const li of els.layerList.querySelectorAll('.drop-above, .drop-below')) li.classList.remove('drop-above', 'drop-below');
}

function pinCurrent() {
  if (!state.spectrum) return;
  const words = shownState(CURRENT)?.words ?? [];
  addOverlay({ ...state.spectrum }, currentOrigin());
  const pinned = state.overlays[state.overlays.length - 1];
  if (pinned) pinned.pinnedWords = words.filter((w) => w === 'smoothed' || w === 'normalized');
  setStatus(`Pinned ${state.spectrum.name}; choose another spectrum to compare`);
}

els.pinBtn.addEventListener('click', pinCurrent);
els.clearOverlaysBtn.addEventListener('click', async () => { if (await okToDrop(state.overlays, 'Remove')) { state.overlays = []; state.currentAt = 0; refresh(true); } });
els.normalize.addEventListener('change', () => { refresh(true); plot.fit(); });
els.offsetStep.addEventListener('change', () => { refresh(true); plot.fit(); });
els.overlayInput2.addEventListener('change', () => { addOverlayFiles([...els.overlayInput2.files]); els.overlayInput2.value = ''; });

// ---------------------------------------------------------------------------
// Long-slit extraction

/** Extraction settings for the current frame. */
const ex = {
  center: 0, traceOrder: 2, lower: 5, upper: 5,
  sky: 'median', skyInner: 10, skyOuter: 30, method: 'sum',
  gain: 1, readNoise: 0, bias: 0,
  whole: false, // whole slit, no sky (arc lamps)
  trace: null, // last trace
  sky1d: null, // last subtracted sky spectrum
};

/**
 * Extract a frame with the settings `o`, as a spectrum (in the frame's own
 * wavelength scale; calibration is applied afterwards).
 */
function extractFrame(f, src, o, fileName) {
  const nS = nSpatOf(f);
  let trace, opts;
  if (o.whole) {
    trace = flatTrace(f, (nS - 1) / 2);
    opts = { lower: nS / 2, upper: nS / 2, sky: 'none', method: 'sum', gain: o.gain, readNoise: o.readNoise, bias: o.bias };
  } else {
    const hw = Math.max(2, Math.min(15, Math.ceil(Math.max(o.lower, o.upper))));
    trace = o.traceOrder > 0
      ? traceSpectrum(f, { center: o.center, halfWidth: hw, search: Math.max(8, o.lower + o.upper), order: o.traceOrder })
      : flatTrace(f, o.center);
    opts = { lower: o.lower, upper: o.upper, sky: o.sky, skyInner: o.skyInner, skyOuter: o.skyOuter, method: o.method, gain: o.gain, readNoise: o.readNoise, bias: o.bias };
  }
  // The errors from the frame's variance image when it has one (not after rectifying, which resamples the pixels)
  if (f.variance && !f.rectified) opts.variance = f.variance;
  const r = extractSpectrum(f, trace.center, opts);
  const object = String(f.header?.get('OBJECT') ?? '').trim() || fileName;
  const c0 = trace.center[Math.floor(trace.center.length / 2)];
  const what = o.whole ? 'whole slit' : `row ${(c0 + 1).toFixed(1)}, −${o.lower}/+${o.upper}`;
  const spectrum = {
    name: `${object} [${what}]`,
    wave: f.wave.values, flux: r.flux, error: r.error,
    waveUnit: f.wave.unit, waveLabel: f.wave.label,
    fluxUnit: String(f.header?.get('BUNIT') ?? '').trim(), scale: f.wave.scale,
    header: f.header, source: src,
    // Where it lies along the slit, column by column (for a long-slit wavelength solution)
    slitCenter: o.whole ? null : trace.center, nSpat: nS,
    description: `${f.wave.description}; ${o.whole ? 'sum of the whole slit' : `${opts.method === 'optimal' ? 'optimal' : 'summed'}, sky ${opts.sky}`}${r.fromVariance ? '; errors from the variance image' : ''}`,
    errorsFromVariance: r.fromVariance,
  };
  const sky = opts.sky === 'none' ? null : { ...spectrum, name: `${object} [sky]`, flux: r.sky, error: null };
  return { spectrum, trace, sky, rejected: r.rejected, opts, fromVariance: r.fromVariance };
}

/** Put the extraction settings into the panel. */
function showExtractSettings() {
  els.exCenter.value = (ex.center + 1).toFixed(1);
  els.exTrace.value = String(ex.traceOrder);
  els.exLower.value = String(ex.lower);
  els.exUpper.value = String(ex.upper);
  els.exSky.value = ex.sky;
  els.exSkyInner.value = String(ex.skyInner);
  els.exSkyOuter.value = String(ex.skyOuter);
  for (const b of els.exMethod.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.value === ex.method));
  els.exGain.value = String(ex.gain);
  els.exRN.value = String(ex.readNoise);
  els.exBias.value = String(ex.bias);
}

/** Read the panel into the settings. */
function readExtractSettings() {
  const num = (el, fallback) => { const v = Number(el.value); return Number.isFinite(v) ? v : fallback; };
  ex.center = num(els.exCenter, ex.center + 1) - 1;
  ex.traceOrder = Number(els.exTrace.value);
  ex.lower = Math.max(0.5, num(els.exLower, ex.lower));
  ex.upper = Math.max(0.5, num(els.exUpper, ex.upper));
  ex.sky = els.exSky.value;
  ex.skyInner = Math.max(0, num(els.exSkyInner, ex.skyInner));
  ex.skyOuter = Math.max(ex.skyInner + 1, num(els.exSkyOuter, ex.skyOuter));
  ex.gain = Math.max(0.001, num(els.exGain, ex.gain));
  ex.readNoise = Math.max(0, num(els.exRN, ex.readNoise));
  ex.bias = num(els.exBias, ex.bias);
}

/** Start values for a newly opened frame. */
function initExtraction(f) {
  Object.assign(ex, detectorFromHeader(f.header));
  const arc = /comp|arc|lamp/i.test(String(f.header.get('IMAGETYP') ?? f.header.get('OBSTYPE') ?? ''));
  ex.whole = arc;
  const ap = quickAperture(spatialProfile(f));
  ex.center = ap.peak;
}

// ---------------------------------------------------------------------------
// Rectifying a long-slit frame with the wavelength solution from along the slit

// ---------------------------------------------------------------------------
// Cosmic rays in a 2-D frame (L.A.Cosmic, from Mira MX): removed before the
// spectrum is extracted, when Remove cosmic rays from the frame is ticked

/** The L.A.Cosmic settings for a frame with this header: gain and read noise typed, else from the header, else 1 and 5. */
function crOptions(header, data) {
  const n = headerNoise(header);
  const gain = settings.crGain > 0 ? settings.crGain : n.gain ?? 1;
  const readNoise = settings.crReadNoise > 0 ? settings.crReadNoise : n.readNoise ?? 5;
  return {
    sigClip: settings.crSigClip, objLim: settings.crObjLim, sigFrac: settings.crSigFrac, iterations: settings.crIterations,
    gain, readNoise, saturation: data ? saturationLevel(header, data) : null,
    from: { gain: settings.crGain > 0 ? 'typed' : n.gain ? 'the header' : 'the default', readNoise: settings.crReadNoise > 0 ? 'typed' : n.readNoise ? 'the header' : 'the default' },
  };
}

/** A frame cleaned of cosmic rays (not kept: for overlays added from 2-D files), or the frame itself when the tool is off or compares frames. */
function cleanFrame(raw) {
  if (!settings.crOn || !raw || settings.crMethod === 'compare') return raw;
  const r = laCosmic(raw.data, raw.width, raw.height, crOptions(raw.header, raw.data));
  return { ...raw, data: r.data, cosmic: r };
}

let crCache = null;
/** The current frame cleaned of cosmic rays (kept until the frame or the settings change), or the frame itself when the tool is off. */
function cleanedFrame(raw) {
  if (!settings.crOn || !raw) return raw;
  if (settings.crMethod === 'compare') return comparedFrame(raw);
  const o = crOptions(raw.header, raw.data);
  const key = JSON.stringify(o);
  if (crCache?.raw !== raw || crCache.key !== key) {
    const t0 = performance.now();
    const r = laCosmic(raw.data, raw.width, raw.height, o);
    crCache = { raw, key, opts: o, result: r, ms: performance.now() - t0, frame: { ...raw, data: r.data, cosmic: r } };
  }
  return crCache.frame;
}

// Compare frames (Newberry 2012; from Mira MX's cosmic.js): the frame compared pixel by pixel with
// other exposures of the same target, each calibrated and repaired as the frame is.
const crCmp = { frames: [], version: 0, job: null, error: '' };

/** A sample of a frame's values: its sky level (clipped median) and noise (1.4826 × MAD). */
function skyOf(data) {
  const step = Math.max(1, Math.floor(data.length / 40000)), v = [];
  for (let i = 0; i < data.length; i += step) if (Number.isFinite(data[i])) v.push(data[i]);
  const m = clippedMedian(v);
  const dev = v.map((x) => Math.abs(x - m)).sort((p, q) => p - q);
  return { median: m, sigma: 1.4826 * (dev[dev.length >> 1] ?? 0) };
}

/** The frame cleaned by comparing it with the other exposures (kept); the frame itself while that is being worked out, or when it can't be. */
function comparedFrame(raw) {
  const o = { ...crOptions(raw.header, raw.data), sigma: settings.crCmpSigma, tolerance: settings.crTolerance, cycles: settings.crCycles, method: 'compare' };
  const key = `${JSON.stringify(o)}|${crCmp.version}`;
  if (crCache?.raw === raw && crCache.key === key) return crCache.frame;
  const others = crCmp.frames.map((f) => repairFrame(calibrateOther(f)));
  crCmp.error = others.length < 2 ? 'Choose two or more other exposures of the same target to compare the frame with.'
    : others.some((f) => f.width !== raw.width || f.height !== raw.height) ? `The other exposures must all be ${raw.width} × ${raw.height}, as the frame is.` : '';
  if (crCmp.error) return raw;
  if (crCmp.job?.key !== key) {
    const job = { key };
    crCmp.job = job;
    const images = [raw, ...others], W = raw.width, H = raw.height, t0 = performance.now();
    const centre = (d) => { const v = []; for (let y = Math.floor(H * 0.3); y < Math.ceil(H * 0.7); y++) for (let x = Math.floor(W * 0.45); x < Math.ceil(W * 0.55); x++) v.push(d[y * W + x]); return clippedMedian(v); };
    const a = scaleFactors(images.map((f) => centre(f.data))), b = a.map(() => 0);
    const skies = images.map((f) => skyOf(f.data));
    const out = new (raw.data instanceof Float64Array ? Float64Array : Float32Array)(W * H), mask = new Uint8Array(W * H);
    compareCosmic(images.map((f) => arraySource(f.data, W, H)), {
      a, b, sky: a[0] * skies[0].median, skyNoise: skies.map((g, k) => a[k] * g.sigma), gain: o.gain, sigma: o.sigma, tolerance: o.tolerance, cycles: o.cycles,
      onStrip: (k, y0, rows, m) => { if (k === 0) { out.set(rows, y0 * W); mask.set(m, y0 * W); } },
      canceled: () => crCmp.job !== job,
    }).then((res) => {
      if (crCmp.job !== job) return;
      crCmp.job = null;
      const r = { data: out, mask, pixels: res.pixels[0], groups: countGroups(mask, W, H), others: res.pixels.slice(1), n: images.length };
      crCache = { raw, key, opts: o, result: r, ms: performance.now() - t0, frame: { ...raw, data: out, cosmic: r } };
      syncCosmic();
    }).catch((err) => { if (crCmp.job === job) { crCmp.job = null; crCmp.error = err.message; renderCosmic(); } });
  }
  return raw;
}

/** The other exposures listed. */
function renderCompareList() {
  const list = $('crCmpList'), f = state.frameRaw;
  list.innerHTML = '';
  const row = (letter, text) => { const li = document.createElement('li'); li.innerHTML = '<b></b><span></span>'; li.firstChild.textContent = letter; li.lastChild.textContent = text; li.lastChild.title = text; list.append(li); };
  if (f) row('1', `${state.fileName} (the frame)`);
  crCmp.frames.forEach((g, i) => row(String(i + 2), `${g.name}${f && (g.width !== f.width || g.height !== f.height) ? ` — ${g.width} × ${g.height}, not the frame's size` : ''}`));
  $('crCmpClear').disabled = !crCmp.frames.length;
}
$('crCmpAdd').addEventListener('click', async () => {
  let files;
  try { files = await pickFitsFiles('Choose other exposures of the same target'); } catch (err) { setStatus(err.message, true); return; }
  if (!files.length) return;
  try {
    for (const file of files) { if (crCmp.frames.length >= 30) break; crCmp.frames.push(await readFrameFile(file)); }
  } catch (err) { setStatus(`Could not add the exposure: ${err.message}`, true); }
  crCmp.version++; syncCosmic();
});
$('crCmpClear').addEventListener('click', () => { crCmp.frames = []; crCmp.version++; syncCosmic(); });
$('crMethod').addEventListener('change', () => { settings.crMethod = $('crMethod').value; saveSettings(); syncCosmic(); });

/** After a change to the settings: clean the frame again (or show it as read), extract again, and say what was found. */
function syncCosmic() {
  if (state.frameRaw) {
    const f = frameForView();
    if (f !== state.frame) {
      state.frame = f;
      state.viewFrame = arcRectFrame() ?? f;
      frameView.setFrame(state.viewFrame);
      runExtraction(true);
      if (state.spectrum) plot.fitY(); // spikes gone (or back): the flux axis fits again
    }
  }
  renderCosmic();  renderArith(); renderPixelMask();
}

/** The note under the settings, the circles on the frame, and the Save buttons. */
function renderCosmic() {
  for (const el of document.querySelectorAll('[data-crm]')) el.hidden = el.dataset.crm !== settings.crMethod;
  renderCompareList();
  const raw = preCosmicFrame();
  const cmp = settings.crMethod === 'compare';
  const c = settings.crOn && raw && crCache?.raw === raw && (crCache.opts.method === 'compare') === cmp ? crCache : null;
  els.crSave.disabled = els.crSaveMask.disabled = !c?.result.pixels;
  if (!raw) { frameView.setCosmicMarks(null); return; }
  if (!settings.crOn) {
    els.crNote.textContent = 'Off: the frame is used as read.';
    frameView.setCosmicMarks(null);
    return;
  }
  if (cmp && (!c || crCmp.error || crCmp.job)) {
    els.crNote.textContent = crCmp.error || (crCmp.job ? `Comparing the frame with ${crCmp.frames.length} other exposure${crCmp.frames.length === 1 ? '' : 's'}…` : '');
    if (crCmp.error || !c) { frameView.setCosmicMarks(null); return; }
  }
  if (!c) return;
  const r = c.result, o = c.opts;
  if (cmp) {
    els.crNote.textContent = (r.pixels ? `Removed ${r.groups} cosmic ray${r.groups === 1 ? '' : 's'} (${r.pixels} pixel${r.pixels === 1 ? '' : 's'})` : 'No cosmic rays found')
      + ` by comparing ${r.n} frames (the others had ${r.others.join(', ')} pixel${r.others.length === 1 && r.others[0] === 1 ? '' : 's'} hit). Gain ${fmt(o.gain)} e⁻/ADU (${o.from.gain}); ${Math.round(c.ms)} ms.`;
  } else {
  const sat = r.saturatedStars ? ` ${r.saturatedStars} saturated area${r.saturatedStars === 1 ? '' : 's'} left alone.` : '';
  els.crNote.textContent = (r.pixels
    ? `Removed ${r.groups} cosmic ray${r.groups === 1 ? '' : 's'} (${r.pixels} pixel${r.pixels === 1 ? '' : 's'}) in ${r.iterations} pass${r.iterations === 1 ? '' : 'es'}.`
    : 'No cosmic rays found.') + `${sat} Gain ${fmt(o.gain)} e⁻/ADU (${o.from.gain}), read noise ${fmt(o.readNoise)} e⁻ (${o.from.readNoise}); ${Math.round(c.ms)} ms.`;
  }
  const view = state.viewFrame;
  if (!settings.crMarks || !r.pixels || view?.rectified) { frameView.setCosmicMarks(null); if (view?.rectified && r.pixels && settings.crMarks) els.crNote.textContent += ' (Circles are not drawn on a rectified frame.)'; return; }
  const d1 = raw.dispAxis === 1;
  frameView.setCosmicMarks(groupCenters(r.mask, raw.width, raw.height, 3000).map((g) => ({ d: d1 ? g.x : g.y, s: d1 ? g.y : g.x, r: g.r })));
}

/** Save the cleaned frame, or the mask of the pixels replaced, as FITS. */
function saveCosmic(mask) {
  const raw = preCosmicFrame(), c = crCache;
  if (!raw || c?.raw !== raw || !c.result.pixels) return;
  const r = c.result, o = c.opts;
  const base = (state.fileName || 'frame').replace(/\.(fits?|fts|fz)(\.gz)?$/i, '');
  const extra = o.method === 'compare' ? [
    ['COSMPIX', r.pixels, 'pixels replaced as cosmic rays'], ['COSMGRP', r.groups, 'cosmic rays (groups of pixels) replaced'],
    ['COSMMETH', 'compare', 'cosmic rays found by comparing frames'], ['COSMNCMP', r.n, 'frames compared'],
    ['COSMSIG', o.sigma, 'detection limit (sigma above the median)'], ['COSMTOL', o.tolerance, 'brightness tolerance between frames'], ['COSMGAIN', o.gain, '[e-/ADU] gain used'],
  ] : [
    ['COSMPIX', r.pixels, 'pixels replaced as cosmic rays'], ['COSMGRP', r.groups, 'cosmic rays (groups of pixels) replaced'],
    ['COSMSIG', o.sigClip, 'L.A.Cosmic detection limit (sigma)'], ['COSMOBJ', o.objLim, 'L.A.Cosmic contrast limit'],
    ['COSMFRAC', o.sigFrac, 'L.A.Cosmic neighbor fraction'], ['COSMGAIN', o.gain, '[e-/ADU] gain used'], ['COSMRDN', o.readNoise, '[e-] read noise used'],
  ];
  const bytes = mask
    ? imageFile(raw.header.cards, r.mask, [raw.width, raw.height], { bitpix: 8, keep: false, extname: 'MASK', extra, history: [`Cosmic-ray mask of ${state.fileName} (1 = replaced), Mira MX Spec`] })
    : imageFile(raw.header.cards.filter((k) => !(raw.calibrated && k.keyword === 'CALSTAT') && !(raw.repaired && /^BPM/.test(k.keyword))), r.data, [raw.width, raw.height], { extra: [...(raw.calibrated ? [...extra, ['CALSTAT', calstat(raw.calibrated), 'calibrations applied: B bias, D dark, F flat']] : extra), ...repairCards(raw).extra], history: [...(raw.calibrated ? [`Calibrated by Mira MX Spec (${raw.calibrated.join(', ')})`, ...calibHistory(raw.calibrated)] : []), ...repairCards(raw).history, o.method === 'compare' ? `Cosmic rays removed by Mira MX Spec, comparing ${r.n} frames (Newberry 2012)` : 'Cosmic rays removed by Mira MX Spec (L.A.Cosmic, van Dokkum 2001)'] });
  download(new Blob([bytes], { type: 'application/fits' }), `${base}-${mask ? 'crmask' : 'crclean'}.fits`);
}

const crInputs = { crSigClip: 'crSigClip', crObjLim: 'crObjLim', crSigFrac: 'crSigFrac', crIterations: 'crIterations', crGain: 'crGain', crReadNoise: 'crReadNoise', crGain2: 'crGain', crCmpSigma: 'crCmpSigma', crTolerance: 'crTolerance', crCycles: 'crCycles' };
/** Put the cosmic-ray settings into the controls. */
function showCosmicSettings() {
  els.crOn.checked = settings.crOn;
  els.crMarks.checked = settings.crMarks;
  $('crMethod').value = settings.crMethod;
  for (const [id, key] of Object.entries(crInputs)) $(id).value = (key === 'crGain' || key === 'crReadNoise') && !settings[key] ? '' : String(settings[key]);
}
for (const [id, key] of Object.entries(crInputs)) {
  $(id).addEventListener('change', () => {
    const el = $(id);
    const blankOk = key === 'crGain' || key === 'crReadNoise';
    const v = el.value.trim() === '' && blankOk ? 0 : Number(el.value);
    const ok = SCHEMA[key][0].check(v);
    if (ok === undefined || (!blankOk && el.value.trim() === '')) { showCosmicSettings(); setStatus(`${el.closest('label').querySelector('span').textContent}: ${el.min}–${el.max || 'any'}`, true); return; }
    settings[key] = v; saveSettings(); if (key === 'crGain') showCosmicSettings(); syncCosmic();
  });
}
els.crOn.addEventListener('change', () => { settings.crOn = els.crOn.checked; saveSettings(); syncCosmic(); });
els.crMarks.addEventListener('change', () => { settings.crMarks = els.crMarks.checked; saveSettings(); renderCosmic(); });
els.crSave.addEventListener('click', () => saveCosmic(false));
els.crSaveMask.addEventListener('click', () => saveCosmic(true));
showCosmicSettings();

// ---------------------------------------------------------------------------
// Frame calibration (bias, dark, flat), combining frames, and frame arithmetic
// (from Mira MX: rejection.js, image-math.js; frames.js holds the reductions)

/** Choose FITS files: the computer's own dialog when the program's server can show it, else the browser's file box. @returns {Promise<{name: string, buffer: ArrayBuffer, path?: string}[]>} */
async function pickFitsFiles(title) {
  if (nativeOpen) {
    try {
      const r = await pickLocalFiles({ title, start: recent.folder });
      if (!r) return [];
      if (r.paths[0]) recent.folder = pathFolder(r.paths[0]) || recent.folder;
      return await Promise.all(r.paths.map(async (p) => ({ name: pathName(p), buffer: await readLocalFile(p), path: p })));
    } catch (err) {
      if (err.status !== 501) throw err;
      nativeOpen = false;
    }
  }
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept: '.fits,.fit,.fts,.fz,.gz,application/fits' });
    input.addEventListener('change', async () => resolve(await Promise.all([...input.files].map(async (f) => ({ name: f.name, buffer: await f.arrayBuffer() })))));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

/** The first 2-D image in a file, as a frame. */
async function readFrameFile(f) {
  const fits = await readFITS(f.buffer, f.name);
  const hdu = fits.hdus.find((h) => { if (!h.isImage) return false; const s = imageShape(h); return s.width > 1 && s.height > 1; });
  if (!hdu) throw new Error(`${f.name} has no 2-D image in it.`);
  const img = readImagePlane(fits.buffer, hdu, 0);
  return { ...img, header: hdu.header, dispAxis: dispersionAxis(hdu), name: f.name, variance: frameVarianceOf(fits, img.width, img.height) };
}

/** A file's variance image (a VARIANCE, ERR or IVAR extension the size of its frame) as variances, or null. */
const varianceCache = new WeakMap();
function frameVarianceOf(fits, width, height) {
  if (!fits) return null;
  const key = `${width}x${height}`, kept = varianceCache.get(fits);
  if (kept?.key === key) return kept.v;
  const v = readFrameVariance(fits, width, height);
  varianceCache.set(fits, { key, v });
  return v;
}
function readFrameVariance(fits, width, height) {
  for (const h of fits.hdus ?? []) {
    const kind = h.isImage ? uncertaintyKind(String(h.header.get('EXTNAME') ?? '').trim()) : null;
    if (!kind) continue;
    try {
      const s = imageShape(h);
      if (s.width !== width || s.height !== height) continue;
      return toVariance(readImagePlane(fits.buffer, h, 0).data, kind);
    } catch { /* not readable: no variance */ }
  }
  return null;
}

const CALIB_KINDS = { bias: 'bias', dark: 'dark', flat: 'flat' };
const calib = { sets: { bias: [], dark: [], flat: [] }, version: 0, key: '', masters: null, error: '' };
const hasCalib = () => calib.sets.bias.length + calib.sets.dark.length + calib.sets.flat.length > 0;

/** Whether a header says its frame is already calibrated (then it is used as read). */
function alreadyCalibrated(header) {
  if (/[BDF]/i.test(String(header?.get('CALSTAT') ?? ''))) return 'CALSTAT';
  return ['ZEROCOR', 'BIASCORR', 'DARKCOR', 'FLATCOR'].find((k) => header?.get(k) !== undefined) ?? null;
}

/** The master frames, built (and kept) for frames whose dispersion runs along this axis; null when they cannot be. */
function calibMasters(dispAxis = 1) {
  if (!hasCalib()) return null;
  const key = `${calib.version}|${settings.calibCombine}|${settings.calibSigma}|${settings.calibFlatNorm}|${calib.sets.flat.length ? dispAxis : 0}`;
  if (calib.key !== key) {
    calib.key = key; calib.error = '';
    try { calib.masters = buildMasters(calib.sets, { method: settings.calibCombine, sigma: settings.calibSigma, dispAxis, flatMode: settings.calibFlatNorm }); }
    catch (err) { calib.masters = null; calib.error = err.message; }
  }
  return calib.masters;
}

/** A frame calibrated with the masters (not kept), or the frame itself when calibration is off, not possible or already done. */
function calibrateOther(raw) {
  if (!raw || !settings.calibOn || !hasCalib() || alreadyCalibrated(raw.header)) return raw;
  const m = calibMasters(raw.dispAxis);
  if (!m) return raw;
  const r = calibrateFrame(raw, m);
  return { ...raw, data: r.data, calibrated: r.steps, variance: null /* the file's variance no longer fits the calibrated values */ };
}

let calCache = null;
/** The current frame calibrated (kept until the frame, the masters or the settings change), or the frame itself. */
function calibratedFrame(raw) {
  if (!raw || !settings.calibOn || !hasCalib() || alreadyCalibrated(raw.header)) return raw;
  const m = calibMasters(raw.dispAxis);
  if (!m) return raw;
  if (calCache?.raw !== raw || calCache.key !== calib.key) {
    try {
      const r = calibrateFrame(raw, m);
      calCache = { raw, key: calib.key, steps: r.steps, darkFactor: r.darkFactor, frame: { ...raw, data: r.data, calibrated: r.steps, variance: null /* the file's variance no longer fits the calibrated values */ } };
    } catch (err) { calCache = { raw, key: calib.key, error: err.message, frame: raw }; }
  }
  return calCache.frame;
}

// ---------------------------------------------------------------------------
// Pixel mask (from Mira MX: pixmask.js): the detector's bad pixels and columns,
// found in a flat, dark or bias or opened from a file, and repaired in frames.

const PM_STORE = 'mira-mx-spec-pixel-mask';
/** The mask ({width, height, data, ltv}) with its name, or null; kept between visits as a list of defects. */
const bpm = { mask: null, name: '', version: 0 };
(() => {
  try {
    const j = JSON.parse(localStorage.getItem(PM_STORE) ?? 'null');
    if (j?.width > 0 && j.height > 0 && typeof j.list === 'string') {
      bpm.mask = maskFromBoxes(parseDefectList(j.list).boxes, j.width, j.height, j.ltv);
      bpm.name = String(j.name ?? 'pixel mask');
      if (j.section && Number.isInteger(j.section.x0)) bpm.mask.section = j.section;
    }
  } catch { /* none kept */ }
})();
function savePixelMask() {
  try {
    if (!bpm.mask) { localStorage.removeItem(PM_STORE); return; }
    const list = defectList(bpm.mask);
    if (list.length > 2e6) { localStorage.removeItem(PM_STORE); return; } // too many defects to keep: it lasts until the page is closed
    localStorage.setItem(PM_STORE, JSON.stringify({ width: bpm.mask.width, height: bpm.mask.height, ltv: bpm.mask.ltv, ...(bpm.mask.section ? { section: bpm.mask.section } : {}), name: bpm.name, list }));
  } catch { /* storage full: the mask lasts until the page is closed */ }
}

/** Where the mask falls in a frame (null when it does not cover it). */
const pmPlace = (raw) => (bpm.mask && raw ? maskPlacement(bpm.mask, raw.width, raw.height, headerLtv(raw.header), bpm.mask.section ?? null) : null);

/** A frame with its bad pixels repaired (not kept), or the frame itself when repair is off or the mask does not fit. */
function repairFrame(raw) {
  if (!raw || !settings.pmOn || !bpm.mask) return raw;
  const place = pmPlace(raw);
  if (!place) return raw;
  const r = repairImage(raw.data, raw.width, raw.height, maskForImage(bpm.mask, raw.width, raw.height, place), { method: settings.pmRepair });
  return { ...raw, data: r.data, repaired: { ...r, place, method: settings.pmRepair, name: bpm.name } };
}

let pmCache = null;
/** The current frame with its bad pixels repaired (kept until the frame, the mask or the method changes). */
function repairedFrame(raw) {
  if (!raw || !settings.pmOn || !bpm.mask) return raw;
  const key = `${bpm.version}|${settings.pmRepair}`;
  if (pmCache?.raw !== raw || pmCache.key !== key) pmCache = { raw, key, frame: repairFrame(raw) };
  return pmCache.frame;
}

/** HISTORY lines and keywords saying a frame's bad pixels were repaired. */
function repairCards(f) {
  const r = f?.repaired;
  if (!r) return { extra: [], history: [] };
  return {
    extra: [['BPM', String(r.name || 'pixel mask').slice(0, 68), 'bad pixel mask used'], ['BPMNPIX', r.repaired, 'bad pixels repaired'], ['BPMMETH', r.method, MASK_REPAIR[r.method].toLowerCase().slice(0, 40)]],
    history: [`Bad pixels ${r.method === 'blank' ? 'blanked' : 'repaired'} by Mira MX Spec with ${r.name || 'a pixel mask'}: ${r.repaired} px`],
  };
}

/** The frame before cosmic rays are removed: calibrated, then its bad pixels repaired. */
const preCosmicFrame = () => repairedFrame(calibratedFrame(state.frameRaw));

/** The frame before rectifying: calibrated, its bad pixels repaired, then cleaned of cosmic rays, when those are on. */
const processedFrame = () => cleanedFrame(preCosmicFrame());

/** After a change to the mask or its settings: repair again, extract again, and say what was done. */
function syncPixelMask() { syncCosmic(); renderPixelMask(); calibration?.maskChanged?.(); }

/** The note, the buttons, and the bad pixels drawn on the frame. */
function renderPixelMask() {
  const raw = state.frameRaw, m = bpm.mask;
  for (const id of ['pmSave', 'pmSaveList', 'pmClear']) $(id).disabled = !m;
  const masters = calib.masters;
  $('pmFindMaster').disabled = !(settings.pmFind === 'flat' ? masters?.flat : masters?.dark ?? masters?.bias);
  $('pmFindShown').disabled = $('pmUseShown').disabled = $('pmMark').disabled = !raw;
  if (!raw && bpm.marking) setPixelMaskMarking(false);
  for (const el of document.querySelectorAll('[data-pm]')) el.hidden = el.dataset.pm !== settings.pmFind;
  const place = pmPlace(raw);
  let note;
  if (!m) note = 'No mask. Find the defects of a flat (or a dark or bias), or open a mask.';
  else {
    note = `${bpm.name}: ${maskSummary(m).text} of ${m.width} × ${m.height}.`;
    if (raw && !place) note += ` It doesn't fit this frame (${raw.width} × ${raw.height}), so nothing is repaired.`;
    else if (raw && settings.pmOn) {
      const r = pmCache?.raw === calibratedFrame(raw) ? pmCache.frame?.repaired : null;
      if (r) note += ` ${r.repaired.toLocaleString('en-US')} pixel${r.repaired === 1 ? '' : 's'} ${r.method === 'blank' ? 'blanked' : 'repaired'} in the frame${r.unrepaired ? `, ${r.unrepaired} left blank (no good pixel near)` : ''}${place.how === 'ltv' ? ` (placed at ${place.dx}, ${place.dy} by LTV)` : ''}.`;
    } else if (raw) note += ' Repair is off.';
  }
  $('pmNote').textContent = note;
  // The bad pixels on the frame, in frame coordinates (along the dispersion, along the slit)
  const view = state.viewFrame;
  if (!m || !place || !settings.pmShow || !raw || view?.rectified) { frameView.setBadPixels(null); return; }
  const bad = badIndices(maskForImage(m, raw.width, raw.height, place));
  const d1 = raw.dispAxis === 1, w = raw.width, n = Math.min(bad.length, 200000), marks = new Array(n);
  for (let k = 0; k < n; k++) { const i = bad[k], x = i % w, y = (i - x) / w; marks[k] = d1 ? { d: x, s: y } : { d: y, s: x }; }
  frameView.setBadPixels(marks);
}

/** Add defects found in a frame to the mask (a mask of another size is replaced). */
function addDefects(f, from) {
  const o = { kind: settings.pmFind, sigma: settings.pmSigma, percent: settings.pmPercent, lines: settings.pmLines, grow: settings.pmGrow };
  const r = findDefects(f.data, f.width, f.height, o);
  const ltv = headerLtv(f.header);
  const same = bpm.mask && bpm.mask.width === f.width && bpm.mask.height === f.height && bpm.mask.ltv.x === ltv.x && bpm.mask.ltv.y === ltv.y;
  if (!same) { bpm.mask = newMask(f.width, f.height, ltv); bpm.name = `defects of ${from}`; }
  else bpm.name = bpm.name.startsWith('defects of ') && !bpm.name.includes(from) ? `${bpm.name} and ${from}` : bpm.name;
  for (let i = 0; i < r.data.length; i++) if (r.data[i]) bpm.mask.data[i] = 1;
  bpm.version++; savePixelMask(); syncPixelMask();
  const what = settings.pmFind === 'flat' ? `${r.hot} hot, ${r.cold} dead` : `${r.hot} hot, ${r.cold} cold`;
  setStatus(`${from}: ${what}${r.blank ? `, ${r.blank} blank` : ''} pixels${r.columns || r.rows ? `, ${r.columns} whole column${r.columns === 1 ? '' : 's'} and ${r.rows} row${r.rows === 1 ? '' : 's'}` : ''}${same ? ' added to the mask' : ''}`);
}

$('pmFindFile').addEventListener('click', async () => {
  let files;
  try { files = await pickFitsFiles(`Choose a ${settings.pmFind === 'flat' ? 'flat' : 'dark or bias'} to find the defects of`); } catch (err) { setStatus(err.message, true); return; }
  for (const file of files.slice(0, 10)) {
    try { addDefects(await readFrameFile(file), file.name); } catch (err) { setStatus(`Could not find the defects of ${file.name}: ${err.message}`, true); }
  }
});
$('pmFindMaster').addEventListener('click', () => {
  const m = calib.masters, kind = settings.pmFind === 'flat' ? 'flat' : m?.dark ? 'dark' : 'bias', mm = m?.[kind];
  if (!mm) return;
  addDefects({ data: mm.data, width: mm.width, height: mm.height, header: calib.sets[kind][0]?.header }, `the master ${kind}`);
});
$('pmFindShown').addEventListener('click', () => { if (state.frameRaw) addDefects(state.frameRaw, state.fileName || 'the frame'); });

// Use this frame as the mask (Mira MX's Use image shown): the frame open is itself a mask image
$('pmUseShown').addEventListener('click', () => {
  const f = state.frameRaw;
  if (!f) return;
  setPixelMaskMarking(false);
  bpm.mask = maskFromImage(f.data, f.width, f.height, { zeroBad: settings.pmZeroBad, ltv: headerLtv(f.header) });
  const sec = parseSection(String(f.header?.get('TRIMSEC') ?? f.header?.get('DATASEC') ?? ''));
  if (sec) bpm.mask.section = sec;
  bpm.name = state.fileName || 'mask image';
  bpm.version++; savePixelMask(); syncPixelMask();
  const n = maskSummary(bpm.mask).pixels;
  const warn = n > 0.5 * f.width * f.height ? ' More than half the pixels are bad: if 0 marks a bad pixel in this mask, check Zero marks a bad pixel and click Use this frame as the mask again.' : '';
  setStatus(`The mask is ${bpm.name}: ${n.toLocaleString('en-US')} bad pixels (${settings.pmZeroBad ? 'zero' : 'nonzero'} values).${warn}`, !!warn);
});

// Mark defects by hand (as Mira MX): a click marks a pixel (or a column, or a row), a drag a box; Shift clears
function setPixelMaskMarking(on) {
  bpm.marking = !!on && !!state.frame;
  frameView.marking = bpm.marking;
  $('pmMark').setAttribute('aria-pressed', String(bpm.marking));
  $('pmMark').classList.toggle('active', bpm.marking);
  updateToolCursor();
  if (bpm.marking) setStatus(`Click the frame to mark a ${settings.pmShape === 'box' ? 'bad pixel, or drag a box' : settings.pmShape === 'column' ? 'bad column' : 'bad row'}; Shift+click clears. Esc stops.`);
}
$('pmMark').addEventListener('click', () => {
  if (!bpm.marking && !state.frame) { setStatus('Open a 2-D frame to mark its defects.', true); return; }
  if (!bpm.marking && state.viewFrame?.rectified) { setStatus('Marking works on the frame as read: turn off Rectify first.', true); return; }
  setPixelMaskMarking(!bpm.marking);
});
$('pmShape').addEventListener('change', () => { settings.pmShape = $('pmShape').value; saveSettings(); if (bpm.marking) setPixelMaskMarking(true); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && bpm.marking) { setPixelMaskMarking(false); setStatus('Marking defects stopped.'); } });
frameView.onMark = (a, b, clear) => pixelMaskMarkAt(a, b, clear);

/** Mark (or, with Shift, clear) the defect from frame pixel a to b ({disp, spat}) in the mask, in the raw frame's columns and rows. */
function pixelMaskMarkAt(a, b, clear) {
  const raw = state.frameRaw;
  if (!raw) return;
  if (!bpm.mask) { bpm.mask = newMask(raw.width, raw.height, headerLtv(raw.header)); bpm.name = `defects of ${state.fileName || 'the frame'} (marked by hand)`; }
  const m = bpm.mask, place = pmPlace(raw);
  if (!place) { setStatus(`The mask is ${m.width} × ${m.height} and this frame ${raw.width} × ${raw.height}: open a frame the mask fits, or clear the mask to start one for this frame.`, true); return; }
  const xy = (p) => (raw.dispAxis === 1 ? { x: p.disp, y: p.spat } : { x: p.spat, y: p.disp });
  const p = xy(a), q = xy(b);
  const r = { x1: Math.min(p.x, q.x), x2: Math.max(p.x, q.x), y1: Math.min(p.y, q.y), y2: Math.max(p.y, q.y) };
  const v = clear ? 0 : 1;
  const shape = settings.pmShape;
  const box = shape === 'column' ? [r.x1, r.x2, 0, raw.height - 1] : shape === 'row' ? [0, raw.width - 1, r.y1, r.y2] : [r.x1, r.x2, r.y1, r.y2];
  const n = setBox(m, box[0] + place.dx, box[1] + place.dx, box[2] + place.dy, box[3] + place.dy, v);
  const what = shape === 'column' ? (r.x1 === r.x2 ? `column ${r.x1 + 1}` : `columns ${r.x1 + 1}–${r.x2 + 1}`)
    : shape === 'row' ? (r.y1 === r.y2 ? `row ${r.y1 + 1}` : `rows ${r.y1 + 1}–${r.y2 + 1}`)
    : r.x1 === r.x2 && r.y1 === r.y2 ? `pixel ${r.x1 + 1}, ${r.y1 + 1}` : `box ${r.x1 + 1}–${r.x2 + 1}, ${r.y1 + 1}–${r.y2 + 1}`;
  bpm.version++; savePixelMask(); syncPixelMask();
  setStatus(`${clear ? 'Cleared' : 'Marked'} ${what}: ${n} pixel${n === 1 ? '' : 's'} now ${clear ? 'good' : 'bad'}. ${maskSummary(m).pixels.toLocaleString('en-US')} bad pixels in the mask.`);
}

/** The extension names of a mask in a FITS file (Mira MX's, IRAF's, HST's data quality, and others). */
const MASK_EXTNAMES = /^(BPM|MASK|DQ|BADPIX|FLAGS)$/i;

/** Open a pixel mask: a FITS image (bad pixels non-zero) or a list of defects, sized by the hint (the raw frames of the Frame calibration window) or the frame. */
async function pmOpenFile(file, hint = null) {
  try {
    const buf = await file.arrayBuffer();
    const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 9)));
    if (head === 'SIMPLE  =' || /\.(fits?|fts|fz|gz)$/i.test(file.name)) {
      // As Mira MX: the image extension named BPM, MASK, DQ, BADPIX or FLAGS, else the first image
      const fits = await readFITS(buf, file.name);
      const images = fits.hdus.filter((h) => { if (!h.isImage) return false; const sh = imageShape(h); return sh.width > 1 && sh.height > 1; });
      const hdu = images.find((h) => MASK_EXTNAMES.test(String(h.header.get('EXTNAME') ?? '').trim())) ?? images[0];
      if (!hdu) throw new Error('it has no 2-D image in it');
      const f = readImagePlane(fits.buffer, hdu, 0);
      bpm.mask = maskFromImage(f.data, f.width, f.height, { zeroBad: settings.pmZeroBad, ltv: headerLtv(hdu.header) });
      const sec = parseSection(String(hdu.header.get('TRIMSEC') ?? hdu.header.get('DATASEC') ?? ''));
      if (sec) bpm.mask.section = sec;
    } else {
      const { boxes, bad } = parseDefectList(new TextDecoder().decode(buf));
      if (!boxes.length) throw new Error('no defects in it (one per line: x1 x2 y1 y2, or x y)');
      const raw = state.frameRaw;
      const w = hint?.width ?? raw?.width ?? Math.max(...boxes.map((b) => b.x2 + 1)), h = hint?.height ?? raw?.height ?? Math.max(...boxes.map((b) => b.y2 + 1));
      bpm.mask = maskFromBoxes(boxes, w, h, hint?.ltv ?? (raw ? headerLtv(raw.header) : undefined));
      if (bad.length) setStatus(`${file.name}: line${bad.length === 1 ? '' : 's'} ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? '…' : ''} could not be read`, true);
    }
    bpm.name = file.name; bpm.version++; savePixelMask(); syncPixelMask();
  } catch (err) { setStatus(`Could not open the mask ${file.name}: ${err.message}`, true); }
}
$('pmOpen').addEventListener('click', () => {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.fits,.fit,.fts,.fz,.gz,.txt,.dat,.lst,.list,.pix,text/plain,application/fits' });
  input.addEventListener('change', () => { if (input.files[0]) pmOpenFile(input.files[0]); });
  input.click();
});
$('pmSave').addEventListener('click', () => {
  const m = bpm.mask;
  if (!m) return;
  // As Mira MX saves it: EXTNAME BPM, MASTTYPE Pixel Mask (so the Frame calibration window finds it in a Masters folder), BPMNBAD
  const extra = [['MASTTYPE', MASK_MASTTYPE, 'found by Frame calibration in a Masters folder'], ['BPMNBAD', maskSummary(m).pixels, 'number of bad pixels']];
  if (m.ltv.x || m.ltv.y) extra.push(['LTV1', m.ltv.x, 'offset: physical = image - LTV'], ['LTV2', m.ltv.y, 'offset: physical = image - LTV']);
  if (m.section) extra.push(['TRIMSEC', sectionText(m.section), 'data section of the frames it describes']);
  const history = ['Bad pixel mask made by Mira MX Spec: 1 = bad, 0 = good', `Found or read as: ${bpm.name}`];
  const bytes = imageFile([], m.data, [m.width, m.height], { bitpix: 8, keep: false, extname: 'BPM', extra, history });
  download(new Blob([bytes], { type: 'application/fits' }), `${fileBase(bpm.name.replace(/^defects of /, '').split(' and ')[0])}-bpm.fits`);
});
$('pmSaveList').addEventListener('click', () => {
  if (!bpm.mask) return;
  const text = defectList(bpm.mask, [`Bad pixel list made by Mira MX Spec: ${bpm.name}`, `${bpm.mask.width} x ${bpm.mask.height}`]);
  download(new Blob([text], { type: 'text/plain' }), `${fileBase(bpm.name.replace(/^defects of /, '').split(' and ')[0])}-bpm.txt`);
});
$('pmClear').addEventListener('click', () => { bpm.mask = null; bpm.name = ''; bpm.version++; savePixelMask(); syncPixelMask(); });

const pmInputs = { pmSigma: 'pmSigma', pmPercent: 'pmPercent', pmGrow: 'pmGrow' };
function showPixelMaskSettings() {
  for (const id of ['pmOn', 'pmLines', 'pmShow', 'pmZeroBad']) $(id).checked = settings[id];
  for (const id of ['pmFind', 'pmRepair', 'pmShape']) $(id).value = settings[id];
  for (const id of Object.keys(pmInputs)) $(id).value = String(settings[id]);
}
for (const id of Object.keys(pmInputs)) {
  $(id).addEventListener('change', () => {
    const el = $(id), v = Number(el.value);
    if (el.value.trim() === '' || SCHEMA[id][0].check(v) === undefined) { showPixelMaskSettings(); setStatus(`${el.closest('label').querySelector('span').textContent}: ${el.min}–${el.max}`, true); return; }
    settings[id] = v; saveSettings();
  });
}
for (const id of ['pmFind', 'pmRepair']) $(id).addEventListener('change', () => { settings[id] = $(id).value; saveSettings(); id === 'pmRepair' ? syncPixelMask() : renderPixelMask(); });
$('pmOn').addEventListener('change', () => { settings.pmOn = $('pmOn').checked; saveSettings(); syncPixelMask(); });
$('pmShow').addEventListener('change', () => { settings.pmShow = $('pmShow').checked; saveSettings(); renderPixelMask(); });
for (const id of ['pmLines', 'pmZeroBad']) $(id).addEventListener('change', () => { settings[id] = $(id).checked; saveSettings(); });
showPixelMaskSettings();

/** After a change to the masters or the settings: calibrate again, extract again, and say what was done. */
function syncCalib() { syncCosmic(); renderCalib(); renderPixelMask(); }

/** What a set of calibration frames is, in a few words. */
function setWords(kind) {
  const s = calib.sets[kind];
  if (!s.length) return 'none';
  const m = calib.masters?.[kind];
  return s.length === 1 ? s[0].name : `${s.length} frames${m ? `, ${COMBINE_METHODS[m.method].toLowerCase()}` : ''}`;
}

/** The sets of calibration frames, the note saying what was done, and the Save buttons. */
function renderCalib() {
  const raw = state.frameRaw;
  if (raw && hasCalib()) calibMasters(raw.dispAxis);
  for (const kind of Object.keys(CALIB_KINDS)) {
    const k = kind[0].toUpperCase() + kind.slice(1);
    $(`calib${k}What`).textContent = setWords(kind);
    $(`calib${k}What`).title = calib.sets[kind].map((f) => f.name).join('\n');
    $(`calib${k}Clear`).hidden = !calib.sets[kind].length;
  }
  const done = !!(raw && calCache?.raw === raw && calCache.key === calib.key && calCache.steps && settings.calibOn && hasCalib() && !alreadyCalibrated(raw.header));
  els.calibSave.disabled = !done;
  els.calibSaveMasters.disabled = !calib.masters || !hasCalib();
  let note;
  if (!hasCalib()) note = 'Choose bias, dark or flat frames to calibrate the frame with.';
  else if (calib.error) note = `The masters could not be made: ${calib.error}`;
  else if (!settings.calibOn) note = 'Off: the frame is used as read.';
  else if (!raw) note = '';
  else if (alreadyCalibrated(raw.header)) note = `The header says the frame is already calibrated (${alreadyCalibrated(raw.header)}), so it is used as read.`;
  else if (calCache?.raw === raw && calCache.error) note = `Not calibrated: ${calCache.error}`;
  else if (done) {
    const m = calib.masters, parts = [];
    if (m.bias) parts.push('bias subtracted');
    if (m.dark) parts.push(m.dark.withBias ? 'dark subtracted (it still holds the bias, there being no bias frames, so it is not scaled)'
      : calCache.darkFactor !== 1 ? `dark subtracted, scaled ×${+calCache.darkFactor.toPrecision(4)} to the frame's exposure`
      : m.dark.exposure > 0 ? 'dark subtracted' : 'dark subtracted (not scaled: no exposure times)');
    if (m.flat) parts.push(m.flat.mode === 'dispersion' ? `divided by the flat, normalized along the dispersion (${m.flat.lit} of ${m.flat.nSpat} positions along the slit lit)` : 'divided by the flat, normalized by its median');
    note = `Calibrated: ${parts.join('; ')}.`;
  } else note = '';
  els.calibNote.textContent = note;
}

/** Cards for a new frame: the header's own, less any that the extra cards replace. */
function newFrameFile(cards, data, w, h, extra, history, o = {}) {
  const set = new Set(extra.map(([k]) => k));
  return imageFile(cards.filter((c) => !set.has(c.keyword)), data, [w, h], { extra, history, ...o });
}
const fileBase = (name) => (name || 'frame').replace(/\.(fits?|fts|fz)(\.gz)?$/i, '');
const calstat = (steps) => steps.map((s) => s[0].toUpperCase()).join('');

/** HISTORY lines for the masters a frame was calibrated with. */
function calibHistory(steps) {
  const m = calib.masters ?? {}, out = [];
  for (const kind of Object.keys(CALIB_KINDS)) {
    if (!steps.some((s) => s.startsWith(kind)) || !m[kind]) continue;
    const s = calib.sets[kind];
    out.push(`${kind[0].toUpperCase() + kind.slice(1)} ${kind === 'flat' ? 'divided' : 'subtracted'}: ${s.length === 1 ? s[0].name : `${s.length} frames, ${COMBINE_METHODS[m[kind].method].toLowerCase()}`}`);
  }
  return out;
}

/** Open a frame made here (combined, or from arithmetic) as the current file. */
async function openMadeFrame(bytes, name) {
  await openBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), name);
  if (state.fileName === name) setStatus(`${name} made; it is not saved yet: Save, File as FITS… keeps it`);
}

async function chooseCalibFrames(kind) {
  let files;
  try { files = await pickFitsFiles(`Choose the ${kind} frames`); } catch (err) { setStatus(err.message, true); return; }
  if (!files.length) return;
  try {
    const frames = await Promise.all(files.map(readFrameFile));
    checkSizes(frames, `${kind} frames`);
    calib.sets[kind] = frames;
    calib.version++;
    syncCalib();
    setStatus(`${frames.length} ${kind} frame${frames.length === 1 ? '' : 's'} chosen${calib.error ? `, but ${calib.error}` : ''}`, !!calib.error);
  } catch (err) { setStatus(`Could not use the ${kind} frames: ${err.message}`, true); }
}
for (const kind of Object.keys(CALIB_KINDS)) {
  const k = kind[0].toUpperCase() + kind.slice(1);
  $(`calib${k}`).addEventListener('click', () => chooseCalibFrames(kind));
  $(`calib${k}Clear`).addEventListener('click', () => { calib.sets[kind] = []; calib.version++; syncCalib(); });
}

els.calibSave.addEventListener('click', () => {
  const raw = state.frameRaw, c = calCache;
  if (!raw || c?.raw !== raw || !c.steps) return;
  const bytes = newFrameFile(raw.header.cards, c.frame.data, raw.width, raw.height, [['CALSTAT', calstat(c.steps), 'calibrations applied: B bias, D dark, F flat']],
    [`Calibrated by Mira MX Spec (${c.steps.join(', ')})`, ...calibHistory(c.steps)]);
  download(new Blob([bytes], { type: 'application/fits' }), `${fileBase(state.fileName)}-cal.fits`);
});

els.calibSaveMasters.addEventListener('click', async () => {
  const m = calib.masters;
  if (!m) return;
  const now = new Date();
  for (const kind of Object.keys(CALIB_KINDS)) {
    const mm = m[kind];
    if (!mm) continue;
    const s = calib.sets[kind];
    const extra = [['NCOMBINE', mm.count, 'frames combined'], ['IMAGETYP', kind === 'bias' ? 'Bias Frame' : kind === 'dark' ? 'Dark Frame' : 'Flat Field', 'master frame']];
    if (kind === 'dark' && mm.exposure > 0) extra.push(['EXPTIME', mm.exposure, '[s] mean exposure of the darks']);
    if (kind !== 'bias' && m.bias) extra.push(['CALSTAT', kind === 'flat' && m.dark ? 'BD' : 'B', 'calibrations applied: B bias, D dark']);
    const hist = [`Master ${kind} made by Mira MX Spec from ${mm.count} frame${mm.count === 1 ? '' : 's'} (${COMBINE_METHODS[mm.method].toLowerCase()})`];
    if (kind === 'flat') hist.push(mm.mode === 'dispersion' ? 'Normalized along the dispersion (the lamp spectrum divided out)' : 'Normalized by its median');
    for (const f of s.slice(0, 50)) hist.push(`  ${f.name}`);
    const bytes = newFrameFile(s[0].header.cards, mm.data, mm.width, mm.height, extra, hist, { now });
    if (!(await download(new Blob([bytes], { type: 'application/fits' }), `master-${kind}.fits`))) return;
  }
});

/**
 * Choose FITS files to read a part at a time: sources {name, read(start, end)} for
 * combineBands. The computer's own dialog when the program can show it (read by path, in
 * pieces), else the browser's file box (read from the File, in pieces).
 */
async function pickFitsSources(title) {
  if (nativeOpen) {
    try {
      const r = await pickLocalFiles({ title, start: recent.folder });
      if (!r) return [];
      if (r.paths[0]) recent.folder = pathFolder(r.paths[0]) || recent.folder;
      return r.paths.map((p) => ({ name: pathName(p), path: p, read: (a, b) => readLocalRange(p, a, b), whole: () => readLocalFile(p) }));
    } catch (err) {
      if (err.status !== 501) throw err;
      nativeOpen = false;
    }
  }
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept: '.fits,.fit,.fts,.fz,.gz,application/fits' });
    input.addEventListener('change', () => resolve([...input.files].map((f) => ({ name: f.name, read: (a, b) => f.slice(a, b).arrayBuffer(), whole: () => f.arrayBuffer() }))));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

/** A frame for combineBands: an uncompressed FITS file read in bands, else the file read whole (compressed). */
async function bandFrame(src) {
  if (!/\.(gz|fz|bz2)$/i.test(src.name)) {
    try { return await openFitsSource(src); } catch (err) { if (!/compressed/.test(err.message)) throw err; }
  }
  const f = await readFrameFile({ name: src.name, buffer: await src.whole() });
  return { kind: 'array', name: src.name, data: f.data, width: f.width, height: f.height, header: f.header };
}

// ---------------------------------------------------------------- COMBINE FRAMES (as Mira MX's COMBINE IMAGES)

/** The frames to combine: {frame (for combineBands), checked, sigma, weight}. */
const combine = { list: [], busy: false, stop: false, result: '' };

const fmtNum = (x, d = 3) => (Number.isFinite(x) ? String(+x.toPrecision(d)) : '—');

/** The noise of a frame's middle band (1.4826 × MAD), for the list. */
async function frameNoise(frame) {
  const y0 = Math.max(0, Math.floor(frame.height / 2) - 32), y1 = Math.min(frame.height, y0 + 64);
  const r = await readRows(frame, y0, y1), step = Math.max(1, Math.floor(r.length / 20000)), v = [];
  for (let i = 0; i < r.length; i += step) if (Number.isFinite(r[i])) v.push(r[i]);
  if (!v.length) return NaN;
  v.sort((x, y) => x - y);
  const m = v[v.length >> 1], d = v.map((x) => Math.abs(x - m)).sort((x, y) => x - y);
  return 1.4826 * d[d.length >> 1];
}

function renderCombineList() {
  const tb = $('combineTable').tBodies[0];
  tb.replaceChildren(...combine.list.map((it, k) => {
    const f = it.frame, tr = document.createElement('tr');
    tr.classList.toggle('off', !it.checked);
    const exp = exposureOf(f.header), filter = String(f.header.get('FILTER') ?? '').trim();
    const cells = [
      ['', ''], ['name', f.name], ['num', exp > 0 ? fmtNum(exp, 4) : '—'], ['num', fmtNum(it.sigma)], ['num', it.weight != null ? fmtNum(it.weight) : '—'], ['', ''],
    ].map(([cls, text]) => { const td = document.createElement('td'); if (cls) td.className = cls; td.textContent = text; return td; });
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: it.checked, title: 'Combine this frame' });
    box.setAttribute('aria-label', `Combine ${f.name}`);
    box.addEventListener('change', () => { it.checked = box.checked; renderCombineList(); });
    cells[0].append(box);
    cells[1].title = `${f.name}: ${f.width} × ${f.height}${filter ? `, filter ${filter}` : ''}${f.variance ? ', with a variance image' : ''}`;
    const x = Object.assign(document.createElement('button'), { type: 'button', className: 'btn small x', textContent: '✕', title: 'Remove from the list' });
    x.setAttribute('aria-label', `Remove ${f.name}`);
    x.addEventListener('click', () => { combine.list.splice(k, 1); renderCombineList(); });
    cells[5].append(x);
    tr.append(...cells);
    return tr;
  }));
  const on = combine.list.filter((it) => it.checked);
  const sizes = new Set(on.map((it) => `${it.frame.width}×${it.frame.height}`));
  const allVar = on.length > 0 && on.every((it) => it.frame.variance);
  $('combineNote').textContent = combine.result || (!combine.list.length ? ''
    : `${on.length} of ${combine.list.length} frame${combine.list.length === 1 ? '' : 's'} will be combined${sizes.size > 1 ? `, but they are not all one size (${[...sizes].join(', ')})` : ''}${allVar ? '; each has a variance image, so the result will have one' : ''}.`);
  combine.result = '';
  if (!combine.busy) $('combineBtn').disabled = on.length < 2 || sizes.size > 1;
  $('combineAddOpen').disabled = !state.frameRaw || combine.busy;
}

/** Add frames to the list (as read from their files, a band at a time). */
async function addCombineSources(sources) {
  let added = 0;
  for (const src of sources) {
    setStatus(`Reading ${src.name}…`);
    try {
      const frame = await bandFrame(src);
      combine.list.push({ frame, checked: true, sigma: await frameNoise(frame), weight: null });
      added++;
    } catch (err) { setStatus(`${src.name}: ${err.message}`, true); }
  }
  renderCombineList();
  if (added) setStatus(`${added} frame${added === 1 ? '' : 's'} added to COMBINE FRAMES`);
}

$('combineAdd').addEventListener('click', async () => {
  let files;
  try { files = await pickFitsSources('Frames to combine'); } catch (err) { setStatus(err.message, true); return; }
  if (files.length) await addCombineSources(files);
});
$('combineAddOpen').addEventListener('click', async () => {
  const f = state.frameRaw;
  if (!f) return;
  const frame = { kind: 'array', name: state.fileName, data: f.data, width: f.width, height: f.height, header: f.header };
  combine.list.push({ frame, checked: true, sigma: await frameNoise(frame), weight: null });
  renderCombineList();
});
$('combineCheckAll').addEventListener('click', () => { for (const it of combine.list) it.checked = true; renderCombineList(); });
$('combineClear').addEventListener('click', () => { combine.list = []; renderCombineList(); });
$('combineStop').addEventListener('click', () => { combine.stop = true; });

/** The options of COMBINE FRAMES. */
const combineOptions = () => ({ method: settings.combineMethod, sigma: settings.combineSigma, normalize: settings.combineNorm, weight: WEIGHTED.has(settings.combineMethod) ? settings.combineWeight : 'none' });

/** Masters for frames of this size and header, when Calibrate each frame first is on and there are masters. */
function combineMasters(frame) {
  if (!settings.combineCalib || !hasCalib() || alreadyCalibrated(frame.header)) return null;
  return calibMasters(dispersionAxis({ header: frame.header, axes: [frame.width, frame.height] }));
}

/**
 * Combine frames, repair the result with the pixel mask when that is on, and
 * make its file: the first frame's header with the STACK keywords, and a
 * VARIANCE extension when every frame has a variance image.
 */
async function combineToFile(frames, label) {
  const o = combineOptions(), masters = combineMasters(frames[0]);
  combine.stop = false;
  const r = await combineBands(frames, {
    ...o, masters, canceled: () => combine.stop,
    onProgress: async (done) => { setStatus(`${label}: combining ${frames.length} frames… ${Math.round(done * 100)}%`); await new Promise((res) => setTimeout(res, 0)); },
  });
  if (r.canceled) return { r, bytes: null };
  let data = r.data, fixed = null;
  const head = frames[0].header;
  const rep = repairFrame({ data, width: r.width, height: r.height, header: head });
  if (rep?.repaired) { data = rep.data; fixed = repairCards(rep); }
  const { extra, history } = combinedCards(frames, r, o);
  if (r.steps) { extra.push(['CALSTAT', calstat(r.steps), 'calibrations applied: B bias, D dark, F flat']); history.push(`Each calibrated first (${r.steps.join(', ')})`, ...calibHistory(r.steps)); }
  if (fixed) { extra.push(...fixed.extra); history.push(...fixed.history); }
  if (r.variance) extra.push(['EXTEND', true, 'a VARIANCE extension follows']);
  const primary = newFrameFile(head.cards, data, r.width, r.height, extra, history);
  if (!r.variance) return { r, bytes: primary };
  const vcards = varianceCards(head.cards, r.width, r.height, { history: ['The variance of each combined value (Mira MX Spec)'] });
  const vbytes = floatHduBytes(headerBytes(vcards), r.variance);
  const bytes = new Uint8Array(primary.length + vbytes.length);
  bytes.set(primary, 0); bytes.set(vbytes, primary.length);
  return { r, bytes };
}

function combineBusy(on) {
  combine.busy = on;
  for (const id of ['combineBtn', 'combineFolderBtn', 'combineAdd', 'combineAddOpen', 'combineClear']) $(id).disabled = on;
  $('combineStop').hidden = !on;
  if (!on) renderCombineList();
}

/** Combine the checked frames of the list; the result opens as a new frame. */
async function combineChosen() {
  const items = combine.list.filter((it) => it.checked);
  if (items.length < 2) { setStatus('Check two or more frames to combine', true); return; }
  const frames = items.map((it) => it.frame);
  combineBusy(true);
  try {
    const t0 = performance.now();
    const { r, bytes } = await combineToFile(frames, 'Combine frames');
    if (!bytes) { setStatus('Combining stopped; nothing was made'); return; }
    items.forEach((it, k) => { it.weight = r.weights ? r.weights[k] : null; });
    await openMadeFrame(bytes, stackName(frames[0].name, frames.length, settings.combineMethod));
    const wts = r.weights ? `, weighted ${fmtNum(Math.min(...r.weights))}–${fmtNum(Math.max(...r.weights))}` : '';
    const clip = isRejecting(settings.combineMethod) ? `, ${r.rejected.toLocaleString()} value${r.rejected === 1 ? '' : 's'} ${settings.combineMethod === 'esd' ? 'rejected as outliers' : 'clipped'}` : '';
    combine.result = `${frames.length} frames combined (${COMBINE_FRAME_METHODS[settings.combineMethod].toLowerCase()}${wts}${clip}) in ${((performance.now() - t0) / 1000).toFixed(1)} s${r.variance ? ', with a variance image' : ''}.`;
  } catch (err) { console.error(err); setStatus(`Could not combine the frames: ${err.message}`, true); } finally { combineBusy(false); }
}
els.combineBtn.addEventListener('click', combineChosen);

/** Combine files…: the FITS files of a folder, grouped by size and FILTER, each group into its folder's Combined folder. */
async function combineFolder() {
  const io = await chooseFolder({ setStatus }, { title: 'Mira MX Spec: choose the folder of frames to combine', id: 'mira-spec-combine', key: 'mira-spec-combine-folder', instead: 'Add the frames to the list and use Combine instead.' });
  if (!io) return;
  combineBusy(true);
  const lines = [];
  try {
    setStatus(`Reading the headers of the FITS files in ${io.name}…`);
    const files = await io.list(), items = [], problems = [];
    for (const f of files) {
      try { items.push(await bandFrame(f.source)); } catch (err) { problems.push(`${f.name}: ${err.message}`); }
    }
    if (!items.length) { setStatus(`No FITS frames in ${io.name}.`, true); return; }
    let last = null;
    for (const g of groupFrames(items)) {
      if (combine.stop) break;
      if (g.list.length < 2) { lines.push(`${g.key}: only 1 frame, not combined`); continue; }
      const name = stackName(g.list[0].name, g.list.length, settings.combineMethod);
      // A file already in the Combined folder is never replaced: said before the work, not after
      if (await io.exists('Combined', name)) { lines.push(`${g.key}: Combined/${name} is already there; move the Combined folder away first`); continue; }
      try {
        const { r, bytes } = await combineToFile(g.list, g.key);
        if (!bytes) { lines.push(`${g.key}: stopped; no file written`); break; }
        const where = await io.create('Combined', name, bytes);
        last = { bytes, name };
        lines.push(`${g.key}: ${g.list.length} frames combined (${COMBINE_FRAME_METHODS[settings.combineMethod].toLowerCase()}${r.weights ? ', weighted' : ''}) into ${io.name}/${where}`);
      } catch (err) { lines.push(`${g.key}: ${err.status === 409 ? `Combined/${name} is already there; move the Combined folder away first` : err.message.replace(/\.$/, '')}`); }
    }
    if (problems.length) lines.push(`Not read: ${problems.slice(0, 4).join('; ')}${problems.length > 4 ? ` and ${problems.length - 4} more` : ''}`);
    if (last) await openMadeFrame(last.bytes, last.name);
    combine.result = lines.join('. ') + '.';
    setStatus(lines[lines.length - 1] ?? 'Nothing combined');
  } catch (err) { console.error(err); setStatus(`Could not combine the files: ${err.message}`, true); } finally { combineBusy(false); }
}
$('combineFolderBtn').addEventListener('click', combineFolder);

function showCombineSettings() {
  if (!$('combineMethod').options.length) {
    for (const [k, label] of Object.entries(COMBINE_FRAME_METHODS)) $('combineMethod').add(new Option(label, k));
    for (const [k, label] of Object.entries(NORMALIZE)) $('combineNorm').add(new Option(label, k));
    for (const [k, label] of Object.entries(WEIGHTS)) $('combineWeight').add(new Option(label, k));
  }
  $('combineMethod').value = settings.combineMethod;
  $('combineSigma').value = String(settings.combineSigma);
  $('combineSigma').disabled = !['clipped-mean', 'winsorized'].includes(settings.combineMethod);
  $('combineNorm').value = settings.combineNorm;
  $('combineWeight').value = settings.combineWeight;
  $('combineWeight').disabled = !WEIGHTED.has(settings.combineMethod);
  $('combineCalib').checked = settings.combineCalib;
}
$('combineMethod').addEventListener('change', () => { settings.combineMethod = $('combineMethod').value; saveSettings(); showCombineSettings(); });
$('combineNorm').addEventListener('change', () => { settings.combineNorm = $('combineNorm').value; saveSettings(); });
$('combineWeight').addEventListener('change', () => { settings.combineWeight = $('combineWeight').value; saveSettings(); });
$('combineCalib').addEventListener('change', () => { settings.combineCalib = $('combineCalib').checked; saveSettings(); });
$('combineSigma').addEventListener('change', () => {
  const v = SCHEMA.combineSigma[0].check(Number($('combineSigma').value));
  if (v === undefined || $('combineSigma').value.trim() === '') { showCombineSettings(); setStatus('Clip (σ): 1–10', true); return; }
  settings.combineSigma = v; saveSettings();
});
showCombineSettings();
renderCombineList();

/** The frames added for arithmetic: B, C… */
const arith = { frames: [] };
function renderArith() {
  const f = state.frameRaw, list = els.arithList;
  list.innerHTML = '';
  const row = (letter, text, title = text) => { const li = document.createElement('li'); li.innerHTML = '<b></b><span></span>'; li.firstChild.textContent = letter; li.lastChild.textContent = text; li.lastChild.title = title; list.append(li); };
  if (f) {
    const p = processedFrame(), how = [p.calibrated ? 'calibrated' : '', p.repaired ? 'bad pixels repaired' : '', p.cosmic ? 'cosmic rays removed' : ''].filter(Boolean).join(', ');
    row('A', `${state.fileName}${how ? ` (${how})` : frameVarianceOf(state.fits, f.width, f.height) ? ' (with variance)' : ''}`);
  }
  arith.frames.forEach((g, i) => row(imageLetter(i + 1), `${g.name}${g.variance ? ' (with variance)' : ''}${f && (g.width !== f.width || g.height !== f.height) ? ` — ${g.width} × ${g.height}, not the frame's size` : ''}`));
  els.arithClear.disabled = !arith.frames.length;
}
els.arithAdd.addEventListener('click', async () => {
  let files;
  try { files = await pickFitsFiles('Add frames for arithmetic'); } catch (err) { setStatus(err.message, true); return; }
  if (!files.length) return;
  try {
    for (const file of files) { if (arith.frames.length >= 25) break; arith.frames.push(await readFrameFile(file)); }
    renderArith();
  } catch (err) { setStatus(`Could not add the frame: ${err.message}`, true); }
});
els.arithClear.addEventListener('click', () => { arith.frames = []; renderArith(); });

/** Work out the expression and open the result. */
async function runArith() {
  const f = state.frameRaw, src = els.arithExpr.value.trim();
  els.arithNote.textContent = '';
  if (!f || !src) { els.arithNote.textContent = src ? 'Open a 2-D frame first: it is A.' : 'Type an expression, such as A - B.'; return; }
  const A = processedFrame();
  // A's variance image: the file's own, while the frame is used as read (calibrating or cleaning it would change it)
  const aVariance = A.calibrated || A.repaired || A.cosmic ? null : frameVarianceOf(state.fits, f.width, f.height);
  const frameOf = (name) => { const i = letterIndex(name.toUpperCase()); return i === 0 ? { ...A, name: state.fileName, variance: aVariance } : arith.frames[i - 1] ?? null; };
  try {
    const t0 = performance.now();
    const c = compileImageExpression(src, (name) => {
      const g = frameOf(name);
      if (!g) return null;
      if (g.width !== f.width || g.height !== f.height) throw new SyntaxError(`${name.toUpperCase()} (${g.name}) is ${g.width} × ${g.height}, not the frame's ${f.width} × ${f.height}.`);
      return { data: g.data, header: g.header, ...(g.variance ? { variance: g.variance } : {}) };
    });
    // 64-bit when any frame used is (pixels.js, from Mira MX), so 32-bit integer and BITPIX −64 frames keep every digit
    const out = c.evaluate(new (c.images.some((n) => frameOf(n).data instanceof Float64Array) ? Float64Array : Float32Array)(f.width * f.height));
    // With a variance image for every frame used, the result gets one too (first-order error propagation)
    const vout = c.withVariance ? c.evaluateVariance(new Float32Array(f.width * f.height)) : null;
    const used = c.images.map((n) => `${n.toUpperCase()} = ${frameOf(n).name}`);
    const history = [];
    for (let i = 0; i < src.length; i += 50) history.push(`${i ? '  ' : 'Frame arithmetic by Mira MX Spec: '}${src.slice(i, i + 50)}`);
    history.push(...used.map((u) => `  ${u}`.slice(0, 72)));
    const extra = [['ARITHEXP', src.slice(0, 68), 'frame arithmetic expression']];
    if (vout) { extra.push(['EXTEND', true, 'a VARIANCE extension follows']); history.push('  with its variance: sum of (df/dX)^2 var(X) over the frames'); }
    let bytes = newFrameFile(f.header.cards, out, f.width, f.height, extra, history);
    if (vout) {
      const vbytes = floatHduBytes(headerBytes(varianceCards(f.header.cards, f.width, f.height, { comment: 'variance of each pixel, propagated from the frames used', history: ['First-order error propagation (Mira MX Spec frame arithmetic)'] })), vout);
      const joined = new Uint8Array(bytes.length + vbytes.length);
      joined.set(bytes, 0); joined.set(vbytes, bytes.length);
      bytes = joined;
    }
    let blank = 0;
    for (const v of out) if (v !== v) blank++;
    const name = `${fileBase(state.fileName)}-arith.fits`;
    await openMadeFrame(bytes, name);
    if (state.fileName === name) setStatus(`Made ${src} (${used.join(', ')}; ${f.width} × ${f.height}, ${Math.round(performance.now() - t0)} ms)${blank ? `, with ${blank.toLocaleString('en-US')} blank pixels` : ''}${vout ? ', with its variance image' : ''}. It is not saved yet: Save, File as FITS… keeps it.`);
  } catch (err) { els.arithNote.textContent = err.message; }
}
els.arithRun.addEventListener('click', runArith);
$('arithFuncs').textContent = Object.keys(IMAGE_MATH_FUNCTIONS).join(', ');
els.arithExpr.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runArith(); } });

/** Put the calibration settings into the controls. */
function showCalibSettings() {
  if (!els.calibCombine.options.length) for (const [k, label] of Object.entries(COMBINE_METHODS)) els.calibCombine.add(new Option(label, k));
  els.calibCombine.value = settings.calibCombine;
  els.calibSigma.value = String(settings.calibSigma);
  els.calibSigma.disabled = !isRejecting(settings.calibCombine) || settings.calibCombine === 'esd';
  els.calibFlatNorm.value = settings.calibFlatNorm;
  els.calibOn.checked = settings.calibOn;
}
els.calibCombine.addEventListener('change', () => { settings.calibCombine = els.calibCombine.value; saveSettings(); showCalibSettings(); syncCalib(); });
els.calibFlatNorm.addEventListener('change', () => { settings.calibFlatNorm = els.calibFlatNorm.value; saveSettings(); syncCalib(); });
els.calibOn.addEventListener('change', () => { settings.calibOn = els.calibOn.checked; saveSettings(); syncCalib(); });
els.calibSigma.addEventListener('change', () => {
  const v = SCHEMA.calibSigma[0].check(Number(els.calibSigma.value));
  if (v === undefined || els.calibSigma.value.trim() === '') { showCalibSettings(); setStatus('Clip (σ): 1–10', true); return; }
  settings.calibSigma = v; saveSettings(); syncCalib();
});
showCalibSettings();

let rectCache = null;
/**
 * The frame to show and extract: rectified when Rectify the frame is ticked
 * and a solution from along the slit fits it, else the frame as read. Also
 * shows the Rectify controls only when they can be used.
 */
function frameForView() {
  const raw = processedFrame(), w = raw ? solutionFor(raw.header) : null, m = w?.map;
  const ok = !!(raw && m && raw.wave.scale === 'pixel' && nDispOf(raw) === m.nPix && nSpatOf(raw) === m.nSpat);
  els.exRectBox.hidden = !ok;
  if (!ok || !els.exRectify.checked) return raw;
  const method = settings.rectMethod;
  if (rectCache?.raw !== raw || rectCache.map !== m || rectCache.method !== method) {
    const frame = rectifyFrame(raw, m, { method });
    frame.wave = { ...frame.wave, description: frame.wave.description.replace(/^rectified/, `rectified with ${w.from}`) };
    rectCache = { raw, map: m, method, frame };
  }
  return rectCache.frame;
}
/** Show and extract the rectified (or the original) frame after a change. */
function syncRectify() {
  if (!state.frameRaw) { els.exRectBox.hidden = true; return; }
  const f = frameForView();
  els.exRectSave.disabled = !f.rectified;
  const changed = f !== state.frame;
  state.frame = f;
  // Rectify the arc only changes what is shown: the arc is still extracted and calibrated in pixels
  const view = arcRectFrame() ?? f;
  const viewChanged = view !== state.viewFrame;
  if (viewChanged) { state.viewFrame = view; frameView.setFrame(view); }
  if (changed) { runExtraction(true); plot.fit(); }
  if (changed || viewChanged) {
    const shown = state.viewFrame;
    setStatus(shown.rectified ? `Rectified ${state.fileName} (${els.exRectMethod.selectedOptions[0].textContent.toLowerCase()} resampling): ${shown.wave.description}` : `${state.fileName} as read (not rectified)`);
  }
  if (state.uncal) renderCalibration();
}

let arcRectCache = null;
/** Rectify the arc: the arc frame straightened with the provisional fit along the slit, or null. */
function arcRectFrame() {
  const raw = processedFrame(), m = cal.sol2d;
  if (!cal.rectify || !m || !raw || cal.owner !== state.fileName || raw.wave.scale !== 'pixel' || nDispOf(raw) !== m.nPix || nSpatOf(raw) !== m.nSpat) return null;
  const method = settings.rectMethod;
  if (arcRectCache?.raw !== raw || arcRectCache.map !== m || arcRectCache.method !== method) {
    const frame = rectifyFrame(raw, m, { method });
    frame.wave = { ...frame.wave, description: frame.wave.description.replace(/^rectified/, 'rectified with the provisional calibration of this arc') };
    frame.provisional = true;
    arcRectCache = { raw, map: m, method, frame };
  }
  return arcRectCache.frame;
}

/** Save a rectified frame as FITS. */
function saveRectified(f, history) {
  download(new Blob([rectifiedFITS(f, { history })], { type: 'application/fits' }), safeFileName(`${state.fileName.replace(/\.(fits?|fts)(\.gz)?$/i, '')} rectified`, 'fits'));
}
els.calApply.addEventListener('click', () => {
  if (!cal.sol) return;
  claim();
  cal.apply = !cal.apply;
  setCurrent(state.uncal);
  setStatus(cal.apply ? `${state.fileName} shown with the calibration so far: ${state.raw.description.split(';')[0]}` : `${state.fileName} in pixels`);
});
els.calRectify.addEventListener('click', () => {
  if (!cal.sol2d) return;
  claim();
  cal.rectify = !cal.rectify;
  syncRectify();
});
els.calRectSave.addEventListener('click', () => {
  const f = state.viewFrame;
  if (!f?.provisional) return;
  saveRectified(f, [`Provisional wavelength solution of this arc along the slit,`, `orders ${cal.sol2d.orderX} x ${cal.sol2d.orderS}, rms ${fmt(cal.sol2d.rms)} A. Original file: ${state.fileName}`]);
});
els.exRectMethod.value = settings.rectMethod;
els.exRectify.addEventListener('change', syncRectify);
els.exRectMethod.addEventListener('change', () => { settings.rectMethod = els.exRectMethod.value; saveSettings(); syncRectify(); });
els.exRectSave.addEventListener('click', () => {
  const f = state.frame;
  if (!f?.rectified) return;
  const w = solutionFor(state.frameRaw?.header);
  const history = [`Wavelength solution from ${w?.from ?? 'an arc'} along the slit,`, `rms ${fmt(w?.map?.rms)} A. Original file: ${state.fileName}`];
  saveRectified(f, history);
});

/** Extract the current frame and show the result. */
function runExtraction(keepView = true) {
  const f = state.frame;
  if (!f) return;
  const r = extractFrame(f, state.source, ex, state.fileName);
  ex.trace = r.trace;
  ex.sky1d = r.sky;
  ex.center = r.trace.center[Math.floor(r.trace.center.length / 2)];
  showExtractSettings();
  lastOverlay = {
    center: r.trace.center, lower: r.opts.lower, upper: r.opts.upper,
    skyInner: r.opts.sky === 'none' ? 0 : r.opts.skyInner, skyOuter: r.opts.sky === 'none' ? 0 : r.opts.skyOuter,
    points: ex.whole ? [] : r.trace.points,
  };
  frameView.setOverlay(settings.extractOn ? lastOverlay : null);
  showSlitProfile();
  const lines = [];
  if (ex.whole) lines.push('Whole slit, no sky subtraction');
  else if (ex.traceOrder > 0) {
    const used = r.trace.points.filter((p) => p.used).length;
    lines.push(r.trace.points.length >= 2 ? `Trace: ${used} of ${r.trace.points.length} points, rms ${fmt(r.trace.rms)} px` : 'Trace: spectrum too faint to follow; using a straight aperture');
  }
  if (r.opts.method === 'optimal') lines.push(`Optimal: ${r.rejected} pixel${r.rejected === 1 ? '' : 's'} rejected (cosmic rays)`);
  if (r.fromVariance) lines.push('Errors from the frame\'s variance image (gain and read noise not used)');
  else if (f.variance && f.rectified) lines.push('Errors from gain and read noise: the rectified frame has no variance image');
  els.exInfo.textContent = lines.join('\n');
  setCurrent(r.spectrum, keepView);
  lastExtractSnr = medianSnr(r.spectrum.flux, r.spectrum.error);
  apPanel?.refresh();
}

/** The median of flux / error over a spectrum's columns. */
function medianSnr(flux, error) {
  const v = [];
  for (let i = 0; i < flux.length; i++) { const q = flux[i] / error[i]; if (Number.isFinite(q)) v.push(q); }
  v.sort((a, b) => a - b);
  return v.length ? v[v.length >> 1] : NaN;
}

// Aperture profile and S/N (Profile and S/N…): the frame along the trace, and the aperture and sky bands with the best S/N
var lastExtractSnr = NaN; // (var: set by the first extraction, which can run before this point at start-up)
var apPanel = initAperturePanel({
  frame: () => state.frame,
  trace: () => (state.frame && ex.trace?.center?.length === nDispOf(state.frame) ? ex.trace.center : null),
  settings: () => ex,
  apply: (o) => { Object.assign(ex, o); ex.whole = false; runExtraction(); plot.fitY(); },
  viewColumns: () => {
    const w = state.spectrum?.wave, f = state.frame;
    if (!w || !f || w.length !== nDispOf(f)) return null;
    const { from, to } = indexRange(w, plot.view.x0, plot.view.x1);
    return to > from ? { from, to } : null;
  },
  measuredSnr: () => lastExtractSnr,
  openPub: (spec) => openPubPlot(spec),
  fileName: () => state.raw?.name ?? 'frame',
  status: (t) => setStatus(t),
});
els.exProfile.addEventListener('click', () => apPanel.open());

function onExtractChange() {
  readExtractSettings();
  ex.whole = false;
  runExtraction();
  plot.fitY();
}
for (const el of [els.exCenter, els.exTrace, els.exLower, els.exUpper, els.exSky, els.exSkyInner, els.exSkyOuter, els.exGain, els.exRN, els.exBias]) el.addEventListener('change', onExtractChange);
els.exMethod.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ex.method = b.dataset.value;
  onExtractChange();
});
els.exFind.addEventListener('click', () => {
  readExtractSettings();
  ex.whole = false;
  ex.center = quickAperture(spatialProfile(state.frame)).peak;
  if (ex.sky === 'none') ex.sky = 'median';
  runExtraction();
  plot.fitY();
});
els.exWhole.addEventListener('click', () => { readExtractSettings(); ex.whole = true; runExtraction(); plot.fitY(); });
els.exShowSky.addEventListener('change', () => refresh(true));

/** Extract on or off (the Extract button): the EXTRACTION section, the aperture on the frame, and placing it with a click. */
let lastOverlay = null;
function setExtracting(on) {
  settings.extractOn = on;
  saveSettings();
  els.extractBtn.setAttribute('aria-pressed', String(on));
  els.exEnable.checked = on;
  frameView.setOverlay(on ? lastOverlay : null);
  updateToolCursor();
}
els.extractBtn.addEventListener('click', () => setExtracting(!settings.extractOn));
els.exEnable.addEventListener('change', () => setExtracting(els.exEnable.checked));
els.extractBtn.setAttribute('aria-pressed', String(settings.extractOn));
els.exEnable.checked = settings.extractOn;

frameView.onClick = (p) => {
  if (!settings.extractOn) return;
  readExtractSettings();
  ex.whole = false;
  ex.center = p.spat;
  if (ex.sky === 'none') ex.sky = 'median';
  runExtraction();
  plot.fitY();
};

frameView.onHover = (p) => {
  if (p) { showSlitProfile(p.disp); inspectAt(p); }
  if (!p) { setStatus(state.fileName || 'Ready'); return; }
  const f = state.frame;
  const [x, y] = f.dispAxis === 1 ? [p.disp + 1, p.spat + 1] : [p.spat + 1, p.disp + 1];
  setStatus(`Frame pixel X ${x}, Y ${y} · value ${f.data instanceof Float64Array ? fmtWide(p.value) : fmt(p.value)} · ${bpm.marking ? `click to mark a ${settings.pmShape === 'box' ? 'bad pixel, or drag a box' : settings.pmShape === 'column' ? 'bad column' : 'bad row'}; Shift+click clears` : 'click to extract here'}`);
};


// ---------------------------------------------------------------------------
// FRAME DISPLAY (from Mira MX): how a 2-D frame is shown, its slit profile, and Rotate and mirror

for (const [k, v] of Object.entries(STRETCHES)) $('frameStretch').add(new Option(v.label, k));
for (const [k, v] of Object.entries(COLORMAPS)) $('frameColormap').add(new Option(v.label, k));
function showFrameSettings() {
  $('frameScale').value = settings.frameScale; $('frameStretch').value = settings.frameStretch;
  $('frameColormap').value = settings.frameColormap; $('frameInvert').checked = settings.frameInvert;
  $('frameBoost').checked = settings.frameBoost; $('frameStretch').disabled = settings.frameBoost;
  $('frameProfileOn').checked = settings.frameProfile; $('frameProfileWrap').hidden = !settings.frameProfile;
  showFrameAdjust();
  frameView.setDisplay({ scale: settings.frameScale, stretch: settings.frameStretch, colormap: settings.frameColormap, invert: settings.frameInvert, boost: settings.frameBoost, contrast: settings.frameContrast, brightness: settings.frameBrightness });
}
/** The contrast and brightness controls, and Mouse adjust, as the settings have them. */
function showFrameAdjust() {
  $('frameContrast').value = Math.min(5, settings.frameContrast); $('frameContrastNum').value = settings.frameContrast;
  $('frameBrightness').value = settings.frameBrightness; $('frameBrightnessNum').value = settings.frameBrightness;
  $('frameMouseAdjust').checked = mouseAdjust;
  frameView.mouseAdjust = mouseAdjust;
  els.framePane.classList.toggle('mouse-adjust', mouseAdjust);
  updateToolCursor();
}
for (const id of ['frameScale', 'frameStretch', 'frameColormap', 'frameInvert', 'frameBoost', 'frameProfileOn']) {
  $(id).addEventListener('change', () => {
    settings.frameScale = $('frameScale').value; settings.frameStretch = $('frameStretch').value;
    settings.frameColormap = $('frameColormap').value; settings.frameInvert = $('frameInvert').checked;
    settings.frameBoost = $('frameBoost').checked;
    settings.frameProfile = $('frameProfileOn').checked;
    saveSettings();
    showFrameSettings();
    showSlitProfile();
    if (magnifierOpen()) drawMagnifier();
  });
}
var mouseAdjust = false; // (var: read by showFrameAdjust at start-up)
let adjustFrame = 0;
/** Set the contrast and brightness of the frame (clamped), redrawing it once per animation frame while they change. */
function setFrameAdjust(contrast, brightness, save = true) {
  if (Number.isFinite(contrast)) settings.frameContrast = Math.min(10, Math.max(0, contrast));
  if (Number.isFinite(brightness)) settings.frameBrightness = Math.min(1, Math.max(-1, brightness));
  showFrameAdjust();
  if (save) saveSettings();
  if (adjustFrame) return;
  adjustFrame = requestAnimationFrame(() => {
    adjustFrame = 0;
    frameView.setDisplay({ contrast: settings.frameContrast, brightness: settings.frameBrightness });
    if (magnifierOpen()) drawMagnifier();
  });
}
$('frameContrast').addEventListener('input', () => setFrameAdjust(Number($('frameContrast').value), NaN));
$('frameBrightness').addEventListener('input', () => setFrameAdjust(NaN, Number($('frameBrightness').value)));
$('frameContrastNum').addEventListener('change', () => setFrameAdjust(Number($('frameContrastNum').value), NaN));
$('frameBrightnessNum').addEventListener('change', () => setFrameAdjust(NaN, Number($('frameBrightnessNum').value)));
$('frameAdjustReset').addEventListener('click', () => { setFrameAdjust(1, 0); setStatus('Frame contrast 1, brightness 0'); });
/** Mouse adjust: a left drag on the frame changes the contrast and brightness. As in Mira MX, it is a mode of
 * the moment, not a setting: off when the program starts, and Esc (or B) ends it. */
function setMouseAdjust(on, announce = true) {
  if (on === mouseAdjust) return;
  mouseAdjust = on;
  showFrameAdjust();
  if (announce) setStatus(on ? 'Mouse adjust is on: drag on the frame to change the contrast (up and down) and the brightness (left and right); the frame inspection tools hold still while you drag. B or Esc turns it off' : 'Mouse adjust is off: drag with the right button to change the contrast and brightness');
}
$('frameMouseAdjust').addEventListener('change', () => setMouseAdjust($('frameMouseAdjust').checked));
let adjustHud = null;
frameView.onAdjust = ({ contrast, brightness, done }) => {
  setFrameAdjust(contrast, brightness, !!done);
  if (!adjustHud) { adjustHud = document.createElement('div'); adjustHud.className = 'adjust-hud'; els.framePane.append(adjustHud); }
  adjustHud.textContent = `contrast ${settings.frameContrast.toFixed(2)} · brightness ${settings.frameBrightness >= 0 ? '+' : ''}${settings.frameBrightness.toFixed(2)}`;
  adjustHud.hidden = false;
  clearTimeout(adjustHud.timer);
  if (done) adjustHud.timer = setTimeout(() => { adjustHud.hidden = true; }, 900);
};
showFrameSettings();

var profileColumn = null; // (var: read before this point at start-up) the column the slit profile shows (null: the middle)
/** Draw the slit profile at a column of the frame shown (the last one hovered, else the middle). */
function showSlitProfile(disp = profileColumn) {
  const f = state.viewFrame;
  if (!settings.frameProfile || !f || $('framePanel').hidden) return;
  const nD = f.dispAxis === 1 ? f.width : f.height;
  profileColumn = disp != null && disp < nD ? disp : null;
  const col = profileColumn ?? Math.floor(nD / 2);
  const p = slitProfile(f, col, 2);
  const ov = settings.extractOn && lastOverlay?.center?.length === nD ? lastOverlay : null;
  const marks = ov ? { center: ov.center[col], lower: ov.lower, upper: ov.upper, skyInner: ov.skyInner || null, skyOuter: ov.skyOuter || null } : null;
  drawSlitProfile($('frameProfile'), p, marks);
  lastProfile = { p, col, f };
}
var lastProfile = null; // (var: set by showSlitProfile, which runs at start-up) the slit profile drawn
$('frameProfilePub').addEventListener('click', () => {
  const lp = lastProfile;
  if (!lp?.p?.values.length) { setStatus('Open a 2-D frame first.', true); return; }
  const { p, col, f } = lp, spatial = f.dispAxis === 1 ? 'Y' : 'X', disp = f.dispAxis === 1 ? 'X' : 'Y';
  const x = Array.from(p.values, (_, s) => s + 1);
  openPubPlot({
    source: `Slit profile at ${disp} ${col + 1}${p.to > p.from ? ` (mean of ${disp} ${p.from + 1}–${p.to + 1})` : ''}`, file: `${(state.raw?.name ?? 'frame').replace(/\.[^.]*$/, '')}-slit-profile`,
    xLabel: `${spatial} (pixel)`, yLabel: 'Value', series: [{ name: 'Slit profile', x, y: Array.from(p.values), style: 'step' }],
  });
});
new ResizeObserver(() => showSlitProfile()).observe($('frameProfile'));

// ---------------------------------------------------------------------------
// FRAME INSPECTION (from Mira MX): row and column plots, pixel table, magnifier and region histogram of the frame shown

for (const n of PIXEL_TABLE_SIZES) $('inspectTableSize').add(new Option(`${n} × ${n}`, n));
for (const n of MAGNIFIER_FACTORS) $('inspectMagZoom').add(new Option(`${n}×`, n));
for (const [k, [label]] of Object.entries(MAGNIFIER_SIZES)) $('inspectMagSize').add(new Option(label, k));
for (const n of REGION_WIDTHS) $('inspectHistWidth').add(new Option(`${n} × ${n}`, n));
for (const [k, v] of Object.entries(REGION_SCALES)) $('inspectHistScale').add(new Option(v, k));
const INSPECT_CONTROLS = {
  inspectRowcol: 'inspectRowcol', inspectRowcolLog: 'inspectRowcolLog', inspectTableOn: 'inspectTable', inspectMag: 'inspectMag',
  inspectHist: 'inspectHist', inspectInSidebar: 'inspectInSidebar',
};
const INSPECT_CHOICES = {
  inspectRowcolStep: ['inspectRowcolStep', String], inspectTableSize: ['inspectTableSize', Number], inspectMagZoom: ['inspectMagZoom', Number],
  inspectMagSize: ['inspectMagSize', String], inspectHistWidth: ['inspectHistWidth', Number], inspectHistScale: ['inspectHistScale', String],
};
/** The pixel last inspected, in the frame view's dispersion and spatial pixels (kept when the mouse leaves the frame). */
let inspectPixel = null;
let inspectNow = { table: null, hist: null };
let inspectHome = null; // where the card sits over the plot

function showInspectSettings() {
  for (const [id, key] of Object.entries(INSPECT_CONTROLS)) $(id).checked = settings[key];
  for (const [id, [key]] of Object.entries(INSPECT_CHOICES)) $(id).value = String(settings[key]);
  if (!REGION_WIDTHS.includes(settings.inspectHistWidth)) $('inspectHistWidth').value = '25';
  // 9 × 9, offered before December 2026, is now 7 × 7
  if (!PIXEL_TABLE_SIZES.includes(settings.inspectTableSize)) settings.inspectTableSize = settings.inspectTableSize > 7 ? 7 : 5;
  $('inspectTableSize').value = String(settings.inspectTableSize);
  const anyOn = inspectAny();
  $('inspectEnable').checked = anyOn;
  $('inspectBtn').setAttribute('aria-pressed', String(anyOn));
  for (const [on, ids] of [['inspectRowcol', ['inspectRowcolLog', 'inspectRowcolStep']], ['inspectTable', ['inspectTableSize']], ['inspectMag', ['inspectMagZoom', 'inspectMagSize']], ['inspectHist', ['inspectHistWidth', 'inspectHistScale']]]) {
    for (const id of ids) $(id).disabled = !settings[on];
  }
  placeInspectCard();
  if (!settings.inspectMag) hideMagnifier();
}
const inspectOn = () => settings.inspectRowcol || settings.inspectTable || settings.inspectHist;
/** Whether any frame inspection tool is on (the card's tools or the magnifier): the Inspect button is pressed. */
const inspectAny = () => INSPECT_TOOLS.some((k) => settings[k]);
/**
 * Inspect (the toolbar button, key I, and Enable Frame Inspection): off turns every frame inspection tool off,
 * remembering which were on; on turns those back on (the row and column plots and the pixel table at first).
 */
function setInspecting(on) {
  if (on === inspectAny()) return;
  if (on) {
    const last = settings.inspectLast?.length ? settings.inspectLast : ['inspectRowcol', 'inspectTable'];
    for (const k of last) settings[k] = true;
  } else {
    settings.inspectLast = INSPECT_TOOLS.filter((k) => settings[k]);
    for (const k of INSPECT_TOOLS) settings[k] = false;
  }
  saveSettings(); showInspectSettings(); redrawInspection();
}
$('inspectBtn').addEventListener('click', () => setInspecting(!inspectAny()));
$('inspectEnable').addEventListener('change', (e) => setInspecting(e.target.checked));
function placeInspectCard() {
  const card = $('inspectCard'), slot = $('inspectCardSlot');
  inspectHome ??= { parent: card.parentNode, next: card.nextSibling };
  const home = inspectHome;
  if (settings.inspectInSidebar && card.parentNode !== slot) slot.append(card);
  else if (!settings.inspectInSidebar && card.parentNode !== home.parent) home.parent.insertBefore(card, home.next);
  card.classList.toggle('docked', !!settings.inspectInSidebar);
  cardMover?.applyCard(card);
  card.hidden = !(inspectOn() && state.viewFrame);
  $('inspectRowcolPart').hidden = !settings.inspectRowcol;
  $('inspectTablePart').hidden = !settings.inspectTable;
  $('inspectHistPart').hidden = !settings.inspectHist;
}
for (const [id, key] of Object.entries(INSPECT_CONTROLS)) {
  $(id).addEventListener('change', () => { settings[key] = $(id).checked; saveSettings(); showInspectSettings(); redrawInspection(); });
}
for (const [id, [key, conv]] of Object.entries(INSPECT_CHOICES)) {
  $(id).addEventListener('change', () => { settings[key] = conv($(id).value); saveSettings(); showInspectSettings(); redrawInspection(); });
}
$('inspectClose').addEventListener('click', () => setInspecting(false));

/** Inspect the frame at a pixel under the mouse ({disp, spat}). */
function inspectAt(p) {
  inspectPixel = { d: p.disp, s: p.spat };
  redrawInspection();
}
function clearInspection() {
  inspectPixel = null; inspectNow = { table: null, hist: null };
  frameView.setRegionBox(null);
  hideMagnifier();
  placeInspectCard();
}
function redrawInspection() {
  const f = frameView.frame;
  placeInspectCard();
  if (!f || !settings.inspectHist) frameView.setRegionBox(null);
  if (!f || !inspectOn()) return;
  const nD = frameView.nDisp, nS = frameView.nSpat;
  const at = inspectPixel && inspectPixel.d < nD && inspectPixel.s < nS ? inspectPixel : null;
  $('inspectHint').hidden = !!at;
  if (!at) {
    $('inspectTitle').textContent = '';
    for (const id of ['inspectRowPlot', 'inspectColPlot', 'inspectHistPlot']) drawLinePlot($(id), null);
    $('inspectTable').replaceChildren(); $('inspectHistStats').replaceChildren();
    inspectNow = { table: null, hist: null };
    return;
  }
  const { d, s } = at;
  const { x, y } = frameXY(f, d, s);
  const v = f.data[y * f.width + x];
  $('inspectTitle').textContent = `X ${x + 1}, Y ${y + 1} · ${fmt(v)}`;
  if (settings.inspectRowcol) {
    const cols = frameView.cols ?? { from: 0, to: nD };
    const from = Math.max(0, Math.floor(cols.from)), to = Math.min(nD - 1, Math.ceil(cols.to) - 1);
    const o = { log: settings.inspectRowcolLog, step: settings.inspectRowcolStep === 'step', format: fmt, textRight: 20 };
    const axisName = (dsp) => (f.dispAxis === 1) === dsp ? 'X' : 'Y';
    const row = rowValues(f, s, from, to), col = columnValues(f, d);
    const rowLabel = `Along the dispersion at ${axisName(false)} ${(f.dispAxis === 1 ? y : x) + 1}`, colLabel = `Along the slit at ${axisName(true)} ${(f.dispAxis === 1 ? x : y) + 1}`;
    drawLinePlot($('inspectRowPlot'), row, { ...o, marker: d, label: rowLabel });
    drawLinePlot($('inspectColPlot'), col, { ...o, marker: s, label: colLabel });
    inspectNow.row = { v: row, label: rowLabel, axis: axisName(true), log: o.log, step: o.step };
    inspectNow.col = { v: col, label: colLabel, axis: axisName(false), log: o.log, step: o.step };
  }
  if (settings.inspectTable) {
    const t = pixelTable(f, x, y, settings.inspectTableSize);
    inspectNow.table = t;
    const head = document.createElement('tr');
    head.append(Object.assign(document.createElement('th'), { textContent: 'y \\ x' }), ...t.columns.map((c) => Object.assign(document.createElement('th'), { textContent: c + 1 })));
    const rows = t.rows.map((r) => {
      const tr = document.createElement('tr');
      tr.append(Object.assign(document.createElement('th'), { textContent: r.y + 1 }));
      for (const c of r.cells) {
        const td = document.createElement('td');
        td.textContent = !c.inside ? '' : fmt(c.value);
        if (c.x === t.x && r.y === t.y) td.className = 'center';
        tr.append(td);
      }
      return tr;
    });
    $('inspectTable').replaceChildren(head, ...rows);
  }
  if (settings.inspectHist) {
    const n = REGION_WIDTHS.includes(settings.inspectHistWidth) ? settings.inspectHistWidth : 25;
    const h = regionHistogram(f, x, y, n);
    inspectNow.hist = h;
    const ds0 = f.dispAxis === 1 ? { d0: h.x0, s0: h.y0 } : { d0: h.y0, s0: h.x0 };
    frameView.setRegionBox({ ...ds0, n });
    $('inspectHistTitle').textContent = `Region ${n} × ${n}`;
    drawRegionHistogram($('inspectHistPlot'), h, settings.inspectHistScale === 'log');
    const st = h.stats, dl = $('inspectHistStats');
    const items = [['Mean', st.mean], ['Median', st.median], ['Std dev', st.std], ['Pixels', st.n], ['Min', st.min], ['Max', st.max]];
    dl.replaceChildren(...items.flatMap(([k, val]) => [Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: k === 'Pixels' ? String(val) : fmt(val) })]));
  }
}
const copyText = (text, what) => navigator.clipboard?.writeText(text).then(() => setStatus(`Copied the ${what} (tab-separated, ready to paste into a spreadsheet)`), () => setStatus('Could not copy to the clipboard', true));
$('inspectTableCopy').addEventListener('click', () => { if (inspectNow.table) copyText(pixelTableText(inspectNow.table, fmt), 'pixel table'); });
/** The frame inspection's plots in the Publication plot window: the row, the column and the region histogram. */
function inspectPub(which) {
  const it = inspectNow[which];
  if (!it) { setStatus('Point at the frame first: the plot follows the mouse.', true); return; }
  const file = (state.raw?.name ?? 'frame').replace(/\.[^.]*$/, '');
  if (which === 'hist') {
    const h = it, x = Array.from(h.counts, (_, i) => h.bins.lo + (i + 0.5) * h.bins.width);
    openPubPlot({ source: `Region ${h.n} × ${h.n} pixels around X ${h.x + 1}, Y ${h.y + 1}`, file: `${file}-histogram`, xLabel: 'Pixel value', yLabel: 'Pixels',
      logY: settings.inspectHistScale === 'log', yMin: settings.inspectHistScale === 'log' ? null : 0, xMin: h.bins.lo, xMax: h.bins.lo + h.bins.count * h.bins.width, series: [{ name: 'Histogram', x, y: Array.from(h.counts), style: 'step' }] });
    return;
  }
  const { v } = it, x = Array.from(v.values, (_, i) => v.from + i + 1);
  openPubPlot({ source: it.label, file: `${file}-${which}`, xLabel: `${it.axis} (pixel)`, yLabel: 'Value', logY: !!it.log,
    series: [{ name: which === 'row' ? 'Row' : 'Column', x, y: Array.from(v.values), style: it.step ? 'step' : 'line' }] });
}
$('inspectRowPub').addEventListener('click', () => inspectPub('row'));
$('inspectColPub').addEventListener('click', () => inspectPub('col'));
$('inspectHistPub').addEventListener('click', () => inspectPub('hist'));
$('inspectHistCopy').addEventListener('click', () => { if (inspectNow.hist) copyText(regionHistogramText(inspectNow.hist, fmt), 'region histogram'); });

// The magnifier: a loupe that follows the mouse over the frame
const loupe = document.createElement('canvas');
loupe.className = 'magnifier';
loupe.hidden = true;
loupe.setAttribute('aria-hidden', 'true');
document.body.append(loupe);
let loupeAt = null; // {clientX, clientY, x, y}: the mouse, and where it is in the frame canvas
const magnifierOpen = () => settings.inspectMag && !loupe.hidden;
function hideMagnifier() { loupe.hidden = true; loupeAt = null; }
frameView.onPointer = (e) => {
  if (!e || !settings.inspectMag || !frameView.image) { hideMagnifier(); return; }
  const r = $('frameCanvas').getBoundingClientRect(), a = frameView.area;
  const x = e.clientX - r.left, y = e.clientY - r.top;
  if (x < a.x || x > a.x + a.w || y < a.y || y > a.y + a.h) { hideMagnifier(); return; }
  loupeAt = { clientX: e.clientX, clientY: e.clientY, x, y };
  loupe.hidden = false;
  drawMagnifier();
};
function drawMagnifier() {
  if (!loupeAt || !frameView.image) return;
  const size = (MAGNIFIER_SIZES[settings.inspectMagSize] ?? MAGNIFIER_SIZES.m)[1];
  const zoom = settings.inspectMagZoom;
  const dpr = window.devicePixelRatio || 1;
  if (loupe.width !== Math.round(size * dpr)) { loupe.width = loupe.height = Math.round(size * dpr); }
  loupe.style.width = loupe.style.height = `${size}px`;
  // Beside the mouse, kept on the screen
  let left = loupeAt.clientX + 24, top = loupeAt.clientY - size - 16;
  if (left + size > window.innerWidth - 4) left = loupeAt.clientX - size - 24;
  if (top < 4) top = loupeAt.clientY + 24;
  loupe.style.left = `${Math.max(4, left)}px`; loupe.style.top = `${Math.max(4, Math.min(window.innerHeight - size - 4, top))}px`;
  const g = loupe.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.imageSmoothingEnabled = false;
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  const a = frameView.area, cols = frameView.cols ?? { from: 0, to: frameView.nDisp };
  const { sx, sy } = frameView.pixelScale;
  const nS = frameView.nSpat;
  // The frame point under the mouse (fractional pixels: dispersion from the left, image rows from the top)
  const fd = cols.from + ((loupeAt.x - a.x) / a.w) * (cols.to - cols.from);
  const fr = ((loupeAt.y - a.y) / a.h) * nS;
  const zx = sx * zoom, zy = sy * zoom; // loupe pixels per frame pixel
  const bar = 16, cy = (size - bar) / 2; // the zoom strip at the bottom, and the center of the picture above it
  g.drawImage(frameView.image, 0, 0, frameView.nDisp, nS, size / 2 - fd * zx, cy - fr * zy, frameView.nDisp * zx, nS * zy);
  // Outline the pixel under the mouse
  const d = Math.floor(fd), r = Math.floor(fr);
  const px = size / 2 + (d - fd) * zx, py = cy + (r - fr) * zy;
  g.strokeStyle = 'rgba(0,0,0,0.8)'; g.lineWidth = 3; g.strokeRect(px, py, zx, zy);
  g.strokeStyle = '#ffbe50'; g.lineWidth = 1.2; g.strokeRect(px, py, zx, zy);
  g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, size - bar, size, bar);
  g.fillStyle = '#dde3ee'; g.font = '10px system-ui, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
  g.fillText(`${zoom}×`, size / 2, size - bar / 2);
}
/** A new frame (or a change of the columns in view): show the same pixel if it is still on the frame. */
frameView.onFrame = (isNew) => {
  if (isNew && inspectPixel && (inspectPixel.d >= frameView.nDisp || inspectPixel.s >= frameView.nSpat)) inspectPixel = null;
  if (isNew) hideMagnifier();
  redrawInspection();
};
showInspectSettings();

/** The turn of a frame since its file was opened, as one of the buttons' operations ('' for none). */
function turnSoFar(fits, idx) { return fits?.turns?.[idx] ?? ''; }

/** Turn or mirror the 2-D frame shown, in its file (not saved yet: Save writes it). With `reset`, turn it back. */
function turnFrame(op, reset = false) {
  const fits = state.fits, src = state.source;
  if (!fits || src?.kind !== '2d') { setStatus('Open a 2-D frame to rotate or mirror it', true); return; }
  const idx = src.hdu;
  let r;
  try { r = reorientFile(fits.buffer, fits.hdus, idx, op); } catch (err) { setStatus(`The frame was not turned: ${err.message}`, true); return; }
  let nf;
  try { nf = parseFITS(r.bytes.buffer); } catch (err) { setStatus(`The frame was not turned: ${err.message}`, true); return; }
  nf.fileHandle = fits.fileHandle; nf.localPath = fits.localPath; nf.converted = fits.converted;
  nf.turns = { ...fits.turns, [idx]: addTurn(turnSoFar(fits, idx), op) };
  // edited headers are in the new bytes now; what wasn't saved still isn't
  nf.hdus.forEach((h, i) => { h.dirty = !!fits.hdus[i]?.dirty || i === idx; });
  const sources = findSpectra(nf);
  for (const o of state.overlays) {
    if (o.origin?.fits !== fits) continue;
    const s2 = sources.find((x) => x.id === o.origin.source?.id);
    o.origin = { ...o.origin, fits: nf, sources, source: s2 ?? o.origin.source };
  }
  adoptFile({ fits: nf, fileName: state.fileName, fileBytes: null, sources });
  const s2 = sources.find((x) => x.kind === '2d' && x.hdu === idx) ?? sources[0];
  if (s2) { selectSource(s2); plot.fit(); } else showNothing();
  syncHeaderSave();
  const what = reset ? 'frame back in the orientation it had when opened' : `frame ${reorientWords(op)}`;
  setStatus(`${state.fileName}: ${what}, with its wavelength keywords and DISPAXIS changed to match; not saved yet (Save writes the file)${r.notes.length ? `. ${r.notes.join(' ')}` : ''}`);
}
for (const b of document.querySelectorAll('#framePanel [data-turn]')) b.addEventListener('click', () => turnFrame(b.dataset.turn));
$('frameTurnReset').addEventListener('click', () => {
  const src = state.source;
  if (!state.fits || src?.kind !== '2d') { setStatus('Open a 2-D frame to rotate or mirror it', true); return; }
  const sofar = turnSoFar(state.fits, src.hdu);
  if (!sofar) { setStatus('The frame is already in the orientation it had when opened'); return; }
  turnFrame(sofar, true);
});

// ---------------------------------------------------------------------------
// Wavelength calibration

/** Identification work on the current (uncalibrated) spectrum. */
const cal = {
  /** @type {import('./wavecal.js').Peak[]} */ peaks: [],
  /** @type {import('./wavecal.js').LineID[]} */ ids: [],
  /** @type {import('./wavecal.js').Solution|null} */ sol: null,
  /** Along the slit, for a long-slit arc: the lines followed band by band, and λ(column, row). */
  /** @type {import('./wavecal.js').ArcPoint[]} */ points: [],
  /** @type {import('./wavecal.js').Solution2D|null} */ sol2d: null,
  nPix: 0,
  owner: '', // the file whose spectrum the lines were found in
  pick: null, // pixel of the line being identified
  on: false, // the Calibrate tool is on (its section is shown and its lines marked)
  apply: false, // Apply to the arc: the arc shown in wavelength with the fit so far
  rectify: false, // Rectify the arc: the arc frame shown straightened with the fit along the slit so far
};

for (const [k, v] of Object.entries(LINE_LISTS)) els.calList.add(new Option(v.label, k));
els.calList.value = 'henehg';
const currentList = () => LINE_LISTS[els.calList.value].lines;

/** Add (or replace) a line list for calibration, such as one fetched from NIST. */
function addCalibrationList(key, label, lines) {
  LINE_LISTS[key] = { label, lines: [...lines].sort((a, b) => a[0] - b[0]) };
  let opt = [...els.calList.options].find((o) => o.value === key);
  if (!opt) { opt = new Option(label, key); els.calList.add(opt); }
  opt.textContent = label;
  els.calList.value = key;
  if (state.uncal) renderCalibration();
}

/** The calibrated version of a spectrum, when a solution is in use and fits it. */
function calibrate(s) {
  if (s.waveUnit !== 'pixel') return s;
  // Apply to the arc: the arc being calibrated, in wavelength with the fit so far
  if (cal.apply && cal.sol && s === state.uncal && cal.owner === state.fileName && s.flux.length === cal.nPix) {
    const along = !!(cal.sol2d && s.slitCenter?.length === cal.nPix && s.nSpat === cal.sol2d.nSpat);
    const waves = along ? waves2D(cal.sol2d, s.slitCenter) : solutionWaves(cal.sol);
    const used = cal.sol.lines.filter((l) => l.used).length;
    const desc = `provisional calibration from this arc (order ${cal.sol.order}, ${used} lines, rms ${fmt(along ? cal.sol2d.rms : cal.sol.rms)} Å${along ? ', along the slit' : ''})`;
    return { ...s, wave: waves, waveUnit: 'Å', waveLabel: 'Wavelength', scale: 'calibrated', description: `${desc}; ${s.description}`, pixelWaves: waves, provisional: true };
  }
  const w = solutionFor(s.header);
  if (!w || s.flux.length !== w.nPix) return s;
  // A long-slit solution, and a spectrum extracted along a trace on a frame of the same size: the wavelengths of its own rows
  const along = !!(w.map && s.slitCenter?.length === w.nPix && s.nSpat === w.map.nSpat);
  const waves = along ? waves2D(w.map, s.slitCenter) : w.waves;
  const desc = along
    ? `calibrated from ${w.from} along the slit (2-D, ${w.map.parts ? '' : `orders ${w.map.orderX} × ${w.map.orderS}, `}rms ${fmt(w.map.rms)} Å) at row ${(s.slitCenter[s.slitCenter.length >> 1] + 1).toFixed(1)}`
    : `calibrated from ${w.from} (${w.fit})`;
  const out = { ...s, wave: waves, waveUnit: 'Å', waveLabel: 'Wavelength', scale: 'calibrated', description: `${desc}; ${s.description}`, pixelWaves: waves };
  if (!els.calResample.checked) return out;
  const r = resampleLinear(waves, s.flux, s.error, evenGrid(waves));
  return { ...out, wave: r.wave, flux: r.flux, error: r.error, scale: 'linear', description: `${desc}, resampled to ${fmt(r.wave[1] - r.wave[0])} Å steps; ${s.description}` };
}

// ---------------------------------------------------------------------------
// A solution in the header: an arc saved with its calibration

const headerMemo = new WeakMap();
/** The wavelength solution a header carries (WAVESOL and the WS keywords), in the shape wavecalFor gives; or null. */
function headerCal(header) {
  if (!header || typeof header !== 'object') return null;
  if (headerMemo.has(header)) return headerMemo.get(header);
  const r = readSolution(header);
  const w = r && {
    nPix: r.sol.nPix, from: 'the solution in its header', fit: `order ${r.sol.order}, rms ${fmt(r.sol.rms)} Å`,
    waves: solutionWaves(r.sol), map: r.map, header: true,
  };
  headerMemo.set(header, w || null);
  return w || null;
}
/** The solution for a spectrum or frame: the one in its own header, else the arcs in use. */
const solutionFor = (header) => headerCal(header) ?? wavecalFor(header);

/** Save the arc being calibrated with the calibration so far written into its header. */
els.calHdrSave.addEventListener('click', async () => {
  const u = state.uncal;
  if (!cal.sol || !u || cal.owner !== state.fileName) return;
  const f = state.frameRaw;
  const header = f?.header ?? u.header;
  const two = !!(f && cal.sol2d && nDispOf(f) === cal.sol2d.nPix && nSpatOf(f) === cal.sol2d.nSpat);
  const axis = f ? f.dispAxis : 1;
  const cards = keptCards(header);
  if (f && !cards.some(([k]) => k === 'DISPAXIS')) cards.push(['DISPAXIS', axis, 'dispersion axis']);
  cards.push(...solutionCards(cal.sol, two ? cal.sol2d : null, { axis, from: state.fileName }));
  const hdu = f
    ? imageHDU({ data: f.data, axes: [f.width, f.height], bitpix: floatBitpix(f.data), cards })
    : imageHDU({ data: u.flux, axes: [u.flux.length], bitpix: -32, cards });
  const name = safeFileName(`${state.fileName.replace(/\.(fits?|fts)(\.gz)?$/i, '')} calibrated`, 'fits');
  if ((await download(new Blob([writeFITSFile([hdu])], { type: 'application/fits' }), name)) === false) return;
  const used = cal.sol.lines.filter((l) => l.used).length;
  setStatus(`Saved ${name}: the arc with its calibration in the header (order ${cal.sol.order}, ${used} lines${two ? ', and the fit along the slit' : ''}). Opened again, it is in wavelength${two ? ', and Rectify the frame straightens it' : ''}.`);
});

// ---------------------------------------------------------------------------
// The solutions in use: one arc, or several to interpolate between

let arcsVersion = 0;
const wavecalMemo = new WeakMap();
const NO_HEADER = {};
/** Interpolating between arcs: the option is on and there are 2 arcs or more. */
const trendOn = () => settings.calTrend && state.arcs.length >= 2;
const arcValue = (a) => (settings.calTrendKey === 'airmass' ? a.airmass : a.time);
/** Something about the arcs or how they are combined changed: calibrate again. */
function arcsChanged() {
  arcsVersion++;
  rectCache = null;
  if (state.uncal) setCurrent(state.uncal);
  syncRectify();
  renderArcList();
}

/**
 * The wavelength solution for a spectrum with this header: the arc in use,
 * or, when interpolating, the arcs around it by time or airmass, weighted.
 * @returns {{nPix: number, from: string, fit: string, waves: Float64Array, map: object|null, weights?: number[]}|null}
 */
function wavecalFor(header) {
  const arcs = state.arcs;
  if (!arcs.length) return null;
  const memoKey = header && typeof header === 'object' ? header : NO_HEADER;
  const memo = wavecalMemo.get(memoKey);
  if (memo?.version === arcsVersion) return memo.w;
  let w;
  const placed = arcs.filter((a) => Number.isFinite(arcValue(a)));
  if (!trendOn() || placed.length < 2) {
    const a = arcs[arcs.length - 1];
    const note = trendOn() ? `; fewer than 2 arcs have ${TREND_KEYS[settings.calTrendKey]}, so the last one is used` : '';
    w = { nPix: a.sol.nPix, from: a.from + note, fit: `order ${a.sol.order}, rms ${fmt(a.sol.rms)} Å`, waves: a.waves, map: a.map };
  } else {
    const k = settings.calTrendKey, label = TREND_KEYS[k];
    const x = trendValue(header, k);
    const { weights, beyond, order } = trendWeights(placed.map(arcValue), x, settings.calTrendBeyond, settings.calTrendOrder);
    const fit = placed.length === 2 && order === 1 ? 'interpolated' : `fitted (order ${order}, ${placed.length} arcs)`;
    const used = placed.map((a, i) => ({ a, w: weights[i] })).filter((p) => p.w);
    const names = listWords(used.map((p) => `${p.a.from} (×${String(+p.w.toFixed(3)).replace('-', '−')})`));
    const how = !Number.isFinite(x) ? `no ${label} in this spectrum, so the mean of the arcs`
      : `${beyond ? `${beyond === 'before' ? 'before the first arc' : 'after the last arc'}, ${settings.calTrendBeyond === 'extrapolate' ? `${fit}, extrapolated` : 'held at the nearest arc'}` : fit} by ${label} to ${formatTrendValue(k, x)}`;
    const maps = placed.map((a) => a.map);
    const mapsOk = maps.every((m) => m && m.nSpat === maps[0].nSpat);
    const rms = Math.sqrt(used.reduce((t, p) => t + Math.abs(p.w) * p.a.sol.rms ** 2, 0) / used.reduce((t, p) => t + Math.abs(p.w), 0));
    w = {
      nPix: placed[0].sol.nPix, from: `${names}, ${how}`, fit: `rms ${fmt(rms)} Å`,
      waves: blendWaves(placed.map((a) => a.waves), weights), map: mapsOk ? blend2D(maps, weights) : null, weights,
    };
  }
  wavecalMemo.set(memoKey, { version: arcsVersion, w });
  return w;
}

/** The list of arcs under Interpolate between arcs. */
function renderArcList() {
  els.calTrendBox.hidden = !settings.calTrend;
  els.calUse.textContent = settings.calTrend ? 'Add this arc' : 'Use this solution';
  els.calUse.title = settings.calTrend ? 'Add this arc to the arcs to interpolate between (an arc from the same file is replaced)' : 'Apply this solution to spectra and frames of the same length that have no wavelength scale';
  if (!settings.calTrend) return;
  const k = settings.calTrendKey, label = TREND_KEYS[k];
  const items = [...state.arcs].sort((a, b) => (arcValue(a) || Infinity) - (arcValue(b) || Infinity)).map((a) => {
    const li = document.createElement('li');
    const name = document.createElement('span'); name.className = 'arc-name'; name.textContent = a.from; name.title = `${a.from}\n${a.sol.nPix} pixels${a.map ? ', along the slit' : ''}, rms ${fmt(a.sol.rms)} Å`;
    const v = document.createElement('span'); v.className = 'arc-value';
    if (Number.isFinite(arcValue(a))) v.textContent = formatTrendValue(k, arcValue(a));
    else { v.textContent = `no ${label}`; v.classList.add('arc-missing'); }
    const x = document.createElement('button'); x.type = 'button'; x.className = 'btn icon remove-x'; x.textContent = '×'; x.title = 'Stop using this arc'; x.setAttribute('aria-label', `Remove ${a.from}`);
    x.addEventListener('click', () => { state.arcs = state.arcs.filter((b) => b !== a); arcsChanged(); });
    const text = document.createElement('div'); text.className = 'arc-text'; text.append(name, v);
    li.append(text, x);
    return li;
  });
  if (state.arcs.length < 2) {
    const li = document.createElement('li'); li.className = 'arc-empty';
    li.textContent = state.arcs.length ? 'Calibrate the next arc and click Add this arc' : 'Calibrate each arc and click Add this arc';
    items.push(li);
  }
  els.calArcList.replaceChildren(...items);
}

/** Plot x of a (0-based) pixel of the current spectrum, and the reverse. */
function xOfPix(pix) {
  const r = state.raw;
  if (r?.pixelWaves) {
    // Between the pixels' wavelengths (straight on past the ends)
    const w = r.pixelWaves, n = w.length;
    const i = Math.max(0, Math.min(n - 2, Math.floor(pix)));
    return w[i] + (w[i + 1] - w[i]) * (pix - i);
  }
  return pix + 1;
}
function pixOfX(x) {
  const r = state.raw;
  if (r?.pixelWaves) return fractionalIndex(r.pixelWaves, x);
  return x - 1;
}

/** Called when the current spectrum changes. */
function updateCalibrationPanel() {
  const u = state.uncal;
  const show = !!u && (u.waveUnit === 'pixel' || state.arcs.length > 0);
  els.calPanel.hidden = !show;
  els.calBtn.disabled = els.calEnable.disabled = !show;
  updateToolCursor();
  if (!show) { plot.marks = []; return; }
  if (u.flux.length !== cal.nPix) { cal.peaks = []; cal.ids = []; cal.sol = null; cal.sol2d = null; cal.points = []; cal.pick = null; cal.nPix = u.flux.length; }
  // Identifications belong to the spectrum they were made on; on another file
  // the panel only reports the solution in use until Find lines starts afresh
  cal.mine = !cal.owner || cal.owner === state.fileName;
  const usable = u.waveUnit === 'pixel';
  for (const b of [els.calFind, els.calAuto]) b.disabled = !usable;
  els.calSlitRow.hidden = !(usable && state.frame);
  els.calHint.textContent = usable
    ? 'Extract an arc lamp (Whole slit), then Find lines and Auto identify, or click a line in the plot to identify it yourself.'
    : 'This spectrum already has a wavelength scale.';
  renderCalibration();
}

function refit() {
  cal.sol = cal.ids.length >= 2 ? fitSolution(cal.ids, Number(els.calOrder.value), cal.nPix, { reject: settings.calReject, rejectPix: settings.calRejectPix }) : null;
  if (cal.sol) cal.ids = cal.sol.lines.map(({ residual, used, ...l }) => l);
  fitAlongSlit();
  if (cal.apply && state.uncal) setCurrent(state.uncal, true);
  if (cal.rectify) syncRectify();
  renderCalibration();
}

/**
 * A long-slit arc: follow the lines used in the fit along the slit, band by
 * band, from the rows the spectrum was extracted from, and fit λ(column, row).
 */
function fitAlongSlit() {
  cal.points = []; cal.sol2d = null;
  const f = state.frameRaw && processedFrame();
  if (!cal.sol || !f || state.frame !== f || !els.calAlongSlit.checked || nDispOf(f) !== cal.nPix) return;
  const lines = cal.sol.lines.filter((l) => l.used);
  const start = ex.whole ? undefined : ex.center;
  cal.points = traceArcLines(f, lines, { start });
  cal.sol2d = fitSolution2D(cal.points, cal.sol.order, Number(els.calSlitOrder.value), cal.nPix, nSpatOf(f), { reject: settings.calReject, minResidual: settings.calRejectPix * Math.abs(meanDispersion(cal.sol)) });
}

function renderCalibration() {
  // Marks on the plot: found lines as ticks, identified lines labeled
  const mine = cal.mine !== false;
  const rows = !mine ? [] : cal.sol ? cal.sol.lines : cal.ids.map((l) => ({ ...l, residual: NaN, used: l.use !== false }));
  // Found lines not identified yet: the wavelength the fit so far predicts (≈), in amber when no list line is near it
  const preds = mine && settings.calPredict ? new Map(predictUnidentified(cal.peaks, rows, cal.sol, currentList()).map((q) => [q.pix, q])) : new Map();
  const marks = mine ? cal.peaks.map((p) => {
    const q = preds.get(p.pix);
    return q ? { x: xOfPix(p.pix), label: `≈${q.wave.toFixed(1)}`, sparse: true, color: q.inList ? 'rgba(160,172,196,0.95)' : '#e8b86b' } : { x: xOfPix(p.pix), color: 'rgba(138,148,168,0.9)' };
  }) : [];
  for (const l of rows) marks.push({ x: xOfPix(l.pix), label: l.wave.toFixed(2), full: true, color: l.use === false ? 'rgba(138,148,168,0.6)' : l.used ? '#5fe0c8' : '#ff7a7a' });
  if (cal.pick !== null && mine) marks.push({ x: xOfPix(cal.pick), full: true, color: '#ffbe50' });
  plot.marks = cal.on ? marks : [];
  plot.draw();
  // The points followed along the slit, on the arc frame
  frameView.setArcPoints(cal.on && mine && state.frame && state.frame === processedFrame() && state.viewFrame === state.frame && cal.sol2d ? cal.sol2d.points : null);

  // Table
  const tb = els.calTable.tBodies[0];
  tb.innerHTML = '';
  rows.forEach((l, k) => {
    const tr = document.createElement('tr');
    if (l.use === false) tr.className = 'off'; else if (!l.used) tr.className = 'rejected';
    const td = (t, cls) => { const c = document.createElement('td'); c.textContent = t; if (cls) c.className = cls; return c; };
    const use = document.createElement('input');
    use.type = 'checkbox'; use.checked = l.use !== false; use.title = 'Use in the fit';
    use.addEventListener('change', () => { cal.ids[k].use = use.checked; refit(); });
    const del = document.createElement('button');
    del.className = 'btn icon remove-x'; del.type = 'button'; del.textContent = '×'; del.title = 'Remove'; del.setAttribute('aria-label', `Remove ${l.wave}`);
    del.addEventListener('click', () => { cal.ids.splice(k, 1); refit(); });
    const c5 = document.createElement('td'); c5.append(use);
    const c6 = document.createElement('td'); c6.append(del);
    tr.append(td((l.pix + 1).toFixed(2)), td(l.wave.toFixed(2)), td(l.label ?? '', 'name'), td(Number.isFinite(l.residual) ? l.residual.toFixed(3) : '—'), c5, c6);
    tb.append(tr);
  });
  els.calTableWrap.hidden = rows.length === 0;

  const info = [];
  if (mine && cal.peaks.length) info.push(`${cal.peaks.length} lines found`);
  if (mine && cal.sol) {
    const used = cal.sol.lines.filter((l) => l.used).length;
    info.push(`Fit: order ${cal.sol.order}, rms ${fmt(cal.sol.rms)} Å, ${used} of ${cal.sol.lines.length} lines`);
    info.push(`${fmt(solutionWaves(cal.sol)[0])} – ${fmt(solutionWaves(cal.sol)[cal.nPix - 1])} Å, ${fmt(meanDispersion(cal.sol))} Å/pixel`);
  }
  if (mine && cal.sol && state.frame && els.calAlongSlit.checked && !els.calSlitRow.hidden) {
    const s2 = cal.sol2d;
    if (s2) {
      const t = tiltPixels(s2);
      info.push(`Along the slit: ${s2.points.filter((p) => p.used).length} points from ${s2.nLines} lines, orders ${s2.orderX} × ${s2.orderS}, rms ${fmt(s2.rms)} Å`);
      info.push(`The lines tilt ${fmt(Math.abs(t))} pixels across the slit${Math.abs(t) < 0.2 ? ' (a 1-D solution would do)' : ''}`);
    } else info.push('Along the slit: too few points to fit; the 1-D solution is used');
  }
  if (trendOn()) {
    const placed = state.arcs.filter((a) => Number.isFinite(arcValue(a)));
    const ord = Math.min(settings.calTrendOrder, new Set(placed.map(arcValue)).size - 1);
    let line = `In use: ${state.arcs.length} arcs, ${ord >= 1 ? `a trend of order ${ord}` : 'their mean'} in ${TREND_KEYS[settings.calTrendKey]}`;
    if (ord >= 1 && placed.length > ord + 1) {
      // How far the arcs scatter about the trend, at the middle of the spectrum
      const mid = placed[0].waves.length >> 1;
      line += `; the arcs scatter ${fmt(trendScatter(placed.map(arcValue), placed.map((a) => a.waves[mid]), ord))} Å about it`;
    }
    info.push(line);
    const u = state.uncal;
    const w = u?.waveUnit === 'pixel' ? wavecalFor(u.header) : null;
    if (w && w.nPix === u.flux.length && w.weights) info.push(`This spectrum: ${w.from}`);
  } else if (state.arcs.length) {
    const a = state.arcs[state.arcs.length - 1];
    info.push(`In use: solution from ${a.from} (${a.sol.nPix} pixels${a.map ? ', along the slit' : ''})`);
  }
  els.calInfo.textContent = info.join('\n');
  // Use this solution (Add this arc): grayed out once done, until the fit changes (as Mira MX's apply-once buttons)
  const inUse = !!cal.sol && (settings.calTrend ? state.arcs.some((a) => a.sol === cal.sol) : state.arcs.length === 1 && state.arcs[0].sol === cal.sol);
  els.calUse.disabled = !cal.sol || !mine || inUse;
  if (inUse) els.calUse.title = 'Done: this solution is in use. Change the fit (or calibrate another arc) to use it again.';
  $('calUseState').hidden = !inUse;
  $('calUseState').textContent = inUse ? (settings.calTrend ? `✓ This arc is among the ${state.arcs.length} interpolated` : '✓ In use for spectra and frames of the same length with no wavelength scale') : '';
  const arcRectOk = !!(mine && cal.sol2d && state.frameRaw && nDispOf(state.frameRaw) === cal.sol2d.nPix && nSpatOf(state.frameRaw) === cal.sol2d.nSpat);
  els.calApply.disabled = !cal.sol || !mine;
  els.calRectify.disabled = !arcRectOk;
  els.calApply.setAttribute('aria-pressed', String(!!(cal.apply && mine && cal.sol)));
  els.calRectify.setAttribute('aria-pressed', String(!!(cal.rectify && arcRectOk)));
  els.calRectSave.disabled = !state.viewFrame?.provisional;
  els.calHdrSave.disabled = !cal.sol || !mine;
  els.calDrop.disabled = !state.arcs.length;
  renderArcList();

  // Picking a line
  els.calPick.hidden = cal.pick === null || !mine;
  if (cal.pick !== null && mine) {
    const pred = cal.sol ? polyFrom(cal.sol).evaluate(cal.pick) : NaN;
    const list = currentList();
    const near = Number.isFinite(pred) ? [...list].sort((a, b) => Math.abs(a[0] - pred) - Math.abs(b[0] - pred)).slice(0, 12) : list;
    // A list line within 1.5 pixels of the prediction is probably it; otherwise the line may not be in the list
    const tol = Number.isFinite(pred) ? 1.5 * Math.abs(meanDispersion(cal.sol)) : 0;
    const match = Number.isFinite(pred) && near[0] && Math.abs(near[0][0] - pred) <= tol ? near[0] : null;
    let text = `Line at pixel ${(cal.pick + 1).toFixed(2)}`;
    if (Number.isFinite(pred)) {
      const used = cal.sol.lines.filter((l) => l.used).length;
      text += `. The fit so far (order ${cal.sol.order}, ${used} lines) predicts ${pred.toFixed(2)} Å`;
      text += match ? `; the list has ${match[0]} ${match[1]} (${match[0] - pred >= 0 ? "+" : "−"}${Math.abs(match[0] - pred).toFixed(2)} Å).` : `; no line of the list is within ${tol.toFixed(1)} Å, so it may not be in the list.`;
    } else text += '.';
    els.calPickText.textContent = `${text} Its wavelength:`;
    els.calWaves.innerHTML = '';
    for (const [w, name] of near) { const o = document.createElement('option'); o.value = String(w); o.label = name; els.calWaves.append(o); }
    if (Number.isFinite(pred) && !els.calPickWave.value) els.calPickWave.value = match ? String(match[0]) : pred.toFixed(2);
  }
}

/** Start identifying on the current spectrum (forgetting work on another file). */
function claim() {
  if (cal.owner !== state.fileName) { cal.peaks = []; cal.ids = []; cal.sol = null; cal.sol2d = null; cal.points = []; cal.pick = null; cal.apply = cal.rectify = false; }
  cal.owner = state.fileName;
  cal.mine = true;
}

els.calFind.addEventListener('click', () => {
  claim();
  cal.peaks = findLines(state.uncal.flux);
  setStatus(`${cal.peaks.length} lines found`);
  renderCalibration();
});
els.calAuto.addEventListener('click', () => {
  claim();
  if (!cal.peaks.length) cal.peaks = findLines(state.uncal.flux);
  const ids = autoIdentify(cal.peaks, currentList(), cal.nPix, { order: Number(els.calOrder.value) });
  if (!ids.length) { setStatus('Could not identify the lines automatically: try another line list, or identify two or three lines by clicking them', true); return; }
  cal.ids = ids;
  refit();
  setStatus(`Identified ${ids.length} lines`);
});
els.calClear.addEventListener('click', () => { cal.peaks = []; cal.ids = []; cal.sol = null; cal.sol2d = null; cal.points = []; cal.pick = null; renderCalibration(); });
els.calOrder.addEventListener('change', refit);
els.calAlongSlit.addEventListener('change', refit);
els.calSlitOrder.addEventListener('change', refit);
els.calList.addEventListener('change', renderCalibration);
els.calPickAdd.addEventListener('click', () => {
  const w = Number(els.calPickWave.value);
  if (!(w > 0) || cal.pick === null) { setStatus('Type or choose the wavelength of the line first', true); return; }
  const entry = currentList().find((l) => Math.abs(l[0] - w) < 0.005);
  cal.ids = cal.ids.filter((l) => Math.abs(l.pix - cal.pick) > 1.5);
  cal.ids.push({ pix: cal.pick, wave: w, label: entry?.[1] ?? 'not in list', use: true });
  cal.ids.sort((a, b) => a.pix - b.pix);
  cal.pick = null;
  els.calPickWave.value = '';
  refit();
});
els.calUse.addEventListener('click', () => {
  if (!cal.sol) return;
  const h = state.uncal.header;
  const arc = {
    sol: cal.sol, map: cal.sol2d ?? null, from: state.sources.length > 1 ? `${state.fileName} [${state.uncal.name}]` : state.fileName, waves: solutionWaves(cal.sol),
    id: `${state.fileName}#${state.source?.id ?? ''}`, time: obsTime(h)?.mjd ?? NaN, airmass: obsAirmass(h)?.airmass ?? NaN,
  };
  if (settings.calTrend) {
    const kept = state.arcs.filter((a) => a.id !== arc.id && a.sol.nPix === arc.sol.nPix);
    const dropped = state.arcs.length - kept.length - (state.arcs.some((a) => a.id === arc.id) ? 1 : 0);
    state.arcs = [...kept, arc];
    const label = TREND_KEYS[settings.calTrendKey];
    const n = state.arcs.length;
    setStatus(`Added the arc ${arc.from}: ${n} arc${n === 1 ? '' : 's'}${n < 2 ? '; calibrate the next arc and add it too' : `, interpolated by ${label}`}`
      + (dropped ? `; ${dropped} arc${dropped === 1 ? '' : 's'} of another length dropped` : '')
      + (Number.isFinite(arcValue(arc)) ? '' : `. Its header has no ${label}, so it can't be placed`), !Number.isFinite(arcValue(arc)));
  } else {
    state.arcs = [arc];
    setStatus(`Using the wavelength solution from ${state.uncal.name}; open the science frame to apply it`);
  }
  arcsChanged();
  renderCalibration();
});
els.calPredict.addEventListener('change', () => { settings.calPredict = els.calPredict.checked; saveSettings(); renderCalibration(); });
els.calReject.addEventListener('change', () => {
  const v = Number(els.calReject.value);
  settings.calReject = Number.isFinite(v) ? Math.min(10, Math.max(0, v)) : 3;
  els.calReject.value = String(settings.calReject);
  saveSettings();
  if (cal.ids.length >= 2) refit();
});
els.calRejectPix.addEventListener('change', () => {
  const v = Number(els.calRejectPix.value);
  settings.calRejectPix = Number.isFinite(v) ? Math.round(Math.min(10, Math.max(0, v)) * 10) / 10 : 0.5;
  els.calRejectPix.value = String(settings.calRejectPix);
  saveSettings();
  if (cal.ids.length >= 2) refit();
});
els.calTrend.addEventListener('change', () => { settings.calTrend = els.calTrend.checked; saveSettings(); arcsChanged(); });
els.calTrendKey.addEventListener('change', () => { settings.calTrendKey = els.calTrendKey.value; saveSettings(); arcsChanged(); });
els.calTrendOrder.addEventListener('change', () => { settings.calTrendOrder = Number(els.calTrendOrder.value); saveSettings(); arcsChanged(); });
els.calTrendBeyond.addEventListener('change', () => { settings.calTrendBeyond = els.calTrendBeyond.value; saveSettings(); arcsChanged(); });
els.calReject.value = String(settings.calReject); els.calRejectPix.value = String(settings.calRejectPix); els.calPredict.checked = settings.calPredict; els.calTrend.checked = settings.calTrend; els.calTrendKey.value = settings.calTrendKey; els.calTrendBeyond.value = settings.calTrendBeyond; els.calTrendOrder.value = String(settings.calTrendOrder);
renderArcList();
/** Turn wavelength calibration on or off (the Calibrate button, or W): its section and the lines it marks on the plot. */
function setCalibrating(on) {
  cal.on = on;
  if (!on) cal.pick = null;
  els.calBtn.setAttribute('aria-pressed', String(on));
  els.calEnable.checked = on;
  if (state.uncal) renderCalibration();
  updateToolCursor();
}
els.calBtn.addEventListener('click', () => setCalibrating(!cal.on));
els.calEnable.addEventListener('change', () => setCalibrating(els.calEnable.checked));

els.calDrop.addEventListener('click', () => { state.arcs = []; arcsChanged(); renderCalibration(); });
els.calResample.addEventListener('change', () => setCurrent(state.uncal));

plot.onClick = (x) => {
  if (mode === 'regions') { removeRegionAt(x); return; }
  if (mode === 'measure') { measure(x); return; }
  if (mode !== 'zoom' && mode !== 'none') return;
  if (!cal.on || els.calPanel.hidden || state.uncal?.waveUnit !== 'pixel') return;
  claim();
  let pix = pixOfX(x);
  // Snap to a found line nearby
  const near = cal.peaks.reduce((b, p) => (Math.abs(p.pix - pix) < Math.abs((b?.pix ?? Infinity) - pix) ? p : b), null);
  if (near && Math.abs(near.pix - pix) < 6) pix = near.pix;
  else {
    // Refine on the data: the highest point within 3 pixels, then a parabola
    const f = state.uncal.flux, i0 = Math.round(pix);
    let k = i0;
    for (let i = Math.max(1, i0 - 3); i <= Math.min(f.length - 2, i0 + 3); i++) if (f[i] > f[k]) k = i;
    if (k > 0 && k < f.length - 1) { const den = f[k - 1] - 2 * f[k] + f[k + 1]; pix = k + (den ? (0.5 * (f[k - 1] - f[k + 1])) / den : 0); }
  }
  cal.pick = pix;
  els.calPickWave.value = '';
  renderCalibration();
  els.calPickWave.focus();
};

// ---------------------------------------------------------------------------
// Plot: cursor readout and view

/**
 * The calibration fit so far, while it is not applied (the spectrum is still
 * in pixels): the wavelength at a 0-based pixel of the current spectrum, or NaN.
 */
function fitWaveAt(pix) {
  const s = state.raw;
  if (!cal.sol || cal.owner !== state.fileName || !s || s.waveUnit !== 'pixel' || s.flux.length !== cal.nPix || !Number.isFinite(pix)) return NaN;
  return polyFrom(cal.sol).evaluate(pix);
}
/** Show a Fit λ row (label and value) only while there is a fit to show. */
function showFitRow(label, value, wave, err = NaN) {
  const on = Number.isFinite(wave);
  label.hidden = value.hidden = !on;
  value.textContent = on ? `${wave.toFixed(2)}${Number.isFinite(err) ? ` ± ${+err.toPrecision(2)}` : ''} Å` : '—';
}

plot.onHover = (i) => {
  const s = state.spectrum;
  if (s && i >= 0 && settings.centroidOn && !cen.held) { cen.x = s.wave[i]; updateCentroid(); }
  showFitRow(els.curFitLabel, els.curFit, s && i >= 0 ? fitWaveAt(i) : NaN);
  if (!s || i < 0) { els.curX.textContent = els.curY.textContent = els.curPix.textContent = '—'; return; }
  const u = s.waveUnit === 'pixel' ? '' : ` ${s.waveUnit}`;
  els.curX.textContent = `${fmt(s.wave[i])}${u}`;
  els.curY.textContent = `${fmt(s.flux[i])}${s.error && Number.isFinite(s.error[i]) ? ` ± ${fmt(s.error[i])}` : ''}`;
  els.curPix.textContent = String(i + 1);
  if (plot.axisMap) $('curAxis').textContent = `${fmt(plot.axisMap.to(s.wave[i]))}${plot.axisMap.unit ? ` ${plot.axisMap.unit}` : ''}`;
  holdCursorWidth(s);
};
/**
 * The cursor card keeps the width of its widest reading for the spectrum shown, so it does not flicker narrower
 * and wider as the mouse moves over values of different lengths (a larger flux, an error, a minus sign).
 */
let cursorWidth = { spectrum: null, ch: 0 };
function holdCursorWidth(s) {
  if (cursorWidth.spectrum !== s) cursorWidth = { spectrum: s, ch: 0 };
  const ch = Math.max(...[els.curX, els.curY, els.curPix, els.curFit, $('curAxis')].map((e) => (e.hidden ? 0 : e.textContent.length)));
  if (ch > cursorWidth.ch) { cursorWidth.ch = ch; els.cursorCard.style.setProperty('--cursor-ch', String(ch)); }
}

// ---------------------------------------------------------------------------
// The x axis in another spectral quantity (as Mira MX's spectral axis): frequency, velocity, redshift…

/** Whether the current spectrum's wavelengths are in air (Wavelengths in: Auto reads the header). */
function wavesInAir() {
  if (settings.axisAir !== 'auto') return settings.axisAir === 'air';
  return headerSaysAir(state.fits?.hdus[state.source?.hdu ?? 0]?.header);
}
/** The map for the plots, or null (the file's wavelengths); `why` says what is missing. */
function currentAxisMap() {
  const s = state.spectrum, kind = settings.axisKind;
  if (!s || !kind) return { map: null, why: '' };
  const K = AXIS_KINDS[kind];
  if (!['Å', 'nm', 'µm'].includes(s.waveUnit)) return { map: null, why: 'The spectrum has no wavelengths in Å, nm or µm: its own axis is shown.' };
  if (K.rest && !(settings.axisRest > 0)) return { map: null, why: `${K.name} needs a rest wavelength.` };
  const map = makeAxisMap(kind, { waveUnit: s.waveUnit, rest: settings.axisRest, air: wavesInAir(), unit: settings.axisUnit, sample: s.wave[s.wave.length >> 1] });
  return { map, why: map ? '' : 'This axis cannot be shown for the spectrum.' };
}
function fillAxisUnits() {
  const K = AXIS_KINDS[settings.axisKind];
  const sel = $('axisUnit');
  sel.innerHTML = '';
  sel.add(new Option('Auto', ''));
  for (const u of Object.keys(K?.units ?? {})) if (u) sel.add(new Option(u, u));
  sel.value = K && settings.axisUnit in K.units ? settings.axisUnit : '';
  sel.disabled = !K || Object.keys(K.units).length <= 1;
}
function applyAxis() {
  const { map, why } = currentAxisMap();
  const K = AXIS_KINDS[settings.axisKind];
  $('axisRestRow').hidden = !settings.axisKind;
  $('axisRest').disabled = !K?.rest;
  const air = wavesInAir();
  $('axisNote').textContent = why || (map ? `${map.title}${K?.rest ? ` from rest λ ${settings.axisRest} ${state.spectrum.waveUnit}` : ''}; wavelengths taken as in ${air ? 'air' : 'vacuum'}. Lines are still measured in wavelength.` : '');
  for (const p of [plot, ...activeFollowers.map((f) => f.plot)]) { p.axisMap = map; p.draw(); }
  const show = !!map;
  $('curAxisLabel').hidden = $('curAxis').hidden = !show;
  if (show) { $('curAxisLabel').textContent = map.kind === 'z' ? 'z' : map.kind.startsWith('v') ? 'v' : map.kind === 'freq' ? 'ν' : map.kind === 'energy' ? 'E' : map.kind === 'wavenumber' ? 'σ' : 'λ'; $('curAxis').textContent = '—'; }
}
$('axisKind').value = settings.axisKind;
$('axisRest').value = settings.axisRest > 0 ? String(settings.axisRest) : '';
$('axisAir').value = settings.axisAir;
fillAxisUnits();
$('axisKind').addEventListener('change', () => {
  settings.axisKind = $('axisKind').value; settings.axisUnit = '';
  // A velocity without a rest wavelength yet: the one in LINE MEASUREMENT's Rest λ, if any
  if (AXIS_KINDS[settings.axisKind]?.rest && !(settings.axisRest > 0) && Number(els.lineRest.value) > 0) { settings.axisRest = Number(els.lineRest.value); $('axisRest').value = els.lineRest.value; }
  fillAxisUnits(); saveSettings(); applyAxis();
});
$('axisUnit').addEventListener('change', () => { settings.axisUnit = $('axisUnit').value; saveSettings(); applyAxis(); });
$('axisRest').addEventListener('change', () => { const v = Number($('axisRest').value); settings.axisRest = v > 0 ? v : 0; saveSettings(); applyAxis(); });
$('axisAir').addEventListener('change', () => { settings.axisAir = $('axisAir').value; saveSettings(); applyAxis(); });

// ---------------------------------------------------------------------------
// IFU cubes

/**
 * An IFU cube's spectrum is of an aperture of spaxels, chosen on the image in
 * the IFU CUBE section: the mean of every plane (white light) or of the
 * planes in the plot's view (a map of the line zoomed to). Each choice
 * replaces the source with a new one (sources are not changed in place, so a
 * pinned spectrum keeps the spaxel it came from).
 */
const cube = { key: null, image: null, off: null, timer: 0 };
/** The Gaussian fit maps (from Mira MX): worked out in the background, as they take a while; moment 0 is shown until then. */
let cubeFit = { fits: null, key: null, maps: null, running: null };
const FIT_MODES = { gpeak: 'peak', gcenter: 'center', gfwhm: 'fwhm', gerr: 'centerErr' };

/** The image of the cube for the IFU CUBE section, worked out again only when the cube or the planes change. */
function cubeImage(src) {
  const hdu = state.fits.hdus[src.hdu];
  let k0 = 0, k1 = Infinity;
  const mode = settings.cubeImage, fit = FIT_MODES[mode] ?? null, moment = fit ? 0 : /^m[012]$/.test(mode) ? Number(mode[1]) : null;
  if (moment !== null) ({ k0, k1 } = momentPlanes(hdu));
  else if (mode === 'view') ({ k0, k1 } = viewPlanes());
  const key = moment === null ? `${src.hdu}:${k0}:${k1}` : `${src.hdu}:${k0}:${k1}:${settings.cubeClip}:${settings.cubeContSub}:${state.raw?.waveUnit}`;
  if (cube.fits !== state.fits || cube.key !== key || (moment !== null) !== !!cube.maps || (moment !== null && cube.image?.moment !== moment) || (!fit && cube.image?.fit)) {
    if (moment === null) { cube.image = collapseCube(state.fits.buffer, hdu, k0, k1); cube.maps = null; }
    else {
      if (cube.fits !== state.fits || cube.key !== key || !cube.maps) cube.maps = cubeMoments(hdu, k0, k1);
      const m = cube.maps;
      cube.image = { data: m[`m${moment}`], width: m.width, height: m.height, k0: m.k0, k1: m.k1, moment };
    }
    cube.fits = state.fits; cube.key = key; cube.off = null;
  }
  if (fit) {
    const f = cubeFit;
    if (f.fits === state.fits && f.key === key && f.maps) {
      if (cube.image.fit !== mode || cube.image.maps !== f.maps) {
        cube.image = { data: f.maps[fit], width: f.maps.width, height: f.maps.height, k0: f.maps.k0, k1: f.maps.k1, moment: 0, fit: mode, maps: f.maps };
        cube.off = null;
      }
    } else startCubeFit(hdu, key);
  }
  return cube.image;
}

/**
 * Fit one Gaussian at every spaxel (Mira MX's Gaussian fit maps) over the moment maps' planes, with their continuum
 * subtraction and clip, a few rows at a time so the page keeps working; a later choice stops an earlier fit.
 */
async function startCubeFit(hdu, key) {
  if (cubeFit.running === key) return;
  cubeFit.running = key;
  const { k0, k1 } = momentPlanes(hdu), fits = state.fits;
  try {
    const p = cubePrep(hdu, k0, k1);
    const stop = new Error('stopped');
    const progress = (row, H) => { if (cubeFit.running !== key || state.fits !== fits) throw stop; if (row % 4 === 0 || row === H) setStatus(`Fitting a Gaussian at each spaxel: row ${row} of ${H}…`); };
    let r = null;
    // In a background worker where the browser allows it (the page stays free to use), else here a few rows at a time
    if (typeof Worker === 'function' && (p.hi - p.lo + 1) * p.W * p.H <= FIT_MAPS_MAX_VALUES) {
      try { r = await fitInWorker(p, progress); } catch (err) { if (err === stop) throw err; r = null; }
    }
    if (!r) r = await fitMaps(p.readPlane, p.W, p.H, p.wave, { k0: p.lo, k1: p.hi, order: 0, threshold: p.threshold, yieldEvery: 4, progress });
    cubeFit = { fits, key, running: null, maps: { ...r, width: p.W, height: p.H, k0: p.lo, k1: p.hi, threshold: p.threshold, contSub: p.contSub } };
    setStatus(`Gaussian fit maps: ${r.fitted} of ${r.tried} spaxels fitted (the rest blank).`);
    drawCube();
  } catch (err) {
    if (cubeFit.running === key) { cubeFit.running = null; if (err.message !== 'stopped') setStatus(`Could not fit the cube: ${err.message}`, true); }
  }
}

/**
 * Moment maps (from Mira MX's cube.js) of planes k0 … k1, in the spectrum's wavelengths:
 * each spaxel's continuum taken off first when asked (a straight line through the means of
 * the first and last three planes), and only values above Clip × the noise used.
 */
function cubeMoments(hdu, k0, k1) {
  const p = cubePrep(hdu, k0, k1);
  const r = momentMaps(p.readPlane, p.W, p.H, p.wave, { k0: p.lo, k1: p.hi, threshold: p.threshold });
  return { ...r, width: p.W, height: p.H, k0: p.lo, k1: p.hi, noise: p.noise, threshold: p.threshold, contSub: p.contSub };
}

/** The Gaussian fit maps in a background worker (fit-worker.js); stopped when `progress` throws (a later choice). */
let fitWorker = null;
function fitInWorker(p, progress) {
  return new Promise((resolve, reject) => {
    fitWorker?.terminate();
    const w = new Worker(new URL('./fit-worker.js', import.meta.url), { type: 'module' });
    fitWorker = w;
    const done = (fn, v) => { w.terminate(); if (fitWorker === w) fitWorker = null; fn(v); };
    w.onmessage = ({ data }) => {
      if (data.progress) { try { progress(...data.progress); } catch (err) { done(reject, err); } return; }
      if (data.error) done(reject, new Error(data.error)); else done(resolve, data.maps);
    };
    w.onerror = (e) => { e.preventDefault?.(); done(reject, new Error(e.message || 'the worker failed')); };
    const planes = [];
    for (let k = p.lo; k <= p.hi; k++) planes.push(new Float32Array(p.readPlane(k))); // (copies: the file's buffer stays)
    w.postMessage({ planes, W: p.W, H: p.H, values: Float64Array.from(p.wave), k0: p.lo, k1: p.hi, order: 0, threshold: p.threshold }, planes.map((a) => a.buffer));
  });
}

/** The planes, the reader of each (its continuum taken off when asked) and the clip threshold, for the moment and fit maps. */
function cubePrep(hdu, k0, k1) {
  const { width: W, height: H, planes } = imageShape(hdu);
  const lo = Math.max(0, Math.min(planes - 1, k0)), hi = Math.max(lo, Math.min(planes - 1, Number.isFinite(k1) ? k1 : planes - 1));
  const N = W * H, read = (k) => readImagePlane(state.fits.buffer, hdu, k).data;
  const wave = state.raw?.wave && state.raw.wave.length === planes ? state.raw.wave : Float64Array.from({ length: planes }, (_, k) => k + 1);
  const ends = Math.max(1, Math.min(3, Math.floor((hi - lo + 1) / 4)));
  const meanOf = (a, b) => { const s = new Float64Array(N), c = new Uint16Array(N); for (let k = a; k <= b; k++) { const d = read(k); for (let i = 0; i < N; i++) if (d[i] === d[i]) { s[i] += d[i]; c[i]++; } } for (let i = 0; i < N; i++) s[i] = c[i] ? s[i] / c[i] : 0; return s; };
  let readPlane = read;
  if (settings.cubeContSub && hi - lo >= 3) {
    const a = meanOf(lo, lo + ends - 1), b = meanOf(hi - ends + 1, hi);
    const ka = lo + (ends - 1) / 2, kb = hi - (ends - 1) / 2;
    readPlane = (k) => { const d = read(k), out = new Float32Array(N), f = (k - ka) / (kb - ka); for (let i = 0; i < N; i++) out[i] = d[i] - (a[i] + (b[i] - a[i]) * f); return out; };
  }
  // The noise: the robust spread of the values in the planes at the ends of the range (continuum only)
  let threshold = null, noise = NaN;
  if (settings.cubeClip > 0) {
    const v = [];
    for (const k of new Set([lo, lo + 1, hi - 1, hi].filter((k) => k >= lo && k <= hi))) {
      const d = readPlane(k), step = Math.max(1, Math.floor(N / 4000));
      for (let i = 0; i < N; i += step) if (d[i] === d[i]) v.push(d[i]);
    }
    v.sort((p, q) => p - q);
    const med = v[v.length >> 1] ?? 0, dev = v.map((x) => Math.abs(x - med)).sort((p, q) => p - q);
    noise = 1.4826 * (dev[dev.length >> 1] ?? 0);
    if (noise > 0) threshold = settings.cubeClip * noise;
  }
  return { W, H, lo, hi, wave, readPlane, noise, threshold, contSub: readPlane !== read };
}

/** The planes in the plot's view ({k0: 0, k1: Infinity} for all of them). */
function viewPlanes() {
  const r = state.raw && plot.view ? planesBetween(state.raw.wave, plot.view.x0, plot.view.x1) : null;
  return r ? { k0: r.k0, k1: r.k1 } : { k0: 0, k1: Infinity };
}
/** The planes of the moment maps: From and To plane, as in Mira MX, else the planes in view. */
function momentPlanes(hdu) {
  const planes = imageShape(hdu).planes, a = Number($('cubeFrom').value), b = Number($('cubeTo').value);
  const typed = $('cubeFrom').value.trim() !== '' && $('cubeTo').value.trim() !== '' && Number.isInteger(a) && Number.isInteger(b);
  const r = typed ? { k0: Math.max(0, Math.min(a, b) - 1), k1: Math.min(planes - 1, Math.max(a, b) - 1) } : viewPlanes();
  const lo = Math.max(0, r.k0), hi = Math.min(planes - 1, r.k1);
  const w = state.raw?.wave, wu = state.raw && state.raw.waveUnit !== 'pixel' ? ` ${state.raw.waveUnit}` : '';
  $('cubeRangeNote').textContent = `Planes ${lo + 1}–${hi + 1} of ${planes}${w && w.length === planes ? ` (${fmtWave(w[lo])}–${fmtWave(w[hi])}${wu})` : ''}${typed ? '' : ', the wavelengths in view'}.`;
  return r;
}

/** Save the moment maps of the planes chosen (or in view) as three FITS images. */
async function saveCubeMoments() {
  const src = state.source;
  if (src?.kind !== 'cube') return;
  const hdu = state.fits.hdus[src.hdu];
  const { k0, k1 } = momentPlanes(hdu);
  setStatus('Making the moment maps…');
  await new Promise((r) => setTimeout(r, 20));
  const m = cube.maps && cube.image?.k0 === Math.max(0, k0) && cube.image?.k1 === Math.min(imageShape(hdu).planes - 1, k1) ? cube.maps : cubeMoments(hdu, k0, k1);
  const w = state.raw?.wave, wu = state.raw && state.raw.waveUnit !== 'pixel' ? fitsUnit(state.raw.waveUnit) : '';
  const bunit = String(hdu.header.get('BUNIT') ?? state.raw?.fluxUnit ?? '');
  const axis3 = /^((CTYPE|CUNIT|CRVAL|CRPIX|CDELT|CROTA|CNAME|CRDER|CSYER)[3-9]|(PC|CD)([3-9]_\d|\d_[3-9])|P[VS][3-9]_\d+|WCSAXES|BUNIT|SPECSYS|RESTFRQ|RESTWAV|VELREF)[A-Z]?$/;
  const cards = hdu.header.cards.filter((c) => !axis3.test(c.keyword));
  const what = { 0: 'integrated line flux', 1: 'intensity-weighted mean wavelength', 2: 'intensity-weighted wavelength dispersion' };
  const range = `planes ${m.k0 + 1}-${m.k1 + 1}${w ? ` (${fmtWave(w[m.k0])}-${fmtWave(w[m.k1])}${wu ? ` ${wu}` : ''})` : ''}`;
  for (const order of [0, 1, 2]) {
    const unit = momentUnit(order, bunit, wu);
    const extra = [['MOMENT', order, `moment map: ${what[order]}`]];
    if (unit) extra.push(['BUNIT', unit.slice(0, 68), `moment ${order}`]);
    extra.push(['MOMCHAN1', m.k0 + 1, 'first plane (channel) used'], ['MOMCHAN2', m.k1 + 1, 'last plane (channel) used']);
    if (w && wu) extra.push(['MOMVAL1', +Math.min(w[m.k0], w[m.k1]).toPrecision(10), `[${wu}] wavelength of the range's start`], ['MOMVAL2', +Math.max(w[m.k0], w[m.k1]).toPrecision(10), `[${wu}] and end`]);
    if (m.threshold != null) extra.push(['MOMCLIP', +m.threshold.toPrecision(6), `values used above (${settings.cubeClip} sigma)`]);
    const hist = [`Moment ${order} by Mira MX Spec of ${state.fileName}`, `Over ${range}`, ...(m.contSub ? ['Each spaxel\'s continuum subtracted first (line through the end planes)'] : [])];
    const bytes = imageFile(cards, m[`m${order}`], [m.width, m.height], { extra, history: hist });
    if (!(await download(new Blob([bytes], { type: 'application/fits' }), `${fileBase(state.fileName.replace(/\.(gz|fz|bz2)$/i, ''))}-mom${order}.fits`))) return;
  }
  // The Gaussian fit maps too, when they have been made for these planes
  const f = cubeFit.fits === state.fits && cubeFit.maps?.k0 === m.k0 && cubeFit.maps?.k1 === m.k1 ? cubeFit.maps : null;
  if (!f) return;
  const fitWhat = { peak: ['peak', 'Gaussian fit: line peak', bunit], center: ['center', 'Gaussian fit: line center', wu], fwhm: ['fwhm', 'Gaussian fit: line FWHM', wu], centerErr: ['cerr', 'Gaussian fit: uncertainty of the center', wu] };
  for (const [k, [file, what, unit]] of Object.entries(fitWhat)) {
    const extra = [['FITMAP', file.toUpperCase(), what.slice(0, 47)]];
    if (unit) extra.push(['BUNIT', unit.slice(0, 68), what.slice(0, 47)]);
    extra.push(['MOMCHAN1', f.k0 + 1, 'first plane (channel) used'], ['MOMCHAN2', f.k1 + 1, 'last plane (channel) used']);
    const hist = [`${what} by Mira MX Spec of ${state.fileName}`, `Over ${range}`, 'One Gaussian on a constant baseline at each spaxel; blank where no line or a poor fit', ...(f.contSub ? ['Each spaxel\'s continuum subtracted first (line through the end planes)'] : [])];
    const bytes = imageFile(cards, f[k], [f.width, f.height], { extra, history: hist });
    if (!(await download(new Blob([bytes], { type: 'application/fits' }), `${fileBase(state.fileName.replace(/\.(gz|fz|bz2)$/i, ''))}-gauss-${file}.fits`))) return;
  }
}

/** A cube chosen for the first time: the aperture goes on its brightest spaxel, with the section's radius. */
function prepareCube(src) {
  if (src.placed) return src;
  const spot = brightestSpaxel(cubeImage(src));
  return replaceSource(src, { ...(spot ?? {}), r: settings.cubeRadius, combine: settings.cubeCombine, placed: true });
}

/** Put a changed copy of a source in its place in the Spectrum list (same id), and make it the current one. */
function replaceSource(src, changes) {
  const next = { ...src, ...changes };
  const i = state.sources.indexOf(src);
  if (i >= 0) state.sources[i] = next;
  if (state.source === src) state.source = next;
  return next;
}

/** Move the aperture (or change its radius or how it combines) and show its spectrum. */
function setCubeAperture(changes) {
  const src = state.source;
  if (src?.kind !== 'cube') return;
  const { width, height } = cube.image;
  if ('x' in changes) changes.x = Math.max(0, Math.min(width - 1, changes.x));
  if ('y' in changes) changes.y = Math.max(0, Math.min(height - 1, changes.y));
  const next = replaceSource(src, changes);
  try {
    setCurrent(readSpectrum(state.fits, next, state.fileName), true);
    plot.fitY(); // the same wavelengths, but another spaxel's brightness
  } catch (err) { setStatus(`Could not read the cube: ${err.message}`, true); }
  drawCube();
}

function drawCube() {
  const src = state.source;
  if (src?.kind !== 'cube' || $('cubePanel').hidden) return;
  const img = cubeImage(src);
  const cv = $('cubeCanvas');
  cv.style.aspectRatio = `${img.width} / ${img.height}`;
  cv.style.maxHeight = '340px';
  if (!cube.off) {
    const stats = computeStats(img.data);
    const { min, max } = computeLimits(stats, 'zscale');
    const lut = getDisplayLUT('gray');
    const off = document.createElement('canvas');
    off.width = img.width; off.height = img.height;
    const o = off.getContext('2d'), id = o.createImageData(img.width, img.height);
    const scale = max > min ? 255 / (max - min) : 0;
    for (let y = 0; y < img.height; y++) {
      const row = (img.height - 1 - y) * img.width; // row 0 at the bottom, as FITS shows it
      for (let x = 0; x < img.width; x++) {
        const v = img.data[y * img.width + x], q = (row + x) * 4;
        if (!Number.isFinite(v)) continue;
        const k = Math.max(0, Math.min(255, Math.round((v - min) * scale))) * 3;
        id.data[q] = lut[k]; id.data[q + 1] = lut[k + 1]; id.data[q + 2] = lut[k + 2]; id.data[q + 3] = 255;
      }
    }
    o.putImageData(id, 0, 0);
    cube.off = off;
  }
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(cv.clientWidth * dpr)), H = Math.max(1, Math.round(cv.clientHeight * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(cube.off, 0, 0, W, H);
  // The aperture: its spaxels outlined, and a cross on the one chosen
  const sx = W / img.width, sy = H / img.height;
  const color = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#ffbe50';
  ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, dpr);
  const cx = (src.x + 0.5) * sx, cy = H - (src.y + 0.5) * sy;
  if (src.r > 0) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, (src.r + 0.5) * sx, (src.r + 0.5) * sy, 0, 0, 2 * Math.PI);
    ctx.stroke();
  } else ctx.strokeRect(src.x * sx, H - (src.y + 1) * sy, sx, sy);
  ctx.beginPath();
  const arm = Math.max(4 * dpr, Math.min(sx, sy));
  ctx.moveTo(cx - arm, cy); ctx.lineTo(cx + arm, cy); ctx.moveTo(cx, cy - arm); ctx.lineTo(cx, cy + arm);
  ctx.stroke();
  const n = apertureSpaxels(src.x, src.y, src.r, img.width, img.height).length;
  const planes = state.fits.hdus[src.hdu].axes[2];
  const w = state.raw?.wave, u = state.raw && state.raw.waveUnit !== 'pixel' ? ` ${state.raw.waveUnit}` : '';
  const range = img.k0 === 0 && img.k1 === planes - 1 ? `all ${planes} planes` : `planes ${img.k0 + 1}–${img.k1 + 1}${w ? ` (${fmtWave(w[img.k0])}–${fmtWave(w[img.k1])}${u})` : ''}`;
  const fitName = { gpeak: 'Gaussian fit: peak', gcenter: `Gaussian fit: center${u ? `,${u}` : ''}`, gfwhm: `Gaussian fit: FWHM${u ? `,${u}` : ''}`, gerr: `Gaussian fit: center's uncertainty${u ? `,${u}` : ''}` };
  const of = img.fit ? fitName[img.fit] : FIT_MODES[settings.cubeImage] ? 'moment 0 (line flux) until the Gaussian fits are done' : img.moment == null ? 'mean' : ['moment 0 (line flux)', `moment 1 (mean wavelength${u ? `,${u}` : ''})`, `moment 2 (width${u ? `,${u}` : ''})`][img.moment];
  const clip = img.moment != null && cube.maps?.threshold != null ? `, values above ${fmt(cube.maps.threshold)}` : '';
  $('cubeInfo').textContent = `Spaxel ${src.x + 1}, ${src.y + 1}${src.r > 0 ? ` · radius ${src.r} · ${n} spaxels, ${src.combine}` : ''}\nImage: ${img.width} × ${img.height}, ${of} of ${range}${img.moment != null && cube.maps?.contSub ? ', continuum subtracted' : ''}${clip}`;
  $('cubeMoments').hidden = img.moment == null;
}
const fmtWave = (v) => String(+Number(v).toPrecision(6));

{
  const cv = $('cubeCanvas');
  const spaxelAt = (e) => {
    const r = cv.getBoundingClientRect(), img = cube.image;
    if (!img) return null;
    const x = Math.floor(((e.clientX - r.left) / r.width) * img.width), y = Math.floor((1 - (e.clientY - r.top) / r.height) * img.height);
    return x >= 0 && y >= 0 && x < img.width && y < img.height ? { x, y } : null;
  };
  cv.addEventListener('click', (e) => { const p = spaxelAt(e); if (p) setCubeAperture(p); });
  cv.addEventListener('mousemove', (e) => {
    const p = spaxelAt(e);
    cv.title = p ? `Spaxel ${p.x + 1}, ${p.y + 1}: ${fmtWave(cube.image.data[p.y * cube.image.width + p.x])} (click to show its spectrum)` : '';
  });
  cv.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!d || state.source?.kind !== 'cube') return;
    e.preventDefault(); e.stopPropagation();
    setCubeAperture({ x: state.source.x + d[0], y: state.source.y + d[1] });
  });
  new ResizeObserver(() => drawCube()).observe(cv);
  const sel = (id, key, apply) => {
    $(id).value = String(settings[key]);
    $(id).addEventListener('change', () => { settings[key] = apply($(id).value); saveSettings(); onCubeSetting(key); });
  };
  sel('cubeRadius', 'cubeRadius', Number);
  sel('cubeCombine', 'cubeCombine', String);
  sel('cubeImage', 'cubeImage', String);
  $('cubeClip').value = String(settings.cubeClip);
  $('cubeClip').addEventListener('change', () => {
    const v = Number($('cubeClip').value);
    if ($('cubeClip').value.trim() === '' || SCHEMA.cubeClip[0].check(v) === undefined) { $('cubeClip').value = String(settings.cubeClip); setStatus('Clip (σ): 0–50', true); return; }
    settings.cubeClip = v; saveSettings(); drawCube();
  });
  $('cubeContSub').checked = settings.cubeContSub;
  $('cubeContSub').addEventListener('change', () => { settings.cubeContSub = $('cubeContSub').checked; saveSettings(); drawCube(); });
  for (const id of ['cubeFrom', 'cubeTo']) $(id).addEventListener('change', () => drawCube());
  $('cubeRangeView').addEventListener('click', () => {
    const src = state.source;
    if (src?.kind !== 'cube') return;
    const planes = imageShape(state.fits.hdus[src.hdu]).planes, r = viewPlanes();
    $('cubeFrom').value = String(Math.max(0, r.k0) + 1); $('cubeTo').value = String(Math.min(planes - 1, r.k1) + 1);
    drawCube();
  });
  $('cubeSaveMoments').addEventListener('click', saveCubeMoments);
  $('cubeBrightest').addEventListener('click', () => {
    if (state.source?.kind !== 'cube') return;
    const p = brightestSpaxel(cubeImage(state.source));
    if (p) setCubeAperture(p);
  });
}

/** The IFU CUBE section's choices as the settings have them (after Restore or Defaults). */
function showCubeSettings() {
  for (const k of ['cubeRadius', 'cubeCombine', 'cubeImage', 'cubeClip']) $(k).value = String(settings[k]);
  $('cubeContSub').checked = settings.cubeContSub;
  if (state.source?.kind === 'cube') setCubeAperture({ r: settings.cubeRadius, combine: settings.cubeCombine });
}

function onCubeSetting(key) {
  if (state.source?.kind !== 'cube') return;
  if (key === 'cubeRadius') setCubeAperture({ r: settings.cubeRadius });
  else if (key === 'cubeCombine') setCubeAperture({ combine: settings.cubeCombine });
  else drawCube();
}

/** With Image: Wavelengths in view, the image follows the plot's view (once it has settled). */
function cubeViewChanged() {
  if (settings.cubeImage === 'all' || state.source?.kind !== 'cube') return;
  clearTimeout(cube.timer);
  cube.timer = setTimeout(drawCube, 250);
}

function afterView(v) {
  frameView.setWaveRange(v.x0, v.x1);
  apPanel?.viewChanged();
  cubeViewChanged();
  els.backBtn.disabled = plot.history.length === 0;
  els.redoBtn.disabled = plot.future.length === 0;
}
plot.onView = (v) => {
  afterView(v);
  if (!syncing) syncFollowers();
  queueStats();
};

// ---------------------------------------------------------------------------
// Statistics (as Mira MX's Channel statistics): over the part shown or the whole spectrum, kept up to date

let statsRows = [];
let statsTimer = 0;
function queueStats() { clearTimeout(statsTimer); statsTimer = setTimeout(updateStats, 60); }
function updateStats() {
  const tb = $('statsTable').tBodies[0], s = state.spectrum;
  if (!s || $('statsPanel').hidden) { tb.innerHTML = ''; statsRows = []; return; }
  const all = settings.statsOver === 'all';
  const { x0, x1 } = plot.view;
  const st = rangeStats(s.wave, s.flux, s.error, all ? -Infinity : x0, all ? Infinity : x1, { n: settings.statsN });
  const wu = s.waveUnit && s.waveUnit !== 'pixel' ? ` ${s.waveUnit}` : '', fu = s.fluxUnit ? ` ${s.fluxUnit}` : '';
  const num = (v) => (Number.isFinite(v) ? fmt(v) : '—');
  statsRows = [
    ['Points', String(st.points), ''],
    ['Range', st.points ? `${num(st.from)} – ${num(st.to)}${wu}` : '—', ''],
    ['Mean', num(st.mean), ''],
    ['Median', num(st.median), ''],
    ['σ (robust)', num(st.sigma), ''],
    ['Noise (point to point)', num(st.noise), ''],
    ['S/N', Number.isFinite(st.snr) ? st.snr.toFixed(1) : '—', ''],
    ['Minimum', st.points ? `${num(st.min)} at ${num(st.minAt)}${wu}` : '—', ''],
    ['Maximum', st.points ? `${num(st.max)} at ${num(st.maxAt)}${wu}` : '—', ''],
    [`Above ${st.n}σ`, String(st.above), ' points'],
    [`Below ${st.n}σ`, String(st.below), ' points'],
    ['Integral', Number.isFinite(st.integral) ? `${pm(st.integral, st.integralErr).join(' ')}` : '—', wu ? ` ×${wu}` : ''],
  ];
  if (fu) statsRows.unshift(['Flux unit', fu.trim(), '']);
  if (Number.isFinite(st.meanError)) statsRows.splice(6, 0, ['Mean error (file)', num(st.meanError), '']);
  tb.innerHTML = '';
  for (const [k, v, u] of statsRows) {
    const tr = document.createElement('tr');
    const th = document.createElement('th'); th.scope = 'row'; th.textContent = k;
    const td = document.createElement('td'); td.textContent = v + (v !== '—' ? u : '');
    tr.append(th, td); tb.append(tr);
  }
  $('statsTable').title = `${all ? 'The whole spectrum' : 'The part shown'}${st.errorsFrom === 'file' ? '; the integral\'s error from the errors in the file' : st.errorsFrom === 'noise' ? '; the integral\'s error from the noise' : ''}`;
}
$('statsOver').value = settings.statsOver;
$('statsN').value = String(settings.statsN);
$('statsOver').addEventListener('change', () => { settings.statsOver = $('statsOver').value; saveSettings(); updateStats(); });
$('statsN').addEventListener('change', () => { const v = Number($('statsN').value); if (v >= 0 && v <= 50) { settings.statsN = v; saveSettings(); } else $('statsN').value = String(settings.statsN); updateStats(); });
$('statsCopy').addEventListener('click', () => {
  const q = (t) => (/[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
  navigator.clipboard?.writeText(['name,value', ...statsRows.map(([k, v, u]) => `${q(k)},${q(v + (v !== '—' ? u : ''))}`)].join('\n') + '\n')
    .then(() => setStatus('Copied the statistics as CSV'))
    .catch(() => setStatus('The browser would not let the page copy', true));
});
new MutationObserver(() => queueStats()).observe($('statsPanel'), { attributes: true, attributeFilter: ['hidden'] });

// ---------------------------------------------------------------------------
// Saving

const SAVE_TYPES = {
  csv: { description: 'CSV table', mime: 'text/csv' },
  fits: { description: 'FITS file', mime: 'application/fits' },
  png: { description: 'PNG image', mime: 'image/png' },
  json: { description: 'Settings (JSON)', mime: 'application/json' },
  txt: { description: 'Text', mime: 'text/plain' },
};

/**
 * The Claude page's save service, when the program runs as a page on claude.ai
 * (which has no Save As dialog of its own); null elsewhere. Asked for once at
 * start, so a save doesn't wait for it after the click.
 */
let hostSaver = null;
if (window.claude?.use) window.claude.use('downloads').then((d) => { hostSaver = d; }).catch(() => {});

/**
 * Save a file with the system's Save As dialog where the browser has one
 * (Chrome and Edge: the File System Access API), so the folder and name can be
 * chosen; it opens in the folder used last time. Other browsers (Firefox,
 * Safari) have no such dialog: the file goes to the downloads folder, or to
 * wherever the browser asks. Resolves true when saved, false when cancelled.
 */
async function download(blob, name) {
  if (hostSaver) {
    try {
      await hostSaver.save({ filename: name, data: blob });
      setStatus(`Saved ${name}`);
      return true;
    } catch (e) {
      if (e?.code === 'declined') { setStatus('Save cancelled'); return false; }
      // Not offered after all: go on to the browser's own ways
    }
  }
  if (typeof window.showSaveFilePicker === 'function') {
    const ext = (name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase();
    const t = SAVE_TYPES[ext];
    try {
      const handle = await window.showSaveFilePicker({
        id: 'mira-spec-save',
        suggestedName: name,
        ...(t ? { types: [{ description: t.description, accept: { [t.mime]: [`.${ext}`] } }] } : {}),
      });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      setStatus(`Saved ${handle.name}`);
      return true;
    } catch (e) {
      if (e?.name === 'AbortError') { setStatus('Save cancelled'); return false; }
      // Not allowed here (a framed page, or the click was too long ago): a download instead
      console.warn('Save As dialog not available; downloading instead.', e);
    }
  }
  downloadFile(blob, name);
  return true;
}

function downloadFile(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  setStatus(typeof window.showSaveFilePicker === 'function' ? `Downloaded ${name}` : `Downloaded ${name} (this browser has no Save As dialog: use Chrome or Edge to choose the folder)`);
}

function smoothingNote() {
  const notes = [];
  if (settings.smoothOn) notes.push(`Smoothed: ${smoothingText()}`);
  if (isNormalized()) {
    const o = contOptions();
    notes.push(`Divided by a ${o.method === 'loess' ? `LOESS continuum (span ${o.span}, degree ${o.degree}${o.robust ? ', robust' : ''})` : o.method === 'spline' ? `cubic spline continuum (${o.order} pieces)` : `polynomial continuum (order ${o.order})`}${cont.regions.length ? ` fitted in ${cont.regions.length} regions` : ''}`);
  }
  return notes.join('; ');
}

function setSaveMenu(open) {
  if (open) syncSaveSame();
  els.savePanel.hidden = !open;
  els.saveBtn.setAttribute('aria-expanded', String(open));
}
els.saveBtn.addEventListener('click', () => setSaveMenu(els.savePanel.hidden));
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#saveMenu')) setSaveMenu(false); });

els.saveCsv.addEventListener('click', () => {
  setSaveMenu(false);
  const s = state.spectrum;
  const st = shownState(CURRENT);
  if (s) download(new Blob([spectrumToCSV(s, { note: smoothingNote(), heading: settings.csvHeading })], { type: 'text/csv' }), safeFileName(state.raw.name, 'csv')).then((ok) => ok && markSaved(st));
});
/** Spectrum as FITS…: the spectrum as shown, as a new FITS file (note: said in the status bar once saved). */
function saveSpectrumFits(note = '') {
  setSaveMenu(false);
  const s = state.spectrum;
  if (!s) return;
  const history = [];
  if (state.raw.pixelWaves) history.push(`Wavelengths ${state.raw.description.split(';')[0]}`);
  if (smoothingNote()) history.push(...smoothingNote().split('; '));
  const st = shownState(CURRENT);
  download(new Blob([spectrumToFITS(s, { history })], { type: 'application/fits' }), safeFileName(state.raw.name, 'fits')).then((ok) => {
    if (!ok) return;
    markSaved(st);
    if (note) setStatus(`${els.status.textContent} (${note})`);
  });
}
els.saveFits.addEventListener('click', () => saveSpectrumFits());
els.saveMain.addEventListener('click', () => saveSame());

// ---------------------------------------------------------------------------
// Save all to…: every spectrum in the Spectra list (or the changed ones) as new files in one folder

const saveAll = {
  dialog: $('saveAllDialog'), sub: $('saveAllSub'), format: $('saveAllFormat'), suffix: $('saveAllSuffix'),
  folder: $('saveAllFolder'), status: $('saveAllStatus'), go: $('saveAllGo'), cancel: $('saveAllCancel'),
};
const saveAllWhich = () => saveAll.dialog.querySelector('input[name="saveAllWhich"]:checked')?.value ?? 'all';
function saveAllChosen() {
  const list = shownSpectra();
  return saveAllWhich() === 'changed' ? list.filter((e) => e.changed) : list;
}
function syncSaveAll() {
  const all = shownSpectra();
  const changed = all.filter((e) => e.changed).length;
  const n = saveAllChosen().length;
  saveAll.sub.textContent = `${all.length} spectr${all.length === 1 ? 'um' : 'a'}, ${changed} with unsaved changes`;
  saveAll.go.disabled = n === 0;
  saveAll.go.textContent = n ? `Save ${n} file${n === 1 ? '' : 's'}` : 'Save';
  saveAll.status.textContent = '';
}
els.saveAllTo.addEventListener('click', () => {
  setSaveMenu(false);
  if (!shownSpectra().length) { setStatus('There are no spectra to save', true); return; }
  syncSaveAll();
  saveAll.dialog.showModal();
});
saveAll.dialog.addEventListener('change', syncSaveAll);
saveAll.cancel.addEventListener('click', () => saveAll.dialog.close());
saveAll.go.addEventListener('click', async () => {
  const list = saveAllChosen();
  if (!list.length) return;
  const ext = saveAll.format.value === 'csv' ? 'csv' : 'fits';
  const names = saveAllNames(list.map((e) => e.name), saveAll.suffix.value.trim(), ext);
  const blobOf = (e) => (ext === 'csv'
    ? new Blob([spectrumToCSV(e.spectrum, { note: e.csvNote, heading: settings.csvHeading })], { type: 'text/csv' })
    : new Blob([e.fits()], { type: 'application/fits' }));
  let dir = null;
  if (typeof window.showDirectoryPicker === 'function') {
    try {
      dir = await window.showDirectoryPicker({ id: 'mira-spec-save-all', mode: 'readwrite' });
    } catch (err) {
      if (err?.name === 'AbortError') { saveAll.status.textContent = 'No folder chosen'; return; }
      dir = null; // not allowed here (a framed page): downloads instead
    }
  }
  const sub = saveAll.folder.value.trim().replace(/[\\/:*?"<>|]/g, '_');
  let done = 0;
  const failed = [];
  try {
    if (dir && sub) dir = await dir.getDirectoryHandle(sub, { create: true });
    for (let i = 0; i < list.length; i++) {
      saveAll.status.textContent = `Saving ${names[i]} (${i + 1} of ${list.length})…`;
      try {
        const blob = blobOf(list[i]);
        if (dir) {
          const fh = await dir.getFileHandle(names[i], { create: true });
          const w = await fh.createWritable();
          await w.write(blob);
          await w.close();
        } else {
          downloadFile(blob, names[i]);
          await new Promise((r) => setTimeout(r, 250)); // browsers drop downloads started all at once
        }
        list[i].saved();
        done++;
      } catch (err) {
        failed.push(`${names[i]}: ${err.message}`);
      }
    }
  } catch (err) {
    failed.push(err.message);
  }
  const where = dir ? `to ${dir.name}` : 'to the downloads folder';
  const msg = `Saved ${done} of ${list.length} file${list.length === 1 ? '' : 's'} ${where}${failed.length ? `; not saved: ${failed.join('; ')}` : ''}`;
  setStatus(msg, failed.length > 0);
  if (failed.length) { saveAll.status.textContent = msg; return; }
  saveAll.dialog.close();
  syncSaveSame();
});
// ---------------------------------------------------------------------------
// OTHER PROGRAMS (SAMP), on the Data tab below PRINT AND EXPORT, as in Mira MX

const samp = initSampPanel({
  spectrum: () => {
    const s = state.spectrum;
    if (!s) return null;
    const history = [];
    if (state.raw?.pixelWaves) history.push(`Wavelengths ${state.raw.description.split(';')[0]}`);
    if (smoothingNote()) history.push(...smoothingNote().split('; '));
    const t = sampTarget();
    const name = state.raw?.name ?? s.name;
    return { name, fileName: safeFileName(name, 'fits'), file: spectrumToFITS(s, { history }), table: spectrumToFITS(s, { history, table: true }), ra: t?.ra, dec: t?.dec };
  },
  // The table shown in the Table window: the rows its filter keeps, in the order shown (a sort alone keeps every row, in its order), as in Mira MX
  table: () => {
    const t = tableDlg.open ? tableView?.table : null;
    if (!t) return null;
    const rows = (tableView.filter || tableView.sort) && tableView.rows ? tableView.rows : null;
    const base = (state.fileName || 'table').replace(/\.(fits?|fts)(\.(gz|bz2|fz))?$/i, '').replace(/\.[^.]+$/, '');
    return { name: `${base}-${t.name}${tableView.filter ? '-filtered' : ''}${tableView.sort ? '-sorted' : ''}.fits`.replace(/[^\w.+-]+/g, '_'), bytes: tableFitsFile(t, rows), rows: rows ? rows.length : t.nrows };
  },
  target: () => sampTarget(),
  share: async (name, blob) => {
    try {
      const r = await fetch(`/samp-share?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'X-Mira-Viewer': '1' }, body: blob });
      if (!r.ok) return null;
      const { path } = await r.json();
      return new URL(path, location.origin).href;
    } catch { return null; }
  },
  open: (buffer, name) => openBuffer(buffer, name),
  setStatus,
});
/** The object's sky position: from the spectrum's header, else the file's primary header. */
function sampTarget() {
  const h = state.spectrum?.header;
  const t = headerTarget(h) ?? (state.fits ? headerTarget(state.fits.hdus[0].header) : null);
  if (!t) return null;
  const name = String(h?.get?.('OBJECT') ?? state.fits?.hdus[0].header.get('OBJECT') ?? '').trim();
  return { ...t, name };
}
// ---------------------------------------------------------------------------
// Airmass planner (from Mira MX)

const planner = initPlanner({
  // The shown spectrum's object, at the position in its header
  shownTarget: () => {
    const t = sampTarget();
    if (!t) return null;
    return { name: (t.name || state.raw?.name || 'Target').replace(/_/g, ' '), ra: t.ra, dec: t.dec };
  },
  shownSite: () => siteFromHeader(state.spectrum?.header) ?? (state.fits ? siteFromHeader(state.fits.hdus[0].header) : null),
  resolveName: async (name, signal) => { await detectTransport(); return resolveName(name, signal); },
  saveBlob: (blob, name) => download(blob, name),
  setStatus,
  openPub: (spec) => openPubPlot(spec),
});
$('plannerOpenBtn').addEventListener('click', () => planner.open());
// Save PNG of the airmass plot (from Mira MX): as shown, or on white with White background (Plot style)
$('plPng').addEventListener('click', async () => {
  const c = $('plPlot');
  if (!(c.width > 1)) { setStatus('There is no plot to save yet.', true); return; }
  let pic = c;
  if (settings.graphWhite) {
    pic = document.createElement('canvas'); pic.width = c.width; pic.height = c.height;
    const g = pic.getContext('2d');
    g.fillStyle = '#0b0e14'; g.fillRect(0, 0, c.width, c.height); g.drawImage(c, 0, 0);
    const id = g.getImageData(0, 0, c.width, c.height), d = id.data;
    for (let i = 0; i < d.length; i += 4) { const [r, gg, b] = onWhitePixel(d[i], d[i + 1], d[i + 2]); d[i] = r; d[i + 1] = gg; d[i + 2] = b; d[i + 3] = 255; }
    g.putImageData(id, 0, 0);
  }
  const blob = await new Promise((r) => pic.toBlob(r, 'image/png'));
  if (blob) await download(blob, 'airmass-plan.png');
});
// ---------------------------------------------------------------------------
// Printing: the plot (each panel, in Stacked and Side by side), the 2-D frame
// when it is shown, the spectrum's details, and the line measurements

/** What the printed sheet holds, made from what is on the screen now. */
function printModel() {
  const foot = `Printed from Mira MX Spec, ${new Date().toLocaleString()}`;
  const s = state.spectrum;
  if (!s) return { title: 'Mira MX Spec', empty: 'Nothing to print: open a spectrum first.', foot };
  const hdr = state.fits?.hdus[state.source?.hdu ?? 0]?.header;
  const key = (k) => String(hdr?.get(k) ?? '').trim();
  const sub = [key('OBJECT'), key('DATE-OBS') && `observed ${key('DATE-OBS')}`, state.fileName].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ');
  const images = [];
  if (!els.framePane.hidden && state.viewFrame) images.push({ src: $('frameCanvas').toDataURL('image/png'), caption: '2-D frame' });
  // The plot in printing colors: a white background, and the spectra dark enough to read on paper
  const root = document.documentElement;
  root.classList.add('print-colors');
  try {
    const panels = activeFollowers.length ? activeFollowers.length + 1 : 1;
    const height = panels === 1 ? 470 : Math.max(200, Math.round(640 / panels));
    const ink = (c) => inkColor(c);
    // The panels in their order on the screen, each with its own wavelength labels on paper
    const shots = [{ plot, name: s.name }, ...activeFollowers.map((f) => ({ plot: f.plot, name: f.overlay?.spectrum?.name }))];
    const at = (p) => [...els.plotTiles.querySelectorAll('canvas')].indexOf(p.plot.canvas);
    shots.sort((a, b) => at(a) - at(b));
    for (const p of shots) {
      const { margin, showXTitle, showXTicks } = p.plot;
      Object.assign(p.plot, { margin: { ...margin, top: 14, bottom: 44 }, showXTitle: true, showXTicks: true });
      try {
        images.push({ src: p.plot.renderImage({ width: 960, height, ink }), caption: panels > 1 ? p.name : '', alt: `Plot of ${p.name}` });
      } finally { Object.assign(p.plot, { margin, showXTitle, showXTicks }); p.plot.draw(); }
    }
  } finally {
    root.classList.remove('print-colors');
  }
  const details = [...els.infoList.querySelectorAll('dt')].map((dt) => [dt.textContent.trim(), dt.nextElementSibling?.textContent.trim() ?? '']).filter(([k]) => k);
  // The line measurements, as in the card: its shown columns, without the remove buttons
  let table = null;
  const lt = $('lineTable');
  if (!$('lineCard').hidden && lt.tBodies[0]?.rows.length) {
    const shown = (el) => getComputedStyle(el).display !== 'none';
    const cols = [...lt.tHead.rows[0].cells].map((c, i) => (shown(c) && c.textContent.trim() && i < lt.tHead.rows[0].cells.length - 1 ? i : -1)).filter((i) => i >= 0);
    table = {
      title: $('lineCardTitle').textContent.trim() || 'Line measurements',
      head: cols.map((i) => lt.tHead.rows[0].cells[i].textContent.trim()),
      rows: [...lt.tBodies[0].rows].filter(shown).map((r) => cols.map((i) => (r.cells[i]?.innerText ?? '').replace(/\s+/g, ' ').trim())),
      note: $('lineInfo').textContent.trim(),
    };
  }
  return { title: s.name, sub, images, details, table, foot };
}

let printing = false;
async function printPlot() {
  setSaveMenu(false);
  printing = true;
  try { await printSheet(els.printSheet, printModel()); } finally { printing = false; }
}
els.printBtn.addEventListener('click', printPlot);
// The browser's own Print command (its menu) prints the same sheet
window.addEventListener('beforeprint', () => { if (!printing) fillSheet(els.printSheet, tableDlg.open && tableView?.active ? tablePrintModel() : printModel()); });
window.addEventListener('afterprint', () => { els.printSheet.innerHTML = ''; });

// ---------------------------------------------------------------------------
// Save: write the current spectrum, as shown, back to the file it came from

/** Why Save can't write the file back now, or '' when it can. */
function saveSameBlock() {
  if (!state.spectrum) return 'Open a spectrum first';
  if (!state.fits?.fileHandle && !state.fits?.localPath) return typeof window.showOpenFilePicker === 'function'
    ? 'This file was not opened with Open… or dragged in, so the browser does not allow writing it back; use Spectrum as FITS'
    : 'This browser does not allow writing a file back (Chrome and Edge do); use Spectrum as FITS';
  if (/\.(gz|fz)$/i.test(state.fileName ?? '')) return 'The file is compressed; use Spectrum as FITS';
  if (state.source?.kind === '2d') return 'The spectrum was extracted from a 2-D frame, which Save would replace; use Spectrum as FITS';
  if (state.source?.kind === 'cube') return 'The spectrum was extracted from an IFU cube, which Save would replace; use Spectrum as FITS';
  if (state.sources.filter((x) => x.kind !== '2d').length > 1) return 'The file holds more than this spectrum, and Save would replace them all; use Spectrum as FITS';
  if (!isChanged(shownState(CURRENT))) return 'No changes to save';
  return '';
}
function syncSaveSame() {
  if (state.fits?.hdus.some((h) => h.dirty) && (!state.spectrum || state.source?.kind === '2d' || !isChanged(shownState(CURRENT)))) {
    els.saveSame.disabled = false;
    els.saveSame.title = state.fits.fileHandle || state.fits.localPath ? `Save ${state.fileName} with its changed headers (the data are copied exactly)` : `Save ${state.fileName} with its changed headers, as a new file (the browser can't write it back: open it with Open… in Chrome or Edge to save in place)`;
    return;
  }
  const why = saveSameBlock();
  els.saveSame.disabled = !!why;
  els.saveSame.title = why || `Replace ${state.fileName} with the spectrum as shown (${shownState(CURRENT).words.join(', ')})`;
}
/** Save (Ctrl+S): ask, then replace the file with the spectrum as shown. */
function saveSame() {
  setSaveMenu(false);
  // Only the header was changed (Header window): write the file back with it, the data as they are
  if (state.fits?.hdus.some((h) => h.dirty) && (!state.spectrum || state.source?.kind === '2d' || !isChanged(shownState(CURRENT)))) { saveFileHeaders(state.fits, state.fileName); return; }
  const why = saveSameBlock();
  if (why) {
    if (why === 'No changes to save' || !state.spectrum) { setStatus(why); return; }
    // The file can't take the spectrum (or the browser can't write it): a new file, as Mira MX saves an image with no file yet
    saveSpectrumFits(`Saved as a new file: ${why.replace(/; use Spectrum as FITS$/, '').replace(/^./, (m) => m.toLowerCase())}`);
    return;
  }
  const handle = state.fits.fileHandle, name = state.fileName, st = shownState(CURRENT), s = state.spectrum;
  const history = [];
  if (state.raw.pixelWaves) history.push(`Wavelengths ${state.raw.description.split(';')[0]}`);
  if (smoothingNote()) history.push(...smoothingNote().split('; '));
  confirmFirst(`Replace ${name}?`, `${name} will hold the spectrum as shown (${st.words.join(', ')}), in place of what it holds now. The original data can't be recovered from it afterwards: keep a copy, or use Spectrum as FITS to save to a new file.`, 'Save', async () => {
    try {
      if (!handle) {
        // Opened by its path (the computer's own Open dialog): written back through the program's server
        await saveLocalFile(state.fits.localPath, new Uint8Array(spectrumToFITS(s, { history })));
        markSaved(st);
        setStatus(`Saved ${name}`);
        return;
      }
      if ((await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted' && (await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') {
        setStatus(`${name} was not saved: the browser was not allowed to change it`, true);
        return;
      }
      const w = await handle.createWritable();
      await w.write(new Blob([spectrumToFITS(s, { history })], { type: 'application/fits' }));
      await w.close();
      markSaved(st);
      setStatus(`Saved ${name}`);
    } catch (err) {
      console.error(err);
      setStatus(`${name} was not saved: ${err.message}`, true);
    }
  });
}
els.saveSame.addEventListener('click', saveSame);

// ---------------------------------------------------------------------------
// Pictures of the plot: White background (Plot style), Save SVG and the Publication plot (from Mira MX)

/** The plot as a PNG data URL: as on the screen, or with White background in paper's colors at the screen's size. */
function plotPicture() {
  if (!settings.graphWhite) return plot.toPNG();
  const root = document.documentElement;
  root.classList.add('print-colors');
  try { return plot.renderImage({ width: plot.canvas.clientWidth, height: plot.canvas.clientHeight, scale: window.devicePixelRatio || 1, ink: (c) => inkColor(c) }); } finally { root.classList.remove('print-colors'); plot.draw(); }
}

let svgScratch = null;
/** What an SVG drawing context asks of the browser: text measured, colors read, pictures as PNG data. */
function svgOptions() {
  svgScratch ??= document.createElement('canvas').getContext('2d');
  const g = svgScratch;
  return {
    measure: (font, text, baseline) => {
      g.font = font; g.textBaseline = baseline;
      const m = g.measureText(text);
      return { width: m.width, ascent: m.actualBoundingBoxAscent, descent: m.actualBoundingBoxDescent };
    },
    color: (c) => { g.fillStyle = '#000000'; g.fillStyle = c; return g.fillStyle; },
    imageUrl: (src, sx, sy, sw, sh) => {
      try {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(sw)); c.height = Math.max(1, Math.round(sh));
        const x = c.getContext('2d');
        if (typeof ImageData !== 'undefined' && src instanceof ImageData) x.putImageData(src, -sx, -sy); else x.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
        return c.toDataURL('image/png');
      } catch { return null; }
    },
  };
}

/** The plot (each panel, stacked top to bottom, when Stacked or Side by side shows several) as SVG text. */
function plotSvgText() {
  const white = settings.graphWhite, root = document.documentElement;
  const plots = [plot, ...activeFollowers.map((f) => f.plot)];
  const at = (p) => [...els.plotTiles.querySelectorAll('canvas')].indexOf(p.canvas);
  plots.sort((a, b) => at(a) - at(b));
  if (white) root.classList.add('print-colors');
  let parts, bg;
  try {
    parts = plots.map((p) => {
      const width = p.canvas.clientWidth, height = p.canvas.clientHeight;
      const c = document.createElement('canvas'); c.width = width; c.height = height;
      const x = new SvgContext(c, svgOptions());
      p.drawInto(x, { width, height, ink: white ? (col) => inkColor(col) : null });
      return { ctx: x, width, height };
    });
    bg = getComputedStyle(root).getPropertyValue('--plot-bg').trim() || (white ? '#ffffff' : '#0b0e14');
  } finally {
    if (white) { root.classList.remove('print-colors'); for (const p of plots) p.draw(); }
  }
  const rgb = parseColor(svgOptions().color(bg));
  const fill = rgb ? '#' + rgb.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('') : null;
  return svgDocument(parts, { background: fill, title: state.spectrum?.name ?? 'Spectrum', gap: 8 });
}

$('saveSvg').addEventListener('click', async () => {
  setSaveMenu(false);
  if (!state.spectrum) return;
  const text = plotSvgText();
  await download(new Blob([text], { type: 'image/svg+xml' }), safeFileName(state.raw.name, 'svg'));
});

/**
 * The Publication plot window: the plot's data (the spectra shown, with the continuum and fitted lines) drawn for a
 * paper, with labeled axes, ticks on all sides, a journal's lettering and size, saved as SVG, PNG or printed
 * (pubplot.js draws it). Its look is kept with the settings; the titles, limits and series names belong to each plot.
 */
const pub = { style: { ...PUB_DEFAULTS, ...(settings.pubplot ?? {}) }, spec: null, o: null };
const pubSize = () => { const p = PUB_SIZES[pub.style.size]; return p?.w ? { w: p.w, h: p.h } : { w: pub.style.w, h: pub.style.h }; };
const pubOptions = () => ({ ...pub.style, ...pub.o });
const persistPub = () => { settings.pubplot = { ...pub.style }; saveSettings(); };

/**
 * The spectra shown as a publication plot's data, top to bottom as on the screen: in Stacked and Side by side each
 * panel's spectrum, else each visible layer (the highest Offset step first); each with its continuum and line fits.
 * A spectrum with its curves is one group, so the Publication plot window can stack them (Offset between spectra):
 * Stacked starts as a stack, and Overlay with an Offset step keeps that step.
 */
function spectrumPubSpec() {
  const s = state.spectrum;
  if (!s) return null;
  const map = plot.axisMap, X = (w) => (map ? map.to(w) : w);
  const { x0, x1, y0, y1 } = plot.view;
  const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
  const look = pubLook(plot.plotStyle);
  const panels = activeFollowers.length > 0;
  const plots = [plot, ...activeFollowers.map((f) => f.plot)];
  const at = (p) => [...els.plotTiles.querySelectorAll('canvas')].indexOf(p.canvas);
  plots.sort((a, b) => at(a) - at(b));
  // Each group: a plot's layer, in order from the top of the stack
  const groups = [];
  for (const p of plots) {
    const layers = p.layers.map((l, k) => ({ l, k })).filter(({ l }) => l.visible !== false && l.spectrum);
    if (!panels) layers.sort((a, b) => (b.l.offset ?? 0) - (a.l.offset ?? 0) || a.k - b.k);
    for (const e of layers) groups.push({ ...e, p });
  }
  let many = groups.length > 1;
  const series = [];
  let g = -1;
  for (const { l, k, p } of groups) {
    const sp = l.spectrum, sc = l.scale ?? 1;
    const xs = [], ys = [], es = [];
    for (let i = 0; i < sp.wave.length; i++) {
      if (!(sp.wave[i] >= xa && sp.wave[i] <= xb)) continue;
      xs.push(X(sp.wave[i])); ys.push(sp.flux[i] * sc); es.push(sp.error ? sp.error[i] * sc : NaN);
    }
    if (!xs.length) continue; // (none of it at the wavelengths shown: no place in the stack)
    g++;
    series.push({ name: sp.name, x: xs, y: ys, ...(p.showErrors && sp.error ? { yerr: es } : {}), style: look.style, ...(look.marker ? { marker: look.marker } : {}), group: g });
    // Its continuum and fitted lines (the curves of the current spectrum belong to the plot's first layer)
    for (const c of p.curves) {
      if ((c.layer ?? 0) !== k) continue;
      const cx = [], cy = [];
      for (let i = 0; i < c.wave.length; i++) if (c.wave[i] >= xa && c.wave[i] <= xb) { cx.push(X(c.wave[i])); cy.push(c.y[i] * sc); }
      const what = !c.dash ? 'Fit' : c.dash[0] === 7 ? 'Continuum' : 'Fit component'; // (the continuum dashed 7, 4; a line's part 3, 3)
      if (cx.length > 1) series.push({ name: many ? `${sp.name}: ${what.toLowerCase()}` : what, x: cx, y: cy, style: 'line', group: g, ...(what === 'Fit component' ? { dashed: true } : {}) });
    }
  }
  // The spacing of the stack: Stacked starts with one that keeps the spectra apart; Overlay keeps its Offset step
  many = g > 0;
  // … and with spectra of very different brightness, each divided by its median first
  const step = Number(els.offsetStep.value) || 0;
  const meds = [...groupMedians({ series }).values()].map(Math.abs);
  const normalize = many && panels && !els.normalize.checked && Math.max(...meds) > 10 * Math.min(...meds);
  const offset = !many ? 0 : panels ? (settings.plotLayout === 'stacked' ? autoOffset({ series }, { xMin: X(xa), xMax: X(xb), normalize }) : 0) : step;
  const xA = X(x0), xB = X(x1);
  return {
    source: many ? `${g + 1} spectra` : s.name, file: (state.raw?.name ?? 'spectrum').replace(/\.[^.]*$/, ''),
    xLabel: map ? map.title.replace('(Å)', '(\\AA)') : `${s.waveLabel ?? 'Wavelength'}${s.waveUnit && s.waveUnit !== 'pixel' ? ` (${s.waveUnit === 'Å' ? '\\AA' : s.waveUnit})` : ''}`,
    yLabel: `${els.normalize.checked && many ? 'Scaled flux' : `${s.fluxLabel ?? 'Flux'}${s.fluxUnit ? ` (${s.fluxUnit})` : ''}`}`, normalize,
    xMin: Math.min(xA, xB), xMax: Math.max(xA, xB),
    // The plot's flux range, unless it is a stack or several panels (then fitted to the data)
    yMin: many && (offset || panels) ? null : y0, yMax: many && (offset || panels) ? null : y1,
    offset, series,
  };
}

/**
 * Open the Publication plot window with a plot's data (any graph's: see pubplot.js for the spec), in front of the
 * window it was opened from (the table window, the airmass planner).
 */
function openPubPlot(spec) {
  if (!spec?.series?.length || !spec.series.some((x) => x.x.some(Number.isFinite))) { setStatus('There is nothing to plot yet.', true); return; }
  pub.spec = spec;
  const lim = (v) => (Number.isFinite(v) ? +v.toPrecision(8) : null);
  pub.o = { title: spec.title ?? '', xLabel: spec.xLabel ?? '', yLabel: spec.yLabel ?? '', xMin: lim(spec.xMin), xMax: lim(spec.xMax), yMin: lim(spec.yMin), yMax: lim(spec.yMax),
    logX: !!spec.logX, logY: !!spec.logY, invertY: !!spec.invertY, offset: Number.isFinite(spec.offset) ? spec.offset : 0, normalize: !!spec.normalize,
    names: spec.series.map((x, i) => x.name ?? `Series ${i + 1}`), styles: spec.series.map((x) => x.style ?? 'line'),
    markers: spec.series.map((x, i) => x.marker ?? PUB_MARKER_ORDER[i % PUB_MARKER_ORDER.length]) };
  $('pubSub').textContent = spec.source ?? '';
  $('pubTitleText').value = pub.o.title; $('pubXLabel').value = pub.o.xLabel; $('pubYLabel').value = pub.o.yLabel;
  showPubLimits();
  $('pubLogX').checked = pub.o.logX; $('pubLogY').checked = pub.o.logY; $('pubInvertY').checked = pub.o.invertY;
  $('pubStack').hidden = !spec.series.some((x) => Number.isInteger(x.group)) || pubGroups(spec) < 2; // (spectra only)
  $('pubOffset').value = pub.o.offset ? String(pub.o.offset) : '0';
  $('pubNormalize').checked = pub.o.normalize;
  pub.yLabel0 = spec.yLabel ?? '';
  if (pub.o.normalize) { pub.o.yLabel = 'Normalized flux'; $('pubYLabel').value = pub.o.yLabel; }
  showPubStyle();
  $('pubStatus').textContent = '';
  $('pubDialog').showModal(); // (a floating window: opened modelessly, in front of the other windows)
  drawPub();
}
function showPubLimits() {
  for (const k of ['xMin', 'xMax', 'yMin', 'yMax']) $(`pub${k[0].toUpperCase()}${k.slice(1)}`).value = pub.o[k] == null ? '' : String(pub.o[k]);
}

function showPubStyle() {
  const st = pub.style;
  $('pubSize').value = st.size;
  const { w, h } = pubSize();
  $('pubW').value = String(w); $('pubH').value = String(h);
  $('pubW').disabled = $('pubH').disabled = st.size !== 'custom';
  $('pubFont').value = st.font; $('pubFontSize').value = String(st.fontSize); $('pubTicks').value = st.ticks;
  $('pubLine').value = String(st.lineWidth); $('pubMarker').value = String(st.markerSize); $('pubLegend').value = st.legend; $('pubLegendSize').value = String(st.legendSize);
  $('pubLegendSize').disabled = st.legend === 'off';
  $('pubMinor').checked = st.minor; $('pubMirror').checked = st.mirror; $('pubGrid').checked = st.grid; $('pubDpi').value = String(st.dpi);
  $('pubColors').value = st.colors;
  if (pub.spec) renderPubSeries();
}

function renderPubSeries() {
  const box = $('pubSeries');
  const mono = pub.style.colors === 'mono';
  box.replaceChildren(...pub.spec.series.map((x, i) => {
    const row = document.createElement('div'); row.className = 'pub-row';
    const sw = document.createElement('span'); sw.className = 'pub-swatch'; sw.style.background = mono ? '#000000' : PUB_COLORS[i % PUB_COLORS.length];
    const name = document.createElement('input'); name.type = 'text'; name.value = pub.o.names[i]; name.spellcheck = false;
    name.title = 'The name in the legend (shown with two or more series)'; name.setAttribute('aria-label', `Series ${i + 1} name`);
    name.addEventListener('input', () => { pub.o.names[i] = name.value; drawPub(); });
    const sel = document.createElement('select'); sel.setAttribute('aria-label', `Series ${i + 1} drawn as`);
    sel.replaceChildren(...Object.entries(PUB_STYLES).map(([v, t]) => new Option(t, v)));
    sel.value = pub.o.styles[i];
    const mk = document.createElement('select'); mk.setAttribute('aria-label', `Series ${i + 1} point marker`);
    mk.title = 'The point marker (with Points or Line + points)';
    mk.replaceChildren(...Object.entries(PUB_MARKERS).map(([v, t]) => new Option(t, v)));
    mk.value = pub.o.markers[i];
    const points = () => { mk.disabled = !(pub.o.styles[i] === 'points' || pub.o.styles[i] === 'both'); };
    points();
    sel.addEventListener('change', () => { pub.o.styles[i] = sel.value; points(); drawPub(); });
    mk.addEventListener('change', () => { pub.o.markers[i] = mk.value; drawPub(); });
    row.append(sw, name, sel, mk);
    return row;
  }));
}

function drawPub() {
  if (!pub.spec) return;
  const c = $('pubCanvas'), { w, h } = pubSize();
  const Wpt = w * 72, Hpt = h * 72;
  const room = Math.max(240, c.parentElement.clientWidth || 640), maxH = Math.max(200, Math.min(560, window.innerHeight * 0.62));
  let cssW = Math.min(room, w * 96 * 1.6); let cssH = cssW * h / w;
  if (cssH > maxH) { cssH = maxH; cssW = cssH * w / h; }
  const dpr = window.devicePixelRatio || 1;
  c.style.width = `${Math.round(cssW)}px`; c.style.height = `${Math.round(cssH)}px`;
  c.width = Math.round(cssW * dpr); c.height = Math.round(cssH * dpr);
  const g = c.getContext('2d');
  const k = c.width / Wpt;
  g.setTransform(k, 0, 0, k, 0, 0);
  const { legend } = drawPubPlot(g, pub.spec, pubOptions(), Wpt, Hpt);
  $('pubSizeNote').textContent = `${w} × ${h} in, shown at ${Math.round((cssW / (w * 96)) * 100)}% of its printed size · lettering ${pub.style.fontSize} pt${pubLegendNote(legend)}`;
  $('pubSizeNote').classList.toggle('warn', !!legend?.hidden);
  $('pubSizeNote').style.maxWidth = `${cssW}px`; // (no wider than the plot shown)
}

/** What happened to a legend too large for the plot: drawn smaller to fit, or left out, and what to do about it. */
function pubLegendNote(legend) {
  const pt = (v) => `${Math.round(v * 10) / 10} pt`;
  if (!legend) return '';
  const room = { inside: 'half the plot', right: 'the room beside the plot (40% of its width)', below: 'the room below the plot (40% of its height)' }[legend.place];
  if (legend.hidden) {
    const tips = ['choose a smaller Legend (pt)', 'shorten the series names', 'make the plot larger'];
    if (legend.place !== 'below') tips.push('put it Below the plot');
    tips.push('put the names Beside each spectrum');
    return ` · Legend left out: its ${legend.count} entries need more than ${room} even at ${pt(Math.max(5, legend.asked * 0.7))}. To show it, ${tips.join(', ')}, or turn the legend off`;
  }
  if (legend.shrunk) return ` · legend drawn at ${pt(legend.size)} (not ${pt(legend.asked)}) to fit in ${room}`;
  return '';
}

function pubSvgText() {
  const { w, h } = pubSize(), Wpt = w * 72, Hpt = h * 72;
  const c = document.createElement('canvas'); c.width = Wpt; c.height = Hpt;
  const x = new SvgContext(c, svgOptions());
  drawPubPlot(x, pub.spec, pubOptions(), Wpt, Hpt);
  const title = pub.o.title || pub.spec.source || 'Plot';
  return svgDocument([{ ctx: x, width: Wpt, height: Hpt }], { background: '#ffffff', title })
    .replace(/<svg ([^>]*?)width="[\d.]+" height="[\d.]+"/, `<svg $1width="${w}in" height="${h}in"`);
}

function pubPicture(dpi) {
  const { w, h } = pubSize(), Wpt = w * 72, Hpt = h * 72;
  const c = document.createElement('canvas'); c.width = Math.round(w * dpi); c.height = Math.round(h * dpi);
  const g = c.getContext('2d'); g.setTransform(dpi / 72, 0, 0, dpi / 72, 0, 0);
  drawPubPlot(g, pub.spec, pubOptions(), Wpt, Hpt);
  return c;
}
const pubFileBase = () => (pub.spec?.file ?? 'plot').replace(/[^\w.-]+/g, '_');

(function initPubPlot() {
  $('pubSize').replaceChildren(...Object.entries(PUB_SIZES).map(([v, p]) => new Option(p.label, v)));
  $('pubFont').replaceChildren(...Object.entries(PUB_FONTS).map(([v, p]) => new Option(p.label, v)));
  $('pubLegend').replaceChildren(...Object.entries(PUB_LEGEND).map(([v, t]) => new Option(t, v)));
  $('pubLegendSize').replaceChildren(...PUB_LEGEND_SIZES.map((v) => new Option(v === 'auto' ? 'Auto' : String(v), String(v))));
  $('pubColors').replaceChildren(...Object.entries(PUB_COLOR_MODES).map(([v, t]) => new Option(t, v)));
  const text = (id, key) => $(id).addEventListener('input', () => { pub.o[key] = $(id).value; drawPub(); });
  text('pubTitleText', 'title'); text('pubXLabel', 'xLabel'); text('pubYLabel', 'yLabel');
  const num = (id, key) => $(id).addEventListener('change', () => { const v = parseFloat($(id).value); pub.o[key] = Number.isFinite(v) ? v : null; drawPub(); });
  num('pubXMin', 'xMin'); num('pubXMax', 'xMax'); num('pubYMin', 'yMin'); num('pubYMax', 'yMax');
  $('pubLogX').addEventListener('change', () => { pub.o.logX = $('pubLogX').checked; drawPub(); });
  $('pubLogY').addEventListener('change', () => { pub.o.logY = $('pubLogY').checked; drawPub(); });
  $('pubInvertY').addEventListener('change', () => { pub.o.invertY = $('pubInvertY').checked; drawPub(); });
  // A stack: a new spacing moves the spectra, so the Y limits go back to fitting them
  const setOffset = (v) => {
    pub.o.offset = Number.isFinite(v) ? v : 0;
    $('pubOffset').value = String(pub.o.offset);
    pub.o.yMin = pub.o.yMax = null; showPubLimits();
    drawPub();
  };
  $('pubOffset').addEventListener('change', () => setOffset(parseFloat($('pubOffset').value)));
  $('pubOffsetAuto').addEventListener('click', () => { if (pub.spec) setOffset(autoOffset(pub.spec, { xMin: pub.o.xMin, xMax: pub.o.xMax, normalize: pub.o.normalize })); });
  // Normalize: each spectrum divided by its median; the Y title follows unless it was changed, and the offset is fitted again
  $('pubNormalize').addEventListener('change', () => {
    pub.o.normalize = $('pubNormalize').checked;
    const auto = ['Normalized flux', pub.yLabel0];
    if (auto.includes(pub.o.yLabel)) { pub.o.yLabel = pub.o.normalize ? 'Normalized flux' : pub.yLabel0; $('pubYLabel').value = pub.o.yLabel; }
    if (pub.o.offset) setOffset(autoOffset(pub.spec, { xMin: pub.o.xMin, xMax: pub.o.xMax, normalize: pub.o.normalize }));
    else { pub.o.yMin = pub.o.yMax = null; showPubLimits(); drawPub(); }
  });
  $('pubOffsetNone').addEventListener('click', () => setOffset(0));
  const style = (id, key, read = (el) => el.value) => $(id).addEventListener('change', () => {
    pub.style[key] = read($(id));
    if (key === 'size' && pub.style.size !== 'custom') { const p = PUB_SIZES[pub.style.size]; pub.style.w = p.w; pub.style.h = p.h; }
    showPubStyle(); drawPub(); persistPub();
  });
  style('pubSize', 'size');
  style('pubW', 'w', (el) => Math.min(20, Math.max(1, parseFloat(el.value) || pub.style.w)));
  style('pubH', 'h', (el) => Math.min(20, Math.max(1, parseFloat(el.value) || pub.style.h)));
  style('pubFont', 'font'); style('pubTicks', 'ticks'); style('pubLegend', 'legend'); style('pubLegendSize', 'legendSize', (el) => (el.value === 'auto' ? 'auto' : Number(el.value))); style('pubColors', 'colors');
  style('pubFontSize', 'fontSize', (el) => Number(el.value)); style('pubLine', 'lineWidth', (el) => Number(el.value));
  style('pubMarker', 'markerSize', (el) => Number(el.value)); style('pubDpi', 'dpi', (el) => Number(el.value));
  style('pubMinor', 'minor', (el) => el.checked); style('pubMirror', 'mirror', (el) => el.checked); style('pubGrid', 'grid', (el) => el.checked);
  $('pubSvg').addEventListener('click', async () => {
    if (!pub.spec) return;
    const ok = await download(new Blob([pubSvgText()], { type: 'image/svg+xml' }), `${pubFileBase()}.svg`);
    $('pubStatus').textContent = ok ? 'Saved the SVG.' : '';
  });
  $('pubPng').addEventListener('click', async () => {
    if (!pub.spec) return;
    const blob = await new Promise((r) => pubPicture(pub.style.dpi).toBlob(r, 'image/png'));
    const ok = await download(blob, `${pubFileBase()}.png`);
    $('pubStatus').textContent = ok ? `Saved the PNG at ${pub.style.dpi} dpi.` : '';
  });
  $('pubPrint').addEventListener('click', async () => {
    if (!pub.spec) return;
    printing = true;
    try { await printSheet(els.printSheet, { title: pub.o.title || pub.spec.source || 'Plot', sub: pub.o.title ? (pub.spec.source ?? '') : '', images: [{ src: pubPicture(300).toDataURL('image/png'), caption: '' }], details: [], table: null, foot: `Printed from Mira MX Spec, ${new Date().toLocaleString()}` }); } finally { printing = false; }
  });
  $('pubCsv').addEventListener('click', async () => {
    if (!pub.spec) return;
    try { await navigator.clipboard.writeText(pubCsv(pub.spec, pub.o)); $('pubStatus').textContent = 'Copied the values plotted as CSV.'; }
    catch { $('pubStatus').textContent = 'The browser didn’t allow copying.'; }
  });
  new ResizeObserver(() => { if ($('pubDialog').open) drawPub(); }).observe($('pubDialog'));
  const openSpectra = () => { setSaveMenu(false); if (!state.spectrum) { setStatus('Open a spectrum first.', true); return; } openPubPlot(spectrumPubSpec()); };
  for (const id of ['pubOpen', 'savePub', 'plotPubBtn']) $(id).addEventListener('click', openSpectra);
})();

els.copyPng.addEventListener('click', async () => {
  if (!state.spectrum) return;
  try {
    // The picture is made at once and handed over as a promise, so the copy still counts as the click's
    const url = plotPicture();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': fetch(url).then((r) => r.blob()) })]);
    setStatus('Copied a picture of the plot; paste it into a document or an email');
  } catch (err) {
    setStatus(`Could not copy the picture: ${err.message}. Use Plot as PNG… instead.`, true);
  }
});

els.savePng.addEventListener('click', async () => {
  setSaveMenu(false);
  if (!state.spectrum) return;
  // Made at once from the picture's data (no await first), so the Save As dialog may still open
  const [head, b64] = plotPicture().split(',');
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  download(new Blob([bytes], { type: head.match(/:(.*?);/)?.[1] ?? 'image/png' }), safeFileName(state.raw.name, 'png'));
});

/**
 * With Expand on and the plot zoomed in, the part of the spectrum shown (the
 * range the Expand box marked); else null for the whole spectrum.
 */
function expandedPart(s) {
  if (mode !== 'zoom' || !s?.wave?.length) return null;
  const { x0, x1 } = plot.view;
  const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  const idx = [];
  for (let i = 0; i < s.wave.length; i++) if (s.wave[i] >= lo && s.wave[i] <= hi) idx.push(i);
  if (!idx.length || idx.length === s.wave.length) return null;
  const pick = (a) => (a ? Float64Array.from(idx, (i) => a[i]) : a);
  return { part: { ...s, wave: pick(s.wave), flux: pick(s.flux), error: pick(s.error) }, lo: s.wave[idx[0]], hi: s.wave[idx[idx.length - 1]] };
}

function copyCsv() {
  const s = state.spectrum;
  if (!s) return;
  const ex = expandedPart(s);
  const unit = s.waveUnit === 'pixel' ? 'px' : s.waveUnit;
  const range = ex ? `${fmt(Math.min(ex.lo, ex.hi))} to ${fmt(Math.max(ex.lo, ex.hi))} ${unit}` : '';
  const note = [smoothingNote(), ex ? `only the range shown with Expand: ${range}` : ''].filter(Boolean).join('; ');
  const out = ex ? ex.part : s;
  const text = spectrumToCSV(out, { note, heading: settings.csvHeading });
  navigator.clipboard?.writeText(text)
    .then(() => {
      // Only the whole spectrum counts as saved
      if (!ex) markSaved(shownState(CURRENT));
      setStatus(ex ? `Copied ${out.flux.length} of ${s.flux.length} points as CSV: the range shown with Expand, ${range}` : `Copied ${s.flux.length} points as CSV`);
    })
    .catch(() => setStatus('The browser would not let the page copy; use Save › Spectrum as CSV', true));
}
els.copyCsv.addEventListener('click', () => { setSaveMenu(false); copyCsv(); });

// ---------------------------------------------------------------------------
// Header dialog

/** Which HDU of the open file the Header window shows (‹ ›); null: the current spectrum's. */
let headerAt = null;
const headerIndex = () => Math.min(headerAt ?? state.source?.hdu ?? 0, (state.fits?.hdus.length ?? 1) - 1);

/** The open file and the files of the overlays, once each: {fits, fileName, hdu (the HDU index of its first spectrum shown)}. */
function filesShown() {
  const out = [];
  const add = (o) => {
    if (!o?.fits || out.some((f) => f.fits === o.fits)) return;
    out.push({ fits: o.fits, fileName: o.fileName, hdu: o.source?.hdu ?? 0 });
  };
  if (state.fits) add({ fits: state.fits, fileName: state.fileName, source: state.source });
  for (const o of state.overlays) add(o.origin);
  return out;
}

const hduName = (h) => `HDU ${h.index}${h.name && h.name !== 'PRIMARY' ? ` ${h.name}` : ''}`;

/**
 * A header was changed (an edit, Undo or Redo): read the spectra of its file
 * again, so the new keywords (a wavelength scale, DISPAXIS, BUNIT, OBJECT…)
 * take effect at once. A 2-D frame keeps its aperture where it was.
 */
function headerChanged(hdu) {
  hdu.dirty = true;
  if (state.fits?.hdus.includes(hdu)) {
    const fits = state.fits, keep = state.source?.id;
    const keepEx = state.source?.kind === '2d' ? { center: ex.center, whole: ex.whole, size: [state.frame?.width, state.frame?.height] } : null;
    try {
      const sources = findSpectra(fits);
      const at = state.source;
      adoptFile({ fits, fileName: state.fileName, fileBytes: state.fileBytes ?? null, sources });
      // the spectra shown from this file (Show all) are read again too
      for (const o of state.overlays) {
        if (o.origin?.fits !== fits) continue;
        const src = sources.find((x) => x.id === o.origin.source?.id);
        o.origin = { ...o.origin, sources, source: src ?? o.origin.source };
        if (src) try { o.spectrum = calibrate(readSpectrum(fits, src, state.fileName)); } catch (err) { console.warn(err); }
      }
      const src = sources.find((x) => x.id === keep) ?? sources[0];
      if (src) {
        const w0 = state.raw?.wave, before = w0 ? [w0[0], w0[w0.length - 1], state.raw.waveUnit] : null;
        selectSource(src, !!at && src.id === at.id);
        // A new wavelength scale (CRVAL1, CDELT1…): show the whole spectrum on it
        const w1 = state.raw?.wave;
        if (before && w1 && (w1[0] !== before[0] || w1[w1.length - 1] !== before[1] || state.raw.waveUnit !== before[2])) plot.fit();
        if (keepEx && src.kind === '2d' && state.frame?.width === keepEx.size[0] && state.frame?.height === keepEx.size[1]) {
          ex.center = keepEx.center; ex.whole = keepEx.whole;
          runExtraction(true);
        }
      } else showNothing();
    } catch (err) {
      console.error(err);
      setStatus(`The header was changed, but the file's spectra could not be read with it: ${err.message}`, true);
    }
  } else {
    for (const o of state.overlays) {
      const f = o.origin?.fits;
      if (!f?.hdus.includes(hdu) || !o.origin.source) continue;
      try { o.spectrum = calibrate(readSpectrum(f, o.origin.source, o.origin.fileName)); } catch (err) { console.warn(err); }
    }
    if (state.spectrum) refresh(true);
  }
  syncHeaderSave();
}

/** Replace an HDU's header with these cards (label: the change, for Undo). */
function applyHeaderCards(hdu, cards, label) {
  recordHeaderChange(hdu, label);
  hdu.header = new FITSHeader(cards.filter((c) => c.keyword !== 'END'));
  hdu.edited = true;
  headerChanged(hdu);
}

/** Undo or redo an HDU's last header change; returns its label, or null. */
function stepHeader(hdu, dir) {
  const entry = stepHeaderHistory(hdu, dir);
  if (!entry) return null;
  hdu.header = new FITSHeader(entry.cards);
  hdu.edited = entry.edited;
  headerChanged(hdu);
  return entry.label;
}

/** The open files with header changes that aren't saved. */
const filesWithHeaderChanges = () => filesShown().filter((f) => f.fits.hdus.some((h) => h.dirty));

const headerWindow = initHeaderWindow({
  current: () => {
    if (!state.fits) return null;
    return { hdu: state.fits.hdus[headerIndex()], fileName: state.fileName, fileBytes: state.fileBytes ?? null };
  },
  // Compare: the file's other HDUs and every HDU of the other open files.
  // Copy to others: the same HDU in each other open file.
  others: () => {
    const out = [];
    const at = headerIndex();
    for (const f of filesShown()) {
      for (const h of f.fits.hdus) {
        if (f.fits === state.fits && h.index === at) continue;
        out.push({ label: f.fits === state.fits ? hduName(h) : `${f.fileName} · ${hduName(h)}`, hdu: h, copy: f.fits !== state.fits && h.index === at });
      }
    }
    return out;
  },
  applyCards: applyHeaderCards,
  undo: (hdu) => stepHeader(hdu, 'undo'),
  redo: (hdu) => stepHeader(hdu, 'redo'),
  history: headerHistoryLabels,
  position: () => (state.fits && state.fits.hdus.length > 1 ? { i: headerIndex() + 1, n: state.fits.hdus.length, of: 'hdus' } : null),
  step: (dir) => { const n = state.fits.hdus.length; headerAt = (headerIndex() + dir + n) % n; },
  offerFile: async (name, blob) => { const ok = await download(blob, name); return { ok, message: els.status.textContent }; },
  setStatus,
  saveFits: () => saveHeaders(),
  copied: () => syncHeaderSave(),
});
function showHeader() { headerAt = null; headerWindow.show(); }

// ---------------------------------------------------------------- the Table window

/**
 * The file's tables (TABLE and BINTABLE HDUs) in Mira MX's table view
 * (table-view.js), in a window of its own: sort, filter, plot one column
 * against another (or an array column's values in one row), copy or save as
 * CSV. Open as spectrum makes a spectrum of Plot's Y against its X, for a
 * table whose columns Mira MX Spec didn't recognize or another column pair.
 */
const tableDlg = $('tableDialog');
let tableView = null;
/** The tables read so far, per file: FITSTable by HDU number. */
const tableCache = new WeakMap();
let tableHduIndex = -1;

function tableOf(index) {
  const fits = state.fits;
  if (!tableCache.has(fits)) tableCache.set(fits, new Map());
  const m = tableCache.get(fits);
  if (!m.has(index)) m.set(index, new FITSTable(fits.buffer, fits.hdus[index]));
  return m.get(index);
}

/** Print the table window's plot or rows (TableView.print asks first for a long grid). */
async function printTable(model) {
  printing = true;
  try { await printSheet(els.printSheet, { ...model, foot: `Printed from Mira MX Spec, ${new Date().toLocaleString()}` }); } finally { printing = false; }
}

/** The browser's own Print menu over the table window: the plot, or the rows (only the first rows of a long grid, since nothing can be asked now). */
function tablePrintModel() {
  const m = tableView.printInfo({ limit: tableView.printAsks ? PRINT_FIRST_ROWS : Infinity });
  return { ...m, foot: `Printed from Mira MX Spec, ${new Date().toLocaleString()}` };
}

// Ctrl+P in the table window prints its plot or rows, asking first when a long grid would take many pages
tableDlg.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p' && tableView?.active && !e.target.closest('.print-ask-dialog')) {
    e.preventDefault();
    tableView.print();
  }
});

function openTableWindow() {
  const list = state.fits ? state.fits.hdus.filter(isTableHDU) : [];
  if (!list.length) { setStatus(state.fits ? `${state.fileName} has no tables` : 'Open a file first', true); return; }
  tableView ??= new TableView($('tableHost'), {
    setStatus,
    offerFile: async (name, blob) => { const ok = await download(blob, name); return { ok, message: els.status.textContent }; },
    openImage: async () => {},
    showMarks: () => {},
    printPage: (model) => printTable(model),
    openPub: (spec) => openPubPlot(spec),
  });
  const sel = $('tableHdu');
  sel.replaceChildren(...list.map((h) => {
    let rows = '';
    try { const t = tableOf(h.index); rows = ` · ${t.nrows.toLocaleString()} rows × ${t.columns.length} columns`; } catch { rows = ' · unreadable'; }
    return new Option(`HDU ${h.index}${h.name ? ` ${h.name}` : ''} (${h.type})${rows}`, String(h.index));
  }));
  const here = state.source && list.some((h) => h.index === state.source.hdu) ? state.source.hdu : list[0].index;
  sel.value = String(here);
  sel.disabled = list.length < 2;
  if (!tableDlg.open) tableDlg.showModal();
  showTableHdu(here);
}

/** Show one table HDU, with Plot set to the columns of its spectrum (the open one, or the ones Mira MX Spec would pick). */
function showTableHdu(index) {
  let t;
  try { t = tableOf(index); } catch (err) {
    console.error(err);
    setStatus(`Could not read the table in HDU ${index}: ${err.message}`, true);
    return;
  }
  tableHduIndex = index;
  tableView.show(t, { fileName: state.fileName });
  const src = state.source?.hdu === index && state.source.columns ? state.source : null;
  let cols = src?.columns, row = src?.kind === 'table-row' ? src.index : null, axis = src?.axis ?? null;
  if (!cols) {
    const arrays = t.columns.filter((c) => c.vector);
    const scalars = t.columns.filter((c) => c.numeric && !c.isArray);
    const pa = arrays.length ? pickSpectrumColumns(arrays) : null;
    cols = pa && pa.flux >= 0 ? pa : scalars.length ? pickSpectrumColumns(scalars) : null;
    // No wavelength column known: the first column against the next (as in a two-column text table)
    if (cols && cols.wave < 0 && !t.columns[cols.flux]?.vector && scalars.length > 1) {
      cols = { ...cols, wave: scalars[0].index === cols.flux ? cols.flux : scalars[0].index };
      if (cols.wave === cols.flux) cols.flux = scalars[1].index;
    }
  }
  const P = tableView.plot;
  if (cols && cols.flux >= 0) {
    P.y = cols.flux;
    if (t.columns[cols.flux].vector) { P.vx = axis ?? (cols.wave >= 0 ? `col:${cols.wave}` : null); P.row = row; }
    else if (cols.wave >= 0) P.x = cols.wave;
  }
  tableView._fillPlotSelects();
  if (P.row !== null) tableView.els.plotRow.value = String(P.row + 1);
  fillTableErrors(cols?.flux === P.y ? cols.error : -1);
  syncTableSpec();
}

/** The Errors choices: none, or a numeric column of the same kind as Plot's Y. */
function fillTableErrors(pick = -1) {
  const t = tableView.table, sel = $('tableSpecError');
  const y = tableView.plot.y;
  const vec = y !== 'count' && !!t.columns[y]?.vector;
  const cands = t.columns.filter((c) => c.index !== y && (vec ? c.vector : c.numeric && !c.isArray));
  sel.replaceChildren(new Option('None', '-1'), ...cands.map((c) => new Option(c.unit ? `${c.name} [${c.unit}]` : c.name, String(c.index))));
  sel.value = cands.some((c) => c.index === pick) ? String(pick) : '-1';
}

/** Say what Open as spectrum would make, from Plot's X and Y. */
function syncTableSpec() {
  if (!tableView?.table) return;
  const t = tableView.table, P = tableView.plot;
  const what = $('tableSpecWhat'), btn = $('tableSpecBtn');
  if (P.y === 'count') {
    what.textContent = 'In Plot, choose the flux column as Y (not count per bin), and the wavelength column as X.';
    btn.disabled = true;
    return;
  }
  const yc = t.columns[P.y];
  if (yc.vector) {
    const ax = (tableView._vaxes ?? []).find((a) => a.key === P.vx);
    const q = tableView._qcol && $('tableSkipFlagged').checked ? ` Points flagged by ${tableView._qcol.name} are left out.` : '';
    what.textContent = `${yc.name} in row ${(P.row ?? (tableView.count ? tableView.rowAt(0) : 0)) + 1} against ${ax?.name ?? 'element number'}${ax?.unit ? ` [${ax.unit}]` : ''}.${q}`;
  } else {
    const xc = t.columns[P.x];
    what.textContent = `${yc.name}${yc.unit ? ` [${yc.unit}]` : ''} against ${xc ? `${xc.name}${xc.unit ? ` [${xc.unit}]` : ''}` : 'row number'}, every row (the filter is not used).`;
  }
  btn.disabled = false;
}

function openTableSpectrum() {
  const t = tableView?.table, P = tableView?.plot;
  if (!t || P.y === 'count') return;
  const yc = t.columns[P.y];
  const error = Number($('tableSpecError').value);
  let src;
  try {
    src = yc.vector
      ? tableSource(state.fits, tableHduIndex, { y: P.y, row: P.row ?? (tableView.count ? tableView.rowAt(0) : 0), axis: P.vx, error, quality: tableView._qcol && $('tableSkipFlagged').checked ? tableView._qcol.index : -1 })
      : tableSource(state.fits, tableHduIndex, { x: P.x, y: P.y, error });
  } catch (err) { setStatus(err.message, true); return; }
  const known = state.sources.find((s) => s.id === src.id);
  if (known) src = known;
  else {
    state.sources.push(src);
    adoptFile({ fits: state.fits, fileName: state.fileName, fileBytes: state.fileBytes, sources: state.sources });
  }
  tableDlg.close();
  selectSource(src);
  markOpened(CURRENT);
  setStatus(`Opened ${src.label.replace(/ \(chosen in Table\)$/, '')} as a spectrum`);
}

$('tableHdu').addEventListener('change', (e) => showTableHdu(Number(e.target.value)));
$('tableSpecBtn').addEventListener('click', openTableSpectrum);
els.tableBtn.addEventListener('click', openTableWindow);
// Plot's X, Y and Row decide the spectrum (table-view.js has handled the change first)
tableDlg.addEventListener('change', (e) => {
  const c = e.target.classList;
  if (c.contains('plot-y')) fillTableErrors(Number($('tableSpecError').value));
  if (c.contains('plot-x') || c.contains('plot-y') || c.contains('plot-row') || e.target.id === 'tableSkipFlagged') syncTableSpec();
});
tableDlg.addEventListener('input', (e) => { if (e.target.closest('.table-filter')) setTimeout(syncTableSpec, 400); });
tableDlg.addEventListener('close', () => { tableView?.show(null); });

/** The Header window's Save: "Save all n" after a change was copied to other files. */
function syncHeaderSave() {
  const b = $('hdrSaveFits');
  if (!b) return;
  const files = filesWithHeaderChanges();
  const mine = files.some((f) => f.fits === state.fits);
  b.disabled = !files.length;
  b.textContent = files.length > 1 ? `Save all ${files.length}` : 'Save';
  b.title = !files.length ? 'Available after the header is changed: saves the file with its changed headers (Save)'
    : files.length > 1 ? `Save ${files.map((f) => f.fileName).join(', ')}, each to its own file, with their changed headers`
      : `Save ${mine ? state.fileName : files[0].fileName} with its changed headers (the data are copied exactly)`;
  headerWindow.refresh();
}

/**
 * Write a file back with its headers as edited: every HDU, the data copied
 * byte for byte. To the file it came from when the browser allows it (Open…
 * or dragged in, in Chrome and Edge; a .fits.gz file is gzipped again), else
 * as a new file. Resolves true when saved.
 */
async function saveFileHeaders(fits, fileName, { asNew = false } = {}) {
  const { bytes, unchanged } = saveWholeFile(fits.buffer, fits.hdus);
  const gz = /\.gz$/i.test(fileName);
  const note = unchanged.length ? ` (HDU ${unchanged.join(', ')} is tile-compressed: its header edits can't be stored with it, so it was copied as it was)` : '';
  let ok = false;
  const handle = !asNew && fits.fileHandle;
  if (handle && !/\.fz$/i.test(fileName)) {
    try {
      if ((await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted' && (await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') {
        setStatus(`${fileName} was not saved: the browser was not allowed to change it`, true);
        return false;
      }
      const w = await handle.createWritable();
      await w.write(new Blob([gz ? await gzipBytes(bytes) : bytes], { type: 'application/fits' }));
      await w.close();
      ok = true;
      setStatus(`Saved ${fileName} with its changed headers${note}`);
    } catch (err) {
      console.error(err);
      setStatus(`${fileName} was not saved: ${err.message}`, true);
      return false;
    }
  } else if (!asNew && fits.localPath && !/\.fz$/i.test(fileName)) {
    try {
      await saveLocalFile(fits.localPath, gz ? await gzipBytes(bytes) : bytes);
      ok = true;
      setStatus(`Saved ${fileName} with its changed headers${note}`);
    } catch (err) {
      setStatus(`${fileName} was not saved: ${err.message}`, true);
      return false;
    }
  } else {
    // A new file: uncompressed, under the file's own name (a .fz or .gz name loses its ending)
    const name = fileName.replace(/\.(gz|fz)$/i, '').replace(/\.(fits?|fts)$/i, '') + '.fits';
    ok = await download(new Blob([bytes], { type: 'application/fits' }), name);
    if (ok && note) setStatus(`${els.status.textContent}${note}`);
  }
  if (ok) for (const h of fits.hdus) h.dirty = false;
  syncHeaderSave();
  return ok;
}

/** The Header window's Save: the open file, and the files a change was copied to. */
async function saveHeaders() {
  const files = filesWithHeaderChanges();
  if (!files.length) { setStatus('No header changes to save'); return; }
  let n = 0;
  for (const f of files) if (await saveFileHeaders(f.fits, f.fileName)) n++;
  if (files.length > 1) setStatus(`Saved ${n} of ${files.length} files with their changed headers`, n < files.length);
}

/** The image HDU Save file as can save on its own: the one shown, when it is an image of 2 axes or more. */
function saveAsImageHdu() {
  const hdu = state.fits?.hdus[state.source?.hdu ?? -1];
  if (!hdu?.isImage) return null;
  const s = imageShape(hdu);
  return s.width > 1 && s.height > 1 ? hdu : null;
}

/** Save › File as FITS… (Ctrl+Shift+S): the whole open file with its headers as edited, or the image shown on its own, cropped if wished. */
async function saveFileAs() {
  setSaveMenu(false);
  if (!state.fits) { setStatus('Open a file first'); return; }
  const hdu = saveAsImageHdu();
  if (!hdu) { await saveFileHeaders(state.fits, state.fileName, { asNew: true }); return; }
  const n = state.fits.hdus.length, s = imageShape(hdu);
  $('saveAsSub').textContent = state.fileName;
  $('saWholeLabel').textContent = `The whole file (${n > 1 ? `all ${n} HDUs` : 'its one HDU'}), headers as edited`;
  $('saImageLabel').textContent = `This image only (HDU ${hdu.index}${hdu.name ? ` ${hdu.name}` : ''}, ${s.width} × ${s.height}${s.planes > 1 ? ` × ${s.planes}` : ''})`;
  document.querySelector('input[name="saWhat"][value="file"]').checked = true;
  $('saPlaneRow').hidden = s.planes < 2;
  if (s.planes > 1) $('saPlane').replaceChildren(new Option(`This plane (${(state.source.plane ?? 0) + 1} of ${s.planes})`, 'current'), new Option(`All ${s.planes} planes`, 'all'));
  $('saCrop').checked = false;
  setCropFields(0, s.width - 1, 0, s.height - 1);
  delete $('saName').dataset.touched;
  syncSaveAs({ rename: true });
  $('saveAsDialog').showModal();
}

function setCropFields(x0, x1, y0, y1) {
  $('saX1').value = String(x0 + 1); $('saX2').value = String(x1 + 1);
  $('saY1').value = String(y0 + 1); $('saY2').value = String(y1 + 1);
}

/** What Save file as would save: {hdu, what, plane, crop} or {error}. */
function saveAsPlan() {
  const hdu = saveAsImageHdu();
  if (!hdu) return { error: 'No image to save.' };
  const what = document.querySelector('input[name="saWhat"]:checked').value;
  if (what === 'file') return { hdu, what };
  const s = imageShape(hdu);
  const plane = s.planes > 1 && $('saPlane').value === 'all' ? null : (s.planes > 1 ? state.source.plane ?? 0 : 0);
  let crop = null;
  if ($('saCrop').checked) {
    const v = ['saX1', 'saX2', 'saY1', 'saY2'].map((id) => Math.round(Number($(id).value)));
    if (v.some((x) => !Number.isFinite(x))) return { hdu, what, error: 'Type the columns and rows to keep.' };
    const [xa, xb] = [Math.min(v[0], v[1]), Math.max(v[0], v[1])], [ya, yb] = [Math.min(v[2], v[3]), Math.max(v[2], v[3])];
    if (xa < 1 || ya < 1 || xb > s.width || yb > s.height) return { hdu, what, error: `The image is ${s.width} × ${s.height}: X runs from 1 to ${s.width} and Y from 1 to ${s.height}.` };
    crop = { x0: xa - 1, y0: ya - 1, width: xb - xa + 1, height: yb - ya + 1 };
    if (crop.width === s.width && crop.height === s.height) crop = null;
  }
  return { hdu, what, plane, crop };
}

/** The summary and the file name, after any change in the dialog. */
function syncSaveAs({ rename = false } = {}) {
  const p = saveAsPlan();
  const image = p.what === 'image';
  for (const el of $('saImageBox').querySelectorAll('input, select, button')) el.disabled = !image;
  for (const el of $('saImageBox').querySelectorAll('.sa-crop input')) el.disabled = !image || !$('saCrop').checked;
  const frameShown = !!(state.frameRaw && state.frameRaw.source?.hdu === p.hdu?.index && !state.viewFrame?.rectified);
  $('saShown').disabled = $('saAperture').disabled = !image || !frameShown;
  const sum = $('saSummary');
  sum.classList.toggle('error', !!p.error);
  $('saGo').disabled = !!p.error;
  let suffix = '-copy';
  if (p.error) sum.textContent = p.error;
  else if (!image) {
    const edited = state.fits.hdus.some((h) => h.edited);
    sum.textContent = `Every HDU of ${state.fileName}, the data copied exactly${edited ? ', with the header changes' : ': no header has been changed, so this is a copy of the file'}.`;
    suffix = edited ? '-edited' : '-copy';
  } else {
    const s = imageShape(p.hdu), w = p.crop?.width ?? s.width, h = p.crop?.height ?? s.height;
    const n = p.plane === null ? s.planes : 1;
    const type = p.hdu.compressed ? '32-bit floating point (decompressed)' : { 8: '8-bit integer', 16: '16-bit integer', 32: '32-bit integer', 64: '64-bit integer', '-32': '32-bit floating point', '-64': '64-bit floating point' }[p.hdu.bitpix];
    sum.textContent = `${w} × ${h}${n > 1 ? ` × ${n} planes` : ''}, ${type}${p.hdu.compressed ? '' : ', the stored values copied exactly'}${p.crop ? `; columns ${p.crop.x0 + 1}–${p.crop.x0 + w}, rows ${p.crop.y0 + 1}–${p.crop.y0 + h}, with CRPIX and LTV moved to match` : ''}. The header is as ${p.hdu.edited ? 'edited' : 'in the file'}.`;
    suffix = `${p.hdu.index ? `-hdu${p.hdu.index}` : ''}${s.planes > 1 && p.plane !== null ? `-plane${p.plane + 1}` : ''}${p.crop ? '-crop' : ''}` || '-image';
  }
  if (rename || !$('saName').dataset.touched) $('saName').value = `${fileBase(state.fileName.replace(/\.(gz|fz|bz2)$/i, ''))}${suffix}.fits`;
}

async function doSaveAs() {
  const p = saveAsPlan();
  if (p.error) return;
  let name = $('saName').value.trim() || `${fileBase(state.fileName)}.fits`;
  if (!/\.(fits?|fts)$/i.test(name)) name += '.fits';
  if (p.what === 'file') {
    $('saveAsDialog').close();
    const { bytes, unchanged } = saveWholeFile(state.fits.buffer, state.fits.hdus);
    if (await download(new Blob([bytes], { type: 'application/fits' }), name)) {
      for (const h of state.fits.hdus) h.dirty = false;
      if (unchanged.length) setStatus(`${els.status.textContent} (HDU ${unchanged.join(', ')} is tile-compressed: its header edits can't be stored with it, so it was copied as it was)`);
      syncHeaderSave();
    }
    return;
  }
  const { hdu, plane, crop } = p;
  const s = imageShape(hdu);
  const history = [`Saved by Mira MX Spec from ${state.fileName}${hdu.index ? ` HDU ${hdu.index}` : ''}`];
  if (s.planes > 1) history.push(plane === null ? 'All planes' : `Plane ${plane + 1} of ${s.planes}`);
  if (crop) history.push(`Cropped to [${crop.x0 + 1}:${crop.x0 + crop.width}, ${crop.y0 + 1}:${crop.y0 + crop.height}]`);
  let bytes;
  try {
    const pixels = hdu.compressed ? readImagePlane(state.fits.buffer, hdu, plane ?? 0) : null;
    bytes = saveImage({ buffer: state.fits.buffer, hdu, plane: hdu.compressed ? 0 : plane, crop, pixels, history });
  } catch (err) { console.error(err); $('saSummary').textContent = `Could not save: ${err.message}`; $('saSummary').classList.add('error'); return; }
  $('saveAsDialog').close();
  await download(new Blob([bytes], { type: 'application/fits' }), name);
}

$('saveAsDialog').addEventListener('change', (e) => { if (e.target.id !== 'saName') syncSaveAs(); });
$('saveAsDialog').addEventListener('input', (e) => { if (e.target.id === 'saName') $('saName').dataset.touched = '1'; else if (e.target.closest('.sa-crop')) syncSaveAs(); });
$('saCancel').addEventListener('click', () => $('saveAsDialog').close());
$('saGo').addEventListener('click', doSaveAs);
$('saName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSaveAs(); } });
$('saAll').addEventListener('click', () => { const s = imageShape(saveAsImageHdu()); setCropFields(0, s.width - 1, 0, s.height - 1); $('saCrop').checked = false; syncSaveAs(); });
$('saShown').addEventListener('click', () => {
  const f = state.frameRaw, s = imageShape(saveAsImageHdu());
  const { from, to } = frameView.cols ?? { from: 0, to: nDispOf(f) };
  const d0 = Math.max(0, Math.floor(from)), d1 = Math.min(nDispOf(f) - 1, Math.ceil(to) - 1);
  if (f.dispAxis === 1) setCropFields(d0, d1, 0, s.height - 1); else setCropFields(0, s.width - 1, d0, d1);
  $('saCrop').checked = true; syncSaveAs();
});
$('saAperture').addEventListener('click', () => {
  const f = state.frameRaw, s = imageShape(saveAsImageHdu()), nS = nSpatOf(f);
  const c = ex.trace?.center ?? [ex.center];
  let lo = Infinity, hi = -Infinity;
  for (const v of c) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const reach = ex.whole ? nS : (ex.sky === 'none' ? Math.max(ex.lower, ex.upper) : Math.max(ex.lower, ex.upper, ex.skyOuter)) + 3;
  const s0 = Math.max(0, Math.floor(lo - reach)), s1 = Math.min(nS - 1, Math.ceil(hi + reach));
  if (f.dispAxis === 1) setCropFields(0, s.width - 1, s0, s1); else setCropFields(s0, s1, 0, s.height - 1);
  $('saCrop').checked = true; syncSaveAs();
});
els.saveFileAs.addEventListener('click', saveFileAs);

els.headerBtn.addEventListener('click', showHeader);

// ---------------------------------------------------------------------------
// Toolbar, keyboard, drag and drop

els.fileInput.addEventListener('change', () => { const files = [...(els.fileInput.files ?? [])]; els.fileInput.value = ''; openChosenFiles(files); });
els.zoomInBtn.addEventListener('click', () => plot.zoomX(0.5));
els.zoomOutBtn.addEventListener('click', () => plot.zoomX(2));
els.fitBtn.addEventListener('click', () => plot.fit());
els.fitYBtn.addEventListener('click', () => { setFitMenu(false); plot.fitY(); });
els.fitAllItem.addEventListener('click', () => { setFitMenu(false); plot.fit(); });
/** The ▾ beside Fit: Fit all, Fit flux to view, and Auto-fit flux. */
function setFitMenu(open) {
  els.fitPanel.hidden = !open;
  els.fitMenuBtn.setAttribute('aria-expanded', String(open));
}
els.fitMenuBtn.addEventListener('click', () => setFitMenu(els.fitPanel.hidden));
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#fitMenu')) setFitMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !els.fitPanel.hidden) { setFitMenu(false); els.fitMenuBtn.focus(); } });
/** Auto-fit flux: the flux axis fitted to the wavelengths shown each time they change. */
function setAutoFitY(on, { save = true } = {}) {
  settings.autoFitY = on;
  els.autoFitY.checked = on;
  plot.autoY = on;
  if (on && state.spectrum) plot.fitY();
  if (save) saveSettings();
}
els.autoFitY.addEventListener('change', () => setAutoFitY(els.autoFitY.checked));
els.backBtn.addEventListener('click', () => plot.back());
els.redoBtn.addEventListener('click', () => plot.forward());
els.specSelect.addEventListener('change', () => {
  const src = state.sources.find((s) => s.id === els.specSelect.value);
  if (src) { selectSource(src); markOpened(CURRENT); }
});

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if ((t instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(t.type)) || t instanceof HTMLSelectElement || els.headerDialog.open || tableDlg.open || $('plannerDialog').open || $('tkDialog').open || $('saveAsDialog').open || $('legalDialog').open || $('lineCloseDialog').open || $('confirmDialog').open) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); chooseFile(); return; }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveSame(); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); saveFileAs(); return; }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); printPlot(); return; }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'y' && state.spectrum) { e.preventDefault(); plot.forward(); return; }
  if (mod && e.key.toLowerCase() === 'c' && !String(window.getSelection())) { copyCsv(); return; }
  if (!mod && !e.altKey && (e.key === 'o' || e.key === 'O') && !state.spectrum) { online.toggle(); e.preventDefault(); return; }
  if (!mod && !e.altKey && (e.key === 't' || e.key === 'T') && state.fits) { openTableWindow(); return; }
  if (e.key === 'Escape' && mouseAdjust) setMouseAdjust(false);
  if (mod || e.altKey || !state.spectrum) return;
  const k = e.key;
  if (k === 'f' || k === 'F') plot.fit();
  else if (k === 'y' || k === 'Y') plot.fitY();
  else if (k === 'h' || k === 'H') showHeader();
  else if (k === 'p' || k === 'P') pinCurrent();
  else if ((k === 'b' || k === 'B') && state.viewFrame) setMouseAdjust(!mouseAdjust);
  else if ((k === 'i' || k === 'I') && state.viewFrame) setInspecting(!inspectAny());
  else if (k === 'o' || k === 'O') online.toggle();
  else if (k === 'x' || k === 'X') setCursorReadout(!settings.cursorReadout);
  else if (k === 'c' || k === 'C') cycleCursorColor();
  else if (k === 's' || k === 'S') setSmoothing(!settings.smoothOn);
  else if ((k === 'w' || k === 'W') && !els.calBtn.disabled) setCalibrating(!cal.on);
  else if (k === 'e' || k === 'E') setCentroid(!settings.centroidOn);
  else if (k === 'l' || k === 'L') holdCentroid();
  else if (k === 'z' || k === 'Z') toggleMode('zoom');
  else if (k === 'm' || k === 'M') toggleMode('measure');
  else if (k === 'r' || k === 'R') toggleMode('regions');
  else if (k === 'Escape') setMode('none');
  else if (k === '+' || k === '=') plot.zoomX(0.5);
  else if (k === '-' || k === '_') plot.zoomX(2);
  else if (k === 'ArrowLeft') plot.panBy(e.shiftKey ? -0.5 : -0.1);
  else if (k === 'ArrowRight') plot.panBy(e.shiftKey ? 0.5 : 0.1);
  else if (k === 'ArrowUp') plot.panBy(0, 0.1);
  else if (k === 'ArrowDown') plot.panBy(0, -0.1);
  else if (k === 'PageDown' || k === 'PageUp') {
    // Step through the Spectra list, making the next (or previous) one current
    const list = spectraList(), at = list.indexOf(CURRENT), to = at + (k === 'PageDown' ? 1 : -1);
    if (to >= 0 && to < list.length) makeCurrent(list[to]);
  }
  else if (k === 'Backspace') { if (e.shiftKey) plot.forward(); else plot.back(); }
  else return;
  e.preventDefault();
});

let dragDepth = 0;
/** Files dragged in from outside, not a spectrum dragged within the Spectra list. */
const dragHasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
document.addEventListener('dragenter', (e) => { if (!dragHasFiles(e)) return; e.preventDefault(); dragDepth++; els.plotPane.classList.add('drag-over'); });
document.addEventListener('dragleave', (e) => { if (!dragHasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; els.plotPane.classList.remove('drag-over'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.plotPane.classList.remove('drag-over');
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!files.length) return;
  // The first file's handle (Chrome, Edge), asked for now, before any await, while the drop's data is there
  const firstHandle = e.dataTransfer.items?.[0]?.getAsFileSystemHandle?.()?.catch(() => null) ?? null;
  // Shift-drop (or dropping several files on an open spectrum) adds overlays
  if (state.spectrum && (e.shiftKey || files.length > 1) && !isFileList(files[0].name)) addOverlayFiles(files.filter((f) => !isFileList(f.name)));
  else {
    const h = await firstHandle;
    await openChosenFiles(files, h?.kind === 'file' ? h : null);
  }
});

// ---------------------------------------------------------------------------
// Online data

/** Open (or overlay) a spectrum given as arrays, by way of a small FITS file so it has a header. */
async function openTable(t, asOverlay) {
  const s = { name: t.name, wave: t.wave, flux: t.flux, error: null, waveUnit: 'Å', waveLabel: 'Wavelength', fluxUnit: t.fluxUnit, header: null };
  const buffer = spectrumToFITS(s, { history: t.history });
  const name = `${t.name}.fits`;
  if (asOverlay && state.spectrum) await addOverlayFiles([{ name: t.name, arrayBuffer: async () => buffer }]);
  else await openBuffer(buffer, name);
}

const online = initOnline({
  openBuffer,
  overlayBuffer: async (buffer, name) => {
    if (!state.spectrum) { await openBuffer(buffer, name); return; }
    await addOverlayFiles([{ name, arrayBuffer: async () => buffer }]);
  },
  openTable,
  currentHeader: () => {
    // The spectrum's own HDU first, then the primary header (where SDSS and HST keep the target)
    const hs = [state.raw?.header ?? state.frame?.header, state.fits?.hdus[0]?.header].filter(Boolean);
    if (!hs.length) return null;
    return { get: (k) => { for (const h of hs) { const v = h.get(k); if (v !== undefined && v !== null && String(v).trim() !== '') return v; } return undefined; } };
  },
  viewRange: () => (state.spectrum ? { x0: plot.view.x0, x1: plot.view.x1, unit: state.spectrum.waveUnit } : null),
  getRedshift: redshift,
  setRedshift,
  setMarkList,
  addCalibrationList,
  addRestLines,
  setStatus,
});

const skyHeader = () => { const hs = [state.raw?.header ?? state.frame?.header, state.fits?.hdus[0]?.header].filter(Boolean); return hs.length ? { get: (k) => { for (const h of hs) { const v = h.get(k); if (v !== undefined && v !== null && String(v).trim() !== '') return v; } return undefined; } } : null; };
const skyDispAxis = () => state.frame?.dispAxis ?? null;
// Settings › Slit angle keywords: where the Sky image's slit angle is read from
const slitKeys = initSlitKeysPanel({ get: () => settings.slitPaKeys, set: (keys) => { settings.slitPaKeys = keys; saveSettings(); }, currentHeader: skyHeader, dispAxis: skyDispAxis });
$('slitKeysOpen').addEventListener('click', () => slitKeys.open());
initSkyPane({ online, currentHeader: skyHeader, offerFile: (name, blob) => download(blob, name), slitKeys: () => settings.slitPaKeys, dispAxis: skyDispAxis, openSlitKeys: () => slitKeys.open() });

initSolarPane({
  currentHeader: () => {
    const hs = [state.raw?.header ?? state.frame?.header, state.fits?.hdus[0]?.header].filter(Boolean);
    if (!hs.length) return null;
    return { get: (k, d) => { for (const h of hs) { const v = h.get(k); if (v !== undefined && v !== null && String(v).trim() !== '') return v; } return d; } };
  },
  spectrumName: () => state.raw?.name ?? state.spectrum?.name ?? '',
  setRedshift,
  offerFile: (name, blob) => download(blob, name),
  setStatus,
});

// ---------------------------------------------------------------------------
// Cursor: its color and the floating readout (Settings tab, CURSOR section)

/** Show the readout card while it is turned on and a spectrum is open. */
function updateCursorCard() {
  // In the sidebar it stays shown, with dashes, even with no spectrum open, so the sections below it don't move
  els.cursorCard.hidden = !(settings.cursorReadout && (state.spectrum || settings.cursorInSidebar));
  placeCards();
}

/**
 * The cards over the plot can be dragged by their title bars (card-move.js, from Mira MX); each one's place is
 * remembered on its own in this browser, like the theme, and is not one of the settings. Double-click a title bar to
 * put that card back; Settings › Reset card positions puts them all back.
 */
cardMover = (() => {
  let storage = null;
  try { storage = window.localStorage; } catch { /* storage unavailable: places kept until the page is closed */ }
  const m = initCardMover({ viewport: $('plotPane'), storage, onChange: () => requestAnimationFrame(() => { placeCards(); syncCardReset(); }) });
  const names = new Map([[els.cursorCard, 'cursor'], [$('centroidCard'), 'centroid'], [$('kwCard'), 'kwplot'], [$('inspectCard'), 'inspect'], [els.lineCard, 'lines']]);
  for (const [card, name] of names) m.attach(card, name, { heads: ['.region-head'], onReset: () => placeCards() });
  m.applyCard = (card) => { const n = names.get(card); if (n) m.apply(n); };
  return m;
})();
/** The Settings button that puts every card back, and its note. */
function syncCardReset() {
  const n = cardMover.count();
  $('cardsReset').disabled = n === 0;
  $('cardsResetNote').textContent = n ? `${n} card${n === 1 ? '' : 's'} moved` : 'No cards moved';
}
$('cardsReset').addEventListener('click', () => {
  const n = cardMover.count();
  if (!n) return;
  confirmFirst('Put the cards back?', `This puts the ${n === 1 ? 'card' : `${n} cards`} you moved back where Mira MX Spec places ${n === 1 ? 'it' : 'them'} over the plot. (Double-click a card’s title bar to put just that one back.)`, 'Put them back', () => { cardMover.resetAll(); syncCardReset(); });
});
syncCardReset();

/** The cursor and centroid cards sit over the plot, or at the top of the sidebar, under its tabs. */
const cardDock = $('cardDock');
const cardHomes = new Map();
function dockCard(card, inSidebar) {
  if (!cardHomes.has(card)) cardHomes.set(card, { parent: card.parentNode, next: card.nextSibling });
  const home = cardHomes.get(card);
  if (inSidebar && card.parentNode !== cardDock) {
    // The cursor readout comes first
    if (card === els.cursorCard) cardDock.prepend(card); else cardDock.append(card);
  } else if (!inSidebar && card.parentNode !== home.parent) home.parent.insertBefore(card, home.next);
  card.classList.toggle('docked', inSidebar);
  card.style.top = '';
  cardMover?.applyCard(card);
}
function placeSidebarCards() {
  placeKwCard();
  dockCard(els.cursorCard, settings.cursorInSidebar);
  dockCard($('centroidCard'), settings.centroidInSidebar);
  updateCursorCard();
  updateCentroid();
  $('cursorInSidebar').checked = settings.cursorInSidebar;
  $('centroidInSidebar').checked = settings.centroidInSidebar;
  placeCards();
}

/** Stack the cursor and centroid cards in the upper right, with the overlays' legend below them. */
function placeCards() {
  let top = 0;
  const moved = (card) => card.classList.contains('card-moved');
  if (!els.cursorCard.hidden && !settings.cursorInSidebar && !moved(els.cursorCard)) top += els.cursorCard.offsetHeight + 8;
  const c = $('centroidCard');
  if (!settings.centroidInSidebar && !moved(c)) {
    c.style.top = `${22 + top}px`;
    if (!c.hidden) top += c.offsetHeight + 8;
  }
  plot.legendTop = top;
  plot.draw();
}

function setCursorReadout(on, { save = true } = {}) {
  settings.cursorReadout = on;
  els.cursorBtn.setAttribute('aria-pressed', String(on));
  els.cursorReadoutShow.checked = on;
  updateCursorCard();
  if (save) saveSettings();
}

/** Color the plot's crosshair and the line that marks the point under it. */
function setCursorColor(value, { save = true } = {}) {
  const color = normalizeColor(value) ?? DEFAULT_CURSOR_COLOR;
  settings.cursorColor = color;
  const root = document.documentElement.style;
  root.setProperty('--plot-cursor', color);
  root.setProperty('--cursor-color', color);
  root.setProperty('--plot-cursor-image', cursorCss(color));
  root.setProperty('--zoom-cursor-image', cursorCss(color, { zoom: true }));
  root.setProperty('--adjust-badge-image', `url("data:image/svg+xml,${encodeURIComponent(adjustBadgeSvg(color))}")`);
  updateToolCursor();
  let preset = false;
  const swatches = document.querySelectorAll('#cursorSwatches .swatch');
  for (const b of swatches) {
    const on = b.dataset.color === color;
    preset ||= on;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  if (!preset && swatches[0]) swatches[0].tabIndex = 0;
  const custom = $('cursorColor');
  custom.value = color;
  custom.parentElement.classList.toggle('active', !preset);
  plot.draw();
  frameView.draw?.();
  if (save) saveSettings();
}

function cycleCursorColor() {
  const i = CURSOR_PRESETS.findIndex((p) => p.color === settings.cursorColor);
  const next = CURSOR_PRESETS[(i + 1) % CURSOR_PRESETS.length];
  setCursorColor(next.color);
  setStatus(`Cursor color: ${next.label}`);
}

{
  const box = $('cursorSwatches');
  box.replaceChildren(...CURSOR_PRESETS.map(({ color, label }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.dataset.color = color;
    b.style.setProperty('--swatch', color);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', label);
    b.title = `${label} cursor (C changes the color)`;
    b.addEventListener('click', () => setCursorColor(color));
    b.addEventListener('keydown', (e) => {
      if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const all = [...box.children];
      const i = all.indexOf(b) + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1);
      const next = all[(i + all.length) % all.length];
      setCursorColor(next.dataset.color);
      next.focus();
    });
    return b;
  }));
  $('cursorColor').addEventListener('input', (e) => setCursorColor(e.target.value));
  els.cursorBtn.addEventListener('click', () => setCursorReadout(!settings.cursorReadout));
  els.cursorReadoutShow.addEventListener('change', () => setCursorReadout(els.cursorReadoutShow.checked));
  for (const [id, key] of [['cursorInSidebar', 'cursorInSidebar'], ['centroidInSidebar', 'centroidInSidebar']]) {
    $(id).addEventListener('change', () => { settings[key] = $(id).checked; saveSettings(); placeSidebarCards(); });
  }
  placeSidebarCards();
}

// ---------------------------------------------------------------------------
// Sidebar tabs, and the SETTINGS section

sidebar = new Sidebar(document.querySelector('.sidebar'), { onChange: saveSettings });

// FRAME CALIBRATION › Calibrate frames…: Mira MX's Image calibration window, for a night's frames
calibration = initCalibrationDialog({
  setStatus,
  onChange: () => { settings.calibration = calibration.settings; saveSettings(); },
  getMask: () => (bpm.mask ? { ...bpm.mask, name: bpm.name } : null),
  openMask: (file, hint) => pmOpenFile(file, hint),
  offerFile: async (name, blob) => { const ok = await download(blob, name); return { ok: ok ? true : null, message: els.status.textContent }; },
});
calibration.apply(settings.calibration);
$('calibWindowBtn').addEventListener('click', () => calibration.open());

// Settings › CSV: start CSV files with their heading lines, or not
const csvHeadingBox = $('csvHeading');
csvHeadingBox.checked = settings.csvHeading;
csvHeadingBox.addEventListener('change', () => { settings.csvHeading = csvHeadingBox.checked; saveSettings(); });

// Settings › Theme: dark, light, or as the computer is set
const themeMedia = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : null;
function applyTheme() {
  const light = settings.theme === 'light' || (settings.theme === 'system' && !!themeMedia?.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  $('themeSelect').value = settings.theme;
  // The spectra keep their hues but darker, as on paper, so they read on white
  SpectrumPlot.screenInk = light ? (c) => inkColor(c, 0.45) : null;
  // The canvases read their colors from the theme: draw them again
  queueMicrotask(() => { try { updatePlotExtras(); frameView.draw(); if (!$('cubePanel').hidden) drawCube(); } catch { /* not ready yet */ } });
}
$('themeSelect').addEventListener('change', (e) => { settings.theme = e.target.value; saveSettings(); applyTheme(); });
// Settings › Spectrum colors: each spectrum its own color, or all in black or white
function applySpectrumColors() {
  $('spectrumColorsSelect').value = settings.spectrumColors;
  if (state.spectrum) { refresh(true); renderLayerList(); }
}
$('spectrumColorsSelect').addEventListener('change', (e) => {
  settings.spectrumColors = e.target.value === 'mono' ? 'mono' : 'cycle';
  saveSettings();
  applySpectrumColors();
  setStatus(`Spectrum colors: ${e.target.selectedOptions[0].textContent}`);
});
// Drawing (as Mira MX): the frame's picture by the graphics card (WebGL2) or the standard way; kept on its own
{
  const DRAWING_STORE = 'miraSpec.drawing';
  let choice = 'gpu';
  try { if (localStorage.getItem(DRAWING_STORE) === 'standard') choice = 'standard'; } catch { /* storage off */ }
  const note = () => {
    const by = frameView.drawnBy, sp = SpectrumPlot.drawnBy;
    const card = choice === 'gpu' ? frameView._gl ?? glPlot() : null;
    $('drawingNote').textContent = choice === 'standard' ? 'Spectra and frames are drawn without the graphics card.'
      : by === 'cpu' && sp === 'cpu' ? 'The graphics card could not draw here (no WebGL2), so spectra and frames are drawn the standard way.'
        : sp === 'cpu' ? 'The graphics card could not draw the spectra here (no WebGL2), so they are drawn the standard way.'
          : by === 'cpu' ? 'The graphics card could not draw the frame here (no WebGL2, or the frame is too large), so it is drawn the standard way.'
            : sp === 'gpu' || by === 'gpu' ? `Drawn by the graphics card${card ? ` (${card.rendererName()})` : ''}.` : 'The graphics card draws the spectra and frames when they are shown.';
  };
  const redrawPlots = () => { plot.draw(); for (const f of activeFollowers) f.plot.draw(); };
  frameView.setGPU(choice === 'gpu');
  SpectrumPlot.useGPU = choice === 'gpu';
  $('drawingSelect').value = choice;
  $('drawingSelect').addEventListener('change', (e) => {
    choice = e.target.value === 'standard' ? 'standard' : 'gpu';
    try { localStorage.setItem(DRAWING_STORE, choice); } catch { /* storage off */ }
    frameView.setGPU(choice === 'gpu');
    SpectrumPlot.useGPU = choice === 'gpu';
    redrawPlots();
    note();
    setStatus(`Drawing: ${e.target.selectedOptions[0].textContent}`);
  });
  $('gearBtn')?.addEventListener('click', () => setTimeout(note, 0));
  note();
}
themeMedia?.addEventListener?.('change', () => { if (settings.theme === 'system') applyTheme(); });

// Settings › Offline answers: what the online tools fetch, kept in the browser (answer-cache.js)
const mb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
async function showCacheInfo(note = '') {
  $('cacheKeep').checked = settings.cacheKeep; $('cacheFirst').checked = settings.cacheFirst;
  setCacheOptions({ keep: settings.cacheKeep, first: settings.cacheFirst });
  try {
    const s = await cacheSummary();
    $('cacheInfo').textContent = `${note ? `${note} ` : ''}${s.count ? `${s.count} answer${s.count === 1 ? '' : 's'} kept, ${mb(s.bytes)}` : 'No answers kept yet'}`;
  } catch (err) { $('cacheInfo').textContent = err.message; }
}
for (const id of ['cacheKeep', 'cacheFirst']) $(id).addEventListener('change', () => { settings.cacheKeep = $('cacheKeep').checked; settings.cacheFirst = $('cacheFirst').checked; saveSettings(); showCacheInfo(); });
let cacheClearArmed = 0;
$('cacheClear').addEventListener('click', async () => {
  if (Date.now() - cacheClearArmed > 4000) { cacheClearArmed = Date.now(); $('cacheInfo').textContent = 'Click Clear again to forget every kept answer'; return; }
  cacheClearArmed = 0;
  await clearCache().catch(() => {});
  showCacheInfo('Cleared.');
});
$('cacheSave').addEventListener('click', async () => {
  try {
    const text = await exportCache();
    const ok = await download(new Blob([text], { type: 'application/json' }), `mira-mx-spec-answers-${new Date().toISOString().slice(0, 10)}.json`);
    if (ok) showCacheInfo('Saved.');
  } catch (err) { $('cacheInfo').textContent = `Not saved: ${err.message}`; }
});
$('cacheFile').addEventListener('change', async () => {
  const f = $('cacheFile').files?.[0];
  $('cacheFile').value = '';
  if (!f) return;
  try { const n = await importCache(await f.text()); showCacheInfo(`${n} answer${n === 1 ? '' : 's'} added from ${f.name}.`); } catch (err) { $('cacheInfo').textContent = `${f.name} was not read: ${err.message}`; }
});
showCacheInfo();
// the count changes as the online tools fetch: shown fresh when the Settings tab opens
document.querySelector('.sidebar-tabs [data-tab="settings"]')?.addEventListener('click', () => showCacheInfo());
applyTheme();
applySpectrumColors();

/** Put settings into every control and redraw (Restore and Defaults). */
function applySettings(next) {
  Object.assign(settings, next);
  calibration?.apply(settings.calibration);
  els.smoothMethod.value = settings.smoothMethod;
  els.smoothWidth.value = String(settings.smoothWidth);
  els.smoothOrder.value = String(settings.smoothOrder);
  els.smoothDegree.value = String(settings.smoothDegree);
  els.smoothRobust.checked = settings.smoothRobust;
  els.smoothShowOriginal.checked = settings.smoothShowOriginal;
  syncSmoothControls();
  els.lineStyle.value = plot.style = settings.lineStyle;
  setPlotStyle(settings.plotStyle ?? { ...plot.plotStyle, errors: settings.showErrors }, { save: false });
  els.plotLayout.value = settings.plotLayout;
  els.contMethod.value = settings.contMethod;
  els.contLow.value = String(settings.contLow);
  els.contHigh.value = String(settings.contHigh);
  syncContControls();
  els.lineModel.value = settings.lineModel;
  $('statsOver').value = settings.statsOver; $('statsN').value = String(settings.statsN);
  $('axisKind').value = settings.axisKind; $('axisRest').value = settings.axisRest > 0 ? String(settings.axisRest) : ''; $('axisAir').value = settings.axisAir;
  fillAxisUnits();
  els.lineMeasureAll.checked = settings.lineMeasureAll;
  renderBaryNote();
  els.smoothAll.checked = settings.smoothAll;
  els.contAll.checked = settings.contAll;
  csvHeadingBox.checked = settings.csvHeading;
  applyTheme();
  applySpectrumColors();
  showCacheInfo();
  askUnsavedBox.checked = settings.askUnsaved;
  els.exRectMethod.value = settings.rectMethod;
  showCosmicSettings(); showCalibSettings(); syncCalib(); showCubeSettings(); showFrameSettings();
  els.extractBtn.setAttribute('aria-pressed', String(settings.extractOn)); els.exEnable.checked = settings.extractOn;
  els.calReject.value = String(settings.calReject); els.calRejectPix.value = String(settings.calRejectPix); els.calPredict.checked = settings.calPredict; els.calTrend.checked = settings.calTrend; els.calTrendKey.value = settings.calTrendKey; els.calTrendBeyond.value = settings.calTrendBeyond; els.calTrendOrder.value = String(settings.calTrendOrder);
  arcsVersion++; renderArcList();
  placeLineCard();
  setCursorColor(settings.cursorColor, { save: false });
  setCursorReadout(settings.cursorReadout, { save: false });
  setAutoFitY(settings.autoFitY, { save: false });
  placeSidebarCards();
  cenEls.box.value = String(settings.centroidBox);
  cenEls.method.value = settings.centroidMethod;
  cenEls.detect.value = String(settings.centroidDetect);
  setCentroid(settings.centroidOn, { save: false });
  sidebar.apply(settings);
  applySmoothing();
  if (cont.on) applyContinuum();
  refresh(true);
  renderLines();
  updatePlotExtras();
  saveSettings();
}

const settingsStatus = (text, bad = false) => {
  const el = $('settingsStatus');
  el.textContent = text;
  el.classList.toggle('bad', bad);
};

$('settingsSave').addEventListener('click', () => {
  saveSettings();
  download(new Blob([serializeSettings(settings, new Date(), { spectralLines: linesForSettings() })], { type: 'application/json' }), settingsFileName());
  settingsStatus('Settings saved.');
});
$('settingsCopy').addEventListener('click', async () => {
  saveSettings();
  try {
    await navigator.clipboard.writeText(serializeSettings(settings, new Date(), { spectralLines: linesForSettings() }));
    settingsStatus('Settings copied. Paste them into a file to keep them.');
  } catch {
    settingsStatus('The browser did not allow copying.', true);
  }
});
$('settingsFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const { settings: s, rejected } = parseSettingsFile(text);
    applySettings(s);
    // The user's spectral lines, kept apart from the settings (Edit lines…)
    try { const raw = JSON.parse(text); if (Array.isArray(raw.spectralLines)) linesFromSettings(raw.spectralLines); } catch { /* */ }
    settingsStatus(rejected.length ? `Settings restored from ${file.name}, except: ${rejected.join('; ')}.` : `Settings restored from ${file.name}.`, rejected.length > 0);
  } catch (err) {
    settingsStatus(err.message, true);
  }
});
// ---- Startup settings: what the program opens with every time, until forgotten (from Mira MX)
function showStartupNote() {
  const rec = readStartup();
  $('settingsStartupForget').hidden = !rec;
  const when = rec?.saved && !Number.isNaN(Date.parse(rec.saved)) ? new Date(rec.saved).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  $('settingsStartupNote').textContent = rec
    ? `Mira MX Spec opens with the startup settings${when ? ` saved ${when}` : ''}. Changes you make are kept until it is closed.`
    : 'Mira MX Spec opens with the settings as you last left them.';
}
$('settingsStartup').addEventListener('click', () => {
  saveSettings();
  try { localStorage.setItem(STARTUP_KEY, JSON.stringify(startupRecord(settings))); } catch {
    settingsStatus('The browser would not store the startup settings (its storage is full or turned off). Use Save to keep them in a file.', true);
    return;
  }
  showStartupNote();
  settingsStatus('Mira MX Spec will open with these settings every time.');
  setStatus('Startup settings saved');
});
$('settingsStartupForget').addEventListener('click', () => {
  try { localStorage.removeItem(STARTUP_KEY); } catch { /* storage unavailable */ }
  showStartupNote();
  settingsStatus('Startup settings forgotten: Mira MX Spec opens with the settings as you last left them.');
});
showStartupNote();

// The gear button at the right of the sidebar tabs opens the Settings popover, as in Mira MX
{
  const gearBtn = $('gearBtn'), pop = $('gearPopover');
  const closeGear = () => { if (!pop.hidden) { pop.hidden = true; gearBtn.setAttribute('aria-expanded', 'false'); } };
  gearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = pop.hidden;
    if (open) {
      const r = gearBtn.getBoundingClientRect();
      pop.style.top = `${Math.round(r.bottom + 4)}px`;
      pop.style.right = `${Math.round(window.innerWidth - r.right)}px`;
    }
    pop.hidden = !open;
    gearBtn.setAttribute('aria-expanded', String(open));
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', closeGear);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) closeGear(); });
}

{
  const reset = $('settingsReset');
  let armed = 0;
  reset.addEventListener('click', () => {
    if (Date.now() - armed > 4000) {
      armed = Date.now();
      settingsStatus('Click Defaults again to return every setting to its default.');
      return;
    }
    armed = 0;
    applySettings(defaultSettings());
    settingsStatus(readStartup() ? 'Every setting is back to its default. Mira MX Spec still opens with your startup settings; click Forget to stop that.' : 'Every setting is back to its default.');
  });
}

// ---------------------------------------------------------------- installed license (packaged program)

/** Show the license (from the program's server) in Settings, and remind when it is about to end. */
async function showInstalledLicense({ remind = false } = {}) {
  let s;
  try {
    const r = await fetch('/license', { cache: 'no-store' });
    if (!r.ok) return; // no license support (an older server, or a static copy of the app)
    s = await r.json();
  } catch { return; }
  const row = $('licenseRow'), line = $('licenseLine');
  row.hidden = false;
  const demoEnding = s.state === 'demo' && s.daysLeft <= 2;
  line.classList.toggle('warn', s.state === 'expiring' || demoEnding);
  line.textContent = !s.required && s.state === 'missing'
    ? 'No license installed (none is needed when Mira MX Spec runs from its source files).'
    : s.message;
  if (remind && (s.state === 'expiring' || demoEnding)) setStatus(s.message, true);
}

function initInstalledLicense() {
  $('licenseFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const r = await fetch('/license', { method: 'POST', headers: { 'X-Mira-Viewer': '1', 'Content-Type': 'text/plain' }, body: await f.text() });
      const s = await r.json();
      if (s.error) { setStatus(s.error, true); return; }
      setStatus(s.installed ? `License installed. ${s.message}` : s.message, !s.installed);
    } catch (err) { setStatus(`The license could not be installed: ${err.message}`, true); }
    showInstalledLicense();
  });
  showInstalledLicense({ remind: true });
}

// License and privacy notice
{
  const dlg = $('legalDialog');
  const show = (title, text) => {
    $('legalTitle').textContent = title;
    $('legalText').textContent = text;
    dlg.showModal();
    $('legalText').scrollTop = 0;
  };
  $('licenseBtn').addEventListener('click', () => show('License', LICENSE_TEXT));
  $('privacyBtn').addEventListener('click', () => show('Privacy notice', PRIVACY_TEXT));
  initInstalledLicense();
}

setCursorColor(settings.cursorColor, { save: false });
setCursorReadout(settings.cursorReadout, { save: false });
setAutoFitY(settings.autoFitY, { save: false });
setCentroid(settings.centroidOn, { save: false });
sidebar.apply(settings);
// Start in Expand, with its cursor and hint (the button starts pressed)
setMode(mode);
// ---------------------------------------------------------------------------
// Unsaved changes: a spectrum that, as shown, is not what its file holds
// (extracted, calibrated, smoothed or normalized) and has not been saved as
// shown is marked ● in the OVERLAYS list, and closing it asks first.

const savedSpectra = new SavedSpectra();
const objectIds = new WeakMap();
let objectSeq = 0;
const idOf = (o) => { if (!objectIds.has(o)) objectIds.set(o, ++objectSeq); return objectIds.get(o); };
/** Which spectrum it is: its file and HDU (or row), else the spectrum itself. */
const spectrumKey = (fits, source, spectrum) => (fits && source ? `f${idOf(fits)}:${source.id}` : `s${idOf(spectrum)}`);

/**
 * An entry of the Spectra list as it is shown, and what was done to it.
 * @returns {{key: string, name: string, shown: any, words: string[]}|null}
 */
function shownState(e) {
  if (e === CURRENT) {
    if (!state.spectrum) return null;
    const words = [];
    if (state.source?.kind === '2d') words.push('extracted');
    if (state.raw?.pixelWaves) words.push('calibrated');
    if (state.frame?.rectified && state.source?.kind === '2d') words.push('rectified');
    if (settings.smoothOn) words.push('smoothed');
    if (isNormalized()) words.push('normalized');
    return { key: spectrumKey(state.fits, state.source, state.raw), name: state.raw?.name ?? state.spectrum.name, shown: state.spectrum, words };
  }
  const k = processKey(e);
  const p = k === null ? null : processedCache.get(e.spectrum);
  const shown = p && p.key === k ? p.spectrum : e.spectrum;
  const words = [];
  const add = (w) => { if (!words.includes(w)) words.push(w); };
  if (e.origin?.source?.kind === '2d') add('extracted');
  if (e.spectrum.pixelWaves) add('calibrated');
  for (const w of e.pinnedWords ?? []) add(w);
  if (shown !== e.spectrum && settings.smoothOn && settings.smoothAll) add('smoothed');
  if (shown !== e.spectrum && p?.normalized) add('normalized');
  return { key: spectrumKey(e.origin?.fits, e.origin?.source, e.spectrum), name: e.spectrum.name, shown, words };
}
const isChanged = (st) => !!st && savedSpectra.changed(st.key, dataHash(st.shown), st.words);
/** The entries of the Spectra list among `entries` that are changed, as {name, words}. */
const changedIn = (entries) => {
  const out = entries.map(shownState).filter(isChanged);
  // A file whose headers were changed and not saved (Header window) counts too
  const seen = new Set();
  for (const e of entries) {
    const f = e === CURRENT ? { fits: state.fits, fileName: state.fileName } : e.origin?.fits && e.origin.fits !== state.fits ? e.origin : null;
    if (!f?.fits || seen.has(f.fits)) continue;
    seen.add(f.fits);
    if (f.fits.hdus.some((h) => h.dirty)) out.push({ name: f.fileName, words: ['header changed'], header: true });
  }
  return out;
};
/**
 * A spectrum just opened is not a change: what opening gives (the automatic
 * extraction of a frame, smoothing if it is on, a calibration from the file's
 * own header) comes back by opening the file again. A calibration or
 * rectification with arcs in use, or a normalization, still counts.
 */
function markOpened(e) {
  if (!e) return;
  const st = shownState(e);
  if (!st) return;
  const header = e === CURRENT ? (state.uncal?.header ?? state.frameRaw?.header) : e.spectrum?.header;
  const own = !!headerCal(header);
  const kept = st.words.filter((w) => w === 'extracted' || w === 'smoothed' || (own && (w === 'calibrated' || w === 'rectified')));
  if (kept.length !== st.words.length) return;
  savedSpectra.mark(st.key, dataHash(st.shown));
  renderLayerList();
}
/** Note that a spectrum was saved as shown (it is no longer changed). */
function markSaved(st) {
  if (!st) return;
  savedSpectra.mark(st.key, dataHash(st.shown));
  renderLayerList();
}
/** Ask before spectra with changes that aren't saved go; resolves true to go ahead. */
function okToDrop(entries, action) {
  const list = changedIn(entries);
  if (!list.length || !settings.askUnsaved) return Promise.resolve(true);
  const q = unsavedQuestion(list, action);
  return new Promise((resolve) => confirmFirst(q.title, q.text, q.ok, () => resolve(true), () => resolve(false)));
}
// Leaving or reloading the page: the browser asks when anything is unsaved
window.addEventListener('beforeunload', (e) => {
  if (!settings.askUnsaved) return;
  if (!linesUnsaved && !changedIn(spectraList()).length && !filesWithHeaderChanges().length) return;
  e.preventDefault();
  e.returnValue = '';
});
const askUnsavedBox = $('askUnsaved');
askUnsavedBox.checked = settings.askUnsaved;
askUnsavedBox.addEventListener('change', () => { settings.askUnsaved = askUnsavedBox.checked; saveSettings(); });

// ---------------------------------------------------------------------------
// Merge FITS (DATA section, as in Mira MX): HDUs of every open file,
// once per file, and each spectrum in the Spectra list as it is shown

/** The open file and the files the overlays came from, once each. */
function openFiles() {
  const seen = new Set(), out = [];
  const add = (fits, name) => {
    if (!fits?.buffer || seen.has(fits.buffer)) return;
    seen.add(fits.buffer);
    out.push({ name, buffer: fits.buffer, hdus: fits.hdus });
  };
  add(state.fits, state.fileName);
  for (const o of state.overlays) add(o.origin?.fits, o.origin?.fileName);
  return out;
}

/** What has been done to a spectrum as shown, for the Merge FITS list and its HISTORY. */
function shownSpectra() {
  const out = [];
  for (const e of spectraList()) {
    if (e === CURRENT) {
      if (!state.spectrum) continue;
      const s = state.spectrum;
      const history = [];
      if (state.raw?.pixelWaves) history.push(`Wavelengths ${state.raw.description.split(';')[0]}`);
      if (smoothingNote()) history.push(...smoothingNote().split('; '));
      const note = [state.arcs.length ? 'calibrated' : '', settings.smoothOn ? 'smoothed' : '', isNormalized() ? 'normalized' : ''].filter(Boolean).join(', ');
      const st = shownState(CURRENT);
      out.push({ key: CURRENT, name: state.raw?.name ?? s.name, note: note ? `current, ${note}` : 'current', spectrum: s, csvNote: smoothingNote(), changed: isChanged(st), fits: () => spectrumToFITS(s, { history }), saved: () => markSaved(st) });
    } else {
      const st = shownState(e);
      const s = st.shown;
      out.push({ key: e, name: e.spectrum.name, note: st.words.join(', '), spectrum: s, csvNote: st.words.length ? `Spectrum ${st.words.join(', ')}` : '', changed: isChanged(st), fits: () => spectrumToFITS(s), saved: () => markSaved(st) });
    }
  }
  return out;
}

/** Merge FITS… takes the accent color when the open files hold 2 or more HDUs with data. */
function updateMergeButton() {
  const n = openFiles().reduce((t, f) => t + f.hdus.filter((h) => canMerge(h) && hduKind(h) !== 'empty').length, 0);
  els.mergeBtn.classList.toggle('primary', n >= 2);
}

const merge = initMergeDialog({
  openFiles,
  spectra: shownSpectra,
  offerFile: async (name, blob) => { await download(blob, name); return els.status.textContent; },
});
els.mergeBtn.addEventListener('click', () => merge.open());

// New file list…: make a Mira File List by browsing folders (through the program's server)
const listMaker = initListMaker({
  setStatus,
  offerFile: async (name, blob) => { const ok = await download(blob, name); return { ok: ok ? true : null, message: els.status.textContent }; },
  openFiles: (files) => openChosenFiles(files),
  localFilesAvailable,
});
$('newListBtn').addEventListener('click', () => listMaker.open());
localFilesAvailable().then((ok) => { $('newListBtn').hidden = !ok; });

// ---------------------------------------------------------------------------
// Batch processing and scripts (from Mira MX): the spectra shown as sources,
// and a way to show a result in the Spectra list

/** The spectra shown, as sources for a batch or a script (each read as it is shown). */
function batchSources() {
  const list = shownSpectra();
  const names = saveAllNames(list.map((e) => e.name), '', 'fits'); // file names, each its own
  return list.map((e, i) => ({ name: names[i], current: e.key === CURRENT, read: async () => itemFromSpectrum(e.spectrum, names[i]) }));
}
/** Show a spectrum (or frame) from a batch or a script: opened when nothing is, else added to the Spectra list. Its place in the list (0-based). */
async function showBatchResult(bytes, name) {
  if (!state.spectrum && !state.frameRaw) await openBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), name);
  else await addOverlayFiles([new File([bytes], name)]);
  return Math.max(0, shownSpectra().length - 1);
}
const offerBatchFile = async (name, blob) => { const ok = await download(blob, name); return { ok: ok ? true : null, message: els.status.textContent }; };
specTools = initSpecTools({
  spectra: () => shownSpectra().map((e) => ({ name: e.name, file: e.key === CURRENT ? (state.source ? state.fileName : '') : e.key.origin?.fileName ?? '', spectrum: e.spectrum, current: e.key === CURRENT, visible: e.key === CURRENT || e.key.visible !== false })),
  add: async (bytes, name, current) => {
    const at = await showBatchResult(bytes, name);
    const e = spectraList()[at];
    if (current && e && e !== CURRENT) makeCurrent(e);
  },
  viewRange: () => (state.spectrum ? { x0: plot.view.x0, x1: plot.view.x1 } : null),
  setStatus,
});
const scriptPanel = initScriptPanel({ openSpectra: batchSources, open: showBatchResult, offerFile: offerBatchFile, setStatus });
const batchPanel = initBatchPanel({ openSpectra: batchSources, open: showBatchResult, offerFile: offerBatchFile, openScript: (text, name) => scriptPanel.show(text, name), setStatus });
$('batchOpen').addEventListener('click', () => batchPanel.open());
$('scriptOpen').addEventListener('click', () => scriptPanel.open());

setUpHelp();
makeDialogsMovable(); // drag any window by its title bar to see the plot behind it

/*
 * Tell server.js this page is open: it keeps one connection to /alive, so a
 * server started with --exit-when-closed (as the Start files do) can stop
 * itself once every Mira MX Spec page has been closed.
 */
if (window.EventSource) {
  fetch('proxy-status', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((info) => { if (info?.proxy) new EventSource('alive'); })
    .catch(() => { /* not served by server.js */ });
}

// ?file=samples/spectrum-linear.fits opens a file at start-up (handy while developing)
const startFile = new URLSearchParams(location.search).get('file');
if (startFile) {
  fetchBuffer(startFile)
    .then((buf) => openBuffer(buf, startFile.split('/').pop() ?? startFile))
    .catch((err) => setStatus(err.message, true));
}

// Everything is wired up: drops are now the program's to handle (see drop-guard.js)
window.miraReady = true;
