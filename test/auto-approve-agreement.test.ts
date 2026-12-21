// Auto-approve needs agreement to the notice as it reads now. A chat (or the default) set to Auto-approve under
// an older notice, or none, is held back to asking first until the user agrees again, and declining turns it off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-aa-home-');
process.env.CRUZ_DATA = tmp('cruz-aa-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-aa-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_VAULT = 'file';

test('auto-approve: asked again when the notice changes; held back until agreed; declining turns it off', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const { AUTO_APPROVE_NOTICE, loadGlobalConfig } = await import('../engine/config.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, b?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: b ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const aa = async () => (await call('/api/state')).json.autoApprove;
  try {
    assert.equal(AUTO_APPROVE_NOTICE >= 2, true);
    // nobody chose it: nothing to ask
    assert.deepEqual(await aa(), { notice: AUTO_APPROVE_NOTICE, agreed: false, needsAgreement: false });

    // a Code chat set to Auto-approve, agreed to the old notice (as everyone before this change): ask again
    const conv = (await call('/api/conversations', { mode: 'project' })).json.conv;
    await call(`/api/conversations/${conv.id}/update`, { permissionMode: 'yolo' });
    assert.equal((await aa()).needsAgreement, true);

    // agreeing to an outdated wording doesn't count
    assert.equal((await call('/api/auto-approve', { agree: AUTO_APPROVE_NOTICE - 1 })).status, 409);
    assert.equal((await aa()).agreed, false);

    // declining: off everywhere, back to asking first
    assert.equal((await call('/api/auto-approve', { off: true })).status, 200);
    assert.equal((await call(`/api/conversations/${conv.id}`)).json.conv.permissionMode, 'default');
    assert.deepEqual(await aa(), { notice: AUTO_APPROVE_NOTICE, agreed: false, needsAgreement: false });

    // the default set to Auto-approve also counts; agreeing to the current notice records it
    await call('/api/config', { permissionMode: 'yolo' });
    assert.equal((await aa()).needsAgreement, true);
    assert.equal((await call('/api/auto-approve', { agree: AUTO_APPROVE_NOTICE })).status, 200);
    assert.deepEqual(await aa(), { notice: AUTO_APPROVE_NOTICE, agreed: true, needsAgreement: false });
    assert.equal(loadGlobalConfig()!.autoApproveAgreed, AUTO_APPROVE_NOTICE);
  } finally {
    srv.close();
  }
});
