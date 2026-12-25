import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repairJson, resolveToolName, repairCall, stripLinePrefixes, looseFind, reindent, closestLines, announcesWork, looksLikeBrokenCall, assistOf } from '../engine/assist.ts';
import { builtinTools } from '../engine/tools/index.ts';
import { DEFAULT_CONFIG } from '../engine/config.ts';
import type { Config } from '../engine/config.ts';
import { startMock, toolResults } from './mock-server.ts';
import { Provider } from '../engine/provider.ts';
import { Agent } from '../engine/agent.ts';
import { Permissions } from '../engine/permissions.ts';

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-home-'));
const cfg: Config = { ...DEFAULT_CONFIG, webSearch: 'off' };
const TOOLS = builtinTools(cfg, []);
const call = (name: string, args: any) => ({ id: 'c1', type: 'function' as const, function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });

test('JSON the way small models write it', () => {
  assert.deepEqual(repairJson('{"a": 1}'), { a: 1 });
  assert.deepEqual(repairJson("{'file_path': 'a.js', 'replace_all': True}"), { file_path: 'a.js', replace_all: true });
  assert.deepEqual(repairJson('{file_path: "a.js", limit: 5,}'), { file_path: 'a.js', limit: 5 });
  assert.deepEqual(repairJson('```json\n{"command": "ls"}\n```'), { command: 'ls' });
  assert.deepEqual(repairJson('{"content": "line one\nline two\tend"}'), { content: 'line one\nline two\tend' });
  assert.deepEqual(repairJson('{"a": None, // note\n "b": [1, 2,]}'), { a: null, b: [1, 2] });
  assert.deepEqual(repairJson('{"command": "echo hi", "description": "say'), { command: 'echo hi', description: 'say' });
  assert.deepEqual(repairJson('"{\\"file_path\\": \\"x\\"}"'), { file_path: 'x' }, 'an object encoded as a string');
  assert.deepEqual(repairJson("{'msg': 'say \"hi\"'}"), { msg: 'say "hi"' });
  assert.deepEqual(repairJson('Sure: {"a": 2}'), { a: 2 });
  assert.equal(repairJson('not json at all'), undefined);
  // values that merely look like keywords stay as written
  assert.deepEqual(repairJson("{'text': 'True or None'}"), { text: 'True or None' });
});

test('tool names: exact, case, aliases and close spellings, never a guess between two tools', () => {
  const names = TOOLS.map((t) => t.name);
  assert.equal(resolveToolName('Read', names), 'Read');
  assert.equal(resolveToolName('read', names), 'Read');
  assert.equal(resolveToolName('read_file', names), 'Read');
  assert.equal(resolveToolName('functions.write_file', names), 'Write');
  assert.equal(resolveToolName('str_replace', names), 'Edit');
  assert.equal(resolveToolName('run_command', names), 'Bash');
  assert.equal(resolveToolName('list_dir', names), 'LS');
  assert.equal(resolveToolName('Grepp', names), 'Grep');
  assert.equal(resolveToolName('multi-edit', names), 'MultiEdit');
  assert.equal(resolveToolName('todo_write', names), 'TodoWrite');
  assert.equal(resolveToolName('deploy_to_prod', names), null);
  assert.equal(resolveToolName('WebSearch', names), null, 'an alias for a tool that is not offered is not used');
});

