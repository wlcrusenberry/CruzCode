// Web App and Mobile App projects: the starter app, installing its packages, the live preview, and what the preview
// reports back. The preview is the project's own dev server (Vite, or Expo for phones) behind a small proxy on
// 127.0.0.1 that adds an error reporter to the page, sends data calls to the project's PocketBase, and keeps the
// same address from day to day (the browser ties what an app saves to its address).
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { dataDir, templatesDir, writeAtomic } from './paths.ts';
import { DESIGN_PROBE, markSource } from './designprobe.ts';
import { IS_WIN, killTree } from './platform.ts';
import { ensureTool, npmCli, offerNodeOnPath, runTool, toolEnv } from './toolchain.ts';
import { tail } from './validate.ts';
import type { CheckResult } from './validate.ts';

export type BuildKind = 'web' | 'mobile';
export type AppPhase = 'off' | 'setup' | 'starting' | 'ready' | 'error';
export type AppProblem = { kind: 'compile' | 'runtime' | 'blank'; message: string; at: number };
export type AppState = { kind: BuildKind | null; phase: AppPhase; message: string; port: number; phone: { url: string } | null; problem: AppProblem | null; declined?: boolean };

type App = {
  root: string;
  kind: BuildKind;
  phase: AppPhase;
  message: string;
  proxy?: http.Server;
  lanProxy?: http.Server;
  port: number;
  devPort: number;
  child?: ChildProcess;
  output: string;
  lan: string | null;
  problem: AppProblem | null;
  /** it isn't running because the user said "Not now" to an install */
  declined?: boolean;
  loadedAt: number;
  used: number;
  /** the port of the project's PocketBase, when it has one running */
  dataPort: number;
  starting?: Promise<void>;
  stopped?: boolean; again?: boolean;
};

const apps = new Map<string, App>();
const listeners = new Set<(root: string) => void>();
/** Called with a project folder whenever its preview changes state. */
export const onApp = (fn: (root: string) => void) => (listeners.add(fn), () => listeners.delete(fn));
const changed = (a: App) => listeners.forEach((fn) => fn(a.root));
const set = (a: App, phase: AppPhase, message = '') => {
  a.phase = phase;
  a.message = message;
  changed(a);
};

// ---------- the project ----------

const readJson = (f: string): any => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
/** CruzCode's own notes about a project (its preview address…), in .cruzapp/ (not part of the app, never published). */
const notesFile = (root: string) => path.join(root, '.cruzapp', 'app.json');
export const readNotes = (root: string): Record<string, any> => readJson(notesFile(root)) ?? {};
export function saveNotes(root: string, patch: Record<string, any>) {
  fs.mkdirSync(path.join(root, '.cruzapp'), { recursive: true });
  writeAtomic(notesFile(root), JSON.stringify({ ...readNotes(root), ...patch }, null, 2), 0o600);
}

/** What kind of app a folder holds, or null. */
export function kindOf(root: string): BuildKind | null {
  const pkg = readJson(path.join(root, 'package.json'));
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  return 'expo' in deps ? 'mobile' : 'vite' in deps ? 'web' : null;
}

export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'my-app';

