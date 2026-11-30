#!/usr/bin/env node
/**
 * Build Mira MX Spec as one program per platform (Node.js "single
 * executable applications"): the app's files and its server are built into a
 * copy of the Node.js runtime, so customers need nothing else installed.
 *
 *   node tools/build-executables.mjs            all platforms
 *   node tools/build-executables.mjs win        just Windows (also: mac-arm64, mac-x64, linux)
 *   (On Windows, the Windows program gets Mira's icon and version details;
 *   for the installer customers download, see tools/build-installer.mjs.)
 *   node tools/build-executables.mjs win --console
 *                                               Windows, keeping the console window (for debugging)
 *   node tools/build-executables.mjs win --readable
 *                                               without the release protection (below), so
 *                                               the browser's developer tools show the
 *                                               readable code (for tracking down a problem)
 *   node tools/build-executables.mjs win --demo
 *                                               a demo build that needs no license and
 *                                               stops 7 days from today (--demo-days=N or
 *                                               --demo-expires=YYYY-MM-DD to change the date).
 *                                               Its programs are named "… Demo".
 *
 * Run it in the Mira MX Spec folder, on a computer with internet access
 * (it downloads the Node.js runtimes from nodejs.org, checked against their
 * published SHA-256 sums, and the postject tool from npm). It writes:
 *
 *   dist/Mira MX Spec.exe                                     Windows (x64)
 *   dist/samples/                                                 the sample files, next to it
 *   dist/Mira MX Spec (macOS Apple silicon)/Mira MX Spec.app   macOS (arm64), samples inside
 *   dist/Mira MX Spec (macOS Apple silicon).zip               that app, zipped for the Mac
 *   dist/Mira MX Spec (macOS Intel)/Mira MX Spec.app      macOS (x64), and its .zip
 *   dist/mira-mx-spec-linux-x64                               Linux (x64)
 *   dist/mira-mx-spec-linux-x64.tar.gz                        it in a "Mira MX Spec" folder with
 *                                                                 the samples and a READ ME
 *
 * Release protection: unless --readable is given, the app's scripts are
 * minified and obfuscated (tools/protect.mjs: the interface strongly, the
 * number crunching lightly so it keeps its speed), and so is the program's
 * own script, the server and its license check, most strongly. No source maps
 * are made. The protected scripts are then checked (tools/protect-check.mjs):
 * the unit tests are run on them, and the number crunching is timed against
 * the readable code. A failed test, or a different answer, stops the build; a
 * job more than 5% slower is reported as a warning at the end. The readable
 * source is not changed. NOTICES.txt goes next to the programs, with the
 * license of the Node.js runtime (from its download) added at the end.
 *
 * None of the programs opens a window of its own: each opens Mira in the
 * browser, shows any problem in a message box, and writes what it would print
 * to mira.log in its settings folder (where its license is).
 *   Windows  built as a Windows GUI program (with --console it keeps the console window)
 *   macOS    an app (Info.plist, Mira's icon) that macOS opens with no Terminal window and
 *            no Dock icon (LSUIElement)
 *   Linux    the program adds Mira to the applications menu (a .desktop file with
 *            Terminal=false) the first time it runs, so it starts from there with no terminal
 * The .zip and .tar.gz keep the programs' "executable" permission, which
 * copying them from Windows would lose.
 *
 * The macOS apps must be signed before Macs will open them: on a Mac, unzip and run
 *   codesign --force --sign - "Mira MX Spec.app"
 * (or sign with your Apple Developer ID and notarize, so they open without warnings).
 * Built on a Mac, this script signs them itself (ad hoc) before zipping them.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadProtectTools, protectApp, protectCode } from './protect.mjs';
import { checkProtected } from './protect-check.mjs';

const NODE_VERSION = '22.22.0';
const POSTJECT = 'postject@1.0.0-alpha.6';
const RCEDIT = 'rcedit@4.0.1';
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, 'build');
const CACHE = path.join(BUILD, 'node-downloads');
const DIST = path.join(ROOT, 'dist');

const TARGETS = {
  win: { archive: `node-v${NODE_VERSION}-win-x64.zip`, binary: 'node.exe', out: 'Mira MX Spec.exe' },
  'mac-arm64': { archive: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`, binary: 'bin/node', out: 'Mira MX Spec (macOS Apple silicon)', mac: true, arch: 'arm64' },
  'mac-x64': { archive: `node-v${NODE_VERSION}-darwin-x64.tar.gz`, binary: 'bin/node', out: 'Mira MX Spec (macOS Intel)', mac: true, arch: 'x86_64' },
  linux: { archive: `node-v${NODE_VERSION}-linux-x64.tar.gz`, binary: 'bin/node', out: 'mira-mx-spec-linux-x64' },
};
/** The target matching the computer running this script (its runtime makes the program blob). */
const HOST = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64') : 'linux';

