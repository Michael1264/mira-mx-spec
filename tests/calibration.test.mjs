// The Frame calibration window's engine (calibration.js), ported with Mira MX's own tests.
// Those test imaging frames, so they normalize flats to 1 at the center (flatNorm 'center');
// the last test checks Mira MX Spec's normalization along the dispersion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFITS, readImagePlane } from '../js/fits-parser.js';
import { writeFITS } from '../js/fits-writer.js';
import * as VAR from '../js/variance.js';
import * as IC from '../js/image-combine.js';

const mb = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gaussOf = (seed) => { const r = mb(seed); return () => { let s = 0; for (let i = 0; i < 12; i++) s += r(); return s - 6; }; };

// A small simulated night for the shutter and fringe tests: files in memory, read and written through io
function calNight() {
  const files = new Map();
  const io = {
    open: async (f) => { const { openImageFile } = await import('../js/image-combine.js'); const blob = new Blob([files.get(f.path)]); const { hdus } = await openImageFile(blob); return { blob, hdus, hdu: hdus[0] }; },
    create: async (p) => { const chunks = []; return { write: async (b) => { chunks.push(b.slice()); }, close: async () => { files.set(p, new Uint8Array(await new Blob(chunks).arrayBuffer())); } }; },
  };
  const add = (path, data, W, H, cards) => files.set(path, new Uint8Array(writeFITS({ data, axes: [W, H], bitpix: -32, cards })));
  const read = (path) => { const buf = files.get(path).buffer.slice(0); const f = parseFITS(buf); return { data: readImagePlane(buf, f.hdus[0]).data, header: f.hdus[0].header }; };
  const list = () => [...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) }));
  return { files, io, add, read, list };
}


// ------------------------------------------------------------ Image calibration
const CAL_W = 48, CAL_H = 36;

function makeCalNight({ seed = 3 } = {}) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const bias = (x, y) => 500 + 0.5 * x + (y % 2) * 3;
  const darkRate = (x, y) => (x === 7 ? 20 : 0.2); // ADU/s, a hot column
  const P = (x, y) => (0.9 + 0.2 * x / CAL_W) * (((x * 7 + y * 13) % 5) === 0 ? 0.95 : 1); // pixel response
  const Lsky = (x, y) => 1 + 0.15 * (y / CAL_H - 0.5);   // true illumination (twilight and night sky)
  const Llamp = (x, y) => 1 + 0.25 * (x / CAL_W - 0.5);  // the dome lamp's wrong illumination
  const files = new Map();
  const add = (path, type, { exptime = 0, filter = 'V', value, temp = -10 }) => {
    const data = new Float32Array(CAL_W * CAL_H);
    for (let y = 0; y < CAL_H; y++) for (let x = 0; x < CAL_W; x++) data[y * CAL_W + x] = value(x, y) + 3 * gauss();
    const cards = [['IMAGETYP', type], ['EXPTIME', exptime], ['FILTER', filter], ['XBINNING', 1], ['YBINNING', 1], ['CCD-TEMP', temp], ['OBJECT', path]];
    files.set(path, new Uint8Array(writeFITS({ data, axes: [CAL_W, CAL_H], bitpix: -32, cards })));
  };
  for (let i = 0; i < 7; i++) add(`Calibration/bias${i}.fits`, 'Bias Frame', { value: bias });
  for (let i = 0; i < 7; i++) add(`Calibration/dark60_${i}.fits`, 'Dark Frame', { exptime: 60, value: (x, y) => bias(x, y) + 60 * darkRate(x, y) });
  for (let i = 0; i < 5; i++) add(`Calibration/dome${i}.fits`, 'Dome Flat', { exptime: 2, value: (x, y) => bias(x, y) + 2 * darkRate(x, y) + 20000 * P(x, y) * Llamp(x, y) });
  const twi = [1, 2, 4, 8, 16];
  for (let i = 0; i < 5; i++) add(`Calibration/twi${i}.fits`, 'Sky Flat', { exptime: twi[i], value: (x, y) => bias(x, y) + twi[i] * darkRate(x, y) + (30000 / (i + 1)) * P(x, y) * Lsky(x, y) });
  const S = 1000;
  const light = (t) => (x, y) => bias(x, y) + t * darkRate(x, y) + S * P(x, y) * Lsky(x, y);
  add('M51/m51_1.fits', 'Light Frame', { exptime: 60, value: light(60) });
  add('M51/m51_2.fits', 'Light Frame', { exptime: 60, value: light(60) });
  add('M51/m51_short.fits', 'Light Frame', { exptime: 30, value: light(30) });
  // A second target whose own flats (taken after a filter change) are in its folder
  for (let i = 0; i < 5; i++) add(`NGC7000/flat${i}.fits`, 'Flat Field', { exptime: 60, filter: 'R', value: (x, y) => bias(x, y) + 60 * darkRate(x, y) + 15000 * P(x, y) * Lsky(x, y) });
  add('NGC7000/ngc_1.fits', 'Light Frame', { exptime: 60, filter: 'R', value: light(60) });
  return { files, truth: { bias, darkRate, P, Lsky, Llamp, S } };
}

async function calibrateNight(flatMethod, files = makeCalNight().files, extra = {}) {
  const { scanFrames, assignRoles, planCalibration, runCalibration } = await import('../js/calibration.js');
  const { openImageFile } = await import('../js/image-combine.js');
  const io = {
    open: async (f) => { const blob = new Blob([files.get(f.path)]); const { hdus } = await openImageFile(blob); return { blob, hdu: hdus[0] }; },
    create: async (p) => {
      if (files.has(p)) throw new Error(`${p} is already there`);
      const chunks = [];
      return { write: async (b) => { chunks.push(b.slice()); }, close: async () => { files.set(p, new Uint8Array(await new Blob(chunks).arrayBuffer())); } };
    },
  };
  const scan = async () => (await scanFrames([...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) })))).frames;
  const plan = planCalibration(assignRoles(await scan(), {}), { flatMethod });
  const result = await runCalibration(plan, io, { flatNorm: 'center', smooth: 12, ...extra });
  const stats = (p) => {
    const buf = files.get(p).buffer.slice(0);
    const img = readImagePlane(buf, parseFITS(buf).hdus[0]);
    const band = (y0, y1, x0, x1) => { let a = 0, k = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { a += img.data[y * CAL_W + x]; k++; } return a / k; };
    let s = 0, s2 = 0, n = 0;
    for (const v of img.data) { s += v; s2 += v * v; n++; }
    return { mean: s / n, sd: Math.sqrt(s2 / n - (s / n) ** 2), tb: band(CAL_H - 6, CAL_H, 0, CAL_W) / band(0, 6, 0, CAL_W), rl: band(0, CAL_H, CAL_W - 8, CAL_W) / band(0, CAL_H, 0, 8), hot: band(0, CAL_H, 7, 8) / band(0, CAL_H, 9, 10), header: parseFITS(buf).hdus[0].header };
  };
  return { plan, result, stats, files, io, scan };
}

