// Licenses and the packaged program: license.mjs, server.js's program helpers, and the build's server bundle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { signLicense, formatLicense, parseLicense, licenseStatus, licenseAllowsUse, demoStatus, demoAllowsUse, machineCodeFor, licensePayload, PRODUCT } from '../license.mjs';
import { programFolder, inMacApp, windowlessProgram, messageBoxCommand, desktopExecQuote, linuxDesktopEntry, DEFAULT_PORT } from '../server.js';
import { bundleServer, buildNotices } from '../tools/build-executables.mjs';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const PRIV = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUB = publicKey.export({ type: 'spki', format: 'pem' });
const MACHINE = machineCodeFor('test-computer');
const lic = (fields = {}) => formatLicense(signLicense({ name: 'Jane Smith', machine: MACHINE, issued: '2026-11-01', expires: '2027-10-31', ...fields }, PRIV));

test('a Spec license names Mira MX Spec and checks with its key', () => {
  assert.equal(PRODUCT, 'Mira MX Spec');
  const text = lic({ product: 'Mira MX' }); // signLicense always writes Spec's product
  const r = parseLicense(text, PUB);
  assert.equal(r.ok, true);
  assert.equal(r.license.product, 'Mira MX Spec');
  // Signed with another key: refused
  assert.equal(parseLicense(text).ok, false);
});

test('a Mira MX license does not run Spec, and a changed license is refused', () => {
  const mx = { product: 'Mira MX', name: 'Jane Smith', email: '', machine: MACHINE, issued: '2026-11-01', expires: '2027-10-31' };
  mx.signature = crypto.sign(null, Buffer.from(licensePayload(mx)), PRIV).toString('base64');
  const r = parseLicense(JSON.stringify(mx), PUB);
  assert.equal(r.ok, false);
  assert.match(r.reason, /for Mira MX, not Mira MX Spec/);
  const changed = JSON.parse(lic());
  changed.expires = '2030-01-01';
  assert.match(parseLicense(JSON.stringify(changed), PUB).reason, /changed or is damaged/);
  assert.equal(parseLicense('not json', PUB).ok, false);
});

test('license states through its life', () => {
  const s = (date, machine = MACHINE, text = lic()) => licenseStatus(text, { machine, date, publicKeyPem: PUB });
  assert.equal(s('2026-12-01').state, 'valid');
  assert.match(s('2026-12-01').message, /Licensed to Jane Smith until 2027-10-31/);
  assert.equal(s('2027-10-30').state, 'expiring');
  assert.match(s('2027-10-30').message, /tomorrow/);
  assert.equal(s('2027-11-01').state, 'expired');
  assert.equal(s('2026-10-01').state, 'not-yet');
  assert.equal(s('2026-12-01', machineCodeFor('another')).state, 'other-computer');
  assert.equal(s('2026-12-01', MACHINE, '').state, 'missing');
  assert.ok(licenseAllowsUse(s('2027-10-30')));
  assert.ok(!licenseAllowsUse(s('2027-11-01')));
});

test('computer codes and demo builds', () => {
  assert.match(MACHINE, /^MIRA-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(machineCodeFor('test-computer'), MACHINE);
  assert.notEqual(machineCodeFor('other'), MACHINE);
  assert.ok(demoAllowsUse(demoStatus({ expires: '2026-12-05' }, { date: '2026-12-05' })));
  assert.equal(demoStatus({ expires: '2026-12-05' }, { date: '2026-12-06' }).state, 'demo-expired');
  assert.equal(demoStatus({}).state, 'invalid');
});

test('program folders, windows and message boxes', () => {
  assert.equal(DEFAULT_PORT, 8652);
  const mac = '/Applications/Mira MX Spec.app/Contents/MacOS/Mira MX Spec';
  assert.ok(inMacApp(mac));
  assert.equal(programFolder(mac, 'darwin'), '/Applications/Mira MX Spec.app/Contents/Resources');
  assert.equal(programFolder('C:\\Program Files\\Mira MX Spec\\Mira MX Spec.exe', 'win32'), 'C:\\Program Files\\Mira MX Spec');
  assert.equal(windowlessProgram({ sea: false }), false);
  assert.equal(windowlessProgram({ sea: true, platform: 'win32', argv: [] }), true);
  const box = messageBoxCommand('A < B', 'Warning', 'linux', (c) => c === 'zenity');
  assert.equal(box.cmd, 'zenity');
  assert.ok(box.args.includes('--text=A &lt; B'));
  assert.equal(messageBoxCommand('x', 'Information', 'linux', () => false), null);
  assert.match(messageBoxCommand('x', 'Information', 'win32').args.at(-1), /'Mira MX Spec'/);
  const entry = linuxDesktopEntry({ exec: '/opt/Mira MX Spec/mira-mx-spec' });
  assert.match(entry, /Name=Mira MX Spec/);
  assert.match(entry, /Exec=.*--desktop/);
  assert.equal(desktopExecQuote('/opt/a b/x'), '"/opt/a b/x"');
});

test('the build joins server.js and license.mjs into one script', () => {
  const code = bundleServer();
  assert.doesNotThrow(() => new Function('require', '__filename', code.replace("__modules['server.js'].runProgram();", '')));
  assert.match(code, /__modules\['license\.mjs'\]/);
  assert.match(code, /__modules\['server\.js'\]\.runProgram\(\);\s*$/);
  assert.match(bundleServer(undefined, { expires: '2026-12-31' }), /MIRA_DEMO = \{"expires":"2026-12-31"\}/);
  const notices = buildNotices(fs.readFileSync(new URL('../NOTICES.txt', import.meta.url), 'utf8'), 'NODE LICENSE');
  assert.match(notices, /^Mira MX Spec: notices/);
  assert.match(notices, /NODE LICENSE/);
});