/** The app files built into the program (served by the packaged server), the User's Guide (guide/) included. */
function appFiles() {
  const files = ['index.html', 'license.html', 'LICENSE.txt', 'NOTICES.txt'];
  for (const dir of ['css', 'js', 'img', 'guide', 'guide/img', 'guide/fonts']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) if (fs.statSync(path.join(ROOT, dir, f)).isFile()) files.push(`${dir}/${f}`);
  }
  return files.filter((f) => fs.existsSync(path.join(ROOT, f)));
}
/** Files built into the program that the app doesn't serve: Mira's icon, which the Linux program puts in the applications menu. */
const PROGRAM_FILES = { 'program/mira.png': 'tools/installer/mira.png' };

// ------------------------------------------------------------ the server, as one CommonJS script

/**
 * The packaged program runs one CommonJS script, so server.js and
 * license.mjs (ES modules that import only Node's own modules and each
 * other) are joined into one: each module becomes a function returning its
 * exports, its imports become require() calls or references to the other
 * modules' exports.
 */
export function bundleServer(read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), demo = null) {
  const modules = ['license.mjs', 'server.js'];
  let out = "'use strict';\n// Mira MX Spec: the server and its license check, joined into one script for the packaged program\nconst __modules = {};\nglobalThis.MIRA_PROGRAM = true; // the program starts itself (runProgram), not as server.js run directly\n";
  // A demo build carries its end date instead of needing a license
  if (demo) out += `globalThis.MIRA_DEMO = ${JSON.stringify({ expires: demo.expires })};\n`;
  for (const file of modules) {
    let code = read(file);
    code = code.replace(/^#!.*\n/, '');
    code = code.replace(/^import\s+([\s\S]+?)\s+from\s+'([^']+)';[ \t]*$/gm, (m, what, from) => {
      const target = from.startsWith('node:') ? `require('${from}')` : `__modules['${from.replace(/^\.\//, '')}']`;
      if (from.startsWith('./') && !modules.includes(from.slice(2))) throw new Error(`${file} imports ${from}, which isn't bundled`);
      return what.trim().startsWith('{') ? `const ${what.replace(/\s+as\s+/g, ': ')} = ${target};` : `const ${what} = ${target};`;
    });
    if (/^\s*import\s/m.test(code)) throw new Error(`${file} has an import this bundler doesn't handle`);
    const names = [];
    code = code.replace(/^export\s+(async\s+function|function|const|let|class)\s+(\w+)/gm, (m, kind, name) => { names.push(name); return `${kind} ${name}`; });
    if (/^export\s/m.test(code)) throw new Error(`${file} has an export this bundler doesn't handle`);
    code = code.replace(/import\.meta\.url/g, "require('node:url').pathToFileURL(__filename).href");
    out += `\n// ---- ${file}\n__modules['${file}'] = (() => {\n${code}\nreturn { ${names.join(', ')} };\n})();\n`;
  }
  out += "\n__modules['server.js'].runProgram();\n";
  return out;
}

// ------------------------------------------------------------ the Windows program without a console window

/**
 * Mark a Windows program (a PE file) as a GUI program rather than a console
 * program, so Windows opens no console window for it. Changes the Subsystem
 * field of the PE optional header from 3 (console) to 2 (GUI) in place.
 * @param {Buffer} exe  the program's bytes
 * @returns {number} the subsystem it had
 */
