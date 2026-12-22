// Opening a phone app on a real phone: a second address on the Wi-Fi network, only while it's on, and the preview in
// the window keeps its own. Needs internet once (npm packages) and a network; skipped without them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-ph-'));
process.env.CRUZ_TOOLS ??= path.join(os.tmpdir(), 'cruz-test-tools');
const A = await import('../engine/appbuild.ts');
after(() => A.stopAllApps());

test('a phone gets the app over Wi-Fi while sharing is on, and nothing after', { timeout: process.platform === 'win32' ? 500_000 : 170_000 }, async (t) => {
  const t0 = Date.now();
  const step = (s: string) => t.diagnostic(`${Math.round((Date.now() - t0) / 1000)} s: ${s}`);
  const ip = await A.lanAddress();
  if (!ip) return t.skip('no network');
  if (!(await fetch('https://registry.npmjs.org/expo/latest').then((r) => r.ok, () => false))) return t.skip('no internet');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-ph-app-'));
  A.scaffoldApp(root, 'mobile', 'Tea');
  const watch = setInterval(() => step(`${A.appState(root).phase} ${A.appState(root).message ?? ''}`), 20_000);
  await A.openApp(root, 'mobile').finally(() => clearInterval(watch));
  step('open');
  const before = A.appState(root);
  assert.equal(before.phase, 'ready', before.message);
  // a live-update socket stays open, as with the preview on screen
  const ws = new WebSocket(`ws://127.0.0.1:${before.port}/message`);
  await new Promise((r) => ((ws.onopen = r), (ws.onerror = r)));
  const get = (h: string, headers = {}) => fetch(`http://${h}:${before.port}/`, { headers, signal: AbortSignal.timeout(60_000) });
  await assert.rejects(get(ip), 'closed before sharing');

  await A.phoneMode(root, true);
  step('sharing');
  const on = A.appState(root);
  assert.equal(on.phone?.url, `exp://${ip}:${before.port}`);
  assert.equal(on.port, before.port);
  const m: any = await (await get(ip, { 'expo-platform': 'ios', accept: 'application/expo+json,application/json' })).json();
  assert.ok(m.launchAsset.url.startsWith(`http://${ip}:${before.port}/`), m.launchAsset.url);
  const js = await (await fetch(m.launchAsset.url, { signal: AbortSignal.timeout(90_000) })).text();
  assert.ok(js.length > 100_000);
  step('the phone has the app');
  assert.equal((await get('127.0.0.1')).status, 200, 'the window still has its preview');
  for (const p of ['/.cruzapp/app.bundle?platform=web&dev=true', '/%2ecruzapp/app.bundle?platform=web', '/%252ecruzapp/app.bundle', '/assets/?unstable_path=./.cruzapp/app.json'])
    assert.equal((await fetch(`http://${ip}:${before.port}${p}`)).status, 403, p);
  assert.equal((await fetch(`http://${ip}:${before.port}/open-stack-frame`, { method: 'POST', body: '{}' })).status, 403);

  await A.phoneMode(root, false);
  step('sharing off');
  assert.equal(A.appState(root).phone, null);
  await assert.rejects(get(ip), 'closed again');
  assert.equal((await get('127.0.0.1')).status, 200);
});

test('what another device may ask for', () => {
  const yes = (m: string, u: string, ws = false) => assert.equal(A.phoneMayAsk(m, u, ws), true, u);
  const no = (m: string, u: string, ws = false) => assert.equal(A.phoneMayAsk(m, u, ws), false, u);
  yes('GET', '/');
  yes('GET', '/.expo/.virtual-metro-entry.bundle?platform=ios&dev=true');
  yes('GET', '/assets/?unstable_path=.%2Fnode_modules%2Fx%2Fa.png');
  yes('POST', '/logs');
  yes('GET', '/hot', true);
  yes('POST', '/api/collections/users/auth-with-password');
  yes('PATCH', '/api/collections/lists/records/abc');
  yes('GET', '/api/collections/lists/records?filter=title%3D%22100%25%22');
  no('GET', '/.env');
  no('GET', '/%2Eenv.local');
  no('POST', '/symbolicate');
  no('GET', '/inspector/debug', true);
  no('POST', '/api/collections/_superusers/auth-with-password');
  no('POST', '/api/collections/%5fsuperusers/auth-with-password');
  no('POST', '/api/collections/pbc_3142635823/auth-with-password');
  no('GET', '/api/settings');
});
