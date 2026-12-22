// Publishing web apps (engine/hosting.ts) against stand-ins for Cloudflare, Netlify and Fly.io on this computer.
// Nothing here reaches the real services: any other address is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkHostKey, publishCloudflare, publishFly, publishNetlify, redactKeys, runProgram } from '../engine/hosting.ts';

process.env.CRUZ_TEST_WAIT_MS = '5';
const KEY = 'SECRETkey_0123456789abcdef';
const realFetch = globalThis.fetch;
globalThis.fetch = ((url: any, init: any) => (String(url).startsWith('http://127.0.0.1:') ? realFetch(url, init) : Promise.reject(new Error(`blocked ${url}`)))) as typeof fetch;

type Req = { method: string; url: string; auth: string; type: string; body: Buffer; json: any };
type Answer = [number, unknown] | undefined;
async function mock(t: any, envs: string[], answer: (r: Req) => Answer) {
  const seen: Req[] = [];
  const server = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const c of req) parts.push(c as Buffer);
    const body = Buffer.concat(parts);
    let json: any = null;
    try {
      json = JSON.parse(body.toString());
    } catch {}
    const r = { method: req.method!, url: req.url!, auth: String(req.headers.authorization ?? ''), type: String(req.headers['content-type'] ?? ''), body, json };
    seen.push(r);
    const [status, out] = answer(r) ?? [404, { message: `no answer for ${r.method} ${r.url}` }];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  for (const e of envs) process.env[e] = `http://127.0.0.1:${(server.address() as any).port}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
    for (const e of envs) delete process.env[e];
  });
  return seen;
}

function site(t: any) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-host-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (f: string, s: string) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), s);
  };
  put('dist/index.html', '<h1>hi</h1>');
  put('dist/assets/app one.js', 'console.log(1)');
  put('dist/.env', 'PRIVATE=1');
  put('dist/production.env', 'PRIVATE=1');
  put('dist/.git/config', 'PRIVATE');
  put('dist/node_modules/x/index.js', 'PRIVATE');
  put('data/pb_migrations/1_a.js', 'PRIVATE: never written by CruzCode, never published');
  put('data/pb_data/data.db', 'PRIVATE');
  return { root, dir: path.join(root, 'dist'), put };
}
const logger = () => {
  const lines: string[] = [];
  return { lines, log: (s: string) => void lines.push(s) };
};
const noKey = (...texts: unknown[]) => assert.ok(!JSON.stringify(texts).includes(KEY), 'the key leaked');
const fails = async (p: Promise<unknown>, re: RegExp) => {
  const e: any = await p.then(() => assert.fail('should have failed'), (x) => x);
  assert.match(e.message, re);
  noKey(e.message, e.stack, String(e.cause ?? ''));
};

// ---------- Cloudflare ----------

function cloudflare(over: (r: Req) => Answer = () => undefined, scripts: any[] = []) {
  let wanted: string[] = [];
  return (r: Req): Answer => {
    const o = over(r);
    if (o) return o;
    const ok = (result: unknown, status = 200): Answer => [status, { success: true, errors: [], result }];
    const p = r.url.replace('/accounts/acc1/workers', '');
    if (r.url.startsWith('/accounts?')) return ok([{ id: 'acc1', name: 'Mine' }]);
    if (p === '/scripts') return ok(scripts);
    if (p.endsWith('/assets-upload-session')) {
      wanted = Object.values(r.json.manifest).map((x: any) => x.hash);
      return ok({ jwt: 'session-jwt-000', buckets: wanted.map((h) => [h]) });
    }
    if (p.startsWith('/assets/upload')) return (wanted.pop(), wanted.length) ? ok({}, 202) : ok({ jwt: 'done-jwt-11111' }, 201);
    if (p === '/subdomain') return ok({ subdomain: 'me' });
    if (r.method === 'PUT' || p.endsWith('/subdomain')) return ok({});
    return undefined;
  };
}
const cfJob = (s: { dir: string }, more = {}) => ({ token: KEY, accountId: 'acc1', name: 'My Shop!', dir: s.dir, ...more });

test('Cloudflare: publishes the files, as a single-page app, on workers.dev', async (t) => {
  const s = site(t);
  s.put('dist/_redirects', '/* /index.html 200\n/old /new 301\n');
  const l = logger();
  const seen = await mock(t, ['CRUZ_TEST_CF_API'], cloudflare());
  assert.deepEqual(await publishCloudflare(cfJob(s, { log: l.log })), { url: 'https://my-shop.me.workers.dev' });
  const session = seen.find((r) => r.url.endsWith('/assets-upload-session'))!;
  assert.deepEqual(Object.keys(session.json.manifest).sort(), ['/assets/app one.js', '/index.html']);
  assert.match(session.json.manifest['/index.html'].hash, /^[0-9a-f]{32}$/);
  assert.equal(session.json.manifest['/index.html'].size, 11);
  const uploads = seen.filter((r) => r.url.includes('/assets/upload?base64=true'));
  assert.equal(uploads.length, 2);
  for (const u of uploads) assert.equal(u.auth, 'Bearer session-jwt-000');
  const sent = uploads.map((u) => u.body.toString()).join('');
  assert.ok(sent.includes(Buffer.from('<h1>hi</h1>').toString('base64')) && /content-type: text\/html/i.test(sent) && !sent.includes('PRIVATE'));
  const script = seen.find((r) => r.method === 'PUT' && r.url.endsWith('/scripts/my-shop'))!.body.toString();
  const meta = JSON.parse(script.slice(script.indexOf('{'), script.lastIndexOf('}') + 1));
  assert.equal(meta.assets.jwt, 'done-jwt-11111');
  assert.equal(meta.assets.config.not_found_handling, 'single-page-application');
  assert.equal(meta.assets.config._redirects, '/old /new 301');
  assert.deepEqual(seen.at(-1)!.json, { enabled: true, previews_enabled: false });
  noKey(l.lines, seen.map((r) => r.url));
  assert.ok(!l.lines.join().includes('jwt'));
});

test('Cloudflare: nothing new to upload, and an account without a web address yet', async (t) => {
  const s = site(t);
  const seen = await mock(t, ['CRUZ_TEST_CF_API'], cloudflare((r) => {
    if (r.url.endsWith('/assets-upload-session')) return [200, { result: { jwt: 'done-already', buckets: [] } }];
    if (r.url.endsWith('/workers/subdomain')) return r.method === 'GET' ? [404, { errors: [{ message: 'none' }] }] : [200, { result: r.json }];
    return undefined;
  }));
  assert.match((await publishCloudflare(cfJob(s))).url, /^https:\/\/my-shop\.my-shop-[0-9a-f]{6}\.workers\.dev$/);
  assert.ok(!seen.some((r) => r.url.includes('/assets/upload?')));
});

test('Cloudflare: never replaces what this app did not publish, but updates its own', async (t) => {
  const s = site(t);
  const scripts: any[] = [{ id: 'my-shop', tags: ['work'] }];
  const seen = await mock(t, ['CRUZ_TEST_CF_API'], cloudflare(undefined, scripts));
  await fails(publishCloudflare(cfJob(s)), /already has something called "my-shop"/);
  assert.equal(seen.length, 1);
  scripts[0].tags = ['cruzcode'];
  await fails(publishCloudflare(cfJob(s)), /this app didn't put it there/); // another app made with CruzCode
  let claimed = 0;
  await publishCloudflare(cfJob(s, { overwrite: true, onClaim: () => claimed++ }));
  assert.equal(claimed, 1);
});

test('Cloudflare: refusals are plain and hold no key', async (t) => {
  const s = site(t);
  let reply: Answer = [401, { errors: [{ message: `Invalid token ${KEY}` }] }];
  await mock(t, ['CRUZ_TEST_CF_API'], () => reply);
  await fails(publishCloudflare(cfJob(s)), /didn't accept the key.*Invalid token ••••/s);
  reply = [403, { errors: [{ message: 'nope' }] }];
  await fails(publishCloudflare(cfJob(s)), /isn't allowed to/);
  fs.rmSync(path.join(s.dir, 'index.html'));
  await fails(publishCloudflare(cfJob(s)), /Build the app first/);
});

test('checking a key: works, wrong, badly pasted, no connection', async (t) => {
  let bad = false;
  const seen = await mock(t, ['CRUZ_TEST_CF_API', 'CRUZ_TEST_NETLIFY_API', 'CRUZ_TEST_FLY_GRAPHQL'], (r) => {
    if (bad) return r.method === 'POST' ? [200, { errors: [{ message: 'You must be authenticated', extensions: { code: 'UNAUTHORIZED' } }] }] : [401, { message: `bad ${KEY}` }];
    if (r.method === 'POST') return [200, { data: { organizations: { nodes: [{ slug: 'personal', name: 'Me' }] } } }];
    if (r.url === '/accounts') return [200, [{ id: 'n1', slug: 'team-n', name: 'Team' }]];
    return cloudflare()(r);
  });
  assert.deepEqual(await checkHostKey('cloudflare', ` ${KEY}\n`), { ok: true, accounts: [{ id: 'acc1', name: 'Mine' }] });
  assert.deepEqual(await checkHostKey('netlify', KEY), { ok: true, accounts: [{ id: 'team-n', name: 'Team' }] });
  assert.deepEqual(await checkHostKey('fly', KEY), { ok: true, accounts: [{ id: 'personal', name: 'Me' }] });
  assert.ok(seen.every((r) => r.auth === `Bearer ${KEY}` && !r.url.includes(KEY)));
  bad = true;
  for (const kind of ['cloudflare', 'netlify', 'fly'] as const) {
    const r = await checkHostKey(kind, KEY);
    assert.equal(r.ok, false);
    assert.match(r.error!, /didn't accept the key/);
    noKey(r);
  }
  assert.match((await checkHostKey('netlify', '')).error!, /doesn't look like a Netlify key/);
  process.env.CRUZ_TEST_NETLIFY_API = 'http://127.0.0.1:1';
  assert.match((await checkHostKey('netlify', KEY)).error!, /internet connection/);
});

// ---------- Netlify ----------

function netlify(o: { taken?: boolean; end?: any } = {}) {
  let polls = 0;
  let files: Record<string, string> = {};
  const put = new Set<string>();
  return (r: Req): Answer => {
    if (r.method === 'POST' && (r.url === '/sites' || r.url === '/work/sites')) return o.taken && r.json.name === 'my-shop' ? [422, { errors: { subdomain: ['must be unique'] } }] : [201, { id: 's1', name: r.json.name, ssl_url: `https://${r.json.name}.netlify.app` }];
    if (r.url === '/sites/s1') return [200, { id: 's1', ssl_url: 'https://my-shop.netlify.app' }];
    if (r.url === '/sites/s1/deploys') return (files = r.json.files), [200, { id: 'd1', state: 'preparing' }];
    if (r.url.startsWith('/deploys/d1/files/')) return put.add(r.url), [200, {}];
    if (r.url === '/sites/s1/deploys/d1') {
      if (++polls === 1) return [200, { id: 'd1', state: 'preparing' }];
      if (!put.size) return [200, { id: 'd1', state: 'prepared', required: [files['/assets/app one.js'], files['/_redirects']] }];
      return [200, o.end ?? { id: 'd1', state: 'ready', ssl_url: 'https://my-shop.netlify.app' }];
    }
    return undefined;
  };
}

