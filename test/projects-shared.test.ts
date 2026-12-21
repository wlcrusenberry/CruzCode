// Shared memory across chats (off by default), project chats starting in Code mode, and deleting a project with
// everything in it (all of it restorable together from Recently Deleted).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
process.env.CRUZ_HOME = tmp('cruz-ps-home-');
process.env.CRUZ_DATA = tmp('cruz-ps-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-ps-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_GUI_PORT = '0';
process.env.CRUZ_INSTALLER_DRY = '1';
process.env.CRUZ_VAULT = 'file';

const store = await import('../engine/store.ts');
const T = await import('../engine/trash.ts');
const X = await import('../engine/crosschat.ts');

/** A saved chat with these messages. */
function chat(title: string, turns: [string, string][], init: any = {}) {
  const c = store.createConversation({ mode: 'chat', ...init });
  c.title = title;
  let parent: string | null = null;
  let i = 0;
  for (const [q, a] of turns) {
    const u: any = { id: `${c.id}-u${i}`, parent, role: 'user' as const, createdAt: Date.now(), content: q };
    const r: any = { id: `${c.id}-a${i}`, parent: u.id, role: 'assistant' as const, createdAt: Date.now(), content: a };
    c.nodes[u.id] = u;
    c.nodes[r.id] = r;
    parent = r.id;
    i++;
  }
  c.current = parent;
  store.saveConversation(c);
  return c;
}

test('shared memory: lists other chats and projects, adds the one you name, and the tools read them', async () => {
  const budget = chat('Budget planning', [['Plan my budget: rent is 1450, food 600', 'Here is a plan: save 20%, the BLUEBIRD envelope method.']]);
  const proj = store.createProject({ name: 'Weather App', description: 'A forecast app', instructions: 'Use Celsius everywhere.' });
  store.addKnowledge(proj.id, 'api.md', 'The forecast API lives at /v2/forecast and needs a city.', 60);
  const here = chat('Today', []);

  const ctx = X.crossChatContext(here.id, 'Use the same method as in my Budget planning chat, for the Weather App too');
  assert.match(ctx, /Budget planning/);
  assert.match(ctx, /Weather App/);
  assert.match(ctx, /BLUEBIRD/, 'a chat named in the message is included');
  assert.match(ctx, /Use Celsius everywhere/, 'a project named in the message is included');
  assert.doesNotMatch(ctx, new RegExp(`id ${here.id}`), 'never lists the chat itself');

  const tools = Object.fromEntries(X.crossChatTools(here.id).map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(tools).sort(), ['ReadChat', 'ReadProject', 'SearchChats']);
  for (const t of Object.values(tools)) assert.equal(t.readOnly, true);
  const ctxTool = {} as any;
  assert.match(String(await tools.SearchChats.run({ query: 'envelope rent' }, ctxTool)), /Budget planning/);
  assert.match(String(await tools.ReadChat.run({ chat: 'budget' }, ctxTool)), /BLUEBIRD/);
  assert.match(String(await tools.ReadChat.run({ chat: budget.id }, ctxTool)), /rent is 1450/);
  assert.match(String(await tools.ReadChat.run({ chat: here.id }, ctxTool)), /already above/);
  assert.match(String(await tools.ReadProject.run({ project: 'weather' }, ctxTool)), /\/v2\/forecast/);
  assert.match(String(await tools.ReadChat.run({ chat: 'nothing like this' }, ctxTool)), /No chat matches/);
});

test('the server: shared memory is off until turned on; project chats start in Code mode with the project folder', async () => {
  const mock = await startMock({ script: () => ({ text: 'ok' }) });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'x-cruz-client': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  const ask = async (conv: string, text: string) => {
    const ac = new AbortController();
    const ended = (async () => {
      const r = await fetch(`${base}/events?token=test-token`, { signal: ac.signal });
      const reader = r.body!.getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += new TextDecoder().decode(value);
        if (buf.includes('"turn_end"')) return;
      }
    })();
    await new Promise((r) => setTimeout(r, 50));
    const sent = await call('/api/send', { conv, text });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    await Promise.race([ended, new Promise((r) => setTimeout(r, 10000))]);
    ac.abort();
    return JSON.stringify(mock.requests.at(-1));
  };
  try {
    await call('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url, model: 'qwen3-30b' } }, activeProfile: 'Pocket', autoRoute: false, directMode: false });
    chat('Secret recipe', [['Remember: the sauce uses SAFFRON-42', 'Noted.']]);
    assert.equal((await call('/api/config')).json.crossChat, false, 'off by default');

    const c1 = (await call('/api/conversations', { mode: 'chat' })).json.conv.id;
    const off = await ask(c1, 'What did I say in the Secret recipe chat?');
    assert.doesNotMatch(off, /SAFFRON-42|ReadChat|Your other chats/);

    await call('/api/config', { crossChat: true });
    assert.equal((await call('/api/config')).json.crossChat, true);
    const on = await ask(c1, 'What did I say in the Secret recipe chat?');
    assert.match(on, /SAFFRON-42/);
    assert.match(on, /ReadChat/);

    // a project with no folder: its first Code chat gets a new folder, linked to the project
    const pr = (await call('/api/projects', { name: 'Garden Planner' })).json.project;
    const conv = (await call('/api/conversations', { mode: 'project', projectId: pr.id })).json.conv;
    assert.equal(conv.mode, 'project');
    assert.ok(conv.folder.startsWith(process.env.CRUZ_PROJECTS_DIR!), conv.folder);
    assert.ok(fs.statSync(conv.folder).isDirectory());
    const linked = (await call('/api/state')).json.projects.find((p: any) => p.id === pr.id);
    assert.equal(linked.folder, conv.folder);
    const conv2 = (await call('/api/conversations', { mode: 'project', projectId: pr.id })).json.conv;
    assert.equal(conv2.folder, conv.folder, 'the next chat uses the same folder');

    // full delete over the API: refused from a phone is covered by the remote flag; here, everything goes and comes back
    fs.writeFileSync(path.join(conv.folder, 'plan.txt'), 'tomatoes');
    const plan = (await call(`/api/projects/${pr.id}/delete-plan`)).json.plan;
    assert.equal(plan.chats.length, 2);
    assert.deepEqual(plan.folders.map((f: any) => [f.path, f.kept]), [[conv.folder, undefined]]);
    const del = await call(`/api/projects/${pr.id}/delete`, { everything: true });
    assert.equal(del.status, 200, JSON.stringify(del.json));
    assert.equal(fs.existsSync(conv.folder), false);
    assert.equal((await call(`/api/conversations/${conv.id}`)).status, 404);
    const back = await call('/api/trash/restore', { id: del.json.trashed });
    assert.equal(back.status, 200, JSON.stringify(back.json));
    assert.equal(fs.readFileSync(path.join(conv.folder, 'plan.txt'), 'utf8'), 'tomatoes');
    assert.equal((await call(`/api/conversations/${conv.id}`)).json.conv.projectId, pr.id);
  } finally {
    srv.close();
    mock.close();
  }
});

test('deleting a project with everything: chats, knowledge, its own attachments and folder; never folders that hold more', () => {
  const folder = path.join(process.env.CRUZ_PROJECTS_DIR!, 'Recipes');
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'src', 'app.js'), 'app');
  const p = store.createProject({ name: 'Recipes', folder });
  store.addKnowledge(p.id, 'notes.md', 'knowledge text', 14);
  const own = store.saveAttachment('photo.png', 'image/png', Buffer.from('img'), 'image');
  const shared = store.saveAttachment('shared.png', 'image/png', Buffer.from('img2'), 'image');
  const a = chat('Pasta', [['make pasta', 'ok']], { projectId: p.id, mode: 'project', folder: path.join(folder, 'src') });
  a.nodes[`${a.id}-u0`].attachments = [own, shared];
  store.saveConversation(a);
  const outside = chat('Elsewhere', [['hi', 'hello']]);
  outside.nodes[`${outside.id}-u0`].attachments = [shared];
  store.saveConversation(outside);

  const plan = store.projectDeletePlan(p.id)!;
  assert.equal(plan.chats.length, 1);
  assert.equal(plan.knowledge, 1);
  assert.equal(plan.attachments, 1, 'only the attachment no other chat uses');
  assert.deepEqual(plan.folders.map((f) => f.path), [folder], 'a folder inside another goes with it');

  const item = store.deleteProjectEverything(p.id)!;
  assert.equal(item.kind, 'project');
  assert.equal(fs.existsSync(folder), false);
  assert.equal(store.getProject(p.id), undefined);
  assert.equal(store.getConversation(a.id), undefined);
  assert.equal(fs.existsSync(store.attachmentPath(own)), false);
  assert.equal(fs.existsSync(store.attachmentPath(shared)), true, 'another chat still uses it');
  assert.ok(store.getConversation(outside.id));

  // folders that hold more than the project stay
  const home = store.createProject({ name: 'Home', folder: os.homedir() });
  assert.match(store.projectDeletePlan(home.id)!.folders[0].kept ?? '', /more than this project/);
  // a level down: on Linux the temp folder is /tmp, and /tmp/x alone is refused as too close to the top of the disk
  const sharedDir = path.join(tmp('cruz-ps-shared-'), 'work');
  fs.mkdirSync(sharedDir);
  const two = store.createProject({ name: 'Two', folder: sharedDir });
  chat('Uses it too', [['x', 'y']], { mode: 'project', folder: sharedDir });
  assert.match(store.projectDeletePlan(two.id)!.folders[0].kept ?? '', /uses it/);
});
