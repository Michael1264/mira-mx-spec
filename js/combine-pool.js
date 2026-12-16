/**
 * Background workers for combining frames on every processor core (logical cores, hyperthreads included, as the
 * browser counts them in navigator.hardwareConcurrency). combineFrames (image-combine.js) hands each strip of rows
 * to the pool, which splits its pixels into one part per worker; each worker combines its part with the same code
 * (combineStrip), so the result is the same, value for value, as combining on the page alone. The workers start on
 * first use and stop after a minute with nothing to do. Where there are no workers (Node, the unit tests, a browser
 * that refuses them) or one fails, combineFrames combines on the page as before.
 */

/** Parts smaller than this many values (pixels × frames) are combined on the page: sending them costs more. */
const MIN_VALUES = 200000;
/** Stop the workers after this long with nothing to do (ms). */
const IDLE = 60000;

let shared; // undefined: not made yet; null: none here

/** The page's combine pool, or null where there are no background workers. */
export function combinePool() {
  if (shared === undefined) shared = CombinePool.create();
  return shared;
}

/** How many workers the pool uses: every logical core the browser reports, at most 64. */
export function poolSize() {
  const n = typeof navigator !== 'undefined' ? Number(navigator.hardwareConcurrency) : 0;
  return Math.max(1, Math.min(64, Number.isFinite(n) && n > 0 ? n : 1));
}

class CombinePool {
  static create() {
    if (typeof Worker === 'undefined' || typeof document === 'undefined') return null;
    const n = poolSize();
    return n >= 2 ? new CombinePool(n) : null;
  }

  constructor(n) {
    this.size = n;
    this.workers = [];
    this.next = 1;
    this.waiting = new Map(); // id → {resolve, reject}
    this.timer = 0;
  }

  _start() {
    while (this.workers.length < this.size) {
      const w = new Worker(new URL('./combine-worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ({ data }) => {
        const p = this.waiting.get(data.id);
        if (!p) return;
        this.waiting.delete(data.id);
        if (data.error) p.reject(new Error(data.error)); else p.resolve(data);
      };
      w.onerror = (e) => { e.preventDefault?.(); this._fail(new Error(e.message || 'a combine worker failed')); };
      this.workers.push(w);
    }
  }

  /** Stop every worker and refuse the waiting parts. */
  stop() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    clearTimeout(this.timer);
  }

  _fail(err) {
    this.stop();
    for (const p of this.waiting.values()) p.reject(err);
    this.waiting.clear();
  }

  _send(w, msg, transfer) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      w.postMessage({ id, ...msg }, transfer);
    });
  }

  /**
   * Combine a strip on the workers: as combineStrip(strips, vstrips, method, opts), or null when the strip is too
   * small to be worth sending or a worker failed (the caller then combines it on the page). The strips are copied, not
   * changed.
   */
  async combine(strips, vstrips, method, opts) {
    const n = strips.length, len = n ? strips[0].length : 0;
    if (len * n < MIN_VALUES) return null;
    clearTimeout(this.timer);
    try {
      this._start();
      const parts = Math.min(this.workers.length, Math.ceil((len * n) / (MIN_VALUES / 4)));
      const o = { sigma: opts.sigma, low: opts.low, high: opts.high, iterations: opts.iterations, noise: opts.noise };
      const jobs = [];
      for (let k = 0; k < parts; k++) {
        const lo = Math.floor((len * k) / parts), hi = Math.floor((len * (k + 1)) / parts);
        const s = strips.map((a) => a.slice(lo, hi));
        const v = vstrips ? vstrips.map((a) => a.slice(lo, hi)) : null;
        const transfer = s.map((a) => a.buffer).concat(v ? v.map((a) => a.buffer) : []);
        jobs.push(this._send(this.workers[k], { strips: s, vstrips: v, method, opts: o }, transfer).then((r) => ({ lo, r })));
      }
      const done = await Promise.all(jobs);
      const out = new (done[0].r.out.constructor)(len), vout = vstrips ? new Float32Array(len) : null;
      let rejected = 0, empty = 0;
      for (const { lo, r } of done) {
        out.set(r.out, lo);
        if (vout) vout.set(r.vout, lo);
        rejected += r.rejected; empty += r.empty;
      }
      return { out, vout, rejected, empty };
    } catch {
      // A worker failed (or the browser refused one): combine on the page from now on
      this._fail(new Error('stopped'));
      shared = null;
      return null;
    } finally {
      if (shared) this.timer = setTimeout(() => this.stop(), IDLE);
    }
  }
}
