// A reply is saved to disk while it streams (so a crash keeps it), marked interrupted until it finishes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-cp-home-');
process.env.CRUZ_DATA = tmp('cruz-cp-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-cp-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_CHECKPOINT_MS = '100';

test('a streaming reply is checkpointed to disk and finalized at the end', async () => {
  const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
  const mock = await startMock({ delayMs: 25, script: () => ({ text: words }) });
  const { startGuiServer } = await import('../engine/server.ts');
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
    await call('/api/config', { profiles: { P: { type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' } }, activeProfile: 'P' });
    const id = (await call('/api/conversations', { mode: 'chat' })).json.conv.id;
    const sent = await call('/api/send', { conv: id, text: 'go' });
    assert.equal(sent.status, 200);
    const file = path.join(process.env.CRUZ_DATA!, 'conversations', `${id}.json`);
    const onDisk = () => (Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).nodes) as any[]).find((n) => n.role === 'assistant');

    // mid-stream: the file holds part of the reply, marked interrupted
    let partial: any;
    for (let i = 0; i < 60 && !(partial?.content?.length > 0); i++) {
      await new Promise((r) => setTimeout(r, 50));
      partial = onDisk();
    }
    assert.equal(partial.interrupted, true);
    assert.ok(partial.content.length > 0 && partial.content.length < words.length, `partial length ${partial.content.length}`);

    // the end: complete, no longer interrupted
    for (let i = 0; i < 200; i++) {
      const n = onDisk();
      if (!n.interrupted) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const done = onDisk();
    assert.equal(done.interrupted, undefined);
    assert.equal(done.content, words);
  } finally {
    srv.close();
    mock.close();
  }
});
