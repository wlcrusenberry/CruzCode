// Team mode: for a task in a project, a coordinator splits the work into small, independent jobs, worker agents do
// them at the same time (each in its own context, each owning its own files), and the main agent then reviews,
// integrates and checks the result. A task that doesn't split cleanly runs as usual, with one agent.
import fs from 'node:fs';
import path from 'node:path';
import type { Provider } from './provider.ts';
import type { Config, TeamConfig } from './config.ts';
import { emit, guiMode, println, color } from './ui.ts';

export type Job = { id: string; title: string; instructions: string; files: string[]; dependsOn: string[] };
export type WorkerState = { id: string; title: string; status: 'waiting' | 'working' | 'done' | 'failed'; tools: number; activity?: string; report?: string; model?: string };

export function teamOf(cfg: Config | undefined): Required<TeamConfig> {
  const t = cfg?.team ?? {};
  return { mode: t.mode ?? 'auto', maxAgents: Math.min(6, Math.max(2, Number(t.maxAgents) || 3)), worker: t.worker ?? 'same' };
}

/** Worth asking the coordinator at all: a real request, not a question or a one-liner. */
export function looksLikeTeamWork(request: string): boolean {
  const t = request.trim();
  if (t.length < 40 || t.startsWith('/')) return false;
  if (/^(what|why|how|where|which|who|when|is|are|does|do|can|explain|show me|tell me)\b[^.]*\?\s*$/i.test(t)) return false;
  return /\b(build|create|make|add|implement|write|refactor|convert|migrate|set up|setup|scaffold|generate|port|update|fix|rename|redesign|split|test|document)\b/i.test(t);
}

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    split: { type: 'boolean', description: 'true only if the work divides into 2+ jobs that can be done at the same time by different people' },
    reason: { type: 'string' },
    jobs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string', description: 'a few words' },
          instructions: { type: 'string', description: 'everything the worker needs: it sees nothing else' },
          files: { type: 'array', items: { type: 'string' }, description: 'files this job creates or changes, relative to the project; no two jobs share a file' },
          dependsOn: { type: 'array', items: { type: 'string' }, description: 'ids of jobs that must finish first' },
        },
        required: ['id', 'title', 'instructions', 'files'],
      },
    },
  },
  required: ['split', 'jobs'],
};

/** The coordinator's plan, cleaned up: unique ids, known dependencies, no file owned twice, at most `max` jobs. */
export function normalizePlan(raw: any, max: number): Job[] | null {
  if (!raw || raw.split !== true || !Array.isArray(raw.jobs)) return null;
  const jobs: Job[] = [];
  const owned = new Map<string, string>();
  for (const [k, j] of raw.jobs.entries()) {
    if (!j || typeof j !== 'object' || typeof j.instructions !== 'string' || !j.instructions.trim()) continue;
    let id = String(j.id ?? `job${k + 1}`).replace(/[^\w-]/g, '').slice(0, 24) || `job${k + 1}`;
    while (jobs.some((x) => x.id === id)) id += '_';
    const files = (Array.isArray(j.files) ? j.files : []).map((f: any) => String(f).replace(/^\.\//, '').trim()).filter(Boolean);
    // a file claimed twice stays with its first job: two agents must never write the same file
    const mine = files.filter((f: string) => !owned.has(f));
    for (const f of mine) owned.set(f, id);
    jobs.push({ id, title: String(j.title ?? id).slice(0, 60), instructions: j.instructions.trim(), files: mine, dependsOn: Array.isArray(j.dependsOn) ? j.dependsOn.map(String) : [] });
    if (jobs.length >= max) break;
  }
  for (const j of jobs) j.dependsOn = j.dependsOn.filter((d) => d !== j.id && jobs.some((x) => x.id === d));
  // one maker and its checkers is one job: the lead checks the result anyway, and a checker that starts together with
  // the maker only looks again and again for a file that isn't there yet
  if (jobs.length < 2 || (jobs.some((j) => j.files.length) && jobs.filter((j) => j.files.length).length < 2)) return null;
  // a job that speaks of another job's new file waits for that job
  for (const j of jobs)
    for (const o of jobs) {
      if (o === j || j.dependsOn.includes(o.id) || o.dependsOn.includes(j.id)) continue;
      if (!j.files.length && o.files.some((f) => `${j.title} ${j.instructions}`.includes(path.basename(f)))) j.dependsOn.push(o.id);
    }
  // a dependency cycle can't be scheduled: drop the dependencies that close it
  const order = waves(jobs);
  if (!order) for (const j of jobs) j.dependsOn = [];
  return jobs;
}

/** Jobs grouped into waves that can run together; null if the dependencies form a cycle. */
export function waves(jobs: Job[]): Job[][] | null {
  const done = new Set<string>();
  const out: Job[][] = [];
  let left = [...jobs];
  while (left.length) {
    const ready = left.filter((j) => j.dependsOn.every((d) => done.has(d)));
    if (!ready.length) return null;
    out.push(ready);
    for (const j of ready) done.add(j.id);
    left = left.filter((j) => !ready.includes(j));
  }
  return out;
}

export function fileList(root: string, max = 200): string {
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', '__pycache__', '.venv', 'venv', 'target', 'coverage', '.cruz', '.cruzapp', '.expo']);
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of ents) {
      if (out.length >= max) return;
      if (e.name.startsWith('.') || skip.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 5) walk(full, depth + 1);
      } else out.push(path.relative(root, full).split(path.sep).join('/')); // forward slashes on every system
    }
  };
  walk(root, 0);
  return out.length ? out.join('\n') + (out.length >= max ? '\n…' : '') : '(empty folder)';
}

