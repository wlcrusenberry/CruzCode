// Models: what is on the user's Tiiny and what its store offers. Load, unload, download, update and delete, with the
// downloads and their queue always in view. The Tiiny does the downloading; this page asks the engine how it's going
// every 2.5 s while it is open and on screen. Everything the device sends is drawn as plain text.
import { TiinyVersion } from './TiinyUpdates';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import clsx from 'clsx';
import { AlertTriangle, Box, Cpu, Download, HardDrive, Image as ImageIcon, MessageSquare, Package, Pause, Play, RefreshCw, RotateCcw, Search, Trash2, Video, Volume2, X } from 'lucide-react';
import { api, token } from '../api';
import { useStore } from '../store';
import { tiinyDo, useTiiny } from '../lib/tiiny';
import type { Ask } from '../lib/tiiny';
import { browse, CATEGORIES, gb, mainAction, mergeModels, sayTime, shortBy, bytesLeft, SORTS, whyNot } from '@engine/tiinyview.ts';
import type { Action, Browse, Category, Ctx, DeviceModel, Row, Running, Sort, Storage, StoreModel } from '@engine/tiinyview.ts';
import { Button, fmtCtx, inputCls, Modal, Spinner, Toggle } from './ui';

type Item = { id: string; name: string; size?: number };
type Local = { op: { kind: string; id?: string; text: string } | null; ask: Ask | null; queue: Item[]; current: { id: string; name: string } | null; stopped: { id: string; name: string; error: string } | null; held: boolean; lost: { id: string; name: string; error: string }[]; inUse: string[] };
type State = Partial<Local> & { ok: boolean; kind?: string; error?: string; profile?: string; label?: string; address?: string; device?: DeviceModel[]; running?: Running; storage?: Storage | null; npuUsed?: number; left?: Record<string, number> };
type Tab = 'installed' | 'store';
type Prefs = { tab: Tab; category: Category | 'all'; sort: Sort; hideInstalled: boolean };

const PREFS = 'cruz.models';
function loadPrefs(): Prefs {
  let p: any = {};
  try {
    p = JSON.parse(localStorage.getItem(PREFS) ?? '{}') ?? {};
  } catch {}
  return {
    tab: p.tab === 'store' ? 'store' : 'installed',
    category: CATEGORIES.some((c) => c.id === p.category) ? p.category : 'all',
    sort: SORTS.some((s) => s.id === p.sort) ? p.sort : 'recommended',
    hideInstalled: p.hideInstalled === true,
  };
}

const TITLES: Record<string, string> = { unreachable: 'Can’t reach the Tiiny', timeout: 'Can’t reach the Tiiny', key: 'API key rejected', locked: 'The Tiiny is locked', notTiiny: 'This address isn’t a Tiiny', proxy: 'This connection can’t manage models' };
const LABEL: Record<Action, string> = { load: 'Load', unload: 'Unload', download: 'Download', pause: 'Pause', resume: 'Resume', cancel: 'Cancel', update: 'Update', delete: 'Delete' };
const buttonLabel = (m: Row, a: Action) => (a === 'download' && m.state === 'failed' ? 'Try again' : LABEL[a]);

export function stateLabel(m: Row): string {
  const pct = m.progress === undefined ? '' : ` ${Math.floor(m.progress)}%`;
  switch (m.state) {
    case 'available': return 'Available';
    case 'queued': return 'Queued';
    case 'starting': return 'Starting…';
    case 'downloading': return `Downloading${pct}`;
    case 'paused': return `Paused${pct ? ` at${pct}` : ''}`;
    case 'failed': return 'Failed';
    case 'loading': return `Loading${pct}`;
    case 'loaded': return 'Loaded';
    case 'installed': return m.needUpdate ? 'Update available' : 'Installed';
  }
}

