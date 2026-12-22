// Your skills: folders with a SKILL.md (instructions, with a name and description up top) and any files it uses.
// Built-in skills ship with CruzCode; yours live in ~/.cruz/skills and work in every chat and project; a project's own
// are in .cruz/skills or .claude/skills inside it. Add one from a .zip, a folder, a SKILL.md file, or write it here.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { HOME } from './config.ts';
import { skillsDir } from './paths.ts';
import { readZip } from './docread.ts';
import { putInTrash } from './trash.ts';
import { splitFrontmatter, skillMeta, renderSkillBody, skillMessage } from './skillformat.ts';
import type { SkillMeta, RenderEnv } from './skillformat.ts';

export type SkillSource = 'built-in' | 'yours' | 'project' | 'claude' | 'command';
export type SkillEntry = {
  name: string;
  description: string;
  source: SkillSource;
  dir: string;
  file: string;
  enabled: boolean;
  files: number;
  whenToUse?: string;
  argumentHint?: string;
  argNames: string[];
  modelInvocable: boolean;
  userInvocable: boolean;
  allowedTools: string[];
  fork: boolean;
};

export const userSkillsDir = () => path.join(HOME, 'skills');
/** Claude Code's personal skills and commands: used as they are, so skills you have for Claude work here too. */
export const claudeHome = () => process.env.CRUZ_CLAUDE_HOME || path.join(os.homedir(), '.claude');

const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;

export function parseSkill(text: string, fallbackName: string): { name: string; description: string; body: string; meta: SkillMeta } {
  const { data, body } = splitFrontmatter(text);
  const meta = skillMeta(data);
  return { name: meta.name || fallbackName, description: meta.description || firstLine(body), body, meta };
}

/** A skill with no description is described by the first line of its text, as Claude does. */
const firstLine = (body: string) => body.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, 200) ?? '';

export function skillMarkdown(name: string, description: string, body: string): string {
  const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
  return `---\nname: ${oneLine(name)}\ndescription: ${oneLine(description)}\n---\n\n${body.trim()}\n`;
}

/** A folder name from a skill name: lowercase letters, digits and dashes. */
export function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'skill';
}

function countFiles(dir: string): number {
  let n = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name));
      else n++;
    }
  };
  try {
    walk(dir);
  } catch {}
  return n;
}

/** The SKILL.md in a folder, whatever its case (claude.ai's guide writes skill.md). */
function skillFileIn(dir: string): string | null {
  try {
    const f = fs.readdirSync(dir).find((n) => n.toLowerCase() === 'skill.md');
    return f ? path.join(dir, f) : null;
  } catch {
    return null;
  }
}

function entryFrom(file: string, dir: string, fallback: string, source: SkillSource, disabled: string[]): SkillEntry | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const s = parseSkill(text, fallback);
  const m = s.meta;
  return {
    name: s.name,
    description: s.description,
    source,
    dir,
    file,
    enabled: !disabled.includes(s.name),
    files: source === 'command' ? 1 : countFiles(dir),
    whenToUse: m.whenToUse,
    argumentHint: m.argumentHint,
    argNames: m.argNames,
    // a legacy command is something you run; the model only picks it up when it says what it's for
    modelInvocable: m.modelInvocable && (source !== 'command' || !!m.description),
    userInvocable: m.userInvocable,
    allowedTools: m.allowedTools,
    fork: m.fork,
  };
}

/**
 * Every skill CruzCode can see from this folder. Later sources override earlier ones with the same name, in
 * Claude's order (personal over project), and a skill always wins over a legacy command of the same name:
 * commands (.claude/commands, .cruz/commands), built-in, the project's .claude/skills and .cruz/skills, your
 * Claude skills (~/.claude/skills), then yours (~/.cruzcode/skills).
 */