test('Image calibration: frame roles, folders and master names', async () => {
  const { guessRole, frameInfo, commonDir, isAncestorOrSelf, calibratedName, masterName, sameExposure, smoothByBlocks } = await import('../js/calibration.js');
  assert.equal(guessRole('Bias Frame'), 'bias');
  assert.equal(guessRole('ZERO'), 'bias');
  assert.equal(guessRole('Dark Frame'), 'dark');
  assert.equal(guessRole('Flat Field'), 'flat');
  assert.equal(guessRole('DOMEFLAT'), 'pixel');
  assert.equal(guessRole('SKYFLAT'), 'illum');
  assert.equal(guessRole('Twilight Flat'), 'illum');
  assert.equal(guessRole('Light Frame'), 'light');
  assert.equal(guessRole('OBJECT'), 'light');
  assert.equal(guessRole('EXPOSE'), 'light');
  assert.equal(guessRole('Master Dark'), 'skip');
  assert.equal(guessRole(''), 'light');
  const buf = writeFITS({ data: new Float32Array(12), axes: [4, 3], cards: [['CCDSUM', '2 2'], ['FILTER', 'V '], ['EXPOSURE', 30], ['CCD-TEMP', -20]] });
  const hdu = parseFITS(buf).hdus[0];
  assert.deepEqual(frameInfo(hdu.header, hdu), { width: 4, height: 3, xbin: 2, ybin: 2, filter: 'V', exptime: 30, temp: -20, master: null, typeKind: null, mask: false, biasSubtracted: false });
  // Masters: MASTTYPE first (FLATMETH tells a two-step flat), then MIRAMAST (before MASTTYPE), an IMAGETYP naming a master (other programs), or a calibration IMAGETYP with NCOMBINE over 1
  const { masterOf, masterKindOf } = await import('../js/calibration.js');
  const hdr = (cards) => parseFITS(writeFITS({ data: new Float32Array(4), axes: [2, 2], cards })).hdus[0].header;
  assert.deepEqual(masterOf(hdr([['IMAGETYP', 'Flat Field'], ['MASTTYPE', 'Flat'], ['FLATMETH', 'one-step']])), { master: 'flat', typeKind: 'flat' });
  assert.equal(masterOf(hdr([['IMAGETYP', 'DOMEFLAT'], ['MASTTYPE', 'Flat'], ['FLATMETH', 'two-step']])).master, 'flat2');
  assert.equal(masterOf(hdr([['IMAGETYP', 'Flat Field'], ['MASTTYPE', 'Shutter Map']])).master, 'shutter');
  assert.equal(masterOf(hdr([['IMAGETYP', 'Light Frame'], ['MASTTYPE', 'Fringe Map']])).master, 'fringe');
  assert.equal(masterOf(hdr([['IMAGETYP', 'Master Fringe'], ['MIRAMAST', 'fringe']])).master, 'fringe');
  assert.equal(masterOf(hdr([['IMAGETYP', 'Master Dark']])).master, 'dark');
  assert.equal(masterOf(hdr([['IMAGETYP', 'Master Illumination Flat']])).master, 'illum');
  assert.equal(masterOf(hdr([['IMAGETYP', 'Bias Frame'], ['NCOMBINE', 20]])).master, 'bias');
  assert.deepEqual(masterOf(hdr([['IMAGETYP', 'Bias Frame'], ['NCOMBINE', 1]])), { master: null, typeKind: 'bias' });
  assert.equal(masterOf(hdr([['IMAGETYP', 'Light Frame'], ['NCOMBINE', 12]])).master, null); // a stack of lights is not a master
  assert.equal(masterKindOf('master pixel flat'), 'pixel');
  assert.equal(masterKindOf('Pixel Mask'), null);
  assert.equal(commonDir('Night/Cal', 'Night/M51/late'), 'Night');
  assert.equal(commonDir('A', 'B'), '');
  assert.ok(isAncestorOrSelf('', 'x/y') && isAncestorOrSelf('x', 'x/y') && !isAncestorOrSelf('x/y', 'x') && !isAncestorOrSelf('x', 'xy'));
  assert.equal(calibratedName('m51.fits.fz'), 'm51.fits');
  assert.equal(calibratedName('m51.fts.gz'), 'm51.fits');
  assert.equal(masterName('dark', { exptime: 60, xbin: 1, ybin: 1, width: 10, height: 8 }), 'dark_60s_1x1_10x8.fits');
  assert.equal(masterName('flat', { filter: "Johnson V", xbin: 2, ybin: 2, width: 10, height: 8 }), 'flat_Johnson_V_2x2_10x8.fits');
  assert.ok(sameExposure(60, 60.2) && !sameExposure(60, 61) && !sameExposure(undefined, 1));
  // Smoothing keeps a gradient to the edges and ignores small defects
  const g = new Float32Array(64 * 48).map((_, i) => 1 + 0.001 * (i % 64) + ((i % 97) === 0 ? 5 : 0));
  const sm = smoothByBlocks(g, 64, 48, 16);
  assert.ok(Math.abs(sm[0] - 1) < 0.002 && Math.abs(sm[63] - 1.063) < 0.002, `${sm[0]} ${sm[63]}`);
});

test('Image calibration: a simulated night, one-step flats, nearest masters, scaled darks', async () => {
  const { plan, result, stats, files, io, scan } = await calibrateNight('one');
  const { planCalibration, assignRoles, runCalibration } = await import('../js/calibration.js');
  // Calibration frames in their own folder: masters at the top; a target's own flats: masters in its folder
  assert.deepEqual(plan.masters.map((m) => m.path), ['Masters/bias_1x1_48x36.fits', 'Masters/dark_60s_1x1_48x36.fits', 'Masters/flat_V_1x1_48x36.fits', 'NGC7000/Masters/flat_R_1x1_48x36.fits']);
  assert.equal(plan.masters[2].role, 'illum'); // no plain V flats: the twilight flats, which have the true illumination
  const short = plan.lights.find((l) => l.path === 'M51/m51_short.fits');
  assert.equal(short.dark.factor, 0.5);
  assert.deepEqual(result.failed, []);
  assert.equal(result.calibrated.length, 4);
  for (const p of result.calibrated) {
    const s = stats(p);
    assert.ok(Math.abs(s.mean - 986.6) < 3, `${p} mean ${s.mean}`);
    assert.ok(s.sd < 4, `${p} noise ${s.sd}`); // the read noise (3) and little more: the patterns are gone
    assert.ok(Math.abs(s.tb - 1) < 0.003 && Math.abs(s.rl - 1) < 0.003 && Math.abs(s.hot - 1) < 0.005, `${p} ${s.tb} ${s.rl} ${s.hot}`);
  }
  const h = stats('M51/Calibrated/m51_short.fits').header;
  assert.equal(h.get('CALSTAT'), 'BDF');
  // its letters spelled out in one COMMENT after it, as Mira MX writes it
  const ci = h.cards.findIndex((c) => c.keyword === 'CALSTAT');
  assert.equal(h.cards[ci + 1].keyword, 'COMMENT');
  assert.match(h.cards[ci + 1].comment, /^CALSTAT: O overscan, B bias, D dark, S shutter, F flat, R fringe, M mask$/);
  assert.equal(h.cards.filter((c) => /^CALSTAT:/.test(c.comment ?? '')).length, 1);
  assert.equal(h.get('BITPIX'), -32);
  assert.match(h.toString(), /dark subtracted x 0.5000: Masters\/dark_60s/);
  const m = parseFITS(files.get('Masters/dark_60s_1x1_48x36.fits').buffer.slice(0)).hdus[0].header;
  assert.equal(m.get('MASTTYPE'), 'Dark');
  assert.equal(m.get('IMAGETYP'), parseFITS(files.get(plan.masters[1].frames[0].path).buffer.slice(0)).hdus[0].header.get('IMAGETYP')); // the frames' own
  assert.equal(m.get('MIRAMAST'), undefined);
  assert.equal(m.get('MIRABSUB'), true);
  assert.equal(m.get('NCOMBINE'), 7);
  // Again: the masters made are found and reused; existing results are not replaced
  const again = planCalibration(assignRoles(await scan(), {}), { flatMethod: 'one' });
  assert.equal(again.masters.length, 0);
  assert.equal(again.lights.find((l) => l.path === 'M51/m51_1.fits').flat.path, 'Masters/flat_V_1x1_48x36.fits');
  assert.equal(again.lights.length, 4); // the calibrated images are not lights to calibrate
  const r2 = await runCalibration(again, io, { flatNorm: 'center',});
  assert.equal(r2.calibrated.length, 0);
  assert.equal(r2.failed.length, 4);
});

