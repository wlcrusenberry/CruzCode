import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CRUZ_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-home-'));
process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-data-'));

const { TASKS } = await import('../engine/bench-tasks.ts');
const { esmToCjs, resetModules, loadModule } = await import('../engine/bench-load.ts');
const { runBench, listReports, compareReports, loadReport } = await import('../engine/bench.ts');
const { startMock, toolResults } = await import('./mock-server.ts');
const { DEFAULT_CONFIG } = await import('../engine/config.ts');

function folder(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-bt-'));
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), t);
  }
  return dir;
}

// A correct solution for every task: the checks must pass these and fail the untouched starting files.
const SOLUTIONS: Record<string, { files?: (f: Record<string, string>) => Record<string, string>; answer?: string }> = {
  'fix-mean': { files: (f) => ({ 'src/stats.js': f['src/stats.js'].replace('let i = 1', 'let i = 0') }) },
  'add-slugify': {
    files: (f) => ({
      'src/text.js': f['src/text.js'].replace(
        'module.exports = { capitalize };',
        "function slugify(text) {\n  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n}\n\nmodule.exports = { capitalize, slugify };",
      ),
    }),
  },
  'rename-across-files': { files: (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.replaceAll('getUser', 'fetchUser')])) },
  'find-port': { answer: 'The default port is 8417, set as DEFAULT_PORT in src/server/config.js.' },
  'json-setting': { files: (f) => ({ 'config.json': f['config.json'].replace('"timeout": 10,\n      "keepAlive"', '"timeout": 30,\n      "keepAlive"') }) },
  'make-tests-pass': {
    files: (f) => ({
      'src/cart.js': f['src/cart.js'].replace(
        "  throw new Error('not implemented');",
        "  const sum = items.reduce((a, i) => a + i.price * i.qty, 0);\n  if (code === undefined) return sum;\n  if (!(code in CODES)) throw new Error('unknown code ' + code);\n  return sum - Math.round(sum * CODES[code]);",
      ),
    }),
  },
  'count-lines': { files: () => ({ 'total.txt': '50\n' }) },
  'precise-edit': {
    files: (f) => ({
      'src/routes.js': f['src/routes.js'].replace(
        "routes.push({ method: 'DELETE', path: '/reports/:id', handler: 'deleteReports' });",
        "routes.push({ method: 'POST', path: '/reports/:id/archive', handler: 'archiveReports' });",
      ),
    }),
  },
  'lru-cache': {
    files: () => ({
      'src/lru.js': `export class LRUCache {
  constructor(capacity) { this.capacity = capacity; this.map = new Map(); }
  get size() { return this.map.size; }
  get(key) { if (!this.map.has(key)) return undefined; const v = this.map.get(key); this.map.delete(key); this.map.set(key, v); return v; }
  put(key, value) { this.map.delete(key); if (this.map.size >= this.capacity) this.map.delete(this.map.keys().next().value); this.map.set(key, value); }
}
`,
    }),
  },
  'fix-duration': { files: (f) => ({ 'src/duration.js': f['src/duration.js'].replace('const UNITS = { h: 3600, m: 6 };', 'const UNITS = { h: 3600, m: 60, s: 1 };') }) },
};

test('every task fails untouched and passes a correct solution', () => {
  assert.equal(Object.keys(SOLUTIONS).length, TASKS.length);
  for (const t of TASKS) {
    resetModules();
    const before = folder(t.files);
    assert.equal(t.check(before, 'I am not sure.', t.files).ok, false, `${t.id} must fail before any work`);
    const sol = SOLUTIONS[t.id];
    const dir = folder({ ...t.files, ...(sol.files?.(t.files) ?? {}) });
    resetModules();
    const r = t.check(dir, sol.answer ?? 'Done.', t.files);
    assert.ok(r.ok, `${t.id} must pass a correct solution: ${r.detail}`);
  }
});

