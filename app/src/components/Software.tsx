// Settings → Software: the programs projects can need, which of them CruzCode installed, and Install / Remove / Check.
import { useEffect, useState } from 'react';
import { Check, Download, RefreshCw, Trash2 } from 'lucide-react';
import type { SoftwareRow } from '@engine/software.ts';
import { api } from '../api';
import { useStore } from '../store';
import { useInstalls } from '../lib/installs';
import { THIS_COMPUTER } from '../lib/platform';
import { Button, Spinner, fmtBytes } from './ui';

export function SoftwareSettings() {
  const [rows, setRows] = useState<SoftwareRow[] | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState('');
  const progress = useInstalls((s) => s.progress);
  const load = () => api<{ software: SoftwareRow[] }>('/api/software').then((r) => (setRows(r.software), setError('')), (e) => setError(e.message));
  const ended = Object.values(progress).filter((p) => !p.busy).length;
  useEffect(() => void load(), [ended]);
  const toast = useStore.getState().toast;

  const install = (r: SoftwareRow) => api('/api/software/install', { id: r.id }).catch((e) => toast(e.message, 'err'));
  const remove = (r: SoftwareRow) =>
    api<{ software: SoftwareRow[] }>('/api/software/remove', { id: r.id }).then(
      (x) => (setRows(x.software), toast(`${r.name} was removed. You can install it again at any time.`, 'ok')),
      (e) => toast(e.message, 'err'),
    );
  const check = async (r: SoftwareRow) => {
    setChecking(r.id);
    try {
      const v = await api<{ ok: boolean; version: string }>('/api/software/check', { id: r.id });
      toast(v.ok ? `${r.name} works${v.version ? ` (version ${v.version})` : ''}.` : `${r.name} doesn’t run. ${r.where === 'cruzcode' ? 'Remove it, then install it again.' : 'Install it again.'}`, v.ok ? 'ok' : 'err');
    } catch (e: any) {
      toast(e.message, 'err');
    }
    setChecking('');
    void load();
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-[17px] font-semibold">Software</h2>
        <p className="mt-1 text-[13px] text-fg-2">
          Some projects need extra programs. When one is missing, CruzCode asks you first, then installs it and checks that it works. Most go into CruzCode’s own folder, so nothing else on {THIS_COMPUTER} changes and no password is needed.
        </p>
      </div>
      {error && <p role="alert" className="rounded-lg border border-err/40 bg-err/10 px-3 py-2 text-[13px] text-err">{error}</p>}
      {!rows && !error && <Spinner />}
      <ul className="space-y-2">
        {rows?.map((r) => {
          const p = progress[r.id];
          return (
            <li key={r.id} className="rounded-xl border border-line px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-56">
                  <div className="text-[13.5px] font-medium">
                    {r.name} {r.version && <span className="font-normal text-muted">{r.version}</span>}
                  </div>
                  <div className="text-[12.5px] text-fg-2">{r.why}</div>
                  <div className="mt-0.5 text-[12px] text-muted">
                    {r.where === 'cruzcode' ? (
                      <><Check size={11} className="mr-1 inline text-ok" />Installed by CruzCode · {fmtBytes(r.bytes)}</>
                    ) : r.where === 'computer' ? (
                      <><Check size={11} className="mr-1 inline text-ok" />Already on {THIS_COMPUTER}</>
                    ) : r.canInstall ? (
                      `Not installed · ${r.size ?? ''} from ${r.from}`
                    ) : (
                      'Not installed. CruzCode has no version of it for this kind of computer.'
                    )}
                  </div>
                </div>
                {p?.busy ? (
                  <span role="status" className="flex items-center gap-2 text-[12.5px] text-fg-2">
                    <Spinner size={13} /> {p.text}
                  </span>
                ) : r.where === 'none' ? (
                  r.canInstall && (
                    <Button size="sm" variant="primary" onClick={() => install(r)} aria-label={`Install ${r.name}`}>
                      <Download size={13} /> Install
                    </Button>
                  )
                ) : (
                  <div className="flex gap-2">
                    <Button size="sm" disabled={!!checking} onClick={() => check(r)} aria-label={`Check ${r.name} again`} title="Run it once to see that it works">
                      {checking === r.id ? <Spinner size={13} /> : <RefreshCw size={13} />} Check again
                    </Button>
                    {r.where === 'cruzcode' && (
                      <Button size="sm" variant="ghost" onClick={() => remove(r)} aria-label={`Remove ${r.name}`} title="Delete CruzCode’s copy. It can be downloaded again.">
                        <Trash2 size={13} /> Remove
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {(p?.error || r.error) && !p?.busy && <p role="alert" className="mt-2 text-[12.5px] whitespace-pre-wrap text-err">{p?.error ? `Not installed: ${p.error}` : r.error}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
