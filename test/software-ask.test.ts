// The question about new software, through the real server: a dialog when no reply runs, "nobody there" without a
// window, and never a yes from a paired phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
for (const k of ['CRUZ_HOME', 'CRUZ_DATA', 'CRUZ_TOOLS', 'CRUZ_PROJECTS_DIR']) process.env[k] = tmp('cruz-ask-');
process.env.CRUZ_GUI_TOKEN = 'tok';
process.env.CRUZ_GUI_PORT = '0';

// a fresh Windows machine takes up to 10 s to start each program for the first time, longer with every test running
test('dialog, Settings routes, and nobody there', { timeout: process.platform === 'win32' ? 240_000 : 60_000 }, async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const { askInstall } = await import('../engine/software.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  const info = { id: 'x', name: 'X', why: 'A test.' };
  const ac = new AbortController();
  try {
    assert.equal(await askInstall(info, ['Install', 'Not now']), -2, 'no window: no waiting');
    let buf = '';
    const listen = async () => {
      const rd = (await fetch(`${base}/events?token=tok`, { signal: ac.signal })).body!.getReader();
      void (async () => {
        for (;;) buf += new TextDecoder().decode((await rd.read()).value);
      })().catch(() => {});
    };
    const until = async (re: RegExp) => {
      for (let i = 0; i < 100; i++) {
        const m = buf.match(re);
        if (m) return m;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`never saw ${re}`);
    };
    await listen();
    await until(/"hello"/);
    const p = askInstall(info, ['Install', 'Not now']);
    const id = (await until(/"install_ask","id":"(ask\d+)"/))[1];
    buf = '';
    await listen(); // a window opened later gets the question too
    await until(new RegExp(`"install_ask","id":"${id}"`));
    assert.equal((await call('/api/answer', { id, value: 0 })).ok, true);
    assert.equal(await p, 0);
    await until(/"install_done"/);

    // a paired phone sees no Install, and saying yes anyway is refused; Not now is fine
    const port = 47900 + Math.floor(Math.random() * 90);
    assert.equal((await call('/api/devices', { enabled: true, port })).running, true);
    const dev = (p: string, o: { cookie?: string; body?: string; form?: boolean } = {}) =>
      new Promise<{ status: number; cookie: string }>((ok) => http.request({ host: '127.0.0.1', port, path: p, method: o.body ? 'POST' : 'GET', headers: { host: `127.0.0.1:${port}`, cookie: o.cookie ?? '', 'x-cruz-client': '1', 'content-type': o.form ? 'application/x-www-form-urlencoded' : 'application/json' } }, (r) => (r.resume(), ok({ status: r.statusCode!, cookie: String(r.headers['set-cookie']?.[0] ?? '').split(';')[0] }))).end(o.body));
    const code = new URL((await call('/api/devices/pair', {})).pair.urls[0].url).searchParams.get('c');
    const { cookie } = await dev('/pair', { body: `c=${code}`, form: true });
    const q = askInstall(info, ['Install', 'Always for this app', 'Not now']);
    const id2 = (await until(new RegExp(`"install_ask","id":"(?!${id}")(ask\\d+)"`)))[1];
    for (const value of [0, 1, '0', null, 'Install']) assert.equal((await dev('/api/answer', { cookie, body: JSON.stringify({ id: id2, value }) })).status, 403, String(value));
    for (const x of ['install', 'remove', 'check']) assert.equal((await dev(`/api/software/${x}`, { cookie, body: '{"id":"go"}' })).status, 403);
    assert.equal((await dev('/api/software', { cookie })).status, 403);
    assert.equal((await dev('/api/answer', { cookie, body: JSON.stringify({ id: id2, value: 2 }) })).status, 200);
    assert.equal(await q, 2);
    await call('/api/devices', { enabled: false });

    const list = (await call('/api/software')).software;
    assert.ok(list.some((x: any) => x.id === 'java') && list.some((x: any) => x.id === 'python'));
    assert.match((await call('/api/software/install', { id: '../x' })).error, /Unknown/);
  } finally {
    ac.abort();
    srv.close();
  }
});
