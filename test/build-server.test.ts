// A Web App chat end to end with a scripted model: its own folder and starter, a real preview, a mistake that is
// caught and handed back, and the app routes. Needs internet once (Node's npm packages); skipped without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-bs-home-');
process.env.CRUZ_DATA = tmp('cruz-bs-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-bs-proj-');
process.env.CRUZ_TOOLS ??= path.join(os.tmpdir(), 'cruz-test-tools');
fs.writeFileSync(path.join(process.env.CRUZ_DATA, 'software.json'), '{"starter":"yes"}'); // the question itself: software-ask.test.ts
process.env.CRUZ_SAVE_DRY = tmp('cruz-bs-save-');
process.env.CRUZ_GUI_TOKEN = 'tok';
process.env.CRUZ_GUI_PORT = '0';

const GOOD = `export default function App() {\n  return <main className="p-8"><h1>Tea Timer</h1></main>;\n}\n`;
const BAD = `export default function App() {\n  return <main className="p-8"><h1>Tea Timer</main>;\n}\n`;

// 140 to 150 s is normal on GitHub's Windows machine, most of it npm install
test('a web app chat: starter, preview, a caught mistake, and the app routes', { timeout: process.platform === 'win32' ? 400_000 : 175_000 }, async (t) => {
  if (!(await fetch('https://registry.npmjs.org/react/latest').then((r) => r.ok, () => false))) return t.skip('no internet');
  const asked: string[] = [];
  const mock = await startMock({
    script: (msgs) => {
      const last = msgs.at(-1);
      if (last.role === 'tool' || String(last.content).includes('<tool_response')) return { text: 'Done.' };
      const user = String([...msgs].reverse().find((m: any) => m.role === 'user')?.content ?? '');
      asked.push(user);
      return { calls: [{ name: 'Write', args: { file_path: 'src/App.jsx', content: asked.length === 1 ? BAD : GOOD } }] };
    },
  });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const raw = (p: string, body?: any) => fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const call = async (p: string, body?: any) => (await raw(p, body)).json() as any;
  try {
    await call('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url } }, activeProfile: 'Pocket', autoValidate: true });
    await call('/api/refresh', { profile: 'Pocket' });
    const ac = new AbortController();
    const ended = (async () => {
      const r = await fetch(`${base}/events?token=tok`, { signal: ac.signal });
      const rd = r.body!.getReader();
      let buf = '';
      while (!buf.includes('"turn_end"')) buf += new TextDecoder().decode((await rd.read()).value);
    })();
    await new Promise((r) => setTimeout(r, 100));
    const sent = await call('/api/send', { text: 'Make a tea timer', build: 'web', appName: 'Tea Timer', mode: 'project' });
    assert.ok(sent.conv, JSON.stringify(sent));
    await ended;
    ac.abort();
    const conv = (await call(`/api/conversations/${sent.conv}`)).conv;
    assert.equal(conv.build, 'web');
    assert.equal(conv.permissionMode, 'acceptEdits');
    assert.ok(conv.folder.startsWith(process.env.CRUZ_PROJECTS_DIR!) && fs.existsSync(path.join(conv.folder, 'package.json')));
    // the broken file was caught and sent back with the place, and the second try passed
    assert.ok(asked.length >= 2, JSON.stringify(Object.values(conv.nodes).map((n: any) => n.blocks ?? n.content)));
    assert.match(asked[1], /App\.jsx/);
    assert.equal(fs.readFileSync(path.join(conv.folder, 'src/App.jsx'), 'utf8'), GOOD);
const logs = Object.values(conv.nodes).flatMap((n: any) => (n.blocks ?? []).filter((x: any) => x.t === 'log').map((x: any) => x.text));
    assert.equal(logs.filter((l) => l.startsWith('✗')).length, 1, logs.join('\n'));
    assert.match(logs.at(-1), /^✓ Validation passed: the app builds, app rules/);
    assert.doesNotMatch(asked[1], /node_modules/, 'no stack trace of the build tool');

    const st = await call(`/api/app/${conv.id}/open`, {});
    assert.ok(['starting', 'ready', 'setup'].includes(st.app.phase), JSON.stringify(st.app));
    let app = st.app;
    for (let i = 0; i < 100 && app.phase !== 'ready'; i++) (await new Promise((r) => setTimeout(r, 200)), (app = (await call(`/api/app/${conv.id}/state`)).app));
    assert.equal(app.phase, 'ready', JSON.stringify(app));
    const page = await (await fetch(`http://127.0.0.1:${app.port}/`)).text();
    assert.match(page, /cruzPreview/);
    // the design tools: the page script, code that says where each part comes from, and the check itself
    assert.match(page, /cruzDesign/);
    const code = await (await fetch(`http://127.0.0.1:${app.port}/src/App.jsx`)).text();
    const react = code.match(/"([^"]*react_jsx-dev-runtime\.js\?v=[^"]*)"/)![1];
    assert.match(react, /&cruz=1$/);
    assert.match(await (await fetch(`http://127.0.0.1:${app.port}${react}`)).text(), /data-cruz-at/);
    const file = path.join(conv.folder, 'src/App.jsx');
    const watch = new AbortController();
    const looks: number[] = [];
    // stands in for the window: the heading is faint until its color is in the code, and one thing no rule can mend
    const windowDone = (async () => {
      const rd = (await fetch(`${base}/events?token=tok`, { signal: watch.signal })).body!.getReader();
      let buf = '';
      for (;;) {
        buf += new TextDecoder().decode((await rd.read()).value);
        for (const m of buf.matchAll(/data: (\{"type":"app_measure".*\})\n/g)) {
          const e = JSON.parse(m[1]);
          if (looks.includes(e.id)) continue;
          looks.push(e.id);
          assert.equal(e.conv, conv.id);
          assert.deepEqual(e.sizes, ['phone', 'tablet', 'computer']);
          await call(`/api/app/${conv.id}/measured`, { id: e.id, pages: 'started' });
          const src = fs.readFileSync(file, 'utf8');
          const col = src.split('\n')[1].indexOf('<h1') + 1;
          const h1 = { tag: 'h1', cls: '', at: `${file}:2:${col}`, near: '', text: 'Tea Timer', bad: 3 };
          await call(`/api/app/${conv.id}/measured`, { id: e.id, pages: [{ size: 'phone', problems: [...(src.includes('text-[#333333]') ? [] : [{ ...h1, size: 'phone', kind: 'contrast', what: 'faint', cure: { color: '#333333' } }]), { ...h1, size: 'phone', kind: 'cut-off', what: 'cut' }] }] });
        }
      }
    })().catch(() => {});
    await new Promise((r) => setTimeout(r, 100));
    const seen = await call(`/api/app/${conv.id}/design`, {});
    assert.deepEqual(seen.design.problems.map((x: any) => x.kind).sort(), ['contrast', 'cut-off'], JSON.stringify(seen).slice(0, 800));
    assert.equal(fs.readFileSync(file, 'utf8'), GOOD, 'only looking changes nothing');
    const put = await call(`/api/app/${conv.id}/design`, { repair: true });
    assert.deepEqual([put.design.problems.map((x: any) => x.kind), put.design.repaired, put.canUndo], [['cut-off'], ['Made faint text easier to read'], true]);
    assert.match(fs.readFileSync(file, 'utf8'), /<h1 className="text-\[#333333\]">/);
    assert.match((await call(`/api/app/${conv.id}/design-fix`, {})).text, /src\/App\.jsx, line 2.*cut/);
    await call(`/api/app/${conv.id}/edit`, { undo: true });
    assert.equal(fs.readFileSync(file, 'utf8'), GOOD);
    // a click in the preview: words, a look, and a look that isn't allowed
    const spotAt = `${file}:2:${GOOD.split('\n')[1].indexOf('<h1') + 1}`;
    await call(`/api/app/${conv.id}/edit`, { at: spotAt, was: 'Tea Timer', words: 'Tea & time' });
    await call(`/api/app/${conv.id}/edit`, { at: spotAt, look: { 'font-size': '30px' } });
    assert.match(fs.readFileSync(file, 'utf8'), /<h1 className="text-\[30px\]\/\[1\.15\]">Tea &amp; time<\/h1>/);
    assert.match((await call(`/api/app/${conv.id}/edit`, { at: spotAt, look: { color: 'url(x)' } })).error, /can’t be set/);
    await call(`/api/app/${conv.id}/edit`, { undo: true });
    await call(`/api/app/${conv.id}/edit`, { undo: true });
    assert.equal(fs.readFileSync(file, 'utf8'), GOOD);
    watch.abort();
    await windowDone;
    // no window: says so, and soon
    const t0 = Date.now();
    assert.match((await call(`/api/app/${conv.id}/design`, {})).error, /preview has to be open/);
    assert.ok(Date.now() - t0 < 6000);
    // another site can't reach the preview by pointing its own name at this computer
    const status = await new Promise((res, rej) => http.get({ host: '127.0.0.1', port: app.port, path: '/', headers: { host: 'evil.example' } }, (r) => (r.resume(), res(r.statusCode))).on('error', rej));
    assert.equal(status, 403);

    // what the page reports shows up, and Check Application answers
    await call(`/api/app/${conv.id}/report`, { kind: 'runtime', data: 'ReferenceError: tea is not defined' });
    assert.match((await call(`/api/app/${conv.id}/state`)).app.problem.message, /tea is not defined/);
    const chk = await call(`/api/app/${conv.id}/check`, {});
    assert.ok(chk.report ?? chk.verdict, JSON.stringify(chk).slice(0, 300));
    assert.ok(!/approved/i.test(JSON.stringify(chk)));
    // publishing needs a clear yes, and a key
    assert.equal((await raw(`/api/app/${conv.id}/publish`, { host: 'cloudflare', name: 'tea' })).ok, false);
    assert.match((await call(`/api/app/${conv.id}/publish`, { host: 'cloudflare', name: 'tea', confirmed: true })).error, /connect|key/i);
    // the zip leaves packages out
    const z = await call(`/api/app/${conv.id}/export`, {});
    assert.ok(z.path, JSON.stringify(z));
    assert.ok(fs.statSync(z.path).size < 2_000_000);
    // a plain chat has no app
    const plain = (await call('/api/conversations', { mode: 'chat' })).conv;
    assert.equal((await raw(`/api/app/${plain.id}/state`)).status, 404);
    // scaffolding again never touches what's there
    const { scaffoldApp } = await import('../engine/appbuild.ts');
    scaffoldApp(conv.folder, 'web', 'Other');
    assert.equal(fs.readFileSync(path.join(conv.folder, 'src/App.jsx'), 'utf8'), GOOD);
  } finally {
    srv.close?.();
    mock.close?.();
  }
});
