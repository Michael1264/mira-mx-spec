// Header editing and saving (ported from Mira MX): the card rules, degree
// keywords, comparing headers, Copy to others, Undo/Redo, and saving the
// whole file with edited headers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';

import { parseFITS, FITSHeader } from '../js/fits-parser.js';
import { imageHDU, binTableHDU, writeFITSFile } from '../js/fits-hdu-writer.js';
import { buildCard, valueType, protectedReason, degreeKeywordChanges, compareHeaders, cardsWithSet, cardsWithout, parseAngle } from '../js/header-tools.js';
import { recordHeaderChange, stepHeaderHistory, headerHistoryLabels, HISTORY_LIMIT } from '../js/header-history.js';
import { saveWholeFile, headerBytes, gzipBytes } from '../js/fits-save.js';
import { findSpectra, readSpectrum } from '../js/spectrum.js';

/** A small two-HDU file: a 1-D spectrum without a wavelength scale, and a table. */
function sampleFile() {
  const flux = Float32Array.from({ length: 50 }, (_, i) => 100 + i);
  return writeFITSFile([
    imageHDU({ data: flux, axes: [50], bitpix: -32, cards: [['OBJECT', 'HD 1234'], ['SITELAT', '+31 57 30'], ['SITELONG', '-111 36 00'], ['OBJCTRA', '12 30 00'], ['OBJCTDEC', '+12 00 00']] }),
    binTableHDU({ columns: [{ name: 'X', data: Float64Array.from([1, 2, 3]) }], extname: 'EXTRA' }),
  ]);
}

test('buildCard makes valid cards and refuses bad ones', () => {
  assert.equal(buildCard({ keyword: 'crval1', type: 'number', value: '4500.5', comment: 'start' }).card.value, 4500.5);
  assert.equal(buildCard({ keyword: 'OBJECT', type: 'text', value: "Vega's twin", comment: '' }).card.value, "Vega's twin");
  assert.equal(buildCard({ keyword: 'FLAG', type: 'logical', value: 't', comment: '' }).card.value, true);
  assert.equal(buildCard({ keyword: '', type: 'history', value: 'checked by hand', comment: '' }).card.keyword, 'HISTORY');
  assert.match(buildCard({ keyword: 'NAXIS1', type: 'number', value: '3', comment: '' }).error, /stored/);
  assert.match(buildCard({ keyword: 'BZERO', type: 'number', value: '0', comment: '' }).error, /pixel/);
  assert.match(buildCard({ keyword: 'TOOLONGKEY', type: 'text', value: 'x', comment: '' }).error, /8 characters/);
  assert.match(buildCard({ keyword: 'CDELT1', type: 'number', value: 'abc', comment: '' }).error, /not a number/);
  assert.equal(protectedReason('DISPAXIS'), '');
  assert.equal(valueType({ keyword: 'X', value: 3 }), 'number');
});

test('parseAngle reads sexagesimal and decimal angles', () => {
  assert.equal(parseAngle('12 30 00', { hours: true }), 187.5);
  assert.ok(Math.abs(parseAngle('-111 36 00') + 111.6) < 1e-12);
  assert.equal(parseAngle(42.5), 42.5);
  assert.equal(parseAngle('nope'), null);
});

test('degree keywords from the site and pointing', () => {
  const h = parseFITS(sampleFile()).hdus[0].header;
  const { changes } = degreeKeywordChanges(h);
  const by = Object.fromEntries(changes.map((c) => [c.keyword, c.value]));
  assert.ok(Math.abs(by['OBSGEO-B'] - 31.958333) < 1e-6);
  assert.ok(Math.abs(by['OBSGEO-L'] + 111.6) < 1e-6);
  assert.equal(by.RA_PNT, 187.5);
  assert.equal(by.DEC_PNT, 12);
});

test('compare headers, set and delete cards for Copy to others', () => {
  const card = (k, v) => buildCard({ keyword: k, type: typeof v === 'number' ? 'number' : 'text', value: String(v), comment: '' }).card;
  const a = new FITSHeader([card('OBJECT', 'A'), card('EXPTIME', 30), card('ONLYA', 1)]);
  const b = new FITSHeader([card('OBJECT', 'B'), card('EXPTIME', 30), card('ONLYB', 2)]);
  const { counts } = compareHeaders(a, b);
  assert.deepEqual(counts, { same: 1, differ: 1, onlyA: 1, onlyB: 1 });
  const set = cardsWithSet(a.cards, card('OBJECT', 'C'));
  assert.equal(set.how, 'replaced');
  assert.equal(set.cards[0].value, 'C');
  assert.equal(cardsWithSet(a.cards, card('DISPAXIS', 1)).how, 'added');
  assert.equal(cardsWithout(a.cards, a.cards[2]).cards.length, 2);
});

