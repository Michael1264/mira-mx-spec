/**
 * A background worker (as Mira MX moves its long work off the page): the Gaussian fit maps of a cube (cube.js
 * fitMaps), so fitting every spaxel leaves the page free to use. Receives the planes and the options; posts
 * {progress: [row, H]} as it goes and then {maps}, or {error}.
 */
import { fitMaps } from './cube.js';

self.onmessage = async ({ data: { planes, W, H, values, k0, k1, order, threshold } }) => {
  try {
    const r = await fitMaps((k) => planes[k - k0], W, H, values, {
      k0, k1, order, threshold,
      progress: (row, rows) => { if (row % 4 === 0 || row === rows) self.postMessage({ progress: [row, rows] }); },
    });
    self.postMessage({ maps: r }, [r.peak.buffer, r.center.buffer, r.fwhm.buffer, r.centerErr.buffer]);
  } catch (err) { self.postMessage({ error: err.message }); }
};
