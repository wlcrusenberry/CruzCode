// Everything that differs between macOS, Windows and Linux: the shell commands run in, killing a process tree,
// finding a program, and opening links, files and folders with the system. Every spawn here handles 'error', so
// a missing program is an error message, never a crash.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

export const IS_WIN = process.platform === 'win32';
export const IS_MAC = process.platform === 'darwin';

let bashCache: string | null | undefined;
/** bash, when there is one: /bin/bash on macOS and Linux; Git Bash (or WSL-less MSYS bash) on Windows. */
export function findBash(): string | null {
  if (bashCache !== undefined) return bashCache;
  if (!IS_WIN) return (bashCache = fs.existsSync('/bin/bash') ? '/bin/bash' : null);
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean) as string[];
  const cands = [...pf.map((p) => path.join(p, 'Git', 'bin', 'bash.exe')), ...pf.map((p) => path.join(p, 'Git', 'usr', 'bin', 'bash.exe')), 'C:\\msys64\\usr\\bin\\bash.exe'];
  const onPath = which('bash');
  // C:\Windows\System32\bash.exe is the WSL launcher: it runs in Linux, not in this folder's Windows paths
  if (onPath && !/system32/i.test(onPath)) cands.unshift(onPath);
  return (bashCache = cands.find((c) => fs.existsSync(c)) ?? null);
}

/** How to run a shell command line: bash -c when available, else cmd.exe on Windows, else /bin/sh.
 *  native: on Windows, always cmd.exe. For commands CruzCode writes itself (checks, starting an app): Git Bash
 *  imitates fork, so Windows loses track of what such a command started, and stopping it with taskkill /T left npm
 *  and the app's server running (seen on a real Windows machine). Under cmd.exe every process keeps its real parent. */
export function shellFor(command: string, opts: { login?: boolean; native?: boolean } = {}): { file: string; args: string[]; kind: 'bash' | 'sh' | 'cmd' } {
  if (IS_WIN && opts.native) return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command], kind: 'cmd' };
  const bash = findBash();
  if (bash) return { file: bash, args: [opts.login && !IS_WIN ? '-lc' : '-c', command], kind: 'bash' };
  if (IS_WIN) return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command], kind: 'cmd' };
  return { file: '/bin/sh', args: ['-c', command], kind: 'sh' };
}

/** Stop a process and everything it started. */
export function killTree(p: ChildProcess | number | undefined, sig: NodeJS.Signals = 'SIGTERM') {
  const pid = typeof p === 'number' ? p : p?.pid;
  if (!pid) return;
  if (IS_WIN) {
    const k = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    k.on('error', () => {
      try {
        process.kill(pid);
      } catch {}
    });
    return;
  }
  try {
    process.kill(-pid, sig); // the process group (spawned with detached: true)
  } catch {
    try {
      process.kill(pid, sig);
    } catch {}
  }
}

/** Full path of a program on PATH, or null. */
export function which(bin: string): string | null {
  if (!/^[\w.+-]+$/.test(bin)) return null;
  const r = IS_WIN ? spawnSync('where', [bin], { encoding: 'utf8', windowsHide: true }) : spawnSync('/bin/sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' });
  if (r.status !== 0 || r.error) return null;
  return r.stdout.split(/\r?\n/).find((l) => l.trim())?.trim() ?? null;
}