test('undo and redo step through an HDU’s header changes', () => {
  const hdu = parseFITS(sampleFile()).hdus[0];
  const first = hdu.header.cards;
  recordHeaderChange(hdu, 'adding DISPAXIS');
  hdu.header = new FITSHeader([...first, buildCard({ keyword: 'DISPAXIS', type: 'number', value: '1', comment: '' }).card]);
  hdu.edited = true;
  assert.deepEqual(headerHistoryLabels(hdu), { undo: 'adding DISPAXIS', redo: null });
  const back = stepHeaderHistory(hdu, 'undo');
  assert.equal(back.cards, first);
  assert.equal(back.edited, false);
  hdu.header = new FITSHeader(back.cards);
  assert.equal(headerHistoryLabels(hdu).redo, 'adding DISPAXIS');
  const fwd = stepHeaderHistory(hdu, 'redo');
  assert.ok(fwd.cards.some((c) => c.keyword === 'DISPAXIS'));
  assert.equal(stepHeaderHistory(hdu, 'redo'), null);
  for (let i = 0; i < HISTORY_LIMIT + 5; i++) recordHeaderChange(hdu, `change ${i}`);
  assert.equal(hdu.headerHistory.undo.length, HISTORY_LIMIT);
});

test('saving the whole file keeps the data and the unedited HDUs byte for byte', async () => {
  const buffer = sampleFile();
  const fits = parseFITS(buffer);
  const h0 = fits.hdus[0];
  // A wavelength scale typed into the header makes the spectrum read in Å
  const add = (k, v) => buildCard({ keyword: k, type: 'number', value: String(v), comment: '' }).card;
  h0.header = new FITSHeader([...h0.header.cards, add('CRVAL1', 4000), add('CDELT1', 2), add('CRPIX1', 1)]);
  h0.edited = true;
  const { bytes, unchanged } = saveWholeFile(fits.buffer, fits.hdus, { now: new Date('2026-11-29T12:00:00Z') });
  assert.deepEqual(unchanged, []);
  assert.equal(bytes.length % 2880, 0);
  const again = parseFITS(bytes.buffer.slice(0));
  const g0 = again.hdus[0].header;
  assert.equal(g0.get('CRVAL1'), 4000);
  assert.equal(g0.get('DATE'), '2026-11-29T12:00:00');
  assert.ok(g0.cards.some((c) => c.keyword === 'HISTORY' && /Mira MX Spec/.test(c.comment)));
  // the data unit is the same bytes
  const src = new Uint8Array(buffer), out = new Uint8Array(bytes.buffer);
  const d0 = fits.hdus[0], e0 = again.hdus[0];
  assert.deepEqual(out.subarray(e0.dataOffset, e0.dataOffset + d0.dataBytes), src.subarray(d0.dataOffset, d0.dataOffset + d0.dataBytes));
  // the table HDU was not edited: copied exactly
  const t = fits.hdus[1], u = again.hdus[1];
  assert.deepEqual(out.subarray(u.headerOffset, u.dataOffset + t.dataBytes), src.subarray(t.headerOffset, t.dataOffset + t.dataBytes));
  // and the spectrum is read with its new wavelength scale
  const s = readSpectrum(again, findSpectra(again)[0], 'x.fits');
  assert.equal(s.wave[0], 4000);
  assert.equal(s.wave[1], 4002);
  // gzipped again for a .fits.gz file
  const gz = await gzipBytes(bytes);
  assert.deepEqual(new Uint8Array(gunzipSync(gz)), bytes);
});

test('headerBytes pads to whole blocks and ends with END', () => {
  const b = headerBytes([buildCard({ keyword: 'A', type: 'number', value: '1', comment: '' }).card]);
  assert.equal(b.length, 2880);
  assert.equal(String.fromCharCode(...b.subarray(80, 83)), 'END');
});

test('cards written are ASCII', async () => {
  const { formatCard, fitsAscii } = await import('../js/fits-writer.js');
  assert.equal(fitsAscii('erg/s/cm²/Å'), 'erg/s/cm2/Angstrom');
  assert.equal(fitsAscii('3 σ, µm, café'), '3 sigma, um, cafe');
  const c = formatCard('BUNIT', 'Å', 'unit – of 2 µm');
  assert.ok(/^[\x20-\x7e]{80}$/.test(c));
  assert.ok(c.startsWith("BUNIT   = 'Angstrom'"));
});