test('Image calibration: two-step flats remove the dome lamp’s illumination', async () => {
  const { plan, result, stats } = await calibrateNight('two');
  assert.deepEqual(plan.masters.map((m) => m.kind), ['bias', 'dark', 'pixel', 'pixel', 'illum', 'flat2']);
  assert.ok(plan.notes.some((n) => /No illumination .* filter R/.test(n)));
  assert.equal(plan.lights[0].flat.path, 'Masters/flat2_V_1x1_48x36.fits');
  assert.deepEqual(result.failed, []);
  const s = stats('M51/Calibrated/m51_1.fits');
  assert.ok(Math.abs(s.tb - 1) < 0.003 && Math.abs(s.rl - 1) < 0.003, `${s.tb} ${s.rl}`);
  assert.ok(s.sd < 4.5, `noise ${s.sd}`);
  // The pixel flat alone would leave the lamp's 25% left-to-right pattern
  const { files } = makeCalNight();
  for (const p of [...files.keys()]) if (/twi/.test(p)) files.delete(p);
  const alone = await calibrateNight('two', files);
  assert.ok(alone.stats('M51/Calibrated/m51_1.fits').rl < 0.85);
});

test('Image calibration: overscan subtracted and trimmed (BIASSEC, TRIMSEC, DATASEC)', async () => {
  const { parseSection, sectionText, overscanOf, fitAlong, cubicSpline, overscanSource, scanFrames, assignRoles, withOverscan, planCalibration, runCalibration } = await import('../js/calibration.js');
  const { openImageFile } = await import('../js/image-combine.js');
  assert.deepEqual(parseSection('[2049:2080, 1:2048]'), { x0: 2048, x1: 2079, y0: 0, y1: 2047 });
  assert.deepEqual(parseSection('[80:49,1:10]'), { x0: 48, x1: 79, y0: 0, y1: 9 });
  assert.equal(parseSection('2049:2080,1:2048'), null);
  assert.equal(parseSection('[0:10,1:5]'), null);
  assert.equal(sectionText({ x0: 0, x1: 47, y0: 1, y1: 35 }), '[1:48,2:36]');
  const f = fitAlong([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 3, 5, 7, 9, 500, 13, 15, 17, 19], 2); // a line with one bad point
  assert.ok(Math.abs(f(10) - 21) < 1e-6);
  const sp = cubicSpline([0, 1, 2, 3], [0, 1, 4, 9]);
  assert.equal(sp(2), 4);
  assert.ok(Math.abs(sp(1.5) - 2.25) < 0.1);
  assert.ok(Math.abs(sp(4) - sp(3) - (sp(3) - sp(2.999)) / 0.001) < 0.01); // carried on straight past the last knot
  // A fitted overscan adds almost no noise: the subtracted level is smooth, not the overscan's own pixels
  {
    const w = 40, h = 200;
    const img = new Float32Array(w * h).map((_, i) => 1000 + 10 * ((i / w | 0) / h) + 5 * Math.sqrt(-2 * Math.log(Math.random() + 1e-12)) * Math.cos(2 * Math.PI * Math.random()));
    const src = { width: w, height: h, read: async (a, b) => img.slice(a * w, b * w) };
    const osd = { bias: { x0: 30, x1: 39, y0: 0, y1: h - 1 }, trim: { x0: 0, x1: 29, y0: 0, y1: h - 1 }, lines: 'rows' };
    const rowNoise = async (mode) => {
      const out = await overscanSource(src, { ...osd, mode }, { order: 2, pieces: 3 }).read(0, h);
      // the spread of the row means (stripes) after the subtraction
      const means = Array.from({ length: h }, (_, y) => out.slice(y * 30, y * 30 + 30).reduce((t, v) => t + v, 0) / 30);
      const m = means.reduce((t, v) => t + v, 0) / h;
      return { sd: Math.sqrt(means.reduce((t, v) => t + (v - m) ** 2, 0) / h), level: m };
    };
    const poly = await rowNoise('poly'), spline = await rowNoise('spline'), median = await rowNoise('median');
    assert.ok(poly.sd < 1.3 && spline.sd < 1.3, `stripes ${poly.sd} ${spline.sd}`); // 5/√30 = 0.9 from the image's own noise
    assert.ok(median.sd > 2.5, `a single level leaves the drift ${median.sd}`); // the 10 ADU drift along the rows stays
  }

  // Raw frames 56 × 36: data in columns 1–48, overscan in 49–56. Each frame has its own bias
  // offset and a bias that drifts along the rows, in the data and the overscan alike.
  const RW = 56, H = 36, DW = 48;
  let seed = 11;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const files = new Map();
  let n = 0;
  const add = (path, type, exptime, signal) => {
    const offset = 480 + 40 * rnd();
    const data = new Float32Array(RW * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < RW; x++) {
      const bias = offset + 6 * Math.sin(y / 5) + (x < DW ? 0.3 * x : 0);
      data[y * RW + x] = bias + (x < DW ? signal(x, y) : 0) + 2 * gauss();
    }
    const cards = [['IMAGETYP', type], ['EXPTIME', exptime], ['FILTER', 'V'], ['BIASSEC', '[49:56,1:36]'], ['DATASEC', '[1:48,1:36]'], ['TRIMSEC', '[3:48,2:36]'], ['CRPIX1', 20], ['CRPIX2', 15], ['CTYPE1', 'RA---TAN'], ['CTYPE2', 'DEC--TAN']];
    files.set(path, new Uint8Array(writeFITS({ data, axes: [RW, H], bitpix: -32, cards })));
    n++;
  };
  const P = (x, y) => 0.9 + 0.2 * x / DW;
  for (let i = 0; i < 9; i++) add(`Cal/bias${i}.fits`, 'Bias Frame', 0, () => 0);
  for (let i = 0; i < 7; i++) add(`Cal/dark${i}.fits`, 'Dark Frame', 60, () => 12);
  for (let i = 0; i < 7; i++) add(`Cal/flat${i}.fits`, 'Flat Field', 5, (x, y) => 1 + 20000 * P(x, y));
  for (let i = 0; i < 3; i++) add(`M51/m51_${i}.fits`, 'Light Frame', 60, (x, y) => 12 + 800 * P(x, y));
  const io = {
    open: async (fr) => { const blob = new Blob([files.get(fr.path)]); const { hdus } = await openImageFile(blob); return { blob, hdu: hdus[0] }; },
    create: async (p) => { const chunks = []; return { write: async (b) => { chunks.push(b.slice()); }, close: async () => { files.set(p, new Uint8Array(await new Blob(chunks).arrayBuffer())); } }; },
  };
  const { frames } = await scanFrames([...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) })));
  const os = overscanOf(frames[0].header, RW, H, { mode: 'median' });
  assert.deepEqual(os.bias, { x0: 48, x1: 55, y0: 0, y1: 35 });
  assert.equal(os.lines, 'rows');
  assert.deepEqual(os.trim, { x0: 2, x1: 47, y0: 1, y1: 35 });
  assert.equal(overscanOf(frames[0].header, RW, H, { mode: 'none' }), null);
  assert.equal(overscanOf(frames[0].header, RW, H, { mode: 'poly', biassec: '[1:60,1:5]' }), null); // outside the image
  const spread = async (mode) => {
    for (const k of [...files.keys()]) if (/Masters|Calibrated/.test(k)) files.delete(k);
    const fr = withOverscan(assignRoles(frames, {}), { mode });
    const plan = planCalibration(fr, {});
    const r = await runCalibration(plan, io, { flatNorm: 'center', overscanOrder: 3, overscanPieces: 3 });
    assert.deepEqual(r.failed, []);
    const means = r.calibrated.map((p) => {
      const buf = files.get(p).buffer.slice(0);
      const h = parseFITS(buf).hdus[0];
      const img = readImagePlane(buf, h);
      const ok = img.data.filter(Number.isFinite);
      return { mean: ok.reduce((a, b) => a + b, 0) / ok.length, w: img.width, h: img.height, header: h.header };
    });
    return { means, plan };
  };
  // Without the overscan, each light keeps its own bias offset (the master bias has the average one)
  const none = await spread('none');
  const noneSpread = Math.max(...none.means.map((m) => m.mean)) - Math.min(...none.means.map((m) => m.mean));
  assert.equal(none.means[0].w, RW);
  for (const mode of ['mean', 'median', 'poly', 'spline']) {
    const { means, plan } = await spread(mode);
    assert.equal(plan.masters[0].path, 'Masters/bias_1x1_46x35.fits');
    const s = Math.max(...means.map((m) => m.mean)) - Math.min(...means.map((m) => m.mean));
    assert.ok(s < 0.5 && s < noneSpread / 10, `${mode}: lights agree to ${s} (without the overscan ${noneSpread})`);
    const m = means[0];
    assert.equal(m.w, 46); assert.equal(m.h, 35);
    assert.equal(m.header.get('CRPIX1'), 18);
    assert.equal(m.header.get('CRPIX2'), 14);
    assert.equal(m.header.get('BIASSEC'), undefined);
    assert.equal(m.header.get('CALSTAT'), 'OBDF');
    assert.match(m.header.toString(), /overscan \[49:56,1:36\] subtracted/);
  }
});