test('arguments: aliases, case, the one missing parameter, bare values, line numbers', () => {
  const r1: any = repairCall(call('read_file', { path: 'src/a.js' }), TOOLS);
  assert.deepEqual([r1.name, r1.input], ['Read', { file_path: 'src/a.js' }]);
  assert.ok(r1.notes.length >= 2);

  const r2: any = repairCall(call('Edit', { filePath: 'a.js', old: 'x', new: 'y' }), TOOLS);
  assert.deepEqual(r2.input, { file_path: 'a.js', old_string: 'x', new_string: 'y' });

  const r3: any = repairCall(call('Bash', '"ls -la"'), TOOLS);
  assert.deepEqual(r3.input, { command: 'ls -la' });

  const r4: any = repairCall(call('Write', { file_path: 'a.txt', the_text_to_write: 'hi' }), TOOLS);
  assert.deepEqual(r4.input, { file_path: 'a.txt', content: 'hi' });

  const r5: any = repairCall(call('Edit', { file_path: 'a.js', old_string: '    12\tconst a = 1;\n    13\tconst b = 2;', new_string: 'const a = 1;' }), TOOLS);
  assert.equal(r5.input.old_string, 'const a = 1;\nconst b = 2;');

  const r6: any = repairCall(call('tool_call', { name: 'Glob', arguments: { pattern: '**/*.ts' } }), TOOLS);
  assert.deepEqual([r6.name, r6.input], ['Glob', { pattern: '**/*.ts' }]);

  // real parameters are never renamed: Grep has its own "path"
  const r7: any = repairCall(call('Grep', { query: 'TODO', path: 'src' }), TOOLS);
  assert.deepEqual(r7.input, { pattern: 'TODO', path: 'src' });

  const bad: any = repairCall(call('Read', '[1, 2]'), TOOLS);
  assert.equal(bad.kind, 'bad-json');
  const unknown: any = repairCall(call('launch_rocket', {}), TOOLS);
  assert.equal(unknown.kind, 'unknown-tool');
  assert.match(unknown.error, /Available tools: .*Read/);
});

test('line-number stripping leaves real data alone', () => {
  assert.equal(stripLinePrefixes('1\tone\n2\ttwo'), 'one\ntwo');
  assert.equal(stripLinePrefixes('  7→ alpha\n  8→ beta'), ' alpha\n beta');
  assert.equal(stripLinePrefixes('2020: a year\n1999: another'), '2020: a year\n1999: another', 'numbers that do not count up are data');
  assert.equal(stripLinePrefixes('const x = 1;'), 'const x = 1;');
});

test('edits that miss by whitespace find the one right place, and re-indent', () => {
  const file = 'function a() {\n    if (x) {\n        return 1;\n    }\n}\n';
  const hit = looseFind(file, 'if (x) {\n    return 1;\n}');
  assert.ok(hit);
  assert.equal(hit!.text, '    if (x) {\n        return 1;\n    }');
  assert.equal(reindent(hit!.text, 'if (x) {\n    return 1;\n}', 'if (x) {\n    return 2;\n}'), '    if (x) {\n        return 2;\n    }');
  assert.equal(looseFind('a\nb\na\nb\n', 'a\nb'), null, 'two places: no guess');
  assert.equal(looseFind(file, 'nothing like this'), null);
  const near = closestLines(file, 'return 99;');
  assert.match(near!, /3\t        return 1;/);
});

test('announced work and unreadable calls are recognized; finished answers are not', () => {
  assert.ok(announcesWork("I found the bug. Let me fix the loop now:"));
  assert.ok(announcesWork("Now I'll update src/stats.js."));
  assert.ok(!announcesWork('The default port is 8417, set in src/server/config.js.'));
  assert.ok(!announcesWork('Fixed: the loop now starts at 0. Let me know if you want tests?'));
  assert.ok(!announcesWork('Done. I changed the loop to start at index 0.'));
  assert.ok(!announcesWork('Fixed the bug. Let me know if you have questions.'));
  const names = TOOLS.map((t) => t.name);
  assert.ok(looksLikeBrokenCall('<tool_call>{"name": "Read", "arguments": {"file_path": ', names));
  assert.ok(looksLikeBrokenCall('Read({"file_path": "a.js"})', names));
  assert.ok(!looksLikeBrokenCall('I read the file and the bug is in mean().', names));
});

test('assist settings: on by default, one switch turns all of it off', () => {
  assert.deepEqual(assistOf(DEFAULT_CONFIG), { enabled: true, repair: true, tune: true, lean: 'auto', planner: 'off' });
  assert.deepEqual(assistOf({ ...DEFAULT_CONFIG, assist: { enabled: false, planner: 'auto' } }), { enabled: false, repair: false, tune: false, lean: 'off', planner: 'off' });
  assert.equal(assistOf({ ...DEFAULT_CONFIG, assist: { repair: false } }).repair, false);
});

