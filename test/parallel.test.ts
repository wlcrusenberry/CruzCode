// Conversations run in parallel: each turn's events and saved reply stay in its own conversation, stopping one
// leaves the others running, and a Tiiny (one model at a time) queues the second turn instead of overloading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-par-home-');
process.env.CRUZ_DATA = tmp('cruz-par-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-par-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';

const lastUser = (msgs: any[]) => String([...msgs].reverse().find((m) => m.role === 'user')?.content ?? '');

test('two chats answer at the same time, each with its own reply; stop affects one', async () => {
  const mock = await startMock({ delayMs: 15, script: (msgs) => ({ text: `Reply about ${lastUser(msgs)}. ` + 'more words '.repeat(40) }) });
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
  // collect events
  const ac = new AbortController();
  const events: any[] = [];
  void (async () => {
    const r = await fetch(`${base}/events?token=test-token`, { signal: ac.signal });
    const reader = r.body!.getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buf += new TextDecoder().decode(value);
      const parts = buf.split('\n\n');
      buf = parts.pop()!;
      for (const p of parts) if (p.startsWith('data: ')) events.push(JSON.parse(p.slice(6)));
    }
  })();
  const waitIdle = async (ids: string[]) => {
    for (let i = 0; i < 300; i++) {
      const running = (await call('/api/state')).json.running as any[];
      if (!running.some((r) => ids.includes(r.conv))) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('turns never ended');
  };
  try {
    await call('/api/config', { profiles: { P: { type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' } }, activeProfile: 'P' });
    const a = (await call('/api/conversations', { mode: 'chat', model: 'qwen3-30b' })).json.conv.id;
    const b = (await call('/api/conversations', { mode: 'chat', model: 'qwen3-30b' })).json.conv.id;
    await new Promise((r) => setTimeout(r, 100));
    const [ra, rb] = await Promise.all([call('/api/send', { conv: a, text: 'apples' }), call('/api/send', { conv: b, text: 'boats' })]);
    assert.equal(ra.status, 200, JSON.stringify(ra.json));
    assert.equal(rb.status, 200, JSON.stringify(rb.json));
    // both running at once
    let both = false;
    for (let i = 0; i < 40 && !both; i++) {
      const running = (await call('/api/state')).json.running as any[];
      both = running.length === 2;
      if (!both) await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(both, 'two turns ran in parallel');
    // a second message to a busy chat is refused; the other chat is unaffected
    assert.equal((await call('/api/send', { conv: a, text: 'again' })).status, 409);
    await waitIdle([a, b]);
    const reply = async (id: string) => ((Object.values((await call(`/api/conversations/${id}`)).json.conv.nodes) as any[]).find((n) => n.role === 'assistant')).content as string;
    assert.match(await reply(a), /^Reply about apples/);
    assert.match(await reply(b), /^Reply about boats/);
    // every streamed text event went to the right conversation
    const textOf = (id: string) => events.filter((e) => e.type === 'ev' && e.conv === id && e.e.type === 'text').map((e) => e.e.text).join('');
    assert.match(textOf(a), /apples/);
    assert.doesNotMatch(textOf(a), /boats/);
    assert.match(textOf(b), /boats/);
    assert.doesNotMatch(textOf(b), /apples/);

    // stop one: the other finishes
    await Promise.all([call('/api/send', { conv: a, text: 'cats' }), call('/api/send', { conv: b, text: 'dogs' })]);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal((await call('/api/stop', { conv: a })).json.stopped, 1);
    await waitIdle([a, b]);
    const last = async (id: string) => {
      const c = (await call(`/api/conversations/${id}`)).json.conv;
      return c.nodes[c.current];
    };
    assert.equal((await last(a)).stopped, true);
    assert.ok(!(await last(b)).stopped);
    assert.match((await last(b)).content, /^Reply about dogs/);
    assert.ok((await last(b)).content.length > 300, 'b finished in full');
  } finally {
    ac.abort();
    srv.close();
    mock.close();
  }
});

test('a Tiiny takes one turn at a time: the second chat waits its turn', async () => {
  const mock = await startMock({ delayMs: 10, script: (msgs) => ({ text: `Reply about ${lastUser(msgs)}. ` + 'x '.repeat(80) }) });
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
    await call('/api/config', { profiles: { T: { type: 'tiiny', url: mock.url, model: 'qwen3-30b' } }, activeProfile: 'T' });
    const a = (await call('/api/conversations', { mode: 'chat', model: 'qwen3-30b' })).json.conv.id;
    const b = (await call('/api/conversations', { mode: 'chat', model: 'qwen3-30b' })).json.conv.id;
    await call('/api/send', { conv: a, text: 'first' });
    await new Promise((r) => setTimeout(r, 30));
    await call('/api/send', { conv: b, text: 'second' });
    let waited = false;
    for (let i = 0; i < 300; i++) {
      const running = (await call('/api/state')).json.running as any[];
      if (running.some((r) => r.conv === b && /Waiting for the model server/.test(r.status ?? ''))) waited = true;
      if (!running.length) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(waited, 'the second turn waited for the first');
    const chatCalls = mock.requests.length;
    assert.ok(chatCalls >= 2);
    const c = (await call(`/api/conversations/${b}`)).json.conv;
    assert.match(c.nodes[c.current].content, /^Reply about second/);
  } finally {
    srv.close();
    mock.close();
  }
});
