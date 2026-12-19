// Settings → Phone & tablet: let your phone or tablet use Cruz over your network. Off by default. Devices get their
// own key (separate from this app's), which you can replace at any time to sign them all out. The layout adapts
// to each device on its own.
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Smartphone, RefreshCw, Copy, AlertTriangle } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Button, Field, inputCls, Toggle, Spinner, copyText } from './ui';
import { THIS_COMPUTER } from '../lib/platform';

type Info = { enabled: boolean; port: number; running: boolean; error: string; urls: string[]; addresses: string[] };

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
    <svg viewBox={`0 0 ${path.n} ${path.n}`} width={size} height={size} role="img" aria-label="QR code to open Cruz on your phone" className="rounded-lg" shapeRendering="crispEdges">
      <rect width={path.n} height={path.n} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}

export function Devices() {
  const [info, setInfo] = useState<Info | null>(null);
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(0);
  const toast = (t: string, k?: 'ok' | 'err') => useStore.getState().toast(t, k);
  const load = () =>
    api<Info>('/api/devices').then(
      (r) => (setInfo(r), setPort(String(r.port))),
      (e) => toast(e.message, 'err'),
    );
  useEffect(() => {
    void load();
  }, []);
  const save = async (body: any) => {
    setBusy(true);
    try {
      const r = await api<Info>('/api/devices', body);
      setInfo(r);
      setPort(String(r.port));
      if (r.error) toast(r.error, 'err');
      return r;
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  if (!info) return <Spinner />;
  const url = info.urls[Math.min(pick, info.urls.length - 1)];
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Phone & tablet</h2>
        <p className="mt-1 text-[13px] text-fg-2">
          Use Cruz from your phone or tablet while {THIS_COMPUTER} is on. Everything still runs here, on your models; the other device just shows it, laid out for its screen. On a computer, phone or tablet, Cruz adapts by itself.
        </p>
      </div>
      <div className="rounded-xl border border-line p-4">
        <Toggle on={info.enabled} onChange={(v) => save({ enabled: v })} label="Let devices on my network use Cruz" />
        {info.enabled && (
          <div className="mt-2 flex items-start gap-2 rounded-lg bg-warn/10 p-2.5 text-[12px] text-fg-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
            <span>
              Anyone with the link below can use Cruz as you, including running commands in your projects. Share it only with your own devices, and use this only on networks you trust (home Wi-Fi, or Tailscale when away). Replace the key to sign every device out.
            </span>
          </div>
        )}
      </div>
      {info.enabled && info.error && <div className="rounded-xl border border-err/40 bg-err/10 p-3 text-[13px]">{info.error}</div>}
      {info.running && url && (
        <div className="flex flex-wrap items-start gap-5 rounded-xl border border-line p-4">
          <QrCode text={url} />
          <div className="min-w-[220px] flex-1 space-y-3">
            <div className="flex items-center gap-1.5 text-[13.5px] font-medium">
              <Smartphone size={15} /> Scan with your phone's camera
            </div>
            <ol className="list-decimal space-y-1 pl-4 text-[12.5px] text-fg-2">
              <li>Connect the phone or tablet to the same network as {THIS_COMPUTER}.</li>
              <li>Point its camera at the code and open the link.</li>
              <li>Optional: Share → Add to Home Screen, for an app icon.</li>
            </ol>
            {info.urls.length > 1 && (
              <Field label="Address">
                <select className={inputCls} value={pick} onChange={(e) => setPick(Number(e.target.value))}>
                  {info.urls.map((u, i) => (
                    <option key={u} value={i}>
                      {new URL(u).host}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => (copyText(url), toast('Link copied', 'ok'))}>
                <Copy size={12} /> Copy link
              </Button>
              <Button size="sm" disabled={busy} onClick={async () => (await save({ rotate: true })) && toast('New key made. Devices using the old link are signed out.', 'ok')}>
                <RefreshCw size={12} /> Replace key
              </Button>
            </div>
          </div>
        </div>
      )}
      {info.enabled && !info.addresses.length && <p className="text-[12.5px] text-muted">{THIS_COMPUTER} isn't on a network right now.</p>}
      {info.enabled && (
        <Field label="Port" hint="Change it if another program uses this one. Allow it in your firewall if devices can't connect.">
          <div className="flex gap-2">
            <input className={`${inputCls} max-w-[140px]`} value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
            <Button disabled={busy || port === String(info.port)} onClick={() => save({ port: Number(port) })}>
              Apply
            </Button>
          </div>
        </Field>
      )}
    </div>
  );
}
