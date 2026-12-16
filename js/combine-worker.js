/**
 * A background worker that combines part of a strip of frames (image-combine.js combineStrip), so that combining
 * frames for calibration and batch work runs on every processor core at once (combine-pool.js). Receives
 * {id, strips, vstrips, method, opts}; posts {id, out, vout, rejected, empty}, or {id, error}.
 */
import { combineStrip } from './image-combine.js';

self.onmessage = ({ data: { id, strips, vstrips, method, opts } }) => {
  try {
    const r = combineStrip(strips, vstrips, method, opts);
    self.postMessage({ id, ...r }, r.vout ? [r.out.buffer, r.vout.buffer] : [r.out.buffer]);
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
