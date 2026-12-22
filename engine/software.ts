// Programs a project can need (Java, Python, Go…) that this computer may not have. CruzCode notices when a command
// fails for lack of one, asks, downloads the official build into its own tools folder (checksum built in here, no
// password, nothing else on the computer changed), then checks that it really runs before saying so.
// Git and the GitHub CLI are the exception: their installers open in a window the user watches (installer.ts).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { IS_MAC, IS_WIN, shellFor } from './platform.ts';
import { TOOLS, download, downloadFor, runTool, toolsDir } from './toolchain.ts';
import type { Download, Log, Tool } from './toolchain.ts';
import { openInstaller, widenPath } from './installer.ts';
import type { InstallTool } from './installer.ts';
import { HOME } from './config.ts';
import { canAsk, choose, guiMode, println } from './ui.ts';
import type { InstallInfo } from './blocks.ts';

export type Software = {
  id: string;
  label: string;
  /** One plain line: what it's for. */
  why: string;
  /** Where it comes from, as shown to the user. */
  from: string;
  /** Commands that must all be there for it to count as installed. */
  core: string[];
  /** Other commands it brings. */
  also?: string[];
  /** Other names for a core command: no reason to install anything when the core ones are there. */
  alias?: string[];
  /** Must run and print something matching `expect`. */
  check: string;
  expect: RegExp;
  tool?: Tool;
  /** Installed by its own installer in a window instead. */
  visible?: InstallTool;
  size?: string;
  /** Folders inside the download that go on PATH. */
  bins?: string[];
  /** Folder (inside the download) that JAVA_HOME points to. */
  javaHome?: string;
  /** What else it may need, said up front. */
  note?: string;
  finish?: (dir: string) => void;
};

const JAVA = '21.0.13.1+2';
const java = (f: string, sha256: string, v = JAVA): Download => ({ url: `https://github.com/adoptium/temurin21-binaries/releases/download/jdk-${encodeURIComponent(v)}/OpenJDK21U-jdk_${f.replace('VERSION', v.replace('+', '_'))}`, sha256 });
const PY = '3.13.18';
const PY_BUILD = '20261215';
const python = (t: string, sha256: string): Download => ({ url: `https://github.com/astral-sh/python-build-standalone/releases/download/${PY_BUILD}/cpython-${PY}%2B${PY_BUILD}-${t}-install_only_stripped.tar.gz`, sha256 });
const GO = '1.27.5';
const go = (f: string, sha256: string): Download => ({ url: `https://go.dev/dl/go${GO}.${f}`, sha256 });
const RUST = '1.100.1';
const rust = (t: string, parts: Record<string, string>): Download[] => Object.entries(parts).map(([p, sha256]) => ({ url: `https://static.rust-lang.org/dist/2026-11-27/${p}-${RUST}-${t}.tar.gz`, sha256 }));
const jbin = IS_MAC ? 'Contents/Home/bin' : 'bin';

