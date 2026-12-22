// The tools app projects need: Node.js (with npm), PocketBase and flyctl. CruzCode downloads its own pinned copies
// the first time they're needed, checks each against a checksum built in here, and keeps them in its data folder.
// Nothing is installed on the computer itself, and nothing here runs until someone builds an app.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { dataDir } from './paths.ts';
import { readZip } from './docread.ts';
import { IS_WIN, killTree, which } from './platform.ts';

type Download = { url: string; sha256: string };
type Tool = { version: string; label: string; size: string; bin: string; files: Record<string, Download> };

const NODE_V = '26.15.1';
const PB_V = '0.40.6';
const FLY_V = '0.5.39';
const node = (f: string, sha256: string): Download => ({ url: `https://nodejs.org/dist/v${NODE_V}/node-v${NODE_V}-${f}`, sha256 });
const pb = (f: string, sha256: string): Download => ({ url: `https://github.com/pocketbase/pocketbase/releases/download/v${PB_V}/pocketbase_${PB_V}_${f}.zip`, sha256 });
const fly = (f: string, sha256: string): Download => ({ url: `https://github.com/superfly/flyctl/releases/download/v${FLY_V}/flyctl_${FLY_V}_${f}`, sha256 });

export const TOOLS: Record<'node' | 'pocketbase' | 'flyctl', Tool> = {
  node: {
    version: NODE_V,
    label: 'Node.js (runs the app while you build it)',
    size: 'about 60 MB',
    bin: IS_WIN ? 'node.exe' : 'bin/node',
    files: {
      'darwin-arm64': node('darwin-arm64.tar.gz', '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515'),
      'darwin-x64': node('darwin-x64.tar.gz', 'e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32'),
      'linux-arm64': node('linux-arm64.tar.gz', '445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5'),
      'linux-x64': node('linux-x64.tar.gz', '1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd'),
      'win32-arm64': node('win-arm64.zip', '41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a'),
      'win32-x64': node('win-x64.zip', 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'),
    },
  },
  pocketbase: {
    version: PB_V,
    label: 'PocketBase (saves data and handles logins)',
    size: 'about 12 MB',
    bin: IS_WIN ? 'pocketbase.exe' : 'pocketbase',
    files: {
      'darwin-arm64': pb('darwin_arm64', '7f2f7544e9ee5994ab69f84b22a4ab9a3bcfed58c1dad7206d05ebeb753f968b'),
      'darwin-x64': pb('darwin_amd64', '970464cfdb8faf0ad57e0b6b806fd85e81f99cb78000a1c9f78cdcb1b36d4b7a'),
      'linux-arm64': pb('linux_arm64', 'd22c66ceb67ca92b7d767f36d826e848a276bcfa3c197ead20bf87c42208984f'),
      'linux-x64': pb('linux_amd64', '0e1f609158ed945f809f8a02ae012aa0427129c66ebb63c1aee76f2c0309373f'),
      'win32-arm64': pb('windows_arm64', '7ca50a72b768965f0da194b907d2a1e8865e614cdbebb27fa64ca7ff1d7f5182'),
      'win32-x64': pb('windows_amd64', '33a2a1d255cadded77346fc7f5de37dca21ba4bad0d9cae0235a50b3b703d6d9'),
    },
  },
  flyctl: {
    version: FLY_V,
    label: 'flyctl (publishes to Fly.io)',
    size: 'about 40 MB',
    bin: IS_WIN ? 'flyctl.exe' : 'flyctl',
    files: {
      'darwin-arm64': fly('macOS_arm64.tar.gz', '6c91e9d53eadaaa94691d6972f4a76dcb6e1e1ae110dc4b67de754400abe550d'),
      'darwin-x64': fly('macOS_x86_64.tar.gz', '1d63fa2626fc5f681178c89e2fbb51fb569686243939e6ea12d6e80f5e7d1206'),
      'linux-arm64': fly('Linux_arm64.tar.gz', '967482ef56a2c05e5b414b2f175da9bc32d65a38960995febe03fc0a90e3c995'),
      'linux-x64': fly('Linux_x86_64.tar.gz', '0c279dccc5404d74b7e23f917c63f7bd428fe66af7530bfb9bf47a84c5be5761'),
      'win32-arm64': fly('Windows_arm64.zip', '37162e761a2aea0a30108fbb7c6b128d63d8aca176dccf75d98c523e1b9ef257'),
      'win32-x64': fly('Windows_x86_64.zip', 'e014208c4a51ba7e7162440738f10f5b604c7223a1d97d101e4ed3c08c1c5b06'),
    },
  },
};
export type ToolName = keyof typeof TOOLS;
export type Log = (text: string) => void;

const toolsDir = () => process.env.CRUZ_TOOLS || path.join(dataDir(), 'tools');
const homeOf = (t: ToolName) => path.join(toolsDir(), `${t}-${TOOLS[t].version}`);
const binOf = (t: ToolName) => path.join(homeOf(t), TOOLS[t].bin);
export const hasTool = (t: ToolName) => fs.existsSync(binOf(t));

/** Unpack an archive into a folder. Zip entries can't land outside it; tar refuses that itself. */
function unpack(archive: string, name: string, dest: string) {
  if (!name.endsWith('.zip')) {
    const r = spawnSync('tar', ['-xzf', archive, '-C', dest], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`Couldn't unpack ${name}: ${r.stderr || r.error?.message}`);
    return;
  }
  for (const [rel, read] of readZip(fs.readFileSync(archive))) {
    const f = path.resolve(dest, rel);
    if (!f.startsWith(path.resolve(dest) + path.sep) || rel.endsWith('/')) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, read(), { mode: 0o755 });
  }
}

