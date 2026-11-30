/**
 * Row filters for tables, such as
 *   energy > 500 and ccd_id == 7
 *   (pi >= 35 && pi <= 548) || grade == 0
 *   name == "M 51"      not flag      energy / 1000 > 2.5
 *
 * A small expression language, parsed here and never passed to eval:
 * column names (any case; quote odd ones as `col name`), numbers, strings in
 * '…' or "…", arithmetic + − * / %, comparisons == = != <> < <= > >=,
 * and / && , or / || , not / ! and parentheses. A blank cell compares false.
 * No DOM dependencies.
 */

const OPS = ['==', '!=', '<>', '<=', '>=', '&&', '||', '=', '<', '>', '+', '-', '*', '/', '%', '!', '(', ')'];

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c) && /[0-9]/.test(src[i] === '.' ? src[i + 1] ?? '' : c)) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      out.push({ t: 'num', v: Number(m[0]), at: i });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new SyntaxError(`Missing closing ${c}`);
      out.push({ t: 'str', v: src.slice(i + 1, end), at: i });
      i = end + 1;
      continue;
    }
    if (c === '`') {
      const end = src.indexOf('`', i + 1);
      if (end < 0) throw new SyntaxError('Missing closing `');
      out.push({ t: 'id', v: src.slice(i + 1, end), at: i });
      i = end + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const w = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))[0];
      const low = w.toLowerCase();
      if (low === 'and' || low === 'or' || low === 'not') out.push({ t: 'op', v: low === 'and' ? '&&' : low === 'or' ? '||' : '!', at: i });
      else if (low === 'true' || low === 'false') out.push({ t: 'num', v: low === 'true' ? 1 : 0, at: i });
      else out.push({ t: 'id', v: w, at: i });
      i += w.length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new SyntaxError(`Unexpected '${c}' at ${i + 1}`);
    out.push({ t: 'op', v: op === '=' ? '==' : op === '<>' ? '!=' : op, at: i });
    i += op.length;
  }
  return out;
}

const PREC = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

/**
 * Compile a filter.
 * @param {string} src
 * @param {(name: string) => ({get: (row: number) => any, name: string}|null)} resolve  column lookup
 * @returns {{test: (row: number) => boolean, columns: string[]}}
 */
export function compileFilter(src, resolve) {
  const toks = tokenize(String(src));
  if (!toks.length) return { test: () => true, columns: [] };
  let p = 0;
  const used = new Set();
  const peek = () => toks[p];
  const expect = (v) => {
    const t = toks[p];
    if (!t || t.v !== v) throw new SyntaxError(`Expected '${v}'${t ? ` at ${t.at + 1}` : ' at the end'}`);
    p++;
  };

  function primary() {
    const t = toks[p++];
    if (!t) throw new SyntaxError('The filter ends too soon');
    if (t.t === 'num' || t.t === 'str') { const v = t.v; return () => v; }
    if (t.t === 'id') {
      const col = resolve(t.v);
      if (!col) throw new SyntaxError(`No column named '${t.v}'`);
      used.add(col.name);
      return col.get;
    }
    if (t.v === '(') { const e = expr(0); expect(')'); return e; }
    if (t.v === '!') { const e = unary(); return (r) => !truthy(e(r)); }
    if (t.v === '-') { const e = unary(); return (r) => -e(r); }
    if (t.v === '+') return unary();
    throw new SyntaxError(`Unexpected '${t.v}' at ${t.at + 1}`);
  }
  const unary = primary;

  function expr(minPrec) {
    let left = unary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op' || !(t.v in PREC) || PREC[t.v] < minPrec) return left;
      p++;
      const right = expr(PREC[t.v] + 1);
      left = binary(t.v, left, right);
    }
  }

  const test = expr(0);
  if (p < toks.length) throw new SyntaxError(`Unexpected '${toks[p].v}' at ${toks[p].at + 1}`);
  return { test: (r) => truthy(test(r)), columns: [...used] };
}

const blank = (v) => v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));
const truthy = (v) => !blank(v) && v !== 0 && v !== false && v !== '';

function binary(op, a, b) {
  const cmp = (f) => (r) => { const x = a(r), y = b(r); return blank(x) || blank(y) ? false : f(norm(x, y), norm(y, x)); };
  switch (op) {
    case '&&': return (r) => truthy(a(r)) && truthy(b(r));
    case '||': return (r) => truthy(a(r)) || truthy(b(r));
    case '==': return cmp((x, y) => x === y);
    case '!=': return cmp((x, y) => x !== y);
    case '<': return cmp((x, y) => x < y);
    case '<=': return cmp((x, y) => x <= y);
    case '>': return cmp((x, y) => x > y);
    case '>=': return cmp((x, y) => x >= y);
    case '+': return (r) => a(r) + b(r);
    case '-': return (r) => a(r) - b(r);
    case '*': return (r) => a(r) * b(r);
    case '/': return (r) => a(r) / b(r);
    case '%': return (r) => a(r) % b(r);
    default: throw new SyntaxError(`Unknown operator ${op}`);
  }
}

/** Compare text without regard to case or trailing blanks; booleans as 1 / 0. */
function norm(v, other) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') return typeof other === 'number' ? Number(v) : v.trim().toLowerCase();
  return v;
}