export const SOFTWARE: Software[] = [
  {
    id: 'node',
    label: 'Node.js',
    why: 'Runs JavaScript programs and gets the building blocks (npm packages) that web apps are made of.',
    from: 'nodejs.org',
    core: ['node', 'npm'],
    also: ['npx'],
    check: 'node --version && npm --version',
    expect: /v\d+\.\d+/,
    tool: TOOLS.node,
    bins: [path.dirname(TOOLS.node.bin)],
  },
  {
    id: 'java',
    label: 'Java',
    why: 'Runs and builds Java programs, and tools made with Java such as Gradle and Maven.',
    from: 'adoptium.net (Eclipse Temurin, the free official build)',
    core: ['java', 'javac'],
    also: ['jar', 'javadoc', 'jshell', 'keytool', 'jpackage'],
    check: 'java -version && javac -version',
    expect: /version "\d+[\s\S]*javac \d+/,
    bins: [jbin],
    javaHome: path.dirname(jbin),
    tool: {
      version: JAVA,
      label: 'Java (JDK 21, long-term support)',
      size: 'about 200 MB',
      bin: `${jbin}/java${IS_WIN ? '.exe' : ''}`,
      inside: 'folder',
      files: {
        'darwin-arm64': java('aarch64_mac_hotspot_VERSION.tar.gz', '48067f2b7c958ed104a9d8a5749be7d25220b0a356b4d2d1bcfaab3e16ad0b14'),
        'darwin-x64': java('x64_mac_hotspot_VERSION.tar.gz', '1b5eff1741bb83d32e2e19aade71452bb42e40f047c01d3e178d438304c9a26d'),
        'linux-arm64': java('aarch64_linux_hotspot_VERSION.tar.gz', '8c72816a6b308842d5ed1f13e5826b69c567da4784f7238d7e800efa71fe54b1'),
        'linux-x64': java('x64_linux_hotspot_VERSION.tar.gz', 'bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e'),
        // Temurin's newest build for Windows on ARM is one release behind the others
        'win32-arm64': java('aarch64_windows_hotspot_VERSION.zip', 'ccf2e51f527d542a70ba5794a600d3aac04b4e967950e227834c7566cb1bec7b', '21.0.12.1+1'),
        'win32-x64': java('x64_windows_hotspot_VERSION.zip', 'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2'),
      },
    },
  },
  {
    id: 'python',
    label: 'Python',
    why: 'Runs Python programs and installs Python packages.',
    from: 'github.com/astral-sh (Python in a ready-to-use folder; python.org has none for every system)',
    core: [IS_WIN ? 'python' : 'python3'],
    alias: ['python', 'python3', 'pip', 'pip3', 'py'],
    check: `${IS_WIN ? 'python' : 'python3'} --version && ${IS_WIN ? 'python' : 'python3'} -m pip --version`,
    expect: /Python 3\.[\s\S]*pip \d+/,
    bins: IS_WIN ? ['.', 'Scripts'] : ['bin'],
    // projects written on a Mac or Linux call it python3
    finish: (dir) => IS_WIN && fs.copyFileSync(path.join(dir, 'python.exe'), path.join(dir, 'python3.exe')),
    tool: {
      version: PY,
      label: 'Python 3',
      size: 'about 25 MB',
      bin: IS_WIN ? 'python.exe' : 'bin/python3',
      inside: 'folder',
      files: {
        'darwin-arm64': python('aarch64-apple-darwin', 'd48c41b0e03bb060c3a87e18b00e4b1947671fb0286fa6c9066e1637f40c82c8'),
        'darwin-x64': python('x86_64-apple-darwin', 'f42a1c210e73a27dcbecb5bafc0ef6733b5d9f2606c73fc714ecef3e3428cfc0'),
        'linux-arm64': python('aarch64-unknown-linux-gnu', '6ba18019c976442543df14609e3c8d32943a85dff417900cea3fc9290a61748d'),
        'linux-x64': python('x86_64-unknown-linux-gnu', 'ff74eb4cbfedf13968cb04545b4626bbcd1c05bf976f7dbaa625cb5143ef44b7'),
        'win32-arm64': python('aarch64-pc-windows-msvc', '5c4f730b340221d5513ca9f6490d85e987b7ea295287534bd03a5b4712e0b6db'),
        'win32-x64': python('x86_64-pc-windows-msvc', '8eeb270d51cc9cd544cb6c314719f170b251859b61016ec7915494d016ef5932'),
      },
    },
  },
  {
    id: 'go',
    label: 'Go',
    why: 'Builds and runs programs written in Go.',
    from: 'go.dev',
    core: ['go'],
    also: ['gofmt'],
    check: 'go version',
    expect: /go version go\d/,
    bins: ['bin'],
    tool: {
      version: GO,
      label: 'Go',
      size: 'about 70 MB',
      bin: IS_WIN ? 'bin/go.exe' : 'bin/go',
      inside: 'folder',
      files: {
        'darwin-arm64': go('darwin-arm64.tar.gz', 'fc3e42ad253316ca380b8c79650e5949a2070035240bcba14020400eef19d2b0'),
        'darwin-x64': go('darwin-amd64.tar.gz', '830cfc7aa9cac957f03908131bee2a0e0e5d5b22f1596e2b5dcdd8740e1ee597'),
        'linux-arm64': go('linux-arm64.tar.gz', '6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb'),
        'linux-x64': go('linux-amd64.tar.gz', '174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91'),
        'win32-arm64': go('windows-arm64.zip', 'b7e41817ec8dac63a69df507c489b0ea4d958e7fd14fd16e2cf3656b14abf2ef'),
        'win32-x64': go('windows-amd64.zip', 'd32fac0b088b92c35df5c230fd5e8a71f3b68c5196c5c53dd349cbcb989e1847'),
      },
    },
  },
  {
    id: 'rust',
    label: 'Rust',
    why: 'Builds programs written in Rust.',
    from: 'rust-lang.org',
    core: ['cargo', 'rustc'],
    also: ['rustfmt', 'cargo-fmt', 'cargo-clippy', 'rustdoc'],
    check: 'cargo --version && rustc --version',
    expect: /cargo \d[\s\S]*rustc \d/,
    bins: ['bin'],
    note: IS_MAC ? 'Making finished programs also needs Apple’s Command Line Developer Tools, which come with Git.' : IS_WIN ? undefined : 'Making finished programs also needs a C compiler (gcc) from your Linux system.',
    tool: {
      version: RUST,
      label: 'Rust',
      size: IS_MAC ? 'about 160 MB' : IS_WIN ? 'about 250 MB' : 'about 220 MB',
      bin: IS_WIN ? 'bin/cargo.exe' : 'bin/cargo',
      inside: 'components',
      files: {
        'darwin-arm64': rust('aarch64-apple-darwin', { rustc: '587b18cf659f0e559485c4cf37eae773bba70b416b6cb9d5a5ce54dcd128fd20', cargo: '38746e6966b59952ef65d26ecf0a43739674c0f66e9864b0c326259c9ddbb4b7', 'rust-std': 'ef8d90d82e0b10592f1408c5626be69db3b2f84d08cd2ad972d86393eb63df99', rustfmt: '9c843275f2b1ed136ac5333b514dad7ca34c0834408f45ea07285cf94ca964cc', clippy: 'a537fa8ff572b61852114c2af1245b2104617d3a8cadaa0736010d47411ba476' }),
        'darwin-x64': rust('x86_64-apple-darwin', { rustc: '22deb5e9172f6760d08f13ecb38e845dd37a4aaaccb4818c22b5a2ea795609d0', cargo: '5ac3d039762ac3cddde7a672f5627af8b2208f14a8076c70cc71e0c41dc01f46', 'rust-std': 'fc1eb9cee40d8bd0a1752330f23ac6e57c250e9cedc6345b52eba0da3a655eac', rustfmt: 'b17a9948c2298eac7de439837b4855501bdcbbfc99d182800b7464c15cd56ded', clippy: '00ce6a2770a69f615aa24a29a2d3b3bd1045fc0b4d2369b42762b88ccf78576d' }),
        'linux-arm64': rust('aarch64-unknown-linux-gnu', { rustc: 'c7d99abaedc213b0d0f2671d1fab706547e54f88f1682d62d777f2cca80fd751', cargo: 'f5093f119f1390caea4acbc7d97476e53b88f959964ebfe57718773c7ed693b7', 'rust-std': '49d26d5591cb129588397dfb4fd3156206a9f5ab8323bb189533536f0fc88ba0', rustfmt: '06258630c287f2eec499aa6d4bee8c5ad0f74540454b241efa58520990174492', clippy: 'fb0a050057051b2a507b8f1bc63f994bb096ff96c2796e1365911fac5ca19868' }),
        'linux-x64': rust('x86_64-unknown-linux-gnu', { rustc: '11c38d8d8e935a7ad871227d51053eb7f8d0a9e3c998b6f500d7ad35eb4120d9', cargo: '965d154ea193f8f446482b627bf636690923ea05acebc95a54ffc9545065ed96', 'rust-std': 'ceaa1fd4662ec04a1d3008f3d4bfe9f781773ae6e25eedb3419b348a72a9db40', rustfmt: 'e73a3fd54bc05f9924f8ba7307409aede3ce58752f70f58582ed6f2e0f44cb16', clippy: 'ff6f7b4a63c62382e26d5cf7c85e73d95a53014851086034aa0ed1c0cf815160' }),
        // the GNU build brings its own linker; the other one needs Visual Studio
        'win32-x64': rust('x86_64-pc-windows-gnu', { rustc: '3e84b041b5b76875d43338a2cb995cf3e1fdf6f304b924b4ee7511cec29df7fd', cargo: '1c7b751ed40c744358beccc09cd037663ccc25a351c03ed1ab4c19defd4fecf6', 'rust-std': '49923c3f324b2aec63e5bfc0da27f7c8481b07ea08814eb06ace468e5ad55915', 'rust-mingw': '3bceb0ec7f1082542dab7e746446f3c7d9e441f9a252894dd335bb20faac5421', rustfmt: '9bbb5ca39d2c923ce375209cac8628f9ca8b946a28a34ae2dc7c7128e1aeabc9', clippy: '623fa0456fa0532501b045fc6c194f392b36d2e9ff785993d5015d6855797a02' }),
      },
    },
  },
  {
    id: 'git',
    label: 'Git',
    why: 'Keeps the history of a project and shares it with others.',
    from: IS_MAC ? 'Apple (Command Line Developer Tools)' : IS_WIN ? 'git-scm.com, through Windows’ own installer' : 'your Linux system’s own software source',
    core: ['git'],
    check: 'git --version',
    expect: /git version \d/,
    visible: 'git',
    size: IS_MAC ? 'about 1 GB (Apple’s tools)' : 'about 70 MB',
    note: 'An installer window opens. Follow the steps there; if your system asks for a password, type it only in that window.',
  },
  {
    id: 'gh',
    label: 'GitHub CLI',
    why: 'Connects this computer to your GitHub account.',
    from: 'github.com/cli/cli, made by GitHub',
    core: ['gh'],
    check: 'gh --version',
    expect: /gh version \d/,
    visible: 'gh',
    size: 'about 30 MB',
    note: 'An installer window opens. Follow the steps there; if your system asks for a password, type it only in that window.',
  },
];
export const softwareById = (id: string) => SOFTWARE.find((s) => s.id === id);

