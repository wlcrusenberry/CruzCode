// Phones and tablets on your network (Settings → Phone & tablet). Off by default.
//
// How a device gets in: Cruz-Vibe on the computer shows a QR code holding a one-time pairing code (10 minutes, one use).
// The phone opens it, and Cruz-Vibe gives that phone its own key in a cookie that page scripts can't read (HttpOnly,
// SameSite=Strict). Only a hash of each key is stored. Every paired device is listed and can be removed on its own.
// No long-lived key ever appears in a link, a QR code, browser history or the config file.
//
// Over plain Wi-Fi the traffic itself is not encrypted (browsers won't trust a home server's certificate). Tailscale
// encrypts it, so "Tailscale only" refuses everything that doesn't arrive over Tailscale.
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import type { DevicesConfig, PairedDevice } from './config.ts';

export const DEVICE_PORT = 47830;
export const PAIR_MINUTES = 10;
const COOKIE = 'cruz_device';

const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
/** Tailscale (CGNAT range 100.64.0.0/10). */
export const isTailscale = (a: string) => /^(::ffff:)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a);

/** This computer's addresses on your networks (Wi-Fi, Ethernet, Tailscale), private ranges only. */
export function lanAddresses(): { address: string; tailscale: boolean }[] {
  const out = new Map<string, boolean>();
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4') continue;
      if (PRIVATE.test(a.address) || isTailscale(a.address)) out.set(a.address, isTailscale(a.address));
    }
  return [...out].map(([address, tailscale]) => ({ address, tailscale }));
}

/** This computer's name on the local network (Bonjour/mDNS), e.g. "Warrens-MacBook-Pro" for Warrens-MacBook-Pro.local. */
let localName: string | null = null;
export function localHostName(): string {
  if (localName !== null) return localName;
  let n = '';
  if (process.platform === 'darwin') {
    try {
      n = spawnSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 3000 }).stdout?.trim() ?? '';
    } catch {}
  }
  return (localName = (n || os.hostname()).replace(/\.local$/i, ''));
}

/** A phone may address Cruz-Vibe by an IP address or this computer's .local name, on the devices port, and nothing else
 *  (a web page's own domain name here would mean DNS rebinding). */
export function deviceHostOk(host: string | undefined, port: number): boolean {
  if (!host || !port) return false;
  const m = host.toLowerCase().match(/^(\[[0-9a-f:.]+\]|[^:]+)(?::(\d+))?$/);
  if (!m || Number(m[2] ?? 80) !== port) return false;
  const h = m[1];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.startsWith('[')) return true;
  return h === `${localHostName().toLowerCase()}.local`;
}

