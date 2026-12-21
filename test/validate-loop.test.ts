// Always validate, end to end: in Project mode the model writes a broken file, Cruz's checks fail, the failure
// goes back to the model, it fixes the file, and the checks pass. Auto routing picks the model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-val-home-');
process.env.CRUZ_DATA = tmp('cruz-val-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-val-proj-');
process.env.CRUZ_GUI_TOKEN = 'tok';
process.env.CRUZ_GUI_PORT = '0';

test('a failed check goes back to the model, which fixes it', async () => {
  const proj = tmp('cruz-val-app-');
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node app.js' } }));
  const lastUser = (msgs: any[]) => String([...msgs].reverse().find((m) => m.role === 'user')?.content ?? '');
  const mock = await startMock({
    script: (msgs) => {
      const last = msgs.at(-1);
      const fixing = lastUser(msgs).includes('CruzCode validated your work');
      if (last.role === 'tool' || String(last.content).includes('<tool_response')) return { text: fixing ? 'Fixed the syntax error.' : 'Wrote app.js.' };
      return fixing
        ? { calls: [{ name: 'Write', args: { file_path: 'app.js', content: 'console.log("ok");\n' } }] }
        : { calls: [{ name: 'Write', args: { file_path: 'app.js', content: 'console.log("ok";\n' } }] };
    },
  });
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => (await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as any;
  try {
    await call('/api/config', { profiles: { Pocket: { type: 'tiiny', url: mock.url } }, activeProfile: 'Pocket', permissionMode: 'yolo' });
    await call('/api/auto-approve', { agree: (await call('/api/state')).autoApprove.notice }); // the notice agreed to, as in the app
    await call('/api/refresh', { profile: 'Pocket' });
    const conv = (await call('/api/conversations', { mode: 'project', folder: proj, permissionMode: 'yolo' })).conv;
    assert.equal(conv.model, '@auto');
    const ac = new AbortController();
    const ended = (async () => {
      const r = await fetch(`${base}/events?token=tok`, { signal: ac.signal });
      const rd = r.body!.getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await rd.read();
        if (done) return;
        buf += new TextDecoder().decode(value);
        if (buf.includes('"turn_end"')) return;
      }
    })();
    await new Promise((r) => setTimeout(r, 100));
    const sent = await call('/api/send', { conv: conv.id, text: 'Write app.js that logs ok' });
    assert.ok(!sent.error, sent.error);
    let timer: any;
    await Promise.race([ended, new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('timeout')), 30000)))]);
    clearTimeout(timer);
    ac.abort();

    const c = (await call(`/api/conversations/${conv.id}`)).conv;
    const node = c.nodes[c.current];
    const logs = node.blocks.filter((b: any) => b.t === 'log').map((b: any) => b.text);
    assert.equal(node.blocks[0].t, 'route');
    assert.match(node.blocks[0].text, /coding in the project/);
    assert.ok(logs.some((l: string) => l.startsWith('✗ Validation failed (1/3)')), logs.join('\n'));
    assert.ok(logs.some((l: string) => l.startsWith('✓ Validation passed')), logs.join('\n'));
    assert.equal(fs.readFileSync(path.join(proj, 'app.js'), 'utf8'), 'console.log("ok");\n');
    // the failure report the model received named the broken file
    assert.match(JSON.stringify(mock.requests), /CruzCode validated your work[\s\S]*app\.js/);
  } finally {
    srv.close();
    mock.close();
  }
});
