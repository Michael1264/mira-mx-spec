#!/usr/bin/env node
/**
 * Protects the app's JavaScript for a release build: every file is minified
 * (Terser: comments, whitespace and readable names removed), then obfuscated
 * (javascript-obfuscator). How strongly depends on what the file does:
 *
 *   light      the number crunching (stacking, alignment, plate solving,
 *              photometry, deconvolution, filters, the moving-object finder,
 *              FITS reading, the display): names are scrambled and text moved
 *              into a shuffled table (except in the parsers, PLAIN_TEXT_MODULES),
 *              but the code keeps its order, so its loops run as fast as before
 *   strong     the interface (app.js, the panels, settings, help, menus and
 *              windows): also its order rearranged (control-flow flattening),
 *              misleading code added, and its text encoded
 *   strongest  the server and its license check (the program's own script):
 *              the same, more of it, with the text encrypted
 *
 * No source maps are written. The readable source in the repository is not
 * changed: the protected copies go to a folder of their own (build/protected).
 *
 *   node tools/protect.mjs [out-folder]    protect the app into out-folder (build/protected),
 *                                          then run tools/protect-check.mjs on it
 *
 * The tools come from npm, at the versions below, into build/protect-tools
 * (installed the first time). Both are BSD-2-Clause licensed; they are used
 * to build Mira, not built into it, apart from the few lines of string-table
 * code javascript-obfuscator writes into its output (see NOTICES.txt).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PROTECT_TOOLS = { terser: '5.51.2', 'javascript-obfuscator': '5.10.1' };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The interface modules, protected strongly: they spend their time waiting
 * for the user, so rearranged code costs nothing noticeable. Every *-panel.js
 * is one too. All other modules get the light protection.
 */
export const STRONG_MODULES = new Set([
  'app.js', 'sidebar.js', 'settings.js', 'help.js', 'header-window.js', 'labels.js', 'list-maker.js',
  'local-files.js', 'file-places.js', 'unsaved.js', 'io.js', 'print.js', 'remote.js', 'aavso.js',
  'cursor.js', 'cmap-editor.js', 'colorbar.js', 'keyword-check.js', 'header-tools.js', 'header-history.js',
  'display-keywords.js', 'readout.js', 'slider-ticks.js', 'filelist.js', 'lc-reports.js', 'cosmic-files.js',
  'reduction-files.js', 'keyword-plot.js', 'isophote-plot.js', 'solve-residuals.js',
  // Mira MX Spec's own interface modules
  'online.js', 'recent-files.js', 'net-test.js', 'export.js', 'samp-spec.js', 'solar-pane.js', 'dialog-move.js',
]);

/**
 * Light modules whose text stays in place: the parsers, which compare
 * keywords and other text inside their loops. Moving that text into the
 * string table would put a function call into every comparison, which made
 * reading FITS files about 15% slower in the timing check.
 */
export const PLAIN_TEXT_MODULES = new Set(['fits-parser.js', 'fits-compressed.js', 'fits-table.js', 'fits-writer.js', 'inflate.js', 'table-expr.js', 'votable.js']);

/** 'light' | 'light-plain' | 'strong' for an app module (js/name.js). */
export function profileFor(name) {
  const base = path.basename(name);
  if (STRONG_MODULES.has(base) || base.endsWith('-panel.js')) return 'strong';
  return PLAIN_TEXT_MODULES.has(base) ? 'light-plain' : 'light';
}

const COMMON = {
  compact: true,
  sourceMap: false,
  debugProtection: false,
  selfDefending: false,
  disableConsoleOutput: false,
  renameGlobals: false, // a module's exports keep their names: other modules import them by name
  identifierNamesGenerator: 'hexadecimal',
  simplify: true,
  splitStrings: false,
  unicodeEscapeSequence: false,
  numbersToExpressions: false,
  stringArray: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayIndexShift: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersType: 'variable',
  // The same source gives the same protected code, so a build can be repeated and compared
  seed: 'mira-mx-spec',
};

