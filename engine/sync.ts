// Sync two computers (Settings → Sync): pairing, "Sync now", and syncing by itself once the user has agreed to its notice.
//   synclink.ts  the encrypted connection       syncdata.ts  what syncs and how versions merge
//
// The computer that starts a sync does the deciding: it compares both sides with what they had after the last sync, sends
// and fetches what changed, merges what changed on both, then both note what they now share. If it is cut short, nothing
// is half-written, and the next sync carries on from there.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newerVersion } from './config.ts';
import { dataDir, writeAtomic } from './paths.ts';
import { deleteKey, getKey, setKey } from './keys.ts';
import { askNetwork, dial, join, myAddresses, okAddress, syncServer, SyncError } from './synclink.ts';
import type { Hello, Link, Reply } from './synclink.ts';
import { mergeItem, okKey, planSync, syncData } from './syncdata.ts';
import type { Base, DataHost, Item, Kept, Plan, Sent } from './syncdata.ts';
import { installTailscale, tailscale } from './tailscale.ts';

/** Which wording of the automatic-sync notice the user agreed to (Sync.tsx shows it). Raise it when it changes. */
export const AUTO_SYNC_NOTICE = 1;
export const SYNC_PORTS = { cruzcode: 47831, studio: 47832 } as const;
const PIECE = 1_000_000;
const BATCH = 4_000_000;
const TICK = () => Number(process.env.CRUZ_SYNC_TICK_MS) || 10_000;
const EVERY = () => TICK() * 12; // look at the other computer this often even when nothing changed here
/** So many deletions at once are more likely a mistake (or an emptied folder) than meant: ask first. */
const MANY = { count: 10, share: 0.25 };

export type SyncResult = { at: number; ms: number; got: number; sent: number; merged: number; removedHere: number; removedThere: number; files: number; bytes: number; skipped: string[]; by: 'here' | 'there' };
export type SyncPair = {
  id: string;
  name: string;
  version: string;
  addresses: string[];
  port: number;
  created: number;
  /** sync by itself; `agreed`: which wording of its notice was agreed to, and when */
  auto?: boolean;
  agreed?: { notice: number; at: number };
  last?: SyncResult;
  /** what went wrong last time, until a sync works */
  problem?: { at: number; code: string; text: string };
  /** measured: bytes a second */
  speed?: number;
};
export type SyncProgress = { pair: string; phase: 'connecting' | 'comparing' | 'backup' | 'items' | 'files' | 'finishing'; done: number; total: number; bytes: number; totalBytes: number; by: 'here' | 'there' };
type Saved = { name?: string; pairs: SyncPair[]; kept: Kept[] };

export type SyncHost = DataHost & {
  app: 'cruzcode' | 'studio';
  appName: string;
  version: string;
  computer: string;
  docker: boolean;
  backup: () => void;
  open: (file: string) => void;
  broadcast: (e: any) => void;
  /** chats, projects or bots changed: the window needs a new list */
  refresh: () => void;
  log: (level: 'info' | 'warn', msg: string) => void;
};

const fail = (code: string, text: string) => new SyncError(code, text);

