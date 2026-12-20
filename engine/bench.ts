// The benchmark: run each task with a real model in a fresh folder, score it with code, and keep the report.
// Reports show whether a model, or a change to Cruz-Vibe, does better or worse; results also teach Auto routing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Provider, friendly } from './provider.ts';
import { Agent } from './agent.ts';
import { Permissions } from './permissions.ts';
import { builtinTools } from './tools/index.ts';
import { killAllShells } from './tools/shell.ts';
import { DATA_DIR } from './store.ts';
import { VERSION } from './config.ts';
import type { Config, Profile } from './config.ts';
import { TASKS } from './bench-tasks.ts';
import type { BenchTask } from './bench-tasks.ts';
import { resetModules } from './bench-load.ts';
import { recordOutcome } from './routestats.ts';

export type TaskResult = {
  task: string;
  ok: boolean;
  detail: string;
  seconds: number;
  /** Model calls (one per step of the agent loop). */
  steps: number;
  toolUses: number;
  toolErrors: Record<string, number>;
  /** Calls Cruz-Vibe repaired before running them. */
  repairs: Record<string, number>;
  promptTokens: number;
  completionTokens: number;
  /** The run itself failed: no answer from the server, a timeout, an exception. */
  error?: string;
};

export type BenchSummary = { passed: number; total: number; passRate: number; seconds: number; steps: number; toolUses: number; toolErrors: number; errorKinds: Record<string, number>; repairs: number; repairKinds: Record<string, number> };

export type BenchReport = {
  id: string;
  label: string;
  version: string;
  profile: string;
  model: string;
  startedAt: string;
  finishedAt: string;
  /** Settings that change how Cruz-Vibe helps the model, so reports can be compared fairly. */
  settings: Record<string, unknown>;
  results: TaskResult[];
  summary: BenchSummary;
};

export type BenchProgress =
  | { type: 'start'; task: BenchTask; index: number; of: number }
  | { type: 'done'; task: BenchTask; result: TaskResult; index: number; of: number };

export type BenchOptions = {
  config: Config;
  profileName: string;
  profile: Profile;
  model: string;
  /** Task ids; all tasks when empty. */
  tasks?: string[];
  repeat?: number;
  /** Per task. */
  timeoutMs?: number;
  maxTurns?: number;
  label?: string;
  /** A planner model on the same server, or "profile/model"-style override is not needed here. */
  planner?: string;
  /** Teach Auto routing from the results (default true). */
  record?: boolean;
  /** Keep each task's folder for inspection. */
  keep?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: BenchProgress) => void;
};

export const benchDir = () => path.join(DATA_DIR, 'bench');

export function listTasks() {
  return TASKS.map((t) => ({ id: t.id, title: t.title, skill: t.skill }));
}

function writeFiles(dir: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
}

/** Run one task once. Never throws: a broken run is a failed result with `error`. */
export async function runTask(task: BenchTask, o: BenchOptions): Promise<TaskResult & { dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cruz-bench-${task.id}-`));
  writeFiles(dir, task.files);
  const cfg: Config = { ...o.config, webSearch: 'off', webFetch: false, hooks: {}, mcpServers: {}, maxTurns: o.maxTurns ?? 30, permissions: {} };
  const provider = new Provider({ ...o.profile, model: o.model });
  let agent!: Agent;
  const permissions = new Permissions(cfg, dir, () => agent.cwd);
  const planner = o.planner ? new Provider({ ...o.profile, model: o.planner }) : null;
  agent = new Agent({ config: cfg, provider, tools: builtinTools(cfg, []), cwd: dir, projectRoot: dir, mode: 'yolo', permissions, skills: [], quiet: true, planner: planner ? () => planner : undefined });

  const t0 = Date.now();
  let answer = '';
  let error: string | undefined;
  const timeoutMs = o.timeoutMs ?? 10 * 60_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    agent.abort();
  }, timeoutMs);
  const onAbort = () => agent.abort();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    answer = await agent.send(task.prompt);
    if (timedOut) error = `timed out after ${Math.round(timeoutMs / 1000)}s`;
    else if (o.signal?.aborted) error = 'stopped';
  } catch (e: any) {
    error = timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s` : friendly(e);
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
    killAllShells(agent.state.shells);
  }
  const seconds = Math.round((Date.now() - t0) / 100) / 10;

  resetModules();
  let check: { ok: boolean; detail: string };
  try {
    check = error === 'stopped' ? { ok: false, detail: 'stopped' } : task.check(dir, answer, task.files);
  } catch (e: any) {
    check = { ok: false, detail: `check crashed: ${e?.message ?? e}` };
  }
  if (!o.keep) fs.rmSync(dir, { recursive: true, force: true });
  return {
    task: task.id,
    ok: check.ok,
    detail: error && !check.ok ? `${error}; ${check.detail}` : check.detail,
    seconds,
    steps: agent.usage.calls,
    toolUses: agent.toolUses,
    toolErrors: { ...agent.toolErrors },
    repairs: { ...agent.repairs },
    promptTokens: agent.usage.prompt,
    completionTokens: agent.usage.completion,
    ...(error ? { error } : {}),
    dir,
  };
}

