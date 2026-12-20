// Recently Deleted: what the user deletes is kept 7 days, restorable, then erased for good by the engine.
import { api } from '../api';
import { useStore } from '../store';

export const HOLD_DAYS = 7;
/** Added to delete confirmations. */
export const HOLD_NOTE = `You can restore it from Recently Deleted for ${HOLD_DAYS} days.`;

export type RestoreResult = { ok: boolean; kind: string; label: string; convId?: string; projectId?: string; note?: string };

/** Put something back from Recently Deleted. `open`: show a restored chat or project right away. */
export async function restoreItem(id: string, o: { open?: boolean } = {}): Promise<RestoreResult | null> {
  const st = useStore.getState();
  try {
    const r = await api<RestoreResult>('/api/trash/restore', { id });
    const go = r.convId ? () => void st.openConversation(r.convId!) : r.projectId ? () => st.setView({ kind: 'project', id: r.projectId! }) : null;
    if (o.open && go) go();
    st.toast(`Restored “${r.label}”.${r.note ? ` ${r.note}` : ''}`, 'ok', !o.open && go ? { label: 'Open', run: go } : undefined);
    return r;
  } catch (e: any) {
    st.toast(e.message, 'err');
    return null;
  }
}

/** After a delete: say it's recoverable, with Undo. `reopen`: Undo also shows the chat/project again. */
export function deletedToast(what: string, trashed: string | null | undefined, o: { reopen?: boolean; after?: () => void } = {}) {
  if (!trashed) return;
  useStore.getState().toast(`${what} moved to Recently Deleted for ${HOLD_DAYS} days.`, 'info', {
    label: 'Undo',
    run: () => void restoreItem(trashed, { open: o.reopen }).then((r) => r && o.after?.()),
  });
}
