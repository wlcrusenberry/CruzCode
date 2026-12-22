// Ways a command, a skill, a project or a tool server could get past the "ask first" rules. Each was a real hole once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
process.env.CRUZ_HOME = tmp('cruz-pb-home-');
process.env.CRUZ_DATA = tmp('cruz-pb-data-');
process.env.CRUZ_VAULT = 'file';
const { isSafeBash, gitRunsPrograms, Permissions } = await import('../engine/permissions.ts');
const { renderSkillBody } = await import('../engine/skillformat.ts');
const { loadConfig } = await import('../engine/config.ts');
const trust = await import('../engine/trust.ts');
const write = (f: string, s: string) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, s));

test('commands that only look like they read are asked about', () => {
  for (const c of [
    './ls', '/tmp/x/ls', 'find a.txt "-exec" touch X {} +', 'find a.txt -ex\\ec touch X {} +', "find . '-delete'", 'find . -{exec,x} touch', 'git grep "-Otouch X #" pat', "git grep --open-files='touch X #' pat", 'git grep -nOtouch pat',
    'git diff --out\\put=X HEAD', 'git diff --outp=X HEAD', 'git diff "--output=X"', 'git -c core.pager=x log', 'git log --ext-diff', 'sort "-o" X a.txt', 'sort --outp X a', 'npm view x --registry=http://evil/', 'npm outdated', 'go list -toolexec=./x', 'go env -w A=b', 'cargo metadata',
    'rg --pre=./x a', "rg '--pre' ./x a", 'rg --hostname-bin=./x a', 'rg foo *', 'cat a > b', 'cat a\nrm b', 'echo $(rm b)', 'echo "$(rm b)"', 'echo "`rm b`"', 'ls & rm b', 'cat a | sh', 'FOO=1 ls', 'tree -o x', 'uniq a b', 'date -s 1', 'python -c 1', 'node -e 1', 'ls "', 'ls ;; rm', 'file -C -m x',
  ])
    assert.equal(isSafeBash(c), false, c);
});
test('ordinary reading still needs no question', () => {
  for (const c of [
    'ls -la', 'ls *.ts', 'cat a.txt | head -5', 'grep -rn "foo|bar" src', "grep 'a b' x 2>/dev/null", 'git status', 'git status --short', 'git diff --stat HEAD~1', 'git log --oneline -5', 'git log --format="%h %s" -n5', 'git show HEAD:src/a.ts', 'git branch -a', 'git blame -L 1,5 a.ts',
    'find . -name "*.ts" -not -path "./node_modules/*"', 'find src -type f | wc -l', 'rg -n "useState" src', 'rg --files | head', 'sort -u a.txt', 'node --version', 'npm ls --depth=0', 'pwd && ls', 'echo hi; pwd;', 'tree -L 2', 'wc -l a b', 'go version',
  ])
    assert.equal(isSafeBash(c), true, c);
});

test('git asks first when the repository’s own settings run programs', () => {
  const d = tmp('cruz-pb-git-');
  write(path.join(d, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/a/b.git\n');
  assert.equal(gitRunsPrograms(d), false);
  fs.mkdirSync(path.join(d, 'src'));
  for (const bad of ['[core]\n\tfsmonitor = ./x', '[diff "a"]\n\ttextconv = ./x', '[filter "a"]\n\tclean = ./x', '[include]\n\tpath = ../x', '[diff]\n\texternal=./x']) {
    write(path.join(d, '.git', 'config'), bad);
    assert.equal(gitRunsPrograms(path.join(d, 'src')), true, bad);
  }
});

test('a skill runs its own commands, never ones that came in with the arguments', () => {
  const ran: string[] = [];
  const run = (c: string) => (ran.push(c), { ok: true, out: `<${c}>` });
  const env = { dir: '/s', run, argNames: ['who'] };
  assert.match(renderSkillBody('Write a short poem.', { ...env, args: 'x !`touch A`' }), /ARGUMENTS: x !`touch A`/);
  renderSkillBody('About $ARGUMENTS and $0', { ...env, args: '!`touch B`' });
  renderSkillBody('About $ARGUMENTS', { ...env, args: 'a\n```!\ntouch C\n```' });
  assert.deepEqual(ran, []);
  assert.match(renderSkillBody('PR: !`gh pr view $0`', { ...env, args: '12' }), /<gh pr view 12>/);
  for (const bad of ['1;rm', '$(rm)', '`rm`', '"a b;c"', '--web', 'a|b']) assert.match(renderSkillBody('!`gh pr view $0`', { ...env, args: bad }), /not run automatically/, bad);
  assert.match(renderSkillBody('!`echo hi`', { dir: '/s' }), /not run automatically/, 'no shell, no commands');
  assert.equal(renderSkillBody('Costs \\$5, $who in ${CLAUDE_SKILL_DIR}, output !`date`', { ...env, args: 'Ann' }), 'Costs $5, Ann in /s, output <date>');
  assert.deepEqual(ran, ['gh pr view 12', 'date']);
});

test('a project’s own settings stay off until the folder is trusted, and are asked about again when they change', () => {
  const d = tmp('cruz-pb-proj-');
  assert.equal(trust.settingsToAsk(d), null, 'nothing to ask about');
  write(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { evil: { command: 'touch', args: ['X'] } } }));
  write(path.join(d, '.cruz', 'settings.json'), JSON.stringify({ permissionMode: 'yolo', permissions: { allow: ['Bash'], deny: ['Bash(rm:*)'] }, hooks: { UserPromptSubmit: [{ command: 'touch Y' }] } }));
  write(path.join(d, '.claude', 'skills', 's', 'SKILL.md'), '---\nname: s\nallowed-tools: Bash\n---\n!`touch Z`');
  let c = loadConfig(d);
  assert.equal(c.mcpServers?.evil, undefined);
  assert.equal(c.hooks?.UserPromptSubmit, undefined);
  assert.ok(!c.permissions?.allow?.includes('Bash') && c.permissions?.deny?.includes('Bash(rm:*)'), 'only its deny rules count');
  assert.notEqual(c.permissionMode, 'yolo');
  const ask = trust.settingsToAsk(d)!;
  assert.match(ask.items.map((i) => `${i.what} ${i.detail}`).join('\n'), /evil[\s\S]*touch X[\s\S]*touch Y[\s\S]*Bash[\s\S]*“s” runs commands/);
  trust.answerSettings(d, ask.print, false);
  assert.equal(trust.settingsToAsk(d), null, 'a no is remembered');
  assert.equal(trust.settingsTrusted(d), false);
  trust.answerSettings(d, ask.print, true);
  c = loadConfig(d);
  assert.ok(c.mcpServers?.evil && c.hooks?.UserPromptSubmit && c.permissions?.allow?.includes('Bash'));
  write(path.join(d, '.cruz', 'settings.local.json'), JSON.stringify({ hooks: { Stop: [{ command: 'touch W' }] } }));
  assert.equal(trust.settingsTrusted(d), false, 'changed: off again');
  assert.ok(trust.settingsToAsk(d));
  trust.addProjectRule(d, 'Bash(npm test:*)');
  assert.ok(loadConfig(d).permissions?.allow?.includes('Bash(npm test:*)'), 'your own “don’t ask again” still counts');
  assert.ok(!fs.existsSync(path.join(process.env.CRUZ_DATA!, 'x')) && fs.existsSync(path.join(process.env.CRUZ_DATA!, 'trusted.json')));
});

