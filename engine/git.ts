// Git for Project mode: status, diffs, staging, commits, branches, merges, remotes, push/pull/fetch and clone,
// with the system's git. GitHub sign-in uses the user's own token (pasted, or taken from the gh CLI). It is kept
// in ~/.cruz/config.json and only ever sent to github.com: to the GitHub API, and to git through a credential
// helper that reads it from the environment, so it never appears in a URL, a command line or .git/config.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { widenPath, hasTool } from './installer.ts';
import { readingGit } from './gitsafe.ts';
import { putInTrash, sealTrash, onTrash } from './trash.ts';

export type GitHubAuth = { token?: string; login?: string; name?: string; avatar?: string };
export type GitResult = { ok: boolean; code: number; out: string; err: string };

const GH_API = 'https://api.github.com';
const isGitHub = (url: string) => /^(https:\/\/|git@|ssh:\/\/git@)(www\.)?github\.com[/:]/i.test(url.trim());

export function gitAvailable(): boolean {
  return hasTool('git');
}

/** The GitHub CLI is installed (signed in or not). */
export const ghInstalled = (): boolean => hasTool('gh');

/** Runs git in `cwd`. With a GitHub token, HTTPS auth to github.com uses it (and nothing else does). */
export function git(cwd: string, args: string[], o: { token?: string; input?: string; timeoutMs?: number } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const pre: string[] = ['-c', 'core.quotepath=off', '-c', 'color.ui=false', '-c', 'core.fsmonitor=false'];
    // the repository's own settings can name programs to run: not for the app's own look at it
    const look = readingGit(cwd, args);
    args = look.args;
    const env: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', LC_ALL: 'C', ...look.env };
    if (o.token) {
      // a helper only for github.com; the token comes from the environment, not argv
      pre.push('-c', 'credential.https://github.com.helper=', '-c', `credential.https://github.com.helper=!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$CRUZ_GH_TOKEN"; }; f`);
      env.CRUZ_GH_TOKEN = o.token;
      // no hooks while the token is in the environment: a repository's own hook could read it
      pre.push('-c', `core.hooksPath=${path.join(os.tmpdir(), 'cruzcode-no-hooks')}`);
    }
    const child = spawn('git', [...pre, ...args], { cwd, env });
    let out = '';
    let err = '';
    child.stdout.on('data', (b) => (out += b));
    child.stderr.on('data', (b) => (err += b));
    const timer = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs ?? 120_000);
    if (o.input !== undefined) child.stdin.end(o.input);
    else child.stdin.end();
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code: code ?? -1, out, err: err.replace(/x-access-token:[^@\s]+@/g, '') });
    });
    child.on('error', (e) => resolve({ ok: false, code: -1, out: '', err: e.message }));
  });
}

const must = async (cwd: string, args: string[], o: Parameters<typeof git>[2] = {}) => {
  const r = await git(cwd, args, o);
  if (!r.ok) throw new Error((r.err || r.out).trim() || `git ${args[0]} failed`);
  return r.out;
};

export type FileStatus = { path: string; orig?: string; index: string; work: string; staged: boolean; unstaged: boolean; untracked: boolean; conflicted: boolean };
export type Status = {
  repo: boolean;
  gitMissing?: boolean;
  root?: string;
  branch?: string;
  detached?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  files: FileStatus[];
  remotes: { name: string; url: string; github: boolean }[];
  merging?: boolean;
  lastCommit?: { hash: string; subject: string };
};

