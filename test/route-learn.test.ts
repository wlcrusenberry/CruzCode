// Auto records how each reply turned out: a finished reply counts for the model, a regenerate counts against it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-rl-home-');
process.env.CRUZ_DATA = tmp('cruz-rl-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-rl-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';

test('Auto learns from finished and regenerated replies', async () => {
  const mock = await startMock({ script: () => ({ text: 'Sure, here you go.' }) });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const idle = async () => {
    for (let i = 0; i < 200; i++) {
      if (!(await call('/api/state')).json.running.length) return;
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    await call('/api/config', { profiles: { P: { type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' } }, activeProfile: 'P', autoRoute: true });
    await call('/api/connect', { type: 'openai', url: mock.url + '/v1' });
    const id = (await call('/api/conversations', { mode: 'chat' })).json.conv.id;
    assert.equal((await call('/api/send', { conv: id, text: 'what is the capital of France' })).status, 200);
    await idle();
    let stats = (await call('/api/route-stats')).json.stats;
    const key = Object.keys(stats)[0];
    assert.ok(key, 'an outcome was recorded');
    assert.equal(stats[key].ok, 1);
    const c = (await call(`/api/conversations/${id}`)).json.conv;
    assert.equal(c.nodes[c.current].routeKind, key.split('|')[0]);
    assert.equal((await call('/api/send', { conv: id, regenerate: c.current })).status, 200);
    await idle();
    stats = (await call('/api/route-stats')).json.stats;
    assert.equal(stats[key].fail, 1);
    assert.equal(stats[key].ok, 2);
    await call('/api/route-stats/reset', {});
    assert.deepEqual((await call('/api/route-stats')).json.stats, {});
  } finally {
    srv.close();
    mock.close();
  }
});
