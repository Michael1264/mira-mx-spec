/**
 * Mira MX Spec licenses: a one-year license for one computer (from Mira MX,
 * whose signing key and license format it shares; a license names the
 * product it is for, so a Mira MX license does not run Mira MX Spec).
 *
 * A license is a small text file (.mira-license) that Mirametrics makes for
 * each customer with PRIVATE/licensing/make-license.mjs. It holds the
 * customer's name, the computer's code, and the dates it runs from and to,
 * signed with Mirametrics' private key. Mira MX Spec checks the signature with the
 * public key below, so a license can't be made up or changed (a new date or
 * name breaks the signature).
 *
 * The computer code comes from the identifier the operating system gives the
 * computer, so a license works only on the computer it was made for.
 *
 * The installed license is kept in the user's settings folder:
 *   Windows  %APPDATA%\Mira MX Spec\license.mira-license
 *   macOS    ~/Library/Application Support/Mira MX Spec/license.mira-license
 *   Linux    ~/.config/mira-mx-spec/license.mira-license
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/** Mirametrics' license public key (its private key stays with Mirametrics). */
export const LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAd1iJbu1EzrFCqlfYZ1a88A+vzUfKbjbJ9eM7UdQrZgc=
-----END PUBLIC KEY-----
`;

export const PRODUCT = 'Mira MX Spec';
/** The product names a license may carry. */
export const LICENSE_PRODUCTS = [PRODUCT];
/** Days before the end date that Mira MX Spec starts reminding the customer to renew. */
export const RENEW_REMINDER_DAYS = 30;
/** The fields a license signs, in order. */
const FIELDS = ['product', 'name', 'email', 'machine', 'issued', 'expires'];

/** The text that is signed: the fields, in order, one per line. */
export function licensePayload(lic) {
  return FIELDS.map((k) => `${k}=${String(lic[k] ?? '').replace(/[\r\n]/g, ' ')}`).join('\n');
}

/** Sign a license (for make-license.mjs): returns the license with its signature. */
export function signLicense(fields, privateKeyPem) {
  const lic = { email: '', ...fields, product: PRODUCT };
  const signature = crypto.sign(null, Buffer.from(licensePayload(lic)), privateKeyPem).toString('base64');
  return { ...Object.fromEntries(FIELDS.map((k) => [k, lic[k] ?? ''])), signature };
}

/** The license file's text. */
export const formatLicense = (lic) => `${JSON.stringify(lic, null, 2)}\n`;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Check a license's text.
 * @returns {{ok: true, license: object} | {ok: false, reason: string}}
 */
export function parseLicense(text, publicKeyPem = LICENSE_PUBLIC_KEY) {
  let lic;
  try { lic = JSON.parse(String(text)); } catch { return { ok: false, reason: 'This is not a Mira MX Spec license file.' }; }
  if (!lic || typeof lic !== 'object' || typeof lic.signature !== 'string') return { ok: false, reason: 'This is not a Mira MX Spec license file.' };
  if (!LICENSE_PRODUCTS.includes(lic.product)) return { ok: false, reason: `This license is for ${lic.product || 'another product'}, not Mira MX Spec.` };
  if (!DATE.test(lic.issued ?? '') || !DATE.test(lic.expires ?? '')) return { ok: false, reason: 'This license file is damaged.' };
  let good = false;
  try { good = crypto.verify(null, Buffer.from(licensePayload(lic)), publicKeyPem, Buffer.from(lic.signature, 'base64')); } catch { good = false; }
  if (!good) return { ok: false, reason: 'This license file has been changed or is damaged, so it can’t be used. Please use the file Mirametrics sent you.' };
  return { ok: true, license: lic };
}

/** Today's date as YYYY-MM-DD in the computer's own time zone. */
export function today(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Whole days from one YYYY-MM-DD date to another. */
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * The state of a license for this computer on a date.
 * @returns {{state: 'valid'|'expiring'|'expired'|'not-yet'|'other-computer'|'invalid'|'missing',
 *   message: string, name?: string, expires?: string, daysLeft?: number, machine: string}}
 */
export function licenseStatus(text, { machine, date = today(), publicKeyPem = LICENSE_PUBLIC_KEY } = {}) {
  if (text == null || text === '') return { state: 'missing', machine, message: 'Mira MX Spec needs a license to run on this computer.' };
  const r = parseLicense(text, publicKeyPem);
  if (!r.ok) return { state: 'invalid', machine, message: r.reason };
  const lic = r.license;
  const base = { machine, name: lic.name, email: lic.email, issued: lic.issued, expires: lic.expires };
  if (lic.machine !== machine) return { ...base, state: 'other-computer', message: `This license is for another computer (${lic.machine}). This computer’s code is ${machine}.` };
  if (date < lic.issued) return { ...base, state: 'not-yet', message: `This license starts on ${lic.issued}. Check that this computer’s date is set correctly.` };
  const daysLeft = daysBetween(date, lic.expires);
  if (daysLeft < 0) return { ...base, daysLeft, state: 'expired', message: `Your Mira MX Spec license ended on ${lic.expires}. Renew it to keep using Mira MX Spec.` };
  if (daysLeft <= RENEW_REMINDER_DAYS) return { ...base, daysLeft, state: 'expiring', message: `Your Mira MX Spec license ends on ${lic.expires} (${daysLeft === 0 ? 'today' : daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`}). Renew it to keep using Mira MX Spec.` };
  return { ...base, daysLeft, state: 'valid', message: `Licensed to ${lic.name} until ${lic.expires}.` };
}

