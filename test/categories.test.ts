// Sidebar categories: add, rename, move, file projects and chats in them, and deleting one keeps what was in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-cat-home-');
process.env.CRUZ_DATA = tmp('cruz-cat-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-cat-proj-');
process.env.CRUZ_GUI_TOKEN = 'tok';

test('categories for projects and chats', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, b?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, ...((await r.json()) as any) };
  };
  try {
    const work = (await call('/api/categories', { kind: 'projects', name: '  Work  ' })).category;
    const home = (await call('/api/categories', { kind: 'projects', name: 'Home' })).category;
    const ideas = (await call('/api/categories', { kind: 'chats', name: 'Ideas' })).category;
    assert.equal(work.name, 'Work');
    assert.equal((await call('/api/categories', { kind: 'chats', name: '   ' })).status, 400);
    await call('/api/categories', { kind: 'projects', id: home.id, to: 0 });
    await call('/api/categories', { kind: 'projects', id: work.id, name: 'Day job' });
    let st = await call('/api/state');
    assert.deepEqual(st.categories.projects.map((c: any) => c.name), ['Home', 'Day job']);
    assert.deepEqual(st.categories.chats.map((c: any) => c.name), ['Ideas']);

    // file a project and a chat
    const proj = (await call('/api/projects', { name: 'Site' })).project;
    const before = (await call('/api/state')).projects.find((p: any) => p.id === proj.id).updatedAt;
    await call(`/api/projects/${proj.id}/update`, { categoryId: work.id });
    const conv = (await call('/api/conversations', { mode: 'chat' })).conv ?? (await call('/api/conversations', {})).conv;
    assert.ok(conv?.id, 'made a chat');
    await call(`/api/conversations/${conv.id}/update`, { categoryId: ideas.id });
    // a category of the wrong kind, or one that's gone, is refused
    assert.equal((await call(`/api/projects/${proj.id}/update`, { categoryId: ideas.id })).status, 400);
    assert.equal((await call(`/api/conversations/${conv.id}/update`, { categoryId: 'cat-nope' })).status, 400);
    st = await call('/api/state');
    const p = st.projects.find((x: any) => x.id === proj.id);
    assert.equal(p.categoryId, work.id);
    assert.equal(p.updatedAt, before, 'filing a project is not a change to it');
    assert.equal(st.conversations.find((c: any) => c.id === conv.id).categoryId, ideas.id);

    // deleting categories keeps the project and the chat, with no category
    assert.equal((await call('/api/categories', { kind: 'projects', id: work.id, remove: true })).moved, 1);
    assert.equal((await call('/api/categories', { kind: 'chats', id: ideas.id, remove: true })).moved, 1);
    st = await call('/api/state');
    assert.ok(st.projects.some((x: any) => x.id === proj.id && !x.categoryId));
    assert.ok(st.conversations.some((c: any) => c.id === conv.id && !c.categoryId));
    assert.deepEqual(st.categories.projects.map((c: any) => c.name), ['Home']);
    // kept on disk
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.CRUZ_DATA!, 'categories.json'), 'utf8'));
    assert.deepEqual(saved.projects.map((c: any) => c.name), ['Home']);
  } finally {
    srv.close();
  }
});
