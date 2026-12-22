// The Tiiny Model Store against a fake Tiiny: browsing, loading, downloading, deleting, updating, and everything that
// can go wrong. Never a real device.
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { cleanAddress, getCatalog, getDevice, getIcon, getRunning, launch, remove, startDownload, TiinyError } from '../engine/tiiny.ts';
import type { Device } from '../engine/tiiny.ts';
import { addSample, browse, bytesLeft, categoryOf, mainAction, matches, mergeModels, npuUsed, parseCatalog, parseDevice, parseRunning, presenceOf, shortBy, sortModels, timeLeft, validId, whyNot } from '../engine/tiinyview.ts';
import type { Row, Sample } from '../engine/tiinyview.ts';
import { createTiinyJobs } from '../engine/tiinyjobs.ts';
import type { Note, TiinyJobs, Timing } from '../engine/tiinyjobs.ts';
import { CATALOG, FAKE_KEY, GB, startFakeTiiny } from './fake-tiiny.ts';
import type { Fake } from './fake-tiiny.ts';

const Q30 = 'Qwen/Qwen3-30B-A3B';
const CODER = 'Qwen/Qwen3-Coder-30B';
const VL = 'Qwen/Qwen3-VL-8B';
const IMG = 'Qwen/Qwen-Image-2.1';
const TINY = 'acme/tiny-chat';
const none = { running: [], pending: [] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually(ok: () => boolean, what: string, ms = 4000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`never happened: ${what}`);
    await sleep(5);
  }
}