export function setWindowsGui(exe) {
  if (exe.length < 0x40 || exe.toString('latin1', 0, 2) !== 'MZ') throw new Error('Not a Windows program (no MZ header)');
  const pe = exe.readUInt32LE(0x3c);
  if (pe + 24 + 70 > exe.length || exe.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('Not a Windows program (no PE header)');
  const opt = pe + 24;
  const magic = exe.readUInt16LE(opt);
  if (magic !== 0x10b && magic !== 0x20b) throw new Error('Unknown PE optional header');
  const was = exe.readUInt16LE(opt + 68); // Subsystem: the same offset in PE32 and PE32+
  if (was !== 2 && was !== 3) throw new Error(`Unexpected PE subsystem ${was}`);
  exe.writeUInt16LE(2, opt + 68);
  return was;
}

/**
 * Remove the Authenticode signature from a Windows program (a PE file): the
 * certificate table at the end of the file and the Certificate Table entry
 * of the optional header that points at it. Node.js's node.exe comes signed
 * by the Node.js project; once Mira is injected that signature is wrong, and
 * SignTool then refuses to sign the program (error 0x800700C1, "bad exe
 * format"). So the signature is removed before Mira's icon and app go in,
 * as Node's single-executable instructions advise.
 * @param {Buffer} exe  the program's bytes
 * @returns {Buffer} the bytes without the signature (the same Buffer if it had none)
 */
export function removeWindowsSignature(exe) {
  if (exe.length < 0x40 || exe.toString('latin1', 0, 2) !== 'MZ') throw new Error('Not a Windows program (no MZ header)');
  const pe = exe.readUInt32LE(0x3c);
  if (pe + 24 > exe.length || exe.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('Not a Windows program (no PE header)');
  const opt = pe + 24;
  const magic = exe.readUInt16LE(opt);
  if (magic !== 0x10b && magic !== 0x20b) throw new Error('Unknown PE optional header');
  // Data directory 4 (Certificate Table): its first field is a file offset, not an address
  const dirs = opt + (magic === 0x20b ? 112 : 96);
  if (exe.readUInt32LE(opt + (magic === 0x20b ? 108 : 92)) <= 4) return exe; // fewer than 5 data directories
  const entry = dirs + 4 * 8;
  const offset = exe.readUInt32LE(entry), size = exe.readUInt32LE(entry + 4);
  if (!offset || !size) return exe;
  if (offset + size > exe.length) throw new Error('The program\'s signature runs past its end');
  exe.writeUInt32LE(0, entry);
  exe.writeUInt32LE(0, entry + 4);
  exe.writeUInt32LE(0, opt + 64); // CheckSum: no longer right; signing sets it again
  // The certificate table is the last thing in a signed file: cut it off
  return offset + size >= exe.length - 8 ? exe.subarray(0, offset) : exe;
}

// ------------------------------------------------------------ the macOS app

const xml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The Info.plist of Mira's macOS app. LSUIElement makes it an app with no
 * Dock icon or menu bar: the program has no window (Mira is in the browser),
 * and an ordinary app that shows no window would sit in the Dock as "not
 * responding".
 */
export function macInfoPlist({ name, version, demo = false, minimumSystem = '11.0' }) {
  const keys = {
    CFBundleDevelopmentRegion: 'en',
    CFBundleDisplayName: name,
    CFBundleExecutable: name,
    CFBundleIconFile: 'mira.icns',
    CFBundleIdentifier: demo ? 'com.mirametrics.mira-mx-spec.demo' : 'com.mirametrics.mira-mx-spec',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: name,
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSApplicationCategoryType: 'public.app-category.education',
    LSMinimumSystemVersion: minimumSystem,
    LSUIElement: true,
    NSHumanReadableCopyright: 'Copyright © 2026 Mirametrics, Inc.',
  };
  const lines = Object.entries(keys).map(([k, v]) => `\t<key>${k}</key>\n\t${v === true ? '<true/>' : `<string>${xml(v)}</string>`}`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${lines.join('\n')}\n</dict>\n</plist>\n`;
}

/**
 * Lay out a macOS app: Contents/Info.plist and PkgInfo, the program in
 * Contents/MacOS, and Mira's icon, the samples and the license text in
 * Contents/Resources (where the program looks for the samples). Returns the
 * program's path inside the app.
 */
function makeMacApp(app, { name, version, demo }) {
  fs.rmSync(app, { recursive: true, force: true });
  const contents = path.join(app, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  fs.writeFileSync(path.join(contents, 'Info.plist'), macInfoPlist({ name, version, demo }));
  fs.writeFileSync(path.join(contents, 'PkgInfo'), 'APPL????');
  fs.copyFileSync(path.join(ROOT, 'tools', 'installer', 'mira.icns'), path.join(contents, 'Resources', 'mira.icns'));
  fs.cpSync(path.join(ROOT, 'samples'), path.join(contents, 'Resources', 'samples'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'LICENSE.txt'), path.join(contents, 'Resources', 'LICENSE.txt'));
  return path.join(contents, 'MacOS', name);
}

// ------------------------------------------------------------ archives that keep Unix permissions

/** The files under a folder as archive entries named `${prefix}/…` (folders first, sorted). */
export function folderEntries(dir, prefix, exec = () => false) {
  const out = [{ name: `${prefix}/`, dir: true }];
  for (const f of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, f), name = `${prefix}/${f}`;
    if (fs.statSync(full).isDirectory()) out.push(...folderEntries(full, name, exec));
    else out.push({ name, data: fs.readFileSync(full), mode: exec(name) ? 0o755 : 0o644 });
  }
  return out;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
/** CRC-32 (the one ZIP uses). */
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * A ZIP archive (APPNOTE 6.3, no ZIP64: under 4 GB) whose entries carry Unix
 * permissions (made by "UNIX", the mode in the high half of the external
 * attributes), so the Mac's Archive Utility unpacks the app's program as
 * executable. Entries: { name, data, mode } or { name: 'folder/', dir: true }.
 */
export function zipArchive(entries, date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const locals = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = e.dir ? Buffer.alloc(0) : e.data;
    const packed = e.dir ? data : zlib.deflateRawSync(data, { level: 9 });
    const method = e.dir || packed.length >= data.length ? 0 : 8;
    const body = method ? packed : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(day, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE((3 << 8) | 20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(method, 10); cen.writeUInt16LE(time, 12); cen.writeUInt16LE(day, 14); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28);
    const mode = e.dir ? 0o40755 : 0o100000 | (e.mode ?? 0o644);
    cen.writeUInt32LE(((mode << 16) | (e.dir ? 0x10 : 0)) >>> 0, 38); cen.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    central.push(cen, name);
    offset += 30 + name.length + body.length;
    if (offset > 0xffffffff) throw new Error('The archive would be over 4 GB');
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** A tar archive (POSIX ustar) of the same entries, with their permissions. */
export function tarArchive(entries, date = new Date()) {
  const blocks = [];
  const octal = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  for (const e of entries) {
    const h = Buffer.alloc(512);
    let name = e.name, prefix = '';
    if (Buffer.byteLength(name) > 100) {
      // Split at a slash: up to 155 bytes of folders in the prefix field, the rest (up to 100) in the name field
      let i = name.indexOf('/');
      while (i >= 0 && Buffer.byteLength(name.slice(i + 1)) > 100) i = name.indexOf('/', i + 1);
      if (i <= 0 || Buffer.byteLength(name.slice(0, i)) > 155 || i === name.length - 1) throw new Error(`The name is too long for a tar archive: ${name}`);
      prefix = name.slice(0, i); name = name.slice(i + 1);
    }
    const data = e.dir ? Buffer.alloc(0) : e.data;
    h.write(name, 0, 100, 'utf8');
    h.write(octal(e.dir ? 0o755 : (e.mode ?? 0o644), 8), 100, 'latin1');
    h.write(octal(0, 8), 108, 'latin1'); h.write(octal(0, 8), 116, 'latin1');
    h.write(octal(data.length, 12), 124, 'latin1');
    h.write(octal(Math.floor(date.getTime() / 1000), 12), 136, 'latin1');
    h.write('        ', 148, 'latin1');
    h.write(e.dir ? '5' : '0', 156, 'latin1');
    h.write('ustar\0', 257, 'latin1'); h.write('00', 263, 'latin1');
    h.write(prefix, 345, 155, 'utf8');
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
    blocks.push(h, data);
    if (data.length % 512) blocks.push(Buffer.alloc(512 - (data.length % 512)));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

/** The READ ME that goes with the Linux program. */
function linuxReadMe(name, exe) {
  return [`${name} for Linux (x64)`, '',
    `Keep this folder together (the program looks for the samples next to it) and put it where you keep programs, for example in your home folder. Then run the program once, from a terminal in this folder:`, '',
    `    ./${exe}`, '',
    'or by double-clicking it, if your file manager runs programs. Mira MX Spec opens in your web browser, and the program adds',
    `${name} to your applications menu, so from then on you can start it from there, with no terminal.`,
    'If you move this folder, run the program from its new place once, and the menu entry follows it.', '',
    `To take ${name} out of the applications menu:  ./${exe} --remove-launcher`, '',
    'Mira MX Spec stops by itself about 15 seconds after its last browser page is closed. On Linux, its file dialog uses zenity or kdialog.',
    'See the User\'s Guide (Help in Mira MX Spec) for more.', ''].join('\n');
}

// ------------------------------------------------------------ helpers

const log = (s) => console.log(s);
function run(cmd, args, opts = {}) {
  // On Windows, npx and tar are found through the shell, which needs paths with spaces quoted
  const shell = process.platform === 'win32' && !path.isAbsolute(cmd);
  const r = spawnSync(cmd, shell ? args.map((a) => (/[\s&()]/.test(a) ? `"${a}"` : a)) : args, { stdio: 'inherit', shell, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed${r.error ? `: ${r.error.message}` : ''}`);
}
async function download(url, file) {
  if (fs.existsSync(file)) return;
  log(`  downloading ${url}`);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Download failed (${r.status}): ${url}`);
  fs.writeFileSync(`${file}.part`, Buffer.from(await r.arrayBuffer()));
  fs.renameSync(`${file}.part`, file);
}
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The Node.js runtime for a target, downloaded and checked: the path to its node binary. */
async function runtime(key, sums) {
  const t = TARGETS[key];
  const archive = path.join(CACHE, t.archive);
  await download(`https://nodejs.org/dist/v${NODE_VERSION}/${t.archive}`, archive);
  const want = sums.get(t.archive);
  if (!want || sha256(archive) !== want) { fs.rmSync(archive, { force: true }); throw new Error(`${t.archive} doesn't match its published SHA-256 sum; it was deleted. Run the script again.`); }
  const dir = path.join(CACHE, t.archive.replace(/\.(zip|tar\.gz)$/, ''));
  if (!fs.existsSync(dir)) run('tar', ['-xf', archive, '-C', CACHE]);
  const bin = path.join(dir, t.binary);
  if (!fs.existsSync(bin)) throw new Error(`No ${t.binary} in ${t.archive}`);
  return bin;
}

/** NOTICES.txt as shipped: Mira's notices, then the license of the Node.js runtime built into the program. */
export function buildNotices(miraNotices, nodeLicense) {
  return `${miraNotices.trimEnd()}\n\n\nNode.js\n\nThe program is built on the Node.js runtime, ${NODE_VERSION}. Its license, with those of\nthe libraries built into it, follows as Node.js publishes it.\n\n${nodeLicense.trimEnd()}\n`;
}

// ------------------------------------------------------------ demo builds

/** YYYY-MM-DD, `days` from today (local time). */
function dateInDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Demo settings from the command line, or null for a normal build.
 *   --demo                  a demo that stops 7 days from today
 *   --demo-days=14          a demo that stops N days from today
 *   --demo-expires=2026-12-01   a demo that stops on an exact date
 */
function demoFromArgs(argv = process.argv.slice(2)) {
  if (!argv.some((a) => a === '--demo' || a.startsWith('--demo-'))) return null;
  const exp = argv.find((a) => a.startsWith('--demo-expires='))?.split('=')[1];
  if (exp !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) throw new Error(`--demo-expires needs a date like 2026-12-01, not "${exp}"`);
    return { expires: exp };
  }
  const daysArg = argv.find((a) => a.startsWith('--demo-days='))?.split('=')[1];
  const days = daysArg === undefined ? 7 : Number(daysArg);
  if (!Number.isInteger(days) || days <= 0) throw new Error(`--demo-days needs a whole number of days, not "${daysArg}"`);
  return { expires: dateInDays(days) };
}

/** A demo build's output file name: "Mira MX Spec.exe" → "Mira MX Spec Demo.exe". */
function demoName(name) {
  return name.startsWith('Mira MX Spec') ? name.replace('Mira MX Spec', 'Mira MX Spec Demo') : name.replace('mira-mx-spec', 'mira-mx-spec-demo');
}

// ------------------------------------------------------------ build

/** The version in package.json, given to the Windows program's version details. */
function appVersion() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
}

