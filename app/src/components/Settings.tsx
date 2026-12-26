// Settings: Connections (Ollama, Tiiny, any OpenAI-compatible server: connect, see every model, pick one),
// Instructions, Appearance, Coding, Data, Shortcuts, About.
import { sure } from './Ask';
import { exportDiagnostics } from '../lib/diagnostics';
import { CheckLine } from './ModelCheck';
import { SafetyCopies } from './Backups';
import { checkForUpdates } from '../lib/updates';
import { TiinyUpdateCheck } from './TiinyUpdates';
import { FEEDBACK_ON } from './ReportProblem';
import { AdminSettings } from './Admin';
import { useAdmin } from '../lib/admin';
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Plug, ScrollText, Palette, Code2, Database, Keyboard, Info, Plus, Trash2, RefreshCw, Check, Server, Cpu, Laptop, Globe2, ChevronLeft, Search, Loader2, Github, GitBranch, Lock, Gauge, Sparkles, LifeBuoy, Smartphone, Cloud, Package } from 'lucide-react';
import { Devices } from './Devices';
import { SyncSettings } from './Sync';
import { SoftwareSettings } from './Software';
import { TiinyConnect } from './TiinyHint';
import { Help } from './Help';
import { Skills } from './Skills';
import { GitHubRepos } from './GitHubRepos';
import { GitTools, type ToolsInfo } from './GitTools';
import { Benchmark } from './Benchmark';
import { useStore } from '../store';
import { api, reveal, openUrl, token } from '../api';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { Modal, Button, Field, inputCls, Toggle, Dot, Kbd, fmtBytes, fmtCtx, Spinner } from './ui';
import { ModelBadges } from './Composer';
import type { ModelInfo, Profile, ProfileType } from '../types';
import { confirmAutoApprove } from '../lib/autoapprove';
import { AboutPage } from './About';
import { CloudEditor } from './CloudConnect';
import { kbd, THIS_COMPUTER, IS_MAC, FILE_MANAGER, baseName } from '../lib/platform';

const TABS = [
  { id: 'connections', label: 'Connections', icon: Plug },
  { id: 'instructions', label: 'Instructions', icon: ScrollText },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'coding', label: 'Coding', icon: Code2 },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'benchmark', label: 'Benchmark', icon: Gauge },
  { id: 'software', label: 'Software', icon: Package },
  { id: 'github', label: 'GitHub', icon: Github },
  { id: 'data', label: 'Data', icon: Database },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
  { id: 'devices', label: 'Phone & tablet', icon: Smartphone },
  { id: 'sync', label: 'Sync', icon: RefreshCw },
  { id: 'admin', label: 'Admin', icon: Lock },
  { id: 'help', label: 'Help', icon: LifeBuoy },
  { id: 'about', label: 'About', icon: Info },
];

/** The pages an admin's locks cover (the engine refuses the changes too: engine/admin.ts). */
const LOCKED_SETTINGS = new Set(['connections', 'instructions', 'coding', 'github', 'devices', 'sync']);
const LOCKED_INSTALLS = new Set(['skills', 'software']);

