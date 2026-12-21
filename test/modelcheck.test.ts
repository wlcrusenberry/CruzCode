// The model check tells a model that works through tools from one that only chats, and one in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkModel } from '../engine/modelcheck.ts';

const call = (name: string, a: any) => ({ id: 'c1', type: 'function' as const, function: { name, arguments: JSON.stringify(a) } });
const reply = (o: any) => ({ content: '', reasoning: '', toolCalls: [], ...o });

test('model check: good, limited and chat-only models', async () => {
  const good = {
    chat: async (msgs: any[]) => {
      const last = msgs.at(-1);
      if (last.role === 'tool') return reply({ content: 'The secret word is pelican.' });
      if (String(last.content).includes('hello.py')) return reply({ toolCalls: [call('write_file', { path: 'hello.py', content: "print('hi')\n" })] });
      return reply({ toolCalls: [call('read_file', { path: './notes.txt' })] });
    },
  };
  const r = await checkModel(good);
  assert.equal(r.verdict, 'code');
  assert.equal(r.passed, 3);

  const sloppy = {
    chat: async (msgs: any[]) => {
      const last = msgs.at(-1);
      if (last.role === 'tool') return reply({ content: 'I read the file.' });
      if (String(last.content).includes('hello.py')) return reply({ toolCalls: [call('write_file', { path: 'hello.py', content: 'print("hello world")' })] });
      return reply({ toolCalls: [call('read_file', { path: 'notes.txt' })] });
    },
  };
  const s = await checkModel(sloppy);
  assert.equal(s.verdict, 'limited');
  assert.deepEqual(s.steps.map((x) => x.ok), [true, false, false]);

  const chatty = { chat: async () => reply({ content: 'I cannot access files, but the secret word might be in notes.txt.' }) };
  const c = await checkModel(chatty);
  assert.equal(c.verdict, 'chat');
  assert.equal(c.steps.length, 1);
  assert.match(c.steps[0].detail, /without calling a tool/);
});

test('model check through the engine: runs on request, saved, shown in state', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startMock } = await import('./mock-server.ts');
  const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
  process.env.CRUZ_HOME = tmp('cruz-mc-home-');
  process.env.CRUZ_DATA = tmp('cruz-mc-data-');
  process.env.CRUZ_PROJECTS_DIR = tmp('cruz-mc-proj-');
  process.env.CRUZ_GUI_TOKEN = 'tok';
  const mock = await startMock({
    script: (msgs: any[]) => {
      const last = msgs.at(-1);
      if (last.role === 'tool' || String(last.content).includes('<tool_response')) return { text: 'The secret word is pelican.' };
      if (String(last.content).includes('hello.py')) return { calls: [{ name: 'write_file', args: { path: 'hello.py', content: "print('hi')" } }] };
      return { calls: [{ name: 'read_file', args: { path: 'notes.txt' } }] };
    },
  });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, b?: any) => (await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).json() as any;
  try {
    await call('/api/config', { profiles: { Box: { type: 'tiiny', url: mock.url } }, activeProfile: 'Box' });
    await call('/api/refresh', { profile: 'Box' });
    assert.ok((await call('/api/model-check', { profile: 'Box', model: 'qwen3-30b' })).started);
    let r: any;
    for (let i = 0; i < 200 && !r?.result; i++) (await new Promise((res) => setTimeout(res, 50)), (r = await call('/api/model-check?key=Box/qwen3-30b')));
    assert.equal(r?.result?.verdict, 'code', JSON.stringify(r));
    assert.equal((await call('/api/state')).modelChecks['Box/qwen3-30b'].verdict, 'code');
  } finally {
    srv.close();
    mock.close();
  }
});
