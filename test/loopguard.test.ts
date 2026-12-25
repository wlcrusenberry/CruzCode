import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../engine/config.ts';
import type { Config } from '../engine/config.ts';
import { builtinTools } from '../engine/tools/index.ts';
import { startMock, toolResults } from './mock-server.ts';
import { Provider } from '../engine/provider.ts';
import { Agent } from '../engine/agent.ts';
import { Permissions } from '../engine/permissions.ts';
import { LoopGuard, callKey, dropRepeatedCalls, plainResult } from '../engine/loopguard.ts';

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-home-'));

async function run(next: (n: number, msgs: any[]) => any) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-loop-'));
  let n = 0;
  const mock = await startMock({ script: (msgs: any[]) => (!/^Stop here: you kept/.test(String(msgs.at(-1)?.content ?? '')) ? next(n++, msgs) : { text: 'I was checking the build. The type PEFile is not found.' }) });
  const config: Config = { ...DEFAULT_CONFIG, webSearch: 'off' };
  let agent!: Agent;
  agent = new Agent({ config, provider: new Provider({ type: 'openai', url: `${mock.url}/v1`, model: 'qwen3-30b' }), tools: builtinTools(config, []), cwd, projectRoot: cwd, mode: 'yolo', permissions: new Permissions(config, cwd, () => agent.cwd), skills: [], quiet: true });
  const text = await agent.send('go');
  mock.close();
  const ran = (f: string) => (fs.existsSync(path.join(cwd, f)) ? fs.readFileSync(path.join(cwd, f), 'utf8').trim().split('\n').length : 0);
  return { text, n, ran, mock, agent, cwd };
}
const bash = (command: string) => ({ calls: [{ name: 'Bash', args: { command } }] });

test('one command over and over: it runs three times, and the turn ends with an explanation', async () => {
  const r = await run(() => bash('echo x >> ran; echo "error: cannot find PEFile"'));
  assert.equal(r.ran('ran'), 3);
  assert.ok(r.n <= 7, `${r.n} steps`);
  assert.match(r.text, /PEFile/);
  const last = r.mock.requests.at(-1);
  assert.ok(!last.tools?.length);
  assert.equal(last.messages.filter((m: any) => m.role === 'tool').length, 1, 'the repeats are gone from what the model reads');
});

test('two commands taking turns are caught as well', async () => {
  const r = await run((n) => (n % 2 ? bash('echo x >> a; echo "=== one"') : bash('echo x >> b; echo "=== two"')));
  assert.ok(r.ran('a') >= 2 && r.ran('b') >= 2);
  assert.ok(r.ran('a') <= 4 && r.ran('b') <= 4, `${r.ran('a')} ${r.ran('b')}`);
  assert.ok(r.n <= 12, `${r.n} steps`);
  assert.match(r.text, /PEFile/);
});

test('small variations with the same outcome end, too', async () => {
  const r = await run((n) => bash(`echo "=== same"; true ${n}`));
  assert.ok(r.n >= 10 && r.n <= 40, `${r.n} steps`);
  assert.match(r.text, /PEFile/);
});

test('a call that can never run is stopped as well', async () => {
  const r = await run(() => ({ calls: [{ name: 'NoSuchTool', args: {} }] }));
  assert.ok(r.n <= 10, `${r.n} steps`);
  assert.match(r.text, /PEFile/);
});

test('a model that finds its way out goes on normally', async () => {
  const r = await run((n, msgs) => (/Do not call it again/.test(toolResults(msgs).at(-1) ?? '') ? { text: 'Found another way.' } : bash('echo stuck')));
  assert.equal(r.text, 'Found another way.');
});

test('fixing and testing again and again is work, not a loop', async () => {
  const r = await run((n) => (n >= 24 ? { text: 'done' } : n % 2 ? bash('echo x >> tests; echo "1 test failed"') : { calls: [{ name: 'Write', args: { file_path: `f${n}.txt`, content: String(n) } }] }));
  assert.equal(r.text, 'done');
  assert.equal(r.ran('tests'), 12);
  const viaShell = await run((n) => (n >= 24 ? { text: 'done' } : n % 2 ? bash('echo x >> tests; echo "1 test failed"') : bash(`printf ${n} > f.txt`)));
  assert.equal(viaShell.text, 'done');
  assert.equal(viaShell.ran('tests'), 12);
});

test('waiting is allowed for longer', () => {
  const g = new LoopGuard();
  const wait = { name: 'Bash', input: { command: 'sleep 5; curl -s localhost:3000' }, readOnly: false };
  for (let k = 0; k < 12; k++) {
    assert.equal(g.hold(wait), null);
    assert.equal(g.ran(wait, 'not up yet', false), '');
  }
  assert.match(g.hold(wait) ?? '', /^Not run/);
});

test('a call that keeps bringing something new is never held back', () => {
  const g = new LoopGuard();
  const next = { name: 'mcp__book__next', input: {}, readOnly: true };
  for (let k = 0; k < 30; k++) {
    assert.equal(g.hold(next), null);
    g.ran(next, `page ${k}`, false);
  }
  assert.ok(!g.over);
});

test('what counts as the same', () => {
  assert.equal(callKey('Bash', { command: 'ls', description: 'a', timeout: 1 }), callKey('Bash', { description: 'b', command: 'ls ' }));
  assert.notEqual(callKey('Bash', { command: 'ls' }), callKey('Bash', { command: 'ls -a' }));
  assert.equal(plainResult('Build complete (1.31s)'), plainResult('Build complete (0.13s)'));
  assert.notEqual(plainResult('3 tests failed'), plainResult('2 tests failed'));
  const pair = (id: string, cmd: string, out: string) => [{ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'Bash', arguments: JSON.stringify({ command: cmd }) } }] }, { role: 'tool', tool_call_id: id, name: 'Bash', content: out }];
  const m: any[] = [{ role: 'user', content: 'go' }, ...pair('1', 'a', 'x'), ...pair('2', 'b', 'y'), ...pair('3', 'a', 'x'), ...pair('4', 'a', 'z')];
  assert.equal(dropRepeatedCalls(m), 1);
  assert.deepEqual(m.filter((x) => x.role === 'tool').map((x) => x.tool_call_id), ['2', '3', '4']);
});
