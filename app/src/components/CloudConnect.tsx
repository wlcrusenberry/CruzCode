// Cloud AI services (Claude, ChatGPT, Grok, Gemini…) with your own API key. Nothing is sent to a service until you
// agree that its own rules apply: CruzCode's no-refusal promise covers only models you run yourself.
import { sure } from './Ask';
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Check, ChevronLeft, Cloud, ExternalLink, Loader2, Plug, Search, ShieldAlert, Trash2 } from 'lucide-react';
import { api, openUrl } from '../api';
import { useStore } from '../store';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { Button, Field, inputCls } from './ui';
import type { ModelInfo, Profile } from '../types';

export type CloudService = { id: string; name: string; company: string; keyUrl: string; suggested?: string };

export function useCloudServices() {
  const [list, setList] = useState<CloudService[] | null>(null);
  useEffect(() => {
    api<{ services: CloudService[] }>('/api/cloud-services')
      .then((r) => setList(r.services))
      .catch(() => setList([]));
  }, []);
  return list;
}

/** The notice to agree to before a cloud service is used. */
export function CloudNotice({ svc, agreed, onAgree }: { svc: CloudService; agreed: boolean; onAgree: (v: boolean) => void }) {
  return (
    <div className="rounded-xl border border-warn/50 bg-warn/10 p-4 text-[13px]">
      <div className="mb-2 flex items-center gap-2 font-semibold">
        <ShieldAlert size={16} className="text-warn" /> {svc.company}'s rules apply to {svc.name}
      </div>
      <ul className="ml-4 list-disc space-y-1 text-fg-2">
        <li>Your messages, files you attach, and what {svc.name} writes go to {svc.company}'s servers, not just your computer.</li>
        <li>
          {svc.company} applies its own terms and content policies. {svc.name} may refuse requests, filter replies or end a conversation, and CruzCode can't change that. CruzCode's no-refusal promise covers only models you run yourself.
        </li>
        <li>{svc.company} may keep your data under its own privacy policy, and use is billed to your {svc.company} account.</li>
        <li>Auto never chooses a cloud service for you. It's used only when you pick it.</li>
      </ul>
      <label className="mt-3 flex cursor-pointer items-start gap-2.5 font-medium">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent)]" checked={agreed} onChange={(e) => onAgree(e.target.checked)} />
        <span>I understand that {svc.company}'s rules apply when I use {svc.name}, and I agree to continue.</span>
      </label>
    </div>
  );
}

