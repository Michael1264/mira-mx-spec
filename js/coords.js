/**
 * Parse sky coordinates typed by a person.
 *
 * Accepts decimal degrees ("202.4696 47.1952", "202.47, +47.19") and
 * sexagesimal RA/Dec ("13 29 52.7 +47 11 43", "13:29:52.7 +47:11:43",
 * "13h29m52.7s +47d11m43s"). Anything else is treated as an object name.
 */

/**
 * @param {string} text
 * @returns {{ra: number, dec: number}|null}  degrees, or null if not coordinates
 */
export function parseCoordinates(text) {
  const t = text.trim();
  if (!t || /[a-gi-ln-rt-z]/i.test(t.replace(/[hdms°′″'"]/gi, ''))) return null;

  // Find where the declination starts: an explicit sign, or the middle token
  const tokens = t.replace(/[hdm:°′'",]/gi, ' ').replace(/[s″]/gi, ' ').trim().split(/\s+/);
  if (!tokens.every((x) => /^[+-]?\d+(\.\d*)?$|^[+-]?\.\d+$/.test(x))) return null;

  let raParts, decParts;
  if (tokens.length === 2) {
    const ra = Number(tokens[0]);
    const dec = Number(tokens[1]);
    if (ra < 0 || ra >= 360 || Math.abs(dec) > 90) return null;
    return { ra, dec };
  }
  if (tokens.length === 6) { raParts = tokens.slice(0, 3); decParts = tokens.slice(3); }
  else if (tokens.length === 4) { raParts = tokens.slice(0, 2); decParts = tokens.slice(2); }
  else return null;

  const sexa = (parts) => parts.reduce((acc, x, i) => acc + Math.abs(Number(x)) / 60 ** i, 0);
  const h = sexa(raParts);
  const negative = decParts[0].trim().startsWith('-');
  const d = sexa(decParts) * (negative ? -1 : 1);
  if (h >= 24 || Math.abs(d) > 90 || Number(raParts[1]) >= 60 || Math.abs(Number(decParts[1])) >= 60) return null;
  return { ra: h * 15, dec: d };
}
