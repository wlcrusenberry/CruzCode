// App state: what the engine reports, the open conversation, the turn streaming in, and window layout.
import { create } from 'zustand';
import { api, connectEvents, openLinksInBrowser, onSay } from './api';
import { applyEvent } from '@engine/blocks.ts';
import type { Block, Conversation, ServerState, Node } from './types';
import type { Artifact } from './lib/artifacts';
import { appEvent, isBuild } from './lib/appstate';
import { measureApp } from './lib/design';
import { installEvent } from './lib/installs';
import { tiinyEvent } from './lib/tiiny';
import { syncEvent } from './lib/sync';

export type View = { kind: 'chat' } | { kind: 'projects' } | { kind: 'project'; id: string } | { kind: 'models' } | { kind: 'trash' } | { kind: 'bots' } | { kind: 'bot'; id: string; draft?: any };
export type PanelTab = 'artifact' | 'files' | 'preview' | 'git' | 'checkpoints' | 'app' | 'check' | 'data' | 'publish' | 'log';
export type Toast = { id: number; text: string; kind?: 'ok' | 'err' | 'info'; action?: { label: string; run: () => void } };

type Live = { conv: string; node: string; blocks: Block[]; status: string | null };

type S = {
  connected: boolean;
  server: ServerState | null;
  previewToken: string;
  view: View;
  conv: Conversation | null;
  convId: string | null;
  contextPct: number;
  /** The reply streaming in the open conversation (derived from `lives`). */
  live: Live | null;
  /** Every reply streaming now, by conversation: chats run in parallel. */
  lives: Record<string, Live>;
  /** Draft settings for the next new chat. */
  draft: { mode: 'chat' | 'project'; build?: 'web' | 'mobile' | 'idea'; folder: string | null; projectId: string | null; webSearch: boolean; model?: string; profile?: string; botId?: string };
  /** goes up when a project folder's checkpoints change (the panel reloads) */
  checkpointsTick: number;
  panel: { open: boolean; tab: PanelTab; artifactKey: string | null; adhoc: Artifact | null; file: string | null; width: number };
  sidebarOpen: boolean;
  modal: null | { kind: 'settings'; tab?: string } | { kind: 'search' } | { kind: 'guide'; id: string; back?: S['modal'] } | { kind: 'appDetails' } | { kind: 'appIcon' } | { kind: 'shortcuts' } | { kind: 'package' } | { kind: 'newProject' } | { kind: 'publish' } | { kind: 'folders'; prompt: string; done: (path: string | null) => void } | { kind: 'feedback'; tab?: import('./components/ReportProblem').FeedbackKind } | { kind: 'update'; update: import('./lib/updates').UpdateInfo };
  toasts: Toast[];
  /** The guided tour is showing. */
  tour: boolean | 'new';
  /** What CruzCode runs on (lib/device.ts), whether the sidebar is a slide-over drawer, and whether that drawer is open. */
  device: 'phone' | 'tablet' | 'desktop';
  drawer: boolean;
  drawerOpen: boolean;
  /** This window is a phone or tablet reaching CruzCode over the network, not the app on the computer. */
  remote: boolean;
  filesVersion: number;
  /** The benchmark run in progress (Settings → Benchmark), or null. */
  bench: any;
  // actions
  init(): void;
  openConversation(id: string | null, quiet?: boolean): Promise<void>;
  newChat(opts?: Partial<S['draft']>): void;
  refreshConv(): Promise<void>;
  setView(v: View): void;
  setPanel(p: Partial<S['panel']>): void;
  toast(text: string, kind?: Toast['kind'], action?: Toast['action']): void;
  setModal(m: S['modal']): void;
};

let toastSeq = 0;
/** The last reply that ended in each conversation: a very quick one can end while its conversation is still loading. */
const ended = new Map<string, Node>();

