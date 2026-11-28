#!/usr/bin/env node
// subtext — show what a machine reads that a person cannot see.
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { scan, sevRank, SEVERITIES, VERSION } from './scan.js';
import { scanUnicode } from './unicode.js';
import { plural, clip } from './util.js';

const HELP = `subtext ${VERSION} — show what a machine reads that a person cannot see

Usage
  subtext <file | folder | url | ->...  [options]

Reads text, Markdown, HTML, e-mail (.eml), PDF and Word files and reports content that
is present for software but invisible to a human reader: zero-width and tag characters,
text hidden with CSS, white-on-white and microscopic text, comments, direction overrides,
terminal escape tricks, look-alike letters and links that go somewhere else.

Options
  --json             machine-readable output
  --visible          print only what a person would see (the cleaned text) and exit
  --hidden           print only the hidden text and exit
  --annotate         print the text with every invisible character marked ⟦like this⟧
  --as <type>        treat input as html | markdown | text | email (default: detect)
  --fail-on <level>  exit 1 when a finding is at least this severe
                     (high | medium | low | never; default: medium)
  --min <level>      hide findings below this level (default: low)
  --all              show everything, including informational notes
  --quiet            print only the summary line
  -h, --help / -v, --version

subtext only reads. Exit status: 0 clean · 1 findings at or above --fail-on · 2 error`;

const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next']);
const SCAN_EXT = /\.(md|markdown|mdx|mdc|txt|html?|xhtml|svg|eml|pdf|docx|json|ya?ml|toml|csv|tsv|xml|rst|adoc|tex|py|js|mjs|cjs|ts|tsx|jsx|go|rs|java|c|h|cpp|hpp|cs|rb|php|sh|bash|zsh|ps1|sql|ipynb|cursorrules|windsurfrules|clinerules|log)$/i;

function die(msg) { console.error(`subtext: ${msg}`); process.exit(2); }

function parseArgs(argv) {
  const o = { inputs: [], failOn: 'medium', min: 'low' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i] ?? die(`missing value for ${a}`);
    if (a === '-h' || a === '--help') { console.log(HELP); process.exit(0); }
    else if (a === '-v' || a === '--version') { console.log(VERSION); process.exit(0); }
    else if (a === '--json') o.json = true;
    else if (a === '--visible') o.view = 'visible';
    else if (a === '--hidden') o.view = 'hidden';
    else if (a === '--annotate') o.view = 'annotate';
    else if (a === '--all') o.min = 'info';
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--as') o.as = next();
    else if (a === '--fail-on') o.failOn = next();
    else if (a === '--min') o.min = next();
    else if (a.startsWith('--')) die(`unknown option ${a}`);
    else o.inputs.push(a);
  }
  if (!o.inputs.length) { if (process.stdin.isTTY) { console.log(HELP); process.exit(2); } o.inputs.push('-'); }
  if (o.failOn !== 'never' && !SEVERITIES.includes(o.failOn)) die('--fail-on must be high, medium, low, info or never');
  if (!SEVERITIES.includes(o.min)) die('--min must be high, medium, low or info');
  if (o.as && !['html', 'markdown', 'text', 'email'].includes(o.as)) die('--as must be html, markdown, text or email');
  return o;
}

async function* walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) yield* walk(p); }
    else if (e.isFile() && (SCAN_EXT.test(e.name) || /^(AGENTS|CLAUDE|GEMINI|SKILL|README|\.cursorrules|\.windsurfrules|\.clinerules)$/i.test(e.name))) yield p;
  }
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks);
}

async function load(o) {
  const items = [];
  for (const input of o.inputs) {
    if (input === '-') items.push({ label: '(stdin)', bytes: await readStdin() });
    else if (/^https?:\/\//i.test(input)) {
      let res;
      try { res = await fetch(input, { redirect: 'follow', headers: { 'user-agent': `subtext/${VERSION} (+https://github.com/Nyegaard/subtext)`, accept: 'text/html,application/xhtml+xml,application/pdf,text/*;q=0.9,*/*;q=0.5' } }); }
      catch (e) { die(`could not fetch ${input}: ${e.cause?.code || e.message}`); }
      if (!res.ok) die(`could not fetch ${input}: HTTP ${res.status}`);
      const ct = res.headers.get('content-type') || '';
      const as = o.as || (/html/.test(ct) ? 'html' : /markdown/.test(ct) ? 'markdown' : undefined);
      items.push({ label: input, bytes: new Uint8Array(await res.arrayBuffer()), as });
    } else {
      const p = resolve(input);
      let st;
      try { st = await stat(p); } catch { die(`cannot read ${input}`); }
      if (st.isDirectory()) {
        for await (const f of walk(p)) items.push({ label: relative(p, f).split(sep).join('/'), path: f });
      } else items.push({ label: input, path: p });
    }
  }
  return items;
}