test('Image calibration: bad pixels repaired with a pixel mask as the last step', async () => {
  const { newMask, setBox } = await import('../js/pixmask.js');
  const m = newMask(CAL_W, CAL_H);
  m.name = 'test-bpm.fits';
  setBox(m, 20, 20, 0, CAL_H - 1);           // column 21: marked bad (it isn't), so it is replaced
  setBox(m, 30, 31, 10, 10);
  const { result, stats, plan } = await calibrateNight('two', makeCalNight().files, { mask: { mask: m, method: 'interp' } });
  assert.equal(result.failed.length, 0, result.failed.join());
  const p = plan.lights.find((l) => l.path === 'M51/m51_1.fits').out;
  const st = stats(p);
  assert.match(String(st.header.get('CALSTAT')), /BDFM$/);
  assert.equal(st.header.get('BPM'), 'test-bpm.fits');
  assert.equal(st.header.get('BPMNPIX'), CAL_H + 2);
  assert.equal(st.header.get('BPMMETH'), 'interp');
  assert.ok(st.header.cards.some((c) => c.keyword === 'HISTORY' && /bad pixels repaired with test-bpm\.fits/.test(String(c.value ?? c.raw))));
  // A mask of another size leaves the images unrepaired, with a warning
  const logs = [];
  const odd = newMask(CAL_W + 4, CAL_H);
  const r2 = await calibrateNight('one', makeCalNight().files, { mask: { mask: odd, method: 'blank' }, log: (t, k) => logs.push([t, k]) });
  assert.equal(r2.result.failed.length, 0);
  assert.ok(logs.some(([t, k]) => k === 'warn' && /doesn’t fit/.test(t)));
  const st2 = r2.stats(r2.plan.lights[0].out);
  assert.doesNotMatch(String(st2.header.get('CALSTAT')), /M/);
});

test('Image calibration: the processing log as a text file', async () => {
  const { calibrationLogText, calibrationLogName } = await import('../js/calibration.js');
  const t = (h, m, s) => new Date(2026, 10, 20, h, m, s);
  const text = calibrationLogText([
    { time: t(21, 5, 3), kind: '', msg: 'Reading the headers of the images in Night 1…' },
    { time: t(21, 5, 9), kind: 'warn', msg: 'm51_9.fits: no matching dark' },
    { time: t(21, 6, 0), kind: 'error', msg: 'm51_10.fits: not read' },
    { time: t(21, 7, 30), kind: 'ok', msg: 'Done: 4 images calibrated (12.0 s).' },
  ], { images: 'Night 1', saved: t(21, 8, 0) });
  const lines = text.split('\r\n');
  assert.equal(lines[0], 'Mira MX Spec frame calibration log');
  assert.match(lines[1], /^Saved .*2026/);
  assert.equal(lines[2], 'Images: Night 1');
  assert.equal(lines[3], '');
  assert.equal(lines[4], '21:05:03        Reading the headers of the images in Night 1…');
  assert.equal(lines[5], '21:05:09  WARN  m51_9.fits: no matching dark');
  assert.equal(lines[6], '21:06:00  ERROR m51_10.fits: not read');
  assert.equal(lines[7], '21:07:30        Done: 4 images calibrated (12.0 s).');
  assert.ok(text.endsWith('\r\n'));
  assert.equal(calibrationLogName(t(9, 4, 0)), 'calibration-log-2026-11-20-0904.txt');
  assert.match(calibrationLogText([], {}), /Images: \(none chosen\)/);
});

test('calibration: bias frames offset to a common level before combining, so a median reduces the noise (a drifting bias level)', async () => {
  const { scanFrames, assignRoles, planCalibration, runCalibration } = await import('../js/calibration.js');
  const { openImageFile } = await import('../js/image-combine.js');
  const W = 40, H = 30, N = 9, sigma = 5;
  const r = ((a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; })(9);
  const gauss = () => { let s = 0; for (let i = 0; i < 12; i++) s += r(); return s - 6; };
  const pattern = (x, y) => 500 + 0.2 * x + (y % 2) * 2;
  const drift = [0, 30, -25, 12, -40, 22, -8, 35, -15]; // ADU: many times the noise
  const make = () => {
    const files = new Map();
    for (let i = 0; i < N; i++) {
      const data = new Float32Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = pattern(x, y) + drift[i] + sigma * gauss();
      files.set(`Cal/bias${i}.fits`, new Uint8Array(writeFITS({ data, axes: [W, H], bitpix: -32, cards: [['IMAGETYP', 'Bias Frame'], ['EXPTIME', 0]] })));
    }
    files.set('T/light.fits', new Uint8Array(writeFITS({ data: new Float32Array(W * H).fill(800), axes: [W, H], bitpix: -32, cards: [['IMAGETYP', 'Light Frame'], ['EXPTIME', 10]] })));
    return files;
  };
  const master = async (normBias) => {
    const files = make();
    const io = {
      open: async (f) => { const blob = new Blob([files.get(f.path)]); const { hdus } = await openImageFile(blob); return { blob, hdu: hdus[0] }; },
      create: async (p) => { const chunks = []; return { write: async (b) => { chunks.push(b.slice()); }, close: async () => { files.set(p, new Uint8Array(await new Blob(chunks).arrayBuffer())); } }; },
    };
    const frames = (await scanFrames([...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) })))).frames;
    await runCalibration(planCalibration(assignRoles(frames, {}), {}), io, { flatNorm: 'center', method: 'median', normBias, variance: false, steps: ['bias'] });
    const buf = files.get([...files.keys()].find((p) => p.includes('Masters'))).buffer.slice(0);
    const d = readImagePlane(buf, parseFITS(buf).hdus[0]).data;
    const mean = drift.reduce((a, b) => a + b, 0) / N;
    let s2 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) s2 += (d[y * W + x] - pattern(x, y) - mean) ** 2;
    return Math.sqrt(s2 / (W * H));
  };
  const withOffset = await master(true), without = await master(false);
  const expected = sigma * Math.sqrt(Math.PI / 2 / N);
  assert.ok(Math.abs(withOffset / expected - 1) < 0.15, `offset: ${withOffset} vs ${expected}`);
  assert.ok(without > 2 * withOffset, `without normalization the median follows one frame's level: ${without}`);
});

