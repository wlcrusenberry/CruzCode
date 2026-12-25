// What the engine says about the app being built in the open chat: its preview, last check, data and publishing.
import { create } from 'zustand';
import { api } from '../api';
import { useStore } from '../store';
import type { Conversation } from '../types';

export type Finding = { id: string; level: 'block' | 'warn' | 'todo'; store: string; title: string; detail: string; who: 'cruz' | 'you' | 'store'; rule?: { name: string; url: string }; open?: string; done?: boolean };
export type CheckReport = { kind: 'web' | 'mobile'; version: string; at: number; rulesDate: string; findings: Finding[]; checked: number; verdict: string };
export type DesignReport = { at: number; sizes: string[]; problems: { kind: string; title: string; sizes: string[]; bad: number; what: string; text: string }[]; repaired: string[] };
export type Job = { id: number; kind: string; title: string; status: 'running' | 'done' | 'failed'; log: string[]; url?: string; error?: string; note?: string };
export type AppInfo = {
  root: string;
  app: { kind: 'web' | 'mobile' | null; phase: 'off' | 'setup' | 'starting' | 'ready' | 'error'; message: string; port: number; phone: { url: string } | null; problem: { kind: 'compile' | 'runtime' | 'blank'; message: string; at: number } | null; declined?: boolean };
  report: CheckReport | null;
  design?: DesignReport | null;
  canUndo?: boolean;
  job: Job | null;
  data: boolean;
  details: { name?: string; id?: string; version?: string; privacyPolicyUrl?: string; accountDeletionUrl?: string; supportUrl?: string; usesEncryption?: boolean } | null;
  published: Record<string, { name: string; account?: string; url: string; at: number }>;
  store: Record<string, any>;
};

type S = { conv: string | null; info: AppInfo | null; reload: number };
export const useApp = create<S>(() => ({ conv: null, info: null, reload: 0 }));

export const isBuild = (c: Conversation | null | undefined) => !!c && c.mode === 'project' && (c.build === 'web' || c.build === 'mobile');

/** Ask the engine to do something with the app in the open chat; answers that carry its state update the panels. */
export async function appCall<T = any>(action: string, body: any = {}): Promise<T> {
  const id = useStore.getState().convId;
  const r = await api<any>(`/api/app/${id}/${action}`, body);
  if (r?.app && useStore.getState().convId === id) useApp.setState({ conv: id, info: r });
  return r;
}
/** The same, with a failure shown as a message instead of thrown. */
export const tryCall = (action: string, body: any = {}) => appCall(action, body).catch((e) => (useStore.getState().toast(e.message, 'err'), null));

let timer: any;
export function refreshApp(now = false) {
  clearTimeout(timer);
  timer = setTimeout(() => isBuild(useStore.getState().conv) && void appCall('state').catch(() => {}), now ? 0 : 120);
}
export function appEvent(e: any) {
  const info = useApp.getState().info;
  if (e.type === 'app_reload') {
    if (info?.root === e.root) useApp.setState((s) => ({ reload: s.reload + 1 }));
  } else if (e.type === 'app_job') {
    if (info?.root === e.root) useApp.setState({ info: { ...info!, job: e.job } });
    if (e.job.status === 'done' && info?.root === e.root) refreshApp();
  } else refreshApp();
}

/** Send a message in the open chat, as if typed. */
export async function ask(text: string) {
  const st = useStore.getState();
  try {
    await api('/api/send', { conv: st.convId, text });
  } catch (e: any) {
    st.toast(e.message, 'err');
  }
}

/** Start a new app from a plan (or an empty one, when there's no text to send). */
export async function startApp(build: 'web' | 'mobile' | 'code' | 'chat', name: string, text: string) {
  const st = useStore.getState();
  const d = st.draft as any;
  const src = st.conv;
  const mode = build === 'chat' ? 'chat' : 'project';
  try {
    let folder: string | undefined;
    if (build === 'code') folder = (await api<{ folder: string }>('/api/project-folder', { name })).folder;
    const r = await api<{ conv: string }>('/api/send', { text, attachments: [], mode, folder, ...(build === 'web' || build === 'mobile' ? { build, appName: name } : {}), profile: src?.profile ?? d.profile, model: src?.model ?? d.model, projectId: src?.projectId ?? undefined });
    await st.openConversation(r.conv);
  } catch (e: any) {
    st.toast(e.message, 'err');
  }
}

/** The plan block the model writes in "Discuss your idea". */
export type Plan = { mode: 'web' | 'mobile' | 'code' | 'chat'; name: string; body: string; done: boolean };
export function splitPlan(text: string): { before: string; plan: Plan | null; after: string } {
  const m = text.match(/<plan\b([^>]*)>([\s\S]*?)(<\/plan>|$)/);
  if (!m) return { before: text.replace(/<plan[^>]*$/, ''), plan: null, after: '' };
  const at = (n: string) => m[1].match(new RegExp(`${n}\\s*=\\s*["']([^"']*)["']`))?.[1] ?? '';
  const mode = at('mode').toLowerCase();
  return {
    before: text.slice(0, m.index),
    plan: { mode: (['web', 'mobile', 'code', 'chat'].includes(mode) ? mode : 'web') as Plan['mode'], name: at('name').slice(0, 30) || 'My app', body: m[2].trim(), done: !!m[3] },
    after: m[3] ? text.slice(m.index! + m[0].length) : '',
  };
}
