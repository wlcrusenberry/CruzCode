// Project checkpoints: saved after changes, skip what they should, and going back restores files exactly, keeps
// where you were (so it can be undone), sends files that didn't exist yet to Recently Deleted, and never touches
// skipped files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_DATA = tmp('cruz-cp-data-');
process.env.CRUZ_HOME = tmp('cruz-cp-home-');

test('checkpoints: save, list, go back, undo going back', async () => {
  const { saveCheckpoint, listCheckpoints, planRestore, restoreCheckpoint } = await import('../engine/checkpoints.ts');
  const { listTrash } = await import('../engine/trash.ts');
  const root = path.join(tmp('cruz-cp-proj-'), 'app');
  const w = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const r = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
  w('index.html', '<h1>v1</h1>');
  w('src/app.js', 'console.log(1)\n');
  w('node_modules/dep/index.js', 'dependency');
  w('.gitignore', 'secret.env\n*.log\nbuild/\n');
  w('secret.env', 'KEY=1');
  w('debug.log', 'log');
  w('build/out.js', 'built');

  // the first save is the starting point; skipped files aren't in it
  const start = (await saveCheckpoint(root, { kind: 'yours', label: 'x' })).checkpoint!;
  assert.equal(start.kind, 'start');
  assert.equal(start.files, 3, 'index.html, src/app.js, .gitignore');
  // nothing changed: no checkpoint
  assert.equal((await saveCheckpoint(root, { kind: 'reply', label: 'nothing' })).checkpoint, undefined);

  // an AI reply changes, adds and removes files
  w('index.html', '<h1>v2</h1>');
  w('src/new.js', 'new');
  fs.rmSync(path.join(root, 'src/app.js'));
  const reply = (await saveCheckpoint(root, { kind: 'reply', label: 'Add a page', conv: 'c1', node: 'n1' })).checkpoint!;
  assert.deepEqual(reply.changed, ['index.html']);
  assert.deepEqual(reply.added, ['src/new.js']);
  assert.deepEqual(reply.removed, ['src/app.js']);
  assert.equal(reply.node, 'n1');

  // you then edit a file yourself; going back warns about it
  w('index.html', '<h1>my own edit</h1>');
  w('debug.log', 'changed log'); // skipped: never touched
  const p = await planRestore(root, start.id);
  assert.deepEqual(p.outside, ['index.html']);
  assert.deepEqual(p.write.sort(), ['index.html', 'src/app.js']);
  assert.deepEqual(p.remove, ['src/new.js']);

  const res = await restoreCheckpoint(root, start.id);
  assert.equal(r('index.html'), '<h1>v1</h1>');
  assert.equal(r('src/app.js'), 'console.log(1)\n');
  assert.equal(fs.existsSync(path.join(root, 'src/new.js')), false);
  assert.equal(r('debug.log'), 'changed log', 'skipped files are left alone');
  assert.equal(r('secret.env'), 'KEY=1');
  assert.ok(fs.existsSync(path.join(root, 'node_modules/dep/index.js')));
  assert.ok(res.trashed && listTrash().some((t) => t.id === res.trashed!.id), 'the removed file is in Recently Deleted');
  assert.equal(res.before!.kind, 'before');
  assert.deepEqual(res.before!.changed, ['index.html'], 'your own edit was saved before going back');
  assert.equal(res.restored!.kind, 'restored');

  const list = listCheckpoints(root);
  assert.deepEqual(list.map((c) => c.kind), ['restored', 'before', 'reply', 'start']);

  // going back can itself be undone: to "before", which had your own edit
  await restoreCheckpoint(root, res.before!.id);
  assert.equal(r('index.html'), '<h1>my own edit</h1>');
  assert.equal(r('src/new.js'), 'new');
  assert.equal(fs.existsSync(path.join(root, 'src/app.js')), false);
});

test('checkpoints: old ones are forgotten, the newest always kept, unused contents removed', async () => {
  const { saveCheckpoint, listCheckpoints, checkpointBytes } = await import('../engine/checkpoints.ts');
  const root = tmp('cruz-cp-prune-');
  fs.writeFileSync(path.join(root, 'a.txt'), 'x'.repeat(10000));
  await saveCheckpoint(root, { kind: 'reply', label: 'one' });
  const big = checkpointBytes(root);
  const real = Date.now;
  try {
    Date.now = () => real() + 40 * 86_400_000; // 40 days later
    fs.writeFileSync(path.join(root, 'a.txt'), 'small');
    await saveCheckpoint(root, { kind: 'reply', label: 'two', keepDays: 30 });
  } finally {
    Date.now = real;
  }
  assert.deepEqual(listCheckpoints(root).map((c) => c.label), ['two']);
  assert.ok(checkpointBytes(root) < big, 'the old 10 KB content was removed');
});
