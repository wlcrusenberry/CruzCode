// Building phone apps and sending them to the stores (engine/stores.ts), against stand-ins for Expo, Apple and Google
// on this computer and a stand-in for eas-cli. Nothing here reaches the real services: any other address is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { appleApp, buildStatus, checkAppleKey, checkExpoToken, checkGoogleKey, promoteOnGoogle, startStoreBuild, submitToAppleReview, uploadToApple, uploadToGoogle } from '../engine/stores.ts';

process.env.CRUZ_TEST_WAIT_MS = '5';
const realFetch = globalThis.fetch;
globalThis.fetch = ((url: any, init: any) => (String(url).startsWith('http://127.0.0.1:') ? realFetch(url, init) : Promise.reject(new Error(`blocked ${url}`)))) as typeof fetch;

const EXPO = 'expoSECRET_0123456789';
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const P8 = String(ec.privateKey.export({ type: 'pkcs8', format: 'pem' }));
const APPLE = { keyId: 'ABC1234567', issuerId: '12345678-1234-1234-1234-123456789abc', p8: P8 };
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const RSA = String(rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }));
const GOOGLE = JSON.stringify({ type: 'service_account', client_email: 'bot@x.iam.gserviceaccount.com', private_key: RSA, private_key_id: 'kid1234567', token_uri: 'https://evil.example/token' });
const PKG = 'com.me.app';
const secretsIn = (x: unknown) => {
  const s = JSON.stringify(x);
  return [EXPO, 'ACCESS-token-1', 'upload_id=hidden', ...P8.split('\n').slice(1, -2), ...RSA.split('\n').slice(1, -2)].filter((k) => k.length > 7 && s.includes(k)).concat(s.match(/eyJ[\w-]{10,}/g) ?? []);
};
const noKeys = (...x: unknown[]) => assert.deepEqual(secretsIn(x), [], 'a key leaked');
const fails = async (p: Promise<unknown>, re: RegExp) => {
  const e: any = await p.then(() => assert.fail('should have failed'), (x) => x);
  assert.match(e.message, re);
  noKeys(e.message, e.stack, String(e.cause ?? ''));
};

type Req = { method: string; url: string; path: string; headers: http.IncomingHttpHeaders; body: Buffer; json: any };
type Answer = [number, unknown, Record<string, string>?] | undefined;
async function mock(t: any, answer: (r: Req, base: string) => Answer) {
  const seen: Req[] = [];
  let base = '';
  const server = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const c of req) parts.push(c as Buffer);
    const body = Buffer.concat(parts);
    let json: any = null;
    try {
      json = JSON.parse(body.toString());
    } catch {}
    const r = { method: req.method!, url: req.url!, path: req.url!.split('?')[0], headers: req.headers, body, json };
    seen.push(r);
    const [status, out, headers] = answer(r, base) ?? [404, { errors: [{ detail: `no answer for ${r.method} ${r.url}` }] }];
    res.writeHead(status, headers);
    res.end(Buffer.isBuffer(out) ? out : JSON.stringify(out));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const envs = ['CRUZ_TEST_EXPO_API', 'CRUZ_TEST_APPLE_API', 'CRUZ_TEST_GOOGLE_API'];
  for (const e of envs) process.env[e] = base;
  process.env.CRUZ_TEST_GOOGLE_TOKEN = `${base}/token`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
    for (const e of [...envs, 'CRUZ_TEST_GOOGLE_TOKEN']) delete process.env[e];
  });
  return { seen, base };
}
function folder(t: any) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-stores-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
const temps = () => fs.readdirSync(os.tmpdir()).filter((f) => /^cruz-(key|app)-/.test(f));
const logger = () => {
  const lines: string[] = [];
  return { lines, log: (s: string) => void lines.push(s) };
};

// ---------- Expo ----------

const me = (accounts: string[]): Answer => [200, { data: { meActor: { username: 'sam', accounts: accounts.map((name) => ({ id: name, name })) } } }];