/** States in which Mira MX Spec runs. */
export const licenseAllowsUse = (s) => s.state === 'valid' || s.state === 'expiring';

// ---------------------------------------------------------------- demo builds

/**
 * The state of a demo build, whose end date is baked in when it is built (it
 * needs no license file and is not tied to a computer). `demo` is
 * { expires: 'YYYY-MM-DD' }.
 * @returns {{state: 'demo'|'demo-expired'|'invalid', demo: true, expires?: string, daysLeft?: number, message: string}}
 */
export function demoStatus(demo, { date = today() } = {}) {
  if (!demo || !DATE.test(demo.expires ?? '')) return { state: 'invalid', demo: true, message: 'This demo build is damaged.' };
  const daysLeft = daysBetween(date, demo.expires);
  if (daysLeft < 0) return { state: 'demo-expired', demo: true, expires: demo.expires, daysLeft, message: `This Mira MX Spec demo ended on ${demo.expires}. Buy Mira MX Spec to keep using it.` };
  const when = daysLeft === 0 ? 'ends today' : daysLeft === 1 ? 'ends tomorrow' : `has ${daysLeft} days left`;
  return { state: 'demo', demo: true, expires: demo.expires, daysLeft, message: `Mira MX Spec demo — ${when} (until ${demo.expires}).` };
}

/** The demo state in which Mira MX Spec runs. */
export const demoAllowsUse = (s) => s.state === 'demo';

// ---------------------------------------------------------------- this computer

/** The identifier the operating system gives this computer (stable across restarts and updates). */
function machineIdentifier() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true });
      const m = out.match(/MachineGuid\s+REG_\w+\s+([^\s]+)/i);
      if (m) return m[1];
    } else if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8' });
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (m) return m[1];
    } else {
      for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try { const id = fs.readFileSync(f, 'utf8').trim(); if (id) return id; } catch { /* try the next */ }
      }
    }
  } catch { /* fall through */ }
  return `${os.hostname()}|${os.platform()}|${os.arch()}`;
}

const BASE32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1, so the code is easy to read out

/** A short, readable code for an identifier: MIRA-XXXX-XXXX-XXXX-XXXX (the same as Mira MX's, so a computer has one code for both programs). */
export function machineCodeFor(identifier) {
  const h = crypto.createHash('sha256').update(`Mira FITS Viewer|${identifier}`).digest();
  let bits = 0, value = 0, out = '';
  for (const byte of h) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5 && out.length < 16) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    if (out.length >= 16) break;
  }
  return `MIRA-${out.match(/.{4}/g).join('-')}`;
}

let cachedCode = null;
/** This computer's code. */
export const machineCode = () => (cachedCode ??= machineCodeFor(machineIdentifier()));

/** The folder where Mira MX Spec keeps the installed license. */
export function licenseFolder() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), PRODUCT);
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', PRODUCT);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'mira-mx-spec');
}
export const licensePath = () => path.join(licenseFolder(), 'license.mira-license');

/** The installed license's text, or null. */
export function readInstalledLicense() {
  try { return fs.readFileSync(licensePath(), 'utf8'); } catch { return null; }
}

/** The installed license's state on this computer today. */
export const currentLicense = () => licenseStatus(readInstalledLicense(), { machine: machineCode() });

/**
 * Install a license (the text of a .mira-license file) if it is good for
 * this computer; returns its state either way.
 */
export function installLicense(text) {
  const s = licenseStatus(text, { machine: machineCode() });
  // Only a license this computer can use replaces the installed one (an ended license never does)
  if (!licenseAllowsUse(s) && s.state !== 'not-yet') return s;
  fs.mkdirSync(licenseFolder(), { recursive: true });
  fs.writeFileSync(licensePath(), String(text));
  return s;
}
