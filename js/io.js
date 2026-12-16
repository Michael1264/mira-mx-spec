/**
 * Loading helpers: local files, URLs, gzip-compressed FITS (*.fits.gz), and
 * TIFF, PNG, camera raw and XISF images, which are turned into FITS as they
 * are read (tiff.js, png.js, raw.js, xisf.js), so the rest of Mira sees only FITS.
 * NumPy .npy and .npz files, text tables (CSV, astropy ECSV, np.savetxt) and raw
 * binary arrays are turned into FITS the same way (arrays.js).
 */

import { isBzip2, bunzip2 } from './bunzip2.js';
import { isTIFF, tiffToFITS } from './tiff.js';
import { RAW_NAME, isRawBuffer, rawToFITS } from './raw.js';
import { isXISF, xisfToFITS } from './xisf.js';
import { isPNG, pngToFITS } from './png.js';
import { ARRAY_NAME, arrayKind, arrayToFITS, guessBinary, isNpy } from './arrays.js';

export { ARRAY_NAME };

/** Image files Mira opens: FITS (also gzipped), TIFF, PNG, XISF, and the camera raw files it reads (raw.js says which, and why not the others). */
export const IMAGE_NAME = /\.(fits?|fts|fz|tiff?|xisf)(\.gz|\.bz2)?$|\.(png|dng|cr2|nef|nrw|arw|cr3|crw|raf|orf|rw2|pef|srw)$/i;

/**
 * Image files the folder tools (Calibrate, Clean files in a folder, Batch, Reduce) read from a folder: as
 * IMAGE_NAME but without PNG, since folders of exposures often hold PNG previews and screenshots that are not
 * frames. A PNG chosen by name, or opened, is read.
 */
export const FOLDER_IMAGE_NAME = /\.(fits?|fts|fz|tiff?|xisf)(\.gz|\.bz2)?$|\.(dng|cr2|nef|nrw|arw|cr3|crw|raf|orf|rw2|pef|srw)$/i;

/** Whether a file must be read whole and turned into FITS (gzipped, TIFF, PNG, XISF or camera raw), from its first bytes (16 or more) and its name. */
export function needsConverting(head, name = '') {
  const b = head instanceof Uint8Array ? head : new Uint8Array(head);
  if (b[0] === 0x1f && b[1] === 0x8b) return true;
  if (RAW_NAME.test(name) || /\.xisf$/i.test(name)) return true;
  if (String.fromCharCode(...b.subarray(0, 8)) === 'XISF0100') return true;
  if (isPNG(b)) return true;
  if (isNpy(b) || (ARRAY_NAME.test(name) && !(String.fromCharCode(...b.subarray(0, 9)) === 'SIMPLE  ='))) return true;
  return (b[0] === 0x49 && b[1] === 0x49 && b[2] === 42) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 42); // TIFF (and DNG, CR2)
}

/** How TIFF files are read: rows 'top' first (the TIFF standard) or 'bottom' first (some older programs). Set from the settings. */
export const tiffOptions = { rows: 'top' };

/** @param {ArrayBuffer} buffer */
export function isGzip(buffer) {
  if (buffer.byteLength < 2) return false;
  const b = new Uint8Array(buffer, 0, 2);
  return b[0] === 0x1f && b[1] === 0x8b;
}

/**
 * Transparently gunzip the buffer if it is gzip-compressed.
 * Uses the browser's built-in DecompressionStream (no library needed).
 * @param {ArrayBuffer} buffer
 * @param {string} [name]  the file name (camera raw files are known by it)
 * @returns {Promise<ArrayBuffer>}
 */
export async function maybeDecompress(buffer, name = '') {
  return (await toFitsBuffer(buffer, name)).buffer;
}

