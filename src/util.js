// Shared helpers. Everything in src/ except cli.js runs unchanged in Node and in browsers.

export const SEVERITIES = ['info', 'low', 'medium', 'high'];
export const sevRank = (s) => SEVERITIES.indexOf(s);

const td8 = new TextDecoder('utf-8', { fatal: false });
export const utf8 = (b) => td8.decode(b);
export const utf16le = (b) => new TextDecoder('utf-16le').decode(b);
export const utf16be = (b) => new TextDecoder('utf-16be').decode(b);

export function latin1(b, start = 0, end = b.length) {
  let s = '';
  const CH = 0x8000;
  for (let i = start; i < end; i += CH) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(end, i + CH)));
  return s;
}
export const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
export const u16 = (b, o, le = true) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
export const u32 = (b, o, le = true) =>
  (le ? b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24) : (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

export function startsWith(b, sig, at = 0) {
  if (b.length < at + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (b[at + i] !== (typeof sig === 'string' ? sig.charCodeAt(i) : sig[i])) return false;
  }
  return true;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', zwnj: '\u200c', zwj: '\u200d', shy: '\u00ad', lrm: '\u200e', rlm: '\u200f', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·' };
export function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return ENT[e] ?? ENT[e.toLowerCase()] ?? m;
  });
}

export function clip(s, n = 160) {
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
export const uniq = (a) => [...new Set(a.filter((x) => x !== null && x !== undefined && x !== ''))];
export function list(a, n = 5) {
  const u = uniq(a);
  return u.slice(0, n).join(', ') + (u.length > n ? ` (+${u.length - n} more)` : '');
}

// ---- one pass over text that may have been made to be slow ----------------------------------
// A file to be checked is a file nobody trusts. /<!--[\s\S]*?-->/g looks harmless, but on a page of
// nothing but "<!--" it reads to the end of the file once for every one of them.

/** Every stretch from `open` (a string or a /g regex) to the next `close`, each character read once. */
export function* pairs(s, open, close) {
  let i = 0;
  for (;;) {
    let at, len;
    if (typeof open === 'string') { at = s.indexOf(open, i); len = open.length; }
    else { open.lastIndex = i; const m = open.exec(s); at = m ? m.index : -1; len = m ? m[0].length : 0; }
    if (at < 0) return;
    const e = s.indexOf(close, at + len);
    if (e < 0) return; // nothing closes this one, so nothing closes the ones after it
    i = e + close.length;
    yield { index: at, end: i, inner: s.slice(at + len, e), all: s.slice(at, i) };
  }
}
export function cutPairs(s, open, close) {
  let out = '', i = 0;
  for (const p of pairs(s, open, close)) { out += s.slice(i, p.index); i = p.end; }
  return out + s.slice(i);
}
/** Without the characters of `set` at its end. */
export function trimEndOf(s, set) {
  let e = s.length;
  while (e > 0 && set.includes(s[e - 1])) e--;
  return s.slice(0, e);
}
export const endsInSpace = (s) => s !== '' && /\s/.test(s[s.length - 1]);
/** line number of any position */
export function lineFinder(s) {
  const nl = [];
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) nl.push(i);
  return (at) => {
    let lo = 0, hi = nl.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (nl[mid] < at) lo = mid + 1; else hi = mid; }
    return lo + 1;
  };
}
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const hex = (cp) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
export const words = (s) => (s.trim().match(/\S+/g) || []).length;

export function isProbablyText(b) {
  const n = Math.min(b.length, 8192);
  if (startsWith(b, [0xff, 0xfe]) || startsWith(b, [0xfe, 0xff])) return true;
  let ctl = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i];
    if (c === 0) return false;
    if (c < 9 || (c > 13 && c < 32 && c !== 27)) ctl++;
  }
  return n === 0 || ctl / n < 0.1;
}
export function decodeText(b) {
  if (startsWith(b, [0xff, 0xfe])) return utf16le(b.subarray(2));
  if (startsWith(b, [0xfe, 0xff])) return utf16be(b.subarray(2));
  return utf8(b);
}

/**
 * A finding. `hidden` carries the concealed text itself (when it could be recovered),
 * `line` is 1-based where known.
 */
export function finding(severity, code, title, detail, extra = {}) {
  return { severity, code, title, detail: detail || '', ...extra };
}
