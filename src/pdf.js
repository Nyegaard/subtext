// PDF: find text that is drawn so that nobody can see it — invisible render mode, white fill,
// microscopic size — and recover what it says. A deliberately small interpreter: enough of the
// object model to find fonts and content streams, enough of the text operators to follow state.
import { latin1, utf8, utf16be, bytesOf, pairs, endsInSpace } from './util.js';
import { inflate } from './inflate.js';

function literal(s, i) {
  let out = '', depth = 1;
  for (i++; i < s.length && depth > 0; i++) {
    const c = s[i];
    if (c === '\\') {
      const n = s[++i];
      if (n >= '0' && n <= '7') {
        let oct = n;
        while (oct.length < 3 && s[i + 1] >= '0' && s[i + 1] <= '7') oct += s[++i];
        out += String.fromCharCode(parseInt(oct, 8) & 255);
      } else if (n === '\r' || n === '\n') { if (n === '\r' && s[i + 1] === '\n') i++; }
      else out += { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[n] ?? n;
    } else if (c === '(') { depth++; out += c; }
    else if (c === ')') { if (--depth > 0) out += c; }
    else out += c;
  }
  return [out, i];
}
function hexString(s, i) {
  const end = s.indexOf('>', i);
  let h = s.slice(i + 1, end < 0 ? s.length : end).replace(/[^0-9a-fA-F]/g, '');
  if (h.length % 2) h += '0';
  let out = '';
  for (let k = 0; k < h.length; k += 2) out += String.fromCharCode(parseInt(h.substr(k, 2), 16));
  return [out, end < 0 ? s.length : end + 1];
}
export function pdfTextString(raw) {
  const b = bytesOf(raw);
  if (b[0] === 0xfe && b[1] === 0xff) return utf16be(b.subarray(2));
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return utf8(b.subarray(3));
  return raw;
}

function parseCMap(cmap) {
  const map = new Map();
  const u = (h) => { let o = ''; for (let k = 0; k + 3 < h.length; k += 4) o += String.fromCharCode(parseInt(h.substr(k, 4), 16)); return o; };
  let width = 0, room = 1 << 18; // a font has at most 65536 codes. More is a file that wants to keep us busy
  for (const m of pairs(cmap, 'begincodespacerange', 'endcodespacerange')) {
    for (const r of m.inner.matchAll(/<([0-9a-fA-F]+)>/g)) width = Math.max(width, r[1].length / 2);
  }
  for (const m of pairs(cmap, 'beginbfchar', 'endbfchar')) {
    for (const r of m.inner.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(r[1], 16), u(r[2]));
  }
  for (const m of pairs(cmap, 'beginbfrange', 'endbfrange')) {
    for (const r of m.inner.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]*)>|\[([^[\]]*)\])/g)) {
      const lo = parseInt(r[1], 16), hi = Math.min(parseInt(r[2], 16), lo + 65535, lo + room - 1);
      room -= Math.max(0, hi - lo + 1);
      if (r[3] !== undefined) {
        const base = u(r[3]);
        const head = base.slice(0, -1), last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c++) map.set(c, head + String.fromCharCode(last + c - lo));
      } else {
        const items = [...r[4].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => u(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]);
      }
    }
  }
  return { map, width: width || 1 };
}

