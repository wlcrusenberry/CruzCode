// Private feedback: what is sent, what is refused before sending, clear words when it fails, never sent twice, and off
// without a form. A stand-in receives it: nothing here goes to the real form service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-fb-home-');
process.env.CRUZ_DATA = tmp('cruz-fb-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-fb-proj-');
process.env.CRUZ_VAULT = 'file';
process.env.CRUZ_GUI_TOKEN = 'test-token';

test('feedback reaches the form service once, and failures say so', async () => {
  const got: any[] = [];
  let status = 200;
  let answer: any = { ok: true };
  const form = http.createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    got.push({ url: req.url, headers: req.headers, body: JSON.parse(b) });
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise<void>((r) => form.listen(0, '127.0.0.1', r));
  process.env.CRUZ_FEEDBACK_URL = `http://127.0.0.1:${(form.address() as any).port}/f/test`;
  const { startGuiServer } = await import('../engine/server.ts');
  const { FEEDBACK_FORM } = await import('../engine/feedback.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const send = async (b: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}/api/feedback`, { method: 'POST', headers: { 'x-cruz-token': 'test-token', 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    const ok = await send({ kind: 'problem', first: 'It froze\nwhen I clicked', second: 'A picture', details: 'CruzCode 1 on macOS', email: ' sam@example.com ' });
    assert.deepEqual(ok, { status: 200, json: { ok: true } });
    assert.equal(got.length, 1);
    assert.match(got[0].body._subject, /^CruzCode.* \d+\.\d+\.\d+ · Problem: It froze$/);
    assert.equal(got[0].body.email, 'sam@example.com');
    assert.equal(got[0].body.message, 'What happened?\nIt froze\nwhen I clicked\n\nWhat did you expect?\nA picture\n\nCruzCode 1 on macOS');
    assert.equal(got[0].headers.accept, 'application/json');
    assert.ok(!JSON.stringify(got[0]).includes('test-token'));
    // no address given: none is sent
    await send({ kind: 'message', first: 'Thanks!', email: '' });
    assert.ok(!('email' in got[1].body));
    assert.equal(got[1].body.message, 'Thanks!');
    // refused here: nothing goes out
    for (const [b, why] of [
      [{ kind: 'message', first: '  ' }, /Write something/],
      [{ kind: 'nope', first: 'x' }, /incomplete/],
      [{ kind: 'toString', first: 'x' }, /incomplete/],
      [{ kind: 'message', first: 'x', email: 'not an address' }, /email address/],
      [{ kind: 'message', first: 'x'.repeat(30_000) }, /too long/],
    ] as [any, RegExp][]) {
      const r = await send(b);
      assert.equal(r.status, 400);
      assert.match(r.json.error, why);
    }
    assert.equal(got.length, 2);
    // the service says no: a clear message, and one try only
    for (const [s, a, why] of [
      [429, {}, /Too many/],
      [422, { errors: [{ message: 'should be an email' }] }, /should be an email/],
      [404, { errors: [{ message: 'Form not found' }] }, /answered 404/],
      [500, {}, /answered 500/],
    ] as [number, any, RegExp][]) {
      [status, answer] = [s, a];
      const before: number = got.length;
      const r = await send({ kind: 'idea', first: 'Themes' });
      assert.equal(r.status, 502);
      assert.match(r.json.error, why);
      assert.equal(got.length, before + 1);
    }
    process.env.CRUZ_FEEDBACK_URL = 'http://127.0.0.1:9/f/test';
    assert.match((await send({ kind: 'idea', first: 'Themes' })).json.error, /Check your internet/);
    // no form: off
    delete process.env.CRUZ_FEEDBACK_URL;
    if (!FEEDBACK_FORM) assert.equal((await send({ kind: 'idea', first: 'Themes' })).status, 503);
  } finally {
    srv.close();
    form.close();
  }
});