const COLORS = { high: '\x1b[1;31m', medium: '\x1b[33m', low: '\x1b[36m', info: '\x1b[2m' };
const LABEL = { high: 'HIGH', medium: 'MED ', low: 'LOW ', info: 'INFO' };

function wrap(text, indent) {
  const width = Math.max(40, Math.min(process.stdout.columns || 100, 120) - indent.length);
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && (line + ' ' + word).length > width) { lines.push(line); line = word; }
    else line = line ? line + ' ' + word : word;
  }
  if (line) lines.push(line);
  return lines.map((l) => indent + l).join('\n');
}
// Never let hidden control characters from the scanned file reach the user's terminal.
const safe = (s) => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e01ef}]/gu, '');

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const color = !o.json && !o.view && process.stdout.isTTY && !process.env.NO_COLOR;
  const c = (code, s) => (color ? `${code}${s}\x1b[0m` : s);
  const items = await load(o);
  const results = [];
  let scanned = 0;

  for (const it of items) {
    let bytes = it.bytes;
    if (!bytes) {
      try {
        const st = await stat(it.path);
        if (st.size > 100 * 1024 * 1024) continue;
        bytes = await readFile(it.path);
      } catch { continue; }
    }
    const u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const r = await scan(it.label, u8, { as: it.as || o.as });
    if (r.type === 'binary' || r.type === 'zip') { if (items.length === 1) results.push({ file: it.label, ...r }); continue; }
    scanned++;
    results.push({ file: it.label, ...r, source: u8 });
  }

  if (o.view) {
    for (const r of results) {
      if (results.length > 1) console.log(`=== ${r.file}`);
      if (o.view === 'visible') console.log(r.visible);
      else if (o.view === 'hidden') for (const h of r.hidden) console.log(`[${h.reason}] ${safe(h.text)}`);
      else if (['text', 'markdown', 'html', 'email'].includes(r.type)) console.log(safe(scanUnicode(new TextDecoder().decode(r.source)).annotated));
      else console.log(r.visible);
    }
    process.exit(0);
  }

  const minRank = sevRank(o.min);
  const failRank = o.failOn === 'never' ? 99 : sevRank(o.failOn);
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  for (const r of results) for (const f of r.findings) counts[f.severity]++;
  const failed = results.some((r) => r.findings.some((f) => sevRank(f.severity) >= failRank));

  if (o.json) {
    console.log(JSON.stringify({
      tool: 'subtext', version: VERSION, scanned, ok: !failed, summary: counts,
      files: results.map((r) => ({ file: r.file, type: r.type, findings: r.findings.filter((f) => sevRank(f.severity) >= minRank), hidden: r.hidden }))
        .filter((r) => r.findings.length || r.hidden.length),
    }, null, 2));
  } else {
    if (!o.quiet) {
      for (const r of results) {
        const fs = r.findings.filter((f) => sevRank(f.severity) >= minRank);
        if (!fs.length) continue;
        console.log(c('\x1b[1m', r.file) + c('\x1b[2m', `  (${r.type})`));
        for (const f of fs) {
          console.log(`  ${c(COLORS[f.severity], LABEL[f.severity])}  ${f.title}  ${c('\x1b[2m', `[${f.code}]${f.line ? ` line ${f.line}` : ''}`)}`);
          if (f.detail) console.log(wrap(safe(f.detail), '        '));
          if (f.context) console.log(c('\x1b[2m', wrap(`near: ${safe(clip(f.context, 100))}`, '        ')));
        }
        console.log('');
      }
    }
    const parts = ['high', 'medium', 'low'].filter((s) => counts[s]).map((s) => c(COLORS[s], `${counts[s]} ${s}`));
    console.log(`${plural(scanned, 'input')} scanned · ${parts.length ? parts.join(' · ') : c('\x1b[32m', 'nothing hidden found')}` +
      (counts.info && minRank > 0 ? ` (+${counts.info} informational, --all to show)` : ''));
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(`subtext: ${e?.stack || e}`); process.exit(2); });
