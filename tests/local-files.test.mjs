// Open… through the computer's own file dialog, save in place, and the recent
// files list (ported from Mira MX): the server's endpoints and the list's rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { listen, setFilePicker, fileDialogCommand, replaceLocalFile, looksLikeFits } from '../server.js';
import { entryFor, addRecent, recentKey, removeRecent, markRecent, parseRecent, recentText, describeRecent, pathFolder } from '../js/recent-files.js';
import { imageHDU, writeFITSFile } from '../js/fits-hdu-writer.js';

const fitsBytes = (n = 10) => new Uint8Array(writeFITSFile([imageHDU({ data: new Float32Array(n), axes: [n] })]));

test('the file dialog command for each platform', () => {
  const win = fileDialogCommand('win32');
  assert.equal(win.cmd, 'powershell.exe');
  assert.match(win.env.MIRA_FILTER, /^FITS files\|\*\.fits;/);
  assert.equal(fileDialogCommand('darwin').cmd, 'osascript');
  assert.equal(fileDialogCommand('linux', (c) => c === 'zenity').cmd, 'zenity');
  assert.equal(fileDialogCommand('linux', () => false), null);
});

test('only a FITS file the server opened is replaced, through a temporary file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-save-'));
  const file = path.join(dir, 'a.fits');
  fs.writeFileSync(file, fitsBytes());
  const opened = new Set([path.normalize(file)]);
  assert.ok(looksLikeFits(fitsBytes()));
  await assert.rejects(replaceLocalFile(file, Buffer.from('not fits'), { opened }), /not a FITS file/);
  await assert.rejects(replaceLocalFile(path.join(dir, 'b.fits'), fitsBytes(), { opened }), /opened by their path/);
  await assert.rejects(replaceLocalFile(path.join(dir, 'a.txt'), fitsBytes(), { opened }), /Only FITS files/);
  const r = await replaceLocalFile(file, fitsBytes(20), { opened });
  assert.equal(r.bytes, fs.statSync(file).size);
  assert.deepEqual(fs.readdirSync(dir), ['a.fits']); // no temporary file left
});

test('the endpoints: pick files, read by path, save in place, and the viewer-only guard', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-open-'));
  const file = path.join(dir, 'b.fits');
  fs.writeFileSync(file, fitsBytes());
  setFilePicker(async () => [file, path.join(dir, 'notes.docx')]);
  const server = await listen(0);
  const base = `http://localhost:${server.address().port}/`;
  const H = { 'X-Mira-Viewer': '1' };
  try {
    // without the viewer's header: refused
    assert.equal((await fetch(`${base}local-pick-files`, { method: 'POST', body: '{}' })).status, 403);
    const pick = await (await fetch(`${base}local-pick-files`, { method: 'POST', headers: H, body: '{}' })).json();
    assert.deepEqual(pick, { paths: [file], skipped: 1 });
    // saving before it was read by path: refused
    assert.equal((await fetch(`${base}local-save?path=${encodeURIComponent(file)}`, { method: 'POST', headers: H, body: fitsBytes(30) })).status, 403);
    const got = await fetch(`${base}local-file?path=${encodeURIComponent(file)}`, { headers: H });
    assert.equal((await got.arrayBuffer()).byteLength, fs.statSync(file).size);
    const saved = await fetch(`${base}local-save?path=${encodeURIComponent(file)}`, { method: 'POST', headers: H, body: fitsBytes(3000) });
    assert.equal(saved.status, 200);
    assert.equal(fs.statSync(file).size, fitsBytes(3000).length);
    setFilePicker(async () => null);
    assert.deepEqual(await (await fetch(`${base}local-pick-files`, { method: 'POST', headers: H, body: '{}' })).json(), { canceled: true });
  } finally {
    setFilePicker(null);
    server.close();
  }
});

test('the recent files list', () => {
  let list = [];
  list = addRecent(list, entryFor(['C:\\Data\\a.fits'], 1), 3);
  list = addRecent(list, entryFor(['C:\\Data\\b.fits', 'C:\\Data\\c.fits'], 2), 3);
  list = addRecent(list, entryFor(['c:\\data\\A.FITS'], 3), 3); // the same file on Windows: moves to the top
  assert.equal(list.length, 2);
  assert.equal(list[0].when, 3);
  assert.equal(list[1].kind, 'set');
  list = markRecent(list, recentKey(list[0]), true);
  assert.equal(list[0].missing, true);
  const back = parseRecent(recentText({ entries: list, folder: 'C:\\Data' }));
  assert.equal(back.entries.length, 2);
  assert.equal(back.folder, 'C:\\Data');
  assert.equal(removeRecent(list, recentKey(list[1])).length, 1);
  assert.match(describeRecent(list[1]).title, /2 files: b\.fits … c\.fits/);
  assert.equal(pathFolder('/home/me/spectra/x.fits'), '/home/me/spectra');
});
