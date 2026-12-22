// Changing things on a Tiiny: load, unload, delete, update, and the download queue. Each change does its checks and its
// calls under one lock per device, against the device it started on, whatever connection the user looks at meanwhile.
// The queue is kept in the data folder, one per device, and goes on with the window closed and after a restart.
// Asking the device how it's doing: every 5 s while a download runs, never when there is nothing to wait for.
import fs from 'node:fs';
import path from 'node:path';
import { getDevice, getRunning, getFit, getStorage, getCatalog, lastCatalog, launch, stop, unloadAll, startDownload, pauseDownload, remove, refuse, TiinyError } from './tiiny.ts';
import type { Device } from './tiiny.ts';
import { validId, shortName, npuUsed, bytesLeft, shortBy, gb, addSample, timeLeft } from './tiinyview.ts';
import type { DeviceModel, Running, Storage, Sample } from './tiinyview.ts';

export type Item = { id: string; name: string; size?: number };
type Current = Item & { at: number; update?: boolean; retry?: boolean; seen?: boolean };
/** What is kept on disk for one device (by address; never its key). */
type Saved = { queue: Item[]; current?: Current; stopped?: { id: string; name: string; error: string }; updating?: Item & { at: number }; lost: Record<string, { name: string; error: string; at: number }> };
type Live = { held: boolean; op?: Op; ask?: Ask; samples: Map<string, Sample[]>; blocked: boolean; pausedNow: boolean; lastRead: number; fails: number; timer?: NodeJS.Timeout; ticking: boolean };
export type Op = { kind: string; id?: string; text: string };
/** Loading `id` needs these unloaded first: waiting for the user's OK. `unloaded`: already done with their OK. */
export type Ask = { id: string; name: string; unload: { id: string; name: string }[]; approved: string[]; unloaded: string[]; npuRequired?: number; npuAvailable?: number };
export type Outcome = { ok?: string; ask?: Ask; queued?: boolean };
export type Note = { kind: 'ok' | 'err' | 'info'; text: string };

export type Timing = { loadPoll: number; loadMax: number; retryWait: number; background: number; grace: number; settle: number; lockWait: number };
const TIMING: Timing = { loadPoll: 3000, loadMax: 7 * 60_000, retryWait: 4000, background: 5000, grace: 60_000, settle: 15_000, lockWait: 8000 };

export type JobsDeps = {
  file: string;
  /** The connected Tiinys. */
  devices: () => { profile: string; device: Device }[];
  /** The profile chosen for chats, used until the user picks a Tiiny on the Models page. */
  activeProfile: () => string;
  /** Models CruzCode itself is using on this device now. */
  inUse: (base: string) => string[];
  /** Something changed: the window reloads what it shows; `note` is worth telling the user. */
  notify: (base: string, note?: Note) => void;
  /** Models were loaded, unloaded, added or removed: the model menus need a new list. */
  modelsChanged: (base: string) => void;
  log: (level: 'info' | 'warn', text: string) => void;
  timing?: Partial<Timing>;
};

const NO_INTERNET = 'The Tiiny couldn’t download it. It needs its own internet connection: a USB cable to a computer doesn’t give it one. Check its network in TiinyOS, then try again.';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const active = (r: DeviceModel) => r.presence === 'downloading' || r.presence === 'paused';
const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