function agentWith(url: string, over: Partial<Config> = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-assist-'));
  const c: Config = { ...cfg, ...over };
  const provider = new Provider({ type: 'openai', url: url + '/v1', model: 'qwen3-30b' });
  let agent!: Agent;
  agent = new Agent({ config: c, provider, tools: builtinTools(c, []), cwd, projectRoot: cwd, mode: 'yolo', permissions: new Permissions(c, cwd, () => agent.cwd), skills: [], quiet: true });
  return { agent, cwd };
}

test('the agent runs repaired calls, edits without a prior Read, and fixes indentation misses', async () => {
  const script = (msgs: any[]) => {
    const n = toolResults(msgs).length;
    if (n === 0) return { calls: [{ name: 'edit_file', args: { path: 'a.py', old: 'if x:\n  return 1', new: 'if x:\n  return 2' } }] };
    return { text: `done: ${toolResults(msgs).at(-1)}` };
  };
  const mock = await startMock({ script });
  const { agent, cwd } = agentWith(mock.url);
  fs.writeFileSync(path.join(cwd, 'a.py'), 'def f(x):\n    if x:\n        return 1\n    return 0\n');
  const answer = await agent.send('change it');
  mock.close();
  assert.equal(fs.readFileSync(path.join(cwd, 'a.py'), 'utf8'), 'def f(x):\n    if x:\n        return 2\n    return 0\n');
  assert.match(answer, /matched ignoring whitespace/);
  assert.match(answer, /CruzCode corrected this call/);
  assert.deepEqual(agent.toolErrors, {});
  assert.ok(agent.repairs['tool name'] && agent.repairs['parameter name']);
  const asst: any = agent.messages.find((m: any) => m.tool_calls);
  assert.equal(asst.tool_calls[0].function.name, 'Edit', 'history keeps the corrected call');
});

test('with assist off the same call fails, as before', async () => {
  const script = (msgs: any[]) => (toolResults(msgs).length ? { text: 'gave up' } : { calls: [{ name: 'edit_file', args: { path: 'a.py', old: 'x', new: 'y' } }] });
  const mock = await startMock({ script });
  const { agent } = agentWith(mock.url, { assist: { enabled: false } });
  await agent.send('change it');
  mock.close();
  assert.equal(agent.toolErrors['unknown-tool'], 1);
});

test('a reply that announces work without a call gets one nudge, then the work happens', async () => {
  const script = (msgs: any[]) => {
    const last = msgs.at(-1);
    const n = toolResults(msgs).length;
    if (n === 0 && !(typeof last.content === 'string' && /did not call a tool/.test(last.content))) return { text: 'I see the problem. Let me write the file:' };
    if (n === 0) return { calls: [{ name: 'Write', args: { file_path: 'out.txt', content: 'ok\n' } }] };
    return { text: 'Wrote out.txt.' };
  };
  const mock = await startMock({ script });
  const { agent, cwd } = agentWith(mock.url);
  const answer = await agent.send('write ok to out.txt');
  mock.close();
  assert.equal(fs.readFileSync(path.join(cwd, 'out.txt'), 'utf8'), 'ok\n');
  assert.equal(answer, 'Wrote out.txt.');
  assert.equal(agent.repairs['nudged to continue'], 1);
});

test('missing arguments are asked for again, held to the schema', async () => {
  let structuredBody: any = null;
  const script = (msgs: any[], _p: boolean, body?: any) => {
    if (body?.response_format) {
      structuredBody = body;
      return { text: '{"file_path": "notes.txt", "content": "from the re-ask\\n"}' };
    }
    if (toolResults(msgs).length === 0) return { calls: [{ name: 'Write', args: { file_path: 'notes.txt' } }] };
    return { text: 'saved' };
  };
  const mock = await startMock({ script });
  const { agent, cwd } = agentWith(mock.url);
  await agent.send('save notes');
  mock.close();
  assert.equal(structuredBody?.response_format?.type, 'json_schema');
  assert.equal(fs.readFileSync(path.join(cwd, 'notes.txt'), 'utf8'), 'from the re-ask\n');
  assert.equal(agent.repairs['re-asked arguments'], 1);
});