export type TeamDeps = {
  coordinator: Provider;
  cwd: string;
  request: string;
  maxAgents: number;
  signal: AbortSignal;
  /** Run one job in a fresh worker agent; returns its final report. */
  work(job: Job, prompt: string, owned: (abs: string) => string | null, onTool: (summary: string) => void): Promise<{ report: string; tools: number; model: string }>;
  track?(usage: any): void;
};

function show(workers: WorkerState[], note?: string) {
  if (guiMode()) return emit({ type: 'team', workers: workers.map((w) => ({ ...w })), note });
  if (note) println(color.gray(note));
}

/**
 * Plan, then run the jobs. Returns the team's combined report for the main agent, or null when the task
 * didn't split (or the coordinator gave no usable plan): then the main agent simply does the task itself.
 */
export async function runTeam(d: TeamDeps): Promise<string | null> {
  let plan: Job[] | null = null;
  try {
    const r = await d.coordinator.structured(
      [
        {
          role: 'system',
          content:
            'You coordinate a team of coding agents working in one project folder at the same time. Decide whether this request splits into independent jobs. ' +
            `Split only when there are at least 2 substantial pieces of work that touch different files (for example separate modules, pages, or a feature and its tests). ` +
            'Every job must be something the request asks for: never add work of your own, such as linking a new file from a page. One file to make is one job, so do not split it. ' +
            `Use at most ${d.maxAgents} jobs. Each job lists the files it will create or change; no two jobs may share a file. ` +
            'Each job\'s instructions must stand alone: the worker sees only them and the file list. Use dependsOn only when a job truly needs another\'s result. ' +
            'Small, single-file or tightly coupled tasks, questions, and debugging a single problem should NOT be split: answer {"split": false, "jobs": []}. Reply with JSON only.',
        },
        { role: 'user', content: `Project folder files:\n${fileList(d.cwd)}\n\nRequest:\n${d.request}` },
      ],
      PLAN_SCHEMA,
      { signal: d.signal, maxTokens: 3000 },
    );
    d.track?.(r.usage);
    plan = normalizePlan(r.value, d.maxAgents);
  } catch (e) {
    if (d.signal.aborted) throw e;
    return null;
  }
  if (!plan) return null;

  const owner = new Map<string, string>();
  for (const j of plan) for (const f of j.files) owner.set(path.resolve(d.cwd, f), j.id);
  const workers: WorkerState[] = plan.map((j) => ({ id: j.id, title: j.title, status: 'waiting', tools: 0 }));
  show(workers, `Team: ${plan.length} agents — ${plan.map((j) => j.title).join(', ')}`);

  const reports = new Map<string, string>();
  const order = waves(plan) ?? [plan];
  for (const wave of order) {
    if (d.signal.aborted) break;
    await Promise.all(
      wave.map(async (job) => {
        const w = workers.find((x) => x.id === job.id)!;
        w.status = 'working';
        show(workers);
        const before = job.dependsOn.map((id) => `## ${plan!.find((x) => x.id === id)?.title}\n${reports.get(id) ?? '(no report)'}`).join('\n\n');
        const others = plan!.filter((x) => x.id !== job.id).map((x) => `- ${x.title}: ${x.files.join(', ') || '(no files listed)'}`).join('\n');
        const prompt =
          `You are one agent in a team working on this request at the same time as the others:\n\n<request>\n${d.request}\n</request>\n\n` +
          `Your job: ${job.title}\n${job.instructions}\n\n` +
          (job.files.length ? `Files you own (create or change only these): ${job.files.join(', ')}\n` : '') +
          (others ? `Other agents are working on these at the same time; do not edit their files:\n${others}\n` : '') +
          (before ? `\nWork finished before yours:\n${before}\n` : '') +
          `\nDo your job completely, check it (run it or its tests if you can), then reply with a short report: what you did, files changed, how you checked it, anything the others need to know.`;
        const owned = (abs: string) => {
          const o = owner.get(path.resolve(abs));
          return o && o !== job.id ? `${path.relative(d.cwd, abs)} belongs to another agent ("${plan!.find((x) => x.id === o)?.title}") working at the same time. Leave it to them; mention what it needs in your report.` : null;
        };
        try {
          const r = await d.work(job, prompt, owned, (summary) => {
            w.tools++;
            w.activity = summary;
            show(workers);
          });
          w.status = 'done';
          w.report = r.report;
          w.model = r.model;
          reports.set(job.id, r.report);
        } catch (e: any) {
          if (d.signal.aborted) throw e;
          w.status = 'failed';
          w.report = `Failed: ${e?.message ?? e}`;
          reports.set(job.id, w.report);
        }
        w.activity = undefined;
        show(workers);
      }),
    );
  }
  if (d.signal.aborted) throw new Error('aborted');
  return plan.map((j) => `## ${j.title} (${workers.find((w) => w.id === j.id)!.status})\nFiles: ${j.files.join(', ') || '-'}\n${reports.get(j.id) ?? ''}`).join('\n\n');
}
