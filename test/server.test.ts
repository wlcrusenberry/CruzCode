// The app's engine end to end against a fake Tiiny: connect (lists models), save the connection, send a
// message, stream events, and find the reply (with its artifact) saved in the conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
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

test('benchmark API: run a task against a connection, follow it, read the report; assist settings save', async () => {
  const { toolResults } = await import('./mock-server.ts');
  const mock = await startMock({
    script: (msgs) => {
      const n = toolResults(msgs).length;
      if (n === 0) return { calls: [{ name: 'Write', args: { file_path: 'total.txt', content: '50\n' } }] };
      return { text: 'Wrote 50 to total.txt.' };
    },
  });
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
  const ac = new AbortController();
  try {
    await call('/api/config', { profiles: { Mock: { type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' } }, activeProfile: 'Mock' });
    // assist settings: saved, validated, echoed back
    assert.equal((await call('/api/config', { assist: { enabled: true, planner: 'Mock/other-model' } })).status, 200);
    assert.deepEqual((await call('/api/config')).json.assist, { enabled: true, planner: 'Mock/other-model' });
    assert.equal((await call('/api/config', { assist: { planner: 'not a model' } })).status, 400);
    await call('/api/config', { assist: { planner: 'off' } });

    const first = await call('/api/bench');
    assert.ok(first.json.tasks.length >= 10);
    assert.equal(first.json.running, null);
    assert.equal((await call('/api/bench/run', { profile: 'Nope', model: 'x' })).status, 400);

    const finished = (async () => {
      const r = await fetch(`${base}/events?token=test-token`, { signal: ac.signal });
      const reader = r.body!.getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return null;
        buf += new TextDecoder().decode(value);
        for (const line of buf.split('\n')) {
          if (!line.startsWith('data:')) continue;
          try {
            const e = JSON.parse(line.slice(5));
            if (e.type === 'bench' && e.finished) return e.finished;
          } catch {}
        }
      }
    })().catch(() => null);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await call('/api/bench/run', { profile: 'Mock', model: 'qwen3-30b', tasks: ['count-lines'] })).status, 200);
    assert.equal((await call('/api/bench/run', { profile: 'Mock', model: 'qwen3-30b' })).status, 409, 'one run at a time');
    const done: any = await Promise.race([finished, new Promise((r) => setTimeout(() => r('timeout'), 15000))]);
    assert.equal(done.passed, 1, JSON.stringify(done));
    const listed = (await call('/api/bench')).json;
    assert.equal(listed.running, null);
    assert.equal(listed.reports[0].id, done.id);
    const rep = (await call(`/api/bench/report?id=${done.id}`)).json.report;
    assert.equal(rep.results[0].task, 'count-lines');
    assert.equal((await call('/api/bench/report?id=../../etc')).status, 400);
    // the result taught Auto
    const stats = (await call('/api/route-stats')).json.stats;
    assert.equal(stats['code|Mock|qwen3-30b']?.ok, 1);
  } finally {
    ac.abort();
    srv.close();
    mock.close();
  }
});

test('skills, backgrounds and team settings over the API', async () => {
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
    // skills
    assert.equal((await call('/api/skills/create', { name: 'api-skill', description: 'Test skill', body: 'Do the thing' })).status, 200);
    const sk = (await call('/api/skills')).json.skills.find((s: any) => s.name === 'api-skill');
    assert.equal(sk.source, 'yours');
    assert.equal(sk.enabled, true);
    await call('/api/skills/toggle', { name: 'api-skill', enabled: false });
    assert.equal((await call('/api/skills')).json.skills.find((s: any) => s.name === 'api-skill').enabled, false);
    const md = Buffer.from('---\nname: uploaded\ndescription: From an upload\n---\nhi').toString('base64');
    assert.equal((await call('/api/skills/install', { fileName: 'u.md', data: md })).json.skill.name, 'uploaded');
    assert.equal((await call('/api/skills/delete', { name: 'build-app' })).status, 400, "built-in skills can't be deleted");
    assert.equal((await call('/api/skills/delete', { name: 'api-skill' })).status, 200);

    // backgrounds: only real pictures, served back with the token, deletable
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
    assert.equal((await call('/api/backgrounds', { fileName: 'fake.png', data: Buffer.from('not a png').toString('base64') })).status, 400);
    assert.equal((await call('/api/backgrounds', { fileName: 'x.exe', data: png.toString('base64') })).status, 400);
    const up = await call('/api/backgrounds', { fileName: 'My beach.png', data: png.toString('base64') });
    assert.equal(up.status, 200);
    assert.deepEqual((await call('/api/backgrounds')).json.backgrounds, [{ id: up.json.id, name: 'My beach' }]);
    const got = await fetch(`${base}/api/backgrounds/file?id=${up.json.id}&token=test-token`);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), png);
    assert.equal((await fetch(`${base}/api/backgrounds/file?id=${up.json.id}`)).status, 401);
    assert.equal((await fetch(`${base}/api/backgrounds/file?id=../config&token=test-token`)).status, 404);
    await call('/api/backgrounds/delete', { id: up.json.id });
    assert.deepEqual((await call('/api/backgrounds')).json.backgrounds, []);

    // team settings
    assert.equal((await call('/api/config', { team: { mode: 'off', maxAgents: 9, worker: 'auto' } })).status, 200);
    assert.deepEqual((await call('/api/config')).json.team, { mode: 'off', maxAgents: 6, worker: 'auto' });
    assert.equal((await call('/api/config', { team: { worker: 'bad model' } })).status, 400);
  } finally {
    await srv.close();
  }
});

