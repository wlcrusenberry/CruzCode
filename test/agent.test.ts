import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock, toolResults } from './mock-server.ts';
import { Provider, parseTextToolCalls } from '../engine/provider.ts';
import { Agent } from '../engine/agent.ts';
import { Permissions, isSafeBash } from '../engine/permissions.ts';
import { builtinTools } from '../engine/tools/index.ts';
import { DEFAULT_CONFIG } from '../engine/config.ts';
import type { Config, Profile, PermissionMode } from '../engine/config.ts';

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-home-'));

function makeAgent(profile: Profile, mode: PermissionMode = 'yolo', cfgOver: Partial<Config> = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-test-'));
  const cfg: Config = { ...DEFAULT_CONFIG, profiles: { t: profile }, activeProfile: 't', webSearch: 'off', ...cfgOver };
  const provider = new Provider(profile);
  let agent!: Agent;
  const permissions = new Permissions(cfg, cwd, () => agent.cwd);
  agent = new Agent({ config: cfg, provider, tools: builtinTools(cfg, []), cwd, projectRoot: cwd, mode, permissions, skills: [], quiet: true });
  return { agent, cwd, provider };
}

const editScript = (msgs: any[]) => {
  const n = toolResults(msgs).length;
  if (n === 0) return { think: 'plan it', text: 'Let me create it.', calls: [{ name: 'Write', args: { file_path: 'hello.txt', content: 'hello\n' } }] };
  if (n === 1) return { calls: [{ name: 'Read', args: { file_path: 'hello.txt' } }] };
  if (n === 2) return { calls: [{ name: 'Edit', args: { file_path: 'hello.txt', old_string: 'hello', new_string: 'hello world' } }] };
  if (n === 3) return { calls: [{ name: 'Bash', args: { command: 'cat hello.txt && cd sub 2>/dev/null; pwd' } }] };
  const last = toolResults(msgs).at(-1)!;
  return { text: `All done: ${last.includes('hello world') ? 'hello world' : 'MISSING'}` };
};

test('native tool calls: write, read, edit, bash against a Tiiny', async () => {
  const mock = await startMock({ key: 'k1', script: editScript });
  const { agent, cwd, provider } = makeAgent({ type: 'tiiny', url: mock.url, apiKey: 'k1', model: 'auto', thinking: 'off' });
  const answer = await agent.send('create hello.txt and change it');
  assert.equal(provider.model, 'qwen3-30b', 'auto picks the loaded model');
  assert.equal(fs.readFileSync(path.join(cwd, 'hello.txt'), 'utf8'), 'hello world\n');
  assert.match(answer, /All done: hello world/);
  assert.equal(provider.toolMode, 'native');
  assert.deepEqual(mock.requests[0].chat_template_kwargs, { enable_thinking: false }, 'thinking switch sent to the Tiiny');
  assert.ok(mock.requests[0].tools.length > 5);
  const reasoning = agent.messages.find((m) => m.role === 'assistant');
  assert.equal(reasoning?.content, 'Let me create it.');
  mock.close();
});

