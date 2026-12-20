// Settings → Phone & tablet: use Cruz-Vibe from a phone or tablet on your network. Off by default.
// Each device pairs once by scanning a one-time code and then has its own key (kept in that device's browser, never
// shown); paired devices are listed here and can be removed one by one. See engine/devices.ts.
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Smartphone, Copy, AlertTriangle, ShieldCheck, Trash2, QrCode as QrIcon } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Button, Field, inputCls, Toggle, Spinner, copyText } from './ui';
import { THIS_COMPUTER } from '../lib/platform';

type Info = {
  enabled: boolean;
  port: number;
  tailscaleOnly: boolean;
  running: boolean;
  error: string;
  addresses: { address: string; tailscale: boolean }[];
  pair: { urls: { url: string; tailscale: boolean }[]; expires: number } | null;
  devices: { id: string; name: string; created: number; lastSeen?: number }[];
};

/** A QR code as an SVG path: dark modules on a light square, so phone cameras read it in dark mode. */
export function QrCode({ text, size = 200 }: { text: string; size?: number }) {
  const path = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4},${r + 4}h1v1h-1z`;
    return { d, n: n + 8 };
  }, [text]);
  return (
    <svg viewBox={`0 0 ${path.n} ${path.n}`} width={size} height={size} role="img" aria-label="QR code to pair your phone" className="rounded-lg" shapeRendering="crispEdges">
      <rect width={path.n} height={path.n} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}

const ago = (t?: number) => {
  if (!t) return 'never';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export function Devices() {
  const [info, setInfo] = useState<Info | null>(null);
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(0);
  const [, setTick] = useState(0);
  const toast = (t: string, k?: 'ok' | 'err') => useStore.getState().toast(t, k);
  const take = (r: Info) => (setInfo(r), setPort(String(r.port)), r);
  useEffect(() => {
    api<Info>('/api/devices').then(take, (e) => toast(e.message, 'err'));
  }, []);
  // count the pairing code down, and refresh the list (a phone may have just paired)
  useEffect(() => {
    if (!info?.pair) return;
    const t = setInterval(() => {
      setTick((n) => n + 1);
      api<Info>('/api/devices').then(take, () => {});
    }, 1000);
    return () => clearInterval(t);
  }, [!!info?.pair]);
  const call = async (path: string, body: any) => {
    setBusy(true);
    try {
      const r = take(await api<Info>(path, body));
      if (r.error) toast(r.error, 'err');
      return r;
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  if (!info) return <Spinner />;
  const hasTailscale = info.addresses.some((a) => a.tailscale);
  const now = Date.now();
  const live = info.pair && info.pair.expires > now ? info.pair : null;
  const link = live?.urls[Math.min(pick, live.urls.length - 1)];
  const left = live ? Math.max(0, Math.ceil((live.expires - now) / 1000)) : 0;
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Phone & tablet</h2>
        <p className="mt-1 text-[13px] text-fg-2">
          Use Cruz-Vibe from your phone or tablet while {THIS_COMPUTER} is on. Everything still runs here, on your models; the other device just shows it, laid out for its screen. On a computer, phone or tablet, Cruz-Vibe adapts by itself.
        </p>
      </div>

      <div className="space-y-3 rounded-xl border border-line p-4">
        <div>
          <Toggle on={info.enabled} onChange={(v) => call('/api/devices', { enabled: v })} label="Let my phone or tablet use Cruz-Vibe" />
        </div>
        {info.enabled && (
          <>
            <div>
              <Toggle on={info.tailscaleOnly} onChange={(v) => call('/api/devices', { tailscaleOnly: v })} label="Only over Tailscale (encrypted)" />
            </div>
            {info.tailscaleOnly ? (
              <div className="flex items-start gap-2 rounded-lg bg-ok/10 p-2.5 text-[12px] text-fg-2">
                <ShieldCheck size={14} className="mt-0.5 shrink-0 text-ok" />
                <span>
                  Devices connect only through Tailscale, which encrypts everything between them and {THIS_COMPUTER}, at home or away.
                  {!hasTailscale && ' Tailscale isn’t running on this computer right now, so no device can connect until it is.'}
                </span>
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-lg bg-warn/10 p-2.5 text-[12px] text-fg-2">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
                <span>
                  Over Wi-Fi the connection isn’t encrypted: someone on the same network could watch it. Fine on your own home Wi-Fi; on shared or public networks, use Tailscale (free, tailscale.com) and turn on “Only over Tailscale”. A paired device can do anything you can in Cruz-Vibe, including running commands in your projects.
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {info.enabled && info.error && <div className="rounded-xl border border-err/40 bg-err/10 p-3 text-[13px]">{info.error}</div>}

      {info.running && (
        <div className="rounded-xl border border-line p-4">
          {!live ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-[13px] text-fg-2">Add a phone or tablet by scanning a one-time code with its camera.</div>
              <Button variant="primary" disabled={busy || (info.tailscaleOnly && !hasTailscale)} onClick={() => call('/api/devices/pair', {})}>
                <QrIcon size={14} /> Pair a device
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-start gap-5">
              {link && <QrCode text={link.url} />}
              <div className="min-w-[220px] flex-1 space-y-3">
                <div className="flex items-center gap-1.5 text-[13.5px] font-medium">
                  <Smartphone size={15} /> Scan with your phone’s camera
                </div>
                <ol className="list-decimal space-y-1 pl-4 text-[12.5px] text-fg-2">
                  <li>{link?.tailscale ? 'Turn on Tailscale on the phone or tablet.' : `Connect the phone or tablet to the same Wi-Fi as ${THIS_COMPUTER}.`}</li>
                  <li>Point its camera at the code, open the link, and tap <b>Pair this device</b>.</li>
                  <li>Optional: Share → Add to Home Screen, for an app icon.</li>
                </ol>
                <div className="text-[12px] text-muted">
                  The code works once and expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}.
                </div>
                {live.urls.length > 1 && (
                  <Field label="Address">
                    <select className={inputCls} value={pick} onChange={(e) => setPick(Number(e.target.value))}>
                      {live.urls.map((u, i) => (
                        <option key={u.url} value={i}>
                          {new URL(u.url).hostname}
                          {u.tailscale ? ' (Tailscale, encrypted)' : ' (Wi-Fi)'}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {link && (
                  <Button size="sm" onClick={() => (copyText(link.url), toast('Pairing link copied. It works once, for 10 minutes.', 'ok'))}>
                    <Copy size={12} /> Copy link
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {info.enabled && (
        <div className="rounded-xl border border-line">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <div className="text-[13.5px] font-medium">Paired devices</div>
            {info.devices.length > 1 && (
              <Button size="sm" variant="ghost" onClick={() => call('/api/devices/remove', { all: true })}>
                Remove all
              </Button>
            )}
          </div>
          {info.devices.length === 0 ? (
            <div className="px-4 py-3 text-[12.5px] text-muted">None yet.</div>
          ) : (
            info.devices.map((d) => (
              <div key={d.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
                <Smartphone size={15} className="shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px]">{d.name}</div>
                  <div className="text-[11.5px] text-muted">
                    Paired {new Date(d.created).toLocaleDateString()} · last used {ago(d.lastSeen)}
                  </div>
                </div>
                <Button size="sm" variant="ghost" title="Sign this device out" aria-label={`Remove ${d.name}`} onClick={() => call('/api/devices/remove', { id: d.id })}>
                  <Trash2 size={13} /> Remove
                </Button>
              </div>
            ))
          )}
        </div>
      )}

      {info.enabled && !info.addresses.length && <p className="text-[12.5px] text-muted">{THIS_COMPUTER} isn’t on a network right now.</p>}
      {info.enabled && (
        <Field label="Port" hint="Change it if another program uses this one. Allow it in your firewall if devices can’t connect.">
          <div className="flex gap-2">
            <input className={`${inputCls} max-w-[140px]`} value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
            <Button disabled={busy || port === String(info.port)} onClick={() => call('/api/devices', { port: Number(port) })}>
              Apply
            </Button>
          </div>
        </Field>
      )}
    </div>
  );
}
