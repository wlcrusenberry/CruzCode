import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizePlan, waves, looksLikeTeamWork } from '../engine/team.ts';
import { startMock, toolResults } from './mock-server.ts';
import { Provider } from '../engine/provider.ts';
import { Agent } from '../engine/agent.ts';
import { Permissions } from '../engine/permissions.ts';
import { builtinTools } from '../engine/tools/index.ts';
import { DEFAULT_CONFIG } from '../engine/config.ts';
import type { Config } from '../engine/config.ts';
import { setSink } from '../engine/ui.ts';

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-team-home-'));

test('which requests are worth a team', () => {
  assert.ok(looksLikeTeamWork('Build a small website with a home page, an about page and a contact form with validation'));
  assert.ok(!looksLikeTeamWork('fix the typo'));
  assert.ok(!looksLikeTeamWork('How does the login flow work in this project, and where is the session stored?'));
});

test('plans are cleaned: unique files, known dependencies, a limit, no cycles', () => {
  const raw = {
    split: true,
    jobs: [
      { id: 'api', title: 'API', instructions: 'build the api', files: ['src/api.js', 'src/shared.js'] },
      { id: 'ui', title: 'UI', instructions: 'build the ui', files: ['src/ui.js', './src/shared.js'], dependsOn: ['api', 'ghost'] },
      { id: 'docs', title: 'Docs', instructions: 'docs', files: ['README.md'] },
      { id: 'more', title: 'More', instructions: 'more', files: ['x.js'] },
    ],
  };
  const jobs = normalizePlan(raw, 3)!;
  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs[1].files, ['src/ui.js'], 'a shared file stays with its first job');
  assert.deepEqual(jobs[1].dependsOn, ['api']);
  assert.deepEqual(waves(jobs)!.map((w) => w.map((j) => j.id)), [['api', 'docs'], ['ui']]);
  assert.equal(normalizePlan({ split: false, jobs: raw.jobs }, 3), null);
  assert.equal(normalizePlan({ split: true, jobs: [raw.jobs[0]] }, 3), null, 'one job is no team');
  const cyc = normalizePlan({ split: true, jobs: [{ id: 'a', title: 'a', instructions: 'a', files: [], dependsOn: ['b'] }, { id: 'b', title: 'b', instructions: 'b', files: [], dependsOn: ['a'] }] }, 3)!;
  assert.ok(waves(cyc), 'a cycle is broken so the jobs still run');
});

test('a team splits the task, works in parallel in its own files, and the main agent integrates', async () => {
  let active = 0;
  let maxActive = 0;
  const plan = {
    split: true,
    jobs: [
      { id: 'math', title: 'Math module', instructions: 'Create src/math.js exporting add(a,b).', files: ['src/math.js'] },
      { id: 'text', title: 'Text module', instructions: 'Create src/text.js exporting shout(s).', files: ['src/text.js'] },
    ],
  };
  const mock = await startMock({
    delayMs: 15,
    script: (msgs, _p, body) => {
      if (body?.response_format) return { text: JSON.stringify(plan) };
      const first = msgs.find((m: any) => m.role === 'user')?.content ?? '';
      const n = toolResults(msgs).length;
      if (/Your job: Math module/.test(first)) {
        if (n === 0) return { calls: [{ name: 'Write', args: { file_path: 'src/text.js', content: 'stolen' } }] };
        if (n === 1) return { calls: [{ name: 'Write', args: { file_path: 'src/math.js', content: 'exports.add = (a, b) => a + b;\n' } }] };
        return { text: 'Math done: src/math.js' };
      }
      if (/Your job: Text module/.test(first)) {
        if (n === 0) return { calls: [{ name: 'Write', args: { file_path: 'src/text.js', content: 'exports.shout = (s) => s.toUpperCase();\n' } }] };
        return { text: 'Text done: src/text.js' };
      }
      if (/<team-report>/.test(first)) return { text: 'Integrated both modules.' };
      return { text: 'single agent' };
    },
  });
  // count overlapping worker requests
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (...a: any[]) => {
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      return await (origFetch as any)(...a);
    } finally {
      setTimeout(() => active--, 30);
    }
  }) as any;
  const events: any[] = [];
  setSink((e: any) => events.push(e));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-team-'));
  const cfg: Config = { ...DEFAULT_CONFIG, webSearch: 'off' };
  const provider = new Provider({ type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' });
  let agent!: Agent;
  agent = new Agent({ config: cfg, provider, tools: builtinTools(cfg, []), cwd, projectRoot: cwd, mode: 'yolo', permissions: new Permissions(cfg, cwd, () => agent.cwd), skills: [], quiet: true, team: {} });
  try {
    const answer = await agent.send('Create two modules: a math module with add and a text module with shout, each in its own file');
    assert.equal(answer, 'Integrated both modules.');
  } finally {
    globalThis.fetch = origFetch;
    setSink(null as any);
    mock.close();
  }
  assert.equal(fs.readFileSync(path.join(cwd, 'src/math.js'), 'utf8'), 'exports.add = (a, b) => a + b;\n');
  assert.equal(fs.readFileSync(path.join(cwd, 'src/text.js'), 'utf8'), 'exports.shout = (s) => s.toUpperCase();\n', "a worker can't write another's file");
  assert.equal(agent.teamRuns, 1);
  assert.ok(maxActive >= 2, `workers overlapped (${maxActive})`);
  const main = agent.messages[0].content as string;
  assert.match(main, /<team-report>[\s\S]*Math module \(done\)[\s\S]*Text done/);
  const last = events.filter((e) => e.type === 'team').at(-1);
  assert.deepEqual(last.workers.map((w: any) => w.status), ['done', 'done']);
});

test('a task the coordinator does not split runs with one agent; team off skips the coordinator', async () => {
  const mock = await startMock({ script: (msgs, _p, body) => (body?.response_format ? { text: '{"split": false, "jobs": []}' } : { text: 'did it alone' }) });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-team-'));
  const make = (cfg: Config) => {
    const provider = new Provider({ type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' });
    let a!: Agent;
    a = new Agent({ config: cfg, provider, tools: builtinTools(cfg, []), cwd, projectRoot: cwd, mode: 'yolo', permissions: new Permissions(cfg, cwd, () => a.cwd), skills: [], quiet: true, team: {} });
    return a;
  };
  const a = make({ ...DEFAULT_CONFIG });
  assert.equal(await a.send('Add input validation to the signup form and update its error messages'), 'did it alone');
  assert.equal(a.teamRuns, 0);
  const n = mock.requests.length;
  const b = make({ ...DEFAULT_CONFIG, team: { mode: 'off' } });
  await b.send('Add input validation to the signup form and update its error messages');
  assert.ok(!mock.requests.slice(n).some((r) => r.response_format), 'no coordinator call when team mode is off');
  mock.close();
});

test('a maker with its checker is no team, and a checker waits for what it checks', () => {
  const make = (id: string, f: string) => ({ id, title: `Make ${f}`, instructions: `Make ${f}`, files: [f] });
  const check = { id: 'c', title: 'Verify', instructions: 'Check that sales.xlsx is right', files: [] };
  assert.equal(normalizePlan({ split: true, jobs: [make('a', 'sales.xlsx'), check] }, 6), null);
  const jobs = normalizePlan({ split: true, jobs: [make('a', 'sales.xlsx'), make('b', 'page.html'), check] }, 6)!;
  assert.deepEqual(jobs.find((j) => j.id === 'c')!.dependsOn, ['a']);
  assert.equal(waves(jobs)!.length, 2);
});
