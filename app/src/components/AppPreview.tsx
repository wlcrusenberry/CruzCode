// The live preview of the app being built: a resizable page for web apps, a phone for phone apps. It updates by
// itself as files change, and passes what the page reports (loaded, errors, blank) to the engine.
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, ArrowLeft, ExternalLink, Laptop, MousePointerClick, RotateCw, Smartphone, Tablet, Wrench, X } from 'lucide-react';
import { useStore } from '../store';
import { openUrl } from '../api';
import { appCall, ask, tryCall, useApp } from '../lib/appstate';
import { THIS_COMPUTER } from '../lib/platform';
import { Button, Modal, Spinner } from './ui';
import { QrCode } from './Devices';
import { GuideLink } from './Guides';
import { PointPanel, readPicked } from './DesignTools';
import type { Picked } from './DesignTools';

const SIZES = {
  fit: { w: 0, h: 0, label: 'Computer', icon: Laptop },
  tablet: { w: 820, h: 1080, label: 'Tablet', icon: Tablet },
  phone: { w: 390, h: 800, label: 'Phone', icon: Smartphone },
} as const;
type Size = keyof typeof SIZES;

export function AppPreview() {
  const conv = useStore((s) => s.conv)!;
  const live = useStore((s) => s.live);
  const remote = useStore((s) => s.remote);
  const docker = useStore((s) => !!s.server?.docker);
  const info = useApp((s) => (s.conv === conv.id ? s.info : null));
  const reload = useApp((s) => s.reload);
  const mobile = conv.build === 'mobile';
  const [size, setSize] = useState<Size>(mobile ? 'phone' : 'fit');
  const [route, setRoute] = useState('/');
  const [phone, setPhone] = useState(false);
  const [details, setDetails] = useState(false);
  const [point, setPoint] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 500, h: 700 });
  const app = info?.app;
  const here = !remote && !docker;

  // the preview starts by itself when it's on screen
  useEffect(() => {
    if (here) void appCall('open').catch(() => {});
  }, [conv.id, here]);
  useEffect(() => {
    if (!box.current) return;
    const o = new ResizeObserver(([e]) => setArea({ w: e.contentRect.width, h: e.contentRect.height }));
    o.observe(box.current);
    return () => o.disconnect();
  }, [app?.phase]);
  const toPage = (m: any) => app?.port && frame.current?.contentWindow?.postMessage({ cruzDesign: true, ...m }, `http://127.0.0.1:${app.port}`);
  const pointing = useRef(point);
  useEffect(() => {
    pointing.current = point;
    toPage({ kind: 'point', on: point });
    if (!point) setPicked(null);
  }, [point]);
  // only messages from the preview's own page count
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!app?.port || e.origin !== `http://127.0.0.1:${app.port}` || e.source !== frame.current?.contentWindow) return;
      if (e.data?.cruzDesign) {
        if (e.data.kind === 'picked') setPicked(readPicked(e.data.data));
        if (e.data.kind === 'gone') setPicked(null);
        if (e.data.kind === 'escape') setPoint(false);
        return;
      }
      if (!e.data?.cruzPreview) return;
      if (e.data.kind === 'loaded' && pointing.current) toPage({ kind: 'point', on: true });
      if (e.data.kind === 'route') return setRoute(String(e.data.data));
      void appCall('report', { kind: e.data.kind, data: e.data.data }).catch(() => {});
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [app?.port, conv.id]);

  if (!here)
    return (
      <Note title="The live preview is on the computer" icon={<Laptop size={26} />}>
        {docker ? 'The Docker version of CruzCode can’t show app previews yet. Use the desktop app to see the app while it’s built.' : `Open this chat in CruzCode on ${THIS_COMPUTER} to see the app.`}
      </Note>
    );
  if (!app || app.phase === 'off' || app.phase === 'setup' || app.phase === 'starting')
    return (
      <Note title={app?.phase === 'setup' ? 'Getting your app ready' : 'Starting the preview'} icon={<Spinner size={22} />}>
        <span role="status">{app?.message || 'One moment…'}</span>
        {app?.phase === 'setup' && <span className="mt-1 block text-muted">The first app takes a minute or two, because CruzCode downloads the building blocks. Later ones are quicker.</span>}
      </Note>
    );
  if (app.phase === 'error')
    return (
      <Note title={app.declined ? 'Something still needs to be installed' : 'The preview couldn’t start'} icon={<AlertTriangle size={26} className="text-warn" />}>
        {app.declined ? <p className="my-2">{app.message}</p> : <pre className="my-2 max-h-52 max-w-full overflow-auto rounded-lg bg-bg-2 p-3 text-left font-mono text-[11.5px] whitespace-pre-wrap">{app.message}</pre>}
        <div className="flex justify-center gap-2">
          <Button size="sm" variant="primary" onClick={() => tryCall('restart')}>
            <RotateCw size={13} /> Try again
          </Button>
          {!app.declined && (
            <Button size="sm" disabled={!!live} onClick={() => ask(`The preview of the app can't start. Fix it:\n\n${app.message}`)}>
              <Wrench size={13} /> Ask CruzCode to fix it
            </Button>
          )}
        </div>
      </Note>
    );

  const url = `http://127.0.0.1:${app.port}/`;
  const s = SIZES[size];
  const pad = size === 'fit' ? 0 : 24;
  const scale = s.w ? Math.min(1, (area.w - pad) / (s.w + 20), (area.h - pad) / (s.h + 20)) : 1;
  const problem = live ? null : app.problem; // while CruzCode is working, half-finished files are normal
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5">
        <Button variant="ghost" size="iconSm" title="Back" onClick={() => frame.current?.contentWindow?.postMessage({ cruz: 'back' }, url)}>
          <ArrowLeft size={14} />
        </Button>
        <Button variant="ghost" size="iconSm" title="Reload the app" onClick={() => useApp.setState({ reload: reload + 1 })}>
          <RotateCw size={14} />
        </Button>
        <span className="min-w-0 flex-1 truncate rounded-md bg-bg-2 px-2 py-1 font-mono text-[11.5px] text-muted" title="Where you are in the app">
          {route}
        </span>
        {!mobile && (
          <div className="flex rounded-lg border border-line p-0.5" role="group" aria-label="Screen size">
            {(Object.keys(SIZES) as Size[]).map((k) => {
              const I = SIZES[k].icon;
              return (
                <button key={k} title={SIZES[k].label} aria-label={SIZES[k].label} aria-pressed={size === k} onClick={() => setSize(k)} className={clsx('rounded-md px-1.5 py-1', size === k ? 'bg-hover text-fg' : 'text-muted hover:text-fg')}>
                  <I size={14} />
                </button>
              );
            })}
          </div>
        )}
        <Button size="iconSm" variant={point ? 'primary' : 'ghost'} aria-pressed={point} title="Point and change: click a part of the app to change it" onClick={() => setPoint(!point)}>
          <MousePointerClick size={14} />
        </Button>
        {mobile && (
          <Button size="sm" onClick={() => setPhone(true)} title="Open the app on your own phone">
            <Smartphone size={13} /> On my phone
          </Button>
        )}
        <Button variant="ghost" size="iconSm" title="Open in your browser" onClick={() => openUrl(url)}>
          <ExternalLink size={14} />
        </Button>
      </div>
      {problem && (
        <div role="alert" className="shrink-0 border-b border-err/40 bg-err/10 px-3 py-2 text-[12.5px]">
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0 text-err" />
            <button className="min-w-0 flex-1 truncate text-left" onClick={() => setDetails(!details)} title="Show details">
              {problem.kind === 'blank' ? 'The app opened, but the page is empty.' : problem.message.split('\n')[0]}
            </button>
            <Button size="sm" variant="primary" onClick={() => ask(problem.kind === 'blank' ? 'The app opens but the page is empty. Find out why and fix it.' : `The app shows this error. Fix it:\n\n${problem.message}`)}>
              <Wrench size={13} /> Fix it
            </Button>
          </div>
          {details && <pre className="mt-2 max-h-40 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-fg-2">{problem.message}</pre>}
        </div>
      )}
      <div ref={box} className={clsx('relative min-h-0 flex-1 overflow-hidden', size === 'fit' ? 'bg-white' : 'bg-bg-2')}>
        <div
          className={clsx(size !== 'fit' && 'absolute top-1/2 left-1/2 overflow-hidden border-[10px] border-black bg-white shadow-pop', size === 'phone' && 'rounded-[44px]', size === 'tablet' && 'rounded-[24px]', size === 'fit' && 'h-full w-full')}
          style={s.w ? { width: s.w + 20, height: s.h + 20, transform: `translate(-50%, -50%) scale(${scale})` } : undefined}
        >
          <iframe
            key={`${app.port}:${reload}`}
            ref={frame}
            src={url}
            title="Live preview of your app"
            sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
            className="h-full w-full border-0 bg-white"
          />
        </div>
      </div>
      {point && <PointPanel picked={picked} mobile={mobile} busy={!!live} onTry={(css) => toPage({ kind: 'try', css })} onSettle={() => toPage({ kind: 'settle' })} onClose={() => setPoint(false)} />}
      {phone && <PhoneModal onClose={() => setPhone(false)} />}
    </div>
  );
}

