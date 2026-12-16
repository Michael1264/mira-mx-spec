/**
 * Image arithmetic: a new image from an expression in the open images, such as
 *   A - B                       (A - 0.95*B) / C            A / A.EXPTIME * 60
 *   max(A, B)                   median(A, B, C, D)          where(A > 60000, NaN, A)
 *   2.5*log10(B/A)              A / A.median                clip(A - B, 0, 1000)
 * Images are named by letters, A for the first image in the Images list, B
 * for the second, and so on, in capitals or lower case (since November 21,
 * 2026; e and pi are the constants, E and PI the images). Pixel by pixel: + − * / % and ^ (or **, power),
 * comparisons < <= > >= == != (1 when true, 0 when false), && || ! (and, or,
 * not), and the functions below; numbers, pi, e, NaN and inf. A.KEYWORD is a
 * number from image A's header (such as A.EXPTIME), and A.median, A.mean,
 * A.sigma, A.min and A.max are A's own statistics (lower case). A blank (NaN)
 * pixel gives a blank result, except in min, max, median and mean of
 * several images, which leave it out, and in where.
 *
 * A small expression language, parsed here and never passed to eval: the
 * expression is compiled into a tree of functions evaluated at each pixel.
 * Any range of pixels can be evaluated at a time, so large images can be
 * done in strips. No DOM dependencies.
 */

const OPS = ['**', '==', '!=', '<>', '<=', '>=', '&&', '||', '+', '-', '*', '/', '%', '^', '<', '>', '!', '(', ')', ',', '.'];

/** The functions: name → [min args, max args, f]. Variadic ones get an array. */
const median = (v) => { const a = v.filter((x) => x === x).sort((p, q) => p - q); const n = a.length; return n ? (n & 1 ? a[n >> 1] : (a[n / 2 - 1] + a[n / 2]) / 2) : NaN; };
export const IMAGE_MATH_FUNCTIONS = {
  abs: [1, 1, Math.abs], sqrt: [1, 1, Math.sqrt], exp: [1, 1, Math.exp], log: [1, 1, Math.log], ln: [1, 1, Math.log], log10: [1, 1, Math.log10],
  sin: [1, 1, Math.sin], cos: [1, 1, Math.cos], tan: [1, 1, Math.tan], asin: [1, 1, Math.asin], acos: [1, 1, Math.acos], atan: [1, 1, Math.atan],
  atan2: [2, 2, Math.atan2], pow: [2, 2, Math.pow], hypot: [2, 2, Math.hypot], floor: [1, 1, Math.floor], ceil: [1, 1, Math.ceil], round: [1, 1, Math.round], sign: [1, 1, Math.sign],
  clip: [3, 3, (x, lo, hi) => (x === x ? Math.min(hi, Math.max(lo, x)) : NaN)],
  isnan: [1, 1, (x) => (x === x ? 0 : 1)],
  min: [1, 64, (v) => { let m = Infinity, n = 0; for (const x of v) if (x === x) { n++; if (x < m) m = x; } return n ? m : NaN; }],
  max: [1, 64, (v) => { let m = -Infinity, n = 0; for (const x of v) if (x === x) { n++; if (x > m) m = x; } return n ? m : NaN; }],
  mean: [1, 64, (v) => { let s = 0, n = 0; for (const x of v) if (x === x) { s += x; n++; } return n ? s / n : NaN; }],
  median: [1, 64, median],
  where: [3, 3, null], // where(condition, if true, if false): only the branch chosen is evaluated
};
const VARIADIC = new Set(['min', 'max', 'mean', 'median']);
const CONSTANTS = { pi: Math.PI, e: Math.E, nan: NaN, inf: Infinity };
const STATS = ['median', 'mean', 'sigma', 'min', 'max'];

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      out.push({ t: 'num', v: Number(m[0]), at: i });
      i += m[0].length;
      continue;
    }
    // A header keyword after "A.": FITS keywords may have hyphens (A.CCD-TEMP)
    if (out.length && out[out.length - 1].t === 'op' && out[out.length - 1].v === '.' && /[A-Za-z0-9_]/.test(c)) {
      const w = /^[A-Za-z0-9_][A-Za-z0-9_-]*/.exec(src.slice(i))[0].replace(/-+$/, '');
      out.push({ t: 'id', v: w, at: i });
      i += w.length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const w = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))[0];
      const low = w.toLowerCase();
      if (low === 'and' || low === 'or' || low === 'not') out.push({ t: 'op', v: low === 'and' ? '&&' : low === 'or' ? '||' : '!', at: i });
      else out.push({ t: 'id', v: w, at: i });
      i += w.length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new SyntaxError(`Unexpected “${c}” at position ${i + 1}.`);
    out.push({ t: 'op', v: op === '**' ? '^' : op === '<>' ? '!=' : op, at: i });
    i += op.length;
  }
  return out;
}

