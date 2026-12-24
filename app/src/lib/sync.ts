// Sync with the user's other computer: what the window knows about it, and how a running sync is going.
import { create } from 'zustand';
import { api } from '../api';
import { useStore } from '../store';
import { sure } from '../components/Ask';

export type SyncResult = { at: number; ms: number; got: number; sent: number; merged: number; removedHere: number; removedThere: number; files: number; bytes: number; skipped: string[]; by: 'here' | 'there' };
export type SyncPair = { id: string; name: string; version: string; addresses: string[]; created: number; auto: boolean; last?: SyncResult; problem?: { at: number; code: string; text: string }; speed?: number };
export type SyncProgress = { pair: string; phase: 'connecting' | 'comparing' | 'backup' | 'items' | 'files' | 'finishing'; done: number; total: number; bytes: number; totalBytes: number; by: 'here' | 'there' };
export type Tailscale = { installed: boolean; state: 'missing' | 'signin' | 'off' | 'connected'; address?: string; peers: { name: string; os: string; address: string; online: boolean }[]; canInstall: boolean };
export type SyncInfo = {
  unavailable: string; name: string; version: string; appName: string; notice: number; error: string; port: number; addresses: string[];
  offer: { code: string; expires: number } | null; tailscale: Tailscale | null; platform: string; installing: { pct: number } | null;
  pairs: SyncPair[]; kept: { at: number; what: string; text: string; from: string }[]; progress: SyncProgress | null;
  here: { chats: number; projects: number; bots: number; files: number; bytes: number };
};
export type SyncPreview = { name: string; first: boolean; get: number; put: number; merge: number; dropHere: number; dropThere: number; chatsHere: number; chatsThere: number; skipped: string[]; bytes: number; speed: number; seconds: number; many: number };

export const useSync = create<{ info: SyncInfo | null; progress: SyncProgress | null }>(() => ({ info: null, progress: null }));
export const takeSync = (info: SyncInfo) => (useSync.setState({ info, progress: info.progress }), info);
export const loadSync = () => api<SyncInfo>('/api/sync').then(takeSync);

/** Engine events about syncing. True when it was one. */
export function syncEvent(e: any): boolean {
  if (e.type === 'hello') {
    if (!useStore.getState().remote) void loadSync().catch(() => {}); // the sidebar shows a Sync button once there is a pair
    return false;
  }
  if (e.type === 'sync') return void loadSync().catch(() => {}), true;
  if (e.type === 'sync_progress') return useSync.setState({ progress: e.progress }), true;
  return false;
}

const some = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** "3 received, 1 sent, 1 combined" for a finished sync. */
export function resultLine(r: SyncResult): string {
  const l = [r.got && `${r.got} received`, r.sent && `${r.sent} sent`, r.merged && `${r.merged} combined`, r.files && some(r.files, 'file'), (r.removedHere || r.removedThere) && `${r.removedHere + r.removedThere} moved to Recently Deleted`].filter(Boolean);
  return l.length ? l.join(', ') : 'Everything was already the same';
}
export function took(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} second${Math.round(seconds) <= 1 ? '' : 's'}`;
  const m = Math.round(seconds / 60);
  return m < 90 ? `${m} minutes` : `${(m / 60).toFixed(1)} hours`;
}
export function phaseLine(p: SyncProgress): string {
  const mb = (n: number) => `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  if (p.phase === 'connecting') return 'Connecting…';
  if (p.phase === 'comparing') return p.by === 'there' ? 'The other computer is syncing…' : 'Comparing…';
  if (p.phase === 'backup') return 'Making a safety copy first…';
  if (p.phase === 'items') return p.total ? `Chats and projects: ${p.done} of ${p.total}` : 'Receiving chats and projects…';
  if (p.phase === 'files') return p.totalBytes ? `Files: ${mb(p.bytes)} of ${mb(p.totalBytes)}` : `Files: ${mb(p.bytes)}`;
  return 'Finishing…';
}

/** Sync now, saying how it went. Many deletions at once are asked about first. */
export async function syncNow(pair: string, okDeletes = false): Promise<boolean> {
  const toast = useStore.getState().toast;
  try {
    const { result } = await api<{ result: SyncResult }>('/api/sync/now', { pair, okDeletes });
    toast(`Synced. ${resultLine(result)}.`, 'ok');
    return true;
  } catch (e: any) {
    if (e.data?.code === 'deletes' && (await sure(e.message, 'Sync and move them'))) return syncNow(pair, true);
    if (e.data?.code !== 'deletes' && e.data?.code !== 'stopped') toast(e.message, 'err');
    return false;
  }
}
