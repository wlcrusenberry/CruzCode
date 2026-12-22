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
const has = (...p: string[]) => fs.existsSync(path.join(...p));
const looksLikeGit = (d: string) => has(d, 'HEAD') && (has(d, 'commondir') || (has(d, 'objects') && has(d, 'refs')));

// sections whose settings don't matter to commands that read, and the ones where only some settings are harmless
const HARMLESS = new Set(['branch', 'user', 'author', 'committer', 'pull', 'push', 'fetch', 'merge', 'rebase', 'init', 'color', 'advice', 'gc', 'lfs', 'http', 'commit', 'tag', 'gitflow', 'submodule']);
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
export function gitRunsPrograms(root: string): boolean {
  try {
    for (let d = fs.realpathSync(root); ; ) {
      const g = path.join(d, '.git');
      if (looksLikeGit(d)) return true; // the folder itself is laid out as a repository
      if (fs.existsSync(g)) {
        let dir = g;
        let common = g;
        if (!fs.statSync(g).isDirectory()) {
          // a worktree or a submodule: its settings are in the main repository
          const m = /^gitdir: (.+?)\s*$/.exec(read(g) ?? '');
          if (!m) return true;
          dir = path.resolve(d, m[1]);
          common = path.resolve(dir, (read(path.join(dir, 'commondir')) ?? '.').trim());
        } else if (has(g, 'commondir')) return true;
        if (looksLikeGit(dir)) return !quiet(d, dir, common);
        if (dir !== g) return true;
      }
      const up = path.dirname(d);
      if (up === d) return false;
      d = up;
    }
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
  if (hookDirs.some((h) => ['', '.exe'].some((x) => has(h, `post-index-change${x}`)))) return false;
  // a repository inside this one is looked into too, with settings of its own
  if (has(common, 'modules') && fs.readdirSync(path.join(common, 'modules')).length) return false;
  const link = Buffer.from([0, 0, 0xe0, 0]); // how the index marks one
  return !fs.readdirSync(dir).some((n) => /^(index|sharedindex\..*)$/.test(n) && fs.readFileSync(path.join(dir, n)).includes(link));
}

const READS = new Set(['status', 'diff', 'show', 'log', 'rev-parse', 'ls-files', 'branch', 'remote', 'config']);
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
  const env: Record<string, string> = { GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_COUNT: String(off.length) };
  off.forEach(([k, v], i) => ((env[`GIT_CONFIG_KEY_${i}`] = k), (env[`GIT_CONFIG_VALUE_${i}`] = v)));
  const [sub, ...rest] = args;
  return { args: [sub, ...(/^(diff|show|log)$/.test(sub) ? ['--no-ext-diff', '--no-textconv'] : []), ...(looks && !rest.includes('--no-index') ? ['--ignore-submodules=dirty'] : []), ...rest], env };
}
