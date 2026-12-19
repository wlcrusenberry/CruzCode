// Loads the JavaScript a model wrote during a benchmark task so its checks can call it. CommonJS, with relative
// require() inside the task folder, Node's built-in modules, and a light translation of `export` syntax (models often
// write ES modules even when the project uses CommonJS). Everything runs under a time limit, so an endless loop in
// the model's code fails the check instead of hanging the benchmark.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/** Only Node's built-in modules (node:assert and friends): tasks have no dependencies to install. */
function hostRequire(spec: string): any {
  const m = (process as any).getBuiltinModule?.(spec.startsWith('node:') ? spec : `node:${spec}`);
  if (!m) throw new Error(`Cannot find module '${spec}'`);
  return m;
}
const LIMIT_MS = 5000;

/** Turn `export function f`, `export const x`, `export default`, `export { a, b }` and `import` lines into CommonJS. */
export function esmToCjs(src: string): string {
  if (!/^\s*(export|import)\s/m.test(src)) return src;
  const names: string[] = [];
  let out = src
    .replace(/^\s*import\s+(\w+)\s+from\s+['"]([^'"]+)['"];?/gm, (_, n, m) => `const ${n} = (r => r && r.__esModule ? r.default : r)(require('${m}'));`)
    .replace(/^\s*import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?/gm, (_, n, m) => `const {${n.replace(/\s+as\s+/g, ': ')}} = require('${m}');`)
    .replace(/^\s*import\s+\*\s+as\s+(\w+)\s+from\s+['"]([^'"]+)['"];?/gm, (_, n, m) => `const ${n} = require('${m}');`)
    .replace(/^(\s*)export\s+default\s+/gm, '$1module.exports.default = ')
    .replace(/^(\s*)export\s+(async\s+function\*?|function\*?|class|const|let|var)\s+(\w+)/gm, (_, sp, kw, n) => {
      names.push(n);
      return `${sp}${kw} ${n}`;
    })
    .replace(/^\s*export\s*\{([^}]+)\};?/gm, (_, list: string) => {
      for (const part of list.split(',')) {
        const [a, b] = part.trim().split(/\s+as\s+/);
        if (a) names.push(b ? `${b}:${a}` : a);
      }
      return '';
    });
  if (names.length) out += `\n;Object.assign(module.exports, { ${names.map((n) => (n.includes(':') ? n : n)).join(', ')} });\n`;
  return out;
}

type Ctx = { context: vm.Context; cache: Map<string, any> };

function makeCtx(): Ctx {
  const context = vm.createContext({ console: { log() {}, error() {}, warn() {}, info() {} }, setTimeout, clearTimeout, Buffer, URL, TextEncoder, TextDecoder, process: { env: {}, argv: [], exit() {} } });
  return { context, cache: new Map() };
}

function requireIn(ctx: Ctx, dir: string, from: string, spec: string): any {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return hostRequire(spec);
  const base = path.resolve(path.dirname(from), spec);
  const file = [base, `${base}.js`, `${base}.cjs`, `${base}.mjs`, path.join(base, 'index.js')].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  if (!file) throw new Error(`Cannot find module '${spec}' from ${path.relative(dir, from)}`);
  if (!path.resolve(file).startsWith(path.resolve(dir) + path.sep)) throw new Error(`refusing to load ${file} from outside the task folder`);
  if (ctx.cache.has(file)) return ctx.cache.get(file).exports;
  const module = { exports: {} as any };
  ctx.cache.set(file, module);
  if (file.endsWith('.json')) {
    module.exports = JSON.parse(fs.readFileSync(file, 'utf8'));
    return module.exports;
  }
  const src = esmToCjs(fs.readFileSync(file, 'utf8').replace(/^#!.*\n/, '\n'));
  const fn = vm.runInContext(`(function (module, exports, require, __filename, __dirname) {${src}\n})`, ctx.context, { filename: file, timeout: LIMIT_MS });
  fn(module, module.exports, (s: string) => requireIn(ctx, dir, file, s), file, path.dirname(file));
  return module.exports;
}

let shared: Ctx | null = null;

/** Load `file` (relative to the task folder) and return its exports. `fresh` starts a new module cache. */
export function loadModule(dir: string, file: string, o: { fresh?: boolean } = {}): any {
  const ctx = o.fresh || !shared ? makeCtx() : shared;
  if (o.fresh) ctx.cache.clear();
  shared = ctx;
  return timed(ctx, () => requireIn(ctx, dir, path.join(dir, 'x'), './' + file));
}

/** Start every check with an empty module cache. */
export function resetModules() {
  shared = null;
}

/** Run fn with the time limit: V8 stops all JavaScript, including host code, when the limit passes. */
export function timed<T>(ctx: Ctx | null, fn: () => T): T {
  const c = ctx ?? shared ?? (shared = makeCtx());
  (c.context as any).__cruzRun = fn;
  try {
    return vm.runInContext('__cruzRun()', c.context, { timeout: LIMIT_MS });
  } finally {
    delete (c.context as any).__cruzRun;
  }
}
