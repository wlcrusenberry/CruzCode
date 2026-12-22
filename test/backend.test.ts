// Saved data: the description's checks, CruzCode's own access rules, and the stranger test against a real PocketBase
// (downloaded and checked once; skipped with a note when there is no internet).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-be-'));
process.env.CRUZ_TOOLS ??= path.join(os.tmpdir(), 'cruz-test-tools');
const B = await import('../engine/backend.ts');
const { ensureTool } = await import('../engine/toolchain.ts');
const { scaffoldApp } = await import('../engine/appbuild.ts');

let online = true;
before(async () => {
  await ensureTool('pocketbase').catch((e) => {
    if (!/internet connection/.test(e.message)) throw e;
    online = false;
  });
});
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-be-app-'));
after(() => B.closeAllData());
const plan = (collections: any) => {
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'collections.json'), JSON.stringify({ collections }));
};
const text = { name: 'title', type: 'text', required: true };
const ALL = [
  { name: 'lists', who: 'only-me', fields: [text] },
  { name: 'tasks', who: 'only-me', fields: [text, { name: 'done', type: 'bool', required: true }, { name: 'list', type: 'link', to: 'lists', required: true }] },
  { name: 'posts', who: 'everyone', fields: [text, { name: 'kind', type: 'select', options: ['a', 'b'] }] },
  { name: 'events', who: 'signed-in', fields: [text, { name: 'day', type: 'date' }, { name: 'extra', type: 'json' }] },
  { name: 'shopping', who: 'team', fields: [text, { name: 'n', type: 'number' }] },
  { name: 'messages', who: 'inbox', fields: [{ name: 'email', type: 'email', required: true }, { name: 'site', type: 'url' }] },
] as any;

test('mistakes in the description are explained', () => {
  plan([{ name: 'My Tasks', who: 'admins', fields: [{ name: 'id', type: 'string' }, { name: 'k', type: 'select' }, { name: 'l', type: 'link', to: 'nope' }] }]);
  const { collections, problems } = B.readPlan(root);
  assert.equal(collections.length, 0);
  assert.equal(problems.length, 6, problems.join('\n'));
  plan([{ name: 'users', who: 'only-me', fields: [text] }]);
  assert.match(B.readPlan(root).problems.join(), /accounts are built in/);
});

test('the rules CruzCode writes keep strangers out, for every choice', async (t) => {
  if (!online) return t.skip('no internet');
  assert.deepEqual(await B.strangerTest(ALL), []);
});

test('the stranger test catches mistakes', async (t) => {
  if (!online) return t.skip('no internet');
  const one = [ALL[0]];
  const signed = '@request.auth.id != ""';
  const plants: Record<string, any> = {
    'open reads': { listRule: '', viewRule: '' },
    'open single read': { viewRule: '' },
    'any member reads': { listRule: signed, viewRule: signed },
    'anyone changes': { updateRule: '' },
    'any member deletes': { deleteRule: signed },
    'no owner check': { createRule: signed },
    'owner can change': { updateRule: 'owner = @request.auth.id' },
    'locked out': { listRule: null, viewRule: null },
  };
  const found = await Promise.all(Object.values(plants).map((p) => B.strangerTest(one, (c) => c.map((x: any) => ({ ...x, ...p })))));
  Object.keys(plants).forEach((k, i) => assert.ok(found[i].length, `missed: ${k}`));
});

test('the project database runs, keeps data through a change of plan, and the published form gives the same rules', async (t) => {
  if (!online) return t.skip('no internet');
  scaffoldApp(root, 'web', 'Lists');
  plan([ALL[0]]);
  assert.equal((await B.dataCheck(root))?.output, '');
  assert.ok(fs.existsSync(path.join(root, 'src/lib/data.js')) && fs.existsSync(path.join(root, 'src/lib/dataPlace.js')));
  const { port } = await B.openData(root);
  const api = async (m: string, p: string, body?: any, token?: string) => (await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'content-type': 'application/json', ...(token ? { authorization: token } : {}) }, body: body && JSON.stringify(body) })).json() as any;
  await api('POST', '/api/collections/users/records', { email: 'a@example.test', password: 'longenough1', passwordConfirm: 'longenough1' });
  const me = await api('POST', '/api/collections/users/auth-with-password', { identity: 'a@example.test', password: 'longenough1' });
  await api('POST', '/api/collections/lists/records', { title: 'Milk', owner: me.record.id }, me.token);
  plan([{ ...ALL[0], who: 'everyone', fields: [text, { name: 'color', type: 'text' }] }, ALL[2]]);
  await B.openData(root);
  const seen = await api('GET', '/api/collections/lists/records');
  assert.equal(seen.items[0].title, 'Milk');
  assert.deepEqual((await B.dataSummary(root)).map((x) => [x.name, x.count]), [['lists', 1], ['posts', 0]]);
  B.setWho(root, 'lists', 'only-me');
  await B.openData(root);
  assert.equal((await api('GET', '/api/collections/lists/records')).items.length, 0);

  // published: a fresh PocketBase that only gets the migration file
  const live = await published();
  const { dir } = live;
  await live.publish();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'd', 'data.db'), { readOnly: true });
  const row: any = db.prepare('select listRule from _collections where name = ?').get('lists');
  assert.equal(row.listRule, 'owner = @request.auth.id');
  assert.equal((db.prepare('select viewRule from _collections where name = ?').get('users') as any).viewRule, 'id = @request.auth.id');
  db.close();
});

