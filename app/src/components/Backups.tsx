// Settings → Data → Safety copies: the copies of your data CruzCode makes before every update (or when you ask),
// and putting one back.
import { useEffect, useState } from 'react';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { Button, Modal } from './ui';

type Backup = { id: string; at: number; version: string; reason: 'update' | 'manual' | 'before-restore' | 'before-sync'; bytes: number; files: number };

const size = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`);
const why = { update: 'Before updating', manual: 'Made by you', 'before-restore': 'Before putting a copy back', 'before-sync': 'Before the first sync' } as const;

export function SafetyCopies() {
  const toast = useStore((s) => s.toast);
  const [list, setList] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Backup | null>(null);
  const load = () => api<{ backups: Backup[] }>('/api/backups').then((r) => setList(r.backups), (e) => toast(e.message, 'err'));
  useEffect(() => void load(), []);
  const make = async () => {
    setBusy(true);
    try {
      const r = await api<{ backup: Backup }>('/api/backups', {});
      toast(`Safety copy saved (${r.backup.files} files).`, 'ok');
      await load();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  const restore = async (b: Backup) => {
    setBusy(true);
    try {
      const r = await api<{ restarting: boolean }>('/api/backups/restore', { id: b.id });
      setAsk(null);
      toast(r.restarting ? 'Copy put back. CruzCode is restarting…' : 'Copy put back.', 'ok');
      if (!r.restarting) setTimeout(() => location.reload(), 900); // in a browser (Docker): show it fresh
    } catch (e: any) {
      toast(e.message, 'err');
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <h3 className="flex items-center gap-2 pt-3 text-[14px] font-semibold">
        <ShieldCheck size={15} className="text-ok" /> Safety copies
      </h3>
      <p className="text-[13px] text-fg-2">
        Updates never change your chats, projects or settings: they're kept apart from the app. As extra protection, CruzCode saves a copy of them before every update and keeps the last 5. Copies leave out project checkpoints, Recently Deleted and logs.
      </p>
      <div className="rounded-xl border border-line">
        {list === null && <p className="px-3 py-2.5 text-[13px] text-muted">Loading…</p>}
        {list?.length === 0 && <p className="px-3 py-2.5 text-[13px] text-muted">No copies yet. One is made before the next update.</p>}
        {list?.map((b) => (
          <div key={b.id} className="flex items-center gap-3 border-b border-line px-3 py-2 last:border-0">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] text-fg">{new Date(b.at).toLocaleString()}</div>
              <div className="text-[11.5px] text-muted">
                {why[b.reason]} · version {b.version} · {b.files} files · {size(b.bytes)}
              </div>
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsk(b)}>
              <RotateCcw size={13} /> Put back
            </Button>
          </div>
        ))}
      </div>
      <Button variant="outline" disabled={busy} onClick={() => void make()}>
        Make a copy now
      </Button>
      {ask && (
        <Modal
          title="Put this copy back?"
          onClose={() => !busy && setAsk(null)}
          width={480}
          footer={
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setAsk(null)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void restore(ask)}>
                Put it back
              </Button>
            </>
          }
        >
          <div className="space-y-2 p-5 text-[13.5px] text-fg-2">
            <p>
              Your chats, projects, settings and skills go back to how they were on <b className="font-medium text-fg">{new Date(ask.at).toLocaleString()}</b> (version {ask.version}). Anything newer is replaced.
            </p>
            <p>CruzCode first saves a copy of how things are now, so you can come back to it, then reloads.</p>
            <p className="text-[12.5px] text-muted">Your project folders themselves aren't changed; use Checkpoints for those.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