describe('reading the lists', () => {
  const store = parseCatalog(CATALOG);
  const all = { q: '', category: 'all' as const, hideInstalled: false, sort: 'recommended' as const };

  test('a bare array, {data}, missing fields, bad ids, and the largest build as the size', () => {
    assert.deepEqual(parseCatalog({ data: CATALOG }), store);
    assert.throws(() => parseCatalog({ hello: 1 }));
    assert.ok(!store.some((m) => m.id.includes('evil')));
    assert.equal(store.find((m) => m.id === Q30)!.size, 18 * GB);
    const m = store.find((x) => x.id === 'acme/mystery')!;
    assert.equal(m.name, 'mystery');
    assert.equal(m.size, undefined);
    assert.equal(store.find((x) => x.id === Q30)!.updateTitle, 'Version 2');
    assert.ok(store.find((x) => x.id === Q30)!.updated! > 1e12, 'udpate_time is read, in ms');
    assert.deepEqual(parseCatalog([null, 4, {}, { model_id: 5 }]), []);
  });

  test('each category, with counts, and an unknown type under Other', () => {
    const rows = mergeModels(store, [], none);
    const { counts } = browse(rows, all);
    assert.deepEqual(counts, { all: 12, chat: 4, image: 2, audio: 3, '3d': 1, video: 1, other: 1 });
    for (const c of ['chat', 'image', 'audio', '3d', 'video', 'other'] as const) {
      const got = browse(rows, { ...all, category: c }).rows;
      assert.equal(got.length, counts[c]);
      assert.ok(got.every((r) => r.category === c));
    }
    assert.equal(categoryOf(undefined), 'other');
    assert.equal(categoryOf('asr'), 'audio');
  });

  test('search looks in name, id, description, type and features, ignoring case', () => {
    const ids = (q: string) => browse(mergeModels(store, [], none), { ...all, q }).rows.map((r) => r.id);
    assert.deepEqual(ids('KOKORO'), ['hexgrad/Kokoro-82M']);
    assert.deepEqual(ids('hexgrad'), ['hexgrad/Kokoro-82M']);
    assert.deepEqual(ids('repairs code'), [CODER]);
    assert.deepEqual(ids('music generation'), ['acme/tune-maker']);
    assert.deepEqual(ids('image editing'), [IMG]);
    assert.deepEqual(ids('nothing like it'), []);
    assert.ok(matches(store[0], ''));
  });

  test('every sort, with missing values last, and hide installed', () => {
    const by = (s: any) => sortModels(store, s).map((m) => m.id);
    assert.equal(by('recommended')[0], Q30);
    assert.equal(by('downloads')[0], Q30);
    assert.equal(by('likes')[0], TINY);
    assert.equal(by('newest')[0], Q30);
    assert.equal(by('smallest')[0], 'hexgrad/Kokoro-82M');
    assert.equal(by('name')[0], 'acme/clip-maker');
    for (const s of ['recommended', 'downloads', 'likes', 'newest', 'smallest']) assert.equal(by(s).at(-1), 'acme/mystery', s);
    const rows = mergeModels(store, parseDevice({ data: [{ id: Q30, status: 'downloaded' }] }), none);
    assert.ok(!browse(rows, { ...all, hideInstalled: true }).rows.some((r) => r.id === Q30));
  });

  test('status words from the device', () => {
    for (const s of ['downloaded', 'running', 'stopped', 'loading', 'unloading', '', undefined]) assert.equal(presenceOf(s), 'installed', String(s));
    assert.equal(presenceOf('not_downloaded'), 'absent');
    assert.equal(presenceOf('download_stop'), 'paused');
    assert.equal(presenceOf('user_paused'), 'paused');
    assert.equal(presenceOf('error'), 'failed');
    assert.equal(presenceOf('verifying'), 'downloading');
  });

  test('joining: states, an imported model, load progress, needs update, NPU use', () => {
    const device = parseDevice({ data: [
      { id: Q30, status: 'running', need_update: true },
      { id: VL, status: 'loading', progress: 40 },
      { id: IMG, status: 'downloading', progress: 34 },
      { id: CODER, status: 'download_stop', progress: 50 },
      { id: TINY, status: 'error' },
      { id: 'me/mine', display_name: 'Mine', status: 'downloaded', size: 5, npu_usage: 9 },
      { id: 'acme/edit-image', status: 'not_downloaded' },
    ] });
    const running = parseRunning({ instances: { running: [{ model_id: Q30, npu_usage: 60, active_request_count: 2 }], pending: [] }, pending: ['hexgrad/Kokoro-82M'] });
    const rows = new Map(mergeModels(store, device, running, { waiting: ['acme/mesh-maker'], starting: 'acme/tune-maker' }).map((r) => [r.id, r]));
    assert.equal(rows.get(Q30)!.state, 'loaded');
    assert.equal(rows.get(Q30)!.needUpdate, true);
    assert.equal(rows.get(Q30)!.active, 2);
    assert.deepEqual([rows.get(VL)!.state, rows.get(VL)!.progress], ['loading', 40]);
    assert.deepEqual([rows.get(IMG)!.state, rows.get(IMG)!.progress], ['downloading', 34]);
    assert.equal(rows.get(CODER)!.state, 'paused');
    assert.equal(rows.get(TINY)!.state, 'failed');
    assert.equal(rows.get('acme/edit-image')!.state, 'available');
    assert.equal(rows.get('acme/mesh-maker')!.state, 'queued');
    assert.equal(rows.get('acme/tune-maker')!.state, 'starting');
    const mine = rows.get('me/mine')!;
    assert.deepEqual([mine.imported, mine.installed, mine.name, mine.size, mine.npu], [true, true, 'Mine', 5, 9]);
    assert.equal(npuUsed(running), 60);
    assert.deepEqual(running.pending, ['hexgrad/Kokoro-82M']);
  });

  test('an instance with status or progress is loaded only at "running" and 100', () => {
    const at = (x: any) => parseRunning({ instances: { running: [{ model_id: Q30, ...x }] } }).running[0].ready;
    assert.deepEqual([at({}), at({ status: 'starting' }), at({ status: 'running', progress: 60 }), at({ status: 'running', progress: 100 })], [true, false, false, true]);
  });

  test('store down: installed models are still listed', () => {
    const rows = mergeModels([], parseDevice({ data: [{ id: Q30, status: 'downloaded', size: 7 }] }), none);
    assert.deepEqual(rows.map((r) => [r.id, r.installed, r.size]), [[Q30, true, 7]]);
  });

  test('ids that could change the path are refused', () => {
    for (const bad of ['a', 'a/b/c', '../x', 'x/..', './x', 'x/.', 'a//b', '/a/b', 'a/b/', 'a/b?c', 'a/b%2Fc', 'a b/c', 'a/b\n', '', 5]) assert.equal(validId(bad), false, String(bad));
    for (const good of [Q30, IMG, 'a_b/c.d-e']) assert.equal(validId(good), true);
  });

  test('space and time left', () => {
    assert.equal(bytesLeft({ size: 100, state: 'paused', progress: 75 }), 25);
    assert.equal(bytesLeft({ size: 100, state: 'available' }), 100);
    assert.equal(shortBy(10 * GB, 13 * GB), 0);
    assert.equal(shortBy(10 * GB, 11 * GB), 1 * GB);
    let s: Sample[] = [];
    for (let i = 0; i <= 10; i++) s = addSample(s, i * 5000, i * 2);
    assert.equal(timeLeft(s), 200);
    assert.equal(timeLeft(addSample(s, 60_000, 5)), undefined, 'a drop starts over');
    assert.equal(timeLeft([]), undefined);
  });

  test('buttons: the one for each state, and why one can’t be used', () => {
    const rows = mergeModels(store, parseDevice({ data: [{ id: Q30, status: 'downloaded', size: 18 * GB }] }), parseRunning({ instances: { running: [{ model_id: Q30, active_request_count: 1 }] } }));
    const row = (id: string) => rows.find((r) => r.id === id) as Row;
    assert.equal(mainAction(row(Q30)), 'unload');
    assert.equal(mainAction(row(IMG)), 'download');
    assert.match(whyNot(row(Q30), 'unload', {}), /Another app is using it/);
    assert.match(whyNot(row(Q30), 'delete', {}), /Unload it/);
    assert.match(whyNot(row(IMG), 'download', { free: 5 * GB }), /free 9\.0 GB more/);
    assert.equal(whyNot(row(IMG), 'download', { free: 50 * GB }), '');
    assert.match(whyNot(row(IMG), 'download', { phone: true }), /computer/);
    assert.match(whyNot({ ...row(IMG), manageable: false }, 'download', {}), /TiinyOS/);
  });
});

