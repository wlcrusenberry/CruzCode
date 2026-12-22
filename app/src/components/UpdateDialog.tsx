// "A new version is available": what's new (the release notes), then Update or Later.
import { useState } from 'react';
import { Download, PartyPopper, ShieldCheck } from 'lucide-react';
import { Button, Modal, Spinner } from './ui';
import { Markdown } from './Markdown';
import { useStore } from '../store';
import { installUpdate, updateLater } from '../lib/updates';
import type { UpdateInfo } from '../lib/updates';

export function UpdateDialog({ update }: { update: UpdateInfo }) {
  const close = () => useStore.getState().setModal(null);
  const server = useStore((s) => s.server);
  const [state, setState] = useState<'ask' | 'installing' | 'restarting'>('ask');
  const [error, setError] = useState('');
  const current = update.current ?? server?.version;
  const later = () => {
    updateLater(update.version);
    close();
  };
  const [backupFailed, setBackupFailed] = useState(false);
  const go = async (withoutBackup = false) => {
    setError('');
    setState('installing');
    try {
      await installUpdate({ withoutBackup });
      setState('restarting');
    } catch (e: any) {
      setError(e?.message ?? String(e));
      setBackupFailed(/safety copy/.test(String(e?.message)));
      setState('ask');
    }
  };
  const busy = state !== 'ask';
  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <PartyPopper size={17} className="text-accent" /> CruzCode {update.version} is available
        </span>
      }
      onClose={busy ? () => {} : later}
      width={560}
      footer={
        busy ? undefined : (
          <>
            <Button variant="ghost" onClick={later}>
              Later
            </Button>
            {backupFailed && (
              <Button variant="outline" onClick={() => go(true)} title="Your data stays where it is either way; this only skips the extra copy">
                Update without a copy
              </Button>
            )}
            <Button variant="primary" onClick={() => go()}>
              <Download size={14} /> {error ? 'Try again' : 'Update'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3 p-5 text-[13.5px]">
        <p className="text-fg-2">
          {current && <>You have {current}. </>}Would you like to update now? CruzCode restarts by itself when it’s done.
        </p>
        <div className="flex gap-2.5 rounded-xl bg-ok/10 px-3.5 py-3">
          <ShieldCheck size={17} className="mt-0.5 shrink-0 text-ok" />
          <div>
            <div className="font-medium">Your data stays</div>
            <div className="text-[12.5px] text-fg-2">Chats, projects, bots, files, keys and settings are kept apart from the app, and the update doesn’t touch them. CruzCode also saves a safety copy first; you find it in Settings → Data.</div>
          </div>
        </div>
        <div>
          <div className="mb-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">What's new</div>
          <div className="max-h-[46vh] overflow-y-auto rounded-xl border border-line bg-bg-2 px-4 py-2 text-[13px]">
            {update.notes?.trim() ? <Markdown text={update.notes} /> : <p className="py-2 text-muted">This release has no notes.</p>}
          </div>
        </div>
        {busy && (
          <div className="flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2.5 text-fg" role="status">
            <Spinner />
            {state === 'installing' ? 'Saving a safety copy of your data, then downloading and installing… this can take a minute.' : 'Installed. Restarting CruzCode…'}
          </div>
        )}
        {error && (
          <p className="rounded-lg border border-err/40 bg-err/10 px-3 py-2 text-[13px] text-err" role="alert">
            The update couldn't be installed: {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