// ---------- what's here ----------

const pathKey = () => Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
const pathParts = () => (process.env[pathKey()] ?? '').split(path.delimiter).filter(Boolean);

/** Where a command would be found, without running anything. */
export function findProgram(cmd: string, dirs = pathParts()): string | null {
  const names = IS_WIN ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => cmd + e.toLowerCase()) : [cmd];
  for (const d of dirs)
    for (const n of names) {
      const f = path.join(d, n);
      try {
        fs.accessSync(f, fs.constants.X_OK);
        if (fs.statSync(f).isFile()) return f;
      } catch (e: any) {
        // Windows' Store shortcuts can't be opened like files, but they are what would run
        if (IS_WIN && e?.code !== 'ENOENT' && /\\WindowsApps\\/i.test(f)) return f;
      }
    }
  return null;
}

/** Stand-ins that only say "not installed": Apple's java, python3 and git, and Windows' python shortcut to the Store. */
export function isStub(file: string): boolean {
  const n = path.basename(file).toLowerCase();
  if (IS_MAC && path.dirname(file) === '/usr/bin') {
    if (/^(java\w*|jar|jshell|keytool|jpackage)$/.test(n)) return spawnSync('/usr/libexec/java_home', { stdio: 'ignore', timeout: 10_000 }).status !== 0;
    if (/^(python3|pip3|git)$/.test(n)) return spawnSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore', timeout: 10_000 }).status !== 0;
  }
  if (IS_WIN && /\\WindowsApps\\python3?\.exe$/i.test(file)) return spawnSync(file, ['--version'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 }).status !== 0;
  return false;
}
const works = (cmd: string, dirs?: string[]) => {
  const f = findProgram(cmd, dirs);
  return !!f && !isStub(f);
};
/** Is a program here, for real (not one of the stand-ins)? */
export const hasProgram = (cmd: string) => works(cmd);
export function present(s: Software): boolean {
  if (s.visible) widenPath();
  return s.core.every((c) => works(c));
}
/** Can CruzCode install it on this kind of computer? */
export const available = (s: Software) => (s.visible ? !process.env.CRUZ_IN_DOCKER : !!s.tool && !!downloadFor(s.tool));