describe('talking to the device', () => {
  let f: Fake;
  beforeEach(async () => void (f = await startFakeTiiny()));
  afterEach(() => f.close());
  const kind = async (p: Promise<any>) => p.then(() => 'ok', (e) => (e instanceof TiinyError ? e : assert.fail(String(e?.stack))));

  test('addresses are tidied', () => {
    assert.equal(cleanAddress(' 192.168.1.50/ '), 'http://192.168.1.50');
    assert.equal(cleanAddress('http://192.168.1.50///'), 'http://192.168.1.50');
    assert.equal(cleanAddress('http://192.168.1.50/v1'), 'http://192.168.1.50');
    assert.equal(cleanAddress('127.0.0.1:8080'), 'http://127.0.0.1:8080');
    for (const bad of ['', 'ftp://x', 'http://', 'file:///etc']) assert.throws(() => cleanAddress(bad), TiinyError, bad);
  });

  test('the four failures are told apart, with the device’s own words but never the key', async () => {
    const wrong: any = await kind(getRunning({ base: f.url, key: 'wrong-secret-key' }));
    assert.equal(wrong.kind, 'key');
    assert.match(wrong.message, /API key rejected/);
    assert.match(wrong.words, /Invalid API key/);
    assert.ok(!JSON.stringify([wrong.message, wrong.words]).includes('wrong-secret-key'));
    f.sw.locked = true;
    const locked: any = await kind(getRunning({ base: f.url, key: FAKE_KEY }));
    assert.equal(locked.kind, 'locked');
    assert.match(locked.message, /Open the TiinyOS app once to unlock it.*Device is locked/);
    f.sw.locked = false;
    f.sw.html = true;
    const other: any = await kind(getRunning({ base: f.url, key: FAKE_KEY }));
    assert.equal(other.kind, 'notTiiny');
    assert.match(other.message, /isn’t a Tiiny/);
    f.close();
    const gone: any = await kind(getRunning({ base: f.url, key: FAKE_KEY }));
    assert.equal(gone.kind, 'unreachable');
    assert.match(gone.message, /Can’t reach the Tiiny/);
  });

  test('a redirect is not followed, so the key stays with its address', async () => {
    let hits = 0;
    const elsewhere = http.createServer((_q, r) => (hits++, r.end('{}'))).listen(0, '127.0.0.1');
    await new Promise((r) => elsewhere.once('listening', r));
    const hop = http.createServer((_q, r) => (r.writeHead(302, { location: `http://127.0.0.1:${(elsewhere.address() as any).port}/` }), r.end())).listen(0, '127.0.0.1');
    await new Promise((r) => hop.once('listening', r));
    const e: any = await kind(getRunning({ base: `http://127.0.0.1:${(hop.address() as any).port}`, key: FAKE_KEY }));
    assert.equal(e.kind, 'notTiiny');
    assert.equal(hits, 0);
    elsewhere.close();
    hop.close();
  });

  test('both id formats in paths, and a bad id never leaves the app', async () => {
    const d: Device = { base: f.url, key: FAKE_KEY };
    f.install(IMG);
    await launch(d, IMG);
    await startDownload(d, IMG);
    assert.deepEqual(f.changes(), ['POST /api/v1/models/Qwen%2FQwen-Image-2.1/launch', 'POST /api/v1/models/Qwen/Qwen-Image-2.1/download']);
    assert.equal(f.requests[0].body, JSON.stringify({ model_id: IMG }));
    assert.equal(f.requests[1].body, '');
    for (const bad of ['../../sys', 'a/../b', 'a/b/c', 'x/..']) {
      assert.equal(((await kind(remove(d, bad))) as any).kind, 'refused');
      assert.equal(((await kind(launch(d, bad))) as any).kind, 'refused');
    }
    assert.equal(f.requests.length, 2);
  });

  test('the store list is kept for a minute per device; the device list never', async () => {
    const d: Device = { base: f.url, key: FAKE_KEY };
    await Promise.all([getCatalog(d), getCatalog(d)]);
    await getCatalog(d);
    assert.equal(f.count('online_models'), 1);
    await getCatalog(d, { fresh: true });
    assert.equal(f.count('online_models'), 2);
    await getDevice(d);
    await getDevice(d);
    assert.equal(f.count('including_downloading=true'), 2);
  });

  test('icons: no key sent, only real PNGs, and a missing one is asked for once', async () => {
    const d: Device = { base: f.url, key: FAKE_KEY };
    assert.ok((await getIcon(d, Q30))!.length > 20);
    assert.equal(await getIcon(d, TINY), null, 'not a PNG');
    assert.equal(await getIcon(d, 'acme/mystery'), null);
    assert.equal(await getIcon(d, 'acme/mystery'), null);
    assert.equal(f.count('mystery/icon'), 1);
    assert.ok(f.requests.every((r) => !r.auth));
  });
});

