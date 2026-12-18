// The app's engine end to end against a fake Tiiny: connect (lists models), save the connection, send a
// message, stream events, and find the reply (with its artifact) saved in the conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-srv-home-');
process.env.CRUZ_DATA = tmp('cruz-srv-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-srv-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_GUI_PORT = '0';

test('connect lists models; a chat message streams a reply with an artifact and is saved', async () => {
  const mock = await startMock({
    script: () => ({ text: 'Here it is.\n\n<artifact id="hello" type="html" title="Hello page">\n<h1>Hello</h1>\n</artifact>\n\nDone.' }),
  });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any; // the server prints its URL
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    // no token, no API
    assert.equal((await fetch(base + '/api/state')).status, 401);

    const conn = await call('/api/connect', { type: 'tiiny', url: mock.url, apiKey: '' });
    assert.equal(conn.json.ok, true, JSON.stringify(conn.json));
    assert.deepEqual(conn.json.models.map((m: any) => m.id).sort(), ['other-model', 'qwen3-30b']);

    await call('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url, model: 'qwen3-30b' } }, activeProfile: 'Pocket' });
    const created = await call('/api/conversations', { mode: 'chat' });
    const id = created.json.conv.id;

    // listen for the end of the turn
    const ac = new AbortController();
    const ended = (async () => {
      const r = await fetch(`${base}/events?token=test-token`, { signal: ac.signal });
      const reader = r.body!.getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return false;
        buf += new TextDecoder().decode(value);
        if (buf.includes('"turn_end"')) return buf.includes('"turn_start"');
      }
    })();
    await new Promise((r) => setTimeout(r, 100));
    const sent = await call('/api/send', { conv: id, text: 'Make me a hello page' });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(await Promise.race([ended, new Promise((r) => setTimeout(() => r('timeout'), 10000))]), true);
    ac.abort();

    const saved = (await call(`/api/conversations/${id}`)).json.conv;
    const nodes = Object.values(saved.nodes) as any[];
    assert.equal(nodes.length, 2);
    const reply = nodes.find((n) => n.role === 'assistant');
    assert.match(reply.content, /<artifact id="hello" type="html"/);
    assert.match(saved.title, /hello page/i);
    // the request carried the artifact instructions to the model
    assert.match(JSON.stringify(mock.requests.at(-1)), /<artifact/);
  } finally {
    srv.close();
    mock.close();
  }
});
