#!/usr/bin/env node
// Publish a finished build on GitHub, after `node scripts/release.mjs` and after the release commit is pushed:
//
//   node scripts/publish.mjs --notes release-notes.md [--version X.Y.Z] [--dry-run]
//
// It makes two GitHub releases, tagged vX.Y.Z:
//   • wlcrusenberry/CruzCode (private, the code): the Mac and Windows installers and the Linux AppImage.
//   • wlcrusenberry/CruzCode-releases (public, downloads only): the same, the signed Mac update bundle, and
//     latest.json.
// The AppImage can't be built on a Mac: it comes from the Linux check on GitHub for this exact commit (it waits for
// that run, downloads what it built and signs it here with the updater key, which never leaves this computer). Installed copies of CruzCode read that latest.json to find, check and install new versions, and show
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
let r0;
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

// ---------- the Linux AppImage: built by the Linux check for this commit, signed here ----------
step('Waiting for the Windows and Linux checks of this commit, and getting the Linux AppImage');
const runFor = (file) => JSON.parse(gh(['run', 'list', '-R', CODE_REPO, '--workflow', file, '--commit', head, '--limit', '1', '--json', 'databaseId,status,conclusion']).out || '[]')[0];
/** The check of this exact commit on that system, finished and passed: nothing is published without it. */
async function passed(name, file) {
  let run = runFor(file);
  for (let i = 0; i < 6 && !run; i++) (await new Promise((res) => setTimeout(res, 10000)), (run = runFor(file)));
  if (!run) fail(`No ${name} check has started for ${head.slice(0, 7)}. Look at Actions → ${name} on GitHub.`);
  // watching can end early (a lost connection): ask again until it really is over
  for (let i = 0; i < 20 && run.status !== 'completed'; i++) {
    if (!i) console.log(`  waiting for ${name} check ${run.databaseId} to finish (up to 20 minutes)…`);
    gh(['run', 'watch', String(run.databaseId), '-R', CODE_REPO, '--interval', '30'], { stdio: ['ignore', 'ignore', 'ignore'] });
    await new Promise((res) => setTimeout(res, 5000));
    run = runFor(file) ?? run;
  }
  if (run.conclusion !== 'success') fail(`The ${name} check for this commit didn't pass (${run.conclusion || run.status}): https://github.com/${CODE_REPO}/actions/runs/${run.databaseId}`);
  return run;
}
const wrun = await passed('Windows', 'windows.yml');
console.log(`  ✓ Windows check ${wrun.databaseId} passed`);
const lrun = await passed('Linux', 'linux.yml');
const ldir = path.join(stage, 'linux');
r0 = gh(['run', 'download', String(lrun.databaseId), '-R', CODE_REPO, '-n', 'cruz-linux-appimage', '-D', ldir]);
if (!r0.ok) fail(`Couldn't download the AppImage from the Linux check: ${r0.err}`);
const built0 = fs.readdirSync(ldir).filter((f) => f === `CruzCode_${VERSION}_amd64.AppImage`);
if (built0.length !== 1) fail(`The Linux check didn't make CruzCode_${VERSION}_amd64.AppImage (found: ${fs.readdirSync(ldir).join(', ') || 'nothing'}).`);
const appImage = path.join(stage, `CruzCode-${VERSION}-x86_64.AppImage`);
fs.renameSync(path.join(ldir, built0[0]), appImage);
const head4 = fs.readFileSync(appImage).subarray(0, 11);
if (head4.toString('latin1', 1, 4) !== 'ELF' || head4.toString('latin1', 8, 10) !== 'AI') fail('The downloaded file is not an AppImage.');
const keyFile = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || path.join(os.homedir(), '.cruz-release', 'updater.key');
const key = process.env.TAURI_SIGNING_PRIVATE_KEY || (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '');
if (!key) fail(`No updater key (${keyFile}) to sign the AppImage with.`);
const tauriBin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tauri.cmd' : 'tauri');
const signed = spawnSync(tauriBin, ['signer', 'sign', appImage], { encoding: 'utf8', cwd: ROOT, env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '' } });
if (signed.status !== 0 || !fs.existsSync(`${appImage}.sig`)) fail(`Signing the AppImage failed: ${signed.stderr || signed.stdout}`);
const linuxSig = fs.readFileSync(`${appImage}.sig`, 'utf8').trim();
console.log(`  ✓ ${path.basename(appImage)} from Linux check ${lrun.databaseId} (built, opened and checked on Linux), signed for updates`);

const dl = (name) => `https://github.com/${RELEASES_REPO}/releases/download/${TAG}/${encodeURIComponent(name)}`;
const manifest = {
  version: VERSION,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'darwin-aarch64': { signature: mac.signature, url: dl(path.basename(macAsset)) },
    'windows-x86_64': { signature: win.signature, url: dl(winSame ? path.basename(exe) : path.basename(winAsset)) },
    'linux-x86_64': { signature: linuxSig, url: dl(path.basename(appImage)) },
  },
};
const latest = path.join(stage, 'latest.json');
fs.writeFileSync(latest, JSON.stringify(manifest, null, 2) + '\n');
const notesPath = path.join(stage, 'notes.md');
const sums = [dmg, exe, appImage].map((f) => `${sha256(f)}  ${path.basename(f)}`).join('\n');
fs.writeFileSync(notesPath, notes.includes(sha256(dmg)) ? notes : `${notes}\n\n## Checksums (SHA-256)\n\n\`\`\`\n${sums}\n\`\`\`\n`);

console.log(`CruzCode ${VERSION} → ${CODE_REPO} (installers) and ${RELEASES_REPO} (installers + updates)`);
for (const f of [dmg, exe, appImage, macAsset, ...(winAsset ? [winAsset] : []), latest]) console.log(`  ${path.basename(f)}  ${(fs.statSync(f).size / 1048576).toFixed(1)} MB`);

if (dry) {
  console.log(`\nDry run: nothing uploaded. Files staged in ${stage}`);
  process.exit(0);
}

// ---------- publish ----------
const title = `CruzCode ${VERSION}`;
step(`Publishing ${TAG} on ${CODE_REPO}`);
let r = gh(['release', 'create', TAG, dmg, exe, appImage, '-R', CODE_REPO, '--target', head, '--title', title, '--notes-file', notesPath, '--latest']);
if (!r.ok) fail(`GitHub refused the release: ${r.err}`);
console.log(`  ✓ ${r.out}`);
step(`Publishing ${TAG} on ${RELEASES_REPO}`);
r = gh(['release', 'create', TAG, dmg, exe, appImage, macAsset, ...(winAsset ? [winAsset] : []), latest, '-R', RELEASES_REPO, '--title', title, '--notes-file', notesPath, '--latest']);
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

// ---------- the Docker image: built and published by the Docker workflow (amd64 and arm64) ----------
step('Starting the Docker image build');
r = gh(['workflow', 'run', 'docker.yml', '-R', CODE_REPO, '--ref', 'main', '-f', `version=${VERSION}`, '-f', 'push=true']);
if (r.ok) console.log(`  ✓ ghcr.io/wlcrusenberry/cruzcode:${VERSION} is building (about 10 minutes): gh run list -R ${CODE_REPO} -w Docker`);
else console.log(`  ! Couldn't start the Docker build (${r.err}). Start it from GitHub: Actions → Docker → Run workflow, with push on.`);
console.log(`\n✓ CruzCode ${VERSION} is published. Installed copies will offer it within 6 hours of their next check.`);
fs.rmSync(stage, { recursive: true, force: true });
