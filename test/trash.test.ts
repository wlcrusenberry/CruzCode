// Recently Deleted: everything the user deletes is held 7 days, can be restored exactly, then is erased for good.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-trash-home-');
process.env.CRUZ_DATA = tmp('cruz-trash-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-trash-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_GUI_PORT = '0';
process.env.CRUZ_INSTALLER_DRY = '1';

const T = await import('../engine/trash.ts');
const store = await import('../engine/store.ts');
const G = await import('../engine/git.ts');
const DAY = 86_400_000;

test('trash: holds a file for exactly 7 days, restores it, never overwrites, and erases after 7 days', async () => {
  const dir = tmp('cruz-trash-files-');
  const f = path.join(dir, 'notes.txt');
  fs.writeFileSync(f, 'keep me');
  const item = T.putInTrash('files', 'notes.txt', { move: [f] });
  assert.equal(fs.existsSync(f), false, 'moved out of place');
  assert.equal(item.purgeAt - item.deletedAt, 7 * DAY, 'held for 7 days');
  assert.ok(T.listTrash().some((i) => i.id === item.id));

  // something new took its place: the restored copy is kept beside it, nothing is overwritten
  fs.writeFileSync(f, 'new file');
  const r = await T.restoreFromTrash(item.id);
  assert.equal(fs.readFileSync(f, 'utf8'), 'new file');
  assert.equal(fs.readFileSync(path.join(dir, 'notes (restored).txt'), 'utf8'), 'keep me');
  assert.equal(r.placed[f], path.join(dir, 'notes (restored).txt'));
  assert.equal(T.getTrashItem(item.id), undefined, 'gone from the trash once restored');
  await assert.rejects(T.restoreFromTrash(item.id), /isn’t in Recently Deleted/);

  // a whole folder, restored to where it was
  const sub = path.join(dir, 'assets');
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'a.png'), 'png');
  const it2 = T.putInTrash('files', 'assets', { move: [sub] });
  assert.equal(fs.existsSync(sub), false);
  await T.restoreFromTrash(it2.id);
  assert.equal(fs.readFileSync(path.join(sub, 'a.png'), 'utf8'), 'png');

  // the 7-day sweep: kept on day 6, erased after day 7
  const g = path.join(dir, 'old.txt');
  fs.writeFileSync(g, 'old');
  const it3 = T.putInTrash('files', 'old.txt', { move: [g] });
  assert.equal(T.sweepTrash(Date.now() + 6 * DAY), 0);
  assert.ok(T.getTrashItem(it3.id), 'still restorable on day 6');
  assert.ok(T.sweepTrash(Date.now() + 7 * DAY + 1000) >= 1);
  assert.equal(T.getTrashItem(it3.id), undefined, 'erased for good after 7 days');
  assert.equal(fs.existsSync(path.join(T.trashDir(), it3.id)), false, 'nothing left on disk');

  // delete now / empty now
  fs.writeFileSync(g, 'x');
  const it4 = T.putInTrash('files', 'x', { move: [g] });
  assert.equal(T.purgeTrash(it4.id), true);
  assert.equal(T.getTrashItem(it4.id), undefined);
  fs.writeFileSync(g, 'y');
  T.putInTrash('files', 'y', { move: [g] });
  assert.ok(T.emptyTrash() >= 1);
  assert.equal(T.listTrash().length, 0);
  assert.throws(() => T.purgeTrash('../../etc'), /isn’t in Recently Deleted/, 'ids only, never a path');
});

