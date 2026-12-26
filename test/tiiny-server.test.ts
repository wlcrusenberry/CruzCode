// The Tiiny routes on the real server: the key never leaves the engine, phones can only look, and a chat with a model
// that isn't loaded gets a clear answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FAKE_KEY, startFakeTiiny } from './fake-tiiny.ts';

const tmp = (n: string) => fs.mkdtempSync(path.join(os.tmpdir(), `cruz-tiiny-${n}-`));
const HOME = tmp('home');
const DATA = tmp('data');
Object.assign(process.env, { CRUZ_HOME: HOME, CRUZ_DATA: DATA, CRUZ_PROJECTS_DIR: tmp('p'), CRUZ_VAULT: 'file', CRUZ_GUI_TOKEN: 't', CRUZ_GUI_PORT: '0', CRUZ_NO_AUTO_MODEL_CHECK: '1' });
const Q30 = 'Qwen/Qwen3-30B-A3B';
const TINY = 'acme/tiny-chat';
const everything: string[] = []; // every byte the window gets

test('Tiiny routes', async (t) => {
  const f = await startFakeTiiny();
  f.install(Q30), f.install(TINY, { need_update: true });
  f.load(Q30);
  const { startGuiServer } = await import('../engine/server.ts');
  const { tiinyApi } = await import('../engine/tiinyapi.ts');
  const srv: any = await startGuiServer({});
  const at = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(at + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-cruz-token': 't' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    everything.push(text);
    return { status: r.status, ...(text ? JSON.parse(text) : {}) };
  };
  const events = await fetch(`${at}/events?token=t`);
  void (async () => {
    for await (const c of events.body as any) everything.push(Buffer.from(c).toString());
  })().catch(() => {});

  await t.test('test connection: works, and names each failure; a saved key only goes to its own address', async () => {
    const good = await call('/api/tiiny/test', { url: f.url.replace('http://', '') + '/', apiKey: FAKE_KEY });
    assert.equal(good.ok, true);
    assert.match(good.message, /1 model is loaded/);
    assert.equal(f.requests.at(-1)!.path, '/api/v1/models/running');
    assert.equal((await call('/api/tiiny/test', { url: f.url, apiKey: 'nope-nope' })).kind, 'key');
    await call('/api/config', { profiles: { 'My Tiiny': { type: 'tiiny', url: f.url, apiKey: FAKE_KEY, model: 'auto' } }, activeProfile: 'My Tiiny' });
    assert.equal((await call('/api/tiiny/test', { url: f.url, apiKey: '••••-key', name: 'My Tiiny' })).ok, true);
    const other = await startFakeTiiny();
    assert.match((await call('/api/tiiny/test', { url: other.url, apiKey: '••••-key', name: 'My Tiiny' })).error, /address changed/);
    assert.equal(other.requests.length, 0);
    other.close();
  });

  await t.test('updates: the Tiiny and its models, only by reading', async () => {
    const n = f.requests.length;
    let [u] = (await call('/api/tiiny/updates')).updates;
    assert.deepEqual([u.profile, u.system.current, u.system.available, u.system.notes, u.models.map((m: any) => m.id)], ['My Tiiny', '0.1.64', false, undefined, [TINY]]);
    f.sw.system = '0.1.65';
    [u] = (await call('/api/tiiny/updates?profile=My%20Tiiny')).updates;
    assert.deepEqual([u.system.available, u.system.latest, u.system.subtitle], [true, '0.1.65', 'Service v0.1.65']);
    assert.equal(u.system.notes, 'Important: see Tiiny Help (https://help.tiiny.ai/#/updates).\n• Faster: <b>loads</b> models sooner.');
    Object.assign(f.sw, { system: '', updateServer: false });
    assert.equal((await call('/api/tiiny/updates')).updates[0].system.offline, true, 'not called up to date when it can’t know');
    f.sw.system = 'old';
    [u] = (await call('/api/tiiny/updates')).updates;
    assert.match(u.error, /from version 0\.1\.60 on/);
    f.sw.locked = true;
    assert.match((await call('/api/tiiny/updates')).updates[0].error, /locked/);
    Object.assign(f.sw, { system: '', updateServer: true, locked: false });
    assert.ok(f.requests.slice(n).every((r) => r.method === 'GET'));
  });

  await t.test('state, store and icon through the engine', async () => {
    const s = await call('/api/tiiny/state');
    assert.deepEqual([s.ok, s.profile, s.npuUsed, s.device.length], [true, 'My Tiiny', 60, 2]);
    assert.equal((await call('/api/tiiny/store')).models.length, 12);
    const icon = await fetch(`${at}/api/tiiny/icon?profile=My%20Tiiny&id=${encodeURIComponent(Q30)}&token=t`);
    assert.equal(icon.headers.get('content-type'), 'image/png');
    assert.equal((await call('/api/tiiny/icon?id=..%2Fx')).kind, 'refused');
    f.sw.storeDown = true;
    assert.equal((await call('/api/tiiny/store?fresh=1')).ok, false);
    assert.equal((await call('/api/tiiny/state')).ok, true, 'installed models still work');
    f.sw.storeDown = false;
    f.sw.locked = true;
    assert.equal((await call('/api/tiiny/state')).kind, 'locked');
    f.sw.locked = false;
  });

  await t.test('delete and update need the user’s confirmation', async () => {
    const n = f.changes().length;
    assert.match((await call('/api/tiiny/delete', { id: TINY })).error, /confirmation/);
    assert.match((await call('/api/tiiny/update', { id: TINY })).error, /confirmation/);
    assert.equal((await call('/api/tiiny/delete', { id: '../x', confirmed: true })).kind, 'refused');
    assert.equal(f.changes().length, n);
  });

  await t.test('a model that isn’t loaded, with loading by itself off: a clear message with the model to load', async () => {
    await call('/api/config', { tiinyAutoLoad: false });
    const r = await call('/api/send', { text: 'hello', profile: 'My Tiiny', model: TINY });
    assert.ok(r.conv, JSON.stringify(r));
    let node: any;
    for (let i = 0; i < 200 && !node?.error; i++) {
      await new Promise((x) => setTimeout(x, 25));
      node = Object.values<any>((await call(`/api/conversations/${r.conv}`)).conv.nodes).find((x) => x.role === 'assistant');
    }
    assert.match(node.error, /isn’t loaded on your Tiiny/);
    assert.deepEqual(node.blocks.find((b: any) => b.t === 'error').load, { profile: 'My Tiiny', model: TINY });
    assert.ok(!f.changes().some((c) => c.includes('launch')), 'nothing was loaded by itself');
    await call('/api/config', { tiinyAutoLoad: true });
  });

  await t.test('suggestions look only, and never change anything', async () => {
    const n = f.changes().length;
    const s = await call('/api/tiiny/suggest', { text: 'draw a cat in a spacesuit', mode: 'chat', profile: 'My Tiiny', model: '@auto' });
    assert.deepEqual([s.suggestion.action, s.suggestion.id], ['download', 'Qwen/Qwen-Image-2.1']);
    assert.equal((await call('/api/tiiny/suggest', { text: 'hello', mode: 'chat', profile: 'My Tiiny', model: '@auto' })).suggestion, null);
    assert.equal(f.changes().length, n);
  });

  await t.test('a paired phone can look but not change', async () => {
    const api = tiinyApi({ dataDir: tmp('phone'), profiles: () => ({ T: { type: 'tiiny', url: f.url, apiKey: FAKE_KEY } }), activeProfile: () => 'T', models: () => [], inUse: () => [], attachments: () => [], refresh: () => {}, broadcast: () => {}, log: () => {} });
    const q = new URLSearchParams();
    const n = f.changes().length;
    for (const a of ['load', 'load-cancel', 'unload', 'unload-all', 'download', 'pause', 'resume', 'cancel', 'delete', 'update', 'queue-remove', 'queue-resume', 'queue-clear', 'forget-lost', 'select', 'test'])
      assert.equal((await api.handle('POST', a, q, async () => ({ id: TINY, confirmed: true }), true)).code, 403, a);
    assert.equal((await api.handle('GET', 'state', q, async () => ({}), true)).body.ok, true);
    assert.equal((await api.handle('GET', 'store', q, async () => ({}), true)).body.ok, true);
    assert.equal(f.changes().length, n);
    api.close();
  });

  await t.test('the key is in no answer, event, log or file but the config', async () => {
    f.sw.html = false;
    await call('/api/config');
    await call('/api/diagnostics');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(everything.length > 15 && !everything.join('\n').includes(FAKE_KEY));
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    for (const file of walk(DATA)) assert.ok(!fs.readFileSync(file).includes(FAKE_KEY), file);
    assert.ok(!f.requests.some((r) => r.path.includes(FAKE_KEY)), 'never in an address');
    assert.ok(f.requests.filter((r) => r.path.endsWith('/icon')).every((r) => !r.auth));
  });
  srv.close();
  f.close();
  setTimeout(() => process.exit(), 200).unref();
});
