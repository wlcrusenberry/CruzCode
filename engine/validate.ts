// Automatic validation. After the model finishes a task in Project mode, CruzCode runs the project's own checks
// (install if needed, type-check, build, tests) plus syntax checks of the files that changed, and hands any
// failure back to the model to fix. In chat, HTML artifacts get their scripts syntax-checked the same way.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { shellFor, findBash, killTree, IS_WIN } from './platform.ts';
import { available, hasProgram, present, softwareById, withOwnPath } from './software.ts';
import type { Software } from './software.ts';

export type Check = { label: string; cmd: string; timeoutMs: number };
export type CheckResult = { label: string; ok: boolean; output: string; ms: number };

const has = (bin: string) => hasProgram(bin);
const exists = (root: string, p: string) => fs.existsSync(path.join(root, p));
// quote for the shell runCheck will use: bash/sh single quotes, or cmd.exe double quotes
// checks run in cmd.exe on Windows (see shellFor's native), so quote for it there
const q = (s: string) => (IS_WIN ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`);
const python = () => (has('python3') ? 'python3' : IS_WIN && has('python') ? 'python' : null);
const MIN = 60_000;

/** Software this project's checks need and this computer doesn't have: offered before they'd be left out. */
export function missingForChecks(root: string, changed: string[]): Software[] {
  const rel = changed.map((f) => (path.isAbsolute(f) ? path.relative(root, f) : f)).filter((f) => !f.startsWith('..') && !/node_modules/.test(f) && exists(root, f));
  const need = [exists(root, 'package.json') && 'node', exists(root, 'Cargo.toml') && 'rust', exists(root, 'go.mod') && 'go', rel.some((f) => f.endsWith('.py')) && 'python'];
  return need.flatMap((id) => (id ? [softwareById(id)!] : [])).filter((s) => available(s) && !present(s));
}

/** The checks to run for this project, given the files changed in this task (relative paths). */
export function detectChecks(root: string, changed: string[]): Check[] {
  const checks: Check[] = [];
  const rel = changed.map((f) => (path.isAbsolute(f) ? path.relative(root, f) : f)).filter((f) => f && !f.startsWith('..') && !/node_modules|\/dist\/|^dist\/|\/build\/|^build\//.test(f) && exists(root, f));
  let pkg: any = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {}

  if (pkg && has('npm')) {
    const pm = exists(root, 'pnpm-lock.yaml') && has('pnpm') ? 'pnpm' : exists(root, 'yarn.lock') && has('yarn') ? 'yarn' : 'npm';
    const deps = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).length;
    if (deps && !exists(root, 'node_modules')) checks.push({ label: `${pm} install`, cmd: pm === 'npm' ? 'npm install --no-audit --no-fund' : `${pm} install`, timeoutMs: 6 * MIN });
    const s = pkg.scripts ?? {};
    const run = (n: string) => (pm === 'npm' ? `npm run ${n} --silent` : `${pm} run ${n}`);
    const tc = ['typecheck', 'type-check', 'check-types', 'tsc'].find((n) => s[n]);
    if (tc) checks.push({ label: run(tc), cmd: run(tc), timeoutMs: 4 * MIN });
    else if (exists(root, 'tsconfig.json') && (exists(root, 'node_modules/.bin/tsc') || exists(root, 'node_modules/typescript')) && !/tsc/.test(s.build ?? '')) checks.push({ label: 'tsc --noEmit', cmd: 'npx --no-install tsc --noEmit', timeoutMs: 4 * MIN });
    if (s.build) checks.push({ label: run('build'), cmd: run('build'), timeoutMs: 6 * MIN });
    if (s.test && !/no test specified/.test(s.test) && !/\b(watch|--watch)\b/.test(s.test)) checks.push({ label: run('test'), cmd: run('test'), timeoutMs: 6 * MIN });
  }
  if (exists(root, 'Cargo.toml') && has('cargo')) checks.push({ label: 'cargo check', cmd: 'cargo check --quiet', timeoutMs: 8 * MIN });
  if (exists(root, 'go.mod') && has('go')) checks.push({ label: 'go build + vet', cmd: 'go build ./... && go vet ./...', timeoutMs: 6 * MIN });
  if (exists(root, 'Package.swift') && has('swift')) checks.push({ label: 'swift build', cmd: 'swift build', timeoutMs: 10 * MIN });
  const py = rel.filter((f) => f.endsWith('.py'));
  const pyBin = py.length ? python() : null;
  if (pyBin) checks.push({ label: `python syntax (${py.length} file${py.length > 1 ? 's' : ''})`, cmd: `${pyBin} -m py_compile ${py.map(q).join(' ')}`, timeoutMs: MIN });
  if (pyBin && (exists(root, 'tests') || exists(root, 'pytest.ini')) && spawnSync(pyBin, ['-c', 'import pytest'], { cwd: root, windowsHide: true }).status === 0)
    checks.push({ label: 'pytest', cmd: `${pyBin} -m pytest -q -x`, timeoutMs: 6 * MIN });
  const sh = rel.filter((f) => /\.(sh|bash|zsh)$/.test(f));
  if (sh.length && findBash()) checks.push({ label: `shell syntax (${sh.length})`, cmd: sh.map((f) => `${q(findBash()!)} -n ${q(f)}`).join(' && '), timeoutMs: MIN });
  const swift = rel.filter((f) => f.endsWith('.swift'));
  if (swift.length && !exists(root, 'Package.swift') && has('swiftc')) checks.push({ label: `swift syntax (${swift.length})`, cmd: `swiftc -parse ${swift.map(q).join(' ')}`, timeoutMs: 2 * MIN });
  return checks;
}

/** Checks done in-process: JS syntax of changed plain .js/.mjs files, and HTML pages (inline scripts, local links). */
export function staticChecks(root: string, changed: string[]): CheckResult[] {
  const out: CheckResult[] = [];
  const files = changed.map((f) => (path.isAbsolute(f) ? f : path.join(root, f))).filter((f) => fs.existsSync(f) && !/node_modules/.test(f));
  const problems: string[] = [];
  let n = 0;
  for (const f of files) {
    const relp = path.relative(root, f);
    if (/\.(m?js|cjs)$/.test(f)) {
      n++;
      const e = jsSyntaxError(fs.readFileSync(f, 'utf8'), f.endsWith('.mjs'));
      if (e) problems.push(`${relp}: ${e}`);
    } else if (/\.html?$/.test(f)) {
      n++;
      problems.push(...htmlProblems(fs.readFileSync(f, 'utf8'), path.dirname(f)).map((p) => `${relp}: ${p}`));
    }
  }
  if (n) out.push({ label: `syntax check (${n} file${n > 1 ? 's' : ''})`, ok: !problems.length, output: problems.join('\n'), ms: 0 });
  return out;
}

/** A syntax error in JavaScript source, or null. Scripts with import/export are checked as modules. */
export function jsSyntaxError(code: string, module = false): string | null {
  const isModule = module || /^\s*(import\s[\w{*'"]|export\s)/m.test(code);
  try {
    if (isModule) {
      // vm modules need a flag; strip import/export lines enough to parse the rest as a function body
      const body = code.replace(/^\s*import\s[^;]*?from\s*['"][^'"]+['"];?/gm, '').replace(/^\s*import\s*['"][^'"]+['"];?/gm, '').replace(/^\s*export\s+default\s+/gm, 'void ').replace(/^\s*export\s+(?=(async\s+)?function|class|const|let|var)/gm, '').replace(/^\s*export\s*\{[^}]*\}\s*(from\s*['"][^'"]+['"])?;?/gm, '');
      new vm.Script(`(async function(){\n${body}\n})`);
    } else new vm.Script(code);
    return null;
  } catch (e: any) {
    const line = String(e?.stack ?? '').match(/evalmachine\.<anonymous>:(\d+)/)?.[1];
    return `${e?.message ?? e}${line ? ` (line ${Number(line) - (isModule ? 1 : 0)})` : ''}`;
  }
}

/** Problems in an HTML page: broken inline scripts, unclosed script/style tags, missing local files. */
export function htmlProblems(html: string, dir?: string): string[] {
  const p: string[] = [];
  const opens = (html.match(/<script\b/gi) ?? []).length;
  const closes = (html.match(/<\/script>/gi) ?? []).length;
  if (opens !== closes) p.push(`${opens} <script> tags but ${closes} </script>`);
  if ((html.match(/<style\b/gi) ?? []).length !== (html.match(/<\/style>/gi) ?? []).length) p.push('unbalanced <style> tags');
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? '';
    if (/\ssrc=/.test(attrs) || /type=["']?(text\/babel|text\/template|application\/json|importmap|text\/x-)/i.test(attrs)) continue;
    const e = jsSyntaxError(m[2], /type=["']?module/i.test(attrs));
    if (e) p.push(`inline script: ${e}`);
  }
  if (dir)
    for (const m of html.matchAll(/<(?:script|img|link|source)\b[^>]*?\s(?:src|href)=["']([^"'#?]+)/gi)) {
      const ref = m[1];
      if (/^(https?:|data:|blob:|mailto:|\/\/|#)/i.test(ref) || ref.startsWith('/')) continue;
      let local = ref.split(/[?#]/)[0];
      try {
        local = decodeURIComponent(local);
      } catch {} // a malformed %-escape: check the name as written
      if (local && !fs.existsSync(path.join(dir, local))) p.push(`missing file: ${ref}`);
    }
  return p;
}

export function runCheck(c: Check, root: string, signal?: AbortSignal): Promise<CheckResult> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const sh = shellFor(withOwnPath(c.cmd), { login: true, native: true });
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(sh.file, sh.args, { cwd: root, env: { ...process.env, CI: 'true', FORCE_COLOR: '0', NO_COLOR: '1' }, detached: !IS_WIN, windowsHide: true });
    } catch (e: any) {
      return resolve({ label: c.label, ok: false, output: String(e?.message ?? e), ms: Date.now() - t0 });
    }
    let out = '';
    const add = (b: Buffer) => {
      out += b.toString();
      if (out.length > 400_000) out = out.slice(-200_000);
    };
    child.stdout!.on('data', add);
    child.stderr!.on('data', add);
    const kill = () => killTree(child, 'SIGKILL');
    const timer = setTimeout(() => {
      out += `\n[stopped after ${Math.round(c.timeoutMs / 1000)}s]`;
      kill();
    }, c.timeoutMs);
    signal?.addEventListener('abort', kill, { once: true });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
      const clean = out.replace(/\x1b\[[0-9;]*m/g, '').trim();
      resolve({ label: c.label, ok: code === 0, output: tail(clean, 80), ms: Date.now() - t0 });
    });
    child.on('error', (e) => resolve({ label: c.label, ok: false, output: String(e.message), ms: Date.now() - t0 }));
  });
}

export function tail(s: string, lines: number): string {
  const l = s.split('\n');
  return l.length > lines ? `… (${l.length - lines} earlier lines)\n` + l.slice(-lines).join('\n') : s;
}

/** The message that sends failures back to the model. */
export function failureReport(results: CheckResult[], attempt: number, max: number, building = false): string {
  const failed = results.filter((r) => !r.ok);
  return (
    `CruzCode validated your work and found problems (check ${attempt} of ${max}):\n\n` +
    failed.map((r) => `## ✗ ${r.label}\n\`\`\`\n${r.output || '(no output)'}\n\`\`\``).join('\n\n') +
    (results.some((r) => r.ok) ? `\n\nPassed: ${results.filter((r) => r.ok).map((r) => r.label).join(', ')}.` : '') +
    `\n\nFix the cause of every error above (don't silence or skip checks)${building ? '. CruzCode checks again when you finish: don\'t run anything yourself.' : ', then run the failing check yourself to confirm it passes.'}`
  );
}

