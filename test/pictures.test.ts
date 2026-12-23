// Pictures in chat: which messages ask for one, the request the Tiiny gets, and the reply with the picture in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FAKE_KEY, startFakeTiiny } from './fake-tiiny.ts';

const tmp = (n: string) => fs.mkdtempSync(path.join(os.tmpdir(), `cruz-pic-${n}-`));
Object.assign(process.env, { CRUZ_HOME: tmp('home'), CRUZ_DATA: tmp('data'), CRUZ_PROJECTS_DIR: tmp('p'), CRUZ_VAULT: 'file', CRUZ_GUI_TOKEN: 't', CRUZ_GUI_PORT: '0', CRUZ_NO_AUTO_MODEL_CHECK: '1' });
// after the folders are set: these modules read them as they load
const { sizeFor, wanted, pictureName, pictureOf } = await import('../engine/pictures.ts');
const CHAT = 'Qwen/Qwen3-30B-A3B', IMG = 'Qwen/Qwen-Image-2.1';

test('sizes come from the words', () => {
  for (const [t, s] of [['a red boat', '1024x1024'], ['a boat, 1000x700', '992x704'], ['a boat 9000 x 100', '9000'], ['a desktop wallpaper of hills', '1536x864'], ['a phone wallpaper of hills', '864x1536'], ['a portrait of a fox', '960x1280'], ['a small picture of a fox', '512x512']] as const)
    s === '9000' ? assert.equal(sizeFor('a boat 9000 x 100'), '2048x256') : assert.equal(sizeFor(t), s, t);
});

test('which messages are pictures', () => {
  const before = { prompt: 'a red boat', id: 'a1' };
  const w = (text: string, o: any = {}) => wanted({ text, images: [], always: false, edits: true, ...o });
  assert.deepEqual(w('create me an image of a beautiful sunset'), { prompt: 'create me an image of a beautiful sunset', from: [] });
  assert.equal(w('what is the capital of France?'), null);
  assert.equal(w('write an html page with a picture of a cat'), null);
  assert.equal(w('make it darker'), null, 'nothing to change yet');
  assert.deepEqual(w('make it darker', { before }), { prompt: 'make it darker', from: ['a1'] });
  assert.deepEqual(w('make it darker', { before, edits: false }), { prompt: 'a red boat. make it darker', from: [] });
  assert.deepEqual(w('another one please', { before }), { prompt: 'a red boat', from: [] });
  assert.equal(w('make it a table', { before }), null);
  assert.equal(w('more about boats please', { before }), null);
  assert.equal(w('thanks, how do boats float?', { before }), null);
  assert.deepEqual(w('remove the background', { images: ['p'] }), { prompt: 'remove the background', from: ['p'] });
  assert.equal(w('what is in this photo?', { images: ['p'] }), null);
  assert.deepEqual(w('a red boat', { always: true }), { prompt: 'a red boat', from: [] });
  assert.equal(pictureName('Draw: a “red” boat!', 'png'), 'draw-a-red-boat.png');
  assert.equal(pictureOf(Buffer.from('<html>')), null);
});

