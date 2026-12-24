// The connection between two paired computers (Settings → Sync): pairing with a one-time code, and encrypted messages.
// Nothing here knows what is synced (syncdata.ts) or when (sync.ts).
//
// Pairing: one computer shows a 16-character code (80 random bits, ten minutes, one use). Both turn it into a key with
// scrypt and use that key only to exchange fresh X25519 keys; the pair's lasting secret comes from that exchange. The
// code itself never crosses the network, and knowing it later doesn't open old traffic.
//
// Every sync opens a session: another X25519 exchange under the pair's secret, then AES-256-GCM messages that carry a
// counter and a direction, so they can't be read, changed, replayed or reflected. This holds on any network; Tailscale
// is what makes the other computer reachable away from home, not what keeps the data private.
import http from 'node:http';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import os from 'node:os';
import zlib from 'node:zlib';
import { isTailscale, lanAddresses } from './devices.ts';

export const PAIR_MS = 10 * 60_000;
const MAX_BODY = 192_000_000;
const MAX_PAIR_BODY = 20_000;
const SESSION_IDLE = 90_000;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // no I, L, O, U

export type Hello = { name: string; version: string; addresses: string[]; port: number };
export type Reply = { json: any; bin?: Buffer };
export class SyncError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ---------- codes ----------
export function newCode(): string {
  const b = crypto.randomBytes(16);
  const s = [...b].map((x) => ALPHABET[x & 31]).join('');
  return s.match(/.{4}/g)!.join('-');
}
/** What a person typed, as the code it means (O → 0, I and L → 1, spaces and dashes ignored), or ''. */
export function readCode(typed: unknown): string {
  const s = String(typed ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return s.length === 16 && [...s].every((c) => ALPHABET.includes(c)) ? s : '';
}
const codeKey = (code: string, app: string): Promise<Buffer> =>
  new Promise((ok, no) => crypto.scrypt(readCode(code), `cruz-sync-pair-1:${app}`, 32, { N: 32768, r: 8, p: 1, maxmem: 64 << 20 }, (e, k) => (e ? no(e) : ok(k))));

// ---------- sealing ----------
export function seal(key: Buffer, data: Buffer, label: string): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(label));
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]);
}
export function unseal(key: Buffer, box: Buffer, label: string): Buffer {
  if (box.length < 28) throw new SyncError('sealed', 'That message was damaged.');
  const d = crypto.createDecipheriv('aes-256-gcm', key, box.subarray(0, 12));
  d.setAAD(Buffer.from(label));
  d.setAuthTag(box.subarray(box.length - 16));
  try {
    return Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]);
  } catch {
    throw new SyncError('sealed', 'That message couldn’t be opened.');
  }
}
const sealJson = (k: Buffer, v: any, label: string) => seal(k, Buffer.from(JSON.stringify(v)), label);
const openJson = (k: Buffer, b: Buffer, label: string) => JSON.parse(unseal(k, b, label).toString('utf8'));

/** One message: its JSON (packed when that helps) and, after it, raw bytes. */
export function pack(json: any, bin?: Buffer): Buffer {
  let j = Buffer.from(JSON.stringify(json));
  const zip = j.length > 1000;
  if (zip) j = zlib.gzipSync(j, { level: 4 });
  const head = Buffer.alloc(5);
  head.writeUInt32BE(j.length);
  head[4] = zip ? 1 : 0;
  return Buffer.concat(bin ? [head, j, bin] : [head, j]);
}
export function unpack(b: Buffer): Reply {
  const n = b.length >= 5 ? b.readUInt32BE(0) : Infinity;
  if (n > b.length - 5) throw new SyncError('sealed', 'That message was damaged.');
  let j = b.subarray(5, 5 + n);
  if (b[4] === 1) j = zlib.gunzipSync(j, { maxOutputLength: MAX_BODY });
  return { json: JSON.parse(j.toString('utf8')), ...(b.length > 5 + n ? { bin: b.subarray(5 + n) } : {}) };
}