test('Netlify: a new site gets only the files it lacks, plus the single-page rule', async (t) => {
  const s = site(t);
  const l = logger();
  const seen = await mock(t, ['CRUZ_TEST_NETLIFY_API'], netlify());
  let heard = '';
  assert.deepEqual(await publishNetlify({ token: KEY, name: 'My Shop', dir: s.dir, log: l.log, onSite: (id) => void (heard = id) }), { url: 'https://my-shop.netlify.app', siteId: 's1' });
  assert.equal(heard, 's1');
  const files = seen.find((r) => r.url === '/sites/s1/deploys')!.json.files;
  assert.deepEqual(Object.keys(files).sort(), ['/_redirects', '/assets/app one.js', '/index.html']);
  assert.equal(files['/index.html'], crypto.createHash('sha1').update('<h1>hi</h1>').digest('hex'));
  const puts = seen.filter((r) => r.method === 'PUT');
  assert.deepEqual(puts.map((r) => [r.url, r.body.toString(), r.type]), [
    ['/deploys/d1/files/assets/app%20one.js', 'console.log(1)', 'application/octet-stream'],
    ['/deploys/d1/files/_redirects', '/*  /index.html  200\n', 'application/octet-stream'],
  ]);
  noKey(l.lines, seen.map((r) => r.url));
});

