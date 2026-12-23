// Recently Deleted: everything the user deletes is held here for 7 days and can be restored, then erased for good.
// Each item is a folder under <data>/trash/<id>: item.json (what it was, where it lived, when it goes) + payload/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from './paths.ts';

export const HOLD_DAYS = 7;
const DAY = 86_400_000;
/** How long deleted things are kept (tests shorten it with CRUZ_TRASH_HOLD_MS). */
export const holdMs = () => Number(process.env.CRUZ_TRASH_HOLD_MS) || HOLD_DAYS * DAY;

export type TrashKind = 'conversation' | 'project' | 'knowledge' | 'skill' | 'background' | 'files' | 'ai-files' | 'branch' | 'connection' | 'bot' | 'texts';
/** `ifHash`: a snapshot (Git discard) may go back over the file in place only while it is still exactly as the discard left it. */
export type TrashFile = { orig: string; key: string; dir: boolean; ifHash?: string };
export type TrashItem = { id: string; kind: TrashKind; label: string; detail?: string; deletedAt: number; purgeAt: number; files: TrashFile[]; size: number; meta?: any };

type Hooks = {
  /** throw to refuse a restore before anything moves (its project is gone, say) */
  check?: (item: TrashItem) => void;
  /** after the files are back: re-link records; may return a note for the user */
  restore?: (item: TrashItem, placed: Record<string, string>) => void | string | Promise<void | string>;
  /** just before the item is erased for good (drop its secret from the vault, say) */
  purge?: (item: TrashItem) => void | Promise<void>;
};
const hooks = new Map<TrashKind, Hooks>();
export function onTrash(kind: TrashKind, h: Hooks) {
  hooks.set(kind, h);
}

export const trashDir = () => path.join(dataDir(), 'trash');
/** An item's own folder (for a secret kept beside it when the system has no vault). */
export const trashItemDir = (id: string) => itemDir(id);
const itemDir = (id: string) => {
  if (typeof id !== 'string' || !/^t\w{6,40}$/.test(id)) throw new Error('That isn’t in Recently Deleted.');
  return path.join(trashDir(), id);
};
const newTrashId = () => 't' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');

function sizeOf(p: string): number {
  try {
    const st = fs.lstatSync(p);
    if (!st.isDirectory()) return st.size;
    let n = 0;
    for (const e of fs.readdirSync(p)) n += sizeOf(path.join(p, e));
    return n;
  } catch {
    return 0;
  }
}

/** rename; copy then remove when the trash is on another disk (a project folder on an external drive) */
function move(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (e: any) {
    if (!['EXDEV', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
    try {
      fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    } catch (err) {
      fs.rmSync(to, { recursive: true, force: true }); // half a copy is no copy, and the original is untouched
      throw err;
    }
    try {
      fs.rmSync(from, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
    } catch (err: any) {
      // everything is safe in the new place; another program still has something open in the old one
      console.error(`warning: ${from} was moved, but some of it couldn't be removed there: ${err.message}`);
    }
  }
}

export function hashFile(p: string): string | undefined {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
  } catch {
    return undefined;
  }
}

/** "notes.txt" → "notes (restored).txt", then "(restored 2)"…: a restore never overwrites what is there now */
function freePath(p: string): string {
  if (!fs.existsSync(p)) return p;
  const ext = fs.statSync(p).isDirectory() ? '' : path.extname(p);
  const base = p.slice(0, p.length - ext.length);
  for (let i = 1; ; i++) {
    const c = `${base} (restored${i > 1 ? ' ' + i : ''})${ext}`;
    if (!fs.existsSync(c)) return c;
  }
}

function writeItem(item: TrashItem) {
  const f = path.join(itemDir(item.id), 'item.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(item, null, 1));
  fs.renameSync(f + '.tmp', f);
}
function readItem(id: string): TrashItem | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(itemDir(id), 'item.json'), 'utf8'));
  } catch {
    return undefined;
  }
}
/** save a changed item (more metadata once the delete has finished) */
export const updateTrash = (item: TrashItem) => writeItem(item);

/**
 * Hold something for 7 days. `move`: paths taken away now (they disappear from where they were).
 * `copy`: paths snapshotted before something else changes them in place (a Git discard); call sealTrash after.
 * A `{ from, orig }` move takes `from` (a saved copy) and records `orig` as where it goes back to.
 */
