// Batch processing and scripts (ported from Mira MX): the steps on frames and spectra,
// pipelines and their files, the script made from a batch, and the server's rules for
// the files a batch or script makes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BATCH_STEPS, readItem, itemBytes, itemCSV, makeFrame, makeSpectrum, newStep, defaultPipeline, runPipeline, runStep,
  pipelineProblems, formatPipeline, parsePipeline, pipelineToScript, pipelineFiles, itemToScript, itemFromScript, getCard,
  nameMatches, keywordMatches, toCSV, outputName, spectrumStatistics, describeStep, visibleParams,
} from '../js/batch.js';
import { workerSource, scriptLine, SCRIPT_EXAMPLES, tableText } from '../js/script-panel.js';
import { outputFolderError } from '../js/batch-panel.js';
import { createLocalFile } from '../server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = (name) => new Blob([fs.readFileSync(path.join(here, '..', 'samples', name))]);
const run = (op, item, params = {}, env = {}) => runStep(op, item, params, env);

/** A spectrum with a Gaussian emission line at 6563 Å on a sloping continuum. */
function lineSpectrum(cards = []) {
  const n = 400, wave = new Float64Array(n), flux = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    wave[i] = 6400 + i;
    flux[i] = 100 + 0.05 * i + 50 * Math.exp(-((wave[i] - 6563) ** 2) / (2 * 3 ** 2)) + Math.sin(i * 1.7) * 0.5;
  }
  return makeSpectrum({ name: 'star.fits', wave, flux, error: new Float64Array(n).fill(0.5), cards });
}

test('files are read as frames or spectra, with their headers', async () => {
  const frame = await readItem(sample('longslit-raw.fits'), 'longslit-raw.fits');
  assert.equal(frame.kind, 'frame');
  assert.equal(frame.width, 1024);
  assert.ok(getCard(frame, 'DATE-OBS'));
  assert.ok(!frame.cards.some(([k]) => /^(SIMPLE|BITPIX|NAXIS\d?)$/.test(k)));
  const spec = await readItem(sample('spectrum-linear.fits'), 'spectrum-linear.fits');
  assert.equal(spec.kind, 'spectrum');
  assert.equal(spec.waveUnit, 'Å');
  assert.equal(spec.wave.length, spec.flux.length);
  const table = await readItem(sample('spectrum-table.fits'), 'spectrum-table.fits');
  assert.equal(table.kind, 'spectrum');
  assert.ok(table.error === null || table.error.length === table.flux.length);
});

test('a frame is extracted and given the wavelengths of an arc along the slit, as the app does', async () => {
  const frame = await readItem(sample('longslit-raw.fits'), 'longslit-raw.fits');
  const arc = await readItem(sample('arc-raw-3_calibrated.fits'), 'arc-raw-3_calibrated.fits');
  const ex = await run('extract', frame);
  assert.equal(ex.items.length, 1);
  const s = ex.items[0];
  assert.equal(s.kind, 'spectrum');
  assert.equal(s.waveUnit, 'pixel');
  assert.equal(s.flux.length, 1024);
  assert.equal(s.slitCenter.length, 1024);
  const w = await run('wavelength', s, { from: 'arc', arc: 'arc' }, { file: async () => arc });
  const c = w.items[0];
  assert.equal(c.waveUnit, 'Å');
  assert.ok(c.wave[0] > 4400 && c.wave[0] < 4600 && c.wave[1023] > 6700 && c.wave[1023] < 6800, `${c.wave[0]} … ${c.wave[1023]}`);
  assert.match(c.history.at(-1), /along the slit/);
  // A spectrum with wavelengths is left as it is; one without a solution says what to do
  assert.match((await run('wavelength', c)).notes[0], /has wavelengths already/);
  await assert.rejects(run('wavelength', s), /no wavelength solution/);
  // Resampled to an even step: saved as a 1-D image with CRVAL1 and CDELT1
  const r = (await run('wavelength', s, { from: 'arc', arc: 'arc', resample: true }, { file: async () => arc })).items[0];
  const back = await readItem(new Blob([itemBytes(r)]), 'back.fits');
  assert.equal(back.kind, 'spectrum');
  assert.ok(Math.abs(back.wave[1] - back.wave[0] - (r.wave[1] - r.wave[0])) < 1e-3);
  assert.ok(Math.abs(back.wave[0] - r.wave[0]) < 1e-3);
  // Frame steps on a spectrum, and spectrum steps on a frame, say which way round they go
  await assert.rejects(run('cosmic', s), /put it before the Extract step/);
  await assert.rejects(run('smooth', frame), /put an Extract step before it/);
  // The sky spectrum too, when asked
  const both = await run('extract', frame, { keepSky: true });
  assert.deepEqual(both.items.map((i) => outputName(i)), ['longslit-raw.fits', 'longslit-raw-sky.fits']);
  // An arc: the whole slit, no sky
  const whole = await run('extract', frame, { whole: true });
  assert.equal(whole.items[0].slitCenter, undefined);
});

