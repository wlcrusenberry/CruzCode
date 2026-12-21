// The update feed: validated address, the feed's latest.json checked and its relative links made absolute,
// CruzCode's own releases when no feed is set, only newer versions offered, and a clear answer when a feed is broken.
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
  let feedMissing = false;
  const feedSrv = http.createServer((req, res) => {
    if (req.url === '/cruz/latest.json' && !feedMissing) {
      res.setHeader('content-type', 'application/json');
      return res.end(body);
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => feedSrv.listen(0, '127.0.0.1', r));
  const feed = `http://127.0.0.1:${(feedSrv.address() as any).port}/cruz/latest.json`;
  process.env.CRUZ_DEFAULT_UPDATE_FEED = feed;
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
    // no address of your own: CruzCode's releases (here, the test feed standing in for GitHub)
    let cfg = (await call('/api/config')).json;
    assert.equal(cfg.updateFeed, '');
    assert.equal(cfg.defaultUpdateFeed, feed);
    assert.equal(cfg.autoUpdate, true);
    assert.equal((await call('/api/update')).json.update.version, '99.0.0');
    await call('/api/config', { autoUpdate: false });
    assert.equal((await call('/api/config')).json.autoUpdate, false);
    await call('/api/config', { autoUpdate: true });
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
    assert.match((await call('/api/update')).json.error, /not a CruzCode latest.json/);
    body = 'not json';
    assert.ok((await call('/api/update')).json.error);
    await call('/api/config', { updateFeed: feed.replace('latest', 'missing') });
    assert.match((await call('/api/update')).json.error, /No release has been published yet/);
    // CruzCode's releases with none published yet: not an error, just nothing newer
    const savedBody = body;
    await call('/api/config', { updateFeed: '' });
    feedMissing = true;
    const none = (await call('/api/update')).json;
    assert.equal(none.update, null);
    assert.equal(none.error, undefined);
    feedMissing = false;
    body = savedBody;
    // the same or an older version is not an update
    await call('/api/config', { updateFeed: '' });
    body = JSON.stringify({ version: '0.0.1', notes: 'old', platforms: {} });
    assert.equal((await call('/api/update')).json.update, null);
    cfg = (await call('/api/config')).json;
    assert.equal(cfg.updateFeed, '');
  } finally {
    srv.close();
    feedSrv.close();
  }
});

test('newerVersion compares numbers, not text', async () => {
  const { newerVersion } = await import('../engine/config.ts');
  assert.equal(newerVersion('0.0.10', '0.0.9'), true);
  assert.equal(newerVersion('0.1.0', '0.0.99'), true);
  assert.equal(newerVersion('v1.0.0', '0.9.9'), true);
  assert.equal(newerVersion('0.0.4', '0.0.4'), false);
  assert.equal(newerVersion('0.0.4-build2', '0.0.4'), false);
  assert.equal(newerVersion('0.0.3', '0.0.4'), false);
});
