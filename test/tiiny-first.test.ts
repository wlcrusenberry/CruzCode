// Every launch tries the Tiiny Pocket first, then the default, then the others, and never changes the saved default.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTiinyFirst } from '../engine/tiinyfirst.ts';
import { FAKE_KEY, startFakeTiiny } from './fake-tiiny.ts';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `cruz-tf-${p}-`)));
Object.assign(process.env, { CRUZ_HOME: tmp('home'), CRUZ_DATA: tmp('data'), CRUZ_PROJECTS_DIR: tmp('projects'), CRUZ_GUI_TOKEN: 'tok', CRUZ_GUI_PORT: '0', CRUZ_NO_AUTO_MODEL_CHECK: '1', CRUZ_TIINYOS: '0', CRUZ_TIINY_URL: 'http://127.0.0.1:9' });

const until = async (what: () => unknown) => {
  for (let i = 0; i < 300 && !(await what()); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(await what(), 'happened in time');
};
const open: { stop: () => void }[] = [];
afterEach(() => open.splice(0).forEach((s) => s.stop()));

/** A launch with made-up connections: `up` says which answer right now. */
function launch(profiles: Record<string, any>, saved: string, up: Set<string>, o: { tiiny?: () => { ok: boolean; needsKey?: boolean }; installed?: boolean; slow?: string } = {}) {
  const results = new Map<string, any>();
  const seen: string[] = [];
  const looks = { n: 0 };
  const s = createTiinyFirst({
    profiles: () => profiles,
    saved: () => saved,
    check: async (n) => {
      if (o.slow === n) await new Promise((r) => setTimeout(r, 5000).unref());
      results.set(n, up.has(n) ? { ok: true, error: '' } : { ok: false, error: 'no answer' });
    },
    result: (n) => results.get(n),
    answers: async (n) => up.has(n),
    look: async () => (looks.n++, o.tiiny?.() ?? { ok: false }),
    installed: () => !!o.installed,
    changed: () => seen.push(s.view().status),
    timing: { wait: 60, every: 15, until: 3000 },
  });
  open.push(s);
  return { s, seen, looks };
}
const T = { type: 'tiiny' }, O = { type: 'ollama' }, C = { type: 'openai', cloud: 'openai' };

test('the Tiiny is used even when another connection is the default and listed first', async () => {
  const { s, seen } = launch({ Ollama: O, Tiiny: T }, 'Ollama', new Set(['Ollama', 'Tiiny']));
  const going = s.run();
  assert.equal(s.active(), 'Tiiny', 'from the first moment');
  await going;
  assert.equal(s.active(), 'Tiiny');
  assert.deepEqual(seen, ['looking', 'using']);
});

test('no answer: the default, then the others; and the Tiiny as soon as it is there', async () => {
  const up = new Set(['Ollama', 'Other']);
  const { s } = launch({ Other: O, Ollama: O, Tiiny: T }, 'Ollama', up);
  await s.run();
  assert.equal(s.active(), 'Ollama');
  assert.deepEqual([s.view().status, s.view().using, s.view().error], ['fallback', 'Ollama', 'no answer']);
  up.add('Tiiny');
  await until(() => s.active() === 'Tiiny');
  assert.equal(s.view().late, true);
  const down = launch({ Ollama: O, Tiiny: T, Other: O }, 'Tiiny', new Set(['Other']));
  await down.s.run();
  assert.equal(down.s.active(), 'Other');
});

test('a Tiiny that takes too long does not hold everything up', async () => {
  const { s } = launch({ Tiiny: T, Ollama: O }, 'Tiiny', new Set(['Ollama']), { slow: 'Tiiny' });
  const t = Date.now();
  await s.run();
  assert.equal(s.active(), 'Ollama');
  assert.ok(Date.now() - t < 2000);
});

test('a cloud service is never picked for you, unless it is your default', async () => {
  const a = launch({ Tiiny: T, Cloud: C }, 'Tiiny', new Set(['Cloud']));
  await a.s.run();
  assert.equal(a.s.active(), 'Tiiny');
  assert.equal(a.s.view().using, undefined);
  const b = launch({ Tiiny: T, Cloud: C, Ollama: O }, 'Cloud', new Set(['Cloud', 'Ollama']));
  await b.s.run();
  assert.equal(b.s.active(), 'Cloud');
});

test('your own choice wins for the rest of the session', async () => {
  const up = new Set(['Ollama']);
  const { s } = launch({ Ollama: O, Tiiny: T }, 'Ollama', up);
  await s.run();
  s.chosen();
  up.add('Tiiny');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(s.active(), 'Ollama');
});

test('no Tiiny added yet: it is looked for, offered when found, and mentioned only when TiinyOS is here', async () => {
  let there = false;
  const a = launch({ Ollama: O }, 'Ollama', new Set(['Ollama']), { installed: true, tiiny: () => ({ ok: there, needsKey: there }) });
  await a.s.run();
  assert.equal(a.s.view().status, 'missing');
  there = true; // TiinyOS was opened
  await until(() => a.s.view().status === 'found');
  assert.equal(a.s.view().needsKey, true);
  assert.equal(a.s.active(), 'Ollama', 'offered, not switched');
  assert.deepEqual(a.seen, ['missing', 'found']);
  const b = launch({ Ollama: O }, 'Ollama', new Set(['Ollama']));
  await b.s.run();
  assert.equal(b.looks.n, 1, 'looked');
  assert.equal(b.s.view().status, 'idle', 'and said nothing');
});

test('the real engine at launch', async () => {
  const { startMock } = await import('./mock-server.ts');
  const { startGuiServer } = await import('../engine/server.ts');
  const mock = await startMock({ script: () => ({ text: 'ok' }) });
  const fake = await startFakeTiiny();
  const file = path.join(process.env.CRUZ_HOME!, 'config.json');
  const other = { type: 'openai', url: `${mock.url}/v1`, model: 'qwen3-30b' };
  const run = async (profiles: any, job: (get: (p: string, body?: any) => Promise<any>) => Promise<void>) => {
    fs.writeFileSync(file, JSON.stringify({ activeProfile: 'Other', profiles }));
    const srv = await startGuiServer({});
    try {
      await job(async (p, body) => (await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json());
    } finally {
      srv.close();
    }
  };
  try {
    await run({ Other: other, Tiiny: { type: 'tiiny', url: fake.url, apiKey: FAKE_KEY } }, async (get) => {
      await until(async () => (await get('/api/state')).tiinyStart.status === 'using');
      assert.equal((await get('/api/state')).activeProfile, 'Tiiny');
      assert.equal((await get('/api/conversations', { mode: 'chat' })).conv.profile, 'Tiiny', 'new chats use it');
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).activeProfile, 'Other', 'the saved default stays');
      await get('/api/config', { activeProfile: 'Other' });
      assert.equal((await get('/api/state')).activeProfile, 'Other');
    });
    await run({ Other: other, Tiiny: { type: 'tiiny', url: fake.url, apiKey: 'old-key' } }, async (get) => {
      await until(async () => (await get('/api/state')).tiinyStart.status === 'fallback');
      const s = await get('/api/state');
      assert.equal(s.activeProfile, 'Other');
      assert.match(s.tiinyStart.error, /API key/);
      assert.ok(!JSON.stringify(s).includes('old-key'));
    });
    process.env.CRUZ_TIINY_URL = fake.url;
    await run({ Other: other }, async (get) => {
      await until(async () => (await get('/api/state')).tiinyStart.status === 'found');
      assert.equal((await get('/api/state')).tiinyStart.needsKey, true);
      const d = await get('/api/discover');
      assert.equal(d.tiiny, true, 'a Tiiny that wants its key is not "not detected"');
      assert.equal(d.found[0].needsKey, true);
    });
    assert.deepEqual(fake.changes(), [], 'only read from the Tiiny');
  } finally {
    mock.close();
    fake.close();
  }
});