// ---------- chat artifacts ----------

export type ArtifactRef = { id: string; type: string; title: string; content: string };

export function artifactsIn(text: string): ArtifactRef[] {
  const out: ArtifactRef[] = [];
  for (const m of text.matchAll(/<artifact\b([^>]*)>([\s\S]*?)<\/artifact>/g)) {
    const attr = (n: string) => m[1].match(new RegExp(`${n}="([^"]*)"`))?.[1] ?? '';
    out.push({ id: attr('id'), type: attr('type'), title: attr('title') || attr('id'), content: m[2] });
  }
  // an artifact that was opened but never closed
  const opened = (text.match(/<artifact\b/g) ?? []).length;
  if (opened > out.length) out.push({ id: '', type: 'unclosed', title: 'artifact', content: '' });
  return out;
}

/** Problems found in a chat reply's artifacts (HTML is syntax-checked; React is checked in the preview). */
export function artifactProblems(text: string): string[] {
  const p: string[] = [];
  for (const a of artifactsIn(text)) {
    if (a.type === 'unclosed') p.push('An <artifact> was opened but never closed with </artifact>. Write it again in full.');
    else if (a.type === 'html') for (const x of htmlProblems(a.content)) p.push(`Artifact "${a.title}" (${a.id}): ${x}`);
    else if (a.type === 'svg' && !/<svg[\s\S]*<\/svg>/.test(a.content)) p.push(`Artifact "${a.title}" (${a.id}): the SVG is incomplete (no closing </svg>).`);
  }
  return p;
}

