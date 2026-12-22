// Safety net for Code mode: whatever way the AI deletes a file during a turn (a shell command, a script, git clean…),
// the file goes to Recently Deleted for 7 days instead of being lost.
// Before a turn, CruzCode brings a private copy of the project folder up to date (on APFS these are copy-on-write
// clones: no extra space until a file changes). After the turn, anything that was there before and is gone now moves
// from that copy into Recently Deleted, as one item for the turn.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from './paths.ts';
import { putInTrash, hashFile, holdMs } from './trash.ts';
import type { TrashItem } from './trash.ts';

/** Downloaded dependencies, caches and heavy build output: re-creatable, so not copied. */
export const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache', '.cache', '.gradle', 'target', 'DerivedData', 'Pods', '.cruzcode-guard', '.cruzapp', '.expo', '.cruz' + '-vibe-guard']);
export const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);
/** Bigger files aren't copied (a 64 MB cap keeps a video or a built installer from filling the disk). */
export const MAX_FILE = 64 * 1024 * 1024;
/** Past this many files the folder is too big to watch this way (a home folder picked by mistake, say). */
export const MAX_FILES = 25_000;

type Entry = [size: number, mtimeMs: number];
type Manifest = { root: string; files: Record<string, Entry>; active: boolean; at: number; skipped: number };

const inFlight = new Map<string, number>(); // turns running in a folder right now (two chats can share one)
const ready = new Map<string, Promise<boolean>>(); // the first turn's snapshot: later turns wait on it (true = watching)
const guardRoot = () => path.join(dataDir(), 'guard');
const idOf = (root: string) => crypto.createHash('sha1').update(path.resolve(root)).digest('hex').slice(0, 16);
const mirrorOf = (root: string) => path.join(guardRoot(), idOf(root));
const manifestFile = (root: string) => path.join(mirrorOf(root), 'manifest.json');
const copyOf = (root: string, rel: string) => path.join(mirrorOf(root), 'files', rel);

function readManifest(root: string): Manifest | undefined {
  try {
    const m = JSON.parse(fs.readFileSync(manifestFile(root), 'utf8')) as Manifest;
    return m && m.files ? m : undefined;
  } catch {
    return undefined;
  }
}
function writeManifest(root: string, m: Manifest) {
  const f = manifestFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(m));
  fs.renameSync(f + '.tmp', f);
}

/** Every file under root worth keeping: relative path → [size, mtime]. Symlinks are not followed. */
async function walk(root: string): Promise<{ files: Map<string, Entry>; skipped: number; tooBig: boolean }> {
  const files = new Map<string, Entry>();
  let skipped = 0;
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop()!;
    let ents: fs.Dirent[];
    try {
      ents = await fsp.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(r);
      } else if (e.isFile() && !SKIP_FILES.has(e.name)) {
        try {
          const st = await fsp.stat(path.join(root, r));
          if (st.size > MAX_FILE) skipped++;
          else files.set(r, [st.size, Math.floor(st.mtimeMs)]);
        } catch {}
        if (files.size > MAX_FILES) return { files, skipped, tooBig: true };
      }
    }
  }
  return { files, skipped, tooBig: false };
}

/** Is the private copy missing (the first turn in this folder takes a little longer)? */
export const needsFirstCopy = (root: string) => !readManifest(root);

/**
 * Before an AI turn in `root`: bring the private copy up to date. Returns what an earlier turn left behind if the app
 * quit mid-turn (its deletions are caught now). Returns `{ watching: false }` when the folder is too big to watch.
 */
export async function beforeTurn(root: string): Promise<{ watching: boolean; recovered?: TrashItem; skipped: number }> {
  root = path.resolve(root);
  // take the slot before the first await, so two chats starting together in one folder can't both think they're first
  const busy = inFlight.get(root) ?? 0;
  inFlight.set(root, busy + 1);
  if (busy) {
    // another chat's turn is taking (or took) the snapshot this one starts from: wait for it
    const first = await ready.get(root)?.catch(() => false);
    if (first === false) release(root);
    return { watching: first !== false, skipped: 0 };
  }
  const p = snapshot(root);
  ready.set(root, p.then((r) => r.watching));
  try {
    const r = await p;
    if (!r.watching) release(root); // not watched, so afterTurn won't be called for it
    return r;
  } catch (e) {
    release(root);
    throw e;
  }
}

/** Gives back a turn's slot when nothing will settle it. */
function release(root: string) {
  const n = (inFlight.get(root) ?? 1) - 1;
  if (n > 0) inFlight.set(root, n);
  else {
    inFlight.delete(root);
    ready.delete(root);
  }
}