test('calibrate with master frames, and cosmic rays removed', async () => {
  const w = 40, h = 30, n = w * h;
  const mk = (name, f, cards = []) => makeFrame({ name, data: Float32Array.from({ length: n }, (_, i) => f(i)), width: w, height: h, cards });
  const frame = mk('obj.fits', (i) => 1000 + 2 * 60 + (i % w) * 0.5 * (i % 2 ? 1.1 : 0.9), [['EXPTIME', 60, '']]);
  const bias = mk('bias.fits', () => 1000);
  const dark = mk('dark.fits', () => 2 * 30, [['EXPTIME', 30, ''], ['CALSTAT', 'B', '']]);
  const flat = mk('flat.fits', (i) => (i % 2 ? 1.1 : 0.9));
  const files = { 'bias.fits': bias, 'dark.fits': dark, 'flat.fits': flat };
  const env = { file: async (name) => files[name] ?? null };
  const r = await run('calibrate', frame, { bias: 'bias.fits', dark: 'dark.fits', flat: 'flat.fits' }, env);
  const out = r.items[0];
  for (let i = 0; i < n; i++) assert.ok(Math.abs(out.data[i] - (i % w) * 0.5) < 1e-3, `${i}: ${out.data[i]}`);
  assert.equal(getCard(out, 'CALSTAT'), 'BDF');
  // Calibrated already: left as it is
  assert.match((await run('calibrate', out, { bias: 'bias.fits' }, env)).notes[0], /calibrated already/);
  await assert.rejects(run('calibrate', frame, { bias: 'none.fits' }, env), /isn’t in the folder/);
  const small = makeFrame({ name: 's.fits', data: new Float32Array(4), width: 2, height: 2 });
  await assert.rejects(run('calibrate', frame, { bias: 's.fits' }, { file: async () => small }), /2 × 2/);
  // A cosmic ray: one hot pixel on a flat frame
  const sky = mk('sky.fits', () => 100 + Math.random());
  sky.data[15 * w + 20] = 5000;
  const c = await run('cosmic', sky, { gain: 1, readNoise: 5 });
  assert.ok(c.items[0].data[15 * w + 20] < 200);
  assert.match(c.notes[0], /pixels in \d+ cosmic ray/);
});

test('spectrum steps: smooth, normalize, scale, range, rest frame and the barycentric correction', async () => {
  const s = lineSpectrum([['OBJECT', 'Vega', ''], ['EXPTIME', 20, ''], ['DATE-OBS', '2026-06-01T05:00:00', ''], ['RA', '18:36:56.3', ''], ['DEC', '+38:47:01', ''], ['REDSHIFT', 0.001, '']]);
  const sm = (await run('smooth', s, { method: 'boxcar', width: 5 })).items[0];
  assert.ok(Math.abs(sm.flux[100] - s.flux[100]) < 2);
  assert.match(sm.history.at(-1), /smoothed/);
  const nm = (await run('normalize', s, { method: 'poly', order: 1 })).items[0];
  assert.ok(Math.abs(nm.flux[20] - 1) < 0.02, String(nm.flux[20]));
  assert.ok(nm.flux[163] > 1.3);
  assert.equal(nm.fluxUnit, '');
  const sc = (await run('scale', s, { by: 'exptime' })).items[0];
  assert.ok(Math.abs(sc.flux[0] - s.flux[0] / 20) < 1e-9);
  assert.ok(Math.abs(sc.error[0] - 0.5 / 20) < 1e-12);
  const cr = (await run('crop', s, { from: 6500, to: 6600 })).items[0];
  assert.equal(cr.wave[0], 6500);
  assert.equal(cr.wave.length, 101);
  const rf = (await run('restFrame', s, { by: 'keyword', keyword: 'REDSHIFT' })).items[0];
  assert.ok(Math.abs(rf.wave[0] - 6400 / 1.001) < 1e-9);
  const rv = (await run('restFrame', s, { by: 'velocity', value: 299.792458 })).items[0];
  assert.ok(Math.abs(rv.wave[0] - 6400 / 1.001) < 1e-9);
  const b = await run('barycentric', s);
  const bc = getCard(b.items[0], 'BARYCORR');
  assert.ok(Math.abs(bc) < 31 && Math.abs(bc) > 0.1, String(bc));
  assert.ok(Math.abs(b.items[0].wave[0] - 6400 * (1 + bc / 299792.458)) < 1e-4);
  assert.equal(getCard(b.items[0], 'SPECSYS'), 'BARYCENT');
  assert.ok(getCard(b.items[0], 'BJD_TDB') > 2461000);
  // Not twice
  assert.match((await run('barycentric', b.items[0])).notes[0], /BARYCENT already/);
  await assert.rejects(run('barycentric', lineSpectrum()), /no time of observation/);
});

