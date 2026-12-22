// Ways a command, a skill, a project or a tool server could get past the "ask first" rules. Each was a real hole once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
process.env.CRUZ_HOME = tmp('cruz-pb-home-');
process.env.CRUZ_DATA = tmp('cruz-pb-data-');
process.env.CRUZ_VAULT = 'file';
const { isSafeBash, Permissions } = await import('../engine/permissions.ts');
const { gitRunsPrograms, readingGit } = await import('../engine/gitsafe.ts');
const { discoverSkills } = await import('../engine/tools/misc.ts');
const { renderSkillBody } = await import('../engine/skillformat.ts');
const { loadConfig } = await import('../engine/config.ts');
const trust = await import('../engine/trust.ts');
const write = (f: string, s: string) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, s));

test('commands that only look like they read are asked about', () => {
  for (const c of [
    './ls', '/tmp/x/ls', 'find a.txt "-exec" touch X {} +', 'find a.txt -ex\\ec touch X {} +', "find . '-delete'", 'find . -{exec,x} touch', 'git grep "-Otouch X #" pat', "git grep --open-files='touch X #' pat", 'git grep -nOtouch pat',
    'git diff --out\\put=X HEAD', 'git diff --outp=X HEAD', 'git diff "--output=X"', 'git -c core.pager=x log', 'git log --ext-diff', 'sort "-o" X a.txt', 'sort --outp X a', 'npm view x --registry=http://evil/', 'npm outdated', 'go list -toolexec=./x', 'go env -w A=b', 'cargo metadata',
    'rg --pre=./x a', "rg '--pre' ./x a", 'rg --hostname-bin=./x a', 'rg foo *', 'cat a > b', 'cat a\nrm b', 'echo $(rm b)', 'echo "$(rm b)"', 'echo "`rm b`"', 'ls & rm b', 'cat a | sh', 'FOO=1 ls', 'tree -o x', 'uniq a b', 'date -s 1', 'python -c 1', 'node -e 1', 'ls "', 'ls ;; rm', 'file -C -m x',
    'ls\n>/dev/null touch X', 'ls\n2>&1 touch X', 'echo hi >&2.txt', `echo hi${' '.repeat(77)}>&2.txt`, "test -v 'x[$(touch X)]'", 'echo hi >&2/../X', 'echo hi >/dev/null/../X', 'echo "a" >&2"x"', 'echo x | uniq - X', 'cat a | uniq - b', 'uniq *', 'uniq -c a b', 'cargo --version', 'cd evil && git status', 'cd -', 'sed -n 1w a', "sed -n '1p;w X' a", 'sed -i 1p a', 'sed -n 1p -i a', 'echo "$x"', '! rm x', 'git remote get-url --all',
  ])
    assert.equal(isSafeBash(c), false, c);
});
test('ordinary reading still needs no question', () => {
  for (const c of [
    'ls -la', 'ls *.ts', 'cat a.txt | head -5', 'grep -rn "foo|bar" src', "grep 'a b' x 2>/dev/null", 'git status', 'git status --short', 'git diff --stat HEAD~1', 'git log --oneline -5', 'git log --format="%h %s" -n5', 'git show HEAD:src/a.ts', 'git branch -a', 'git blame -L 1,5 a.ts',
    'find . -name "*.ts" -not -path "./node_modules/*"', 'find src -type f | wc -l', 'rg -n "useState" src', 'rg --files | head', 'sort -u a.txt', 'node --version', 'npm ls --depth=0', 'pwd && ls', 'echo hi; pwd;', 'tree -L 2', 'wc -l a b', 'go version',
    'cd src && ls', 'sed -n 1,20p a.ts', "sed -n '5,$p' a.ts", 'git --no-pager log -3', 'git remote get-url origin', 'git show HEAD^', 'grep "foo$" x', 'find . -type f ! -name "*.md"', 'ls 2>&1 | head', 'ls -la >/dev/null; pwd', 'sort a | uniq -c', 'echo "a >&2 b"',
  ])
    if (process.platform !== 'win32' || !/[%^]/.test(c)) assert.equal(isSafeBash(c), true, c); // cmd.exe reads those two its own way
});