test('Expo key: works, wrong, empty', async (t) => {
  let reply = me(['sam']);
  const { seen } = await mock(t, () => reply);
  assert.deepEqual(await checkExpoToken(` ${EXPO} `), { ok: true, detail: 'Signed in to Expo as sam.', accounts: ['sam'] });
  assert.equal(seen[0].headers.authorization, `Bearer ${EXPO}`);
  for (reply of [[401, { errors: [{ message: `invalid ${EXPO}` }] }], [200, { data: { meActor: null } }]] as Answer[]) {
    const r = await checkExpoToken(EXPO);
    assert.match(r.error!, /didn't accept the key/);
    noKeys(r);
  }
  assert.match((await checkExpoToken('')).error!, /Add your Expo key/);
});

/** A project and a stand-in Node folder whose npx plays eas-cli and writes down how it was called. */
function project(t: any, eas: string, app: any = {}) {
  const d = folder(t);
  const root = path.join(d, "app's folder");
  const win = process.platform === 'win32';
  const node = path.join(d, 'node', ...(win ? ['node.exe'] : ['bin', 'node']));
  const npx = path.join(d, 'node', ...(win ? [] : ['lib']), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  for (const f of [root, path.dirname(node), path.dirname(npx)]) fs.mkdirSync(f, { recursive: true });
  if (win) fs.copyFileSync(process.execPath, node);
  else fs.symlinkSync(process.execPath, node);
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.env\n.env.*\n');
  fs.writeFileSync(path.join(root, 'app.json'), JSON.stringify({ expo: { slug: 'app', ios: { bundleIdentifier: PKG }, android: { package: PKG }, ...app } }));
  const calls = path.join(d, 'calls.jsonl');
  fs.writeFileSync(npx, `const fs=require('fs');const a=process.argv.slice(2);const e=process.env;const k=e.EXPO_ASC_API_KEY_PATH;
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({args:a,token:e.EXPO_TOKEN,novcs:e.EAS_NO_VCS,gui:e.CRUZ_GUI_TOKEN,keyFile:k,keyMode:k&&(fs.statSync(k).mode&0o777),keyText:k&&fs.readFileSync(k,'utf8'),keyId:e.EXPO_ASC_KEY_ID,issuer:e.EXPO_ASC_ISSUER_ID,team:e.EXPO_APPLE_TEAM_ID})+'\\n');
const cmd=a[2];console.error('hello '+e.EXPO_TOKEN+(k?' '+fs.readFileSync(k,'utf8'):''));
if(cmd==='init'){const j=JSON.parse(fs.readFileSync('app.json','utf8'));j.expo.extra={eas:{projectId:'p1'}};fs.writeFileSync('app.json',JSON.stringify(j));console.log('{}');process.exit(0)}
${eas}`);
  return { root, node, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}
const BUILD = { id: 'b-1', status: 'NEW', platform: 'IOS', app: { slug: 'app', ownerAccount: { name: 'sam' } } };
const linked = { extra: { eas: { projectId: 'p1' } } };

test('Android build: links the app to the only account, then starts the build', async (t) => {
  const p = project(t, `console.log(${JSON.stringify(JSON.stringify([BUILD]))})`);
  await mock(t, () => me(['sam']));
  process.env.CRUZ_GUI_TOKEN = 'internal';
  t.after(() => delete process.env.CRUZ_GUI_TOKEN);
  const l = logger();
  assert.deepEqual(await startStoreBuild({ platform: 'android', root: p.root, nodeBin: p.node, expoToken: EXPO, log: l.log }), { buildId: 'b-1', status: 'queued', url: 'https://expo.dev/accounts/sam/projects/app/builds/b-1' });
  const [init, build] = p.calls();
  assert.deepEqual(init.args, ['--yes', 'eas-cli@28.5.0', 'init', '--account', 'sam', '--non-interactive', '--json']);
  assert.deepEqual(build.args.slice(2), ['build', '--platform', 'android', '--profile', 'production', '--non-interactive', '--json', '--no-wait']);
  assert.ok(build.token === EXPO && build.novcs === '1' && !build.gui && !build.keyFile);
  noKeys(l.lines, init.args, build.args);
  assert.ok(l.lines.some((x) => x.startsWith('hello ••••')));
});

test('several Expo accounts: asks which one, and takes the answer', async (t) => {
  const p = project(t, `console.log(${JSON.stringify(JSON.stringify([BUILD]))})`);
  await mock(t, () => me(['sam', 'club']));
  const job = { platform: 'android' as const, root: p.root, nodeBin: path.dirname(p.node), expoToken: EXPO };
  await fails(startStoreBuild(job), /more than one account \(sam, club\)/);
  await startStoreBuild({ ...job, account: 'club' });
  assert.ok(p.calls()[0].args.includes('club'));
});

test('iPhone build: the Apple key is a private file only while eas runs', async (t) => {
  const p = project(t, `console.log(${JSON.stringify(JSON.stringify([BUILD]))})`, linked);
  const { seen } = await mock(t, (r) => (r.path === '/v1/bundleIds' ? [200, { data: [{ attributes: { seedId: 'TEAM123456' } }] }] : undefined));
  const l = logger();
  const before = temps();
  const r = await startStoreBuild({ platform: 'ios', root: p.root, nodeBin: p.node, expoToken: EXPO, appleKey: APPLE, log: l.log });
  assert.ok(!r.needsTerminal && r.buildId === 'b-1');
  const [c] = p.calls();
  assert.equal(c.keyText, P8);
  if (process.platform !== 'win32') assert.equal(c.keyMode, 0o600);
  assert.deepEqual([c.keyId, c.issuer, c.team], [APPLE.keyId, APPLE.issuerId, 'TEAM123456']);
  assert.ok(!fs.existsSync(c.keyFile));
  assert.deepEqual(temps(), before);
  noKeys(l.lines, c.args, seen.map((x) => x.url));
});

test('first iPhone build: says that a terminal is needed, with a command that holds no key', async (t) => {
  const p = project(t, `console.error('Credentials are not set up. Run this command again in interactive mode.');process.exit(1)`, linked);
  await mock(t, () => undefined);
  const before = temps();
  const r = await startStoreBuild({ platform: 'ios', root: p.root, nodeBin: p.node, expoToken: EXPO, appleKey: APPLE, teamId: 'TEAM123456' });
  assert.ok(r.needsTerminal);
  assert.match(r.command, /eas-cli@28\.5\.0 credentials:configure-build --platform ios --profile production/);
  if (process.platform !== 'win32') assert.ok(r.command.includes(`app'\\''s folder`));
  assert.match(r.reason, /once for each app/);
  noKeys(r);
  assert.deepEqual(temps(), before);
});

test('a build that cannot start: private files, no app ID, used-up plan, other errors', async (t) => {
  const p = project(t, `console.error('EAS_BUILD_FREE_TIER_LIMIT_EXCEEDED '+e.EXPO_TOKEN);process.exit(1)`, linked);
  const job = { platform: 'android' as const, root: p.root, nodeBin: p.node, expoToken: EXPO };
  await fails(startStoreBuild(job), /used all its free builds/);
  fs.writeFileSync(path.join(p.root, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(p.root, '.env'), 'X=1');
  await fails(startStoreBuild(job), /private files that would be sent to Expo: \.env/);
  fs.writeFileSync(path.join(p.root, 'app.json'), '{"expo":{}}');
  await fails(startStoreBuild(job), /no Android app ID/);
  await fails(startStoreBuild({ ...job, nodeBin: path.join(p.root, 'nothing') }), /tools for building phone apps are missing/);
  const other = project(t, `console.error('boom '+e.EXPO_TOKEN);process.exit(1)`, linked);
  await fails(startStoreBuild({ ...job, root: other.root, nodeBin: other.node }), /last words were:[\s\S]*boom ••••/);
});

test('build status: done, failed, and Expo not answering', async (t) => {
  const show = (b: any) => project(t, `console.log(${JSON.stringify(JSON.stringify({ ...BUILD, ...b }))})`);
  const ask = (p: any) => buildStatus({ buildId: 'b-1', expoToken: EXPO, root: p.root, nodeBin: p.node });
  const logsUrl = 'https://expo.dev/accounts/sam/projects/app/builds/b-1';
  const done = show({ status: 'FINISHED', appVersion: '1.0.0', appBuildVersion: '3', artifacts: { applicationArchiveUrl: 'https://expo.dev/a.ipa' } });
  assert.deepEqual(await ask(done), { status: 'done', logsUrl, artifactUrl: 'https://expo.dev/a.ipa', version: '1.0.0', buildNumber: '3' });
  assert.deepEqual(done.calls()[0].args.slice(2), ['build:view', 'b-1', '--json']);
  assert.equal((await ask(show({ status: 'IN_PROGRESS' }))).status, 'building');
  const bad = await ask(show({ status: 'ERRORED', error: { message: 'pod install failed' } }));
  assert.equal(bad.status, 'failed');
  assert.match(bad.error!, /pod install failed/);
  await fails(ask(project(t, `console.error('request failed '+e.EXPO_TOKEN);process.exit(1)`)), /Asking Expo about the build didn't work/);
});

// ---------- Apple ----------

const appList = (...ids: string[]): Answer => [200, { data: ids.map((bundleId, i) => ({ id: `app${i}`, attributes: { bundleId, name: 'App', primaryLocale: 'en-GB' } })), meta: { paging: { total: ids.length } } }];

test('Apple key: a correctly signed pass, wrong keys, damaged files', async (t) => {
  let reply = appList('a.b');
  const { seen } = await mock(t, () => reply);
  // pasted without line breaks, as some password managers store it
  const r = await checkAppleKey({ ...APPLE, p8: P8.replace(/\n/g, ' ') });
  assert.deepEqual(r, { ok: true, detail: 'The key works. It can see 1 app in App Store Connect.' });
  const [h, c, s] = seen[0].headers.authorization!.slice(7).split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url').toString()), { alg: 'ES256', kid: APPLE.keyId, typ: 'JWT' });
  assert.ok(claims.iss === APPLE.issuerId && claims.aud === 'appstoreconnect-v1' && claims.exp - claims.iat <= 1200);
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  reply = [401, { errors: [{ detail: 'Provide a properly configured and signed bearer token' }] }];
  const bad = await checkAppleKey(APPLE);
  assert.match(bad.error!, /didn't accept the key/);
  reply = [403, { errors: [{ detail: 'A required agreement is missing or has expired.' }] }];
  assert.match((await checkAppleKey(APPLE)).error!, /agreement waiting for you/);
  assert.match((await checkAppleKey({ ...APPLE, p8: P8.slice(0, 80) })).error!, /isn't a complete Apple key file/);
  assert.match((await checkAppleKey({ ...APPLE, issuerId: '' })).error!, /Issuer ID/);
  noKeys(bad);
});

test('Apple app record: found exactly, or not made yet', async (t) => {
  await mock(t, () => appList(`${PKG}.extra`, PKG));
  assert.deepEqual(await appleApp({ key: APPLE, bundleId: PKG }), { found: true, appId: 'app1', name: 'App', locale: 'en-GB' });
  const none = await appleApp({ key: APPLE, bundleId: 'com.me' });
  assert.ok(!none.found && /by hand/.test(none.reason));
});

test('TestFlight upload: sends the parts, without the pass, and waits for Apple', async (t) => {
  const file = path.join(folder(t), 'my.ipa');
  fs.writeFileSync(file, 'ABCDEFGHIJ');
  let polls = 0;
  let end: any = { state: 'COMPLETE' };
  const { seen, base } = await mock(t, (r, b) => {
    if (r.path === '/v1/apps') return appList(PKG);
    if (r.path === '/a.ipa') return [200, Buffer.from('ABCDEFGHIJ')];
    if (r.path === '/v1/buildUploads') return [201, { data: { id: 'u1' } }];
    if (r.path === '/v1/buildUploadFiles') return [201, { data: { id: 'f1', attributes: { uploadOperations: [{ method: 'PUT', url: `${b}/part1?sig=x`, offset: 0, length: 6, requestHeaders: [{ name: 'X-Part', value: '1' }] }, { method: 'PUT', url: `${b}/part2?sig=x`, offset: 6, length: 4, requestHeaders: [] }] } } }];
    if (r.path.startsWith('/part')) return [200, {}];
    if (r.path === '/v1/buildUploadFiles/f1') return [200, { data: {} }];
    if (r.path === '/v1/buildUploads/u1') return [200, { data: { attributes: { state: polls++ ? end : { state: 'PROCESSING' } } } }];
    return undefined;
  });
  const l = logger();
  const job = { key: APPLE, bundleId: PKG, version: '1.0.0', buildNumber: '3', log: l.log };
  assert.deepEqual(await uploadToApple({ ...job, ipaPath: file }), { appId: 'app0', uploadId: 'u1', status: 'ready', url: 'https://appstoreconnect.apple.com/apps/app0/testflight/ios' });
  const parts = seen.filter((r) => r.path.startsWith('/part'));
  assert.deepEqual(parts.map((r) => [r.body.toString(), r.headers.authorization]), [['ABCDEF', undefined], ['GHIJ', undefined]]);
  assert.equal(parts[0].headers['x-part'], '1');
  assert.deepEqual(seen.find((r) => r.path === '/v1/buildUploads')!.json.data.attributes, { cfBundleShortVersionString: '1.0.0', cfBundleVersion: '3', platform: 'IOS' });
  assert.deepEqual(seen.find((r) => r.method === 'PATCH')!.json.data.attributes, { uploaded: true });
  noKeys(l.lines, seen.map((r) => r.url));
  const before = temps();
  end = { state: 'FAILED', errors: [{ code: '90713', description: 'Missing icon.' }] };
  await fails(uploadToApple({ ...job, ipaUrl: `${base}/a.ipa` }), /Apple refused the app: Missing icon\./);
  assert.equal(seen.find((r) => r.path === '/a.ipa')!.headers.authorization, undefined);
  assert.deepEqual(temps(), before);
  await fails(uploadToApple({ ...job, ipaUrl: `${base}/gone.ipa` }), /no longer has this build/);
  await fails(uploadToApple({ ...job, bundleId: 'com.other', ipaPath: file }), /by hand/);
});

test('TestFlight upload: a build number that was used before', async (t) => {
  const file = path.join(folder(t), 'my.ipa');
  fs.writeFileSync(file, 'A');
  await mock(t, (r) => (r.path === '/v1/apps' ? appList(PKG) : [409, { errors: [{ detail: 'duplicate' }] }]));
  await fails(uploadToApple({ key: APPLE, bundleId: PKG, version: '1.0.0', buildNumber: '3', ipaPath: file }), /already has version 1\.0\.0 \(3\)/);
});

function review(o: { versions?: any[]; submissions?: any[]; items?: any[]; build?: any; item?: Answer }) {
  return (r: Req): Answer => {
    const k = `${r.method} ${r.path}`;
    if (k === 'GET /v1/reviewSubmissions') return [200, { data: o.submissions ?? [] }];
    if (k === 'GET /v1/builds') return [200, { data: [{ id: 'b1', attributes: { processingState: 'VALID', usesNonExemptEncryption: null, ...o.build } }] }];
    if (k === 'GET /v1/apps/app0') return [200, { data: { attributes: { primaryLocale: 'en-GB' } } }];
    if (k === 'GET /v1/apps/app0/appStoreVersions') return [200, { data: o.versions ?? [] }];
    if (k === 'POST /v1/appStoreVersions') return [201, { data: { id: 'v1' } }];
    if (k.endsWith('/appStoreVersionLocalizations') && r.method === 'GET') return [200, { data: o.versions?.length ? [{ id: 'l1', attributes: { locale: 'en-GB' } }] : [] }];
    if (k.endsWith('/appStoreReviewDetail')) return [404, { errors: [{ detail: 'none' }] }];
    if (k === 'POST /v1/reviewSubmissions') return [201, { data: { id: 's1' } }];
    if (k.endsWith('/items')) return [200, { data: o.items ?? [] }];
    if (k === 'POST /v1/reviewSubmissionItems') return o.item ?? [201, { data: { id: 'i1' } }];
    if (k.startsWith('PATCH /v1/reviewSubmissions/')) return [200, { data: { attributes: { state: 'WAITING_FOR_REVIEW' } } }];
    if (k.endsWith('/relationships/build')) return [204, Buffer.alloc(0)];
    if (r.method !== 'GET') return [200, { data: {} }];
    return undefined;
  };
}
const REVIEW = { key: APPLE, appId: 'app0', version: '1.0.0', description: 'An app.', keywords: 'a,b', supportUrl: 'https://x.test', whatsNew: 'Better.' };

test('Apple review: a first version is made, filled in and sent', async (t) => {
  const { seen } = await mock(t, review({}));
  const l = logger();
  const r = await submitToAppleReview({ ...REVIEW, usesEncryption: false, contact: { firstName: 'A', lastName: 'B', phone: '+1', email: 'a@x.test', demoUser: 'demo', demoPassword: 'pw-demo-123' }, log: l.log });
  assert.deepEqual([r.submissionId, r.versionId, r.status], ['s1', 'v1', 'WAITING_FOR_REVIEW']);
  const sent = (k: string) => seen.find((x) => `${x.method} ${x.path}` === k)!.json.data;
  assert.deepEqual(sent('PATCH /v1/builds/b1').attributes, { usesNonExemptEncryption: false });
  assert.deepEqual(sent('POST /v1/appStoreVersions').attributes, { platform: 'IOS', versionString: '1.0.0', releaseType: 'MANUAL' });
  assert.deepEqual(sent('PATCH /v1/appStoreVersions/v1/relationships/build'), { type: 'builds', id: 'b1' });
  assert.deepEqual(sent('POST /v1/appStoreVersionLocalizations').attributes, { locale: 'en-GB', description: 'An app.', keywords: 'a,b', supportUrl: 'https://x.test' });
  assert.equal(sent('POST /v1/appStoreReviewDetails').attributes.demoAccountRequired, true);
  assert.equal(sent('POST /v1/reviewSubmissionItems').relationships.appStoreVersion.data.id, 'v1');
  assert.deepEqual(seen.at(-1)!.json.data, { type: 'reviewSubmissions', id: 's1', attributes: { submitted: true } });
  assert.ok(!l.lines.join().includes('pw-demo-123'));
  noKeys(l.lines);
});

test('Apple review: an update reuses the open version and the submission Apple sent back', async (t) => {
  const versions = [{ id: 'v2', attributes: { versionString: '0.9.9', appVersionState: 'REJECTED' } }, { id: 'v0', attributes: { versionString: '0.9.0', appVersionState: 'READY_FOR_DISTRIBUTION' } }];
  const { seen } = await mock(t, review({ versions, build: { usesNonExemptEncryption: false }, submissions: [{ id: 's9', attributes: { state: 'UNRESOLVED_ISSUES' } }], items: [{ relationships: { appStoreVersion: { data: { id: 'v2' } } } }] }));
  assert.equal((await submitToAppleReview(REVIEW)).submissionId, 's9');
  assert.equal(seen.find((r) => r.path === '/v1/appStoreVersionLocalizations/l1')!.json.data.attributes.whatsNew, 'Better.');
  assert.ok(!seen.some((r) => r.method === 'POST'));
});

test('Apple review: everything that can be in the way is said before anything is sent', async (t) => {
  let o: Parameters<typeof review>[0] = {};
  const { seen } = await mock(t, (r) => review(o)(r));
  await fails(submitToAppleReview(REVIEW), /contains its own encryption/);
  o = { submissions: [{ id: 's', attributes: { state: 'IN_REVIEW' } }] };
  await fails(submitToAppleReview(REVIEW), /already working on a submission/);
  o = { build: { processingState: 'PROCESSING' } };
  await fails(submitToAppleReview(REVIEW), /still checking/);
  o = { build: { usesNonExemptEncryption: false }, versions: [{ id: 'v', attributes: { versionString: '1.0.0', appVersionState: 'READY_FOR_DISTRIBUTION' } }] };
  await fails(submitToAppleReview(REVIEW), /higher version number/);
  await fails(submitToAppleReview({ ...REVIEW, keywords: 'x'.repeat(101) }), /keywords are too long/);
  assert.ok(seen.every((r) => r.method === 'GET'));
  o = { build: { usesNonExemptEncryption: false }, item: [409, { errors: [{ detail: 'Not ready.', meta: { associatedErrors: { '/v1/x': [{ detail: 'Add a screenshot.' }] } } }] }] };
  await fails(submitToAppleReview(REVIEW), /screenshots.*Not ready\. Add a screenshot\./s);
  assert.ok(!seen.some((r) => r.json?.data?.attributes?.submitted));
});

// ---------- Google ----------

const EDITS = `/androidpublisher/v3/applications/${PKG}/edits`;
function google(over: (r: Req) => Answer = () => undefined) {
  return (r: Req, b: string): Answer => {
    const o = over(r);
    if (o) return o;
    const k = `${r.method} ${r.path.replace(EDITS, '')}`;
    if (k === 'POST /token') return [200, { access_token: 'ACCESS-token-1', expires_in: 3600 }];
    if (k === 'POST ') return [200, { id: 'e1' }];
    if (k === 'DELETE /e1') return [204, Buffer.alloc(0)];
    if (k === 'GET /e1/tracks') return [200, { tracks: [{ track: 'production' }, { track: 'qa' }] }];
    if (k === 'GET /e1/tracks/qa') return [200, { releases: [{ status: 'draft', versionCodes: ['9'] }, { status: 'completed', versionCodes: ['7'], releaseNotes: [{ language: 'en-US', text: 'Hi' }] }] }];
    if (r.path === `/upload${EDITS}/e1/bundles`) return [200, {}, { location: `${b}/session?upload_id=hidden` }];
    if (k === 'PUT /session') return [200, { versionCode: 7 }];
    if (r.method === 'PUT' || k === 'POST /e1:commit') return [200, {}];
    return undefined;
  };
}
const steps = (seen: Req[]) => seen.map((r) => `${r.method} ${r.path.replace(EDITS, '')}`);

test('Google key: a correctly signed request, an edit opened and thrown away', async (t) => {
  let over: Answer;
  const { seen } = await mock(t, google((r) => (r.path === '/token' ? undefined : over)));
  assert.deepEqual(await checkGoogleKey({ json: GOOGLE, packageName: PKG }), { ok: true, detail: `The key works for ${PKG}.` });
  assert.deepEqual(steps(seen), ['POST /token', 'POST ', 'DELETE /e1']);
  const form = new URLSearchParams(seen[0].body.toString());
  const [h, c, s] = form.get('assertion')!.split('.');
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), rsa.publicKey, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(c, 'base64url').toString()).aud, 'https://oauth2.googleapis.com/token');
  for (const [reply, re] of [[[404, { error: { message: 'Package not found' } }], /has no app with the ID/], [[403, { error: { message: 'The caller does not have permission' } }], /invite bot@x/]] as [Answer, RegExp][]) {
    over = reply;
    const r = await checkGoogleKey({ json: GOOGLE, packageName: PKG });
    assert.match(r.error!, re);
    noKeys(r);
  }
  assert.match((await checkGoogleKey({ json: '{}', packageName: PKG })).error!, /isn't a Google service account key/);
});

test('Google key: refused by Google', async (t) => {
  await mock(t, () => [400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }]);
  const r = await checkGoogleKey({ json: GOOGLE, packageName: PKG });
  assert.match(r.error!, /didn't accept the key.*Invalid JWT Signature/);
  noKeys(r);
});

test('Google upload: file, track, commit', async (t) => {
  const file = path.join(folder(t), 'a.aab');
  fs.writeFileSync(file, 'BUNDLE');
  const { seen } = await mock(t, google());
  const l = logger();
  assert.deepEqual(await uploadToGoogle({ json: GOOGLE, packageName: PKG, aabPath: file, track: 'internal', releaseNotes: 'First!', log: l.log }), { versionCode: 7, track: 'qa', status: 'completed' });
  assert.equal(seen.find((r) => r.path === '/session')!.body.toString(), 'BUNDLE');
  assert.equal(seen.find((r) => r.path.startsWith('/upload'))!.headers['x-upload-content-length'], '6');
  assert.deepEqual(seen.find((r) => r.path.endsWith('/tracks/qa'))!.json, { track: 'qa', releases: [{ versionCodes: ['7'], releaseNotes: [{ language: 'en-US', text: 'First!' }], status: 'completed' }] });
  assert.match(seen.at(-1)!.url, /e1:commit\?changesInReviewBehavior=ERROR_IF_IN_REVIEW$/);
  noKeys(l.lines, seen.filter((r) => r.path !== '/session').map((r) => r.url));
});

test('Google upload: a never-published app becomes a draft; a used number is explained and the edit removed', async (t) => {
  const file = path.join(folder(t), 'a.aab');
  fs.writeFileSync(file, 'BUNDLE');
  const job = { json: GOOGLE, packageName: PKG, aabPath: file, track: 'internal' };
  const draft = await mock(t, google((r) => (r.method === 'PUT' && r.json?.releases?.[0].status === 'completed' ? [400, { error: { message: 'Only releases with status draft may be created on draft app.' } }] : undefined)));
  const d = await uploadToGoogle(job);
  assert.equal(d.status, 'draft');
  assert.match(d.note!, /saved as a draft/);
  assert.ok(!steps(draft.seen).includes('DELETE /e1'));
  const manual = await mock(t, google((r) => (r.path.endsWith(':commit') && !r.url.includes('changesNotSentForReview=true') ? [400, { error: { message: 'Please set the query parameter changesNotSentForReview to true.' } }] : undefined)));
  assert.match((await uploadToGoogle(job)).note!, /Send for review/);
  assert.equal(steps(manual.seen).filter((x) => x === 'POST /e1:commit').length, 2);
  const used = await mock(t, google((r) => (r.path === '/session' ? [403, { error: { message: 'Version code 7 has already been used.' } }] : undefined)));
  await fails(uploadToGoogle(job), /already has a build with this number/);
  assert.equal(steps(used.seen).at(-1), 'DELETE /e1');
});

test('Google: a tested release moves to production, whole or for a share of users', async (t) => {
  const { seen } = await mock(t, google());
  const job = { json: GOOGLE, packageName: PKG, from: 'internal' };
  assert.deepEqual(await promoteOnGoogle(job), { versionCode: 7, track: 'production', status: 'completed' });
  assert.deepEqual(seen.find((r) => r.method === 'PUT')!.json.releases, [{ versionCodes: ['7'], releaseNotes: [{ language: 'en-US', text: 'Hi' }], status: 'completed' }]);
  seen.length = 0;
  assert.equal((await promoteOnGoogle({ ...job, userFraction: 0.1 })).status, 'inProgress');
  assert.equal(seen.find((r) => r.method === 'PUT')!.json.releases[0].userFraction, 0.1);
  await fails(promoteOnGoogle({ ...job, versionCode: 9 }), /Build 9 isn't a tested release/);
  await fails(promoteOnGoogle({ ...job, userFraction: 5 }), /between 0 and 1/);
  await mock(t, google((r) => (r.path.endsWith(':commit') ? [400, { error: { message: 'There are changes already in review.' } }] : undefined)));
  await fails(promoteOnGoogle(job), /still reviewing/);
});
