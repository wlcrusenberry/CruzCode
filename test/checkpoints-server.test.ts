// Checkpoints end to end: each reply that changes the project saves one (shown under the reply), and going back
// through the API restores the files and, if asked, the conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-cps-home-');
process.env.CRUZ_DATA = tmp('cruz-cps-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-cps-proj-');
process.env.CRUZ_GUI_TOKEN = 'tok';
process.env.CRUZ_GUI_PORT = '0';

test('a checkpoint per reply; going back restores the files and the conversation', async () => {
  const proj = tmp('cruz-cps-app-');
  fs.writeFileSync(path.join(proj, 'notes.txt'), 'mine');
  const lastUser = (msgs: any[]) => String([...msgs].reverse().find((m) => m.role === 'user')?.content ?? '');
  const mock = await startMock({
    script: (msgs) => {
      const last = msgs.at(-1);
      if (last.role === 'tool' || String(last.content).includes('<tool_response')) return { text: 'Done.' };
      if (lastUser(msgs).includes('second'))
        return { calls: [{ name: 'Write', args: { file_path: 'a.txt', content: 'v2' } }, { name: 'Write', args: { file_path: 'b.txt', content: 'new' } }] };
      return { calls: [{ name: 'Write', args: { file_path: 'a.txt', content: 'v1' } }] };
    },
  });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const turn = async (convId: string, text: string) => {
    const ac = new AbortController();
    const ended = (async () => {
      const r = await fetch(`${base}/events?token=tok`, { signal: ac.signal });
      const rd = r.body!.getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await rd.read();
        if (done) return;
        buf += new TextDecoder().decode(value);
        if (buf.includes('"turn_end"')) return;
      }
    })();
    await new Promise((r) => setTimeout(r, 100));
    const sent = await call('/api/send', { conv: convId, text });
    assert.ok(!sent.error, sent.error);
    await ended;
    ac.abort();
    const c = (await call(`/api/conversations/${convId}`)).conv;
    return { c, node: c.nodes[c.current] };
  };
  try {
    await call('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url } }, activeProfile: 'Pocket', permissionMode: 'yolo', autoValidate: false });
    await call('/api/auto-approve', { agree: (await call('/api/state')).autoApprove.notice });
    await call('/api/refresh', { profile: 'Pocket' });
    const conv = (await call('/api/conversations', { mode: 'project', folder: proj, permissionMode: 'yolo' })).conv;

    const one = await turn(conv.id, 'first: write a.txt');
    const cp1 = one.node.blocks.find((b: any) => b.t === 'checkpoint');
    assert.ok(cp1, JSON.stringify(one.node.blocks));
    assert.equal(cp1.added, 1);
    const two = await turn(conv.id, 'second: change a.txt and add b.txt');
    const cp2 = two.node.blocks.find((b: any) => b.t === 'checkpoint');
    assert.deepEqual([cp2.added, cp2.changed], [1, 1]);

    const list = await call(`/api/conversations/${conv.id}/checkpoints`);
    assert.equal(list.folder, proj);
    assert.deepEqual(list.checkpoints.map((c: any) => c.kind), ['reply', 'reply', 'start']);
    assert.equal(list.checkpoints[1].label, 'first: write a.txt');
    assert.equal(list.checkpoints[2].files, 1, 'the starting point had only your notes');

    const plan = await call(`/api/conversations/${conv.id}/checkpoints/plan?id=${cp1.id}`);
    assert.deepEqual([plan.write, plan.remove, plan.outside], [['a.txt'], ['b.txt'], []]);

    const back = await call(`/api/conversations/${conv.id}/checkpoints/restore`, { id: cp1.id, rewind: true });
    assert.ok(!back.error, back.error);
    assert.equal(back.rewound, true);
    assert.equal(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'v1');
    assert.equal(fs.existsSync(path.join(proj, 'b.txt')), false);
    assert.equal(fs.readFileSync(path.join(proj, 'notes.txt'), 'utf8'), 'mine');
    const after = (await call(`/api/conversations/${conv.id}`)).conv;
    assert.equal(after.current, one.node.id, 'the conversation is back at the first reply');
    assert.ok(after.nodes[two.node.id], 'the later reply is kept as another branch');
    const kinds = (await call(`/api/conversations/${conv.id}/checkpoints`)).checkpoints.map((c: any) => c.kind);
    // nothing changed after the second reply, so its checkpoint is the one that undoes going back
    assert.deepEqual(kinds.slice(0, 2), ['restored', 'reply']);
    assert.equal(back.undoTo, cp2.id);
  } finally {
    srv.close();
    mock.close();
  }
});
