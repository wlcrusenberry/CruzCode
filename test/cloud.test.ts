// Cloud AI services: nothing is sent before the owner agrees to the service's rules, the address is always the
// service's own, Claude's model list uses its own headers, and a reply a service filtered says so. Also: no wait
// limit on replies unless one is set, and errors that say what happened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-cloud-home-');
process.env.CRUZ_DATA = tmp('cruz-cloud-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-cloud-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_VAULT = 'file';

// every request to anywhere but this computer is caught here, never sent
const NATIVE = globalThis.fetch;
const outside: { url: string; headers: any }[] = [];
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (/^https?:\/\/127\.0\.0\.1/.test(url)) return NATIVE(input, init);
  outside.push({ url, headers: init?.headers ?? {} });
  if (init?.headers?.Authorization === 'Bearer bad') return new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401, headers: { 'content-type': 'application/json' } });
  if (url.includes('/models')) return new Response(JSON.stringify({ data: [{ id: 'cloud-model-a', display_name: 'A' }, { id: 'cloud-model-b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify({ error: { message: 'not in tests' } }), { status: 500 });
}) as any;

test('cloud services: agreement first, their own address, and Auto never picks them', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, b?: any) => {
    const r = await NATIVE(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    const svcs = (await call('/api/cloud-services')).json.services;
    assert.deepEqual(svcs.map((s: any) => s.id).slice(0, 4), ['anthropic', 'openai', 'xai', 'gemini']);
    assert.ok(svcs.every((s: any) => s.keyUrl.startsWith('https://') && !('url' in s)));

    // not agreed: refused, and nothing leaves this computer
    let r = (await call('/api/connect', { cloud: 'openai', apiKey: 'sk-test' })).json;
    assert.equal(r.ok, false);
    assert.match(r.error, /Agree that OpenAI's rules apply first/);
    assert.equal(outside.length, 0);
    // agreed: the models are listed from the service's own address
    r = (await call('/api/connect', { cloud: 'openai', apiKey: 'sk-test', agreed: true })).json;
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.models.map((m: any) => m.id), ['cloud-model-a', 'cloud-model-b']);
    assert.equal(outside.at(-1)!.url, 'https://api.openai.com/v1/models');
    assert.equal(outside.at(-1)!.headers.Authorization, 'Bearer sk-test');

    // a wrong key: the service's own words, and what to do
    r = (await call('/api/connect', { cloud: 'openai', apiKey: 'bad', agreed: true })).json;
    assert.equal(r.ok, false);
    assert.match(r.error, /^OpenAI rejected the API key\. OpenAI said: "Incorrect API key provided.*Check that you copied the whole key, or make a new one at https:/);

    // Claude's list: Anthropic's own headers
    r = (await call('/api/connect', { cloud: 'anthropic', apiKey: 'claude-key', agreed: true })).json;
    assert.equal(r.ok, true, r.error);
    const last = outside.at(-1)!;
    assert.match(last.url, /\/v1\/models\?limit=1000$/);
    assert.equal(last.headers['x-api-key'], 'claude-key');
    assert.ok(last.headers['anthropic-version']);

    // saving needs the agreement, and the address is always the service's own
    assert.equal((await call('/api/config', { profiles: { GPT: { type: 'openai', url: 'http://evil.example/v1', cloud: 'openai', apiKey: 'sk-test', model: 'cloud-model-a' } } })).status, 400);
    assert.equal((await call('/api/config', { profiles: { GPT: { type: 'tiiny', url: 'http://evil.example/v1', cloud: 'openai', apiKey: 'sk-test', model: 'cloud-model-a', cloudAgreed: new Date().toISOString() } } })).status, 200);
    const saved = (await call('/api/config')).json.profiles.GPT;
    assert.equal(saved.url, 'https://api.openai.com/v1');
    assert.equal(saved.type, 'openai');
    assert.ok(!String(saved.apiKey).includes('sk-test'), 'the key is never sent back to the window');
    assert.equal((await call('/api/state')).json.profiles?.find?.((p: any) => p.name === 'GPT')?.cloud ?? 'openai', 'openai');

    // Auto with only a cloud connection: it doesn't quietly send the message there
    await new Promise((res) => setTimeout(res, 200));
    const send = await call('/api/send', { text: 'hello', model: '@auto', mode: 'chat' });
    assert.ok(send.status >= 400, `Auto should refuse, got ${send.status} ${JSON.stringify(send.json)}`);
    assert.match(send.json.error, /Auto only uses models on your own devices/);
    // a new chat with only cloud connections starts on the default model, not Auto
    const fresh = await call('/api/send', { text: 'hello', mode: 'chat' });
    assert.equal(fresh.status, 200, JSON.stringify(fresh.json));
    const conv = (await call(`/api/conversations/${fresh.json.conv}`)).json;
    assert.equal(conv.conv.model, 'cloud-model-a');
    await call('/api/stop', { conv: fresh.json.conv });

  } finally {
    srv.close();
  }
});

/** A tiny OpenAI-style server whose streamed reply is chosen per test. */
async function streamServer(reply: (res: http.ServerResponse) => void) {
  const server = http.createServer(async (req, res) => {
    for await (const _ of req);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    reply(res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, close: () => server.close() };
}
const chunk = (res: http.ServerResponse, delta: any, finish?: string) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish ?? null }] })}\n\n`);

test('no wait limit unless one is set; a set limit says what happened', async () => {
  const { Provider } = await import('../engine/provider.ts');
  const slow = await streamServer((res) =>
    setTimeout(() => {
      chunk(res, { content: 'finally' }, 'stop');
      res.end('data: [DONE]\n\n');
    }, 1500),
  );
  try {
    const free = new Provider({ type: 'openai', url: slow.url, model: 'm' });
    assert.equal((await free.chat([{ role: 'user', content: 'hi' }], [])).content, 'finally');
    const limited = new Provider({ type: 'openai', url: slow.url, model: 'm', idleTimeout: 1 });
    await assert.rejects(limited.chat([{ role: 'user', content: 'hi' }], []), /sent nothing for 1 seconds, the limit set in this connection's Advanced settings/);
  } finally {
    slow.close();
  }
});

test("a reply the cloud service filtered or refused says it was the service's rule", async () => {
  const { Provider } = await import('../engine/provider.ts');
  const filtered = await streamServer((res) => {
    chunk(res, {}, 'content_filter');
    res.end('data: [DONE]\n\n');
  });
  try {
    const p = new Provider({ type: 'openai', url: filtered.url, model: 'm', cloud: 'openai' });
    const notices: string[] = [];
    p.onNotice = (n: string) => notices.push(n);
    await assert.rejects(p.chat([{ role: 'user', content: 'hi' }], []), /OpenAI's content filter stopped this reply. That's OpenAI's rule, not CruzCode's/);
    assert.equal(notices.length, 1);
    // the same server as a local model: no such notice (CruzCode adds no filter of its own)
    const local = new Provider({ type: 'openai', url: filtered.url, model: 'm' });
    assert.equal((await local.chat([{ role: 'user', content: 'hi' }], [])).finishReason, 'content_filter');
  } finally {
    filtered.close();
  }
});

test('errors say what happened', async () => {
  const { friendly } = await import('../engine/provider.ts');
  const net = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code, hostname: 'tiiny.local' } });
  assert.match(friendly(net('ECONNREFUSED')), /refused \(ECONNREFUSED\): nothing is answering/);
  assert.match(friendly(net('ENOTFOUND')), /tiiny\.local doesn't exist on this network/);
  assert.match(friendly(net('ECONNRESET')), /closed the connection in the middle of the reply/);
});
