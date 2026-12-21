#!/usr/bin/env node
// Publish a finished build on GitHub, after `node scripts/release.mjs` and after the release commit is pushed:
//
//   node scripts/publish.mjs --notes release-notes.md [--version X.Y.Z] [--dry-run]
//
// It makes two GitHub releases, tagged vX.Y.Z:
//   • wlcrusenberry/CruzCode (private, the code): the Mac and Windows installers.
//   • wlcrusenberry/CruzCode-releases (public, downloads only): the installers, the signed Mac update bundle, and
//     latest.json. Installed copies of CruzCode read that latest.json to find, check and install new versions, and show
//     the notes as "What's new".
// Nothing is ever overwritten: if either release exists already, it stops before uploading anything. At the end it
// downloads latest.json and checks every file the way an installed app will, without signing in.
// Needs the GitHub CLI signed in (`gh auth login`). CRUZ_CODE_REPO / CRUZ_RELEASES_REPO override the repositories.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const CODE_REPO = process.env.CRUZ_CODE_REPO || 'wlcrusenberry/CruzCode';
// keep in step with RELEASES_REPO in engine/config.ts, which installed apps use
const RELEASES_REPO = process.env.CRUZ_RELEASES_REPO || 'wlcrusenberry/CruzCode-releases';

const args = process.argv.slice(2);
const opt = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const dry = args.includes('--dry-run');
const fail = (m) => {
  console.error(`\n✗ ${m}`);
  process.exit(1);
};
const step = (m) => console.log(`\n▸ ${m}`);
const ghBin = [process.env.GH, path.join(os.homedir(), '.local', 'bin', 'gh'), 'gh'].find((g) => g && (g === 'gh' || fs.existsSync(g)));
const gh = (a, o = {}) => {
  const r = spawnSync(ghBin, a, { encoding: 'utf8', cwd: ROOT, ...o });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || String(r.error ?? '') };
};
const git = (a) => spawnSync('git', a, { encoding: 'utf8', cwd: ROOT }).stdout?.trim() ?? '';
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// ---------- what to publish ----------
const VERSION = opt('--version') || JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const TAG = `v${VERSION}`;
const notesFile = opt('--notes');
if (!notesFile || !fs.existsSync(notesFile)) fail('Give the release notes: --notes <file.md> (what is new or fixed; it is shown in the app before updating).');
const notes = fs.readFileSync(notesFile, 'utf8').trim();
if (notes.length < 20) fail('The release notes are too short to tell anyone what changed.');

const dmg = path.join(DIST, `CruzCode-${VERSION}-aarch64.dmg`);
const exe = path.join(DIST, `CruzCode-${VERSION}-x64-setup.exe`);
for (const f of [dmg, exe]) if (!fs.existsSync(f)) fail(`Missing ${path.relative(ROOT, f)}: build it first with node scripts/release.mjs.`);

const feedFile = path.join(DIST, 'updates', 'latest.json');
if (!fs.existsSync(feedFile)) fail('Missing dist/updates/latest.json: the build had no updater key (~/.cruz-release/updater.key).');
const built = JSON.parse(fs.readFileSync(feedFile, 'utf8'));
if (built.version !== VERSION) fail(`dist/updates/latest.json is for ${built.version}, not ${VERSION}.`);
const mac = built.platforms?.['darwin-aarch64'];
const win = built.platforms?.['windows-x86_64'];
if (!mac?.signature || !win?.signature) fail('dist/updates/latest.json needs both the Mac and the Windows update (with signatures).');
const local = (u) => path.join(DIST, 'updates', decodeURIComponent(u));
const macBundle = local(mac.url);
const winBundle = local(win.url);
for (const f of [macBundle, winBundle]) if (!fs.existsSync(f)) fail(`Missing the update file ${path.relative(ROOT, f)}.`);

// assets, under names that say what they are
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-publish-'));
const asset = (src, name) => {
  const p = path.join(stage, name);
  fs.copyFileSync(src, p);
  return p;
};
const macAsset = asset(macBundle, `CruzCode-${VERSION}-aarch64.app.tar.gz`);
// the Windows update is the installer itself (installed quietly); if this build's differ, ship the update file too
const winSame = sha256(winBundle) === sha256(exe);
const winAsset = winSame ? null : asset(winBundle, `CruzCode-${VERSION}-x64-update.exe`);
const dl = (name) => `https://github.com/${RELEASES_REPO}/releases/download/${TAG}/${encodeURIComponent(name)}`;
const manifest = {
  version: VERSION,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'darwin-aarch64': { signature: mac.signature, url: dl(path.basename(macAsset)) },
    'windows-x86_64': { signature: win.signature, url: dl(winSame ? path.basename(exe) : path.basename(winAsset)) },
  },
};
const latest = path.join(stage, 'latest.json');
fs.writeFileSync(latest, JSON.stringify(manifest, null, 2) + '\n');
const notesPath = path.join(stage, 'notes.md');
const sums = [dmg, exe].map((f) => `${sha256(f)}  ${path.basename(f)}`).join('\n');
fs.writeFileSync(notesPath, notes.includes(sha256(dmg)) ? notes : `${notes}\n\n## Checksums (SHA-256)\n\n\`\`\`\n${sums}\n\`\`\`\n`);

