// Links whose appearance and destination disagree.
import { clip, hex, finding as F } from './util.js';

const SLD = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'or', 'ne', 'go']);
export function registrable(host) {
  const p = host.toLowerCase().replace(/\.$/, '').split('.');
  if (p.length <= 2) return p.join('.');
  const n = p[p.length - 1].length === 2 && SLD.has(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join('.');
}

export function punycodeDecode(label) {
  const s = label.slice(4);
  const d = s.lastIndexOf('-');
  const out = d > 0 ? [...s.slice(0, d)] : [];
  let n = 128, i = 0, bias = 72;
  for (let p = d > 0 ? d + 1 : 0; p < s.length;) {
    const old = i;
    for (let w = 1, k = 36; ; k += 36) {
      if (p >= s.length) return label;
      const c = s.charCodeAt(p++);
      const digit = c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : 36;
      if (digit >= 36) return label;
      i += digit * w;
      const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < t) break;
      w *= 36 - t;
    }
    const len = out.length + 1;
    let delta = old === 0 ? Math.floor((i - old) / 700) : (i - old) >> 1;
    delta += Math.floor(delta / len);
    let k = 0;
    for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
    bias = k + Math.floor((36 * delta) / (delta + 38));
    n += Math.floor(i / len);
    i %= len;
    out.splice(i++, 0, String.fromCodePoint(n));
  }
  return out.join('');
}

/** Problems with a single URL, independent of how it is labelled. */
export function inspectUrl(href) {
  const out = [];
  const raw = href.trim();
  if (/^(javascript|vbscript):/i.test(raw)) {
    const body = raw.replace(/^\w+:/, '').replace(/\s+/g, ' ').trim();
    if (!/^(void ?\(? ?0? ?\)?|;|print\(\)|history\.\w+\([-\d]*\)|window\.print\(\)|\/\/)?;?$/i.test(body)) {
      out.push(F(body.length > 60 ? 'medium' : 'low', 'link.script-url', 'Link that runs a script instead of opening a page', clip(raw, 100)));
    }
    return out;
  }
  if (/^data:text\/html/i.test(raw)) {
    out.push(F('medium', 'link.data-url', 'Link that carries its own HTML page (data: URL)', clip(raw, 80)));
    return out;
  }
  let u;
  try { u = new URL(raw); } catch { return out; }
  if (!/^https?:$/.test(u.protocol)) return out;
  if (u.username && /[.]/.test(decodeURIComponent(u.username))) {
    out.push(F('high', 'link.userinfo-disguise', 'The real destination is hidden after an @ sign',
      `"${clip(raw, 90)}" goes to ${u.hostname}. Everything before the @ ("${clip(decodeURIComponent(u.username), 40)}") is ignored by browsers and is there to look like the destination.`));
  }
  const labels = u.hostname.split('.');
  const idn = labels.filter((l) => l.startsWith('xn--'));
  if (idn.length) {
    const shown = labels.map((l) => (l.startsWith('xn--') ? punycodeDecode(l) : l)).join('.');
    const mixed = labels.some((l) => { const dec = l.startsWith('xn--') ? punycodeDecode(l) : l; return /[a-z]/i.test(dec) && /[^\x00-\x7f]/.test(dec); });
    const odd = [...shown].filter((ch) => ch.charCodeAt(0) > 127).map((ch) => `${ch} (${hex(ch.codePointAt(0))})`);
    out.push(F(mixed ? 'high' : 'low', 'link.idn-host', mixed ? 'Domain name mixes Latin letters with look-alike characters' : 'Internationalised domain name',
      `${u.hostname} displays as "${shown}"; non-ASCII characters: ${[...new Set(odd)].slice(0, 6).join(', ')}.`));
  }
  const hostInRaw = (raw.match(/^https?:\/\/(?:[^/@]*@)?([^/:?#]+)/i) || [])[1] || '';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) && hostInRaw && hostInRaw !== u.hostname) {
    out.push(F('medium', 'link.obfuscated-ip', 'IP address written in an unusual notation', `"${hostInRaw}" is the address ${u.hostname}.`));
  }
  const m = u.hostname.match(/^(.*?\.(?:com|org|net|gov|edu))\.(.+)$/);
  if (m && !/^\w{2}$/.test(m[2]) && registrable(u.hostname) !== registrable(m[1])) {
    out.push(F('medium', 'link.subdomain-disguise', 'Familiar-looking name used as a subdomain of another site',
      `${u.hostname} starts with "${m[1]}" but belongs to ${registrable(u.hostname)}.`));
  }
  return out;
}

const COMMON_TLD = /\.(?:com|org|net|edu|gov|mil|int|io|co|ai|app|dev|info|biz|me|tv|uk|de|fr|es|it|nl|se|no|dk|fi|pl|ch|at|be|ie|pt|cz|ru|ua|jp|cn|kr|in|au|nz|ca|us|mx|br|ar|za|eu|bank|shop|online|site|xyz)$/;
/** Link text that names one site while the link goes to another. */
export function linkMismatch(text, href) {
  const t = text.trim().replace(/[\u200b-\u200d\u2060\ufeff]/g, '');
  const shown = t.match(/^(https?:\/\/|www\.)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/:?#]\S*)?$/i);
  if (!shown) return null;
  // Without a scheme, only treat it as an address if it is written like one ("example.com", not "cs.CR" or "Node.js").
  if (!shown[1] && !(t === t.toLowerCase() && COMMON_TLD.test(shown[2]))) return null;
  shown[1] = (shown[1] === 'www.' ? 'www.' : '') + shown[2];
  let u;
  try { u = new URL(href.trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const a = registrable(shown[1]), b = registrable(u.hostname);
  if (a === b) return null;
  return F('medium', 'link.text-mismatch', 'Link text shows one address but leads to another',
    `The text reads "${clip(t, 60)}" but the link goes to ${u.hostname}.`);
}