test('Netlify: a taken name gets a few letters; an existing site is reused', async (t) => {
  const s = site(t);
  const seen = await mock(t, ['CRUZ_TEST_NETLIFY_API'], netlify({ taken: true }));
  await publishNetlify({ token: KEY, name: 'My Shop', dir: s.dir });
  assert.match(seen[1].json.name, /^my-shop-[0-9a-f]{6}$/);
  seen.length = 0;
  await publishNetlify({ token: KEY, account: 'work', name: 'Other', dir: s.dir });
  assert.equal(seen[0].url, '/work/sites', 'the chosen team gets the site');
  seen.length = 0;
  await publishNetlify({ token: KEY, siteId: 's1', name: 'My Shop', dir: s.dir });
  assert.ok(!seen.some((r) => r.url === '/sites'));
});

test('Netlify: a failed deploy, a wrong key and a missing site say what happened', async (t) => {
  const s = site(t);
  await mock(t, ['CRUZ_TEST_NETLIFY_API'], netlify({ end: { id: 'd1', state: 'error', error_message: `too big ${KEY}` } }));
  await fails(publishNetlify({ token: KEY, name: 'x', dir: s.dir }), /couldn't publish the app.*too big ••••/);
  await fails(publishNetlify({ token: KEY, siteId: 'gone', name: 'x', dir: s.dir }), /no longer exists/);
  await mock(t, ['CRUZ_TEST_NETLIFY_API'], () => [401, { message: 'Access Denied' }]);
  await fails(publishNetlify({ token: KEY, name: 'x', dir: s.dir }), /didn't accept the key/);
});

test('stopping ends a publish at once', async (t) => {
  const s = site(t);
  const c = new AbortController();
  await mock(t, ['CRUZ_TEST_NETLIFY_API'], (r) => (r.url.endsWith('/d1') ? (setTimeout(() => c.abort(), 5), [200, { id: 'd1', state: 'preparing' }]) : netlify()(r)));
  await fails(publishNetlify({ token: KEY, name: 'x', dir: s.dir, signal: c.signal }), /Stopped/);
});

// ---------- Fly.io ----------

/** A stand-in flyctl that writes down how it was called and what was in the folder it was given. */
function flyctl(root: string, body = '') {
  const js = path.join(root, 'flyctl.cjs');
  const out = path.join(root, 'called.json');
  fs.writeFileSync(js, `const fs=require('fs'),path=require('path');const a=process.argv.slice(2);const w=a[1];
if(a[0]==='secrets'){fs.writeFileSync(${JSON.stringify(out + '.secret')},JSON.stringify({args:a,input:fs.readFileSync(0,'utf8')}));process.exit(0)}
const ls=(d,r='')=>fs.readdirSync(path.join(d,r),{withFileTypes:true}).flatMap(e=>e.isDirectory()?ls(d,r+e.name+'/'):[r+e.name]);
fs.writeFileSync(${JSON.stringify(out)},JSON.stringify({args:a,token:process.env.FLY_API_TOKEN,cruz:process.env.CRUZ_GUI_TOKEN,other:process.env.FLY_ACCESS_TOKEN,files:ls(w),toml:fs.readFileSync(path.join(w,'fly.toml'),'utf8'),docker:fs.readFileSync(path.join(w,'Dockerfile'),'utf8')}));
const k=process.env.FLY_API_TOKEN;process.stdout.write('using '+k.slice(0,9));setTimeout(()=>{process.stdout.write(k.slice(9)+' now\\n');${body}},30);`);
  const bin = path.join(root, process.platform === 'win32' ? 'flyctl.cmd' : 'flyctl');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return { bin, called: () => JSON.parse(fs.readFileSync(out, 'utf8')), secret: () => JSON.parse(fs.readFileSync(out + '.secret', 'utf8')) };
}
const onUnix = { skip: process.platform === 'win32' && 'the stand-in flyctl is a shell script' };
const flyJob = (s: { root: string; dir: string }, bin: string, more = {}) => ({ token: KEY, org: 'personal', name: 'My Shop', dir: s.dir, flyctl: bin, region: 'iad', ...more });
const tempFolders = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('cruz-fly-'));

test('Fly.io: creates the app and disk, hands flyctl a clean folder, and removes it', onUnix, async (t) => {
  const s = site(t);
  const f = flyctl(s.root);
  const l = logger();
  const before = tempFolders();
  process.env.FLY_ACCESS_TOKEN = 'someone-elses';
  process.env.CRUZ_GUI_TOKEN = 'internal';
  t.after(() => (delete process.env.FLY_ACCESS_TOKEN, delete process.env.CRUZ_GUI_TOKEN));
  const seen = await mock(t, ['CRUZ_TEST_FLY_API'], (r) => (r.method === 'POST' ? [201, {}] : undefined));
  assert.deepEqual(await publishFly(flyJob(s, f.bin, { log: l.log, migration: { name: '1_new.js', body: 'migrate(() => {})' }, ownerKey: 'owner-password-1' })), { url: 'https://my-shop.fly.dev' });
  assert.deepEqual(seen.filter((r) => r.method === 'POST').map((r) => [r.url, r.json]), [
    ['/apps', { name: 'my-shop', org_slug: 'personal' }],
    ['/apps/my-shop/volumes', { name: 'pb_data', region: 'iad', size_gb: 1 }],
  ]);
  const c = f.called();
  assert.deepEqual(c.files.sort(), ['Dockerfile', 'fly.toml', 'pb_migrations/1_new.js', 'pb_public/assets/app one.js', 'pb_public/index.html']);
  assert.equal(c.token, KEY);
  const secret = f.secret();
  assert.equal(secret.input, 'CRUZ_OWNER_KEY=owner-password-1\n');
  assert.ok(!JSON.stringify([secret.args, c, l.lines]).includes('owner-password-1'), 'the owner password stays off command lines, files and logs');
  assert.ok(!c.other && !c.cruz && !c.args.join(' ').includes(KEY));
  assert.ok(c.args.includes('--remote-only') && c.args.includes('--ha=false'));
  assert.match(c.docker, /v0\.40\.6\/pocketbase_0\.40\.6_linux_amd64\.zip[\s\S]*[0-9a-f]{64} {2}\/tmp\/pb\.zip" \| sha256sum -c/);
  assert.match(c.toml, /app = "my-shop"[\s\S]*destination = "\/pb\/pb_data"[\s\S]*path = "\/api\/health"/);
  noKey(l.lines, c.docker, c.toml);
  assert.ok(l.lines.includes('using •••• now'), 'a key split over two chunks is still masked');
  assert.deepEqual(tempFolders(), before);
});

test('Fly.io: an update keeps the disk and its region; other people\'s apps are left alone', onUnix, async (t) => {
  const s = site(t);
  const f = flyctl(s.root);
  let volumes: any[] = [{ name: 'pb_data', region: 'lhr', state: 'created' }];
  let org = 'personal';
  const seen = await mock(t, ['CRUZ_TEST_FLY_API'], (r) => (r.url.endsWith('/volumes') ? [200, volumes] : r.url.endsWith('/machines') ? [200, [{ id: 'm' }]] : [200, { organization: { slug: org } }]));
  await fails(publishFly(flyJob(s, f.bin)), /this app didn't put it there/);
  await publishFly(flyJob(s, f.bin, { overwrite: true }));
  assert.match(f.called().toml, /primary_region = "lhr"/);
  assert.ok(!seen.some((r) => r.method === 'POST'));
  volumes = [];
  await fails(publishFly(flyJob(s, f.bin)), /this app didn't put it there/);
  org = 'work';
  await fails(publishFly(flyJob(s, f.bin)), /already exists in your Fly.io organization "work"/);
});

test('Fly.io: taken name, no card, and a failed deploy', onUnix, async (t) => {
  const s = site(t);
  const f = flyctl(s.root, `console.error('Error: machine crashed '+k);process.exit(1)`);
  const before = tempFolders();
  let reply: Answer = [422, { error: 'Validation failed: Name has already been taken' }];
  await mock(t, ['CRUZ_TEST_FLY_API'], (r) => (r.method === 'POST' ? reply : undefined));
  await fails(publishFly(flyJob(s, f.bin)), /already uses the name "my-shop"/);
  reply = [422, { error: 'We need your payment information: add a credit card' }];
  await fails(publishFly(flyJob(s, f.bin)), /needs a payment method/);
  reply = [201, {}];
  await fails(publishFly(flyJob(s, f.bin)), /couldn't start the app[\s\S]*machine crashed ••••/);
  assert.deepEqual(tempFolders(), before);
});

test('masking and running programs', async () => {
  assert.equal(redactKeys('a -----BEGIN PRIVATE KEY----- b\nabcdefgh1234\nxyzxyzxyz', ['-----BEGIN PRIVATE KEY-----\nabcdefgh1234\nxyzxyzxyz\n']).includes('abcdefgh1234'), false);
  assert.equal(redactKeys('auth fm2_abcdefgh', ['FlyV1 fm2_abcdefgh']), 'auth ••••');
  const c = new AbortController();
  setTimeout(() => c.abort(), 100);
  await assert.rejects(runProgram(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { cwd: os.tmpdir(), env: process.env, secrets: [], signal: c.signal }), /Stopped/);
  await assert.rejects(runProgram(path.join(os.tmpdir(), 'no-such-program'), [], { cwd: os.tmpdir(), env: process.env, secrets: [] }), /Couldn't start no-such-program/);
});