export const useStore = create<S>((set, get) => ({
  connected: false,
  server: null,
  previewToken: '',
  view: { kind: 'chat' },
  conv: null,
  convId: null,
  contextPct: 0,
  live: null,
  lives: {},
  draft: { mode: 'chat', folder: null, projectId: null, webSearch: false },
  checkpointsTick: 0,
  panel: { open: false, tab: 'artifact', artifactKey: null, adhoc: null, file: null, width: Number(localStorage.getItem('cruz.panelWidth')) || 560 },
  sidebarOpen: localStorage.getItem('cruz.sidebar') !== '0',
  modal: null,
  toasts: [],
  tour: false,
  device: 'desktop',
  drawer: false,
  drawerOpen: false,
  remote: typeof location !== 'undefined' && !['127.0.0.1', 'localhost', ''].includes(location.hostname),
  bench: null,
  filesVersion: 0,

  init() {
    connectEvents(
      (e) => handleEvent(e),
      (ok) => set({ connected: ok }),
    );
    const last = localStorage.getItem('cruz.lastConv');
    if (last) void get().openConversation(last, true).catch(() => {});
  },

  async openConversation(id, quiet) {
    if (!id) {
      set({ conv: null, convId: null, contextPct: 0, live: null });
      return;
    }
    set({ convId: id, view: { kind: 'chat' }, live: get().lives[id] ?? null });
    try {
      const r = await api<{ conv: Conversation; contextPct: number }>(`/api/conversations/${id}`);
      if (get().convId !== id) return;
      localStorage.setItem('cruz.lastConv', id);
      const late = ended.get(id);
      if (late && r.conv.nodes[late.id]?.interrupted) r.conv.nodes[late.id] = late;
      const p = get().panel;
      set({ conv: r.conv, contextPct: r.contextPct, panel: { ...p, artifactKey: null, adhoc: null, file: null, open: isBuild(r.conv) ? get().device !== 'phone' : r.conv.mode === 'project' ? p.open : false, tab: isBuild(r.conv) ? 'app' : r.conv.mode === 'project' ? 'files' : 'artifact' } });
    } catch (e: any) {
      if (get().convId !== id) return; // another chat was opened meanwhile
      localStorage.removeItem('cruz.lastConv');
      set({ conv: null, convId: null });
      if (!quiet) get().toast(`That chat couldn’t be opened: ${e.message}`, 'err');
    }
  },

  newChat(opts = {}) {
    localStorage.removeItem('cruz.lastConv');
    const d = get().draft;
    set({ conv: null, convId: null, live: null, contextPct: 0, view: { kind: 'chat' }, draft: { mode: 'chat', folder: null, projectId: null, webSearch: d.webSearch, ...opts }, panel: { ...get().panel, open: false, artifactKey: null, adhoc: null, file: null } });
    setTimeout(() => document.getElementById('composer')?.focus(), 30);
  },

  async refreshConv() {
    const id = get().convId;
    if (!id) return;
    const r = await api<{ conv: Conversation; contextPct: number }>(`/api/conversations/${id}`);
    if (get().convId === id) set({ conv: r.conv, contextPct: r.contextPct });
  },

  setView(v) {
    set({ view: v });
  },
  setPanel(p) {
    const next = { ...get().panel, ...p };
    if (p.width) localStorage.setItem('cruz.panelWidth', String(p.width));
    set({ panel: next });
  },
  toast(text, kind = 'info', action) {
    const id = ++toastSeq;
    set({ toasts: [...get().toasts, { id, text, kind, action }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), action ? 8000 : 4200);
  },
  setModal(m) {
    set({ modal: m });
  },
}));

/** Change the streaming replies; `live` follows the open conversation. */
function setLives(fn: (l: Record<string, Live>) => Record<string, Live>) {
  const st = useStore.getState();
  const lives = fn(st.lives);
  useStore.setState({ lives, live: st.convId ? (lives[st.convId] ?? null) : null });
}
const without = (l: Record<string, Live>, conv: string) => {
  const { [conv]: _, ...rest } = l;
  return rest;
};

/** Stop the reply in one conversation (the open one by default). */
export function stopConversation(conv?: string | null) {
  const id = conv ?? useStore.getState().convId;
  return api('/api/stop', id ? { conv: id } : {});
}

export function handleEvent(e: any) {
  if (installEvent(e) || tiinyEvent(e) || syncEvent(e)) return;
  const st = useStore.getState();
  const set = useStore.setState;
  switch (e.type) {
    case 'hello': {
      const list: any[] = e.runs ?? (e.run ? [e.run] : []);
      set({ server: e.state, previewToken: e.previewToken });
      openLinksInBrowser(!!e.state?.docker);
      setLives(() => Object.fromEntries(list.map((r) => [r.conv, { conv: r.conv, node: r.node, blocks: r.blocks ?? [], status: r.status }])));
      if (st.convId) void st.refreshConv().catch(() => {});
      break;
    }
    case 'state': {
      const { type, ...rest } = e;
      set({ server: rest });
      break;
    }
    case 'conv':
      if (e.conv.id === st.convId) set({ conv: e.conv });
      break;
    case 'ev': {
      setLives((l) => {
        let live = l[e.conv];
        if (!live || live.node !== e.node) live = { conv: e.conv, node: e.node, blocks: [], status: 'Thinking…' };
        const blocks = applyEvent(live.blocks.map((b) => ({ ...b })) as Block[], e.e);
        return { ...l, [e.conv]: { ...live, blocks } };
      });
      if (e.conv === st.convId && (e.e.type === 'diff' || (e.e.type === 'tool_result' && st.conv?.mode === 'project'))) set({ filesVersion: st.filesVersion + 1 });
      break;
    }
    case 'turn_start':
      setLives((l) => ({ ...l, [e.conv]: { conv: e.conv, node: e.node, blocks: e.blocks ?? [], status: e.status ?? 'Thinking…' } }));
      break;
    case 'status':
      setLives((l) => {
        const live = l[e.conv];
        if (live && (!e.node || live.node === e.node)) return { ...l, [e.conv]: { ...live, status: e.text } };
        if (e.node) return { ...l, [e.conv]: { conv: e.conv, node: e.node, blocks: [], status: e.text } };
        return l;
      });
      break;
    case 'app':
    case 'app_reload':
    case 'app_job':
      appEvent(e);
      break;
    case 'app_measure':
      void measureApp(e);
      break;
    case 'checkpoints':
      useStore.setState({ checkpointsTick: st.checkpointsTick + 1 });
      break;
    case 'model_check': {
      // the model check finished: say what it found (the badges update from the state)
      const name = String(e.key ?? '').split('/').slice(1).join('/').replace(/:latest$/, '');
      if (e.error) st.toast(`Couldn't check ${name}: ${e.error}`, 'err');
      else if (e.result) st.toast(`${name}: ${{ code: 'good for Code mode', limited: 'limited in Code mode (fine for chat)', chat: 'best for chat; Code mode needs a model that uses tools' }[e.result.verdict as 'code']}`, e.result.verdict === 'code' ? 'ok' : 'info');
      break;
    }
    case 'ai_deleted': {
      // Code mode: the AI deleted files this turn; they're held in Recently Deleted for 7 days
      const what = e.count === 1 ? `deleted ${e.label}` : `deleted ${e.count} files`;
      st.toast(`The AI ${what}. Kept in Recently Deleted for 7 days.`, 'info', {
        label: 'Undo',
        run: () =>
          void api<{ label: string; note?: string }>('/api/trash/restore', { id: e.id }).then(
            (r) => useStore.getState().toast(`Restored ${r.label}.${r.note ? ` ${r.note}` : ''}`, 'ok'),
            (x) => useStore.getState().toast(x.message, 'err'),
          ),
      });
      break;
    }
    case 'skill_suggestion':
      st.toast(`CruzCode has a skill suggestion for you: ${e.title}`, 'info', { label: 'See it', run: () => useStore.getState().setModal({ kind: 'settings', tab: 'skills' }) });
      break;
    case 'bench':
      set({ bench: e.running ?? null });
      if (e.finished) st.toast(`Benchmark: ${e.finished.model} passed ${e.finished.passed} of ${e.finished.total}`, 'ok');
      if (e.error) st.toast(`Benchmark failed: ${e.error}`, 'err');
      break;
    case 'bot_done': {
      const b = e as any;
      if (st.convId === b.conv) break;
      const show = { label: 'Open', run: () => void (b.conv ? useStore.getState().openConversation(b.conv) : useStore.getState().setView({ kind: 'bot', id: b.bot })) };
      if (b.error) st.toast(b.off ? `${b.name}: its schedule was turned off after three failed runs. ${b.error}` : `${b.name} couldn’t finish its scheduled run. ${b.error}`, 'err', show);
      else st.toast(`${b.name} finished its scheduled run`, 'ok', show);
      break;
    }
    case 'update':
      if (e.update?.version) void import('./lib/updates').then((m) => m.offerUpdate(e.update));
      break;
    case 'turn_end': {
      ended.set(e.conv, e.node as Node);
      const conv = st.conv;
      if (conv && conv.id === e.conv) {
        const nodes = { ...conv.nodes, [e.node.id]: e.node as Node };
        set({ conv: { ...conv, nodes }, contextPct: e.contextPct ?? st.contextPct });
      }
      setLives((l) => without(l, e.conv));
      if (e.conv === st.convId) set({ filesVersion: useStore.getState().filesVersion + 1 });
      break;
    }
  }
}

// ---------- helpers used across components ----------

export function branchPath(c: Conversation | null): Node[] {
  if (!c) return [];
  const out: Node[] = [];
  for (let n = c.current ? c.nodes[c.current] : undefined; n; n = n.parent ? c.nodes[n.parent] : undefined) out.unshift(n);
  return out;
}

export function siblings(c: Conversation, n: Node): Node[] {
  return Object.values(c.nodes)
    .filter((x) => x.parent === n.parent && x.role === n.role)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export const activeConn = (s: ServerState | null, profile?: string) => {
  if (!s) return undefined;
  const name = profile && s.profiles.some((p) => p.name === profile) ? profile : s.activeProfile;
  return { name, profile: s.profiles.find((p) => p.name === name), conn: s.conn[name] };
};

onSay((text, kind) => useStore.getState().toast(text, kind));