export function CloudEditor({ name, existing, onDone }: { name: string | null; existing?: Profile; onDone: () => void }) {
  const server = useStore((s) => s.server)!;
  const services = useCloudServices();
  const [svcId, setSvcId] = useState<string | null>(existing?.cloud ?? null);
  const [agreed, setAgreed] = useState(!!existing?.cloudAgreed);
  const [key, setKey] = useState(existing?.apiKey ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  const [models, setModels] = useState<ModelInfo[] | null>(name ? (server.conn[name]?.models ?? null) : null);
  const [status, setStatus] = useState<{ busy: boolean; error: string }>({ busy: false, error: '' });
  const [q, setQ] = useState('');
  const svc = services?.find((s) => s.id === svcId);
  const [label, setLabel] = useState(existing?.label ?? '');

  if (!services) return <Loader2 size={16} className="spin" />;
  const back = (
    <button onClick={svc && !name ? () => (setSvcId(null), setModels(null), setStatus({ busy: false, error: '' })) : onDone} className="mb-3 flex items-center gap-1 text-[12.5px] text-muted hover:text-fg">
      <ChevronLeft size={14} /> {svc && !name ? 'Cloud services' : 'Connections'}
    </button>
  );
  if (!svc)
    return (
      <div>
        {back}
        <h2 className="text-[17px] font-semibold">Cloud AI service</h2>
        <p className="mt-1 mb-4 text-[13px] text-fg-2">Use a model from a company's cloud with your own API key. You'll see that company's rules before anything is sent.</p>
        <div className="grid grid-cols-2 gap-2.5">
          {services.map((s) => (
            <button key={s.id} onClick={() => (setSvcId(s.id), setLabel(s.name), setAgreed(false))} className="flex items-center gap-3 rounded-xl border border-line p-3.5 text-left hover:bg-hover">
              <Cloud size={18} className="shrink-0 text-accent" />
              <span>
                <span className="block text-[13.5px] font-medium">{s.name}</span>
                <span className="block text-[12px] text-muted">{s.company}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    );

  const connect = async () => {
    setStatus({ busy: true, error: '' });
    const r = await api('/api/connect', { cloud: svc.id, apiKey: key, agreed, name }).catch((e) => ({ ok: false, error: e.message }) as any);
    if (r.ok) {
      setModels(r.models);
      setStatus({ busy: false, error: '' });
      if (!model && r.models.length) setModel((r.models.find((m: ModelInfo) => m.id === svc.suggested) ?? r.models[0]).id);
    } else {
      setModels(null);
      setStatus({ busy: false, error: r.error });
    }
  };
  const save = async () => {
    const base = (label.trim() || svc.name).replace(/[^\w .-]/g, '').trim() || svc.id;
    let key2 = name ?? base;
    if (!name) for (let i = 2; server.profiles.some((x) => x.name === key2); i++) key2 = `${base} ${i}`;
    const prof: Profile = { type: 'openai', url: '', cloud: svc.id, apiKey: key, model, label: label.trim() || svc.name, cloudAgreed: existing?.cloudAgreed ?? new Date().toISOString() };
    const body: any = { profiles: { [key2]: prof } };
    if (!name && !server.profiles.length) body.activeProfile = key2;
    try {
      await api('/api/config', body);
      useStore.getState().toast(`Connected to ${svc.name} · ${model}`, 'ok');
      onDone();
    } catch (e: any) {
      setStatus({ busy: false, error: e.message });
    }
  };
  const remove = async () => {
    if (!name || !(await sure(`Remove the connection “${label}”? ${HOLD_NOTE}`, 'Remove'))) return;
    const r = await api('/api/config', { profiles: { [name]: null } });
    onDone();
    deletedToast(`The connection “${label}”`, r.trashed?.[0]);
  };
  const shown = (models ?? []).filter((m) => m.id.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      {back}
      <h2 className="text-[17px] font-semibold">
        {svc.name} <span className="text-[13px] font-normal text-muted">by {svc.company}</span>
      </h2>
      <div className="mt-4 space-y-4">
        <CloudNotice svc={svc} agreed={agreed} onAgree={setAgreed} />
        <div className={clsx('space-y-3', !agreed && 'pointer-events-none opacity-45')} aria-disabled={!agreed}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name">
              <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} disabled={!agreed} />
            </Field>
            <Field label={`${svc.company} API key`}>
              <input type="password" className={inputCls + ' font-mono'} value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && key && connect()} placeholder="paste your key" autoComplete="off" disabled={!agreed} />
            </Field>
          </div>
          <button onClick={() => openUrl(svc.keyUrl)} className="flex items-center gap-1 text-[12.5px] text-accent hover:underline">
            Get your {svc.company} API key <ExternalLink size={12} />
          </button>
          <div className="flex items-center gap-3">
            <Button variant={models ? 'outline' : 'primary'} onClick={connect} disabled={!agreed || !key || status.busy}>
              {status.busy ? <Loader2 size={14} className="spin" /> : <Plug size={14} />} {models ? 'Reconnect' : 'Connect'}
            </Button>
            {models && !status.error && (
              <span className="flex items-center gap-1.5 text-[13px] text-ok">
                <Check size={14} /> Connected · {models.length} models
              </span>
            )}
          </div>
          {status.error && (
            <p className="rounded-lg border border-err/40 bg-err/10 px-3 py-2 text-[13px] text-err" role="alert">
              {status.error}
            </p>
          )}
          {models && (
            <div>
              <div className="mb-2 flex items-center justify-between">
                <div className="text-[13px] font-medium">Choose a model</div>
                <div className="flex items-center gap-1.5 rounded-lg border border-line px-2">
                  <Search size={13} className="text-muted" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" className="w-36 bg-transparent py-1 text-[12.5px] outline-none" />
                </div>
              </div>
              <div className="max-h-64 overflow-y-auto rounded-xl border border-line">
                {shown.map((m) => (
                  <button key={m.id} onClick={() => setModel(m.id)} className={clsx('flex w-full items-center gap-3 border-b border-line px-3.5 py-2 text-left text-[13px] last:border-0 hover:bg-hover', model === m.id && 'bg-accent-soft/40')}>
                    <span className={clsx('flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', model === m.id ? 'border-accent bg-accent text-white' : 'border-line-2')}>{model === m.id && <Check size={10} strokeWidth={3} />}</span>
                    <span className="truncate font-medium">{m.id}</span>
                  </button>
                ))}
                {!shown.length && <div className="p-4 text-[13px] text-muted">{q ? 'No match.' : 'This account lists no models.'}</div>}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="mt-6 flex items-center gap-2 border-t border-line pt-4">
        {name && (
          <Button variant="ghost" className="text-err" onClick={remove}>
            <Trash2 size={14} /> Remove
          </Button>
        )}
        <div className="flex-1" />
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="primary" onClick={save} disabled={!agreed || !key || !model || (!models && !name)}>
          {name ? 'Save' : 'Save and use'}
        </Button>
      </div>
    </div>
  );
}
