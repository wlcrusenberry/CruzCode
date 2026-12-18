// Things that used to be able to crash the engine or lose data: damaged files on disk, malformed requests, two
// messages sent at once, and platform helpers. Each must end in an error message, never a dead engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const HOME_DIR = tmp('cruz-rob-home-');
process.env.CRUZ_HOME = HOME_DIR;
process.env.CRUZ_DATA = tmp('cruz-rob-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-rob-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';

test('a corrupt config.json is backed up, not silently overwritten', async () => {
  const { loadGlobalConfig } = await import('../engine/config.ts');
  const file = path.join(HOME_DIR, 'config.json');
  fs.writeFileSync(file, '{ "profiles": { "Pocket": { "url": "http://x" } ');
  const err = console.error;
  console.error = () => {};
  try {
    assert.equal(loadGlobalConfig(), undefined);
  } finally {
    console.error = err;
  }
  const backups = fs.readdirSync(HOME_DIR).filter((f) => f.startsWith('config.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.match(fs.readFileSync(path.join(HOME_DIR, backups[0]), 'utf8'), /Pocket/);
  assert.equal(fs.existsSync(file), false);
});

test('config normalization drops broken profiles and fixes bad values', async () => {
  const { normalizeConfig, endpointOf } = await import('../engine/config.ts');
  const c = normalizeConfig({ activeProfile: 'Gone', profiles: { Bad: { type: 'openai' }, Null: null, Good: { type: 'weird', url: 'host:1234/v1' } }, maxTurns: 'lots', permissions: 'x' });
  assert.deepEqual(Object.keys(c.profiles), ['Good']);
  assert.equal(c.profiles.Good.type, 'openai');
  assert.equal(c.activeProfile, 'Good');
  assert.equal(c.maxTurns, 200);
  assert.equal(c.permissions, undefined);
  assert.equal(normalizeConfig(null).activeProfile, '');
  assert.doesNotThrow(() => endpointOf({} as any));
});

test('damaged conversation files load repaired; a parent cycle does not hang', async () => {
  const store = await import('../engine/store.ts');
  const dir = path.join(process.env.CRUZ_DATA!, 'conversations');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'c_cycle.json'), JSON.stringify({ id: 'c_cycle', title: 7, nodes: { a: { id: 'a', role: 'user', parent: 'b', content: 'hi' }, b: { id: 'b', role: 'assistant', parent: 'a' }, z: 'junk' }, current: 'missing' }));
  fs.writeFileSync(path.join(dir, 'c_nonodes.json'), JSON.stringify({ id: 'c_nonodes' }));
  fs.writeFileSync(path.join(dir, 'c_garbage.json'), 'not json');
  const c = store.getConversation('c_cycle')!;
  assert.ok(c);
  assert.equal(typeof c.title, 'string');
  assert.ok(c.nodes[c.current!]);
  assert.equal(c.nodes.z, undefined);
  assert.ok(store.pathTo(c, 'a').length <= 2);
  assert.deepEqual(store.getConversation('c_nonodes')!.nodes, {});
  assert.equal(store.getConversation('c_garbage'), undefined);
  assert.equal(store.getConversation('../../etc/passwd'), undefined);
  assert.ok(Array.isArray(store.listConversations()));
});

test('platform helpers run commands and find programs', async () => {
  const { shellFor, which } = await import('../engine/platform.ts');
  const { spawnSync } = await import('node:child_process');
  const sh = shellFor('echo cruz-ok');
  const r = spawnSync(sh.file, sh.args, { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'cruz-ok');
  assert.ok(which('node'));
  assert.equal(which('definitely-not-a-program-cruz'), null);
  assert.equal(which('bad name; rm -rf /'), null);
});

test('malformed requests get errors and the engine keeps serving; two sends at once never both start', async () => {
  const mock = await startMock({ script: () => ({ text: 'Fine.' }) });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const raw = (p: string, body?: string, extra: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request(base + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json', ...extra } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      });
      req.on('error', reject);
      req.end(body);
    });
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    assert.equal(await raw('/%E0%A4%A'), 400); // a malformed %-escape once crashed the engine
    assert.equal(await raw('/p/x/%E0'), 401);
    assert.equal(await raw('/api/send', '{not json'), 400);
    assert.equal(await raw('/api/conversations/..%2F..%2Fx'), 404);
    assert.equal(await raw('/api/attachment?id=nope'), 404);
    assert.equal((await call('/api/state')).status, 200); // still alive

    await call('/api/config', { profiles: { Pocket: { type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' } }, activeProfile: 'Pocket' });
    const id = (await call('/api/conversations', { mode: 'chat' })).json.conv.id;
    const [a, b] = await Promise.all([call('/api/send', { conv: id, text: 'one' }), call('/api/send', { conv: id, text: 'two' })]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409], JSON.stringify([a.json, b.json]));

    // the turn finishes and the next message is accepted
    for (let i = 0; i < 100; i++) {
      const st = await call('/api/send', { conv: id, text: 'three' });
      if (st.status === 200) break;
      assert.equal(st.status, 409);
      await new Promise((r) => setTimeout(r, 100));
      assert.ok(i < 99, 'the first turn never ended');
    }
  } finally {
    srv.close();
    mock.close();
  }
});

test('the log masks secrets and rotates', async () => {
  const { redact, startLog, log, tailLog, logFile } = await import('../engine/log.ts');
  assert.equal(redact('key sk-abcdef1234567890 and ghp_ABCDEFGH12345678'), 'key sk-•••• and ghp_••••');
  assert.match(redact('Authorization: Bearer abc123def456'), /Bearer ••••/);
  assert.match(redact('"apiKey":"supersecretvalue"'), /"apiKey":"••••"/);
  assert.match(redact('http://h/x?token=abcdef&x=1'), /token=••••&x=1/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-log-'));
  const err = console.error;
  startLog(dir);
  console.error = err; // keep test output clean; log() still writes
  for (let i = 0; i < 2200; i++) log('info', 'x'.repeat(1000) + ` line ${i} sk-shouldnotappear123`);
  assert.ok(fs.existsSync(logFile() + '.1'), 'rotated');
  assert.ok(fs.statSync(logFile()).size <= 2_100_000);
  const tail = tailLog(10);
  assert.match(tail, /line 2199/);
  assert.doesNotMatch(tail, /shouldnotappear/);
});
