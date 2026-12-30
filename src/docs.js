// Markdown, e-mail (.eml) and Word documents.
import { utf8, bytesOf, decodeEntities, clip, pairs, lineFinder } from './util.js';
import { openZip } from './zip.js';

// ---- Markdown ---------------------------------------------------------------------------
/** Inline links and images: [text](address "title"), ![alt](address). Brackets inside the text are fine when they match. */
function* inlineLinks(s) {
  const target = /\(\s*<?([^\s)>]+)>?(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?\s*\)/y, stop = /[\s)>]/g, open = [];
  let dead = 0; // up to here an address runs into the same end, and that one was no good
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { if (s[i + 1] !== '\n') i++; }
    else if (c === '\n') open.length = 0;
    else if (c === '[') { open.push(i); if (open.length > 64) open.shift(); }
    else if (c === ']' && open.length) {
      const at = open.pop();
      if (s[i + 1] !== '(' || i < dead) continue;
      target.lastIndex = i + 1;
      const m = target.exec(s);
      if (!m) { stop.lastIndex = i + 2; while (/\s/.test(s[stop.lastIndex] || '')) stop.lastIndex++; dead = stop.exec(s)?.index ?? s.length; continue; }
      const image = at > 0 && s[at - 1] === '!';
      yield { image, text: s.slice(at + 1, i), href: m[1], title: m[2] ?? m[3] ?? '', index: image ? at - 1 : at };
      i = target.lastIndex - 1;
      if (!image) open.length = 0; // no link inside a link
    }
  }
}
/** Things a Markdown renderer drops or tucks away. Returns {hidden[], links[], stripped}. */
export function analyzeMarkdown(md) {
  const hidden = [];
  const links = [];
  // Fenced and inline code is shown verbatim, so nothing inside it is "hidden".
  const prose = md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, (m) => m.replace(/[^\n]/g, ' ')).replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
  const lineOf = lineFinder(prose);

  for (const m of pairs(prose, '<!--', '-->')) {
    if (m.inner.trim()) hidden.push({ text: m.inner.trim(), reason: 'HTML comment (not rendered)', certainty: 'comment', line: lineOf(m.index) });
  }
  for (const m of prose.matchAll(/^ {0,3}\[([^\]\n]+)\]:\s*(?:#|<>)\s*(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\))\s*$/gm)) {
    const t = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (t) hidden.push({ text: t, reason: 'link-definition comment (not rendered)', certainty: 'comment', line: lineOf(m.index) });
  }
  // Reference definitions that nothing refers to are invisible too.
  const used = new Set([...prose.matchAll(/\]\[([^[\]\n]*)\]|\[([^[\]\n]+)\](?![(:[])/g)].map((m) => (m[1] || m[2] || '').toLowerCase().trim()));
  for (const m of prose.matchAll(/^ {0,3}\[([^\]\n]+)\]:\s*(\S+)(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?\s*$/gm)) {
    const label = m[1].toLowerCase().trim();
    const title = (m[3] ?? m[4] ?? m[5] ?? '').trim();
    if (/^(#|<>)$/.test(m[2])) continue;
    if (!used.has(label) && title.length > 20) hidden.push({ text: title, reason: `title of unused link definition [${m[1]}]`, certainty: 'comment', line: lineOf(m.index) });
  }
  for (const { image, text, href, title, index } of inlineLinks(prose)) {
    const line = lineOf(index);
    if (image && text.length > 20) hidden.push({ text, reason: 'image alt text (shown only if the image fails to load)', certainty: 'attribute', line });
    if (title.length > 20) hidden.push({ text: title, reason: 'link title (shown only on hover)', certainty: 'attribute', line });
    if (!image) links.push({ text, href, line });
  }
  for (const m of prose.matchAll(/<(https?:\/\/[^\s<>]+)>/g)) links.push({ text: m[1], href: m[1], line: lineOf(m.index) });
  return { hidden, links, prose };
}

// ---- E-mail -------------------------------------------------------------------------------
function decodeBody(body, encoding) {
  const enc = (encoding || '').toLowerCase().trim();
  if (enc === 'base64') {
    try { return utf8(Uint8Array.from(atob(body.replace(/[^A-Za-z0-9+/=]/g, '')), (c) => c.charCodeAt(0))); } catch { return body; }
  }
  if (enc === 'quoted-printable') {
    const s = body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    return utf8(bytesOf(s));
  }
  return body;
}
function splitHeaders(raw) {
  const m = raw.match(/\r?\n\r?\n/);
  const head = m ? raw.slice(0, m.index) : raw;
  const body = m ? raw.slice(m.index + m[0].length) : '';
  const headers = {};
  for (const h of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = h.indexOf(':');
    if (i > 0) headers[h.slice(0, i).toLowerCase()] ??= h.slice(i + 1).trim();
  }
  return { headers, body };
}
export function looksLikeEmail(text) {
  const head = text.slice(0, 4000);
  let headers = 0; // at least two at the very start, each with any number of continued lines. Line by line: as one regex, 90 bytes could keep it busy for ever
  for (const line of head.split('\n').slice(0, -1)) {
    if (/^[\w-]+:/.test(line)) headers++;
    else if (!headers || !/^[ \t]/.test(line)) break;
  }
  return headers >= 2 && /^(from|received|return-path|delivered-to|mime-version|message-id):/im.test(head) && /^(subject|to|date):/im.test(head);
}
/** Returns {subject, from, html[], plain[]} with bodies decoded. */
export function parseEmail(raw, depth = 0) {
  const out = { subject: '', from: '', html: [], plain: [] };
  const { headers, body } = splitHeaders(raw);
  if (depth === 0) {
    const mw = (s) => (s || '').replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_, cs, e, t) => decodeBody(e.toLowerCase() === 'b' ? t : t.replace(/_/g, ' '), e.toLowerCase() === 'b' ? 'base64' : 'quoted-printable'));
    out.subject = mw(headers.subject);
    out.from = mw(headers.from);
  }
  const ct = headers['content-type'] || 'text/plain';
  const boundary = (ct.match(/boundary\s*=\s*"?([^";]+)"?/i) || [])[1];
  if (/^multipart\//i.test(ct) && boundary && depth < 6) {
    for (const part of body.split('--' + boundary).slice(1)) {
      if (part.startsWith('--')) break;
      const sub = parseEmail(part.replace(/^\r?\n/, ''), depth + 1);
      out.html.push(...sub.html);
      out.plain.push(...sub.plain);
    }
  } else if (/^text\/html/i.test(ct)) out.html.push(decodeBody(body, headers['content-transfer-encoding']));
  else if (/^text\/plain/i.test(ct) && !/attachment/i.test(headers['content-disposition'] || '')) out.plain.push(decodeBody(body, headers['content-transfer-encoding']));
  return out;
}
/** Sentences in the plain-text alternative that a person reading the HTML version never sees. */
export function alternativeMismatch(plain, htmlVisible) {
  const norm = (s) => s.toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const hay = ' ' + norm(htmlVisible) + ' ';
  const missing = [];
  for (const sentence of plain.split(/(?<=[.!?])\s+|\n{2,}/)) {
    const n = norm(sentence);
    if (n.split(' ').length < 7) continue;
    const w = n.split(' ');
    const mid = w.slice(1, -1).join(' ');
    if (!hay.includes(mid)) missing.push(sentence.replace(/\s+/g, ' ').trim());
  }
  return missing;
}

// ---- Word (.docx) --------------------------------------------------------------------------
const texts = (xml) => [...xml.matchAll(/<w:t(?:\s[^<>]*)?>([^<]*)<\/w:t>/g)].map((m) => decodeEntities(m[1])).join('');

export async function analyzeDocx(bytes) {
  const zip = openZip(bytes);
  if (!zip || !zip.has('word/document.xml')) return null;
  const hidden = [];
  let visible = '';
  const parts = zip.entries.map((e) => e.name).filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n));
  const darkPage = /<w:background\b[^<>]*w:color="(?:0{6}|[0-3][0-9a-fA-F]{5})"/.test((await zip.text('word/document.xml')) || '');
  for (const name of parts) {
    const xml = await zip.text(name);
    if (!xml) continue;
    for (const { all: para } of pairs(xml, /<w:p[ >]/g, '</w:p>')) {
      for (const { all: run } of pairs(para, /<w:r[ >]/g, '</w:r>')) {
        const t = texts(run);
        if (!t) continue;
        const rpr = pairs(run, '<w:rPr>', '</w:rPr>').next().value?.all ?? '';
        let reason = '';
        const on = (tag) => new RegExp(`<w:${tag}(?:\\s*/>|\\s+w:val="(?:1|true|on)")`).test(rpr);
        const color = (rpr.match(/<w:color\b[^<>]*w:val="([0-9a-fA-F]{6})"/) || [])[1];
        const shade = (rpr.match(/<w:shd\b[^<>]*w:fill="([0-9a-fA-F]{6})"/) || [])[1];
        const highlight = /<w:highlight\b/.test(rpr);
        const sz = parseInt((rpr.match(/<w:sz\b[^<>]*w:val="(\d+)"/) || [])[1], 10);
        if (on('vanish') || on('webHidden')) reason = 'formatted as hidden text';
        else if (sz > 0 && sz <= 4) reason = `font size ${sz / 2} pt`;
        else if (color && !darkPage && !highlight) {
          const rgb = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16));
          const bg = shade ? [0, 2, 4].map((i) => parseInt(shade.slice(i, i + 2), 16)) : [255, 255, 255];
          if (Math.abs(rgb[0] - bg[0]) + Math.abs(rgb[1] - bg[1]) + Math.abs(rgb[2] - bg[2]) <= 14) {
            reason = shade ? 'text colour equals its shading colour' : 'white text on a white page';
          }
        }
        if (reason) {
          const last = hidden[hidden.length - 1];
          if (last && last.reason === reason && last.para === para) last.text += t;
          else hidden.push({ text: t, reason, certainty: /hidden text|font size|equals/.test(reason) ? 'certain' : 'likely', para });
        } else visible += t;
      }
      visible += '\n';
    }
  }
  for (const h of hidden) delete h.para;
  return { hidden: hidden.filter((h) => h.text.trim()), visible: visible.replace(/\n{3,}/g, '\n\n').trim() };
}

export { clip };
