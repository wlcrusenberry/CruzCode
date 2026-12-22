// Help → Report a Problem / Suggest a Feature / Message the Developer. The user writes it here, sees and can edit
// everything that's included, and Send delivers it privately to the developer's email through a form service
// (engine/feedback.ts). If sending fails, the text stays here, and Copy keeps it.
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Bug, Copy, Lightbulb, MessageCircle, Send } from 'lucide-react';
import { FEEDBACK_FORM, FEEDBACK_SERVICE, feedbackProblem, feedbackText, type FeedbackKind } from '@engine/feedback.ts';
import { api } from '../api';
import { useStore } from '../store';
import { Button, Modal, copyText } from './ui';
import { exportDiagnostics } from '../lib/diagnostics';

/** On when there's a form to send to; without one the buttons and menu items are greyed out. */
export const FEEDBACK_ON: boolean = FEEDBACK_FORM !== '';
export type { FeedbackKind };

const KINDS: Record<FeedbackKind, { tab: string; icon: any; first: string; firstHint: string; second: string; secondHint: string; withSystem: boolean }> = {
  problem: { tab: 'Report a problem', icon: Bug, first: 'What happened?', firstHint: 'What you did, and what went wrong. An exact error message helps a lot.', second: 'What did you expect?', secondHint: 'Optional', withSystem: true },
  idea: { tab: 'Suggest a feature', icon: Lightbulb, first: 'What would you like it to do?', firstHint: 'A new feature, or a change to how something works.', second: 'How would it help you?', secondHint: 'Optional: what you are trying to get done', withSystem: false },
  message: { tab: 'Message the developer', icon: MessageCircle, first: 'Your message', firstHint: 'A question, thanks, or anything else.', second: '', secondHint: '', withSystem: false },
};
const box = 'mt-1 w-full rounded-lg border border-line bg-bg px-3 py-2 text-[13.5px] text-fg outline-none focus:border-accent';

export function FeedbackModal({ kind: start = 'problem' }: { kind?: FeedbackKind }) {
  const close = () => useStore.getState().setModal(null);
  const toast = useStore((s) => s.toast);
  const [kind, setKind] = useState<FeedbackKind>(start);
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [email, setEmail] = useState('');
  const [summary, setSummary] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [failed, setFailed] = useState('');
  const [sending, setSending] = useState(false);
  const K = KINDS[kind];
  useEffect(() => {
    api<{ text: string }>('/api/report-summary').then((r) => setSummary(r.text), (e) => setErr(e.message));
  }, []);
  const version = (summary ?? '').split('\n')[0];
  const f = { kind, first, second: K.second ? second : '', details: K.withSystem ? (summary ?? '') : version, email };
  const send = async () => {
    const bad = feedbackProblem(f);
    if (bad) return setFailed(bad);
    setFailed('');
    setSending(true);
    try {
      await api('/api/feedback', f);
      toast('Sent. Thank you!', 'ok');
      close();
    } catch (e: any) {
      setFailed(e.message);
      setSending(false);
    }
  };
  return (
    <Modal title={<span className="flex items-center gap-2">Feedback</span>} onClose={close} width={640}
      footer={
        <>
          {kind === 'problem' && (
            <Button variant="ghost" className="mr-auto" onClick={() => void exportDiagnostics()} title="A fuller file with the log and settings (no secrets). It's saved on your computer, not sent.">
              Save full diagnostics…
            </Button>
          )}
          <Button variant="outline" disabled={!first.trim()} onClick={async () => (await copyText(feedbackText(f)), toast('Copied.', 'ok'))}>
            <Copy size={14} /> Copy
          </Button>
          <Button disabled={!first.trim() || sending || (summary === null && !err)} title={first.trim() ? '' : 'Write something first'} onClick={() => void send()}>
            <Send size={14} /> {sending ? 'Sending…' : 'Send'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-5 text-[13.5px] text-fg-2">
        <div className="flex gap-1 rounded-xl border border-line bg-bg-2 p-1" role="tablist">
          {(Object.keys(KINDS) as FeedbackKind[]).map((k) => {
            const I = KINDS[k].icon;
            return (
              <button key={k} role="tab" aria-selected={kind === k} disabled={sending} onClick={() => setKind(k)} className={clsx('flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px]', kind === k ? 'bg-card text-fg shadow-sm' : 'text-muted hover:text-fg')}>
                <I size={13} /> {KINDS[k].tab}
              </button>
            );
          })}
        </div>
        <label className="block">
          <span className="text-fg">{K.first}</span>
          <textarea className={clsx(box, 'h-24')} value={first} onChange={(e) => setFirst(e.target.value)} placeholder={K.firstHint} autoFocus />
        </label>
        {K.second && (
          <label className="block">
            <span className="text-fg">{K.second}</span>
            <textarea className={clsx(box, 'h-14')} value={second} onChange={(e) => setSecond(e.target.value)} placeholder={K.secondHint} />
          </label>
        )}
        <label className="block">
          <span className="text-fg">Your email</span>
          <input type="email" className={box} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Optional: only if you'd like a reply" />
        </label>
        {K.withSystem ? (
          <div>
            <div className="mb-1 text-fg">Also included (you can edit it)</div>
            {err && <p className="text-err">{err}</p>}
            {summary === null && !err ? (
              <p className="text-muted">Collecting…</p>
            ) : (
              <textarea aria-label="Included details" className="h-32 w-full rounded-lg border border-line bg-bg-2 px-3 py-2 font-mono text-[12px] text-fg-2 outline-none focus:border-accent" value={summary ?? ''} onChange={(e) => setSummary(e.target.value)} />
            )}
            <p className="mt-1 text-[12px] text-muted">Your version and system, which connections work (no addresses or keys), and recent warnings, with your home folder shown as ~. No chats, files or settings.</p>
          </div>
        ) : (
          <p className="text-[12px] text-muted">Also included: {version || 'your version and system'}</p>
        )}
        {failed && (
          <p role="alert" className="rounded-lg border border-err/40 px-3 py-2 text-[12.5px] text-err">
            {failed}
          </p>
        )}
        <p className="rounded-lg border border-line bg-bg-2 px-3 py-2 text-[12.5px]">
          Send delivers this privately to the developer by email, through {FEEDBACK_SERVICE}, a form service that handles the message and keeps a copy. It isn’t posted anywhere public. Leave out passwords and keys.
        </p>
      </div>
    </Modal>
  );
}