function agentFor(url: string, model: string, over: Partial<Config> = {}, profile: any = {}, planner?: string) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-tune-'));
  const c: Config = { ...cfg, ...over };
  const provider = new Provider({ type: 'openai', url: url + '/v1', model, ...profile });
  const plan = planner ? new Provider({ type: 'openai', url: url + '/v1', model: planner }) : null;
  let agent!: Agent;
  agent = new Agent({ config: c, provider, tools: builtinTools(c, []), cwd, projectRoot: cwd, mode: 'yolo', permissions: new Permissions(c, cwd, () => agent.cwd), skills: [], quiet: true, planner: plan ? () => plan : undefined });
  return { agent, cwd };
}

test('family tuning: sampling and rules for the model, unless the connection sets its own', async () => {
  const mock = await startMock({ script: () => ({ text: 'hi' }) });
  await agentFor(mock.url, 'gemma-4-12b').agent.send('hello there');
  const r1 = mock.requests.at(-1);
  assert.equal(r1.temperature, 0.6);
  assert.equal(r1.top_p, 0.95);
  assert.match(r1.messages[0].content, /# Using tools\nUse tools through function calling only/);
  await agentFor(mock.url, 'gemma-4-12b', {}, { temperature: 0.1 }).agent.send('hello there');
  assert.equal(mock.requests.at(-1).temperature, 0.1, 'the connection setting wins');
  await agentFor(mock.url, 'gemma-4-12b', { assist: { tune: false } }).agent.send('hello there');
  assert.equal(mock.requests.at(-1).temperature, undefined);
  assert.doesNotMatch(mock.requests.at(-1).messages[0].content, /# Using tools/);
  mock.close();
});

test('lean mode: small models get fewer tools and trimmed old results; big models keep everything', async () => {
  const big = 'x'.repeat(5000);
  const script = (msgs: any[]) => {
    const n = toolResults(msgs).length;
    return n < 8 ? { calls: [{ name: 'Bash', args: { command: `printf '${big.slice(0, 10)}%.0s' $(seq 1 500); echo step ${n}` } }] } : { text: 'done' };
  };
  const mock = await startMock({ script });
  const small = agentFor(mock.url, 'gemma-4-12b');
  await small.agent.send('make noise');
  const smallTools = mock.requests.at(-1).tools.map((t: any) => t.function.name);
  assert.ok(!smallTools.includes('MultiEdit') && !smallTools.includes('Task'));
  const toolMsgs = mock.requests.at(-1).messages.filter((m: any) => m.role === 'tool');
  assert.equal(toolMsgs.length, 8);
  assert.match(toolMsgs[0].content, /older output shortened/);
  assert.doesNotMatch(toolMsgs.at(-1).content, /older output shortened/);
  mock.requests.length = 0;
  const large = agentFor(mock.url, 'qwen3-30b');
  await large.agent.send('make noise');
  const bigTools = mock.requests.at(-1).tools.map((t: any) => t.function.name);
  assert.ok(bigTools.includes('MultiEdit') && bigTools.includes('Task'));
  assert.doesNotMatch(JSON.stringify(mock.requests.at(-1).messages), /older output shortened/);
  mock.close();
});

test('planner: a stronger model writes the plan without tools, and the worker gets it', async () => {
  const script = (msgs: any[], _p: boolean, body?: any) => {
    if (body?.model === 'big-planner-70b') return { text: '1. Read src/a.js\n2. Fix the loop\n3. Run node src/a.js' };
    return { text: 'Done following the plan.' };
  };
  const mock = await startMock({ script });
  const { agent, cwd } = agentFor(mock.url, 'gemma-4-12b', {}, {}, 'big-planner-70b');
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'src', 'a.js'), '1');
  await agent.send('fix the loop in the code please');
  mock.close();
  const plannerReq = mock.requests.find((r) => r.model === 'big-planner-70b');
  assert.ok(plannerReq && !plannerReq.tools);
  assert.match(plannerReq.messages[1].content, /src\/a\.js/, 'the planner sees the file list');
  const workerReq = mock.requests.find((r) => r.model === 'gemma-4-12b');
  assert.match(workerReq.messages.at(-1).content, /<plan>\n1\. Read src\/a\.js/);
  assert.equal(agent.planner?.model, 'big-planner-70b');
});