console.log(`CruzCode ${VERSION} → ${CODE_REPO} (installers) and ${RELEASES_REPO} (installers + updates)`);
for (const f of [dmg, exe, macAsset, ...(winAsset ? [winAsset] : []), latest]) console.log(`  ${path.basename(f)}  ${(fs.statSync(f).size / 1048576).toFixed(1)} MB`);

// ---------- checks before anything is uploaded ----------
step('Checking GitHub and git');
if (!gh(['auth', 'status']).ok) fail('The GitHub CLI is not signed in. Run: gh auth login');
if (git(['status', '--porcelain'])) fail('There are uncommitted changes. Commit the release first.');
const head = git(['rev-parse', 'HEAD']);
const pushed = gh(['api', `repos/${CODE_REPO}/commits/main`, '-q', '.sha']).out;
if (pushed !== head) fail(`main on GitHub (${pushed.slice(0, 7) || 'none'}) isn't this commit (${head.slice(0, 7)}). Push first: git push`);
if (!gh(['repo', 'view', RELEASES_REPO, '--json', 'visibility', '-q', '.visibility']).out.match(/PUBLIC/i)) fail(`${RELEASES_REPO} must exist and be public, so installed apps can download updates.`);
for (const repo of [CODE_REPO, RELEASES_REPO]) if (gh(['release', 'view', TAG, '-R', repo]).ok) fail(`${repo} already has a release ${TAG}. Releases are never overwritten: build a new version.`);
console.log('  ✓ signed in, committed, pushed, nothing to overwrite');
if (dry) {
  console.log(`\nDry run: nothing uploaded. Files staged in ${stage}`);
  process.exit(0);
}

// ---------- publish ----------
const title = `CruzCode ${VERSION}`;
step(`Publishing ${TAG} on ${CODE_REPO}`);
let r = gh(['release', 'create', TAG, dmg, exe, '-R', CODE_REPO, '--target', head, '--title', title, '--notes-file', notesPath, '--latest']);
if (!r.ok) fail(`GitHub refused the release: ${r.err}`);
console.log(`  ✓ ${r.out}`);
step(`Publishing ${TAG} on ${RELEASES_REPO}`);
r = gh(['release', 'create', TAG, dmg, exe, macAsset, ...(winAsset ? [winAsset] : []), latest, '-R', RELEASES_REPO, '--title', title, '--notes-file', notesPath, '--latest']);
if (!r.ok) fail(`GitHub refused the downloads release: ${r.err}`);
console.log(`  ✓ ${r.out}`);

// ---------- check it the way an installed app will: no sign-in ----------
step('Checking what installed apps will see');
const feed = `https://github.com/${RELEASES_REPO}/releases/latest/download/latest.json`;
let seen = null;
for (let i = 0; i < 12 && seen?.version !== VERSION; i++) {
  if (i) await new Promise((res) => setTimeout(res, 5000));
  try {
    const res = await fetch(feed, { headers: { accept: 'application/json' } });
    if (res.ok) seen = await res.json();
  } catch {}
}
if (seen?.version !== VERSION) fail(`${feed} doesn't show ${VERSION} yet (it shows ${seen?.version ?? 'nothing'}). Check the release on GitHub.`);
for (const [platform, p] of Object.entries(seen.platforms)) {
  const res = await fetch(p.url, { method: 'HEAD', redirect: 'follow' });
  if (!res.ok) fail(`${platform} update file isn't downloadable (${res.status}): ${p.url}`);
  console.log(`  ✓ ${platform}: ${decodeURIComponent(p.url.split('/').pop())}`);
}
console.log(`  ✓ ${feed} → ${VERSION}`);
console.log(`\n✓ CruzCode ${VERSION} is published. Installed copies will offer it within 6 hours of their next check.`);
fs.rmSync(stage, { recursive: true, force: true });