/** "iPhone · Safari", "iPad · Chrome", "Android phone · Chrome"… for the device list. */
export function deviceName(ua = ''): string {
  const kind = /iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile\//.test(ua))
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Android/.test(ua)
        ? /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
        : /Windows/.test(ua)
          ? 'Windows PC'
          : /Macintosh/.test(ua)
            ? 'Mac'
            : /Linux/.test(ua)
              ? 'Linux computer'
              : 'Device';
  const browser = /EdgA?\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? `${kind} · ${browser}` : kind;
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const cookieOf = (req: http.IncomingMessage): string => {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return '';
};

/** What Settings shows. */
export type DevicesInfo = {
  enabled: boolean;
  port: number;
  tailscaleOnly: boolean;
  running: boolean;
  error: string;
  addresses: { address: string; tailscale: boolean }[];
  /** While a pairing code is live: the links to put in the QR code, and when they stop working. */
  pair: { urls: { url: string; tailscale: boolean }[]; expires: number } | null;
  devices: { id: string; name: string; created: number; lastSeen?: number }[];
};

/**
 * The devices listener and everything about who may use it. `handle` serves an allowed request exactly as the app's
 * own server would; `cfg`/`save` read and write the `devices` section of the config.
 */
export function deviceAccess(opts: {
  handle: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  cfg: () => DevicesConfig;
  save: (d: DevicesConfig) => void;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}) {
  const log = opts.log ?? (() => {});
  let server: http.Server | null = null;
  let port = 0;
  let error = '';
  let pairing: { hash: string; expires: number; code: string } | null = null;
  const seen = new Map<string, number>(); // device id → when lastSeen was last saved

  const devices = (): PairedDevice[] => opts.cfg().devices ?? [];
  const deviceFor = (req: http.IncomingMessage): PairedDevice | null => {
    const k = cookieOf(req);
    if (!k || k.length > 200) return null;
    const h = Buffer.from(sha(k));
    return devices().find((d) => d.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(d.hash), h)) ?? null;
  };
  const touch = (d: PairedDevice) => {
    const now = Date.now();
    if (now - (seen.get(d.id) ?? 0) < 10 * 60_000) return;
    seen.set(d.id, now);
    const c = opts.cfg();
    opts.save({ ...c, devices: (c.devices ?? []).map((x) => (x.id === d.id ? { ...x, lastSeen: now } : x)) });
  };
  const page = (res: http.ServerResponse, code: number, title: string, body: string) => {
    res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' });
    res.end(
      `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>Cruz-Vibe</title>` +
        `<style>body{font:16px -apple-system,system-ui,sans-serif;background:#262624;color:#e8e6e3;display:grid;place-items:center;min-height:100dvh;margin:0;padding:24px;box-sizing:border-box;text-align:center}h1{font-size:20px}p{color:#b5b2ac;max-width:340px;line-height:1.45}</style></head>` +
        `<body><div><h1>${title}</h1><p>${body}</p></div></body></html>`,
    );
  };

  /** Requests on the devices port: pairing, then only paired devices, over the right network, by the right name. */
  const gate = (req: http.IncomingMessage, res: http.ServerResponse) => {
    req.on('error', () => {});
    res.on('error', () => {});
    if (!deviceHostOk(req.headers.host, port)) return page(res, 403, 'Not allowed', 'Open Cruz-Vibe by its address, as shown on your computer.');
    if (opts.cfg().tailscaleOnly && !isTailscale(req.socket.localAddress ?? ''))
      return page(res, 403, 'Use Tailscale', 'Cruz-Vibe on your computer only accepts devices connected through Tailscale. Turn Tailscale on here, then scan the code again.');
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://x');
    } catch {
      return page(res, 400, 'Bad link', '');
    }
    if (url.pathname === '/pair') {
      const valid = (code: string) =>
        !!pairing && pairing.expires > Date.now() && code.length === pairing.code.length && crypto.timingSafeEqual(Buffer.from(sha(code)), Buffer.from(pairing.hash));
      const expired = () => page(res, 401, 'This code has expired', 'Pairing codes work once, for ten minutes. On your computer, open Cruz-Vibe → Settings → Phone &amp; tablet and make a new one.');
      // Opening the link only shows a button: link previews and prefetchers load links, but never press buttons,
      // so they can't use up the one-time code. Pressing it (a POST from this page) pairs the device.
      if (req.method === 'GET') {
        const code = url.searchParams.get('c') ?? '';
        if (!valid(code)) return expired();
        const name = deviceName(String(req.headers['user-agent'] ?? ''));
        return page(
          res,
          200,
          'Pair with Cruz-Vibe?',
          `This ${name.split(' · ')[0]} will be able to use Cruz-Vibe on your computer until you remove it there.</p>` +
            `<form method="post" action="/pair"><input type="hidden" name="c" value="${code.replace(/[^\w-]/g, '')}">` +
            `<button style="font:inherit;font-weight:600;background:#c96442;color:#fff;border:0;border-radius:10px;padding:12px 22px;margin-top:8px">Pair this device</button></form><p>`,
        );
      }
      if (req.method !== 'POST') return page(res, 405, 'Not allowed', '');
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (d) => {
        raw += d;
        if (raw.length > 2000) req.destroy();
      });
      req.on('end', () => {
        const code = new URLSearchParams(raw).get('c') ?? '';
        if (!valid(code)) return expired();
        pairing = null; // one use
        const key = crypto.randomBytes(32).toString('base64url');
        const dev: PairedDevice = { id: crypto.randomBytes(6).toString('hex'), name: deviceName(String(req.headers['user-agent'] ?? '')), hash: sha(key), created: Date.now(), lastSeen: Date.now() };
        const c = opts.cfg();
        opts.save({ ...c, devices: [...(c.devices ?? []), dev] });
        log('info', `paired a device: ${dev.name}`);
        res.writeHead(303, {
          location: '/',
          'set-cookie': `${COOKIE}=${key}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${60 * 60 * 24 * 365}`,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        });
        res.end();
      });
      return;
    }
    const dev = deviceFor(req);
    if (!dev) {
      if (url.pathname.startsWith('/api/') || url.pathname === '/events') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'This device was signed out. Pair it again from Cruz-Vibe on your computer.' }));
      }
      return page(res, 401, 'Pair this device', 'On your computer, open Cruz-Vibe → Settings → Phone &amp; tablet, make a pairing code and scan it with this device’s camera.');
    }
    // requests that change things must come from Cruz-Vibe's own page (a custom header forces a CORS preflight,
    // which this server never grants), on top of the SameSite cookie
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-cruz-client'] !== '1') {
      res.writeHead(403, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'forbidden' }));
    }
    touch(dev);
    (req as any).cruzDevice = dev.id;
    opts.handle(req, res);
  };

  const stop = async () => {
    if (!server) return;
    const s = server;
    server = null;
    port = 0;
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.close(() => r()));
  };
  const restart = async () => {
    await stop();
    error = '';
    const d = opts.cfg();
    if (!d.enabled) return (pairing = null);
    const s = http.createServer(gate);
    s.on('clientError', (_e, sock) => sock.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject);
        s.listen(d.port ?? DEVICE_PORT, '0.0.0.0', () => (s.off('error', reject), resolve()));
      });
      s.on('error', (e) => log('warn', `devices: ${e.message}`));
      server = s;
      port = (s.address() as any).port;
      log('info', `phones and tablets can connect on port ${port}`);
    } catch (e: any) {
      error = e?.code === 'EADDRINUSE' ? `Port ${d.port ?? DEVICE_PORT} is in use by another program. Choose another port.` : (e?.message ?? String(e));
      log('warn', `devices: ${error}`);
    }
  };

  const info = (): DevicesInfo => {
    const d = opts.cfg();
    const addrs = lanAddresses().filter((a) => !d.tailscaleOnly || a.tailscale);
    const live = server && pairing && pairing.expires > Date.now() ? pairing : null;
    const link = (host: string) => `http://${host}:${port}/pair?c=${live!.code}`;
    return {
      enabled: !!d.enabled,
      port: d.port ?? DEVICE_PORT,
      tailscaleOnly: !!d.tailscaleOnly,
      running: !!server,
      error,
      addresses: addrs,
      pair: live
        ? {
            // Tailscale first: it's the encrypted route
            urls: [...addrs.sort((a, b) => Number(b.tailscale) - Number(a.tailscale)).map((a) => ({ url: link(a.address), tailscale: a.tailscale })), ...(d.tailscaleOnly ? [] : [{ url: link(`${localHostName()}.local`), tailscale: false }])],
            expires: live.expires,
          }
        : null,
      devices: (d.devices ?? []).map(({ id, name, created, lastSeen }) => ({ id, name, created, lastSeen })),
    };
  };

  return {
    restart,
    info,
    /** A new pairing code (the old one stops working). */
    pair() {
      const code = crypto.randomBytes(9).toString('base64url');
      pairing = { code, hash: sha(code), expires: Date.now() + PAIR_MINUTES * 60_000 };
      return info();
    },
    /** Sign out one device, or all of them; open connections are dropped so they re-check at once. */
    remove(id: string | 'all') {
      const c = opts.cfg();
      opts.save({ ...c, devices: id === 'all' ? [] : (c.devices ?? []).filter((d) => d.id !== id) });
      server?.closeAllConnections?.();
      return info();
    },
    port: () => port,
    close: () => {
      server?.closeAllConnections?.();
      server?.close();
      server = null;
    },
  };
}
