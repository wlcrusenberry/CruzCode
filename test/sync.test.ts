// Two computers syncing, as two whole engines with their own folders, each driven through its own API.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

// this file's own process uses throwaway folders too, set before anything reads them
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-sync-u-'));
Object.assign(process.env, { CRUZ_HOME: path.join(box, 'h'), CRUZ_DATA: path.join(box, 'd'), CRUZ_PROJECTS_DIR: path.join(box, 'p'), CRUZ_VAULT: 'file' });

const ROOT = path.resolve(import.meta.dirname, '..');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise<number>((ok) => {
    const s = net.createServer().listen(0, '0.0.0.0', () => {
      const p = (s.address() as any).port;
      s.close(() => ok(p));
    });
  });
type Pc = { dir: string; port: number; gui: number; proc: ChildProcess; call: (p: string, b?: any) => Promise<any>; stop: () => Promise<void>; start: (env?: any) => Promise<void>; data: (...p: string[]) => string; put: (c: any) => void };
const all: Pc[] = [];
after(async () => {
  for (const p of all) await p.stop();
});
async function computer(name: string, env: any = {}): Promise<Pc> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cruz-sync-${name}-`));
  for (const d of ['home', 'data', 'proj']) fs.mkdirSync(path.join(dir, d));
  const pc = { dir, port: await freePort(), gui: await freePort() } as Pc;
  pc.data = (...p) => path.join(dir, 'data', ...p);
  pc.put = (c) => (fs.mkdirSync(pc.data('conversations'), { recursive: true }), fs.writeFileSync(pc.data('conversations', `${c.id}.json`), JSON.stringify(c)));
  pc.call = async (p, b) => {
    const r = await fetch(`http://127.0.0.1:${pc.gui}${p}`, { method: b === undefined ? 'GET' : 'POST', headers: { 'x-cruz-token': 't', 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) });
    return { status: r.status, ...((await r.json()) as any) };
  };
  pc.start = async (more = {}) => {
    pc.proc = spawn(process.execPath, ['--no-warnings', '-e', `import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'engine/server.ts')).href)}).then((m) => m.startGuiServer({}))`], {
      env: { ...process.env, NODE_TEST_CONTEXT: '', CRUZ_HOME: path.join(dir, 'home'), CRUZ_DATA: path.join(dir, 'data'), CRUZ_PROJECTS_DIR: path.join(dir, 'proj'), CRUZ_VAULT: 'file', CRUZ_GUI_TOKEN: 't', CRUZ_GUI_PORT: String(pc.gui), CRUZ_SYNC_PORT: String(pc.port), CRUZ_TAILSCALE: '', CRUZ_SYNC_TICK_MS: '400', ...env, ...more },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    pc.proc.stdout!.on('data', (d) => (out += d));
    pc.proc.stderr!.on('data', (d) => (out += d));
    for (let i = 0; i < 150 && !out.includes('CRUZ_GUI_URL'); i++) await wait(50);
    assert.ok(out.includes('CRUZ_GUI_URL'), out);
  };
  pc.stop = async () => {
    if (pc.proc.exitCode !== null || pc.proc.signalCode) return;
    const gone = new Promise((r) => pc.proc.once('exit', r));
    pc.proc.kill('SIGKILL');
    await gone;
  };
  all.push(pc);
  await pc.start();
  return pc;
}
const msg = (id: string, parent: string | null, role: string, content: string, at: number, more: any = {}) => ({ id, parent, role, content, createdAt: at, ...more });
const chat = (id: string, title: string, nodes: any[], more: any = {}) => ({ id, title, createdAt: 1000, updatedAt: nodes.at(-1)?.createdAt ?? 1000, mode: 'chat', nodes: Object.fromEntries(nodes.map((n) => [n.id, n])), current: nodes.at(-1)?.id ?? null, ...more });
const conv = async (pc: Pc, id: string) => (await pc.call(`/api/conversations/${id}`)).conv;
const pair = async (a: Pc, b: Pc) => {
  const { offer } = await a.call('/api/sync/offer', {});
  const r = await b.call('/api/sync/join', { code: offer.code.toLowerCase().replace(/-/g, ' '), address: `127.0.0.1:${a.port}` });
  assert.ok(r.paired, JSON.stringify(r));
  return r.paired as string;
};

// One story in order, on the same two computers. (Not tests inside a test: Node's reporter breaks on those when files run side by side.)
let a: Pc;
let b: Pc;
let id = '';
const go = async (from: Pc, more: any = {}) => {
  const r = await from.call('/api/sync/now', { pair: id, ...more });
  assert.ok(r.result, JSON.stringify(r));
  return r.result;
};
const inStep = async (from: Pc) => {
  const r = await go(from);
  assert.deepEqual([r.got, r.sent, r.merged, r.removedHere, r.removedThere, r.files, r.skipped], [0, 0, 0, 0, 0, 0, []], 'nothing left to do');
};

test('pairing: a wrong code is refused, the right one works once', async () => {
  [a, b] = await Promise.all([computer('a'), computer('b')]);
  assert.match((await b.call('/api/sync/join', { code: 'ABCD', address: `127.0.0.1:${a.port}` })).error, /isn’t complete/);
  const { offer } = await a.call('/api/sync/offer', {});
  assert.match(offer.code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
  assert.match((await b.call('/api/sync/join', { code: 'ABCD-ABCD-ABCD-ABCD', address: `127.0.0.1:${a.port}` })).error, /isn’t the code/);
  assert.match((await b.call('/api/sync/join', { code: offer.code, address: 'http://evil.example/x' })).error, /address doesn’t look right/);
  const r = await b.call('/api/sync/join', { code: offer.code, address: `127.0.0.1:${a.port}` });
  id = r.paired;
  assert.ok(id, JSON.stringify(r));
  assert.match((await b.call('/api/sync/join', { code: offer.code, address: `127.0.0.1:${a.port}` })).error, /expired|used/);
  const [ia, ib] = [await a.call('/api/sync'), await b.call('/api/sync')];
  assert.deepEqual([ia.pairs[0].id, ib.pairs[0].id, ia.pairs[0].auto, ib.pairs[0].auto], [id, id, false, false], 'both know each other, and nothing syncs by itself');
  assert.equal(ia.offer, null);
  for (const pc of [a, b]) assert.ok(!JSON.stringify(await pc.call('/api/sync')).includes('secret') && !fs.readFileSync(pc.data('sync', 'pairs.json'), 'utf8').includes('secret'));
});

test('the first sync joins both computers’ chats, projects, bots, files and instructions', async () => {
  const up = await a.call('/api/upload', { name: 'photo one.png', mime: 'image/png', data: Buffer.alloc(2_500_000, 7).toString('base64') });
  a.put(chat('cA', 'From the MacBook', [msg('n1', null, 'user', 'hi', 2000, { attachments: [up.attachment] }), msg('n2', 'n1', 'assistant', 'hello', 2001)], { permissionMode: 'yolo', profile: 'Tiiny Pocket', model: 'm' }));
  b.put(chat('cB', 'From the desktop', [msg('n1', null, 'user', 'hey', 2100)]));
  await Promise.all([a.stop(), b.stop()]);
  await Promise.all([a.start(), b.start()]);
  const p = (await a.call('/api/projects', { name: 'Garden', instructions: 'Metric units' })).project;
  await a.call(`/api/projects/${p.id}/knowledge`, { name: 'plants.txt', mime: 'text/plain', data: Buffer.from('tomatoes').toString('base64') });
  await b.call('/api/bots', { name: 'Tutor', instructions: 'Teach' });
  await a.call('/api/config', { aboutMe: 'I like short answers' });
  const look = await a.call('/api/sync/preview', { pair: id });
  assert.deepEqual([look.first, look.chatsHere, look.chatsThere, look.many], [true, 1, 1, 0], JSON.stringify(look));
  assert.ok(look.bytes > 2_500_000 && look.seconds >= 1 && look.speed > 0, JSON.stringify(look));
  assert.equal((await a.call('/api/sync')).here.chats, 1);
  assert.equal((await b.call('/api/state')).conversations.length, 1, 'looking changes nothing');
  const r = await go(a);
  assert.ok(r.files >= 3 && r.bytes > 2_500_000, JSON.stringify(r));
  for (const pc of [a, b]) {
    const s = await pc.call('/api/state');
    assert.deepEqual(s.conversations.map((c: any) => c.id).sort(), ['cA', 'cB']);
    assert.equal(s.projects[0].name, 'Garden');
    assert.equal(s.bots[0].name, 'Tutor');
    assert.equal((await pc.call('/api/config')).aboutMe, 'I like short answers');
    assert.equal(fs.readdirSync(pc.data('attachments')).filter((f) => f.endsWith('.png')).map((f) => fs.statSync(pc.data('attachments', f)).size)[0], 2_500_000);
    assert.ok(fs.readdirSync(pc.data('knowledge', p.id)).length === 1);
    assert.ok(fs.readdirSync(pc.data('backups')).some((f) => f.endsWith('before-sync')), 'a safety copy was made first');
  }
  const there = await conv(b, 'cA');
  assert.deepEqual([there.permissionMode, there.profile, there.model], [undefined, undefined, '@auto'], 'Auto-approve and the connection stay on their own computer');
  await inStep(a);
  await inStep(b);
});

test('a chat continued on both keeps every message; a later title wins', async () => {
  const ca = await conv(a, 'cA');
  const cb = await conv(b, 'cA');
  await Promise.all([a.stop(), b.stop()]);
  a.put({ ...ca, title: 'Renamed here', updatedAt: 5000, current: 'x1', nodes: { ...ca.nodes, x1: msg('x1', 'n2', 'user', 'on the MacBook', 5000) } });
  b.put({ ...cb, title: 'Renamed there', updatedAt: 6000, current: 'y1', nodes: { ...cb.nodes, y1: msg('y1', 'n2', 'user', 'on the desktop', 6000) } });
  await Promise.all([a.start(), b.start()]);
  const r = await go(b);
  assert.equal(r.merged, 1);
  for (const pc of [a, b]) {
    const c = await conv(pc, 'cA');
    assert.deepEqual(Object.keys(c.nodes).sort(), ['n1', 'n2', 'x1', 'y1']);
    assert.deepEqual([c.title, c.current], ['Renamed there', 'y1']);
  }
  assert.equal((await conv(a, 'cA')).permissionMode, 'yolo', 'and this computer’s own choice for the chat stays');
  await inStep(a);
});

test('project changes on both sides: different parts join, and the same part keeps the other text', async () => {
  const p = (await a.call('/api/state')).projects[0];
  await a.call(`/api/projects/${p.id}/update`, { description: 'Spring plan' });
  await b.call(`/api/projects/${p.id}/update`, { instructions: 'Imperial units' });
  await go(a);
  for (const pc of [a, b]) assert.deepEqual(((x) => [x.description, x.instructions])((await pc.call('/api/state')).projects[0]), ['Spring plan', 'Imperial units']);
  await a.call(`/api/projects/${p.id}/update`, { instructions: 'Older text' });
  await wait(30);
  await b.call(`/api/projects/${p.id}/update`, { instructions: 'Newer text' });
  await go(a);
  for (const pc of [a, b]) {
    assert.equal((await pc.call('/api/state')).projects[0].instructions, 'Newer text');
    assert.deepEqual((await pc.call('/api/sync')).kept.map((k: any) => [k.what, k.text]), [['Garden: instructions', 'Older text']]);
  }
  await inStep(b);
});

test('a delete moves to Recently Deleted on the other; a chat changed there since is kept', async () => {
  await a.call('/api/conversations/cB/delete', {});
  const r = await go(b);
  assert.equal(r.removedHere, 1);
  assert.ok((await b.call('/api/trash')).items.some((i: any) => i.label === 'From the desktop'));
  await b.call('/api/conversations/cA/delete', {});
  await a.call('/api/conversations/cA/update', { title: 'Still using this' });
  await go(a);
  assert.equal((await conv(b, 'cA')).title, 'Still using this');
  await inStep(a);
});

test('many deletes at once are asked about first', async () => {
  await a.stop();
  for (let i = 0; i < 14; i++) a.put(chat(`cM${i}`, `Chat ${i}`, [msg('n', null, 'user', 'x', 3000 + i)]));
  await a.start();
  await go(a);
  for (let i = 0; i < 14; i++) await a.call(`/api/conversations/cM${i}/delete`, {});
  const no = await a.call('/api/sync/now', { pair: id });
  assert.equal(no.code, 'deletes');
  assert.equal((await b.call('/api/state')).conversations.length, 15, 'nothing was changed');
  assert.equal((await go(a, { okDeletes: true })).removedThere, 14);
});

test('putting an old safety copy back never counts as deleting what came later', async () => {
  const old = (await a.call('/api/backups', {})).backup;
  await b.stop();
  b.put(chat('cLate', 'Later chat', [msg('n', null, 'user', 'x', 9000)]));
  await b.start();
  await go(a);
  assert.ok(await conv(a, 'cLate'));
  await a.call('/api/backups/restore', { id: old.id });
  await a.stop();
  await a.start();
  assert.equal(await conv(a, 'cLate'), undefined);
  await go(a);
  for (const pc of [a, b]) assert.equal((await conv(pc, 'cLate')).title, 'Later chat');
});

test('a sync cut off in the middle loses nothing, and the next one finishes it', async () => {
  const up = await a.call('/api/upload', { name: 'big.bin', mime: 'application/octet-stream', data: Buffer.alloc(30_000_000, 3).toString('base64') });
  await a.stop();
  a.put(chat('cBig', 'With a big file', [msg('n', null, 'user', 'x', 9500, { attachments: [up.attachment] })]));
  await a.start();
  const cut = a.call('/api/sync/now', { pair: id });
  for (let i = 0; i < 400 && !(fs.existsSync(b.data('attachments')) && fs.readdirSync(b.data('attachments')).some((f) => f.endsWith('.part'))); i++) await wait(5);
  await b.stop();
  assert.match((await cut).error, /connection|reached|ended/i);
  await b.start();
  await go(a);
  const names = fs.readdirSync(b.data('attachments')).filter((f) => f.includes('big.bin'));
  assert.ok(names.some((f) => f.endsWith('.bin') && fs.statSync(b.data('attachments', f)).size === 30_000_000) && !names.some((f) => f.endsWith('.part')), names.join());
  await inStep(b);
});

test('automatic sync needs the agreement, then carries changes across by itself', async () => {
  assert.match((await a.call('/api/sync/auto', { pair: id, on: true })).error, /agree/);
  assert.equal((await a.call('/api/sync')).pairs[0].auto, false);
  await a.call('/api/sync/auto', { pair: id, on: true, agreed: 1 });
  await wait(1500);
  await a.call('/api/conversations/cLate/update', { title: 'Went by itself' });
  const until = async (what: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await what()) return true;
      await wait(100);
    }
    return false;
  };
  assert.ok(await until(async () => (await conv(b, 'cLate')).title === 'Went by itself'));
  await b.call('/api/conversations/cLate/update', { title: 'And back' });
  assert.ok(await until(async () => (await conv(a, 'cLate')).title === 'And back'), 'the other computer’s changes are looked for too');
  await a.call('/api/sync/auto', { pair: id, on: false });
  await wait(600);
  await b.call('/api/conversations/cLate/update', { title: 'Not now' });
  await wait(6000);
  assert.equal((await conv(a, 'cLate')).title, 'And back');
});

