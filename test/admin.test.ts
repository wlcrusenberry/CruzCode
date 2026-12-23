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
  const { hashPassword, unlock } = await import('../engine/admin.ts');
  const salt = crypto.randomBytes(16);
  process.env.CRUZ_ADMIN_HASH = `${salt.toString('hex')}:${(await hashPassword('open sesame', salt)).toString('hex')}`;
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, b?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const file = path.join(process.env.CRUZ_HOME!, 'ui-text.json');
  try {
    // locked: nothing changes, with no key, a made-up key or an empty one
    for (const key of [undefined, '', 'x'.repeat(48)]) {
      assert.equal((await call('/api/admin/texts', { key, set: { Settings: 'Options' } })).status, 403);
      assert.equal((await call('/api/admin/reset', { key })).status, 403);
    }
    assert.equal((await call('/api/admin/unlock', { password: 'nope' })).status, 401);
    assert.equal((await call('/api/admin/unlock', {})).status, 401);
    const { json } = await call('/api/admin/unlock', { password: 'open sesame' });
    const key = json.key;
    assert.match(key, /^[0-9a-f]{48}$/);

    const r = await call('/api/admin/texts', { key, set: { Settings: 'Options', 'New chat': '<b>Hi</b>', __proto__x: 'fine' } });
    assert.equal(r.json.texts.Settings, 'Options');
    assert.equal((await call('/api/state')).json.texts['New chat'], '<b>Hi</b>');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).Settings, 'Options');
    // put one back; the same words are no change; what can't be text is refused
    await call('/api/admin/texts', { key, set: { Settings: null, Search: 'Search' } });
    assert.deepEqual(Object.keys((await call('/api/state')).json.texts), ['New chat', '__proto__x']);
    for (const set of [{ a: 5 }, { ' ': 'x' }, { a: 'x'.repeat(6000) }, null, []]) assert.equal((await call('/api/admin/texts', { key, set })).status, 400);

    // all back, and undone from Recently Deleted; a change made in between stays
    const reset = await call('/api/admin/reset', { key });
    assert.deepEqual((await call('/api/state')).json.texts, {});
    await call('/api/admin/texts', { key, set: { 'New chat': 'Newer' } });
    assert.equal((await call('/api/trash/restore', { id: reset.json.trashed })).status, 200);
    assert.deepEqual((await call('/api/state')).json.texts, { 'New chat': 'Newer', __proto__x: 'fine' });

    // turned off: the key is no good any more
    await call('/api/admin/lock', { key });
    assert.equal((await call('/api/admin/texts', { key, set: { a: 'b' } })).status, 403);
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
