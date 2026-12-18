// Secrets live in the system vault, not the config file: saved as "@vault", read back on load, moved there from
// an old plain-text config, and removed when their profile goes. Uses a separate Keychain service and cleans up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-vault-home-'));
const SERVICE = `Cruz-test-${process.pid}`;
const file = () => path.join(process.env.CRUZ_HOME!, 'config.json');
const inKeychain = (acct: string) => spawnSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', acct, '-w'], { encoding: 'utf8' }).stdout.trim();

test('file mode keeps secrets in the 0600 config file', async () => {
  process.env.CRUZ_VAULT = 'file';
  const { saveGlobalConfig, loadGlobalConfig, DEFAULT_CONFIG } = await import('../engine/config.ts');
  saveGlobalConfig({ ...DEFAULT_CONFIG, activeProfile: 'A', profiles: { A: { type: 'openai', url: 'http://x/v1', apiKey: 'sk-file' } } });
  assert.match(fs.readFileSync(file(), 'utf8'), /sk-file/);
  assert.equal(loadGlobalConfig()!.profiles.A.apiKey, 'sk-file');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file()).mode & 0o777, 0o600);
});

test('macOS Keychain holds the secrets; the file holds only references', { skip: process.platform !== 'darwin' }, async () => {
  process.env.CRUZ_VAULT = 'keychain';
  process.env.CRUZ_VAULT_SERVICE = SERVICE;
  const { saveGlobalConfig, loadGlobalConfig, DEFAULT_CONFIG } = await import('../engine/config.ts');
  const { vaultClearCache } = await import('../engine/vault.ts');
  try {
    // an old config with plain-text secrets moves them on first load
    fs.writeFileSync(file(), JSON.stringify({ ...DEFAULT_CONFIG, activeProfile: 'A', profiles: { A: { type: 'openai', url: 'http://x/v1', apiKey: 'sk-"quoted" \\ key' } }, github: { token: 'ghp_test123', login: 'me' } }));
    const loaded = loadGlobalConfig()!;
    assert.equal(loaded.profiles.A.apiKey, 'sk-"quoted" \\ key');
    const text = fs.readFileSync(file(), 'utf8');
    assert.doesNotMatch(text, /sk-|ghp_/);
    assert.equal(JSON.parse(text).profiles.A.apiKey, '@vault');
    assert.equal(inKeychain('profile:A'), 'sk-"quoted" \\ key');
    assert.equal(inKeychain('github'), 'ghp_test123');

    // read back fresh, from the Keychain
    vaultClearCache();
    const again = loadGlobalConfig()!;
    assert.equal(again.profiles.A.apiKey, 'sk-"quoted" \\ key');
    assert.equal(again.github!.token, 'ghp_test123');

    // removing the profile and the GitHub sign-in removes their Keychain items
    saveGlobalConfig({ ...again, profiles: {}, activeProfile: '', github: undefined });
    assert.equal(inKeychain('profile:A'), '');
    assert.equal(inKeychain('github'), '');
  } finally {
    for (const a of ['profile:A', 'github']) spawnSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', a]);
    delete process.env.CRUZ_VAULT;
  }
});