test('calibration: dark optimization fits the dark scale to a light taken warmer or cooler than the darks', async () => {
  const { optimizeDarkScale, scanFrames, assignRoles, planCalibration, runCalibration } = await import('../js/calibration.js');
  const { openImageFile } = await import('../js/image-combine.js');
  const r = ((a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; })(21);
  const gauss = () => { let s = 0; for (let i = 0; i < 12; i++) s += r(); return s - 6; };
  const W = 80, H = 60;
  // Dark current per 60 s: 5 ADU with warm pixels (1% of them, 50 to 2000 ADU) and a glow in one corner
  const dc = new Float32Array(W * H).map((_, i) => { const x = i % W, y = (i / W) | 0; return 5 + 40 * Math.exp(-((x - W) ** 2 + y * y) / 400) + (r() < 0.01 ? 50 + 1950 * r() : 0); });
  // The light was taken where the dark current is 0.62 times the darks' (cooler), with sky, stars and noise
  const truthK = 0.62;
  const sky = (x, y) => 300 + 0.5 * x;
  const L = new Float32Array(W * H), D = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = (i / W) | 0;
    let star = 0;
    for (const [sx, sy, f] of [[20, 20, 3e4], [55, 40, 1e4], [40, 10, 5e4]]) star += f / (2 * Math.PI * 4) * Math.exp(-((x - sx) ** 2 + (y - sy) ** 2) / 8);
    L[i] = sky(x, y) + star + truthK * dc[i] + 4 * gauss();
    D[i] = dc[i] + 1.5 * gauss();
  }
  const opt = optimizeDarkScale(L, D, W, H);
  assert.ok(opt && Math.abs(opt.k - truthK) < 3 * opt.sigma + 0.01, JSON.stringify(opt));
  // No pattern in the dark: no factor, so the exposure ratio stays
  assert.equal(optimizeDarkScale(L, new Float32Array(W * H).map(() => 5 + 0.5 * gauss()), W, H), null);
  // In the pipeline: the light's warm pixels are removed with the optimized factor
  const files = new Map();
  const add = (path, type, t, f) => { const data = new Float32Array(W * H).map((_, i) => 500 + f(i)); files.set(path, new Uint8Array(writeFITS({ data, axes: [W, H], bitpix: -32, cards: [['IMAGETYP', type], ['EXPTIME', t]] }))); };
  for (let k = 0; k < 5; k++) add(`Cal/bias${k}.fits`, 'Bias Frame', 0, () => 2 * gauss());
  for (let k = 0; k < 5; k++) add(`Cal/dark${k}.fits`, 'Dark Frame', 60, (i) => dc[i] + 2 * gauss());
  add('T/light.fits', 'Light Frame', 60, (i) => sky(i % W, (i / W) | 0) + truthK * dc[i] + 2 * gauss());
  const io = {
    open: async (f) => { const blob = new Blob([files.get(f.path)]); const { hdus } = await openImageFile(blob); return { blob, hdu: hdus[0] }; },
    create: async (p) => { const chunks = []; return { write: async (b) => { chunks.push(b.slice()); }, close: async () => { files.set(p, new Uint8Array(await new Blob(chunks).arrayBuffer())); } }; },
  };
  const frames = (await scanFrames([...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) })))).frames;
  const logs = [];
  await runCalibration(planCalibration(assignRoles(frames, {}), {}), io, { flatNorm: 'center', darkOptimize: true, variance: false, log: (m) => logs.push(m) });
  assert.ok(logs.some((m) => /dark scaled by 0\.6[0-4]/.test(m)), logs.join('\n'));
  const buf = files.get('T/Calibrated/light.fits').buffer.slice(0);
  const C = readImagePlane(buf, parseFITS(buf).hdus[0]).data;
  let s2 = 0;
  for (let i = 0; i < W * H; i++) s2 += (C[i] - sky(i % W, (i / W) | 0)) ** 2;
  assert.ok(Math.sqrt(s2 / (W * H)) < 5, `residual rms ${Math.sqrt(s2 / (W * H))}`);
  assert.match(parseFITS(buf).hdus[0].header.cards.filter((c) => c.keyword === 'HISTORY').map((c) => c.raw).join(' '), /optimized/);
});

test('calibration: shutter map fitted from lamp shutter flats (absolute) and from flats of several exposures (relative)', async () => {
  const { fitShutterMap } = await import('../js/calibration.js');
  const W = 64, H = 48;
  const rnd = ((a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; })(31);
  const gauss = () => { let s = 0; for (let i = 0; i < 12; i++) s += rnd(); return s - 6; };
  // An iris shutter: the center open 60 ms longer than the corners, plus 20 ms everywhere
  const delta = (x, y) => 0.02 + 0.06 * (1 - (((x - W / 2) / (W / 2)) ** 2 + ((y - H / 2) / (H / 2)) ** 2) / 2);
  const P = (x, y) => 1 + 0.05 * Math.sin(x / 3) + 0.1 * (y / H);
  const frame = (t, rate, noise) => { const d = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const s = rate * P(x, y) * (t + delta(x, y)); d[y * W + x] = s + noise * Math.sqrt(s) * gauss(); } return d; };
  // Lamp: steady, 0.2 and 3 s alternated
  const lamp = [];
  for (let k = 0; k < 8; k++) for (const t of [0.2, 3]) lamp.push({ data: frame(t, 8000, 1), exptime: t, filter: 'V' });
  const a = fitShutterMap(lamp, W, H, 'lamp');
  // Per pixel (unsmoothed), the error is the photon noise of the short frames: about 1.7 ms here
  let s2 = 0, bias = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const e = a.delta[y * W + x] - delta(x, y); s2 += e * e; bias += e; }
  const rmsErr = Math.sqrt(s2 / (W * H));
  assert.ok(!a.relative && rmsErr < 0.0025 && Math.abs(bias / (W * H)) < 0.0005, `lamp: rms error ${rmsErr} s, mean ${bias / (W * H)}`);
  // Twilight: the sky fades, so each frame's level differs; only δt relative to the center is known
  const twi = [0.5, 1, 2, 4, 8, 16].map((t, k) => ({ data: frame(t, 20000 / t * (0.7 + 0.6 * rnd()), 0.5), exptime: t, filter: 'R' }));
  const b = fitShutterMap(twi, W, H, 'flats');
  // Relative to the median of the central half, as the map is
  const cen = []; for (let y = H / 4; y < 3 * H / 4; y++) for (let x = W / 4; x < 3 * W / 4; x++) cen.push(delta(x, y));
  cen.sort((p, q) => p - q);
  const c0 = cen[cen.length >> 1];
  const errs = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) errs.push(b.delta[y * W + x] - (delta(x, y) - c0));
  errs.sort((p, q) => p - q);
  const rel = Math.max(Math.abs(errs[Math.floor(0.02 * errs.length)]), Math.abs(errs[Math.floor(0.98 * errs.length)]));
  // The pattern spans 60 ms; per pixel (unsmoothed) it comes within a few ms, and the center's own extra exposure is found too
  assert.ok(b.relative && rel < 0.006, `flats: error ${rel} s`);
  assert.ok(Math.abs(b.center - c0) < 0.03, `center ${b.center} vs ${c0}`);
  // One exposure time only: no map
  assert.equal(fitShutterMap(twi.map((f) => ({ ...f, exptime: 2 })), W, H, 'flats'), null);
});

