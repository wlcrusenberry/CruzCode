import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, route, paramsB, isLocalUrl } from '../engine/router.ts';
import type { Candidate } from '../engine/router.ts';
import { detectChecks, staticChecks, jsSyntaxError, htmlProblems, artifactProblems, runCheck } from '../engine/validate.ts';
import { systemPromptFor, DIRECT_MODE } from '../engine/chat.ts';

const c = (id: string, extra: any = {}, profile = 'ollama'): Candidate => ({ profile, profileType: 'ollama', model: { id, ...extra } });
const MODELS: Candidate[] = [
  c('gemma3:4b', { params: '4.3B', vision: true, loaded: true }),
  c('qwen2.5-coder:14b', { params: '14.8B', tools: true, contextWindow: 32768 }),
  c('qwen3:32b', { params: '32.8B', tools: true, thinking: 'switch' }),
  c('llava:7b', { params: '7B', vision: true }),
  c('nomic-embed-text', { type: 'embedding' }),
  c('llama3.2:3b', { params: '3.2B', tools: true }, 'tiiny'),
];

test('classifies tasks', () => {
  assert.equal(classify({ text: 'write a react todo app', mode: 'chat', hasImages: false, attachedChars: 0 }).kind, 'code');
  assert.equal(classify({ text: 'what is in this picture', mode: 'chat', hasImages: true, attachedChars: 0 }).kind, 'vision');
  assert.equal(classify({ text: 'prove that sqrt 2 is irrational', mode: 'chat', hasImages: false, attachedChars: 0 }).kind, 'reasoning');
  assert.equal(classify({ text: 'hi there', mode: 'chat', hasImages: false, attachedChars: 0 }).kind, 'chat');
  assert.equal(classify({ text: 'hi', mode: 'project', hasImages: false, attachedChars: 0 }).needsTools, true);
  assert.equal(classify({ text: 'summarize', mode: 'chat', hasImages: false, attachedChars: 50_000 }).kind, 'long');
});

test('routes each task to a fitting model', () => {
  const pick = (text: string, o: any = {}) => route(MODELS, classify({ text, mode: 'chat', hasImages: false, attachedChars: 0, ...o }))!.model;
  assert.equal(pick('fix this python function'), 'qwen2.5-coder:14b');
  assert.match(pick('describe this photo', { hasImages: true }), /gemma3|llava/);
  assert.equal(pick('prove the theorem step by step'), 'qwen3:32b');
  assert.notEqual(pick('hello'), 'nomic-embed-text');
  const r = route(MODELS, classify({ text: 'refactor this', mode: 'project', hasImages: false, attachedChars: 0 }))!;
  assert.ok(['qwen2.5-coder:14b', 'qwen3:32b'].includes(r.model));
  assert.match(r.reason, /coding/);
  assert.equal(route([c('nomic-embed-text', { type: 'embedding' })], classify({ text: 'x', mode: 'chat', hasImages: false, attachedChars: 0 })), null);
});

test('reads model sizes', () => {
  assert.equal(paramsB({ id: 'x', params: '14.8B' }), 14.8);
  assert.equal(paramsB({ id: 'qwen3:30b-a3b' }), 30);
  assert.equal(paramsB({ id: 'gemma3n:e4b' }), 4);
  assert.equal(paramsB({ id: 'smollm:360m' }), 0.36);
});

test('knows local endpoints', () => {
  for (const u of ['http://localhost:11434', 'http://127.0.0.1:1234/v1', 'http://192.168.1.20:11434', 'http://10.0.0.5', 'http://tiiny.local', 'http://100.101.1.2:11434', 'http://pocket:8080'])
    assert.ok(isLocalUrl(u), u);
  for (const u of ['https://api.openai.com/v1', 'https://openrouter.ai/api/v1', 'https://8.8.8.8']) assert.ok(!isLocalUrl(u), u);
});

test('direct mode goes only to local models', () => {
  const conv: any = { id: 'c', mode: 'chat', nodes: {}, current: null };
  const base = { conv, cfg: { profiles: {}, activeProfile: '' } as any, model: 'm', contextWindow: 8192, mode: 'default' as const, skills: [], cwd: '/tmp', userText: 'hi' };
  assert.ok(systemPromptFor({ ...base, local: true }).includes(DIRECT_MODE));
  assert.ok(!systemPromptFor({ ...base, local: false }).includes(DIRECT_MODE));
  assert.ok(!systemPromptFor({ ...base, local: true, directMode: false }).includes(DIRECT_MODE));
});

test('finds syntax errors', () => {
  assert.equal(jsSyntaxError('const a = 1;'), null);
  assert.ok(jsSyntaxError('const a = ;'));
  assert.equal(jsSyntaxError("import x from 'y';\nexport default function A() { return 1 }"), null);
  assert.ok(htmlProblems('<script>let x = {</script>').length);
  assert.ok(htmlProblems('<script>ok()').length);
  assert.deepEqual(htmlProblems('<p>hi</p><script>let y = 2</script>'), []);
  assert.ok(artifactProblems('<artifact id="a" type="html" title="A"><script>if (</script></artifact>').length);
  assert.ok(artifactProblems('<artifact id="a" type="html" title="A"><p>').length);
  assert.deepEqual(artifactProblems('<artifact id="a" type="html" title="A"><p>ok</p></artifact>'), []);
});

test('detects and runs project checks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-val-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'node -e "process.exit(0)"', test: 'node -e "console.error(\'boom\');process.exit(1)"' } }));
  fs.writeFileSync(path.join(dir, 'app.js'), 'function (');
  fs.writeFileSync(path.join(dir, 'index.html'), '<script src="missing.js"></script>');
  const checks = detectChecks(dir, ['app.js']);
  assert.deepEqual(checks.map((x) => x.label), ['npm run build --silent', 'npm run test --silent']);
  const st = staticChecks(dir, ['app.js', 'index.html']);
  assert.equal(st[0].ok, false);
  assert.match(st[0].output, /app\.js/);
  assert.match(st[0].output, /missing file: missing\.js/);
  const results = await Promise.all(checks.map((ch) => runCheck(ch, dir)));
  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false);
  assert.match(results[1].output, /boom/);
  fs.rmSync(dir, { recursive: true, force: true });
});
