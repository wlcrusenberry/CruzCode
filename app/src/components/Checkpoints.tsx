// Checkpoints: the project folder after each AI reply, newest first. Going back to one saves where you are first
// (so it can be undone), puts back the files as they were, and sends files that didn't exist then to Recently
// Deleted. Only files in the project folder: what happened outside it can't be undone.
import { useCallback, useEffect, useState } from 'react';
import clsx from 'clsx';
import { History, Bot, User, Flag, RotateCcw, Undo2, ChevronRight, AlertTriangle } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Button, Modal, Spinner } from './ui';

export type Checkpoint = {
  id: string;
  at: number;
  kind: 'start' | 'yours' | 'reply' | 'before' | 'restored';
  label: string;
  conv?: string;
  node?: string;
  added: string[];
  changed: string[];
  removed: string[];
  counts: { added: number; changed: number; removed: number };
  files: number;
};
type Plan = { target: Checkpoint; write: string[]; remove: string[]; outside: string[] };

const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const changeSummary = (k: { added: number; changed: number; removed: number }) =>
  [k.changed && `${k.changed} changed`, k.added && `${k.added} added`, k.removed && `${k.removed} removed`].filter(Boolean).join(' · ') || 'no file changes';

const KIND: Record<Checkpoint['kind'], { icon: any; note: string }> = {
  start: { icon: Flag, note: 'Starting point' },
  yours: { icon: User, note: 'Changes made outside CruzCode' },
  reply: { icon: Bot, note: 'After an AI reply' },
  before: { icon: History, note: 'Saved before going back' },
  restored: { icon: RotateCcw, note: 'Went back' },
};

/** Go back to a checkpoint (and the conversation too, if asked), with an Undo in the toast. */
async function goBack(convId: string, cp: Checkpoint, rewind: boolean) {
  const st = useStore.getState();
  const r = await api<{ undoTo?: string; written: number; removed: number; rewound: boolean }>(`/api/conversations/${convId}/checkpoints/restore`, { id: cp.id, rewind });
  if (r.rewound) await st.openConversation(convId);
  const what = [r.written ? `${plural(r.written, 'file')} put back` : '', r.removed ? `${plural(r.removed, 'file')} moved to Recently Deleted` : ''].filter(Boolean).join(', ') || 'no files needed changing';
  st.toast(`Went back to “${cp.label.slice(0, 50)}”: ${what}${r.rewound ? ', and the conversation too' : ''}.`, 'ok', r.undoTo
    ? {
        label: 'Undo',
        run: () =>
          void api(`/api/conversations/${convId}/checkpoints/restore`, { id: r.undoTo }).then(
            () => useStore.getState().toast('Undone: the files are as they were before going back.', 'ok'),
            (e) => useStore.getState().toast(e.message, 'err'),
          ),
      }
    : undefined);
}

