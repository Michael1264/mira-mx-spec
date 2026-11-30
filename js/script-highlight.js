/**
 * Syntax colors for the Script window's editor: JavaScript text turned into
 * HTML with a <span class="t-…"> around each comment, string, number, keyword,
 * literal (true, false, null…) and call of Mira MX Spec (`mira` and the name after
 * `mira.`). Inside a template string each ${…} part is colored as code.
 *
 * The editor stays a plain <textarea> (so typing, undo, copy and paste are
 * the browser's own); this HTML is drawn in a <pre> exactly underneath it,
 * with the textarea's text made transparent. One pass over the text, no
 * library. Regular-expression literals are not recognized (a / is always
 * shown as an operator), which keeps the scan simple and never colors
 * anything wrongly as a comment or string.
 */

export const KEYWORDS = new Set(('async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield').split(' '));
export const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);

const NUMBER = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?/;
const IDENT = /^[A-Za-z_$][\w$]*/;
const esc = (s) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
const span = (cls, s) => (s ? `<span class="t-${cls}">${esc(s)}</span>` : '');

/** Is the word at position i a property name (after a dot, not after the spread `...`)? */
function afterDot(src, i) {
  let b = i - 1;
  while (b >= 0 && (src[b] === ' ' || src[b] === '\t' || src[b] === '\n' || src[b] === '\r')) b--;
  return b >= 0 && src[b] === '.' && !(src[b - 1] === '.' && src[b - 2] === '.');
}

/** A template string starting at src[i] (a backquote): its text as a string, each ${…} part as code. */
function template(src, i) {
  const n = src.length;
  let html = '', j = i + 1, start = i;
  while (j < n && src[j] !== '`') {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === '$' && src[j + 1] === '{') {
      html += span('string', src.slice(start, j)) + span('punct', '${');
      let depth = 1, k = j + 2;
      while (k < n && depth) { if (src[k] === '{') depth++; else if (src[k] === '}') depth--; if (depth) k++; }
      html += highlight(src.slice(j + 2, k)) + (k < n ? span('punct', '}') : '');
      j = k + 1; start = j;
      continue;
    }
    j++;
  }
  const end = Math.min(n, j + 1);
  return { html: html + span('string', src.slice(start, end)), end };
}

/** JavaScript source → HTML with its comments, strings, numbers, keywords, literals and Mira calls in spans. */
export function highlight(src) {
  const n = src.length;
  let out = '', i = 0, miraNext = false;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { let j = src.indexOf('\n', i); if (j < 0) j = n; out += span('comment', src.slice(i, j)); i = j; continue; }
    if (c === '/' && d === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; out += span('comment', src.slice(i, j)); i = j; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      j = src[j] === c ? j + 1 : Math.min(j, n); // an unfinished string ends at its line's end
      out += span('string', src.slice(i, j)); i = j; miraNext = false;
      continue;
    }
    if (c === '`') { const r = template(src, i); out += r.html; i = r.end; miraNext = false; continue; }
    if ((c >= '0' && c <= '9') || (c === '.' && d >= '0' && d <= '9')) {
      const p = src[i - 1] || '';
      const m = !/[\w$]/.test(p) && NUMBER.exec(src.slice(i, i + 64));
      if (m) { out += span('number', m[0]); i += m[0].length; miraNext = false; continue; }
    }
    if (/[A-Za-z_$]/.test(c)) {
      const w = IDENT.exec(src.slice(i, i + 256))[0];
      const prop = afterDot(src, i);
      let cls = null;
      if (miraNext) cls = 'mira';
      else if (w === 'mira' && !prop) cls = 'mira';
      else if (!prop && KEYWORDS.has(w)) cls = 'keyword';
      else if (!prop && LITERALS.has(w)) cls = 'literal';
      out += cls ? span(cls, w) : esc(w);
      // `mira.name`: the name after the dot is Mira's too
      miraNext = w === 'mira' && !prop && src[i + w.length] === '.';
      i += w.length;
      continue;
    }
    if (c !== '.') miraNext = false;
    out += esc(c);
    i++;
  }
  return out;
}
