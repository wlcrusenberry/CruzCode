// The pop-up guides: exact steps, with links to the official pages, for things only the user can do (accounts,
// agreements, keys, store forms). What's ticked is remembered on this computer.
import { useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, ArrowRight, Check, Clock, ExternalLink, Wallet } from 'lucide-react';
import { GUIDES } from '../lib/guides-data';
import { openUrl } from '../api';
import { useStore } from '../store';
import { Button, Modal } from './ui';

export const guideTitle = (id: string) => GUIDES.find((g) => g.id === id)?.title ?? '';
export const openGuide = (id: string) => useStore.getState().setModal({ kind: 'guide', id });

export function GuideLink({ id, children, className }: { id: string; children?: any; className?: string }) {
  if (!GUIDES.some((g) => g.id === id)) return null;
  return (
    <button type="button" onClick={() => openGuide(id)} className={clsx('inline-flex items-center gap-1 text-left text-[12.5px] text-accent hover:underline', className)}>
      {children ?? 'Show me how'} <ArrowRight size={12} className="shrink-0" />
    </button>
  );
}

export function GuideModal({ id }: { id: string }) {
  const g = GUIDES.find((x) => x.id === id);
  const key = `cruz.guide.${id}`;
  const [done, setDone] = useState<number[]>(() => JSON.parse(localStorage.getItem(key) ?? '[]'));
  const back = useStore((s) => (s.modal?.kind === 'guide' ? s.modal.back : undefined));
  const close = () => useStore.getState().setModal(back ?? null);
  if (!g) return null;
  const tick = (i: number) => {
    const next = done.includes(i) ? done.filter((x) => x !== i) : [...done, i];
    localStorage.setItem(key, JSON.stringify(next));
    setDone(next);
  };
  return (
    <Modal
      title={g.title}
      width={680}
      onClose={close}
      footer={
        <>
          <span className="mr-auto self-center text-[12px] text-muted">
            {done.length} of {g.steps.length} done
          </span>
          <Button variant="primary" onClick={close}>
            {back ? 'Back' : 'Close'}
          </Button>
        </>
      }
    >
      <div className="space-y-4 px-5 py-4 text-[13.5px]">
        <p className="text-fg-2">{g.why}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="flex gap-2 rounded-lg bg-bg-2 px-3 py-2">
            <Wallet size={14} className="mt-0.5 shrink-0 text-muted" /> <span>{g.cost}</span>
          </div>
          <div className="flex gap-2 rounded-lg bg-bg-2 px-3 py-2">
            <Clock size={14} className="mt-0.5 shrink-0 text-muted" /> <span>{g.time}</span>
          </div>
        </div>
        {!!g.need.length && (
          <div>
            <div className="mb-1 font-medium">Have ready</div>
            <ul className="list-disc space-y-0.5 pl-5 text-fg-2">
              {g.need.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </div>
        )}
        <ol className="space-y-2">
          {g.steps.map((s, i) => {
            const ok = done.includes(i);
            return (
              <li key={i} className="flex gap-3 rounded-xl border border-line px-3 py-2.5">
                <button
                  role="checkbox"
                  aria-checked={ok}
                  aria-label={`Step ${i + 1} done: ${s.do}`}
                  onClick={() => tick(i)}
                  className={clsx('mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[12px] font-medium', ok ? 'border-ok bg-ok text-white' : 'border-line-2 text-fg-2 hover:border-accent')}
                >
                  {ok ? <Check size={13} /> : i + 1}
                </button>
                <div className="min-w-0 flex-1">
                  <div className={clsx('font-medium', ok && 'text-muted')}>{s.do}</div>
                  {s.detail && <div className="mt-0.5 text-[13px] text-fg-2">{s.detail}</div>}
                  {s.warn && (
                    <div className="mt-1.5 flex gap-1.5 text-[12.5px] text-warn">
                      <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {s.warn}
                    </div>
                  )}
                  {s.link && (
                    <button onClick={() => openUrl(s.link!.url)} title={s.link.url} className="mt-1.5 inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline">
                      <ExternalLink size={12} /> {s.link.label}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <div className="flex gap-2 rounded-lg bg-ok/10 px-3 py-2">
          <Check size={14} className="mt-0.5 shrink-0 text-ok" />
          <span>
            <b className="font-medium">You’re done when:</b> {g.done}
          </span>
        </div>
        {g.unsure && (
          <p className="text-[12.5px] text-muted">
            <b className="font-medium">Not certain:</b> {g.unsure}
          </p>
        )}
        <p className="text-[12px] text-muted">
          Checked {g.checked} against{' '}
          <button className="text-accent hover:underline" onClick={() => openUrl(g.source.url)} title={g.source.url}>
            {g.source.label}
          </button>
          . Pages change: if a button has another name, follow the official page.
        </p>
      </div>
    </Modal>
  );
}
