import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Provider, LoopWatch, isLooping, dropRepeats } from '../engine/provider.ts';
import { builtinTools } from '../engine/tools/index.ts';
import { DEFAULT_CONFIG } from '../engine/config.ts';

process.env.CRUZ_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-home-'));

const feed = (w: LoopWatch, s: string, step = 17) => {
  for (let i = 0; i < s.length; i += step) if (w.push(s.slice(i, i + step))) return i;
  return -1;
};

test('a reply stuck repeating itself is caught early; ordinary text and code are not', () => {
  // what Gemma 4 (abliterated) sends after a tool call when its template has no stop token
  const stuck = 'Let me read the file first.' + '<|channel>thought\n'.repeat(1000);
  const at = feed(new LoopWatch(), stuck);
  assert.ok(at > 0 && at < 3000, `caught at ${at}`);
  assert.ok(feed(new LoopWatch(), 'word\n'.repeat(10) + 'ab'.repeat(2000)) > 0);
  assert.ok(feed(new LoopWatch(), '\n'.repeat(6000)) > 0, 'endless blank lines');

  for (const f of ['engine/provider.ts', 'engine/agent.ts', 'app/src/components/ChatView.tsx', 'README.md'])
    if (fs.existsSync(f)) assert.equal(feed(new LoopWatch(), fs.readFileSync(f, 'utf8')), -1, f);
  const prose = Array.from({ length: 200 }, (_, i) => `Step ${i}: check item ${i * 7} and note the result.`).join('\n');
  assert.equal(feed(new LoopWatch(), prose), -1, 'numbered lines are not a loop');
  assert.equal(isLooping('='.repeat(400)), false, 'a short ruler is fine');
});

test('the repeated tail is cut back to the text before it', () => {
  assert.equal(dropRepeats('I will fix it.' + '<|channel>thought\n'.repeat(300)), 'I will fix it.');
  assert.equal(dropRepeats('Answer: ok. ' + 'the same line again\n'.repeat(50)), 'Answer: ok. the same line again');
  assert.equal(dropRepeats('Nothing repeated here.'), 'Nothing repeated here.');
  const t0 = Date.now();
  dropRepeats('x'.repeat(5000) + 'abc '.repeat(3000));
  assert.ok(Date.now() - t0 < 500, 'fast on long text');
});

test('a looping model: the tool call is kept, the stream is cut and the server stops', async () => {
  let closed = false;
  let sent = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], model_info: { 'gemma.context_length': 8192 } }));
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'gemma-test' }] }));
      if (req.url !== '/api/chat') return res.writeHead(404).end();
      assert.equal(JSON.parse(body).options.num_predict, 16384, 'a ceiling is always sent');
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const line = (m: any) => res.write(JSON.stringify({ message: { role: 'assistant', content: '', ...m }, done: false }) + '\n');
      line({ content: 'Reading the file.' });
      line({ tool_calls: [{ function: { name: 'Read', arguments: { file_path: 'src/stats.js' } } }] });
      const t = setInterval(() => {
        line({ content: '<|channel>thought\n' });
        if (++sent > 20000) clearInterval(t);
      }, 1);
      res.on('close', () => {
        closed = true;
        clearInterval(t);
      });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const p = new Provider({ type: 'ollama', url, model: 'gemma-test' } as any);
    const notices: string[] = [];
    p.onNotice = (m) => notices.push(m);
    const t0 = Date.now();
    const r = await p.chat([{ role: 'user', content: 'fix it' }], [{ name: 'Read', description: 'read', parameters: { type: 'object', properties: {} } }]);
    assert.ok(Date.now() - t0 < 10_000, 'returns quickly');
    assert.equal(r.finishReason, 'loop');
    assert.equal(r.toolCalls[0]?.function.name, 'Read');
    assert.equal(r.content, 'Reading the file.');
    assert.ok(notices.some((n) => /repeating itself/.test(n)));
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(closed, 'the request was closed so the server stops generating');
    assert.ok(sent < 2000, `stopped after ${sent} chunks`);
  } finally {
    srv.close();
  }
});

test('a command that leaves a process holding its output still returns', { skip: process.platform === 'win32' }, async () => {
  const bash = builtinTools({ ...DEFAULT_CONFIG, webSearch: 'off' } as any, []).find((t) => t.name === 'Bash')!;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-linger-'));
  const ctx: any = { cwd, signal: new AbortController().signal, setCwd: () => {}, quiet: true };
  const t0 = Date.now();
  const out: any = await bash.run({ command: 'echo started; sleep 30 &' }, ctx);
  const text = typeof out === 'string' ? out : out.text;
  assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0}ms`);
  assert.match(text, /started/);
  assert.match(text, /still running/);

  const ac = new AbortController();
  const t1 = Date.now();
  setTimeout(() => ac.abort(), 300);
  const out2: any = await bash.run({ command: 'sleep 30 & sleep 30' }, { ...ctx, signal: ac.signal });
  assert.ok(Date.now() - t1 < 8000, `stop took ${Date.now() - t1}ms`);
  assert.match(typeof out2 === 'string' ? out2 : out2.text, /Interrupted/);
});
