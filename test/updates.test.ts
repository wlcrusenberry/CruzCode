// The update feed: validated address, the feed's latest.json checked and its relative links made absolute,
// and a clear answer when no feed is set or the feed is broken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-up-home-');
process.env.CRUZ_DATA = tmp('cruz-up-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-up-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';

test('update feed: setting, checking, and bad feeds', async () => {
  let body = JSON.stringify({ version: '99.0.0', notes: 'Big release', platforms: { 'darwin-aarch64': { signature: 'sig', url: '99.0.0/Cruz.app.tar.gz' } } });
  const feedSrv = http.createServer((req, res) => {
    if (req.url === '/cruz/latest.json') {
      res.setHeader('content-type', 'application/json');
      return res.end(body);
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => feedSrv.listen(0, '127.0.0.1', r));
  const feed = `http://127.0.0.1:${(feedSrv.address() as any).port}/cruz/latest.json`;
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, b?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    assert.equal((await call('/api/update')).json.configured, false);
    assert.equal((await call('/api/config', { updateFeed: 'ftp://nope' })).status, 400);
    assert.equal((await call('/api/config', { updateFeed: feed })).status, 200);
    assert.equal((await call('/api/config')).json.updateFeed, feed);
    // no app shell around the engine here: it reports what the feed offers
    const r = (await call('/api/update')).json;
    assert.equal(r.configured, true);
    assert.equal(r.update.version, '99.0.0');
    assert.equal(r.appOnly, true);
    // installing needs the app
    assert.equal((await call('/api/update/install', {})).status, 400);
    // a broken feed is reported, not thrown
    body = '{"hello": 1}';
    assert.match((await call('/api/update')).json.error, /not a Cruz-Vibe latest.json/);
    body = 'not json';
    assert.ok((await call('/api/update')).json.error);
    await call('/api/config', { updateFeed: feed.replace('latest', 'missing') });
    assert.match((await call('/api/update')).json.error, /404/);
    // clearing it
    await call('/api/config', { updateFeed: '' });
    assert.equal((await call('/api/update')).json.configured, false);
  } finally {
    srv.close();
    feedSrv.close();
  }
});
