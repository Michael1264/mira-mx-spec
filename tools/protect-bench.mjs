#!/usr/bin/env node
/**
 * Times Mira MX Spec's number crunching (from Mira MX's protect-bench), with
 * the app's modules taken from a given folder: the readable js/ or a
 * protected copy (tools/protect.mjs). Each job runs several times and its
 * best time is reported, with a digest of its result, so the readable and
 * protected code can be compared for speed and for giving exactly the same
 * answers.
 *
 *   node tools/protect-bench.mjs <js-folder> [runs]   prints one JSON line
 *
 * The jobs, on the long-slit and arc samples:
 *   read      reading every sample file, 20 times over, and finding its spectra
 *   extract   tracing and extracting the long-slit spectrum (sum and optimal), 10 times
 *   cosmic    L.A.Cosmic on the long-slit frame
 *   combine   combining seven noisy copies of the frame (sigma-clipped mean and winsorized)
 *   wavecal   finding the arc lines 10 times, and identifying them once
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES = path.join(ROOT, 'samples');

export async function runBench(jsDir, runs = 3) {
  const mod = (name) => import(pathToFileURL(path.join(jsDir, name)).href);
  const F = await mod('fits-parser.js');
  const S = await mod('spectrum.js');
  const X = await mod('extract.js');
  const C = await mod('cosmic.js');
  const R = await mod('frames.js');
  const W = await mod('wavecal.js');
  const L = await mod('linelists.js');
  const files = fs.readdirSync(SAMPLES).filter((f) => /\.fits$/.test(f) && !f.startsWith('tmp')).sort();
  const raw = files.map((f) => { const b = fs.readFileSync(path.join(SAMPLES, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); });
  const frameOf = (name) => {
    const ab = raw[files.indexOf(name)];
    const fits = F.parseFITS(ab);
    return S.read2DFrame(fits, S.findSpectra(fits).find((x) => x.kind === '2d'));
  };
  const slit = frameOf('longslit-raw.fits'), arc = frameOf('arc-raw.fits');

  const digest = (parts) => {
    const h = crypto.createHash('sha256');
    for (const p of parts) h.update(ArrayBuffer.isView(p) ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : JSON.stringify(p));
    return h.digest('hex').slice(0, 16);
  };
  let seed = 11;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const copies = Array.from({ length: 7 }, () => ({ ...slit, data: slit.data.map((v) => v + 20 * (rnd() - 0.5) + (rnd() < 0.001 ? 5000 : 0)) }));
  const lines = Object.values(L.LINE_LISTS)[0];

  const jobs = {
    read: () => { const out = []; for (let i = 0; i < 20; i++) for (const ab of raw) { const fits = F.parseFITS(ab); out.push(S.findSpectra(fits).length); } return digest(out); },
    extract: () => {
      const out = [];
      for (let i = 0; i < 10; i++) {
        const t = X.traceSpectrum(slit, { center: 121, halfWidth: 5, order: 2 });
        for (const method of ['sum', 'optimal']) out.push(X.extractSpectrum(slit, t.center, { lower: 5, upper: 5, sky: 'median', skyInner: 10, skyOuter: 30, method, gain: 1, readNoise: 5 }).flux);
      }
      return digest(out);
    },
    cosmic: () => { const r = C.laCosmic(slit.data, slit.width, slit.height, { gain: 1, readNoise: 5 }); return digest([r.data, r.pixels]); },
    combine: () => digest(['clipped-mean', 'winsorized'].map((method) => R.combineFrames(copies, { method }).data)),
    wavecal: () => {
      const out = [];
      const flux = Float64Array.from({ length: arc.width }, (_, x) => { let s = 0; for (let y = 100; y < 140; y++) s += arc.data[y * arc.width + x]; return s; });
      let peaks = [];
      for (let i = 0; i < 10; i++) { peaks = W.findLines(flux); out.push(peaks.map((p) => p.pix ?? p)); }
      out.push(JSON.stringify(W.autoIdentify(peaks, lines?.lines ?? lines, {})).length);
      return digest(out);
    },
  };

  const result = {};
  for (const [name, job] of Object.entries(jobs)) {
    let best = Infinity, d = null;
    for (let i = 0; i < runs + 1; i++) {
      const t0 = performance.now();
      const di = await job();
      const ms = performance.now() - t0;
      if (i > 0) best = Math.min(best, ms); // the first run warms up the JIT
      if (d && di !== d) throw new Error(`${name} gave different answers on different runs`);
      d = di;
    }
    result[name] = { ms: Math.round(best * 10) / 10, digest: d };
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] ?? path.join(ROOT, 'js'));
  const runs = Number(process.argv[3] ?? 3);
  console.log(JSON.stringify(await runBench(dir, runs)));
}