test('strangers get nothing', async () => {
  const hit = (p: string, h: any = {}, body = 'x') =>
    new Promise<number>((ok) => {
      const r = http.request({ host: '127.0.0.1', port: a.port, path: p, method: 'POST', headers: h }, (x) => (x.resume(), ok(x.statusCode!)));
      r.end(body);
    });
  assert.equal(await hit('/api/state'), 404);
  assert.equal(await hit('/open'), 404);
  assert.equal(await hit('/open', { 'x-cruz-sync': 'cruzcode', 'x-pair': id }), 401);
  assert.equal(await hit('/open', { 'x-cruz-sync': 'cruzcode', 'x-pair': 'AAAAAAAAAAAA' }), 401);
  assert.equal(await hit('/m', { 'x-cruz-sync': 'cruzcode', 'x-session': 'nope', 'x-n': '1' }), 401);
  assert.equal(await hit('/pair', { 'x-cruz-sync': 'cruzcode' }), 410);
});

test('unpairing ends it on both', async () => {
  await b.call('/api/sync/unpair', { pair: id });
  assert.equal((await b.call('/api/sync')).pairs.length, 0);
  const r = await a.call('/api/sync/now', { pair: id });
  assert.match(r.error, /no longer has this pairing|couldn’t be reached/);
  assert.ok((await conv(b, 'cLate')).title, 'what was synced stays');
});