export function summarize(results: TaskResult[]): BenchSummary {
  const errorKinds: Record<string, number> = {};
  const repairKinds: Record<string, number> = {};
  for (const r of results) for (const [k, n] of Object.entries(r.toolErrors)) errorKinds[k] = (errorKinds[k] ?? 0) + n;
  for (const r of results) for (const [k, n] of Object.entries(r.repairs ?? {})) repairKinds[k] = (repairKinds[k] ?? 0) + n;
  const passed = results.filter((r) => r.ok).length;
  const sum = (f: (r: TaskResult) => number) => results.reduce((a, r) => a + f(r), 0);
  return {
    passed,
    total: results.length,
    passRate: results.length ? Math.round((passed / results.length) * 1000) / 10 : 0,
    seconds: Math.round(sum((r) => r.seconds)),
    steps: sum((r) => r.steps),
    toolUses: sum((r) => r.toolUses),
    toolErrors: Object.values(errorKinds).reduce((a, n) => a + n, 0),
    errorKinds,
    repairs: Object.values(repairKinds).reduce((a, n) => a + n, 0),
    repairKinds,
  };
}

/** Run the benchmark and save the report under DATA_DIR/bench. */
export async function runBench(o: BenchOptions): Promise<BenchReport & { file: string }> {
  const chosen = o.tasks?.length ? TASKS.filter((t) => o.tasks!.includes(t.id)) : TASKS;
  const unknown = (o.tasks ?? []).filter((id) => !TASKS.some((t) => t.id === id));
  if (unknown.length) throw new Error(`Unknown task(s): ${unknown.join(', ')}. Tasks: ${TASKS.map((t) => t.id).join(', ')}`);
  const runs: BenchTask[] = [];
  for (let r = 0; r < Math.max(1, o.repeat ?? 1); r++) runs.push(...chosen);

  const startedAt = new Date().toISOString();
  const results: TaskResult[] = [];
  for (let i = 0; i < runs.length; i++) {
    if (o.signal?.aborted) break;
    const task = runs[i];
    o.onProgress?.({ type: 'start', task, index: i, of: runs.length });
    const { dir: _dir, ...result } = await runTask(task, o);
    results.push(result);
    if (o.record !== false && !result.error) recordOutcome('code', o.profileName, o.model, result.ok);
    o.onProgress?.({ type: 'done', task, result, index: i, of: runs.length });
  }
  const report: BenchReport = {
    id: `${startedAt.replace(/[:.]/g, '-')}-${o.model.replace(/[^\w.-]+/g, '_')}`.slice(0, 120),
    label: o.label ?? '',
    version: VERSION,
    profile: o.profileName,
    model: o.model,
    startedAt,
    finishedAt: new Date().toISOString(),
    settings: { ...benchSettings(o.config, o.profile), ...(o.planner ? { planner: o.planner } : {}) },
    results,
    summary: summarize(results),
  };
  fs.mkdirSync(benchDir(), { recursive: true });
  const file = path.join(benchDir(), `${report.id}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  return { ...report, file };
}

/** The settings that affect results, recorded with each report. */
export function benchSettings(cfg: Config, p: Profile): Record<string, unknown> {
  return { assist: (cfg as any).assist ?? {}, toolCallMode: p.toolCallMode ?? 'auto', temperature: p.temperature, thinking: p.thinking ?? 'default', contextWindow: p.contextWindow };
}

export function listReports(): (BenchSummary & { id: string; label: string; model: string; profile: string; startedAt: string; version: string })[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(benchDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    try {
      const r: BenchReport = JSON.parse(fs.readFileSync(path.join(benchDir(), f), 'utf8'));
      out.push({ id: r.id, label: r.label, model: r.model, profile: r.profile, startedAt: r.startedAt, version: r.version, ...r.summary });
    } catch {}
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function loadReport(idOrFile: string): BenchReport {
  const f = fs.existsSync(idOrFile) ? idOrFile : path.join(benchDir(), `${path.basename(idOrFile).replace(/\.json$/, '')}.json`);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

// ---------- text output for the terminal ----------

const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));

export function formatReport(r: BenchReport): string {
  const lines = [`${r.model}  (${r.profile}${r.label ? `, ${r.label}` : ''})  Cruz-Vibe ${r.version}`];
  for (const x of r.results) {
    const errs = Object.entries(x.toolErrors).map(([k, n]) => `${k}×${n}`).join(' ');
    lines.push(`  ${x.ok ? 'PASS' : 'FAIL'}  ${pad(x.task, 20)} ${pad(`${x.seconds}s`, 8)} ${pad(`${x.steps} steps`, 10)} ${x.ok ? '' : x.detail}${errs ? `  [${errs}]` : ''}`);
  }
  const s = r.summary;
  lines.push(`  ${s.passed}/${s.total} passed (${s.passRate}%) · ${s.seconds}s · ${s.steps} steps · ${s.toolErrors} failed tool calls${s.toolErrors ? ` (${Object.entries(s.errorKinds).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}`);
  if (s.repairs) lines.push(`  Cruz-Vibe repaired ${s.repairs} calls (${Object.entries(s.repairKinds).map(([k, n]) => `${k} ${n}`).join(', ')})`);
  return lines.join('\n');
}

export function compareReports(a: BenchReport, b: BenchReport): string {
  const lines = [`${a.label || a.id}  →  ${b.label || b.id}`];
  const ids = [...new Set([...a.results.map((r) => r.task), ...b.results.map((r) => r.task)])];
  const rate = (rs: TaskResult[], id: string) => {
    const x = rs.filter((r) => r.task === id);
    return x.length ? `${x.filter((r) => r.ok).length}/${x.length}` : '-';
  };
  for (const id of ids) lines.push(`  ${pad(id, 20)} ${pad(rate(a.results, id), 6)} → ${rate(b.results, id)}`);
  const sa = a.summary;
  const sb = b.summary;
  lines.push(`  passed ${sa.passed}/${sa.total} → ${sb.passed}/${sb.total} · failed tool calls ${sa.toolErrors} → ${sb.toolErrors} · time ${sa.seconds}s → ${sb.seconds}s · steps ${sa.steps} → ${sb.steps}`);
  return lines.join('\n');
}