const newPair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), key: privateKey };
};
const shared = (key: crypto.KeyObject, theirs: string, salt: Buffer, info: string) => {
  const pub = crypto.createPublicKey({ key: Buffer.from(String(theirs), 'base64'), type: 'spki', format: 'der' });
  if (pub.asymmetricKeyType !== 'x25519') throw new SyncError('sealed', 'That message was damaged.');
  return Buffer.from(crypto.hkdfSync('sha256', crypto.diffieHellman({ privateKey: key, publicKey: pub }), salt, info, 32));
};

// ---------- names and addresses ----------
const hello = (h: any): Hello => ({
  name: String(h?.name ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60) || 'Other computer',
  version: String(h?.version ?? '').slice(0, 20),
  addresses: (Array.isArray(h?.addresses) ? h.addresses : []).map(String).filter(okAddress).slice(0, 12),
  port: Number.isInteger(h?.port) && h.port > 0 && h.port < 65536 ? h.port : 0,
});
const LOCAL4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.)/;
/** Only your own networks: private ranges, Tailscale, and this computer itself. Never the open internet. */
export function nearby(address: string | undefined): boolean {
  const a = String(address ?? '').replace(/^::ffff:/i, '');
  return LOCAL4.test(a) || isTailscale(a) || a === '::1' || /^fe80:/i.test(a) || /^fd/i.test(a);
}
/** An address a person or the other computer may give: a private or Tailscale IPv4, or a name (.local, MagicDNS). */
export function okAddress(a: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return a.split('.').every((x) => Number(x) < 256) && nearby(a);
  return a.length <= 120 && /^(?=.*[a-z])[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(a);
}

// ---------- the listening side ----------
type Session = { pair: string; key: Buffer; seen: number; used: number };
export type LinkHost = {
  app: string;
  me: () => Hello;
  /** the lasting secret of a pair, or null when that computer isn't paired (any more) */
  secret: (pair: string) => Buffer | null;
  paired: (p: { pair: string; secret: Buffer; hello: Hello }) => void;
  /** answers one message from a paired computer */
  answer: (pair: string, session: string, msg: Reply) => Promise<Reply>;
  opened?: (pair: string, hello: Hello) => void;
  log?: (level: 'info' | 'warn', msg: string) => void;
};

export function syncServer(host: LinkHost) {
  let server: http.Server | null = null;
  let finder: dgram.Socket | null = null;
  let offer: { code: string; key: Promise<Buffer>; expires: number; tries: number } | null = null;
  const sessions = new Map<string, Session>();
  const live = () => (offer && offer.expires > Date.now() ? offer : (offer = null));

  const body = (req: http.IncomingMessage, max: number): Promise<Buffer> =>
    new Promise((ok, no) => {
      const parts: Buffer[] = [];
      let n = 0;
      req.on('data', (d: Buffer) => {
        n += d.length;
        if (n > max) (req.destroy(), no(new SyncError('big', 'That is too large to sync.')));
        else parts.push(d);
      });
      req.on('end', () => ok(Buffer.concat(parts)));
      req.on('error', no);
      req.on('aborted', () => no(new SyncError('gone', 'The connection ended.')));
    });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const say = (code: number, b?: Buffer | string) => (res.writeHead(code, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' }), res.end(b));
    if (!nearby(req.socket.remoteAddress) || req.method !== 'POST' || req.headers['x-cruz-sync'] !== host.app) return say(404);
    if (req.url === '/pair') {
      const o = live();
      if (!o) return say(410);
      const raw = await body(req, MAX_PAIR_BODY);
      const key = await o.key;
      let ask: any;
      try {
        ask = openJson(key, raw, 'pair-ask');
      } catch {
        if (++o.tries >= 10 && offer === o) offer = null; // someone is guessing
        return say(403);
      }
      if (offer !== o) return say(410); // used meanwhile
      offer = null;
      const mine = newPair();
      const pair = crypto.randomBytes(9).toString('base64url');
      const secret = shared(mine.key, ask.pub, key, 'cruz-sync-secret-1');
      host.paired({ pair, secret, hello: hello({ ...ask.hello, addresses: [plain(req.socket.remoteAddress), ...(ask.hello?.addresses ?? [])] }) });
      return say(200, sealJson(key, { pub: mine.pub, pair, hello: host.me() }, 'pair-answer'));
    }
    if (req.url === '/open') {
      const pair = String(req.headers['x-pair'] ?? '');
      const secret = /^[\w-]{12}$/.test(pair) ? host.secret(pair) : null;
      if (!secret) return say(401);
      const raw = await body(req, MAX_PAIR_BODY);
      let ask: any;
      try {
        ask = openJson(secret, raw, `open-ask:${pair}`);
      } catch {
        return say(401);
      }
      const mine = newPair();
      const id = crypto.randomBytes(12).toString('base64url');
      const now = Date.now();
      for (const [k, s] of sessions) if (now - s.used > SESSION_IDLE) sessions.delete(k);
      // a recording of an old request can open sessions nobody can use: they must not pile up
      const same = [...sessions].filter(([, s]) => s.pair === pair).sort((a, b) => a[1].used - b[1].used);
      while (same.length > 3) sessions.delete(same.shift()![0]);
      sessions.set(id, { pair, key: shared(mine.key, ask.pub, secret, `cruz-sync-session-1:${id}`), seen: 0, used: now });
      host.opened?.(pair, hello({ ...ask.hello, addresses: [plain(req.socket.remoteAddress), ...(ask.hello?.addresses ?? [])] }));
      return say(200, sealJson(secret, { pub: mine.pub, id, hello: host.me(), echo: ask.nonce }, `open-answer:${pair}`));
    }
    if (req.url === '/m') {
      const id = String(req.headers['x-session'] ?? '');
      const s = sessions.get(id);
      const n = Number(req.headers['x-n']);
      if (!s || Date.now() - s.used > SESSION_IDLE || !host.secret(s.pair)) return say(401);
      if (!Number.isInteger(n) || n <= s.seen) return say(401);
      const raw = await body(req, MAX_BODY);
      let msg: Reply;
      try {
        msg = unpack(unseal(s.key, raw, `to:${id}:${n}`));
      } catch {
        return say(401);
      }
      if (n <= s.seen) return say(401); // two copies at once
      s.seen = n;
      s.used = Date.now();
      let out: Reply;
      try {
        out = await host.answer(s.pair, id, msg);
      } catch (e: any) {
        out = { json: { error: String(e?.message ?? e).slice(0, 400), code: e?.code && e instanceof SyncError ? e.code : 'failed' } };
      }
      s.used = Date.now();
      return say(200, seal(s.key, pack(out.json, out.bin), `from:${id}:${n}`));
    }
    say(404);
  }

  function find(on: boolean) {
    try {
      finder?.close();
    } catch {} // it closed itself: its port was taken
    finder = null;
    if (!on || !server) return;
    // while a code is showing, answer "is a CruzCode here waiting to be paired?" on the local network. It says only yes.
    const port = (server.address() as any).port;
    const u = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    u.on('error', () => u.close());
    u.on('message', (m, from) => {
      if (live() && nearby(from.address) && m.toString('utf8') === `cruz-sync?${host.app}`) u.send(`cruz-sync!${host.app}`, from.port, from.address);
    });
    u.bind(port);
    u.unref();
    finder = u;
  }

  return {
    async start(port: number): Promise<void> {
      if (server) return;
      const s = http.createServer((req, res) => {
        req.on('error', () => {});
        res.on('error', () => {});
        handle(req, res).catch((e) => {
          host.log?.('warn', `sync: ${e?.message ?? e}`);
          if (!res.headersSent) res.writeHead(400);
          res.end();
        });
      });
      s.on('clientError', (_e, sock) => sock.destroy());
      await new Promise<void>((ok, no) => {
        s.once('error', no);
        s.listen(port, '0.0.0.0', () => (s.off('error', no), ok()));
      });
      s.on('error', (e) => host.log?.('warn', `sync: ${e.message}`));
      server = s;
    },
    stop() {
      find(false);
      offer = null;
      sessions.clear();
      server?.closeAllConnections?.();
      server?.close();
      server = null;
    },
    running: () => !!server,
    port: () => (server ? ((server.address() as any).port as number) : 0),
    /** A new code (an earlier one stops working). */
    offer() {
      const code = newCode();
      offer = { code, key: codeKey(code, host.app), expires: Date.now() + PAIR_MS, tries: 0 };
      find(true);
      return { code, expires: offer.expires };
    },
    offered: () => {
      const o = live();
      return o ? { code: o.code, expires: o.expires } : null;
    },
    cancel() {
      offer = null;
      find(false);
    },
    drop(pair: string) {
      for (const [k, s] of sessions) if (s.pair === pair) sessions.delete(k);
    },
  };
}
const plain = (a: string | undefined) => String(a ?? '').replace(/^::ffff:/i, '');

// ---------- the calling side ----------
const LOST = 'The connection to the other computer was lost. What arrived is kept, and the next sync carries on from there.';
/** One POST to another computer. `connectMs` is how long to wait for it to pick up, `idleMs` for silence after that. */
function post(address: string, port: number, path: string, headers: Record<string, string>, data: Buffer, o: { connectMs: number; idleMs: number; signal?: AbortSignal }): Promise<{ status: number; body: Buffer }> {
  return new Promise((ok, no) => {
    const req = http.request({ host: address, port, path, method: 'POST', headers: { ...headers, 'content-length': String(data.length) }, signal: o.signal, agent: false });
    let through = false;
    const slow = setTimeout(() => req.destroy(new SyncError('unreachable', 'It didn’t answer.')), o.connectMs);
    req.on('socket', (s) => {
      s.setNoDelay(true);
      s.once('connect', () => ((through = true), clearTimeout(slow)));
    });
    req.setTimeout(o.idleMs, () => req.destroy(new SyncError('gone', LOST)));
    req.on('error', (e: any) => (clearTimeout(slow), no(o.signal?.aborted ? new SyncError('stopped', 'Stopped.') : e instanceof SyncError ? e : through ? new SyncError('gone', LOST) : new SyncError('unreachable', 'The other computer couldn’t be reached.'))));
    req.on('response', (r) => {
      const parts: Buffer[] = [];
      let n = 0;
      r.on('data', (d: Buffer) => {
        n += d.length;
        if (n > MAX_BODY) req.destroy(new SyncError('big', 'That is too large to sync.'));
        else parts.push(d);
      });
      r.on('end', () => ok({ status: r.statusCode ?? 0, body: Buffer.concat(parts) }));
      r.on('error', () => no(new SyncError('gone', LOST)));
    });
    req.end(data);
  });
}

/** Local computers showing a code now (they answer a broadcast). */
export function askNetwork(app: string, port: number, ms = 1500, targets?: string[]): Promise<string[]> {
  return new Promise((done) => {
    const found = new Set<string>();
    const u = dgram.createSocket('udp4');
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      try {
        u.close();
      } catch {}
      done([...found]);
    };
    u.on('error', end);
    u.on('message', (m, from) => void (m.toString('utf8') === `cruz-sync!${app}` && nearby(from.address) && found.add(from.address)));
    u.bind(0, () => {
      try {
        u.setBroadcast(true);
      } catch {}
      const to = targets ?? ['255.255.255.255', ...broadcasts()];
      const send = () => over || to.forEach((t) => u.send(`cruz-sync?${app}`, port, t, () => {}));
      send();
      setTimeout(send, ms / 3);
    });
    setTimeout(end, ms);
  });
}
function broadcasts(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4' || isTailscale(a.address) || !LOCAL4.test(a.address)) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.push(ip.map((x, i) => (x & mask[i]) | (~mask[i] & 255)).join('.'));
    }
  return out;
}
export const myAddresses = () => lanAddresses().sort((a, b) => Number(a.tailscale) - Number(b.tailscale)).map((a) => a.address);

