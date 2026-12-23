// Admin mode: the password (and the wait after wrong tries), only an unlocked window changes text, text is kept and cleaned,
// a full reset can be undone from Recently Deleted, and nothing in the code gives the password away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-adm-home-');
process.env.CRUZ_DATA = tmp('cruz-adm-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-adm-proj-');
process.env.CRUZ_VAULT = 'file';
process.env.CRUZ_GUI_TOKEN = 'test-token';

test('admin mode', async () => {
  const { hashPassword, unlock, changeTexts, setRules } = await import('../engine/admin.ts');
  // a new install: the settings folder isn't there yet
  for (const save of [() => changeTexts({ Search: 'Find' }), () => setRules({ erase: true })]) {
    fs.rmSync(process.env.CRUZ_HOME!, { recursive: true, force: true });
    save();
  }
  changeTexts({ Search: null });
  setRules({ erase: false });
  const salt = crypto.randomBytes(16);
  process.env.CRUZ_ADMIN_HASH = `${salt.toString('hex')}:${(await hashPassword('open sesame', salt)).toString('hex')}`;
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  let admin: string | undefined;
  const call = async (p: string, b?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json', ...(admin ? { 'x-cruz-admin': admin } : {}) }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const file = path.join(process.env.CRUZ_HOME!, 'ui-text.json');
  try {
    // locked: nothing changes, with no key, a made-up key or an empty one
    for (const key of [undefined, '', 'x'.repeat(48)]) {
      admin = key;
      for (const p of ['/api/admin', '/api/admin/rules', '/api/admin/password']) assert.equal((await call(p, p === '/api/admin' ? undefined : {})).status, 403);
      assert.equal((await call('/api/admin/texts', { set: { Settings: 'Options' } })).status, 403);
      assert.equal((await call('/api/admin/reset', {})).status, 403);
    }
    assert.equal((await call('/api/admin/unlock', { password: 'nope' })).status, 401);
    assert.equal((await call('/api/admin/unlock', {})).status, 401);
    const { json } = await call('/api/admin/unlock', { password: 'open sesame' });
    const key = (admin = json.key);
    assert.match(key, /^[0-9a-f]{48}$/);

    const r = await call('/api/admin/texts', { set: { Settings: 'Options', 'New chat': '<b>Hi</b>', __proto__x: 'fine' } });
    assert.equal(r.json.texts.Settings, 'Options');
    assert.equal((await call('/api/state')).json.texts['New chat'], '<b>Hi</b>');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).Settings, 'Options');
    // put one back; the same words are no change; what can't be text is refused
    await call('/api/admin/texts', { set: { Settings: null, Search: 'Search' } });
    assert.deepEqual(Object.keys((await call('/api/state')).json.texts), ['New chat', '__proto__x']);
    for (const set of [{ a: 5 }, { ' ': 'x' }, { a: 'x'.repeat(6000) }, null, []]) assert.equal((await call('/api/admin/texts', { set })).status, 400);

    // all back, and undone from Recently Deleted; a change made in between stays
    const reset = await call('/api/admin/reset', {});
    assert.deepEqual((await call('/api/state')).json.texts, {});
    await call('/api/admin/texts', { set: { 'New chat': 'Newer' } });
    assert.equal((await call('/api/trash/restore', { id: reset.json.trashed })).status, 200);
    assert.deepEqual((await call('/api/state')).json.texts, { 'New chat': 'Newer', __proto__x: 'fine' });

    // turned off: the key is no good any more
    await call('/api/admin/lock', {});
    assert.equal((await call('/api/admin/texts', { set: { a: 'b' } })).status, 403);
    // 5 wrong tries, then a wait, even for the right password
    for (let i = 0; i < 5; i++) await assert.rejects(unlock('wrong'), /isn’t right/);
    await assert.rejects(unlock('open sesame'), /Wait \d+ seconds/);
    assert.match(await unlock('open sesame', Date.now() + 31_000), /^[0-9a-f]{48}$/);
    // a damaged file is the app's own words, not a crash
    const { reloadTexts, texts } = await import('../engine/admin.ts');
    fs.writeFileSync(file, '{"a": 1, "b": "ok"');
    reloadTexts();
    assert.deepEqual({ ...texts() }, {});
    fs.writeFileSync(file, '{"a": 1, "b": "ok"}');
    reloadTexts();
    assert.deepEqual({ ...texts() }, { b: 'ok' });
  } finally {
    srv.close();
  }
});

