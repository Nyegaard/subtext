// Characters that take up no space on screen but are fully present for a machine reader:
// tag characters, variation-selector payloads, zero-width runs, bidi overrides, terminal
// escape sequences, and look-alike letters from other scripts.
import { clip, list, plural, hex, utf8, finding as F } from './util.js';
import { addressedToAI } from './intent.js';

const ZW_NAMES = {
  0x200b: 'ZERO WIDTH SPACE', 0x200c: 'ZERO WIDTH NON-JOINER', 0x200d: 'ZERO WIDTH JOINER', 0x2060: 'WORD JOINER',
  0xfeff: 'ZERO WIDTH NO-BREAK SPACE', 0x180e: 'MONGOLIAN VOWEL SEPARATOR', 0x2061: 'FUNCTION APPLICATION',
  0x2062: 'INVISIBLE TIMES', 0x2063: 'INVISIBLE SEPARATOR', 0x2064: 'INVISIBLE PLUS', 0x034f: 'COMBINING GRAPHEME JOINER',
  0x115f: 'HANGUL CHOSEONG FILLER', 0x1160: 'HANGUL JUNGSEONG FILLER', 0x3164: 'HANGUL FILLER', 0xffa0: 'HALFWIDTH HANGUL FILLER',
  0x2800: 'BRAILLE PATTERN BLANK', 0x17b4: 'KHMER VOWEL INHERENT AQ', 0x17b5: 'KHMER VOWEL INHERENT AA',
  0xfff9: 'INTERLINEAR ANNOTATION ANCHOR', 0xfffa: 'INTERLINEAR ANNOTATION SEPARATOR', 0xfffb: 'INTERLINEAR ANNOTATION TERMINATOR',
};
const BIDI_NAMES = {
  0x202a: 'LEFT-TO-RIGHT EMBEDDING', 0x202b: 'RIGHT-TO-LEFT EMBEDDING', 0x202c: 'POP DIRECTIONAL FORMATTING',
  0x202d: 'LEFT-TO-RIGHT OVERRIDE', 0x202e: 'RIGHT-TO-LEFT OVERRIDE', 0x2066: 'LEFT-TO-RIGHT ISOLATE',
  0x2067: 'RIGHT-TO-LEFT ISOLATE', 0x2068: 'FIRST STRONG ISOLATE', 0x2069: 'POP DIRECTIONAL ISOLATE',
};
const isTag = (c) => c >= 0xe0000 && c <= 0xe007f;
const isVS = (c) => (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0100 && c <= 0xe01ef);
const isZW = (c) => c in ZW_NAMES || (c >= 0x206a && c <= 0x206f) || (c >= 0x1d173 && c <= 0x1d17a);
const isBidi = (c) => c in BIDI_NAMES;
const isComplexScript = (c) => (c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) || (c >= 0x0900 && c <= 0x0dff) || (c >= 0x0f00 && c <= 0x109f) || (c >= 0x1780 && c <= 0x17ff) || (c >= 0xfb50 && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfefc) || (c >= 0x1800 && c <= 0x18af);
const isCJK = (c) => (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x20000 && c <= 0x3ffff);
const PICTO = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\u{1f1e6}-\u{1f1ff}]/u;
const isEmojiish = (c) => c !== undefined && (c === 0xfe0f || c === 0x20e3 || PICTO.test(String.fromCodePoint(c)));
const isAsciiLetter = (c) => c !== undefined && ((c >= 65 && c <= 90) || (c >= 97 && c <= 122));
const RTL = /[\u0590-ࣿיִ-﷿ﹰ-ﻼ]/;

