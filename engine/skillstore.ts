// Your skills: folders with a SKILL.md (instructions, with a name and description up top) and any files it uses.
// Built-in skills ship with Cruz-Vibe; yours live in ~/.cruz/skills and work in every chat and project; a project's own
// are in .cruz/skills or .claude/skills inside it. Add one from a .zip, a folder, a SKILL.md file, or write it here.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './config.ts';
import { skillsDir } from './paths.ts';
import { readZip } from './docread.ts';
import { putInTrash } from './trash.ts';

export type SkillSource = 'built-in' | 'yours' | 'project';
export type SkillEntry = { name: string; description: string; source: SkillSource; dir: string; file: string; enabled: boolean; files: number };

export const userSkillsDir = () => path.join(HOME, 'skills');

const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;

export function parseSkill(text: string, fallbackName: string): { name: string; description: string; body: string } {
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const get = (k: string) => fm?.[1].match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '');
  return { name: get('name') || fallbackName, description: get('description') || '', body: fm ? text.slice(fm[0].length) : text };
}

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

/** Every skill Cruz-Vibe can see from this folder, later sources overriding earlier ones with the same name. */
export function listSkills(projectRoot: string | null, disabled: string[] = []): SkillEntry[] {
  const roots: [string, SkillSource][] = [[skillsDir(), 'built-in'], [userSkillsDir(), 'yours']];
  if (projectRoot) roots.push([path.join(projectRoot, '.cruz', 'skills'), 'project'], [path.join(projectRoot, '.claude', 'skills'), 'project']);
  const found = new Map<string, SkillEntry>();
  for (const [root, source] of roots) {
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(root).sort();
    } catch {
      continue;
    }
    for (const d of dirs) {
      const file = path.join(root, d, 'SKILL.md');
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const s = parseSkill(text, d);
      found.set(s.name, { name: s.name, description: s.description, source, dir: path.join(root, d), file, enabled: !disabled.includes(s.name), files: countFiles(path.join(root, d)) });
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

/** Install from uploaded bytes: a .zip with a SKILL.md (at the top or in one folder), or a markdown file. */
export function installSkillFile(fileName: string, data: Buffer): SkillEntry {
  if (data.length > MAX_BYTES) throw new Error('That file is larger than 20 MB.');
  if (/\.(md|markdown|txt)$/i.test(fileName)) {
    const text = data.toString('utf8');
    const s = parseSkill(text, fileName.replace(/\.(md|markdown|txt)$/i, '').replace(/^SKILL$/i, 'my-skill'));
    if (!s.body.trim()) throw new Error('The file is empty.');
    return createSkill(s.name, s.description || `Use for: ${s.name}`, s.body);
  }
  let zip: Map<string, () => Buffer>;
  try {
    zip = readZip(data);
  } catch {
    throw new Error('Choose a .zip that contains a SKILL.md, or a SKILL.md file itself.');
  }
  const names = zipNames(zip);
  const skillMd = names.filter((n) => /(^|\/)SKILL\.md$/i.test(n)).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (!skillMd) throw new Error('The .zip has no SKILL.md.');
  if (names.length > MAX_FILES) throw new Error(`The .zip has more than ${MAX_FILES} files.`);
  return installFromZip(zip, names, skillMd.slice(0, skillMd.length - 'SKILL.md'.length), fileName.replace(/\.zip$/i, ''));
}

const zipNames = (zip: Map<string, () => Buffer>) => [...zip.keys()].filter((n) => !n.endsWith('/') && !/(^|\/)(__MACOSX|\.DS_Store)/.test(n));

/** Install the skill whose SKILL.md is at `prefix` in the zip, with every file under it. Staged, so a failure leaves nothing. */
function installFromZip(zip: Map<string, () => Buffer>, names: string[], prefix: string, fallbackName: string): SkillEntry {
  const md = names.find((n) => n.toLowerCase() === (prefix + 'SKILL.md').toLowerCase())!;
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
      const rel = n.slice(prefix.length);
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

export type GitHubSkillRef = { owner: string; repo: string; ref?: string; path: string };

/**
 * Read a GitHub link to a skill: a repository, a folder in it (…/tree/<branch>/<path>), its SKILL.md
 * (…/blob/<branch>/<path>/SKILL.md, or raw.githubusercontent.com), or plain owner/repo.
 */
export function parseGitHubSkillUrl(input: string): GitHubSkillRef {
  let t = String(input ?? '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (/^[\w.-]+\/[\w.-]+$/.test(t)) t = `https://github.com/${t}`;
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
  if (host !== 'github.com') throw new Error('Only GitHub links can be installed this way. For other places, download the skill and upload it.');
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
  const res = await f(api, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Cruz-Vibe', ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) }, signal: AbortSignal.timeout(120_000) });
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
  if (zip.has(base + 'SKILL.md')) return { installed: [installFromZip(zip, names, base, r.path.split('/').pop() || r.repo)], repo: repoName };
  const found = names
    .filter((n) => n.startsWith(base) && /\/SKILL\.md$/.test('/' + n.slice(base.length)) && !/(^|\/)(node_modules|\.git)\//.test(n))
    .map((n) => n.slice(0, -'SKILL.md'.length));
  if (!found.length) throw new Error(`There's no SKILL.md ${r.path ? `in ${r.path}` : 'in that repository'}.`);
  const choice = (prefix: string): SkillChoice => {
    const rel = prefix.slice(top.length).replace(/\/$/, '');
    const s = parseSkill(zip.get(prefix + 'SKILL.md')!().toString('utf8'), rel.split('/').pop() || r.repo);
    return { path: rel, name: s.name, description: s.description };
  };
  if (found.length === 1) return { installed: [installFromZip(zip, names, found[0], r.repo)], repo: repoName };
  if (!o.pick?.length) return { choices: found.slice(0, 200).map(choice), repo: repoName };
  const want = new Set(o.pick.map((p) => String(p).replace(/^\/+|\/+$/g, '')));
  const chosen = found.filter((pre) => want.has(pre.slice(top.length).replace(/\/$/, '')));
  if (!chosen.length) throw new Error('None of the chosen skills are in that repository.');
  return { installed: chosen.map((pre) => installFromZip(zip, names, pre, r.repo)), repo: repoName };
}

/** Install by copying a folder that has a SKILL.md. */
export function installSkillFolder(src: string): SkillEntry {
  if (!fs.existsSync(path.join(src, 'SKILL.md'))) throw new Error('That folder has no SKILL.md.');
  if (countFiles(src) > MAX_FILES) throw new Error(`The folder has more than ${MAX_FILES} files.`);
  const s = parseSkill(fs.readFileSync(path.join(src, 'SKILL.md'), 'utf8'), path.basename(src));
  const prev = existingNamed(s.name);
  const dir = prev?.dir ?? freeDir(s.name);
  // reinstalling a skill from its own folder changes nothing (removing the old copy first would delete it)
  if (prev && path.resolve(prev.dir) === path.resolve(src)) return listSkills(null).find((x) => x.dir === dir)!;
  // copy beside it first, then swap, so a failed copy never loses the skill you had
  const part = dir + '.part';
  fs.rmSync(part, { recursive: true, force: true });
  fs.cpSync(src, part, { recursive: true, filter: (f) => !/(^|[\\/])(\.git|node_modules|\.DS_Store)$/.test(f) });
  if (prev) fs.rmSync(prev.dir, { recursive: true, force: true });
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

/** "/name rest of message" → the skill's instructions and the rest; null when the message starts with no skill. */
export function expandSkillCommand(text: string, skills: { name: string; file: string }[]): { name: string; text: string } | null {
  const m = text.match(/^\/([\w.-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const s = skills.find((k) => k.name === m[1] || slug(k.name) === m[1].toLowerCase());
  if (!s) return null;
  const body = parseSkill(fs.readFileSync(s.file, 'utf8'), s.name).body.trim();
  const task = (m[2] ?? '').trim();
  return {
    name: s.name,
    text: `Use the skill "${s.name}" (its files are in ${path.dirname(s.file)}). Its instructions:\n\n<skill name="${s.name}">\n${body}\n</skill>\n\n${task ? `Task: ${task}` : 'Follow the skill now.'}`,
  };
}