export function syncApi(host: SyncHost) {
  const dir = () => path.join(dataDir(), 'sync');
  const file = () => path.join(dir(), 'pairs.json');
  const baseFile = (pair: string) => path.join(dir(), `${pair}.base.json`);
  const data = syncData(host);

  // ---------- what is saved ----------
  let saved: Saved | null = null;
  const mem = (): Saved => {
    if (saved) return saved;
    let j: any = {};
    try {
      j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    } catch {}
    const pairs = (Array.isArray(j?.pairs) ? j.pairs : []).filter((p: any) => p && /^[\w-]{12}$/.test(String(p.id)) && Array.isArray(p.addresses));
    return (saved = { name: typeof j?.name === 'string' ? j.name : undefined, pairs, kept: Array.isArray(j?.kept) ? j.kept : [] });
  };
  const save = () => {
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
    writeAtomic(file(), JSON.stringify(mem(), null, 1), 0o600);
  };
  const pairOf = (id: unknown) => mem().pairs.find((p) => p.id === id);
  const secrets = new Map<string, Buffer>();
  const secret = (id: string): Buffer | null => {
    if (!pairOf(id)) return null;
    const had = secrets.get(id);
    if (had) return had;
    const k = getKey(`sync-${id}`)?.secret;
    const b = k ? Buffer.from(k, 'base64') : null;
    if (!b || b.length !== 32) return null;
    secrets.set(id, b);
    return b;
  };
  const readBase = (pair: string): Base | null => {
    try {
      const j = JSON.parse(fs.readFileSync(baseFile(pair), 'utf8'));
      return typeof j?.rev === 'string' && j.items && typeof j.items === 'object' ? j : null;
    } catch {
      return null;
    }
  };
  /** Note what both computers have now. Items left out this time keep what was noted before. */
  const writeBase = (pair: string, rev: string, items: Record<string, string>) => {
    const old = readBase(pair)?.items ?? {};
    const out: Base = { rev, items: {} };
    for (const [k, h] of Object.entries(items)) {
      if (!okKey(k) || typeof h !== 'string') continue;
      out.items[k] = old[k]?.h === h ? old[k] : { h, v: data.get(k)?.h === h ? data.baseValue(k) : undefined };
    }
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
    writeAtomic(baseFile(pair), JSON.stringify(out), 0o600);
  };

  // ---------- this computer ----------
  const port = () => Number(process.env.CRUZ_SYNC_PORT) || SYNC_PORTS[host.app];
  const me = (): Hello => ({ name: mem().name || host.computer, version: host.version, addresses: myAddresses(), port: server.port() || port() });
  let error = '';
  const learn = (id: string, h: Hello) => {
    const p = pairOf(id);
    if (!p) return;
    const addresses = [...new Set([...h.addresses, ...p.addresses])].filter(okAddress).slice(0, 12);
    const next = { name: h.name, version: h.version, port: h.port || p.port, addresses };
    if (JSON.stringify(next) === JSON.stringify({ name: p.name, version: p.version, port: p.port, addresses: p.addresses })) return;
    Object.assign(p, next);
    save();
  };
  const addPair = (id: string, key: Buffer, h: Hello, defPort: number) => {
    setKey(`sync-${id}`, { secret: key.toString('base64') });
    secrets.set(id, key);
    mem().pairs.push({ id, name: h.name, version: h.version, addresses: h.addresses, port: h.port || defPort, created: Date.now() });
    save();
    host.log('info', `sync: paired with a computer (${h.version})`);
    changed();
  };
  const server = syncServer({
    app: host.app,
    me,
    secret,
    paired: ({ pair, secret: s, hello }) => (addPair(pair, s, hello, port()), server.cancel()),
    opened: learn,
    answer: (pair, session, msg) => answer(pair, session, msg),
    log: host.log,
  });
  /** Listen while there is a computer to listen for. */
  const listen = async () => {
    if (host.docker || server.running()) return;
    error = '';
    try {
      await server.start(port());
    } catch (e: any) {
      error = e?.code === 'EADDRINUSE' ? `Another program is using the port sync needs (${port()}), so other computers can’t reach this one. Close it, then restart ${host.appName}.` : String(e?.message ?? e);
      host.log('warn', `sync: ${error}`);
    }
  };

  // ---------- one sync at a time, whoever starts it ----------
  let mine: { pair: string; stop: AbortController } | null = null;
  let theirs: { pair: string; session: string; until: number; wanted: Set<string> | null; got: number; removed: number; bytes: number; from: number } | null = null;
  let progress: SyncProgress | null = null;
  const held = () => (theirs && theirs.until > Date.now() ? theirs : ((theirs = null), null));
  let told = 0;
  const show = (p: SyncProgress | null, now = false) => {
    progress = p;
    if (!now && p && Date.now() - told < 200) return;
    told = Date.now();
    host.broadcast({ type: 'sync_progress', progress: p });
  };
  const changed = () => host.broadcast({ type: 'sync' });

  /** Messages from the computer that started a sync. */
  async function answer(pair: string, session: string, m: Reply): Promise<Reply> {
    const q = m.json ?? {};
    const p = pairOf(pair)!;
    if (q.op === 'start') {
      sameVersion(p.name, String(q.version ?? ''));
      if (!q.peek) {
        if (mine || (held() && theirs!.session !== session)) throw fail('busy', `${me().name} is syncing already. Try again in a moment.`);
        if (!readBase(pair)) host.backup();
        theirs = { pair, session, until: Date.now() + 90_000, wanted: null, got: 0, removed: 0, bytes: 0, from: Date.now() };
        show({ pair, phase: 'comparing', done: 0, total: 0, bytes: 0, totalBytes: 0, by: 'there' }, true);
      }
      const b = readBase(pair);
      return { json: { ...data.manifest(), clock: Date.now(), rev: b?.rev ?? null, ...(q.rev && b && b.rev !== q.rev ? { base: Object.fromEntries(Object.entries(b.items).map(([k, x]) => [k, x.h])) } : {}) } };
    }
    if (q.op === 'probe') return { json: { ok: true } };
    if (q.op === 'sizes') return { json: { files: data.filesFor(list(q.refs)) } };
    const t = held();
    if (!t || t.session !== session) throw fail('gone', 'That sync has ended. Start it again.');
    t.until = Date.now() + 90_000;
    switch (q.op) {
      case 'get':
        return { json: { items: list(q.keys).map((k) => data.get(k)).filter(Boolean) } };
      case 'put': {
        const out: Record<string, string> = {};
        for (const s of Array.isArray(q.items) ? q.items : []) {
          const why = attempt(() => data.put(s));
          if (why) out[String(s?.k)] = why;
          else t.got++;
        }
        show({ pair, phase: 'items', done: t.got, total: 0, bytes: 0, totalBytes: 0, by: 'there' });
        return { json: { failed: out } };
      }
      case 'drop': {
        const out: Record<string, string> = {};
        for (const s of Array.isArray(q.items) ? q.items : []) {
          const why = attempt(() => data.remove(String(s?.k), String(s?.h)));
          if (why) out[String(s?.k)] = why;
          else t.removed++;
        }
        return { json: { failed: out } };
      }
      case 'after':
        t.wanted = new Set(data.missing());
        return { json: { ...data.manifest(), missing: [...t.wanted] } };
      case 'read':
        return { json: { ok: true }, bin: data.read(String(q.f), int(q.at), Math.min(int(q.len), PIECE)) };
      case 'write':
        data.write(String(q.f), int(q.at), m.bin ?? Buffer.alloc(0), q.last === true, (r) => !!t.wanted?.has(r));
        t.bytes += m.bin?.length ?? 0;
        show({ pair, phase: 'files', done: 0, total: 0, bytes: t.bytes, totalBytes: 0, by: 'there' });
        return { json: { ok: true } };
      case 'end': {
        writeBase(pair, String(q.rev), q.items ?? {});
        const r = q.result ?? {};
        p.last = { at: Date.now(), ms: int(r.ms), got: int(r.sent), sent: int(r.got), merged: int(r.merged), removedHere: int(r.removedThere), removedThere: int(r.removedHere), files: int(r.files), bytes: int(r.bytes), skipped: list(r.skipped).slice(0, 20), by: 'there' };
        delete p.problem;
        keep(Array.isArray(q.kept) ? q.kept.slice(0, 50).map((k: any) => ({ at: Date.now(), what: String(k?.what).slice(0, 200), text: String(k?.text).slice(0, 400_000), from: String(k?.from).slice(0, 60) })) : []);
        save();
        over();
        return { json: { ok: true } };
      }
      case 'stop':
        over();
        return { json: { ok: true } };
    }
    throw fail('failed', 'That message wasn’t understood. Check that both computers have the same version.');
  }
  const over = () => {
    theirs = null;
    pulse = data.pulse();
    show(null, true);
    host.refresh();
    changed();
  };
  const list = (v: any): string[] => (Array.isArray(v) ? v.map(String) : []);
  const int = (v: any) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
  const attempt = (fn: () => string | null) => {
    try {
      return fn();
    } catch (e: any) {
      return String(e?.message ?? e).slice(0, 200);
    }
  };
  const keep = (l: Kept[]) => l.length && ((mem().kept = [...mem().kept, ...l].slice(-50)), save());

  function sameVersion(name: string, theirsIs: string) {
    if (theirsIs === host.version) return;
    const here = me().name;
    const old = newerVersion(theirsIs, host.version) ? here : name;
    throw fail('version', `Both computers need the same version of ${host.appName}. ${here} has ${host.version} and ${name} has ${theirsIs || 'an older one'}. Update ${old}, then sync. Nothing was changed.`);
  }

  // ---------- starting a sync ----------
  type Look = { plan: Plan; skew: number; base: Base | null; here: Map<string, string>; there: { items: Item[]; busy: string[] }; total: number };
  async function connect(p: SyncPair, signal?: AbortSignal): Promise<Link> {
    const s = secret(p.id);
    if (!s) throw fail('key', 'The key for this computer can’t be read from this system’s key store. Unlock it and try again, or remove the pairing and pair again.');
    const ts = await tailscale();
    // also the user's other computers on Tailscale: it may have been set up after pairing. Only the paired one can answer.
    const others = ts.peers.filter((x) => x.online).map((x) => x.address);
    const link = await dial({ pair: p.id, secret: s, app: host.app, me: me(), addresses: p.addresses, maybe: others, port: p.port, signal });
    learn(p.id, { ...link.hello, addresses: [link.address, ...link.hello.addresses] });
    sameVersion(link.hello.name, link.hello.version);
    return link;
  }
  async function compare(p: SyncPair, link: Link, peek: boolean): Promise<Look> {
    const base = readBase(p.id);
    const t0 = Date.now();
    const { json: r } = await link.call({ op: 'start', version: host.version, rev: base?.rev ?? null, peek });
    const skew = Math.round(r.clock - (t0 + Date.now()) / 2); // how far ahead the other clock is
    // if the two don't remember the same last sync, trust only what both remember: then nothing can count as deleted by mistake
    const known: Record<string, { h: string; v?: any }> = {};
    if (base && r.rev) for (const [k, x] of Object.entries(base.items)) if (r.rev === base.rev || r.base?.[k] === x.h) known[k] = x;
    const there = { items: (Array.isArray(r.items) ? r.items : []) as Item[], busy: list(r.busy) };
    const here = data.manifest();
    return { plan: planSync(here, there, known), skew, base: base && { rev: base.rev, items: known }, here: new Map(here.items.map((i) => [i.k, i.h])), there, total: Object.keys(known).filter((k) => /^[cpb]:/.test(k)).length };
  }
  const tooMany = (l: Look) => {
    const n = l.plan.dropHere.length + l.plan.dropThere.length;
    return n >= MANY.count && n > l.total * MANY.share ? n : 0;
  };

  /** What a sync would do now, and about how long it would take. Changes nothing. */
  async function preview(p: SyncPair) {
    const link = await connect(p);
    const l = await compare(p, link, true);
    const { get, put, merge, dropHere, dropThere, skipped } = l.plan;
    const t0 = performance.now();
    await link.call({ op: 'probe' }, crypto.randomBytes(400_000));
    const speed = Math.round(400_000 / Math.max(0.005, (performance.now() - t0) / 1000));
    p.speed = speed;
    save();
    const refs = data.missing();
    const has = new Set(l.there.items.map((i) => i.k));
    const mineOut = data.filesFor(data.needed(put.map((i) => i.k).filter((k) => !has.has(k))));
    const their = refs.length ? (await link.call({ op: 'sizes', refs })).json.files : [];
    const sum = (x: { size?: number; n?: number }[]) => x.reduce((n, i) => n + (i.size ?? i.n ?? 0), 0);
    const chats = (x: Item[]) => x.filter((i) => i.k.startsWith('c:')).length;
    const bytes = sum(get) + sum(put) + sum(merge.map((m) => m.here)) * 2 + sum(mineOut) + sum(their);
    return {
      name: p.name, first: !l.base, get: get.length, put: put.length, merge: merge.length, dropHere: dropHere.length, dropThere: dropThere.length, chatsHere: chats(put), chatsThere: chats(get), skipped,
      bytes, speed, seconds: Math.max(1, Math.round(bytes / speed + (get.length + put.length + merge.length) * 0.01 + 1)), many: tooMany(l),
    };
  }

  async function sync(p: SyncPair, o: { okDeletes?: boolean } = {}): Promise<SyncResult> {
    if (mine || held()) throw fail('busy', 'A sync is running already.');
    const stop = new AbortController();
    mine = { pair: p.id, stop };
    const t0 = Date.now();
    const st: SyncProgress = { pair: p.id, phase: 'connecting', done: 0, total: 0, bytes: 0, totalBytes: 0, by: 'here' };
    const step = (x: Partial<SyncProgress>, now = false) => show(Object.assign(st, x), now);
    step({}, true);
    let link: Link | null = null;
    try {
      link = await connect(p, stop.signal);
      const L = link;
      step({ phase: 'comparing' }, true);
      const look = await compare(p, L, false);
      const { plan } = look;
      const many = tooMany(look);
      if (many && !o.okDeletes) throw fail('deletes', `${many} chats, projects or bots were deleted on one computer since the last sync. Syncing moves them to Recently Deleted on the other too. Nothing was changed yet.`);
      if (!look.base) (step({ phase: 'backup' }, true), host.backup());

      const failed = new Map<string, string>();
      const res: SyncResult = { at: 0, ms: 0, got: 0, sent: 0, merged: 0, removedHere: 0, removedThere: 0, files: 0, bytes: 0, skipped: [...plan.skipped], by: 'here' };
      const names = new Map([...plan.get, ...plan.put, ...plan.dropHere, ...plan.dropThere, ...plan.merge.map((m) => m.here)].map((i) => [i.k, i.name]));
      const kept: Kept[] = [];
      step({ phase: 'items', total: plan.get.length + plan.put.length + plan.merge.length }, true);
      // categories and projects before the chats in them; within that, in pieces of a few megabytes
      const order = (k: string) => (k === 'cats' || k === 'you' ? 0 : k[0] === 'p' ? 1 : k[0] === 'b' ? 2 : 3);
      const batches = <T extends { k: string; n: number }>(l: T[]) => {
        const out: T[][] = [];
        let room = 0;
        for (const i of [...l].sort((a, b) => order(a.k) - order(b.k))) {
          if (!out.length || room < i.n || out.at(-1)!.length >= 100) (out.push([]), (room = BATCH));
          out.at(-1)!.push(i);
          room -= i.n;
        }
        return out;
      };
      const send = async (items: { k: string; v: any; x?: any; expect: string | null }[]) => {
        const r = await L.call({ op: 'put', items });
        for (const [k, why] of Object.entries(r.json.failed ?? {})) failed.set(k, String(why));
      };
      for (const b of batches(plan.get)) {
        const r = await L.call({ op: 'get', keys: b.map((i) => i.k) });
        for (const s of (r.json.items ?? []) as Sent[]) {
          if (!b.some((i) => i.k === s?.k)) continue;
          const why = attempt(() => data.put({ ...s, expect: look.here.get(s.k) ?? null }));
          if (why) failed.set(s.k, why);
          else res.got++;
        }
        step({ done: st.done + b.length });
      }
      for (const b of batches(plan.put)) {
        const there = new Map(look.there.items.map((i) => [i.k, i.h]));
        await send(b.map((i) => ({ i, s: data.get(i.k) })).filter((x) => x.s?.h === x.i.h).map(({ s }) => ({ k: s!.k, v: s!.v, x: s!.x, expect: there.get(s!.k) ?? null })));
        res.sent += b.filter((i) => !failed.has(i.k)).length;
        step({ done: st.done + b.length });
      }
      for (const b of batches(plan.merge.map((m) => ({ ...m, n: m.here.n + m.there.n })))) {
        const r = await L.call({ op: 'get', keys: b.map((i) => i.k) });
        const out: { k: string; v: any; expect: string | null }[] = [];
        for (const m of b) {
          const a = data.get(m.k);
          const t = ((r.json.items ?? []) as Sent[]).find((s) => s?.k === m.k);
          if (!a || !t || a.h !== m.here.h || t.h !== m.there.h) {
            failed.set(m.k, 'It changed while syncing.');
            continue;
          }
          // with no dates to go by (instructions), this computer's version is the one kept
          const newer = m.here.at + look.skew >= m.there.at;
          const why = attempt(() => {
            const v = mergeItem(m.k, look.base?.items[m.k]?.v, a.v, t.v, newer, (field, lost, lostIsHere) => {
              if (typeof lost === 'string' && lost.trim()) kept.push({ at: Date.now(), what: `${m.here.name}: ${WORDS[field] ?? field}`, text: lost, from: lostIsHere ? me().name : p.name });
            });
            const bad = data.put({ k: m.k, v: structuredClone(v), expect: a.h });
            if (!bad) out.push({ k: m.k, v, expect: t.h });
            return bad;
          });
          if (why) failed.set(m.k, why);
        }
        if (out.length) await send(out);
        res.merged += out.filter((i) => !failed.has(i.k)).length;
        step({ done: st.done + b.length });
      }
      const last = (k: string) => (k[0] === 'c' ? 0 : 1); // a project's chats before the project
      for (const i of [...plan.dropHere].sort((a, b) => last(a.k) - last(b.k))) {
        const why = attempt(() => data.remove(i.k, i.h));
        if (why) failed.set(i.k, why);
        else res.removedHere++;
      }
      if (plan.dropThere.length) {
        const r = await L.call({ op: 'drop', items: [...plan.dropThere].sort((a, b) => last(a.k) - last(b.k)).map(({ k, h }) => ({ k, h })) });
        for (const [k, why] of Object.entries(r.json.failed ?? {})) failed.set(k, String(why));
        res.removedThere = plan.dropThere.filter((i) => !failed.has(i.k)).length;
      }

      // attachments and knowledge files either side is missing
      let after = (await L.call({ op: 'after' })).json;
      const wantHere = data.missing();
      const wanted = new Set(wantHere);
      const down = wantHere.length ? ((await L.call({ op: 'sizes', refs: wantHere })).json.files as { f: string; size: number }[]) : [];
      const up = data.filesFor(list(after.missing));
      if (down.length || up.length) {
        step({ phase: 'files', bytes: 0, totalBytes: [...down, ...up].reduce((n, x) => n + int(x.size), 0) }, true);
        for (const x of down) {
          for (let at = 0; ; at += PIECE) {
            const { bin = Buffer.alloc(0) } = await L.call({ op: 'read', f: x.f, at, len: PIECE });
            const end = at + bin.length >= int(x.size) || !bin.length;
            data.write(String(x.f), at, bin, end, (r) => wanted.has(r));
            step({ bytes: st.bytes + bin.length });
            if (end) break;
          }
          res.files++;
        }
        for (const x of up) {
          for (let at = 0; ; at += PIECE) {
            const bin = data.read(x.f, at, PIECE);
            const end = at + bin.length >= x.size || !bin.length;
            await L.call({ op: 'write', f: x.f, at, last: end }, bin);
            step({ bytes: st.bytes + bin.length });
            if (end) break;
          }
          res.files++;
        }
        after = (await L.call({ op: 'after' })).json;
      }

      // what both have now is what the next sync compares with; anything left out keeps its earlier note
      step({ phase: 'finishing' }, true);
      const now = new Map(data.manifest().items.map((i) => [i.k, i.h]));
      const share: Record<string, string> = {};
      for (const i of (after.items ?? []) as Item[]) {
        if (now.get(i.k) === i.h) share[i.k] = i.h;
      }
      for (const [k, x] of Object.entries(look.base?.items ?? {})) if (!share[k] && (now.has(k) || ((after.items ?? []) as Item[]).some((i) => i.k === k))) share[k] = x.h;
      const rev = crypto.randomBytes(9).toString('base64url');
      for (const [k, why] of failed) (res.skipped.push(names.get(k) ?? k), host.log('info', `sync: left out one item (${k.slice(0, 2)}): ${why}`));
      const traffic = L.bytes();
      Object.assign(res, { at: Date.now(), ms: Date.now() - t0, bytes: traffic.sent + traffic.got, skipped: [...new Set(res.skipped)].slice(0, 20) });
      await L.call({ op: 'end', rev, items: share, result: res, kept });
      writeBase(p.id, rev, share);
      keep(kept);
      if (res.bytes > 300_000) p.speed = Math.round(res.bytes / Math.max(0.05, res.ms / 1000));
      p.last = res;
      delete p.problem;
      save();
      host.log('info', `sync: done in ${res.ms} ms (${res.got} here, ${res.sent} there, ${res.merged} merged, ${res.files} files, ${res.bytes} bytes)`);
      return res;
    } catch (e: any) {
      const x = e instanceof SyncError ? e : fail('failed', String(e?.message ?? e));
      if (x.code !== 'stopped') p.problem = { at: Date.now(), code: x.code, text: x.message };
      if (pairOf(p.id)) save();
      host.log(x.code === 'unreachable' ? 'info' : 'warn', `sync: ${x.code}: ${x.message}`);
      if (link && !stop.signal.aborted) await link.call({ op: 'stop' }).catch(() => {});
      throw x;
    } finally {
      mine = null;
      pulse = data.pulse();
      show(null, true);
      host.refresh();
      changed();
    }
  }

  // ---------- by itself ----------
  let pulse = '';
  let steady = '';
  const tried = new Map<string, number>();
  const allowed = (p: SyncPair) => p.auto && p.agreed?.notice === AUTO_SYNC_NOTICE;
  async function tick() {
    if (mine || held()) return;
    if (!mem().pairs.length && server.running() && !server.offered()) server.stop(); // the code ran out and nobody paired
    const autos = mem().pairs.filter(allowed);
    if (!autos.length) return;
    const now = data.pulse();
    const moved = now !== pulse && now === steady; // changed since the last sync, and settled
    steady = now;
    for (const p of autos) {
      const ago = Date.now() - (tried.get(p.id) ?? 0);
      // stuck until the user does something: don't keep knocking
      const stuck = p.problem && ['deletes', 'unpaired', 'key'].includes(p.problem.code);
      if (stuck || !(ago > EVERY() || (moved && p.problem?.code !== 'unreachable' && ago > TICK()))) continue;
      tried.set(p.id, Date.now());
      await sync(p).catch(() => {});
    }
  }
  let timer: NodeJS.Timeout | null = null;

  // ---------- what the window asks for ----------
  let installing: { pct: number } | null = null;
  async function info() {
    const ts = host.docker ? null : await tailscale();
    return {
      unavailable: host.docker ? `Sync isn’t available when ${host.appName} runs in Docker.` : '',
      name: me().name, version: host.version, appName: host.appName, notice: AUTO_SYNC_NOTICE, error, port: port(), addresses: myAddresses(), offer: server.offered(), tailscale: ts, platform: process.platform, installing,
      pairs: mem().pairs.map((p) => ({ ...p, auto: !!allowed(p), size: undefined })),
      kept: [...mem().kept].reverse(), progress, here: size(),
    };
  }
  /** How much there is to sync here, for the notice. */
  const size = () => {
    const { items } = data.manifest();
    const f = data.filesFor(data.needed());
    return { chats: items.filter((i) => i.k.startsWith('c:')).length, projects: items.filter((i) => i.k[0] === 'p').length, bots: items.filter((i) => i.k[0] === 'b').length, files: f.filter((x) => !/^attachments\/.*\.(json|txt)$/.test(x.f)).length, bytes: items.reduce((n, i) => n + i.n, 0) + f.reduce((n, x) => n + x.size, 0) };
  };
  const must = (id: unknown): SyncPair => {
    const p = pairOf(id);
    if (!p) throw fail('unpaired', 'That computer isn’t paired any more.');
    return p;
  };

  async function handle(method: string, what: string, b: any): Promise<any> {
    if (method === 'GET') return what === '' ? await info() : undefined;
    if (host.docker) throw fail('failed', (await info()).unavailable);
    switch (what) {
      case 'offer':
        await listen();
        if (error) throw fail('failed', error);
        server.offer();
        return await info();
      case 'offer/cancel':
        server.cancel();
        return await info();
      case 'join': {
        await listen(); // so the other computer can start a sync too
        const typed = String(b.address ?? '').trim();
        const [, at, p] = typed.match(/^(.*?)(?::(\d{1,5}))?$/)!;
        if (typed && !okAddress(at)) throw fail('failed', 'That address doesn’t look right. Use the one the other computer shows, like 192.168.1.20 or 100.101.102.103.');
        const ts = await tailscale(true);
        const others = typed ? [at] : [...new Set([...(await askNetwork(host.app, port())), ...ts.peers.filter((x) => x.online).map((x) => x.address)])];
        if (!others.length) throw fail('unreachable', NOT_FOUND);
        const r = await join({ code: String(b.code ?? ''), app: host.app, me: me(), addresses: others, port: Number(p) || port() }).catch((e) => {
          throw e?.code === 'unreachable' ? fail('unreachable', NOT_FOUND) : e;
        });
        addPair(r.pair, r.secret, r.hello, Number(p) || port());
        return { ...(await info()), paired: r.pair };
      }
      case 'name':
        mem().name = String(b.name ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60) || undefined;
        save();
        return await info();
      case 'unpair': {
        const p = must(b.pair);
        if (mine?.pair === p.id) mine.stop.abort();
        mem().pairs = mem().pairs.filter((x) => x !== p);
        save();
        deleteKey(`sync-${p.id}`);
        secrets.delete(p.id);
        server.drop(p.id);
        fs.rmSync(baseFile(p.id), { force: true });
        if (!mem().pairs.length && !server.offered()) server.stop();
        changed();
        return await info();
      }
      case 'preview':
        return await preview(must(b.pair));
      case 'now': {
        const p = must(b.pair);
        tried.set(p.id, Date.now());
        // both computers starting at the same moment: one steps back and tries again
        for (let i = 0; ; i++)
          try {
            return { result: await sync(p, { okDeletes: b.okDeletes === true }) };
          } catch (e: any) {
            if (e?.code !== 'busy' || i >= 2) throw e;
            await new Promise((r) => setTimeout(r, 700 + Math.random() * 1800));
          }
      }
      case 'stop':
        mine?.stop.abort();
        return { ok: true };
      case 'auto': {
        const p = must(b.pair);
        if (b.on === true) {
          if (Number(b.agreed) !== AUTO_SYNC_NOTICE) throw fail('agree', 'Read and agree to the notice about automatic sync first.');
          p.agreed = { notice: AUTO_SYNC_NOTICE, at: Date.now() };
          p.auto = true;
          tried.delete(p.id); // the first one starts at the next tick
        } else p.auto = false;
        save();
        changed();
        return await info();
      }
      case 'kept/clear':
        mem().kept = [];
        save();
        return await info();
      case 'tailscale/install': {
        if (installing) return await info();
        installing = { pct: 0 };
        changed();
        let shown = 0;
        try {
          await installTailscale(host.open, (pct) => {
            installing = { pct };
            if (pct >= shown + 5) ((shown = pct), changed());
          });
        } finally {
          installing = null;
          changed();
        }
        return await info();
      }
    }
    return undefined;
  }

  return {
    handle,
    async start() {
      if (host.docker) return;
      if (mem().pairs.length) await listen();
      timer = setInterval(() => void tick().catch((e) => host.log('warn', `sync: ${e?.message ?? e}`)), TICK());
      timer.unref?.();
    },
    close() {
      if (timer) clearInterval(timer);
      mine?.stop.abort();
      server.stop();
    },
  };
}
const NOT_FOUND = 'The other computer wasn’t found. Check that its code is still showing, and that both computers are on the same network or both connected to Tailscale. You can also type the address it shows.';
const WORDS: Record<string, string> = { instructions: 'instructions', description: 'description', name: 'name', greeting: 'greeting', aboutMe: 'about you', appendSystemPrompt: 'extra instructions' };