/** A stand-in for the server on Fly.io: keeps its data, and gets one new migration file per publish. */
async function published() {
  const { runTool, toolEnv } = await import('../engine/toolchain.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-be-pub-'));
  const bin = await ensureTool('pocketbase');
  const mig = path.join(dir, 'm');
  const publish = async () => {
    fs.rmSync(mig, { recursive: true, force: true });
    fs.mkdirSync(mig);
    const f = B.migrationFor(root);
    fs.writeFileSync(path.join(mig, f.name), f.body);
    const r = await runTool(bin, ['migrate', 'up', '--dir', path.join(dir, 'd'), '--migrationsDir', mig], { cwd: dir, env: toolEnv({ CRUZ_OWNER_KEY: 'owner-password-1' }) });
    assert.ok(r.ok && /Applied \d+_cruzcode/.test(r.output), r.output.slice(-800));
  };
  /** Run it for a moment, as the live site. */
  const serve = async <T>(job: (url: string) => Promise<T>): Promise<T> => {
    // one the system says is free: a random one may be taken
    const port = await new Promise<number>((ok) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => ok(p)); });
    });
    const child = spawn(bin, ['serve', '--http', `127.0.0.1:${port}`, '--dir', path.join(dir, 'd'), '--migrationsDir', mig, '--automigrate=0'], { cwd: dir, stdio: 'ignore' });
    const gone = new Promise((ok) => child.on('exit', ok));
    try {
      for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 50));
      return await job(`http://127.0.0.1:${port}`);
    } finally {
      child.kill('SIGKILL');
      await gone;
    }
  };
  return { dir, publish, serve };
}

test('publishing over live data: going back to private really is private, and dropped or retyped fields don\'t block saving', async (t) => {
  if (!online) return t.skip('no internet');
  const live = await published();
  const KEY = 'owner-password-1';
  const lists = (who: string, fields: any[]) => [{ name: 'lists', who, fields }];
  const amount = (type: string) => ({ name: 'amount', type, required: type === 'text' });
  const send = async (url: string, p: string, body: any, token = '') => {
    const r = await fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', authorization: token }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  plan(lists('only-me', [text, amount('text'), { name: 'category', type: 'text', required: true }]));
  await B.openData(root);
  await live.publish();
  plan([...lists('everyone', [text, amount('text'), { name: 'category', type: 'text', required: true }]), { name: 'extra', who: 'everyone', fields: [text] }]);
  await B.openData(root);
  await live.publish();
  const me = await live.serve(async (url) => {
    assert.deepEqual(await B.liveLeaks(root, url, KEY), []);
    await send(url, '/api/collections/users/records', { email: 'a@example.test', password: 'longenough1', passwordConfirm: 'longenough1' });
    const a = (await send(url, '/api/collections/users/auth-with-password', { identity: 'a@example.test', password: 'longenough1' })).body;
    assert.equal((await send(url, '/api/collections/lists/records', { title: 'Milk', amount: 'two', category: 'x', owner: a.record.id }, a.token)).status, 200);
    assert.equal((await B.liveRows(root, url, KEY, 'lists'))[0].title, 'Milk');
    return a;
  });
  // back to the first choice, one field gone, one now a number, one collection gone
  plan(lists('only-me', [text, amount('number')]));
  assert.equal((await B.dataCheck(root))?.output, '', 'the database here takes the change too');
  await live.serve(async (url) => assert.deepEqual((await B.liveLeaks(root, url, KEY)).sort(), ['extra', 'lists'], 'rules that are not the chosen ones are noticed'));
  await live.publish();
  await live.serve(async (url) => {
    assert.deepEqual(await B.liveLeaks(root, url, KEY), []);
    assert.equal(((await (await fetch(`${url}/api/collections/lists/records`)).json()) as any).items.length, 0, 'strangers see nothing');
    assert.notEqual((await fetch(`${url}/api/collections/extra/records`)).status, 200, 'data the app no longer has is locked');
    const r = await send(url, '/api/collections/lists/records', { title: 'Tea', amount: 3, owner: me.record.id }, me.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.amount, 3);
    assert.ok(!('category' in r.body), 'the dropped field is hidden');
    assert.deepEqual(await B.liveSummary(root, url, KEY), [{ name: 'lists', count: 2 }]);
  });
  await assert.rejects(live.serve((url) => B.liveRows(root, url, 'wrong', 'lists')), /couldn’t open the published/);
});

test('the preview and a check asking for the data at the same moment both succeed', async (t) => {
  if (!online) return t.skip('no internet');
  const r2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-be-two-'));
  scaffoldApp(r2, 'web', 'Two');
  fs.mkdirSync(path.join(r2, 'data'), { recursive: true });
  fs.writeFileSync(path.join(r2, 'data', 'collections.json'), JSON.stringify({ collections: [ALL[0]] }));
  const all = await Promise.all([B.openData(r2), B.openData(r2), B.openData(r2)]);
  assert.equal(new Set(all.map((x) => x.port)).size, 1);
});
