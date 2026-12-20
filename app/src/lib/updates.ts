// Checking for and installing new versions of Cruz-Vibe (signed bundles from the update feed set in Settings).
import { api } from '../api';
import { useStore } from '../store';

export type UpdateInfo = { version: string; current?: string; notes?: string | null; date?: string | null };
export type UpdateCheck = { configured: boolean; update?: UpdateInfo | null; current?: string; error?: string; appOnly?: boolean };

export async function installUpdate(u: UpdateInfo) {
  const st = useStore.getState();
  st.toast(`Downloading Cruz-Vibe ${u.version}…`, 'info');
  try {
    await api('/api/update/install', {});
    st.toast(`Cruz-Vibe ${u.version} is installed. Restarting…`, 'ok');
  } catch (e: any) {
    st.toast(`The update could not be installed: ${e.message}`, 'err');
  }
}

/** Offer an update the engine found. */
export function offerUpdate(u: UpdateInfo) {
  useStore.getState().toast(`Cruz-Vibe ${u.version} is available.`, 'info', { label: 'Install and restart', run: () => void installUpdate(u) });
}

/** Help → Check for Updates. */
export async function checkForUpdates(): Promise<UpdateCheck> {
  const st = useStore.getState();
  let r: UpdateCheck;
  try {
    r = await api<UpdateCheck>('/api/update');
  } catch (e: any) {
    st.toast(e.message, 'err');
    return { configured: false, error: e.message };
  }
  if (!r.configured) {
    st.toast('Set an update feed in Settings → About to get new versions.', 'info', { label: 'Open Settings', run: () => st.setModal({ kind: 'settings', tab: 'about' }) });
  } else if (r.error) st.toast(`Could not check for updates: ${r.error}`, 'err');
  else if (r.update) offerUpdate(r.update);
  else st.toast(`Cruz-Vibe ${r.current} is the latest version.`, 'ok');
  return r;
}