export async function status(cwd: string): Promise<Status> {
  if (!gitAvailable()) return { repo: false, gitMissing: true, files: [], remotes: [] };
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { repo: false, files: [], remotes: [] };
  const root = top.out.trim();
  const st = await must(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  const s: Status = { repo: true, root, files: [], remotes: [] };
  const parts = st.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const l = parts[i];
    if (!l) continue;
    if (l.startsWith('# branch.head ')) {
      const h = l.slice(14);
      s.detached = h === '(detached)';
      s.branch = s.detached ? undefined : h;
    } else if (l.startsWith('# branch.upstream ')) s.upstream = l.slice(18);
    else if (l.startsWith('# branch.ab ')) {
      const m = l.match(/\+(\d+) -(\d+)/);
      if (m) (s.ahead = Number(m[1])), (s.behind = Number(m[2]));
    } else if (l[0] === '1' || l[0] === '2') {
      const f = l.split(' ');
      const xy = f[1];
      const p = l[0] === '1' ? f.slice(8).join(' ') : f.slice(9).join(' ');
      const orig = l[0] === '2' ? parts[++i] : undefined;
      s.files.push({ path: p, orig, index: xy[0], work: xy[1], staged: xy[0] !== '.', unstaged: xy[1] !== '.', untracked: false, conflicted: false });
    } else if (l[0] === 'u') {
      const f = l.split(' ');
      s.files.push({ path: f.slice(10).join(' '), index: 'U', work: 'U', staged: false, unstaged: true, untracked: false, conflicted: true });
    } else if (l[0] === '?') s.files.push({ path: l.slice(2), index: '?', work: '?', staged: false, unstaged: true, untracked: true, conflicted: false });
  }
  const rem = await git(root, ['remote', '-v']);
  for (const l of rem.out.split('\n')) {
    const m = l.match(/^(\S+)\s+(\S+)\s+\(fetch\)/);
    if (m) s.remotes.push({ name: m[1], url: m[2].replace(/\/\/[^@/]+@/, '//'), github: isGitHub(m[2]) });
  }
  s.merging = fs.existsSync(path.join(root, '.git', 'MERGE_HEAD'));
  const last = await git(root, ['log', '-1', '--format=%h%x00%s']);
  if (last.ok && last.out.trim()) {
    const [hash, subject] = last.out.trim().split('\0');
    s.lastCommit = { hash, subject };
  }
  return s;
}

export async function diff(root: string, file: string, staged: boolean): Promise<string> {
  const st = await status(root);
  const f = st.files.find((x) => x.path === file);
  if (f?.untracked) {
    const abs = path.join(root, file);
    const r = await git(root, ['diff', '--no-index', '--', '/dev/null', abs]);
    return r.out.replace(abs, file);
  }
  return (await git(root, ['diff', ...(staged ? ['--cached'] : []), '--', file])).out;
}

export type Branch = { name: string; current: boolean; remote: boolean; upstream?: string; track?: string; subject: string; date: string };
export async function branches(root: string): Promise<Branch[]> {
  const out = await must(root, ['for-each-ref', '--sort=-committerdate', '--format=%(HEAD)%00%(refname)%00%(upstream:short)%00%(upstream:track)%00%(subject)%00%(committerdate:relative)', 'refs/heads', 'refs/remotes']);
  const list: Branch[] = [];
  for (const l of out.split('\n')) {
    if (!l) continue;
    const [head, ref, upstream, track, subject, date] = l.split('\0');
    if (ref.endsWith('/HEAD')) continue;
    const remote = ref.startsWith('refs/remotes/');
    list.push({ name: ref.replace(/^refs\/(heads|remotes)\//, ''), current: head === '*', remote, upstream: upstream || undefined, track: track || undefined, subject, date });
  }
  return list;
}

export async function log(root: string, n = 50) {
  const r = await git(root, ['log', `-${n}`, '--format=%h%x00%an%x00%ar%x00%s%x00%D']);
  if (!r.ok) return [];
  return r.out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, author, date, subject, refs] = l.split('\0');
      return { hash, author, date, subject, refs };
    });
}

/** A remote's name, never something git would read as an option (like --upload-pack=…). */
const safeRemote = (name: unknown, fallback = 'origin'): string => {
  const n = String(name ?? '').trim() || fallback;
  if (!/^\w[\w.-]*$/.test(n)) throw new Error('Not a valid remote name');
  return n;
};

