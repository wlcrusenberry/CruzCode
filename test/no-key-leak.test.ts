// The key that opens the app's own interface must never reach a command the model runs: with it, a command could answer
// the app's permission questions itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = (n: string) => fs.mkdtempSync(path.join(os.tmpdir(), `cruz-leak-${n}-`));
Object.assign(process.env, { CRUZ_HOME: tmp('home'), CRUZ_DATA: tmp('data'), CRUZ_PROJECTS_DIR: tmp('p'), CRUZ_VAULT: 'file', CRUZ_GUI_TOKEN: 'secret-app-key', CRUZ_PREVIEW_TOKEN: 'secret-preview-key', CRUZ_GUI_PORT: '0' });

test('programs started by CruzCode do not inherit the app key', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const srv: any = await startGuiServer({});
  const out = spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(process.env))'], { encoding: 'utf8' }).stdout;
  assert.ok(!out.includes('secret-app-key') && !out.includes('secret-preview-key'));
  assert.equal((await fetch(`http://127.0.0.1:${srv.port}/api/state`, { headers: { 'x-cruz-token': 'secret-app-key' } })).status, 200, 'the window still gets in');
  srv.close?.();
  setTimeout(() => process.exit(0), 200).unref();
});
