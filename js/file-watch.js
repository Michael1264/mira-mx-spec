/**
 * Live processing (from Mira MX): watching a folder for new files (similar to Mira Pro x64's File Event Scripting):
 * the Batch window's Live processing check box. No DOM.
 *
 * A new file is taken only when it is ready, that is when the program writing it (a camera
 * program) has finished:
 *  1. its size and time have not changed for `settle` milliseconds (every format);
 *  2. on Windows, through Mira's program, no other program still has it open for writing
 *     (server.js fileBusy; elsewhere this can't be told and is left out);
 *  3. a FITS file is complete: each HDU's header ends with END, and the data its header
 *     describes (BITPIX, NAXISn, PCOUNT, GCOUNT, padded to 2880-byte blocks) are all there,
 *     through the last HDU in the file.
 * A file that isn't ready yet waits for the next look; one that still can't be read after
 * `maxTries` looks is set aside as failed, so it never holds up the others.
 */

const BLOCK = 2880;

/** Whether a file is read as plain FITS (so its completeness can be checked from its headers; tile-compressed .fz is FITS too). */
export const isPlainFits = (name) => /\.(fits?|fts|fz)$/i.test(String(name));

/** The value of a header card (80-character line), or undefined. */
function cardValue(card) {
  const m = /^.{8}= *([^/]*)/.exec(card);
  if (!m) return undefined;
  const v = m[1].trim();
  if (v.startsWith("'")) return v.replace(/^'|'\s*$/g, '').trim();
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
}

/**
 * Whether a FITS file is complete: every HDU's header has its END card and its data are all there,
 * from the first HDU to the last in the file (extensions included).
 * @param {{size: number, slice: (a: number, b: number) => {arrayBuffer: () => Promise<ArrayBuffer>}}} file  a File, Blob or Mira's local file
 * @returns {Promise<{complete: boolean, hdus: number, why?: string}>}
 */
export async function fitsComplete(file) {
  const size = file.size;
  if (!size) return { complete: false, hdus: 0, why: 'the file is empty' };
  let pos = 0, hdus = 0;
  const dec = new TextDecoder('latin1');
  while (pos < size) {
    // The header: 2880-byte blocks until the one with END
    const start = pos;
    const kw = {};
    let ended = false;
    while (!ended) {
      if (pos + BLOCK > size) {
        // Bytes after the last HDU that aren't a whole block: the next header is still being written
        return { complete: false, hdus, why: hdus ? `HDU ${hdus + 1}’s header is still being written` : 'the header is still being written' };
      }
      const text = dec.decode(await file.slice(pos, pos + BLOCK).arrayBuffer());
      if (pos === start && hdus === 0 && !text.startsWith('SIMPLE  =')) return { complete: false, hdus: 0, why: 'it doesn’t begin as a FITS file' };
      if (pos === start && hdus > 0 && !text.startsWith('XTENSION=')) {
        // Padding after the last HDU (some programs write zeros or blanks): the file ends there
        if (/^[\0 ]*$/.test(text)) return { complete: true, hdus };
        return { complete: false, hdus, why: `what follows HDU ${hdus} isn’t an extension` };
      }
      pos += BLOCK;
      for (let i = 0; i < BLOCK; i += 80) {
        const card = text.slice(i, i + 80);
        const key = card.slice(0, 8).trim();
        if (key === 'END') { ended = true; break; }
        if (key && !(key in kw)) kw[key] = cardValue(card);
      }
    }
    // The data the header describes
    const bitpix = Math.abs(Number(kw.BITPIX) || 0), naxis = Number(kw.NAXIS) || 0;
    let n = naxis ? 1 : 0;
    for (let k = 1; k <= naxis; k++) n *= Number(kw[`NAXIS${k}`]) || 0;
    const pcount = Number(kw.PCOUNT) || 0, gcount = kw.GCOUNT === undefined ? 1 : Number(kw.GCOUNT) || 0;
    const bytes = (bitpix / 8) * gcount * (pcount + n);
    const padded = Math.ceil(bytes / BLOCK) * BLOCK;
    hdus++;
    if (pos + bytes > size) return { complete: false, hdus: hdus - 1, why: `HDU ${hdus}’s data are still being written (${size - pos} of ${bytes} bytes)` };
    pos += padded;
    if (pos > size) {
      // The data are all there but their last block isn't padded out: complete, as most readers take it
      return { complete: true, hdus };
    }
  }
  return { complete: true, hdus };
}

