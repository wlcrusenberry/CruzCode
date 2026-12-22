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
process.env.CRUZ_INSTALLER_DRY = '1'; // never open a real Terminal from tests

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

test('phones and tablets: off by default; pair with a one-time code; each device has its own revocable key', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const { deviceHostOk, localHostName, deviceName, isTailscale } = await import('../engine/devices.ts');
  assert.ok(deviceHostOk('192.168.1.20:47830', 47830));
  assert.ok(deviceHostOk(`${localHostName()}.local:47830`, 47830));
  assert.ok(!deviceHostOk('evil.example.com:47830', 47830), 'DNS rebinding');
  assert.ok(!deviceHostOk('192.168.1.20:9999', 47830));
  assert.ok(!deviceHostOk(undefined, 47830));
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.ok(isTailscale('100.101.102.103') && isTailscale('::ffff:100.64.0.1') && !isTailscale('100.128.0.1') && !isTailscale('192.168.1.2'));

  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const port = 47000 + Math.floor(Math.random() * 800);
  type R = { status: number; cookie?: string; location?: string; body: string };
  const dev = (p: string, o: { cookie?: string; host?: string; method?: string; header?: boolean; body?: string } = {}) =>
    new Promise<R>((resolve) => {
      const r = http.request(
        { host: '127.0.0.1', port, path: p, method: o.method ?? 'GET', headers: { host: o.host ?? `127.0.0.1:${port}`, ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.header ? { 'x-cruz-client': '1' } : {}), 'content-type': o.body ? 'application/x-www-form-urlencoded' : 'application/json' } },
        (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode!, cookie: String(res.headers['set-cookie']?.[0] ?? '').split(';')[0] || undefined, location: res.headers.location, body }));
        },
      );
      if (o.method === 'POST') r.end(o.body ?? '{}');
      else r.end();
    });
  try {
    assert.equal((await call('/api/devices')).json.running, false);
    assert.equal((await call('/api/devices/pair', {})).status, 400, 'no pairing while off');
    const on = (await call('/api/devices', { enabled: true, port })).json;
    assert.equal(on.running, true, on.error);
    assert.equal(on.pair, null, 'no code until asked');
    // not paired: a page telling you how, and no API
    assert.equal((await dev('/')).status, 401);
    assert.equal((await dev('/api/state')).status, 401);
    // pair: the link carries a one-time code, never a key
    const pair = (await call('/api/devices/pair', {})).json.pair;
    const link = new URL(pair.urls[0].url);
    assert.ok(pair.expires > Date.now() && link.pathname === '/pair' && !link.search.includes('token'));
    // opening the link (or a link preview fetching it) only shows a button; it doesn't use the code
    const shown = await dev(link.pathname + link.search);
    assert.equal(shown.status, 200);
    assert.match(shown.body, /Pair this device/);
    assert.equal(shown.cookie, undefined);
    assert.equal((await dev(link.pathname + link.search)).status, 200, 'still valid after being looked at');
    const paired = await dev('/pair', { method: 'POST', body: `c=${link.searchParams.get('c')}` });
    assert.equal(paired.status, 303);
    assert.match(paired.cookie ?? '', /^cruz_device=/);
    assert.equal((await dev('/pair', { method: 'POST', body: `c=${link.searchParams.get('c')}` })).status, 401, 'a code works once');
    assert.equal((await dev(link.pathname + link.search)).status, 401);
    const cookie = paired.cookie!;
    assert.equal((await dev('/api/state', { cookie })).status, 200);
    assert.equal((await dev('/api/state', { cookie, host: `rebind.example:${port}` })).status, 403);
    assert.equal((await dev('/api/devices', { cookie })).status, 403, 'a phone cannot change device access');
    assert.equal((await dev('/api/github/install', { cookie, method: 'POST', header: true, body: '{"tool":"gh"}' })).status, 403, 'a phone cannot start installs on this computer');
    assert.equal((await dev('/api/conversations/x/update', { cookie, method: 'POST' })).status, 403, 'writes need the page header');
    assert.notEqual((await dev('/api/conversations/x/update', { cookie, method: 'POST', header: true })).status, 403);
    // a phone can pick a model, but not send a saved key to another address, or change where updates come from
    await call('/api/config', { profiles: { PhoneLab: { type: 'openai', url: 'http://127.0.0.1:9', apiKey: 'sk-lab', model: 'a' } } });
    const phone = (body: any) => dev('/api/config', { cookie, method: 'POST', header: true, body: JSON.stringify(body) });
    assert.equal((await phone({ profiles: { PhoneLab: { url: 'http://192.0.2.1' } } })).status, 403);
    assert.equal((await phone({ profiles: { PhoneLab: null } })).status, 403);
    assert.equal((await phone({ profiles: { Other: { type: 'openai', url: 'http://192.0.2.1' } } })).status, 403);
    assert.equal((await phone({ updateFeed: 'http://192.0.2.1/latest.json' })).status, 403);
    assert.equal((await phone({ profiles: { PhoneLab: { model: 'b' } } })).status, 200);
    for (const p of ['/api/connect', '/api/open', '/api/export-all', '/api/skills/install-url', '/api/update/install', '/api/backups/restore'])
      assert.equal((await dev(p, { cookie, method: 'POST', header: true, body: '{}' })).status, 403, p);
    // nor work in folders CruzCode doesn't know, agree to Auto-approve, trust a project, or read what keys are set to
    const ask = (p: string, body: any) => dev(p, { cookie, method: 'POST', header: true, body: JSON.stringify(body) });
    for (const [p, b] of [['/api/write-project', { name: 'x', folder: os.tmpdir(), files: [] }], ['/api/conversations', { mode: 'project', folder: os.homedir() }], ['/api/projects', { name: 'x', folder: '/etc' }], ['/api/git/clone', { url: 'https://github.com/a/b.git', dest: os.tmpdir() }], ['/api/auto-approve', { agree: 2 }], ['/api/trust', { conv: 'x', yes: true }]] as const)
      assert.equal((await ask(p, b)).status, 403, p);
    assert.equal((await ask('/api/conversations', { mode: 'chat' })).status, 200);
    await call('/api/config', { profiles: { PhoneLab: { headers: { 'X-Key': 'sk-header' } } } });
    assert.ok(!JSON.stringify((await call('/api/config')).json).includes('sk-header'));
    assert.equal((await dev('/api/diagnostics', { cookie })).status, 403);
    await call('/api/config', { profiles: { PhoneLab: { headers: { 'X-Key': '••••' } } } });
    assert.ok(fs.readFileSync(path.join(process.env.CRUZ_HOME!, 'config.json'), 'utf8').includes('sk-header'), 'saving the hidden value keeps the real one');
    await call('/api/config', { profiles: { PhoneLab: null } });
    // the key is stored only as a hash
    const listed = (await call('/api/devices')).json.devices;
    assert.equal(listed.length, 1);
    assert.ok(!JSON.stringify(listed).includes(cookie.split('=')[1]));
    // remove it: signed out at once
    await call('/api/devices/remove', { id: listed[0].id });
    assert.equal((await dev('/api/state', { cookie })).status, 401);
    // Tailscale only: a Wi-Fi connection (here, loopback) is refused
    await call('/api/devices', { tailscaleOnly: true });
    assert.equal((await dev('/')).status, 403);
    const off = (await call('/api/devices', { enabled: false, tailscaleOnly: false })).json;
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
  const fixed = 48000 + Math.floor(Math.random() * 900); // the real app's 47317 may be in use by an installed Cruz
  process.env.CRUZ_APP_PORT = String(fixed);
  const open: { close: () => void }[] = [];
  try {
    const a = await startGuiServer({});
    open.push(a);
    const b = await startGuiServer({}); // a second one finds the port taken
    open.push(b);
    assert.equal(a.port, fixed);
    assert.notEqual(b.port, fixed);
    assert.ok(b.port > 0);
  } finally {
    for (const s of open) s.close();
    delete process.env.CRUZ_GUI_APP;
    delete process.env.CRUZ_APP_PORT;
    if (prevPort !== undefined) process.env.CRUZ_GUI_PORT = prevPort;
    process.stdout.write = out;
  }
});