test('different versions, and CruzCode with CruzCode Studio, don’t sync', async () => {
  const { syncApi } = await import('../engine/sync.ts');
  assert.ok(syncApi);
  const link = await import('../engine/synclink.ts');
  const secret = Buffer.alloc(32, 5);
  const me = (version: string) => ({ name: 'X', version, addresses: [], port: 0 });
  const s = link.syncServer({ app: 'cruzcode', me: () => me('9.9.9'), secret: (p) => (p === 'AAAAAAAAAAAA' ? secret : null), paired: () => {}, answer: async (_p, _s, m) => ({ json: { echo: m.json }, bin: m.bin }) });
  await s.start(0);
  try {
    const o = { pair: 'AAAAAAAAAAAA', secret, me: me('1.0.0'), addresses: ['127.0.0.1'], port: s.port() };
    const l = await link.dial({ ...o, app: 'cruzcode' });
    assert.equal(l.hello.version, '9.9.9');
    const r = await l.call({ x: 1 }, Buffer.from('bytes'));
    assert.deepEqual([r.json.echo, r.bin?.toString()], [{ x: 1 }, 'bytes']);
    await assert.rejects(link.dial({ ...o, app: 'studio' }), /couldn’t be reached/);
    await assert.rejects(link.dial({ ...o, app: 'cruzcode', secret: Buffer.alloc(32, 6) }), /no longer has this pairing/);
    await assert.rejects(link.dial({ ...o, app: 'cruzcode', secret: Buffer.alloc(32, 6), addresses: [], maybe: ['127.0.0.1'] }), /couldn’t be reached/, 'some other computer saying no doesn’t mean the pairing is gone');
    assert.equal((await link.dial({ ...o, app: 'cruzcode', addresses: [], maybe: ['127.0.0.1'] })).address, '127.0.0.1');
    s.cancel(); // nothing showing: harmless
    // nearby computers are found while a code is showing, and only then
    s.offer();
    await wait(100);
    assert.deepEqual(await link.askNetwork('cruzcode', s.port(), 400, ['127.0.0.1']), ['127.0.0.1']);
    assert.deepEqual(await link.askNetwork('studio', s.port(), 400, ['127.0.0.1']), []);
    s.cancel();
    assert.deepEqual(await link.askNetwork('cruzcode', s.port(), 400, ['127.0.0.1']), []);
  } finally {
    s.stop();
  }
});