test('phones and tablets: off by default; their own key; IP or .local host only; desktop-only endpoints refused', async () => {
  const { startGuiServer, deviceHostOk, localHostName } = await import('../engine/server.ts');
  assert.ok(deviceHostOk('192.168.1.20:47830', 47830));
  assert.ok(deviceHostOk(`${localHostName()}.local:47830`, 47830));
  assert.ok(!deviceHostOk('evil.example.com:47830', 47830), 'DNS rebinding');
  assert.ok(!deviceHostOk('192.168.1.20:9999', 47830));
  assert.ok(!deviceHostOk(undefined, 47830));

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
    assert.equal((await call('/api/devices')).json.running, false);
    const port = 47000 + Math.floor(Math.random() * 800);
    const on = (await call('/api/devices', { enabled: true, port })).json;
    assert.equal(on.running, true, on.error);
    const key = new URL(on.urls.at(-1)).searchParams.get('token')!;
    assert.ok(key && key !== 'test-token', 'its own key');
    const dev = (p: string, k: string, host?: string) => {
      return new Promise<number>((resolve) =>
        http.get({ host: '127.0.0.1', port, path: p, headers: { 'x-cruz-token': k, host: host ?? `127.0.0.1:${port}` } }, (r: any) => (r.resume(), resolve(r.statusCode))),
      );
    };
    assert.equal(await dev('/api/state', key), 200);
    assert.equal(await dev('/api/state', 'test-token'), 401, "the app's key doesn't work from a phone");
    assert.equal(await dev('/api/state', key, `rebind.example:${port}`), 403);
    assert.equal(await dev('/api/devices', key), 403, 'a phone cannot change device access');
    // a new key signs devices out
    const rotated = (await call('/api/devices', { rotate: true })).json;
    assert.equal(await dev('/api/state', key), 401);
    assert.equal(await dev('/api/state', new URL(rotated.urls.at(-1)).searchParams.get('token')!), 200);
    const off = (await call('/api/devices', { enabled: false })).json;
    assert.equal(off.running, false);
    assert.equal((await call('/api/devices', { port: 80 })).status, 400);
  } finally {
    srv.close();
  }
});

test('the app keeps the same port each launch, and moves aside when it is taken', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const prevPort = process.env.CRUZ_GUI_PORT;
  delete process.env.CRUZ_GUI_PORT;
  process.env.CRUZ_GUI_APP = '1';
  try {
    const a = await startGuiServer({});
    const b = await startGuiServer({}); // a second one finds the port taken
    assert.equal(a.port, 47317);
    assert.notEqual(b.port, 47317);
    assert.ok(b.port > 0);
    a.close();
    b.close();
  } finally {
    delete process.env.CRUZ_GUI_APP;
    if (prevPort !== undefined) process.env.CRUZ_GUI_PORT = prevPort;
    process.stdout.write = out;
  }
});