export function CheckpointsPanel() {
  const conv = useStore((s) => s.conv);
  const tick = useStore((s) => s.checkpointsTick);
  const live = useStore((s) => s.live);
  const [list, setList] = useState<Checkpoint[] | null>(null);
  const [keep, setKeep] = useState(30);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Checkpoint | null>(null);
  const refresh = useCallback(async () => {
    if (!conv) return;
    try {
      const r = await api<{ checkpoints: Checkpoint[]; keepDays: number }>(`/api/conversations/${conv.id}/checkpoints`);
      setList(r.checkpoints);
      setKeep(r.keepDays);
      setErr('');
    } catch (e: any) {
      setErr(e.message);
    }
  }, [conv?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void refresh();
  }, [refresh, tick]);
  if (!conv) return null;
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line px-4 py-3 text-[12.5px] text-fg-2">
        CruzCode saves the project folder after every AI reply that changes it. Go back to any point; going back can be undone too.
        <span className="text-muted"> Kept for {keep ? `${keep} days` : 'ever'} · only files in the project folder.</span>
      </div>
      {err && <div className="px-4 py-3 text-[13px] text-err">{err}</div>}
      {!list && !err && (
        <div className="flex items-center gap-2 px-4 py-6 text-[13px] text-muted">
          <Spinner /> Loading…
        </div>
      )}
      {list && !list.length && <div className="px-4 py-6 text-[13px] text-muted">No checkpoints yet. The first is saved when the AI starts working in this folder.</div>}
      <ol className="flex-1 overflow-y-auto px-2 py-2">
        {list?.map((cp, i) => {
          const K = KIND[cp.kind];
          const files = [...cp.changed.map((f) => ['~', f]), ...cp.added.map((f) => ['+', f]), ...cp.removed.map((f) => ['−', f])];
          const isOpen = open === cp.id;
          return (
            <li key={cp.id} className="group relative rounded-xl px-2 py-2 hover:bg-hover/60">
              <div className="flex items-start gap-2.5">
                <div className={clsx('mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border', i === 0 ? 'border-accent text-accent' : 'border-line text-muted')}>
                  <K.icon size={12} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-fg" title={cp.label}>
                    {cp.label}
                  </div>
                  <div className="text-[11.5px] text-muted">
                    {K.note !== cp.label && `${K.note} · `}
                    {ago(cp.at)}
                    {cp.kind !== 'start' && ` · ${changeSummary(cp.counts)}`}
                    {i === 0 && <span className="ml-1 text-accent">· now</span>}
                  </div>
                  {files.length > 0 && (
                    <button className="mt-0.5 flex items-center gap-0.5 text-[11.5px] text-muted hover:text-fg" onClick={() => setOpen(isOpen ? null : cp.id)}>
                      <ChevronRight size={12} className={clsx('transition-transform', isOpen && 'rotate-90')} /> Files
                    </button>
                  )}
                  {isOpen && (
                    <ul className="mt-1 space-y-0.5 font-mono text-[11.5px] text-fg-2">
                      {files.map(([m, f]) => (
                        <li key={m + f} className="truncate" title={f}>
                          <span className={clsx('inline-block w-3', m === '+' ? 'text-ok' : m === '−' ? 'text-err' : 'text-warn')}>{m}</span> {f}
                        </li>
                      ))}
                      {cp.counts.added + cp.counts.changed + cp.counts.removed > files.length && <li className="text-muted">…and more</li>}
                    </ul>
                  )}
                </div>
                {i > 0 && (
                  <Button size="sm" variant="ghost" className="shrink-0 opacity-70 group-hover:opacity-100" disabled={!!live} title={live ? 'Wait for the reply to finish' : 'Put the project back as it was here'} onClick={() => setConfirm(cp)}>
                    <Undo2 size={13} /> Go back
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {confirm && <GoBackDialog convId={conv.id} cp={confirm} canRewind={confirm.conv === conv.id && !!confirm.node && !!conv.nodes[confirm.node]} onClose={() => setConfirm(null)} />}
    </div>
  );
}

function GoBackDialog({ convId, cp, canRewind, onClose }: { convId: string; cp: Checkpoint; canRewind: boolean; onClose: () => void }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Plan>(`/api/conversations/${convId}/checkpoints/plan?id=${encodeURIComponent(cp.id)}`).then(setPlan, (e) => setErr(e.message));
  }, [convId, cp.id]);
  const run = async (rewind: boolean) => {
    setBusy(true);
    try {
      await goBack(convId, cp, rewind);
      onClose();
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  const nothing = plan && !plan.write.length && !plan.remove.length;
  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <Undo2 size={16} className="text-accent" /> Go back to this checkpoint?
        </span>
      }
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {canRewind && (
            <Button variant="outline" disabled={!plan || busy} onClick={() => void run(true)} title="Also return the chat to this reply. Later messages are kept as another branch.">
              Files and conversation
            </Button>
          )}
          <Button disabled={!plan || busy} onClick={() => void run(false)}>
            {busy ? 'Going back…' : canRewind ? 'Files only' : 'Go back'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-5 text-[13.5px] text-fg-2">
        <p>
          <b className="font-medium text-fg">{cp.label}</b>
          <span className="text-muted"> · {ago(cp.at)}</span>
        </p>
        {err && <p className="text-err">{err}</p>}
        {!plan && !err && (
          <p className="flex items-center gap-2 text-muted">
            <Spinner /> Checking what would change…
          </p>
        )}
        {plan && (
          <ul className="list-disc space-y-1 pl-5">
            {nothing && <li>The files already match this checkpoint.</li>}
            {plan.write.length > 0 && <li>{plan.write.length === 1 ? '1 file will be put back as it was.' : `${plan.write.length} files will be put back as they were.`}</li>}
            {plan.remove.length > 0 && <li>{plural(plan.remove.length, 'file')} that didn't exist then will move to Recently Deleted (kept 7 days).</li>}
            <li>Where you are now is saved first, so you can come back to it.</li>
          </ul>
        )}
        {plan && plan.outside.length > 0 && (
          <p className="flex gap-2 rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-fg">
            <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warn" />
            <span>
              This also undoes {plural(plan.outside.length, 'change')} made outside CruzCode since the last checkpoint ({plan.outside.slice(0, 3).join(', ')}
              {plan.outside.length > 3 ? ', …' : ''}). They're saved first, so nothing is lost.
            </span>
          </p>
        )}
        <p className="text-[12.5px] text-muted">
          Only files in the project folder go back. Things done outside it, like installed software, messages sent, a Git push or database changes, can't be undone. Large files and ignored folders (like node_modules) aren't touched.
        </p>
      </div>
    </Modal>
  );
}

/** Under a reply: the checkpoint it saved, with a way to the timeline. */
export function CheckpointNote({ added, changed, removed }: { id: string; added: number; changed: number; removed: number }) {
  const setPanel = useStore((s) => s.setPanel);
  return (
    <div className="flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-line bg-bg-2 px-3 py-1.5 text-[12.5px] text-fg-2">
      <History size={13} className="shrink-0 text-muted" />
      <span>Checkpoint saved · {changeSummary({ added, changed, removed })}</span>
      <button className="text-accent hover:underline" onClick={() => setPanel({ open: true, tab: 'checkpoints' })}>
        Checkpoints
      </button>
    </div>
  );
}
