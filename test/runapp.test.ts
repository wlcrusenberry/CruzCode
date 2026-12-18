// The "run it" validation step: start the project with its own script, load the page, catch runtime errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appRunCommand, runApp } from '../engine/validate.ts';

const project = (server: string, scripts: Record<string, string> = { start: 'node server.js' }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-runapp-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 't', version: '1.0.0', scripts }));
  fs.writeFileSync(path.join(dir, 'server.js'), server);
  return dir;
};
const http = (onReq: string, announce: string) => `
const http = require('http');
const port = Number(process.env.PORT) || 3456;
http.createServer((req, res) => { ${onReq} }).listen(port, '127.0.0.1', () => console.log(${announce}));`;

test('a healthy server passes', async () => {
  const dir = project(http(`res.end('<h1>hi</h1>')`, '`Server ready at http://localhost:${port}/`'));
  const cmd = appRunCommand(dir)!;
  assert.equal(cmd.cmd, 'npm run start');
  const r = await runApp(dir, cmd, undefined, 20000);
  assert.equal(r.ok, true, r.output);
  assert.match(r.output, /answered 200/);
});

test('"listening on port N" without a URL is found too', async () => {
  const dir = project(http(`res.end('ok')`, '`listening on port ${port}`'));
  const r = await runApp(dir, appRunCommand(dir)!, undefined, 20000);
  assert.equal(r.ok, true, r.output);
});

test('a crash on startup fails with its output', async () => {
  const dir = project(`require('./missing-module');`);
  const r = await runApp(dir, appRunCommand(dir)!, undefined, 20000);
  assert.equal(r.ok, false);
  assert.match(r.output, /exited with code|Cannot find module/);
});

test('a page that errors when loaded fails', async () => {
  const dir = project(http(`console.error('TypeError: x is not a function'); res.statusCode = 500; res.end('boom')`, '`http://127.0.0.1:${port}`'));
  const r = await runApp(dir, appRunCommand(dir)!, undefined, 20000);
  assert.equal(r.ok, false);
  assert.match(r.output, /500|reported an error/);
});

test('a command-line program that finishes passes; no script means nothing to run', async () => {
  const dir = project(`console.log('done')`);
  const r = await runApp(dir, appRunCommand(dir)!, undefined, 20000);
  assert.equal(r.ok, true, r.output);
  assert.match(r.output, /exited cleanly/);
  assert.equal(appRunCommand(project('', {})), null);
});