export function listSkills(projectRoot: string | null, disabled: string[] = []): SkillEntry[] {
  const found = new Map<string, SkillEntry>();
  const commandDirs = [path.join(claudeHome(), 'commands'), path.join(HOME, 'commands')];
  if (projectRoot) commandDirs.push(path.join(projectRoot, '.claude', 'commands'), path.join(projectRoot, '.cruz', 'commands'));
  for (const d of commandDirs) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(d).filter((n) => /\.md$/i.test(n)).sort();
    } catch {
      continue;
    }
    for (const n of names) {
      const e = entryFrom(path.join(d, n), d, n.replace(/\.md$/i, ''), 'command', disabled);
      if (e) found.set(e.name, e);
    }
  }
  const roots: [string, SkillSource][] = [[skillsDir(), 'built-in']];
  if (projectRoot) roots.push([path.join(projectRoot, '.claude', 'skills'), 'project'], [path.join(projectRoot, '.cruz', 'skills'), 'project']);
  roots.push([path.join(claudeHome(), 'skills'), 'claude'], [userSkillsDir(), 'yours']);
  for (const [root, source] of roots) {
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root).filter((d) => !d.startsWith('.') && !d.endsWith('.part')).sort();
    } catch {
      continue;
    }
    for (const d of dirs) {
      const dir = path.join(root, d);
      const file = skillFileIn(dir);
      if (!file) continue;
      const e = entryFrom(file, dir, d, source, disabled);
      if (e) found.set(e.name, e);
    }
  }
  return [...found.values()];
}

function freeDir(name: string): string {
  const base = slug(name);
  let dir = path.join(userSkillsDir(), base);
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(userSkillsDir(), `${base}-${n}`);
  return dir;
}

function existingNamed(name: string): SkillEntry | undefined {
  return listSkills(null).find((s) => s.name === name && s.source === 'yours');
}

/** Write a skill you typed in the app. Replaces your skill of the same name. */
export function createSkill(name: string, description: string, body: string): SkillEntry {
  name = name.trim();
  if (!name) throw new Error('Give the skill a name.');
  if (!description.trim()) throw new Error('Describe when the skill should be used: the model reads this to decide.');
  if (!body.trim()) throw new Error('Write the skill’s instructions.');
  const prev = existingNamed(name);
  const dir = prev?.dir ?? freeDir(name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), skillMarkdown(name, description, body));
  return listSkills(null).find((s) => s.dir === dir)!;
}

/** Install from uploaded bytes: a .zip or .skill (one skill, or several in folders), or a SKILL.md / markdown file. */
export function installSkillFile(fileName: string, data: Buffer): SkillEntry {
  return installSkillFiles(fileName, data)[0];
}

/** Like installSkillFile, returning every skill the file held (a zip of a plugin or a skills repository has several). */
export function installSkillFiles(fileName: string, data: Buffer): SkillEntry[] {
  if (data.length > MAX_BYTES * 4) throw new Error('That file is larger than 80 MB.');
  if (/\.(md|markdown|txt)$/i.test(fileName)) {
    const text = data.toString('utf8');
    const s = parseSkill(text, fileName.replace(/\.(md|markdown|txt)$/i, '').replace(/^SKILL$/i, 'my-skill'));
    if (!s.body.trim()) throw new Error('The file is empty.');
    // keep the frontmatter exactly as written (arguments, allowed-tools…), adding only what is missing
    const hasFm = /^\uFEFF?---[ \t]*\r?\n/.test(text);
    const md = hasFm && s.meta.name && s.meta.description ? text : skillMarkdown(s.name, s.description || `Use for: ${s.name}`, s.body);
    const prev = existingNamed(s.name);
    const dir = prev?.dir ?? freeDir(s.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), md);
    return [listSkills(null).find((x) => x.dir === dir)!];
  }
  let zip: Map<string, () => Buffer>;
  try {
    zip = readZip(data);
  } catch {
    throw new Error('Choose a .zip or .skill file that contains a SKILL.md, or a SKILL.md file itself.');
  }
  const names = zipNames(zip);
  if (names.length > MAX_FILES * 4) throw new Error(`The file has more than ${MAX_FILES * 4} files.`);
  const prefixes = skillPrefixes(names);
  if (!prefixes.length) throw new Error('The file has no SKILL.md.');
  const base = fileName.replace(/\.(zip|skill)$/i, '');
  return prefixes.map((pre) => installFromZip(zip, names, pre, base));
}

