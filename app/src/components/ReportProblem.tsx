// Help → Report a Problem / Suggest a Feature / Message the Developer. The tester writes it here, sees and can edit
// everything that's included, then opens it on CruzCode's public downloads repository on GitHub (problems and
// suggestions as issues, messages as discussions) or copies it to send another way. Nothing is sent from here.
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Bug, Copy, ExternalLink, Lightbulb, MessageCircle } from 'lucide-react';
import { api, openUrl } from '../api';
import { useStore } from '../store';
import { Button, Modal, copyText } from './ui';
import { exportDiagnostics } from '../lib/diagnostics';

export const REPORT_REPO = 'wlcrusenberry/CruzCode-releases';
/** Off for now: what people sent was public on GitHub. The buttons and menu items stay, greyed out, until there's a private
 *  way to send. To turn it on again, change this and FEEDBACK_ON in src-tauri/src/main.rs. */
export const FEEDBACK_ON: boolean = false;
export type FeedbackKind = 'problem' | 'idea' | 'message';
const MAX_URL = 7000; // the text travels in the link's address; keep it well under browser limits

const KINDS: Record<FeedbackKind, { tab: string; icon: any; first: string; firstHint: string; second: string; secondHint: string; withSystem: boolean; where: string }> = {
  problem: { tab: 'Report a problem', icon: Bug, first: 'What happened?', firstHint: 'What you did, and what went wrong. An exact error message helps a lot.', second: 'What did you expect?', secondHint: 'Optional', withSystem: true, where: 'a new problem report' },
  idea: { tab: 'Suggest a feature', icon: Lightbulb, first: 'What would you like CruzCode to do?', firstHint: 'A new feature, or a change to how something works.', second: 'How would it help you?', secondHint: 'Optional: what you are trying to get done', withSystem: false, where: 'a new idea, where others can upvote it,' },
  message: { tab: 'Message the developer', icon: MessageCircle, first: 'Your message', firstHint: 'A question, thanks, or anything else.', second: '', secondHint: '', withSystem: false, where: 'a new discussion' },
};

/** The GitHub page that opens filled in (shortened, with a note, if it's too long for an address). */
export function feedbackUrl(kind: FeedbackKind, title: string, body: string) {
  // problems are issues (labels only stick for the owner, so the title says what it is); suggestions go to the
  // Ideas discussions, where others can upvote them; messages to the General discussions
  const base =
    kind === 'problem'
      ? `https://github.com/${REPORT_REPO}/issues/new?labels=bug&title=${encodeURIComponent(title)}&body=`
      : `https://github.com/${REPORT_REPO}/discussions/new?category=${kind === 'idea' ? 'ideas' : 'general'}&title=${encodeURIComponent(title)}&body=`;
  let b = body;
  while (base.length + encodeURIComponent(b).length > MAX_URL && b.length > 200) b = b.slice(0, Math.floor(b.length * 0.85));
  return base + encodeURIComponent(b === body ? b : `${b}\n\n_(shortened to fit: use Copy for the full text)_`);
}

export function FeedbackModal({ kind: start = 'problem' }: { kind?: FeedbackKind }) {
  const close = () => useStore.getState().setModal(null);
  const toast = useStore((s) => s.toast);
  const [kind, setKind] = useState<FeedbackKind>(start);
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [summary, setSummary] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const K = KINDS[kind];
  useEffect(() => {
    api<{ text: string }>('/api/report-summary').then((r) => setSummary(r.text), (e) => setErr(e.message));
  }, []);
  const version = (summary ?? '').split('\n')[0];
  const title = first.trim().split('\n')[0].slice(0, 80) || K.tab;
  const body =
    kind === 'message'
      ? [first.trim(), '', `_Sent from ${version.replace(/\*\*/g, '') || 'CruzCode'}_`].join('\n')
      : [`**${K.first}**`, first.trim() || '_(not filled in)_', '', ...(K.second ? [`**${K.second}**`, second.trim() || '_(not filled in)_', ''] : []), K.withSystem ? (summary ?? '') : version].join('\n');
  return (
    <Modal title={<span className="flex items-center gap-2">Feedback</span>} onClose={close} width={640}
      footer={
        <>
          {kind === 'problem' && (
            <Button variant="ghost" className="mr-auto" onClick={() => void exportDiagnostics()} title="A fuller file with the log and settings (no secrets). Read it before sharing it.">
              Save full diagnostics…
            </Button>
          )}
          <Button variant="outline" disabled={!first.trim()} onClick={async () => (await copyText(`${title}\n\n${body}`), toast('Copied. Paste it into an email or message.', 'ok'))}>
            <Copy size={14} /> Copy
          </Button>
          <Button disabled={!first.trim() || (K.withSystem && summary === null)} title={first.trim() ? '' : 'Write something first'} onClick={async () => (await openUrl(feedbackUrl(kind, title, body))) && close()}>
            <ExternalLink size={14} /> Continue on GitHub
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-5 text-[13.5px] text-fg-2">
        <div className="flex gap-1 rounded-xl border border-line bg-bg-2 p-1" role="tablist">
          {(Object.keys(KINDS) as FeedbackKind[]).map((k) => {
            const I = KINDS[k].icon;
            return (
              <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)} className={clsx('flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px]', kind === k ? 'bg-card text-fg shadow-sm' : 'text-muted hover:text-fg')}>
                <I size={13} /> {KINDS[k].tab}
              </button>
            );
          })}
        </div>
        <label className="block">
          <span className="text-fg">{K.first}</span>
          <textarea className="mt-1 h-24 w-full rounded-lg border border-line bg-bg px-3 py-2 text-[13.5px] text-fg outline-none focus:border-accent" value={first} onChange={(e) => setFirst(e.target.value)} placeholder={K.firstHint} autoFocus />
        </label>
        {K.second && (
          <label className="block">
            <span className="text-fg">{K.second}</span>
            <textarea className="mt-1 h-14 w-full rounded-lg border border-line bg-bg px-3 py-2 text-[13.5px] text-fg outline-none focus:border-accent" value={second} onChange={(e) => setSecond(e.target.value)} placeholder={K.secondHint} />
          </label>
        )}
        {K.withSystem ? (
          <div>
            <div className="mb-1 text-fg">Also included (you can edit it)</div>
            {err && <p className="text-err">{err}</p>}
            {summary === null && !err ? (
              <p className="text-muted">Collecting…</p>
            ) : (
              <textarea aria-label="Included details" className="h-36 w-full rounded-lg border border-line bg-bg-2 px-3 py-2 font-mono text-[12px] text-fg-2 outline-none focus:border-accent" value={summary ?? ''} onChange={(e) => setSummary(e.target.value)} />
            )}
            <p className="mt-1 text-[12px] text-muted">Your CruzCode version and system, which connections work (no addresses or keys), and recent warnings, with your home folder shown as ~. No chats, files or settings.</p>
          </div>
        ) : (
          <p className="text-[12px] text-muted">Only your CruzCode version and system are added.</p>
        )}
        <p className="rounded-lg border border-line bg-bg-2 px-3 py-2 text-[12.5px]">
          Continuing opens {K.where} on CruzCode's public downloads page on GitHub, already filled in, for you to check and send there. You need a free GitHub account, and what you post there is public. No account? Use Copy and send it however you like.
        </p>
      </div>
    </Modal>
  );
}
