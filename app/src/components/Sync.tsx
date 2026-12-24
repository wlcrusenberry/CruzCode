// Settings → Sync: pair this computer with the user's other one, sync by button, and optionally by itself after agreeing
// to a notice. Tailscale, which connects the two away from home, is detected here, with help to set it up.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowLeftRight, Check, ChevronDown, Copy, Download, ExternalLink, Globe2, Loader2, Monitor, RefreshCw, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { api, openUrl } from '../api';
import { useStore } from '../store';
import { sure } from './Ask';
import { ago } from './Trash';
import { Button, Dot, Field, Modal, Spinner, Toggle, copyText, fmtBytes, inputCls } from './ui';
import { loadSync, phaseLine, resultLine, syncNow, takeSync, took, useSync } from '../lib/sync';
import type { SyncInfo, SyncPair, SyncPreview } from '../lib/sync';

const LINKS = {
  site: 'https://tailscale.com/download',
  darwin: 'https://tailscale.com/kb/1016/install-mac',
  win32: 'https://tailscale.com/kb/1022/install-windows',
  linux: 'https://tailscale.com/kb/1031/install-linux',
  machines: 'https://console.tailscale.com/admin/machines',
  price: 'https://tailscale.com/pricing',
};
const LINUX = 'curl -fsSL https://tailscale.com/install.sh | sh';
const toast = (t: string, k?: 'ok' | 'err' | 'info') => useStore.getState().toast(t, k);

const Card = ({ children }: { children: ReactNode }) => <section className="rounded-xl border border-line p-4">{children}</section>;
const Link = ({ to, children }: { to: string; children: ReactNode }) => (
  <button type="button" className="inline-flex items-center gap-1 text-accent hover:underline" onClick={() => void openUrl(to)}>
    {children} <ExternalLink size={11} />
  </button>
);
function Command({ text }: { text: string }) {
  return (
    <span className="mt-1 flex items-center gap-2 rounded-md bg-bg-2 px-2 py-1">
      <code className="min-w-0 flex-1 break-all text-[12px]">{text}</code>
      <button type="button" aria-label="Copy command" className="text-muted hover:text-fg" onClick={() => (copyText(text), toast('Copied.', 'ok'))}>
        <Copy size={13} />
      </button>
    </span>
  );
}

export function SyncSettings() {
  const info = useSync((s) => s.info);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    loadSync().catch((e) => toast(e.message, 'err'));
  }, []);
  // while a code is showing, or Tailscale is being set up, things change outside this window
  const waiting = !!info && (!!info.offer || (info.tailscale && info.tailscale.state !== 'connected'));
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void loadSync().catch(() => {}), info?.offer ? 1500 : 5000);
    return () => clearInterval(t);
  }, [waiting, !!info?.offer]);
  const call = async (what: string, body: any = {}): Promise<any> => {
    setBusy(what);
    try {
      const r = await api<any>(`/api/sync/${what}`, body);
      if (r?.pairs) takeSync(r);
      return r;
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy('');
    }
  };
  if (!info) return <Spinner />;
  if (info.unavailable) return <p className="text-[13px] text-fg-2">{info.unavailable}</p>;
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Sync</h2>
        <p className="mt-1 text-[13px] text-fg-2">
          Keep {info.appName} the same on two of your computers. They connect straight to each other, everything between them is encrypted, and nothing is stored in a cloud.
        </p>
      </div>
      {info.error && <div className="rounded-xl border border-err/40 bg-err/10 p-3 text-[13px]">{info.error}</div>}
      {info.pairs.map((p) => (
        <PairCard key={p.id} p={p} info={info} busy={busy} call={call} />
      ))}
      <Pairing info={info} busy={busy} call={call} />
      <TailscaleCard info={info} busy={busy} call={call} />
      <WhatSyncs info={info} />
      {info.kept.length > 0 && <KeptTexts info={info} call={call} />}
      <Field label="This computer’s name" hint="How it appears on the other computer after the next sync.">
        <NameBox name={info.name} save={(name) => call('name', { name })} />
      </Field>
    </div>
  );
}