/** Pair using the code the other computer shows, trying each address. */
export async function join(o: { code: string; app: string; me: Hello; addresses: string[]; port: number }): Promise<{ pair: string; secret: Buffer; hello: Hello; address: string }> {
  if (!readCode(o.code)) throw new SyncError('code', 'That code isn’t complete. It has 16 letters and numbers, like ABCD-2345-EFGH-6789.');
  const key = await codeKey(o.code, o.app);
  const mine = newPair();
  let wrong = false;
  let expired = false;
  const tried = [...new Set(o.addresses)].filter(okAddress);
  // all at once: a computer that is off takes seconds to give up on
  const answers = await Promise.all(
    tried.map(async (address) => {
      try {
        const r = await post(address, o.port, '/pair', { 'x-cruz-sync': o.app }, sealJson(key, { pub: mine.pub, hello: o.me }, 'pair-ask'), { connectMs: 5000, idleMs: 15_000 });
        if (r.status === 200) return { address, a: openJson(key, r.body, 'pair-answer') };
        if (r.status === 403) wrong = true;
        if (r.status === 410) expired = true;
      } catch {}
      return null;
    }),
  );
  const got = answers.find((x) => x && /^[\w-]{12}$/.test(String(x.a.pair)));
  if (got) {
    const h = hello(got.a.hello);
    return { pair: got.a.pair, secret: shared(mine.key, got.a.pub, key, 'cruz-sync-secret-1'), hello: { ...h, addresses: [...new Set([got.address, ...h.addresses])] }, address: got.address };
  }
  if (wrong) throw new SyncError('code', 'That isn’t the code the other computer is showing. Check it and try again.');
  if (expired) throw new SyncError('code', 'That code has expired or was already used. Make a new one on the other computer.');
  throw new SyncError('unreachable', 'The other computer wasn’t found.');
}