test('trash: chats, projects and knowledge come back with their links', async () => {
  const p = store.createProject({ name: 'Garden' });
  const k = store.addKnowledge(p.id, 'plants.md', '# tomatoes', 10);
  const c1 = store.createConversation({ title: 'Watering plan', projectId: p.id });
  const c2 = store.createConversation({ title: 'Soil', projectId: p.id });

  // a chat
  const tc = store.deleteConversation(c1.id)!;
  assert.equal(store.getConversation(c1.id), undefined);
  assert.ok(!store.listConversations().some((m) => m.id === c1.id));
  await T.restoreFromTrash(tc.id);
  assert.equal(store.getConversation(c1.id)?.title, 'Watering plan');
  assert.ok(store.listConversations().some((m) => m.id === c1.id), 'back in the list');

  // a knowledge file
  const tk = store.removeKnowledge(p.id, k.id)!;
  assert.equal(store.getProject(p.id)!.knowledge.length, 0);
  await T.restoreFromTrash(tk.id);
  assert.equal(store.getProject(p.id)!.knowledge[0].name, 'plants.md');
  assert.equal(store.knowledgeText(p.id, k.id), '# tomatoes');

  // a project: its chats move out, and back in on restore
  const tp = store.deleteProject(p.id)!;
  assert.equal(store.getProject(p.id), undefined);
  assert.equal(store.getConversation(c2.id)!.projectId, null);
  assert.equal(store.knowledgeText(p.id, k.id), '');
  const r = await T.restoreFromTrash(tp.id);
  assert.equal(store.getProject(p.id)?.name, 'Garden');
  assert.equal(store.getConversation(c1.id)!.projectId, p.id);
  assert.equal(store.getConversation(c2.id)!.projectId, p.id);
  assert.equal(store.knowledgeText(p.id, k.id), '# tomatoes');
  assert.match(r.note ?? '', /2 chats are back/);

  // a knowledge file can't come back into a project that's gone
  const k2 = store.addKnowledge(p.id, 'seeds.md', 'seeds', 5);
  const tk2 = store.removeKnowledge(p.id, k2.id)!;
  const tp2 = store.deleteProject(p.id)!;
  await assert.rejects(T.restoreFromTrash(tk2.id), /Restore the project first/);
  assert.ok(T.getTrashItem(tk2.id), 'a refused restore leaves it in the trash');
  await T.restoreFromTrash(tp2.id);
  await T.restoreFromTrash(tk2.id);
  assert.ok(store.getProject(p.id)!.knowledge.some((x) => x.name === 'seeds.md'));
});

