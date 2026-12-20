/**
 * Settings, the cursor color, and the help links: node --test tests/settings.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  defaultSettings, validateSettings, serializeSettings, parseSettingsFile, settingsFileName, SIDEBAR_SECTIONS, SIDEBAR_TABS, SCHEMA,
} from '../js/settings.js';
import { normalizeColor, cursorCss, adjustBadgeSvg, ADJUST_TAG, CURSOR_PRESETS, DEFAULT_CURSOR_COLOR } from '../js/cursor.js';
import { HELP_TOPICS, guideHref } from '../js/help.js';
import { LICENSE_TEXT, PRIVACY_TEXT } from '../js/legal.js';

test('settings: defaults, checking, and files', () => {
  const d = defaultSettings();
  assert.equal(d.smoothOn, false);
  assert.equal(d.smoothMethod, 'boxcar');
  assert.equal(d.autoFitY, false);
  assert.ok(d.sidebarFolded.includes('linePanel') && d.sidebarFolded.includes('statsPanel') && !d.sidebarFolded.includes('extractPanel'));
  for (const tab of ['Tools', 'Analyze', 'Process']) assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), new RegExp('<div class="tools-head" data-tab="' + tab.toLowerCase() + '">\\s*<label class="check"[^>]*><input type="checkbox" id="show' + tab + 'Settings"><span>Show settings for all tools</span>'));
  // Files from before the Tools and Analyze tabs folded their sections
  assert.deepEqual(validateSettings({ showAllTools: true, showAllAnalyze: false }).rejected, []);
  // Files from before smoothing had an on/off switch: method "none" meant off
  assert.equal(validateSettings({ smoothMethod: 'none' }).settings.smoothOn, false);
  assert.equal(validateSettings({ smoothMethod: 'none' }).settings.smoothMethod, 'boxcar');
  assert.deepEqual(validateSettings({ smoothMethod: 'none' }).rejected, []);
  assert.equal(validateSettings({ smoothMethod: 'gaussian' }).settings.smoothOn, true);
  assert.equal(validateSettings({ smoothMethod: 'gaussian', smoothOn: false }).settings.smoothOn, false);
  // The Gaussian fit checkbox became the Fitting Model list
  assert.equal(validateSettings({ lineGauss: false }).settings.lineModel, 'none');
  assert.equal(validateSettings({ lineGauss: true }).settings.lineModel, 'gaussian');
  assert.equal(validateSettings({ lineGauss: false, lineModel: 'voigt' }).settings.lineModel, 'voigt');
  assert.deepEqual(validateSettings({ lineGauss: false }).rejected, []);
  assert.equal(d.cursorColor, DEFAULT_CURSOR_COLOR);
  assert.equal(d.sidebarTab, 'data');
  const { settings, rejected } = validateSettings({ smoothWidth: 7, lineStyle: 'zigzag', cursorColor: '#ABC', sidebarFolded: ['linePanel', 'nope'], other: 1 });
  assert.equal(settings.smoothWidth, 7);
  assert.equal(settings.lineStyle, 'line');
  assert.equal(settings.cursorColor, '#aabbcc');
  assert.deepEqual(settings.sidebarFolded, ['linePanel']);
  assert.equal(rejected.length, 2);
  const text = serializeSettings({ ...d, contOrder: 5 }, new Date('2026-11-07T12:00:00'));
  assert.equal(parseSettingsFile(text).settings.contOrder, 5);
  assert.throws(() => parseSettingsFile('{"app":"Mira MX","settings":{}}'), /Mira MX/);
  assert.throws(() => parseSettingsFile('not json'), /not JSON/);
  // files saved before the rename from Mira FITS Spec still open
  assert.equal(parseSettingsFile('{"app":"Mira FITS Spec","version":1,"settings":{"contOrder":4}}').settings.contOrder, 4);
  assert.equal(settingsFileName(new Date(2026, 10, 7)), 'mira-mx-spec-settings-2026-11-07.json');
  for (const [k, [type, def]] of Object.entries(SCHEMA)) assert.notEqual(type.check(def), undefined, k);
});

test('cursor colors', () => {
  assert.equal(normalizeColor('#7FB4FF'), '#7fb4ff');
  assert.equal(normalizeColor('blue'), null);
  assert.equal(CURSOR_PRESETS[0].color, DEFAULT_CURSOR_COLOR);
  assert.match(cursorCss('#ff0000'), /^url\("data:image\/svg\+xml,.*%23ff0000.*"\) 16 16, crosshair$/);
  // Expand: the same crosshair with a magnifying glass, falling back to zoom-in
  assert.match(cursorCss('#ff0000', { zoom: true }), /^url\("data:image\/svg\+xml,.*%23ff0000.*"\) 16 16, zoom-in$/);
  assert.ok(cursorCss('#ff0000', { zoom: true }).length > cursorCss('#ff0000').length);
  // The tool a click goes to: its letter on a badge (as in Mira MX), in place of the magnifying glass
  const tagged = decodeURIComponent(cursorCss('#ff0000', { tag: 'M', zoom: true }));
  assert.match(tagged, />M<\/text>/);
  assert.doesNotMatch(tagged, /L30\.8 30\.8/);
  assert.match(cursorCss('#ff0000', { tag: 'A' }), /16 16, crosshair$/);
  // Mouse adjust's badge: a half-filled circle (an arc filled to its diameter), no letter, falling back to the move cursor
  const adjust = decodeURIComponent(cursorCss('#ff0000', { tag: ADJUST_TAG }));
  assert.match(adjust, /<path d="M[\d.]+ [\d.]+A3\.4 3\.4 0 0 0 [\d.]+ [\d.]+Z" fill="#ff0000"\/>/);
  assert.doesNotMatch(adjust, /<text/);
  assert.match(adjust, /16 16, move$/);
  assert.match(adjustBadgeSvg('#ff0000'), /^<svg[^>]*width="12" height="12".*A3\.4 3\.4.*<\/svg>$/);
});

test('the sidebar sections and help topics are in the page and the guide', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of SIDEBAR_SECTIONS) assert.match(html, new RegExp(`<section class="panel" id="${id}" data-tab="(${Object.keys(SIDEBAR_TABS).join('|')})"`), id);
  for (const id of Object.keys(HELP_TOPICS)) assert.ok(html.includes(`id="${id}"`), id);
  const map = JSON.parse(readFileSync(new URL('../guide/sections.json', import.meta.url), 'utf8'));
  for (const [id, topic] of Object.entries(HELP_TOPICS)) {
    const href = guideHref(topic, map);
    assert.notEqual(href, 'guide/index.html', `${id}: "${topic}" is not a heading of the guide`);
    const [file, anchor] = href.split('#');
    const page = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    if (anchor) assert.ok(page.includes(`id="${anchor}"`), href);
  }
});

test('license and privacy notice', () => {
  assert.match(LICENSE_TEXT, /END USER LICENSE AGREEMENT/);
  assert.match(PRIVACY_TEXT, /never uploaded/);
});

test('tool sections are sidebar sections on the Tools tab with a toolbar button', async () => {
  const { TOOL_SECTIONS } = await import('../js/sidebar.js');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const [section, button] of Object.entries(TOOL_SECTIONS)) {
    assert.ok(SIDEBAR_SECTIONS.includes(section), section);
    assert.match(html, new RegExp(`id="${section}" data-tab="(tools|analyze)"`));
    assert.match(html, new RegExp(`id="${button}"[^>]*aria-pressed=`));
    // Its section starts with an "Enable …" checkbox, as in Mira MX
    const body = html.slice(html.indexOf(`id="${section}"`), html.indexOf('</section>', html.indexOf(`id="${section}"`)));
    assert.match(body, /<h2>[^<]+<\/h2>\s*<label class="check"[^>]*><input type="checkbox" id="\w+"><span>Enable [A-Za-z]\w+[^<]*<\/span>/, `${section} has an Enable checkbox`);
  }
});

test('the toolbar has Expand, Lines, and Continuum toggle buttons and no Mode drop-down; Line measurement has its Enable and region checkboxes', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const group = (label) => html.slice(html.indexOf(`aria-label="${label}">`), html.indexOf('\n    </div>', html.indexOf(`aria-label="${label}">`)));
  const toggles = (label) => [...group(label).matchAll(/<button class="btn toggle" id="(\w+)"[^>]*aria-pressed="\w+"[^>]*>(\w+)</g)].map((m) => [m[1], m[2]]);
  // Expand with the view's buttons; Lines and Continuum lead the tools, in the order of the Tools tab
  assert.deepEqual(toggles('View'), [['expandBtn', 'Expand'], ['cursorBtn', 'Cursor']]);
  assert.deepEqual(toggles('Tools'), [['linesBtn', 'Lines'], ['regionsBtn', 'Continuum'], ['centroidBtn', 'Centroid'], ['smoothBtn', 'Smooth']]);
  assert.deepEqual(toggles('Frames'), [['calBtn', 'Calibrate'], ['extractBtn', 'Extract'], ['inspectBtn', 'Inspect']]);
  assert.match(group('View'), /id="fitMenu"[\s\S]*id="fitYBtn"[\s\S]*id="autoFitY"/);
  assert.ok(!html.includes('modeSelect'));
  const body = html.slice(html.indexOf('id="linePanel"'), html.indexOf('</section>', html.indexOf('id="linePanel"')));
  assert.match(body, /<h2>[^<]+<\/h2>\s*<label class="check"[^>]*><input type="checkbox" id="lineEnable"><span>Enable Line Measurements<\/span>/);
  assert.match(body, /id="lineIgnoreRegions"><span>Ignore continuum regions<\/span>/);
  assert.equal(validateSettings({ lineIgnoreRegions: true }).settings.lineIgnoreRegions, true);
});

test('the Continuum section starts with an Enable continuum regions checkbox and a Procedure fold-out', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const body = html.slice(html.indexOf('id="contPanel"'), html.indexOf('</section>', html.indexOf('id="contPanel"')));
  assert.match(body, /<h2>[^<]+<\/h2>\s*<label class="check"[^>]*><input type="checkbox" id="regionEnable"><span>Enable continuum regions<\/span><\/label>\s*<details class="instructions" id="contInstructions">\s*<summary>Procedure<\/summary>/);
});

test('Display as offers Current only, Overlay, Stacked, and Side by side', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const sel = html.slice(html.indexOf('id="plotLayout"'), html.indexOf('</select>', html.indexOf('id="plotLayout"')));
  assert.deepEqual([...sel.matchAll(/value="(\w+)"/g)].map((m) => m[1]), ['single', 'overlay', 'stacked', 'tiled']);
  assert.equal(validateSettings({ plotLayout: 'single' }).settings.plotLayout, 'single');
  assert.equal(validateSettings({ plotLayout: 'stacked' }).settings.plotLayout, 'stacked');
  assert.equal(validateSettings({ plotLayout: 'mosaic' }).settings.plotLayout, 'overlay');
});

test('printing: dark ink for paper, and the sheet', async () => {
  const { inkColor, sheetHTML } = await import('../js/print.js');
  assert.equal(inkColor('#1a1a1a'), '#1a1a1a'); // dark enough already
  const light = (c) => { const n = parseInt(inkColor(c).slice(1), 16); return (Math.max(n >> 16, (n >> 8) & 255, n & 255) + Math.min(n >> 16, (n >> 8) & 255, n & 255)) / 510; };
  for (const c of ['#ffbe50', '#e6e66a', '#7fb4ff', '#eeeeee']) assert.ok(Math.abs(light(c) - 0.42) < 0.01, c);
  assert.match(inkColor('rgba(255, 190, 80, 0.18)'), /^rgba\(\d+, \d+, \d+, 0\.18\)$/);
  assert.equal(inkColor('hsl(10 50% 50%)'), 'hsl(10 50% 50%)');
  const html = sheetHTML({ title: 'A <b>', sub: 'M82', images: [{ src: 'data:image/png;base64,AA', caption: 'Plot' }], details: [['Points', '10']], table: { title: 'Lines', head: ['#', 'Center'], rows: [['1', '6563']] }, foot: 'Printed' });
  assert.match(html, /<h1>A &lt;b&gt;<\/h1>/);
  assert.match(html, /<img class="print-image" src="data:image\/png;base64,AA"/);
  assert.match(html, /<dt>Points<\/dt><dd>10<\/dd>/);
  assert.match(html, /<td>6563<\/td>/);
  assert.doesNotMatch(sheetHTML({ title: 'x', table: { title: 'Lines', head: ['#'], rows: [] } }), /<table/);
  // A table's rows (the Table window's Print…): no heading, and a long value may wrap
  const rowsHtml = sheetHTML({ title: 'x', table: { title: '', head: ['A'], rows: [['1'], ['12345678901234567890']], className: 'print-rows' } });
  assert.doesNotMatch(rowsHtml, /<h2>/);
  assert.match(rowsHtml, /<table class="print-table print-rows">/);
  assert.match(rowsHtml, /<td>1<\/td>[\s\S]*<td class="long">12345678901234567890<\/td>/);
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  // PRINT AND EXPORT at the bottom of the Data tab; Save (to the same file) heads the Save menu
  assert.match(page, /<section class="panel" id="printPanel" data-tab="data" hidden>\s*<h2>Print and export<\/h2>[\s\S]*?id="printBtn"[\s\S]*?id="savePng"[\s\S]*?id="copyPng"/);
  assert.match(page, /id="savePanel"[^>]*>\s*<button class="drop-item" id="saveSame"[^>]*disabled>Save <kbd>Ctrl S<\/kbd>/);
  assert.doesNotMatch(page.match(/id="savePanel"[\s\S]*?<\/div>/)[0], /savePng|printBtn/);
});

test('OTHER PROGRAMS (SAMP) is a sidebar section on the Data tab, below PRINT AND EXPORT, in place of the window, as in Mira MX', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal(SIDEBAR_SECTIONS[SIDEBAR_SECTIONS.indexOf('printPanel') + 1], 'sampPanel');
  // The next section in the page after PRINT AND EXPORT
  const sections = [...html.matchAll(/<section class="panel" id="(\w+)" data-tab="(\w+)"/g)].map((m) => [m[1], m[2]]);
  const at = sections.findIndex(([id]) => id === 'printPanel');
  assert.deepEqual(sections[at + 1], ['sampPanel', 'data']);
  const body = html.slice(html.indexOf('id="sampPanel"'), html.indexOf('</section>', html.indexOf('id="sampPanel"')));
  assert.match(body, /<h2>Other programs \(SAMP\)<\/h2>/);
  assert.doesNotMatch(body, /\bhidden\b/); // usable with nothing open, to take files from other programs
  // Connect with its state beside it, Send to, the send buttons, and Take from other programs folded
  assert.match(body, /id="spConnect"[^>]*>Connect<\/button>\s*<span class="panel-hint" id="spSub">not connected<\/span>/);
  assert.match(body, /<span>Send to<\/span><select id="spTo">/);
  assert.deepEqual([...body.matchAll(/<button class="btn small" id="(\w+)"[^>]*disabled>([^<]+)</g)].map((m) => [m[1], m[2]]),
    [['spSpectrum', 'The spectrum'], ['spSpecTable', 'The spectrum as a table'], ['spTable', 'The table'], ['spPos', 'The object\'s position']]);
  assert.match(body, /<details class="settings-included samp-take">\s*<summary>Take from other programs<\/summary>[\s\S]*id="spRx" checked/);
  assert.match(body, /id="spStatus" role="status"/);
  // The window and its button are gone
  assert.ok(!html.includes('id="sampDialog"'));
  assert.ok(!html.includes('id="sampOpen"'));
  assert.equal(HELP_TOPICS.sampPanel, 'Sending to other programs (SAMP)');
  assert.ok(!('sampDialog' in HELP_TOPICS));
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  assert.ok(!app.includes('sampDialog') && !app.includes('sampOpen'));
});

test('settings: Spectrum colors, each its own or all black or white', async () => {
  assert.equal(defaultSettings().spectrumColors, 'cycle');
  assert.equal(validateSettings({ spectrumColors: 'mono' }).settings.spectrumColors, 'mono');
  assert.equal(validateSettings({ spectrumColors: 'rainbow' }).settings.spectrumColors, 'cycle');
  // The white of All black or white is black on paper and on the light theme
  const { inkColor } = await import('../js/print.js');
  assert.equal(inkColor('#ffffff'), '#000000');
  assert.equal(inkColor('#fff', 0.45), '#000000');
  assert.equal(inkColor('rgba(255, 255, 255, 0.35)'), 'rgba(0, 0, 0, 0.35)');
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<select id="spectrumColorsSelect"><option value="cycle" selected>Each its own color<\/option><option value="mono">All black or white<\/option><\/select>/);
});