export type Link = { hello: Hello; address: string; call: (json: any, bin?: Buffer) => Promise<Reply>; bytes: () => { sent: number; got: number } };
/** Open a session with a paired computer at the first address that answers for it. */
export async function dial(o: { pair: string; secret: Buffer; app: string; me: Hello; addresses: string[]; maybe?: string[]; port: number; signal?: AbortSignal }): Promise<Link> {
  const mine = newPair();
  const nonce = crypto.randomBytes(16).toString('base64');
  let refused = false;
  const tries = [...new Set([...o.addresses, ...(o.maybe ?? [])])].filter(okAddress).map(async (address) => {
    const r = await post(address, o.port, '/open', { 'x-cruz-sync': o.app, 'x-pair': o.pair }, sealJson(o.secret, { pub: mine.pub, nonce, hello: o.me }, `open-ask:${o.pair}`), { connectMs: 5000, idleMs: 15_000, signal: o.signal });
    if (r.status === 401 && o.addresses.includes(address)) refused = true; // one of `maybe` is just another computer
    if (r.status !== 200) throw new SyncError('unreachable', 'No answer.');
    const a = openJson(o.secret, r.body, `open-answer:${o.pair}`);
    if (a.echo !== nonce) throw new SyncError('sealed', 'An old answer.');
    return { address, a };
  });
  let got: { address: string; a: any };
  try {
    got = await Promise.any(tries);
  } catch {
    if (o.signal?.aborted) throw new SyncError('stopped', 'Stopped.');
    if (refused) throw new SyncError('unpaired', 'The other computer no longer has this pairing. Remove it here, then pair again.');
    throw new SyncError('unreachable', 'The other computer couldn’t be reached. Check that it is on and awake with the app open, and that both are on the same network or connected to Tailscale.');
  }
  const { address, a } = got;
  const key = shared(mine.key, a.pub, o.secret, `cruz-sync-session-1:${a.id}`);
  let n = 0;
  let sent = 0;
  let recv = 0;
  return {
    hello: hello(a.hello),
    address,
    bytes: () => ({ sent, got: recv }),
    async call(json, bin) {
      const i = ++n;
      const box = seal(key, pack(json, bin), `to:${a.id}:${i}`);
      const r = await post(address, o.port, '/m', { 'x-cruz-sync': o.app, 'x-session': a.id, 'x-n': String(i) }, box, { connectMs: 10_000, idleMs: 60_000, signal: o.signal });
      if (r.status !== 200) throw new SyncError('gone', 'The other computer ended the connection. Sync again to carry on where it stopped.');
      sent += box.length;
      recv += r.body.length;
      const m = unpack(unseal(key, r.body, `from:${a.id}:${i}`));
      if (m.json?.error) throw new SyncError(String(m.json.code ?? 'failed'), String(m.json.error));
      return m;
    },
  };
}
