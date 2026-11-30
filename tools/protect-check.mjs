#!/usr/bin/env node
/**
 * Checks a protected copy of the app's scripts (tools/protect.mjs) before a
 * release is built from it:
 *
 *   1. The unit tests (tests/*.test.mjs) are run on the protected modules: a
 *      copy of each test file, with its imports from ../js/ pointed at the
 *      protected folder, is written next to it, run, and removed.
 *   2. The number crunching is timed (tools/protect-bench.mjs), the readable
 *      and protected code taking turns, each in a fresh Node.js process. Both
 *      must give exactly the same answers, and a job more than SLOWER_LIMIT
 *      slower when protected is flagged.
 *
 *   node tools/protect-check.mjs [protected-folder]   (build/protected by default)
 *
 * Returns (exits with) failure when a test fails or an answer differs; a
 * slower job is a warning, so the build can go on and say so.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SLOWER_LIMIT = 0.05;
const ROUNDS = 3;

/** A test file's code with its imports of the app's modules pointed at `jsDir` (relative to tests/). */
export function pointTestsAt(code, rel) {
  return code.replace(/(from\s+|import\()(['"])\.\.\/js\/(?!\.\.)/g, (m, kw, q) => `${kw}${q}${rel}/`);
}

function runTests(out, log) {
  const testsDir = path.join(ROOT, 'tests');
  const rel = path.relative(testsDir, path.join(out, 'js')).split(path.sep).join('/');
  let ok = true;
  for (const f of fs.readdirSync(testsDir).filter((n) => n.endsWith('.test.mjs') && !n.includes('.protected.'))) {
    const copy = path.join(testsDir, f.replace(/\.test\.mjs$/, '.protected.test.mjs'));
    fs.writeFileSync(copy, pointTestsAt(fs.readFileSync(path.join(testsDir, f), 'utf8'), rel));
    try {
      const r = spawnSync(process.execPath, ['--test', copy], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
      const text = `${r.stdout}\n${r.stderr}`;
      const pass = +(/^# pass (\d+)/m.exec(text)?.[1] ?? 0), fail = +(/^# fail (\d+)/m.exec(text)?.[1] ?? 0);
      if (r.status !== 0 || fail > 0 || pass === 0) {
        ok = false;
        log(`  ${f}: ${pass} passed, ${fail} FAILED on the protected code`);
        const failed = text.split('\n').filter((l) => /^not ok /.test(l)).slice(0, 20);
        for (const l of failed) log(`    ${l}`);
        if (!failed.length) log(text.split('\n').slice(-30).join('\n'));
      } else {
        log(`  ${f}: all ${pass} tests pass on the protected code`);
      }
    } finally {
      fs.rmSync(copy, { force: true });
    }
  }
  return ok;
}

function bench(jsDir) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'protect-bench.mjs'), jsDir, '3'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 << 20 });
  if (r.status !== 0) throw new Error(`the timing run failed on ${jsDir}:\n${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

function compareSpeed(out, log) {
  const readable = path.join(ROOT, 'js'), protectedJs = path.join(out, 'js');
  const best = { readable: {}, protected: {} };
  const digests = { readable: {}, protected: {} };
  for (let round = 0; round < ROUNDS; round++) {
    for (const [which, dir] of [['readable', readable], ['protected', protectedJs]]) {
      for (const [job, { ms, digest }] of Object.entries(bench(dir))) {
        best[which][job] = Math.min(best[which][job] ?? Infinity, ms);
        digests[which][job] = digest;
      }
    }
  }
  let same = true, slower = [];
  log('  job          readable   protected   change');
  for (const job of Object.keys(best.readable)) {
    const a = best.readable[job], b = best.protected[job];
    const change = b / a - 1;
    const sameAnswer = digests.readable[job] === digests.protected[job];
    if (!sameAnswer) same = false;
    if (change > SLOWER_LIMIT) slower.push(job);
    log(`  ${job.padEnd(11)} ${a.toFixed(0).padStart(7)} ms ${b.toFixed(0).padStart(8)} ms   ${(change >= 0 ? '+' : '') + (100 * change).toFixed(1)}%${sameAnswer ? '' : '   DIFFERENT ANSWER'}${change > SLOWER_LIMIT ? '   SLOWER' : ''}`);
  }
  return { same, slower };
}

/**
 * @returns {Promise<{ok: boolean, slower: string[]}>}  ok: the tests pass and every answer is the same
 */
export async function checkProtected(out = path.join(ROOT, 'build', 'protected'), { log = console.log } = {}) {
  log('Checking the protected scripts: the unit tests');
  const testsOk = runTests(out, log);
  log('Timing the number crunching, readable and protected (best of 3 runs in each of 3 rounds)');
  const { same, slower } = compareSpeed(out, log);
  if (!same) log('  The protected code gave a different answer: the release must not be built from it.');
  if (slower.length) log(`  WARNING: protected, ${slower.join(', ')} ran more than ${100 * SLOWER_LIMIT}% slower. Check before releasing.`);
  else log(`  No job ran more than ${100 * SLOWER_LIMIT}% slower when protected.`);
  return { ok: testsOk && same, slower };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ok } = await checkProtected(path.resolve(process.argv[2] ?? path.join(ROOT, 'build', 'protected')));
  process.exit(ok ? 0 : 1);
}
