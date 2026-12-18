// App state: what the engine reports, the open conversation, the turn streaming in, and window layout.
import { create } from 'zustand';
import { api, connectEvents } from './api';
import { applyEvent } from '@engine/blocks.ts';
import type { Block, Conversation, ServerState, Node } from './types';
import type { Artifact } from './lib/artifacts';

export type View = { kind: 'chat' } | { kind: 'projects' } | { kind: 'project'; id: string };
export type PanelTab = 'artifact' | 'files' | 'preview' | 'git';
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
  live: Live | null;
  /** Draft settings for the next new chat. */
  draft: { mode: 'chat' | 'project'; folder: string | null; projectId: string | null; webSearch: boolean; model?: string; profile?: string };
  panel: { open: boolean; tab: PanelTab; artifactKey: string | null; adhoc: Artifact | null; file: string | null; width: number };
  sidebarOpen: boolean;
  modal: null | { kind: 'settings'; tab?: string } | { kind: 'search' } | { kind: 'shortcuts' } | { kind: 'package' } | { kind: 'newProject' };
  toasts: Toast[];
  filesVersion: number;
  // actions
  init(): void;
  openConversation(id: string | null): Promise<void>;
  newChat(opts?: Partial<S['draft']>): void;
  refreshConv(): Promise<void>;
  setView(v: View): void;
  setPanel(p: Partial<S['panel']>): void;
  toast(text: string, kind?: Toast['kind'], action?: Toast['action']): void;
  setModal(m: S['modal']): void;
};

let toastSeq = 0;

export const useStore = create<S>((set, get) => ({
  connected: false,
  server: null,
  previewToken: '',
  view: { kind: 'chat' },
  conv: null,
  convId: null,
  contextPct: 0,
  live: null,
  draft: { mode: 'chat', folder: null, projectId: null, webSearch: false },
  panel: { open: false, tab: 'artifact', artifactKey: null, adhoc: null, file: null, width: Number(localStorage.getItem('cruz.panelWidth')) || 560 },
  sidebarOpen: localStorage.getItem('cruz.sidebar') !== '0',
  modal: null,
  toasts: [],
  filesVersion: 0,

  init() {
    connectEvents(
      (e) => handleEvent(e),
      (ok) => set({ connected: ok }),
    );
    const last = localStorage.getItem('cruz.lastConv');
    if (last) void get().openConversation(last).catch(() => {});
  },

  async openConversation(id) {
    if (!id) {
      set({ conv: null, convId: null, contextPct: 0 });
      return;
    }
    set({ convId: id, view: { kind: 'chat' } });
    try {
      const r = await api<{ conv: Conversation; contextPct: number }>(`/api/conversations/${id}`);
      if (get().convId !== id) return;
      localStorage.setItem('cruz.lastConv', id);
      const p = get().panel;
      set({ conv: r.conv, contextPct: r.contextPct, panel: { ...p, artifactKey: null, adhoc: null, file: null, open: r.conv.mode === 'project' ? p.open : false, tab: r.conv.mode === 'project' ? 'files' : 'artifact' } });
    } catch {
      localStorage.removeItem('cruz.lastConv');
      set({ conv: null, convId: null });
    }
  },

  newChat(opts = {}) {
    localStorage.removeItem('cruz.lastConv');
    const d = get().draft;
    set({ conv: null, convId: null, contextPct: 0, view: { kind: 'chat' }, draft: { mode: 'chat', folder: null, projectId: null, webSearch: d.webSearch, ...opts }, panel: { ...get().panel, open: false, artifactKey: null, adhoc: null, file: null } });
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

function handleEvent(e: any) {
  const st = useStore.getState();
  const set = useStore.setState;
  switch (e.type) {
    case 'hello':
      set({ server: e.state, previewToken: e.previewToken, live: e.run ? { conv: e.run.conv, node: e.run.node, blocks: e.run.blocks, status: e.run.status } : null });
      if (st.convId) void st.refreshConv().catch(() => {});
      break;
    case 'state': {
      const { type, ...rest } = e;
      set({ server: rest });
      break;
    }
    case 'conv':
      if (e.conv.id === st.convId) set({ conv: e.conv });
      break;
    case 'ev': {
      let live = st.live;
      if (!live || live.node !== e.node) live = { conv: e.conv, node: e.node, blocks: [], status: 'Thinking…' };
      const blocks = applyEvent(live.blocks.map((b) => ({ ...b })) as Block[], e.e);
      const next: Live = { ...live, blocks };
      set({ live: next });
      if (e.e.type === 'diff' || (e.e.type === 'tool_result' && st.conv?.mode === 'project')) set({ filesVersion: st.filesVersion + 1 });
      break;
    }
    case 'turn_start':
      set({ live: { conv: e.conv, node: e.node, blocks: e.blocks ?? [], status: e.status ?? 'Thinking…' } });
      break;
    case 'status':
      if (st.live && st.live.conv === e.conv) set({ live: { ...st.live, status: e.text } });
      else if (e.node) set({ live: { conv: e.conv, node: e.node, blocks: [], status: e.text } });
      break;
    case 'turn_end': {
      const conv = st.conv;
      if (conv && conv.id === e.conv) {
        const nodes = { ...conv.nodes, [e.node.id]: e.node as Node };
        set({ conv: { ...conv, nodes }, contextPct: e.contextPct ?? st.contextPct });
      }
      set({ live: null, filesVersion: useStore.getState().filesVersion + 1 });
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
