// Things that once lost data or left programs running (0.1.0 review): each test replays what went wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `cruz-stab-${p}-`));
process.env.CRUZ_HOME = tmp('home');
process.env.CRUZ_DATA = tmp('data');

test('a locked key store never costs you a saved key', { skip: process.platform === 'win32' }, () => {
  const dir = tmp('kr');
  // a stand-in for Linux's secret-tool, which can be locked
  fs.writeFileSync(path.join(dir, 'secret-tool'), `#!/bin/sh
cmd=$1; for a; do last=$a; done; f="${dir}/k-$(printf %s "$last" | tr -c 'a-zA-Z0-9' _)"
[ -f "${dir}/LOCKED" ] && { echo locked >&2; exit 1; }
case $cmd in store) cat > "$f";; lookup) [ -f "$f" ] && cat "$f" || exit 1;; clear) rm -f "$f";; esac
`, { mode: 0o755 });
  const code = `
    import fs from 'node:fs';
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const C = await import(${JSON.stringify(path.resolve('engine/config.ts'))});
    const V = await import(${JSON.stringify(path.resolve('engine/vault.ts'))});
    const lock = ${JSON.stringify(path.join(dir, 'LOCKED'))};
    C.saveGlobalConfig(C.normalizeConfig({ profiles: { m: { type: 'openai', url: 'http://127.0.0.1:1/v1', apiKey: 'k-secret' } }, activeProfile: 'm', github: { token: 'gh-secret' } }));
    console.log(V.vaultKind(), fs.readFileSync(process.env.CRUZ_HOME + '/config.json', 'utf8').includes('secret'));
    V.vaultClearCache(); fs.writeFileSync(lock, '');
    const c = C.loadGlobalConfig(); fs.rmSync(lock);
    c.tourNews = 'x'; C.saveGlobalConfig(c);
    V.vaultClearCache();
    const back = C.loadGlobalConfig();
    console.log(c.profiles.m.apiKey === '', back.profiles.m.apiKey, back.github.token);
    // locked again: renaming is refused, and an old copy of the settings saved later still knows the key is there
    fs.writeFileSync(lock, ''); V.vaultClearCache();
    const old = C.loadGlobalConfig(); const renamed = { ...old, profiles: { n: old.profiles.m } };
    try { C.saveGlobalConfig(renamed); console.log('saved'); } catch (e) { console.log(/key store is locked/.test(e.message)); }
    fs.rmSync(lock); V.vaultClearCache(); C.loadGlobalConfig(); C.saveGlobalConfig(old); V.vaultClearCache();
    console.log(C.loadGlobalConfig().profiles.m.apiKey, fs.readFileSync(process.env.CRUZ_HOME + '/config.json', 'utf8').includes('keyUnread'));
    delete back.profiles.m.apiKey; C.saveGlobalConfig(back); V.vaultClearCache();
    console.log(JSON.stringify(C.loadGlobalConfig().profiles.m.apiKey ?? ''));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '', CRUZ_VAULT: 'secret', PATH: `${dir}:${process.env.PATH}`, CRUZ_HOME: tmp('home2') } });
  assert.deepEqual(r.stdout.trim().split('\n'), ['secret false', 'true k-secret gh-secret', 'true', 'k-secret false', '""'], r.stderr);
});

test('settings that can’t be read are never saved over', { skip: process.platform === 'win32' }, async () => {
  const C = await import('../engine/config.ts');
  const f = path.join(process.env.CRUZ_HOME!, 'config.json');
  C.saveGlobalConfig(C.normalizeConfig({ profiles: { a: { type: 'openai', url: 'http://x/v1' } } }));
  fs.chmodSync(f, 0);
  assert.throws(() => C.saveGlobalConfig(C.normalizeConfig({})), /can’t be read right now/);
  fs.chmodSync(f, 0o600);
  assert.ok(C.loadGlobalConfig()!.profiles.a);
});

test('putting back the oldest safety copy really does', async () => {
  const B = await import('../engine/backup.ts');
  const f = path.join(process.env.CRUZ_DATA!, 'projects.json');
  const wait = () => new Promise((r) => setTimeout(r, 5));
  fs.writeFileSync(f, 'oldest');
  const first = B.makeBackup('update', '1', 6);
  for (let i = 0; i < 5; i++) (await wait(), fs.writeFileSync(f, `v${i}`), B.makeBackup('update', '1', 6));
  await wait();
  B.restoreBackup(first.id, '1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'oldest');
});

test('a folder that can’t be moved whole is still all in Recently Deleted', async () => {
  const T = await import('../engine/trash.ts');
  const dir = path.join(tmp('proj'), 'work');
  fs.mkdirSync(dir);
  for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(dir, n), n);
  const { renameSync, rmSync } = fs;
  fs.renameSync = ((a: string, b: string) => { if (a === dir) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); renameSync(a, b); }) as any;
  fs.rmSync = ((p: string, o: any) => { if (p !== dir) return rmSync(p, o); rmSync(path.join(p, 'a')); throw Object.assign(new Error('c is open'), { code: 'EBUSY' }); }) as any;
  syncBuiltinESMExports();
  let item;
  try {
    item = T.putInTrash('files', 'work', { move: [dir] });
  } finally {
    Object.assign(fs, { renameSync, rmSync });
    syncBuiltinESMExports();
  }
  const { placed } = await T.restoreFromTrash(item.id);
  assert.deepEqual(fs.readdirSync(placed[dir]).sort(), ['a', 'b', 'c']);
});

test('an hourly schedule waits its hour when the clocks go back', () => {
  const code = `const { nextRun } = await import(${JSON.stringify(pathToFileURL('engine/bots.ts').href)}); let t = Date.parse('2026-11-01T04:30:00Z'); const out = []; for (let i = 0; i < 4; i++) out.push(new Date((t = nextRun({ every: 'hour', time: '00:00' }, t))).toISOString().slice(11, 16)); console.log(out.join(' '))`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, TZ: 'America/New_York' } });
  assert.equal(r.stdout.trim(), '05:00 06:00 07:00 08:00', r.stderr);
});

test('a missing import is never added for a name the file has', async () => {
  const { undeclared } = await import('../engine/autoimport.ts');
  assert.deepEqual(undeclared('const a = 1, money = (n) => n; money(2)', ['money']), []);
  assert.deepEqual(undeclared('<input accept="image/*" />;\nfunction money(n) { return n } /* x */ money(1)', ['money']), []);
  assert.deepEqual(undeclared('<p>Save money. Spend less<b>money</b></p>', ['money']), []);
  assert.deepEqual(undeclared('<a href="http://x.y">{money(2)}</a>', ['money']), ['money']);
});

test('one keep-awake helper’s end doesn’t lose track of the next', { skip: process.platform !== 'darwin' }, async () => {
  const { keepAwake } = await import('../engine/awake.ts');
  const mine = () => spawnSync('pgrep', ['-P', String(process.pid), 'caffeinate'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).length;
  const one = keepAwake();
  one();
  const two = keepAwake();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(mine(), 1);
  two();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(mine(), 0);
});