function Note({ title, icon, children }: { title: string; icon: any; children: any }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center text-[13px] text-fg-2">
      <div className="text-muted">{icon}</div>
      <div className="text-[14px] font-medium text-fg">{title}</div>
      <div className="max-w-md">{children}</div>
    </div>
  );
}

/** Show the app on a real phone: opens it to the local network, only after a click, and closes it again. */
function PhoneModal({ onClose }: { onClose: () => void }) {
  const app = useApp((s) => s.info?.app);
  const [busy, setBusy] = useState(false);
  const on = !!app?.phone;
  const flip = async (v: boolean) => {
    setBusy(true);
    await tryCall('phone', { on: v });
    setBusy(false);
  };
  return (
    <Modal title="Open it on your phone" onClose={onClose} width={460}>
      <div className="space-y-3 px-5 py-4 text-[13.5px] text-fg-2">
        {on ? (
          <>
            <div className="flex justify-center py-1">
              <QrCode text={app!.phone!.url} size={220} />
            </div>
            <ol className="list-decimal space-y-1 pl-5">
              <li>Install the free Expo Go app on the phone.</li>
              <li>Put the phone on the same Wi-Fi as {THIS_COMPUTER}.</li>
              <li>iPhone: scan this with the Camera. Android: scan it inside Expo Go.</li>
            </ol>
            <GuideLink id="expo-go">Full steps, and what to do if it won’t open</GuideLink>
            <div>
              <Button size="sm" disabled={busy} onClick={() => flip(false)}>
                {busy ? <Spinner size={12} /> : <X size={13} />} Stop sharing with phones
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>CruzCode will share this app on your own network so your phone can open it with Expo Go. While that’s on, other devices on the same Wi-Fi could open it too. It turns off when you stop it or close CruzCode.</p>
            <Button variant="primary" disabled={busy} onClick={() => flip(true)}>
              {busy ? <Spinner size={13} /> : <Smartphone size={14} />} Share with my phone
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