/** javascript-obfuscator's options for each profile. */
export const OBFUSCATOR_OPTIONS = {
  light: { ...COMMON, target: 'browser', controlFlowFlattening: false, deadCodeInjection: false, transformObjectKeys: false, stringArrayThreshold: 0.5, stringArrayEncoding: [] },
  'light-plain': { ...COMMON, target: 'browser', controlFlowFlattening: false, deadCodeInjection: false, transformObjectKeys: false, stringArray: false },
  strong: { ...COMMON, target: 'browser', controlFlowFlattening: true, controlFlowFlatteningThreshold: 0.4, deadCodeInjection: true, deadCodeInjectionThreshold: 0.15, transformObjectKeys: true, stringArrayThreshold: 0.75, stringArrayEncoding: ['base64'] },
  strongest: { ...COMMON, target: 'node', controlFlowFlattening: true, controlFlowFlatteningThreshold: 0.75, deadCodeInjection: true, deadCodeInjectionThreshold: 0.3, transformObjectKeys: true, stringArrayThreshold: 1, stringArrayEncoding: ['rc4'], stringArrayWrappersCount: 2 },
};

/**
 * Terser and javascript-obfuscator, installed from npm into `dir` the first time.
 * @returns {{minify: Function, obfuscate: Function}}
 */
export function loadProtectTools(dir = path.join(ROOT, 'build', 'protect-tools')) {
  const have = (name) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', name, 'package.json'), 'utf8')).version === PROTECT_TOOLS[name]; } catch { return false; }
  };
  if (!Object.keys(PROTECT_TOOLS).every(have)) {
    fs.mkdirSync(dir, { recursive: true });
    const specs = Object.entries(PROTECT_TOOLS).map(([n, v]) => `${n}@${v}`);
    console.log(`  installing ${specs.join(' and ')} from npm`);
    execFileSync('npm', ['install', '--no-save', '--no-audit', '--no-fund', '--prefix', dir, ...specs], { stdio: 'inherit', shell: process.platform === 'win32' });
  }
  const req = createRequire(path.join(dir, 'node_modules', 'protect.js'));
  const { minify } = req('terser');
  const JavaScriptObfuscator = req('javascript-obfuscator');
  return { minify, obfuscate: (code, options) => JavaScriptObfuscator.obfuscate(code, options).getObfuscatedCode() };
}

/**
 * One file's code, protected.
 * @param {string} code
 * @param {'light'|'strong'|'strongest'} profile
 * @param {{module?: boolean}} [o]  module: an ES module (the app's files); otherwise one script (the server)
 */
export async function protectCode(code, profile, tools, { module = true } = {}) {
  const min = await tools.minify(code, {
    module,
    toplevel: !module, // the server script's own top-level names can go; a module's exports stay
    compress: { passes: 2 },
    mangle: true,
    format: { comments: false },
    sourceMap: false,
  });
  if (!min.code) throw new Error('Terser returned no code');
  return tools.obfuscate(min.code, OBFUSCATOR_OPTIONS[profile]);
}

/**
 * Copies the app's files into `out`, with every js/*.js protected.
 * @param {string[]} files  the app's files, relative to the Mira folder (as the build serves them)
 * @returns {Promise<{[file: string]: string}>}  each file's path, protected or not
 */
export async function protectApp(files, out, tools, { log = console.log, root = ROOT } = {}) {
  fs.rmSync(out, { recursive: true, force: true });
  const paths = {};
  const counts = { light: 0, 'light-plain': 0, strong: 0 };
  let before = 0, after = 0;
  for (const f of files) {
    const src = path.join(root, f), dst = path.join(out, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (/^js\/[^/]+\.js$/.test(f)) {
      const code = fs.readFileSync(src, 'utf8');
      const profile = profileFor(f);
      let done;
      try { done = await protectCode(code, profile, tools); } catch (err) { throw new Error(`${f}: ${err.message}`); }
      fs.writeFileSync(dst, done);
      counts[profile]++;
      before += code.length;
      after += done.length;
    } else {
      fs.copyFileSync(src, dst);
    }
    paths[f] = dst;
  }
  log(`  ${counts.light + counts['light-plain'] + counts.strong} scripts protected (${counts.light + counts['light-plain']} light, ${counts['light-plain']} of them with their text left in place; ${counts.strong} strong): ${(before / 1e6).toFixed(1)} MB of source became ${(after / 1e6).toFixed(1)} MB`);
  return paths;
}

// Run directly: protect the whole app (everything in js/) and check it
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] ?? path.join(ROOT, 'build', 'protected'));
  const files = fs.readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`);
  const tools = loadProtectTools();
  await protectApp(files, out, tools);
  const { checkProtected } = await import('./protect-check.mjs');
  const { ok } = await checkProtected(out);
  process.exit(ok ? 0 : 1);
}