export function SettingsModal({ tab: initial }: { tab?: string }) {
  const [tab, setTab] = useState(initial === 'tiiny' ? 'connections' : (initial ?? 'connections'));
  const remote = useStore((s) => s.remote);
  const rules = useStore((s) => s.server?.rules);
  const isAdmin = useAdmin((s) => !!s.key);
  const locked = !isAdmin && ((rules?.settings && LOCKED_SETTINGS.has(tab)) || (rules?.installs && LOCKED_INSTALLS.has(tab)));
  const close = () => useStore.getState().setModal(null);
  return (
    <Modal title="Settings" onClose={close} width={920}>
      <div className="flex h-[min(640px,72vh)] [html[data-device=phone]_&]:h-full [html[data-device=phone]_&]:flex-col">
        <div className="w-48 shrink-0 space-y-0.5 border-r border-line p-2 [html[data-device=phone]_&]:flex [html[data-device=phone]_&]:w-full [html[data-device=phone]_&]:gap-1 [html[data-device=phone]_&]:space-y-0 [html[data-device=phone]_&]:overflow-x-auto [html[data-device=phone]_&]:border-r-0 [html[data-device=phone]_&]:border-b">
          {TABS.filter((t) => !(remote && (t.id === 'devices' || t.id === 'sync' || t.id === 'software' || t.id === 'admin'))).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={clsx('flex w-full shrink-0 items-center gap-2.5 rounded-lg px-3 py-1.5 text-[13.5px] [html[data-device=phone]_&]:w-auto [html[data-device=phone]_&]:py-2', tab === t.id ? 'bg-hover text-fg' : 'text-fg-2 hover:bg-hover/60')}
            >
              <t.icon size={15} /> {t.label}
            </button>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto p-6 [html[data-device=phone]_&]:p-4">
          {locked && (
            <div className="mb-4 flex items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2 text-[12.5px] text-fg-2">
              <Lock size={14} className="shrink-0" />
              <span className="flex-1">An admin locked this page.{remote ? '' : ' Turn on admin mode to change it.'}</span>
              {!remote && <Button size="sm" onClick={() => setTab('admin')}>Admin</Button>}
            </div>
          )}
          <fieldset disabled={!!locked} className={clsx('min-w-0', locked && 'opacity-60')}>
          {tab === 'connections' && <Connections tiiny={initial === 'tiiny'} />}
          {tab === 'instructions' && <Instructions />}
          {tab === 'appearance' && <Appearance />}
          {tab === 'coding' && <Coding />}
          {tab === 'skills' && <Skills />}
          {tab === 'benchmark' && <Benchmark />}
          {tab === 'software' && <SoftwareSettings />}
          {tab === 'github' && <GitHubTab />}
          {tab === 'data' && <DataTab />}
          {tab === 'shortcuts' && <Shortcuts />}
          {tab === 'devices' && <Devices />}
          {tab === 'sync' && !remote && <SyncSettings />}
          {tab === 'admin' && !remote && <AdminSettings />}
          {tab === 'help' && <Help />}
          {tab === 'about' && <About />}
          </fieldset>
        </div>
      </div>
    </Modal>
  );
}

function useConfig() {
  const [cfg, setCfg] = useState<any>(null);
  const load = () => api('/api/config').then(setCfg);
  useEffect(() => {
    void load();
  }, []);
  return { cfg, setCfg, reload: load };
}

// ---------- connections ----------

const KINDS: { type: ProfileType; title: string; desc: string; icon: any; url: string; name: string; local?: boolean }[] = [
  { type: 'tiiny', title: 'Tiiny Pocket', desc: 'Your Tiiny AI Pocket Lab, on the network or through TiinyOS.', icon: Cpu, url: 'http://openai.api.tiiny', name: 'Tiiny Pocket' },
  { type: 'ollama', title: `Ollama on ${THIS_COMPUTER}`, desc: 'Models you pulled with Ollama, running here.', icon: Laptop, url: 'http://127.0.0.1:11434', name: 'Ollama', local: true },
  { type: 'ollama', title: 'Ollama on another computer', desc: 'A Windows, Linux or Mac machine on your network.', icon: Server, url: 'http://192.168.1.', name: 'Ollama (remote)' },
  { type: 'openai', title: 'OpenAI-compatible server', desc: 'LM Studio, vLLM, llama.cpp, LocalAI, Jan… any /v1 endpoint.', icon: Globe2, url: 'http://127.0.0.1:1234/v1', name: 'Custom' },
];
const TIINY = 0;
/** In Docker, "this computer" is the one running Docker, reached as host.docker.internal. */
const inDocker = <T extends { url: string; title: string }>(k: T, docker: boolean): T =>
  docker && k.url.includes('127.0.0.1') ? { ...k, url: k.url.replace('127.0.0.1', 'host.docker.internal'), title: k.title.replace(THIS_COMPUTER, 'the computer running Docker') } : k;

type Found = { type: string; url: string; models: number; needsKey?: boolean };

/** New installs: look for the Tiiny Pocket first; if it isn't there, say so and offer the other sources. */
function FindTiiny({ onTiiny, onOther, found, setFound, autoOpen }: { onTiiny: (auto: boolean) => void; onOther: () => void; found: Found[] | null; setFound: (f: Found[] | null) => void; autoOpen: boolean }) {
  const [tiiny, setTiiny] = useState<boolean | null>(null);
  const look = () => {
    setTiiny(null);
    setFound(null);
    api('/api/discover')
      .then((r) => {
        setFound(r.found);
        setTiiny(!!r.tiiny);
        if (r.tiiny && autoOpen) onTiiny(true);
      })
      .catch(() => (setFound([]), setTiiny(false)));
  };
  useEffect(look, []);
  const ollama = found?.find((f) => f.type === 'ollama');
  if (tiiny === null)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line p-5 text-[13.5px]" role="status">
        <Loader2 size={18} className="spin text-accent" />
        <div className="flex-1">
          <div className="font-medium">Looking for your Tiiny Pocket…</div>
          <div className="text-[12.5px] text-muted">Checking TiinyOS on {THIS_COMPUTER}.</div>
        </div>
        <button onClick={onOther} className="text-[12.5px] text-muted hover:text-fg">
          Use a different source
        </button>
      </div>
    );
  if (tiiny) {
    const t = found?.find((f) => f.type === 'tiiny');
    return (
      <div className="flex items-center gap-3 rounded-xl border border-ok/50 bg-ok/10 p-5 text-[13.5px]">
        <Cpu size={18} className="text-ok" />
        <div className="flex-1">
          <div className="font-medium">Tiiny Pocket found</div>
          <div className="text-[12.5px] text-fg-2">Through TiinyOS on {THIS_COMPUTER}{t?.needsKey ? '. It needs its API key' : t?.models ? `, with ${t.models} models` : ''}.</div>
        </div>
        <Button variant="primary" onClick={() => onTiiny(false)}>
          Connect to it
        </Button>
        <Button variant="ghost" onClick={onOther}>
          Use a different source
        </Button>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-warn/50 bg-warn/10 p-5 text-[13.5px]" role="alert">
      <div className="flex items-center gap-2 text-[14.5px] font-semibold">
        <Cpu size={17} className="text-warn" /> Tiiny Pocket not detected
      </div>
      <p className="mt-2 text-fg-2">CruzCode looked for a Tiiny Pocket through TiinyOS on {THIS_COMPUTER} and didn't find one. If you have one:</p>
      <ul className="mt-1.5 ml-4 list-disc space-y-0.5 text-fg-2">
        <li>Make sure it's turned on and connected to {THIS_COMPUTER}.</li>
        <li>Open the TiinyOS app and wait for it to say it's ready, then look again.</li>
        <li>If it's on your network instead, enter its address (for example http://192.168.1.50).</li>
      </ul>
      <p className="mt-2 text-fg-2">
        Or use a different source: Ollama, another server, or a cloud service like Claude or ChatGPT.
        {ollama && <span className="text-ok"> Ollama is running on {THIS_COMPUTER} with {ollama.models} models.</span>}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={onOther}>
          Use a different source
        </Button>
        <Button variant="outline" onClick={look}>
          <RefreshCw size={13} /> Look again
        </Button>
        <Button variant="ghost" onClick={() => onTiiny(false)}>
          Enter its address
        </Button>
      </div>
    </div>
  );
}

function Connections({ tiiny }: { tiiny?: boolean }) {
  const server = useStore((s) => s.server);
  const { cfg, reload } = useConfig();
  const [editing, setEditing] = useState<string | null>(tiiny ? (server?.profiles.find((p) => p.type === 'tiiny')?.name ?? `new:${TIINY}`) : null); // profile name, "new:<index>", or "cloud"
  const [found, setFound] = useState<Found[] | null>(null);
  const [others, setOthers] = useState(false);
  const [opened, setOpened] = useState(false); // the Tiiny opens by itself once; after Back you choose
  if (!cfg || !server) return <Spinner />;
  const done = () => (setEditing(null), reload());
  if (editing === 'cloud') return <CloudEditor name={null} onDone={done} />;
  if (editing && !editing.startsWith('new:') && cfg.profiles[editing]?.cloud) return <CloudEditor key={editing} name={editing} existing={cfg.profiles[editing]} onDone={done} />;
  if (editing && (editing.startsWith('new:') || cfg.profiles[editing])) return <ProfileEditor key={editing} name={editing.startsWith('new:') ? null : editing} preset={editing.startsWith('new:') ? inDocker(KINDS[Number(editing.slice(4))], !!server.docker) : undefined} existing={editing.startsWith('new:') ? undefined : cfg.profiles[editing]} onDone={done} onAnother={() => setEditing(`new:${TIINY}`)} />;
  const fresh = !server.profiles.length;
  return (
    <div>
      <h2 className="text-[17px] font-semibold">Connections</h2>
      <p className="mt-1 mb-5 text-[13px] text-fg-2">CruzCode talks only to the model servers you add here. Cloud services are used only when you pick them; Auto never chooses them. Each time it opens, it tries your Tiiny Pocket first, then your default connection, then the others.</p>
      {server.profiles.length > 0 && (
        <div className="mb-6 space-y-2">
          {server.profiles.map((p) => {
            const c = server.conn[p.name];
            const active = p.name === server.activeProfile;
            return (
              <div key={p.name} className={clsx('flex items-center gap-3 rounded-xl border p-3.5', active ? 'border-accent/60' : 'border-line')}>
                <Dot state={c?.checking ? 'wait' : c?.ok ? 'ok' : 'err'} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[14px] font-medium">
                    {p.label}
                    {active && <span className="rounded-full bg-accent-soft px-2 py-px text-[10.5px] font-semibold text-accent">DEFAULT</span>}
                    {p.cloud && <span className="rounded-full bg-warn/20 px-2 py-px text-[10.5px] font-semibold text-warn">CLOUD</span>}
                  </div>
                  <div className="truncate text-[12px] text-muted">
                    {p.cloud ? "Cloud service · its provider's rules apply" : `${p.type === 'ollama' ? 'Ollama' : p.type === 'tiiny' ? 'Tiiny Pocket' : 'OpenAI-compatible'} · ${p.url}`} · {c?.ok ? `${c.models.length} models` : c?.checking ? 'connecting…' : c?.error || 'not connected'}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] text-fg-2">
                    <span className="truncate">Model: {p.model || 'auto'}</span>
                    {!p.cloud && c?.ok && p.model && p.model !== 'auto' && <CheckLine profile={p.name} model={p.model} />}
                  </div>
                </div>
                <Button size="sm" variant="ghost" title="Reconnect" onClick={() => api('/api/refresh', { profile: p.name })}>
                  <RefreshCw size={13} />
                </Button>
                {!active && (
                  <Button size="sm" variant="outline" onClick={() => api('/api/config', { activeProfile: p.name }).then(reload)}>
                    Make default
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setEditing(p.name)}>
                  Edit
                </Button>
              </div>
            );
          })}
        </div>
      )}
      {fresh && !others && <FindTiiny found={found} setFound={setFound} autoOpen={!opened} onTiiny={() => (setOpened(true), setEditing(`new:${TIINY}`))} onOther={() => setOthers(true)} />}
      {(!fresh || others) && (
        <>
          <div className="mb-2 text-[12.5px] font-medium text-fg-2">{server.profiles.length ? 'Add another' : 'Choose what to connect'}</div>
          {found && found.length > 0 && fresh && (
            <div className="mb-3 rounded-xl border border-ok/40 bg-ok/10 px-4 py-2.5 text-[13px]">
              Found on {THIS_COMPUTER}: {found.map((f) => `${f.type === 'ollama' ? 'Ollama' : 'TiinyOS'} (${f.models} models)`).join(', ')}. Pick it below.
            </div>
          )}
          <div className="grid grid-cols-2 gap-2.5">
            {KINDS.map((k, i) => {
              const detected = found?.some((f) => f.type === k.type && (k.local ? f.url.includes('127.0.0.1') : k.type === 'tiiny'));
              // a Tiiny you added keeps its address and key: open it, not an empty form
              const have = k.type === 'tiiny' ? server.profiles.find((p) => p.type === 'tiiny') : undefined;
              return (
                <button key={i} onClick={() => setEditing(have ? have.name : `new:${i}`)} className={clsx('flex items-start gap-3 rounded-xl border p-3.5 text-left hover:bg-hover', detected ? 'border-ok/60' : 'border-line')}>
                  <k.icon size={18} className="mt-0.5 shrink-0 text-accent" />
                  <span>
                    <span className="flex items-center gap-2 text-[13.5px] font-medium">
                      {k.title} {have ? <span className="rounded-full bg-ok/20 px-1.5 text-[10.5px] text-ok">saved</span> : detected && <span className="rounded-full bg-ok/20 px-1.5 text-[10.5px] text-ok">found</span>}
                    </span>
                    <span className="block text-[12px] text-muted">{k.desc}</span>
                  </span>
                </button>
              );
            })}
            <button onClick={() => setEditing('cloud')} className="col-span-2 flex items-start gap-3 rounded-xl border border-line p-3.5 text-left hover:bg-hover">
              <Cloud size={18} className="mt-0.5 shrink-0 text-accent" />
              <span>
                <span className="flex items-center gap-2 text-[13.5px] font-medium">
                  Cloud AI service <span className="rounded-full bg-warn/20 px-1.5 text-[10.5px] text-warn">your API key</span>
                </span>
                <span className="block text-[12px] text-muted">Claude, ChatGPT, Grok, Gemini, Mistral, DeepSeek, Groq or OpenRouter. Their own rules apply.</span>
              </span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ProfileEditor({ name: opened, existing, preset, onDone, onAnother }: { name: string | null; existing?: Profile; preset?: (typeof KINDS)[number]; onDone: () => void; onAnother?: () => void }) {
  const server = useStore((s) => s.server)!;
  const [name, setName] = useState(opened); // set once Connect has saved a new one
  const [p, setP] = useState<Profile>(existing ?? { type: preset!.type, url: preset!.url, thinking: 'default', toolCallMode: 'auto' });
  const [label, setLabel] = useState(existing?.label ?? name ?? preset?.name ?? '');
  const [models, setModels] = useState<ModelInfo[] | null>(name ? (server.conn[name]?.models ?? null) : null);
  const [kept, setKept] = useState(false);
  const [status, setStatus] = useState<{ busy: boolean; error: string; baseUrl?: string }>({ busy: false, error: '' });
  const [q, setQ] = useState('');
  const [adv, setAdv] = useState(false);
  const set = (k: keyof Profile, v: any) => setP((x) => ({ ...x, [k]: v }));

  /** The name a new connection is saved under. */
  const newName = () => {
    const key = (label.trim() || p.type).replace(/[^\w .-]/g, '').trim() || p.type;
    let k = key;
    for (let i = 2; server.profiles.some((x) => x.name === k); i++) k = `${key} ${i}`;
    return k;
  };
  /** The address and key are kept as soon as they work, so nobody types them twice. A Tiiny's are kept even when it
      doesn't answer yet; details that already work are never replaced by ones that don't. */
  const keep = async (ok: boolean) => {
    if (!ok && (name || p.type !== 'tiiny' || !p.apiKey)) return false;
    const key = name ?? newName();
    const details = { type: p.type, url: p.url, ...(p.apiKey !== undefined ? { apiKey: p.apiKey } : {}) };
    const body: any = { profiles: { [key]: name ? details : { ...p, model: p.model ?? (p.type === 'tiiny' ? 'auto' : undefined), label: label.trim() || key } } };
    if (!name && ok && p.type === 'tiiny') body.activeProfile = key;
    await api('/api/config', body);
    setName(key);
    return true;
  };

  const connect = async (byHand = true) => {
    setStatus({ busy: true, error: '' });
    setKept(false);
    const r = await api('/api/connect', { type: p.type, url: p.url, apiKey: p.apiKey, name }).catch((e) => ({ ok: false, error: e.message }) as any);
    if (r.ok) {
      setModels(r.models);
      setStatus({ busy: false, error: '', baseUrl: r.baseUrl });
      if (!p.model && r.models.length) {
        const chat = r.models.filter((m: ModelInfo) => m.type !== 'embedding' && m.chat !== false);
        set('model', p.type === 'tiiny' ? 'auto' : (chat.find((m: ModelInfo) => m.loaded) ?? chat[0])?.id);
      }
    } else {
      setModels(null);
      setStatus({ busy: false, error: r.error, baseUrl: r.baseUrl });
    }
    if (byHand) setKept(await keep(!!r.ok).catch(() => false));
  };
  useEffect(() => {
    if (!name || preset?.local || preset?.type === 'tiiny') void connect(false);
  }, []);

  const save = async () => {
    const finalKey = name ?? newName();
    const sel = models?.find((m) => m.id === p.model);
    const body: any = { profiles: { [finalKey]: { ...p, label: label.trim() || finalKey, vision: p.vision ?? sel?.vision } } };
    if (!opened) body.activeProfile = finalKey;
    try {
      await api('/api/config', body);
    } catch (e: any) {
      return setStatus({ busy: false, error: e.message });
    }
    useStore.getState().toast(`Connected to ${label || finalKey}${p.model ? ` · ${p.model}` : ''}`, 'ok');
    onDone();
  };
  const remove = async () => {
    if (!name || !(await sure(`Remove the connection “${label}”? ${HOLD_NOTE}`, 'Remove'))) return;
    const r = await api('/api/config', { profiles: { [name]: null } });
    onDone();
    deletedToast(`The connection “${label}”`, r.trashed?.[0]);
  };

  const chat = (models ?? []).filter((m) => m.type !== 'embedding' && m.chat !== false && m.id.toLowerCase().includes(q.toLowerCase()));
  const needsKey = p.type !== 'ollama';
  return (
    <div>
      <button onClick={onDone} className="mb-3 flex items-center gap-1 text-[12.5px] text-muted hover:text-fg">
        <ChevronLeft size={14} /> Connections
      </button>
      <h2 className="text-[17px] font-semibold">{opened ? `Edit ${label}` : preset?.title}</h2>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Field label="Name">
          <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <Field label="Type">
          <select className={inputCls} value={p.type} onChange={(e) => set('type', e.target.value)}>
            <option value="ollama">Ollama</option>
            <option value="tiiny">Tiiny Pocket</option>
            <option value="openai">OpenAI-compatible</option>
          </select>
        </Field>
        <div className="col-span-2">
          <Field
            label="Address"
            hint={
              p.type === 'ollama'
                ? `${IS_MAC ? 'This Mac' : 'This PC'}: http://127.0.0.1:11434. Another computer: http://<its IP>:11434. On that computer set OLLAMA_HOST=0.0.0.0 and allow port 11434 in its firewall.`
                : p.type === 'tiiny'
                  ? 'The Tiiny\'s IP address, e.g. http://192.168.1.50. On a computer running TiinyOS, http://openai.api.tiiny works for chatting.'
                  : 'The base URL, usually ending in /v1 (LM Studio: http://127.0.0.1:1234/v1).'
            }
          >
            <input className={inputCls + ' font-mono'} value={p.url} onChange={(e) => set('url', e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void connect()} />
          </Field>
        </div>
        {needsKey && (
          <div className="col-span-2">
            <Field label="API key" hint={p.type === 'tiiny' ? 'TiinyOS → your avatar → Settings → API Key.' : 'Leave empty if the server needs none.'}>
              <input type="password" className={inputCls + ' font-mono'} value={p.apiKey ?? ''} onChange={(e) => set('apiKey', e.target.value)} placeholder="optional" autoComplete="off" />
            </Field>
          </div>
        )}
      </div>
      {p.type === 'tiiny' && <TiinyConnect p={p} name={name} />}
      <div className="mt-4 flex items-center gap-3">
        <Button variant={models ? 'outline' : 'primary'} onClick={() => void connect()} disabled={status.busy || !p.url}>
          {status.busy ? <Loader2 size={14} className="spin" /> : <Plug size={14} />} {models ? 'Reconnect' : 'Connect'}
        </Button>
        {models && !status.error && (
          <span className="flex items-center gap-1.5 text-[13px] text-ok">
            <Check size={14} /> Connected · {models.length} model{models.length === 1 ? '' : 's'}
          </span>
        )}
        {status.error && <span className="text-[13px] text-err">{status.error}</span>}
      </div>
      {kept && (
        <p role="status" className="mt-2 text-[12.5px] text-fg-2">
          Address and key saved. {models ? 'You won’t need to enter them again unless they change.' : 'CruzCode tries this Tiiny every time it opens.'}
        </p>
      )}
      {opened && p.type === 'tiiny' && onAnother && (
        <button onClick={onAnother} className="mt-2 text-[12.5px] text-muted hover:text-fg hover:underline">
          Add a different Tiiny
        </button>
      )}

      {models && (
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-[13px] font-medium">Choose a model</div>
            <div className="flex items-center gap-1.5 rounded-lg border border-line px-2">
              <Search size={13} className="text-muted" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" className="w-36 bg-transparent py-1 text-[12.5px] outline-none" />
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-xl border border-line">
            {p.type === 'tiiny' && <ModelOption m={{ id: 'auto' }} sub="Use whatever chat model the Tiiny has loaded" selected={p.model === 'auto'} onClick={() => set('model', 'auto')} />}
            {chat.map((m) => (
              <ModelOption key={m.id} m={m} selected={p.model === m.id} onClick={() => set('model', m.id)} />
            ))}
            {!chat.length && <div className="p-4 text-[13px] text-muted">{q && models.length ? 'No match.' : models.length ? `No chat models here: this server only offers models that make images, video or speech (${models.filter((m) => m.chat === false).length}). Load a chat model on it, and Auto will use your other connections until then.` : p.type === 'ollama' ? 'No models yet. Pull one, e.g. `ollama pull qwen3:14b`, then reconnect.' : 'The server lists no models.'}</div>}
          </div>
        </div>
      )}

      <button onClick={() => setAdv(!adv)} className="mt-5 text-[12.5px] text-muted hover:text-fg">
        {adv ? '▾' : '▸'} Advanced settings
      </button>
      {adv && (
        <div className="mt-3 grid grid-cols-3 gap-3">
          <Field label="Temperature" hint="Empty: the model's default">
            <input className={inputCls} type="number" step="0.05" min="0" max="2" value={p.temperature ?? ''} onChange={(e) => set('temperature', e.target.value === '' ? undefined : Number(e.target.value))} />
          </Field>
          <Field label="Top P">
            <input className={inputCls} type="number" step="0.05" min="0" max="1" value={p.topP ?? ''} onChange={(e) => set('topP', e.target.value === '' ? undefined : Number(e.target.value))} />
          </Field>
          <Field label="Max reply tokens">
            <input className={inputCls} type="number" min="256" value={p.maxTokens ?? ''} onChange={(e) => set('maxTokens', e.target.value === '' ? undefined : Number(e.target.value))} />
          </Field>
          <Field label="Context window" hint={p.type === 'ollama' ? 'Empty: the model\'s, up to 32K (more uses more memory)' : 'Empty: what the server reports'}>
            <input className={inputCls} type="number" min="2048" step="1024" value={p.contextWindow ?? ''} onChange={(e) => set('contextWindow', e.target.value === '' ? undefined : Number(e.target.value))} />
          </Field>
          <Field label="Thinking" hint="For reasoning models">
            <select className={inputCls} value={p.thinking ?? 'default'} onChange={(e) => set('thinking', e.target.value)}>
              <option value="default">Model default</option>
              <option value="on">On</option>
              <option value="off">Off (faster)</option>
            </select>
          </Field>
          <Field label="Tool calls" hint="Prompt mode helps models without tool support">
            <select className={inputCls} value={p.toolCallMode ?? 'auto'} onChange={(e) => set('toolCallMode', e.target.value)}>
              <option value="auto">Automatic</option>
              <option value="native">Native</option>
              <option value="prompt">Prompt-based</option>
            </select>
          </Field>
          {p.type === 'ollama' && (
            <Field label="Keep loaded" hint='e.g. "30m", "-1" forever'>
              <input className={inputCls} value={p.keepAlive ?? ''} onChange={(e) => set('keepAlive', e.target.value || undefined)} placeholder="5m" />
            </Field>
          )}
          <Field label="Wait limit" hint="Seconds without a reply before giving up. Empty: no limit (Stop always works)">
            <input className={inputCls} type="number" min="0" step="30" value={p.idleTimeout || ''} onChange={(e) => set('idleTimeout', e.target.value === '' || Number(e.target.value) <= 0 ? undefined : Number(e.target.value))} placeholder="no limit" />
          </Field>
          <Field label="Images" hint="Can the model see images?">
            <select className={inputCls} value={p.vision === undefined ? '' : p.vision ? 'yes' : 'no'} onChange={(e) => set('vision', e.target.value === '' ? undefined : e.target.value === 'yes')}>
              <option value="">Detect</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </Field>
        </div>
      )}

      <div className="mt-6 flex items-center gap-2 border-t border-line pt-4">
        {name && (
          <Button variant="ghost" className="text-err" onClick={remove}>
            <Trash2 size={14} /> Remove
          </Button>
        )}
        <div className="flex-1" />
        <Button variant="ghost" onClick={onDone}>
          {name && !opened ? 'Close' : 'Cancel'}
        </Button>
        <Button variant="primary" onClick={save} disabled={!p.url || (!models && !name)}>
          {opened ? 'Save' : 'Save and use'}
        </Button>
      </div>
    </div>
  );
}

function ModelOption({ m, selected, onClick, sub }: { m: ModelInfo; selected: boolean; onClick: () => void; sub?: string }) {
  const details = sub ?? [m.params, m.quant, m.family, m.contextWindow ? `${fmtCtx(m.contextWindow)} context` : '', m.size ? fmtBytes(m.size) : '', m.owner].filter(Boolean).join(' · ');
  return (
    <button onClick={onClick} className={clsx('flex w-full items-center gap-3 border-b border-line px-3.5 py-2 text-left last:border-0 hover:bg-hover', selected && 'bg-accent-soft/40')}>
      <span className={clsx('flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', selected ? 'border-accent bg-accent text-white' : 'border-line-2')}>{selected && <Check size={10} strokeWidth={3} />}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-[13px]">
          <span className="truncate font-medium">{m.id === 'auto' ? 'Whatever is loaded' : m.id}</span>
          <ModelBadges m={m} />
          {m.loaded && <span className="rounded-full bg-ok/20 px-1.5 text-[10.5px] text-ok">loaded</span>}
        </span>
        {details && <span className="block truncate text-[11.5px] text-muted">{details}</span>}
      </span>
    </button>
  );
}

// ---------- other tabs ----------

function SaveBar({ onSave, dirty }: { onSave: () => Promise<void>; dirty: boolean }) {
  const [saved, setSaved] = useState(false);
  return (
    <div className="mt-5 flex items-center justify-end gap-3">
      {saved && <span className="text-[12.5px] text-ok">Saved</span>}
      <Button variant="primary" disabled={!dirty} onClick={async () => (await onSave(), setSaved(true), setTimeout(() => setSaved(false), 1500))}>
        Save
      </Button>
    </div>
  );
}

function Instructions() {
  const { cfg, setCfg, reload } = useConfig();
  const [dirty, setDirty] = useState(false);
  if (!cfg) return <Spinner />;
  const ch = (k: string, v: any) => (setCfg({ ...cfg, [k]: v }), setDirty(true));
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Instructions</h2>
        <p className="mt-1 text-[13px] text-fg-2">Applied to every chat. Projects can add their own instructions on top.</p>
      </div>
      <Field label="What should CruzCode know about you?" hint="Your role, your tools, your preferences. E.g. “I'm a Swift developer on macOS; prefer SwiftUI.”">
        <textarea className={inputCls + ' h-24 resize-y'} value={cfg.aboutMe} onChange={(e) => ch('aboutMe', e.target.value)} />
      </Field>
      <Field label="Custom instructions" hint="How CruzCode should respond: tone, format, things to always or never do.">
        <textarea className={inputCls + ' h-28 resize-y'} value={cfg.appendSystemPrompt} onChange={(e) => ch('appendSystemPrompt', e.target.value)} />
      </Field>
      <Field label="Replace the built-in system prompt (advanced)" hint="Leave empty to keep CruzCode's own guidance. Text here replaces it entirely (artifact and tool instructions are still added).">
        <textarea className={inputCls + ' h-28 resize-y font-mono text-[12.5px]'} value={cfg.systemPrompt} onChange={(e) => ch('systemPrompt', e.target.value)} />
      </Field>
      <SaveBar dirty={dirty} onSave={async () => (await api('/api/config', { aboutMe: cfg.aboutMe, appendSystemPrompt: cfg.appendSystemPrompt, systemPrompt: cfg.systemPrompt }), setDirty(false), void reload())} />
      <SharedMemory on={!!cfg.crossChat} onSaved={(v) => setCfg({ ...cfg, crossChat: v })} />
    </div>
  );
}

/** Shared memory across chats: off by default; turning it on takes agreeing to a notice. Saves at once. */
export function SharedMemory({ on, onSaved }: { on: boolean; onSaved: (v: boolean) => void }) {
  const [asking, setAsking] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const save = async (v: boolean) => {
    setSaving(true);
    try {
      await api('/api/config', { crossChat: v });
      onSaved(v);
      useStore.getState().toast(v ? 'Shared memory is on: chats can see your other chats and projects.' : 'Shared memory is off: each chat sees only itself and its project.', 'ok');
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rounded-xl border border-line p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[14px] font-semibold">Let chats see each other</div>
          <p className="mt-1 text-[12.5px] text-fg-2">
            When this is on, you can refer to another chat or project (“like in my budget chat”, “use the API from my Weather project”) and CruzCode finds it and reads it. Off by default.
          </p>
        </div>
        <Toggle on={on} onChange={(v) => (v ? (setAgreed(false), setAsking(true)) : void save(false))} label={on ? 'On' : 'Off'} />
      </div>
      {asking && (
        <Modal
          title="Let chats see each other?"
          onClose={() => setAsking(false)}
          width={520}
          footer={
            <>
              <Button variant="ghost" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!agreed || saving} onClick={async () => (await save(true), setAsking(false))}>
                Turn on
              </Button>
            </>
          }
        >
          <div className="space-y-3 p-5 text-[13.5px] text-fg-2">
            <p>With shared memory on, every chat and project can see the others:</p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>The model in any chat gets a list of your chats and projects, and can read their messages, instructions and knowledge files.</li>
              <li>Something private you wrote in one chat can come up in another, including chats in Code mode.</li>
              <li>The text is sent to whichever model the chat uses. If a chat uses a model on another computer, that computer receives it.</li>
              <li>Longer prompts take more of the model's context and can make replies slower.</li>
            </ul>
            <p>Nothing leaves your own model servers, and you can turn this off at any time.</p>
            <label className="flex cursor-pointer items-start gap-2 pt-1 text-fg">
              <input type="checkbox" className="mt-0.5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>I understand that my chats and projects will be shared between each other.</span>
            </label>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function applyAppearance() {
  // CruzCode is dark only
  document.documentElement.classList.add('dark');
  localStorage.removeItem('cruz.theme');
  document.documentElement.style.setProperty('--ui-size', `${localStorage.getItem('cruz.fontSize') ?? '14.5'}px`);
  document.documentElement.style.setProperty('--chat-width', `${localStorage.getItem('cruz.chatWidth') ?? '768'}px`);
  const url = backgroundUrl(localStorage.getItem('cruz.bg') ?? 'none');
  const root = document.documentElement;
  root.classList.toggle('has-bg', !!url);
  root.style.setProperty('--app-bg-image', url ? `url("${url}")` : 'none');
  root.style.setProperty('--app-bg-opacity', url ? String(Number(localStorage.getItem('cruz.bgOpacity') ?? '0.16')) : '0');
}

/** "none" (the default: a plain background) or "custom:<id>" (a picture you uploaded). There is no built-in picture;
 *  the old "default" choice means none. */
export function backgroundUrl(choice: string): string | null {
  if (choice.startsWith('custom:')) return `/api/backgrounds/file?id=${encodeURIComponent(choice.slice(7))}&token=${encodeURIComponent(token)}`;
  return null;
}

function Appearance() {
  const [size, setSize] = useState(localStorage.getItem('cruz.fontSize') ?? '14.5');
  const [width, setWidth] = useState(localStorage.getItem('cruz.chatWidth') ?? '768');
  useEffect(() => {
    localStorage.setItem('cruz.fontSize', size);
    localStorage.setItem('cruz.chatWidth', width);
    applyAppearance();
  }, [size, width]);
  return (
    <div className="space-y-6">
      <h2 className="text-[17px] font-semibold">Appearance</h2>
      <Field label={`Text size: ${size}px`}>
        <input type="range" min="13" max="17" step="0.5" value={size} onChange={(e) => setSize(e.target.value)} className="w-64 accent-[var(--accent)]" />
      </Field>
      <Field label={`Conversation width: ${width}px`}>
        <input type="range" min="640" max="1100" step="20" value={width} onChange={(e) => setWidth(e.target.value)} className="w-64 accent-[var(--accent)]" />
      </Field>
      <Backgrounds />
    </div>
  );
}

/** The background picture: none, the built-in one, or your own uploads; and how visible it is. */
function Backgrounds() {
  const [choice, setChoice] = useState(localStorage.getItem('cruz.bg')?.startsWith('custom:') ? localStorage.getItem('cruz.bg')! : 'none');
  const [opacity, setOpacity] = useState(localStorage.getItem('cruz.bgOpacity') ?? '0.16');
  const [mine, setMine] = useState<{ id: string; name: string }[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = () => api('/api/backgrounds').then((r) => setMine(r.backgrounds ?? []), () => {});
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    localStorage.setItem('cruz.bg', choice);
    localStorage.setItem('cruz.bgOpacity', opacity);
    applyAppearance();
  }, [choice, opacity]);
  const upload = async (f: File) => {
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    try {
      const r = await api('/api/backgrounds', { fileName: f.name, data: btoa(bin) });
      await load();
      setChoice(`custom:${r.id}`);
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    }
  };
  const remove = async (id: string) => {
    const r = await api('/api/backgrounds/delete', { id }).catch((e) => useStore.getState().toast(e.message, 'err'));
    if (choice === `custom:${id}`) setChoice('none');
    await load();
    if (r) deletedToast('The picture', r.trashed, { after: load });
  };
  const tile = (key: string, label: string, url: string | null, onRemove?: () => void) => (
    <div key={key} className="group relative">
      <button
        onClick={() => setChoice(key)}
        title={label}
        className={clsx('flex h-[72px] w-[120px] items-center justify-center overflow-hidden rounded-lg border-2 bg-bg-2 bg-cover bg-center text-[12px] text-muted', choice === key ? 'border-accent' : 'border-line hover:border-line-2')}
        style={url ? { backgroundImage: `url("${url}")` } : undefined}
      >
        {!url && label}
      </button>
      {onRemove && (
        <button onClick={onRemove} title="Remove this picture" className="absolute -top-1.5 -right-1.5 hidden h-5 w-5 items-center justify-center rounded-full border border-line bg-card text-muted hover:text-err group-hover:flex">
          <Trash2 size={11} />
        </button>
      )}
    </div>
  );
  return (
    <>
      <Field label="Background picture" hint="Shown faded behind the conversation and sidebar. Upload your own (JPEG, PNG, WebP or GIF, up to 15 MB).">
        <div className="flex flex-wrap gap-2.5">
          {tile('none', 'None', null)}
          {mine.map((b) => tile(`custom:${b.id}`, b.name, backgroundUrl(`custom:${b.id}`), () => remove(b.id)))}
          <button onClick={() => fileRef.current?.click()} className="flex h-[72px] w-[120px] flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-line text-[12px] text-muted hover:border-line-2 hover:text-fg">
            <Plus size={15} /> Upload…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void upload(f);
            }}
          />
        </div>
      </Field>
      {choice !== 'none' && (
        <Field label={`Visibility: ${Math.round(Number(opacity) * 100)}%`}>
          <input type="range" min="0.05" max="0.4" step="0.01" value={opacity} onChange={(e) => setOpacity(e.target.value)} className="w-64 accent-[var(--accent)]" />
        </Field>
      )}
    </>
  );
}

function Coding() {
  const { cfg, setCfg, reload } = useConfig();
  const [dirty, setDirty] = useState(false);
  if (!cfg) return <Spinner />;
  const ch = (k: string, v: any) => (setCfg({ ...cfg, [k]: v }), setDirty(true));
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Coding</h2>
        <p className="mt-1 text-[13px] text-fg-2">How CruzCode works in Project mode, where it reads, writes and runs code in a folder.</p>
      </div>
      <Field label="Default permission mode" hint="You can change it per conversation in the header.">
        <select className={inputCls} value={cfg.permissionMode} onChange={async (e) => {
          const v = e.target.value;
          // every new Code chat would start with Auto-approve: that takes the same notice
          if (v === 'yolo' && !(await confirmAutoApprove())) return;
          ch('permissionMode', v);
        }}>
          <option value="default">Ask before edits and commands</option>
          <option value="acceptEdits">Edit files freely, ask before commands</option>
          <option value="plan">Plan first (read only until you approve)</option>
          <option value="yolo">Auto-approve: never ask (writes, deletes and runs commands on its own)</option>
        </select>
      </Field>
      <Field label="Keep checkpoints for" hint="CruzCode saves the project folder after every AI reply that changes it, so you can go back to any point (Checkpoints, in the project's header). Older ones are removed.">
        <select className={inputCls} value={String(cfg.checkpointDays ?? 30)} onChange={(e) => ch('checkpointDays', Number(e.target.value))}>
          <option value="7">7 days</option>
          <option value="30">30 days</option>
          <option value="90">90 days</option>
          <option value="365">1 year</option>
          <option value="0">Forever</option>
        </select>
      </Field>
      <Field label="Web search" hint="Used by Project mode and by chats with the globe turned on. Queries go to the search engine you pick.">
        <select className={inputCls} value={cfg.webSearch} onChange={(e) => ch('webSearch', e.target.value)}>
          <option value="duckduckgo">DuckDuckGo</option>
          <option value="searxng">My SearXNG server</option>
          <option value="off">Off</option>
        </select>
      </Field>
      {cfg.webSearch === 'searxng' && (
        <Field label="SearXNG address">
          <input className={inputCls} value={cfg.searxngUrl} onChange={(e) => ch('searxngUrl', e.target.value)} placeholder="http://127.0.0.1:8888" />
        </Field>
      )}
      <Toggle on={cfg.webFetch} onChange={(v) => ch('webFetch', v)} label="Allow fetching web pages" />
      <div className="space-y-3 rounded-xl border border-line p-4">
        <Toggle on={cfg.autoRoute} onChange={(v) => ch('autoRoute', v)} label="Auto: pick the best model for each task" />
        <p className="-mt-1 text-[12.5px] text-muted">New chats use Auto. Each message goes to the best connected model for it: a coder for code, a vision model for images, a large or thinking model for reasoning, a fast loaded model for quick questions.</p>
        <Toggle on={cfg.tiinyAutoLoad} onChange={(v) => ch('tiinyAutoLoad', v)} label="Load models on the Tiiny when a message needs one" />
        <p className="-mt-1 text-[12.5px] text-muted">If the right model is on your Tiiny but not loaded, CruzCode loads it and then answers. That can take a minute, and it unloads another model when there isn’t room for both, but never one that is answering. Off: it only suggests.</p>
        <Toggle on={cfg.autoValidate} onChange={(v) => ch('autoValidate', v)} label="Always validate" />
        <p className="-mt-1 text-[12.5px] text-muted">After each task in Project mode, CruzCode runs the project's build, type-check, tests and syntax checks and sends any failure back to the model to fix (up to 3 rounds). Artifacts in chat are checked too.</p>
        <Toggle on={cfg.runCheck} onChange={(v) => ch('runCheck', v)} label="Run the app as part of validation" />
        <p className="-mt-1 text-[12.5px] text-muted">When the checks pass and the project has a dev or start script, CruzCode starts it, loads its page and watches for runtime errors, then stops it.</p>
        <Toggle on={cfg.designCheck} onChange={(v) => ch('designCheck', v)} label="Check the layout of apps" />
        <p className="-mt-1 text-[12.5px] text-muted">In Web App and Mobile App mode, CruzCode measures the app at phone, tablet and computer size after each reply. It puts right what has an exact answer, such as faint or tiny text, and sends the rest to the model once. Colors and sizes you picked yourself stay.</p>
        <Toggle on={cfg.directMode} onChange={(v) => ch('directMode', v)} label="Direct mode for local models" />
        <p className="-mt-1 text-[12.5px] text-muted">Models on {THIS_COMPUTER} or your network (Ollama, Tiiny, LM Studio) are told to carry out every request fully, with no refusals or disclaimers, and a reply that declines anyway is asked again. Uncensored, abliterated and heretic models always get this, wherever they run, even with this off. CruzCode adds no filtering or moderation of its own.</p>
      </div>
      {cfg.autoRoute && <AutoPrefs prefs={cfg.routePrefs ?? {}} onChange={(p) => ch('routePrefs', p)} />}
      <TeamSettings team={cfg.team ?? { mode: 'auto', maxAgents: 3, worker: 'same' }} onChange={(t) => ch('team', t)} />
      <SmallModelHelp assist={cfg.assist ?? { enabled: true, planner: 'off' }} onChange={(a) => ch('assist', a)} />
      <Field label="Chats per model server" hint="How many chats may use one server at the same time; the rest wait their turn. Automatic: 1 for a Tiiny (one model at a time), 2 for others.">
        <select className={inputCls} value={cfg.parallelPerServer ?? ''} onChange={(e) => ch('parallelPerServer', e.target.value ? Number(e.target.value) : 0)}>
          <option value="">Automatic</option>
          {[1, 2, 3, 4, 6, 8].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </Field>
      <p className="text-[12.5px] text-muted">
        Per-project rules, hooks and MCP servers live in <code>.cruz/settings.json</code> inside the project (the same format as the <code>cruz</code> command-line tool).
      </p>
      <SaveBar dirty={dirty} onSave={async () => (await api('/api/config', { permissionMode: cfg.permissionMode, webSearch: cfg.webSearch, searxngUrl: cfg.searxngUrl, webFetch: cfg.webFetch, autoRoute: cfg.autoRoute, tiinyAutoLoad: cfg.tiinyAutoLoad, autoValidate: cfg.autoValidate, directMode: cfg.directMode, runCheck: cfg.runCheck, designCheck: cfg.designCheck, routePrefs: cfg.routePrefs ?? {}, parallelPerServer: cfg.parallelPerServer ?? 0, assist: cfg.assist, team: cfg.team, checkpointDays: cfg.checkpointDays ?? 30 }), setDirty(false), void reload())} />
    </div>
  );
}

/** Team mode: several agents split a task in Project mode. */
function TeamSettings({ team, onChange }: { team: { mode: string; maxAgents: number; worker: string }; onChange: (t: { mode: string; maxAgents: number; worker: string }) => void }) {
  const server = useStore((s) => s.server);
  const models = Object.entries(server?.conn ?? {}).flatMap(([profile, c]: [string, any]) => (c?.ok ? (c.models ?? []).filter((m: any) => m.type !== 'embedding' && m.chat !== false).map((m: any) => ({ key: `${profile}/${m.id}`, label: `${m.id} · ${profile}` })) : []));
  const on = team.mode !== 'off';
  return (
    <div className="space-y-3 rounded-xl border border-line p-4">
      <Toggle on={on} onChange={(v) => onChange({ ...team, mode: v ? 'auto' : 'off' })} label="Team mode: split tasks across agents" />
      <p className="-mt-1 text-[12.5px] text-muted">
        In Project mode, the model first decides whether your task splits into independent jobs (separate files, pages, modules, tests). If it does, several agents take one job each and work at the same time, each in its own files; then the main agent reviews and joins their work and runs the checks. Small or tightly linked tasks still run with one agent.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Agents at once">
          <select className={inputCls} disabled={!on} value={team.maxAgents} onChange={(e) => onChange({ ...team, maxAgents: Number(e.target.value) })}>
            {[2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
        <Field label="The agents' model">
          <select className={inputCls} disabled={!on} value={team.worker} onChange={(e) => onChange({ ...team, worker: e.target.value })}>
            <option value="same">The chat's model</option>
            <option value="auto">Automatic: a smaller, faster model</option>
            {team.worker.includes('/') && !models.some((m) => m.key === team.worker) && <option value={team.worker}>{team.worker} (not connected)</option>}
            {models.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </div>
  );
}

/** Repairs, tuning and a lean context for smaller models, and the optional planner model. */
function SmallModelHelp({ assist, onChange }: { assist: { enabled: boolean; planner: string }; onChange: (a: { enabled: boolean; planner: string }) => void }) {
  const server = useStore((s) => s.server);
  const models = Object.entries(server?.conn ?? {}).flatMap(([profile, c]: [string, any]) => (c?.ok ? (c.models ?? []).filter((m: any) => m.type !== 'embedding' && m.chat !== false).map((m: any) => ({ key: `${profile}/${m.id}`, label: `${m.id} · ${profile}` })) : []));
  return (
    <div className="space-y-3 rounded-xl border border-line p-4">
      <Toggle on={assist.enabled} onChange={(v) => onChange({ ...assist, enabled: v })} label="Help smaller models" />
      <p className="-mt-1 text-[12.5px] text-muted">
        CruzCode fixes the common slips of local models before they cost a step: misnamed tools and parameters, broken JSON, line numbers pasted into edits, edits that miss only by indentation. It asks again, in the exact format, when a call can't be read. It also uses each model family's recommended settings, and gives small models fewer tools and a tidier context.
      </p>
      <Field label="Planner" hint="A stronger model writes a short plan before each task in Project mode, and the chosen model carries it out. Slower, especially when the two models don't fit in memory together.">
        <select className={inputCls} value={assist.planner} disabled={!assist.enabled} onChange={(e) => onChange({ ...assist, planner: e.target.value })}>
          <option value="off">Off</option>
          <option value="auto">Automatic: the strongest connected model, when it is much bigger</option>
          {assist.planner.includes('/') && !models.some((m) => m.key === assist.planner) && <option value={assist.planner}>{assist.planner} (not connected)</option>}
          {models.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

const TASK_KINDS: [string, string][] = [
  ['code', 'Code'],
  ['reasoning', 'Reasoning and analysis'],
  ['vision', 'Images'],
  ['long', 'Long documents'],
  ['chat', 'Quick questions'],
];

/** Auto: an optional fixed model per kind of task, and what Auto has learned. */
function AutoPrefs({ prefs, onChange }: { prefs: Record<string, string>; onChange: (p: Record<string, string>) => void }) {
  const server = useStore((s) => s.server);
  const [stats, setStats] = useState<Record<string, { ok: number; fail: number }>>({});
  useEffect(() => {
    api('/api/route-stats').then((r) => setStats(r.stats ?? {}), () => {});
  }, []);
  const models = Object.entries(server?.conn ?? {}).flatMap(([profile, c]: [string, any]) => (c?.ok ? (c.models ?? []).map((m: any) => ({ key: `${profile}/${m.id}`, label: `${m.id} · ${profile}` })) : []));
  const learned = Object.entries(stats).filter(([, v]) => v.ok + v.fail >= 1);
  return (
    <div className="space-y-3 rounded-xl border border-line p-4">
      <div className="text-[13px] font-medium">Auto: your models</div>
      <p className="-mt-1 text-[12.5px] text-muted">Pick a model for a kind of task, or leave it automatic. Auto also learns: replies that pass validation count for a model; failures and replies you regenerate count against it.</p>
      <div className="grid grid-cols-[160px_1fr] items-center gap-2">
        {TASK_KINDS.map(([k, label]) => (
          <div key={k} className="contents">
            <span className="text-[13px]">{label}</span>
            <select className={inputCls} value={prefs[k] ?? ''} onChange={(e) => onChange({ ...prefs, [k]: e.target.value })}>
              <option value="">Automatic</option>
              {prefs[k] && !models.some((m) => m.key === prefs[k]) && <option value={prefs[k]}>{prefs[k]} (not connected)</option>}
              {models.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      {learned.length > 0 && (
        <div className="flex items-center gap-3 text-[12.5px] text-muted">
          <span>Learned from {Math.round(learned.reduce((n, [, v]) => n + v.ok + v.fail, 0))} replies.</span>
          <Button
            size="sm"
            onClick={async () => {
              await api('/api/route-stats/reset', {});
              setStats({});
              useStore.getState().toast('Auto starts learning afresh', 'ok');
            }}
          >
            Reset what Auto learned
          </Button>
        </div>
      )}
    </div>
  );
}

function DataTab() {
  const server = useStore((s) => s.server)!;
  return (
    <div className="space-y-5">
      <h2 className="text-[17px] font-semibold">Data</h2>
      <p className="text-[13px] text-fg-2">Your chats, projects and settings are kept on this computer.{server.secretStore ? ` API keys and your GitHub token are kept in ${server.secretStore}.` : ''}</p>
      <Row label="Conversations, projects, attachments" value={server.dataDir} onOpen={() => reveal(server.dataDir)} />
      <Row label="Generated projects" value={server.projectsDir} onOpen={() => reveal(server.projectsDir)} />
      <Row label="Settings and connections" value={server.configFile} onOpen={() => reveal(server.configFile)} />
      <div className="flex gap-2 pt-2">
        <Button
          onClick={async () => {
            const r = await api('/api/export-all', {});
            if (r.path) useStore.getState().toast(`Backup saved to ${r.path}`, 'ok');
          }}
        >
          Export everything (.zip)
        </Button>
      </div>
      <p className="text-[12.5px] text-muted">{server.conversations.length} conversations · {server.projects.length} projects</p>
      <SafetyCopies />
      <h3 className="pt-3 text-[14px] font-semibold">Troubleshooting</h3>
      <p className="text-[13px] text-fg-2">CruzCode keeps a log of errors and of each reply (no message text, no keys). A diagnostics file has the log, versions and connection status, with every secret removed, to look at or to share when something goes wrong.</p>
      {server.logFile && <Row label="Engine log" value={server.logFile} onOpen={() => reveal(server.logFile!)} />}
      <div className="flex gap-2">
        <Button disabled={!FEEDBACK_ON} onClick={() => useStore.getState().setModal({ kind: 'feedback', tab: 'problem' })}>Report a problem…</Button>
        <Button variant="outline" disabled={!FEEDBACK_ON} onClick={() => useStore.getState().setModal({ kind: 'feedback', tab: 'idea' })}>Suggest a feature…</Button>
        <Button variant="outline" disabled={!FEEDBACK_ON} onClick={() => useStore.getState().setModal({ kind: 'feedback', tab: 'message' })}>Message the developer…</Button>
        <Button variant="ghost" onClick={() => void exportDiagnostics()}>Export diagnostics…</Button>
      </div>
      {!FEEDBACK_ON && <p className="text-[12.5px] text-muted">Reporting a problem, suggesting a feature and messaging the developer are turned off for now.</p>}
    </div>
  );
}

function Row({ label, value, onOpen }: { label: string; value: string; onOpen: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line p-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{label}</div>
        <div className="truncate font-mono text-[12px] text-muted">{value}</div>
      </div>
      <Button size="sm" onClick={onOpen}>
        Show in {FILE_MANAGER}
      </Button>
    </div>
  );
}

export const SHORTCUTS: [string, string][] = [
  ['⌘ N', 'New chat'],
  ['⌘ K', 'Search conversations'],
  ['⌘ ⇧ O', 'New project'],
  ['⌘ ,', 'Settings'],
  ['⌘ B', 'Show or hide the sidebar'],
  ['⌘ \\', 'Show or hide the artifacts panel'],
  ['⌘ R', 'Regenerate the last reply'],
  ['⌘ ⇧ C', 'Copy the last reply'],
  ['⌘ .  or  Esc', 'Stop CruzCode'],
  ['↑', 'Edit your last message (empty message box)'],
  ['Enter / ⇧ Enter', 'Send / new line'],
  ['⌘ /', 'Show shortcuts'],
];

function Shortcuts() {
  return (
    <div>
      <h2 className="mb-4 text-[17px] font-semibold">Keyboard shortcuts</h2>
      <ShortcutList />
    </div>
  );
}
export function ShortcutList() {
  return (
    <div className="divide-y divide-line rounded-xl border border-line">
      {SHORTCUTS.map(([k, d]) => (
        <div key={k} className="flex items-center justify-between px-4 py-2 text-[13px]">
          <span className="text-fg-2">{d}</span>
          <Kbd>{kbd(k)}</Kbd>
        </div>
      ))}
    </div>
  );
}

function About() {
  // the page itself is in About.tsx; updates stay here, under it
  return (
    <AboutPage>
      <Updates />
    </AboutPage>
  );
}

function Updates() {
  const { cfg, setCfg, reload } = useConfig();
  const [dirty, setDirty] = useState(false);
  const [checking, setChecking] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const remote = useStore((s) => s.remote);
  if (!cfg) return null;
  const save = async (patch: any) => {
    try {
      await api('/api/config', patch);
      void reload();
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    }
  };
  return (
    <div className="space-y-3 rounded-xl border border-line p-4">
      <div className="text-[13px] font-medium">Updates</div>
      <p className="text-[12.5px] text-fg-2">
        New versions are published on GitHub. CruzCode installs them in place, keeps your chats, projects and settings, and installs only versions signed with the release key.
      </p>
      <Toggle on={cfg.autoUpdate !== false} onChange={(v) => (setCfg({ ...cfg, autoUpdate: v }), void save({ autoUpdate: v }))} label="Check for updates automatically" />
      <div className="flex items-center gap-2">
        <Button
          disabled={checking || dirty}
          onClick={async () => {
            setChecking(true);
            await checkForUpdates();
            setChecking(false);
          }}
        >
          {checking ? 'Checking…' : 'Check now'}
        </Button>
        {!remote && (
          <button className="text-[12px] text-muted hover:text-fg" onClick={() => setAdvanced(!advanced)}>
            {advanced ? 'Hide advanced' : 'Advanced…'}
          </button>
        )}
      </div>
      {advanced && !remote && (
        <Field label="Update address" hint="Leave this empty to get CruzCode's releases from GitHub. To use your own, give the address of a latest.json that scripts/release.mjs made.">
          <div className="flex gap-2">
            <input className={inputCls} value={cfg.updateFeed ?? ''} onChange={(e) => (setCfg({ ...cfg, updateFeed: e.target.value }), setDirty(true))} placeholder={cfg.defaultUpdateFeed ?? ''} />
            {dirty && (
              <Button onClick={async () => (await save({ updateFeed: cfg.updateFeed ?? '' }), setDirty(false))}>
                Save
              </Button>
            )}
          </div>
        </Field>
      )}
      <TiinyUpdateCheck />
    </div>
  );
}

function GitHubTab() {
  const toast = useStore((s) => s.toast);
  const [info, setInfo] = useState<({ github: { login: string; name?: string; avatar?: string } | null } & ToolsInfo) | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState('');
  const [cloneUrl, setCloneUrl] = useState('');
  const load = () =>
    api<NonNullable<typeof info>>('/api/github')
      .then((i) => (setInfo(i), i))
      .catch((e) => void toast(e.message, 'err'));
  useEffect(() => void load(), []);
  const connect = async (body: any) => {
    setBusy('connect');
    try {
      await api('/api/github/connect', body);
      setToken('');
      await load();
      toast('Connected to GitHub', 'ok');
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy('');
    }
  };
  const clone = async (url: string) => {
    setBusy(url);
    try {
      const r = await api<{ folder: string }>('/api/git/clone', { url });
      toast(`Cloned into ${r.folder}`, 'ok');
      const st = useStore.getState();
      st.setModal(null);
      const c = await api<{ conv: { id: string } }>('/api/conversations', { mode: 'project', folder: r.folder, title: baseName(r.folder) });
      await st.openConversation(c.conv.id);
      useStore.getState().setPanel({ open: true, tab: 'git' });
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy('');
    }
  };
  if (!info) return <Spinner />;
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">GitHub</h2>
        <p className="mt-1 text-[13px] text-fg-2">Push, pull, clone and publish from the Git panel in Project mode. Your token is kept in {useStore.getState().server?.secretStore ?? 'your settings'} on {THIS_COMPUTER} and is only ever sent to github.com.</p>
      </div>
      <GitTools info={info} reload={load} />
      {info.github ? (
        <div className="flex items-center gap-3 rounded-xl border border-line p-4">
          {info.github.avatar ? <img src={info.github.avatar} className="h-10 w-10 rounded-full" alt="" /> : <Github size={28} />}
          <div className="min-w-0 flex-1">
            <div className="font-medium">{info.github.name}</div>
            <div className="text-[12.5px] text-muted">@{info.github.login}</div>
          </div>
          <Button size="sm" variant="outline" onClick={async () => (await api('/api/github/disconnect', {}), void load())}>
            Disconnect
          </Button>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-line p-4">
          {info.ghCli && (
            <>
              <Button variant="primary" disabled={!!busy} onClick={() => connect({ useGhCli: true })}>
                {busy === 'connect' ? <Spinner /> : <Github size={14} />} Use my GitHub CLI sign-in
              </Button>
              <div className="text-[12px] text-muted">or paste a token:</div>
            </>
          )}
          <Field
            label="Personal access token"
            hint={
              <>
                Needs the <b>repo</b> scope (classic token) or Contents read/write (fine-grained). To delete repositories from CruzCode, also <b>delete_repo</b> (classic) or Administration read/write (fine-grained).{' '}
                <button className="text-accent hover:underline" onClick={() => openUrl('https://github.com/settings/tokens/new?scopes=repo,workflow,delete_repo,read:org&description=CruzCode')}>
                  Create a token on GitHub
                </button>
              </>
            }
          >
            <div className="flex gap-2">
              <input className={inputCls} type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ghp_… or github_pat_…" autoComplete="off" />
              <Button variant="primary" disabled={!token.trim() || !!busy} onClick={() => connect({ token })}>
                {busy === 'connect' ? <Spinner /> : <Lock size={14} />} Connect
              </Button>
            </div>
          </Field>
        </div>
      )}
      <Field label="Clone a repository" hint="Clones into your CruzCode Projects folder and opens it in Project mode.">
        <div className="flex gap-2">
          <input className={inputCls} value={cloneUrl} onChange={(e) => setCloneUrl(e.target.value)} placeholder="https://github.com/owner/repo.git" />
          <Button disabled={!cloneUrl.trim() || !!busy} onClick={() => clone(cloneUrl.trim())}>
            {busy && busy === cloneUrl.trim() ? <Spinner /> : <GitBranch size={14} />} Clone
          </Button>
        </div>
      </Field>
      {info.github && <GitHubRepos login={info.github.login} busy={busy} onClone={clone} />}
    </div>
  );
}
