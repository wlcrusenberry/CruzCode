// Running in Docker: the folder list stays inside the projects folder, the window's key is kept between
// containers, and the address must still name this computer (any published port).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-dk-home-');
process.env.CRUZ_DATA = tmp('cruz-dk-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-dk-proj-');
process.env.CRUZ_IN_DOCKER = '1';
delete process.env.CRUZ_GUI_TOKEN;

const get = (port: number, p: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: any }>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: p, headers }, (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(d || '{}') }));
      })
      .on('error', reject);
  });

test('docker mode: folder list, kept key, host check', async () => {
  fs.mkdirSync(path.join(process.env.CRUZ_PROJECTS_DIR!, 'site'));
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  let printed = '';
  process.stdout.write = ((s: any) => ((printed += s), true)) as any;
  const srv = await startGuiServer({ port: 0 });
  process.stdout.write = out;
  try {
    const token = fs.readFileSync(path.join(process.env.CRUZ_DATA!, 'window-token'), 'utf8').trim();
    assert.match(token, /^[0-9a-f]{48}$/);
    assert.match(printed, new RegExp(`is running[\\s\\S]*token=${token}`));
    const h = { 'x-cruz-token': token, host: 'localhost:8080' }; // published on another port: fine
    const list = await get(srv.port, '/api/dirs?path=.', h);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.dirs, ['site']);
    assert.equal((await get(srv.port, '/api/dirs?path=..', h)).status, 400);
    assert.equal((await get(srv.port, `/api/dirs?path=${encodeURIComponent('/etc')}`, h)).status, 400);
    assert.equal((await get(srv.port, '/api/state', { ...h, host: 'attacker.example:8080' })).status, 403);
    const st = await get(srv.port, '/api/state', h);
    assert.equal(st.body.docker.projects, process.env.CRUZ_PROJECTS_DIR);
  } finally {
    srv.close();
  }
});