// ---------- run it: start the app the way its scripts say, load its page, catch runtime errors ----------

const RUNTIME_ERROR = /(\bError:|\bERR!|Failed to compile|SyntaxError|TypeError|ReferenceError|Cannot find module|Module not found|Unhandled|EADDRINUSE|Traceback \(most recent call last\))/;

/** How to start this project, or null when there is nothing to run (no dev/start script). */
export function appRunCommand(root: string): { label: string; cmd: string } | null {
  let pkg: any;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
  const s = pkg?.scripts ?? {};
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const web = ['vite', 'next', 'react-scripts', 'astro', '@sveltejs/kit', 'nuxt', 'parcel', 'webpack-dev-server'].some((d) => d in deps);
  const name = web && s.dev ? 'dev' : s.start ? 'start' : s.dev ? 'dev' : null;
  if (!has('npm')) return null;
  if (!name || (/\b(watch|nodemon)\b/.test(String(s[name])) && !web)) return null;
  const pm = exists(root, 'pnpm-lock.yaml') && has('pnpm') ? 'pnpm' : exists(root, 'yarn.lock') && has('yarn') ? 'yarn' : 'npm';
  return { label: `run: ${pm} run ${name}`, cmd: `${pm} run ${name}` };
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(p));
    });
    srv.on('error', () => resolve(0));
  });

