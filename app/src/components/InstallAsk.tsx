// "Install Java?": what it is, why, how big and from where, then Install or Not now. In the chat while a reply is
// running, else as a dialog. On a paired phone it can only be turned down: the yes belongs to the computer.
import { useState } from 'react';
import { Download } from 'lucide-react';
import type { AskReq } from '@engine/blocks.ts';
import { api } from '../api';
import { useStore } from '../store';
import { useInstalls } from '../lib/installs';
import { Button, Modal } from './ui';

export function InstallDetails({ req }: { req: AskReq }) {
  const i = req.install!;
  return (
    <div className="space-y-2.5 text-[13px]">
      <p className="text-fg-2">{i.why}</p>
      {!!i.items?.length && (
        <ul className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-line bg-bg-2 px-3 py-2">
          {i.items.map((x) => (
            <li key={x.name}>
              <span className="font-medium break-all">{x.name}</span>
              {x.about && <span className="text-fg-2">: {x.about}</span>}
            </li>
          ))}
        </ul>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
        {i.size && (
          <>
            <dt className="text-muted">Size</dt>
            <dd>{i.size}</dd>
          </>
        )}
        {i.from && (
          <>
            <dt className="text-muted">From</dt>
            <dd>{i.from}</dd>
          </>
        )}
      </dl>
      {i.note && <p className="text-[12.5px] text-muted">{i.note}</p>}
    </div>
  );
}

export function InstallButtons({ id, req }: { id: string; req: AskReq }) {
  const remote = useStore((s) => s.remote);
  const [sent, setSent] = useState(false);
  const options = req.options ?? ['Install', 'Not now'];
  const last = options.length - 1;
  const reply = (value: number) => {
    setSent(true);
    api('/api/answer', { id, value }).catch((e) => (setSent(false), useStore.getState().toast(e.message, 'err')));
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {options.map((o, i) =>
        remote && i !== last ? null : (
          <Button key={o} size="sm" disabled={sent} variant={i === 0 ? 'primary' : i === last ? 'ghost' : 'outline'} onClick={() => reply(i)}>
            {i === 0 && <Download size={13} />} {o}
          </Button>
        ),
      )}
      {remote && <span className="text-[12.5px] text-muted">To install it, answer in CruzCode on the computer.</span>}
    </div>
  );
}

/** Mounted once (in App): the question as a dialog. */
export function InstallHost() {
  const ask = useInstalls((s) => s.asks[0]);
  const remote = useStore((s) => s.remote);
  const tour = useStore((s) => s.tour);
  if (!ask || remote || tour) return null; // the tour would cover it; the question waits
  const notNow = () => void api('/api/answer', { id: ask.id, value: (ask.req.options?.length ?? 2) - 1 }).catch(() => {});
  return (
    <Modal key={ask.id} title={ask.req.question} onClose={notNow} width={520} footer={<InstallButtons id={ask.id} req={ask.req} />}>
      <div className="p-5">
        <InstallDetails req={ask.req} />
      </div>
    </Modal>
  );
}