test('calibration: the shutter map, from twilight flats of several exposures, takes the iris pattern out of the flat and a short light', async () => {
  const { scanFrames, assignRoles, planCalibration, runCalibration, guessRole } = await import('../js/calibration.js');
  assert.equal(guessRole('Shutter Flat'), 'shutter');
  assert.equal(guessRole('Fringe'), 'fringe');
  const W = 96, H = 72;
  const rnd = ((a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; })(7);
  const gauss = () => { let s = 0; for (let i = 0; i < 12; i++) s += rnd(); return s - 6; };
  const delta = (x, y) => 0.08 * (1 - (((x - W / 2) / (W / 2)) ** 2 + ((y - H / 2) / (H / 2)) ** 2) / 2);
  const P = (x, y) => 1 + 0.04 * Math.cos(x / 5) * Math.sin(y / 7) + 0.15 * (x / W);
  const run = async (shutter) => {
    const n = calNight();
    for (let k = 0; k < 5; k++) n.add(`Cal/bias${k}.fits`, Float32Array.from({ length: W * H }, () => 500 + 3 * gauss()), W, H, [['IMAGETYP', 'Bias Frame'], ['EXPTIME', 0]]);
    [0.5, 0.7, 1, 2, 4, 8, 12, 16].forEach((t, k) => {
      const rate = 25000 / t * (0.8 + 0.4 * rnd());
      n.add(`Cal/flat${k}.fits`, Float32Array.from({ length: W * H }, (_, i) => { const x = i % W, y = (i / W) | 0; const s = rate * P(x, y) * (t + delta(x, y)); return 500 + s + Math.sqrt(s) * 0.3 * gauss(); }), W, H, [['IMAGETYP', 'Flat Field'], ['EXPTIME', t], ['FILTER', 'V']]);
    });
    const tl = 0.6;
    n.add('T/light.fits', Float32Array.from({ length: W * H }, (_, i) => { const x = i % W, y = (i / W) | 0; return 500 + 3000 * P(x, y) * (tl + delta(x, y)) + 2 * gauss(); }), W, H, [['IMAGETYP', 'Light Frame'], ['EXPTIME', tl], ['FILTER', 'V']]);
    const frames = (await scanFrames(n.list())).frames;
    const plan = planCalibration(assignRoles(frames, {}), { dark: false, shutter, shutterFrom: 'flats' });
    if (shutter) {
      assert.ok(plan.masters.some((m) => m.kind === 'shutter' && m.method === 'flats' && m.frames.length === 8), 'a shutter map is planned from the flats');
      assert.ok(plan.lights[0].shutter && plan.masters.find((m) => m.kind === 'flat').shutter, 'the light and the flat use it');
    }
    const logs = [];
    const r = await runCalibration(plan, n.io, { flatNorm: 'center', variance: false, shutterSmooth: 16, log: (m, k) => logs.push(`${k ?? ''} ${m}`) });
    assert.equal(r.failed.length, 0, logs.join('\n'));
    const out = n.read('T/Calibrated/light.fits');
    const v = [...out.data].filter((x) => x === x), mean = v.reduce((a, b) => a + b, 0) / v.length;
    return { rms: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) / mean, header: out.header, logs };
  };
  const off = await run(false), on = await run(true);
  // Without it the light keeps several percent of iris pattern; with it, near the noise
  assert.ok(off.rms > 0.02, `without: ${off.rms}`);
  assert.ok(on.rms < off.rms / 4 && on.rms < 0.008, `with: ${on.rms} (without ${off.rms})`);
  assert.match(String(on.header.get('CALSTAT')), /BSF/);
  assert.ok(on.logs.some((l) => /shortest light \(0\.6 s\)/.test(l)), on.logs.join('\n'));
});

test('calibration: fringe frame made from the lights in I and subtracted with a fitted amplitude', async () => {
  const { fitFringeScale, scanFrames, assignRoles, planCalibration, runCalibration } = await import('../js/calibration.js');
  const W = 128, H = 96;
  const rnd = ((a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; })(13);
  const gauss = () => { let s = 0; for (let i = 0; i < 12; i++) s += rnd(); return s - 6; };
  // Fringes: 4% of the sky, a wavy pattern 14 pixels across
  const fr = (x, y) => 0.04 * Math.sin((x * 0.8 + y * 0.6) / 14 * 2 * Math.PI + 0.5 * Math.sin(y / 20));
  // Direct: the amplitude of a known pattern in sky plus noise
  const F = new Float32Array(W * H), L = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { F[y * W + x] = fr(x, y); L[y * W + x] = 1200 + 1200 * fr(x, y) * 1.1 + 4 * gauss() + (x === 40 && y === 40 ? 5000 : 0); }
  const fit = fitFringeScale(L, F, W, H, 64);
  assert.ok(Math.abs(fit.a / 1320 - 1) < 0.02, `amplitude ${fit.a}`);
  const run = async (fringe) => {
    const n = calNight();
    for (let k = 0; k < 5; k++) n.add(`Cal/bias${k}.fits`, Float32Array.from({ length: W * H }, () => 500 + 3 * gauss()), W, H, [['IMAGETYP', 'Bias Frame'], ['EXPTIME', 0]]);
    const stars = [];
    for (let k = 0; k < 7; k++) {
      const sky = 1000 + 100 * k;
      const st = Array.from({ length: 12 }, () => [5 + rnd() * (W - 10), 5 + rnd() * (H - 10), 2e4 * rnd()]);
      stars.push(st);
      n.add(`T/I${k}.fits`, Float32Array.from({ length: W * H }, (_, i) => {
        const x = i % W, y = (i / W) | 0;
        let v = 500 + sky * (1 + fr(x, y)) + 4 * gauss();
        for (const [sx, sy, f] of st) v += f / 12.6 * Math.exp(-((x - sx) ** 2 + (y - sy) ** 2) / 4);
        return v;
      }), W, H, [['IMAGETYP', 'Light Frame'], ['EXPTIME', 60], ['FILTER', 'I']]);
    }
    const frames = (await scanFrames(n.list())).frames;
    const plan = planCalibration(assignRoles(frames, {}), { dark: false, flat: false, fringe, fringeLights: 'I, z' });
    if (fringe) assert.ok(plan.masters.some((m) => m.kind === 'fringe' && m.frames.length === 7) && plan.lights.every((l) => l.fringe), 'a fringe frame is planned from the lights');
    const logs = [];
    const r = await runCalibration(plan, n.io, { flatNorm: 'center', variance: false, fringeSmooth: 64, log: (m, k) => logs.push(`${k ?? ''} ${m}`) });
    assert.equal(r.failed.length, 0, logs.join('\n'));
    // The sky's scatter in the third light, away from its stars
    const d = n.read('T/Calibrated/I3.fits').data;
    const v = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (stars[3].every(([sx, sy]) => (x - sx) ** 2 + (y - sy) ** 2 > 36)) v.push(d[y * W + x]);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    return { rms: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length), header: n.read('T/Calibrated/I3.fits').header, logs };
  };
  const off = await run(false), on = await run(true);
  assert.ok(off.rms > 30, `without: ${off.rms}`); // 1300 × 4% / √2 ≈ 37
  assert.ok(on.rms < 9, `with: ${on.rms}`); // the noise is 4
  assert.match(String(on.header.get('CALSTAT')), /R/);
  assert.ok(on.logs.some((l) => /fringes ±/.test(l)), on.logs.join('\n'));
});

