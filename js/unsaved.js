/**
 * Unsaved changes: a spectrum is changed when, as shown, it is not what its
 * file holds (extracted from a 2-D frame, wavelength calibrated, smoothed or
 * normalized), and it has not been saved as it is now. No DOM dependencies
 * (unit-tested); app.js says what was done to each spectrum and asks before
 * closing one that is changed.
 */

/** A short fingerprint of a spectrum's numbers (wavelengths and flux), to tell whether it changed since it was saved. */
export function dataHash(s) {
  let h = 0x811c9dc5;
  const mix = (arr) => {
    if (!arr) return;
    const f = arr instanceof Float32Array ? arr : Float32Array.from(arr);
    const u = new Uint32Array(f.buffer, f.byteOffset, f.length);
    h = Math.imul(h ^ u.length, 0x01000193);
    for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193);
  };
  mix(s?.wave); mix(s?.flux);
  return (h >>> 0).toString(16);
}

/** "extracted, calibrated and smoothed" */
export function listWords(words) {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The spectra saved so far: for each spectrum (by key), the fingerprints of the versions saved. */
export class SavedSpectra {
  constructor() { this.saved = new Map(); }
  /** Note that a spectrum was saved as it is now. */
  mark(key, hash) {
    if (!this.saved.has(key)) this.saved.set(key, new Set());
    this.saved.get(key).add(hash);
  }
  has(key, hash) { return !!this.saved.get(key)?.has(hash); }
  /**
   * Is it changed? Only when something was done to it in the program (words)
   * and this version has not been saved.
   */
  changed(key, hash, words) { return words.length > 0 && !this.has(key, hash); }
}

/**
 * The question to ask before closing changed spectra.
 * @param {{name: string, words: string[]}[]} list  the changed spectra
 * @param {string} action  the button's verb, e.g. 'Close', 'Open', 'Remove'
 */
export function unsavedQuestion(list, action) {
  const n = list.length;
  const one = n === 1;
  const items = list.slice(0, 4).map((c) => `${c.name} (${listWords(c.words)})`).join('; ') + (n > 4 ? `; and ${n - 4} more` : '');
  return {
    title: one ? `${list[0].name} has changes that aren't saved` : `${n} ${list.every((c) => c.header) ? 'files' : 'spectra'} have changes that aren't saved`,
    text: `Not saved as shown: ${items}. To keep ${one ? 'it' : 'them'}, click Cancel and save ${list.some((c) => c.header)
      ? (list.every((c) => c.header) ? 'with Save (Ctrl+S), which writes a changed header to its file' : 'a changed header with Save (Ctrl+S), and a spectrum with Save › Spectrum as FITS')
      : 'with Save › Spectrum as FITS, or put several in one file with Merge FITS'}.`,
    ok: `${action} without saving`,
  };
}
