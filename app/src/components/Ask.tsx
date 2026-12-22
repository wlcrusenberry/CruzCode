// "Are you sure?" and one-line questions, asked in CruzCode's own window. The browser's confirm(), prompt() and
// alert() must not be used: in the desktop app they don't ask at all (test/no-browser-dialogs.test.ts checks).
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { openUrl } from '../api';
import { Button, Modal, inputCls } from './ui';

type Question = { title: string; text?: string; yes: string; danger?: boolean; value?: string; done: (answer: string | null) => void };
const useAsk = create<{ list: Question[] }>(() => ({ list: [] }));
const ask = (q: Omit<Question, 'done'>) => new Promise<string | null>((done) => useAsk.setState((s) => ({ list: [...s.list, { ...q, done }] })));

/** A question is waiting for its answer. */
export const asking = () => useAsk.getState().list.length > 0;

/** True only if the user pressed the button named `yes`. `text`: the question first, then what it means. */
export async function sure(text: string, yes: string, danger = true): Promise<boolean> {
  const m = /^([\s\S]+?\?)\s+([\s\S]+)$/.exec(text);
  return (await ask({ title: m ? m[1] : text, text: m?.[2], yes, danger })) !== null;
}
/** A line of text, or null when cancelled or left empty. */
export const askText = async (title: string, yes: string, value = ''): Promise<string | null> => (await ask({ title, yes, value }))?.trim() || null;

export function AskHost() {
  const q = useAsk((s) => s.list[0]);
  return q ? <Ask key={q.title + useAsk.getState().list.length} q={q} /> : null;
}
function Ask({ q }: { q: Question }) {
  const [v, setV] = useState(q.value ?? '');
  const end = (answer: string | null) => {
    useAsk.setState((s) => ({ list: s.list.filter((x) => x !== q) }));
    q.done(answer);
  };
  return (
    <Modal
      title={q.title}
      onClose={() => end(null)}
      width={440}
      footer={
        <>
          <Button autoFocus={q.value === undefined} onClick={() => end(null)}>
            Cancel
          </Button>
          <Button variant={q.danger ? 'danger' : 'primary'} disabled={q.value !== undefined && !v.trim()} onClick={() => end(v)}>
            {q.yes}
          </Button>
        </>
      }
    >
      {(q.text || q.value !== undefined) && (
        <div className="p-5 text-[13.5px] break-words text-fg-2">
          {q.text}
          {q.value !== undefined && <input autoFocus aria-label={q.title} className={inputCls} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && v.trim() && (e.preventDefault(), end(v))} />}
        </div>
      )}
    </Modal>
  );
}

/** A link clicked inside a preview (engine/appbuild.ts LINKS). Those pages are written by a model, so the user sees
 *  the address and decides; one question at a time. */
export function PreviewLinks() {
  useEffect(() => {
    const on = async (e: MessageEvent) => {
      const url = e.data?.cruzOpen;
      if (typeof url !== 'string' || !/^(https?:\/\/|mailto:)/i.test(url) || url.length > 4000 || useAsk.getState().list.length) return;
      if (![...document.querySelectorAll('iframe')].some((f) => f.contentWindow === e.source)) return;
      if (await sure(`Open this link in your browser? ${url}`, 'Open', false)) void openUrl(url);
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);
  return null;
}
