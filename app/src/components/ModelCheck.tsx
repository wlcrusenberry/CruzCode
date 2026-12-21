// The model check's result as a small badge (model picker, Connections), and a button to run it.
import clsx from 'clsx';
import { api } from '../api';
import { useStore } from '../store';

const LOOK = {
  code: { text: 'Code ✓', cls: 'border-ok/40 text-ok', title: 'Passed the model check: calls tools and writes files correctly. Good for Code mode.' },
  limited: { text: 'Code: limited', cls: 'border-warn/40 text-warn', title: 'Calls tools but stumbled in the model check. It may struggle with bigger coding tasks; fine for chat.' },
  chat: { text: 'Chat', cls: 'border-line text-muted', title: "Didn't call tools in the model check. Best for chat; Code mode needs a model that uses tools." },
} as const;

export function CheckBadge({ k }: { k: string }) {
  const r = useStore((s) => s.server?.modelChecks?.[k]);
  const running = useStore((s) => !!s.server?.modelChecking?.includes(k));
  if (running) return <span className="rounded-full border border-line px-1.5 text-[10.5px] text-muted" title="Checking how well this model works in Code mode…">checking…</span>;
  if (!r) return null;
  const l = LOOK[r.verdict];
  return (
    <span className={clsx('rounded-full border px-1.5 text-[10.5px] whitespace-nowrap', l.cls)} title={`${l.title} (${r.passed}/3)`}>
      {l.text}
    </span>
  );
}

export function checkModel(profile: string, model: string) {
  return api('/api/model-check', { profile, model }).catch((e) => useStore.getState().toast(e.message, 'err'));
}

/** The verdict in words, for Connections: "Good for Code mode", with a Check / Check again link. */
export function CheckLine({ profile, model }: { profile: string; model: string }) {
  const k = `${profile}/${model}`;
  const r = useStore((s) => s.server?.modelChecks?.[k]);
  const running = useStore((s) => !!s.server?.modelChecking?.includes(k));
  const words = { code: 'Good for Code mode', limited: 'Limited in Code mode', chat: 'Best for chat' } as const;
  return (
    <span className="inline-flex items-center gap-1.5">
      {running ? <span className="text-muted">Checking how it does in Code mode…</span> : r ? <CheckBadge k={k} /> : null}
      {r && !running && <span className="text-muted">{words[r.verdict]}</span>}
      {!running && (
        <button className="text-accent hover:underline" onClick={() => void checkModel(profile, model)} title="A short test, run on this model: does it call tools and write files correctly? Takes about as long as three short replies.">
          {r ? 'Check again' : 'Check it'}
        </button>
      )}
    </span>
  );
}
