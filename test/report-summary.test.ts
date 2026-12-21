// The problem summary is safe to post publicly: no addresses, home folder, keys or settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-rep-home-');
process.env.CRUZ_DATA = tmp('cruz-rep-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-rep-proj-');
process.env.CRUZ_GUI_TOKEN = 'tok';

test('report summary: version, connection types and recent errors, nothing private', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const { log } = await import('../engine/log.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, b?: any) => (await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).json() as any;
  try {
    await call('/api/config', { profiles: { Home: { type: 'openai', url: 'http://192.168.1.50:11434/v1', apiKey: 'sk-secretsecret123' } }, activeProfile: 'Home', systemPrompt: 'my private prompt' });
    log('error', `couldn't open ${os.homedir()}/Secret Project/app.js via http://192.168.1.50:11434/v1 with api_key=sk-secretsecret123`);
    const { text } = await call('/api/report-summary');
    assert.match(text, /CruzCode \d+\.\d+\.\d+/);
    assert.match(text, /- openai: /);
    assert.match(text, /ERROR couldn't open ~\/Secret Project\/app\.js via <address>/);
    for (const leak of [os.homedir() + '/', '192.168.1.50', 'sk-secretsecret123', 'my private prompt']) assert.ok(!text.includes(leak), leak);
  } finally {
    srv.close();
  }
});
