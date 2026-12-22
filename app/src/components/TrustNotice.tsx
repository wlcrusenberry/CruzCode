// "This project has settings of its own": what they would do, then use them or leave them off. Shown above the message
// box in Code mode. They are off until the user says yes, so nothing waits for the answer.
import { useEffect, useState } from 'react';
import { ShieldQuestion } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { Button } from './ui';
import type { Conversation } from '../types';

type Ask = { folder: string; print: string; items: { what: string; detail: string }[] };

export function TrustNotice({ conv }: { conv: Conversation | null }) {
  const remote = useStore((s) => s.remote);
  const running = useStore((s) => (conv ? !!s.lives?.[conv.id] : false));
  const [ask, setAsk] = useState<Ask | null>(null);
  const id = conv?.mode === 'project' && !conv.build && conv.folder && !remote ? conv.id : null;
  useEffect(() => {
    setAsk(null);
    if (!id || running) return;
    let gone = false;
    api(`/api/trust?conv=${id}`).then(
      (r) => !gone && setAsk(r?.ask ?? null),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [id, conv?.folder, running]);
  if (!ask || !id) return null;
  const reply = async (yes: boolean) => {
    try {
      setAsk((await api('/api/trust', { conv: id, print: ask.print, yes })).ask ?? null);
      useStore.getState().toast(yes ? 'This project’s settings are used from your next message.' : 'This project’s settings stay off.', 'ok');
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    }
  };
  return (
    <section aria-label="This project has settings of its own" className="mb-2 rounded-xl border border-line-2 bg-card p-3.5 text-[13px]">
      <div className="flex items-center gap-2 font-semibold">
        <ShieldQuestion size={15} className="shrink-0 text-accent" /> This project has settings of its own
      </div>
      <p className="mt-1 text-fg-2">They can run programs on this computer or skip questions, so they are off. Use them only if you know where this project came from.</p>
      <ul className="mt-2 max-h-40 space-y-1 overflow-auto rounded-lg border border-line bg-bg px-3 py-2">
        {ask.items.map((x, i) => (
          <li key={i}>
            {x.what}
            {x.detail && <span className="block font-mono text-[12px] break-all text-fg-2">{x.detail}</span>}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <Button size="sm" variant="primary" onClick={() => void reply(false)}>
          Keep them off
        </Button>
        <Button size="sm" onClick={() => void reply(true)}>
          Use them
        </Button>
      </div>
    </section>
  );
}
