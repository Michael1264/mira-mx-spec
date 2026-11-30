/**
 * A wavelength solution written into a FITS header, and read back. The
 * polynomial of an arc's calibration (and its fit along the slit, for a
 * long-slit frame) is kept in WS… keywords, so the arc saved with them
 * calibrates itself when opened again, and a 2-D frame that carries them can
 * be rectified. No DOM dependencies (unit-tested).
 *
 * The keywords (x is the 0-based pixel along the dispersion, s along the slit):
 *   WAVESOL  'POLY' (λ(x) only) or 'POLY2D' (λ(x, s) as well)
 *   WSUNIT   'Angstrom'
 *   WSAXIS   the dispersion axis of the image (1 or 2)
 *   WSNPIX   pixels along the dispersion
 *   WSORDER, WSXMID, WSXHALF, WSC0…WSCn
 *            λ(x) = Σ WSCk uᵏ with u = (x − WSXMID) / WSXHALF
 *   WSRMS, WSNLINE  rms of the fit (Å) and the lines used
 *   WS2ORDX, WS2ORDS, WS2NSPAT, WS2C0…
 *            λ(x, s) = Σ WS2Ck uⁱ vʲ, terms with j outer and i inner,
 *            u = (x − (WSNPIX−1)/2) / ((WSNPIX−1)/2), v likewise along the slit
 *   WS2RMS   rms of the fit along the slit (Å)
 */

export const WS_KEY = /^(WAVESOL|WSUNIT|WSAXIS|WSNPIX|WSORDER|WSXMID|WSXHALF|WSC\d+|WSRMS|WSNLINE|WS2ORDX|WS2ORDS|WS2NSPAT|WS2C\d+|WS2RMS)$/;

const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/**
 * The header cards of a solution: [keyword, value, comment] triples.
 * @param {{coeffs: number[], xmid: number, xhalf: number, order: number, rms: number, nPix: number, lines?: {used?: boolean}[]}} sol
 * @param {{terms: number[][], coeffs: number[], orderX: number, orderS: number, nPix: number, nSpat: number, rms: number}|null} [map]  the fit along the slit
 * @param {{axis?: number, from?: string}} [opts]
 */
export function solutionCards(sol, map = null, { axis = 1, from = '' } = {}) {
  const two = !!(map && !map.parts && map.terms && map.nPix === sol.nPix);
  const used = sol.lines ? sol.lines.filter((l) => l.used !== false).length : NaN;
  const cards = [
    ['WAVESOL', two ? 'POLY2D' : 'POLY', 'wavelength solution in WS keywords'],
    ['WSUNIT', 'Angstrom', 'unit of the WS wavelengths'],
    ['WSAXIS', axis, 'dispersion axis'],
    ['WSNPIX', sol.nPix, 'pixels along the dispersion'],
    ['WSORDER', sol.order, 'order of lambda(x)'],
    ['WSXMID', sol.xmid, 'u = (x - WSXMID) / WSXHALF, x from 0'],
    ['WSXHALF', sol.xhalf, ''],
    ...sol.coeffs.map((c, k) => [`WSC${k}`, c, `coefficient of u^${k}`]),
    ['WSRMS', sol.rms, 'rms of the fit (Angstrom)'],
  ];
  if (Number.isFinite(used)) cards.push(['WSNLINE', used, 'lines used in the fit']);
  if (two) {
    cards.push(
      ['WS2ORDX', map.orderX, 'lambda(x, s): order along the dispersion'],
      ['WS2ORDS', map.orderS, 'lambda(x, s): order along the slit'],
      ['WS2NSPAT', map.nSpat, 'pixels along the slit'],
      ...map.coeffs.map((c, k) => [`WS2C${k}`, c, `coefficient of u^${map.terms[k][0]} v^${map.terms[k][1]}`]),
      ['WS2RMS', map.rms, 'rms of the fit along the slit (Angstrom)'],
    );
  }
  cards.push(['HISTORY', undefined, `Wavelength solution by Mira MX Spec${from ? ` from ${from}` : ''}:`.slice(0, 72)]);
  cards.push(['HISTORY', undefined, 'lambda(x) = sum WSCk u^k, u = (x - WSXMID)/WSXHALF, x from 0']);
  if (two) cards.push(['HISTORY', undefined, 'lambda(x,s) = sum WS2Ck u^i v^j (j outer, i inner), u, v in -1..1']);
  return cards.filter(([, v]) => typeof v !== 'number' || Number.isFinite(v));
}

