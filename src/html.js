// HTML: separate what a browser would show a person from what is merely present in the markup.
// A small forgiving tokenizer plus inline-style / <style>-rule evaluation. No DOM, no dependencies.
import { decodeEntities, cutPairs, endsInSpace } from './util.js';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noembed', 'noframes', 'plaintext']);
const BLOCK = new Set(['p', 'div', 'br', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer', 'table', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'td', 'th', 'dt', 'dd', 'figcaption', 'main', 'nav', 'aside', 'form', 'title']);
const AUTOCLOSE = { p: ['p'], li: ['li'], option: ['option'], tr: ['tr', 'td', 'th'], td: ['td', 'th'], th: ['td', 'th'], dt: ['dt', 'dd'], dd: ['dt', 'dd'] };
const UTILITY_HIDDEN = /^(sr-only|visually-hidden|visuallyhidden|screen-reader-text|screen-reader-only|d-none|hidden|hide|is-hidden|u-hidden|invisible|offscreen|element-invisible|a11y-hidden|show-for-sr)$/;
const RELEVANT = /^(display|visibility|opacity|font-size|color|background|background-color|position|left|top|right|bottom|margin-left|text-indent|clip|clip-path|width|height|max-height|max-width|overflow|transform|line-height)$/;

const NAMED = { white: [255, 255, 255], black: [0, 0, 0], snow: [255, 250, 250], ivory: [255, 255, 240], ghostwhite: [248, 248, 255], whitesmoke: [245, 245, 245], floralwhite: [255, 250, 240], azure: [240, 255, 255], red: [255, 0, 0], blue: [0, 0, 255], green: [0, 128, 0], gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], yellow: [255, 255, 0], navy: [0, 0, 128] };

export function parseColor(v) {
  if (!v) return null;
  v = v.trim().toLowerCase();
  if (v === 'transparent') return { rgb: [0, 0, 0], a: 0 };
  if (NAMED[v]) return { rgb: NAMED[v], a: 1 };
  let m = v.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    const h = m[1];
    if (h.length === 3 || h.length === 4) return { rgb: [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16)), a: h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1 };
    if (h.length === 6 || h.length === 8) return { rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)), a: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
    return null;
  }
  m = v.match(/^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    const ch = (x) => (x.endsWith('%') ? (parseFloat(x) * 255) / 100 : parseFloat(x));
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { rgb: [ch(m[1]), ch(m[2]), ch(m[3])], a };
  }
  m = v.match(/^hsla?\(\s*[\d.]+(?:deg)?[\s,]+[\d.]+%[\s,]+([\d.]+)%(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    const l = parseFloat(m[1]);
    const a = m[2] === undefined ? 1 : m[2].endsWith('%') ? parseFloat(m[2]) / 100 : parseFloat(m[2]);
    if (l >= 99) return { rgb: [255, 255, 255], a };
    if (l <= 1) return { rgb: [0, 0, 0], a };
    return a === 0 ? { rgb: [0, 0, 0], a: 0 } : null;
  }
  return null;
}
const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

function px(v) {
  if (v === undefined) return null;
  const m = String(v).trim().match(/^(-?[\d.]+)(px|pt|em|rem|ex|ch|%|vw|vh|in|cm|mm)?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const k = { px: 1, pt: 1.333, em: 16, rem: 16, ex: 8, ch: 8, '%': 0.16, vw: 12, vh: 8, in: 96, cm: 37.8, mm: 3.78 }[m[2] || 'px'];
  return n * k;
}

export function parseDecls(style) {
  const d = {};
  for (const part of style.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    if (RELEVANT.test(k)) d[k] = part.slice(i + 1).replace(/!important/i, '').trim().toLowerCase();
  }
  return d;
}

function parseStyles(html) {
  const rules = [];
  const open = /<style\b/gi, close = /<\/style\s*>/gi;
  while (open.exec(html)) {
    const from = html.indexOf('>', open.lastIndex);
    close.lastIndex = from;
    const m = from < 0 ? null : close.exec(html);
    if (!m) break;
    open.lastIndex = close.lastIndex;
    const css = cutPairs(html.slice(from + 1, m.index), '/*', '*/');
    for (const r of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decls = parseDecls(r[2]);
      if (!Object.keys(decls).length) continue;
      for (let sel of r[1].split(',')) {
        sel = sel.trim();
        if (!sel || /[\s>+~:[*]/.test(sel)) continue; // descendant/pseudo/attribute selectors would need a real DOM
        const tag = (sel.match(/^[a-z][a-z0-9-]*/i) || [''])[0].toLowerCase();
        const id = (sel.match(/#([\w-]+)/) || [])[1];
        const classes = [...sel.matchAll(/\.([\w-]+)/g)].map((x) => x[1]);
        if (tag || id || classes.length) rules.push({ tag, id, classes, decls, text: sel });
      }
    }
  }
  // By what an element must have, so that each one is only held against rules that may fit it.
  const by = new Map();
  rules.forEach((r, order) => {
    const k = r.id ? '#' + r.id : r.classes.length ? '.' + r.classes[0] : r.tag;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push({ ...r, order });
  });
  return by;
}
const rulesFor = (by, tag, attrs, classes) => (by.size ? ['#' + attrs.id, tag, ...[...classes].map((c) => '.' + c)].flatMap((k) => by.get(k) || []).sort((a, b) => a.order - b.order) : []);
const hasStylesheet = (html) => {
  const re = /<link\b/gi;
  while (re.exec(html)) {
    const e = html.indexOf('>', re.lastIndex);
    if (/stylesheet/i.test(parseAttrs(html.slice(re.lastIndex, e < 0 ? html.length : e)).rel || '')) return true;
    if (e < 0) break;
    re.lastIndex = e;
  }
  return false;
};
/** The first of several values, without breaking up rgb(1, 2, 3). */
function firstValue(v) {
  let depth = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '(') depth++; else if (v[i] === ')') depth--; else if (depth <= 0 && /\s/.test(v[i])) return v.slice(0, i);
  }
  return v;
}

function parseAttrs(src) {
  const a = {};
  for (const m of src.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const k = m[1].toLowerCase();
    if (!(k in a)) a[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return a;
}

/** Why (if at all) does this element's own styling hide its text? */
function evaluate(tag, attrs, parent, rules, ctx) {
  const d = {};
  const classes = (attrs.class || '').split(/\s+/).filter(Boolean);
  let via = '';
  const has = new Set(classes);
  for (const r of rulesFor(rules, tag, attrs, has)) {
    if (r.tag && r.tag !== tag) continue;
    if (r.id && r.id !== attrs.id) continue;
    if (!r.classes.every((c) => has.has(c))) continue;
    Object.assign(d, r.decls);
    via = r.text;
  }
  const inline = attrs.style ? parseDecls(attrs.style) : {};
  Object.assign(d, inline);
  const src = (k) => (k in inline ? 'inline style' : `stylesheet rule "${via}"`);
  const hide = (reason, certainty, k) => ({ reason: k ? `${reason} (${src(k)})` : reason, certainty });

  const st = {
    color: parent.color, bg: parent.bg, bgKnown: parent.bgKnown, hidden: null,
    unhide: d.visibility === 'visible' || (d.display && d.display !== 'none' && false),
  };
  if (attrs.bgcolor) { const c = parseColor(attrs.bgcolor); if (c && c.a > 0) { st.bg = c.rgb; st.bgKnown = true; } }
  const bgDecl = d['background-color'] || d.background;
  if (bgDecl) {
    const c = parseColor(firstValue(bgDecl)) || parseColor(bgDecl);
    if (c && c.a > 0.5) { st.bg = c.rgb; st.bgKnown = true; }
    else if (/url\(|gradient/.test(bgDecl)) { st.bgKnown = false; st.bgImage = true; }
  }
  if (parent.bgImage) st.bgImage = true;

  if (tag === 'template') st.hidden = hide('inside <template>', 'inert');
  else if (tag === 'noscript') st.hidden = hide('inside <noscript>', 'inert');
  else if ('hidden' in attrs && attrs.hidden !== 'until-found') st.hidden = hide('hidden attribute', 'certain');
  else if (d.display === 'none' || attrs.display === 'none') st.hidden = hide('display:none', 'certain', 'display');
  else if (d.visibility === 'hidden' || d.visibility === 'collapse' || attrs.visibility === 'hidden') st.hidden = hide('visibility:hidden', 'certain', 'visibility');
  else if ((d.opacity !== undefined && parseFloat(d.opacity) <= 0.05) || attrs.opacity === '0' || attrs['fill-opacity'] === '0') st.hidden = hide('opacity:0', 'certain', 'opacity');
  else if (/scale\(\s*0(?:\.0+)?\s*(?:,\s*0(?:\.0+)?\s*)?\)/.test(d.transform || '')) st.hidden = hide('scaled to zero', 'certain', 'transform');

  const fs = d['font-size'] ?? (tag === 'font' && attrs.size === '0' ? '0' : attrs['font-size']);
  if (!st.hidden && fs !== undefined) {
    const p = px(fs);
    if (p !== null && p < 2) st.hidden = hide(`font-size:${fs}`, 'certain', 'font-size');
  }
  if (!st.hidden && px(d['line-height']) === 0 && /hidden|clip/.test(d.overflow || '')) st.hidden = hide('line-height:0', 'certain', 'line-height');

  const off = ['left', 'top', 'right', 'bottom', 'margin-left', 'text-indent'].find((k) => { const p = px(d[k]); return p !== null && p <= -500; });
  if (!st.hidden && off && (off === 'text-indent' || /absolute|fixed|relative/.test(d.position || '') || off === 'margin-left')) {
    st.hidden = hide(`positioned off-screen (${off}:${d[off]})`, 'certain', off);
  }
  const clipped = /rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/.test(d.clip || '') || /inset\(\s*(?:50|100)%/.test(d['clip-path'] || '');
  const tiny = (k) => { const p = px(d[k]); return p !== null && p <= 1; };
  if (!st.hidden && (clipped || ((tiny('width') || tiny('height') || tiny('max-height') || tiny('max-width')) && /hidden|clip/.test(d.overflow || '')))) {
    st.hidden = hide('clipped to nothing (the "screen-reader-only" pattern)', clipped && tiny('width') ? 'sr-only' : clipped ? 'sr-only' : 'certain');
  }
  if (!st.hidden) {
    const u = classes.find((c) => UTILITY_HIDDEN.test(c));
    if (u && !Object.keys(d).length) st.hidden = hide(`class "${u}" (a common hide-this utility class)`, /sr|screen|a11y|visually/.test(u) ? 'sr-only' : 'likely');
  }

  // Text colour against its background.
  const colorDecl = d.color ?? (tag === 'font' ? attrs.color : undefined) ?? (ctx.inSvg ? attrs.fill : undefined);
  if (colorDecl !== undefined) {
    const c = parseColor(colorDecl);
    if (c) {
      st.color = c.rgb;
      st.colorAlpha = c.a;
      st.colorSet = true;
    }
  } else { st.colorAlpha = parent.colorAlpha; st.colorSet = parent.colorSet; }
  if (!st.hidden && st.colorSet) {
    if (st.colorAlpha !== undefined && st.colorAlpha <= 0.05) st.colorHide = hide('transparent text', 'certain');
    else if (dist(st.color, st.bg) <= 14) {
      if (st.bgKnown) st.colorHide = hide(`text colour equals its background colour (${colorDecl ?? 'inherited'})`, 'certain');
      else if (st.bgImage) st.colorHide = hide('white text over an image or gradient background', 'possible');
      else st.colorHide = hide('white text on a page with no background colour set', ctx.externalCss ? 'possible' : 'likely');
    } else st.colorHide = null;
  }
  if (st.colorHide === undefined) st.colorHide = parent.colorHide && !bgDecl && !attrs.bgcolor ? parent.colorHide : null;
  return st;
}

/**
 * @returns {{visible: string, hidden: {text:string, reason:string, certainty:string}[], comments: string[],
 *            attributes: {tag:string, attr:string, value:string}[], links: {text:string, href:string}[], title: string}}
 */
export function analyzeHtml(html) {
  const rules = parseStyles(html);
  const ctx = { externalCss: hasStylesheet(html), inSvg: false };
  const root = { tag: '#root', color: [0, 0, 0], bg: [255, 255, 255], bgKnown: false, hidden: null, colorHide: null };
  const stack = [root];
  const opened = new Map(); // how many of each tag are open, so that a stray end tag costs nothing
  const push = (st) => { stack.push(st); opened.set(st.tag, (opened.get(st.tag) || 0) + 1); };
  const drop = (n) => { while (stack.length > n) { const { tag } = stack.pop(); opened.set(tag, opened.get(tag) - 1); } };
  const out = { visible: '', hidden: [], comments: [], attributes: [], links: [], title: '' };
  let link = null;

  const pushText = (raw) => {
    const t = decodeEntities(raw);
    if (!t.trim()) { if (out.visible && !endsInSpace(out.visible)) out.visible += ' '; return; }
    const top = stack[stack.length - 1];
    const h = top.within || top.colorHide;
    const text = t.replace(/\s+/g, ' ');
    if (h) {
      const last = out.hidden[out.hidden.length - 1];
      if (last && last.reason === h.reason && last.el === (h.el ?? top)) last.text += text;
      else out.hidden.push({ text, reason: h.reason, certainty: h.certainty, el: top });
    } else {
      out.visible += text;
      if (link) link.text += text;
    }
  };
  const close = (tag) => {
    if (!opened.get(tag)) return;
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i].tag !== tag) continue;
      drop(i);
      if (BLOCK.has(tag) && !out.visible.endsWith('\n')) out.visible += '\n';
      if (tag === 'a' && link) { out.links.push(link); link = null; }
      if (tag === 'svg') ctx.inSvg = false;
      return;
    }
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { pushText(html.slice(i)); break; }
    if (lt > i) pushText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const e = html.indexOf('-->', lt + 4);
      const c = html.slice(lt + 4, e < 0 ? html.length : e);
      if (!/^\[if |^<!\[endif|^\s*$/.test(c)) out.comments.push(c.trim());
      i = e < 0 ? html.length : e + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const e = html.indexOf('>', lt);
      i = e < 0 ? html.length : e + 1;
      continue;
    }
    const m = /^<(\/?)([a-zA-Z][^\s/>]*)/.exec(html.substr(lt, 64));
    if (!m) { pushText('<'); i = lt + 1; continue; }
    let j = lt + m[0].length, q = null;
    for (; j < html.length; j++) {
      const ch = html[j];
      if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break;
    }
    const inner = html.slice(lt + m[0].length, j);
    i = j + 1;
    const tag = m[2].toLowerCase();
    if (m[1]) { close(tag); continue; }

    const attrs = parseAttrs(inner);
    for (const ac of AUTOCLOSE[tag] || []) {
      if (stack[stack.length - 1].tag === ac) { drop(stack.length - 1); break; }
    }
    if (BLOCK.has(tag) && out.visible && !out.visible.endsWith('\n')) out.visible += '\n';
    if (tag === 'svg') ctx.inSvg = true;
    const st = evaluate(tag, attrs, stack[stack.length - 1], rules, ctx);
    st.tag = tag;
    if (st.hidden) st.hidden.el = st;
    // what hides its text: its own styling, or that of the nearest element around it
    st.within = st.hidden && !(st.unhide && st.hidden.reason.startsWith('visibility')) ? st.hidden : stack[stack.length - 1].within;

    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v.length < 24 || !/\s/.test(v)) continue;
      if (k === 'alt' || k === 'title' || k === 'aria-label' || k === 'aria-description' || k === 'placeholder' || k === 'summary' || k.startsWith('data-') ||
        (k === 'content' && tag === 'meta') || (k === 'value' && attrs.type === 'hidden')) out.attributes.push({ tag, attr: k, value: v });
    }
    if (tag === 'a' && attrs.href) link = { text: '', href: attrs.href };

    if (RAW.has(tag)) {
      const rest = html.slice(i);
      const em = new RegExp(`</${tag}\\s*>`, 'i').exec(rest);
      const body = em ? rest.slice(0, em.index) : rest;
      i += em ? em.index + em[0].length : rest.length;
      if (tag === 'title') out.title = decodeEntities(body).trim();
      else if (tag === 'textarea') { push(st); pushText(body); drop(stack.length - 1); }
      continue;
    }
    if (VOID.has(tag) || (inner.endsWith('/') && (ctx.inSvg || !/^(div|span|p|a|section|article|td|li|ul|ol|table|body|html|head|b|i|em|strong|font)$/.test(tag)))) {
      if (tag === 'svg') ctx.inSvg = false;
      continue;
    }
    push(st);
  }
  for (const h of out.hidden) delete h.el;
  out.hidden = out.hidden.map((h) => ({ ...h, text: h.text.trim() })).filter((h) => h.text);
  out.visible = out.visible.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return out;
}