test('a chat makes, changes and keeps pictures', async (t) => {
  const f = await startFakeTiiny();
  f.install(CHAT), f.install(IMG);
  f.load(CHAT), f.load(IMG);
  const { startGuiServer } = await import('../engine/server.ts');
  const srv: any = await startGuiServer({});
  const at = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(at + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-cruz-token': 't' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ...JSON.parse((await r.text()) || '{}') };
  };
  const done = async (sent: any) => {
    assert.ok(sent.conv, JSON.stringify(sent));
    for (let i = 0; i < 500; i++) {
      const c = await call(`/api/conversations/${sent.conv}`);
      const n = (c.conv ?? c).nodes?.[sent.node];
      if (n?.ms !== undefined && !n.interrupted) return n;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('no reply');
  };
  const drawn = () => f.requests.filter((r) => r.path === '/v1/images/generations').map((r) => JSON.parse(r.body));
  await call('/api/config', { profiles: { T: { type: 'tiiny', url: f.url, apiKey: FAKE_KEY, model: 'auto' } }, activeProfile: 'T' });
  for (let i = 0; i < 300 && !(await call('/api/state')).conn?.T?.ok; i++) await new Promise((r) => setTimeout(r, 10));
  let conv = '';

  for (const model of ['@auto', CHAT, IMG])
    await t.test(`"draw…" with ${model} chosen`, async () => {
      const sent = await call('/api/send', { text: 'create me an image of a red boat', mode: 'chat', profile: 'T', model });
      const n = await done(sent);
      const b = n.blocks.find((x: any) => x.t === 'picture');
      assert.ok(b, JSON.stringify(n));
      assert.equal(n.model, IMG);
      const last = drawn().at(-1);
      assert.deepEqual([last.model, last.prompt, last.n, last.size, last.response_format], [IMG, 'create me an image of a red boat', 1, '1024x1024', 'b64_json']);
      const file = await fetch(`${at}/api/attachment?id=${b.att.id}&token=t`);
      assert.equal(file.headers.get('content-type'), 'image/png');
      const c = await call(`/api/conversations/${sent.conv}`);
      assert.equal((c.conv ?? c).model, model, 'the chosen model stays chosen');
      if (model === CHAT) conv = sent.conv;
    });

  await t.test('a change starts from the picture; an ordinary question goes to the chat model, which knows about it', async () => {
    await done(await call('/api/send', { conv, text: 'make it darker' }));
    assert.match(drawn().at(-1).image, /^data:image\/png;base64,/);
    const count = drawn().length;
    const n = await done(await call('/api/send', { conv, text: 'how do boats float?' }));
    assert.equal(drawn().length, count);
    assert.equal(n.model, CHAT);
    const body = f.requests.filter((r) => r.path === '/v1/chat/completions').at(-1)!.body;
    assert.match(body, /A picture was made with .* a red boat\. make it darker/);
  });

  await t.test('regenerate asks for a fresh one', async () => {
    const a = await call('/api/send', { text: 'draw a fox', mode: 'chat', profile: 'T', model: CHAT });
    const n = await done(a);
    const seed = drawn().at(-1).seed;
    const again = await done(await call('/api/send', { conv: a.conv, regenerate: n.id }));
    assert.ok(again.blocks.some((x: any) => x.t === 'picture'));
    assert.notEqual(drawn().at(-1).seed, seed);
  });

  await t.test('a link instead of the picture, and a model that takes no size', async () => {
    f.sw.picture = 'url';
    assert.ok((await done(await call('/api/send', { text: 'draw a fox', mode: 'chat', profile: 'T', model: CHAT }))).blocks.some((x: any) => x.t === 'picture'));
    assert.equal(f.requests.at(-1)!.path, '/files/made.png', 'fetched from the Tiiny itself, not the address in the answer');
    f.sw.picture = 'noSize';
    assert.ok((await done(await call('/api/send', { text: 'draw a fox', mode: 'chat', profile: 'T', model: CHAT }))).blocks.some((x: any) => x.t === 'picture'));
    assert.equal(drawn().at(-1).size, undefined);
  });

  await t.test('failures are said plainly, without the key', async () => {
    f.sw.picture = 'plain';
    assert.match((await done(await call('/api/send', { text: 'draw a fox', mode: 'chat', profile: 'T', model: CHAT }))).error, /without a picture/);
    f.sw.picture = 'fails';
    const e = (await done(await call('/api/send', { text: 'draw a fox', mode: 'chat', profile: 'T', model: CHAT }))).error;
    assert.match(e, /out of memory/);
    assert.ok(!e.includes(FAKE_KEY));
    f.sw.picture = 'b64';
  });

  await t.test('Stop ends it; nothing is kept', async () => {
    f.sw.pictureMs = 1500;
    const s = await call('/api/send', { text: 'draw a fox', mode: 'chat', profile: 'T', model: CHAT });
    await new Promise((r) => setTimeout(r, 150));
    await call('/api/stop', { conv: s.conv });
    const n = await done(s);
    assert.equal(n.stopped, true);
    assert.ok(!n.error && !n.blocks.some((x: any) => x.t === 'picture'));
    f.sw.pictureMs = 0;
  });

  await t.test('an image model that isn’t loaded is loaded first; with that off it offers to load; Code mode refuses it', async () => {
    f.running.delete(IMG);
    const made = await done(await call('/api/send', { text: 'a fox', mode: 'chat', profile: 'T', model: IMG }));
    assert.deepEqual([made.error, made.blocks.at(-1).t, f.running.has(IMG)], [undefined, 'picture', true]);
    await call('/api/config', { tiinyAutoLoad: false });
    f.running.delete(IMG);
    const n = await done(await call('/api/send', { text: 'a fox', mode: 'chat', profile: 'T', model: IMG }));
    assert.deepEqual(n.blocks.at(-1).load, { profile: 'T', model: IMG });
    const code = await call('/api/send', { text: 'fix it', mode: 'project', folder: tmp('f'), profile: 'T', model: IMG });
    assert.match(code.error, /can’t work in Code mode/);
  });
  srv.close?.();
  f.close();
});
