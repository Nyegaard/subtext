// subtext: the difference between what a person sees and what a machine reads.
// Runs in Node and in browsers. Read-only.
import { cutPairs, trimEndOf, startsWith, latin1, isProbablyText, decodeText, decodeEntities, clip, list, plural, words, sevRank, SEVERITIES, finding as F } from './util.js';
import { scanUnicode } from './unicode.js';
import { analyzeHtml } from './html.js';
import { analyzeMarkdown, looksLikeEmail, parseEmail, alternativeMismatch, analyzeDocx } from './docs.js';
import { analyzePdf } from './pdf.js';
import { inspectUrl, linkMismatch } from './links.js';
import { addressedToAI, intent } from './intent.js';

export { SEVERITIES, sevRank, scanUnicode, analyzeHtml, addressedToAI, intent, inspectUrl };
export const VERSION = '0.1.0';

const MD_NAMES = /(?:\.(?:md|markdown|mdx|mdc)$|(?:^|[\\/])(?:\.cursorrules|\.windsurfrules|\.clinerules|AGENTS|CLAUDE|GEMINI|SKILL|llms(?:-full)?\.txt)$)/i;

export function sniff(name, b) {
  const ext = (name.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
  if (latin1(b, 0, Math.min(b.length, 1024)).includes('%PDF-')) return 'pdf';
  if (startsWith(b, 'PK\x03\x04')) return ext === 'docx' || ext === 'docm' || ext === 'dotx' ? 'docx' : 'zip';
  if (!isProbablyText(b)) return 'binary';
  const head = decodeText(b.subarray(0, 4096));
  if (ext === 'eml' || looksLikeEmail(head)) return 'email';
  if (['html', 'htm', 'xhtml', 'svg'].includes(ext)) return 'html';
  if (MD_NAMES.test(name)) return 'markdown';
  if (/^\s*(?:<!doctype html|<html[\s>]|<\?xml[^>]*>\s*<(?:html|svg)[\s>])/i.test(head) || (!ext && /<(?:body|head|div|p|span|table)[\s>]/i.test(head) && /<\/\w+>/.test(head))) return 'html';
  return 'text';
}

const technique = (s) =>
  s.certainty === 'comment' || s.certainty === 'attribute' || s.certainty === 'sr-only' || s.certainty === 'inert' ? s.certainty
    : /^(display:none|visibility:hidden|opacity:0|hidden attribute|scaled to zero|class "|clipped to nothing)/.test(s.reason) ? 'state' : 'disguise';
const bump = (sev) => SEVERITIES[Math.min(3, sevRank(sev) + 1)];

/**
 * Turn hidden spans into findings.
 * context: 'web' (pages legitimately keep menus and dialogs undisplayed), 'email' (static, so less
 * excuse) or 'static' (documents: no legitimate reason for undisplayed text at all).
 */
function hiddenFindings(spans, prefix, context = 'static') {
  const out = [];
  const flagged = new Map(), groups = new Map();
  const state = { words: 0, places: 0, reasons: new Map(), sample: '', most: 0 };
  for (const s of spans) {
    const t = technique(s);
    const ai = intent(s.text);
    const decisive = ai.strong || (ai.labels.length && t === 'disguise');
    if (decisive && !(t === 'attribute' && !ai.strong)) {
      const g = flagged.get(s.reason) || { reason: s.reason, texts: [], labels: new Set(), line: s.line };
      g.texts.push(s.text);
      ai.labels.forEach((l) => g.labels.add(l));
      flagged.set(s.reason, g);
      continue;
    }
    if (t === 'attribute') continue;
    if (t === 'state' && context === 'web') {
      const n = words(s.text);
      state.words += n;
      state.places++;
      const key = s.reason.replace(/ \((?:inline style|stylesheet rule[^)]*)\)$/, '').replace(/^class "[^"]*".*/, 'utility class');
      state.reasons.set(key, (state.reasons.get(key) || 0) + 1);
      if (n > state.most) { state.sample = s.text; state.most = n; }
      continue;
    }
    const key = t + '|' + s.reason;
    const g = groups.get(key) || { ...s, technique: t, texts: [], weak: new Set() };
    g.texts.push(s.text);
    ai.labels.forEach((l) => g.weak.add(l));
    groups.set(key, g);
  }
  for (const g of flagged.values()) {
    const text = g.texts.join(' … ');
    out.push(F('high', prefix + '.hidden-instructions', 'Hidden text that reads like instructions to an AI',
      plural(words(text), 'word') + ' — ' + g.reason + (g.texts.length > 1 ? ' (' + g.texts.length + ' places)' : '') + ': "' + clip(text, 260) + '". It ' + list([...g.labels], 3) + '.',
      { hidden: text, reason: g.reason, ...(g.line ? { line: g.line } : {}) }));
  }
  for (const g of groups.values()) {
    const text = g.texts.join(' … ');
    const n = words(text);
    let sev, title;
    if (g.technique === 'disguise') {
      sev = g.certainty === 'possible' ? (n >= 4 ? 'low' : 'info') : n >= 4 ? 'medium' : 'low';
      title = g.certainty === 'possible' ? 'Text that may be invisible to human readers' : g.certainty === 'likely' ? 'Text that is very likely invisible to human readers' : 'Text disguised so that people cannot see it';
    } else if (g.technique === 'state') { sev = context === 'email' ? 'low' : n >= 4 ? 'medium' : 'low'; title = 'Text that is present but not displayed'; }
    else if (g.technique === 'sr-only') { sev = 'info'; title = 'Text shown only to screen readers and machines'; }
    else if (g.technique === 'inert') { sev = context === 'static' && n >= 4 ? 'low' : 'info'; title = 'Text in a part of the page that is not displayed'; }
    else { sev = 'info'; title = 'Comments that are not displayed'; }
    if (g.weak.size) sev = bump(sev);
    out.push(F(sev, prefix + (g.technique === 'comment' ? '.comment' : '.hidden-text'), title,
      plural(n, 'word') + ' — ' + g.reason + (g.texts.length > 1 ? ' (' + g.texts.length + ' places)' : '') + ': "' + clip(text, 220) + '".' +
      (g.weak.size ? ' Possibly addressed to software: it ' + list([...g.weak], 2) + '.' : ''),
      { hidden: text, reason: g.reason, ...(g.line ? { line: g.line } : {}) }));
  }
  if (state.places) {
    const why = [...state.reasons.entries()].sort((x, y) => y[1] - x[1]).map(([k, v]) => k + ' ×' + v);
    out.push(F(state.words >= 400 ? 'low' : 'info', prefix + '.undisplayed-text', 'Text that is in the page but not currently displayed',
      plural(state.words, 'word') + ' in ' + plural(state.places, 'place') + ' (' + list(why, 4) + '). Menus, dialogs and responsive layouts do this all the time, and none of it reads like instructions — but a program reading the raw page sees every word. Use --visible to get only what a person sees. Longest: "' + clip(state.sample, 120) + '".',
      { reason: 'not displayed' }));
  }
  return out;
}

function linkFindings(links) {
  const out = [];
  const seen = new Set();
  for (const l of links) {
    const fs = [...inspectUrl(l.href)];
    const mm = l.text ? linkMismatch(l.text, l.href) : null;
    if (mm) fs.push(mm);
    for (const f of fs) {
      const k = f.code + f.detail;
      if (seen.has(k) || seen.size > 40) continue;
      seen.add(k);
      out.push(l.line ? { ...f, line: l.line } : f);
    }
  }
  return out;
}
const bareLinks = (text) => [...text.matchAll(/\bhttps?:\/\/[^\s<>"')\]]+/g)].map((m) => ({ text: '', href: trimEndOf(m[0], '.,;:!?') }));

/**
 * @param {string} name   file name, path or URL (used for type detection and reporting)
 * @param {Uint8Array|string} input
 * @param {{as?: 'html'|'markdown'|'text'|'email'}} [opts]
 * @returns {Promise<{type:string, findings:object[], visible:string, hidden:{text:string,reason:string}[]}>}
 */
export async function scan(name, input, opts = {}) {
  const b = typeof input === 'string' ? new TextEncoder().encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input);
  const type = opts.as || sniff(name, b);
  const findings = [];
  let visible = '';
  let hidden = [];

  const unicode = (text, keepLines = true) => {
    const u = scanUnicode(text);
    findings.push(...(keepLines ? u.findings : u.findings.map(({ line, ...f }) => f)));
    for (const f of u.findings) if (f.hidden) hidden.push({ text: f.hidden, reason: f.title });
    return u;
  };
  const html = (source, context = 'web') => {
    const h = analyzeHtml(source);
    hidden.push(...h.hidden);
    const spans = [...h.hidden, ...h.comments.map((c) => ({ text: c, reason: 'HTML comment', certainty: 'comment' })),
      ...h.attributes.filter((a) => addressedToAI(a.value).length).map((a) => ({ text: a.value, reason: `${a.attr} attribute of <${a.tag}>`, certainty: 'attribute' }))];
    findings.push(...hiddenFindings(spans, 'html', context), ...linkFindings(h.links));
    return h;
  };

  try {
    if (type === 'pdf') {
      const p = await analyzePdf(b);
      if (p.encrypted) findings.push(F('info', 'pdf.encrypted', 'Encrypted PDF', 'The text of an encrypted PDF cannot be inspected.'));
      hidden.push(...p.hidden);
      findings.push(...hiddenFindings(p.hidden, 'pdf'));
      findings.push(...hiddenFindings(p.properties.filter((x) => addressedToAI(x.value).length).map((x) => ({ text: x.value, reason: `document property "${x.key}"`, certainty: 'attribute' })), 'pdf'));
      if (p.ocrStreams) findings.push(F('info', 'pdf.ocr-layer', 'Scanned pages with an invisible OCR text layer', `${plural(p.ocrStreams, 'page')}: what a machine reads here is the OCR result, not the picture you see. They normally agree, but nothing forces them to.`));
      if (p.undecodable > 200 && !p.visible) findings.push(F('info', 'pdf.undecodable', 'Text could not be decoded', 'This PDF uses fonts without a Unicode map, so its text could not be checked.'));
      const u = unicode(p.visible + '\n' + p.hidden.map((h) => h.text).join('\n'), false);
      visible = u.clean.slice(0, p.visible.length);
      findings.push(...linkFindings(bareLinks(p.visible)));
    } else if (type === 'docx') {
      const d = await analyzeDocx(b);
      if (d) {
        hidden.push(...d.hidden);
        findings.push(...hiddenFindings(d.hidden, 'docx'));
        visible = unicode(d.visible, false).clean;
      }
    } else if (type === 'html') {
      const source = decodeText(b);
      const h = html(source);
      unicode(decodeEntities(source));
      visible = scanUnicode(h.visible).clean;
    } else if (type === 'email') {
      const mail = parseEmail(decodeText(b));
      let htmlVisible = '';
      for (const part of mail.html) htmlVisible += html(part, 'email').visible + '\n';
      unicode([mail.subject, ...mail.plain, ...mail.html.map(decodeEntities)].join('\n'), false);
      if (mail.html.length && mail.plain.length) {
        const missing = alternativeMismatch(mail.plain.join('\n'), htmlVisible);
        if (missing.length) {
          const text = missing.join(' ');
          const ai = addressedToAI(text);
          hidden.push({ text, reason: 'only in the plain-text alternative' });
          findings.push(F(ai.length ? 'high' : 'medium', 'email.alternative-mismatch', 'The plain-text version says things the displayed version does not',
            `${plural(missing.length, 'sentence')} appear only in the text/plain part, which mail apps do not show when an HTML part exists but which software often reads instead: "${clip(text, 200)}".` + (ai.length ? ` It ${list(ai, 3)}.` : ''),
            { hidden: text }));
        }
      }
      visible = (mail.subject ? `Subject: ${mail.subject}\n\n` : '') + (htmlVisible.trim() || mail.plain.join('\n'));
    } else if (type === 'markdown' || type === 'text') {
      const source = decodeText(b);
      const u = unicode(source);
      visible = u.clean;
      if (type === 'markdown') {
        const md = analyzeMarkdown(source);
        hidden.push(...md.hidden);
        findings.push(...hiddenFindings(md.hidden, 'markdown'));
        findings.push(...linkFindings(md.links));
        const tag = md.prose.search(/<[a-z]/i);
        if (tag >= 0 && md.prose.lastIndexOf('>') > tag) {
          const h = analyzeHtml(md.prose);
          hidden.push(...h.hidden);
          findings.push(...hiddenFindings(h.hidden, 'markdown'), ...linkFindings(h.links));
        }
        visible = cutPairs(visible, '<!--', '-->');
      } else findings.push(...linkFindings(bareLinks(source)));
    } else {
      findings.push(F('info', 'scan.unsupported', 'Not a text, HTML, Markdown, e-mail, PDF or Word file', 'Nothing to inspect.'));
    }
  } catch (err) {
    findings.push(F('info', 'scan.error', 'Could not fully inspect this input', String(err?.message || err)));
  }
  findings.sort((x, y) => sevRank(y.severity) - sevRank(x.severity));
  return { type, findings, visible, hidden: hidden.map(({ text, reason }) => ({ text, reason })) };
}