export function ModelsPage() {
  const remote = useStore((s) => s.remote);
  const tick = useTiiny((s) => s.tick);
  const problem = useTiiny((s) => s.problem);
  const show = useTiiny((s) => s.show);
  const [devices, setDevices] = useState<{ profile: string; label: string; address: string }[] | null>(null);
  const [profile, setProfile] = useState<string | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [store, setStore] = useState<StoreModel[] | null>(null);
  const [storeError, setStoreError] = useState('');
  const [prefs, setPrefsRaw] = useState(loadPrefs);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const current = useRef(profile);
  current.current = profile;
  const setPrefs = (p: Partial<Prefs>) => {
    const next = { ...prefs, ...p };
    setPrefsRaw(next);
    localStorage.setItem(PREFS, JSON.stringify(next));
  };

  const connections = useStore((s) => (s.server?.profiles ?? []).filter((p) => p.type === 'tiiny').map((p) => `${p.name}|${p.url}`).join('\n'));
  useEffect(() => {
    api('/api/tiiny/devices').then(
      (r) => {
        setDevices(r.devices ?? []);
        setProfile((p) => (p && r.devices?.some((d: any) => d.profile === p) ? p : (r.selected ?? null)));
      },
      () => setDevices([]),
    );
  }, [connections]);

  // the device as it is now
  const read = useCallback(async () => {
    const p = current.current;
    if (!p) return;
    const r = await api<State>(`/api/tiiny/state?profile=${encodeURIComponent(p)}`).catch((e) => ({ ok: false, kind: 'device', error: e.message }) as State);
    if (current.current !== p) return; // switched to another Tiiny meanwhile
    setState(r);
    if (r.ask && !useTiiny.getState().ask && !r.op) useTiiny.setState({ ask: { profile: p, ask: r.ask } });
    return r;
  }, []);
  useEffect(() => {
    if (!profile) return;
    let timer: ReturnType<typeof setTimeout>;
    let gone = false;
    const loop = async () => {
      const r = document.hidden ? null : await read();
      if (!gone) timer = setTimeout(loop, r && !r.ok ? 10_000 : 2500);
    };
    const back = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      void loop();
    };
    void loop();
    document.addEventListener('visibilitychange', back);
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [profile, tick, connections]);

  const readStore = useCallback(async (fresh = false) => {
    const p = current.current;
    if (!p) return;
    setStoreError('');
    if (fresh) setStore(null);
    const r = await api<any>(`/api/tiiny/store?profile=${encodeURIComponent(p)}${fresh ? '&fresh=1' : ''}`).catch((e) => ({ ok: false, error: e.message }));
    if (current.current !== p) return;
    if (r.ok) setStore(r.models);
    else (setStore([]), setStoreError(r.error ?? 'The store can’t be read.'));
  }, []);
  const up = state?.ok === true;
  useEffect(() => {
    if (profile && up) void readStore();
  }, [profile, up]);

  // a model asked for from the message box
  useEffect(() => {
    if (!show) return;
    setOpen(show);
    useTiiny.setState({ show: null });
  }, [show]);
  useEffect(() => () => useTiiny.setState({ problem: '' }), []);

  const waiting = state?.queue?.filter((x) => x.id !== state.stopped?.id).map((x) => x.id);
  // without the store's list nobody knows which models the user added, so none is called that
  const storeKnown = !!store && !storeError;
  const rows = useMemo(() => mergeModels(store ?? [], state?.device ?? [], state?.running ?? { running: [], pending: [] }, { waiting, starting: state?.current?.id }).map((m) => (storeKnown ? m : { ...m, imported: false })), [store, state, storeKnown]);
  const downloading = rows.find((m) => m.state === 'downloading' || m.state === 'starting');
  const ctxFor = (m: Row): Ctx => ({
    free: state?.storage?.free,
    busy: state?.op?.text,
    offline: !!state && !state.ok,
    phone: remote,
    otherDownload: rows.find((x) => x.id !== m.id && ['downloading', 'starting', 'paused'].includes(x.state) && (x.state !== 'paused' || m.state !== 'paused'))?.name,
    inUse: state?.inUse,
    storeDown: !!storeError,
  });
  const act = (m: Row, a: Action) => {
    if (!profile) return;
    if (a === 'delete' || a === 'update') useTiiny.setState({ confirm: { profile, kind: a, row: m } });
    else void tiinyDo(profile, a, { id: m.id });
  };
  const tools: Tools = { profile: profile ?? '', ctxFor, act, open: setOpen, free: state?.storage?.free, left: state?.left ?? {} };
  const choose = async (p: string) => {
    setState(null);
    setStore(null);
    setProfile(p);
    if (!remote) await tiinyDo(p, 'select');
  };

  if (devices && !devices.length)
    return (
      <Page>
        <Empty icon={<Cpu size={28} />} title="No Tiiny is connected">
          Connect your Tiiny Pocket with its IP address and API key, and its models show up here.
          <div className="mt-4">
            <Button variant="primary" onClick={openConnections}>Connect a Tiiny</Button>
          </div>
        </Empty>
      </Page>
    );

  const installed = rows.filter((m) => m.installed);
  const updates = installed.filter((m) => m.needUpdate).length;
  const opened = open ? rows.find((m) => m.id === open) : undefined;
  return (
    <Page>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="font-serif text-[30px] leading-tight">Tiiny Models</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12.5px] text-muted">
            {(devices?.length ?? 0) > 1 ? (
              <select aria-label="Tiiny" value={profile ?? ''} onChange={(e) => void choose(e.target.value)} className="rounded-md border border-line-2 bg-bg px-2 py-1 text-fg">
                {devices!.map((d) => (
                  <option key={d.profile} value={d.profile}>
                    {d.label}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-fg-2">{devices?.[0]?.label}</span>
            )}
            <span className="truncate">{devices?.find((d) => d.profile === profile)?.address}</span>
          </div>
        </div>
        {up && (
          <div className="flex gap-6">
            <Meter icon={<Cpu size={13} />} label="NPU in use" text={`${state!.npuUsed ?? 0}% of 100%`} value={state!.npuUsed ?? 0} />
            {state!.storage ? (
              <Meter icon={<HardDrive size={13} />} label="Free space" text={`${gb(state!.storage.free)}${state!.storage.total ? ` of ${gb(state!.storage.total)}` : ''}`} value={state!.storage.total ? 100 - (state!.storage.free / state!.storage.total) * 100 : undefined} />
            ) : (
              <Meter icon={<HardDrive size={13} />} label="Free space" text="Unknown" />
            )}
          </div>
        )}
      </div>

      {problem && (
        <Banner role="alert" onClose={() => useTiiny.setState({ problem: '' })}>
          {problem}
        </Banner>
      )}
      {up && profile && <TiinyVersion key={profile} profile={profile} />}
      {state?.op && (
        <div role="status" className="mt-4 flex items-center gap-2.5 rounded-xl border border-line bg-card px-4 py-2.5 text-[13px] text-fg-2">
          <Spinner size={13} /> {state.op.text}…
        </div>
      )}
      {state?.lost?.map((l) => (
        <Banner key={l.id} onClose={remote ? undefined : () => void tiinyDo(profile!, 'forget-lost', { id: l.id })}>
          <b className="font-medium text-fg">{l.name}</b> isn’t on the Tiiny: its old version was deleted for an update that didn’t finish. {l.error}
          {!remote && !['downloading', 'starting', 'paused', 'queued'].includes(rows.find((m) => m.id === l.id)?.state ?? '') && (
            <Button size="sm" className="mt-2 flex" onClick={() => void tiinyDo(profile!, 'download', { id: l.id })}>
              <Download size={13} /> Download again
            </Button>
          )}
        </Banner>
      ))}

      {state && !state.ok && (
        <div role="alert" className="mt-5 rounded-2xl border border-warn/50 bg-card p-5">
          <div className="flex items-center gap-2 text-[14.5px] font-semibold">
            <AlertTriangle size={16} className="text-warn" /> {TITLES[state.kind ?? ''] ?? 'The Tiiny reported a problem'}
          </div>
          <p className="mt-1.5 text-[13.5px] break-words text-fg-2">{state.error}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => void read()}>
              <RefreshCw size={13} /> Try again
            </Button>
            {!remote && ['key', 'notTiiny', 'proxy', 'unreachable', 'timeout'].includes(state.kind ?? '') && <Button onClick={openConnections}>Connection settings</Button>}
          </div>
        </div>
      )}

      {state && <Downloads rows={rows} state={state} tools={tools} remote={remote} profile={profile!} />}

      {!state && (
        <div role="status" className="mt-16 flex items-center justify-center gap-2 text-[13.5px] text-muted">
          <Spinner /> Asking the Tiiny…
        </div>
      )}

      {up && (
        <>
          <Tabs
            value={prefs.tab}
            onChange={(tab) => setPrefs({ tab })}
            tabs={[
              { id: 'installed', label: 'Installed', extra: updates ? `${updates} update${updates === 1 ? '' : 's'}` : String(installed.length) },
              { id: 'store', label: 'Store', extra: store?.length ? String(store.length) : '' },
            ]}
          />
          {prefs.tab === 'installed' ? (
            <div role="tabpanel" aria-label="Installed" className="mt-4">
              {storeError && <StoreDown error={storeError} retry={() => void readStore(true)} />}
              <Installed rows={installed} tools={tools} updates={updates} loaded={installed.some((m) => m.state === 'loaded')} onUnloadAll={() => void tiinyDo(profile!, 'unload-all')} whyNoUnload={unloadAllReason(installed, state!, remote)} goStore={() => setPrefs({ tab: 'store' })} />
            </div>
          ) : (
            <div role="tabpanel" aria-label="Store" className="mt-4">
              {store === null ? (
                <div role="status" className="mt-14 flex items-center justify-center gap-2 text-[13.5px] text-muted">
                  <Spinner /> Loading the store…
                </div>
              ) : storeError ? (
                <StoreDown error={storeError} retry={() => void readStore(true)} />
              ) : (
                <Store rows={rows.filter((m) => !m.imported)} q={q} setQ={setQ} prefs={prefs} setPrefs={setPrefs} tools={tools} />
              )}
            </div>
          )}
        </>
      )}
      {opened && <Details m={opened} tools={tools} onClose={() => setOpen(null)} />}
      <span className="sr-only" role="status">
        {downloading ? `${downloading.name}: downloading` : ''}
      </span>
    </Page>
  );
}

const openConnections = () => useStore.getState().setModal({ kind: 'settings', tab: 'connections' });
const unloadAllReason = (rows: Row[], s: State, phone: boolean) => {
  if (phone) return 'Do this in the CruzCode app on your computer.';
  if (s.op) return `Wait for the Tiiny to finish: ${s.op.text}`;
  const used = rows.find((m) => m.active > 0 || s.inUse?.includes(m.id));
  return used ? `${used.name} is being used now.` : '';
};

type Tools = { profile: string; ctxFor: (m: Row) => Ctx; act: (m: Row, a: Action) => void; open: (id: string) => void; free?: number; left: Record<string, number> };

const Page = ({ children }: { children: ReactNode }) => (
  <div className="h-full overflow-y-auto">
    <div className="mx-auto max-w-[980px] px-8 py-10 [html[data-device=phone]_&]:px-4 [html[data-device=phone]_&]:py-6">{children}</div>
  </div>
);

function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="mx-auto mt-14 max-w-md text-center text-[13.5px] text-muted">
      <div className="mb-3 flex justify-center opacity-60">{icon}</div>
      <div className="mb-1 text-[15px] font-medium text-fg">{title}</div>
      {children}
    </div>
  );
}