/**
 * Parse an expression into a tree: {k: 'num', v} | {k: 'img', name} |
 * {k: 'key', name, key} | {k: 'un', op, a} | {k: 'bin', op, a, b} |
 * {k: 'fn', name, args}.
 */
export function parseImageExpression(src) {
  const toks = tokenize(String(src ?? ''));
  if (!toks.length) throw new SyntaxError('Type an expression, such as A - B.');
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;
  const expect = (v) => { if (!isOp(v)) throw new SyntaxError(`Expected “${v}”${peek() ? ` at position ${peek().at + 1}` : ' at the end'}.`); p++; };
  const binary = (next, ops) => () => {
    let a = next();
    while (peek()?.t === 'op' && ops.includes(peek().v)) { const op = toks[p++].v; a = { k: 'bin', op, a, b: next() }; }
    return a;
  };
  const primary = () => {
    const t = toks[p];
    if (!t) throw new SyntaxError('The expression ends too soon.');
    if (t.t === 'num') { p++; return { k: 'num', v: t.v }; }
    if (t.t === 'op' && t.v === '(') { p++; const e = or(); expect(')'); return e; }
    if (t.t === 'id') {
      p++;
      const low = t.v.toLowerCase();
      if (isOp('(')) {
        const def = IMAGE_MATH_FUNCTIONS[low];
        if (!def) throw new SyntaxError(`There is no function “${t.v}”.`);
        p++;
        const args = [];
        if (!isOp(')')) { args.push(or()); while (isOp(',')) { p++; args.push(or()); } }
        expect(')');
        if (args.length < def[0] || args.length > def[1]) throw new SyntaxError(`${low}() takes ${def[0] === def[1] ? def[0] : `${def[0]} to ${def[1]}`} argument${def[1] === 1 ? '' : 's'}.`);
        return { k: 'fn', name: low, args };
      }
      // An image: one or two letters, in capitals or lower case (a, b… are A, B…), except the
      // constants e and pi, which are constants unless written in capitals (E and PI are images)
      if (/^[A-Za-z]{1,2}$/.test(t.v) && !(low in CONSTANTS && t.v !== t.v.toUpperCase())) {
        const name = t.v.toUpperCase();
        if (isOp('.')) {
          p++;
          const k = toks[p];
          if (k?.t !== 'id') throw new SyntaxError(`Expected a header keyword after ${t.v}.`);
          p++;
          return { k: 'key', name, key: k.v };
        }
        return { k: 'img', name };
      }
      if (low in CONSTANTS) return { k: 'num', v: CONSTANTS[low] };
      throw new SyntaxError(`“${t.v}” is not an image (A, B, C…), a constant or a function.`);
    }
    throw new SyntaxError(`Unexpected “${t.v}” at position ${t.at + 1}.`);
  };
  const power = () => {
    const a = primary();
    if (isOp('^')) { p++; return { k: 'bin', op: '^', a, b: unary() }; }
    return a;
  };
  const unary = () => {
    if (isOp('-') || isOp('+') || isOp('!')) { const op = toks[p++].v; return { k: 'un', op, a: unary() }; }
    return power();
  };
  const mul = binary(unary, ['*', '/', '%']);
  const add = binary(mul, ['+', '-']);
  const cmp = binary(add, ['<', '<=', '>', '>=', '==', '!=']);
  const and = binary(cmp, ['&&']);
  const or = binary(and, ['||']);
  const tree = or();
  if (p < toks.length) throw new SyntaxError(`Unexpected “${toks[p].v}” at position ${toks[p].at + 1}.`);
  return tree;
}