/** Open a web link, file or folder with the system; reveal it in Finder/Explorer; or open it in Terminal/VS Code. */
export function openWith(kind: 'url' | 'open' | 'reveal' | 'terminal' | 'vscode', target: string): void {
  let file: string;
  let args: string[];
  if (IS_MAC) {
    file = '/usr/bin/open';
    args = kind === 'reveal' ? ['-R', target] : kind === 'terminal' ? ['-a', 'Terminal', target] : kind === 'vscode' ? ['-a', 'Visual Studio Code', target] : [target];
  } else if (IS_WIN) {
    if (kind === 'reveal') (file = 'explorer.exe'), (args = [`/select,${target}`]);
    else if (kind === 'terminal') (file = process.env.ComSpec || 'cmd.exe'), (args = ['/d', '/c', 'start', '""', '/D', target, 'cmd.exe']);
    else if (kind === 'vscode') (file = process.env.ComSpec || 'cmd.exe'), (args = ['/d', '/c', 'code', target]);
    else (file = 'rundll32.exe'), (args = ['url.dll,FileProtocolHandler', target]); // no shell parsing of & or ^ in URLs
  } else if (kind === 'terminal') {
    // Linux: the desktop's own terminal, opened in the folder (xdg-open would show the folder instead)
    file = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'kitty', 'alacritty', 'xterm'].find((t) => which(t)) ?? 'xdg-open';
    args = file === 'xdg-open' ? [target] : [];
  } else {
    file = kind === 'vscode' ? 'code' : 'xdg-open';
    args = [kind === 'reveal' ? path.dirname(target) : target];
  }
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: kind === 'terminal' && !IS_MAC && !IS_WIN ? target : undefined });
  child.on('error', (e) => console.error(`[cruz] could not open ${target}: ${e.message}`));
  child.unref();
}

/** Windows' own tar: Git's, often first on PATH, takes the C: in a path for the name of another computer and can't zip. */
export const winTar = () => {
  const own = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(own) ? own : 'tar';
};

/** Zip a folder (keeping the folder itself at the top). */
export function zipFolder(dir: string, dest: string): { ok: boolean; error?: string } {
  const r = IS_MAC
    ? spawnSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', dir, dest], { encoding: 'utf8' })
    : IS_WIN
      ? spawnSync(winTar(), ['-a', '-c', '-f', dest, '-C', path.dirname(dir), path.basename(dir)], { encoding: 'utf8', windowsHide: true })
      : // Linux: GNU tar can't write .zip; zip if installed, else Python's zipfile (one of them is on nearly every desktop)
        which('zip')
        ? spawnSync('zip', ['-r', '-q', '-y', path.resolve(dest), path.basename(dir)], { encoding: 'utf8', cwd: path.dirname(dir) })
        : spawnSync('python3', ['-m', 'zipfile', '-c', path.resolve(dest), path.basename(dir)], { encoding: 'utf8', cwd: path.dirname(dir) });
  return r.status === 0 ? { ok: true } : { ok: false, error: String(r.stderr || r.error?.message || 'zip failed') };
}

/** Apps opened from the Finder get a bare PATH: take the login shell's PATH and the usual tool folders. */
export function adoptLoginPath() {
  const home = os.homedir();
  if (IS_WIN) {
    // Windows apps already inherit the user's PATH; add the places developer tools usually live
    const extra = [path.join(home, '.cargo', 'bin'), path.join(home, 'AppData', 'Roaming', 'npm'), process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'cmd')].filter(Boolean) as string[];
    const parts = new Set([...(process.env.PATH ?? '').split(path.delimiter), ...extra].filter(Boolean));
    process.env.PATH = [...parts].join(path.delimiter);
    return;
  }
  const shell = process.env.SHELL || '/bin/zsh';
  const r = spawnSync(shell, ['-l', '-c', 'printf "__CRUZ_PATH__%s" "$PATH"'], { encoding: 'utf8', timeout: 5000 });
  const m = (r.stdout ?? '').match(/__CRUZ_PATH__(.*)$/s);
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin')];
  const parts = new Set([...(m?.[1]?.trim().split(':') ?? []), ...(process.env.PATH ?? '').split(':'), ...extra].filter(Boolean));
  process.env.PATH = [...parts].join(':');
}

/** A friendly name for the OS, for the model's environment notes. */
export function osName(): string {
  return IS_MAC ? `macOS (${os.arch()})` : IS_WIN ? `Windows (${os.arch()})` : `Linux (${os.arch()})`;
}
