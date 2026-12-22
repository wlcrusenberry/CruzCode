// Checking for and installing new versions of CruzCode: signed update files published with each GitHub release
// (or your own feed, set in Settings → About). The app installs only files signed with the release key.
import { api } from '../api';
import { useStore } from '../store';

export type UpdateInfo = { version: string; current?: string; notes?: string | null; date?: string | null };
export type UpdateCheck = { configured: boolean; update?: UpdateInfo | null; current?: string; error?: string; appOnly?: boolean };

const LATER = 'cruz.updateLater';
let waiting: (() => void) | null = null;

/** Downloads and installs the update; the app restarts by itself when it's done. Throws on failure. */
export async function installUpdate(o: { withoutBackup?: boolean } = {}): Promise<void> {
  await api('/api/update/install', o);
}

/** Show the "new version" window. Automatic checks stay quiet about a version you chose Later for, until next start;
 *  a reply in progress gets a small notice instead, so nothing interrupts it. */
export function offerUpdate(u: UpdateInfo, o: { asked?: boolean } = {}) {
  const st = useStore.getState();
  if (st.remote) return; // phones and tablets: the computer updates the app
  if (st.server?.docker) {
    // Docker: the image is updated from outside, with docker pull
    const cmd = `docker pull ${st.server.docker.image}:latest`;
    if (o.asked || sessionStorage.getItem(LATER) !== u.version)
      st.toast(`CruzCode ${u.version} is available. Update the container with: ${cmd}, then start it again.`, 'info', { label: 'Copy command', run: () => void navigator.clipboard?.writeText(cmd) });
    updateLater(u.version);
    return;
  }
  if (!o.asked && sessionStorage.getItem(LATER) === u.version) return;
  const show = () => useStore.getState().setModal({ kind: 'update', update: u });
  // never over another window, the tour or a reply being written: a small notice now, the question as soon as they're done
  const busy = () => {
    const s = useStore.getState();
    return !!s.modal || !!s.tour || Object.keys(s.lives ?? {}).length > 0;
  };
  if (!o.asked && busy()) {
    if (waiting) return;
    st.toast(`CruzCode ${u.version} is available.`, 'info', { label: "See what's new", run: show });
    waiting = useStore.subscribe(() => {
      if (busy()) return;
      waiting?.();
      waiting = null;
      if (sessionStorage.getItem(LATER) !== u.version) setTimeout(() => !busy() && show(), 400);
    });
    return;
  }
  show();
}

/** "Later": don't ask again about this version until CruzCode starts again. */
export function updateLater(version: string) {
  sessionStorage.setItem(LATER, version);
}

/** Help → Check for Updates, and Settings → About. */
export async function checkForUpdates(): Promise<UpdateCheck> {
  const st = useStore.getState();
  let r: UpdateCheck;
  try {
    r = await api<UpdateCheck>('/api/update');
  } catch (e: any) {
    st.toast(e.message, 'err');
    return { configured: false, error: e.message };
  }
  if (r.error) st.toast(`Couldn't check for updates: ${r.error}`, 'err');
  else if (r.update) offerUpdate(r.update, { asked: true });
  else st.toast(`CruzCode ${r.current} is the latest version.`, 'ok');
  return r;
}