test('trash: Git discard and branch delete can be undone', async () => {
  const a = tmp('cruz-trash-git-');
  await G.action(a, 'init', {});
  fs.writeFileSync(path.join(a, 'app.js'), 'v1\n');
  await G.action(a, 'commit', { message: 'first', all: true, name: 'T', email: 't@example.com' });

  // discard a changed file and a new file, then undo: both come back exactly
  fs.writeFileSync(path.join(a, 'app.js'), 'my work\n');
  fs.writeFileSync(path.join(a, 'new.js'), 'brand new\n');
  const d = await G.action(a, 'discard', { all: true });
  assert.equal(fs.readFileSync(path.join(a, 'app.js'), 'utf8').replace(/\r\n/g, '\n'), 'v1\n', 'reverted'); // line ends may follow core.autocrlf
  assert.equal(fs.existsSync(path.join(a, 'new.js')), false, 'new file removed');
  await T.restoreFromTrash(d.trashed);
  assert.equal(fs.readFileSync(path.join(a, 'app.js'), 'utf8'), 'my work\n', 'my changes are back in place');
  assert.equal(fs.readFileSync(path.join(a, 'new.js'), 'utf8'), 'brand new\n');

  // if the file changed again since the discard, the old version comes back beside it
  const d2 = await G.action(a, 'discard', { paths: ['app.js'] });
  fs.writeFileSync(path.join(a, 'app.js'), 'edited after\n');
  await T.restoreFromTrash(d2.trashed);
  assert.equal(fs.readFileSync(path.join(a, 'app.js'), 'utf8'), 'edited after\n');
  assert.equal(fs.readFileSync(path.join(a, 'app (restored).js'), 'utf8'), 'my work\n');

  // a branch with unmerged work: force-deleted, then restored at the same commit
  await G.action(a, 'switch', { branch: 'idea', create: true }).catch(() => G.git(a, ['switch', '-c', 'idea']));
  fs.writeFileSync(path.join(a, 'idea.js'), 'idea\n');
  await G.git(a, ['add', '-A']);
  await G.git(a, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-m', 'idea']);
  const sha = (await G.git(a, ['rev-parse', 'idea'])).out.trim();
  await G.git(a, ['switch', 'main']);
  const b = await G.action(a, 'delete-branch', { branch: 'idea', force: true });
  assert.equal((await G.git(a, ['rev-parse', '--verify', '--quiet', 'refs/heads/idea'])).ok, false);
  await G.git(a, ['-c', 'gc.reflogExpireUnreachable=now', '-c', 'gc.pruneExpire=now', 'gc', '--quiet']);
  const r = await T.restoreFromTrash(b.trashed);
  assert.equal((await G.git(a, ['rev-parse', 'idea'])).out.trim(), sha, 'the branch is back with its commit, even after git gc');
  assert.equal(r.note, undefined);
  assert.equal((await G.git(a, ['show-ref'])).out.includes('cruzcode-trash'), false, 'the keep-alive ref is cleaned up');
});

test('trash: the server lists, restores and erases; connections keep their API key safely', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const { loadGlobalConfig } = await import('../engine/config.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    T.emptyTrash();
    const c = store.createConversation({ title: 'Recipe ideas' });
    const del = await call(`/api/conversations/${c.id}/delete`, {});
    assert.ok(del.json.trashed, 'the delete says where it went (for Undo)');
    let list = await call('/api/trash');
    assert.equal(list.json.holdDays, 7);
    const it = list.json.items.find((i: any) => i.id === del.json.trashed);
    assert.equal(it.kind, 'conversation');
    assert.equal(it.label, 'Recipe ideas');
    assert.equal(it.purgeAt - it.deletedAt, 7 * DAY);
    assert.equal(it.meta, undefined, 'no internals in the listing');
    const res = await call('/api/trash/restore', { id: del.json.trashed });
    assert.equal(res.json.convId, c.id);
    assert.ok((await call('/api/state')).json.conversations.some((m: any) => m.id === c.id));

    // a connection with an API key: the key waits in the vault, never in the trash folder
    await call('/api/config', { profiles: { Lab: { type: 'openai', url: 'http://127.0.0.1:9', apiKey: 'sk-secret-123' } } });
    const rm = await call('/api/config', { profiles: { Lab: null } });
    const tid = rm.json.trashed[0];
    assert.ok(tid);
    assert.equal(loadGlobalConfig()!.profiles.Lab, undefined);
    const raw = fs.readFileSync(path.join(T.trashDir(), tid, 'item.json'), 'utf8');
    assert.equal(raw.includes('sk-secret-123'), false, 'the key is not in the trash record');
    // with no system vault (as here), it waits in an owner-only file, like the config file keeps it
    const secret = path.join(T.trashDir(), tid, 'secret');
    if (process.platform !== 'win32') assert.equal(fs.statSync(secret).mode & 0o777, 0o600);
    await call('/api/trash/restore', { id: tid });
    assert.equal(loadGlobalConfig()!.profiles.Lab?.apiKey, 'sk-secret-123', 'restored with its key');

    // erase one now, then empty
    const c2 = store.createConversation({ title: 'Scratch' });
    const d2 = await call(`/api/conversations/${c2.id}/delete`, {});
    assert.equal((await call('/api/trash/purge', { id: d2.json.trashed })).status, 200);
    list = await call('/api/trash');
    assert.ok(!list.json.items.some((i: any) => i.id === d2.json.trashed));
    await assert.rejects(T.restoreFromTrash(d2.json.trashed));
    const c3 = store.createConversation({ title: 'More' });
    await call(`/api/conversations/${c3.id}/delete`, {});
    assert.ok((await call('/api/trash/empty', {})).json.erased >= 1);
    assert.equal((await call('/api/trash')).json.items.length, 0);
  } finally {
    await srv.close?.();
  }
});