test('measurements: statistics and S/N, a line, and the barycentric table', async () => {
  const s = lineSpectrum([['OBJECT', 'Vega', ''], ['DATE-OBS', '2026-06-01T05:00:00', ''], ['RA', 279.234, ''], ['DEC', 38.7837, '']]);
  const st = spectrumStatistics(s, 6400, 6500);
  assert.equal(st.points, 101);
  assert.ok(st.snr > 50);
  const m = await run('stats', s, { from: 6400, to: 6500, keywords: 'OBJECT' });
  assert.equal(m.rows[0].OBJECT, 'Vega');
  assert.equal(m.rows[0].points, 101);
  const l = await run('line', s, { from: 6545, to: 6581, rest: 6562.8, bary: true });
  const row = l.rows[0];
  assert.equal(row.kind, 'emission');
  assert.ok(Math.abs(row.gauss_center - 6563) < 0.2, String(row.gauss_center));
  assert.ok(Math.abs(row.velocity - 299792.458 * (row.gauss_center / 6562.8 - 1)) < 0.01);
  assert.notEqual(row.velocity_bary, '');
  assert.ok(Math.abs(row.ew) > 1);
  const t = await run('baryTable', s);
  assert.ok(Number(t.rows[0].barycorr) !== 0);
  assert.equal((await run('baryTable', lineSpectrum())).rows[0].barycorr, '');
});

test('header steps: keywords with placeholders, and the time shifted', async () => {
  const s = lineSpectrum([['OBJECT', 'Vega', ''], ['DATE-OBS', '2026-06-01T22:00:00', '']]);
  const h = (await run('header', s, { action: 'set', keyword: 'TARGET', value: '{OBJECT} from {base}' })).items[0];
  assert.equal(getCard(h, 'TARGET'), 'Vega from star');
  await assert.rejects(run('header', s, { action: 'set', keyword: 'NAXIS1', value: '3' }), /structure/);
  const t = (await run('timeShift', s, { hours: 7 })).items[0];
  assert.equal(getCard(t, 'DATE-OBS'), '2026-06-02T05:00:00');
});

