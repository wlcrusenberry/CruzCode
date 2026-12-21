import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { longFetch } from '../engine/longfetch.ts';
import { friendly } from '../engine/provider.ts';

test('streams a slow reply, sends the body, and stops on abort', async () => {
  let got = '';
  const srv = http.createServer((req, res) => {
    req.on('data', (d) => (got += d));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('one\n');
      setTimeout(() => res.end('two\n'), 150); // a pause mid-reply is fine
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const r = await longFetch(base + '/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":"é"}' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/event-stream');
    assert.equal(await r.text(), 'one\ntwo\n');
    assert.equal(got, '{"a":"é"}');

    const ac = new AbortController();
    const r2 = await longFetch(base + '/y', { method: 'POST', body: '{}', signal: ac.signal });
    const reader = r2.body!.getReader();
    await reader.read();
    ac.abort();
    await assert.rejects(async () => {
      for (;;) if ((await reader.read()).done) throw new Error('ended normally');
    }, /abort/i);
  } finally {
    srv.close();
  }
  await assert.rejects(longFetch('http://127.0.0.1:9/', { signal: AbortSignal.abort() }), /abort/i);
  const err = await longFetch('http://127.0.0.1:9/').catch((e) => e);
  assert.match(friendly(err), /connection was refused \(ECONNREFUSED\)/);
});