test('Auto skips models that cannot chat, and if one slips through it retries with the next model', async () => {
  const IMAGE = 'abenzerps/Qwen-Image-2.1-Uncensored-Quantized';
  const mock = await startMock({
    // what a Tiiny really sends for an image model, plus one with no metadata that still can't chat
    extraModels: [
      { id: IMAGE, type: 'Text-to-Image', capabilities: ['image'], supports_chat: false, supports_vision: false, thinking: { supported: false, toggleable: false } },
      { id: 'pixel-maker' },
    ],
    running: [IMAGE, 'pixel-maker'],
    noChat: [IMAGE, 'pixel-maker'],
    script: () => ({ text: 'Hi there!' }),
  });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'x-cruz-client': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const ac = new AbortController();
  try {
    await call('/api/config', { profiles: { Tiiny: { type: 'tiiny', url: mock.url, model: 'auto' } }, activeProfile: 'Tiiny', autoRoute: true });
    const conn = await call('/api/connect', { type: 'tiiny', url: mock.url, apiKey: '' });
    assert.equal(conn.json.ok, true, JSON.stringify(conn.json));
    const id = (await call('/api/conversations', { mode: 'chat', model: '@auto' })).json.conv.id;
    const r = await fetch(`${base}/events?token=test-token`, { signal: ac.signal });
    const reader = r.body!.getReader();
    let buf = '';
    const ended = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += new TextDecoder().decode(value);
        if (buf.includes('"turn_end"')) return;
      }
    })();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await call('/api/send', { conv: id, text: 'Hello' })).status, 200);
    await Promise.race([ended, new Promise((_, no) => setTimeout(() => no(new Error('no reply in 10 s')), 10000))]);

    const saved = (await call(`/api/conversations/${id}`)).json.conv;
    const replies = (Object.values(saved.nodes) as any[]).filter((n) => n.role === 'assistant');
    assert.equal(replies.length, 1, 'the failed attempt leaves no trace');
    assert.equal(replies[0].error, undefined);
    assert.equal(replies[0].model, 'qwen3-30b');
    assert.match(replies[0].content, /Hi there/);
    assert.equal(saved.current, replies[0].id);
    // the image model was never asked to chat; the nameless one was tried once and then skipped
    const asked = mock.requests.map((q) => q.model);
    assert.ok(!asked.includes(IMAGE), asked.join(', '));
    assert.equal(asked.filter((m) => m === 'pixel-maker').length, 1, asked.join(', '));
    // the next message goes straight to a chat model
    mock.requests.length = 0;
    buf = '';
    const again = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += new TextDecoder().decode(value);
        if (buf.includes('"turn_end"')) return;
      }
    })();
    await call('/api/send', { conv: id, text: 'Hello again' });
    await Promise.race([again, new Promise((_, no) => setTimeout(() => no(new Error('no reply in 10 s')), 10000))]);
    assert.deepEqual(mock.requests.map((q) => q.model).filter((m) => m !== 'qwen3-30b'), []);
  } finally {
    ac.abort();
    srv.close();
    mock.close();
  }
});

