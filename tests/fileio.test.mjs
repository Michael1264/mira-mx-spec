// Opening and saving files (ported from Mira MX): the kinds of file opened by path,
// Mira File Lists, the image formats turned into FITS, and the names Save all to… gives.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { isOpenableLocalPath } from '../server.js';
import { parseFileList, formatFileList, isFileList } from '../js/filelist.js';
import { saveAllNames } from '../js/export.js';
import { toFitsBuffer, IMAGE_NAME } from '../js/io.js';
import { parseFITS } from '../js/fits-parser.js';

test('the kinds of file the server serves by path', () => {
  for (const p of ['/d/a.fits', '/d/a.fit.gz', '/d/a.fits.bz2', '/d/a.fz', '/d/b.tif', '/d/b.png', '/d/b.xisf', '/d/c.CR2', '/d/c.dng', '/d/list.axf',
    '/d/s.npy', '/d/s.npz', '/d/s.txt', '/d/s.csv', '/d/s.ecsv', '/d/s.dat', '/d/s.bin', '/d/s.csv.gz']) {
    assert.ok(isOpenableLocalPath(p, path.posix), p);
  }
  for (const p of ['a.fits', '/d/a.doc', '/d/a.exe', '/etc/passwd', '', '/d/a.fits\0.txt', null]) {
    assert.ok(!isOpenableLocalPath(p, path.posix), String(p));
  }
  assert.ok(isOpenableLocalPath('C:\\data\\a.fits', path.win32));
});

test('Mira File Lists: read back what is written', () => {
  const paths = ['/data/night1/a.fits', 'C:\\data\\b.fits'];
  assert.ok(isFileList('night.AXF'));
  assert.ok(!isFileList('night.fits'));
  const { entries } = parseFileList(formatFileList(paths));
  assert.deepEqual(entries.map((e) => e.path), paths);
});

test('Save all to… names: extension off, text added, no two the same', () => {
  assert.deepEqual(saveAllNames(['star.fits', 'star.fits[SCI]', 'a b.fits.gz', 'x'], '_spec', 'fits'), ['star_spec.fits', 'star_spec_2.fits', 'a_b_spec.fits', 'x_spec.fits']);
  assert.deepEqual(saveAllNames(['iue.fits', 'IUE.fits'], '', 'csv'), ['iue.csv', 'IUE_2.csv']);
  assert.deepEqual(saveAllNames(['a.fits'], '-bad/name', 'fits'), ['a-bad_name.fits']);
});

test('image formats are turned into FITS; FITS is left alone', async () => {
  assert.ok(IMAGE_NAME.test('a.png') && IMAGE_NAME.test('a.fits.bz2') && !IMAGE_NAME.test('a.axf'));
  // a 2×1 grayscale PNG, made by hand
  const { deflateSync } = await import('node:zlib');
  const crc = (b) => { let c, t = -1; for (const x of b) { c = (t ^ x) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t = (t >>> 8) ^ c; } return (t ^ -1) >>> 0; };
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(type, 4, 'ascii'); data.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from([0, 10, 200]))), chunk('IEND', Buffer.alloc(0))]);
  const out = await toFitsBuffer(png.buffer.slice(png.byteOffset, png.byteOffset + png.length), 'tiny.png');
  assert.equal(out.converted.kind, 'png');
  const h = parseFITS(out.buffer).hdus[0];
  assert.equal(h.header.get('NAXIS1'), 2);
  assert.equal(h.header.get('NAXIS2'), 1);
  const plain = new Uint8Array(2880).fill(32);
  const same = await toFitsBuffer(plain.buffer, 'a.fits');
  assert.equal(same.converted, null);
});

test('New file list: folder listing, the folder dialog, and the list helpers', async () => {
  const { localFolder, folderDialogCommand, cleanPickedPath } = await import('../server.js');
  const { listFileName, addPaths, sizeText } = await import('../js/list-maker.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-list-'));
  for (const n in { 'b.fits': 1, 'a.fits.bz2': 1, 'c.png': 1, 'notes.txt': 1, 'old.axf': 1, '.hidden.fits': 1 }) fs.writeFileSync(path.join(dir, n), 'x');
  fs.mkdirSync(path.join(dir, 'night2'));
  const f = await localFolder(dir);
  assert.deepEqual(f.dirs, ['night2']);
  assert.deepEqual(f.files.map((x) => x.name), ['a.fits.bz2', 'b.fits', 'c.png']);
  assert.equal(f.parent, path.dirname(dir));
  assert.ok((await localFolder('')).places.length >= 1);
  await assert.rejects(localFolder('relative/dir'), /full path/);
  assert.equal(folderDialogCommand('linux', (c) => c === 'zenity').cmd, 'zenity');
  assert.equal(folderDialogCommand('linux', () => false), null);
  assert.equal(folderDialogCommand('win32').cmd, 'powershell.exe');
  assert.equal(cleanPickedPath('\uFEFF/data/night1/\n'), '/data/night1');
  assert.equal(cleanPickedPath('C:\\'), 'C:\\');
  assert.equal(listFileName(' night 1.axf '), 'night 1.axf');
  assert.equal(listFileName('a/b:c'), 'a-b-c.axf');
  assert.equal(listFileName(''), 'spectra.axf');
  const r = addPaths(['/d/a.fits', 'C:\\D\\B.fits'], ['/d/a.fits', 'c:\\d\\b.fits', '/d/c.fits']);
  assert.deepEqual(r, { list: ['/d/a.fits', 'C:\\D\\B.fits', '/d/c.fits'], added: 1, skipped: 2 });
  assert.equal(sizeText(1536), '1.5 KB');
});

test('Save as: an image cropped keeps its stored values, and CRPIX and LTV move with the crop', async () => {
  const { saveImage } = await import('../js/fits-save.js');
  const { parseFITS, readImagePlane } = await import('../js/fits-parser.js');
  const { imageFile } = await import('../js/fits-save.js');
  const W = 20, H = 10, data = new Float32Array(W * H).map((_, i) => i);
  const src = imageFile([], data, [W, H], { extra: [['CRPIX1', 10, ''], ['CRVAL1', 5000, ''], ['CDELT1', 2, '']] });
  const fits = parseFITS(src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength));
  const out = saveImage({ buffer: fits.buffer, hdu: fits.hdus[0], plane: 0, crop: { x0: 4, y0: 2, width: 6, height: 5 } });
  const g = parseFITS(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
  const im = readImagePlane(g.buffer, g.hdus[0], 0);
  assert.equal(im.width, 6); assert.equal(im.height, 5);
  assert.equal(im.data[0], 2 * W + 4);
  assert.equal(g.hdus[0].header.get('CRPIX1'), 6);
  assert.equal(g.hdus[0].header.get('LTV2'), -2);
});
