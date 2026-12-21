// Code mode safety net: files the AI deletes during a turn, however it deletes them, land in Recently Deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-guard-home-');
process.env.CRUZ_DATA = tmp('cruz-guard-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-guard-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_GUI_PORT = '0';
process.env.CRUZ_INSTALLER_DRY = '1';

const G = await import('../engine/guard.ts');
const T = await import('../engine/trash.ts');

function project() {
  const root = tmp('cruz-guard-root-');
  const w = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  w('notes.txt', 'my notes');
  w('.env', 'SECRET=1');
  w('src/app.js', 'app');
  w('src/lib/util.js', 'util');
  w('docs/readme.md', 'readme');
  w('keep.txt', 'stays');
  w('node_modules/dep/index.js', 'dependency');
  return { root, w, read: (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8'), has: (rel: string) => fs.existsSync(path.join(root, rel)) };
}

test('guard: whatever the AI deletes in a turn goes to Recently Deleted, and comes back exactly', async () => {
  const p = project();
  assert.equal(G.needsFirstCopy(p.root), true);
  const b = await G.beforeTurn(p.root);
  assert.equal(b.watching, true);
  assert.equal(G.needsFirstCopy(p.root), false);

  // the "AI" works: deletes a file, a hidden file and a whole folder with a shell command, moves one file,
  // edits another, and makes and removes a scratch file of its own
  execSync('rm notes.txt .env && rm -rf src && mv docs/readme.md docs/guide.md', { cwd: p.root });
  p.w('keep.txt', 'edited');
  p.w('scratch.tmp', 'temp');
  fs.rmSync(path.join(p.root, 'scratch.tmp'));
  fs.rmSync(path.join(p.root, 'node_modules'), { recursive: true }); // re-creatable: not kept

  const item = (await G.afterTurn(p.root))!;
  assert.ok(item, 'the deletions were caught');
  assert.equal(item.kind, 'ai-files');
  assert.equal(item.meta.count, 4, 'notes.txt, .env, src/app.js, src/lib/util.js');
  assert.deepEqual(item.files.map((f) => path.relative(p.root, f.orig)).sort(), ['.env', 'notes.txt', 'src']);
  assert.equal(item.label, '4 files');
  assert.equal(item.purgeAt - item.deletedAt, 7 * 86_400_000);
  assert.equal(await G.afterTurn(p.root), undefined, 'a turn is settled once');

  await T.restoreFromTrash(item.id);
  assert.equal(p.read('notes.txt'), 'my notes');
  assert.equal(p.read('.env'), 'SECRET=1');
  assert.equal(p.read('src/app.js'), 'app');
  assert.equal(p.read('src/lib/util.js'), 'util');
  assert.equal(p.read('docs/guide.md'), 'readme', 'the moved file is where the AI put it');
  assert.equal(p.has('docs/readme.md'), false, 'and not duplicated back');
  assert.equal(p.read('keep.txt'), 'edited');
  assert.equal(p.has('scratch.tmp'), false, "the AI's own scratch file isn't brought back");
});

test('guard: one deleted folder is one entry; nothing deleted means nothing kept; the next turn starts fresh', async () => {
  const p = project();
  await G.beforeTurn(p.root);
  assert.equal(await G.afterTurn(p.root), undefined, 'nothing deleted');

  await G.beforeTurn(p.root);
  fs.rmSync(path.join(p.root, 'src'), { recursive: true });
  const it = (await G.afterTurn(p.root))!;
  assert.equal(it.label, 'src/');
  assert.equal(it.meta.count, 2);

  // a file made in that turn and deleted in the next is caught too
  await G.beforeTurn(p.root);
  p.w('new.js', 'made by the AI last turn');
  await G.afterTurn(p.root);
  await G.beforeTurn(p.root);
  fs.rmSync(path.join(p.root, 'new.js'));
  const it2 = (await G.afterTurn(p.root))!;
  assert.equal(it2.label, 'new.js');
  await T.restoreFromTrash(it2.id);
  assert.equal(p.read('new.js'), 'made by the AI last turn');
});

test('guard: two chats in one folder settle once at the end; a turn cut off by a restart is settled next time', async () => {
  const p = project();
  await G.beforeTurn(p.root);
  await G.beforeTurn(p.root); // a second chat starts in the same folder
  fs.rmSync(path.join(p.root, 'notes.txt'));
  assert.equal(await G.afterTurn(p.root), undefined, 'the other chat is still working');
  const it = (await G.afterTurn(p.root))!;
  assert.equal(it.label, 'notes.txt');

  await G.beforeTurn(p.root);
  fs.rmSync(path.join(p.root, 'keep.txt'));
  G.forgetTurnsInFlight(); // the app quit mid-turn
  const next = await G.beforeTurn(p.root);
  assert.equal(next.recovered?.label, 'keep.txt', 'caught when the next turn starts');
  await G.afterTurn(p.root);
  await T.restoreFromTrash(next.recovered!.id);
  assert.equal(p.read('keep.txt'), 'stays');
});

test('guard: a folder too big to copy is not watched, and old copies are swept', async () => {
  const root = tmp('cruz-guard-big-');
  for (let i = 0; i <= G.MAX_FILES; i++) {
    const d = path.join(root, `d${Math.floor(i / 1000)}`);
    if (i % 1000 === 0) fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, `f${i}`), '');
  }
  const b = await G.beforeTurn(root);
  assert.equal(b.watching, false);

  const p = project();
  await G.beforeTurn(p.root);
  await G.afterTurn(p.root);
  assert.equal(G.sweepGuards(Date.now() + 6 * 86_400_000), 0, 'kept while the project is in use');
  assert.ok(G.sweepGuards(Date.now() + 8 * 86_400_000) >= 1, 'a week unused: removed');
  assert.equal(G.needsFirstCopy(p.root), true);
});

test('guard end to end: the AI runs rm in Code mode; the reply notes it and Undo brings the files back', async () => {
  const p = project();
  let turn = 0;
  const mock = await startMock({
    script: (msgs) => {
      const done = msgs.some((m: any) => m.role === 'tool');
      if (done) return { text: 'Cleaned up.' };
      turn++;
      return { calls: [{ name: 'Bash', args: { command: 'rm notes.txt && rm -rf src' } }] };
    },
  });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (q: string, body?: any) => {
    const r = await fetch(base + q, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'x-cruz-client': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const ac = new AbortController();
  let events = '';
  const ended = (async () => {
    const r = await fetch(`${base}/events?token=test-token`, { signal: ac.signal });
    const reader = r.body!.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      events += new TextDecoder().decode(value);
      if (events.includes('"turn_end"')) return;
    }
  })();
  try {
    await call('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url, model: 'qwen3-30b' } }, activeProfile: 'Pocket', permissionMode: 'yolo' });
    await call('/api/auto-approve', { agree: (await call('/api/state')).json.autoApprove.notice }); // the notice agreed to, as in the app
    const id = (await call('/api/conversations', { mode: 'project', folder: p.root, model: 'qwen3-30b', profile: 'Pocket' })).json.conv.id;
    await new Promise((r) => setTimeout(r, 100));
    await call('/api/send', { conv: id, text: 'clean up the project' });
    await Promise.race([ended, new Promise((_, no) => setTimeout(() => no(new Error('no reply in 15 s')), 15000))]);
    assert.equal(turn, 1);
    assert.equal(p.has('notes.txt'), false, 'the AI really deleted them');
    assert.equal(p.has('src'), false);
    assert.match(events, /"ai_deleted"/, 'the app is told, for the Undo toast');

    const c = (await call(`/api/conversations/${id}`)).json.conv;
    const reply = c.nodes[c.current];
    const kept = reply.blocks.find((x: any) => x.t === 'kept');
    assert.ok(kept, 'the reply notes what was kept');
    assert.equal(kept.count, 3);

    const list = (await call('/api/trash')).json.items;
    assert.ok(list.some((i: any) => i.id === kept.id && i.kind === 'ai-files'));
    assert.equal((await call('/api/trash/restore', { id: kept.id })).status, 200);
    assert.equal(p.read('notes.txt'), 'my notes');
    assert.equal(p.read('src/lib/util.js'), 'util');
  } finally {
    ac.abort();
    srv.close();
    mock.close();
  }
});