describe('changing things', () => {
  const FAST: Timing = { loadPoll: 5, loadMax: 400, retryWait: 5, background: 15, grace: 200, settle: 60, lockWait: 30 };
  let f: Fake;
  let d: Device;
  let jobs: TiinyJobs;
  let notes: Note[];
  let using: string[];
  let list: { profile: string; device: Device }[];
  let file: string;
  const opened: TiinyJobs[] = [];
  const open = (timing: Partial<Timing> = {}) => {
    const j = createTiinyJobs({ file, devices: () => list, activeProfile: () => 'tiiny', inUse: () => using, notify: (_b, n) => n && notes.push(n), modelsChanged: () => {}, log: () => {}, timing: { ...FAST, ...timing } });
    opened.push(j);
    return j;
  };
  beforeEach(async () => {
    f = await startFakeTiiny();
    d = { base: f.url, key: FAKE_KEY };
    list = [{ profile: 'tiiny', device: d }];
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-tiiny-')), 'tiiny.json');
    notes = [];
    using = [];
    jobs = open();
  });
  afterEach(() => {
    for (const j of opened.splice(0)) j.close();
    f.close();
  });
  const why = (p: Promise<any>) => p.then((r) => assert.fail(`worked: ${JSON.stringify(r)}`), (e) => String(e.message));

  test('load: waits until it is really loaded; already loaded does nothing', async () => {
    f.install(Q30);
    f.sw.loadReads = 3;
    assert.match((await jobs.load(d, Q30)).ok!, /is loaded/);
    assert.ok(f.running.has(Q30));
    const n = f.changes().length;
    assert.match((await jobs.load(d, Q30)).ok!, /already loaded/);
    assert.equal(f.changes().length, n);
  });

  test('load that needs room: asks first, unloads only what was agreed, asks again for more', async () => {
    f.install(Q30), f.install(CODER), f.install(VL);
    f.load(Q30), f.load(VL);
    f.sw.secondRound = [VL];
    const a = await jobs.load(d, CODER);
    assert.deepEqual(a.ask!.unload.map((x) => x.id), [Q30]);
    assert.deepEqual([a.ask!.npuRequired, a.ask!.npuAvailable], [60, 10]);
    assert.deepEqual(f.changes(), [], 'nothing changes before the OK');
    const b = await jobs.load(d, CODER, [Q30]);
    assert.deepEqual(b.ask!.unload.map((x) => x.id), [VL]);
    assert.ok(!f.running.has(Q30) && f.running.has(VL));
    assert.match((await jobs.load(d, CODER, [VL])).ok!, /is loaded/);
    assert.deepEqual([...f.running.keys()], [CODER]);
  });

  test('saying no to the second question puts the first model back', async () => {
    f.install(Q30), f.install(CODER), f.install(VL);
    f.load(Q30), f.load(VL);
    f.sw.secondRound = [VL];
    await jobs.load(d, CODER);
    await jobs.load(d, CODER, [Q30]);
    assert.match((await jobs.loadCancel(d)).ok!, /loaded again/);
    assert.ok(f.running.has(Q30) && !f.running.has(CODER));
    assert.equal(jobs.local(d).ask, null);
  });

  test('load is blocked while another app uses a model that would have to go', async () => {
    f.install(Q30), f.install(CODER);
    f.load(Q30, 2);
    assert.match(await why(jobs.load(d, CODER, [Q30])), /Another app is using Qwen3.* now \(2 requests\)/);
    assert.ok(f.running.has(Q30));
    assert.deepEqual(f.changes(), []);
  });

  test('gives up after unloading 4 times, and puts back what it can', async () => {
    f.install(Q30);
    f.sw.neverFits = true;
    assert.match(await why(jobs.load(d, Q30, [TINY])), /after unloading 4 times/);
    assert.equal(f.changes().filter((x) => x.endsWith('/stop')).length, 4);
  });

  test('409 cleanup_failed is tried again twice, not more', async () => {
    f.install(Q30);
    f.sw.launch409 = 2;
    assert.match((await jobs.load(d, Q30)).ok!, /is loaded/);
    f.running.clear();
    f.sw.launch409 = 5;
    assert.match(await why(jobs.load(d, Q30)), /wasn’t loaded.*cleanup_failed/);
    assert.equal(f.sw.launch409, 2, 'three tries');
  });

  test('a failed load brings back what it unloaded; one that never finishes says so', async () => {
    f.install(Q30), f.install(CODER);
    f.load(Q30);
    f.sw.launchFails.add(CODER);
    assert.match(await why(jobs.load(d, CODER, [Q30])), /NPU ran out of memory.*was loaded again/);
    assert.ok(f.running.has(Q30));
    f.running.clear();
    f.sw.launchFails.clear();
    f.sw.loadReads = 1e6;
    assert.match(await why(jobs.load(d, CODER)), /didn’t finish loading/);
  });

  test('unload and unload everything respect other apps and CruzCode’s own chats', async () => {
    f.install(Q30), f.install(VL);
    f.load(Q30, 1), f.load(VL);
    assert.match(await why(jobs.unload(d, Q30)), /Another app/);
    assert.match(await why(jobs.unloadEverything(d)), /Another app/);
    f.running.get(Q30)!.active = 0;
    using = [Q30];
    assert.match(await why(jobs.unload(d, Q30)), /CruzCode chat/);
    assert.deepEqual(f.changes(), []);
    using = [];
    await jobs.unload(d, Q30);
    assert.deepEqual([...f.running.keys()], [VL]);
    await jobs.unloadEverything(d);
    assert.equal(f.running.size, 0);
  });

  test('download: confirmed by watching the device, then done, then silence', async () => {
    f.sw.perRead = 25;
    await jobs.download(d, TINY);
    await eventually(() => notes.some((n) => n.kind === 'ok' && /is downloaded/.test(n.text)), 'finished');
    assert.equal(f.rows.get(TINY)!.status, 'downloaded');
    await sleep(30);
    assert.equal(jobs.polling(d.base), false);
    const n = f.requests.length;
    await sleep(80);
    assert.equal(f.requests.length, n, 'nothing is asked when idle');
  });

  test('pause, resume and cancel', async () => {
    f.sw.perRead = 1;
    await jobs.download(d, Q30);
    await jobs.pause(d, Q30);
    assert.equal(f.rows.get(Q30)!.status, 'download_stop');
    await sleep(150);
    assert.equal(jobs.polling(d.base), false, 'a paused download isn’t watched');
    await jobs.resume(d, Q30);
    assert.equal(f.rows.get(Q30)!.status, 'downloading');
    await jobs.cancel(d, Q30);
    assert.ok(!f.rows.has(Q30));
    assert.deepEqual(f.changes().slice(-2), [`POST /api/v1/models/${Q30}/pause_download`, `DELETE /api/v1/models/${Q30}`]);
    assert.ok(!f.requests.some((r) => r.path.includes('interrupt')));
  });

  test('a second download waits while one runs or is paused, then starts by itself', async () => {
    await jobs.download(d, Q30);
    const q = await jobs.download(d, TINY);
    assert.equal(q.queued, true);
    await jobs.pause(d, Q30);
    await sleep(60);
    assert.ok(!f.rows.has(TINY), 'a paused one holds the queue');
    await jobs.resume(d, Q30);
    f.advance(100);
    await eventually(() => f.rows.get(TINY)?.status === 'downloading', 'the next one starts');
    await eventually(() => jobs.local(d).queue.length === 0, 'and leaves the queue');
  });

  test('a download started in TiinyOS counts too', async () => {
    f.rows.set(VL, { id: VL, status: 'downloading', progress: 10 });
    assert.equal((await jobs.download(d, TINY)).queued, true);
    assert.equal((await jobs.state(d)).device.find((r) => r.id === VL)!.presence, 'downloading');
    f.rows.get(VL)!.status = 'downloaded';
    await eventually(() => f.rows.has(TINY), 'starts after it');
  });

  test('not enough space: nothing is started, and the gap is named; a paused one counts only what is left', async () => {
    f.sw.used = f.sw.total - 10 * GB;
    assert.match(await why(jobs.download(d, Q30)), /Not enough space.*Free 10\.0 GB more/);
    f.sw.noStorage = true;
    assert.match(await why(jobs.download(d, TINY)), /couldn’t read the Tiiny’s free space/);
    f.sw.noStorage = false;
    assert.deepEqual(f.changes(), []);
    f.rows.set(Q30, { id: Q30, status: 'download_stop', progress: 80 });
    await jobs.resume(d, Q30);
    assert.equal(f.rows.get(Q30)!.status, 'downloading');
  });

  test('200, then "error": the queue stops and says why; Resume goes on; Clear empties it', async () => {
    f.rows.set(VL, { id: VL, status: 'downloading', progress: 1 });
    await jobs.download(d, TINY);
    await jobs.download(d, Q30);
    f.sw.internet = false;
    f.rows.get(VL)!.status = 'downloaded';
    await eventually(() => !!jobs.local(d).stopped, 'stops');
    const l = jobs.local(d);
    assert.equal(l.stopped!.id, TINY);
    assert.match(l.stopped!.error, /own internet connection/);
    assert.deepEqual(l.queue.map((q) => q.id), [TINY, Q30]);
    await sleep(60);
    assert.ok(!f.rows.has(Q30), 'the rest waits');
    f.sw.internet = true;
    jobs.queueResume(d);
    await eventually(() => f.rows.get(TINY)?.status === 'downloading', 'tries again');
    jobs.queueClear(d);
    assert.deepEqual(jobs.local(d).queue, []);
  });

  test('a download that disappears is not called finished', async () => {
    await jobs.download(d, TINY);
    await eventually(() => jobs.local(d).current?.seen === true, 'seen');
    f.rows.delete(TINY);
    await eventually(() => notes.length > 0, 'a note');
    assert.equal(notes[0].kind, 'err');
    assert.match(notes[0].text, /cancelled somewhere else, or it failed/);
  });

  test('the queue survives a restart and belongs to its device', async () => {
    const other = await startFakeTiiny();
    try {
      await jobs.download(d, Q30);
      await jobs.download(d, TINY);
      jobs.close();
      assert.ok(!fs.readFileSync(file, 'utf8').includes(FAKE_KEY), 'no key in the file');
      list.push({ profile: 'second', device: { base: other.url, key: FAKE_KEY } });
      jobs = open();
      jobs.select('second');
      f.advance(100);
      await eventually(() => notes.some((n) => /is downloaded/.test(n.text)), 'the running one is still followed');
      await sleep(80);
      assert.ok(!f.rows.has(TINY), 'held while another Tiiny is in use');
      assert.equal(jobs.local(d).held, true);
      assert.deepEqual(other.changes(), []);
      jobs.select('tiiny');
      await eventually(() => f.rows.get(TINY)?.status === 'downloading', 'goes on after switching back');
    } finally {
      other.close();
    }
  });

  test('delete: blocked while loaded or in use; an error is checked against the list', async () => {
    f.install(Q30), f.install(TINY), f.install(VL);
    f.load(Q30);
    assert.match(await why(jobs.delete(d, Q30)), /Unload it before deleting/);
    using = [TINY];
    assert.match(await why(jobs.delete(d, TINY)), /CruzCode chat/);
    using = [];
    f.sw.deleteFails = true;
    assert.match(await why(jobs.delete(d, TINY)), /File is locked/);
    assert.ok(f.rows.has(TINY));
    f.sw.deleteFails = false;
    f.sw.deleteLies = true;
    assert.match((await jobs.delete(d, TINY)).ok!, /is deleted/);
    f.sw.deleteLies = false;
    await jobs.delete(d, VL);
    assert.deepEqual([...f.rows.keys()], [Q30]);
  });

  test('update: every check before the delete', async () => {
    f.install(TINY);
    assert.match(await why(jobs.update(d, TINY)), /doesn’t offer an update/);
    f.rows.get(TINY)!.need_update = true;
    f.load(TINY);
    assert.match(await why(jobs.update(d, TINY)), /Unload it before updating/);
    f.running.clear();
    f.rows.set(VL, { id: VL, status: 'download_stop', progress: 3 });
    assert.match(await why(jobs.update(d, TINY)), /Wait for the other download/);
    f.rows.delete(VL);
    f.sw.used = f.sw.total - 1 * GB;
    assert.match(await why(jobs.update(d, TINY)), /Not enough space.*Nothing was deleted/);
    assert.deepEqual(f.changes(), []);
    f.sw.used = 0;
    f.sw.perRead = 50;
    await jobs.update(d, TINY);
    await eventually(() => notes.some((n) => /is updated/.test(n.text)), 'updated');
    assert.deepEqual(f.changes(), [`DELETE /api/v1/models/${TINY}`, `POST /api/v1/models/${TINY}/download`]);
  });

  test('update whose download never starts, or fails later: remembered, and offered again', async () => {
    f.install(TINY, { need_update: true });
    f.sw.downloadFails = true;
    assert.match(await why(jobs.update(d, TINY)), /old version.*was deleted.*didn’t start/);
    assert.deepEqual(jobs.local(d).lost.map((x) => x.id), [TINY]);
    jobs.close();
    jobs = open();
    assert.deepEqual(jobs.local(d).lost.map((x) => x.id), [TINY], 'also after a restart');
    f.sw.downloadFails = false;
    f.sw.perRead = 60;
    await jobs.download(d, TINY);
    await eventually(() => jobs.local(d).lost.length === 0, 'forgotten once it is back');

    f.rows.get(TINY)!.need_update = true;
    f.sw.perRead = 0;
    f.sw.internet = false;
    await jobs.update(d, TINY);
    await eventually(() => jobs.local(d).lost.length === 1, 'the later failure is remembered too');
    assert.ok(notes.some((n) => /isn’t on the Tiiny now/.test(n.text)));
  });

  test('CruzCode closing between the delete and the download is noticed at the next start', async () => {
    f.install(TINY, { need_update: true });
    f.sw.onDelete = () => jobs.close();
    f.sw.downloadFails = true;
    const copy = file + '.crash';
    f.sw.onDelete = () => fs.copyFileSync(file, copy);
    await why(jobs.update(d, TINY));
    jobs.close();
    fs.copyFileSync(copy, file);
    jobs = open();
    assert.equal(jobs.local(d).lost.length, 0);
    await eventually(() => jobs.local(d).lost.length === 1, 'found out');
  });

  test('one change at a time, each on the device it started on', async () => {
    const other = await startFakeTiiny();
    try {
      list.push({ profile: 'second', device: { base: other.url, key: FAKE_KEY } });
      f.install(Q30), f.install(TINY);
      f.sw.loadReads = 25;
      const slow = jobs.load(d, Q30);
      await sleep(10);
      jobs.select('second');
      assert.match(await why(jobs.delete(d, TINY)), /busy.*Loading/);
      await slow;
      assert.ok(f.running.has(Q30));
      assert.deepEqual(other.changes(), []);
    } finally {
      other.close();
    }
  });

  test('bad ids are refused before anything is sent', () => {
    for (const bad of ['../x', 'a/b/c', 'x/..']) for (const k of ['load', 'unload', 'download', 'pause', 'resume', 'cancel', 'delete', 'update'] as const) assert.throws(() => jobs[k](d, bad), /isn’t valid/);
    assert.equal(f.requests.length, 0);
  });
});
after(() => setTimeout(() => process.exit(), 300).unref());