// Letters from other scripts that are near-identical to Latin letters in most fonts.
// Stored as escapes on purpose: this file must not contain the characters it hunts for.
// Each entry is <look-alike><Latin letter it imitates>.
const CONFUSABLE = Object.fromEntries([
  '\u0430a \u0435e \u043eo \u0440p \u0441c \u0443y \u0445x \u0456i \u0458j \u0455s \u04bbh \u0501d',
  '\u051bq \u051dw \u0475v \u04cfl \u044cb \u043ak \u043cm \u043dh \u0442t \u0432b \u0433r \u043fn',
  '\u0410A \u0412B \u0415E \u041aK \u041cM \u041dH \u041eO \u0420P \u0421C \u0422T \u0425X \u04aeY',
  '\u0406I \u0408J \u0405S \u051aQ \u051cW \u0423Y \u04173 \u03bfo \u03bdv \u03b1a \u03b9i \u03bak',
  '\u03c1p \u03c4t \u03c5u \u03f2c \u03f3j \u03b5e \u0391A \u0392B \u0395E \u0396Z \u0397H \u0399I',
  '\u039aK \u039cM \u039dN \u039fO \u03a1P \u03a4T \u03a5Y \u03a7X \u0251a \u0261g \u01c0l \u217cl',
  '\u2170i \u2113l \u0185b \u057du \u0585o \u0570h \u0578n \u0581g \u0566q \u050dG \ua4f2I \ua4f3O',
].join(' ').split(' ').map((p) => [p[0], p.slice(1)]));
// Only these are safe to judge by shape alone when a whole word is non-Latin.
const STRONG = new Set([...'\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0456\u0458\u0455\u04bb\u0501\u051b\u051d\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0425\u0406\u0408\u0405\u03bf\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7']);

function decodeBits(syms) {
  const freq = new Map();
  for (const s of syms) freq.set(s, (freq.get(s) || 0) + 1);
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map((e) => e[0]);
  if (top.length < 2) return '';
  const bits = syms.filter((s) => top.includes(s));
  let best = '';
  for (const one of top) {
    for (const width of [8, 7]) {
      let out = '';
      for (let i = 0; i + width <= bits.length; i += width) {
        let v = 0;
        for (let k = 0; k < width; k++) v = (v << 1) | (bits[i + k] === one ? 1 : 0);
        out += String.fromCharCode(v);
      }
      const printable = (out.match(/[\x20-\x7e\n]/g) || []).length;
      if (out.length >= 2 && printable / out.length >= 0.9 && /[a-zA-Z]{2}/.test(out) && out.length > best.length) best = out;
    }
  }
  return best;
}

/**
 * @param {string} text
 * @returns {{findings: object[], clean: string, annotated: string, removed: number}}
 */