async function loadObjects(b, raw) {
  const objs = new Map(); // num -> { dict, s, e, flate }
  const re = /(?<!\d)(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  // the next one from here on. Found once, not once per object
  const next = (find) => { let at = -1; return (from) => { if (at !== Infinity && at < from) { const i = find(from); at = i < 0 ? Infinity : i; } return at; }; };
  const nextEnd = next((from) => raw.indexOf('endobj', from)), nextStream = next((from) => { const s = /stream\r?\n/g; s.lastIndex = from; return s.exec(raw)?.index ?? -1; });
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const endobj = nextEnd(start), st = nextStream(start);
    let o;
    if (st < endobj) {
      const dict = raw.slice(start, st);
      let e = raw.indexOf('endstream', st);
      if (e < 0) e = raw.length;
      o = { dict, s: st + (raw[st + 6] === '\r' ? 8 : 7), e };
      re.lastIndex = e;
    } else {
      o = { dict: raw.slice(start, Math.min(raw.length, start + 65536, endobj)) };
      re.lastIndex = Math.min(raw.length, endobj);
    }
    objs.set(Number(m[1]), o);
  }
  const data = async (o) => {
    if (!o || o.s === undefined) return null;
    if (o.data !== undefined) return o.data;
    let bytes = b.subarray(o.s, o.e);
    const filter = (o.dict.match(/\/Filter\s*(\[[^[\]]*\]|\/\w+)/) || [])[1] || '';
    const filters = [...filter.matchAll(/\/(\w+)/g)].map((x) => x[1]);
    try {
      for (const f of filters) {
        if (f === 'FlateDecode' || f === 'Fl') bytes = await inflate(bytes);
        else if (f === 'ASCIIHexDecode' || f === 'AHx') bytes = bytesOf(hexString('<' + latin1(bytes), 0)[0]);
        else { bytes = null; break; }
      }
    } catch { bytes = null; }
    o.data = bytes;
    return bytes;
  };
  // Objects packed inside compressed object streams.
  for (const [, o] of [...objs]) {
    if (!/\/Type\s*\/ObjStm\b/.test(o.dict)) continue;
    const d = await data(o);
    if (!d) continue;
    const text = latin1(d);
    const said = parseInt((o.dict.match(/\/N\s+(\d+)/) || [])[1], 10) || 0;
    const first = parseInt((o.dict.match(/\/First\s+(\d+)/) || [])[1], 10) || 0;
    const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
    const n = Math.min(said, nums.length >> 1); // however many it says it has
    for (let k = 0; k < n; k++) {
      const num = nums[k * 2], off = nums[k * 2 + 1], next = k + 1 < n ? nums[k * 2 + 3] : text.length - first;
      if (Number.isFinite(num) && !objs.has(num)) objs.set(num, { dict: text.slice(first + off, first + next) });
    }
  }
  return { objs, data };
}

const nearWhite = (c) => c && c[0] >= 0.97 && c[1] >= 0.97 && c[2] >= 0.97;

/**
 * @returns {Promise<{hidden: {text:string, reason:string, certainty:string}[], visible: string,
 *   ocrStreams: number, undecodable: number, encrypted: boolean, properties: {key:string, value:string}[]}>}
 */