/** The folders in a zip that hold a skill (a SKILL.md), outermost first; a skill's own subfolders aren't skills. */
function skillPrefixes(names: string[]): string[] {
  const all = names
    .filter((n) => /(^|\/)skill\.md$/i.test(n) && !/(^|\/)(node_modules|\.git)\//.test(n))
    .map((n) => n.slice(0, n.length - 'SKILL.md'.length))
    .sort((a, b) => a.split('/').length - b.split('/').length);
  const out: string[] = [];
  for (const p of all) if (!out.some((o) => p.startsWith(o))) out.push(p);
  return out;
}

const zipNames = (zip: Map<string, () => Buffer>) => [...zip.keys()].filter((n) => !n.endsWith('/') && !/(^|\/)(__MACOSX|\.DS_Store)/.test(n));

/** Install the skill whose SKILL.md is at `prefix` in the zip, with every file under it. Staged, so a failure leaves nothing. */
function installFromZip(zip: Map<string, () => Buffer>, names: string[], prefix: string, fallbackName: string): SkillEntry {
  const md = names.find((n) => n.toLowerCase() === (prefix + 'SKILL.md').toLowerCase())!;
  const mdRel = md.slice(prefix.length);
  const s = parseSkill(zip.get(md)!().toString('utf8'), prefix.replace(/\/$/, '').split('/').pop() || fallbackName);
  const mine = names.filter((n) => n.startsWith(prefix));
  if (mine.length > MAX_FILES) throw new Error(`The skill has more than ${MAX_FILES} files.`);
  const prev = existingNamed(s.name);
  const dir = freeDir(s.name);
  const tmp = `${dir}.part`;
  fs.rmSync(tmp, { recursive: true, force: true });
  let total = 0;
  try {
    for (const n of mine) {
      const rel = n.slice(prefix.length) === mdRel ? 'SKILL.md' : n.slice(prefix.length);
      const dest = path.resolve(tmp, rel);
      if (!dest.startsWith(path.resolve(tmp) + path.sep)) throw new Error(`The .zip has an unsafe path: ${n}`);
      const bytes = zip.get(n)!();
      total += bytes.length;
      if (total > MAX_BYTES * 3) throw new Error('The skill is too large once unpacked.');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bytes);
    }
    if (prev) fs.rmSync(prev.dir, { recursive: true, force: true });
    fs.renameSync(tmp, prev ? prev.dir : dir);
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return listSkills(null).find((x) => x.dir === (prev ? prev.dir : dir))!;
}

// ---------- from GitHub ----------

/** skill: a skill named by skills.sh (owner/repo@skill, or skills.sh/owner/repo/skill), found by name in the repository */
export type GitHubSkillRef = { owner: string; repo: string; ref?: string; path: string; skill?: string };

/**
 * Read a GitHub link to a skill: a repository, a folder in it (…/tree/<branch>/<path>), its SKILL.md
 * (…/blob/<branch>/<path>/SKILL.md, or raw.githubusercontent.com), or plain owner/repo. Also what skills.sh shows:
 * its page (skills.sh/owner/repo/skill), owner/repo@skill, and the whole `npx skills add …` command.
 */
export function parseGitHubSkillUrl(input: string): GitHubSkillRef {
  let t = String(input ?? '').trim();
  // the command skills.sh shows: npx skills add <what> [flags]
  const cmd = t.match(/^(?:npx|pnpm dlx|bunx|yarn dlx)\s+(?:-y\s+)?skills(?:@\S+)?\s+(?:add|install|i)\s+(\S+)(?:[\s\S]*?(?:--skill|-s)\s+(\S+))?/i);
  if (cmd) t = cmd[2] && !cmd[1].includes('@') ? `${cmd[1]}@${cmd[2]}` : cmd[1];
  t = t.replace(/^['"]|['"]$/g, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  const at = t.match(/^(?:https?:\/\/(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+)@([\w.:-]+)$/i);
  if (at) return { owner: at[1], repo: at[2].replace(/\.git$/, ''), path: '', skill: at[3] };
  if (/^[\w.-]+\/[\w.-]+$/.test(t)) t = `https://github.com/${t}`;
  if (/^(www\.)?skills\.sh\//i.test(t)) t = `https://${t}`;
  if (/^(github\.com|raw\.githubusercontent\.com)\//i.test(t)) t = `https://${t}`;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    throw new Error('Paste a GitHub link, like https://github.com/owner/repo or a folder in it.');
  }
  const seg = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const clean = (p: string[]) => {
    if (p.some((x) => x === '..' || x === '.' || /[\\/\0]/.test(x))) throw new Error('That link has an unsafe path.');
    if (p.length && /^SKILL\.md$/i.test(p[p.length - 1])) p = p.slice(0, -1);
    return p.join('/');
  };
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Paste a GitHub link.');
  if (host === 'raw.githubusercontent.com') {
    if (seg.length < 3) throw new Error('That raw GitHub link is incomplete.');
    return { owner: seg[0], repo: seg[1], ref: seg[2], path: clean(seg.slice(3)) };
  }
  if (host === 'skills.sh') {
    // skills.sh/<owner>/<repo>/<skill>: the skill lives in that GitHub repository
    if (seg.length < 2 || !/^[\w.-]+$/.test(seg[0]) || !/^[\w.-]+$/.test(seg[1])) throw new Error('Open the skill\'s own page on skills.sh and paste that link.');
    return { owner: seg[0], repo: seg[1], path: '', ...(seg[2] ? { skill: seg[2] } : {}) };
  }
  if (host !== 'github.com') throw new Error('Paste a link to the skill on GitHub or skills.sh. For skills from other places, download them and use Upload.');
  if (seg.length < 2) throw new Error('Link to a repository, like https://github.com/owner/repo.');
  const [owner, repoRaw, kind, ref, ...rest] = seg;
  const repo = repoRaw.replace(/\.git$/, '');
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) throw new Error('That isn\'t a GitHub repository link.');
  if (!kind) return { owner, repo, path: '' };
  if ((kind === 'tree' || kind === 'blob') && ref) return { owner, repo, ref, path: clean(rest) };
  throw new Error('Link to the repository, or to a folder or SKILL.md in it.');
}

export type SkillChoice = { path: string; name: string; description: string };

/**
 * Install skills from a GitHub link. The repository is downloaded once (as a zip, through the GitHub API, with your
 * GitHub token when connected so private repositories work). A link to one skill installs it. A link that holds
 * several returns `choices`; call again with `pick` (their paths) to install those.
 */
export async function installSkillFromGitHub(
  url: string,
  o: { token?: string; pick?: string[]; fetchImpl?: typeof fetch } = {},
): Promise<{ installed: SkillEntry[]; repo: string } | { choices: SkillChoice[]; repo: string }> {
  const r = parseGitHubSkillUrl(url);
  const f = o.fetchImpl ?? fetch;
  const api = `https://api.github.com/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}/zipball${r.ref ? '/' + r.ref.split('/').map(encodeURIComponent).join('/') : ''}`;
  const res = await f(api, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CruzCode', ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) }, signal: AbortSignal.timeout(120_000) });
  if (res.status === 404) throw new Error(`GitHub couldn't find ${r.owner}/${r.repo}${r.ref ? ` at ${r.ref}` : ''}. Check the link${o.token ? '' : ', or connect GitHub in Settings → GitHub if the repository is private'}.`);
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is limiting downloads right now. Try again in a while, or connect GitHub in Settings → GitHub.');
  if (!res.ok) throw new Error(`GitHub: ${res.status} ${res.statusText}`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > 80 * 1024 * 1024) throw new Error('That repository is too large to install as a skill (over 80 MB). Link to the skill\'s folder in a smaller repository, or download it.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 80 * 1024 * 1024) throw new Error('That repository is too large to install as a skill (over 80 MB).');
  let zip: Map<string, () => Buffer>;
  try {
    zip = readZip(buf);
  } catch {
    throw new Error('GitHub sent something that isn\'t a zip.');
  }
  const names = zipNames(zip);
  const top = names[0]?.split('/')[0] + '/'; // GitHub puts everything in one owner-repo-sha/ folder
  const base = top + (r.path ? r.path + '/' : '');
  const repoName = `${r.owner}/${r.repo}`;
  if (names.some((n) => n.toLowerCase() === (base + 'skill.md').toLowerCase())) return { installed: [installFromZip(zip, names, base, r.path.split('/').pop() || r.repo)], repo: repoName };
  // every skill under the link: plain skills repositories, Claude plugins (skills/<name>/SKILL.md) and
  // plugin marketplaces (plugins/<plugin>/skills/<name>/SKILL.md) alike
  const found = skillPrefixes(names.filter((n) => n.startsWith(base)));
  if (!found.length) throw new Error(`There's no SKILL.md ${r.path ? `in ${r.path}` : 'in that repository'}.`);
  const choice = (prefix: string): SkillChoice => {
    const rel = prefix.slice(top.length).replace(/\/$/, '');
    const md = names.find((n) => n.toLowerCase() === (prefix + 'skill.md').toLowerCase())!;
    const s = parseSkill(zip.get(md)!().toString('utf8'), rel.split('/').pop() || r.repo);
    return { path: rel, name: s.name, description: s.description };
  };
  if (r.skill) {
    // named by skills.sh: the skill whose folder or name matches
    const want = r.skill.toLowerCase();
    const hit = found.find((pre) => pre.replace(/\/$/, '').split('/').pop()!.toLowerCase() === want) ?? found.find((pre) => choice(pre).name.toLowerCase() === want);
    if (!hit) throw new Error(`There's no skill called “${r.skill}” in ${repoName}.`);
    return { installed: [installFromZip(zip, names, hit, r.repo)], repo: repoName };
  }
  if (found.length === 1) return { installed: [installFromZip(zip, names, found[0], r.repo)], repo: repoName };
  if (!o.pick?.length) return { choices: found.slice(0, 200).map(choice), repo: repoName };
  const want = new Set(o.pick.map((p) => String(p).replace(/^\/+|\/+$/g, '')));
  const chosen = found.filter((pre) => want.has(pre.slice(top.length).replace(/\/$/, '')));
  if (!chosen.length) throw new Error('None of the chosen skills are in that repository.');
  return { installed: chosen.map((pre) => installFromZip(zip, names, pre, r.repo)), repo: repoName };
}

/** Install by copying a folder that has a SKILL.md. */
export function installSkillFolder(src: string): SkillEntry {
  const md = skillFileIn(src);
  if (!md) throw new Error('That folder has no SKILL.md.');
  if (countFiles(src) > MAX_FILES) throw new Error(`The folder has more than ${MAX_FILES} files.`);
  const s = parseSkill(fs.readFileSync(md, 'utf8'), path.basename(src));
  const prev = existingNamed(s.name);
  const dir = prev?.dir ?? freeDir(s.name);
  // reinstalling a skill from its own folder changes nothing (removing the old copy first would delete it)
  if (prev && path.resolve(prev.dir) === path.resolve(src)) return listSkills(null).find((x) => x.dir === dir)!;
  // copy beside it first, then swap, so a failed copy never loses the skill you had
  const part = dir + '.part';
  fs.rmSync(part, { recursive: true, force: true });
  fs.cpSync(src, part, { recursive: true, filter: (f) => !/(^|[\\/])(\.git|node_modules|\.DS_Store)$/.test(f) });
  if (prev) fs.rmSync(prev.dir, { recursive: true, force: true });
  // claude.ai's guide names the file skill.md; installed skills always use SKILL.md
  const copied = skillFileIn(part);
  if (copied && path.basename(copied) !== 'SKILL.md') fs.renameSync(copied, path.join(part, 'SKILL.md'));
  fs.renameSync(part, dir);
  return listSkills(null).find((x) => x.dir === dir)!;
}

/** Only your own skills can be changed or removed here; built-in and project skills are read-only. */
function own(name: string): SkillEntry {
  const s = existingNamed(name);
  if (!s) throw new Error(`"${name}" isn't one of your skills (built-in and project skills can only be turned off).`);
  return s;
}

export function readSkill(name: string, projectRoot: string | null): { entry: SkillEntry; text: string } {
  const entry = listSkills(projectRoot).find((s) => s.name === name);
  if (!entry) throw new Error(`No skill named "${name}".`);
  return { entry, text: fs.readFileSync(entry.file, 'utf8') };
}

export function updateSkill(name: string, text: string): SkillEntry {
  const s = own(name);
  const parsed = parseSkill(text, name);
  if (!parsed.body.trim()) throw new Error('The skill has no instructions.');
  fs.writeFileSync(s.file, text.endsWith('\n') ? text : text + '\n');
  return listSkills(null).find((x) => x.dir === s.dir)!;
}

/** Moves one of your skills to Recently Deleted (restorable for 7 days). */
export function deleteSkill(name: string) {
  const s = own(name);
  return putInTrash('skill', s.name, { move: [s.dir] });
}

/** "/name args" (or "/plugin:name args") → the skill loaded with those arguments; null when no skill has that name or
 *  it can't be run by hand (user-invocable: false). */
export function expandSkillCommand(
  text: string,
  skills: { name: string; file: string; argNames?: string[]; userInvocable?: boolean; allowedTools?: string[]; noShell?: boolean }[],
  env: Omit<RenderEnv, 'dir' | 'args' | 'argNames'> = {},
): { name: string; text: string; allowedTools: string[] } | null {
  const m = text.match(/^\/([\w.:-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const want = m[1].replace(/^[\w.-]+:/, ''); // a plugin's skills are run as /plugin:skill
  const s = skills.find((k) => k.userInvocable !== false && (k.name === m[1] || k.name === want || slug(k.name) === want.toLowerCase()));
  if (!s) return null;
  const args = (m[2] ?? '').trim();
  return { name: s.name, text: loadSkillText(s, args, s.noShell ? { ...env, run: undefined } : env) + (args ? '' : '\n\nFollow the skill now.'), allowedTools: s.allowedTools ?? [] };
}

/** Run one of a skill's !`command` lines (in the user's shell, 60 s at most) and return its output. */
export function runSkillCommand(command: string, cwd: string): { ok: boolean; out: string } {
  const win = process.platform === 'win32';
  const r = spawnSync(win ? 'powershell.exe' : process.env.SHELL || '/bin/bash', win ? ['-NoProfile', '-Command', command] : ['-c', command], { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ? (r.stdout ? '\n' : '') + r.stderr : ''}`.slice(0, 40_000);
  return { ok: !r.error && r.status === 0, out: r.error ? String(r.error.message) : out };
}

/** The text a skill puts in front of the model: arguments filled in, commands run, its folder named. */
export function loadSkillText(entry: { name: string; file: string; argNames?: string[] }, args: string, env: Omit<RenderEnv, 'dir' | 'args' | 'argNames'> = {}): string {
  const { body } = splitFrontmatter(fs.readFileSync(entry.file, 'utf8'));
  const dir = path.dirname(entry.file);
  const rendered = renderSkillBody(body, { ...env, dir, args, argNames: entry.argNames ?? [] });
  return skillMessage(entry.name, dir, rendered);
}