/**
 * A watcher's memory of a folder's files: which it has seen, how long each has been unchanged,
 * which are done, waiting, or failed. Pure: the caller lists the folder and checks the files.
 * @param {{settle?: number, maxTries?: number, now?: () => number}} [o]
 */
export function createWatcher({ settle = 3000, maxTries = 20, now = () => Date.now() } = {}) {
  /** @type {Map<string, {size: number|null, mtime: number|null, since: number, tries: number, state: 'waiting'|'done'|'failed', why?: string}>} */
  const files = new Map();
  return {
    settle, maxTries,
    /** Take the files already in the folder as done, so only new ones are processed. */
    skip(entries) { for (const e of entries) files.set(e.name, { size: e.size, mtime: e.mtime, since: now(), tries: 0, state: 'done' }); },
    /**
     * A new listing of the folder: the names unchanged for `settle` ms, ready to be checked, oldest first.
     * @param {{name: string, size: number|null, mtime: number|null}[]} entries
     */
    poll(entries) {
      const t = now(), ready = [];
      for (const e of entries) {
        const f = files.get(e.name);
        if (!f) { files.set(e.name, { size: e.size, mtime: e.mtime, since: t, tries: 0, state: 'waiting' }); continue; }
        if (f.state !== 'waiting') {
          // A file written again after it was done (the same name saved over): watch it again
          if (f.state === 'done' && (e.size !== f.size || e.mtime !== f.mtime)) Object.assign(f, { size: e.size, mtime: e.mtime, since: t, tries: 0, state: 'waiting' });
          continue;
        }
        if (e.size !== f.size || e.mtime !== f.mtime) { Object.assign(f, { size: e.size, mtime: e.mtime, since: t }); continue; }
        if (t - f.since >= settle) ready.push({ name: e.name, since: f.since });
      }
      return ready.sort((a, b) => a.since - b.since || a.name.localeCompare(b.name, undefined, { numeric: true })).map((r) => r.name);
    },
    /** The file was processed (or its processing failed for a reason of its own: not tried again). */
    done(name) { const f = files.get(name); if (f) f.state = 'done'; },
    /** The file isn't ready yet: wait for it to stay unchanged again, up to maxTries times. Returns whether it is now failed. */
    later(name, why) {
      const f = files.get(name);
      if (!f) return false;
      f.tries++; f.why = why; f.since = now();
      if (f.tries >= maxTries) { f.state = 'failed'; return true; }
      return false;
    },
    /** How many files are waiting, done, and failed (those taken as done at the start left out of done). */
    counts() {
      const c = { waiting: 0, done: 0, failed: 0 };
      for (const f of files.values()) c[f.state]++;
      return c;
    },
    state(name) { return files.get(name)?.state ?? null; },
  };
}

/**
 * Whether a file is ready to read: not open in another program (when that can be told) and, for FITS, complete.
 * @param {{name: string, file: object}} entry  file: a File, Blob, or Mira's local file
 * @param {{busy?: (name: string) => Promise<{busy: boolean}|null>}} [o]
 * @returns {Promise<{ready: boolean, why?: string}>}
 */
export async function fileReady(entry, { busy } = {}) {
  if (busy) {
    const b = await busy(entry.name).catch(() => null);
    if (b?.busy) return { ready: false, why: 'another program still has it open' };
  }
  if (isPlainFits(entry.name)) {
    try {
      const c = await fitsComplete(entry.file);
      if (!c.complete) return { ready: false, why: c.why };
    } catch (err) {
      return { ready: false, why: `it couldn’t be read (${err?.message ?? err})` };
    }
  }
  return { ready: true };
}
