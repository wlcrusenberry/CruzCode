// Switching models on the Tiiny by itself: the model a message needs is loaded first, making room when it must, and never
// at the cost of a reply that is being written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FAKE_KEY, startFakeTiiny } from './fake-tiiny.ts';

const tmp = (n: string) => fs.mkdtempSync(path.join(os.tmpdir(), `cruz-autoload-${n}-`));
Object.assign(process.env, { CRUZ_HOME: tmp('home'), CRUZ_DATA: tmp('data'), CRUZ_PROJECTS_DIR: tmp('p'), CRUZ_VAULT: 'file', CRUZ_GUI_TOKEN: 't', CRUZ_GUI_PORT: '0', CRUZ_NO_AUTO_MODEL_CHECK: '1' });
const Q30 = 'Qwen/Qwen3-30B-A3B';
const SEES = 'Qwen/Qwen3-VL-8B';
const PAINTS = 'Qwen/Qwen-Image-2.1';
const TINY = 'acme/tiny-chat';

test('the Tiiny switches to the model a message needs', async (t) => {
  const f = await startFakeTiiny();
  for (const id of [Q30, SEES, PAINTS, TINY]) f.install(id, { npu_usage: 60 }); // room for one at a time
  f.sw.loadReads = 1;
  const { startGuiServer } = await import('../engine/server.ts');
  const srv: any = await startGuiServer({});
  const call = async (p: string, body?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-cruz-token': 't', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, ...((await r.json()) as any) };
  };
  const say = async (b: any) => {
    const r = await call('/api/send', b);
    assert.ok(r.conv, JSON.stringify(r));
    for (let i = 0; i < 800; i++) {
      await new Promise((x) => setTimeout(x, 25));
      const { conv } = await call(`/api/conversations/${r.conv}`);
      const n = conv.nodes[conv.current];
      if (n?.role === 'assistant' && !n.interrupted) return { conv, n };
    }
    throw new Error('no reply');
  };
  const launches = () => f.changes().filter((c) => c.includes('/launch')).map((c) => decodeURIComponent(c.split('/').at(-2)!));
  const only = (id?: string) => (f.running.clear(), id && f.load(id));
  await call('/api/config', { profiles: { T: { type: 'tiiny', url: f.url, apiKey: FAKE_KEY, model: 'auto' } }, activeProfile: 'T' });
  const png = await call('/api/upload', { name: 'a.png', mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' });
  try {
    await t.test('nothing loaded: Auto loads a chat model and answers', async () => {
      only();
      const { conv, n } = await say({ text: 'hello there', model: '@auto' });
      assert.equal(n.error, undefined);
      assert.match(n.content, /Hello from the fake Tiiny/);
      assert.equal(f.running.size, 1);
      assert.equal(conv.model, '@auto', 'the chat stays on Auto');
      assert.match(n.route, /loaded on your Tiiny for this/);
    });
    await t.test('a suitable model is loaded: nothing is changed', async () => {
      only(Q30);
      const was = f.changes().length;
      assert.equal((await say({ text: 'write a python function that sorts a list', model: '@auto' })).n.model, Q30);
      assert.equal((await say({ text: 'hi', model: '@auto' })).n.model, Q30);
      assert.deepEqual(f.changes().slice(was).filter((c) => /launch|stop/.test(c)), []);
    });
    await t.test('a picture to look at, then a picture to make, then a chat: it switches each time', async () => {
      only(Q30);
      const id = png.attachment?.id ?? png.id;
      assert.ok(id, JSON.stringify(png));
      const seen = await say({ text: 'what is in this photo?', model: '@auto', attachments: [id] });
      assert.equal(seen.n.model, SEES, seen.n.error);
      assert.deepEqual([...f.running.keys()], [SEES]);
      const made = await say({ text: 'draw a cat in a spacesuit', model: '@auto' });
      assert.equal(made.n.error, undefined);
      assert.equal(made.n.model, PAINTS);
      assert.ok(made.n.blocks.some((b: any) => b.t === 'picture'));
      const back = await say({ conv: made.conv.id, text: 'thanks, now tell me a joke' });
      assert.equal(back.n.error, undefined);
      assert.ok([Q30, SEES, TINY].includes(back.n.model));
    });
    await t.test('Auto never swaps an unrestricted model for one that may refuse', async () => {
      const FREE = 'acme/Tiny-1B-Uncensored';
      const CODER = 'Qwen/Qwen3-Coder-30B-A3B';
      for (const id of [FREE, CODER]) f.install(id, { npu_usage: 60, type: 'Text Generation' });
      only(FREE);
      assert.equal((await say({ text: 'write a python script that renames files', model: '@auto' })).n.model, FREE);
      assert.deepEqual([...f.running.keys()], [FREE]);
      // the user's own choice for coding still counts
      await call('/api/config', { routePrefs: { code: `T/${CODER}` } });
      assert.equal((await say({ text: 'write a python script that renames files', model: '@auto' })).n.model, CODER);
      await call('/api/config', { routePrefs: {} });
      f.rows.delete(FREE), f.rows.delete(CODER);
    });
    await t.test('nothing loaded: the model you normally use comes back, not its twin', async () => {
      const TWINS = ['acme/One-35B-Uncensored', 'acme/Two-35B-Uncensored'];
      for (const id of TWINS) f.install(id, { npu_usage: 60, type: 'Text Generation' });
      for (const id of TWINS) {
        // the connection's own model
        await call('/api/config', { profiles: { T: { type: 'tiiny', url: f.url, apiKey: FAKE_KEY, model: id } } });
        only();
        assert.equal((await say({ text: 'hello there', model: '@auto' })).n.model, id);
        // or, with "whatever is loaded", the one that was loaded before
        await call('/api/config', { profiles: { T: { type: 'tiiny', url: f.url, apiKey: FAKE_KEY, model: 'auto' } } });
        only(id);
        await say({ text: 'hello there', model: '@auto' });
        only();
        assert.equal((await say({ text: 'hello there', model: '@auto' })).n.model, id);
      }
      for (const id of TWINS) f.rows.delete(id);
    });
    await t.test('a model you picked is loaded when it isn’t, and stays the pick', async () => {
      only(PAINTS);
      const { conv, n } = await say({ text: 'fix this function', profile: 'T', model: TINY });
      assert.equal(n.error, undefined);
      assert.deepEqual([n.model, conv.model, launches().at(-1)], [TINY, TINY, TINY]);
    });
    await t.test('“whatever is loaded” follows what is loaded, message by message', async () => {
      only(TINY);
      const one = await say({ text: 'hello', profile: 'T', model: 'auto' });
      only(Q30);
      const two = await say({ conv: one.conv.id, text: 'hello again' });
      assert.deepEqual([one.n.model, two.n.model, two.n.error, two.conv.model], [TINY, Q30, undefined, 'auto']);
    });
    await t.test('a model in use elsewhere is never pushed out: Auto uses what is there and says why', async () => {
      only();
      f.load(TINY, 1);
      await call('/api/config', { routePrefs: { code: `T/${Q30}` } });
      const { n } = await say({ text: 'write a python script', model: '@auto' });
      assert.deepEqual([n.model, n.error, [...f.running.keys()]], [TINY, undefined, [TINY]]);
      assert.match(n.route, /using .* now/);
      const mine = await say({ text: 'hello', profile: 'T', model: Q30 });
      assert.match(mine.n.error, /wasn’t loaded.*using/s);
      assert.deepEqual(mine.n.blocks.find((b: any) => b.t === 'error').load, { profile: 'T', model: Q30 });
      await call('/api/config', { routePrefs: {} });
    });
    await t.test('Stop works while a model is loading', async () => {
      only();
      f.sw.loadReads = 6;
      const r = await call('/api/send', { text: 'hello', profile: 'T', model: Q30 });
      await new Promise((x) => setTimeout(x, 300));
      await call('/api/stop', { conv: r.conv });
      const { conv } = await call(`/api/conversations/${r.conv}`);
      assert.ok(!(await call('/api/state')).runs?.length);
      assert.equal(conv.nodes[conv.current].error, undefined);
    });
  } finally {
    srv.close();
    f.close();
  }
});
