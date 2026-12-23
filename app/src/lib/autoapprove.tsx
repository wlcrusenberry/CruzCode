// Auto-approve (permission mode "yolo") in Code mode: CruzCode writes, deletes and runs commands without asking,
// so it can work while you're away. Turning it on always goes through this notice.
import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { Button, Modal } from '../components/ui';
import type { PermissionMode } from '../types';

let open: ((resolve: (ok: boolean) => void) => void) | null = null;

/** Tell the engine which wording was agreed to: without that it won't let anything run unattended. */
const recordAgreement = () => api('/api/auto-approve', { agree: useStore.getState().server?.autoApprove?.notice ?? 0 }).catch(() => {});

/** Shows the notice; resolves true only when the user ticks the box and clicks Turn on. */
export function confirmAutoApprove(): Promise<boolean> {
  if (useStore.getState().server?.rules?.noAutoApprove) {
    useStore.getState().toast('An admin turned off Auto-approve in this app.', 'info');
    return Promise.resolve(false);
  }
  return new Promise((resolve) => (open ? open(resolve) : resolve(false)));
}

const prevKey = (id: string) => `cruz.prevMode.${id}`;

/** Switch a conversation's Auto-approve on (after the notice) or off (back to the mode it had before). */
export async function setAutoApprove(conv: { id: string; permissionMode?: PermissionMode }, on: boolean, update?: (patch: any) => Promise<any>): Promise<boolean> {
  const save = update ?? ((patch: any) => api(`/api/conversations/${conv.id}/update`, patch));
  if (on) {
    if (!(await confirmAutoApprove())) return false;
    const was = conv.permissionMode ?? 'default';
    if (was !== 'yolo') localStorage.setItem(prevKey(conv.id), was);
    await save({ permissionMode: 'yolo' });
    return true;
  }
  const back = (localStorage.getItem(prevKey(conv.id)) as PermissionMode | null) ?? 'default';
  localStorage.removeItem(prevKey(conv.id));
  await save({ permissionMode: back === 'yolo' ? 'default' : back });
  return true;
}

/** Mounted once (in App): the notice itself. */
export function AutoApproveHost() {
  const [pending, setPending] = useState<((ok: boolean) => void) | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [reask, setReask] = useState(false);
  // Auto-approve is on somewhere, but agreed to an older wording of this notice (or none): ask again.
  // Until they agree, the engine holds those chats back to asking first; declining turns it off.
  const needsAgreement = useStore((s) => !!s.server?.autoApprove?.needsAgreement);
  useEffect(() => {
    if (!needsAgreement || pending) return;
    setAgreed(false);
    setReask(true);
    setPending(() => (ok: boolean) => void api('/api/auto-approve', ok ? { agree: useStore.getState().server?.autoApprove?.notice ?? 0 } : { off: true }).catch(() => {}));
  }, [needsAgreement]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    open = (resolve) => {
      setAgreed(false);
      setReask(false);
      // recorded before the caller saves Auto-approve, so the engine never sees it chosen but not agreed
      setPending(() => async (ok: boolean) => {
        if (ok) await recordAgreement();
        resolve(ok);
      });
    };
    return () => {
      open = null;
    };
  }, []);
  if (!pending) return null;
  const done = (ok: boolean) => {
    pending(ok);
    setPending(null);
  };
  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <ShieldAlert size={17} className="text-err" /> {reask ? 'The Auto-approve notice has changed' : 'Turn on Auto-approve?'}
        </span>
      }
      onClose={() => done(false)}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={() => done(false)}>
            {reask ? 'Turn off Auto-approve' : 'Cancel'}
          </Button>
          <Button variant="danger" disabled={!agreed} onClick={() => done(true)}>
            {reask ? 'Keep Auto-approve on' : 'Turn on Auto-approve'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-5 text-[13.5px] text-fg-2">
        {reask && (
          <p className="rounded-lg border border-err/40 bg-err/5 px-3 py-2 text-fg">
            Auto-approve is on, but this notice has been updated since you agreed to it. Until you read it and agree again, CruzCode asks you before making changes or running commands. Closing this window turns Auto-approve off.
          </p>
        )}
        <p>With Auto-approve on, CruzCode works in this chat without asking you first, so you can start a task and walk away:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>It writes, changes and deletes files, and runs any command: installing software, building, starting programs, using the network, committing and pushing with Git.</li>
          <li>When it would normally ask you a question, it decides by itself and tells you what it chose at the end.</li>
          <li>A model can misunderstand or make mistakes, and commands can reach outside the project folder. Your other files, accounts and systems can be affected.</li>
          <li>
            Web pages, files, documents and tool results it reads can contain hidden instructions written to trick an AI. While Auto-approve is on, nobody checks its actions first, so such instructions could make it run harmful commands, change or delete files, or send your data elsewhere.
          </li>
          <li>Inside the project folder, CruzCode saves a checkpoint after every reply, so you can put the files back as they were, and deleted files are kept in Recently Deleted for 7 days. Anything outside the folder (installed software, other files, a Git push, messages sent, database changes) can't be undone by CruzCode.</li>
          <li>Your computer is kept awake while it works. Deny rules in your settings still apply, and you can press Stop at any time.</li>
        </ul>
        <p>Use it with models and projects you trust, and keep backups (for example, commit to Git first).</p>
        <label className="flex cursor-pointer items-start gap-2 pt-1 text-fg">
          <input type="checkbox" className="mt-0.5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I understand that CruzCode will make changes and run commands on my computer without asking me, including because of instructions hidden in what it reads, and I accept the risk and responsibility for what it does.</span>
        </label>
      </div>
    </Modal>
  );
}
