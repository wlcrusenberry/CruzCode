import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, route, paramsB, isLocalUrl } from '../engine/router.ts';
import type { Candidate } from '../engine/router.ts';
import { detectChecks, staticChecks, jsSyntaxError, htmlProblems, artifactProblems, runCheck } from '../engine/validate.ts';
import { systemPromptFor } from '../engine/chat.ts';
import { DIRECT_MODE } from '../engine/direct.ts';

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

test('your model choice wins; experience shifts close calls; untested models are unaffected', async () => {
  const { route, learnedBonus, statKey } = await import('../engine/router.ts');
  const cands = [
    { profile: 'O', profileType: 'ollama', model: { id: 'qwen2.5-coder:14b' } },
    { profile: 'O', profileType: 'ollama', model: { id: 'deepseek-coder-v2:16b' } },
    { profile: 'O', profileType: 'ollama', model: { id: 'llama3.1:8b' } },
  ];
  const task = { kind: 'code' as const, label: 'code', needsTools: true };
  const plain = route(cands, task)!;
  // preference
  const pref = route(cands, task, { prefs: { code: 'O/llama3.1:8b' } })!;
  assert.equal(pref.model, 'llama3.1:8b');
  assert.match(pref.reason, /your choice/);
  // a preference for a model that isn't connected is ignored
  assert.equal(route(cands, task, { prefs: { code: 'X/gone' } })!.model, plain.model);
  // repeated failures move Auto off its first pick
  const other = cands.find((c) => c.model.id === 'llama3.1:8b')!; // also uses tools: a fair alternative
  const stats = { [statKey('code', 'O', plain.model)]: { ok: 0, fail: 6 }, [statKey('code', 'O', other.model.id)]: { ok: 6, fail: 0 } };
  const learned = route(cands, task, { stats })!;
  assert.equal(learned.model, other.model.id);
  assert.match(learned.reason, /did well on code before/);
  // the bonus needs a couple of outcomes and is bounded
  assert.equal(learnedBonus({ ok: 1, fail: 0 }), 0);
  assert.ok(learnedBonus({ ok: 100, fail: 0 }) <= 30);
  assert.ok(learnedBonus({ ok: 0, fail: 100 }) >= -30);
  // one bad reply among many good ones doesn't flip a strong first choice
  const mostlyGood = { [statKey('code', 'O', plain.model)]: { ok: 9, fail: 1 } };
  assert.equal(route(cands, task, { stats: mostlyGood })!.model, plain.model);
});

test('Auto never picks a model that cannot chat (image, video, speech)', async () => {
  const { canChat, notChatError } = await import('../engine/provider.ts');
  // exactly what a Tiiny reports for its image and video models
  const tiinyImage = { id: 'abenzerps/Qwen-Image-2.1-Uncensored-Quantized', type: 'Text-to-Image', chat: false, loaded: true };
  const tiinyVideo = { id: 'lightx2v/MiniMax-H3-Turbo', type: 'Text-to-Video', chat: false, loaded: true };
  assert.equal(canChat(tiinyImage), false);
  assert.equal(canChat(tiinyVideo), false);
  // no metadata at all: the name gives it away
  for (const id of ['x/flux2-klein:latest', 'x/z-image-turbo', 'stable-diffusion-xl', 'openai/whisper-large-v3', 'kokoro-82m', 'Qwen-Image-Edit']) assert.equal(canChat({ id }), false, id);
  // chat and vision-language models still can
  for (const m of [{ id: 'qwen3-30b' }, { id: 'qwen3-vl:30b', vision: true }, { id: 'gemma-4:12b', type: 'Image-Text-to-Text' }, { id: 'x', type: 'chat' }, { id: 'flux-like', chat: true }]) assert.equal(canChat(m), true, m.id);
  assert.equal(notChatError(new Error("HTTP 400: Model 'abenzerps/Qwen-Image-2.1-Uncensored-Quantized' does not support chat.")), true);
  assert.equal(notChatError(new Error('HTTP 400: context length exceeded')), false);

  const cands = [c(tiinyImage.id, tiinyImage, 'Tiiny'), c(tiinyVideo.id, tiinyVideo, 'Tiiny'), c('huihui_ai/gemma-4-abliterated:12b', { params: '11.9B' }, 'Ollama'), c('brutal-ai/qwen3.8-27b-abliterated:q4km', { params: '27.3B', tools: true }, 'Ollama')];
  for (const text of ['Hello', 'Write a python script', 'Prove that sqrt 2 is irrational'])
    assert.doesNotMatch(route(cands, classify({ text, mode: 'chat', hasImages: false, attachedChars: 0 }))!.model, /Image|MiniMax/, text);
  // nothing that chats → no route, rather than a model that will fail
  assert.equal(route([c(tiinyImage.id, tiinyImage, 'Tiiny')], classify({ text: 'Hello', mode: 'chat', hasImages: false, attachedChars: 0 })), null);
  // a model that refused once is skipped
  const skip = new Set(['Ollama/brutal-ai/qwen3.8-27b-abliterated:q4km']);
  assert.equal(route(cands, classify({ text: 'Hello', mode: 'chat', hasImages: false, attachedChars: 0 }), { skip })!.model, 'huihui_ai/gemma-4-abliterated:12b');
});

test('Code mode avoids models that failed the model check and prefers ones that passed', () => {
  const task = classify({ text: 'refactor this', mode: 'project', hasImages: false, attachedChars: 0 });
  const first = route(MODELS, task)!;
  const other = first.model === 'qwen3:32b' ? 'qwen2.5-coder:14b' : 'qwen3:32b';
  const r = route(MODELS, task, { checks: { [`ollama/${first.model}`]: { verdict: 'chat' }, [`ollama/${other}`]: { verdict: 'code' } } })!;
  assert.equal(r.model, other);
  assert.match(r.reason, /passed the Code mode check/);
  // a chat that needs no tools ignores the check
  const chatTask = classify({ text: 'prove the theorem step by step', mode: 'chat', hasImages: false, attachedChars: 0 });
  assert.equal(route(MODELS, chatTask, { checks: { 'ollama/qwen3:32b': { verdict: 'chat' } } })!.model, 'qwen3:32b');
});
