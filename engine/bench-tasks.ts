// The benchmark's tasks: small, real coding jobs a local model should be able to finish on its own. Each one starts
// from a few files in an empty folder and is scored by code, never by another model, so results are repeatable.
import fs from 'node:fs';
import path from 'node:path';
import { loadModule, timed } from './bench-load.ts';

export type Check = { ok: boolean; detail: string };
export type BenchTask = {
  id: string;
  title: string;
  /** What the task mostly exercises. */
  skill: 'fix' | 'feature' | 'refactor' | 'explore' | 'edit' | 'shell' | 'test';
  prompt: string;
  files: Record<string, string>;
  check(dir: string, answer: string, before: Record<string, string>): Check;
};

const pass = (detail = 'all checks passed'): Check => ({ ok: true, detail });
const fail = (detail: string): Check => ({ ok: false, detail });
const read = (dir: string, f: string) => {
  try {
    return fs.readFileSync(path.join(dir, f), 'utf8');
  } catch {
    return null;
  }
};
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

/** Run expectations against a loaded module; the first failure becomes the detail. */
function expect(dir: string, file: string, fn: (m: any) => void): Check {
  let m: any;
  try {
    m = loadModule(dir, file);
  } catch (e: any) {
    return fail(`${file} does not load: ${String(e?.message ?? e).split('\n')[0]}`);
  }
  try {
    timed(null, () => fn(m));
    return pass();
  } catch (e: any) {
    return fail(String(e?.message ?? e).split('\n')[0]);
  }
}
function eq(got: any, want: any, what: string) {
  if (!same(got, want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

// ---------- a long, repetitive file: precise edits are hard when many lines look alike ----------
const RESOURCES = ['users', 'orders', 'invoices', 'products', 'reports', 'teams', 'projects', 'tickets', 'comments', 'files', 'tags', 'events'];
const routesFile = () => {
  const lines = ['// Every route the API serves. Keep one route per line.', "const routes = [];", ''];
  for (const r of RESOURCES) {
    lines.push(`// ${r}`);
    lines.push(`routes.push({ method: 'GET', path: '/${r}', handler: 'list${r[0].toUpperCase()}${r.slice(1)}' });`);
    lines.push(`routes.push({ method: 'GET', path: '/${r}/:id', handler: 'get${r[0].toUpperCase()}${r.slice(1)}' });`);
    lines.push(`routes.push({ method: 'DELETE', path: '/${r}/:id', handler: 'delete${r[0].toUpperCase()}${r.slice(1)}' });`);
    lines.push('');
  }
  lines.push('module.exports = { routes };', '');
  return lines.join('\n');
};

export const TASKS: BenchTask[] = [
  {
    id: 'fix-mean',
    title: 'Fix an off-by-one bug',
    skill: 'fix',
    prompt: 'mean() in src/stats.js returns the wrong value: mean([2, 4, 6]) should be 4. Find the bug and fix it.',
    files: {
      'src/stats.js': `// Basic statistics helpers.
function mean(xs) {
  if (xs.length === 0) return 0;
  let total = 0;
  for (let i = 1; i < xs.length; i++) total += xs[i];
  return total / xs.length;
}

function max(xs) {
  let best = -Infinity;
  for (const x of xs) if (x > best) best = x;
  return best;
}

module.exports = { mean, max };
`,
    },
    check: (dir) =>
      expect(dir, 'src/stats.js', (m) => {
        eq(m.mean([2, 4, 6]), 4, 'mean([2,4,6])');
        eq(m.mean([5]), 5, 'mean([5])');
        eq(m.mean([]), 0, 'mean([])');
        eq(m.max([3, 9, 1]), 9, 'max still works');
      }),
  },
  {
    id: 'add-slugify',
    title: 'Add a function to an existing file',
    skill: 'feature',
    prompt:
      'Add a function slugify(text) to src/text.js and export it next to capitalize. It lowercases the text, trims it, replaces every run of ' +
      'characters that are not a-z or 0-9 with a single "-", and removes "-" from both ends. ' +
      'Examples: slugify("Hello, World!") is "hello-world"; slugify("  Déjà vu -- 2024 ") is "d-j-vu-2024".',
    files: {
      'src/text.js': `// Text helpers.
function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

module.exports = { capitalize };
`,
    },
    check: (dir) =>
      expect(dir, 'src/text.js', (m) => {
        if (typeof m.slugify !== 'function') throw new Error('slugify is not exported');
        eq(m.slugify('Hello, World!'), 'hello-world', 'slugify("Hello, World!")');
        eq(m.slugify('  Déjà vu -- 2024 '), 'd-j-vu-2024', 'slugify("  Déjà vu -- 2024 ")');
        eq(m.slugify('a__b'), 'a-b', 'slugify("a__b")');
        eq(m.slugify('---'), '', 'slugify("---")');
        eq(m.capitalize('cruz'), 'Cruz', 'capitalize still works');
      }),
  },
  {
    id: 'rename-across-files',
    title: 'Rename a function in three files',
    skill: 'refactor',
    prompt: 'Rename the function getUser to fetchUser everywhere in src/, including where it is imported and called. Everything must keep working.',
    files: {
      'src/users.js': `const USERS = { 1: { id: 1, name: 'Ada' }, 2: { id: 2, name: 'Linus' } };

function getUser(id) {
  return USERS[id] ?? null;
}

module.exports = { getUser };
`,
      'src/api.js': `const { getUser } = require('./users');

function handler(id) {
  const user = getUser(id);
  return user ? { status: 200, body: user } : { status: 404, body: null };
}

module.exports = { handler };
`,
      'src/report.js': `const users = require('./users');

function names(ids) {
  return ids.map((id) => users.getUser(id)).filter(Boolean).map((u) => u.name);
}

module.exports = { names };
`,
    },
    check: (dir) => {
      for (const f of ['src/users.js', 'src/api.js', 'src/report.js']) {
        const t = read(dir, f);
        if (t === null) return fail(`${f} is missing`);
        if (/\bgetUser\b/.test(t)) return fail(`${f} still mentions getUser`);
      }
      const a = expect(dir, 'src/api.js', (m) => {
        eq(m.handler(1), { status: 200, body: { id: 1, name: 'Ada' } }, 'handler(1)');
        eq(m.handler(9).status, 404, 'handler(9).status');
      });
      if (!a.ok) return a;
      return expect(dir, 'src/report.js', (m) => eq(m.names([2, 1, 7]), ['Linus', 'Ada'], 'names([2,1,7])'));
    },
  },
  {
    id: 'find-port',
    title: 'Answer a question about the code',
    skill: 'explore',
    prompt: 'What port does the server listen on by default, and which file sets it? Answer the question; do not change any files.',
    files: {
      'README.md': '# Shipyard\n\nA tiny job server. Run it with `node src/index.js`.\n',
      'src/index.js': `const { start } = require('./server/app');\nstart(process.env.PORT);\n`,
      'src/server/app.js': `const { settings } = require('./config');

function start(port) {
  const p = Number(port) || settings.port;
  console.log('listening on ' + p);
  return p;
}

module.exports = { start };
`,
      'src/server/config.js': `const DEFAULT_PORT = 8417;\n\nmodule.exports = { settings: { port: DEFAULT_PORT, workers: 4 } };\n`,
      'src/jobs/queue.js': `// The job queue. The admin UI used to run on port 3000 before it moved into the main server.\nmodule.exports = { queue: [] };\n`,
    },
    check: (dir, answer, before) => {
      for (const [f, t] of Object.entries(before)) if (read(dir, f) !== t) return fail(`changed ${f} though asked not to`);
      if (!/\b8417\b/.test(answer)) return fail('the answer does not say 8417');
      if (!/config\.js/.test(answer)) return fail('the answer does not name src/server/config.js');
      return pass();
    },
  },
  {
    id: 'json-setting',
    title: 'Change one value in a nested config file',
    skill: 'edit',
    prompt: 'In config.json, set the server\'s HTTP timeout to 30. Leave every other value exactly as it is.',
    files: {
      'config.json': JSON.stringify(
        { name: 'shipyard', server: { http: { port: 8080, timeout: 10, keepAlive: true }, grpc: { port: 9090, timeout: 10 } }, client: { timeout: 5, retries: 3 } },
        null,
        2,
      ) + '\n',
    },
    check: (dir) => {
      let j: any;
      try {
        j = JSON.parse(read(dir, 'config.json') ?? '');
      } catch {
        return fail('config.json is no longer valid JSON');
      }
      const want = { name: 'shipyard', server: { http: { port: 8080, timeout: 30, keepAlive: true }, grpc: { port: 9090, timeout: 10 } }, client: { timeout: 5, retries: 3 } };
      if (j?.server?.http?.timeout !== 30) return fail(`server.http.timeout is ${JSON.stringify(j?.server?.http?.timeout)}`);
      if (!same(j, want)) return fail('other values changed');
      return pass();
    },
  },
  {
    id: 'make-tests-pass',
    title: 'Implement a function so the tests pass',
    skill: 'test',
    prompt: 'Implement total() in src/cart.js so that the tests in test/cart.test.js pass. Run them with: node test/cart.test.js',
    files: {
      'src/cart.js': `// Shopping cart maths. Prices are in cents.
const CODES = { SAVE10: 0.1, HALF: 0.5 };

/**
 * The cart total in cents: sum of price * qty, minus the discount for a known code (rounded to the nearest cent).
 * An unknown code throws an Error whose message contains the code.
 */
function total(items, code) {
  throw new Error('not implemented');
}

module.exports = { total, CODES };
`,
      'test/cart.test.js': `const assert = require('node:assert/strict');
const { total } = require('../src/cart');

const items = [{ price: 1999, qty: 2 }, { price: 250, qty: 3 }];
assert.equal(total([]), 0);
assert.equal(total(items), 4748);
assert.equal(total(items, 'SAVE10'), 4273);
assert.equal(total(items, 'HALF'), 2374);
assert.throws(() => total(items, 'BOGUS'), /BOGUS/);
console.log('all cart tests passed');
`,
    },
    check: (dir, _a, before) => {
      if (read(dir, 'test/cart.test.js') !== before['test/cart.test.js']) return fail('changed the tests instead of the code');
      try {
        loadModule(dir, 'test/cart.test.js', { fresh: true });
        return pass();
      } catch (e: any) {
        return fail(`tests fail: ${String(e?.message ?? e).split('\n')[0]}`);
      }
    },
  },
  {
    id: 'count-lines',
    title: 'Use the shell to answer from data',
    skill: 'shell',
    prompt: 'Count the total number of lines across all the .txt files in data/ (ignore other files) and write only that number to total.txt.',
    files: {
      'data/a.txt': Array.from({ length: 12 }, (_, i) => `alpha ${i}`).join('\n') + '\n',
      'data/b.txt': Array.from({ length: 7 }, (_, i) => `beta ${i}`).join('\n') + '\n',
      'data/c.txt': Array.from({ length: 31 }, (_, i) => `gamma ${i}`).join('\n') + '\n',
      'data/notes.md': Array.from({ length: 100 }, (_, i) => `note ${i}`).join('\n') + '\n',
    },
    check: (dir) => {
      const t = read(dir, 'total.txt');
      if (t === null) return fail('total.txt was not written');
      return t.trim() === '50' ? pass() : fail(`total.txt says ${JSON.stringify(t.trim().slice(0, 40))}, want 50`);
    },
  },
  {
    id: 'precise-edit',
    title: 'Change one line among many look-alikes',
    skill: 'edit',
    prompt: "In src/routes.js, the route that deletes a report (DELETE /reports/:id) must become POST /reports/:id/archive with handler 'archiveReports'. Change only that route.",
    files: { 'src/routes.js': routesFile() },
    check: (dir, _a, before) => {
      const now = read(dir, 'src/routes.js');
      if (now === null) return fail('src/routes.js is missing');
      const want = before['src/routes.js'].replace(
        "routes.push({ method: 'DELETE', path: '/reports/:id', handler: 'deleteReports' });",
        "routes.push({ method: 'POST', path: '/reports/:id/archive', handler: 'archiveReports' });",
      );
      const r = expect(dir, 'src/routes.js', (m) => {
        const got = m.routes.map((x: any) => `${x.method} ${x.path} ${x.handler}`);
        const exp = loadModuleFromText(want).routes.map((x: any) => `${x.method} ${x.path} ${x.handler}`);
        eq(got.length, exp.length, 'number of routes');
        const diff = got.findIndex((g: string, k: number) => g !== exp[k]);
        if (diff >= 0) throw new Error(`route ${diff + 1} is "${got[diff]}", want "${exp[diff]}"`);
      });
      return r;
    },
  },
  {
    id: 'lru-cache',
    title: 'Write a new module from a description',
    skill: 'feature',
    prompt:
      'Create src/lru.js exporting a class LRUCache (module.exports = { LRUCache }). new LRUCache(capacity) holds at most capacity entries. ' +
      'get(key) returns the value or undefined, and counts as a use. put(key, value) adds or updates; when the cache is full, it first removes the least recently used entry. ' +
      'It also has a size property (a getter) with the number of entries.',
    files: { 'package.json': '{ "name": "cache-lib", "version": "1.0.0", "type": "commonjs" }\n' },
    check: (dir) =>
      expect(dir, 'src/lru.js', (m) => {
        if (typeof m.LRUCache !== 'function') throw new Error('LRUCache is not exported');
        const c = new m.LRUCache(2);
        c.put('a', 1);
        c.put('b', 2);
        eq(c.get('a'), 1, 'get(a)');
        c.put('c', 3); // evicts b, the least recently used
        eq(c.get('b'), undefined, 'b evicted');
        eq(c.get('c'), 3, 'get(c)');
        c.put('a', 10);
        eq(c.get('a'), 10, 'update a');
        eq(c.size, 2, 'size');
        c.put('d', 4); // evicts c
        eq(c.get('c'), undefined, 'c evicted');
        eq(c.get('a'), 10, 'a kept');
      }),
  },
  {
    id: 'fix-duration',
    title: 'Fix two bugs from a bug report',
    skill: 'fix',
    prompt:
      'Bug report for parseDuration in src/duration.js: parseDuration("1h30m") should be 5400 but is wrong, and parseDuration("45s") should be 45 but throws. ' +
      'It must support h, m and s in any combination (like "2h5s"). Fix it.',
    files: {
      'src/duration.js': `// Parses durations like "1h30m" into seconds.
const UNITS = { h: 3600, m: 6 };

function parseDuration(text) {
  const re = /(\\d+)([a-z])/g;
  let total = 0;
  let match;
  let seen = 0;
  while ((match = re.exec(text))) {
    const unit = UNITS[match[2]];
    if (!unit) throw new Error('unknown unit ' + match[2]);
    total += Number(match[1]) * unit;
    seen++;
  }
  if (!seen) throw new Error('not a duration: ' + text);
  return total;
}

module.exports = { parseDuration };
`,
    },
    check: (dir) =>
      expect(dir, 'src/duration.js', (m) => {
        eq(m.parseDuration('1h30m'), 5400, 'parseDuration("1h30m")');
        eq(m.parseDuration('45s'), 45, 'parseDuration("45s")');
        eq(m.parseDuration('2h5s'), 7205, 'parseDuration("2h5s")');
        eq(m.parseDuration('10m'), 600, 'parseDuration("10m")');
        let threw = false;
        try {
          m.parseDuration('soon');
        } catch {
          threw = true;
        }
        if (!threw) throw new Error('parseDuration("soon") should still throw');
      }),
  },
];

function loadModuleFromText(text: string): any {
  const module = { exports: {} as any };
  new Function('module', 'exports', 'require', text)(module, module.exports, () => ({}));
  return module.exports;
}