const safeRef = (name: string) => {
  const n = String(name ?? '').trim();
  if (!n || n.startsWith('-') || /[\s~^:?*\[\\]|\.\.|@\{|\/\/|\.lock$|\/$/.test(n)) throw new Error(`Not a valid branch name: ${n || '(empty)'}`);
  return n;
};
const safePaths = (paths: unknown): string[] => {
  const list = (Array.isArray(paths) ? paths : [paths]).map(String).filter(Boolean);
  if (!list.length) throw new Error('No files given');
  return list;
};

/** Every git action the panel can take. */
/** `-c user.name=… -c user.email=…` when git has no identity set: commits, merges, pulls and stashes all need one. */
async function identity(root: string, b: any): Promise<string[]> {
  const name = (await git(root, ['config', 'user.name'])).out.trim();
  const email = (await git(root, ['config', 'user.email'])).out.trim();
  const id: string[] = [];
  if (!name) id.push('-c', `user.name=${b?.authorName || 'CruzCode user'}`);
  if (!email) id.push('-c', `user.email=${b?.authorEmail || 'cruz@localhost'}`);
  return id;
}

export async function action(root: string, a: string, b: any, token?: string): Promise<any> {
  const remoteToken = async (remote?: string) => {
    if (!token) return undefined;
    const url = (await git(root, ['remote', 'get-url', remote || 'origin'])).out.trim();
    return isGitHub(url) || !url ? token : undefined;
  };
  switch (a) {
    case 'init': {
      await must(root, ['init', '-b', String(b.branch || 'main')]);
      if (!fs.existsSync(path.join(root, '.gitignore')))
        fs.writeFileSync(path.join(root, '.gitignore'), ['node_modules/', 'dist/', 'build/', '.DS_Store', '*.log', '.env', '.env.*', '__pycache__/', '.venv/', 'target/', '.build/', ''].join('\n'));
      return { ok: true };
    }
    case 'stage':
      await must(root, ['add', '-A', '--', ...(b.all ? ['.'] : safePaths(b.paths))]);
      return { ok: true };
    case 'unstage': {
      const head = await git(root, ['rev-parse', '--verify', 'HEAD']);
      if (head.ok) await must(root, ['restore', '--staged', '--', ...(b.all ? ['.'] : safePaths(b.paths))]);
      else await must(root, ['rm', '-r', '--cached', '-q', '--', ...(b.all ? ['.'] : safePaths(b.paths))]);
      return { ok: true };
    }
    case 'discard': {
      const st = await status(root);
      const files = (b.all ? st.files.map((f) => f.path) : safePaths(b.paths)).map((p) => st.files.find((x) => x.path === p)).filter((f): f is FileStatus => !!f);
      if (!files.length) return { ok: true };
      // hold what is about to be lost for 7 days: new files move out; changed files are snapshotted before git reverts them
      const item = putInTrash('files', files.length === 1 ? files[0].path : `${files.length} files`, {
        move: files.filter((f) => f.untracked).map((f) => path.join(root, f.path)),
        copy: files.filter((f) => !f.untracked).map((f) => path.join(root, f.path)),
        meta: { root, paths: files.map((f) => f.path) },
        detail: path.basename(root),
      });
      for (const f of files) {
        if (f.untracked) fs.rmSync(path.join(root, f.path), { recursive: true, force: true });
        else await must(root, ['checkout', 'HEAD', '--', f.path]).catch(() => must(root, ['restore', '--staged', '--worktree', '--', f.path]));
      }
      sealTrash(item);
      return { ok: true, trashed: item.id };
    }
    case 'commit': {
      const msg = String(b.message ?? '').trim();
      if (!msg) throw new Error('Write a commit message first.');
      const st = await status(root);
      if (b.all || !st.files.some((f) => f.staged)) await must(root, ['add', '-A']);
      const id = await identity(root, b);
      await must(root, [...id, 'commit', '-F', '-', ...(b.amend ? ['--amend'] : [])], { input: msg });
      return { ok: true, commit: (await git(root, ['log', '-1', '--format=%h %s'])).out.trim() };
    }
    case 'branches':
      return { branches: await branches(root) };
    case 'log':
      return { log: await log(root, Math.min(500, Math.max(1, Math.floor(Number(b.n)) || 50))) };
    case 'diff':
      return { diff: await diff(root, String(b.path), !!b.staged) };
    case 'checkout': {
      const name = safeRef(b.branch);
      if (b.create) await must(root, ['switch', '-c', name, ...(b.from ? [safeRef(b.from)] : [])]);
      else if (b.remote) await must(root, ['switch', '--track', name]);
      else await must(root, ['switch', name]);
      return { ok: true };
    }
    case 'merge': {
      const r = await git(root, [...(await identity(root, b)), 'merge', '--no-edit', safeRef(b.branch)]);
      if (!r.ok) {
        const st = await status(root);
        if (st.files.some((f) => f.conflicted)) return { ok: false, conflicts: st.files.filter((f) => f.conflicted).map((f) => f.path), message: 'Merge conflicts: resolve them (or ask CruzCode to), then commit. Or abort the merge.' };
        throw new Error((r.err || r.out).trim());
      }
      return { ok: true, out: r.out.trim() };
    }
    case 'merge-abort':
      await must(root, ['merge', '--abort']);
      return { ok: true };
    case 'delete-branch': {
      const name = safeRef(b.branch);
      const sha = (await must(root, ['rev-parse', '--verify', `refs/heads/${name}`])).trim();
      await must(root, ['branch', b.force ? '-D' : '-d', name]);
      const item = putInTrash('branch', name, { meta: { root, branch: name, sha }, detail: path.basename(root) });
      // a hidden ref keeps the branch's commits from being cleaned up by git while it waits in Recently Deleted
      await git(root, ['update-ref', `refs/cruzcode-trash/${item.id}`, sha]);
      return { ok: true, trashed: item.id };
    }
    case 'rename-branch':
      await must(root, ['branch', '-m', safeRef(b.from), safeRef(b.to)]);
      return { ok: true };
    case 'fetch':
      await must(root, ['fetch', '--all', '--prune'], { token, timeoutMs: 180_000 });
      return { ok: true };
    case 'pull': {
      const st = await status(root);
      const args = st.upstream ? ['pull', b.rebase ? '--rebase' : '--no-rebase'] : ['pull', b.rebase ? '--rebase' : '--no-rebase', '--', safeRemote(b.remote), safeRef(st.branch ?? 'main')];
      const r = await git(root, [...(await identity(root, b)), ...args], { token: await remoteToken(b.remote ? safeRemote(b.remote) : undefined), timeoutMs: 180_000 });
      if (!r.ok) throw new Error((r.err || r.out).trim());
      return { ok: true, out: (r.out + r.err).trim() };
    }
    case 'push': {
      const st = await status(root);
      if (!st.branch) throw new Error('Not on a branch (detached HEAD): create or switch to a branch first.');
      const remote = safeRemote(b.remote || st.upstream?.split('/')[0]);
      const args = ['push', ...(b.force ? ['--force-with-lease'] : []), ...(st.upstream ? [] : ['-u', '--', remote, st.branch])];
      const r = await git(root, args, { token: await remoteToken(remote), timeoutMs: 300_000 });
      if (!r.ok) {
        const e = (r.err || r.out).trim();
        if (/could not read Username|Authentication failed|403|terminal prompts disabled/i.test(e)) throw new Error(`${e}\n\nConnect GitHub in Settings → GitHub (or the Git panel) so CruzCode can push for you.`);
        if (/rejected|fetch first|non-fast-forward/i.test(e)) throw new Error(`${e}\n\nThe remote has commits you don't have: pull first, then push.`);
        throw new Error(e);
      }
      return { ok: true, out: (r.out + r.err).trim() };
    }
    case 'remote-add': {
      const name = safeRemote(b.name);
      const url = String(b.url ?? '').trim();
      if (!/^(https?:\/\/|git@|ssh:\/\/)/.test(url)) throw new Error('Use an https:// or git@ address');
      const has = (await git(root, ['remote'])).out.split('\n').includes(name);
      await must(root, ['remote', has ? 'set-url' : 'add', name, url.replace(/\/\/[^@/]+@/, '//')]);
      return { ok: true };
    }
    case 'remote-remove':
      await must(root, ['remote', 'remove', safeRemote(b.name, '')]);
      return { ok: true };
    case 'stash':
      await must(root, [...(await identity(root, b)), 'stash', 'push', '-u', ...(b.message ? ['-m', String(b.message)] : [])]);
      return { ok: true };
    case 'stash-pop':
      await must(root, ['stash', 'pop']);
      return { ok: true };
    default:
      throw new Error(`Unknown git action: ${a}`);
  }
}

export async function clone(url: string, dest: string, token?: string): Promise<string> {
  const u = String(url).trim();
  if (!/^(https?:\/\/|git@|ssh:\/\/)/.test(u)) throw new Error('Use an https:// or git@ address');
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`${dest} already exists and is not empty`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await must(path.dirname(dest), ['clone', '--', u, dest], { token: isGitHub(u) ? token : undefined, timeoutMs: 600_000 });
  return dest;
}

// ---------- GitHub ----------

async function gh(token: string, p: string, init: RequestInit = {}) {
  const r = await fetch(GH_API + p, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'CruzCode', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const body: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? 'GitHub rejected the token (401). Create a new one with the repo scope.' : `GitHub: ${body.message ?? r.statusText}${body.errors?.[0]?.message ? ` (${body.errors[0].message})` : ''}`);
  return body;
}

/** The token from the GitHub CLI, if it is installed and signed in. */
export function ghCliToken(): string | null {
  widenPath();
  const r = spawnSync('gh', ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  const t = r.status === 0 ? r.stdout.trim() : '';
  return t || null;
}

export async function githubUser(token: string): Promise<GitHubAuth> {
  const u = await gh(token, '/user');
  return { token, login: u.login, name: u.name ?? u.login, avatar: u.avatar_url };
}

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const repoPath = (fullName: string) => {
  const f = String(fullName ?? '').trim();
  if (!REPO_RE.test(f)) throw new Error('Give the repository as owner/name.');
  return '/repos/' + f.split('/').map(encodeURIComponent).join('/');
};
const repoOut = (r: any) => ({
  fullName: r.full_name,
  name: r.name,
  owner: r.owner?.login ?? String(r.full_name).split('/')[0],
  private: !!r.private,
  description: r.description ?? '',
  homepage: r.homepage ?? '',
  url: r.clone_url,
  html: r.html_url,
  updated: r.updated_at,
  defaultBranch: r.default_branch,
  archived: !!r.archived,
  fork: !!r.fork,
  admin: r.permissions ? !!r.permissions.admin : true,
});

export async function githubRepos(token: string, q = '') {
  const list: any[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch: any[] = await gh(token, `/user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`);
    list.push(...batch);
    if (batch.length < 100) break;
  }
  return list.filter((r) => !q || r.full_name.toLowerCase().includes(q.toLowerCase())).map(repoOut);
}

/** Where you can create repositories: your account and the organizations you belong to. */
export async function githubOwners(token: string, login: string) {
  const orgs: any[] = await gh(token, '/user/orgs?per_page=100').catch(() => []);
  return [login, ...orgs.map((o) => o.login)];
}

export type NewRepo = { name: string; private: boolean; description?: string; owner?: string; login?: string; readme?: boolean; gitignore?: string; license?: string };

export async function githubCreateRepo(token: string, o: NewRepo) {
  const name = String(o.name ?? '').trim().replace(/\s+/g, '-');
  if (!/^[\w.-]+$/.test(name) || name === '.' || name === '..') throw new Error('Repository names can use letters, numbers, - _ and .');
  const body: any = { name, private: o.private !== false, description: o.description ?? '' };
  if (o.readme) body.auto_init = true;
  if (o.gitignore) body.gitignore_template = o.gitignore;
  if (o.license) body.license_template = o.license;
  if ((o.gitignore || o.license) && !body.auto_init) body.auto_init = true;
  const org = o.owner && o.owner !== o.login ? o.owner : null;
  if (org && !/^[\w-]+$/.test(org)) throw new Error('Unknown owner.');
  const r = await gh(token, org ? `/orgs/${encodeURIComponent(org)}/repos` : '/user/repos', { method: 'POST', body: JSON.stringify(body) });
  return repoOut(r);
}

/** Rename, describe, change visibility, homepage, default branch, or archive / unarchive. */
export async function githubUpdateRepo(token: string, fullName: string, ch: { name?: string; description?: string; private?: boolean; homepage?: string; archived?: boolean; defaultBranch?: string }) {
  const body: any = {};
  if (ch.name !== undefined) {
    const n = String(ch.name).trim().replace(/\s+/g, '-');
    if (!/^[\w.-]+$/.test(n) || n === '.' || n === '..') throw new Error('Repository names can use letters, numbers, - _ and .');
    body.name = n;
  }
  if (ch.description !== undefined) body.description = String(ch.description);
  if (ch.homepage !== undefined) body.homepage = String(ch.homepage);
  if (ch.private !== undefined) body.private = !!ch.private;
  if (ch.archived !== undefined) body.archived = !!ch.archived;
  if (ch.defaultBranch) body.default_branch = String(ch.defaultBranch);
  if (!Object.keys(body).length) throw new Error('Nothing to change.');
  return repoOut(await gh(token, repoPath(fullName), { method: 'PATCH', body: JSON.stringify(body) }));
}

export async function githubBranches(token: string, fullName: string): Promise<string[]> {
  const list: any[] = await gh(token, `${repoPath(fullName)}/branches?per_page=100`);
  return list.map((b) => b.name);
}

/**
 * Delete a repository. Safeguards: `confirm` must be the exact owner/name (the UI makes you type it), and unless
 * `backup` is false a full mirror (every branch and tag) is cloned to `backupDir` first; if the backup fails,
 * nothing is deleted.
 */
export async function githubDeleteRepo(token: string, fullName: string, confirm: string, backupDir: string | null) {
  const p = repoPath(fullName);
  if (String(confirm ?? '').trim() !== fullName) throw new Error(`To delete it, type ${fullName} exactly.`);
  const r = await gh(token, p);
  if (r.permissions && !r.permissions.admin) throw new Error(`You aren't an admin of ${fullName}, so GitHub won't let you delete it.`);
  let backup: string | null = null;
  if (backupDir) {
    const dest = path.join(backupDir, `${fullName.replace('/', '__')}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.git`);
    fs.mkdirSync(backupDir, { recursive: true });
    try {
      await must(backupDir, ['clone', '--mirror', '--', r.clone_url, dest], { token, timeoutMs: 900_000 });
    } catch (e: any) {
      if (!/empty repository/i.test(e.message ?? '')) throw new Error(`Couldn't back up ${fullName}, so it was not deleted: ${e.message}`);
    }
    backup = fs.existsSync(dest) ? dest : null;
  }
  const res = await fetch(GH_API + p, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'CruzCode' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 403 || res.status === 404) {
    const b: any = await res.json().catch(() => ({}));
    throw new Error(
      `GitHub didn't allow the deletion${b.message ? ` (${b.message})` : ''}. Deleting needs a token with the delete_repo scope (classic) or Administration: read and write (fine-grained); with the GitHub CLI run: gh auth refresh -s delete_repo.` +
        (backup ? ` The backup made first is at ${backup}.` : ''),
    );
  }
  if (!res.ok && res.status !== 204) throw new Error(`GitHub: ${res.statusText}`);
  return { deleted: fullName, backup };
}

// Recently Deleted: bring a deleted branch back at the commit it pointed to.
onTrash('branch', {
  async restore(item) {
    const { root, branch, sha } = item.meta ?? {};
    if (!root || !fs.existsSync(root)) throw new Error('Its project folder is gone.');
    let name = branch;
    for (let i = 2; (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).ok; i++) name = `${branch}-restored${i > 2 ? i - 1 : ''}`;
    await must(root, ['branch', name, sha]);
    await git(root, ['update-ref', '-d', `refs/cruzcode-trash/${item.id}`]);
    await git(root, ['update-ref', '-d', `refs/${'cruz' + '-vibe'}-trash/${item.id}`]); // kept before the rename
    return name !== branch ? `A branch named ${branch} exists now, so it came back as ${name}.` : undefined;
  },
  async purge(item) {
    const root = item.meta?.root;
    if (root && fs.existsSync(root)) {
      await git(root, ['update-ref', '-d', `refs/cruzcode-trash/${item.id}`]);
      await git(root, ['update-ref', '-d', `refs/${'cruz' + '-vibe'}-trash/${item.id}`]); // kept before the rename
    }
  },
});