test('combine masters: Winsorized and ESD methods in combineValues', async () => {
  const { combineValues, COMBINE_METHODS, isRejecting } = await import('../js/image-combine.js');
  assert.ok(COMBINE_METHODS.winsorized && COMBINE_METHODS.esd && isRejecting('esd') && isRejecting('clipped-mean') && !isRejecting('median'));
  const v = Float32Array.from([100, 101, 99, 100, 102, 98, 100, 101, 99, 5000, 100, 100]);
  for (const m of ['winsorized', 'esd']) {
    const r = combineValues(Float32Array.from(v), v.length, m, { noise: 1, w: new Float32Array(v.length).fill(1) });
    assert.equal(r.kept, 11, m);
    assert.ok(Math.abs(r.value - 100) < 0.2, `${m}: ${r.value}`);
    assert.ok(Math.abs(r.variance - 1 / 11) < 1e-6);
  }
});

test('variance: calibration writes VARIANCE extensions whose values match the scatter of calibrated images', async () => {
  const { scanFrames, assignRoles, planCalibration, runCalibration } = await import('../js/calibration.js');
  const { openImageFile } = await import('../js/image-combine.js');
  const W = 24, H = 16, G = 1.6, RN = 9;
  const night = (seed) => {
    const gauss = gaussOf(seed);
    const P = (x) => 0.9 + 0.2 * x / W, dark = (x) => (x === 5 ? 15 : 0.3);
    const files = new Map();
    const add = (path, type, exptime, sig) => {
      const data = new Float32Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const s = sig(x, y); data[y * W + x] = 500 + 0.3 * x + s + Math.sqrt(Math.max(s, 0) / G + (RN / G) ** 2) * gauss(); }
      files.set(path, new Uint8Array(writeFITS({ data, axes: [W, H], bitpix: -32, cards: [['IMAGETYP', type], ['EXPTIME', exptime], ['FILTER', 'V'], ['EGAIN', G], ['RDNOISE', RN]] })));
    };
    for (let i = 0; i < 7; i++) add(`Cal/bias${i}.fits`, 'Bias Frame', 0, () => 0);
    for (let i = 0; i < 7; i++) add(`Cal/dark${i}.fits`, 'Dark Frame', 120, (x) => 120 * dark(x));
    for (let i = 0; i < 7; i++) add(`Cal/flat${i}.fits`, 'Flat Field', 3, (x) => 3 * dark(x) + 15000 * P(x));
    add('T/light.fits', 'Light Frame', 60, (x) => 60 * dark(x) + (x > 12 ? 4000 : 300) * P(x));
    return files;
  };
  const runs = 30, N = W * H;
  const sum = new Float64Array(N), sum2 = new Float64Array(N), vsum = new Float64Array(N);
  let names = null;
  for (let k = 0; k < runs; k++) {
    const files = night(500 + k);
    const io = {
      open: async (f) => { const blob = new Blob([files.get(f.path)]); const { hdus } = await openImageFile(blob); return { blob, hdu: hdus[0] }; },
      create: async (p) => { const chunks = []; return { write: async (b) => { chunks.push(b.slice()); }, close: async () => { files.set(p, new Uint8Array(await new Blob(chunks).arrayBuffer())); } }; },
    };
    const frames = (await scanFrames([...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) })))).frames;
    await runCalibration(planCalibration(assignRoles(frames, {}), { flatMethod: 'one' }), io, { flatNorm: 'center', method: 'clipped-median' });
    const buf = files.get([...files.keys()].find((p) => p.includes('Calibrated'))).buffer.slice(0);
    const hdus = parseFITS(buf).hdus;
    names ??= hdus.map((h) => h.header.get('EXTNAME') ?? '');
    if (k === 0) {
      assert.equal(hdus[0].header.get('EXTEND'), true);
      assert.equal(hdus[1].header.get('BUNIT'), 'ADU**2');
      // The masters carry their variance too
      const mb2 = files.get([...files.keys()].find((p) => p.includes('Masters/bias'))).buffer.slice(0);
      const bv = readImagePlane(mb2, parseFITS(mb2).hdus[1]).data;
      const expect = (RN / G) ** 2 / 7 * Math.PI / 2;
      assert.ok(Math.abs(bv[40] / expect - 1) < 0.01, `master bias variance ${bv[40]} vs ${expect}`);
    }
    const C = readImagePlane(buf, hdus[0]).data, V = readImagePlane(buf, hdus[1]).data;
    for (let i = 0; i < N; i++) { sum[i] += C[i]; sum2[i] += C[i] * C[i]; vsum[i] += V[i]; }
  }
  assert.deepEqual(names, ['', 'VARIANCE']);
  for (const sel of [(x) => x < 12 && x !== 5, (x) => x > 12, (x) => x === 5]) {
    let emp = 0, pred = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (sel(x)) { const i = y * W + x, m = sum[i] / runs; emp += (sum2[i] / runs - m * m) * runs / (runs - 1); pred += vsum[i] / runs; }
    assert.ok(Math.abs(emp / pred - 1) < 0.12, `scatter / predicted ${emp / pred}`);
  }
});

