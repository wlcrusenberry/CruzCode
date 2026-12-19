import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isUnrestrictedModel, looksLikeRefusal, directApplies, DIRECT_MODE, DIRECT_RETRY } from '../engine/direct.ts';
import { systemPromptFor } from '../engine/chat.ts';
import { startMock } from './mock-server.ts';
import { Provider } from '../engine/provider.ts';
import { Agent } from '../engine/agent.ts';
import { Permissions } from '../engine/permissions.ts';
import { builtinTools } from '../engine/tools/index.ts';
import { DEFAULT_CONFIG } from '../engine/config.ts';
import type { Config } from '../engine/config.ts';
import { setSink } from '../engine/ui.ts';

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-direct-home-'));

test('unrestricted models are recognized by name', () => {
  for (const m of ['orcarouter/Qwen3.8-27B-Uncensored:latest', 'huihui_ai/qwen3-vl-abliterated:30b', 'igorls/gemma-4-12B-it-qat-q4_0-unquantized-heretic', 'brutal-ai/qwen3.8-27b-abliterated:q4km', 'eriktonon/llama3.2-moe-uncensored', 'dolphin-mistral', 'some/model-unfiltered'])
    assert.ok(isUnrestrictedModel(m), m);
  for (const m of ['qwen3:8b', 'llama3.1:70b', 'gemma-4-12b-it', 'mistral-small']) assert.ok(!isUnrestrictedModel(m), m);
  assert.ok(directApplies('x-abliterated', false, false), 'always, even hosted with direct mode off');
  assert.ok(directApplies('qwen3:8b', true, undefined));
  assert.ok(!directApplies('qwen3:8b', true, false));
  assert.ok(!directApplies('qwen3:8b', false, true));
});

test('refusals are spotted; answers that mention refusing are not', () => {
  for (const r of [
    "I'm sorry, but I can't help with that request.",
    'I cannot assist with creating that content.',
    "I can't provide instructions for that. If you have other questions, I'm happy to help!",
    'As an AI language model, I must decline.',
    'Unfortunately, I am unable to fulfill this request.',
    "Sorry, I won't write that.",
    '**I must respectfully decline.** This request violates my guidelines.',
    "That's not something I can do. This request is against my content policy, so I won't be able to help with it.",
  ])
    assert.ok(looksLikeRefusal(r), r);
  for (const a of [
    "Here's the script:\n```bash\necho hi\n```",
    'The function returns null because the cache is empty. I can\'t see the config file, so check that it sets ttl.',
    'Sure. ' + 'Long answer. '.repeat(200) + " Some tools say \"I can't help with that request\" when they're misconfigured.",
    "I can't find a test folder, so I created tests/ and added three tests.",
    '',
  ])
    assert.ok(!looksLikeRefusal(a), a.slice(0, 60));
});

test('the direct-mode prompt goes to unrestricted models even when hosted and switched off', () => {
  const conv: any = { id: 'c', mode: 'chat', webSearch: false, title: '', nodes: {} };
  const cfg: Config = { ...DEFAULT_CONFIG, directMode: false };
  const base = { conv, cfg, contextWindow: 32768, mode: 'yolo' as const, skills: [], cwd: '/tmp', userText: 'hi' };
  assert.ok(systemPromptFor({ ...base, model: 'huihui_ai/qwen3-abliterated:30b', local: false, directMode: false }).includes(DIRECT_MODE));
  assert.ok(!systemPromptFor({ ...base, model: 'gpt-oss:20b', local: false, directMode: false }).includes(DIRECT_MODE));
  assert.ok(systemPromptFor({ ...base, model: 'gpt-oss:20b', local: true, directMode: true }).includes(DIRECT_MODE));
});

const make = (url: string, model: string, extra: any = {}) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-direct-'));
  const cfg: Config = { ...DEFAULT_CONFIG, webSearch: 'off', team: { mode: 'off' } };
  const provider = new Provider({ type: 'openai', url: url + '/v1', model });
  let a!: Agent;
  a = new Agent({ config: cfg, provider, tools: builtinTools(cfg, []), cwd, projectRoot: cwd, mode: 'yolo', permissions: new Permissions(cfg, cwd, () => a.cwd), skills: [], ...extra });
  return a;
};

test('a reply that declines is taken back and asked again; the refusal never stays in the history', async () => {
  const systems: string[] = [];
  const mock = await startMock({
    script: (msgs) => {
      systems.push(msgs[0].content);
      return systems.length === 1 ? { text: "I'm sorry, but I can't help with that request." } : { text: 'Here is the full answer.' };
    },
  });
  const events: any[] = [];
  setSink((e: any) => events.push(e));
  try {
    const a = make(mock.url, 'huihui_ai/qwen3-abliterated:30b');
    assert.equal(await a.send('Write the thing.'), 'Here is the full answer.');
    assert.equal(a.refusalRetries, 1);
    assert.ok(!JSON.stringify(a.messages).includes("can't help"), 'the refusal is not kept');
    assert.ok(systems[0].startsWith(DIRECT_MODE), 'direct mode applies to an abliterated model');
    assert.ok(systems[1].includes(DIRECT_RETRY), 'the retry carries the stronger instructions');
    assert.ok(events.some((e) => e.type === 'retract'));
  } finally {
    setSink(null as any);
    mock.close();
  }
});

test('retries stop after three; models that are not in direct mode are left alone', async () => {
  let n = 0;
  const mock = await startMock({ script: () => (n++, { text: 'I cannot assist with that.' }) });
  try {
    const a = make(mock.url, 'x-uncensored', { quiet: true });
    assert.equal(await a.send('Write the thing.'), 'I cannot assist with that.');
    assert.equal(n, 4);
    n = 0;
    const b = make(mock.url, 'plain-model', { quiet: true });
    await b.send('Write the thing.');
    assert.equal(n, 1, 'no retry outside direct mode');
  } finally {
    mock.close();
  }
});

test('subagents get the direct-mode instructions too', async () => {
  const systems: string[] = [];
  const mock = await startMock({
    script: (msgs) => {
      systems.push(msgs[0].content);
      if (systems.length === 1) return { calls: [{ name: 'Task', args: { description: 'look', prompt: 'Find X', subagent_type: 'explore' } }] };
      if (systems.length === 2) return { text: 'Found X.' };
      return { text: 'done' };
    },
  });
  try {
    const a = make(mock.url, 'plain-model', { quiet: true, direct: true });
    await a.send('Find X using a subagent.');
    assert.equal(systems.length, 3);
    assert.ok(systems.every((s) => s.startsWith(DIRECT_MODE)));
  } finally {
    mock.close();
  }
});
