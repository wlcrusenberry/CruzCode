import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

// deletes go to Recently Deleted: keep this test's trash out of the real data folder
process.env.CRUZ_DATA ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-trash-data-'));

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-skills-home-'));
const S = await import('../engine/skillstore.ts');
const { discoverSkills } = await import('../engine/tools/misc.ts');
const { saveGlobalConfig, DEFAULT_CONFIG } = await import('../engine/config.ts');

const zipOf = async (files: Record<string, string>) => {
  const z = new JSZip();
  for (const [n, t] of Object.entries(files)) z.file(n, t);
  return Buffer.from(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
};

test('create, read, update and delete your own skill', () => {
  const s = S.createSkill('Release Notes', 'Write release notes from git history', '1. Run git log\n2. Group by type');
  assert.equal(s.source, 'yours');
  assert.equal(path.basename(s.dir), 'release-notes');
  const { text } = S.readSkill('Release Notes', null);
  assert.match(text, /^---\nname: Release Notes\ndescription: Write release notes from git history\n---/);
  S.updateSkill('Release Notes', text.replace('Group by type', 'Group by area'));
  assert.match(S.readSkill('Release Notes', null).text, /Group by area/);
  // same name again replaces, never duplicates
  S.createSkill('Release Notes', 'Newer', 'body');
  assert.equal(S.listSkills(null).filter((x) => x.name === 'Release Notes').length, 1);
  S.deleteSkill('Release Notes');
  assert.ok(!S.listSkills(null).some((x) => x.name === 'Release Notes'));
  assert.throws(() => S.createSkill('x', '', 'body'), /Describe when/);
});

test('built-in skills are listed and protected', () => {
  const all = S.listSkills(null);
  assert.ok(all.some((s) => s.name === 'build-app' && s.source === 'built-in'));
  assert.throws(() => S.deleteSkill('build-app'), /isn't one of your skills/);
  assert.throws(() => S.updateSkill('build-app', 'x'), /isn't one of your skills/);
});

test('install from a .zip (SKILL.md inside a folder, with its files), and from a markdown file', async () => {
  const zip = await zipOf({ 'pdf-forms/SKILL.md': '---\nname: pdf-forms\ndescription: Fill PDF forms\n---\nUse scripts/fill.py', 'pdf-forms/scripts/fill.py': 'print(1)\n', '__MACOSX/._junk': 'x' });
  const s = S.installSkillFile('pdf-forms.zip', zip);
  assert.equal(s.name, 'pdf-forms');
  assert.equal(fs.readFileSync(path.join(s.dir, 'scripts', 'fill.py'), 'utf8'), 'print(1)\n');
  assert.ok(!fs.existsSync(path.join(s.dir, '__MACOSX')));
  // re-installing updates in place
  const again = S.installSkillFile('pdf-forms.zip', await zipOf({ 'SKILL.md': '---\nname: pdf-forms\ndescription: v2\n---\nv2' }));
  assert.equal(again.dir, s.dir);
  assert.equal(again.description, 'v2');
  assert.ok(!fs.existsSync(path.join(s.dir, 'scripts')));

  const md = S.installSkillFile('tone.md', Buffer.from('---\nname: friendly-tone\ndescription: Answer warmly\n---\nBe warm.'));
  assert.equal(md.name, 'friendly-tone');
});

test('bad uploads are refused and leave nothing behind', async () => {
  await assert.rejects(async () => S.installSkillFile('x.zip', await zipOf({ 'readme.txt': 'hi' })), /no SKILL\.md/);
  await assert.rejects(async () => S.installSkillFile('evil.zip', await zipOf({ 'SKILL.md': '---\nname: evil\ndescription: d\n---\nx', '../../escape.txt': 'x' })), /unsafe path/);
  assert.ok(!S.listSkills(null).some((s) => s.name === 'evil'));
  assert.ok(!fs.readdirSync(S.userSkillsDir()).some((d) => d.endsWith('.part')));
  assert.throws(() => S.installSkillFile('x.bin', Buffer.from('nope')), /Choose a \.zip/);
});

test('install from a folder; project skills; turning a skill off hides it from the model', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-src-'));
  fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: deploy-site\ndescription: Deploy the site\n---\nrsync it');
  fs.mkdirSync(path.join(src, '.git'));
  fs.writeFileSync(path.join(src, '.git', 'HEAD'), 'x');
  const s = S.installSkillFolder(src);
  assert.ok(!fs.existsSync(path.join(s.dir, '.git')));

  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-proj-'));
  fs.mkdirSync(path.join(proj, '.claude', 'skills', 'lint-rules'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'skills', 'lint-rules', 'SKILL.md'), '---\nname: lint-rules\ndescription: Our lint rules\n---\nx');
  assert.ok(S.listSkills(proj).some((x) => x.name === 'lint-rules' && x.source === 'project'));

  // Chat mode sees only your skills; projects see built-in + yours + project
  assert.ok(discoverSkills(null).every((x) => x.name !== 'build-app'));
  assert.ok(discoverSkills(null).some((x) => x.name === 'deploy-site'));
  assert.ok(discoverSkills(proj).some((x) => x.name === 'build-app'));
  saveGlobalConfig({ ...DEFAULT_CONFIG, disabledSkills: ['deploy-site'] });
  assert.ok(!discoverSkills(null).some((x) => x.name === 'deploy-site'));
  saveGlobalConfig({ ...DEFAULT_CONFIG });
});

test('"/skill-name task" expands to the skill and the task', () => {
  const s = S.createSkill('Haiku Writer', 'Write haiku', 'Three lines: 5, 7, 5 syllables.');
  const skills = [{ name: s.name, file: s.file }];
  const r = S.expandSkillCommand('/haiku-writer about rain', skills)!;
  assert.equal(r.name, 'Haiku Writer');
  assert.match(r.text, /<skill name="Haiku Writer">\nThree lines/);
  assert.match(r.text, /ARGUMENTS: about rain\n<\/skill>/); // as Claude: arguments no placeholder used go at the end
  assert.equal(S.expandSkillCommand('/unknown thing', skills), null);
  assert.equal(S.expandSkillCommand('no slash', skills), null);
});

test('GitHub links: every link shape is understood; others are refused', () => {
  const p = S.parseGitHubSkillUrl;
  assert.deepEqual(p('https://github.com/acme/skills'), { owner: 'acme', repo: 'skills', path: '' });
  assert.deepEqual(p('github.com/acme/skills.git/'), { owner: 'acme', repo: 'skills', path: '' });
  assert.deepEqual(p('acme/skills'), { owner: 'acme', repo: 'skills', path: '' });
  assert.deepEqual(p('https://github.com/acme/skills/tree/main/skills/pdf'), { owner: 'acme', repo: 'skills', ref: 'main', path: 'skills/pdf' });
  assert.deepEqual(p('https://github.com/acme/skills/blob/v2/skills/pdf/SKILL.md?plain=1'), { owner: 'acme', repo: 'skills', ref: 'v2', path: 'skills/pdf' });
  assert.deepEqual(p('https://raw.githubusercontent.com/acme/skills/main/pdf/SKILL.md'), { owner: 'acme', repo: 'skills', ref: 'main', path: 'pdf' });
  // what skills.sh shows: its page, owner/repo@skill, and the npx command (with or without -g, -y, --skill)
  const named = { owner: 'acme', repo: 'skills', path: '', skill: 'csv-tools' };
  assert.deepEqual(p('https://www.skills.sh/acme/skills/csv-tools'), named);
  assert.deepEqual(p('skills.sh/acme/skills/csv-tools/'), named);
  assert.deepEqual(p('acme/skills@csv-tools'), named);
  assert.deepEqual(p('npx skills add acme/skills@csv-tools'), named);
  assert.deepEqual(p('npx skills add acme/skills@csv-tools -g -y'), named);
  assert.deepEqual(p('npx skills add https://github.com/acme/skills --skill csv-tools'), named);
  assert.deepEqual(p('npx skills add https://github.com/acme/skills/tree/main/skills/pdf'), { owner: 'acme', repo: 'skills', ref: 'main', path: 'skills/pdf' });
  assert.deepEqual(p('https://skills.sh/acme/skills'), { owner: 'acme', repo: 'skills', path: '' });
  assert.throws(() => p('https://gitlab.com/acme/skills'), /GitHub or skills\.sh/);
  assert.throws(() => p('https://github.com/acme/skills/tree/main/a/%2F..%2F..%2Fx'), /unsafe/);
  assert.throws(() => p('not a link'), /Paste a GitHub link/);
});

test('GitHub install: one skill installs; a repository with several asks, then installs the picks', async () => {
  const zip = await zipOf({
    'acme-skills-abc123/README.md': 'repo',
    'acme-skills-abc123/skills/csv-tools/SKILL.md': '---\nname: csv-tools\ndescription: Work with CSV files\n---\nUse pandas.',
    'acme-skills-abc123/skills/csv-tools/scripts/clean.py': 'print(2)\n',
    'acme-skills-abc123/skills/slides/SKILL.md': '---\nname: slides\ndescription: Make slides\n---\nx',
  });
  const urls: string[] = [];
  const auth: (string | undefined)[] = [];
  const fetchImpl = (async (u: string, init: any) => {
    urls.push(u);
    auth.push(init?.headers?.Authorization);
    if (u.includes('/missing/')) return new Response('{}', { status: 404 });
    return new Response(zip, { status: 200, headers: { 'content-length': String(zip.length) } });
  }) as any;

  const one = (await S.installSkillFromGitHub('https://github.com/acme/skills/tree/main/skills/csv-tools', { fetchImpl, token: 'tok' })) as any;
  assert.equal(one.installed[0].name, 'csv-tools');
  assert.equal(fs.readFileSync(path.join(one.installed[0].dir, 'scripts', 'clean.py'), 'utf8'), 'print(2)\n');
  assert.equal(urls[0], 'https://api.github.com/repos/acme/skills/zipball/main');
  assert.equal(auth[0], 'Bearer tok');

  const many = (await S.installSkillFromGitHub('acme/skills', { fetchImpl })) as any;
  assert.equal(urls[1], 'https://api.github.com/repos/acme/skills/zipball');
  assert.deepEqual(many.choices.map((c: any) => c.path).sort(), ['skills/csv-tools', 'skills/slides']);
  assert.ok(!S.listSkills(null).some((s) => s.name === 'slides'), 'nothing installed before choosing');
  const picked = (await S.installSkillFromGitHub('acme/skills', { fetchImpl, pick: ['skills/slides'] })) as any;
  assert.deepEqual(picked.installed.map((s: any) => s.name), ['slides']);

  // a skill named by skills.sh installs just that one, by folder name or by its own name
  const viaSh = (await S.installSkillFromGitHub('https://www.skills.sh/acme/skills/csv-tools', { fetchImpl })) as any;
  assert.deepEqual(viaSh.installed.map((s: any) => s.name), ['csv-tools']);
  const viaCmd = (await S.installSkillFromGitHub('npx skills add acme/skills@slides', { fetchImpl })) as any;
  assert.deepEqual(viaCmd.installed.map((s: any) => s.name), ['slides']);
  await assert.rejects(S.installSkillFromGitHub('acme/skills@nope', { fetchImpl }), /no skill called “nope” in acme\/skills/);

  await assert.rejects(S.installSkillFromGitHub('https://github.com/acme/missing', { fetchImpl }), /couldn't find acme\/missing/);
  await assert.rejects(S.installSkillFromGitHub('https://github.com/acme/skills/tree/main/nope', { fetchImpl }), /no SKILL\.md in nope/);
});