export function createTiinyJobs(deps: JobsDeps) {
  const T: Timing = { ...TIMING, ...deps.timing };
  let closed = false;

  // ---------- what is kept ----------
  const saved: { selected?: string; devices: Record<string, Saved> } = { devices: {} };
  try {
    const j = JSON.parse(fs.readFileSync(deps.file, 'utf8'));
    if (typeof j?.selected === 'string') saved.selected = j.selected;
    const item = (x: any): x is Item => validId(x?.id) && typeof x.name === 'string';
    for (const [base, d] of Object.entries<any>(j?.devices ?? {}))
      saved.devices[base] = {
        queue: (Array.isArray(d?.queue) ? d.queue : []).filter(item),
        current: item(d?.current) ? (d.current as Current) : undefined,
        stopped: item(d?.stopped) ? (d.stopped as any) : undefined,
        updating: item(d?.updating) ? (d.updating as any) : undefined,
        lost: d?.lost && typeof d.lost === 'object' ? Object.fromEntries(Object.entries<any>(d.lost).filter(([id, l]) => validId(id) && typeof l?.name === 'string')) : {},
      };
  } catch (e: any) {
    if (e?.code !== 'ENOENT') deps.log('warn', `tiiny: the saved download queue couldn't be read: ${e?.message ?? e}`);
  }
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(deps.file), { recursive: true });
      const tmp = `${deps.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(saved));
      fs.renameSync(tmp, deps.file);
    } catch (e: any) {
      deps.log('warn', `tiiny: the download queue couldn't be saved: ${e?.message ?? e}`);
    }
  };
  const S = (base: string): Saved => (saved.devices[base] ??= { queue: [], lost: {} });
  const lives = new Map<string, Live>();
  const L = (base: string): Live => {
    let l = lives.get(base);
    if (!l) lives.set(base, (l = { held: false, samples: new Map(), blocked: false, pausedNow: false, lastRead: 0, fails: 0, ticking: false }));
    return l;
  };

  /** The Tiiny in use: the one picked on the Models page, else the chat connection, else the first. */
  const selected = (): string | undefined => {
    const all = deps.devices();
    return (all.find((d) => d.profile === saved.selected) ?? all.find((d) => d.profile === deps.activeProfile()) ?? all[0])?.profile;
  };
  const isSelected = (base: string) => {
    const s = selected();
    return deps.devices().some((d) => d.profile === s && d.device.base === base);
  };
  const nameOf = (dev: Device, id: string, rows?: DeviceModel[]) => lastCatalog(dev).find((m) => m.id === id)?.name ?? rows?.find((r) => r.id === id)?.name ?? shortName(id);
  const check = (id: string) => {
    if (!validId(id)) throw refuse('That model id isn’t valid. It should be owner/name.');
  };

  // ---------- one change at a time per device ----------
  async function change<X>(dev: Device, op: Op, fn: (l: Live) => Promise<X>, wait = T.lockWait): Promise<X> {
    const l = L(dev.base);
    if (l.held) {
      const until = Date.now() + wait;
      while (l.held && Date.now() < until) await sleep(Math.min(50, wait));
      if (l.held) throw refuse(`The Tiiny is busy. Wait for it to finish: ${l.op?.text ?? 'another change'}`);
    }
    l.held = true;
    l.op = op;
    if (op.id) deps.log('info', `tiiny ${op.kind} ${op.id} on ${dev.base}`);
    deps.notify(dev.base);
    try {
      return await fn(l);
    } catch (e: any) {
      deps.log('warn', `tiiny ${op.kind}${op.id ? ` ${op.id}` : ''}: ${e?.message ?? e}`);
      throw e;
    } finally {
      l.held = false;
      l.op = undefined;
      deps.notify(dev.base);
      schedule(dev.base, 0);
    }
  }
  const step = (dev: Device, l: Live, text: string) => {
    if (l.op) l.op.text = text;
    deps.notify(dev.base);
  };

  // ---------- reading the device, and what each reading means for the downloads ----------
  const readRows = async (dev: Device): Promise<DeviceModel[]> => {
    const asked = Date.now();
    const rows = await getDevice(dev);
    observe(dev, rows, asked);
    return rows;
  };

  function observe(dev: Device, rows: DeviceModel[], asked: number) {
    const s = S(dev.base);
    const l = L(dev.base);
    const now = Date.now();
    l.lastRead = now;
    l.fails = 0;
    let dirty = false;
    const find = (id: string) => rows.find((r) => r.id === id);
    for (const r of rows) {
      if (r.presence === 'downloading') l.samples.set(r.id, addSample(l.samples.get(r.id) ?? [], now, r.progress ?? 0));
      else l.samples.delete(r.id);
      if (r.presence === 'installed' && s.lost[r.id]) (delete s.lost[r.id]), (dirty = true);
    }
    for (const id of l.samples.keys()) if (!find(id)) l.samples.delete(id);
    l.blocked = rows.some((r) => r.presence === 'paused') && !rows.some((r) => r.presence === 'downloading');

    // CruzCode closed in the middle of an update: see how far it got
    const u = s.updating;
    if (u && !l.held && asked > u.at) {
      const r = find(u.id);
      s.updating = undefined;
      dirty = true;
      if (r && active(r)) s.current = { ...u, update: true, seen: true };
      else if (r?.presence !== 'installed') lose(dev, u, 'CruzCode closed after the old version was deleted and before the new one was downloading.');
    }

    const c = s.current;
    l.pausedNow = false;
    if (c && asked >= c.at) {
      const r = find(c.id);
      const age = now - c.at;
      if (r?.presence === 'downloading') {
        if (!c.seen) (c.seen = true), (dirty = true);
      } else if (r?.presence === 'paused') l.pausedNow = age > T.settle || !!c.seen;
      else if (r?.presence === 'installed') {
        s.current = undefined;
        dirty = true;
        deps.notify(dev.base, { kind: 'ok', text: c.update ? `${c.name} is updated.` : `${c.name} is downloaded. Load it to use it.` });
        deps.modelsChanged(dev.base);
      } else if (r?.presence === 'failed') {
        // trying a failed one again: its old "error" can show for a moment before the new download does
        if (!(c.retry && !c.seen && age < T.settle)) fail(dev, c, r.error ? `The Tiiny said: “${r.error}”` : NO_INTERNET);
      } else if (c.seen) fail(dev, c, 'The download stopped before it finished, and the model isn’t on the Tiiny. It was cancelled somewhere else, or it failed.');
      else if (age > T.grace) fail(dev, c, 'The Tiiny accepted the download but never started it. Check that it is connected to the internet, then try again.');
    }
    if (dirty) save();
    schedule(dev.base);
  }

  /** A download failed: the queue stops, with the model first in line so Resume tries it again. */
  function fail(dev: Device, c: Current, error: string) {
    const s = S(dev.base);
    s.current = undefined;
    s.queue = [{ id: c.id, name: c.name, size: c.size }, ...s.queue.filter((q) => q.id !== c.id)];
    s.stopped = { id: c.id, name: c.name, error };
    if (c.update) lose(dev, c, error);
    else deps.notify(dev.base, { kind: 'err', text: `${c.name} wasn’t downloaded. ${error}` });
    deps.log('warn', `tiiny download ${c.id}: ${error}`);
    save();
  }
  function lose(dev: Device, m: Item, error: string) {
    S(dev.base).lost[m.id] = { name: m.name, error, at: Date.now() };
    save();
    deps.notify(dev.base, { kind: 'err', text: `The update of ${m.name} didn’t finish. The old version was deleted, so the model isn’t on the Tiiny now. ${error} Open Models to download it again.` });
  }

  // ---------- the clock: runs only while something is downloading or next in line ----------
  const waiting = (base: string) => {
    const s = saved.devices[base];
    if (!s) return false;
    const l = L(base);
    return !!s.updating || (!!s.current && !l.pausedNow) || (s.queue.length > 0 && !s.stopped && !l.blocked && isSelected(base));
  };
  function schedule(base: string, delay?: number) {
    const l = L(base);
    if (closed || l.ticking || !waiting(base)) {
      if (l.timer && !l.ticking) clearTimeout(l.timer), (l.timer = undefined);
      return;
    }
    if (l.timer && delay === undefined) return;
    clearTimeout(l.timer);
    l.timer = setTimeout(() => void tick(base), delay ?? Math.min(60_000, T.background * 2 ** Math.min(l.fails, 4)));
  }
  async function tick(base: string) {
    const l = L(base);
    l.timer = undefined;
    const dev = deps.devices().find((d) => d.device.base === base)?.device;
    if (!dev || l.ticking || closed) return; // its connection was removed: the queue waits for it to come back
    l.ticking = true;
    try {
      // the open Models page reads the same list: don't ask twice
      const s = S(base);
      const nothingRuns = !s.current && s.queue.length > 0;
      if (nothingRuns || Date.now() - l.lastRead >= T.background * 0.8) {
        const rows = await readRows(dev);
        if (!closed && !l.held && !s.current && !s.updating && !s.stopped && s.queue.length && !rows.some(active) && isSelected(base)) await startNext(dev);
      }
    } catch (e: any) {
      l.fails++;
      if (l.fails === 1) deps.log('warn', `tiiny ${base}: ${e?.message ?? e}`);
    } finally {
      l.ticking = false;
      schedule(base);
    }
  }
  async function startNext(dev: Device) {
    const s = S(dev.base);
    const next = s.queue[0];
    try {
      await change(dev, { kind: 'download', id: next.id, text: `Starting the download of ${next.name}` }, async () => {
        const rows = await readRows(dev);
        if (closed || !isSelected(dev.base) || rows.some(active) || s.queue[0]?.id !== next.id || s.stopped) return; // things can change while it answers
        const row = rows.find((r) => r.id === next.id);
        if (row?.presence === 'installed') {
          s.queue.shift();
          return save();
        }
        await begin(dev, next, row);
      }, 0);
    } catch (e: any) {
      if (s.queue[0]?.id !== next.id || L(dev.base).held) return;
      s.stopped = { id: next.id, name: next.name, error: String(e?.message ?? e) };
      save();
      deps.notify(dev.base, { kind: 'err', text: `The download queue stopped at ${next.name}. ${s.stopped.error}` });
    }
  }

  // ---------- downloads ----------
  const sizeOf = async (dev: Device, id: string, row?: DeviceModel) => ((await getCatalog(dev).catch(() => lastCatalog(dev))).find((m) => m.id === id)?.size ?? row?.size) as number | undefined;

  /** Space first, read fresh; then the call; then `observe` finds out whether it really runs. */
  async function begin(dev: Device, item: Item, row: DeviceModel | undefined, o: { update?: boolean } = {}) {
    const s = S(dev.base);
    const size = (await sizeOf(dev, item.id, row)) ?? item.size;
    let free: number;
    try {
      free = (await getStorage(dev)).free;
    } catch (e: any) {
      throw refuse(`CruzCode couldn’t read the Tiiny’s free space, so nothing was started. ${e?.message ?? ''}`.trim());
    }
    const need = bytesLeft({ size, state: row?.presence === 'paused' ? 'paused' : 'available', progress: row?.progress });
    const short = shortBy(need, free);
    if (short) throw refuse(`Not enough space for ${item.name}: ${size ? `it needs ${gb(need)}, plus 2 GB to spare` : 'the Tiiny needs 2 GB to spare'}, and ${gb(free)} is free. Free ${gb(short)} more first.`);
    const at = Date.now();
    try {
      await startDownload(dev, item.id);
    } catch (e: any) {
      if (!(e instanceof TiinyError) || e.kind !== 'timeout') throw e; // no answer in time: it may still have started
    }
    s.current = { id: item.id, name: item.name, size, at, update: o.update || !!s.lost[item.id], retry: row?.presence === 'failed' };
    s.queue = s.queue.filter((q) => q.id !== item.id);
    if (s.stopped?.id === item.id) s.stopped = undefined;
    Object.assign(L(dev.base), { pausedNow: false, blocked: false }); // it was paused until now: watch it again
    save();
  }

  const download = (dev: Device, id: string): Promise<Outcome> => {
    check(id);
    return change(dev, { kind: 'download', id, text: `Starting the download of ${nameOf(dev, id)}` }, async () => {
      const rows = await readRows(dev);
      const row = rows.find((r) => r.id === id);
      const s = S(dev.base);
      if (row?.presence === 'installed') throw refuse('It is already on the Tiiny.');
      if (row?.presence === 'downloading' || s.current?.id === id) throw refuse('It is already downloading.');
      const item: Item = { id, name: nameOf(dev, id, rows), size: await sizeOf(dev, id, row) };
      const again = s.stopped?.id === id || row?.presence === 'paused';
      const others = rows.some((r) => active(r) && r.id !== id) || !!s.current;
      if (others || (!again && s.queue.some((q) => q.id !== id))) {
        if (s.queue.some((q) => q.id === id) && !again) throw refuse('It is already in the queue.');
        if (s.stopped?.id === id) s.stopped = undefined;
        s.queue = [...s.queue.filter((q) => q.id !== id), item];
        save();
        return { ok: `${item.name} is in the queue.${s.stopped ? ' The queue is stopped: press Resume to go on.' : ''}`, queued: true };
      }
      await begin(dev, item, row);
      return { ok: `Asked the Tiiny to download ${item.name}.` };
    });
  };

  const resume = (dev: Device, id: string): Promise<Outcome> => {
    check(id);
    return change(dev, { kind: 'resume', id, text: `Resuming ${nameOf(dev, id)}` }, async () => {
      const rows = await readRows(dev);
      const row = rows.find((r) => r.id === id);
      if (row?.presence !== 'paused') throw refuse('It isn’t paused.');
      const other = rows.find((r) => r.presence === 'downloading' && r.id !== id);
      if (other) throw refuse(`One download at a time: ${nameOf(dev, other.id, rows)} is downloading.`);
      await begin(dev, { id, name: nameOf(dev, id, rows) }, row, { update: S(dev.base).current?.id === id && S(dev.base).current?.update });
      return { ok: `Resuming ${nameOf(dev, id, rows)}.` };
    });
  };

  /** Ask for a pause and wait until the device says it isn't downloading any more. */
  async function pauseAndSee(dev: Device, id: string): Promise<DeviceModel | undefined> {
    await pauseDownload(dev, id);
    const until = Date.now() + T.settle;
    for (;;) {
      const row = (await readRows(dev)).find((r) => r.id === id);
      if (row?.presence !== 'downloading' || Date.now() >= until) return row;
      await sleep(Math.min(1000, T.loadPoll));
    }
  }
  const pause = (dev: Device, id: string): Promise<Outcome> => {
    check(id);
    return change(dev, { kind: 'pause', id, text: `Pausing ${nameOf(dev, id)}` }, async () => {
      const rows = await readRows(dev);
      if (rows.find((r) => r.id === id)?.presence !== 'downloading') throw refuse('It isn’t downloading.');
      const row = await pauseAndSee(dev, id);
      const name = nameOf(dev, id, rows);
      if (row?.presence === 'installed') return { ok: `${name} finished before it could be paused.` };
      if (row?.presence === 'downloading') throw new TiinyError('device', `The Tiiny accepted the pause, but ${name} is still downloading.`);
      return { ok: `${name} is paused.` };
    });
  };

  /** DELETE, and if that reports an error, look whether it happened anyway. */
  async function removeAndSee(dev: Device, id: string) {
    try {
      await remove(dev, id);
    } catch (e: any) {
      const row = await getDevice(dev).then((rows) => rows.find((r) => r.id === id) ?? null, () => undefined);
      if (row === undefined || (row && row.presence !== 'absent')) throw e;
    }
  }

  const cancel = (dev: Device, id: string): Promise<Outcome> => {
    check(id);
    return change(dev, { kind: 'cancel', id, text: `Cancelling ${nameOf(dev, id)}` }, async () => {
      const s = S(dev.base);
      const rows = await readRows(dev);
      let row = rows.find((r) => r.id === id);
      const name = nameOf(dev, id, rows);
      if (row?.presence === 'installed') throw refuse(`${name} has already finished downloading. Delete it from Installed if you don’t want it.`);
      if (row?.presence === 'downloading' || (!row && s.current?.id === id)) row = await pauseAndSee(dev, id).catch((e) => {
        if (row) throw e;
        return undefined;
      });
      if (row?.presence === 'installed') return { ok: `${name} finished before it could be cancelled, so it was kept.` };
      if (row?.presence === 'downloading') throw new TiinyError('device', `${name} is still downloading: the Tiiny didn’t pause it, so it wasn’t cancelled.`);
      if (row && row.presence !== 'absent') await removeAndSee(dev, id);
      const was = s.current?.id === id ? s.current : undefined;
      if (was) s.current = undefined;
      s.queue = s.queue.filter((q) => q.id !== id);
      if (s.stopped?.id === id) s.stopped = undefined;
      if (was?.update) s.lost[id] = { name, error: 'You cancelled the download of the new version.', at: Date.now() };
      save();
      return { ok: `${name} is cancelled.${was?.update ? ' Its old version was already deleted, so it isn’t on the Tiiny now.' : ''}` };
    });
  };

  // ---------- loading and unloading ----------
  const isLoaded = (r: Running, id: string) => r.running.some((x) => x.id === id && x.ready);
  const present = (r: Running, id: string) => r.running.some((x) => x.id === id) || r.pending.includes(id);

  /** Throws if another app or a CruzCode chat is using one of these now. */
  function checkFree(dev: Device, r: Running, ids: string[]) {
    const mine = deps.inUse(dev.base);
    for (const id of ids) {
      const n = r.running.find((x) => x.id === id)?.active ?? 0;
      if (mine.includes(id)) throw refuse(`A CruzCode chat is using ${nameOf(dev, id)} now, so it wasn’t unloaded. Wait for the reply, or stop it.`);
      if (n > 0) throw refuse(`Another app is using ${nameOf(dev, id)} now (${n} request${n === 1 ? '' : 's'}), so it wasn’t unloaded. Try again when it’s done.`);
    }
  }
  async function until(dev: Device, ok: (r: Running) => boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    for (;;) {
      try {
        if (ok(await getRunning(dev))) return true;
      } catch (e: any) {
        if (e?.kind === 'key' || e?.kind === 'notTiiny') throw e; // anything else can pass: keep asking until time is up
      }
      if (Date.now() >= end) return false;
      await sleep(T.loadPoll);
    }
  }
  async function stopOne(dev: Device, id: string) {
    checkFree(dev, await getRunning(dev), [id]);
    await stop(dev, id);
    if (!(await until(dev, (r) => !present(r, id), Math.min(60_000, T.loadMax)))) throw new TiinyError('device', `The Tiiny accepted unloading ${nameOf(dev, id)}, but it is still loaded.`);
  }
  async function launchAndWait(dev: Device, id: string) {
    for (let tries = 0; ; tries++) {
      try {
        await launch(dev, id);
        break;
      } catch (e: any) {
        if (e?.kind === 'timeout') break; // it may be loading all the same: the wait below finds out
        const again = e?.status === 409 && /cleanup_failed|must be retried/i.test(e.words ?? e.message);
        if (!again || tries >= 2) throw e;
        await sleep(T.retryWait);
      }
    }
    if (!(await until(dev, (r) => isLoaded(r, id), T.loadMax))) throw new TiinyError('timeout', `${nameOf(dev, id)} didn’t finish loading within ${Math.round(T.loadMax / 60_000) || 1} minutes.`);
  }
  /** Put back what was unloaded to make room. Returns a sentence about how that went. */
  async function restore(dev: Device, l: Live, failed: string | null, ids: string[]): Promise<string> {
    if (!ids.length) return '';
    if (failed) {
      const r = await getRunning(dev).catch(() => null);
      if (r && present(r, failed) && !isLoaded(r, failed)) await stop(dev, failed).catch(() => {});
    }
    const back: string[] = [];
    const not: string[] = [];
    for (const id of ids) {
      step(dev, l, `Loading ${nameOf(dev, id)} again`);
      await launchAndWait(dev, id).then(() => back.push(nameOf(dev, id)), () => not.push(nameOf(dev, id)));
    }
    return `${back.length ? ` ${list(back)} was loaded again.` : ''}${not.length ? ` ${list(not)} had been unloaded and couldn’t be loaded again.` : ''}`;
  }

  /** `approved`: the models the user agreed to unload. Anything beyond that comes back as an `ask`. */
  const load = (dev: Device, id: string, approved: string[] = []): Promise<Outcome> => {
    check(id);
    const name = nameOf(dev, id);
    return change(dev, { kind: 'load', id, text: `Loading ${name}` }, async (l) => {
      const before = l.ask?.id === id ? l.ask : undefined;
      if (l.ask && !before && l.ask.unloaded.length) throw refuse(`Finish loading ${l.ask.name} first, or cancel it.`);
      const ok = new Set([...approved, ...(before?.approved ?? [])]);
      const unloaded = [...(before?.unloaded ?? [])];
      l.ask = undefined;
      try {
        const now = await getRunning(dev);
        if (isLoaded(now, id)) return { ok: `${name} is already loaded.` };
        const row = (await readRows(dev)).find((r) => r.id === id);
        if (!row || row.presence !== 'installed') throw refuse(row && active(row) ? `${name} is still downloading.` : `${name} isn’t on the Tiiny. Download it first.`);
        if (!present(now, id)) {
          for (let round = 0; ; round++) {
            const fit = await getFit(dev, id);
            if (!fit.unloadRequired) break;
            const need = fit.unload.filter((x) => x !== id);
            if (!need.length) throw refuse(`${name} doesn’t fit on the NPU${fit.npuRequired !== undefined ? `: it needs ${fit.npuRequired}%${fit.npuAvailable !== undefined ? ` and ${fit.npuAvailable}% is free` : ''}` : ''}, and the Tiiny didn’t say what to unload.`);
            if (round >= 4) throw refuse(`There still isn’t room for ${name} after unloading 4 times.`);
            if (need.some((x) => !ok.has(x))) {
              l.ask = { id, name, unload: need.map((x) => ({ id: x, name: nameOf(dev, x) })), approved: [...ok], unloaded, npuRequired: fit.npuRequired, npuAvailable: fit.npuAvailable };
              return { ask: l.ask };
            }
            checkFree(dev, await getRunning(dev), need); // none of them is touched if one is in use
            for (const x of need) {
              step(dev, l, `Unloading ${nameOf(dev, x)} to make room for ${name}`);
              await stopOne(dev, x);
              unloaded.push(x);
            }
          }
          step(dev, l, `Loading ${name}`);
          await launchAndWait(dev, id);
        } else if (!(await until(dev, (r) => isLoaded(r, id), T.loadMax))) throw new TiinyError('timeout', `${name} was already loading, but didn’t finish in time.`);
        deps.modelsChanged(dev.base);
        return { ok: `${name} is loaded.` };
      } catch (e: any) {
        const more = await restore(dev, l, id, unloaded);
        if (unloaded.length) deps.modelsChanged(dev.base);
        if (e instanceof TiinyError) throw new TiinyError(e.kind, `${name} wasn’t loaded. ${e.message}${more}`, { status: e.status, words: e.words });
        throw e;
      }
    });
  };
  /** The user said no to unloading more: put back what had been unloaded for it. */
  const loadCancel = async (dev: Device): Promise<Outcome> => {
    const a = L(dev.base).ask;
    if (!a) return {};
    if (!a.unloaded.length) {
      L(dev.base).ask = undefined;
      deps.notify(dev.base);
      return {};
    }
    return change(dev, { kind: 'load', id: a.id, text: 'Putting back what was unloaded' }, async (l) => {
      l.ask = undefined;
      const said = await restore(dev, l, null, a.unloaded);
      deps.modelsChanged(dev.base);
      return { ok: `${a.name} wasn’t loaded.${said}` };
    });
  };

  const unload = (dev: Device, id: string): Promise<Outcome> => {
    check(id);
    const name = nameOf(dev, id);
    return change(dev, { kind: 'unload', id, text: `Unloading ${name}` }, async () => {
      const r = await getRunning(dev);
      if (!present(r, id)) return { ok: `${name} isn’t loaded.` };
      if (!r.running.some((x) => x.id === id)) throw refuse(`${name} is still loading. Unload it when it’s done.`);
      await stopOne(dev, id);
      deps.modelsChanged(dev.base);
      return { ok: `${name} is unloaded.` };
    });
  };
  const unloadEverything = (dev: Device): Promise<Outcome> =>
    change(dev, { kind: 'unload', text: 'Unloading everything' }, async () => {
      const r = await getRunning(dev);
      if (!r.running.length && !r.pending.length) return { ok: 'Nothing is loaded.' };
      if (r.pending.length) throw refuse(`${nameOf(dev, r.pending[0])} is still loading. Try again when it’s done.`);
      checkFree(dev, r, r.running.map((x) => x.id));
      await unloadAll(dev);
      const empty = await until(dev, (x) => !x.running.length, Math.min(60_000, T.loadMax));
      deps.modelsChanged(dev.base);
      if (!empty) throw new TiinyError('device', 'The Tiiny accepted it, but some models are still loaded.');
      return { ok: 'Everything is unloaded.' };
    });

  // ---------- deleting and updating ----------
  /** Installed, not loaded or loading, and nobody using it: read right before the delete. */
  async function checkIdle(dev: Device, id: string, name: string, verb: string): Promise<{ rows: DeviceModel[]; row: DeviceModel }> {
    const rows = await readRows(dev);
    const row = rows.find((r) => r.id === id);
    if (!row || row.presence === 'absent') throw refuse(`${name} isn’t on the Tiiny.`);
    if (active(row)) throw refuse(`${name} is still downloading. Cancel the download instead.`);
    const r = await getRunning(dev);
    if (present(r, id) || row.status === 'running' || row.status === 'loading' || row.status === 'unloading') throw refuse(`${name} is loaded or loading. Unload it before ${verb} it.`);
    if (deps.inUse(dev.base).includes(id)) throw refuse(`A CruzCode chat is using ${name} now. Wait for the reply, or stop it.`);
    return { rows, row };
  }

  const del = (dev: Device, id: string): Promise<Outcome> => {
    check(id);
    const name = nameOf(dev, id);
    return change(dev, { kind: 'delete', id, text: `Deleting ${name}` }, async () => {
      await checkIdle(dev, id, name, 'deleting');
      await removeAndSee(dev, id);
      const s = S(dev.base);
      s.queue = s.queue.filter((q) => q.id !== id);
      if (s.stopped?.id === id) s.stopped = undefined;
      save();
      deps.modelsChanged(dev.base);
      return { ok: `${name} is deleted from the Tiiny.` };
    });
  };

  const update = (dev: Device, id: string): Promise<Outcome> => {
    check(id);
    const name = nameOf(dev, id);
    return change(dev, { kind: 'update', id, text: `Updating ${name}` }, async (l) => {
      const s = S(dev.base);
      const { rows, row } = await checkIdle(dev, id, name, 'updating');
      if (!row.needUpdate) throw refuse(`The Tiiny doesn’t offer an update for ${name} now.`);
      const other = rows.find(active);
      if (other || s.current || s.queue.length) throw refuse(`Wait for the other download${other ? ` (${nameOf(dev, other.id, rows)})` : 's'} first.`);
      const store = await getCatalog(dev).catch((e) => {
        throw refuse(`The store can’t be read now, so the new version might not download. Nothing was deleted. ${e?.message ?? ''}`.trim());
      });
      const entry = store.find((m) => m.id === id);
      if (!entry) throw refuse(`${name} isn’t in the store any more, so its new version can’t be downloaded. Nothing was deleted.`);
      const free = (await getStorage(dev)).free;
      const short = shortBy((entry.size ?? row.size ?? 0) - (row.size ?? 0), free); // deleting the old version frees its space
      if (short) throw refuse(`Not enough space to update ${name}. Free ${gb(short)} more first. Nothing was deleted.`);

      const item: Item = { id, name, size: entry.size ?? row.size };
      s.updating = { ...item, at: Date.now() }; // on disk before the delete, so a crash here is noticed at the next start
      save();
      try {
        await removeAndSee(dev, id);
      } catch (e: any) {
        // still there, or unknown: `updating` stays only when the list couldn't be read either
        const still = await getDevice(dev).then((r) => r.some((x) => x.id === id && x.presence !== 'absent'), () => null);
        if (still !== null) (s.updating = undefined), save();
        throw new TiinyError(e?.kind ?? 'device', `${name} wasn’t updated: the old version couldn’t be deleted. ${e?.message ?? e}`);
      }
      deps.modelsChanged(dev.base);
      step(dev, l, `Downloading the new version of ${name}`);
      try {
        await begin(dev, item, undefined, { update: true });
        s.updating = undefined;
        save();
      } catch (e: any) {
        s.updating = undefined;
        s.lost[id] = { name, error: String(e?.message ?? e), at: Date.now() };
        save();
        throw new TiinyError(e?.kind ?? 'device', `The old version of ${name} was deleted, but the new one didn’t start downloading, so the model isn’t on the Tiiny now. ${e?.message ?? e} Use “Download again” when that’s fixed.`);
      }
      return { ok: `Downloading the new version of ${name}.` };
    });
  };

  // ---------- the queue's own buttons ----------
  const queueRemove = (dev: Device, id: string) => {
    const s = S(dev.base);
    s.queue = s.queue.filter((q) => q.id !== id);
    if (s.stopped?.id === id) s.stopped = undefined;
    save();
    deps.notify(dev.base);
    schedule(dev.base, 0);
  };
  const queueResume = (dev: Device) => {
    S(dev.base).stopped = undefined;
    save();
    deps.notify(dev.base);
    schedule(dev.base, 0);
  };
  const queueClear = (dev: Device) => {
    const s = S(dev.base);
    s.queue = [];
    s.stopped = undefined;
    save();
    deps.notify(dev.base);
    schedule(dev.base, 0);
  };
  const forgetLost = (dev: Device, id: string) => {
    delete S(dev.base).lost[id];
    save();
    deps.notify(dev.base);
  };
  const select = (profile: string) => {
    if (!deps.devices().some((d) => d.profile === profile)) throw refuse('That Tiiny isn’t connected any more.');
    saved.selected = profile;
    save();
    for (const base of Object.keys(saved.devices)) (deps.notify(base), schedule(base, 0));
  };

  // ---------- what the window shows ----------
  /** CruzCode's own side of it: no call to the device. */
  const local = (dev: Device) => {
    const s = S(dev.base);
    const l = L(dev.base);
    return {
      op: l.op ? { ...l.op } : null,
      ask: l.ask ? { id: l.ask.id, name: l.ask.name, unload: l.ask.unload, unloaded: l.ask.unloaded.length, npuRequired: l.ask.npuRequired, npuAvailable: l.ask.npuAvailable } : null,
      queue: s.queue,
      current: s.current ? { id: s.current.id, name: s.current.name, seen: !!s.current.seen } : null,
      stopped: s.stopped ?? null,
      held: s.queue.length > 0 && !isSelected(dev.base),
      lost: Object.entries(s.lost).map(([id, x]) => ({ id, name: x.name, error: x.error })),
      inUse: deps.inUse(dev.base),
    };
  };
  const reading = new Map<string, Promise<any>>();
  /** The device as it is now. Several windows asking at once share one reading. */
  const state = (dev: Device): Promise<{ device: DeviceModel[]; running: Running; storage: Storage | null; npuUsed: number; left: Record<string, number> } & ReturnType<typeof local>> => {
    const k = `${dev.base}\n${dev.key}`;
    const going = reading.get(k);
    if (going) return going;
    const p = (async () => {
      const [device, running, storage] = await Promise.all([readRows(dev), getRunning(dev), getStorage(dev).catch(() => null)]);
      const left: Record<string, number> = {};
      for (const [id, x] of L(dev.base).samples) {
        const t = timeLeft(x);
        if (t !== undefined) left[id] = t;
      }
      return { device, running, storage, npuUsed: npuUsed(running), left, ...local(dev) };
    })().finally(() => reading.delete(k));
    reading.set(k, p);
    return p;
  };

  // downloads left over from the last time CruzCode ran
  for (const base of Object.keys(saved.devices)) schedule(base, Math.min(1500, T.background));

  return {
    state, local, selected, select, download, resume, pause, cancel, load, loadCancel, unload, unloadEverything, delete: del, update, queueRemove, queueResume, queueClear, forgetLost,
    /** The user's connections changed: a waiting queue may have its device back. */
    devicesChanged: () => Object.keys(saved.devices).forEach((b) => schedule(b, 0)),
    /** Is it asking the device anything by itself? (tests) */
    polling: (base: string) => !!lives.get(base)?.timer || !!lives.get(base)?.ticking,
    close: () => {
      closed = true;
      for (const l of lives.values()) clearTimeout(l.timer);
    },
  };
}
export type TiinyJobs = ReturnType<typeof createTiinyJobs>;