function NameBox({ name, save }: { name: string; save: (n: string) => void }) {
  const [v, setV] = useState(name);
  return (
    <div className="flex gap-2">
      <input aria-label="This computer’s name" className={`${inputCls} max-w-[280px]`} value={v} maxLength={60} onChange={(e) => setV(e.target.value)} />
      <Button disabled={!v.trim() || v.trim() === name} onClick={() => save(v)}>
        Save
      </Button>
    </div>
  );
}

type P = { info: SyncInfo; busy: string; call: (what: string, body?: any) => Promise<any> };

// ---------- one paired computer ----------
function PairCard({ p, info, busy, call }: P & { p: SyncPair }) {
  const running = useSync((s) => (s.progress?.pair === p.id ? s.progress : null));
  const [first, setFirst] = useState<SyncPreview | null>(null);
  const [looking, setLooking] = useState(false);
  const [asking, setAsking] = useState(false);
  const other = p.version !== info.version;
  const go = async () => {
    if (p.last) return void syncNow(p.id);
    // the first time, show what will happen before anything does
    setLooking(true);
    const r = await call('preview', { pair: p.id });
    setLooking(false);
    if (r) setFirst(r);
  };
  const pct = running?.phase === 'files' && running.totalBytes ? running.bytes / running.totalBytes : running?.phase === 'items' && running.total ? running.done / running.total : null;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <Monitor size={18} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium">{p.name}</div>
          <div className="text-[12px] text-muted">
            {p.last ? `Last synced ${ago(p.last.at)}` : 'Not synced yet'}
            {other && ` · has version ${p.version}`}
          </div>
        </div>
        {running?.by === 'here' ? (
          <Button onClick={() => void call('stop')}>Stop</Button>
        ) : (
          <Button variant="primary" disabled={!!running || looking || !!busy} onClick={() => void go()}>
            {looking ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {looking ? 'Checking…' : 'Sync now'}
          </Button>
        )}
      </div>
      {running && (
        <div className="mt-3" role="status">
          <div className="text-[12.5px] text-fg-2">{phaseLine(running)}</div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round((pct ?? 0.05) * 100)}%` }} />
          </div>
        </div>
      )}
      {!running && p.problem && (
        <div className="mt-3 flex items-start gap-2 rounded-lg bg-warn/10 p-2.5 text-[12.5px] text-fg-2">
          <TriangleAlert size={14} className="mt-0.5 shrink-0 text-warn" />
          <span>{p.problem.text}</span>
        </div>
      )}
      {!running && !p.problem && p.last && (
        <p className="mt-2 text-[12.5px] text-fg-2">
          {resultLine(p.last)}, in {took(p.last.ms / 1000)}.{p.last.skipped.length > 0 && ` Left for next time, because they were in use or changing: ${p.last.skipped.join(', ')}.`}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
        <Toggle on={p.auto} label="Sync automatically" onChange={(v) => (v ? setAsking(true) : void call('auto', { pair: p.id, on: false }))} />
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            if (await sure(`Stop syncing with ${p.name}? What was synced stays on both computers. To sync again you pair them again.`, 'Unpair')) await call('unpair', { pair: p.id });
          }}
        >
          <Trash2 size={13} /> Unpair
        </Button>
      </div>
      {first && (
        <Modal
          title={`First sync with ${p.name}`}
          onClose={() => setFirst(null)}
          footer={
            <>
              <Button onClick={() => setFirst(null)}>Not now</Button>
              <Button variant="primary" onClick={() => (setFirst(null), void syncNow(p.id))}>
                Sync now
              </Button>
            </>
          }
        >
          <div className="space-y-3 p-5 text-[13.5px] text-fg-2">
            <p>
              Your chats, projects and bots from both computers will be on both. {first.chatsHere} chat{first.chatsHere === 1 ? '' : 's'} will go to {p.name}, and {first.chatsThere} will come here.
            </p>
            <p>
              That’s about {fmtBytes(first.bytes)} and should take around {took(first.seconds)}. Each computer makes a safety copy of its data first (Settings → Data).
            </p>
            <p>Keep both computers awake with {info.appName} open until it’s done.</p>
          </div>
        </Modal>
      )}
      {asking && <AutoNotice p={p} info={info} onClose={() => setAsking(false)} onAgree={() => call('auto', { pair: p.id, on: true, agreed: info.notice })} />}
    </Card>
  );
}

// ---------- the notice before automatic sync ----------
function AutoNotice({ p, info, onClose, onAgree }: { p: SyncPair; info: SyncInfo; onClose: () => void; onAgree: () => Promise<any> }) {
  const [ok, setOk] = useState(false);
  const [look, setLook] = useState<SyncPreview | 'no' | null>(null);
  useEffect(() => {
    let on = true;
    api<SyncPreview>('/api/sync/preview', { pair: p.id }).then((r) => on && setLook(r), () => on && setLook('no'));
    return () => void (on = false);
  }, []);
  const speed = look && look !== 'no' ? look.speed : p.speed;
  const time = (bytes: number) => (speed ? `about ${took(bytes / speed + 1)}` : 'depends on your connection');
  const rows: [string, string][] = [
    ['A chat or two (under 1 MB)', time(500_000)],
    ['Photos and documents (50 MB)', time(50_000_000)],
    ['Large files (500 MB)', time(500_000_000)],
  ];
  return (
    <Modal
      title="Turn on automatic sync?"
      width={600}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok} onClick={() => (onClose(), void onAgree())}>
            Turn on
          </Button>
        </>
      }
    >
      <div className="space-y-4 p-5 text-[13px] text-fg-2">
        <p>
          {info.appName} on this computer will sync with <b className="text-fg">{p.name}</b> without asking each time. Please read this first.
        </p>
        <Part title="What is copied">
          Your chats with their pictures and files, project details and knowledge files, bots, categories and your personal instructions. All of it will be on both computers, so anyone who can use either one can see it.
        </Part>
        <Part title="How much, and how long">
          <span className="block">
            This computer has {info.here.chats} chats, {info.here.projects} projects, {info.here.bots} bots and {info.here.files} files: {fmtBytes(info.here.bytes)} in all.{' '}
            {look === null ? 'Measuring the connection…' : look === 'no' ? `${p.name} can’t be reached right now, so the time couldn’t be measured.` : !look.bytes ? 'Everything is in sync right now.' : `The next sync would move about ${fmtBytes(look.bytes)} and take around ${took(look.seconds)}.`} After that, only what changed is sent.
          </span>
          <table className="mt-2 w-full text-left text-[12.5px]">
            <tbody>
              {rows.map(([what, t]) => (
                <tr key={what} className="border-t border-line">
                  <td className="py-1 pr-3">{what}</td>
                  <td className="py-1 text-fg">{t}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {speed ? <span className="mt-1 block text-[12px] text-muted">Estimates at the speed measured between your computers ({fmtBytes(speed)} a second). It is often slower away from home.</span> : null}
        </Part>
        <Part title="Your internet data">
          At home on the same network it uses none. Away from home it does, on both sides. On a phone hotspot or a limited plan, large files can use a lot of it: turn automatic sync off there and use Sync now instead.
        </Part>
        <Part title="Deleting and changing">
          Deleting a chat, project or bot on one computer moves it to Recently Deleted on the other, where it stays for 7 days. If you change the same thing on both, the newer change is used; chats keep the messages from both.
        </Part>
        <Part title="When it runs">
          Within about 20 seconds of a change here, and every 2 minutes to look for changes there. Both computers must be on, awake, with {info.appName} open and the same version. Otherwise it waits. To have changes on {p.name} sent as quickly, turn this on there too.
        </Part>
        <Part title="It isn’t a backup">A mistake on one computer reaches the other. Keep your own backups of anything important.</Part>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line p-3 text-fg">
          <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={ok} onChange={(e) => setOk(e.target.checked)} />
          <span>I’ve read this. I understand what is copied, how long it can take and that it can use my internet data, and I accept the risk.</span>
        </label>
      </div>
    </Modal>
  );
}
const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <div>
    <div className="font-medium text-fg">{title}</div>
    <div>{children}</div>
  </div>
);

// ---------- pairing ----------
function Pairing({ info, busy, call }: P) {
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  const [byAddress, setByAddress] = useState(false);
  const [, tick] = useState(0);
  const had = info.pairs.length > 0;
  const [open, setOpen] = useState(!had);
  useEffect(() => {
    if (!info.offer) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [!!info.offer]);
  // a computer that just paired: this part folds away
  useEffect(() => setOpen(!info.pairs.length), [info.pairs.length]);
  const left = info.offer ? Math.max(0, Math.ceil((info.offer.expires - Date.now()) / 1000)) : 0;
  const join = async () => {
    const r = await call('join', { code, address: byAddress ? address : '' });
    if (r?.paired) (setCode(''), toast('Paired. Choose Sync now when you’re ready.', 'ok'));
    else setByAddress(true);
  };
  if (!open)
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <ArrowLeftRight size={13} /> Pair another computer
      </Button>
    );
  return (
    <Card>
      <h3 className="text-[14px] font-semibold">Pair your computers</h3>
      <p className="mt-1 text-[12.5px] text-fg-2">
        Open {info.appName} → Settings → Sync on both. Show the code on one and type it on the other. Both need {info.appName} {info.version}.
      </p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <div>
          <div className="mb-1.5 text-[13px] font-medium">On the first computer</div>
          {info.offer ? (
            <>
              <button type="button" title="Copy" className="select-text rounded-lg bg-bg-2 px-3 py-2 font-mono text-[16px] tracking-wide text-fg" onClick={() => (copyText(info.offer!.code), toast('Code copied.', 'ok'))}>
                {info.offer.code}
              </button>
              <p className="mt-1.5 text-[12px] text-muted">
                Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} more.{info.addresses.length > 0 && ` If it isn’t found by itself, its address is ${info.addresses.join(' or ')}.`}
              </p>
              <Button size="sm" variant="ghost" onClick={() => void call('offer/cancel')}>
                Hide code
              </Button>
            </>
          ) : (
            <Button disabled={!!busy} onClick={() => void call('offer')}>
              Show a code
            </Button>
          )}
        </div>
        <form className="space-y-2" onSubmit={(e) => (e.preventDefault(), void join())}>
          <div className="text-[13px] font-medium">On the second computer</div>
          <input aria-label="Code from the other computer" className={`${inputCls} font-mono`} placeholder="ABCD-2345-EFGH-6789" value={code} maxLength={40} autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} />
          {byAddress && <input aria-label="Address of the other computer" className={inputCls} placeholder="Its address, like 100.101.102.103" value={address} maxLength={120} autoComplete="off" spellCheck={false} onChange={(e) => setAddress(e.target.value)} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" disabled={!code.trim() || !!busy}>
              {busy === 'join' && <Loader2 size={14} className="animate-spin" />} {busy === 'join' ? 'Looking for it…' : 'Pair'}
            </Button>
            {!byAddress && (
              <button type="button" className="text-[12px] text-muted hover:text-fg hover:underline" onClick={() => setByAddress(true)}>
                Type its address
              </button>
            )}
          </div>
        </form>
      </div>
      <p className="mt-3 text-[12px] text-muted">If your computer’s firewall asks whether {info.appName} may use the network, allow it, or the other computer can’t connect.</p>
    </Card>
  );
}

// ---------- Tailscale ----------
function TailscaleCard({ info, busy, call }: P) {
  const t = info.tailscale!;
  const [open, setOpen] = useState(t.state !== 'connected');
  useEffect(() => setOpen(t.state !== 'connected'), [t.state]);
  const line = {
    missing: 'Tailscale isn’t installed on this computer.',
    signin: 'Tailscale is installed, but not signed in.',
    off: 'Tailscale is installed, but turned off.',
    connected: `Tailscale is connected${t.address ? ` (${t.address})` : ''}.`,
  }[t.state];
  const others = t.peers.filter((p) => p.online).length;
  const install = async () => {
    if (!(await sure('Download Tailscale’s installer from tailscale.com and open it? It’s a free app from another company, with its own terms. You go through its steps yourself.', 'Download and open', false))) return;
    if (await call('tailscale/install')) toast('The Tailscale installer is open. Follow its steps, then come back here.', 'ok');
  };
  const mac = info.platform === 'darwin';
  const win = info.platform === 'win32';
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <Globe2 size={18} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium">Away from home</div>
          <div className="flex items-center gap-1.5 text-[12.5px] text-fg-2" role="status">
            <Dot state={t.state === 'connected' ? 'ok' : t.state === 'missing' ? 'off' : 'wait'} /> {line}
            {t.state === 'connected' && (others ? ` ${others} other computer${others === 1 ? '' : 's'} online.` : ' No other computer of yours is online on it.')}
          </div>
        </div>
        {!t.installed && t.canInstall && (
          <Button variant="primary" disabled={!!info.installing || !!busy} onClick={() => void install()}>
            {info.installing ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} {info.installing ? `Downloading… ${info.installing.pct}%` : 'Install Tailscale'}
          </Button>
        )}
      </div>
      <button type="button" aria-expanded={open} className="mt-3 flex items-center gap-1 text-[12.5px] text-muted hover:text-fg" onClick={() => setOpen(!open)}>
        <ChevronDown size={13} className={open ? '' : '-rotate-90'} /> How to set it up
      </button>
      {open && (
        <div className="mt-2 space-y-3 text-[12.5px] text-fg-2">
          <p>
            On the same Wi-Fi your computers find each other without it. To sync while you’re out, both need Tailscale: a private network of just your own computers. It’s free for personal use (<Link to={LINKS.price}>plans</Link>).
          </p>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              <b className="text-fg">Install it on this computer.</b>{' '}
              {mac && 'Choose Install Tailscale above, or get it from the download page. It needs macOS 13 or newer. Go through the installer, then open Tailscale from Applications.'}
              {win && 'Choose Install Tailscale above, or get it from the download page. It needs Windows 10 or newer. Afterwards its icon is in the system tray, near the clock; click the up arrow if you don’t see it.'}
              {!mac && !win && (
                <>
                  Paste this in a terminal:
                  <Command text={LINUX} />
                </>
              )}{' '}
              <Link to={LINKS.site}>Download page</Link>
            </li>
            <li>
              <b className="text-fg">Sign in.</b>{' '}
              {mac && 'Follow Tailscale’s welcome steps. Allow the VPN configuration when your Mac asks, then sign in with Google, Microsoft, Apple or another account.'}
              {win && 'Right-click the tray icon, choose Log in, and sign in with Google, Microsoft, Apple or another account in the browser window that opens.'}
              {!mac && !win && (
                <>
                  Run this, then open the link it shows and sign in:
                  <Command text="sudo tailscale up" />
                </>
              )}
            </li>
            <li>
              <b className="text-fg">Do the same on your other computer, with the same account.</b> That’s what puts both on one network. Guides:{' '}
              <span className="inline-flex flex-wrap gap-x-3">
                <Link to={LINKS.darwin}>Mac</Link>
                <Link to={LINKS.win32}>Windows</Link>
                <Link to={LINKS.linux}>Linux</Link>
              </span>
            </li>
            <li>
              <b className="text-fg">Check it.</b> Both computers should be on <Link to={LINKS.machines}>your Tailscale machines page</Link>. This page then says “Tailscale is connected”.
            </li>
            <li>
              <b className="text-fg">Pair your computers above.</b> If they’re paired already, there’s nothing more to do: {info.appName} finds the other one at home and away.
            </li>
          </ol>
          <p className="text-muted">Leave Tailscale running on both computers. Tailscale is a separate company; {info.appName} never sees your account with it.</p>
        </div>
      )}
    </Card>
  );
}

// ---------- what syncs ----------
function WhatSyncs({ info }: { info: SyncInfo }) {
  const row = (yes: boolean, text: string) => (
    <li className="flex items-start gap-2">
      {yes ? <Check size={13} className="mt-0.5 shrink-0 text-ok" /> : <span className="mt-0.5 w-[13px] shrink-0 text-center text-muted">–</span>}
      <span>{text}</span>
    </li>
  );
  const studio = info.appName !== 'CruzCode';
  return (
    <Card>
      <h3 className="flex items-center gap-2 text-[14px] font-semibold">
        <ShieldCheck size={15} className="text-ok" /> What syncs
      </h3>
      <div className="mt-2 grid gap-4 text-[12.5px] text-fg-2 sm:grid-cols-2">
        <ul className="space-y-1.5">
          {row(true, 'Chats, with their pictures and files')}
          {row(true, 'Projects: names, instructions and knowledge files')}
          {row(true, 'Bots and their knowledge files')}
          {row(true, 'Categories and your personal instructions')}
        </ul>
        <ul className="space-y-1.5">
          {row(false, 'API keys, passwords and sign-ins')}
          {row(false, 'Connections and the model each chat uses')}
          {row(false, 'Project folders on disk (your code)')}
          {row(false, 'Bot schedules and Telegram, so they don’t run twice')}
          {studio && row(false, 'The Studio’s library of images, audio, 3D and video')}
        </ul>
      </div>
    </Card>
  );
}

function KeptTexts({ info, call }: { info: SyncInfo; call: P['call'] }) {
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[14px] font-semibold">Older text from both-sided changes</h3>
        <Button size="sm" variant="ghost" onClick={() => void call('kept/clear')}>
          Clear
        </Button>
      </div>
      <p className="mt-1 text-[12.5px] text-fg-2">These were changed on both computers. The newer text is in use; this is the other one, in case you want it.</p>
      <ul className="mt-2 divide-y divide-line">
        {info.kept.map((k, i) => (
          <li key={i} className="flex items-center gap-3 py-2 text-[12.5px]">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-fg">{k.what}</span>
              <span className="block truncate text-muted">
                From {k.from}, {ago(k.at)}: {k.text}
              </span>
            </span>
            <Button size="sm" onClick={() => (copyText(k.text), toast('Copied.', 'ok'))}>
              <Copy size={12} /> Copy
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** At the foot of the sidebar once a computer is paired. */
export function SyncButton() {
  const pairs = useSync((s) => s.info?.pairs);
  const progress = useSync((s) => s.progress);
  if (!pairs?.length) return null;
  const p = pairs[0];
  const go = () => {
    // several computers, a first sync or a problem: the Sync page explains more than a button can
    if (pairs.length > 1 || !p.last || p.problem) return useStore.getState().setModal({ kind: 'settings', tab: 'sync' });
    void syncNow(p.id);
  };
  return (
    <button onClick={go} disabled={!!progress} title={progress ? phaseLine(progress) : p.problem ? p.problem.text : `Sync with ${p.name}`} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-fg-2 hover:bg-hover">
      <RefreshCw size={13} className={progress ? 'shrink-0 animate-spin text-accent' : p.problem ? 'shrink-0 text-warn' : 'shrink-0'} />
      <span className="min-w-0 flex-1 truncate">{progress ? phaseLine(progress) : `Sync with ${p.name}`}</span>
      {!progress && p.last && <span className="shrink-0 text-[11px] text-muted">{ago(p.last.at)}</span>}
    </button>
  );
}
