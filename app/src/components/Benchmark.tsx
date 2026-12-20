// Settings → Benchmark: run Cruz-Vibe's coding tasks against a connected model and compare the results over time.
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Check, X, Play, Square } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Button, Field, inputCls, Spinner } from './ui';

type Summary = { id: string; label: string; model: string; profile: string; startedAt: string; version: string; passed: number; total: number; passRate: number; seconds: number; toolErrors: number; repairs?: number };
type Result = { task: string; ok: boolean; detail: string; seconds: number; steps: number; toolErrors: Record<string, number>; repairs?: Record<string, number>; error?: string };
type Running = { profile: string; model: string; planner: string | null; index: number; of: number; task: string; results: Result[] };
type Task = { id: string; title: string; skill: string };

export function Benchmark() {
  const server = useStore((s) => s.server);
  const running = useStore((s) => s.bench);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [reports, setReports] = useState<Summary[] | null>(null);
  const [pick, setPick] = useState('');
  const [planner, setPlanner] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Result[] | null>(null);

  const models = Object.entries(server?.conn ?? {}).flatMap(([profile, c]: [string, any]) =>
    c?.ok ? (c.models ?? []).filter((m: any) => m.type !== 'embedding').map((m: any) => ({ key: `${profile}\u0000${m.id}`, profile, id: m.id })) : [],
  );
  const load = () =>
    api('/api/bench').then((r) => {
      setTasks(r.tasks ?? []);
      setReports(r.reports ?? []);
      useStore.setState({ bench: r.running ?? null });
    });
  useEffect(() => {
    void load();
  }, []);
  // reload the list when a run finishes
  const wasRunning = !!running;
  useEffect(() => {
    if (!wasRunning) void load();
  }, [wasRunning]);

  const chosen = models.find((m) => m.key === pick) ?? models[0];
  const start = async () => {
    if (!chosen) return;
    try {
      await api('/api/bench/run', { profile: chosen.profile, model: chosen.id, planner: planner || undefined });
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    }
  };
  const show = async (id: string) => {
    if (open === id) return setOpen(null);
    setOpen(id);
    setDetail(null);
    const r = await api(`/api/bench/report?id=${encodeURIComponent(id)}`);
    setDetail(r.report?.results ?? []);
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Benchmark</h2>
        <p className="mt-1 text-[13px] text-fg-2">
          {tasks.length || 10} small coding tasks (fix a bug, add a function, rename across files, edit one line among look-alikes, make tests pass…), each in a fresh
          folder and scored by code. Use it to see which of your models works best with Cruz-Vibe. Results also teach Auto which models do well at code.
        </p>
      </div>

      {running ? (
        <div className="space-y-3 rounded-xl border border-line p-4">
          <div className="flex items-center gap-3">
            <Spinner />
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="truncate font-medium">{running.model}</div>
              <div className="text-muted">
                {running.of ? `Task ${Math.min(running.index + 1, running.of)} of ${running.of}` : 'Starting'}
                {running.task ? `: ${running.task}` : ''}
              </div>
            </div>
            <Button size="sm" onClick={() => api('/api/bench/stop', {})}>
              <Square size={12} /> Stop
            </Button>
          </div>
          {running.results.length > 0 && <ResultList results={running.results} />}
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-line p-4">
          {models.length === 0 ? (
            <p className="text-[13px] text-muted">Connect a model server first (Settings → Connections).</p>
          ) : (
            <>
              <Field label="Model to test">
                <select className={inputCls} value={chosen?.key ?? ''} onChange={(e) => setPick(e.target.value)}>
                  {models.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.id} · {m.profile}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Planner (optional)" hint="Test the plan-then-do setup: this model writes a plan first, the model above does the work.">
                <select className={inputCls} value={planner} onChange={(e) => setPlanner(e.target.value)}>
                  <option value="">None</option>
                  {models
                    .filter((m) => m.profile === chosen?.profile && m.id !== chosen?.id)
                    .map((m) => (
                      <option key={m.key} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                </select>
              </Field>
              <div className="flex items-center gap-3">
                <Button variant="primary" onClick={start}>
                  <Play size={13} /> Run benchmark
                </Button>
                <span className="text-[12.5px] text-muted">Takes a few minutes per task on a local model.</span>
              </div>
            </>
          )}
        </div>
      )}

      <div>
        <div className="mb-2 text-[13px] font-medium">Results</div>
        {reports === null ? (
          <Spinner />
        ) : reports.length === 0 ? (
          <p className="text-[13px] text-muted">No runs yet.</p>
        ) : (
          <div className="divide-y divide-line rounded-xl border border-line">
            {reports.map((r) => (
              <div key={r.id}>
                <button onClick={() => show(r.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left text-[13px] hover:bg-hover/60">
                  <Score passed={r.passed} total={r.total} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{r.model}</div>
                    <div className="text-[12px] text-muted">
                      {new Date(r.startedAt).toLocaleString()} · {Math.round(r.seconds / 60)} min · {r.toolErrors} failed tool calls{r.repairs ? ` · ${r.repairs} repaired` : ''}
                      {r.label ? ` · ${r.label}` : ''}
                    </div>
                  </div>
                </button>
                {open === r.id && <div className="px-3 pb-3">{detail ? <ResultList results={detail} /> : <Spinner />}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Score({ passed, total }: { passed: number; total: number }) {
  const pct = total ? passed / total : 0;
  return <span className={clsx('w-14 shrink-0 rounded-md px-1.5 py-0.5 text-center text-[12px] font-semibold tabular-nums', pct >= 0.8 ? 'bg-green-500/15 text-green-600' : pct >= 0.5 ? 'bg-amber-500/15 text-amber-600' : 'bg-red-500/15 text-red-600')}>{passed}/{total}</span>;
}

function ResultList({ results }: { results: Result[] }) {
  return (
    <ul className="space-y-1 text-[12.5px]">
      {results.map((r, k) => (
        <li key={k} className="flex items-start gap-2">
          {r.ok ? <Check size={14} className="mt-0.5 shrink-0 text-green-600" /> : <X size={14} className="mt-0.5 shrink-0 text-red-600" />}
          <span className="w-40 shrink-0 truncate font-medium">{r.task}</span>
          <span className="w-12 shrink-0 tabular-nums text-muted">{Math.round(r.seconds)}s</span>
          <span className="min-w-0 flex-1 text-muted">{r.ok ? `${r.steps} steps` : r.detail}</span>
        </li>
      ))}
    </ul>
  );
}
