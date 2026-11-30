/**
 * World Coordinate System (WCS) support: pixel → sky coordinates.
 *
 * Implements the gnomonic (TAN) projection exactly and falls back to a linear
 * transform for other projections. SIP distortion terms (CTYPE '-SIP') are
 * ignored, so positions on wide-field images with SIP are approximate.
 *
 * Reference: Calabretta & Greisen 2002, A&A 395, 1077 (WCS Paper II).
 */

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export class WCS {
  /**
   * @param {Object} p
   * @param {[number, number]} p.crpix  Reference pixel (1-based)
   * @param {[number, number]} p.crval  World coordinates of the reference pixel (deg)
   * @param {number[][]} p.cd           2x2 linear transform (deg/pixel)
   * @param {[string, string]} p.ctype
   */
  constructor({ crpix, crval, cd, ctype }) {
    this.crpix = crpix;
    this.crval = crval;
    this.cd = cd;
    this.ctype = ctype;
    this.projection = ctype[0].slice(5, 8).replace(/-/g, '');
    this.isCelestial = /^(RA|DEC|GLON|GLAT|ELON|ELAT)/.test(ctype[0]);
    this.isEquatorial = ctype[0].startsWith('RA');
    this.hasSIP = ctype[0].endsWith('-SIP');
  }

  /**
   * Build a WCS from a FITS header, or return null if there is none.
   * @param {import('./fits-parser.js').FITSHeader} header
   * @returns {WCS|null}
   */
  static fromHeader(header) {
    const ctype1 = header.get('CTYPE1');
    const ctype2 = header.get('CTYPE2');
    if (typeof ctype1 !== 'string' || typeof ctype2 !== 'string') return null;
    if (!header.has('CRVAL1') || !header.has('CRVAL2')) return null;

    const num = (k, d) => Number(header.get(k, d));
    let cd;
    if (header.has('CD1_1') || header.has('CD2_2')) {
      cd = [
        [num('CD1_1', 0), num('CD1_2', 0)],
        [num('CD2_1', 0), num('CD2_2', 0)],
      ];
    } else {
      const cdelt1 = num('CDELT1', 1);
      const cdelt2 = num('CDELT2', 1);
      if (['PC1_1', 'PC1_2', 'PC2_1', 'PC2_2'].some((k) => header.has(k))) {
        cd = [
          [cdelt1 * num('PC1_1', 1), cdelt1 * num('PC1_2', 0)],
          [cdelt2 * num('PC2_1', 0), cdelt2 * num('PC2_2', 1)],
        ];
      } else {
        const rho = num('CROTA2', 0) * D2R;
        cd = [
          [cdelt1 * Math.cos(rho), -cdelt2 * Math.sin(rho)],
          [cdelt1 * Math.sin(rho), cdelt2 * Math.cos(rho)],
        ];
      }
    }

    return new WCS({
      crpix: [num('CRPIX1', 0), num('CRPIX2', 0)],
      crval: [num('CRVAL1', 0), num('CRVAL2', 0)],
      cd,
      ctype: [ctype1.trim(), ctype2.trim()],
    });
  }

  /**
   * Convert a pixel position to world coordinates.
   * @param {number} x  1-based FITS pixel coordinate (pixel centers are integers)
   * @param {number} y
   * @returns {{lon: number, lat: number}}  degrees
   */
  pixelToWorld(x, y) {
    const dx = x - this.crpix[0];
    const dy = y - this.crpix[1];
    const u = this.cd[0][0] * dx + this.cd[0][1] * dy; // intermediate world coords, deg
    const v = this.cd[1][0] * dx + this.cd[1][1] * dy;

    if (this.projection !== 'TAN' || !this.isCelestial) {
      return { lon: this.crval[0] + u, lat: this.crval[1] + v };
    }

    // Gnomonic deprojection
    const xi = u * D2R;
    const eta = v * D2R;
    const a0 = this.crval[0] * D2R;
    const d0 = this.crval[1] * D2R;
    const denom = Math.cos(d0) - eta * Math.sin(d0);
    const lon = a0 + Math.atan2(xi, denom);
    const lat = Math.atan2(Math.sin(d0) + eta * Math.cos(d0), Math.hypot(xi, denom));
    return { lon: ((lon * R2D) % 360 + 360) % 360, lat: lat * R2D };
  }

  /**
   * Convert world coordinates to a pixel position (inverse of pixelToWorld).
   * @param {number} lon  degrees
   * @param {number} lat  degrees
   * @returns {{x: number, y: number}|null}  1-based FITS pixel coordinates,
   *   or null for a TAN position more than 90° from the reference point
   */
  worldToPixel(lon, lat) {
    let u, v;
    if (this.projection !== 'TAN' || !this.isCelestial) {
      u = ((lon - this.crval[0] + 540) % 360) - 180;
      v = lat - this.crval[1];
    } else {
      // Gnomonic projection
      const a = lon * D2R, d = lat * D2R;
      const a0 = this.crval[0] * D2R, d0 = this.crval[1] * D2R;
      const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a - a0);
      if (cosc <= 0) return null;
      u = ((Math.cos(d) * Math.sin(a - a0)) / cosc) * R2D;
      v = ((Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a - a0)) / cosc) * R2D;
    }
    const [[a11, a12], [a21, a22]] = this.cd;
    const det = a11 * a22 - a12 * a21;
    if (det === 0) return null;
    return {
      x: this.crpix[0] + (a22 * u - a12 * v) / det,
      y: this.crpix[1] + (-a21 * u + a11 * v) / det,
    };
  }

  /**
   * Directions of celestial north and east at a pixel, as angles in degrees
   * measured counter-clockwise from the image's +y axis (up), and whether the
   * image is mirrored (east clockwise from north, i.e. east to the right).
   * @param {number} x  1-based FITS pixel coordinates
   * @param {number} y
   * @returns {{north: number, east: number, mirrored: boolean}|null}
   */
  orientation(x, y) {
    const w = this.pixelToWorld(x, y);
    const step = Math.max(this.pixelScaleArcsec() / 3600, 1e-7) * 10; // ~10 pixels
    const dLat = w.lat + step <= 90 ? step : -step;
    const n = this.worldToPixel(w.lon, w.lat + dLat);
    const e = this.worldToPixel(w.lon + step / Math.max(Math.cos(w.lat * D2R), 1e-6), w.lat);
    if (!n || !e) return null;
    const angle = (dx, dy) => Math.atan2(-dx, dy) * R2D; // CCW from +y
    let north = angle(n.x - x, n.y - y);
    if (dLat < 0) north += 180; // we stepped south
    const east = angle(e.x - x, e.y - y);
    const norm = (a) => ((a % 360) + 540) % 360 - 180;
    north = norm(north);
    // Standard sky orientation has east 90° counter-clockwise of north
    const mirrored = norm(east - north) < 0;
    return { north, east: norm(east), mirrored };
  }

  /** Approximate pixel scale in arcseconds per pixel. */
  pixelScaleArcsec() {
    const det = Math.abs(this.cd[0][0] * this.cd[1][1] - this.cd[0][1] * this.cd[1][0]);
    return Math.sqrt(det) * 3600;
  }
}

/** Format right ascension (deg) as HH:MM:SS.ss */
export function formatRA(deg) {
  let h = (((deg % 360) + 360) % 360) / 15;
  let hh = Math.floor(h);
  let mm = Math.floor((h - hh) * 60);
  let ss = ((h - hh) * 60 - mm) * 60;
  if (ss >= 59.995) { ss = 0; mm++; }
  if (mm >= 60) { mm = 0; hh = (hh + 1) % 24; }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${ss.toFixed(2).padStart(5, '0')}`;
}

/** Format declination (deg) as ±DD:MM:SS.s */
export function formatDec(deg) {
  const sign = deg < 0 ? '-' : '+';
  const a = Math.abs(deg);
  let dd = Math.floor(a);
  let mm = Math.floor((a - dd) * 60);
  let ss = ((a - dd) * 60 - mm) * 60;
  if (ss >= 59.95) { ss = 0; mm++; }
  if (mm >= 60) { mm = 0; dd++; }
  return `${sign}${String(dd).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${ss.toFixed(1).padStart(4, '0')}`;
}