/**
 * A file's bytes as FITS: decompressed if gzip- or bzip2-compressed, and turned into FITS
 * if a camera raw, XISF, PNG or TIFF image (rows reversed, so row 1 is the bottom).
 * `converted` says what a raw, XISF or PNG file was ({kind, summary, notes}).
 * NumPy, text and binary arrays are turned into FITS too (arrays.js); a raw binary
 * file has no header, so `binaryLayout(bytes, name, guess)` is asked for its layout
 * (the app shows a dialog; null cancels), or it is guessed when there is none.
 * `kind` ('text' or 'binary') reads the file as that kind of array, whatever its name.
 * @param {ArrayBuffer} buffer
 * @param {string} [name]
 * @param {{binaryLayout?: (bytes: Uint8Array, name: string, guess: import('./arrays.js').BinaryLayout) => Promise<import('./arrays.js').BinaryLayout|null>}} [opts]
 * @returns {Promise<{buffer: ArrayBuffer, tiff: null|{summary: string, notes: string[], pages: number}, converted: null|{kind: 'raw'|'xisf'|'png', summary: string, notes: string[]}}>}
 */
export async function toFitsBuffer(buffer, name = '', { binaryLayout = null, kind: asKind = null } = {}) {
  const plain = await gunzip(buffer);
  const pre = name ? `${name}: ` : '';
  const bytes = new Uint8Array(plain);
  // Open text array… and Open binary array… read any file as that kind, whatever its name
  const kind = asKind ?? arrayKind(bytes, name);
  if (kind) {
    const what = { npy: 'NumPy file', npz: 'NumPy .npz file', text: 'text file', binary: 'binary file' }[kind];
    let layout = null;
    if (kind === 'binary') {
      const guess = guessBinary(bytes, { name });
      layout = binaryLayout ? await binaryLayout(bytes, name, guess) : guess;
      if (!layout) { const e = new Error(`${pre}not opened`); e.canceled = true; throw e; }
    }
    let r;
    try { r = arrayToFITS(bytes, kind, { name, layout }); } catch (err) { throw new Error(`${pre}this ${what} can’t be read: ${err.message ?? err}`); }
    return { buffer: r.fits, tiff: null, converted: { kind, summary: r.summary, notes: r.notes } };
  }
  // Camera raw files are TIFF-like, so they are tried first: by name, or by content (CR2, DNG)
  if (RAW_NAME.test(name) || isRawBuffer(plain)) {
    let r;
    try { r = rawToFITS(plain, { name }); } catch (err) { throw new Error(`${pre}this camera raw file can’t be read: ${err.message ?? err}`); }
    return { buffer: r.fits, tiff: null, converted: { kind: 'raw', summary: r.summary, notes: r.notes } };
  }
  if (isXISF(plain)) {
    let r;
    try { r = await xisfToFITS(plain, { name }); } catch (err) { throw new Error(`${pre}this XISF file can’t be read: ${err.message ?? err}`); }
    return { buffer: r.fits, tiff: null, converted: { kind: 'xisf', summary: r.summary, notes: r.notes, images: r.images } };
  }
  if (isPNG(plain)) {
    let r;
    try { r = pngToFITS(plain, { name }); } catch (err) { throw new Error(`${pre}this PNG file can’t be read: ${err.message ?? err}`); }
    return { buffer: r.fits, tiff: null, converted: { kind: 'png', summary: r.summary, notes: r.notes, planes: r.png.planes.length } };
  }
  if (!isTIFF(plain)) return { buffer: plain, tiff: null, converted: null };
  let t;
  try { t = tiffToFITS(plain, { name, bottomFirst: tiffOptions.rows === 'bottom' }); } catch (err) { throw new Error(`${name ? `${name}: ` : ''}this TIFF file can’t be read: ${err.message ?? err}`); }
  return { buffer: t.fits, tiff: { summary: t.summary, notes: t.notes, pages: t.pages, bottomFirst: tiffOptions.rows === 'bottom' }, converted: null };
}

async function gunzip(buffer) {
  // bzip2 (.bz2, as SDSS frames are served): Mira's own decoder
  if (isBzip2(buffer)) return bunzip2(buffer);
  if (!isGzip(buffer)) return buffer;
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress .gz files; please unzip the file first.');
  }
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

/**
 * Fetch a FITS file from a URL (same origin, or a server that allows CORS).
 * @param {string} url
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (HTTP ${res.status}).`);
  return res.arrayBuffer();
}