async function snapshot(root: string): Promise<{ watching: boolean; recovered?: TrashItem; skipped: number }> {
  let prev = readManifest(root);
  let recovered: TrashItem | undefined;
  if (prev?.active) {
    // the app stopped mid-turn last time: settle that turn first
    recovered = await settle(root, prev, 'an interrupted turn');
    prev = readManifest(root);
  }
  const { files, skipped, tooBig } = await walk(root);
  if (tooBig) return { watching: false, recovered, skipped };
  const old = prev?.files ?? {};
  const keep: Record<string, Entry> = {};
  for (const [rel, ent] of files) {
    const o = old[rel];
    if (o && o[0] === ent[0] && o[1] === ent[1] && fs.existsSync(copyOf(root, rel))) {
      keep[rel] = ent;
      continue;
    }
    try {
      const dst = copyOf(root, rel);
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.rm(dst, { force: true });
      await fsp.copyFile(path.join(root, rel), dst, fs.constants.COPYFILE_FICLONE); // a clone where the disk can, else a copy
      keep[rel] = ent;
    } catch {} // unreadable or locked: not covered this turn
  }
  // drop copies of files that are gone since last time (deleted by you, outside a turn)
  for (const rel of Object.keys(old)) if (!keep[rel]) await fsp.rm(copyOf(root, rel), { force: true }).catch(() => {});
  writeManifest(root, { root, files: keep, active: true, at: Date.now(), skipped });
  return { watching: true, recovered, skipped };
}

/** After the turn: files that were there before and are gone now go to Recently Deleted (one item for the turn). */
export async function afterTurn(root: string, label = 'the AI'): Promise<TrashItem | undefined> {
  root = path.resolve(root);
  const n = (inFlight.get(root) ?? 1) - 1;
  if (n > 0) {
    inFlight.set(root, n); // another turn is still working in this folder: settle when the last one ends
    return undefined;
  }
  inFlight.delete(root);
  ready.delete(root);
  const m = readManifest(root);
  if (!m?.active) return undefined;
  return settle(root, m, label);
}

async function settle(root: string, m: Manifest, by: string): Promise<TrashItem | undefined> {
  const { files: now } = await walk(root);
  const gone = Object.keys(m.files).filter((rel) => !now.has(rel) && !fs.existsSync(path.join(root, rel)));
  // a file moved or renamed (same content now at a new path) wasn't lost: don't hold a copy of it
  const fresh = new Map<number, string[]>();
  for (const [rel, [size]] of now) if (!m.files[rel]) fresh.set(size, [...(fresh.get(size) ?? []), rel]);
  const lost: string[] = [];
  for (const rel of gone) {
    const same = fresh.get(m.files[rel][0]);
    const h = same?.length ? hashFile(copyOf(root, rel)) : undefined;
    const i = h ? same!.findIndex((r) => hashFile(path.join(root, r)) === h) : -1;
    if (i >= 0) same!.splice(i, 1);
    else lost.push(rel);
  }
  let item: TrashItem | undefined;
  if (lost.length) {
    // group by the highest folder that is gone entirely, so "rm -rf src" is one "src" entry, not hundreds
    const groups = new Map<string, string[]>();
    for (const rel of lost) {
      let top = rel;
      for (let d = path.posix.dirname(rel); d !== '.' && !fs.existsSync(path.join(root, d)); d = path.posix.dirname(d)) top = d;
      groups.set(top, [...(groups.get(top) ?? []), rel]);
    }
    const stage = path.join(guardRoot(), `stage-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`);
    const moves: { from: string; orig: string }[] = [];
    for (const [top, rels] of groups) {
      const isDir = rels.length > 1 || rels[0] !== top;
      const from = isDir ? path.join(stage, String(moves.length), path.basename(top)) : copyOf(root, top);
      if (isDir) {
        for (const rel of rels) {
          const dst = path.join(from, path.posix.relative(top, rel));
          await fsp.mkdir(path.dirname(dst), { recursive: true });
          await fsp.rename(copyOf(root, rel), dst).catch(() => fsp.copyFile(copyOf(root, rel), dst));
        }
      }
      moves.push({ from, orig: path.join(root, top) });
    }
    const names = [...groups.keys()].map((t) => (groups.get(t)!.length > 1 || groups.get(t)![0] !== t ? `${t}/` : t));
    const label = names.length === 1 ? names[0] : `${lost.length} files`;
    item = putInTrash('ai-files', label, { move: moves, meta: { root, count: lost.length, paths: lost.slice(0, 200), by }, detail: path.basename(root) });
    await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
  // the copy forgets what's gone (it's in Recently Deleted now, or lives on under a new name)
  const files: Record<string, Entry> = {};
  for (const [rel, ent] of Object.entries(m.files)) {
    if (now.has(rel) || fs.existsSync(path.join(root, rel))) files[rel] = ent;
    else await fsp.rm(copyOf(root, rel), { force: true }).catch(() => {});
  }
  writeManifest(root, { ...m, files, active: false, at: Date.now() });
  return item;
}

/** Copies of folders nobody has worked in for a week are just disk space: remove them. */
export function sweepGuards(now = Date.now()) {
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(guardRoot());
  } catch {
    return 0;
  }
  let n = 0;
  for (const id of ids) {
    const d = path.join(guardRoot(), id);
    if (id.startsWith('stage-')) {
      try {
        if (now - fs.statSync(d).mtimeMs > 86_400_000) fs.rmSync(d, { recursive: true, force: true });
      } catch {}
      continue;
    }
    try {
      const m = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8')) as Manifest;
      if (m.active || inFlight.has(m.root) || now - m.at < holdMs()) continue;
    } catch {}
    fs.rmSync(d, { recursive: true, force: true });
    n++;
  }
  return n;
}

/** What an app restart does to turns in flight (for tests of the interrupted-turn recovery). */
export function forgetTurnsInFlight() {
  inFlight.clear();
  ready.clear();
}
