// Files made to keep a scanner busy: thousands of openings that nothing closes, and patterns that
// can be read in very many ways. Anyone can send such a file, so each must be dealt with quickly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { scan } from '../src/scan.js';

const LIMIT = 3000; // ms each. They take a tenth of a second or less; before the fix the slowest never ended
const fill = (s, kB = 60) => s.repeat(Math.ceil((kB * 1024) / s.length));
const pdf = (s) => Uint8Array.from('%PDF-1.4\n' + s, (c) => c.charCodeAt(0) & 255);
const cases = [
  ['one header, continued for ever', 'a.txt', 'a: b\r\n' + ' c\r\n'.repeat(40)],
  ...['[', '![', '![a](', '[a](', '[a](b "', '<a', '<a ', '<!--', '<!--a-->\n', '<http://', '<svg', '"sources":[', '\x1b]', ' \t', '\u200ba', '\u202e'].map((s) => ['markdown', 'a.md', fill(s)]),
  ...['<link', '<link rel=', '<link rel=" ', '<style>', '<style>/*', '<!--', '<div>', '<b hidden>x', '</a>', '<a href="javascript:void ', '<svg', '&#'].map((s) => ['html', 'a.html', fill(s)]),
  ['many rules, many elements', 'a.html', `<style>${fill('.a{color:red}', 30)}</style>${fill('<b class=b>', 30)}`],
  ...['1', '1 ', '1 0 obj', 'stream\n', '/Title(', '/Font<<', '/Filter['].map((s) => ['pdf', 'a.pdf', pdf(fill(s))]),
  ...['beginbfrange<0000><ffff><0041>endbfrange', 'beginbfchar', '<00> <00> ['].map((s) => ['pdf font', 'a.pdf', pdf(`1 0 obj<</Type/Font/ToUnicode 2 0 R>>endobj 2 0 obj<</Length 9>>stream\n${fill(s)}\nendstream endobj`)]),
  ...['[', '(a) Tj ', '[(a)-300(b)] TJ '].map((s) => ['pdf page', 'a.pdf', pdf(`1 0 obj<</Length 9>>stream\nBT (a) Tj ${fill(s)}\nendstream endobj`)]),
];

if (!isMainThread) {
  parentPort.on('message', async (i) => { await scan(cases[i][1], cases[i][2]); parentPort.postMessage(i); });
} else {
  test('files made to be slow are read quickly', async (t) => {
    let worker = new Worker(new URL(import.meta.url));
    t.after(() => worker.terminate());
    for (let i = 0; i < cases.length; i++) {
      const ok = await new Promise((done, fail) => {
        const timer = setTimeout(() => done(false), LIMIT + (i ? 0 : 5000));
        worker.once('message', () => { clearTimeout(timer); done(true); });
        worker.once('error', fail);
        worker.postMessage(i);
      });
      worker.removeAllListeners('error');
      const [what, , data] = cases[i];
      assert.ok(ok, `${what}: ${JSON.stringify(String(data.slice(0, 40)))}… took more than ${LIMIT} ms`);
    }
  });

  test('markdown links with brackets in their text', async () => {
    const f = async (s) => (await scan('a.md', s)).findings.map((x) => x.code);
    const bad = '(http://evil.com/x)';
    assert.deepEqual(await f(`See [good.com]${bad}.`), ['link.text-mismatch']);
    assert.deepEqual(await f(`An open [ before it, and [good.com]${bad}.`), ['link.text-mismatch']);
    assert.deepEqual(await f(`Not a link: \\[good.com]${bad}.`), []);
    const r = await scan('a.md', '[![a [small] hidden note](b.png)](c.html)');
    assert.equal(r.hidden[0].text, 'a [small] hidden note');
  });
}