test('Settings can open the Git and GitHub CLI installers; a paired phone cannot', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'x-cruz-client': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    const info = (await call('/api/github')).json;
    for (const k of ['git', 'ghInstalled', 'ghCli']) assert.equal(typeof info[k], 'boolean', k);
    assert.equal(info.platform, process.platform);
    assert.equal((await call('/api/github/install', { tool: 'rm -rf /' })).status, 400);
    const ok = await call('/api/github/install', { tool: 'gh' });
    assert.equal(ok.status, 200);
    assert.ok(ok.json.file.startsWith(process.env.CRUZ_HOME!), ok.json.file);
  } finally {
    srv.close();
  }
});

test('a chat moves to Code mode in one step: its own folder, and the same request answered again with tools', async () => {
  const mock = await startMock({ script: () => ({ text: 'Done.' }) });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'x-cruz-client': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const ac = new AbortController();
  const ends = (n: number) =>
    (async () => {
      const r = await fetch(`${base}/events?token=test-token`, { signal: ac.signal });
      const reader = r.body!.getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += new TextDecoder().decode(value);
        if ((buf.match(/"turn_end"/g) ?? []).length >= n) return;
      }
    })();
  const within = (p: Promise<any>) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no reply in 10 s')), 10000))]);
  try {
    await call('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url, model: 'qwen3-30b' } }, activeProfile: 'Pocket' });
    const id = (await call('/api/conversations', { mode: 'chat', model: 'qwen3-30b', profile: 'Pocket' })).json.conv.id;
    let ended = ends(1);
    await new Promise((r) => setTimeout(r, 100));
    await call('/api/send', { conv: id, text: 'Build my timer app into a DMG' });
    await within(ended);
    const toolNames = (q: any) => (q.tools ?? []).map((t: any) => t.function?.name);
    assert.ok(!toolNames(mock.requests.at(-1)).includes('Bash'), 'chat mode cannot run commands');

    ended = ends(1);
    await new Promise((r) => setTimeout(r, 100));
    const moved = await call(`/api/conversations/${id}/to-code`, { rerun: true });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.equal(moved.json.created, true);
    assert.ok(moved.json.folder.startsWith(process.env.CRUZ_PROJECTS_DIR!), moved.json.folder);
    assert.ok(fs.statSync(moved.json.folder).isDirectory());
    await within(ended);

    const c = (await call(`/api/conversations/${id}`)).json.conv;
    assert.equal(c.mode, 'project');
    assert.equal(c.folder, moved.json.folder);
    const nodes = Object.values(c.nodes) as any[];
    const users = nodes.filter((n) => n.role === 'user');
    const replies = nodes.filter((n) => n.role === 'assistant');
    assert.equal(users.length, 1, 'the request is not repeated');
    assert.equal(replies.length, 2, 'the Code mode answer sits beside the chat answer');
    assert.ok(replies.every((r) => r.parent === users[0].id));
    assert.equal(c.current, replies.sort((a, b) => a.createdAt - b.createdAt)[1].id);
    // the redo ran as the coding agent in that folder
    const req = mock.requests.at(-1);
    assert.ok(toolNames(req).includes('Bash') && toolNames(req).includes('Write'), 'Code mode can run commands and write files');
    assert.match(JSON.stringify(req.messages[0]), new RegExp(path.basename(moved.json.folder)));

    // moving again keeps the folder and asks nothing
    const n = mock.requests.length;
    const again = await call(`/api/conversations/${id}/to-code`, {});
    assert.equal(again.json.created, false);
    assert.equal(again.json.folder, moved.json.folder);
    assert.equal(mock.requests.length, n);
    // a new chat's Code button gets a fresh folder of its own
    const f1 = (await call('/api/project-folder', { name: 'My app' })).json.folder;
    const f2 = (await call('/api/project-folder', { name: 'My app' })).json.folder;
    assert.notEqual(f1, f2);
    assert.match(path.basename(f2), /^My app-\d+$/);
  } finally {
    ac.abort();
    srv.close();
    mock.close();
  }
});