test('version difference is explained, with nothing changed', async () => {
  const [a, b] = await Promise.all([computer('va'), computer('vb')]);
  const id = await pair(a, b);
  const f = b.data('sync', 'pairs.json');
  assert.ok(fs.existsSync(f));
  const { VERSION } = await import('../engine/config.ts');
  await b.stop();
  await b.start({ CRUZ_TEST_VERSION: '99.0.0' });
  const r = await a.call('/api/sync/now', { pair: id });
  assert.equal(r.code, 'version', JSON.stringify(r));
  assert.ok(r.error.includes(VERSION) && r.error.includes('99.0.0') && /Update .*, then sync/.test(r.error), r.error);
});

test('what arrives is checked: no paths, no overwriting, no unknown kinds', async () => {
  const { syncData, planSync, mergeItem, okKey } = await import('../engine/syncdata.ts');
  const store = await import('../engine/store.ts');
  const d = syncData({ busy: (c) => c === 'cBusy', you: () => ({ aboutMe: '', appendSystemPrompt: '' }), setYou: () => {}, hasProfile: () => false, convChanged: () => {} });
  for (const k of ['c:../x', 'c:', 'z:1', 'c:a/b', 'you2']) assert.equal(okKey(k), false, k);
  assert.ok(d.put({ k: 'c:../../x', v: {}, expect: null }));
  assert.match(d.put({ k: 'c:cBusy', v: chat('cBusy', 'x', []), expect: null })!, /answered/);
  const bad = chat('cOne', 'x', [msg('n', null, 'user', 'x', 1, { attachments: [{ id: '../../etc', name: 'x' }, { id: 'aok', name: 'y.txt' }] })], { folder: '/etc', permissionMode: 'yolo' });
  assert.equal(d.put({ k: 'c:cOne', v: bad, x: { folder: '../..', profile: 'Nope', model: 'm' }, expect: null }), null);
  const c = store.getConversation('cOne')!;
  assert.deepEqual([c.nodes.n.attachments!.map((a) => a.id), c.folder, c.permissionMode, c.model], [['aok'], null, undefined, '@auto']);
  assert.match(d.put({ k: 'c:cOne', v: bad, expect: 'other' })!, /changed/);
  assert.deepEqual(d.missing(), ['a:aok']);
  const wanted = (r: string) => d.missing().includes(r);
  for (const f of ['attachments/../bots.json', '../x', 'bots.json', 'knowledge/a/../../x.txt', 'attachments/other-y.txt']) assert.throws(() => d.write(f, 0, Buffer.from('x'), true, wanted), f);
  d.write('attachments/aok-y.txt', 0, Buffer.from('one'), true, wanted);
  d.write('attachments/aok-y.txt', 0, Buffer.from('two'), true, wanted);
  assert.equal(fs.readFileSync(path.join(store.DATA_DIR, 'attachments', 'aok-y.txt'), 'utf8'), 'one');

  const it = (k: string, h: string) => ({ k, h, at: 0, n: 1, name: k });
  const p = planSync({ items: [it('c:1', 'a'), it('c:2', 'new'), it('c:3', 'a'), it('c:4', 'a')], busy: ['c:4'] }, { items: [it('c:1', 'b'), it('c:4', 'z'), it('c:5', 'a')], busy: [] }, { 'c:1': { h: 'a' }, 'c:2': { h: 'old' }, 'c:3': { h: 'a' }, 'c:5': { h: 'a' } });
  assert.deepEqual([p.get, p.put, p.merge, p.dropHere, p.dropThere].map((l: any) => l.map((x: any) => x.k)), [['c:1'], ['c:2'], [], ['c:3'], ['c:5']]);
  assert.deepEqual(p.skipped, ['c:4']);
  const half = mergeItem('c:1', undefined, chat('1', 't', [msg('n', null, 'assistant', 'whole answer', 1)]), chat('1', 't', [msg('n', null, 'assistant', 'who', 1, { interrupted: true, blocks: Array(50).fill({ t: 'text', text: 'x' }) })]), false, () => {});
  assert.equal(half.nodes.n.content, 'whole answer');
  const cats = mergeItem('cats', { projects: [], chats: [{ id: '1', name: 'A' }, { id: '2', name: 'B' }] }, { projects: [], chats: [{ id: '1', name: 'A2' }, { id: '2', name: 'B' }] }, { projects: [], chats: [{ id: '1', name: 'A' }, { id: '3', name: 'C' }] }, true, () => {});
  assert.deepEqual(cats.chats, [{ id: '1', name: 'A2' }, { id: '3', name: 'C' }]);
});

