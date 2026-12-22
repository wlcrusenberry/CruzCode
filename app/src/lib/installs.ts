// Questions about new software that come up while no reply is running (the preview needs something), and how the
// installs started in Settings are going.
import { create } from 'zustand';
import type { AskReq } from '@engine/blocks.ts';

export type InstallAsk = { id: string; req: AskReq };
export type Progress = { text?: string; busy: boolean; ok?: boolean; error?: string; version?: string };
export const useInstalls = create<{ asks: InstallAsk[]; progress: Record<string, Progress> }>(() => ({ asks: [], progress: {} }));

/** Engine events about software. True when it was one. */
export function installEvent(e: any): boolean {
  const { asks, progress } = useInstalls.getState();
  switch (e.type) {
    case 'hello': // a new connection: the engine sends the open questions again
      useInstalls.setState({ asks: [], progress: {} });
      return false;
    case 'install_ask':
      useInstalls.setState({ asks: [...asks.filter((a) => a.id !== e.id), { id: e.id, req: e.req }] });
      return true;
    case 'install_done':
      useInstalls.setState({ asks: asks.filter((a) => a.id !== e.id) });
      return true;
    case 'software':
      useInstalls.setState({ progress: { ...progress, [e.id]: e.done ? { busy: false, ok: !!e.ok, error: e.error, version: e.version } : { busy: true, text: e.text } } });
      return true;
  }
  return false;
}
