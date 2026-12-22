#!/usr/bin/env node
// The whole release, for macOS (Apple Silicon, or Intel on an Intel Mac) and Windows x64:
//   gates (no-Anthropic check, type-checks, engine and interface tests) → version bump → UI → icons → engines (smoke-tested) →
//   Tauri builds → verified, versioned files in dist/:
//     dist/CruzCode-<version>-<arch>.dmg
//     dist/CruzCode-<version>-x64-setup.exe
// The gates run before the bump, so a failing build never uses up a version number. Nothing in dist/ is ever
// overwritten: a rebuild of the same version is saved as …-build2, …-build3.
//   node scripts/release.mjs            next patch version (2.1.0 → 2.1.1), Mac and Windows
//   node scripts/release.mjs --minor    next minor version (2.1.3 → 2.2.0)
//   node scripts/release.mjs --major    next major version
//   node scripts/release.mjs --version 3.0.0
//   node scripts/release.mjs --no-bump  rebuild this version
//   --mac-only / --windows-only          one platform
//   --skip-tests                         skip the engine and interface tests (the type-checks still run)
// Windows is cross-built from the Mac. It needs, in ~/.local/cruz-toolchain (or $CRUZ_TOOLCHAIN): LLVM (clang-cl,
// lld-link), NSIS (nsis/nsis-3.13/bin/makensis), and the Rust target x86_64-pc-windows-msvc with cargo-xwin. The
// official Windows node.exe for the engine is downloaded from nodejs.org and checked against its published SHA-256.
//
// Updates: when the updater key exists (~/.cruz-release/updater.key, or $TAURI_SIGNING_PRIVATE_KEY[_PATH]), each
// build also writes signed update bundles to dist/updates/<version>/ and the feed dist/updates/latest.json.
// Then `node scripts/publish.mjs --notes <file.md>` puts them on GitHub, where installed copies find them by themselves
// (wlcrusenberry/CruzCode-releases). CruzCode installs only bundles signed with this key.
//
// Code signing (optional; see SIGNING.md):
//   macOS:   APPLE_SIGNING_IDENTITY="Developer ID Application: …"  (+ APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID, or
//            APPLE_API_ISSUER, APPLE_API_KEY, APPLE_API_KEY_PATH to notarize). Without it the app is ad-hoc signed.
//   Windows: CRUZ_WIN_SIGN_COMMAND='osslsigncode sign -pkcs12 cert.pfx -pass … -t http://timestamp.digicert.com -in %1 -out %1.signed && mv %1.signed %1'
//            (%1 is the file to sign). Without it the installer is unsigned.
import { spawnSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
const DIST = path.join(ROOT, 'dist');
const MAC = !args.includes('--windows-only');
const WIN = !args.includes('--mac-only');
const WIN_TARGET = 'x86_64-pc-windows-msvc';
const TOOLS = process.env.CRUZ_TOOLCHAIN || path.join(os.homedir(), '.local', 'cruz-toolchain');
const dmgName = (v) => `CruzCode-${v}-${arch}.dmg`;
const exeName = (v) => `CruzCode-${v}-x64-setup.exe`;
const released = (v) => fs.existsSync(path.join(DIST, dmgName(v))) || fs.existsSync(path.join(DIST, exeName(v)));
const node = process.execPath;
const bin = (p) => path.join(ROOT, 'node_modules', '.bin', p);
const fail = (msg) => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};
const run = (label, cmd, a, opts = {}) => {
  console.log(`\n▸ ${label}`);
  const r = spawnSync(cmd, a, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (r.status !== 0) fail(`${label} failed${r.error ? `: ${r.error.message}` : ''}`);
};

// ---------- Windows toolchain (checked up front, before any work) ----------
let winEnv = null;
if (WIN) {
  const llvm = fs.existsSync(TOOLS) ? fs.readdirSync(TOOLS).filter((d) => /^LLVM-/.test(d)).sort().pop() : undefined;
  const llvmBin = llvm && path.join(TOOLS, llvm, 'bin');
  const nsisBin = path.join(TOOLS, 'nsis', 'nsis-3.13', 'bin');
  const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
  const missing = [];
  if (!llvmBin || !fs.existsSync(path.join(llvmBin, 'clang-cl'))) missing.push(`LLVM (clang-cl, lld-link) in ${TOOLS}/LLVM-*`);
  if (!fs.existsSync(path.join(nsisBin, 'makensis'))) missing.push(`NSIS makensis in ${nsisBin}`);
  if (!fs.existsSync(path.join(cargoBin, 'cargo-xwin'))) missing.push('cargo-xwin (cargo install --locked cargo-xwin)');
  const targets = spawnSync(path.join(cargoBin, 'rustup'), ['target', 'list', '--installed'], { encoding: 'utf8' }).stdout ?? '';
  if (!targets.includes(WIN_TARGET)) missing.push(`the Rust target (rustup target add ${WIN_TARGET})`);
  if (missing.length) fail(`The Windows build needs:\n  - ${missing.join('\n  - ')}\nOr build only the Mac app with --mac-only.`);
  // makensis needs a UTF-8 locale (NSIS bug #1165), or it crashes generating the language tables
  winEnv = { ...process.env, CI: 'true', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', PATH: [nsisBin, llvmBin, cargoBin, process.env.PATH].join(path.delimiter) };
}

// ---------- update signing and code signing ----------
const keyFile = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || path.join(os.homedir(), '.cruz-release', 'updater.key');
const updaterKey = process.env.TAURI_SIGNING_PRIVATE_KEY || (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '');
const signEnv = updaterKey ? { TAURI_SIGNING_PRIVATE_KEY: updaterKey, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '' } : {};
const configOverride = {};
if (!updaterKey) {
  configOverride.bundle = { createUpdaterArtifacts: false };
  console.log(`! No updater key (${keyFile}): building without update bundles. Create one with: npx tauri signer generate -w ${keyFile}`);
}
const winSign = process.env.CRUZ_WIN_SIGN_COMMAND;
const tauriArgs = (extra) => [...extra, ...(Object.keys(configOverride).length ? ['--config', JSON.stringify(configOverride)] : [])];
// A "Developer ID Application" certificate in the login keychain is used by itself; APPLE_SIGNING_IDENTITY overrides.
const findDeveloperId = () => {
  const r = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  return r.stdout?.match(/"(Developer ID Application: [^"]+)"/)?.[1];
};
const appleId = process.env.APPLE_SIGNING_IDENTITY || (process.platform === 'darwin' ? findDeveloperId() : undefined);
if (appleId) process.env.APPLE_SIGNING_IDENTITY = appleId;
// Notarize with Tauri's variables, or afterwards with a notarytool profile saved in the keychain
// (xcrun notarytool store-credentials cruz-notary --apple-id … --team-id …), named by CRUZ_NOTARY_PROFILE.
const notaryProfile = process.env.CRUZ_NOTARY_PROFILE || (appleId && spawnSync('xcrun', ['notarytool', 'history', '--keychain-profile', 'cruz-notary'], { encoding: 'utf8' }).status === 0 ? 'cruz-notary' : '');
const notarizing = !!(appleId && (process.env.APPLE_ID || process.env.APPLE_API_KEY || notaryProfile));
console.log(`  macOS signing: ${appleId ? `${appleId}${notarizing ? ' + notarization' : ' (NOT notarized: other Macs will still block it; see SIGNING.md)'}` : 'ad hoc: other Macs will block it until opened via Privacy & Security (no Developer ID certificate; see SIGNING.md)'}`);
console.log(`  Windows signing: ${winSign ? 'CRUZ_WIN_SIGN_COMMAND' : 'unsigned (no CRUZ_WIN_SIGN_COMMAND)'}`);
const updates = { platforms: {} };
/** Copy one platform's update bundle and signature into dist/updates/<dir>/ and note it for latest.json. */
const addUpdate = (platform, dir, file) => {
  const sigFile = `${file}.sig`;
  if (!fs.existsSync(file) || !fs.existsSync(sigFile)) fail(`The update bundle or its signature is missing: ${file}`);
  if (Math.min(fs.statSync(file).mtimeMs, fs.statSync(sigFile).mtimeMs) < BUILD_STARTED - 1000) fail(`The update bundle ${file} (or its signature) is older than this build`);
  const name = path.basename(file).replace(/\s+/g, '_');
  const dest = path.join(DIST, 'updates', dir);
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(file, path.join(dest, name), fs.constants.COPYFILE_EXCL);
  updates.platforms[platform] = { signature: fs.readFileSync(sigFile, 'utf8').trim(), url: `${dir}/${encodeURIComponent(name)}` };
};

// The bundle this build just made: its exact name, and written after the build started. Old bundles stay in the
// same folders (Cruz_0.0.5_x64-setup.exe from an earlier app name once got shipped as CruzCode 0.0.5's installer,
// because a "contains the version" match sorted it last), so a name match alone is never enough.
const BUILD_STARTED = Date.now();
const freshBundle = (dir, name) => {
  const p = path.join(dir, name);
  if (!fs.existsSync(p)) fail(`The build did not make ${name} in ${dir}`);
  if (fs.statSync(p).mtimeMs < BUILD_STARTED - 1000) fail(`${name} in ${dir} is older than this build: it's a leftover, not what was just built`);
  const sig = `${p}.sig`;
  if (fs.existsSync(sig) && fs.statSync(sig).mtimeMs < BUILD_STARTED - 1000) fail(`${name}.sig is older than this build`);
  return name;
};

// ---------- gates: nothing is built or bumped unless the code passes ----------
run('Checking for Anthropic endpoints', node, ['scripts/check-no-anthropic.mjs']);
run('Type-checking the interface', bin('tsc'), ['--noEmit', '-p', 'app']);
run('Type-checking the engine', bin('tsc'), ['--noEmit', '-p', 'engine']);
if (!args.includes('--skip-tests')) {
  // the same runner as `npm test` and the GitHub checks (its settings: file vault, time limit, no automatic model checks)
  run('Running the engine tests', node, ['scripts/test.mjs']);
  run('Running the interface tests', bin('vitest'), ['run', '--config', 'vitest.config.ts']);
}

// ---------- version ----------
const current = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const bump = (v, kind) => {
  const [a, b, c] = v.split('.').map(Number);
  return kind === 'major' ? `${a + 1}.0.0` : kind === 'minor' ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
};
let VERSION = current;
const vi = args.indexOf('--version');
if (vi >= 0) VERSION = args[vi + 1];
else if (!args.includes('--no-bump')) {
  VERSION = bump(current, args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : 'patch');
  while (released(VERSION)) VERSION = bump(VERSION, 'patch'); // never reuse a released number
}
if (!/^\d+\.\d+\.\d+$/.test(VERSION ?? '')) fail(`Not a version number: ${VERSION}`);
if (VERSION !== current) {
  // one version everywhere: package.json, the Tauri app, the Rust crate, the engine
  const edit = (rel, fn) => {
    const f = path.join(ROOT, rel);
    const before = fs.readFileSync(f, 'utf8');
    const after = fn(before);
    if (after === before) throw new Error(`Could not set the version in ${rel}`);
    fs.writeFileSync(f, after);
  };
  edit('package.json', (s) => s.replace(/"version":\s*"[^"]+"/, `"version": "${VERSION}"`));
  edit('src-tauri/tauri.conf.json', (s) => s.replace(/"version":\s*"[^"]+"/, `"version": "${VERSION}"`));
  edit('src-tauri/Cargo.toml', (s) => s.replace(/(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+"/, `$1${VERSION}"`));
  edit('engine/config.ts', (s) => s.replace(/export const VERSION = '[^']+'/, `export const VERSION = '${VERSION}'`));
  console.log(`\n▸ Version ${current} → ${VERSION}`);
} else console.log(`\n▸ Rebuilding version ${VERSION}`);

run('Building the interface', bin('vite'), ['build']);
if (!fs.existsSync(path.join(ROOT, 'app', 'dist', 'index.html'))) fail('The interface build has no index.html');
run('Drawing the icons', node, ['scripts/icons.mjs']);

/** A free name in dist/: the name itself, else name-build2, -build3, … */
const freeName = (name) => {
  const ext = name.endsWith('-setup.exe') ? '-setup.exe' : path.extname(name);
  const stem = name.slice(0, -ext.length);
  let out = path.join(DIST, name);
  for (let n = 2; fs.existsSync(out); n++) out = path.join(DIST, `${stem}-build${n}${ext}`);
  return out;
};
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const outputs = [];

// ---------- engine smoke test: the real binary starts, serves its API, and exits when its app goes away ----------
async function smokeEngine(binPath) {
  console.log('\n▸ Smoke-testing the engine (start, API, shutdown)');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-smoke-'));
  const env = { ...process.env, CRUZ_DATA: path.join(data, 'data'), CRUZ_HOME: path.join(data, 'home'), CRUZ_PROJECTS_DIR: path.join(data, 'p'), CRUZ_GUI_TOKEN: 'smoke', CRUZ_RESOURCES: ROOT };
  const child = spawn(binPath, ['--gui-server'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  try {
    const url = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no address after 20 s:\n${out}`)), 20000);
      const poll = setInterval(() => {
        const m = out.match(/CRUZ_GUI_URL=(\S+)/);
        if (m) {
          clearInterval(poll);
          clearTimeout(t);
          resolve(m[1]);
        }
      }, 50);
      child.on('exit', (c) => reject(new Error(`the engine exited (${c}) before starting:\n${out}`)));
    });
    const base = new URL(url).origin;
    const st = await fetch(`${base}/api/state`, { headers: { 'x-cruz-token': 'smoke' } }).then((r) => r.json());
    if (st.version !== VERSION) throw new Error(`the engine reports ${st.version}, expected ${VERSION}`);
    const page = await fetch(`${base}/`).then((r) => r.text());
    if (!/<div id="root">/.test(page)) throw new Error('the engine does not serve the interface');
    if ((await fetch(`${base}/%E0`)).status !== 400) throw new Error('a malformed address was not rejected');
    if ((await fetch(`${base}/api/state`, { headers: { 'x-cruz-token': 'smoke' } })).status !== 200) throw new Error('the engine stopped answering');
    const diag = await fetch(`${base}/api/diagnostics`, { headers: { 'x-cruz-token': 'smoke' } }).then((r) => r.json());
    if (!diag.text?.includes(`Version ${VERSION}`) || !/engine starting/.test(diag.text)) throw new Error('diagnostics or the engine log are missing');
    child.stdin.end(); // what the app does when it quits
    const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 5000))]);
    if (code === 'timeout') throw new Error('the engine did not exit when its app closed');
    console.log(`  ✓ starts, serves ${VERSION}, rejects bad input, exits cleanly`);
  } catch (e) {
    child.kill('SIGKILL');
    fail(`Engine smoke test: ${e.message}`);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
}