test('Tailscale: a download that isn’t signed by them is thrown away, never opened', async () => {
  const { DOWNLOADS, installTailscale } = await import('../engine/tailscale.ts');
  const opened: string[] = [];
  if (!DOWNLOADS[process.platform]) return void (await assert.rejects(installTailscale((f) => opened.push(f), () => {}), /command shown/));
  const s = http.createServer((q, r) => (q.url === '/gone' ? r.writeHead(404).end() : r.end(Buffer.alloc(50_000, 1)))).listen(0, '127.0.0.1');
  await new Promise((ok) => s.once('listening', ok));
  const real = DOWNLOADS[process.platform];
  const seen = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('cruz-tailscale-')).length;
  const before = seen();
  try {
    DOWNLOADS[process.platform] = { ...real, url: `http://127.0.0.1:${(s.address() as any).port}/x` };
    await assert.rejects(installTailscale((f) => opened.push(f), () => {}), /isn’t signed by Tailscale/);
    DOWNLOADS[process.platform] = { ...real, url: `http://127.0.0.1:${(s.address() as any).port}/gone` };
    await assert.rejects(installTailscale((f) => opened.push(f), () => {}), /404/);
  } finally {
    DOWNLOADS[process.platform] = real;
    s.close();
  }
  assert.deepEqual([opened, seen()], [[], before]);
});

test('Tailscale: what its status means', async () => {
  const { readStatus } = await import('../engine/tailscale.ts');
  const me = { UserID: 1, TailscaleIPs: ['100.70.1.2', 'fd7a::1'] };
  const s = readStatus({ BackendState: 'Running', Self: me, Peer: { a: { UserID: 1, HostName: 'DESKTOP', OS: 'windows', TailscaleIPs: ['100.70.1.3'], Online: true }, b: { UserID: 1, HostName: 'phone', OS: 'iOS', TailscaleIPs: ['100.70.1.4'], Online: true }, c: { UserID: 2, HostName: 'shared', OS: 'linux', TailscaleIPs: ['100.70.1.5'], Online: true } } });
  assert.deepEqual(s, { state: 'connected', address: '100.70.1.2', peers: [{ name: 'DESKTOP', os: 'windows', address: '100.70.1.3', online: true }] });
  assert.equal(readStatus({ BackendState: 'NeedsLogin' }).state, 'signin');
  assert.equal(readStatus({ BackendState: 'Stopped', Self: me }).state, 'off');
  assert.equal(readStatus(null).state, 'off');
});
