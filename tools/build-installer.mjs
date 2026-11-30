#!/usr/bin/env node
/**
 * Build the Windows installer for customers: "Mira MX Spec Setup x.y.z.exe".
 *
 *   node tools/build-installer.mjs              the full version, signed
 *   node tools/build-installer.mjs --demo       the demo installer (also --demo-days=N, --demo-expires=YYYY-MM-DD)
 *   node tools/build-installer.mjs --no-sign    unsigned, for trying the installer yourself
 *   node tools/build-installer.mjs --skip-build use the program already in dist (don't rebuild it)
 *
 * Run it on Windows, in the Mira MX Spec folder. In order, it:
 *   1. builds the program (tools/build-executables.mjs win, with Mira's icon
 *      and version details), unless --skip-build;
 *   2. signs the program with the Artifact Signing account (tools/sign-file.mjs);
 *   3. compiles tools/installer/Mira MX Spec.iss with Inno Setup, which
 *      signs the installer and its uninstaller the same way.
 * The installer is written to dist/.
 *
 * Needs Inno Setup 6 (winget install -e --id JRSoftware.InnoSetup) and, for
 * signing, what tools/sign-file.mjs lists.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signingSetup, signFile, firstExisting } from './sign-file.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ISS = path.join(ROOT, 'tools', 'installer', 'Mira MX Spec.iss');
const log = (s) => console.log(s);

/** The version in package.json (also the installer's and the program's version). */
export function appVersion() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
}

/** Where the Inno Setup 6 compiler is, or null. */
export function findIscc(env = process.env, exists = fs.existsSync) {
  return firstExisting([
    env.MIRA_ISCC,
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Inno Setup 6', 'ISCC.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Inno Setup 6', 'ISCC.exe'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  ], exists);
}

/**
 * The Inno Setup compiler's arguments. With signing, the compiler runs
 * sign-file.mjs on the installer and the uninstaller ($q is a quotation mark
 * and $f the file, in Inno Setup's sign-tool syntax).
 */
export function isccArgs({ version, demo, sign, node = process.execPath, iss = ISS }) {
  const args = [`/DAppVersion=${version}`];
  if (demo) args.push('/DDemo');
  if (sign) {
    args.push('/DSigned', `/Smirasign=$q${node}$q $q${path.join(ROOT, 'tools', 'sign-file.mjs')}$q $f`);
  }
  args.push(iss);
  return args;
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT });
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} stopped (exit code ${r.status ?? r.error?.message}).`);
}

async function main() {
  const argv = process.argv.slice(2);
  const demoArgs = argv.filter((a) => /^--demo/.test(a));
  const demo = demoArgs.length > 0;
  const sign = !argv.includes('--no-sign');
  const skipBuild = argv.includes('--skip-build');
  if (process.platform !== 'win32') throw new Error('Build the Windows installer on Windows.');

  // Check the tools first, so a missing one doesn't stop the build halfway
  const iscc = findIscc();
  const setup = sign ? signingSetup() : null;
  const missing = [];
  if (!iscc) missing.push('Install Inno Setup 6:  winget install -e --id JRSoftware.InnoSetup  (or set MIRA_ISCC to ISCC.exe).');
  if (setup && !setup.ok) missing.push(...setup.problems, '(Or build an unsigned installer to try it yourself:  node tools/build-installer.mjs --no-sign)');
  if (missing.length) throw new Error(missing.join('\n'));

  const version = appVersion();
  const exeName = demo ? 'Mira MX Spec Demo.exe' : 'Mira MX Spec.exe';
  const exe = path.join(DIST, exeName);

  if (!skipBuild) {
    log('1. The program');
    run(process.execPath, [path.join(ROOT, 'tools', 'build-executables.mjs'), 'win', ...demoArgs]);
  }
  if (!fs.existsSync(exe)) throw new Error(`dist/${exeName} isn't there: build it first (leave out --skip-build).`);

  if (sign) {
    log(`\n2. Signing ${exeName}`);
    signFile(exe, setup);
  } else {
    log('\n2. Not signing (--no-sign): Windows will warn customers about this installer. Use it only to try it yourself.');
  }

  log(`\n3. The installer (Inno Setup, version ${version})`);
  run(iscc, isccArgs({ version, demo, sign }));
  const setupName = `${demo ? 'Mira MX Spec Demo' : 'Mira MX Spec'} Setup ${version}.exe`;
  const out = path.join(DIST, setupName);
  if (!fs.existsSync(out)) throw new Error(`The installer wasn't written (dist/${setupName}).`);
  log(`\nDone: dist/${setupName} (${(fs.statSync(out).size / 1e6).toFixed(0)} MB)${sign ? ', signed' : ', NOT signed'}.`);
  if (demo) log('This is the DEMO installer: its program needs no license and stops on the date it was built with.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`\nThe installer build stopped:\n${err.message}`); process.exit(1); });
}