// each build's update bundles get their own folder, never overwritten
let updateDir = VERSION;
for (let n = 2; fs.existsSync(path.join(DIST, 'updates', updateDir)); n++) updateDir = `${VERSION}-build${n}`;

// ---------- macOS ----------
if (MAC) {
  run('Building the Mac engine', node, ['scripts/build-engine.mjs']);
  const engineBin = path.join(ROOT, 'src-tauri', 'binaries', `cruz-engine-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`);
  await smokeEngine(engineBin);
  run('Building CruzCode.app and the DMG (Tauri)', bin('tauri'), tauriArgs(['build', '--bundles', 'app,dmg']), { env: { ...process.env, ...signEnv, CI: 'true' } });

  const bundleDir = path.join(ROOT, 'src-tauri', 'target', 'release', 'bundle');
  const app = path.join(bundleDir, 'macos', 'CruzCode.app');
  console.log('\n▸ Verifying CruzCode.app and the DMG');
  for (const p of ['Contents/MacOS/CruzCode', 'Contents/MacOS/cruz-engine', 'Contents/Resources/ui/index.html', 'Contents/Resources/skills', 'Contents/Resources/templates/web/package-lock.json', 'Contents/Resources/templates/mobile/package-lock.json', 'Contents/Resources/templates/data/data.js'])
    if (!fs.existsSync(path.join(app, p))) fail(`CruzCode.app is missing ${p}`);
  const plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
  if (!plist.includes(`<string>${VERSION}</string>`)) fail(`CruzCode.app's Info.plist does not say ${VERSION}`);
  const sig = spawnSync('codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' });
  if (sig.status !== 0) fail(`CruzCode.app's signature does not verify: ${sig.stderr}`);
  const dmgDir = path.join(bundleDir, 'dmg');
  const dmg = freshBundle(dmgDir, `CruzCode_${VERSION}_${arch}.dmg`);
  const ver = spawnSync('hdiutil', ['verify', path.join(dmgDir, dmg)], { encoding: 'utf8' });
  if (ver.status !== 0) fail(`The DMG does not verify: ${ver.stderr}`);
  console.log('  ✓ app contents, version, signature and DMG checksum');
  fs.mkdirSync(DIST, { recursive: true });
  if (appleId && notaryProfile && !process.env.APPLE_ID && !process.env.APPLE_API_KEY) {
    // Tauri didn't notarize (no APPLE_ID/API key): send the DMG with the saved profile, then staple the ticket
    console.log(`  … notarizing ${dmg} with the "${notaryProfile}" profile (a few minutes)`);
    const n = spawnSync('xcrun', ['notarytool', 'submit', path.join(dmgDir, dmg), '--keychain-profile', notaryProfile, '--wait'], { encoding: 'utf8' });
    if (n.status !== 0 || !/status: Accepted/i.test(n.stdout)) fail(`Notarization failed:\n${n.stdout}${n.stderr}`);
    for (const t of [app, path.join(dmgDir, dmg)]) {
      const st = spawnSync('xcrun', ['stapler', 'staple', t], { encoding: 'utf8' });
      if (st.status !== 0) fail(`Couldn't staple the notarization ticket to ${t}: ${st.stderr || st.stdout}`);
    }
  }
  if (appleId) {
    const gk = spawnSync('spctl', ['--assess', '--type', 'execute', '-vv', app], { encoding: 'utf8' });
    if (gk.status === 0) console.log('  ✓ Gatekeeper accepts CruzCode.app: it opens on any Mac without warnings');
    else if (notarizing) fail(`Gatekeeper rejects the signed, notarized CruzCode.app: ${(gk.stderr || gk.stdout).trim()}`);
    else console.log(`  ! Signed but not notarized: Gatekeeper says ${(gk.stderr || gk.stdout).trim()}`);
  } else console.log('  ! Ad-hoc signed: on other Macs, open it once via System Settings → Privacy & Security → Open Anyway');
  const out = freeName(dmgName(VERSION));
  fs.copyFileSync(path.join(dmgDir, dmg), out, fs.constants.COPYFILE_EXCL);
  outputs.push(out);
  if (updaterKey) addUpdate(`darwin-${arch === 'aarch64' ? 'aarch64' : 'x86_64'}`, updateDir, path.join(bundleDir, 'macos', 'CruzCode.app.tar.gz'));
}