export async function analyzePdf(b) {
  const raw = latin1(b);
  const result = { hidden: [], visible: '', ocrStreams: 0, undecodable: 0, encrypted: /\/Encrypt\s+\d+\s+\d+\s+R|\/Encrypt\s*<</.test(raw), properties: [] };
  if (result.encrypted) return result;
  const { objs, data } = await loadObjects(b, raw);

  // Fonts and their ToUnicode maps.
  const fonts = new Map();
  for (const [num, o] of objs) {
    if (!/\/Type\s*\/Font\b/.test(o.dict)) continue;
    const f = { type0: /\/Subtype\s*\/Type0\b/.test(o.dict), cmap: null };
    const tu = o.dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
    if (tu) {
      const d = await data(objs.get(Number(tu[1])));
      if (d) f.cmap = parseCMap(latin1(d));
    }
    fonts.set(num, f);
  }
  const fontNames = new Map();
  const addNames = (body) => {
    for (const m of body.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      const n = Number(m[2]);
      if (!fonts.has(n)) continue;
      if (!fontNames.has(m[1])) fontNames.set(m[1], []);
      if (!fontNames.get(m[1]).includes(n)) fontNames.get(m[1]).push(n);
    }
  };
  for (const [, o] of objs) {
    for (const m of pairs(o.dict, /\/Font\s*<</g, '>>')) addNames(m.inner);
    for (const m of o.dict.matchAll(/\/Font\s+(\d+)\s+\d+\s+R/g)) { const fo = objs.get(Number(m[1])); if (fo) addNames(fo.dict); }
  }
  const chosen = new Map();
  const decode = (bytesStr, fontName) => {
    if (!chosen.has(fontName)) {
      const cands = (fontNames.get(fontName) || []).map((n) => fonts.get(n));
      chosen.set(fontName, cands.find((x) => x.cmap) || cands[0]);
    }
    const f = chosen.get(fontName);
    if (f?.cmap) {
      const w = f.type0 ? Math.max(2, f.cmap.width) : f.cmap.width;
      let out = '';
      for (let i = 0; i + w <= bytesStr.length; i += w) {
        let code = 0;
        for (let k = 0; k < w; k++) code = (code << 8) | bytesStr.charCodeAt(i + k);
        out += f.cmap.map.get(code) ?? (w === 1 && code >= 32 && code < 127 ? String.fromCharCode(code) : '');
      }
      return out;
    }
    if (f?.type0) { result.undecodable += bytesStr.length >> 1; return ''; }
    return bytesStr.replace(/[^\x20-\x7e\xa0-\xff]/g, '');
  };

  for (const [, o] of objs) {
    if (o.s === undefined) continue;
    if (/\/Type\s*\/(?:ObjStm|XRef|Metadata|EmbeddedFile|Font\w*|Pattern)\b|\/Subtype\s*\/Image\b|\/Length1\b|\/FunctionType\b|\/CMapName\b/.test(o.dict)) continue;
    const d = await data(o);
    if (!d || d.length > 32 * 1024 * 1024) continue;
    const s = latin1(d);
    if (!/(?:Tj|TJ|'|")\s/.test(s + ' ') || !/\bBT\b/.test(s)) continue;
    interpret(s, decode, result);
  }

  let effort = 1 << 21; // for long strings only: ones that never end would each be read to the end of the file
  for (const m of raw.matchAll(/\/(Title|Subject|Keywords)\s*(?=\()/g)) {
    if (effort <= 0) break;
    const from = m.index + m[0].length, [v, to] = literal(raw.slice(from, from + 65536), 0);
    effort -= Math.max(0, to - 256);
    const value = pdfTextString(v).trim();
    if (value.length >= 24) result.properties.push({ key: m[1], value });
  }
  result.visible = result.visible.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  result.hidden = result.hidden.map((h) => ({ ...h, text: h.text.replace(/\s+/g, ' ').trim() })).filter((h) => h.text.length > 1);
  return result;
}

// Matrices are [a b c d e f]; mul(M, N) applies M first, then N.
const mul = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
const GAP = '\u0001'; // a horizontal move that may or may not be a word space

/** Horizontal moves become spaces only when the text has no real space characters of its own. */
function settle(t) {
  if (!t.includes(GAP)) return t;
  const body = t.replace(/\u0001/g, '');
  const spaces = (body.match(/ /g) || []).length;
  return spaces * 12 >= body.replace(/\s/g, '').length ? body : t.replace(/\u0001+/g, ' ');
}

function interpret(s, decode, result) {
  let st = { fill: [0, 0, 0], tr: 0, font: '', size: 0, ctm: [1, 0, 0, 1, 0, 0], leading: 0 };
  const saved = [];
  let tm = [1, 0, 0, 1, 0, 0], tlm = tm;
  const fills = []; // painted areas in device space, in paint order: {x0,y0,x1,y1,kind:'dark'|'light'|'image'}
  let path = null; // bounding box of the path being built
  const grow = (x, y) => {
    const [dx, dy] = apply(st.ctm, x, y);
    if (!path) path = { x0: dx, y0: dy, x1: dx, y1: dy };
    else { path.x0 = Math.min(path.x0, dx); path.y0 = Math.min(path.y0, dy); path.x1 = Math.max(path.x1, dx); path.y1 = Math.max(path.y1, dy); }
  };
  const under = (x, y) => {
    for (let k = fills.length - 1; k >= 0; k--) {
      const r = fills[k];
      if (x >= r.x0 - 1 && x <= r.x1 + 1 && y >= r.y0 - 1 && y <= r.y1 + 1) return r.kind;
    }
    return 'page';
  };
  const segs = [];
  let vis = '', visibleChars = 0, invisibleChars = 0, image = false;
  let stack = [], arrays = []; // arrays: where in the stack each open [ is
  const nums = () => stack.filter((x) => typeof x === 'number');

  const show = (bytesStr) => {
    const text = decode(bytesStr, st.font);
    if (!text) return;
    const size = Math.abs(st.size * scaleOf(tm) * scaleOf(st.ctm));
    let reason = '', certainty = 'certain';
    if (st.tr === 3 || st.tr === 7) reason = 'invisible text (render mode 3: neither filled nor stroked)';
    else if (size > 0 && size < 1) reason = `microscopic text (${size.toFixed(2)} pt)`;
    else if (nearWhite(st.fill) && (st.tr === 0 || st.tr === 2 || st.tr === 4 || st.tr === 6)) {
      const [x, y] = apply(mul(tm, st.ctm), 0, 0);
      const bg = under(x, y);
      if (bg === 'image') { reason = 'white text over an image'; certainty = 'possible'; }
      else if (bg !== 'dark') { reason = 'white text on a white background'; certainty = 'likely'; }
    }
    if (reason) {
      if (st.tr === 3) invisibleChars += text.length;
      const last = segs[segs.length - 1];
      if (last && last.reason === reason && last.certainty === certainty && last.open) last.text += text;
      else segs.push({ text, reason, certainty, open: true });
    } else {
      visibleChars += text.length;
      vis += text;
      if (segs.length) segs[segs.length - 1].open = false;
    }
  };
  const gap = (ch) => {
    const last = segs[segs.length - 1];
    if (last?.open && !(endsInSpace(last.text) || last.text.endsWith(GAP))) last.text += ch;
    if (vis && !(endsInSpace(vis) || vis.endsWith(GAP))) vis += ch;
  };
  const moveTo = (next) => {
    const dy = Math.abs(next[5] - tm[5]) + Math.abs(next[4] - tm[4]) * 0; // only vertical movement starts a new line
    tm = next;
    gap(dy > 0.01 ? '\n' : GAP);
  };

  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0') { i++; continue; }
    if (c === '%') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '(') { const [v, j] = literal(s, i); stack.push({ str: v }); i = j; continue; }
    if (c === '<') {
      if (s[i + 1] === '<') {
        let depth = 0;
        for (; i < n; i++) {
          if (s[i] === '<' && s[i + 1] === '<') { depth++; i++; } else if (s[i] === '>' && s[i + 1] === '>') { depth--; i++; if (!depth) { i++; break; } }
        }
        stack.push({ dict: true });
        continue;
      }
      const [v, j] = hexString(s, i);
      stack.push({ str: v });
      i = j;
      continue;
    }
    if (c === '[') { arrays.push(stack.push('[') - 1); i++; continue; }
    if (c === ']') {
      const k = arrays.pop() ?? -1;
      const arr = k >= 0 ? stack.splice(k).slice(1) : [];
      stack.push({ arr });
      i++;
      continue;
    }
    if (c === '/') {
      let j = i + 1;
      while (j < n && !/[\s/<>[\]()%]/.test(s[j])) j++;
      stack.push({ name: s.slice(i + 1, j) });
      i = j;
      continue;
    }
    if ((c >= '0' && c <= '9') || c === '-' || c === '+' || c === '.') {
      let j = i + 1;
      while (j < n && ((s[j] >= '0' && s[j] <= '9') || s[j] === '.' || s[j] === '-')) j++;
      const v = parseFloat(s.slice(i, j));
      stack.push(Number.isFinite(v) ? v : 0);
      i = j;
      continue;
    }
    let j = i;
    while (j < n && /[A-Za-z0-9'"*]/.test(s[j])) j++;
    if (j === i) { i++; continue; }
    const op = s.slice(i, j);
    i = j;
    const a = nums();
    switch (op) {
      case 'q': saved.push({ ...st }); break;
      case 'Q': if (saved.length) st = saved.pop(); break;
      case 'cm': if (a.length >= 6) st.ctm = mul(a.slice(0, 6), st.ctm); break;
      case 'g': if (a.length) st.fill = [a[0], a[0], a[0]]; break;
      case 'rg': if (a.length >= 3) st.fill = a.slice(0, 3); break;
      case 'k': if (a.length >= 4) st.fill = [0, 1, 2].map((x) => (1 - a[x]) * (1 - a[3])); break;
      case 'sc': case 'scn':
        if (a.length === 1) st.fill = [a[0], a[0], a[0]];
        else if (a.length === 3) st.fill = a.slice(0, 3);
        else if (a.length === 4) st.fill = [0, 1, 2].map((x) => (1 - a[x]) * (1 - a[3]));
        else st.fill = null;
        break;
      case 're': if (a.length >= 4) { grow(a[0], a[1]); grow(a[0] + a[2], a[1] + a[3]); grow(a[0], a[1] + a[3]); grow(a[0] + a[2], a[1]); } break;
      case 'm': case 'l': if (a.length >= 2) grow(a[0], a[1]); break;
      case 'c': if (a.length >= 6) { grow(a[0], a[1]); grow(a[2], a[3]); grow(a[4], a[5]); } break;
      case 'v': case 'y': if (a.length >= 4) { grow(a[0], a[1]); grow(a[2], a[3]); } break;
      case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*':
        if (path) fills.push({ ...path, kind: nearWhite(st.fill) ? 'light' : 'dark' });
        path = null;
        break;
      case 'S': case 's': case 'n': path = null; break;
      case 'W': case 'W*': break;
      case 'sh': fills.push({ x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9, kind: 'image' }); break;
      case 'Do': {
        image = true;
        const pts = [apply(st.ctm, 0, 0), apply(st.ctm, 1, 0), apply(st.ctm, 0, 1), apply(st.ctm, 1, 1)];
        fills.push({ x0: Math.min(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), x1: Math.max(...pts.map((p) => p[0])), y1: Math.max(...pts.map((p) => p[1])), kind: 'image' });
        break;
      }
      case 'BT': tm = tlm = [1, 0, 0, 1, 0, 0]; gap('\n'); break;
      case 'ET': gap('\n'); break;
      case 'Tf': { const nm = stack.find((x) => x && x.name !== undefined); if (nm) st.font = nm.name; if (a.length) st.size = a[a.length - 1]; break; }
      case 'Tr': if (a.length) st.tr = a[0]; break;
      case 'TL': if (a.length) st.leading = a[0]; break;
      case 'Tm': if (a.length >= 6) { tlm = a.slice(0, 6); moveTo(tlm); } break;
      case 'TD': if (a.length >= 2) st.leading = -a[1]; // falls through
      case 'Td': if (a.length >= 2) { tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm); moveTo(tlm); } break;
      case 'T*': tlm = mul([1, 0, 0, 1, 0, -st.leading], tlm); tm = tlm; gap('\n'); break;
      case 'Tj': { const x = stack.find((v) => v && v.str !== undefined); if (x) show(x.str); break; }
      case "'": case '"': {
        tlm = mul([1, 0, 0, 1, 0, -st.leading], tlm); tm = tlm; gap('\n');
        const x = stack.find((v) => v && v.str !== undefined);
        if (x) show(x.str);
        break;
      }
      case 'TJ': {
        const x = stack.find((v) => v && v.arr);
        if (x) for (const el of x.arr) { if (el && el.str !== undefined) show(el.str); else if (typeof el === 'number' && el < -180) gap(GAP); }
        break;
      }
      case 'BI': { const e = s.slice(i).search(/\sEI(?=\s|$)/); i = e < 0 ? n : i + e + 3; break; }
      default: break;
    }
    stack = []; arrays = [];
  }

  result.visible += settle(vis) + '\n';
  // A page whose only text is invisible and sits over an image is a scan with an OCR layer.
  const ocr = image && invisibleChars > 40 && visibleChars < invisibleChars * 0.05;
  if (ocr) result.ocrStreams++;
  for (const g of segs) {
    if (ocr && g.reason.startsWith('invisible')) continue;
    result.hidden.push({ text: settle(g.text), reason: g.reason, certainty: g.certainty });
  }
}
