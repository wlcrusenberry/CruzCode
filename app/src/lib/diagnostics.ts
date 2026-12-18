// Help → Export Diagnostics: the engine writes a troubleshooting report (no secrets) where the user chooses.
import { api } from '../api';
import { useStore } from '../store';

export async function exportDiagnostics() {
  const st = useStore.getState();
  try {
    const r = await api('/api/diagnostics', {});
    if (r.path) st.toast(`Diagnostics saved to ${r.path}`, 'ok');
  } catch (e: any) {
    st.toast(e.message, 'err');
  }
}
