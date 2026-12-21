import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as G from '../engine/git.ts';

// deletes go to Recently Deleted: keep this test's trash out of the real data folder
process.env.CRUZ_DATA ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-trash-data-'));

test('git: init, stage, commit, branch, merge, push, pull, clone', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-git-'));
  const remote = path.join(base, 'remote.git');
  const a = path.join(base, 'a');
  fs.mkdirSync(a);
  await G.git(base, ['init', '--bare', '-b', 'main', remote]);

  assert.equal((await G.status(a)).repo, false);
  await G.action(a, 'init', {});
  assert.ok(fs.existsSync(path.join(a, '.gitignore')));
  fs.writeFileSync(path.join(a, 'app.js'), 'console.log(1)\n');
  let st = await G.status(a);
  assert.equal(st.branch, 'main');
  assert.ok(st.files.some((f) => f.path === 'app.js' && f.untracked));

  await G.action(a, 'stage', { paths: ['app.js'] });
  st = await G.status(a);
  assert.ok(st.files.find((f) => f.path === 'app.js')!.staged);
  await G.action(a, 'unstage', { paths: ['app.js'] });
  assert.ok(!(await G.status(a)).files.find((f) => f.path === 'app.js')!.staged);

  const c = await G.action(a, 'commit', { message: 'First commit', all: true });
  assert.match(c.commit, /First commit/);
  assert.equal((await G.status(a)).files.length, 0);

  // diff of a change, then discard it
  fs.writeFileSync(path.join(a, 'app.js'), 'console.log(2)\n');
  assert.match((await G.action(a, 'diff', { path: 'app.js' })).diff, /\+console\.log\(2\)/);
  await G.action(a, 'discard', { paths: ['app.js'] });
  // git may convert line endings on checkout (core.autocrlf, as on Windows): compare the text, not the line ends
  assert.equal(fs.readFileSync(path.join(a, 'app.js'), 'utf8').replace(/\r\n/g, '\n'), 'console.log(1)\n');

  // branch, commit, merge back
  await G.action(a, 'checkout', { branch: 'feature/x', create: true });
  fs.writeFileSync(path.join(a, 'b.txt'), 'b\n');
  await G.action(a, 'commit', { message: 'Add b', all: true });
  await G.action(a, 'checkout', { branch: 'main' });
  assert.ok(!fs.existsSync(path.join(a, 'b.txt')));
  const m = await G.action(a, 'merge', { branch: 'feature/x' });
  assert.equal(m.ok, true);
  assert.ok(fs.existsSync(path.join(a, 'b.txt')));
  const br = (await G.action(a, 'branches', {})).branches as G.Branch[];
  assert.deepEqual(br.filter((b) => !b.remote).map((b) => b.name).sort(), ['feature/x', 'main']);
  await G.action(a, 'delete-branch', { branch: 'feature/x' });
  await assert.rejects(G.action(a, 'checkout', { branch: '--evil', create: true }), /valid branch/);

  // remote, push with upstream, then a second clone pulls a change
  await G.action(a, 'remote-add', { name: 'origin', url: 'https://example.invalid/x.git' });
  await G.git(a, ['remote', 'set-url', 'origin', remote]);
  await G.action(a, 'push', {});
  st = await G.status(a);
  assert.equal(st.upstream, 'origin/main');
  const b = path.join(base, 'b');
  await G.git(base, ['clone', remote, b]);
  fs.writeFileSync(path.join(b, 'c.txt'), 'c\n');
  await G.action(b, 'commit', { message: 'Add c', all: true });
  await G.action(b, 'push', {});
  await G.action(a, 'fetch', {});
  assert.equal((await G.status(a)).behind, 1);
  await G.action(a, 'pull', {});
  assert.ok(fs.existsSync(path.join(a, 'c.txt')));
  assert.equal((await G.action(a, 'log', {})).log[0].subject, 'Add c');

  // a merge conflict is reported, and can be aborted
  await G.action(a, 'checkout', { branch: 'side', create: true });
  fs.writeFileSync(path.join(a, 'app.js'), 'side\n');
  await G.action(a, 'commit', { message: 'side', all: true });
  await G.action(a, 'checkout', { branch: 'main' });
  fs.writeFileSync(path.join(a, 'app.js'), 'main\n');
  await G.action(a, 'commit', { message: 'main', all: true });
  const conflict = await G.action(a, 'merge', { branch: 'side' });
  assert.equal(conflict.ok, false);
  assert.deepEqual(conflict.conflicts, ['app.js']);
  assert.equal((await G.status(a)).merging, true);
  await G.action(a, 'merge-abort', {});
  assert.equal((await G.status(a)).merging, false);

  fs.rmSync(base, { recursive: true, force: true });
});

test('git: the GitHub token goes through the credential helper, never argv or config', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-gh-'));
  await G.git(dir, ['init', '-q']);
  const r = await G.git(dir, ['credential', 'fill'], { token: 'tok_SECRET123', input: 'protocol=https\nhost=github.com\n\n' });
  assert.match(r.out, /username=x-access-token/);
  assert.match(r.out, /password=tok_SECRET123/);
  const other = await G.git(dir, ['credential', 'fill'], { token: 'tok_SECRET123', input: 'protocol=https\nhost=gitlab.example\n\n' });
  assert.doesNotMatch(other.out, /tok_SECRET123/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8'), /SECRET/);
  fs.rmSync(dir, { recursive: true, force: true });
});