test('falls back to prompt-based tool calls when the server refuses tools', async () => {
  const mock = await startMock({ rejectTools: true, script: editScript });
  const { agent, cwd, provider } = makeAgent({ type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' });
  const answer = await agent.send('create hello.txt and change it');
  assert.equal(provider.toolMode, 'prompt');
  assert.equal(fs.readFileSync(path.join(cwd, 'hello.txt'), 'utf8'), 'hello world\n');
  assert.match(answer, /hello world/);
  const sys = mock.requests.at(-1).messages[0].content;
  assert.match(sys, /<tool_call>/, 'tools described in the system prompt');
  assert.ok(!answer.includes('<tool_call>'));
  mock.close();
});

test('without anyone to ask, writes are refused and the model is told why', async () => {
  const mock = await startMock({
    script: (msgs) => {
      const r = toolResults(msgs);
      if (!r.length) return { calls: [{ name: 'Write', args: { file_path: 'x.txt', content: 'x' } }] };
      return { text: `result was: ${r[0]}` };
    },
  });
  const { agent, cwd } = makeAgent({ type: 'openai', url: mock.url + '/v1', model: 'm' }, 'default');
  const answer = await agent.send('write x');
  assert.ok(!fs.existsSync(path.join(cwd, 'x.txt')));
  assert.match(answer, /needs permission/);
  mock.close();
});

test('plan mode blocks edits; acceptEdits allows them', async () => {
  const script = (msgs: any[]) => (toolResults(msgs).length ? { text: toolResults(msgs)[0] } : { calls: [{ name: 'Write', args: { file_path: 'p.txt', content: 'p' } }] });
  const mock = await startMock({ script });
  const a = makeAgent({ type: 'openai', url: mock.url + '/v1', model: 'm' }, 'plan');
  assert.match(await a.agent.send('go'), /Plan mode is on/);
  const b = makeAgent({ type: 'openai', url: mock.url + '/v1', model: 'm' }, 'acceptEdits');
  await b.agent.send('go');
  assert.equal(fs.readFileSync(path.join(b.cwd, 'p.txt'), 'utf8'), 'p');
  mock.close();
});

test('subagent runs with its own context and reports back', async () => {
  const mock = await startMock({
    script: (msgs) => {
      const isSub = msgs[0].content.includes('You are a subagent');
      const r = toolResults(msgs);
      if (isSub) return r.length ? { text: `SUBREPORT ${r[0].includes('a.ts') ? 'found a.ts' : 'nothing'}` } : { calls: [{ name: 'Glob', args: { pattern: '**/*.ts' } }] };
      if (!r.length) return { calls: [{ name: 'Task', args: { description: 'find ts', prompt: 'find ts files', subagent_type: 'explore' } }] };
      return { text: `main got: ${r[0]}` };
    },
  });
  const { agent, cwd } = makeAgent({ type: 'openai', url: mock.url + '/v1', model: 'm' });
  fs.writeFileSync(path.join(cwd, 'a.ts'), 'x');
  assert.match(await agent.send('find'), /main got: SUBREPORT found a.ts/);
  const subReq = mock.requests.find((r) => r.messages[0].content.includes('subagent'));
  assert.ok(!subReq.tools.some((t: any) => ['Write', 'Edit', 'Bash', 'Task'].includes(t.function.name)), 'explore subagent is read-only');
  mock.close();
});

test('repeated identical calls get a loop warning; bad tool names get a helpful error', async () => {
  let calls = 0;
  const mock = await startMock({
    script: (msgs) => {
      calls++;
      const r = toolResults(msgs);
      if (calls === 1) return { calls: [{ name: 'NoSuchTool', args: {} }] };
      if (r.at(-1)?.includes('same result as before')) return { text: 'ok I will stop' };
      if (calls > 8) return { text: 'gave up' };
      return { calls: [{ name: 'LS', args: { path: '.' } }] };
    },
  });
  const { agent } = makeAgent({ type: 'openai', url: mock.url + '/v1', model: 'm' });
  assert.equal(await agent.send('loop'), 'ok I will stop');
  const first = agent.messages.find((m) => m.role === 'tool');
  assert.match(first!.content, /no tool named "NoSuchTool"/);
  mock.close();
});

test('compaction summarizes and keeps the conversation going', async () => {
  const mock = await startMock({
    script: (msgs) => {
      if (msgs[1]?.content?.startsWith?.('Summarize this coding session')) return { text: 'SUMMARY: user asked things' };
      return { text: 'reply ' + 'x'.repeat(50) };
    },
  });
  const { agent } = makeAgent({ type: 'openai', url: mock.url + '/v1', model: 'm', contextWindow: 2000 });
  for (let i = 0; i < 6; i++) await agent.send('question ' + i + ' ' + 'y'.repeat(1500));
  assert.ok(agent.messages[0].content.toString().includes('SUMMARY'), 'old turns were summarized');
  mock.close();
});

test('parses tool calls written as text in several dialects', () => {
  const names = new Set(['Read', 'Bash']);
  const q = parseTextToolCalls('ok\n<tool_call>\n<function=Read>\n<parameter=file_path>\nsrc/a.ts\n</parameter>\n<parameter=limit>\n20\n</parameter>\n</function>\n</tool_call>', names, false);
  assert.equal(q.calls[0].function.name, 'Read');
  assert.deepEqual(JSON.parse(q.calls[0].function.arguments), { file_path: 'src/a.ts', limit: 20 });
  assert.equal(q.text, 'ok');
  const h = parseTextToolCalls('<tool_call>{"name": "Bash", "arguments": {"command": "ls",}}</tool_call>', names, false);
  assert.deepEqual(JSON.parse(h.calls[0].function.arguments), { command: 'ls' });
  const bare = parseTextToolCalls('I will run:\n```json\n{"name": "Bash", "arguments": {"command": "pwd"}}\n```', names, true);
  assert.equal(bare.calls[0].function.name, 'Bash');
  assert.equal(parseTextToolCalls('plain answer {"a":1}', names, true).calls.length, 0);
});

test('safe bash detection', () => {
  for (const c of ['ls -la', 'git status', 'git diff HEAD~1 | head -50', 'cat a.txt | grep foo', 'find . -name "*.ts"', 'pwd && ls'])
    assert.ok(isSafeBash(c), c);
  for (const c of ['rm -rf x', 'git push', 'echo hi > f', 'ls; rm x', 'find . -delete', 'cat $(whoami)', 'npm install', 'git branch -D main', 'sort -o out in'])
    assert.ok(!isSafeBash(c), c);
});