function Banner({ children, onClose, role }: { children: ReactNode; onClose?: () => void; role?: string }) {
  return (
    <div role={role} className="mt-4 flex items-start gap-2.5 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-[13px] text-fg-2">
      <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warn" />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {onClose && (
        <button onClick={onClose} aria-label="Dismiss" title="Dismiss" className="shrink-0 rounded p-0.5 text-muted hover:text-fg">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

function StoreDown({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-card px-4 py-3 text-[13px] text-fg-2">
      <div className="min-w-0 flex-1 basis-60">
        <b className="font-medium text-fg">The store is unavailable.</b> {error} You can still use the models on your Tiiny.
      </div>
      <Button size="sm" onClick={retry}>
        <RefreshCw size={13} /> Retry
      </Button>
    </div>
  );
}

function Meter({ icon, label, text, value }: { icon: ReactNode; label: string; text: string; value?: number }) {
  return (
    <div className="min-w-[120px]">
      <div className="flex items-center gap-1.5 text-[12px] text-muted">
        {icon} {label}
      </div>
      <div className="mt-0.5 text-[13.5px] tabular-nums">{text}</div>
      {value !== undefined && <Bar value={value} className="mt-1.5" />}
    </div>
  );
}
/** `label`: read out as a progress bar; without it the bar only decorates the number beside it. */
function Bar({ value, label, className }: { value: number; label?: string; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={clsx('h-1.5 overflow-hidden rounded-full bg-hover', className)} {...(label ? { role: 'progressbar', 'aria-label': label, 'aria-valuenow': Math.round(v), 'aria-valuemin': 0, 'aria-valuemax': 100 } : { 'aria-hidden': true })}>
      <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${v}%` }} />
    </div>
  );
}

function Tabs({ value, onChange, tabs }: { value: Tab; onChange: (t: Tab) => void; tabs: { id: Tab; label: string; extra: string }[] }) {
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = tabs[(tabs.findIndex((t) => t.id === value) + 1) % tabs.length].id; // two tabs: either arrow is the other one
    onChange(next);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <div role="tablist" aria-label="Models" onKeyDown={keys} className="mt-6 flex gap-5 border-b border-line">
      {tabs.map((t) => (
        <button key={t.id} data-tab={t.id} role="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} onClick={() => onChange(t.id)} className={clsx('-mb-px flex items-center gap-2 border-b-2 pb-2 text-[14px]', value === t.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg')}>
          {t.label}{' '}
          {t.extra && <span className="rounded-full bg-hover px-1.5 py-px text-[11.5px] text-fg-2">{t.extra}</span>}
        </button>
      ))}
    </div>
  );
}

/** A button that stays reachable when it can't be used, and says why (hover, screen reader, or a click). */
function ActButton({ m, a, tools, primary, icon }: { m: Row; a: Action; tools: Tools; primary?: boolean; icon?: boolean }) {
  const why = whyNot(m, a, tools.ctxFor(m));
  const label = buttonLabel(m, a);
  const Icon = { load: Play, unload: X, download: m.state === 'failed' ? RotateCcw : Download, pause: Pause, resume: Play, cancel: X, update: RefreshCw, delete: Trash2 }[a];
  return (
    <Button
      size={icon ? 'iconSm' : 'sm'}
      variant={icon ? 'ghost' : primary && !why ? 'primary' : 'outline'}
      aria-disabled={!!why}
      aria-label={`${label} ${m.name}${why ? `. Not now: ${why}` : ''}`}
      title={why || (icon ? label : undefined)}
      className={clsx(why && 'cursor-not-allowed opacity-50')}
      onClick={() => (why ? useStore.getState().toast(why, 'info') : tools.act(m, a))}
    >
      <Icon size={13} /> {!icon && label}
    </Button>
  );
}

const noIcon = new Set<string>();
const CAT_ICON: Record<Category, typeof Box> = { chat: MessageSquare, image: ImageIcon, audio: Volume2, '3d': Box, video: Video, other: Package };
function ModelIcon({ m, profile, size = 36 }: { m: Row; profile: string; size?: number }) {
  const k = `${profile}|${m.id}`;
  const [failed, setFailed] = useState(false);
  const bad = failed || noIcon.has(k) || m.imported || !m.manageable;
  const Icon = CAT_ICON[m.category];
  const box = { width: size, height: size };
  if (bad)
    return (
      <span className="flex shrink-0 items-center justify-center rounded-lg bg-hover text-fg-2" style={box}>
        <Icon size={size * 0.45} aria-hidden />
      </span>
    );
  return <img src={`/api/tiiny/icon?profile=${encodeURIComponent(profile)}&id=${encodeURIComponent(m.id)}&token=${encodeURIComponent(token)}`} alt="" loading="lazy" style={box} className="shrink-0 rounded-lg bg-hover object-cover" onError={() => (noIcon.add(k), setFailed(true))} />;
}

const StateTag = ({ m }: { m: Row }) => (
  <span className={clsx('text-[12px] whitespace-nowrap', m.state === 'loaded' ? 'text-ok' : m.state === 'failed' ? 'text-err' : m.needUpdate || m.state === 'paused' ? 'text-warn' : ['downloading', 'starting', 'loading'].includes(m.state) ? 'text-accent' : 'text-muted')}>
    {stateLabel(m)}
    {m.state === 'loaded' && m.needUpdate && <span className="text-warn"> · Update available</span>}
  </span>
);
const facts = (m: Row) => [m.type, m.params, m.size ? gb(m.size) : 'size unknown', m.npu !== undefined ? `${Math.round(m.npu)}% NPU` : ''].filter(Boolean).join(' · ');

function Downloads({ rows, state, tools, remote, profile }: { rows: Row[]; state: State; tools: Tools; remote: boolean; profile: string }) {
  const going = rows.filter((m) => ['starting', 'downloading', 'paused', 'failed'].includes(m.state));
  const queue = (state.queue ?? []).filter((x) => x.id !== state.stopped?.id);
  const stopped = state.stopped;
  if (!going.length && !queue.length && !stopped) return null;
  const paused = going.find((m) => m.state === 'paused');
  return (
    <section aria-label="Downloads" className="mt-5 rounded-2xl border border-line bg-card p-4">
      <h2 className="text-[13.5px] font-semibold">Downloads</h2>
      {going.map((m) => (
        <div key={m.id} className="mt-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <button onClick={() => tools.open(m.id)} className="min-w-0 flex-1 basis-40 truncate text-left text-[13.5px] hover:underline">
              {m.name}
            </button>
            <span className="text-[12px] text-muted tabular-nums">
              {stateLabel(m)}
              {m.state === 'downloading' && tools.left[m.id] !== undefined ? ` · ${sayTime(tools.left[m.id])}` : ''}
            </span>
            <span className="flex gap-1.5">
              {mainAction(m) && <ActButton m={m} a={mainAction(m)!} tools={tools} />}
              {m.state !== 'starting' && <ActButton m={m} a="cancel" tools={tools} />}
            </span>
          </div>
          {m.state !== 'failed' && <Bar value={m.progress ?? 0} label={`Download of ${m.name}`} className="mt-2" />}
        </div>
      ))}
      {stopped && (
        <div role="alert" className="mt-3 rounded-lg bg-warn/10 px-3 py-2.5 text-[13px] text-fg-2">
          <b className="font-medium text-fg">{queue.length ? 'The queue stopped' : 'The download stopped'}: {stopped.name} failed.</b> {stopped.error}
          {!remote && (
            <div className="mt-2 flex gap-2">
              <Button size="sm" onClick={() => void tiinyDo(profile, 'queue-resume')} title="Try it again, then go on with the rest">
                <Play size={13} /> Resume
              </Button>
              {queue.length > 0 && (
                <Button size="sm" onClick={() => void tiinyDo(profile, 'queue-remove', { id: stopped.id })} title="Leave this one out and go on">
                  Skip it
                </Button>
              )}
              <Button size="sm" onClick={() => void tiinyDo(profile, 'queue-clear')}>
                Clear
              </Button>
            </div>
          )}
        </div>
      )}
      {queue.length > 0 && (
        <div className="mt-3 border-t border-line pt-2.5">
          <div className="text-[12px] text-muted">
            Next in line{state.held ? '. On hold while you use another Tiiny.' : stopped ? '' : paused ? `. Waiting for ${paused.name}: resume or cancel it.` : '. One at a time.'}
          </div>
          <ol className="mt-1">
            {queue.map((x) => (
              <li key={x.id} className="flex items-center gap-2 py-1 text-[13px]">
                <span className="min-w-0 flex-1 truncate">{x.name}</span>
                <span className="text-[12px] text-muted">{x.size ? gb(x.size) : 'size unknown'}</span>
                {!remote && (
                  <button aria-label={`Remove ${x.name} from the queue`} title="Remove from the queue" onClick={() => void tiinyDo(profile, 'queue-remove', { id: x.id })} className="rounded p-1 text-muted hover:bg-hover hover:text-fg">
                    <X size={13} />
                  </button>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function Installed({ rows, tools, updates, loaded, onUnloadAll, whyNoUnload, goStore }: { rows: Row[]; tools: Tools; updates: number; loaded: boolean; onUnloadAll: () => void; whyNoUnload: string; goStore: () => void }) {
  const order = { loaded: 0, loading: 1 } as Record<string, number>;
  const list = [...rows].sort((a, b) => (order[a.state] ?? 2) - (order[b.state] ?? 2) || a.name.localeCompare(b.name));
  if (!rows.length)
    return (
      <Empty icon={<Package size={28} />} title="No models on this Tiiny yet">
        <div className="mt-3">
          <Button variant="primary" onClick={goStore}>Browse the store</Button>
        </div>
      </Empty>
    );
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted">
        <span>{updates ? `${updates} update${updates === 1 ? '' : 's'} waiting.` : 'No updates listed. The Tiiny only knows about updates while it is online.'}</span>
        {loaded && (
          <Button size="sm" aria-disabled={!!whyNoUnload} title={whyNoUnload || undefined} className={clsx(whyNoUnload && 'cursor-not-allowed opacity-50')} onClick={() => (whyNoUnload ? useStore.getState().toast(whyNoUnload, 'info') : onUnloadAll())}>
            Unload everything
          </Button>
        )}
      </div>
      <ul className="divide-y divide-line rounded-xl border border-line bg-card">
        {list.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3">
            <ModelIcon m={m} profile={tools.profile} />
            <div className="min-w-0 flex-1 basis-48">
              <button onClick={() => tools.open(m.id)} className="block max-w-full truncate text-left text-[14px] font-medium hover:underline">
                {m.name}
              </button>
              <div className="text-[12px] text-muted">{facts(m)}{m.imported ? ' · added by you' : ''}</div>
              <StateTag m={m} />
              {m.state === 'loading' && m.progress !== undefined && <Bar value={m.progress} label={`Loading ${m.name}`} className="mt-1.5 max-w-60" />}
            </div>
            <div className="flex items-center gap-1.5">
              {m.needUpdate && <ActButton m={m} a="update" tools={tools} />}
              {mainAction(m) && <ActButton m={m} a={mainAction(m)!} tools={tools} primary={m.state === 'installed'} />}
              <ActButton m={m} a="delete" tools={tools} icon />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

const PAGE = 60;
function Store({ rows, q, setQ, prefs, setPrefs, tools }: { rows: Row[]; q: string; setQ: (q: string) => void; prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void; tools: Tools }) {
  const o: Browse = { q, category: prefs.category, sort: prefs.sort, hideInstalled: prefs.hideInstalled };
  const { rows: list, counts } = useMemo(() => browse(rows, o), [rows, q, prefs]);
  const [max, setMax] = useState(PAGE);
  useEffect(() => setMax(PAGE), [q, prefs]);
  const clear = () => (setQ(''), setPrefs({ category: 'all', hideInstalled: false }));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the store…" aria-label="Search the store" className={inputCls + ' py-2 pl-8.5'} />
        </div>
        <select aria-label="Sort by" value={prefs.sort} onChange={(e) => setPrefs({ sort: e.target.value as Sort })} className="h-9 rounded-lg border border-line-2 bg-bg px-2.5 text-[13px]">
          {SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <Toggle on={prefs.hideInstalled} onChange={(v) => setPrefs({ hideInstalled: v })} label="Hide installed" />
      </div>
      <div role="group" aria-label="Category" className="mt-3 flex flex-wrap gap-1.5">
        {[{ id: 'all' as const, label: 'All' }, ...CATEGORIES].map((c) => (
          <button key={c.id} aria-pressed={prefs.category === c.id} onClick={() => setPrefs({ category: c.id })} className={clsx('rounded-lg border px-2.5 py-1 text-[12.5px]', prefs.category === c.id ? 'border-accent/60 bg-accent-soft text-fg' : 'border-line text-fg-2 hover:bg-hover')}>
            {c.label} <span className="text-muted tabular-nums">{counts[c.id]}</span>
          </button>
        ))}
      </div>
      {!list.length ? (
        <Empty icon={<Search size={26} />} title={rows.length ? 'No models match' : 'The store is empty'}>
          {rows.length > 0 && (
            <div className="mt-3">
              <Button onClick={clear}>Clear filters</Button>
            </div>
          )}
        </Empty>
      ) : (
        <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          {list.slice(0, max).map((m) => (
            <Card key={m.id} m={m} tools={tools} />
          ))}
        </ul>
      )}
      {list.length > max && (
        <div className="mt-4 text-center">
          <Button onClick={() => setMax(max + PAGE)}>Show {Math.min(PAGE, list.length - max)} more</Button>
        </div>
      )}
    </>
  );
}

const wants = (m: Row) => m.state === 'available' || m.state === 'failed' || m.state === 'paused' || m.state === 'queued';
const missing = (m: Row, free?: number) => (free === undefined || !wants(m) ? 0 : shortBy(bytesLeft(m), free));

function Card({ m, tools }: { m: Row; tools: Tools }) {
  const short = missing(m, tools.free);
  const a = mainAction(m);
  return (
    <li className="flex flex-col rounded-2xl border border-line bg-card p-4">
      <div className="flex items-start gap-3">
        <ModelIcon m={m} profile={tools.profile} />
        <div className="min-w-0 flex-1">
          <button onClick={() => tools.open(m.id)} className="block max-w-full truncate text-left text-[14.5px] font-semibold hover:underline">
            {m.name}
          </button>
          <div className="text-[12px] text-muted">{facts(m)}</div>
        </div>
      </div>
      <p className="mt-2.5 line-clamp-2 flex-1 text-[13px] break-words text-fg-2">{m.desc}</p>
      {short > 0 && <p className="mt-2 text-[12px] text-warn">Doesn’t fit: free {gb(short)} more (2 GB is kept spare).</p>}
      {['downloading', 'paused'].includes(m.state) && <Bar value={m.progress ?? 0} label={`Download of ${m.name}`} className="mt-2.5" />}
      <div className="mt-3 flex items-center justify-between gap-2">
        <StateTag m={m} />
        <div className="flex gap-1.5">
          {m.needUpdate && <ActButton m={m} a="update" tools={tools} />}
          {a && <ActButton m={m} a={a} tools={tools} primary={a === 'download' || a === 'load'} />}
        </div>
      </div>
    </li>
  );
}

function Details({ m, tools, onClose }: { m: Row; tools: Tools; onClose: () => void }) {
  const a = mainAction(m);
  const reason = a ? whyNot(m, a, tools.ctxFor(m)) : '';
  const date = (t?: number) => (t ? new Date(t).toLocaleDateString() : undefined);
  const list: [string, ReactNode][] = [
    ['Type', m.type],
    ['Model size', m.params],
    ['Takes', m.input.join(', ')],
    ['Produces', m.output.join(', ')],
    ['Features', m.features.join(', ')],
    ['Context window', m.contextWindow ? `${fmtCtx(m.contextWindow)} tokens` : ''],
    [m.installed && m.imported ? 'Space on the Tiiny' : 'Download size', m.size ? gb(m.size) : 'Size unknown'],
    ['NPU', m.npu !== undefined ? `${Math.round(m.npu)}%` : ''],
    ['Load time', m.loadTime],
    ['Downloads', m.downloads?.toLocaleString()],
    ['Likes', m.likes?.toLocaleString()],
    ['Added', date(m.created)],
    ['Updated', date(m.updated)],
    ['Version on the Tiiny', m.version],
    ['Model id', <code className="text-[12.5px] break-all">{m.id}</code>],
  ];
  return (
    <Modal
      title={m.name}
      onClose={onClose}
      width={620}
      footer={
        <>
          {m.installed && <ActButton m={m} a="delete" tools={tools} />}
          {['downloading', 'paused', 'failed'].includes(m.state) && <ActButton m={m} a="cancel" tools={tools} />}
          {m.needUpdate && <ActButton m={m} a="update" tools={tools} />}
          {a && <ActButton m={m} a={a} tools={tools} primary={a !== 'unload' && a !== 'pause'} />}
        </>
      }
    >
      <div className="p-5">
        <div className="flex items-center gap-3">
          <ModelIcon m={m} profile={tools.profile} size={44} />
          <div className="min-w-0">
            <StateTag m={m} />
            {reason && <p className="text-[12.5px] text-fg-2">{reason}</p>}
          </div>
        </div>
        {m.needUpdate && (m.updateTitle || m.updateDesc) && (
          <div className="mt-4 rounded-xl bg-bg-2 px-4 py-3 text-[13px] whitespace-pre-wrap text-fg-2">
            <div className="font-medium text-fg">{m.updateTitle ?? 'Update available'}</div>
            {m.updateDesc}
          </div>
        )}
        {m.desc && <p className="mt-4 text-[13.5px] leading-relaxed break-words whitespace-pre-wrap text-fg-2">{m.desc}</p>}
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-[13px]">
          {list
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="min-w-0 break-words">{v}</dd>
              </div>
            ))}
        </dl>
      </div>
    </Modal>
  );
}
