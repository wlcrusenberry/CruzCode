// Small Tiiny pieces outside the Models page: the one quiet line above the message box that suggests a better model,
// the Load button on a "not loaded" error, and Test connection in the connection settings.
import { useEffect, useRef, useState } from 'react';
import { Check, Cpu, Loader2, Plug, X } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { openModels, tiinyDo, useTiiny } from '../lib/tiiny';
import type { Suggestion } from '@engine/tiinysuggest.ts';
import type { Conversation, Profile } from '../types';
import { Button } from './ui';

const HIDDEN = 'cruz.tiinyHints';
const hidden = (): string[] => {
  try {
    const l = JSON.parse(localStorage.getItem(HIDDEN) ?? '[]');
    return Array.isArray(l) ? l : [];
  } catch {
    return [];
  }
};
/** Shown once and the message was sent anyway: not again until CruzCode restarts. */
const ignored = new Set<string>();
const WAIT = 900;

export function TiinyHint({ conv, text, attachments, mode, off }: { conv: Conversation | null; text: string; attachments: string[]; mode: 'chat' | 'project'; off?: boolean }) {
  const server = useStore((s) => s.server);
  const draft = useStore((s) => s.draft);
  const remote = useStore((s) => s.remote);
  const tick = useTiiny((s) => s.tick);
  const [s, setS] = useState<(Suggestion & { profile: string }) | null>(null);
  const shown = useRef(s);
  shown.current = s;
  const tiinys = (server?.profiles ?? []).filter((p) => p.type === 'tiiny');
  const profile = conv?.profile ?? draft.profile ?? server?.activeProfile;
  const model = conv?.model || draft.model || (server?.autoRoute !== false ? '@auto' : server?.profiles.find((p) => p.name === profile)?.model) || '';
  const involved = tiinys.length > 0 && (model === '@auto' || tiinys.some((p) => p.name === profile));
  const t = text.trim();
  const ask = involved && !off && (t.length >= 8 || attachments.length > 0);
  const files = attachments.join(',');

  useEffect(() => {
    if (!ask) {
      if (!t && !files && shown.current) ignored.add(shown.current.key); // sent without using it
      setS(null);
      return;
    }
    let gone = false;
    const timer = setTimeout(() => {
      api('/api/tiiny/suggest', { text: t, attachments, mode, profile, model }).then(
        (r) => {
          const x = r?.suggestion;
          // CruzCode loads these by itself when the message is sent
          const byItself = !!server?.tiinyAutoLoad && !remote && x?.action === 'load' && (model === '@auto' ? x.chat || x.need === 'image' : x.id === model);
          if (!gone) setS(x?.key && !byItself && !hidden().includes(x.key) && !ignored.has(x.key) ? x : null);
        },
        () => {},
      );
    }, WAIT);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [ask, t, files, mode, profile, model, tick]);

  if (!s) return null;
  const dismiss = () => {
    localStorage.setItem(HIDDEN, JSON.stringify([...hidden().filter((k) => k !== s.key), s.key].slice(-200)));
    setS(null);
  };
  const use = async () => {
    const patch = { profile: s.profile, model: s.id };
    if (conv) await api(`/api/conversations/${conv.id}/update`, patch).catch((e) => useStore.getState().toast(e.message, 'err'));
    else useStore.setState({ draft: { ...useStore.getState().draft, ...patch } });
    setS(null);
  };
  const change = async (action: 'load' | 'download') => {
    if (await tiinyDo(s.profile, action, { id: s.id })) setS(null);
  };
  const link = 'font-medium text-accent hover:underline';
  return (
    <div role="status" className="mx-3 mt-2.5 flex items-start gap-2 rounded-lg bg-bg-2 px-3 py-2 text-[12.5px] text-fg-2">
      <Cpu size={14} className="mt-0.5 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        {s.text}{' '}
        {s.action === 'use' && <button className={link} onClick={() => void use()}>Use it</button>}
        {s.action === 'load' && !remote && <button className={link} onClick={() => void change('load')}>Load it</button>}
        {s.action === 'download' && !remote && <button className={link} onClick={() => void change('download')}>Download</button>}
        {s.action !== 'use' && (
          <button className={'ml-3 ' + (s.action === 'see' ? link : 'text-muted hover:text-fg hover:underline')} onClick={() => openModels(s.id)}>
            Details
          </button>
        )}
      </div>
      <button className="shrink-0 rounded p-0.5 text-muted hover:text-fg" onClick={dismiss} aria-label="Dismiss this suggestion" title="Don’t suggest this again">
        <X size={13} />
      </button>
    </div>
  );
}

/** On a reply that failed because its model isn't loaded. */
export function LoadModelButton({ load }: { load: { profile: string; model: string } }) {
  const remote = useStore((s) => s.remote);
  if (remote) return null; // a paired phone can only look
  return (
    <Button size="sm" variant="primary" onClick={() => void tiinyDo(load.profile, 'load', { id: load.model })}>
      Load {load.model.split('/').pop()}
    </Button>
  );
}

/** Connection settings, for a Tiiny: where to find the address and key, and a read-only test of both. */
export function TiinyConnect({ p, name }: { p: Profile; name: string | null }) {
  const [r, setR] = useState<{ busy?: boolean; ok?: boolean; text?: string }>({});
  useEffect(() => setR({}), [p.url, p.apiKey]);
  const viaName = /\.tiiny(:\d+)?(\/|$)/i.test(p.url.trim());
  const test = async () => {
    setR({ busy: true });
    const x = await api('/api/tiiny/test', { url: p.url, apiKey: p.apiKey ?? '', name }).catch((e) => ({ ok: false, error: e.message }));
    setR({ ok: x.ok, text: x.ok ? x.message : x.error });
  };
  return (
    <div className="mt-4 rounded-xl border border-line bg-bg-2 px-4 py-3 text-[12.5px] text-fg-2">
      <ul className="list-disc space-y-1 pl-4">
        <li>
          <b className="font-medium text-fg">IP address:</b> in TiinyOS, Settings → Networks.
        </li>
        <li>
          <b className="font-medium text-fg">API key:</b> in TiinyOS, click your avatar → Settings → API Key.
        </li>
        {viaName && <li>A name ending in .api.tiiny only works on a computer running TiinyOS, and only for chatting. To load, download and delete models from CruzCode, use the IP address.</li>}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button size="sm" onClick={() => void test()} disabled={r.busy || !p.url.trim()}>
          {r.busy ? <Loader2 size={13} className="spin" /> : <Plug size={13} />} Test connection
        </Button>
        <span role="status" className={r.ok ? 'text-ok' : 'text-err'}>
          {r.ok && <Check size={13} className="mr-1 inline" />}
          {r.text}
        </span>
      </div>
    </div>
  );
}
