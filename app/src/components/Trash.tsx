// Recently Deleted: everything deleted in the last 7 days, with Restore and Delete now. The engine erases items after 7 days.
import { sure } from './Ask';
import { useEffect, useState } from 'react';
import { MessageSquare, Code2, FolderKanban, FileText, Sparkles, Image, FileCode2, GitBranch, Plug, RotateCcw, Trash2, Bot } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Button, Spinner } from './ui';
import { restoreItem, HOLD_DAYS } from '../lib/trash';

type Item = { id: string; kind: string; label: string; detail?: string; deletedAt: number; purgeAt: number; size: number; count: number };

const KINDS: Record<string, { noun: string; icon: any }> = {
  conversation: { noun: 'Chat', icon: MessageSquare },
  project: { noun: 'Project', icon: FolderKanban },
  knowledge: { noun: 'Knowledge file', icon: FileText },
  bot: { noun: 'Bot', icon: Bot },
  skill: { noun: 'Skill', icon: Sparkles },
  background: { noun: 'Background picture', icon: Image },
  files: { noun: 'Discarded changes', icon: FileCode2 },
  'ai-files': { noun: 'Deleted by the AI', icon: Bot },
  texts: { noun: 'Admin text changes', icon: FileText },
  branch: { noun: 'Git branch', icon: GitBranch },
  connection: { noun: 'Connection', icon: Plug },
};

export function ago(t: number, now = Date.now()) {
  const m = Math.floor((now - t) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h > 1 ? 's' : ''} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d > 1 ? 's' : ''} ago`;
}
/** "Erased in 6 days" / "in 5 hours" / "within the hour" */
export function erasedIn(purgeAt: number, now = Date.now()) {
  const ms = purgeAt - now;
  if (ms <= 3_600_000) return 'Erased within the hour';
  const h = Math.ceil(ms / 3_600_000);
  if (h < 24) return `Erased in ${h} hour${h > 1 ? 's' : ''}`;
  const d = Math.ceil(ms / 86_400_000);
  return `Erased in ${d} day${d > 1 ? 's' : ''}`;
}
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function TrashPage() {
  const server = useStore((s) => s.server);
  const toast = useStore((s) => s.toast);
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    api<{ items: Item[] }>('/api/trash')
      .then((r) => setItems(r.items))
      .catch((e) => (toast(e.message, 'err'), setItems([])));
  useEffect(() => void load(), [server]); // anything deleted or restored elsewhere pushes new state

  const restore = async (it: Item) => {
    setBusy(it.id);
    await restoreItem(it.id);
    setBusy(null);
    void load();
  };
  const erase = async (it: Item) => {
    if (!(await sure(`Delete “${it.label}” for good now? This can’t be undone.`, 'Delete for good'))) return;
    setBusy(it.id);
    try {
      await api('/api/trash/purge', { id: it.id });
    } catch (e: any) {
      toast(e.message, 'err');
    }
    setBusy(null);
    void load();
  };
  const emptyAll = async () => {
    if (!items?.length || !(await sure(`Delete all ${items.length} item${items.length > 1 ? 's' : ''} in Recently Deleted for good? This can’t be undone.`, 'Delete for good'))) return;
    setBusy('all');
    try {
      const r = await api<{ erased: number }>('/api/trash/empty', {});
      toast(`Erased ${r.erased} item${r.erased === 1 ? '' : 's'} for good.`, 'ok');
    } catch (e: any) {
      toast(e.message, 'err');
    }
    setBusy(null);
    void load();
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[920px] px-8 py-10 [html[data-device=phone]_&]:px-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="font-serif text-[30px]">Recently Deleted</h1>
          {!!items?.length && (
            <Button variant="ghost" onClick={emptyAll} disabled={busy === 'all'} className="text-err [html[data-device=phone]_&]:hidden">
              {busy === 'all' ? <Spinner /> : <Trash2 size={14} />} Empty now
            </Button>
          )}
        </div>
        <p className="mt-2 text-[13.5px] text-fg-2">
          Things you delete stay here for {HOLD_DAYS} days so you can restore them. After {HOLD_DAYS} days they’re erased for good.
        </p>
        {items === null ? (
          <div className="mt-10 flex justify-center">
            <Spinner />
          </div>
        ) : !items.length ? (
          <div className="mt-10 rounded-2xl border border-dashed border-line p-10 text-center text-[13.5px] text-muted">Nothing has been deleted in the last {HOLD_DAYS} days.</div>
        ) : (
          <ul className="mt-6 divide-y divide-line/70 rounded-2xl border border-line bg-card" aria-label="Deleted items">
            {items.map((it) => {
              const k = KINDS[it.kind] ?? { noun: 'Item', icon: FileText };
              const Icon = it.kind === 'conversation' && it.detail === 'Code' ? Code2 : k.icon;
              return (
                <li key={it.id} className="flex items-center gap-3 px-4 py-3">
                  <Icon size={16} className="shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium">{it.label}</div>
                    <div className="truncate text-[12px] text-muted">
                      {k.noun}
                      {it.detail && it.kind !== 'conversation' ? ` · ${it.detail}` : ''} · deleted {ago(it.deletedAt)}
                      {it.size > 0 ? ` · ${fmtSize(it.size)}` : ''}
                    </div>
                  </div>
                  <span className="hidden shrink-0 text-[12px] text-muted sm:inline">{erasedIn(it.purgeAt)}</span>
                  <Button size="sm" variant="ghost" onClick={() => restore(it)} disabled={!!busy} title="Put it back where it was">
                    {busy === it.id ? <Spinner size={12} /> : <RotateCcw size={13} />} Restore
                  </Button>
                  <Button size="iconSm" variant="ghost" onClick={() => erase(it)} disabled={!!busy} title="Delete for good now" aria-label={`Delete ${it.label} for good`} className="hover:text-err [html[data-device=phone]_&]:hidden">
                    <Trash2 size={13} />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
