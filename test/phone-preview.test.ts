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

test('a phone gets the app over Wi-Fi while sharing is on, and nothing after', { timeout: 170_000 }, async (t) => {
  const ip = A.lanAddress();
  if (!ip) return t.skip('no network');
  if (!(await fetch('https://registry.npmjs.org/expo/latest').then((r) => r.ok, () => false))) return t.skip('no internet');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-ph-app-'));
  A.scaffoldApp(root, 'mobile', 'Tea');
  await A.openApp(root, 'mobile');
  const before = A.appState(root);
  assert.equal(before.phase, 'ready', before.message);
  // a live-update socket stays open, as with the preview on screen
  const ws = new WebSocket(`ws://127.0.0.1:${before.port}/message`);
  await new Promise((r) => ((ws.onopen = r), (ws.onerror = r)));
  const get = (h: string, headers = {}) => fetch(`http://${h}:${before.port}/`, { headers, signal: AbortSignal.timeout(60_000) });
  await assert.rejects(get(ip), 'closed before sharing');

  await A.phoneMode(root, true);
  const on = A.appState(root);
  assert.equal(on.phone?.url, `exp://${ip}:${before.port}`);
  assert.equal(on.port, before.port);
  const m: any = await (await get(ip, { 'expo-platform': 'ios', accept: 'application/expo+json,application/json' })).json();
  assert.ok(m.launchAsset.url.startsWith(`http://${ip}:${before.port}/`), m.launchAsset.url);
  const js = await (await fetch(m.launchAsset.url, { signal: AbortSignal.timeout(90_000) })).text();
  assert.ok(js.length > 100_000);
  assert.equal((await get('127.0.0.1')).status, 200, 'the window still has its preview');

  await A.phoneMode(root, false);
  assert.equal(A.appState(root).phone, null);
  await assert.rejects(get(ip), 'closed again');
  assert.equal((await get('127.0.0.1')).status, 200);
});