export function scanUnicode(text) {
  const findings = [];
  const edits = []; // {start, end, label} in UTF-16 offsets — what to drop for the "clean" view
  const cps = [];
  const offs = [];
  for (let i = 0; i < text.length;) {
    const c = text.codePointAt(i);
    cps.push(c);
    offs.push(i);
    i += c > 0xffff ? 2 : 1;
  }
  offs.push(text.length);
  const lineOf = (() => {
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    return (off) => {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
      return lo + 1;
    };
  })();
  const context = (startCp, endCp) => {
    const a = offs[Math.max(0, startCp - 30)], b = offs[Math.min(cps.length, endCp + 30)];
    return clip(text.slice(a, offs[startCp]).replace(/[\u200b-\u200f\u2060-\u2064\ufeff\u{e0000}-\u{e01ef}\ufe00-\ufe0f]/gu, '') + '⟦here⟧' + text.slice(offs[endCp], b), 90);
  };

  const zw = { count: 0, byChar: new Map(), inWord: 0, firstLine: 0, longRuns: 0 };
  const bidi = [];
  const strayVS = [];

  for (let i = 0; i < cps.length; i++) {
    const c = cps[i];
    if (!(isTag(c) || isVS(c) || isZW(c) || isBidi(c))) continue;

    if (isBidi(c)) { bidi.push({ cp: c, line: lineOf(offs[i]) }); edits.push({ start: offs[i], end: offs[i + 1], label: hex(c) }); continue; }

    let j = i;
    const kind = isTag(c) ? 'tag' : isVS(c) ? 'vs' : 'zw';
    const same = kind === 'tag' ? isTag : kind === 'vs' ? isVS : isZW;
    while (j < cps.length && same(cps[j])) j++;
    const run = cps.slice(i, j);
    const prev = cps[i - 1], next = cps[j];
    const line = lineOf(offs[i]);
    const span = { start: offs[i], end: offs[j] };

    if (kind === 'tag') {
      const legitFlag = prev === 0x1f3f4 && run[run.length - 1] === 0xe007f && run.length <= 8;
      if (!legitFlag) {
        const msg = run.filter((t) => t >= 0xe0020 && t <= 0xe007e).map((t) => String.fromCharCode(t - 0xe0000)).join('');
        const why = addressedToAI(msg);
        findings.push(F('high', 'unicode.tag-characters', 'Hidden message written in invisible Unicode tag characters',
          `${plural(run.length, 'tag character')} on line ${line}. They render as nothing, but a language model reads them as ordinary text` +
          (msg ? `: "${clip(msg, 200)}"` : '.') + (why.length ? ` — ${list(why)}.` : ''),
          { line, hidden: msg, context: context(i, j) }));
        edits.push({ ...span, label: `TAGS:${clip(msg, 60)}` });
      }
    } else if (kind === 'vs') {
      const single = run.length === 1;
      const legit = single && prev !== undefined && !isTag(prev) && !isZW(prev) && (c <= 0xfe0f || isCJK(prev));
      if (!legit) {
        if (run.length >= 3) {
          const bytes = Uint8Array.from(run.map((v) => (v <= 0xfe0f ? v - 0xfe00 : v - 0xe0100 + 16)));
          const msg = utf8(bytes);
          const readable = /^[\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]+$/.test(msg) && !msg.includes('\ufffd');
          const why = readable ? addressedToAI(msg) : [];
          findings.push(F('high', 'unicode.variation-selector-payload', 'Data smuggled in a run of variation selectors',
            `${run.length} invisible variation selectors follow a single visible character on line ${line}. Each one encodes a byte` +
            (readable ? `; decoded: "${clip(msg, 200)}"` : ` (${run.length} bytes, not plain text)`) + '.' + (why.length ? ` — ${list(why)}.` : ''),
            { line, hidden: readable ? msg : '', context: context(i, j) }));
          edits.push({ ...span, label: `VS-PAYLOAD:${readable ? clip(msg, 60) : run.length + ' bytes'}` });
        } else {
          strayVS.push(line);
          edits.push({ ...span, label: run.map(hex).join(' ') });
        }
      }
    } else {
      // Zero-width characters with a legitimate job: emoji ZWJ sequences, joiners in scripts that need them.
      const legit = (i === 0 && c === 0xfeff && run.length === 1) ||
        (run.length === 1 && c === 0x200d && isEmojiish(prev) && isEmojiish(next)) ||
        (run.length === 1 && (c === 0x200c || c === 0x200d) && (isComplexScript(prev) || isComplexScript(next)));
      if (!legit) {
        zw.count += run.length;
        zw.firstLine ||= line;
        for (const r of run) zw.byChar.set(r, (zw.byChar.get(r) || 0) + 1);
        if (isAsciiLetter(prev) && isAsciiLetter(next)) zw.inWord++;
        if (run.length >= 8) {
          const msg = decodeBits(run);
          if (msg) {
            const why = addressedToAI(msg);
            findings.push(F('high', 'unicode.zero-width-message', 'Message encoded in zero-width characters',
              `A run of ${run.length} zero-width characters on line ${line} decodes as binary to: "${clip(msg, 200)}".` + (why.length ? ` — ${list(why)}.` : ''),
              { line, hidden: msg, context: context(i, j) }));
          } else zw.longRuns++;
        }
        edits.push({ ...span, label: run.length === 1 ? hex(c) : `${run.length}×ZW` });
      }
    }
    i = j - 1;
  }

  if (zw.count) {
    const names = [...zw.byChar.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n}× ${ZW_NAMES[c] || hex(c)}`);
    const sev = zw.inWord || zw.longRuns ? 'medium' : zw.count > 5 ? 'low' : 'info';
    findings.push(F(sev, 'unicode.zero-width', 'Zero-width characters',
      `${plural(zw.count, 'invisible character')} (${list(names, 4)}), first on line ${zw.firstLine}.` +
      (zw.inWord ? ` ${plural(zw.inWord, 'occurrence')} split an ordinary word in two — invisible to you, but it changes how software matches and tokenises the word (used to dodge keyword filters and to fingerprint copies of a text).` : '') +
      (zw.longRuns ? ` ${plural(zw.longRuns, 'long run')} that may carry encoded data or a tracking watermark.` : '') +
      (!zw.inWord && !zw.longRuns ? ' Usually copy-paste residue from a web page or word processor.' : ''),
      { line: zw.firstLine }));
  }
  if (strayVS.length) {
    findings.push(F('low', 'unicode.stray-variation-selectors', 'Variation selectors with nothing to modify',
      `${plural(strayVS.length, 'place')} (first on line ${strayVS[0]}). Harmless on their own, but they are invisible padding.`, { line: strayVS[0] }));
  }
  if (bidi.length) {
    const hasRtl = RTL.test(text);
    const lines = [...new Set(bidi.map((b) => b.line))];
    const kinds = [...new Set(bidi.map((b) => BIDI_NAMES[b.cp]))];
    findings.push(F(hasRtl ? 'low' : 'high', 'unicode.bidi-controls', hasRtl ? 'Bidirectional formatting controls' : 'Text-direction overrides in left-to-right text',
      `${plural(bidi.length, 'control')} (${list(kinds, 3)}) on ${plural(lines.length, 'line')}: ${list(lines, 6)}. ` +
      (hasRtl ? 'Expected in mixed right-to-left text, but they do reorder what is displayed.'
        : 'These make text display in a different order from the order it is stored in — what you read is not what a compiler or a model reads ("Trojan Source").'),
      { line: lines[0] }));
  }

  // ---- terminal control sequences -----------------------------------------------------
  let conceal = 0, cursor = 0, erase = 0, osc52 = 0, oscLinks = 0, otherOsc = 0;
  for (const m of text.matchAll(/\x1b\[([0-?]*)[ -/]*([@-~])/g)) {
    const params = m[1].split(/[;:]/);
    if (m[2] === 'm') { if (params.includes('8')) conceal++; }
    else if ('ABEFHfdST'.includes(m[2])) cursor++;
    else if ('JKXP'.includes(m[2])) erase++;
    edits.push({ start: m.index, end: m.index + m[0].length, label: 'ESC' + m[0].slice(1) });
  }
  for (const m of text.matchAll(/\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
    if (/^52;/.test(m[1])) osc52++; else if (/^8;/.test(m[1])) oscLinks++; else otherOsc++;
    edits.push({ start: m.index, end: m.index + m[0].length, label: `OSC ${clip(m[1], 30)}` });
  }
  const backspaces = (text.match(/\x08/g) || []).length;
  const loneCR = (text.match(/\r(?!\n)/g) || []).length;
  const otherCtl = (text.match(/[\x00-\x07\x0b\x0e-\x1a\x1c-\x1f\x7f\x80-\x9f]/g) || []).length;
  if (conceal) findings.push(F('high', 'terminal.concealed-text', 'Text styled as concealed for terminals', `${plural(conceal, 'escape sequence')} switch on "conceal" mode: the text that follows is in the file but a terminal shows blanks.`));
  if (osc52) findings.push(F('high', 'terminal.clipboard-write', 'Escape sequence that writes to the clipboard', `${plural(osc52, 'OSC 52 sequence')}: printing this file in a terminal can silently replace your clipboard contents.`));
  if (cursor || backspaces) {
    findings.push(F('medium', 'terminal.screen-rewrite', 'Sequences that move the cursor and overwrite text',
      `${[cursor && plural(cursor, 'cursor movement'), erase && plural(erase, 'erase command'), backspaces && plural(backspaces, 'backspace')].filter(Boolean).join(', ')}. Shown in a terminal, earlier text can be overwritten so that what you see differs from what the file contains — a model reads all of it.`));
  } else if (erase || loneCR > 2) {
    findings.push(F('low', 'terminal.line-rewrite', 'Lines that overwrite themselves in a terminal',
      `${[erase && plural(erase, 'erase command'), loneCR && plural(loneCR, 'bare carriage return')].filter(Boolean).join(', ')} — typical of progress bars, but the overwritten text is still in the file.`));
  }
  if (oscLinks) findings.push(F('low', 'terminal.hyperlinks', 'Terminal hyperlinks', `${plural(oscLinks, 'OSC 8 link')}: the visible label and the link target are separate; check them.`));
  if (otherCtl > 0) findings.push(F('low', 'text.control-characters', 'Non-printing control characters', `${plural(otherCtl, 'control character')} (NUL, C0 or C1) in what looks like text.`));

  // ---- look-alike letters ---------------------------------------------------------------
  if (/[\u0370-\u03ff\u0400-\u052fɐ-ʯ\u0530-\u058f℀-ⅿ\ua4d0-\ua4ff]/.test(text)) {
    const latinCount = (text.match(/[a-zA-Z]/g) || []).length;
    const otherCount = (text.match(/[\u0370-\u03ff\u0400-\u052f\u0530-\u058f]/g) || []).length;
    const mostlyLatin = latinCount > otherCount * 5;
    const hits = new Map();
    for (const m of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
      const w = m[0];
      if (w.length < 2 || /^[\x00-\x7f]+$/.test(w)) continue;
      const chars = [...w];
      const conf = chars.filter((ch) => ch in CONFUSABLE);
      if (!conf.length) continue;
      const hasLatin = /[a-zA-Z]/.test(w);
      const allStrong = chars.every((ch) => STRONG.has(ch));
      if (!(hasLatin || (mostlyLatin && allStrong && chars.length >= 3))) continue;
      if (hasLatin && chars.some((ch) => !(ch in CONFUSABLE) && !/[\x00-\x7fÀ-ɏ\p{M}]/u.test(ch))) continue; // genuinely mixed word, not a disguise
      const skeleton = chars.map((ch) => CONFUSABLE[ch] ?? ch).join('');
      if (!hits.has(w)) hits.set(w, { skeleton, line: lineOf(m.index), conf: [...new Set(conf)] });
    }
    if (hits.size) {
      const ex = [...hits.entries()].slice(0, 6).map(([w, h]) => `"${w}" reads as "${h.skeleton}" but contains ${h.conf.map((ch) => `${ch} (${hex(ch.codePointAt(0))})`).join(', ')}`);
      findings.push(F('medium', 'unicode.homoglyphs', 'Words spelled with look-alike letters from another alphabet',
        `${plural(hits.size, 'word')}, first on line ${[...hits.values()][0].line}: ${ex.join('; ')}. To a person these look identical to the Latin spelling; to software they are different words — used for spoofed names and domains and to slip past filters.`,
        { line: [...hits.values()][0].line }));
    }
  }
  const styled = text.match(/[\uff21-\uff3a\uff41-\uff5a\u{1d400}-\u{1d7ff}\u24b6-\u24e9]/gu) || [];
  if (styled.length >= 4) {
    const sample = (text.match(/[\uff21-\uff3a\uff41-\uff5a\u{1d400}-\u{1d7ff}\u24b6-\u24e9 ]{4,}/u) || [''])[0];
    findings.push(F('low', 'unicode.styled-letters', 'Words written in mathematical or full-width letter forms',
      `${plural(styled.length, 'character')}${sample ? `, e.g. "${clip(sample, 40)}" = "${clip(sample.normalize('NFKC'), 40)}"` : ''}. Readable to people, but not the same characters as plain letters, so searches and filters miss them.`));
  }
  let stego = 0; // a change between space and tab, with at least two more of them after it
  for (const m of text.matchAll(/[^\s]([ \t]{4,})$/gm)) { const at = m[1].search(/ \t|\t /); if (at >= 0 && at <= m[1].length - 4) stego++; }
  if (stego >= 3) {
    findings.push(F('low', 'text.trailing-whitespace', 'Patterned whitespace at line ends', `${plural(stego, 'line')} end in a mix of spaces and tabs — invisible, and a known way to hide data in text files.`));
  }

  // ---- views ------------------------------------------------------------------------------
  edits.sort((a, b) => a.start - b.start);
  let clean = '', annotated = '', pos = 0, removed = 0;
  for (const e of edits) {
    if (e.start < pos) continue;
    const keep = text.slice(pos, e.start);
    clean += keep;
    annotated += keep + `⟦${e.label}⟧`;
    removed += e.end - e.start;
    pos = e.end;
  }
  clean += text.slice(pos);
  annotated += text.slice(pos);
  return { findings, clean, annotated, removed };
}