test('saving: FITS (image or table) and CSV, read back', async () => {
  const s = lineSpectrum([['OBJECT', 'Vega', ''], ['CTYPE1', 'OLD', ''], ['CDELT1', 99, '']]);
  s.history.push('a step');
  const back = await readItem(new Blob([itemBytes(s)]), 'x.fits');
  assert.equal(back.flux.length, 400);
  assert.ok(Math.abs(back.wave[10] - 6410) < 1e-6);
  assert.equal(getCard(back, 'OBJECT'), 'Vega');
  assert.ok(back.cards.some(([k, , c]) => k === 'HISTORY' && c === 'a step'));
  const tab = await readItem(new Blob([itemBytes(s, { table: true })]), 'x.fits');
  assert.ok(Math.abs(tab.wave[10] - 6410) < 1e-6);
  assert.ok(Math.abs(tab.error[3] - 0.5) < 1e-6);
  const csv = itemCSV(s);
  assert.match(csv, /^# Vega \(star\.fits\)/);
  assert.match(csv, /\nwavelength,flux,error\n6400,/);
  const f = makeFrame({ name: 'f.fits', data: Float32Array.from({ length: 12 }, (_, i) => i), width: 4, height: 3, dispAxis: 1, cards: [['DISPAXIS', 1, '']] });
  const fb = await readItem(new Blob([itemBytes(f)]), 'f.fits');
  assert.equal(fb.kind, 'frame');
  assert.deepEqual(Array.from(fb.data), Array.from(f.data));
});

test('a pipeline runs on every file, writes its tables, and reports what failed', async () => {
  const files = {
    'a.fits': { ...lineSpectrum([['OBJECT', 'A', ''], ['FILTER', 'R', '']]), name: 'a.fits' },
    'b.fits': { ...lineSpectrum([['OBJECT', 'B', ''], ['FILTER', 'V', '']]), name: 'b.fits' },
    'c.fits': makeFrame({ name: 'c.fits', data: new Float32Array(100), width: 10, height: 10 }),
  };
  const p = defaultPipeline();
  p.steps = [newStep('smooth'), newStep('stats'), newStep('save', { format: 'csv' })];
  p.output.add = '_s';
  const written = {};
  const lines = [];
  const res = await runPipeline(p, Object.keys(files).map((name) => ({ name, read: async () => structuredClone(files[name]) })), {
    write: async (name, bytes) => { written[name] = new TextDecoder().decode(bytes); return name; },
    log: (t) => lines.push(t),
  });
  assert.equal(res.done, 2);
  assert.equal(res.failed, 1);
  assert.deepEqual(Object.keys(written).sort(), ['a_s.csv', 'b_s.csv', 'statistics.csv']);
  assert.equal(written['statistics.csv'].trim().split('\n').length, 3);
  assert.ok(lines.some((l) => /c\.fits: Smooth failed: .*Extract step/.test(l)));
  // Only files with FILTER = V
  p.input = { pattern: '*', keyword: 'filter', value: 'v' };
  const res2 = await runPipeline(p, Object.keys(files).slice(0, 2).map((name) => ({ name, read: async () => structuredClone(files[name]) })), { write: async (n) => n });
  assert.equal(res2.done, 1);
  assert.equal(res2.skipped, 1);
});

test('pipeline files, problems, and the script made from a batch', () => {
  const p = defaultPipeline();
  p.name = 'Night 1';
  p.steps = [newStep('calibrate', { bias: 'bias.fits' }), newStep('extract'), newStep('wavelength', { from: 'arc', arc: 'arc.fits' }), newStep('line'), newStep('save')];
  assert.deepEqual(pipelineProblems(p), []);
  assert.deepEqual(pipelineFiles(p), ['bias.fits', 'arc.fits']);
  const text = formatPipeline(p);
  const back = parsePipeline(text);
  assert.deepEqual(back.pipeline.steps, p.steps);
  assert.equal(back.pipeline.name, 'Night 1');
  assert.equal(JSON.parse(text).program, 'Mira MX Spec');
  // A Mira MX batch, of images: its steps Spec doesn't have are left out, with a word why
  const mx = parsePipeline(JSON.stringify({ mira: 'batch', version: 1, name: 'MX', steps: [{ op: 'solve', params: {} }, { op: 'header', params: { action: 'set', keyword: 'A', value: '1' } }, { op: 'save', params: { format: 'fits32' } }] }));
  assert.deepEqual(mx.pipeline.steps.map((s) => s.op), ['header', 'save']);
  assert.match(mx.warnings.join(' '), /made by Mira MX.*solve/);
  assert.throws(() => parsePipeline('{"mira":"batch","version":9,"steps":[]}'), /newer/);
  // Problems: frame steps after Extract, nothing saved, no masters
  const bad = defaultPipeline();
  bad.steps = [newStep('extract'), newStep('cosmic'), newStep('calibrate')];
  const probs = pipelineProblems(bad).join(' ');
  assert.match(probs, /Remove cosmic rays, Calibrate .* works on 2-D frames: move it before Extract/);
  assert.match(probs, /Nothing is saved/);
  assert.match(probs, /choose at least one master/);
  // The script
  const js = pipelineToScript(p);
  assert.match(js, /const bias1 = await mira\.read\("bias\.fits"\)/);
  assert.match(js, /const arc2 = await mira\.read\("arc\.fits"\)/);
  assert.match(js, /mira\.run\("calibrate", it, \{"bias":bias1,/);
  assert.match(js, /"arc":arc2/);
  assert.match(js, /\.filter\(\(f\) => !\["bias\.fits","arc\.fits"\]\.includes\(f\)\)/);
  assert.match(js, /tables\["lines"\]\.push\(\.\.\.await mira\.measure\("line"/);
  assert.doesNotThrow(() => new Function(`return (async () => {\n${js}\n});`));
  for (const s of p.steps) { assert.ok(describeStep(s)); assert.ok(Array.isArray(visibleParams(s))); }
});

test('items to scripts and back; names, patterns and CSV', () => {
  const s = lineSpectrum([['OBJECT', 'Vega', ''], ['HISTORY', undefined, 'old']]);
  const js = itemToScript(s);
  assert.equal(js.kind, 'spectrum');
  assert.equal(js.header.OBJECT, 'Vega');
  js.header.OBSERVER = 'me';
  delete js.header.OBJECT;
  const back = itemFromScript(js);
  assert.equal(getCard(back, 'OBJECT'), undefined);
  assert.equal(getCard(back, 'OBSERVER'), 'me');
  assert.ok(back.cards.some(([k, , c]) => k === 'HISTORY' && c === 'old'));
  const bare = itemFromScript({ flux: [1, 2, 3] });
  assert.equal(bare.waveUnit, 'pixel');
  assert.deepEqual(Array.from(bare.wave), [1, 2, 3]);
  assert.throws(() => itemFromScript({ kind: 'frame', width: 2, height: 2, data: [1] }), /width × height/);
  assert.ok(nameMatches('star-01.FITS', 'star*.fits'));
  assert.ok(!nameMatches('arc-01.fits', 'star*'));
  assert.ok(keywordMatches(s, 'OBJECT', 'vega|altair'));
  assert.equal(toCSV([{ a: 1, b: 'x,y' }, { c: 2 }]), 'a,b,c\n1,"x,y",\n,,2\n');
  assert.equal(outputName({ name: 'a.fits.gz', suffix: '-sky' }, '_1d'), 'a_1d-sky.fits');
  assert.equal(outputFolderError('Batch 2'), '');
  assert.match(outputFolderError('Results'), /must begin with “Batch”/);
  assert.match(outputFolderError('Script/x', 'Script'), /can’t have/);
});

test('scripts: the worker source, error lines, examples, and tables as text', async () => {
  const src = workerSource('const x = 1;\nthrow new Error("boom");');
  assert.match(src, /var mira = \{/);
  assert.match(src, /Object\.freeze\(mira\)/);
  const before = src.split('\n').findIndex((l) => l.startsWith('const x = 1;'));
  assert.equal(scriptLine(`Error: boom\n    at blob:http://localhost/abc:${before + 2}:7`), 2);
  assert.equal(scriptLine('no line here'), null);
  for (const [k, ex] of Object.entries(SCRIPT_EXAMPLES)) {
    assert.doesNotThrow(() => new Function(`return (async () => {\n${ex.code}\n});`), k);
  }
  assert.equal(tableText([{ a: 1, b: 'x\ty' }, { a: 2 }]), 'a\tb\n1\tx y\n2\t');
  // Every step a script can run is listed with its settings
  for (const [op, d] of Object.entries(BATCH_STEPS)) {
    assert.ok(d.label && d.group && d.hint && ['frame', 'spectrum', 'any'].includes(d.kind), op);
    assert.deepEqual(Object.keys(newStep(op).params), d.params.map((q) => q.key));
  }
});

test('the server makes a batch’s files only in a Batch or Script folder beside files it served', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-batch-'));
  const served = new Set([root]);
  const fits = Buffer.from(itemBytes(lineSpectrum()));
  const r = await createLocalFile(path.join(root, 'Batch', 'a.fits'), fits, { served });
  assert.equal(r.bytes, fits.length);
  assert.ok(fs.existsSync(path.join(root, 'Batch', 'a.fits')));
  await createLocalFile(path.join(root, 'Script 2', 'log.txt'), Buffer.from('hello\n'), { served });
  await assert.rejects(createLocalFile(path.join(root, 'Batch', 'a.fits'), fits, { served }), /already there/);
  await assert.rejects(createLocalFile(path.join(root, 'Other', 'a.fits'), fits, { served }), /Batch or Script/);
  await assert.rejects(createLocalFile(path.join(root, 'Batch', 'a.exe'), fits, { served }), /Only FITS files, CSV tables and text files/);
  await assert.rejects(createLocalFile(path.join(root, 'Batch', 'b.fits'), Buffer.from('not fits'), { served }), /not a FITS file/);
  await assert.rejects(createLocalFile(path.join(root, 'Batch', 't.csv'), Buffer.from([0, 1, 2]), { served }), /not a text file/);
  await assert.rejects(createLocalFile(path.join(path.dirname(root), 'Batch', 'never.fits'), fits, { served }), /beside files/);
  await createLocalFile(path.join(root, 'sub', 'Batch', 'a.fits'), fits, { served }).catch((e) => assert.match(e.message, /no longer there/));
  await assert.rejects(createLocalFile('Batch/a.fits', fits, { served }), /full paths/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the server makes FITS files in Masters, Calibrated and Combined folders, inside or above a folder it served', async () => {
  const os = await import('node:os'), fsp = await import('node:fs/promises');
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'spec-made-'));
  const night = path.join(root, 'M51');
  await fsp.mkdir(night);
  const served = new Set([night]);
  const fits = Buffer.alloc(2880, 0x20); fits.write('SIMPLE  =                    T', 0, 'latin1');
  await createLocalFile(path.join(night, 'Combined', 'a-stack3-mean.fits'), fits, { served });
  await createLocalFile(path.join(root, 'Masters', 'bias_1x1_10x10.fits'), fits, { served }); // above the folder served
  await createLocalFile(path.join(night, 'Calibrated', 'a.fits'), fits, { served });
  await assert.rejects(createLocalFile(path.join(night, 'Combined', 'log.txt'), Buffer.from('x'), { served }), /Only FITS files/);
  await assert.rejects(createLocalFile(path.join(night, 'Combined', 'a-stack3-mean.fits'), fits, { served }), /already there/);
  await assert.rejects(createLocalFile(path.join(path.dirname(root), 'elsewhere', 'Masters', 'x.fits'), fits, { served }), /beside files/);
  await fsp.rm(root, { recursive: true, force: true });
});

// Live processing (from Mira MX): watching a folder for new files
test('Watching a folder: a FITS file is complete only when every HDU’s header and data are there', async () => {
  const { fitsComplete, isPlainFits } = await import('../js/file-watch.js');
  const card = (k, v) => (k.padEnd(8) + (v === undefined ? '' : '= ' + String(v).padStart(20))).padEnd(80);
  const header = (cards) => { let t = cards.map(([k, v]) => card(k, v)).join('') + 'END'.padEnd(80); while (t.length % 2880) t += ' '; return new TextEncoder().encode(t); };
  const pad = (n) => Math.ceil(n / 2880) * 2880;
  const blob = (...parts) => new Blob(parts);
  const prim = header([['SIMPLE', 'T'], ['BITPIX', 16], ['NAXIS', 2], ['NAXIS1', 100], ['NAXIS2', 50], ['EXTEND', 'T']]);
  const data = new Uint8Array(pad(100 * 50 * 2));
  assert.equal((await fitsComplete(blob(prim, data))).complete, true);
  // The data cut short, or the header itself
  let r = await fitsComplete(blob(prim, data.subarray(0, 4000)));
  assert.equal(r.complete, false); assert.match(r.why, /data are still being written/);
  assert.equal((await fitsComplete(blob(prim.subarray(0, 1000)))).complete, false);
  // A binary-table extension with a heap (PCOUNT): complete only with all of it
  const ext = header([['XTENSION', "'BINTABLE'"], ['BITPIX', 8], ['NAXIS', 2], ['NAXIS1', 24], ['NAXIS2', 400], ['PCOUNT', 5000], ['GCOUNT', 1], ['TFIELDS', 1]]);
  const extData = new Uint8Array(pad(24 * 400 + 5000));
  r = await fitsComplete(blob(prim, data, ext, extData));
  assert.equal(r.complete, true); assert.equal(r.hdus, 2);
  r = await fitsComplete(blob(prim, data, ext, extData.subarray(0, 24 * 400)));
  assert.equal(r.complete, false); assert.match(r.why, /HDU 2/);
  // The next HDU's header begun but not finished; padding with zeros after the last HDU; the last block not padded out
  assert.equal((await fitsComplete(blob(prim, data, ext.subarray(0, 1600)))).complete, false);
  assert.equal((await fitsComplete(blob(prim, data, new Uint8Array(2880)))).complete, true);
  assert.equal((await fitsComplete(blob(prim, data.subarray(0, 100 * 50 * 2)))).complete, true);
  assert.equal((await fitsComplete(blob(new TextEncoder().encode('not a FITS file'.padEnd(2880))))).complete, false);
  assert.ok(isPlainFits('a.fits') && isPlainFits('b.FTS') && isPlainFits('c.fits.fz') && !isPlainFits('d.fits.gz') && !isPlainFits('e.tif'));
});

test('Watching a folder: a new file is taken once it stays unchanged; files already there are left alone', async () => {
  const { createWatcher, fileReady } = await import('../js/file-watch.js');
  let t = 0;
  const w = createWatcher({ settle: 3000, maxTries: 3, now: () => t });
  w.skip([{ name: 'old.fits', size: 10, mtime: 1 }]);
  assert.deepEqual(w.poll([{ name: 'old.fits', size: 10, mtime: 1 }, { name: 'new.fits', size: 100, mtime: 5 }]), []);
  t = 2000; assert.deepEqual(w.poll([{ name: 'old.fits', size: 10, mtime: 1 }, { name: 'new.fits', size: 200, mtime: 6 }]), []); // still growing
  t = 4000; assert.deepEqual(w.poll([{ name: 'new.fits', size: 200, mtime: 6 }]), []);   // unchanged only 2 s
  t = 5100; assert.deepEqual(w.poll([{ name: 'new.fits', size: 200, mtime: 6 }]), ['new.fits']);
  // Not ready yet (still open, or incomplete): wait again; after maxTries, set aside
  assert.equal(w.later('new.fits', 'still open'), false);
  t = 6000; assert.deepEqual(w.poll([{ name: 'new.fits', size: 200, mtime: 6 }]), []);
  t = 8200; assert.deepEqual(w.poll([{ name: 'new.fits', size: 200, mtime: 6 }]), ['new.fits']);
  w.done('new.fits');
  assert.deepEqual(w.counts(), { waiting: 0, done: 2, failed: 0 });
  // The same name saved over: watched again
  t = 9000; w.poll([{ name: 'new.fits', size: 300, mtime: 9 }]);
  assert.equal(w.state('new.fits'), 'waiting');
  w.later('new.fits', 'x'); w.later('new.fits', 'x');
  assert.equal(w.later('new.fits', 'x'), true); assert.equal(w.state('new.fits'), 'failed');
  // fileReady: busy (Windows) holds a file back; a TIFF has no completeness check
  assert.deepEqual(await fileReady({ name: 'a.tif', file: new Blob(['x']) }, { busy: async () => ({ busy: true }) }), { ready: false, why: 'another program still has it open' });
  assert.deepEqual(await fileReady({ name: 'a.tif', file: new Blob(['x']) }, { busy: async () => ({ busy: false }) }), { ready: true });
});

test('Watching a folder: the server tells whether a file is still open elsewhere, on Windows only', async () => {
  const { fileBusy } = await import('../server.js');
  assert.deepEqual(await fileBusy('/x.fits', { platform: 'linux' }), { busy: false, known: false });
  const err = (code) => Object.assign(new Error(code), { code });
  const fsOpen = (fail) => ({ open: async () => { if (fail) throw err(fail); return { close: async () => {} }; }, access: async () => {} });
  assert.deepEqual(await fileBusy('C:/x.fits', { platform: 'win32', fsApi: fsOpen(null) }), { busy: false, known: true });
  assert.deepEqual(await fileBusy('C:/x.fits', { platform: 'win32', fsApi: fsOpen('EBUSY') }), { busy: true, known: true });
  assert.deepEqual(await fileBusy('C:/x.fits', { platform: 'win32', fsApi: fsOpen('EPERM') }), { busy: true, known: true });
  // A read-only file can't be opened for writing either: then it can't be told
  const ro = { open: async () => { throw err('EPERM'); }, access: async () => { throw err('EACCES'); } };
  assert.deepEqual(await fileBusy('C:/x.fits', { platform: 'win32', fsApi: ro }), { busy: false, known: false });
});

test('Batch: a pipeline runs on files as they arrive (an async source: Live processing)', async () => {
  const p = defaultPipeline();
  p.steps = [newStep('smooth')];
  let n = 0;
  async function* arriving() { for (const v of ['a', 'b', 'c']) { await new Promise((r) => setTimeout(r, 5)); yield { name: `${v}.fits`, read: async () => ({ ...lineSpectrum([['OBJECT', v, '']]), name: `${v}.fits` }) }; } }
  const res = await runPipeline(p, arriving(), { write: async (x) => x, log: () => {}, progress: (i, total) => { assert.equal(total, null); n++; } });
  assert.equal(res.done, 3); assert.equal(n, 3);
  p.input.watch = true;
  const { parsePipeline, formatPipeline } = await import('../js/batch.js');
  assert.equal(parsePipeline(formatPipeline(p)).pipeline.input.watch, true);
});

test('Live processing in a script: mira.watch gives each new file to the function, goes on after an error, and a watching batch makes such a script', async () => {
  // The worker's prelude run here with a stand-in for the window's answers
  const posted = [];
  let polls = 0, stopped = false;
  const answers = {
    watchStart: () => true,
    watchPoll: () => (stopped ? null : ++polls === 1 ? ['a.fits', 'bad.fits'] : polls === 2 ? ['c.fits'] : []),
    read: ([name]) => ({ kind: 'spectrum', name, header: {} }),
    watchDone: () => true,
  };
  const self = {
    postMessage(m) {
      posted.push(m);
      if (m.type === 'call') setTimeout(() => self.onmessage({ data: stopped ? { type: 'reply', id: m.id, error: 'Stopped' } : { type: 'reply', id: m.id, result: answers[m.name](m.args) } }), 0);
    },
  };
  const seen = [];
  const code = `await mira.watch('*.fits', async (s, name) => { if (name === 'bad.fits') throw new Error('no lines'); seen.push(s.name); }, { interval: 250 });`;
  const run = new Function('self', 'seen', `${workerSource(code)}`);
  run(self, seen);
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual(seen, ['a.fits', 'c.fits']);
  const calls = posted.filter((m) => m.type === 'call');
  assert.deepEqual(calls[0].args, ['*.fits', { settle: undefined, existing: false }]);
  assert.deepEqual(calls.filter((m) => m.name === 'watchDone').map((m) => m.args), [['a.fits', true], ['bad.fits', false], ['c.fits', true]]);
  assert.ok(posted.some((m) => m.type === 'print' && m.kind === 'error' && /bad\.fits: no lines/.test(m.text)));
  assert.ok(!posted.some((m) => m.type === 'done' || m.type === 'error'), 'the watch goes on until Stop');
  stopped = true; // (Stop: here the next call fails, which ends the loop)
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(posted.some((m) => m.type === 'error' && /Stopped/.test(m.message)));
  // A watching batch made into a script: mira.watch, its files left out, Only if returns
  const p = defaultPipeline();
  p.name = 'Live';
  p.steps = [newStep('extract'), newStep('wavelength', { from: 'arc', arc: 'arc.fits' }), newStep('stats'), newStep('save')];
  p.input = { pattern: '*.fit*', keyword: 'IMAGETYP', value: 'object', watch: true };
  const js = pipelineToScript(p);
  assert.match(js, /await mira\.watch\("\*\.fit\*", async \(item, name\) => \{/);
  assert.match(js, /if \(\["arc\.fits"\]\.includes\(name\)\) return;/);
  assert.match(js, /\) return;\n/);
  assert.doesNotMatch(js, /mira\.files|continue;|const tables/);
  assert.match(js, /await mira\.writeTable\("[a-z]+-" \+ name\.replace/);
  assert.doesNotThrow(() => new Function(`return (async () => {\n${js}\n});`));
  // The sample batch opens with Live processing checked
  const sample = parsePipeline(fs.readFileSync(fileURLToPath(new URL('../samples/watch-extract.mirabatch', import.meta.url)), 'utf8'));
  assert.equal(sample.pipeline.input.watch, true);
  assert.deepEqual(sample.warnings, []);
  assert.deepEqual(pipelineProblems(sample.pipeline), []);
});
