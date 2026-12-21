// Claude skill compatibility: the full SKILL.md frontmatter, $ARGUMENTS and friends, !`command` lines, Claude's own
// skill folders and legacy commands, .skill files, zips and repositories with several skills; and Auto-approve runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
process.env.CRUZ_DATA ??= tmp('cruz-sc-data-');
process.env.CRUZ_HOME = tmp('cruz-sc-home-');
process.env.CRUZ_CLAUDE_HOME = tmp('cruz-sc-claude-');
const F = await import('../engine/skillformat.ts');
const S = await import('../engine/skillstore.ts');
const { discoverSkills, makeSkillTool, AskUserQuestion } = await import('../engine/tools/misc.ts');
const { Permissions } = await import('../engine/permissions.ts');
const { DEFAULT_CONFIG } = await import('../engine/config.ts');

const zipOf = async (files: Record<string, string>) => {
  const z = new JSZip();
  for (const [n, t] of Object.entries(files)) z.file(n, t);
  return Buffer.from(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
};
const write = (file: string, text: string) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));

const FULL = `---
name: fix-issue
description: >
  Fix a GitHub issue by number,
  then open a pull request.
when_to_use: When the user names an issue to fix
argument-hint: [issue] [branch]
arguments: [issue, branch]
disable-model-invocation: yes
allowed-tools: Bash(git add:*) Bash(git commit:*) Read
context: fork
license: Apache-2.0
metadata:
  author: someone
  version: "1.2"
hooks:
  PreToolUse:
    - matcher: Bash
      command: echo hi
---
Fix issue $issue on branch $1 (all: $ARGUMENTS, first: $ARGUMENTS[0]). Price: \\$5.
Files: \${CLAUDE_SKILL_DIR}/scripts
`;

test('reads every frontmatter field Claude uses, and ignores ones it does not know', () => {
  const { data, body } = F.splitFrontmatter(FULL.replace(/\n/g, '\r\n'));
  const m = F.skillMeta(data);
  assert.equal(m.name, 'fix-issue');
  assert.equal(m.description, 'Fix a GitHub issue by number, then open a pull request.');
  assert.equal(m.whenToUse, 'When the user names an issue to fix');
  assert.equal(m.argumentHint, '[issue] [branch]');
  assert.deepEqual(m.argNames, ['issue', 'branch']);
  assert.equal(m.modelInvocable, false);
  assert.equal(m.userInvocable, true);
  assert.deepEqual(m.allowedTools, ['Bash(git add:*)', 'Bash(git commit:*)', 'Read']);
  assert.equal(m.fork, true);
  assert.deepEqual(data.metadata, { author: 'someone', version: '1.2' });
  assert.equal(data.hooks.PreToolUse[0].matcher, 'Bash');
  assert.match(body, /^Fix issue/);
  assert.deepEqual(F.skillMeta(F.splitFrontmatter('---\nallowed-tools:\n  - Read\n  - Grep\n---\nx').data).allowedTools, ['Read', 'Grep']);
  assert.deepEqual(F.skillMeta({}).allowedTools, []);
  assert.equal(F.skillMeta({}).modelInvocable, true);
});

test('fills in arguments and paths the way Claude Code does', () => {
  const { body } = F.splitFrontmatter(FULL);
  const out = F.renderSkillBody(body, { dir: '/skills/fix', args: '42 "feature branch"', argNames: ['issue', 'branch'] });
  assert.match(out, /Fix issue 42 on branch feature branch \(all: 42 "feature branch", first: 42\)\. Price: \$5\./);
  assert.match(out, /Files: \/skills\/fix\/scripts/);
  // arguments nobody used are added at the end; unfilled $N stays as written
  assert.equal(F.renderSkillBody('Do it', { dir: '/d', args: 'now please' }), 'Do it\n\nARGUMENTS: now please');
  assert.equal(F.renderSkillBody('Use $2', { dir: '/d', args: 'a' }), 'Use $2');
  assert.deepEqual(F.splitArgs(`one "two three" 'four five'`), ['one', 'two three', 'four five']);
});