export function putInTrash(kind: TrashKind, label: string, o: { move?: (string | { from: string; orig: string })[]; copy?: string[]; meta?: any; detail?: string } = {}): TrashItem {
  const now = Date.now();
  const item: TrashItem = { id: newTrashId(), kind, label: label.trim().slice(0, 200) || 'Untitled', detail: o.detail, deletedAt: now, purgeAt: now + holdMs(), files: [], size: 0, meta: o.meta };
  const payload = path.join(itemDir(item.id), 'payload');
  fs.mkdirSync(payload, { recursive: true });
  writeItem(item); // first, so nothing taken is ever left without a record
  const take = (src: string | { from: string; orig: string }, how: 'move' | 'copy') => {
    const p = typeof src === 'string' ? src : src.from;
    const orig = typeof src === 'string' ? src : src.orig;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return; // already gone: nothing to hold
    }
    const key = `${item.files.length}-${path.basename(orig)}`.slice(0, 120);
    const to = path.join(payload, key);
    item.size += sizeOf(p);
    item.files.push({ orig, key, dir: st.isDirectory() });
    writeItem(item); // before anything moves, so a crash or an error can't leave files nobody knows about
    try {
      if (how === 'move') move(p, to);
      else fs.cpSync(p, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    } catch (e) {
      item.files.pop();
      writeItem(item);
      throw e;
    }
  };
  for (const p of o.copy ?? []) take(p, 'copy');
  for (const p of o.move ?? []) take(p, 'move');
  return item;
}

/** after a snapshot's originals were changed: remember how they look now, so restore can tell if anyone touched them since */
export function sealTrash(item: TrashItem) {
  for (const f of item.files) if (!f.dir) f.ifHash = hashFile(f.orig);
  writeItem(item);
}

function allItems(): TrashItem[] {
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(trashDir());
  } catch {
    return [];
  }
  const out: TrashItem[] = [];
  for (const id of ids) {
    if (!/^t\w{6,40}$/.test(id)) continue;
    const it = readItem(id);
    if (it) out.push(it);
    else {
      // a folder with no readable record: keep it for the hold, then let it go
      try {
        if (Date.now() - fs.statSync(path.join(trashDir(), id)).mtimeMs > holdMs()) fs.rmSync(path.join(trashDir(), id), { recursive: true, force: true });
      } catch {}
    }
  }
  return out.sort((a, b) => b.deletedAt - a.deletedAt);
}

/** What's in Recently Deleted (expired items are erased first). */
export function listTrash(): TrashItem[] {
  sweepTrash();
  return allItems();
}

export function getTrashItem(id: string): TrashItem | undefined {
  return readItem(id);
}

/** Put an item back where it was. Anything now in its place is kept: the restored copy gets "(restored)" in its name. */
export async function restoreFromTrash(id: string): Promise<{ item: TrashItem; placed: Record<string, string>; note?: string }> {
  const item = readItem(id);
  if (!item) throw new Error('That isn’t in Recently Deleted any more.');
  hooks.get(item.kind)?.check?.(item);
  const placed: Record<string, string> = {};
  for (const f of item.files) {
    const from = path.join(itemDir(id), 'payload', f.key);
    if (!fs.existsSync(from)) continue;
    let to = f.orig;
    try {
      if (fs.existsSync(to)) {
        if (f.ifHash && !f.dir && hashFile(to) === f.ifHash) fs.rmSync(to, { force: true }); // untouched since the discard
        else to = freePath(to);
      }
      move(from, to);
    } catch (e: any) {
      // keep what hasn't gone back yet, so nothing is lost; the user can try again
      writeItem({ ...item, files: item.files.filter((x) => !placed[x.orig]) });
      throw new Error(`Couldn’t put back ${path.basename(f.orig)}: ${e.message}`);
    }
    placed[f.orig] = to;
  }
  const payload = path.join(itemDir(id), 'payload');
  const left = fs.existsSync(payload) && fs.readdirSync(payload).length > 0;
  try {
    const note = await hooks.get(item.kind)?.restore?.(item, placed);
    return { item, placed, note: left ? `Some files couldn’t be put back by themselves. Until this item expires, they are in ${payload}` : note || undefined };
  } finally {
    if (!left) fs.rmSync(itemDir(id), { recursive: true, force: true }); // everything is back in place
  }
}

/** Erase one item now, for good. */
export function purgeTrash(id: string): boolean {
  const item = readItem(id);
  if (item) {
    try {
      const r = hooks.get(item.kind)?.purge?.(item);
      if (r && typeof (r as any).catch === 'function') (r as Promise<void>).catch(() => {});
    } catch {}
  }
  const d = itemDir(id);
  const had = fs.existsSync(d);
  fs.rmSync(d, { recursive: true, force: true });
  return had;
}

/** Erase everything in Recently Deleted now. */
export function emptyTrash(): number {
  let n = 0;
  for (const it of allItems()) if (purgeTrash(it.id)) n++;
  return n;
}

/** Erase what has been held past its 7 days. */
export function sweepTrash(now = Date.now()): number {
  let n = 0;
  for (const it of allItems()) if (it.purgeAt <= now && purgeTrash(it.id)) n++;
  return n;
}

let sweeper: ReturnType<typeof setInterval> | undefined;
/** Sweep at start, then every hour while the engine runs. */
export function startTrashSweeper(log?: (n: number) => void) {
  const run = () => {
    try {
      const n = sweepTrash();
      if (n && log) log(n);
    } catch {}
  };
  run();
  if (!sweeper) {
    sweeper = setInterval(run, 3_600_000);
    sweeper.unref?.();
  }
}