/** The images an expression uses (letters), in order of first use. */
export function expressionImages(tree) {
  const out = [];
  const walk = (n) => {
    if (n.k === 'img' || n.k === 'key') { if (!out.includes(n.name)) out.push(n.name); }
    if (n.a) walk(n.a); if (n.b) walk(n.b);
    for (const a of n.args ?? []) walk(a);
  };
  walk(tree);
  return out;
}

/** The letter of the image at a 0-based position: A … Z, then AA, AB … */
/** The 0-based position of the image with a letter (the inverse of imageLetter). */
export const letterIndex = (name) => (name.length === 1 ? name.charCodeAt(0) - 65 : (name.charCodeAt(0) - 64) * 26 + name.charCodeAt(1) - 65);
export const imageLetter = (i) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));

/** Robust statistics of an image for A.median and the like. */
export function imageStats(data) {
  const step = Math.max(1, Math.floor(data.length / 200000));
  const v = [];
  let s = 0, mn = Infinity, mx = -Infinity, n = 0;
  for (let i = 0; i < data.length; i++) { const x = data[i]; if (x === x && x !== Infinity && x !== -Infinity) { s += x; n++; if (x < mn) mn = x; if (x > mx) mx = x; if (i % step === 0) v.push(x); } }
  const med = median(v);
  const dev = v.map((x) => Math.abs(x - med));
  return { median: med, mean: n ? s / n : NaN, sigma: 1.4826 * median(dev), min: n ? mn : NaN, max: n ? mx : NaN };
}

/**
 * Compile an expression for images.
 * @param {string} src
 * @param {(name: string) => ({data: ArrayLike<number>, variance?: ArrayLike<number>, header?: {get(k: string): any}, stats?: () => object}|null)} resolve  an image by letter
 *   (with variance images for every image used, evaluateVariance gives the result's)
 * @returns {{at: (i: number) => number, images: string[], tree: object, evaluate: (out: Float32Array|Float64Array, i0?: number, i1?: number, offset?: number) => Float32Array|Float64Array}}
 *   (the values are worked out in 64 bits; `out` of 64-bit values keeps them all)
 *   at(i): the value at pixel i; evaluate fills out[i - offset] for pixels i0 ≤ i < i1
 */