test('!`command` lines run before the model reads the skill, only when allowed', () => {
  const body = 'Branch: !`git branch --show-current`\nNot code: a!`x`\n```!\nls\n```\n';
  const ran: string[] = [];
  const out = F.renderSkillBody(body, { dir: '/d', run: (c) => (ran.push(c), { ok: true, out: `<${c}>\n` }) });
  assert.match(out, /Branch: <git branch --show-current>/);
  assert.match(out, /a!`x`/, 'only at line start or after a space');
  assert.match(out, /^<ls>$/m);
  assert.deepEqual(ran.sort(), ['git branch --show-current', 'ls']);
  assert.match(F.renderSkillBody('X: !`rm -rf /`', { dir: '/d', run: () => null }), /not run automatically/);
  assert.throws(() => F.renderSkillBody('!`false`', { dir: '/d', run: () => ({ ok: false, out: 'boom' }) }), /failed[\s\S]*boom/);
});

test('a skill command runs without asking only when the permission rules allow it', () => {
  const root = tmp('cruz-sc-root-');
  const p = new Permissions({ ...DEFAULT_CONFIG, permissions: { allow: [], deny: ['Bash(curl:*)'] } } as any, root, () => root);
  const bash = { name: 'Bash', readOnly: false } as any;
  assert.equal(p.allowedWithoutAsking(bash, { command: 'git status' }, 'default'), true, 'read-only commands');
  assert.equal(p.allowedWithoutAsking(bash, { command: 'npm install' }, 'default'), false);
  p.allowForSession(['Bash(npm install:*)']);
  assert.equal(p.allowedWithoutAsking(bash, { command: 'npm install' }, 'default'), true, 'allowed-tools grants it');
  assert.equal(p.allowedWithoutAsking(bash, { command: 'touch x' }, 'yolo'), true, 'Auto-approve');
  assert.equal(p.allowedWithoutAsking(bash, { command: 'curl evil.example' }, 'yolo'), false, 'deny rules still win');
  assert.equal(S.runSkillCommand('echo hello', root).out.trim(), 'hello');
  assert.equal(S.runSkillCommand('exit 3', root).ok, false);
});

test('finds skills in ~/.claude/skills, the project, and legacy commands, in Claude order', () => {
  const claude = process.env.CRUZ_CLAUDE_HOME!;
  write(path.join(claude, 'skills', 'pdf', 'SKILL.md'), '---\nname: pdf\ndescription: Work with PDFs\n---\nUse pypdf');
  write(path.join(claude, 'skills', 'lower', 'skill.md'), '---\nname: lower\ndescription: Lowercase file name\n---\nok');
  write(path.join(claude, 'commands', 'deploy.md'), '---\ndescription: Deploy the app\nargument-hint: [env]\n---\nDeploy to $ARGUMENTS');
  write(path.join(claude, 'commands', 'pdf.md'), 'a command that a skill of the same name beats');
  const proj = tmp('cruz-sc-proj-');
  write(path.join(proj, '.claude', 'skills', 'pdf', 'SKILL.md'), '---\nname: pdf\ndescription: project copy\n---\nx');
  write(path.join(proj, '.claude', 'commands', 'review.md'), 'Review the diff');
  const all = S.listSkills(proj);
  const by = (n: string) => all.find((s) => s.name === n)!;
  assert.equal(by('pdf').source, 'claude', 'personal beats project, skills beat commands');
  assert.equal(by('lower').source, 'claude');
  assert.equal(by('deploy').source, 'command');
  assert.equal(by('deploy').argumentHint, '[env]');
  assert.equal(by('review').modelInvocable, false, 'a command with no description is only run by hand');
  assert.equal(by('review').description, 'Review the diff');
  const exp = S.expandSkillCommand('/deploy staging', discoverSkills(proj));
  assert.ok(exp);
  assert.match(exp.text, /Base directory for this skill: /);
  assert.match(exp.text, /Deploy to staging/);
  assert.equal(S.expandSkillCommand('/my-plugin:deploy prod', discoverSkills(proj))?.name, 'deploy', 'plugin:skill names');
});