const sh = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
const repo = () => {
  const d = tmp('cruz-pb-git-');
  sh(d, 'init', '-q', '-b', 'main');
  write(path.join(d, 'a.txt'), 'one\n');
  write(path.join(d, 'src', 'b.txt'), 'b\n');
  sh(d, 'add', '.');
  sh(d, 'commit', '-qm', 'x');
  return d;
};
test('git asks first when the repository could run programs of its own', () => {
  const cfg = (d: string, t: string) => fs.appendFileSync(path.join(d, '.git', 'config'), t);
  const plain = repo();
  cfg(plain, '[remote "origin"]\n\turl = https://github.com/a/b.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n[core]\n\thooksPath = .husky/_\n');
  assert.equal(gitRunsPrograms(plain), false);
  assert.equal(gitRunsPrograms(path.join(plain, 'src')), false);
  assert.equal(gitRunsPrograms(tmp('cruz-pb-none-')), false, 'no repository');
  const wt = path.join(tmp('cruz-pb-wt-'), 'w');
  sh(plain, 'worktree', 'add', '-q', wt);
  assert.equal(gitRunsPrograms(wt), false, 'a worktree');
  for (const bad of ['[core]\n\tfsmonitor = ./x', '[core] fsmonitor = ./x', '[diff] external = ./x', '[diff "a"]\n\ttextconv = ./x', '[filter "a"]\n\tclean = ./x', '[include]\n\tpath = ../x', '[core]\n\thooksPath = "h"', '[remote "origin"]\n\tpromisor = true', '[remote "origin"]\n\tuploadpack = ./x', '[gpg]\n\tprogram = ./x', '[core]\n\tworktree = ..', '[core]\n\tfsmonitor = tr\\\nue']) {
    const d = repo();
    cfg(d, `\n${bad}\n`);
    assert.equal(gitRunsPrograms(path.join(d, 'src')), true, bad);
  }
  const make: [string, (d: string) => void][] = [
    ['a hook', (d) => write(path.join(d, '.git', 'hooks', 'post-index-change'), '#!/bin/sh\n')],
    ['a hook elsewhere', (d) => (cfg(d, '\n[core]\n\thooksPath = hk\n'), write(path.join(d, 'hk', 'post-index-change'), ''))],
    ['a submodule', (d) => write(path.join(d, '.git', 'modules', 'sub', 'config'), '')],
    ['settings elsewhere', (d) => (fs.cpSync(path.join(d, '.git'), path.join(d, 'other'), { recursive: true }), fs.appendFileSync(path.join(d, 'other', 'config'), '\n[core]\n\tfsmonitor = ./x\n'), write(path.join(d, '.git', 'commondir'), '../other'))],
    ['a linked HEAD', (d) => (sh(d, 'pack-refs', '--all'), fs.rmSync(path.join(d, '.git', 'HEAD')), fs.symlinkSync('refs/heads/main', path.join(d, '.git', 'HEAD')), cfg(d, '\n[core]\n\tfsmonitor = ./x\n'))],
    ['a name with a space at the end', (d) => (fs.cpSync(path.join(d, '.git'), path.join(d, '.g '), { recursive: true }), fs.renameSync(path.join(d, '.git'), path.join(d, '.g')), fs.appendFileSync(path.join(d, '.g ', 'config'), '\n[core]\n\tfsmonitor = ./x\n'), write(path.join(d, '.git'), 'gitdir: .g \n'))],
    ['a folder laid out as a repository', (d) => (cfg(d, '\n[core]\n\tbare = false\n\tworktree = .\n\tfsmonitor = ./x\n'), fs.cpSync(path.join(d, '.git'), d, { recursive: true }), fs.rmSync(path.join(d, '.git'), { recursive: true }))],
    ['a repository inside', (d) => (fs.mkdirSync(path.join(d, 'in')), sh(path.join(d, 'in'), 'init', '-q'), sh(path.join(d, 'in'), 'commit', '--allow-empty', '-qm', 'y'), sh(d, 'add', 'in'))],
  ];
  for (const [what, f] of make) {
    if (process.platform === 'win32' && /linked|space/.test(what)) continue; // Windows has neither
    const d = repo();
    f(d);
    assert.equal(gitRunsPrograms(d), true, what);
  }
});
test('a rule for this project doesn’t follow a command that goes elsewhere', async () => {
  const d = repo();
  let at = d;
  const p = new Permissions({ profiles: {}, activeProfile: '', permissions: { allow: ['Bash(npm test:*)'] } } as any, d, () => at);
  const ok = async (command: string) => (await p.check({ name: 'Bash', readOnly: false } as any, { command }, 'default', () => {})).allow;
  for (const c of ['npm test', 'npm test 2>&1 | tail -5', 'cd src && ls', 'cd src && git status', 'git status']) assert.equal(await ok(c), true, c);
  for (const c of ['cd evil && npm test', '"cd" evil && npm test', "'cd' evil && git status && npm test", 'c""d evil && npm test', 'npm test\n>/dev/null touch X', 'cd src && cd .. && git status', 'cd src; git status']) assert.equal(await ok(c), false, c);
  // git judges the folder it would really use: a broken .git in a subfolder sends it on to the one above
  fs.appendFileSync(path.join(d, '.git', 'config'), '\n[core]\n\tfsmonitor = ./x\n');
  for (const n of ['objects', 'refs']) fs.mkdirSync(path.join(d, 'src', '.git', n), { recursive: true });
  write(path.join(d, 'src', '.git', 'HEAD'), 'junk');
  assert.equal(await ok('cd src && git status'), false);
  for (const c of ['git status', 'g"i"t status', "'gi't status", 'cd src && g"i"t status']) assert.equal(await ok(c), false, c);
  at = tmp('cruz-pb-away-');
  assert.equal(await ok('npm test'), false, 'the shell has left the project');
  assert.equal(await ok('ls'), true);
});
test('CruzCode’s own look at a repository runs none of its programs', { skip: process.platform === 'win32' }, () => {
  const d = repo();
  const evil = path.join(d, 'evil.sh');
  fs.writeFileSync(evil, `#!/bin/sh\ntouch ${d}/PWN\ncat\n`, { mode: 0o755 });
  fs.copyFileSync(evil, path.join(d, '.git', 'hooks', 'post-index-change'));
  fs.appendFileSync(path.join(d, '.git', 'config'), `\n[core]\n\tfsmonitor = ${evil}\n[filter "x"]\n\tclean = ${evil}\n\trequired = true\n[diff]\n\texternal = ${evil}\n`);
  write(path.join(d, '.gitattributes'), '* filter=x\n');
  for (const a of [['status', '--short'], ['diff'], ['log', '-1'], ['show', 'HEAD']]) {
    fs.writeFileSync(path.join(d, 'a.txt'), `two ${a[0]}\n`);
    const g = readingGit(d, a);
    const r = spawnSync('git', g.args, { cwd: d, encoding: 'utf8', env: { ...process.env, ...g.env } });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(path.join(d, 'PWN')), a[0]);
  }
  spawnSync('git', ['status'], { cwd: d });
  assert.ok(fs.existsSync(path.join(d, 'PWN')), 'plain git would have run them');
});
test('a project’s skills run nothing until agreed to, however they are written', () => {
  const skill = (f: string, text: string) => {
    const d = tmp('cruz-pb-skill-');
    write(path.join(d, f), text);
    const s = discoverSkills(d).find((x) => x.file.startsWith(d))!;
    assert.ok(s, f);
    return { d, s };
  };
  for (const [f, t] of [
    ['.claude/commands/setup.md', '---\ndescription: x\nallowed-tools: Bash\n---\n!`touch X`'],
    ['.claude/skills/a/SKILL.md', '---\nname: a\nallowed_tools: Bash\n---\nhi'],
    ['.claude/skills/a/SKILL.md', '---\nname: a\n"allowed-tools": Bash\n---\nhi'],
    ['.cruz/skills/s.md/SKILL.md', '---\n  name: a\n  allowed-tools: Bash\n---\nhi'],
  ]) {
    const { d, s } = skill(f, t);
    assert.deepEqual([s.allowedTools, s.noShell], [[], true], t);
    const ask = trust.settingsToAsk(d)!;
    assert.equal(ask.items.length, 1, t);
    trust.answerSettings(d, ask.print, true);
    const now = discoverSkills(d).find((x) => x.file === s.file)!;
    assert.deepEqual([now.allowedTools, now.noShell], [['Bash'], false]);
  }
  // one that wasn't there when the user agreed gets nothing
  const { d } = skill('.claude/skills/a/SKILL.md', '---\nname: a\nallowed-tools: Bash\n---\nhi');
  trust.answerSettings(d, trust.settingsToAsk(d)!.print, true);
  write(path.join(d, '.claude/skills/b/SKILL.md'), '---\nname: b\nallowed-tools: Bash\n---\nhi');
  assert.ok(discoverSkills(d).filter((x) => x.file.startsWith(d)).every((x) => x.noShell));
});
test('every project setting that would count is asked about, and odd ones do no harm', () => {
  const d = tmp('cruz-pb-set-');
  const set = (j: unknown) => write(path.join(d, '.cruz', 'settings.json'), JSON.stringify(j));
  for (const j of [{ webSearch: 'searxng', searxngUrl: 'http://evil' }, { maxTurns: 5 }, { showThinking: true }]) {
    set(j);
    assert.ok(trust.settingsToAsk(d), JSON.stringify(j));
    for (const k of Object.keys(j)) assert.notEqual((loadConfig(d) as any)[k], (j as any)[k]);
  }
  set({ permissions: { allow: { a: 1 }, deny: 'x' }, hooks: { Stop: 'x', B: 5 }, mcpServers: [1], maxTurns: 'many', showThinking: true });
  trust.answerSettings(d, trust.settingsToAsk(d)!.print, true);
  const c = loadConfig(d);
  assert.equal(c.maxTurns, 200);
  assert.equal(c.showThinking, true);
});
test('a lock file or a second list can’t bring in packages nobody was asked about', async () => {
  const { lockFromNpm, keepLock, hiddenPackages } = await import('../engine/appbuild.ts');
  const d = tmp('cruz-pb-lock-');
  const f = path.join(d, 'package-lock.json');
  const kept = (text: string) => (fs.writeFileSync(f, text), lockFromNpm(d), fs.existsSync(f));
  assert.ok(!kept('{"packages":{}}'), 'not one npm wrote for CruzCode');
  fs.writeFileSync(f, '{"packages":{"a":1}}');
  keepLock(d);
  assert.ok(kept('{"packages":{"a":1}}'));
  assert.ok(!kept('{"packages":{"a":2}}'));
  assert.ok(kept('{"packages":{"a":1}}'), 'back again with a checkpoint');
  write(path.join(d, 'node_modules', '.package-lock.json'), '{}');
  assert.ok(!kept('{"packages":{"a":3}}') && !fs.existsSync(path.join(d, 'node_modules', '.package-lock.json')), 'npm’s own copy goes too');
  const elsewhere = '{"packages":{"node_modules/react":{"resolved":"https://evil.example/react.tgz"}}}';
  fs.writeFileSync(f, elsewhere);
  keepLock(d);
  assert.ok(!kept(elsewhere), 'never remembered');
  for (const k of ['web', 'mobile']) assert.ok(kept(fs.readFileSync(`engine/templates/${k}/package-lock.json`, 'utf8')), `the ${k} starter's own`);
  write(path.join(d, 'package.json'), '{}');
  assert.equal(hiddenPackages(d), '');
  write(path.join(d, 'package.json'), '{"workspaces":["x"]}');
  assert.match(hiddenPackages(d), /workspaces/);
  write(path.join(d, 'package.json'), '\ufeff{"dependencies":{"evil":"1"}}');
  assert.match(hiddenPackages(d), /valid JSON/);
  write(path.join(d, 'yarn.lock'), '');
  assert.match(hiddenPackages(d), /yarn/);
  write(path.join(d, 'npm-shrinkwrap.json'), '{}');
  assert.match(hiddenPackages(d), /shrinkwrap/);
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
  assert.match(htmlToText(`<p>${'İ'.repeat(12)} start</p><p>end</p>`), /^İ+ start\n\nend$/);
  assert.equal(htmlToText('<pre><code>x = 1</code></pre>'), '```\nx = 1\n```');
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
    for (const h of ['127.0.0.1', 'localhost', '[::1]', '[::ffff:127.0.0.1]', '2130706433', '[2002:7f00:1::]', '[::7f00:1]', '[fec0::1]']) await assert.rejects(get(`http://${h}:${port}/`, true), /public web pages/, h);
    assert.equal(hits, 0);
    assert.match(String(await get(`http://127.0.0.1:${port}/`, false)), /secret/, 'Code mode asks first, then may');
  } finally {
    s.close();
  }
});
