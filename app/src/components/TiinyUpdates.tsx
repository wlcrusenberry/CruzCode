// Updates for the Tiiny itself, looked up here so TiinyOS doesn't have to be opened to find out. Installing one stays in
// TiinyOS: it restarts the device, and some versions need a newer TiinyOS first.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { api } from '../api';
import { openModels } from '../lib/tiiny';
import { useStore } from '../store';
import { Button, Spinner } from './ui';
import type { TiinyUpdates as Found } from '@engine/tiinyview.ts';

export function useTiinyUpdates(profile?: string) {
  const [found, setFound] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const turn = useRef(0);
  const look = useCallback(async () => {
    const n = ++turn.current;
    setBusy(true);
    setError('');
    const r = await api<any>(`/api/tiiny/updates${profile ? `?profile=${encodeURIComponent(profile)}` : ''}`).catch((e) => ({ ok: false, error: e?.message ?? String(e) }));
    if (n !== turn.current) return; // another Tiiny was chosen meanwhile
    setBusy(false);
    if (r.ok) setFound(r.updates ?? []);
    else setError(r.error ?? 'The Tiiny couldn’t be asked.');
  }, [profile]);
  useEffect(() => () => void turn.current++, [profile]);
  return { found, busy, error, look };
}

/** The line for one Tiiny: its version, and what is new when an update waits. */
function One({ u, models }: { u: Found; models?: boolean }) {
  const s = u.system;
  return (
    <div className="text-[13px] text-fg-2">
      <div className="flex items-start gap-2">
        {s?.available ? <ArrowUpCircle size={15} className="mt-0.5 shrink-0 text-warn" /> : <CheckCircle2 size={15} className={s && !s.offline ? 'mt-0.5 shrink-0 text-ok' : 'mt-0.5 shrink-0 text-muted'} />}
        <div className="min-w-0 flex-1 break-words">
          <b className="font-medium text-fg">{u.label}</b>{' '}
          {!s
            ? u.error
            : s.available
              ? `can be updated from ${s.current} to ${s.latest ?? 'a newer version'}${s.required ? ' (the Tiiny says this one is required)' : ''}.`
              : s.offline
                ? `has version ${s.current}. It can’t reach its update server now, so newer versions may not be listed.`
                : `has version ${s.current}, the latest.`}
          {s?.busy && ' It is busy with an update now.'}
          {s?.restart && ' It has to restart to finish an update.'}
        </div>
      </div>
      {s?.available && (
        <div className="mt-2 ml-[23px] space-y-2">
          {(s.subtitle || s.notes) && (
            <div className="max-h-60 overflow-y-auto rounded-lg bg-bg-2 px-3 py-2 text-[12.5px] whitespace-pre-wrap select-text">
              {s.subtitle && <div className="font-medium text-fg">{s.subtitle}</div>}
              {s.notes}
            </div>
          )}
          <p className="text-[12.5px] text-muted">Install it in the TiinyOS app. The Tiiny restarts, so let anything it is working on finish first.</p>
        </div>
      )}
      {models && u.models.length > 0 && (
        <div className="mt-1.5 ml-[23px]">
          {u.models.length === 1 ? 'A model has' : `${u.models.length} models have`} a new version: {u.models.map((m) => m.name).join(', ')}.{' '}
          <button className="text-accent hover:underline" onClick={() => (useStore.getState().setModal(null), openModels())}>Open Tiiny Models</button>
        </div>
      )}
    </div>
  );
}

/** On the Tiiny Models page: looks by itself when the page opens. */
export function TiinyVersion({ profile }: { profile: string }) {
  const { found, busy, error, look } = useTiinyUpdates(profile);
  useEffect(() => void look(), [look]);
  const u = found?.find((x) => x.profile === profile);
  return (
    <div className="mt-4 flex items-start gap-3 rounded-xl border border-line bg-card px-4 py-3">
      <div className="min-w-0 flex-1 text-[13px] text-fg-2">{error || (u ? <One u={u} /> : <span className="flex items-center gap-2 text-muted"><Spinner size={12} /> Looking for updates…</span>)}</div>
      <Button size="sm" disabled={busy} onClick={() => void look()}><RefreshCw size={12} /> {busy && u ? 'Checking…' : 'Check for updates'}</Button>
    </div>
  );
}

/** In Settings → About: every connected Tiiny, when asked. */
export function TiinyUpdateCheck() {
  const has = useStore((s) => !!s.server?.profiles.some((p) => p.type === 'tiiny'));
  const { found, busy, error, look } = useTiinyUpdates();
  if (!has) return null;
  return (
    <div className="space-y-2.5 border-t border-line pt-3">
      <p className="text-[12.5px] text-fg-2">Your Tiiny and its models can have updates too. You can check for them here instead of in TiinyOS. The automatic check above looks for them as well.</p>
      <Button disabled={busy} onClick={() => void look()}>{busy ? 'Checking…' : 'Check my Tiiny'}</Button>
      {error && <p className="text-[12.5px] text-err">{error}</p>}
      {found?.map((u) => <One key={u.profile} u={u} models />)}
    </div>
  );
}
