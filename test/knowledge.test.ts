// Project knowledge search: passages, keyword ranking, meaning search through an embedding model, and a turn
// whose knowledge doesn't fit the context getting only the relevant passages (plus the KnowledgeSearch tool).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-kn-home-');
process.env.CRUZ_DATA = tmp('cruz-kn-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-kn-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';

const filler = (topic: string, words: string[], n: number) =>
  Array.from({ length: n }, (_, i) => `Paragraph ${i} of the ${topic} notes. ${words.map((w, k) => `${w} ${k + i}`).join(', ')}. More detail follows here about ${topic}.\n\n`).join('');
const volcano = filler('volcano', ['volcano', 'magma', 'eruption', 'basalt'], 220);
const ocean = filler('ocean', ['ocean', 'whale', 'tide', 'reef'], 220);
const music = filler('music', ['piano', 'chord', 'melody', 'sonata'], 220);

test('passages cover the whole text with overlap and bounded size', async () => {
  const { chunkText } = await import('../engine/knowledge.ts');
  const parts = chunkText(volcano);
  assert.ok(parts.length > 10);
  assert.ok(parts.every((p) => p.text.length <= 1400));
  assert.equal(parts[0].start, 0);
  const covered = parts.at(-1)!.start + parts.at(-1)!.text.length;
  assert.ok(covered >= volcano.trimEnd().length - 1);
  assert.deepEqual(chunkText(''), []);
});

test('keyword search ranks the right document and respects the budget', async () => {
  const store = await import('../engine/store.ts');
  const { searchKnowledge, knowledgeForPrompt } = await import('../engine/knowledge.ts');
  const p = store.createProject({ name: 'Notes' });
  for (const [n, t] of [['volcano.md', volcano], ['ocean.md', ocean], ['music.md', music]]) store.addKnowledge(p.id, n, t, t.length);
  const hits = searchKnowledge(p.id, 'How does magma cause an eruption?', 6000);
  assert.ok(hits.length > 0);
  assert.ok(hits.every((h) => h.name === 'volcano.md'), hits.map((h) => h.name).join(','));
  assert.ok(hits.reduce((n, h) => n + h.text.length, 0) <= 6000);
  // small budget → passages; big budget → whole files
  assert.match(knowledgeForPrompt(p.id, 'whale tide', 5000), /Relevant passages[\s\S]*ocean\.md/);
  assert.match(knowledgeForPrompt(p.id, 'anything', 10_000_000), /<document name="music\.md">/);
  // the index follows changes to the files
  store.removeKnowledge(p.id, store.getProject(p.id)!.knowledge[0].id);
  assert.equal(searchKnowledge(p.id, 'magma eruption', 6000).length, 0);
});

test('meaning search: vectors from the embedding model, cached on disk', async () => {
  const mock = await startMock({ embed: true, script: () => ({ text: 'ok' }) });
  try {
    const store = await import('../engine/store.ts');
    const { embedKnowledge, searchKnowledge, embeddingModel } = await import('../engine/knowledge.ts');
    const { Provider } = await import('../engine/provider.ts');
    const prov = new Provider({ type: 'openai', url: mock.url + '/v1' });
    const model = embeddingModel(await prov.listModels());
    assert.equal(model, 'nomic-embed-text');
    const p = store.createProject({ name: 'Meaning' });
    for (const [n, t] of [['volcano.md', volcano], ['ocean.md', ocean]]) store.addKnowledge(p.id, n, t, t.length);
    await embedKnowledge(p.id, prov, model!);
    assert.ok(mock.embedCalls.length > 0);
    // "lava" appears in no file; only meaning search can connect it to the volcano notes
    const [qv] = await prov.embed(model!, ['tell me about lava']);
    const hits = searchKnowledge(p.id, 'tell me about lava', 4000, qv);
    assert.ok(hits.length && hits.every((h) => h.name === 'volcano.md'), hits.map((h) => h.name).join(','));
    // a fresh index reuses the vectors saved on disk
    const { knowledgeIndex } = await import('../engine/knowledge.ts');
    const first = mock.embedCalls.reduce((a, b) => a + b, 0);
    knowledgeIndex(p.id).vectors = undefined;
    await embedKnowledge(p.id, prov, model!);
    assert.equal(mock.embedCalls.reduce((a, b) => a + b, 0), first + 0);
  } finally {
    mock.close();
  }
});

test('a turn with too much knowledge sends only the relevant passages and offers KnowledgeSearch', async () => {
  const mock = await startMock({ embed: true, script: () => ({ text: 'Answer.' }) });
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
    await call('/api/config', { profiles: { P: { type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b', contextWindow: 4096 } }, activeProfile: 'P' });
    await call('/api/connect', { type: 'openai', url: mock.url + '/v1' });
    const store = await import('../engine/store.ts');
    const pr = (await call('/api/projects', { name: 'Big notes' })).json.project;
    for (const [n, t] of [['volcano.md', volcano], ['ocean.md', ocean], ['music.md', music]]) store.addKnowledge(pr.id, n, t, t.length);
    const id = (await call('/api/conversations', { mode: 'chat', projectId: pr.id, model: 'qwen3-30b' })).json.conv.id;
    assert.equal((await call('/api/send', { conv: id, text: 'Which chords suit a sonata melody?' })).status, 200);
    for (let i = 0; i < 100 && !mock.requests.length; i++) await new Promise((r) => setTimeout(r, 50));
    const sys = mock.requests[0].messages[0].content as string;
    assert.match(sys, /Relevant passages/);
    assert.match(sys, /music\.md/);
    assert.doesNotMatch(sys, /excerpt document="volcano\.md"/);
    assert.ok(sys.length < 4096 * 3.5, `system prompt ${sys.length} chars`);
    const tools = JSON.stringify(mock.requests[0].tools ?? sys);
    assert.match(tools, /KnowledgeSearch/);
    for (let i = 0; i < 100; i++) {
      if ((await call('/api/state')).json.active === null) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  } finally {
    srv.close();
    mock.close();
  }
});