export function compileImageExpression(src, resolve) {
  const tree = parseImageExpression(src);
  const images = expressionImages(tree);
  const got = new Map();
  for (const name of images) {
    const im = resolve(name);
    if (!im) throw new SyntaxError(`There is no image ${name}.`);
    got.set(name, im);
  }
  const statsOf = new Map();
  // One image's value can be nudged by `pert.delta` (for the variance's derivatives)
  const pert = { name: null, delta: 0 };
  const build = (n) => {
    switch (n.k) {
      case 'num': { const v = n.v; return () => v; }
      case 'img': { const d = got.get(n.name).data, name = n.name; return (i) => (pert.name === name ? d[i] + pert.delta : d[i]); }
      case 'key': {
        const im = got.get(n.name);
        let v;
        if (STATS.includes(n.key)) {
          if (!statsOf.has(n.name)) statsOf.set(n.name, im.stats ? im.stats() : imageStats(im.data));
          v = statsOf.get(n.name)[n.key];
        } else {
          const raw = im.header?.get(n.key.toUpperCase());
          v = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
          if (v === undefined) throw new SyntaxError(`Image ${n.name} has no number ${n.key.toUpperCase()} in its header.`);
        }
        return () => v;
      }
      case 'un': {
        const a = build(n.a);
        if (n.op === '-') return (i) => -a(i);
        if (n.op === '!') return (i) => { const x = a(i); return x === x ? (x ? 0 : 1) : NaN; };
        return a;
      }
      case 'bin': {
        const a = build(n.a), b = build(n.b);
        switch (n.op) {
          case '+': return (i) => a(i) + b(i);
          case '-': return (i) => a(i) - b(i);
          case '*': return (i) => a(i) * b(i);
          case '/': return (i) => a(i) / b(i);
          case '%': return (i) => a(i) % b(i);
          case '^': return (i) => a(i) ** b(i);
          case '<': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(x < y) : NaN; };
          case '<=': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(x <= y) : NaN; };
          case '>': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(x > y) : NaN; };
          case '>=': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(x >= y) : NaN; };
          case '==': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(x === y) : NaN; };
          case '!=': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(x !== y) : NaN; };
          case '&&': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(!!x && !!y) : NaN; };
          case '||': return (i) => { const x = a(i), y = b(i); return x === x && y === y ? +(!!x || !!y) : NaN; };
          default: throw new SyntaxError(`Unknown operator ${n.op}.`);
        }
      }
      case 'fn': {
        const args = n.args.map(build);
        if (n.name === 'where') { const [c, t, f] = args; return (i) => { const x = c(i); return x !== x ? NaN : x ? t(i) : f(i); }; }
        const fn = IMAGE_MATH_FUNCTIONS[n.name][2];
        if (VARIADIC.has(n.name)) { const buf = new Array(args.length); return (i) => { for (let k = 0; k < args.length; k++) buf[k] = args[k](i); return fn(buf); }; }
        if (args.length === 1) { const [x] = args; return (i) => fn(x(i)); }
        if (args.length === 2) { const [x, y] = args; return (i) => fn(x(i), y(i)); }
        return (i) => fn(...args.map((g) => g(i)));
      }
      default: throw new SyntaxError('Unknown expression.');
    }
  };
  const at = build(tree);
  // The variance, when every image used has a variance image: first-order error propagation,
  // σ² = Σ (∂f/∂X)² σ²_X, each derivative by a central difference at the pixel
  const withVar = images.length > 0 && images.every((nm) => { const v = got.get(nm).variance; return v && v.length === got.get(nm).data.length; });
  return {
    at, images, tree, withVariance: withVar,
    evaluate(out, i0 = 0, i1 = out.length, offset = i0) {
      for (let i = i0; i < i1; i++) out[i - offset] = at(i);
      return out;
    },
    /** The result's variance for pixels i0 ≤ i < i1, into out[i − offset] (null without variance images). */
    evaluateVariance(out, i0 = 0, i1 = out.length, offset = i0) {
      if (!withVar) return null;
      const ops = images.map((nm) => ({ nm, d: got.get(nm).data, v: got.get(nm).variance }));
      for (let i = i0; i < i1; i++) {
        let s = 0;
        for (const { nm, d, v } of ops) {
          const vi = v[i];
          if (!(vi > 0)) continue;
          const h = 1e-3 * Math.max(Math.sqrt(vi), Math.abs(d[i]) * 1e-3, 1e-12);
          pert.name = nm; pert.delta = h; const fp = at(i);
          pert.delta = -h; const fm = at(i);
          const D = (fp - fm) / (2 * h);
          if (D === D) s += D * D * vi;
        }
        pert.name = null; pert.delta = 0;
        out[i - offset] = at(i) === at(i) ? s : NaN;
      }
      return out;
    },
  };
}