/**
 * The solution a header carries, or null.
 * @returns {{sol: object, map: object|null, axis: number}|null}
 */
export function readSolution(header) {
  const get = (k) => header?.get?.(k);
  const kind = String(get('WAVESOL') ?? '').trim().toUpperCase();
  if (kind !== 'POLY' && kind !== 'POLY2D') return null;
  const order = num(get('WSORDER')), nPix = num(get('WSNPIX')), xmid = num(get('WSXMID')), xhalf = num(get('WSXHALF'));
  if (!(order >= 0 && nPix > 1 && Number.isFinite(xmid) && xhalf > 0)) return null;
  const coeffs = Array.from({ length: order + 1 }, (_, k) => num(get(`WSC${k}`)));
  if (!coeffs.every(Number.isFinite)) return null;
  const rms = num(get('WSRMS'));
  const axis = num(get('WSAXIS')) === 2 ? 2 : 1;
  const sol = { coeffs, xmid, xhalf, order, rms, nPix, lines: [] };
  let map = null;
  if (kind === 'POLY2D') {
    const orderX = num(get('WS2ORDX')), orderS = num(get('WS2ORDS')), nSpat = num(get('WS2NSPAT'));
    if (orderX >= 0 && orderS >= 0 && nSpat >= 1) {
      const terms = [];
      for (let j = 0; j <= orderS; j++) for (let i = 0; i <= orderX; i++) terms.push([i, j]);
      const c2 = terms.map((_, k) => num(get(`WS2C${k}`)));
      if (c2.every(Number.isFinite)) map = { terms, coeffs: c2, orderX, orderS, nPix, nSpat, rms: num(get('WS2RMS')), points: [], nLines: num(get('WSNLINE')) || 0 };
    }
  }
  return { sol, map, axis };
}

/** Keywords of the original header not to copy into a new image HDU (structure, old solution). */
const STRUCTURAL = /^(SIMPLE|BITPIX|NAXIS\d*|EXTEND|XTENSION|PCOUNT|GCOUNT|BSCALE|BZERO|BLANK|END|EXTNAME|CHECKSUM|DATASUM|ZIMAGE|ZBITPIX|ZNAXIS\d*|ZTILE\d*|ZCMPTYPE|ZNAME\d*|ZVAL\d*|ZQUANTIZ|ZDITHER0|TFIELDS|TTYPE\d+|TFORM\d+|TUNIT\d+|THEAP|TDIM\d+)$/;

/**
 * The cards of a header to keep (as [keyword, value, comment]), with any old
 * WS solution left out; COMMENT and HISTORY cards keep their text.
 */
export function keptCards(header) {
  const out = [];
  for (const c of header?.cards ?? []) {
    const k = (c.keyword ?? '').trim().toUpperCase();
    if (!k || STRUCTURAL.test(k) || WS_KEY.test(k)) continue;
    if (k === 'HISTORY' || k === 'COMMENT') {
      const text = String(c.comment ?? '').trimEnd();
      if (/^\s*(Wavelength solution by Mira (?:MX|FITS) Spec|lambda\(x)/.test(text)) continue;
      out.push([k, undefined, text]);
    } else if (c.value !== undefined && c.value !== null) out.push([k, c.value, c.comment ?? '']);
  }
  return out;
}
