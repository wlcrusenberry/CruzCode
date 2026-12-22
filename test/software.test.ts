// Offering to install missing software: a pretend program served by a local download server, so nothing real is
// installed and the Mac's own Java or Python don't matter.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
process.env.CRUZ_HOME = tmp('cruz-sw-home-');
process.env.CRUZ_DATA = tmp('cruz-sw-data-');
process.env.CRUZ_TOOLS = tmp('cruz-sw-tools-');
process.env.CRUZ_INSTALLER_DRY = '1';
const S = await import('../engine/software.ts');
const { Bash } = await import('../engine/tools/shell.ts');
const { missingForChecks, detectChecks, runCheck } = await import('../engine/validate.ts');
const { setAsker } = await import('../engine/ui.ts');
const A = await import('../engine/appbuild.ts');
const C = await import('../engine/consent.ts');
const win = process.platform === 'win32';

/** A tar.gz holding one folder with bin/<name>, a script. */
function archive(name: string, script: string): Buffer {
  const d = tmp('cruz-sw-pack-');
  fs.mkdirSync(path.join(d, `${name}-1`, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(d, `${name}-1`, 'bin', name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const r = spawnSync('tar', ['-czf', path.join(d, 'a.tar.gz'), '-C', d, `${name}-1`]);
  assert.equal(r.status, 0);
  return fs.readFileSync(path.join(d, 'a.tar.gz'));
}
const good = archive('cruzfake', 'if [ "$1" = "--version" ]; then echo "cruzfake 1.2.3"; else echo "ran with $1 in $(basename "$PWD")"; fi');
const broken = archive('cruzbroken', 'echo "wrong kind of computer" >&2; exit 1');
let hits = 0;
const srv = http.createServer((q, r) => (hits++, r.end(q.url!.includes('broken') ? broken : good))).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
after(() => (srv.close(), setAsker(null)));
const url = (f: string) => `http://127.0.0.1:${(srv.address() as any).port}/${f}`;
const sum = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const fake = (id: string, f: string, sha256: string): any => ({
  id, label: id, why: 'A test.', from: 'this test', core: [id], check: `${id} --version`, expect: new RegExp(`${id} 1`), bins: ['bin'],
  tool: { version: '1.2.3', label: id, size: '1 kB', bin: `bin/${id}`, inside: 'folder', files: { [`${process.platform}-${process.arch}`]: { url: url(f), sha256 } } },
});
S.SOFTWARE.push(fake('cruzfake', 'good.tar.gz', sum(good)), fake('cruzbroken', 'broken.tar.gz', sum(broken)), fake('cruztampered', 'good2.tar.gz', 'f'.repeat(64)));

const work = tmp('cruz-sw-work-');
fs.mkdirSync(path.join(work, 'sub'));
const ctx = (o: any = {}) => {
  const c: any = { cwd: work, signal: new AbortController().signal, state: { shells: new Map(), readFiles: new Map(), todos: [] }, isSub: false, quiet: false, mode: () => 'yolo', ...o };
  c.setCwd = (d: string) => (c.cwd = d);
  return c;
};
const asked: any[] = [];
const answerWith = (v: number) => (asked.splice(0), setAsker(async (r) => (asked.push(r), v)));

test('declined: nothing is downloaded, and the model is told not to retry', { skip: win }, async () => {
  answerWith(1);
  const r: any = await Bash.run({ command: 'cruzfake go' }, ctx());
  assert.equal(asked.length, 1, 'asked even with Auto-approve on');
  assert.deepEqual(asked[0].options, ['Install', 'Not now']);
  assert.equal(asked[0].install.size, '1 kB');
  assert.equal(asked[0].install.from, 'this test');
  assert.ok(r.isError);
  assert.match(r.text, /chose not to install it now\. Don't run this again/);
  assert.equal(hits, 0);
});

test('nobody to answer: no waiting', { skip: win }, async () => {
  setAsker(null);
  const r: any = await Bash.run({ command: 'cruzfake go' }, ctx());
  assert.match(r.text, /nobody was there to agree/);
  answerWith(0);
  assert.doesNotMatch(((await Bash.run({ command: 'cruzfake go' }, ctx({ quiet: true }))) as any).text, /missing/);
  assert.equal(asked.length + hits, 0, 'the benchmark and print mode never ask');
});

test('a wrong checksum is refused and never said to be installed', { skip: win }, async () => {
  answerWith(0);
  const r: any = await Bash.run({ command: 'cruztampered go' }, ctx());
  assert.match(r.text, /doesn't match its official checksum/);
  assert.match(r.text, /NOT installed/);
  assert.ok(r.isError);
  assert.deepEqual(fs.readdirSync(process.env.CRUZ_TOOLS!), []);
});

test('installed but not working: said plainly, and taken away again', { skip: win }, async () => {
  answerWith(0);
  const r: any = await Bash.run({ command: 'cruzbroken go' }, ctx());
  assert.match(r.text, /doesn't run on this computer.*wrong kind of computer/s);
  assert.match(r.text, /NOT installed/);
  assert.equal(S.findProgram('cruzbroken'), null);
  assert.deepEqual(fs.readdirSync(process.env.CRUZ_TOOLS!), []);
});

test('installed: checked, on PATH, and the command runs again from the same folder', { skip: win }, async () => {
  answerWith(0);
  const c = ctx();
  const r: any = await Bash.run({ command: 'cd sub && cruzfake go' }, c);
  assert.ok(!r.isError, r.text);
  assert.match(r.text, /installed it \(version 1\.2\.3\) and checked that it runs/);
  assert.match(r.text, /ran with go in sub/);
  assert.equal(path.basename(c.cwd), 'sub');
  answerWith(1);
  assert.match(((await Bash.run({ command: 'cruzfake again' }, ctx())) as any).text, /^ran with again/);
  assert.equal(asked.length, 0);
  // checks run in a login shell, which can reorder PATH
  assert.ok((await runCheck({ label: 'x', cmd: 'cruzfake --version', timeoutMs: 20_000 }, work)).ok);
  const row = (await S.listSoftware()).find((x) => x.id === 'cruzfake')!;
  assert.deepEqual([row.where, row.version, row.bytes > 0], ['cruzcode', '1.2.3', true]);
  S.removeSoftware(S.softwareById('cruzfake')!);
  assert.equal(S.findProgram('cruzfake'), null);
});

test('what counts as missing software', () => {
  const m = (out: string, cmd = 'x', failed = true) => S.missingSoftware(out, cmd, failed)?.id ?? null;
  assert.equal(m('/bin/bash: line 1: cruzfake: command not found'), 'cruzfake');
  assert.equal(m('/bin/bash: line 1: cruzfake: command not found', 'cruzfake | tail', false), 'cruzfake', 'hidden by a pipe');
  assert.equal(m('/bin/sh: 1: cruzfake: not found'), 'cruzfake');
  assert.equal(m('zsh:1: command not found: cruzfake'), 'cruzfake');
  assert.equal(m("env: cruzfake: No such file or directory"), 'cruzfake');
  assert.equal(m("'cruzfake' is not recognized as an internal or external command,\noperable program or batch file."), 'cruzfake');
  assert.equal(m("The term 'cruzfake' is not recognized as the name of a cmdlet"), 'cruzfake');
  assert.equal(m('my notes say cruzfake: command not found', 'cat notes', false), null);
  assert.equal(m('bash: line 1: made-up-thing: command not found'), null, 'not in the catalog');
  assert.equal(m('bash: line 1: node: command not found'), null, 'Node is here: the output is about something else');
  if (process.platform === 'darwin' && !S.hasProgram('java')) assert.equal(m('The operation couldn’t be completed. Unable to locate a Java Runtime.', 'java -version'), 'java');
});

test('every download has a full checksum and an https address', () => {
  for (const s of S.SOFTWARE.filter((x) => x.tool && !x.id.startsWith('cruz')))
    for (const [k, f] of Object.entries(s.tool!.files)) for (const d of [f].flat()) {
      assert.match(d.sha256, /^[0-9a-f]{64}$/, `${s.id} ${k}`);
      assert.match(d.url, /^https:\/\//);
    }
});

test('checks: software is offered before a check would be left out', () => {
  const root = tmp('cruz-sw-go-');
  fs.writeFileSync(path.join(root, 'go.mod'), 'module x\n');
  const PATH = process.env.PATH;
  process.env.PATH = win ? PATH : root; // no programs there
  try {
    assert.deepEqual(missingForChecks(root, []).map((s) => s.id), win && S.hasProgram('go') ? [] : ['go']);
    if (!win) assert.deepEqual(detectChecks(root, []), []);
  } finally {
    process.env.PATH = PATH;
  }
});

test('apps: the building blocks are asked for once, other packages by name; nothing downloaded on Not now', async () => {
  // npm, as far as this test goes
  const reg = http.createServer((q, r) => (q.url!.includes('no-such') ? r.writeHead(404).end() : r.end(JSON.stringify({ description: `About ${decodeURIComponent(q.url!)}` })))).listen(0, '127.0.0.1');
  await new Promise((r) => reg.once('listening', r));
  process.env.npm_config_registry = `http://127.0.0.1:${(reg.address() as any).port}`;
  const root = tmp('cruz-sw-app-');
  A.scaffoldApp(root, 'web', 'Tea');
  const add = (deps: any) => {
    const f = path.join(root, 'package.json');
    const p = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.writeFileSync(f, JSON.stringify({ ...p, dependencies: { ...p.dependencies, ...deps } }));
  };
  C.askBeforeInstalls();
  try {
    answerWith(1);
    await A.openApp(root, 'web');
    assert.equal(asked.length, 1);
    assert.match(JSON.stringify(asked[0].install.items), /Node\.js.*Tailwind CSS/);
    assert.deepEqual([A.appState(root).phase, A.appState(root).declined], ['error', true]);
    await A.openApp(root, 'web');
    assert.equal(asked.length, 1, 'not asked again until Try again');
    assert.ok(!fs.existsSync(path.join(root, 'node_modules')));

    C.askAgain();
    C.agreeToStarter();
    assert.deepEqual(C.newPackages(root), [], 'the starter’s own packages');
    add({ recharts: '^3.1.0', react: 'https://example.com/react.tgz', constructor: '1.0.0' });
    assert.deepEqual(C.newPackages(root).sort(), ['constructor', 'react (from https://example.com/react.tgz)', 'recharts']);
    add({ react: '19.3.1' });
    asked.splice(0);
    answerWith(2);
    const r = await A.installApp(root);
    assert.deepEqual(asked[0].options, ['Install', 'Always for this app', 'Not now']);
    assert.deepEqual(asked[0].install.items.find((x: any) => x.name === 'recharts'), { name: 'recharts', about: 'About /recharts/latest' });
    assert.ok(!r.ok);
    assert.match(r.output, /chose not to install: .*recharts/);
    add({ 'no-such-thing': '1.0.0' });
    asked.splice(0);
    assert.match((await A.installApp(root)).output, /npm has no package named no-such-thing/);
    assert.equal(asked.length, 0);
    assert.ok(!fs.existsSync(path.join(root, 'node_modules')));
    // what was agreed is not kept where the model can write it
    assert.ok(!JSON.stringify(A.readNotes(root)).includes('recharts'));
  } finally {
    A.setPackageGate(null);
    (await import('../engine/toolchain.ts')).setToolGate(null);
    delete process.env.npm_config_registry;
    reg.close();
  }
});
