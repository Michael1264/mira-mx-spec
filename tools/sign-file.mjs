#!/usr/bin/env node
/**
 * Sign a Windows program with Mirametrics' Azure Artifact Signing account.
 *
 *   node tools/sign-file.mjs "dist/Mira MX Spec.exe"
 *
 * build-installer.mjs uses it for the program, and the Inno Setup compiler
 * for the installer and its uninstaller. It runs Microsoft's SignTool with
 * the Artifact Signing plug-in (Azure.CodeSigning.Dlib.dll) and the account
 * details in tools/signing/metadata.json, and timestamps the signature, so it
 * stays valid after the short-lived signing certificate expires.
 *
 * Needs, on this Windows computer:
 *   - the Artifact Signing client tools (SignTool and the plug-in):
 *       winget install -e --id Microsoft.Azure.ArtifactSigningClientTools
 *   - an Azure sign-in with the "Artifact Signing Certificate Profile Signer"
 *     role: the account signed in to Visual Studio is used, or run  az login
 * MIRA_SIGNTOOL and MIRA_SIGN_DLIB can point at signtool.exe and the plug-in
 * when they are somewhere this script does not look.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const METADATA = path.join(ROOT, 'tools', 'signing', 'metadata.json');
export const TIMESTAMP_URL = 'http://timestamp.acs.microsoft.com';

/**
 * Read and check the signing account details. Throws with a plain message
 * when a detail is missing or still a placeholder.
 */
export function readMetadata(text) {
  let m;
  try { m = JSON.parse(text); } catch { throw new Error('tools/signing/metadata.json is not valid JSON.'); }
  for (const k of ['Endpoint', 'CodeSigningAccountName', 'CertificateProfileName']) {
    const v = m?.[k];
    if (typeof v !== 'string' || !v.trim() || /FILL IN/i.test(v)) {
      throw new Error(`Set ${k} in tools/signing/metadata.json (the Artifact Signing ${k === 'Endpoint' ? 'endpoint of the account\'s region' : k === 'CodeSigningAccountName' ? 'account name' : 'certificate profile name'}).`);
    }
  }
  if (!/^https:\/\/[a-z0-9]+\.codesigning\.azure\.net\/?$/.test(m.Endpoint)) throw new Error(`The Endpoint in tools/signing/metadata.json doesn't look like an Artifact Signing endpoint: ${m.Endpoint}`);
  return m;
}

/** The first path in the list that exists (`exists` is replaceable for tests). */
export function firstExisting(paths, exists = fs.existsSync) {
  return paths.find((p) => p && exists(p)) ?? null;
}

/** Look for a file by name under a folder, a few levels deep, preferring an x64 folder. */
function findUnder(dir, name, depth = 4) {
  const found = [];
  const walk = (d, n) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) found.push(p);
      else if (e.isDirectory() && n > 0) walk(p, n - 1);
    }
  };
  walk(dir, depth);
  return found.sort((a, b) => (/[\\/]x64[\\/]/i.test(b) ? 1 : 0) - (/[\\/]x64[\\/]/i.test(a) ? 1 : 0) || b.localeCompare(a))[0] ?? null;
}

/** Folders where the Artifact Signing client tools install (they have moved between versions). */
function clientToolDirs(env = process.env) {
  const local = env.LOCALAPPDATA, pf = env.ProgramFiles, pf86 = env['ProgramFiles(x86)'];
  return [
    local && path.join(local, 'Microsoft', 'MicrosoftArtifactSigningClientTools'),
    local && path.join(local, 'Microsoft', 'MicrosoftTrustedSigningClientTools'),
    pf86 && path.join(pf86, 'Microsoft', 'ArtifactSigningClientTools'),
    pf && path.join(pf, 'Microsoft', 'ArtifactSigningClientTools'),
    pf86 && path.join(pf86, 'Microsoft', 'TrustedSigningClientTools'),
  ].filter(Boolean);
}

/** The Artifact Signing plug-in for SignTool. */
export function findDlib(env = process.env) {
  if (env.MIRA_SIGN_DLIB) return fs.existsSync(env.MIRA_SIGN_DLIB) ? env.MIRA_SIGN_DLIB : null;
  for (const d of clientToolDirs(env)) {
    const f = findUnder(d, 'Azure.CodeSigning.Dlib.dll');
    if (f) return f;
  }
  return null;
}

/** SignTool: from the client tools, or the newest Windows SDK. */
export function findSignTool(env = process.env) {
  if (env.MIRA_SIGNTOOL) return fs.existsSync(env.MIRA_SIGNTOOL) ? env.MIRA_SIGNTOOL : null;
  for (const d of clientToolDirs(env)) {
    const f = findUnder(d, 'signtool.exe');
    if (f) return f;
  }
  const kits = env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Windows Kits', '10', 'bin');
  if (kits && fs.existsSync(kits)) {
    const versions = fs.readdirSync(kits).filter((v) => /^10\./.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const f = path.join(kits, v, 'x64', 'signtool.exe');
      if (fs.existsSync(f)) return f;
    }
  }
  return null;
}

/** Everything needed to sign, or a list of what is missing. */
export function signingSetup(env = process.env) {
  const problems = [];
  let metadata = null;
  try { metadata = readMetadata(fs.readFileSync(METADATA, 'utf8')); } catch (e) { problems.push(e.message); }
  const signtool = findSignTool(env), dlib = findDlib(env);
  if (!signtool || !dlib) {
    problems.push('Install the Artifact Signing client tools (SignTool and its plug-in):  winget install -e --id Microsoft.Azure.ArtifactSigningClientTools'
      + '  (or set MIRA_SIGNTOOL and MIRA_SIGN_DLIB to where signtool.exe and Azure.CodeSigning.Dlib.dll are).');
  }
  return { ok: problems.length === 0, problems, metadata, signtool, dlib };
}

/** Sign one file and check the signature. Returns true when it is signed. */
export function signFile(file, setup = signingSetup()) {
  if (!setup.ok) throw new Error(setup.problems.join('\n'));
  const sign = spawnSync(setup.signtool, ['sign', '/v', '/fd', 'SHA256', '/tr', TIMESTAMP_URL, '/td', 'SHA256', '/dlib', setup.dlib, '/dmdf', METADATA, file], { stdio: 'inherit' });
  if (sign.status !== 0) {
    throw new Error(`Signing ${path.basename(file)} failed: SignTool's message is just above.\n`
      + '- 403, Forbidden, or a credential message: sign in to Azure (az login) with an account that has the "Artifact Signing Certificate Profile Signer" role, and check the names in tools/signing/metadata.json against the Azure portal.\n'
      + '- 0x800700C1 (bad exe format): the program still carries an old signature; rebuild it (leave out --skip-build).');
  }
  const check = spawnSync(setup.signtool, ['verify', '/pa', file], { stdio: 'inherit' });
  if (check.status !== 0) throw new Error(`The signature on ${path.basename(file)} did not verify.`);
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  try {
    if (!file || !fs.existsSync(file)) throw new Error(`No file to sign${file ? `: ${file}` : ''}. Usage: node tools/sign-file.mjs <program.exe>`);
    signFile(path.resolve(file));
    console.log(`Signed: ${file}`);
  } catch (err) {
    console.error(`\n${err.message}`);
    process.exit(1);
  }
}