test('Mira MX Spec: a master flat of a long slit is normalized along the dispersion: the lamp spectrum divided out, the pixel response and slit illumination kept', async () => {
  const { scanFrames, assignRoles, planCalibration, runCalibration } = await import('../js/calibration.js');
  const W = 120, H = 40, g = gaussOf(11);
  const resp = (x, y) => 1 + 0.03 * Math.sin(x * 0.7 + y * 1.3);
  const lamp = (x) => 0.4 + x / W, slit = (y) => (y >= 4 && y < 36 ? 1 - 0.002 * (y - 20) ** 2 : 0.01);
  for (const flatNorm of ['dispersion', 'center']) {
    const n = calNight();
    const frame = (f) => { const d = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d[y * W + x] = 500 + f(x, y) + 2 * g(); return d; };
    for (let i = 0; i < 3; i++) n.add(`night/bias${i}.fits`, frame(() => 0), W, H, [['IMAGETYP', 'Bias'], ['EXPTIME', 0], ['DISPAXIS', 1]]);
    for (let i = 0; i < 3; i++) n.add(`night/flat${i}.fits`, frame((x, y) => 20000 * lamp(x) * slit(y) * resp(x, y)), W, H, [['IMAGETYP', 'Flat'], ['EXPTIME', 5], ['DISPAXIS', 1]]);
    n.add('night/arc.fits', frame((x, y) => 300 * slit(y) * resp(x, y)), W, H, [['IMAGETYP', 'Light'], ['EXPTIME', 5], ['DISPAXIS', 1]]);
    const { frames } = await scanFrames(n.list());
    const r = await runCalibration(planCalibration(assignRoles(frames, {}), { flatMethod: 'one' }), n.io, { flatNorm, variance: false, method: 'median' });
    assert.equal(r.failed.length, 0, JSON.stringify(r));
    const flatPath = [...n.files.keys()].find((p) => /Masters\/flat/.test(p));
    const f = n.read(flatPath);
    let s = 0, k = 0;
    for (let y = 8; y < 32; y++) for (let x = 0; x < W; x++) { s += f.data[y * W + x] / resp(x, y); k++; }
    const left = f.data[20 * W + 5] / resp(5, 20), right = f.data[20 * W + 115] / resp(115, 20);
    if (flatNorm === 'dispersion') {
      // Each lit row: flat / response is flat along the dispersion, at the slit's relative illumination
      for (const y of [10, 20, 30]) {
        let a = 0, b = 0;
        for (let x = 0; x < W; x++) { const v = f.data[y * W + x] / resp(x, y); a += v; b += v * v; }
        const m = a / W, sd = Math.sqrt(b / W - m * m);
        assert.ok(sd / m < 0.01, `row ${y}: scatter ${sd / m}`);
      }
      assert.ok(Math.abs(s / k - 1) < 0.1, `flat / response ${s / k}`);
      assert.ok(Math.abs(right / left - 1) < 0.02, `no lamp colour left: ${right / left}`);
    } else {
      assert.ok(right / left > 2, `the lamp colour stays: ${right / left}`);
    }
  }
});
test('Image calibration: each master holds a table of its frames (FRAMES), and frames that stand out are flagged', async () => {
  const { plan, files } = await calibrateNight('one');
  const { readFramesTable, flagFrames, frameTableText, frameColumnKeys } = await import('../js/calibration.js');
  const blobOf = (p) => new Blob([files.get(p).buffer]);
  const bias = await readFramesTable(blobOf('Masters/bias_1x1_48x36.fits'));
  assert.equal(bias.kind, 'bias');
  assert.equal(bias.rows.length, plan.masters[0].frames.length);
  assert.ok(!frameColumnKeys('bias', bias.rows).includes('date')); // no DATE-OBS in the simulated frames: no date column
  assert.deepEqual(frameColumnKeys('bias', [{ date: '2026-11-30T03:00:00' }]).slice(0, 2), ['file', 'date']);
  for (const r of bias.rows) {
    assert.ok(Number.isFinite(r.median) && Number.isFinite(r.offset), 'bias frames: median and offset');
    assert.ok(Math.abs(r.resid) < 2, `bias frame - master ${r.resid}`); // noise only
    assert.equal(r.flagged, false);
  }
  const flat = await readFramesTable(blobOf('Masters/flat_V_1x1_48x36.fits'));
  assert.equal(flat.kind, 'flat');
  for (const r of flat.rows) {
    assert.ok(r.median > 0 && Math.abs(r.scale * r.median - 1) < 1e-6, 'flat frames: scaled by 1/median');
    assert.ok(Math.abs(r.resid - 1) < 0.02, `flat frame / master ${r.resid}`);
    assert.equal(r.filter, 'V');
  }
  assert.ok(Math.abs(flat.masterMedian - 1) < 1e-3);
  // The master's header says what it is; IMAGETYP is left as the frames had it
  const h = parseFITS(files.get('Masters/flat_V_1x1_48x36.fits').buffer.slice(0)).hdus[0].header;
  assert.equal(h.get('MASTTYPE'), 'Flat'); assert.equal(h.get('FLATMETH'), 'one-step'); assert.equal(h.get('EXTEND'), true);
  // Flagging: a frame far from the others, not frames that differ by noise
  const rows = [0.01, -0.02, 0.03, 0.0, 6.5, -0.01].map((resid, i) => ({ file: `b${i}`, resid }));
  assert.equal(flagFrames(rows, 'bias', 400), 1);
  assert.deepEqual(rows.filter((r) => r.flagged).map((r) => r.file), ['b4']);
  const flats = [1.0005, 0.9998, 1.0002, 1.0001].map((resid, i) => ({ file: `f${i}`, resid }));
  assert.equal(flagFrames(flats, 'flat', 1), 0); // under the 0.3% floor
  assert.match(frameTableText({ kind: 'bias', rows, masterMedian: 400 })[0], /^Frame\s+.*Frame − master\s+Stands out$/);
});

test('Image calibration: masters made elsewhere are found and never taken for raw frames; a pixel mask in Masters is left out of the frames', async () => {
  const { scanFrames, assignRoles, planCalibration } = await import('../js/calibration.js');
  const { files } = makeCalNight();
  const W = CAL_W, H = CAL_H;
  const put = (path, cards, bitpix = -32) => files.set(path, new Uint8Array(writeFITS({ data: bitpix === 8 ? new Uint8Array(W * H) : new Float32Array(W * H).fill(500), axes: [W, H], bitpix, cards })));
  // A master bias from another program in the night's top folder (not in a Masters folder): IMAGETYP names a master
  put('MasterBias_PI.fits', [['IMAGETYP', 'Master Bias'], ['XBINNING', 1], ['YBINNING', 1]]);
  // A single dark frame placed in a Masters folder: used as the master dark of its exposure
  put('Masters/dark_single.fits', [['IMAGETYP', 'Dark Frame'], ['EXPTIME', 30], ['XBINNING', 1], ['YBINNING', 1]]);
  // A pixel mask saved by Mira (MASTTYPE Pixel Mask) in a Masters folder
  put('Masters/detector-bpm.fits', [['EXTNAME', 'BPM'], ['MASTTYPE', 'Pixel Mask'], ['BPMNBAD', 0]], 8);
  const scanned = (await scanFrames([...files.keys()].map((p) => ({ path: p, file: new Blob([files.get(p)]) })))).frames;
  const byPath = (p) => scanned.find((f) => f.path === p);
  assert.equal(byPath('MasterBias_PI.fits').info.master, 'bias');
  assert.equal(byPath('Masters/dark_single.fits').info.master, null);
  assert.equal(byPath('Masters/dark_single.fits').info.typeKind, 'dark');
  assert.equal(byPath('Masters/detector-bpm.fits').info.mask, true);
  const plan = planCalibration(assignRoles(scanned, {}), { flatMethod: 'one' });
  // The other program's master bias is used rather than made from the bias frames, and is not a raw frame
  // (the short light's dark, a single raw frame, still holds the bias, so it takes the bias out with it: no bias is subtracted there)
  for (const l of plan.lights.filter((x) => !/short/.test(x.frame.path))) { assert.equal(l.bias?.existing, true); assert.equal(l.bias.path, 'MasterBias_PI.fits'); }
  assert.ok(!plan.masters.some((m) => m.kind === 'bias'), 'no master bias to make');
  // The short light (30 s) uses the single dark in Masters, not the 60 s dark scaled
  const short = plan.lights.find((l) => l.frame.path === 'M51/m51_short.fits');
  assert.equal(short.dark.master.path, 'Masters/dark_single.fits');
  assert.equal(short.dark.factor, 1);
  assert.equal(short.bias, null);
  // Neither the masters nor the mask are lights
  for (const l of plan.lights) assert.ok(!/MasterBias|dark_single|bpm/.test(l.frame.path), l.frame.path);
});