/** Start the app, wait for its address (or for it to exit), request the page, and report what went wrong. */
export async function runApp(root: string, run: { label: string; cmd: string }, signal?: AbortSignal, timeoutMs = 45_000): Promise<CheckResult> {
  const t0 = Date.now();
  const port = await freePort();
  return new Promise((resolve) => {
    const sh = shellFor(withOwnPath(run.cmd), { login: true, native: true });
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(sh.file, sh.args, { cwd: root, env: { ...process.env, PORT: port ? String(port) : process.env.PORT, BROWSER: 'none', FORCE_COLOR: '0', NO_COLOR: '1' }, detached: !IS_WIN, windowsHide: true });
    } catch (e: any) {
      return resolve({ label: run.label, ok: false, output: String(e?.message ?? e), ms: 0 });
    }
    let out = '';
    let urlSeenAt = -1;
    let done = false;
    const finish = (ok: boolean, note: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      killTree(child, 'SIGTERM');
      setTimeout(() => killTree(child, 'SIGKILL'), 1500);
      const clean = out.replace(/\x1b\[[0-9;]*m/g, '').trim();
      resolve({ label: run.label, ok, output: [note, tail(clean, 60)].filter(Boolean).join('\n'), ms: Date.now() - t0 });
    };
    const onAbort = () => finish(true, 'stopped');
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => finish(true, `started and still running after ${Math.round(timeoutMs / 1000)} s (no address printed)`), timeoutMs);
    const onData = (b: Buffer) => {
      out += b.toString();
      if (out.length > 200_000) out = out.slice(-100_000);
      if (urlSeenAt >= 0 || done) return;
      const plain = out.replace(/\x1b\[[0-9;]*m/g, '');
      const m = plain.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d+)[^\s'"]*/);
      // servers that only say "listening on port 3000"
      const p = m ? null : plain.match(/(?:listening|running|started|ready|serving)[^\n]*?(?:port\s*:?\s*|:)(\d{2,5})\b/i);
      if (!m && !p) return;
      urlSeenAt = out.length;
      const url = m ? m[0].replace('0.0.0.0', '127.0.0.1').replace(/[).,]+$/, '') : `http://127.0.0.1:${p![1]}/`;
      void (async () => {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
          const body = await res.text();
          await new Promise((r) => setTimeout(r, 1500)); // let the dev server report errors from that request
          const after = out.slice(urlSeenAt).replace(/\x1b\[[0-9;]*m/g, '');
          if (res.status >= 500) return finish(false, `${url} answered ${res.status} ${res.statusText}`);
          if (RUNTIME_ERROR.test(after)) return finish(false, `${url} loaded, but the app reported an error:`);
          if (!body.trim()) return finish(false, `${url} answered with an empty page`);
          finish(true, `${url} answered ${res.status}`);
        } catch (e: any) {
          finish(false, `the app printed ${url} but it could not be loaded: ${e?.message ?? e}`);
        }
      })();
    };
    child.stdin?.on('error', () => {});
    child.stdin?.end(); // an app waiting for keyboard input gets end-of-input instead of hanging the check
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.on('error', (e) => finish(false, `could not start: ${e.message}`));
    child.on('close', (code) => {
      if (done || urlSeenAt >= 0) return;
      finish(code === 0, code === 0 ? 'ran and exited cleanly' : `exited with code ${code} before it was ready`);
    });
  });
}