/** CruzCode's own copy: this version's, else one an earlier CruzCode downloaded. */
export function ownCopy(s: Software): { dir: string; version: string } | null {
  if (!s.tool) return null;
  let names: string[] = [];
  try {
    names = fs.readdirSync(toolsDir()).filter((n) => n.startsWith(`${s.id}-`));
  } catch {}
  const all = names.map((n) => ({ dir: path.join(toolsDir(), n), version: n.slice(s.id.length + 1) })).filter((x) => fs.existsSync(path.join(x.dir, s.tool!.bin)));
  return all.find((x) => x.version === s.tool!.version) ?? all.pop() ?? null;
}

let front: string[] = [];
let back: string[] = [];
let ownJavaHome = '';
/** Put CruzCode's copies on PATH for everything started from here on. A complete installation of the user's own wins. */
export function offerSoftwareOnPath() {
  const under = (d: string) => path.resolve(d).startsWith(path.resolve(toolsDir()) + path.sep);
  const rest = pathParts().filter((d) => !under(d));
  front = [];
  back = [];
  if (ownJavaHome && process.env.JAVA_HOME === ownJavaHome) delete process.env.JAVA_HOME;
  ownJavaHome = '';
  for (const s of SOFTWARE) {
    const own = ownCopy(s);
    if (!own) continue;
    const theirs = s.core.every((c) => works(c, rest));
    (theirs ? back : front).push(...(s.bins ?? ['.']).map((b) => path.join(own.dir, b)));
    if (s.javaHome && !theirs && !process.env.JAVA_HOME) process.env.JAVA_HOME = ownJavaHome = path.join(own.dir, s.javaHome);
  }
  process.env[pathKey()] = [...front, ...rest, ...back].join(path.delimiter);
}
/** For commands run in a login shell, which puts the system's folders first again (or starts PATH over). */
export function withOwnPath(cmd: string): string {
  if (IS_WIN || !(front.length + back.length)) return cmd;
  const q = (l: string[]) => l.map((d) => `'${d.replace(/'/g, `'\\''`)}'`).join(':');
  return `export PATH=${[q(front), '"$PATH"', q(back)].filter(Boolean).join(':')}; ${cmd}`;
}

// ---------- installing ----------

/** Does it run? Asked the way later commands will run it. */
export async function verify(s: Software): Promise<{ ok: boolean; version: string; output: string }> {
  // CruzCode's helpers aren't on PATH: they're run by their full path
  const own = ownCopy(s);
  const sh = own && !s.core.length ? { file: path.join(own.dir, s.tool!.bin), args: s.check.split(' ') } : shellFor(s.check);
  // CruzCode's own copy when there is one, also where the computer's comes first on PATH
  const env = { ...process.env, ...(own ? { [pathKey()]: [...(s.bins ?? ['.']).map((b) => path.join(own.dir, b)), ...pathParts()].join(path.delimiter) } : {}) } as Record<string, string>;
  fs.mkdirSync(toolsDir(), { recursive: true });
  const r = await runTool(sh.file, sh.args, { cwd: toolsDir(), env, timeoutMs: 90_000 });
  const ok = r.ok && s.expect.test(r.output);
  return { ok, version: ok ? (r.output.match(/\d+(\.\d+)+/)?.[0] ?? '') : '', output: r.output };
}

export type Installed = { ok: boolean; version?: string; error?: string };
const busy = new Map<string, Promise<Installed>>();
/** Install without asking (the question comes first: offerInstall, or a click in Settings). ok only when it runs. */
export function installSoftware(s: Software, log: Log = () => {}, signal?: AbortSignal): Promise<Installed> {
  const now = busy.get(s.id);
  if (now) return now;
  const p = (async (): Promise<Installed> => {
    try {
      if (s.visible) return await throughWindow(s, log, signal);
      const bin = await download(s.id, s.tool!, log, signal);
      const own = ownCopy(s);
      if (!own) throw new Error(`${s.label} didn't unpack correctly. Try again.`);
      s.finish?.(own.dir);
      offerSoftwareOnPath();
      log(`Checking that ${s.label} works…`);
      const v = await verify(s);
      if (v.ok) return { ok: true, version: v.version };
      removeSoftware(s);
      return { ok: false, error: `${s.label} was downloaded, but it doesn't run on this computer, so CruzCode removed it again. It said: ${v.output.replaceAll(path.dirname(bin), '').slice(-600) || '(nothing)'}` };
    } catch (e: any) {
      return { ok: false, error: String(e?.message ?? e) };
    }
  })().finally(() => busy.delete(s.id));
  busy.set(s.id, p);
  return p;
}