// ---------- Windows ----------
if (WIN) {
  // the official node.exe of this exact Node version, checked against nodejs.org's published hash
  const v = process.version;
  const dir = path.join(TOOLS, 'node-win');
  const winNode = path.join(dir, `node-${v}-win-x64`, 'node.exe');
  if (!fs.existsSync(winNode)) {
    console.log(`\n▸ Downloading the official Node ${v} for Windows (nodejs.org)`);
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, `node-${v}-win-x64.zip`);
    const get = async (u) => {
      const r = await fetch(u);
      if (!r.ok) fail(`${u}: HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    };
    const sums = (await get(`https://nodejs.org/dist/${v}/SHASUMS256.txt`)).toString();
    const want = sums.split('\n').find((l) => l.endsWith(`  node-${v}-win-x64.zip`))?.split(/\s+/)[0];
    const buf = await get(`https://nodejs.org/dist/${v}/node-${v}-win-x64.zip`);
    if (!want || crypto.createHash('sha256').update(buf).digest('hex') !== want) fail('The Node download does not match its published SHA-256');
    fs.writeFileSync(zip, buf);
    run('Unpacking node.exe', 'unzip', ['-q', '-o', zip, `node-${v}-win-x64/node.exe`, '-d', dir]);
  }
  run('Building the Windows engine', node, ['scripts/build-engine.mjs', '--target', WIN_TARGET, '--node-exe', winNode]);
  if (winSign) configOverride.bundle = { ...(configOverride.bundle ?? {}), windows: { signCommand: winSign } };
  run('Building the Windows installer (Tauri, NSIS)', bin('tauri'), tauriArgs(['build', '--runner', 'cargo-xwin', '--target', WIN_TARGET, '--bundles', 'nsis']), { env: { ...winEnv, ...signEnv } });

  console.log('\n▸ Verifying the Windows installer');
  const rel = path.join(ROOT, 'src-tauri', 'target', WIN_TARGET, 'release');
  const nsisDir = path.join(rel, 'bundle', 'nsis');
  const setup = freshBundle(nsisDir, `CruzCode_${VERSION}_x64-setup.exe`);
  const buf = fs.readFileSync(path.join(nsisDir, setup));
  if (buf.toString('latin1', 0, 2) !== 'MZ' || !buf.includes(Buffer.from('NullsoftInst'))) fail('The installer is not an NSIS Windows program');
  const script = fs.readFileSync(path.join(rel, 'nsis', 'x64', 'installer.nsi'), 'utf8');
  for (const want of ['/oname=cruz-engine.exe', '/oname=ui\\index.html', '/oname=skills\\', '/oname=templates\\web\\package-lock.json', '/oname=templates\\mobile\\package-lock.json', '/oname=templates\\data\\data.js', `!define VERSION "${VERSION}"`])
    if (!script.includes(want)) fail(`The installer does not include ${want}`);
  const app = fs.readFileSync(path.join(rel, 'CruzCode.exe'));
  if (app.readUInt16LE(app.readUInt32LE(0x3c) + 4) !== 0x8664) fail('CruzCode.exe is not an x64 Windows program');
  console.log('  ✓ NSIS installer with CruzCode.exe, the engine, the interface, skills and starter apps');
  fs.mkdirSync(DIST, { recursive: true });
  const out = freeName(exeName(VERSION));
  fs.copyFileSync(path.join(nsisDir, setup), out, fs.constants.COPYFILE_EXCL);
  outputs.push(out);
  if (updaterKey) addUpdate('windows-x86_64', updateDir, path.join(nsisDir, setup));
}

// ---------- the update feed ----------
if (updaterKey && Object.keys(updates.platforms).length) {
  const feed = path.join(DIST, 'updates', 'latest.json');
  let prev = {};
  try {
    prev = JSON.parse(fs.readFileSync(feed, 'utf8'));
  } catch {}
  // a one-platform build keeps the other platform's entry when it is the same version
  const keep = prev.version === VERSION ? (prev.platforms ?? {}) : {};
  const manifest = { version: VERSION, notes: process.env.CRUZ_RELEASE_NOTES || `CruzCode ${VERSION}`, pub_date: new Date().toISOString(), platforms: { ...keep, ...updates.platforms } };
  fs.writeFileSync(feed, JSON.stringify(manifest, null, 2) + '\n');
  outputs.push(feed);
  console.log(`\n✓ Update feed: dist/updates/latest.json (${Object.keys(manifest.platforms).join(', ')})`);
}

console.log('');
for (const f of outputs) console.log(`✓ ${path.relative(ROOT, f)}  ${(fs.statSync(f).size / 1e6).toFixed(0)} MB  sha256 ${sha256(f).slice(0, 16)}…`);
