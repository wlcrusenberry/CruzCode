// The project's build log: every request, step, result and problem, to search through, open as a file, or have looked at.
import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, FolderOpen, RefreshCw, Search, Sparkles } from 'lucide-react';
import { useStore } from '../store';
import { api, reveal } from '../api';
import { Button, Spinner } from './ui';
import { backToBox } from './Composer';

type Entry = { head: string; body: string; bad: boolean; request: boolean };
type Log = { file: string; text: string; size: number; more: boolean; earlier: string | null };

/** The log's text as entries: each starts with a line like "[2026-12-25 07:41:02] STEP · Bash · 1.3 s". */
export function entriesOf(text: string): Entry[] {
  const out: Entry[] = [];
  for (const line of text.split('\n')) {
    const m = /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\] ([A-Z]+)/.exec(line);
    if (m) out.push({ head: line, body: '', bad: m[1] === 'FAILED' || m[1] === 'PROBLEM', request: m[1] === 'REQUEST' });
    else if (out.length && !/^=+$/.test(line)) out[out.length - 1].body += `${line.replace(/^ {4}/, '')}\n`;
  }
  return out.map((e) => ({ ...e, body: e.body.trimEnd() }));
}

/** What to hand the model: the last problems, and the last steps before the end. */
export function excerpt(all: Entry[], max = 7000): string {
  const bad = all.filter((e) => e.bad).slice(-6);
  const keep = new Set([...bad, ...all.slice(-8)]);
  const text = all.filter((e) => keep.has(e)).map((e) => `${e.head}\n${e.body.length > 900 ? `${e.body.slice(0, 500)}\n…\n${e.body.slice(-350)}` : e.body}`).join('\n');
  return text.length > max ? `…${text.slice(-max)}` : text;
}

const SHOWN = 300;

export function BuildLogPanel({ conv }: { conv: string }) {
  const [log, setLog] = useState<Log | null>(null);
  const [err, setErr] = useState('');
  const [find, setFind] = useState('');
  const [bad, setBad] = useState(false);
  const busy = useStore((s) => !!s.live);
  const remote = useStore((s) => s.remote);
  const end = useRef<HTMLDivElement>(null);
  const load = () => api<Log>(`/api/build-log?conv=${encodeURIComponent(conv)}`).then((l) => (setLog(l), setErr('')), (e) => setErr(e.message));
  useEffect(() => {
    void load();
    if (!busy) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [conv, busy]);
  const all = useMemo(() => entriesOf(log?.text ?? ''), [log]);
  const q = find.trim().toLowerCase();
  const list = all.filter((e) => (!bad || e.bad) && (!q || `${e.head}\n${e.body}`.toLowerCase().includes(q)));
  const problems = all.filter((e) => e.bad).length;
  useEffect(() => end.current?.scrollIntoView?.({ block: 'end' }), [log?.size, bad]);

  const ask = () => {
    backToBox(conv, [{ text: `Look at this part of the project's build log. Tell me in plain words what went wrong and why, then fix it.\n\n\`\`\`\n${excerpt(all).replace(/```/g, "'''")}\n\`\`\``, attachments: [] } as any]);
    useStore.getState().toast('The important part of the log is in the message box. Look it over, then send it.', 'ok');
  };

  if (err) return <p className="p-5 text-[13px] text-err">{err}</p>;
  if (!log) return <p className="flex items-center gap-2 p-5 text-[13px] text-muted"><Spinner /> Reading the log…</p>;
  if (!all.length)
    return <p className="p-5 text-[13px] leading-relaxed text-muted">Nothing yet. From your next message on, every step the AI takes in this project is written here: what it ran, what came back, and why it stopped.</p>;
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <label className="flex min-w-[140px] flex-1 items-center gap-2 rounded-lg border border-line bg-bg-2 px-2.5 py-1.5">
          <Search size={13} className="shrink-0 text-muted" />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search the log" className="w-full bg-transparent text-[13px] outline-none placeholder:text-muted" />
        </label>
        <Button size="sm" variant={bad ? 'primary' : 'outline'} onClick={() => setBad(!bad)} title="Show only what failed">
          <AlertTriangle size={13} /> {problems} {problems === 1 ? 'problem' : 'problems'}
        </Button>
        <Button size="sm" variant="outline" onClick={ask} title="Put the important part in the message box, for the AI to look at">
          <Sparkles size={13} /> Explain it
        </Button>
        {!remote && (
          <Button size="iconSm" variant="ghost" onClick={() => void reveal(log.file)} title="Show the log file in its folder">
            <FolderOpen size={14} />
          </Button>
        )}
        <Button size="iconSm" variant="ghost" onClick={() => void load()} title="Read it again">
          <RefreshCw size={14} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {(log.more || log.earlier || list.length > SHOWN) && <p className="pb-2 text-[12px] text-muted">These are the latest entries. The log file has the rest.</p>}
        {!list.length && <p className="py-4 text-[13px] text-muted">Nothing matches.</p>}
        {list.slice(-SHOWN).map((e, i) => (
          <details key={`${e.head}${i}`} open={e.request || (bad && list.length < 20)} className={clsx('border-b border-line/60 py-1.5', e.request && 'mt-2')}>
            <summary className={clsx('cursor-pointer break-words font-mono text-[11.5px]', e.bad ? 'text-err' : e.request ? 'text-accent' : 'text-fg-2')}>
              {e.head}
              {!e.request && e.body && <span className="text-muted"> · {e.body.split('\n')[0].slice(0, 110)}</span>}
            </summary>
            {e.body && <pre className="mt-1.5 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-bg-2 p-2.5 font-mono text-[11.5px] leading-relaxed text-fg-2">{e.body}</pre>}
          </details>
        ))}
        <div ref={end} />
      </div>
    </div>
  );
}