/** Git and gh: open their installer and wait for the program to show up. */
const WINDOW_WAIT = 20 * 60_000;
async function throughWindow(s: Software, log: Log, signal?: AbortSignal): Promise<Installed> {
  openInstaller(s.visible!, path.join(HOME, 'tmp'));
  log(`Waiting for you to finish the ${s.label} installer window…`);
  for (const t0 = Date.now(); Date.now() - t0 < WINDOW_WAIT; ) {
    if (signal?.aborted) throw new Error('Stopped.');
    if (present(s)) {
      const v = await verify(s);
      if (v.ok) return { ok: true, version: v.version };
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { ok: false, error: `${s.label} still isn't there after 20 minutes. Finish its installer window, then try again.` };
}

/** Delete CruzCode's own copy (a plain delete: it can be downloaded again). */
export function removeSoftware(s: Software): boolean {
  if (!s.tool) return false;
  let any = false;
  for (let own = ownCopy(s); own; own = ownCopy(s)) {
    fs.rmSync(own.dir, { recursive: true, force: true, maxRetries: 3 });
    any = true;
    if (fs.existsSync(path.join(own.dir, s.tool.bin))) throw new Error(`${s.label} is in use. Stop what's using it, then try again.`);
  }
  offerSoftwareOnPath();
  return any;
}

// ---------- asking ----------

export const infoOf = (s: Software): InstallInfo => ({ id: s.id, name: s.label, why: s.why, size: s.tool?.size ?? s.size, from: s.from, note: s.note });
/** Ask about an install. The number of the option chosen, -1 when stopped, -2 when nobody is there to answer. */
export async function askInstall(info: InstallInfo, options: string[]): Promise<number> {
  if (!canAsk()) return -2;
  const question = `Install ${info.name}?`;
  if (!guiMode()) println([info.why, info.size && `Download: ${info.size}, from ${info.from}`, ...(info.items ?? []).map((i) => `- ${i.name}${i.about ? `: ${i.about}` : ''}`), info.note].filter(Boolean).join('\n'));
  return choose(question, options, 0, { install: info });
}

export type Offer = { result: 'installed' | 'declined' | 'nobody' | 'stopped' | 'failed'; version?: string; error?: string };
export async function offerInstall(s: Software, o: { signal?: AbortSignal; log?: Log } = {}): Promise<Offer> {
  const k = await askInstall(infoOf(s), ['Install', 'Not now']);
  if (k !== 0) return { result: k === -2 ? 'nobody' : k === -1 ? 'stopped' : 'declined' };
  // another chat may have installed it while this question was open
  if (present(s)) return { result: 'installed' };
  const r = await installSoftware(s, o.log, o.signal);
  return r.ok ? { result: 'installed', version: r.version } : { result: o.signal?.aborted ? 'stopped' : 'failed', error: r.error };
}

/** What the model is told. */
export function offerNote(s: Software, o: Offer): string {
  switch (o.result) {
    case 'installed':
      return `[${s.label} was missing. The user agreed, and CruzCode installed it${o.version ? ` (version ${o.version})` : ''} and checked that it runs.]`;
    case 'failed':
      return `[${s.label} is missing. The user agreed to install it, but that failed: ${o.error} ${s.label} is NOT installed. Don't try to install it yourself or run this again; tell the user plainly.]`;
    case 'declined':
      return `[${s.label} is missing. CruzCode asked the user, who chose not to install it now. Don't run this again and don't install it another way; do what you can without it, and say what is left undone.]`;
    case 'stopped':
      return `[${s.label} is missing and was not installed.]`;
    default:
      return `[${s.label} is missing, and nobody was there to agree to installing it. Don't install it another way; do what you can without it, and tell the user that this needs ${s.label}, which CruzCode can install (Settings → Software).]`;
  }
}

// ---------- noticing ----------

const SHELL_LINE = /^\S*sh: (?:line )?\d+: ([\w.+-]+): (?:command )?not found\s*$/gm;
const MISSING = [
  /(?:^|[\s:])([\w.+-]+): (?:command )?not found\s*$/gm, // bash, sh, dash
  /command not found: ([\w.+-]+)/g, // zsh
  /env: [‘'"]?([\w.+-]+)[’'"]?: No such file or directory/g,
  /'"?([\w.+-]+)"?' is not recognized as an internal/g, // cmd.exe
  /The term '([\w.+-]+)' is not recognized/g, // PowerShell
  /spawn ([\w.+-]+) ENOENT/g,
  /exec: "([\w.+-]+)": executable file not found/g,
];
/** The software a command failed for lack of, or null. What the output says is checked against what's really here. */
export function missingSoftware(output: string, command: string, failed: boolean): Software | null {
  const names: string[] = [];
  const all = (re: RegExp) => names.push(...[...output.matchAll(re)].map((m) => m[1].replace(/\.exe$/i, '')));
  all(SHELL_LINE); // said by the shell itself: counts even when the end of a pipe hid the failure
  if (/Unable to locate a Java Runtime/.test(output)) names.push('java', 'javac');
  if (/Python was not found; run without arguments/.test(output)) names.push('python');
  if (/xcode-select: (note: [Nn]o developer tools|error: .*(developer tools|developer path))|xcrun: error: invalid active developer path/i.test(output)) names.push(/\bgit\b/.test(command) ? 'git' : /\b(python3|pip3)\b/.test(command) ? 'python3' : '');
  if (failed) {
    MISSING.forEach(all);
    if (/no 'java' command could be found|JAVA_HOME (environment variable )?is not (set|defined)/i.test(output)) names.push('java');
  }
  for (const n of names) {
    const s = SOFTWARE.find((x) => x.core.includes(n) || x.also?.includes(n)) ?? SOFTWARE.find((x) => x.alias?.includes(n));
    if (!s || !available(s)) continue;
    const other = s.alias?.includes(n) && !s.core.includes(n);
    if (s.visible) widenPath();
    if (other ? !present(s) : !works(n)) return s;
  }
  return null;
}

// ---------- the list in Settings ----------

async function bytesIn(dir: string): Promise<number> {
  let n = 0;
  for (const e of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) n += await bytesIn(f);
    else if (e.isFile()) n += (await fs.promises.lstat(f).catch(() => null))?.size ?? 0;
  }
  return n;
}
const sizes = new Map<string, number>();
// what publishing and saved data use; only CruzCode itself runs these
const HELPERS: Software[] = [
  { id: 'pocketbase', label: 'PocketBase', why: 'Saves data and handles logins in the apps you build.', from: 'github.com/pocketbase', core: [], check: '--version', expect: /\d+\.\d+/, tool: TOOLS.pocketbase },
  { id: 'flyctl', label: 'flyctl', why: 'Publishes your apps to Fly.io.', from: 'github.com/superfly, made by Fly.io', core: [], check: 'version', expect: /\d+\.\d+/, tool: TOOLS.flyctl },
];
export const helperById = (id: string) => HELPERS.find((s) => s.id === id);

export type SoftwareRow = { id: string; name: string; why: string; from: string; size?: string; where: 'cruzcode' | 'computer' | 'none'; version: string; bytes: number; canInstall: boolean; error?: string };
/** Everything CruzCode can install, and what is here now (each one is run to find out). */
export async function listSoftware(): Promise<SoftwareRow[]> {
  return Promise.all(
    [...SOFTWARE, ...HELPERS].map(async (s) => {
      const own = ownCopy(s);
      const here = s.core.length ? present(s) : !!own;
      const v = here ? await verify(s) : null;
      if (own && !sizes.has(own.dir)) sizes.set(own.dir, await bytesIn(own.dir));
      return {
        id: s.id, name: s.label, why: s.why, from: s.from, size: s.tool?.size ?? s.size,
        where: own ? 'cruzcode' : here ? 'computer' : 'none',
        version: v?.version || own?.version || '',
        bytes: own ? sizes.get(own.dir)! : 0,
        canInstall: available(s),
        ...((own && !here) || (v && !v.ok) ? { error: 'It is here but doesn’t run.' } : {}),
      } as SoftwareRow;
    }),
  );
}
