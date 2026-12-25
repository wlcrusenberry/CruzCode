import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-log-'));
process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-home-'));
const { addStep, readLog, logOf, stepText, failed } = await import('../engine/buildlog.ts');
const { DATA_DIR } = await import('../engine/store.ts');
const folder = path.join(os.tmpdir(), 'My App');

assert.ok(DATA_DIR.startsWith(os.tmpdir()), 'never the real data folder');

test('the log tells the whole story, outside the project', () => {
  addStep(folder, { kind: 'start', text: 'Make it build', model: 'qwen', mode: 'yolo', chat: 'App' });
  addStep(folder, { kind: 'tool', name: 'Bash', input: JSON.stringify({ command: 'swift build' }), result: 'PE.swift:117: error: no such type\n[Exit code 1]', ms: 1300 });
  addStep(folder, { kind: 'tool', who: 'helper 2', name: 'Write', input: JSON.stringify({ file_path: 'a.txt', content: 'one\ntwo' }), result: 'Wrote a.txt', ms: 5 });
  addStep(folder, { kind: 'end', why: 'finished', ms: 65_000, steps: 2, files: ['a.txt'] });
  const r = readLog(folder);
  assert.ok(r.file.startsWith(path.join(DATA_DIR, 'logs', 'projects')));
  for (const re of [/REQUEST · App · qwen · yolo\n    Make it build/, /FAILED · Bash · 1\.3 s\n    \$ swift build\n    ---\n    PE\.swift:117/, /STEP \(helper 2\) · Write/, /END · finished · 1 min 5 s · 2 steps · files changed: a\.txt/]) assert.match(r.text, re);
  assert.notEqual(logOf(folder), logOf(path.join(os.tmpdir(), 'other', 'My App')));
});

test('keys and passwords never reach the log', () => {
  addStep(folder, { kind: 'tool', name: 'Bash', input: JSON.stringify({ command: 'curl -H "Authorization: Bearer abcdef1234567890" x' }), result: 'API_KEY=supersecretvalue\npassword: hunter2222\nsk-abcdefghijklmnop', ms: 1 });
  addStep(folder, { kind: 'tool', name: 'Write', input: JSON.stringify({ file_path: '.env', content: 'STRIPE_SECRET=topsecret99\nDB_URL=postgres://me:pa55word9@host/db' }), result: '-----BEGIN PRIVATE KEY-----\nMIIabc\nzzz\n-----END PRIVATE KEY-----', ms: 1 });
  assert.doesNotMatch(readLog(folder).text, /abcdef1234567890|supersecretvalue|hunter2222|abcdefghijklmnop|topsecret99|pa55word9|MIIabc/);
});

test('long results are shortened, a full log is set aside, and reading starts at a whole entry', () => {
  assert.ok(stepText({ kind: 'tool', name: 'Bash', input: '{}', result: 'x'.repeat(90_000), ms: 1 }).length < 14_000);
  const big = path.join(os.tmpdir(), 'big');
  for (let k = 0; k < 60; k++) addStep(big, { kind: 'tool', name: 'Bash', input: '{}', result: `${k} `.repeat(3000), ms: 1 });
  const r = readLog(big, 50_000);
  assert.ok(r.more && /^\[\d{4}-/.test(r.text));
  fs.appendFileSync(logOf(big), 'y'.repeat(5_000_000));
  addStep(big, { kind: 'note', text: 'new file' });
  const n = readLog(big);
  assert.ok(n.earlier && fs.existsSync(n.earlier) && n.size < 1000);
});

test('what counts as failed', () => {
  assert.ok(failed('Error: no') && failed('out\n[Exit code 1]') && failed('Not run: again'));
  assert.ok(!failed('0 errors') && !failed('fine'));
});