async function fetchChecked(d: Download, to: string, log: Log, label: string) {
  let r: Response;
  try {
    r = await fetch(d.url, { redirect: 'follow' });
  } catch {
    throw new Error(`Couldn't download ${label}. Check the internet connection, then try again.`);
  }
  if (!r.ok || !r.body) throw new Error(`Couldn't download ${label} (the server answered ${r.status}). Try again in a few minutes.`);
  const total = Number(r.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(to, 'w');
  let got = 0;
  let shown = -1;
  try {
    for await (const chunk of r.body as any) {
      hash.update(chunk);
      fs.writeSync(fd, chunk);
      got += chunk.length;
      const pct = total ? Math.floor((got / total) * 20) * 5 : -1;
      if (pct > shown) log(`Downloading ${label}: ${(shown = pct)}%`);
    }
  } finally {
    fs.closeSync(fd);
  }
  if (hash.digest('hex') !== d.sha256) throw new Error(`The download of ${label} doesn't match its official checksum, so CruzCode didn't use it. Try again; if it keeps happening, your network may be changing downloads.`);
}

const pending = new Map<ToolName, Promise<string>>();
/** The full path of a tool, downloading and checking it first if it isn't here yet. */
export function ensureTool(t: ToolName, log: Log = () => {}): Promise<string> {
  if (hasTool(t)) return Promise.resolve(binOf(t));
  const busy = pending.get(t);
  if (busy) return busy;
  const p = (async () => {
    // the Docker image has its own Node and npm
    if (t === 'node' && process.env.CRUZ_IN_DOCKER === '1' && which('npm')) return which('node')!;
    const tool = TOOLS[t];
    const d = tool.files[`${process.platform}-${process.arch}`];
    if (!d) throw new Error(`${tool.label} isn't available for this kind of computer (${process.platform} ${process.arch}).`);
    fs.mkdirSync(toolsDir(), { recursive: true });
    const work = fs.mkdtempSync(path.join(toolsDir(), '.new-'));
    try {
      const name = path.basename(new URL(d.url).pathname);
      const file = path.join(work, name);
      await fetchChecked(d, file, log, tool.label.replace(/ \(.*/, ''));
      log(`Unpacking ${tool.label.replace(/ \(.*/, '')}…`);
      const out = path.join(work, 'out');
      fs.mkdirSync(out);
      unpack(file, name, out);
      // Node's archives hold one folder; the others hold the program itself
      const inner = t === 'node' ? path.join(out, fs.readdirSync(out)[0]) : out;
      if (!fs.existsSync(path.join(inner, tool.bin))) throw new Error(`${tool.label} didn't unpack correctly. Try again.`);
      if (!hasTool(t)) {
        fs.rmSync(homeOf(t), { recursive: true, force: true });
        fs.renameSync(inner, homeOf(t));
      }
      return binOf(t);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  })().finally(() => pending.delete(t));
  pending.set(t, p);
  return p;
}

/** The environment for a project's own programs: CruzCode's Node first, quiet and without tracking. */
export function toolEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  if (hasTool('node')) env[key] = path.dirname(binOf('node')) + path.delimiter + (env[key] ?? '');
  delete env.CRUZ_GUI_TOKEN; // the app's own key is none of a project's business
  return { ...env, BROWSER: 'none', EXPO_NO_TELEMETRY: '1', DO_NOT_TRACK: '1', NO_COLOR: '1', FORCE_COLOR: '0', npm_config_update_notifier: 'false', ...extra };
}

/** Programs on PATH from here on, last in line: a Node the user installed still wins. */
export function offerNodeOnPath() {
  if (!hasTool('node')) return;
  const dir = path.dirname(binOf('node'));
  if (!(process.env.PATH ?? '').split(path.delimiter).includes(dir)) process.env.PATH = [process.env.PATH, dir].filter(Boolean).join(path.delimiter);
}

export type Ran = { ok: boolean; code: number | null; output: string };
/** Run a program (no shell) and collect what it prints. */
export function runTool(file: string, args: string[], o: { cwd: string; env?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal; log?: Log }): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { cwd: o.cwd, env: o.env ?? toolEnv(), detached: !IS_WIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const add = (b: Buffer) => {
      const s = b.toString().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      out = (out + s).slice(-200_000);
      o.log?.(s);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const stop = () => killTree(child, 'SIGKILL');
    const timer = setTimeout(() => {
      out += '\nStopped: it took too long.';
      stop();
    }, o.timeoutMs ?? 10 * 60_000);
    o.signal?.addEventListener('abort', stop, { once: true });
    const done = (code: number | null) => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', stop);
      resolve({ ok: code === 0, code, output: out.trim() });
    };
    child.on('error', (e) => {
      out += e.message;
      done(null);
    });
    child.on('close', done);
  });
}

/** npm, run by a given Node: the same on every system (no npm.cmd, no shell). */
export function npmCli(nodeBin: string): string {
  const root = path.dirname(nodeBin);
  const c = [path.join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(root, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return c.find((f) => fs.existsSync(f)) ?? c[0];
}