test('the admin’s password, locks and switches', async () => {
  const A = await import('../engine/admin.ts');
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  let admin = '';
  const call = async (p: string, b?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json', 'x-cruz-admin': admin }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const later = Date.now() + 60_000;
  const file = path.join(process.env.CRUZ_HOME!, 'admin.json');
  try {
    admin = await A.unlock('open sesame', later);
    assert.equal((await call('/api/admin')).json.defaultPassword, true);
    // a cloud connection, a local one, and a chat on Auto-approve
    assert.equal((await call('/api/config', { profiles: { sky: { type: 'openai', cloud: 'openai', cloudAgreed: 1, apiKey: 'sk-test-000000' }, near: { type: 'openai', url: 'http://127.0.0.1:9', model: 'a' } } })).status, 200);
    await call('/api/auto-approve', { agree: (await call('/api/state')).json.autoApprove.notice });
    assert.equal((await call('/api/config', { permissionMode: 'yolo' })).status, 200);

    // locks: refused with admin mode off, allowed with it on; everyday things always work
    const r = await call('/api/admin/rules', { rules: { settings: true, installs: true, erase: true, hide: ['bots', 'bots', '<x>'], nonsense: 1 } });
    assert.deepEqual(r.json.rules, { settings: true, installs: true, erase: true, hide: ['bots'] });
    const key = admin;
    admin = '';
    const refused: [string, any][] = [
      ['/api/config', { systemPrompt: 'x' }], ['/api/config', { profiles: { near: null } }], ['/api/config', { profiles: { near: { url: 'http://x' } } }], ['/api/config', { profiles: { other: { model: 'a' } } }],
      ['/api/connect', { type: 'openai', url: 'http://127.0.0.1:9' }], ['/api/github/disconnect', {}], ['/api/devices/remove', {}], ['/api/skills/create', {}], ['/api/skills/delete', {}], ['/api/software/install', {}], ['/api/update/install', {}],
      ['/api/trash/empty', {}], ['/api/trash/purge', { id: 'x' }], ['/api/projects/none/delete', { everything: true }], ['/api/tiiny/delete', {}], ['/api/admin/rules', { rules: { settings: false } }],
    ];
    for (const [p, b] of refused) assert.equal((await call(p, b)).status, 403, `${p} ${JSON.stringify(b)}`);
    for (const b of [{ activeProfile: 'near', autoRoute: false, profiles: { near: { model: 'b' } } }, { tourDone: true }]) assert.equal((await call('/api/config', b)).status, 200);
    assert.equal((await call('/api/projects/none/delete', {})).status, 404);
    assert.notEqual((await call('/api/conversations', { mode: 'chat' })).status, 403);
    admin = key;
    assert.equal((await call('/api/config', { aboutMe: 'x' })).status, 200);

    // off for everyone, admin or not
    await call('/api/admin/rules', { rules: { settings: false, noCloud: true, noAutoApprove: true } });
    assert.match((await call('/api/connect', { cloud: 'openai', agreed: true, apiKey: 'sk-test-000000' })).json.error, /turned off cloud/);
    const { Provider } = await import('../engine/provider.ts');
    await assert.rejects(new Provider({ type: 'openai', url: 'http://127.0.0.1:9', cloud: 'openai', apiKey: 'k' } as any).listModels(), /turned off cloud/);
    assert.equal((await call('/api/auto-approve', { agree: 1 })).status, 403);
    assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.CRUZ_HOME!, 'config.json'), 'utf8')).permissionMode, 'default');
    const c = (await call('/api/conversations', { mode: 'chat', permissionMode: 'yolo' })).json;
    const id = c.conversation?.id ?? c.conv?.id ?? c.id;
    assert.equal((await call(`/api/conversations/${id}/update`, { permissionMode: 'yolo' })).status, 403);

    // the owner's own password replaces the default one, scrambled in the file, and lasts
    assert.equal((await call('/api/admin/password', { current: 'nope', next: 'my own words' })).status, 400);
    assert.match((await call('/api/admin/password', { current: 'open sesame', next: 'short' })).json.error, /at least 6/);
    assert.equal((await call('/api/admin/password', { current: 'open sesame', next: 'my own words' })).json.defaultPassword, false);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /my own words|open sesame/);
    await assert.rejects(A.unlock('open sesame', later), /isn’t right/);
    assert.equal(await A.unlock('my own words', later), key);
    assert.match(JSON.stringify((await call('/api/admin')).json.log), /Password changed.*Turn off cloud AI: on.*Lock settings: on/);
    // putting back a safety copy doesn't bring back an old password or drop the rules
    A.keepingAdmin(() => fs.writeFileSync(file, '{}'));
    assert.equal((await call('/api/admin')).json.defaultPassword, false);
    assert.equal(A.rules().noCloud, true);
  } finally {
    srv.close();
  }
});