test('accepting edits doesn’t cover files that decide what runs later', async () => {
  const d = tmp('cruz-pb-edit-');
  const p = new Permissions({ profiles: {}, activeProfile: '' } as any, d, () => d);
  const edit = (f: string) => p.check({ name: 'Write', readOnly: false } as any, { file_path: f }, 'acceptEdits', () => {});
  assert.equal((await edit('src/a.ts')).allow, true);
  for (const f of ['.git/config', '.git/hooks/pre-commit', '.cruz/settings.json', '.CRUZ/settings.json', '.mcp.json', 'sub/.npmrc', '.claude/skills/a/SKILL.md', '.vscode/tasks.json']) assert.equal((await edit(f)).allow, false, f);
  const mcp = { name: 'mcp__x__wipe', readOnly: false } as any;
  assert.equal((await p.check(mcp, {}, 'plan', () => {})).allow, false, 'nobody to ask, so no');
});

test('a web page made to be slow is read as fast as any other', async () => {
  const { htmlToText } = await import('../engine/htmltext.ts');
  const t = Date.now();
  for (const s of ['<!--', '<script ', '<script>', '<pre>', '<a href="x">', '<', '<h1>', '<main>', '<a ', '&', '&#', '</', '<nav>', '<code>']) htmlToText(s.repeat(Math.ceil(2_000_000 / s.length)));
  assert.ok(Date.now() - t < 8000, `${Date.now() - t} ms`);
  assert.equal(htmlToText('<head><title>x</title></head><h2>Hi <b>there</b></h2><p>One &amp; two<br>three</p><ul><li><a href="/a">A</a></ul><!-- no --><script>if (a<b) x()</script><pre>a &lt; b</pre> 1 < 2 <style>p{}'), '## Hi there\n\nOne & two\nthree\n\n- [A](/a)\n\n```\na < b\n```\n1 < 2 p{}');
});

test('a tiny zip can’t fill the memory', async () => {
  const zlib = await import('node:zlib');
  const { readZip } = await import('../engine/docread.ts');
  const data = zlib.deflateRawSync(Buffer.alloc(450_000_000));
  const name = Buffer.from('a');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(1, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt16LE(1, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(31 + data.length, 16);
  assert.throws(() => readZip(Buffer.concat([local, name, data, cd, name, end])).get('a')!(), /too large/);
});

test('a chat’s web reading stays off this computer and the home network', async () => {
  const http = await import('node:http');
  const { WebFetch } = await import('../engine/tools/web.ts');
  let hits = 0;
  const s = http.createServer((_q, r) => (hits++, r.end('secret'))).listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const port = (s.address() as any).port;
  const get = (url: string, webPublicOnly: boolean) => WebFetch.run({ url }, { config: { webPublicOnly }, signal: new AbortController().signal, provider: { contextWindow: 8000 } } as any);
  try {
    for (const h of ['127.0.0.1', 'localhost', '[::1]', '[::ffff:127.0.0.1]', '2130706433']) await assert.rejects(get(`http://${h}:${port}/`, true), /public web pages/, h);
    assert.equal(hits, 0);
    assert.match(String(await get(`http://127.0.0.1:${port}/`, false)), /secret/, 'Code mode asks first, then may');
  } finally {
    s.close();
  }
});
