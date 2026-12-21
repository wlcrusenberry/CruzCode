// Choosing a folder when CruzCode runs in Docker: there is no system folder window, so this lists the folders in
// the shared projects folder (the one mounted into the container), and can make a new one.
import { useEffect, useState } from 'react';
import { ChevronRight, Folder, FolderPlus } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { Button, Modal } from './ui';

type Listing = { path: string; top: string; dirs: string[] };

/** The folder the user picked, or null. In the app this is the system's folder window. */
export async function pickFolder(o: { prompt: string }): Promise<{ path: string | null }> {
  const r = await api<{ path: string | null; browse?: string }>('/api/pick-folder', o);
  if (!r.browse) return { path: r.path };
  return new Promise((resolve) => useStore.getState().setModal({ kind: 'folders', prompt: o.prompt, done: (path: string | null) => resolve({ path }) }));
}

export function FolderPicker({ prompt, done }: { prompt: string; done: (p: string | null) => void }) {
  const [at, setAt] = useState<Listing | null>(null);
  const [err, setErr] = useState('');
  const [name, setName] = useState('');
  const go = (p: string) => api<Listing>(`/api/dirs?path=${encodeURIComponent(p)}`).then((r) => (setAt(r), setErr('')), (e) => setErr(e.message));
  useEffect(() => void go('.'), []);
  const finish = (p: string | null) => (useStore.getState().setModal(null), done(p));
  const rel = at ? at.path.slice(at.top.length).split('/').filter(Boolean) : [];
  const make = async () => {
    if (!at || !name.trim()) return;
    try {
      const r = await api<{ path: string }>('/api/mkdir', { parent: at.path, name: name.trim() });
      setName('');
      await go(r.path);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <Modal
      title={prompt}
      onClose={() => finish(null)}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={() => finish(null)}>
            Cancel
          </Button>
          <Button disabled={!at} onClick={() => at && finish(at.path)}>
            Use this folder
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-5 text-[13.5px]">
        <div className="flex flex-wrap items-center gap-1 text-fg-2">
          <button className="hover:text-fg hover:underline" onClick={() => at && go(at.top)}>
            {at?.top ?? 'Projects'}
          </button>
          {rel.map((d, i) => (
            <span key={i} className="flex items-center gap-1">
              <ChevronRight size={12} className="text-muted" />
              <button className="hover:text-fg hover:underline" onClick={() => at && go(`${at.top}/${rel.slice(0, i + 1).join('/')}`)}>
                {d}
              </button>
            </span>
          ))}
        </div>
        {err && <p className="text-err">{err}</p>}
        <div className="max-h-64 overflow-auto rounded-lg border border-line">
          {at && !at.dirs.length && <p className="px-3 py-3 text-muted">No folders here yet.</p>}
          {at?.dirs.map((d) => (
            <button key={d} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover" onClick={() => go(`${at.path}/${d}`)}>
              <Folder size={14} className="text-accent" /> {d}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <input className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 py-1.5 outline-none focus:border-accent" placeholder="New folder name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void make()} />
          <Button variant="outline" disabled={!name.trim()} onClick={() => void make()}>
            <FolderPlus size={14} /> New folder
          </Button>
        </div>
        <p className="text-[12px] text-muted">CruzCode is running in Docker, so it can use the folders you shared with it (the projects folder). To use another folder on your computer, add it to the docker run command.</p>
      </div>
    </Modal>
  );
}
