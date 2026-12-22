// Git runs programs that a repository names in its own folder: hooks, file watchers, diff and filter commands, a
// server for missing files. A downloaded project can bring all of these, so "git status" isn't always just reading.
// The settings that are known to be harmless are listed here; anything else counts as able to run something.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const read = (f: string): string | null => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null;
    throw e;
  }
};

// sections whose settings don't matter to commands that read, and the ones where only some settings are harmless
const HARMLESS = new Set(['branch', 'user', 'author', 'committer', 'pull', 'push', 'fetch', 'merge', 'rebase', 'init', 'color', 'advice', 'gc', 'lfs', 'http', 'commit', 'tag', 'gitflow', 'submodule', 'credential']);
const KEYS: Record<string, RegExp> = {
  core: /^(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|quotepath|abbrev|longpaths|untrackedcache|hookspath)$/,
  remote: /^(url|fetch|pushurl|tagopt|prune|gh-resolved)$/,
  extensions: /^(objectformat|worktreeconfig|refstorage)$/,
};
/** Null when a setting isn't known to be harmless; otherwise the hooks folder it names, or ''. */
function plainConfig(text: string): string | null {
  let section = '';
  let hooks = '';
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (/^\s*([#;].*)?$/.test(line)) continue;
    const s = /^\s*\[\s*([\w.-]+)\s*("(?:[^"\\]|\\.)*")?\s*\]\s*$/.exec(line);
    if (s) {
      section = s[1].toLowerCase();
      continue;
    }
    const k = /^\s*([a-z][\w-]*)\s*(?:=\s*(.*))?$/i.exec(line);
    if (!k || line.endsWith('\\')) return null;
    const key = k[1].toLowerCase();
    if (section === 'core' && key === 'fsmonitor' && /^(true|false)$/.test((k[2] ?? '').trim())) continue;
    if (!HARMLESS.has(section) && !(Object.hasOwn(KEYS, section) && KEYS[section].test(key))) return null;
    if (section === 'core' && key === 'hookspath') {
      if (!/^[\w./ -]+$/.test(k[2] ?? '')) return null;
      hooks = k[2].trim();
    }
  }
  return hooks;
}

/** Could reading git commands run a program this repository names (or can't that be ruled out)? They then ask first. */
export function gitRunsPrograms(cwd: string): boolean {
  // git says which folders it would use: its rules for finding them are its own
  const ask = (...a: string[]) => spawnSync('git', ['-c', 'core.fsmonitor=false', ...a], { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 200_000_000 });
  try {
    const r = ask('rev-parse', '--absolute-git-dir', '--git-common-dir', '--is-inside-work-tree', '--show-cdup');
    if ((r.error as any)?.code === 'ENOENT' && fs.existsSync(cwd)) return false; // no git here
    if (r.error || r.status === null) return true;
    if (r.status !== 0) return !!r.stdout; // not a repository: nothing to run
    const [dir, common, inside, up, ...more] = r.stdout.split('\n');
    if (more.length !== 1 || more[0] || inside !== 'true') return true;
    if (!quiet(path.resolve(cwd, up || '.'), dir, path.resolve(cwd, common))) return true;
    // a repository inside this one is looked into too, with settings of its own
    const files = ask('ls-files', '-s', ':/');
    return files.status !== 0 || /^160000 /m.test(files.stdout);
  } catch {
    return true;
  }
}

function quiet(work: string, dir: string, common: string): boolean {
  const hookDirs = [path.join(common, 'hooks'), path.join(dir, 'hooks')];
  for (const f of new Set([path.join(common, 'config'), path.join(dir, 'config'), path.join(dir, 'config.worktree')])) {
    const hooks = plainConfig(read(f) ?? '');
    if (hooks === null) return false;
    if (hooks) hookDirs.push(path.resolve(work, hooks));
  }
  // the one hook that reading commands run (git status may tidy its index)
  if (hookDirs.some((h) => ['', '.exe'].some((x) => fs.existsSync(path.join(h, `post-index-change${x}`))))) return false;
  const modules = path.join(common, 'modules');
  return !fs.existsSync(modules) || !fs.readdirSync(modules).length;
}

const READS = new Set(['status', 'diff', 'show', 'log', 'rev-parse', 'ls-files', 'branch', 'remote', 'config', 'for-each-ref', 'rev-list', 'cat-file', 'merge-base', 'symbolic-ref']);
/** For CruzCode's own look at a repository (the Git panel, the model's first message): the arguments and environment
 *  that keep the repository's own programs out of it. Other git commands are returned as they were. */
export function readingGit(cwd: string, args: string[]): { args: string[]; env: Record<string, string> } {
  if (!READS.has(args[0])) return { args, env: {} };
  const looks = args[0] === 'status' || args[0] === 'diff';
  const off: [string, string][] = [['core.fsmonitor', 'false'], ['core.hooksPath', process.platform === 'win32' ? 'NUL' : '/dev/null'], ['log.showSignature', 'false']];
  if (looks) {
    // filter programs change files on their way in and out; the ones this repository brings are skipped
    for (const scope of ['--local', '--worktree']) {
      const r = spawnSync('git', ['config', scope, '--includes', '-z', '--name-only', '--get-regexp', '^filter\\.'], { cwd, encoding: 'utf8', timeout: 5000 });
      for (const k of (r.stdout ?? '').split('\0')) if (/\.(clean|smudge|process|required)$/i.test(k)) off.push([k, /required$/i.test(k) ? 'false' : '']);
    }
  }
  const env: Record<string, string> = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_COUNT: String(off.length) };
  off.forEach(([k, v], i) => ((env[`GIT_CONFIG_KEY_${i}`] = k), (env[`GIT_CONFIG_VALUE_${i}`] = v)));
  const [sub, ...rest] = args;
  return { args: [sub, ...(/^(diff|show|log)$/.test(sub) ? ['--no-ext-diff', '--no-textconv'] : []), ...(looks && !rest.includes('--no-index') ? ['--ignore-submodules=dirty'] : []), ...rest], env };
}