const TEXT = /\.(jsx?|json|html|css)$|^(gitignore|npmrc)$/;
/** Put the starter app in a folder. Files already there are never replaced; a folder with its own package.json is left alone. */
export function scaffoldApp(root: string, kind: BuildKind, name: string): boolean {
  if (fs.existsSync(path.join(root, 'package.json'))) return false;
  const from = path.join(templatesDir(), kind);
  if (!fs.existsSync(from)) throw new Error('The starter app is missing from this copy of CruzCode. Reinstall CruzCode.');
  const clean = name.replace(/["\\<>{}`\r\n]/g, '').trim().slice(0, 30) || 'My app';
  const copy = (d: string) => {
    for (const e of fs.readdirSync(path.join(from, d), { withFileTypes: true })) {
      const rel = path.join(d, e.name);
      if (e.isDirectory()) {
        copy(rel);
        continue;
      }
      // stored without the dot, so packaging tools don't leave them out
      const to = path.join(root, d, e.name === 'gitignore' || e.name === 'npmrc' ? `.${e.name}` : e.name);
      if (fs.existsSync(to)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const body = fs.readFileSync(path.join(from, rel));
      fs.writeFileSync(to, TEXT.test(e.name) && e.name !== 'package-lock.json' ? body.toString('utf8').replaceAll('__APP_NAME__', clean).replaceAll('__APP_SLUG__', slugOf(clean)) : body);
    }
  };
  copy('');
  return true;
}

/** The packages a project asks for, as one string: a change means installing again. */
function depsKey(root: string): string {
  const pkg = readJson(path.join(root, 'package.json')) ?? {};
  return crypto.createHash('sha256').update(JSON.stringify([pkg.dependencies ?? {}, pkg.devDependencies ?? {}])).digest('hex').slice(0, 16);
}
const stampFile = (root: string) => path.join(root, 'node_modules', '.cruz-installed');
export function needsInstall(root: string): boolean {
  if (!fs.existsSync(path.join(root, 'package.json'))) return false;
  try {
    return fs.readFileSync(stampFile(root), 'utf8') !== depsKey(root);
  } catch {
    return true;
  }
}

/** Why packages weren't installed: in words for the model, and for the user. fixable: the model can put it right. */
export type PackageAnswer = { forModel: string; forUser: string; fixable?: boolean };
/** Asked before npm runs. Set by the app; without it (tests, scripts) nothing is asked. */
let packageGate: ((root: string) => Promise<PackageAnswer | null>) | null = null;
export const setPackageGate = (fn: typeof packageGate) => (packageGate = fn);
/** Stop waiting (for an answer in the window, say) when the reply is stopped. */
export const orStop = <T>(p: Promise<T>, signal?: AbortSignal): Promise<T> =>
  signal
    ? new Promise((resolve, reject) => {
        const stop = () => reject(new Error('Stopped.'));
        if (signal.aborted) stop();
        signal.addEventListener('abort', stop, { once: true });
        p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
      })
    : p;
/** The packages the project names itself that aren't in node_modules. */
const absent = (root: string): string[] => {
  const pkg = readJson(path.join(root, 'package.json')) ?? {};
  return Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).filter((n) => !fs.existsSync(path.join(root, 'node_modules', n, 'package.json')));
};

type InstallResult = CheckResult & { answer?: PackageAnswer };
/** No npm settings in the project, or only harmless switches like the starter's own. */
function plainNpmrc(root: string): boolean {
  let mine: string;
  try {
    mine = fs.readFileSync(path.join(root, '.npmrc'), 'utf8');
  } catch (e: any) {
    return e?.code === 'ENOENT';
  }
  // harmless switches only: nothing that names a place, a program or a key
  return mine.split(/\r?\n/).every((l) => /^\s*([#;].*)?$|^\s*(fund|audit|loglevel|legacy-peer-deps|save-exact|engine-strict|progress|update-notifier)\s*=\s*\w+\s*$|^\s*ignore-scripts\s*=\s*true\s*$/.test(l));
}

const lockPrint = (f: string): string => {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  } catch {
    return '';
  }
};
/** Lock files npm wrote here for CruzCode, by app folder. Kept in CruzCode's data folder, where the project can't write. */
const locksFile = () => path.join(dataDir(), 'locks.json');
const myLocks = (root: string): string[] => {
  const l = readJson(locksFile());
  return l && Object.hasOwn(l, root) && Array.isArray(l[root]) ? l[root] : [];
};
export function keepLock(root: string) {
  const print = lockPrint(path.join(root, 'package-lock.json'));
  const mine = myLocks(root);
  if (!print || mine.at(-1) === print) return;
  const from = [`${(process.env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/+$/, '')}/`, 'https://registry.npmjs.org/'];
  if (Object.values((readJson(path.join(root, 'package-lock.json'))?.packages ?? {}) as Record<string, any>).some((p) => p?.link || (p?.resolved && !from.some((u) => String(p.resolved).startsWith(u))))) return;
  fs.mkdirSync(dataDir(), { recursive: true });
  // a few, as going back to a checkpoint brings an older one back
  writeAtomic(locksFile(), JSON.stringify({ ...readJson(locksFile()), [root]: [...mine.filter((p) => p !== print), print].slice(-50) }), 0o600);
}
/** A lock file decides what is really installed, whatever package.json says. One that isn't the starter's or npm's own
 *  work here is dropped, and npm writes a new one. */
export function lockFromNpm(root: string) {
  const f = path.join(root, 'package-lock.json');
  const print = lockPrint(f);
  if (print && (['web', 'mobile'].some((k) => lockPrint(path.join(templatesDir(), k, 'package-lock.json')) === print) || myLocks(root).includes(print))) return;
  // npm's own copy too, or it would start from that one
  for (const x of [f, path.join(root, 'node_modules', '.package-lock.json')]) fs.rmSync(x, { force: true });
}
/** Ways to bring in packages that nobody would be asked about. */
export function hiddenPackages(root: string): string {
  for (const n of ['npm-shrinkwrap.json', 'yarn.lock']) if (fs.existsSync(path.join(root, n))) return `Delete the ${n} file: this app’s packages are listed in package.json only.`;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg?.workspaces !== undefined) return 'Take “workspaces” out of package.json: this is one app, with its packages listed in package.json only.';
  } catch (e: any) {
    if (e?.code !== 'ENOENT') return `package.json isn’t valid JSON (${e.message}). Write it again as plain JSON.`; // npm forgives some things that would hide packages from us
  }
  return '';
}

const installing = new Map<string, Promise<InstallResult>>();
/** Install the project's packages: exact versions, and never running the packages' own install scripts. */
export function installApp(root: string, log: (t: string) => void = () => {}, signal?: AbortSignal): Promise<InstallResult> {
  const busy = installing.get(root);
  if (busy) return orStop(busy, signal);
  const p = (async (): Promise<InstallResult> => {
    const hidden = hiddenPackages(root);
    if (hidden) return { label: 'packages', ok: false, output: hidden, ms: 0 };
    if (packageGate) log('Waiting for your answer…');
    const answer = await packageGate?.(root);
    if (answer) return { label: 'packages', ok: false, output: answer.forModel, ms: 0, answer };
    // packages come from npm only: not from an address the project's own files name
    if (!plainNpmrc(root)) return { label: 'packages', ok: false, output: 'Delete the .npmrc file: CruzCode gets packages from npmjs.com and needs no settings for it.', ms: 0 };
    const hiddenNow = hiddenPackages(root);
    if (hiddenNow) return { label: 'packages', ok: false, output: hiddenNow, ms: 0 };
    lockFromNpm(root);
    const t0 = Date.now();
    const node = await ensureTool('node', log);
    offerNodeOnPath();
    const npm = npmCli(node);
    const fresh = !fs.existsSync(path.join(root, 'node_modules'));
    const flags = ['--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'];
    log(fresh ? 'Getting the app’s building blocks (once per app)…' : 'Adding new packages…');
    let r = fresh && fs.existsSync(path.join(root, 'package-lock.json')) ? await runTool(node, [npm, 'ci', ...flags], { cwd: root, signal, timeoutMs: 8 * 60_000 }) : null;
    if (!r?.ok) r = await runTool(node, [npm, 'install', ...flags], { cwd: root, signal, timeoutMs: 8 * 60_000 });
    // phone apps: packages must be the versions that match this Expo release
    const expo = path.join(root, 'node_modules', 'expo', 'bin', 'cli');
    if (r.ok && !fresh && fs.existsSync(expo)) {
      const fix = await runTool(node, [expo, 'install', '--fix'], { cwd: root, signal, timeoutMs: 4 * 60_000, env: toolEnv({ CI: '1', npm_config_ignore_scripts: 'true' }) });
      if (!fix.ok) log('Some packages may not match this Expo version.');
    }
    if (r.ok) keepLock(root);
    // npm can say all is well with a package left out: look for each one
    const gone = r.ok ? absent(root) : [];
    if (gone.length) return { label: 'packages', ok: false, output: `npm finished, but these packages are not in node_modules: ${gone.join(', ')}`, ms: Date.now() - t0 };
    if (r.ok) fs.writeFileSync(stampFile(root), depsKey(root));
    const offline = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT/.test(r.output);
    return { label: 'packages', ok: r.ok, output: offline ? 'The packages could not be downloaded: there is no internet connection.' : tail(r.output, 40), ms: Date.now() - t0 };
  })().finally(() => installing.delete(root));
  installing.set(root, p);
  return p;
}

// ---------- the preview ----------

/** A clicked link to another site goes to the CruzCode window, which asks before opening it (same as app/src/lib/links.ts). */
export const LINKS = `addEventListener('click',function(e){var a=e.isTrusted&&!e.defaultPrevented&&parent!==window&&e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.getAttribute('href');if(location.protocol==='about:'&&!/^(https?:|mailto:|[/][/])/i.test(h)){if(/^javascript:/i.test(h))return;e.preventDefault();if(h[0]==='#'){var t=document.getElementById(decodeURIComponent(h.slice(1)));t?t.scrollIntoView():scrollTo(0,0)}return}if(/^(https?|mailto):/.test(a.href)&&a.protocol+a.host!==location.protocol+location.host){e.preventDefault();parent.postMessage({cruzOpen:a.href},'*')}});`;
/** Runs in every previewed page before the app: tells the CruzCode window what loaded and what went wrong. */
export const REPORTER = `${LINKS}(()=>{if(parent===window)return;const send=(kind,data)=>parent.postMessage({cruzPreview:true,kind,data:String(data).slice(0,4000)},'*');
let n=0;const bad=(k,m)=>{if(m&&n++<20)send(k,m)};
addEventListener('error',e=>{if(e.message&&!/ResizeObserver loop/.test(e.message))bad('runtime',e.message+(e.error&&e.error.stack?'\\n'+String(e.error.stack).split('\\n').slice(0,6).join('\\n'):''))});
addEventListener('unhandledrejection',e=>bad('runtime',e.reason&&(e.reason.stack||e.reason.message)||e.reason));
const go=()=>send('route',location.pathname+location.search+location.hash);for(const k of['pushState','replaceState']){const f=history[k];history[k]=function(){const r=f.apply(this,arguments);go();return r}}addEventListener('popstate',go);addEventListener('hashchange',go);
const overlay=()=>{const o=document.querySelector('vite-error-overlay');const t=o&&o.shadowRoot&&o.shadowRoot.querySelector('.message');return t&&t.textContent};
addEventListener('load',()=>{send('loaded',location.href);go();let was='';setInterval(()=>{const t=overlay()||'';if(t!==was){was=t;send(t?'compile':'fixed',t)}},300);
setTimeout(()=>{const r=document.getElementById('root');if(!overlay()&&r&&!r.innerText.trim()&&!r.querySelector('img,svg,canvas,video,input,button'))send('blank','The page is empty.')},2500)});
addEventListener('message',e=>{if(e.source===parent&&e.data&&e.data.cruz==='back')history.back()})})();`;

const freePort = (host = '127.0.0.1', want = 0): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', (e) => (want ? freePort(host).then(resolve, reject) : reject(e)));
    s.listen(want, host, () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

/** This computer's address on the home or office network. */
export async function lanAddress(): Promise<string | null> {
  const all = Object.entries(os.networkInterfaces()).flatMap(([n, l]) => (l ?? []).map((a) => ({ n, ...a })));
  const ok = all.filter((a) => a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address) && !/^(utun|docker|br-|veth|virbr|vmnet|vboxnet|bridge|tailscale)|vEthernet|VirtualBox|VMware|WSL|Hyper-V|Loopback/i.test(a.n));
  // the one that leads to the internet is the one a phone shares; asking for the route sends nothing
  const main = await new Promise<string>((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (x = '') => (s.close(), resolve(x));
    s.once('error', () => done());
    s.connect(53, '192.0.2.1', () => done(s.address().address));
  }).catch(() => '');
  return (ok.find((a) => a.address === main) ?? ok[0])?.address ?? null;
}

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="1"><style>body{font:15px system-ui;display:grid;place-items:center;height:95vh;margin:0;color:#57534e;background:#fafaf9;text-align:center}b{color:#1c1917}</style><div><b>${title}</b><br>${text}</div>`;

/** What another device on the network may ask for. The dev server hands out any file in the project and takes commands
 *  meant for the developer, so a phone gets only what Expo Go needs, and the app's own data without its admin side. */
export function phoneMayAsk(method: string, raw: string, socket = false): boolean {
  let url = raw;
  for (let i = 0; i < 4; i++) url = url.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  if (/\\|\.cruzapp|\.\.(\/|$)|(^|[\/=?&])\.(env|git|npmrc|ssh)|_superusers|pbc_3142635823/i.test(url)) return false;
  const p = url.split('?')[0];
  if (socket) return p === '/hot' || p === '/message';
  if (p.startsWith('/api/')) return /^\/api\/(collections\/[A-Za-z0-9_]+\/|files\/|realtime$|health$)/.test(p);
  return method === 'GET' || method === 'HEAD' || (method === 'POST' && p === '/logs');
}

/** The app behind one address: this computer's own (always), or its Wi-Fi address while a phone is connected. */
function startProxy(a: App, host: string): Promise<http.Server> {
  const allowed = (host = '') => host === `127.0.0.1:${a.port}` || host === `localhost:${a.port}` || (!!a.lan && host === `${a.lan}:${a.port}`);
  // another website open in the browser can send requests here too: only pages from this address count
  const foreign = (h: http.IncomingHttpHeaders) => !!h.origin && !(/^http:\/\//.test(h.origin) && allowed(h.origin.slice(7)));
  const isData = (url = '') => url.startsWith('/api/') && a.dataPort > 0;
  const headersFor = (h: http.IncomingHttpHeaders, port: number) => {
    const out: http.OutgoingHttpHeaders = { ...h, host: `127.0.0.1:${port}` };
    // cookies don't know about ports: a paired phone's key to CruzCode itself must not reach the app being built
    const keep = String(h.cookie ?? '').split(';').filter((c) => c.trim() && !/^\s*cruz_/.test(c)).join(';').trim();
    if (keep) out.cookie = keep;
    else delete out.cookie;
    if (out.origin) out.origin = `http://127.0.0.1:${port}`;
    delete out['accept-encoding']; // pages are edited on the way through
    return out;
  };
  const srv = http.createServer((req, res) => {
    // only this computer's own address (or, while a phone is connected, its network address): no DNS rebinding
    if (!allowed(req.headers.host) || foreign(req.headers)) return void res.writeHead(403).end('Not allowed');
    if (host !== '127.0.0.1' && !phoneMayAsk(req.method ?? 'GET', req.url ?? '/')) return void res.writeHead(403).end('Not allowed');
    const data = isData(req.url);
    const port = data ? a.dataPort : a.devPort;
    if (!port) return void res.writeHead(200, { 'content-type': 'text/html' }).end(page('Starting your app…', 'It appears here in a moment.'));
    const headers = headersFor(req.headers, port);
    // the app's own code, and the React build it uses: marked, so a click in the preview leads back to the code. A new
    // address for that build, as browsers keep the unmarked one for a year
    const file = (req.url ?? '').split('?')[0];
    const code = a.kind === 'web' && host === '127.0.0.1' && !data && (/^\/src\/.*\.[jt]sx?$/.test(file) || /react_jsx-dev-runtime\.js$/.test(file));
    if (code) for (const h of ['if-none-match', 'if-modified-since']) delete headers[h];
    const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers }, (r) => {
      const html = !data && /text\/html/.test(r.headers['content-type'] ?? '');
      const js = code && /javascript/.test(r.headers['content-type'] ?? '');
      if (!html && !js) {
        res.writeHead(r.statusCode ?? 502, r.headers);
        return void r.pipe(res);
      }
      const parts: Buffer[] = [];
      r.on('data', (d) => parts.push(d));
      r.on('end', () => {
        const body = Buffer.concat(parts).toString('utf8');
        const h = { ...r.headers };
        for (const k of ['content-length', 'transfer-encoding', 'content-encoding', 'etag']) delete h[k];
        res.writeHead(r.statusCode ?? 200, { ...h, 'cache-control': 'no-store' });
        if (js) return void res.end(markSource(body).replace(/(react_jsx-dev-runtime\.js\?v=[\w-]+)(?=["'])/g, '$1&cruz=1'));
        const tag = `<script>${REPORTER}</script>${host === '127.0.0.1' ? `<script>${DESIGN_PROBE}</script>` : ''}`;
        res.end(/<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, (m) => m + tag) : tag + body);
      });
    });
    up.on('error', () => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(200, { 'content-type': 'text/html' }).end(page('Starting your app…', 'It appears here in a moment.'));
    });
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  // live updates travel over a web socket
  srv.on('upgrade', (req, sock, head) => {
    if (!allowed(req.headers.host) || foreign(req.headers) || !a.devPort || (host !== '127.0.0.1' && !phoneMayAsk('GET', req.url ?? '/', true))) return void sock.destroy();
    const up = net.connect(a.devPort, '127.0.0.1', () => {
      const h = headersFor(req.headers, a.devPort);
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
      if (head.length) up.write(head);
      up.pipe(sock).pipe(up);
    });
    const end = () => (up.destroy(), sock.destroy());
    up.on('error', end);
    sock.on('error', end);
    up.on('close', end);
    sock.on('close', end);
  });
  // closing also ends the live-update sockets, which Node no longer counts as the server's own
  const socks = new Set<net.Socket>();
  sockets.set(srv, socks);
  srv.on('connection', (c) => (socks.add(c), c.on('close', () => socks.delete(c))));
  const listen = (tries: number): Promise<http.Server> =>
    new Promise<http.Server>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(a.port, host, () => {
        srv.off('error', reject);
        srv.on('error', () => {});
        resolve(srv);
      });
    }).catch(async (e) => {
      if (e?.code !== 'EADDRINUSE' || !tries) throw e;
      await new Promise((r) => setTimeout(r, 200)); // the last one is still closing
      return listen(tries - 1);
    });
  return listen(10);
}

// a dev server whose CruzCode is gone (a crash, a forced quit) ends itself: its input closes. Not in its own helpers.
const TETHER = `data:text/javascript,import{isMainThread as m}from'node:worker_threads';if(m&&!process.send){process.stdin.on('end',()=>process.exit(0));process.stdin.resume()}`;

async function startDev(a: App) {
  const node = await ensureTool('node');
  a.devPort = 0;
  const port = await freePort();
  const web = path.join(a.root, 'node_modules', 'vite', 'bin', 'vite.js');
  const expo = path.join(a.root, 'node_modules', 'expo', 'bin', 'cli');
  const args = a.kind === 'web' ? [web, '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--clearScreen', 'false'] : [expo, 'start', '--localhost', '--port', String(port)];
  if (!fs.existsSync(args[0])) throw new Error('The app’s packages aren’t installed yet.');
  const env = toolEnv(a.lan ? { EXPO_PACKAGER_PROXY_URL: `http://${a.lan}:${a.port}` } : {});
  if (a.stopped) return;
  delete env.CI; // Expo stops watching for changes when it thinks it's on a build server
  const child = spawn(node, ['--import', TETHER, ...args], { cwd: a.root, env, detached: !IS_WIN, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  a.child = child;
  a.output = '';
  child.stdin!.on('error', () => {});
  const add = (b: Buffer) => (a.output = (a.output + b.toString().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')).slice(-20_000));
  child.stdout!.on('data', add);
  child.stderr!.on('data', add);
  child.on('error', (e) => (a.output += e.message));
  child.on('exit', () => {
    if (a.child !== child) return;
    a.child = undefined;
    a.devPort = 0;
    if (!a.stopped && a.phase === 'ready') set(a, 'error', `The preview stopped by itself.\n${tail(a.output.trim(), 12)}`);
  });
  const t0 = Date.now();
  while (Date.now() - t0 < 90_000) {
    if (a.stopped) return;
    if (a.child !== child) throw new Error(`The preview couldn't start.\n${tail(a.output.trim(), 15)}`);
    const up = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(20_000), headers: { accept: 'text/html' } }).then((r) => (void r.body?.cancel(), true), () => false);
    if (up && !a.stopped) {
      a.devPort = port;
      return;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  stopChild(a); // or the next try would take it for a running preview
  throw new Error(`The preview took too long to start.\n${tail(a.output.trim(), 15)}`);
}

const MAX_RUNNING = 2;
function appOf(root: string, kind: BuildKind): App {
  let a = apps.get(root);
  if (!a) {
    a = { root, kind, phase: 'off', message: '', port: 0, devPort: 0, output: '', lan: null, problem: null, loadedAt: 0, used: 0, dataPort: 0 };
    apps.set(root, a);
  }
  a.kind = kind;
  a.used = Date.now();
  return a;
}

/** Tells the app window that a preview address may be shown (the shell refuses every other page). Set by the server. */
let allowOrigin: (port: number) => Promise<void> = async () => {};
export const setAllowOrigin = (fn: typeof allowOrigin) => (allowOrigin = fn);

/** Get a project's preview running: tools, packages, dev server. Safe to call again at any time. */
export function openApp(root: string, kind: BuildKind): Promise<void> {
  const a = appOf(root, kind);
  if (a.starting) {
    if (!a.stopped) return a.starting;
    // stopped while it was starting, and wanted again: let that start wind down, then begin afresh
    a.again = true;
    return a.starting.then(() => (a.again || a.starting ? openApp(root, kind) : undefined));
  }
  a.again = false;
  if (a.phase === 'ready' && a.child && !needsInstall(root)) return Promise.resolve();
  a.stopped = false;
  a.declined = false;
  a.starting = (async () => {
    try {
      // two at a time: phone previews use a lot of memory, and the model needs it more
      const others = [...apps.values()].filter((x) => x !== a && x.child).sort((x, y) => x.used - y.used);
      while (others.length >= MAX_RUNNING) stopApp(others.shift()!.root);
      if (needsInstall(root)) {
        set(a, 'setup', 'Getting ready…');
        stopChild(a);
        const r = await installApp(root, (t) => void (a.stopped || set(a, 'setup', t)));
        if (r.answer) throw Object.assign(new Error(r.answer.forUser), { declined: !r.answer.fixable });
        if (!r.ok) throw new Error(`The app's packages couldn't be installed.\n${r.output}`);
      }
      if (a.stopped) return;
      set(a, 'starting', 'Starting the preview…');
      if (!a.proxy) {
        a.port = await freePort('127.0.0.1', Number(readNotes(root).previewPort) || 0);
        const p = await startProxy(a, '127.0.0.1');
        if (a.stopped) return closeProxy(p);
        a.proxy = p;
        saveNotes(root, { previewPort: a.port });
      }
      if (a.lan && !a.lanProxy) {
        // that address only, never every network. If the Wi-Fi has changed, sharing ends and the preview here goes on
        const p = await startProxy(a, a.lan).catch(() => undefined);
        if (a.stopped) return closeProxy(p);
        a.lanProxy = p;
        if (!a.lanProxy) a.lan = null;
      }
      await allowOrigin(a.port);
      if (a.stopped) return;
      if (!a.child) await startDev(a);
      a.problem = null;
      if (!a.stopped) set(a, 'ready');
    } catch (e: any) {
      a.declined = !!e?.declined;
      if (!a.stopped) set(a, 'error', String(e?.message ?? e));
    } finally {
      a.starting = undefined;
    }
  })();
  return a.starting;
}

function stopChild(a: App) {
  const c = a.child;
  a.child = undefined;
  a.devPort = 0;
  if (c) killTree(c, 'SIGKILL');
}
const sockets = new WeakMap<http.Server, Set<net.Socket>>();
function closeProxy(srv?: http.Server) {
  srv?.close();
  if (srv) sockets.get(srv)?.forEach((c) => c.destroy());
}
export function stopApp(root: string) {
  const a = apps.get(root);
  if (!a) return;
  a.stopped = true;
  a.again = false;
  stopChild(a);
  closeProxy(a.proxy);
  a.proxy = undefined;
  closeProxy(a.lanProxy);
  a.lanProxy = undefined;
  a.lan = null;
  set(a, 'off');
}
export async function restartApp(root: string, kind: BuildKind) {
  const a = appOf(root, kind);
  await a.starting?.catch(() => {});
  const lan = a.lan;
  stopApp(root);
  a.lan = lan && (await lanAddress()); // the network may be another one by now
  await openApp(root, kind);
}
export const stopAllApps = () => [...apps.keys()].forEach(stopApp);

/** Show the app on a real phone (Expo Go) on the same network, or stop doing that. Only ever turned on by the user. */
export async function phoneMode(root: string, on: boolean): Promise<void> {
  const a = appOf(root, 'mobile');
  await a.starting?.catch(() => {});
  const lan = on ? await lanAddress() : null;
  if (on && !lan) throw new Error('This computer isn’t on a Wi-Fi or office network, so a phone can’t reach it. Connect to the same Wi-Fi as the phone.');
  if (a.lan === lan && a.phase === 'ready') return;
  stopChild(a);
  closeProxy(a.lanProxy);
  a.lanProxy = undefined;
  a.lan = lan;
  await openApp(root, 'mobile');
  if (on && a.phase === 'error') throw new Error(a.message);
  if (on && !a.lan) throw new Error('This computer’s network changed. Try again.');
}

export function appState(root: string): AppState {
  const a = apps.get(root);
  if (!a) return { kind: kindOf(root), phase: 'off', message: '', port: 0, phone: null, problem: null };
  a.used = Date.now();
  return { kind: a.kind, phase: a.phase, message: a.message, port: a.port, phone: a.lan && a.phase === 'ready' ? { url: `exp://${a.lan}:${a.port}` } : null, problem: a.problem, declined: a.phase === 'error' && !!a.declined };
}
export const setDataPort = (root: string, port: number) => {
  const a = apps.get(root);
  if (a) a.dataPort = port;
};

/** What the previewed page said (passed on by the CruzCode window). */
export function reportFromPage(root: string, kind: string, data: string) {
  const a = apps.get(root);
  if (!a) return;
  if (kind === 'loaded') {
    a.loadedAt = Date.now();
    if (a.problem?.kind !== 'compile') a.problem = null;
  } else if (kind === 'fixed') a.problem = null;
  else if (kind === 'runtime' || kind === 'compile' || kind === 'blank') {
    if (kind === 'blank' && a.problem) return; // an error says more
    if (a.problem?.kind === kind && a.problem.message === data) return;
    a.problem = { kind, message: String(data).replaceAll(`http://127.0.0.1:${a.port}`, '').replaceAll(root, '').slice(0, 3000), at: Date.now() };
  } else return;
  changed(a);
}

/** Does the app compile? Web: a real build (into .cruzapp/, not the project). Phone: the bundle its dev server makes. */
/** A build error without colors, the project's path or the build tool's own stack trace: just what's wrong and where. */
const plain = (t: string, root: string) =>
  t.replace(/\x1b\[[0-9;]*m/g, '').replaceAll(root, '').split('\n').filter((l) => !/^\s+at .*(node_modules|node:internal|file:)/.test(l) && !/^\s*(errors: \[Getter|\}$)/.test(l)).join('\n');

export async function compileCheck(root: string, kind: BuildKind, signal?: AbortSignal): Promise<CheckResult> {
  const t0 = Date.now();
  const node = await ensureTool('node');
  if (kind === 'web') {
    const r = await runTool(node, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', path.join('.cruzapp', 'build'), '--emptyOutDir', '--logLevel', 'warn'], { cwd: root, signal, timeoutMs: 3 * 60_000 });
    return { label: 'the app builds', ok: r.ok, output: tail(plain(r.output, root), 40), ms: Date.now() - t0 };
  }
  const a = apps.get(root);
  if (!a?.devPort) await openApp(root, kind);
  const port = apps.get(root)?.devPort;
  if (!port) return { label: 'the app builds', ok: false, output: apps.get(root)?.message || 'The preview is not running.', ms: Date.now() - t0 };
  for (const platform of ['web', 'ios', 'android']) {
    const entry = platform === 'web' ? (await fetch(`http://127.0.0.1:${port}/`, { headers: { accept: 'text/html' } }).then((r) => r.text())).match(/<script[^>]+src="([^"]+\.bundle[^"]*)"/)?.[1]?.replaceAll('&amp;', '&') : `/index.bundle?platform=${platform}&dev=true&minify=false`;
    if (!entry) continue;
    const r = await fetch(new URL(entry, `http://127.0.0.1:${port}`), { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000) });
    const body = await r.text();
    if (r.ok) continue;
    let msg = body;
    try {
      msg = JSON.parse(body).message ?? body;
    } catch {}
    return { label: 'the app builds', ok: false, output: tail(plain(String(msg), root), 40), ms: Date.now() - t0 };
  }
  return { label: 'the app builds', ok: true, output: '', ms: Date.now() - t0 };
}

/** Load the app fresh in the open preview and see whether it runs. Null when no preview is on screen to ask. */
export async function runtimeCheck(root: string, reload: () => void, signal?: AbortSignal): Promise<CheckResult | null> {
  const a = apps.get(root);
  if (!a || a.phase !== 'ready' || !a.loadedAt) return null;
  const t0 = Date.now();
  a.problem = null;
  a.loadedAt = 0;
  reload();
  while (!a.loadedAt && Date.now() - t0 < 12_000 && !signal?.aborted) await new Promise((r) => setTimeout(r, 100));
  if (!a.loadedAt) return ((a.loadedAt = 1), null);
  const t1 = Date.now();
  while (Date.now() - t1 < 3200 && !a.problem && !signal?.aborted) await new Promise((r) => setTimeout(r, 100));
  // (read again: the page reports while this waits)
  const p = (apps.get(root) as App).problem as AppProblem | null;
  return { label: 'the app runs', ok: !p, output: p ? (p.kind === 'blank' ? 'The app opened but the page is blank. Render something visible.' : p.message) : '', ms: Date.now() - t0 };
}