test('the find-port task fails when files change, and when the answer is wrong', () => {
  const t = TASKS.find((x) => x.id === 'find-port')!;
  const dir = folder({ ...t.files, 'README.md': 'changed' });
  assert.match(t.check(dir, '8417 in src/server/config.js', t.files).detail, /changed README/);
  assert.equal(t.check(folder(t.files), 'port 3000 in src/jobs/queue.js', t.files).ok, false);
});

test('ES module syntax from a model still loads', () => {
  const src = "import fs from 'node:fs';\nexport function a() { return 1 }\nexport const b = 2;\nfunction c() { return 3 }\nexport { c as see };\nexport default a;\n";
  const out = esmToCjs(src);
  assert.doesNotMatch(out, /^\s*export\s/m);
  const dir = folder({ 'm.js': src });
  resetModules();
  const m = loadModule(dir, 'm.js');
  assert.equal(m.a(), 1);
  assert.equal(m.b, 2);
  assert.equal(m.see(), 3);
  assert.equal(m.default(), 1);
});

test('an endless loop in model code fails the check instead of hanging', () => {
  const t = TASKS.find((x) => x.id === 'fix-mean')!;
  const dir = folder({ 'src/stats.js': 'function mean(xs) { for (;;) {} }\nfunction max() { return 9 }\nmodule.exports = { mean, max };\n' });
  resetModules();
  const t0 = Date.now();
  const r = t.check(dir, '', t.files);
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t0 < 15000);
  assert.match(r.detail, /timed out/i);
});

test('code outside the task folder cannot be loaded', () => {
  const dir = folder({ 'a.js': "module.exports = require('../../../etc/hosts');\n" });
  resetModules();
  assert.throws(() => loadModule(dir, 'a.js'), /outside the task folder|Cannot find/);
});

test('runBench drives a model through a task, scores it, saves the report and counts failed tool calls', async () => {
  // a scripted model: one bad tool name, then a fix that works
  const script = (msgs: any[]) => {
    const n = toolResults(msgs).length;
    if (n === 0) return { calls: [{ name: 'read_file', args: { path: 'src/stats.js' } }] };
    if (n === 1) return { calls: [{ name: 'Read', args: { file_path: 'src/stats.js' } }] };
    if (n === 2) return { calls: [{ name: 'Edit', args: { file_path: 'src/stats.js', old_string: 'let i = 1', new_string: 'let i = 0' } }] };
    return { text: 'Fixed: the loop skipped the first element.' };
  };
  const mock = await startMock({ script });
  const progress: string[] = [];
  const report = await runBench({
    config: { ...DEFAULT_CONFIG, assist: { enabled: false } },
    profileName: 'mock',
    profile: { type: 'openai', url: mock.url + '/v1' },
    model: 'qwen3-30b',
    tasks: ['fix-mean'],
    record: false,
    onProgress: (p) => progress.push(p.type),
  });
  mock.close();
  assert.equal(report.summary.passed, 1, JSON.stringify(report.results));
  assert.deepEqual(progress, ['start', 'done']);
  assert.equal(report.results[0].toolErrors['unknown-tool'], 1);
  assert.equal(report.summary.toolErrors, 1);
  assert.ok(fs.existsSync(report.file));
  assert.equal(listReports()[0].id, report.id);
  assert.match(compareReports(loadReport(report.id), loadReport(report.file)), /fix-mean\s+1\/1\s+→ 1\/1/);
});

test('runBench reports an unreachable server as a failed run, not a crash', async () => {
  const report = await runBench({
    config: { ...DEFAULT_CONFIG },
    profileName: 'gone',
    profile: { type: 'openai', url: 'http://127.0.0.1:9/v1' },
    model: 'x',
    tasks: ['count-lines'],
    record: false,
  });
  assert.equal(report.summary.passed, 0);
  assert.ok(report.results[0].error);
});

test('unknown task ids are refused', async () => {
  await assert.rejects(runBench({ config: DEFAULT_CONFIG, profileName: 'x', profile: { type: 'openai', url: 'http://127.0.0.1:9/v1' }, model: 'x', tasks: ['nope'] }), /Unknown task/);
});
