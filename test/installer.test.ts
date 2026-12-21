// Installing Git and the GitHub CLI from Settings: the scripts Cruz opens in Terminal / PowerShell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { installScript, openInstaller, extraBinDirs } from '../engine/installer.ts';

test('Mac scripts: valid bash; gh comes from Homebrew or GitHub\'s signed installer, then sign-in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-inst-'));
  for (const tool of ['git', 'gh', 'gh-login'] as const) {
    const s = installScript(tool, 'darwin');
    assert.equal(s.ext, 'command');
    const f = path.join(dir, `${tool}.sh`);
    fs.writeFileSync(f, s.text);
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${tool}: ${r.stderr}`);
  }
  const gh = installScript('gh', 'darwin').text;
  assert.match(gh, /brew install gh/);
  assert.match(gh, /api\.github\.com\/repos\/cli\/cli\/releases\/latest/);
  assert.match(gh, /_macOS_universal\\\.pkg/);
  assert.match(gh, /pkgutil --check-signature "\$tmp\/gh\.pkg" \| grep -q "Developer ID Installer: GitHub"/);
  assert.ok(gh.indexOf('pkgutil') < gh.indexOf('sudo installer'), 'checks the signature before installing');
  assert.match(gh, /gh auth login --hostname github\.com --git-protocol https --web/);
  assert.match(installScript('git', 'darwin').text, /xcode-select --install/);
  assert.doesNotMatch(installScript('gh-login', 'darwin').text, /brew install|sudo/);
});

test('Windows scripts: winget with the official ids; the user accepts any agreements themselves', () => {
  const gh = installScript('gh', 'win32');
  assert.equal(gh.ext, 'ps1');
  assert.match(gh.text, /winget install --id GitHub\.cli --exact --source winget/);
  assert.match(gh.text, /gh auth login/);
  assert.match(installScript('git', 'win32').text, /winget install --id Git\.Git --exact --source winget/);
  for (const t of ['git', 'gh', 'gh-login'] as const) assert.doesNotMatch(installScript(t, 'win32').text, /accept-(package|source)-agreements|--silent/);
  assert.ok(extraBinDirs('win32').some((d) => d.endsWith('GitHub CLI')));
});

test('opens nothing in tests, and writes the script where it was asked to', () => {
  process.env.CRUZ_INSTALLER_DRY = '1';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-inst-'));
  const { file } = openInstaller('gh', dir);
  assert.ok(file.startsWith(dir));
  assert.match(fs.readFileSync(file, 'utf8'), /GitHub CLI/);
  if (process.platform === 'linux') assert.match(fs.readFileSync(file, 'utf8'), /apt-get install -y gh[\s\S]*dnf install -y gh[\s\S]*github-cli/);
  if (process.platform !== 'win32') assert.ok(fs.statSync(file).mode & 0o100, 'executable');
});

test('Linux: Git and the GitHub CLI come from the package manager, in plain sight', () => {
  const gh = installScript('gh', 'linux');
  assert.equal(gh.ext, 'sh');
  for (const pm of ['apt-get install -y gh', 'dnf install -y gh', 'pacman -S --noconfirm github-cli', 'zypper install -y gh']) assert.ok(gh.text.includes(pm), pm);
  assert.match(gh.text, /gh auth login/);
  const git = installScript('git', 'linux').text;
  assert.match(git, /apt-get install -y git/);
  assert.doesNotMatch(git, /gh auth login/);
  assert.match(installScript('gh-login', 'linux').text, /gh auth login/);
});