/**
 * Give the Windows program Mira's icon and version details (name, version,
 * Mirametrics, copyright) in place of Node.js's, so File Explorer, Task
 * Manager and the file's Properties show Mira. Uses rcedit from npm, a
 * Windows program, so it runs only when building on Windows.
 */
function brandWindowsProgram(exe, { demo }) {
  if (process.platform !== 'win32') { log('  (the icon and version details are set only when building on Windows)'); return; }
  const dir = path.join(BUILD, 'tools');
  const tool = path.join(dir, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');
  if (!fs.existsSync(tool)) run('npm', ['install', '--no-save', '--no-audit', '--no-fund', '--prefix', dir, RCEDIT]);
  const v = appVersion();
  const name = demo ? 'Mira MX Spec Demo' : 'Mira MX Spec';
  run(tool, [exe,
    '--set-icon', path.join(ROOT, 'tools', 'installer', 'mira.ico'),
    '--set-file-version', v, '--set-product-version', v,
    '--set-version-string', 'ProductName', name,
    '--set-version-string', 'FileDescription', name,
    '--set-version-string', 'CompanyName', 'Mirametrics, Inc.',
    '--set-version-string', 'LegalCopyright', 'Copyright © 2026 Mirametrics, Inc.',
    '--set-version-string', 'OriginalFilename', path.basename(exe),
    '--set-version-string', 'InternalName', name]);
  log(`  icon and version details set (${name} ${v})`);
}

async function main() {
  const asked = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const keepConsole = process.argv.includes('--console');
  const readable = process.argv.includes('--readable');
  const demo = demoFromArgs();
  const keys = asked.length ? asked : Object.keys(TARGETS);
  for (const k of keys) if (!TARGETS[k]) throw new Error(`Unknown platform "${k}": use ${Object.keys(TARGETS).join(', ')}`);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.mkdirSync(DIST, { recursive: true });

  log(`Node.js ${NODE_VERSION} runtimes`);
  const sumsFile = path.join(CACHE, `SHASUMS256-${NODE_VERSION}.txt`);
  await download(`https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`, sumsFile);
  const sums = new Map(fs.readFileSync(sumsFile, 'utf8').trim().split('\n').map((l) => { const [h, f] = l.trim().split(/\s+/); return [f, h]; }));

  // The blob must be made by the same Node.js version the programs run on
  const hostNode = await runtime(HOST, sums);
  // The notices: NOTICES.txt and Node.js's own license (with those of the libraries built into it), which each program carries
  const notices = path.join(BUILD, 'NOTICES.txt');
  fs.writeFileSync(notices, buildNotices(fs.readFileSync(path.join(ROOT, 'NOTICES.txt'), 'utf8'), fs.readFileSync(path.join(CACHE, TARGETS[HOST].archive.replace(/\.(zip|tar\.gz)$/, ''), 'LICENSE'), 'utf8')));

  log(demo ? `The program blob (demo build: no license, runs until ${demo.expires})` : 'The program blob (server and app files)');
  let program = bundleServer(undefined, demo);
  let appPaths = Object.fromEntries(appFiles().map((f) => [f, path.join(ROOT, f)]));
  let slower = [];
  if (readable) {
    log('  readable build (--readable): the scripts are not protected');
  } else {
    log('  protecting the scripts (tools/protect.mjs)');
    const tools = loadProtectTools();
    const out = path.join(BUILD, 'protected');
    appPaths = await protectApp(appFiles(), out, tools, { log });
    program = await protectCode(program, 'strongest', tools, { module: false });
    log('  the server and its license check: protected most strongly');
    const check = await checkProtected(out, { log });
    if (!check.ok) throw new Error('the protected scripts failed their check (see above), so no programs were built. Fix the problem, or build with --readable to compare.');
    slower = check.slower;
  }
  fs.writeFileSync(path.join(BUILD, 'mira-program.cjs'), program);
  appPaths['NOTICES.txt'] = notices;
  const assets = Object.fromEntries([...Object.entries(appPaths), ...Object.entries(PROGRAM_FILES).map(([k, f]) => [k, path.join(ROOT, f)])]);
  const config = { main: path.join(BUILD, 'mira-program.cjs'), output: path.join(BUILD, 'mira-program.blob'), disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, assets };
  fs.writeFileSync(path.join(BUILD, 'sea-config.json'), JSON.stringify(config, null, 2));
  run(hostNode, ['--experimental-sea-config', path.join(BUILD, 'sea-config.json')]);
  log(`  ${Object.keys(assets).length} app files built in`);

  const productName = demo ? 'Mira MX Spec Demo' : 'Mira MX Spec';
  for (const key of keys) {
    const t = TARGETS[key];
    const outName = demo ? demoName(t.out) : t.out;
    log(`${outName}`);
    const bin = await runtime(key, sums);
    // A Mac program goes inside its app (dist/<name>/Mira MX Spec.app/Contents/MacOS/Mira MX Spec)
    const app = t.mac ? path.join(DIST, outName, `${productName}.app`) : null;
    const out = t.mac ? makeMacApp(app, { name: productName, version: appVersion(), demo: !!demo }) : path.join(DIST, outName);
    fs.copyFileSync(bin, out);
    if (key === 'win') {
      // Node.js's signature comes off (it would be wrong, and blocks signing),
      // then the icon and version details go in, before the app is injected
      fs.writeFileSync(out, removeWindowsSignature(fs.readFileSync(out)));
      brandWindowsProgram(out, { demo });
    }
    if (t.mac && process.platform === 'darwin') run('codesign', ['--remove-signature', out]);
    run('npx', ['--yes', POSTJECT, out, 'NODE_SEA_BLOB', path.join(BUILD, 'mira-program.blob'), '--sentinel-fuse', FUSE, ...(t.mac ? ['--macho-segment-name', 'NODE_SEA'] : [])]);
    if (key === 'win' && !keepConsole) {
      const exe = fs.readFileSync(out);
      setWindowsGui(exe);
      fs.writeFileSync(out, exe);
      log('  built as a Windows GUI program (no console window; messages in mira-spec.log and message boxes)');
    }
    if (process.platform !== 'win32') fs.chmodSync(out, 0o755);
    if (t.mac) {
      // Signed as an app (its program, resources and Info.plist together), then zipped with the program's permission
      if (process.platform === 'darwin') run('codesign', ['--force', '--sign', '-', app]);
      const zip = path.join(DIST, `${outName}.zip`);
      const exe = `${productName}.app/Contents/MacOS/${productName}`;
      fs.writeFileSync(zip, zipArchive(folderEntries(app, `${productName}.app`, (n) => n === exe)));
      log(`  done: dist/${outName}/${productName}.app and dist/${outName}.zip (${(fs.statSync(zip).size / 1e6).toFixed(0)} MB)`);
    } else if (key === 'linux') {
      // The program in a folder with the samples, the license text and a READ ME, in a .tar.gz that keeps its permission
      const exe = demo ? 'mira-mx-spec-demo' : 'mira-mx-spec';
      const top = productName;
      const entries = [{ name: `${top}/`, dir: true }, { name: `${top}/${exe}`, data: fs.readFileSync(out), mode: 0o755 },
        { name: `${top}/LICENSE.txt`, data: fs.readFileSync(path.join(ROOT, 'LICENSE.txt')) },
        { name: `${top}/NOTICES.txt`, data: fs.readFileSync(notices) },
        { name: `${top}/READ ME.txt`, data: Buffer.from(linuxReadMe(productName, exe)) },
        ...folderEntries(path.join(ROOT, 'samples'), `${top}/samples`)];
      const tgz = path.join(DIST, `${outName}.tar.gz`);
      fs.writeFileSync(tgz, zlib.gzipSync(tarArchive(entries), { level: 9 }));
      log(`  done: dist/${outName} and dist/${outName}.tar.gz (${(fs.statSync(tgz).size / 1e6).toFixed(0)} MB)`);
    } else {
      log(`  done: dist/${outName} (${(fs.statSync(out).size / 1e6).toFixed(0)} MB)`);
    }
  }

  // The samples go next to the Windows and Linux programs (Mira serves them from its own folder; the Mac apps have their own)
  fs.cpSync(path.join(ROOT, 'samples'), path.join(DIST, 'samples'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'LICENSE.txt'), path.join(DIST, 'LICENSE.txt'));
  fs.copyFileSync(notices, path.join(DIST, 'NOTICES.txt'));
  log(`\nBuilt. To test on this computer, run the program in dist (on Windows, double-click "${demo ? demoName('Mira MX Spec.exe') : 'Mira MX Spec.exe'}").`);
  if (demo) log(`This is a DEMO build: it needs no license and stops on ${demo.expires}.`);
  log(readable ? 'The scripts are READABLE in this build (--readable): do not release it.' : 'The scripts are protected (minified and obfuscated).');
  if (slower.length) log(`WARNING: protected, ${slower.join(', ')} ran more than 5% slower than the readable code (see the timing table above). Check before releasing.`);
  if (keys.some((k) => TARGETS[k].mac) && process.platform !== 'darwin') {
    log(`The macOS apps still need signing on a Mac before they will open: unzip, then  codesign --force --sign - "${demo ? 'Mira MX Spec Demo' : 'Mira MX Spec'}.app"`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`\nThe build stopped: ${err.message}`); process.exit(1); });
}