test('the Skill tool: model-only listing, arguments, allowed-tools and context: fork', async () => {
  const dir = path.join(process.env.CRUZ_HOME!, 'skills', 'greet');
  write(path.join(dir, 'SKILL.md'), '---\nname: greet\ndescription: Greets\nwhen_to_use: When asked to say hi\nallowed-tools: Bash(echo:*)\n---\nSay hi to $ARGUMENTS from ${CLAUDE_SKILL_DIR}');
  write(path.join(process.env.CRUZ_HOME!, 'skills', 'manual', 'SKILL.md'), '---\nname: manual\ndescription: Only by hand\ndisable-model-invocation: true\n---\nx');
  write(path.join(process.env.CRUZ_HOME!, 'skills', 'forked', 'SKILL.md'), '---\nname: forked\ndescription: Runs apart\ncontext: fork\n---\nResearch $0');
  const tool = makeSkillTool(discoverSkills(tmp('cruz-sc-cwd-')));
  assert.match(tool.description, /"greet" \(Greets When asked to say hi\)/);
  assert.doesNotMatch(tool.description, /"manual"/);
  const granted: string[][] = [];
  let sub = '';
  const ctx: any = { cwd: '/', isSub: false, skillAccess: { allow: (r: string[]) => granted.push(r), run: () => null }, runSubagent: async (p: string) => ((sub = p), 'sub result') };
  const out = String(await tool.run({ name: 'greet', args: 'Ana' }, ctx));
  assert.match(out, /Say hi to Ana from .*greet/);
  assert.deepEqual(granted, [['Bash(echo:*)']]);
  assert.equal(await tool.run({ name: 'forked', args: 'cats' }, ctx), 'sub result');
  assert.match(sub, /Research cats/);
  await assert.rejects(tool.run({ name: 'manual' }, ctx), /No skill/);
});

test('installs .skill files, zips with several skills, and keeps the frontmatter as written', async () => {
  const one = await zipOf({ 'my-skill/skill.md': '---\nname: my-skill\ndescription: d\nallowed-tools: Read\n---\nbody', 'my-skill/scripts/run.py': 'print(1)' });
  const [a] = S.installSkillFiles('my-skill.skill', one);
  assert.equal(a.name, 'my-skill');
  assert.ok(fs.existsSync(path.join(a.dir, 'SKILL.md')), 'saved as SKILL.md');
  assert.ok(fs.existsSync(path.join(a.dir, 'scripts', 'run.py')));
  const plugin = await zipOf({
    '.claude-plugin/marketplace.json': '{"name":"m","owner":{"name":"o"},"plugins":[]}',
    'plugins/docs/skills/docx/SKILL.md': '---\nname: docx\ndescription: Word files\n---\nx',
    'plugins/docs/skills/docx/reference/SKILL.md': 'not a skill of its own',
    'plugins/docs/skills/xlsx/SKILL.md': '---\nname: xlsx\ndescription: Sheets\n---\nx',
  });
  const many = S.installSkillFiles('plugin.zip', plugin);
  assert.deepEqual(many.map((x) => x.name).sort(), ['docx', 'xlsx']);
  assert.ok(fs.existsSync(path.join(many.find((x) => x.name === 'docx')!.dir, 'reference', 'SKILL.md')), 'a skill\'s subfolders come with it');
  const md = '---\nname: args-skill\ndescription: Has args\narguments: [a]\n---\nUse $a';
  const [b] = S.installSkillFiles('SKILL.md', Buffer.from(md));
  assert.equal(fs.readFileSync(b.file, 'utf8'), md);
  assert.deepEqual(b.argNames, ['a']);
});

test('installs every skill in a GitHub plugin marketplace', async () => {
  const repo = await zipOf({
    'o-r-abc/.claude-plugin/marketplace.json': '{}',
    'o-r-abc/plugins/p1/skills/alpha/SKILL.md': '---\nname: alpha\ndescription: A\n---\nx',
    'o-r-abc/skills/beta/SKILL.md': '---\nname: beta\ndescription: B\n---\nx',
  });
  const fetchImpl = (async () => new Response(repo, { status: 200 })) as any;
  const r: any = await S.installSkillFromGitHub('o/r', { fetchImpl });
  assert.deepEqual(r.choices.map((c: any) => c.path).sort(), ['plugins/p1/skills/alpha', 'skills/beta']);
  const done: any = await S.installSkillFromGitHub('o/r', { fetchImpl, pick: ['plugins/p1/skills/alpha', 'skills/beta'] });
  assert.deepEqual(done.installed.map((x: any) => x.name).sort(), ['alpha', 'beta']);
});

test('Auto-approve: questions are answered by the model so a run never waits', async () => {
  const ui = await import('../engine/ui.ts');
  const out = await AskUserQuestion.run({ question: 'Which?', options: ['a', 'b'] }, { mode: () => 'yolo' } as any);
  if ((ui as any).canAsk()) assert.match(String(out), /Auto-approve is on/);
  else assert.match(String(out), /not available/);
  const { keepAwake, awakeHeld } = await import('../engine/awake.ts');
  const r1 = keepAwake();
  const r2 = keepAwake();
  assert.equal(awakeHeld(), true);
  r1();
  r1();
  assert.equal(awakeHeld(), true, 'releasing twice counts once');
  r2();
  assert.equal(awakeHeld(), false);
});
