// Safety copies: what's copied and left out, keeping the last 5, putting one back (after copying where you are),
// and the Linux layout where the data folder sits inside ~/.cruzcode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeBackup, listBackups, restoreBackup, backupsDir } from '../engine/backup.ts';

const w = (f: string, t: string) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, t));
const r = (f: string) => fs.readFileSync(f, 'utf8');

test('safety copies: copy, keep 5, put back', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-bk-home-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-bk-data-'));
  process.env.CRUZ_HOME = home;
  process.env.CRUZ_DATA = data;
  w(path.join(data, 'conversations', 'c1.json'), '{"title":"first"}');
  w(path.join(data, 'projects.json'), '[]');
  w(path.join(data, 'checkpoints', 'x', 'big'), 'left out');
  w(path.join(data, 'logs', 'engine.log'), 'left out');
  w(path.join(home, 'config.json'), '{"a":1}');
  w(path.join(home, 'skills', 'mine', 'SKILL.md'), 'skill');

  const b = makeBackup('update', '0.0.7');
  assert.equal(b.files, 4);
  const dir = path.join(backupsDir(), b.id);
  assert.equal(r(path.join(dir, 'data', 'conversations', 'c1.json')), '{"title":"first"}');
  assert.equal(r(path.join(dir, 'home', 'skills', 'mine', 'SKILL.md')), 'skill');
  assert.ok(!fs.existsSync(path.join(dir, 'data', 'checkpoints')) && !fs.existsSync(path.join(dir, 'data', 'logs')) && !fs.existsSync(path.join(dir, 'data', 'backups')));

  // later changes, then put the copy back
  w(path.join(data, 'conversations', 'c1.json'), '{"title":"changed"}');
  w(path.join(data, 'conversations', 'c2.json'), '{"title":"new"}');
  fs.rmSync(path.join(home, 'skills'), { recursive: true });
  const res = restoreBackup(b.id, '0.0.8');
  assert.equal(r(path.join(data, 'conversations', 'c1.json')), '{"title":"first"}');
  assert.ok(!fs.existsSync(path.join(data, 'conversations', 'c2.json')));
  assert.equal(r(path.join(home, 'skills', 'mine', 'SKILL.md')), 'skill');
  assert.equal(r(path.join(data, 'checkpoints', 'x', 'big')), 'left out', 'what copies leave out is left alone');
  // where you were is saved first, so putting back can be undone
  assert.equal(res.before.reason, 'before-restore');
  assert.equal(r(path.join(backupsDir(), res.before.id, 'data', 'conversations', 'c2.json')), '{"title":"new"}');

  // half-made copies are never offered; only the newest 5 are kept
  fs.mkdirSync(path.join(backupsDir(), 'unfinished'), { recursive: true });
  for (let i = 0; i < 6; i++) makeBackup('manual', '0.0.8');
  assert.equal(listBackups().length, 5);
  assert.ok(!fs.existsSync(path.join(backupsDir(), 'unfinished')));
  assert.throws(() => restoreBackup('nope', '0.0.8'), /no longer exists/);
});

test('safety copies: data folder inside ~/.cruzcode (Linux) is copied once', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-bk-lx-'));
  process.env.CRUZ_HOME = home;
  process.env.CRUZ_DATA = path.join(home, 'data');
  w(path.join(home, 'config.json'), '{}');
  w(path.join(home, 'data', 'conversations', 'c.json'), '{}');
  const b = makeBackup('update', '0.0.7');
  assert.equal(b.files, 2);
  assert.ok(!fs.existsSync(path.join(backupsDir(), b.id, 'home', 'data')));
});
