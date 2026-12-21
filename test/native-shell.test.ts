// On Windows, commands CruzCode writes itself (checks, starting your app) run in cmd.exe, where stopping them stops
// everything they started. Under Git Bash, npm and the app's server outlived taskkill /T (seen on a real Windows
// machine). Commands the model writes in the Bash tool still get bash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shellFor, IS_WIN } from '../engine/platform.ts';

test('generated commands use the native shell on Windows; others are unchanged', () => {
  const native = shellFor('npm run start', { login: true, native: true });
  const plain = shellFor('npm run start', { login: true });
  if (IS_WIN) {
    assert.equal(native.kind, 'cmd');
    assert.deepEqual(native.args, ['/d', '/s', '/c', 'npm run start']);
  } else {
    assert.deepEqual(native, plain);
  }
});
