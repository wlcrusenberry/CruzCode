// Chat → Code mode in one click. Chat mode can't run anything; Code mode works in a folder and can install, build
// and run. These move a chat across (making it a folder of its own when it has none) and redo the request there.
import { api } from '../api';
import { useStore } from '../store';

/** A request that needs to run something on this computer. */
const NEEDS_RUN =
  /\b(install|uninstall|compile|build|rebuild|run|execute|launch|deploy|package|bundle|set ?up|scaffold|npm|npx|pnpm|yarn|pip3?|brew|cargo|go (build|run)|make(file)?|xcodebuild|tauri|electron|pyinstaller|dmg|\.?exe|msi|installer|setup\.exe|app bundle|run (the )?tests?|unit tests?|on my (mac|pc|computer|machine)|in (the )?terminal)\b/i;
/** The reply says it can't do it here and points to Code / Project mode. */
const POINTS_TO_CODE = /\b(code mode|project mode|do it in code mode|switch (this chat )?to code)\b/i;

/** Should a chat reply offer "Do it in Code mode"? */
export function offersCode(userText: string, replyText: string): boolean {
  return POINTS_TO_CODE.test(replyText) || NEEDS_RUN.test(userText);
}

const short = (f: string) => f.split(/[\\/]/).filter(Boolean).pop() ?? f;

/** Switch a saved chat to Code mode; with rerun, answer its last message again there. */
export async function chatToCode(convId: string, rerun: boolean): Promise<string | null> {
  const st = useStore.getState();
  try {
    const r = await api<{ folder: string; created: boolean }>(`/api/conversations/${convId}/to-code`, { rerun });
    st.toast(`${rerun ? 'Doing it in Code mode' : 'Switched to Code mode'} in ${r.created ? 'a new folder, ' : ''}“${short(r.folder)}”. Change the folder with the folder button by the message box.`, 'ok');
    return r.folder;
  } catch (e: any) {
    st.toast(e.message, 'err');
    return null;
  }
}

/** The Code button: an existing folder if the chat has one, else a new one (no file dialog). */
export async function enterCode(conv: { id: string; folder?: string | null; title?: string } | null): Promise<void> {
  const st = useStore.getState();
  if (conv) {
    await chatToCode(conv.id, false);
    return;
  }
  // a new chat in a project: it works in the project's folder (made on the first message if the project has none)
  if (st.draft.projectId) {
    const proj = st.server?.projects.find((p) => p.id === st.draft.projectId);
    useStore.setState({ draft: { ...st.draft, mode: 'project', folder: proj?.folder ?? null } as any });
    return;
  }
  // a new chat that hasn't been sent yet: give the draft a folder
  try {
    const r = await api<{ folder: string }>('/api/project-folder', { name: 'project' });
    useStore.setState({ draft: { ...st.draft, mode: 'project', folder: r.folder } as any });
    st.toast(`Code mode, in the new folder “${short(r.folder)}”. Change it with the folder button.`, 'ok');
  } catch (e: any) {
    st.toast(e.message, 'err');
  }
}
