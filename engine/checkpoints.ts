// Project checkpoints: the project folder as it was after each AI reply, so you can go back to any of them.
// Each checkpoint is a list of files (path → content hash); the contents are stored once by hash under the data folder,
// so a checkpoint costs only the files that changed. Nothing is ever written to the project's own Git.
//   • start   the folder before CruzCode's first change
//   • yours   changes made outside CruzCode since the last checkpoint (saved before the next reply, so going back
//             never silently loses them)
//   • reply   after an AI reply that changed files (labelled with what you asked)
//   • before  where you were just before going back (so going back can be undone)
//   • restored the folder after going back
// Skipped, like the safety copy (guard.ts): dependency and cache folders, files over 64 MB, and what the folder's
// .gitignore files exclude. Going back never touches skipped files. Files it removes go to Recently Deleted.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from './paths.ts';
import { putInTrash } from './trash.ts';
import type { TrashItem } from './trash.ts';
import { SKIP_DIRS, SKIP_FILES, MAX_FILE, MAX_FILES } from './guard.ts';

export type CheckpointKind = 'start' | 'yours' | 'reply' | 'before' | 'restored';
/** path → [content hash, size, mtime, executable] */
type FileEntry = [hash: string, size: number, mtimeMs: number, exec: boolean];
type Manifest = Record<string, FileEntry>;
export type Checkpoint = {
  id: string;
  at: number;
  kind: CheckpointKind;
  label: string;
  conv?: string;
  node?: string;
  /** what changed since the checkpoint before it (lists capped at 200) */
  added: string[];
  changed: string[];
  removed: string[];
  counts: { added: number; changed: number; removed: number };
  files: number;
};
type Index = { root: string; checkpoints: Checkpoint[]; prunedAt?: number };

export const DEFAULT_KEEP_DAYS = 30;
const CAP = 200;
const baseDir = () => path.join(dataDir(), 'checkpoints');
const idOf = (root: string) => crypto.createHash('sha1').update(path.resolve(root)).digest('hex').slice(0, 16);
const storeOf = (root: string) => path.join(baseDir(), idOf(root));
const indexFile = (root: string) => path.join(storeOf(root), 'index.json');
const manifestFile = (root: string, id: string) => path.join(storeOf(root), 'cp', `${id}.json`);
const objectFile = (root: string, hash: string) => path.join(storeOf(root), 'objects', hash.slice(0, 2), hash.slice(2));

// one operation at a time per folder (two chats can share a folder)
const locks = new Map<string, Promise<unknown>>();
function locked<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(root);
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(key, next.catch(() => {}));
  return next;
}

function readIndex(root: string): Index {
  try {
    const ix = JSON.parse(fs.readFileSync(indexFile(root), 'utf8')) as Index;
    if (ix && Array.isArray(ix.checkpoints)) return ix;
  } catch {}
  return { root: path.resolve(root), checkpoints: [] };
}
function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data));
  fs.renameSync(file + '.tmp', file);
}
function readManifest(root: string, id: string): Manifest | undefined {
  try {
    return JSON.parse(fs.readFileSync(manifestFile(root, id), 'utf8')) as Manifest;
  } catch {
    return undefined;
  }
}

// ---------- .gitignore (the common forms: names, *.ext, /anchored, dir/, a/b, **; ! re-includes) ----------
type Rule = { re: RegExp; neg: boolean; dirOnly: boolean };
function globRe(pat: string): string {
  let out = '';
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i];
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        out += '.*';
        i++;
        if (pat[i + 1] === '/') i++;
      } else out += '[^/]*';
    } else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}
function parseIgnore(text: string, base: string): Rule[] {
  const rules: Rule[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    const neg = line.startsWith('!');
    if (neg) line = line.slice(1);
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    if (!line) continue;
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    const prefix = base ? `${base.replace(/[.+^${}()|[\]\\]/g, '\\$&')}/` : '';
    const body = globRe(line);
    const re = anchored ? new RegExp(`^${prefix}${body}$`) : new RegExp(`^${prefix}(?:.*/)?${body}$`);
    rules.push({ re, neg, dirOnly });
  }
  return rules;
}
const ignored = (rules: Rule[], rel: string, isDir: boolean) => {
  let out = false;
  for (const r of rules) if ((!r.dirOnly || isDir) && r.re.test(rel)) out = !r.neg;
  return out;
};

/** The files worth keeping: relative path ('/'-separated) → stat. Symlinks are not followed. */
async function walk(root: string): Promise<{ files: Map<string, fs.Stats>; tooBig: boolean }> {
  const files = new Map<string, fs.Stats>();
  const stack: { rel: string; rules: Rule[] }[] = [{ rel: '', rules: [] }];
  while (stack.length) {
    const { rel, rules: inherited } = stack.pop()!;
    const abs = path.join(root, rel);
    let rules = inherited;
    try {
      const gi = await fsp.readFile(path.join(abs, '.gitignore'), 'utf8');
      rules = [...inherited, ...parseIgnore(gi, rel)];
    } catch {}
    let ents: fs.Dirent[];
    try {
      ents = await fsp.readdir(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !ignored(rules, r, true)) stack.push({ rel: r, rules });
      } else if (e.isFile() && !SKIP_FILES.has(e.name) && !ignored(rules, r, false)) {
        try {
          const st = await fsp.stat(path.join(root, r));
          if (st.size <= MAX_FILE) files.set(r, st);
        } catch {}
        if (files.size > MAX_FILES) return { files, tooBig: true };
      }
    }
  }
  return { files, tooBig: false };
}

async function hashOf(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** The folder as it is now (reusing hashes of files whose size and time haven't changed); stores new contents. */
async function scan(root: string, prev: Manifest | undefined, store: boolean): Promise<{ manifest: Manifest; tooBig: boolean }> {
  const { files, tooBig } = await walk(root);
  const manifest: Manifest = {};
  if (tooBig) return { manifest, tooBig };
  for (const [rel, st] of files) {
    const mtime = Math.floor(st.mtimeMs);
    const exec = (st.mode & 0o111) !== 0;
    const old = prev?.[rel];
    let hash = old && old[1] === st.size && old[2] === mtime ? old[0] : '';
    const abs = path.join(root, rel);
    try {
      if (!hash) hash = await hashOf(abs);
      if (store) {
        const obj = objectFile(root, hash);
        if (!fs.existsSync(obj)) {
          fs.mkdirSync(path.dirname(obj), { recursive: true });
          // a copy-on-write clone where the disk supports it (no extra space until the file changes)
          await fsp.copyFile(abs, obj + '.tmp', fs.constants.COPYFILE_FICLONE);
          if ((await hashOf(obj + '.tmp')) !== hash) {
            fs.rmSync(obj + '.tmp', { force: true }); // changed while copying: next checkpoint gets it
            continue;
          }
          fs.renameSync(obj + '.tmp', obj);
        }
      }
      manifest[rel] = [hash, st.size, mtime, exec];
    } catch {} // vanished or unreadable mid-scan: left out of this checkpoint
  }
  return { manifest, tooBig: false };
}

function diff(from: Manifest | undefined, to: Manifest) {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [p, e] of Object.entries(to)) {
    const o = from?.[p];
    if (!o) added.push(p);
    else if (o[0] !== e[0] || o[3] !== e[3]) changed.push(p);
  }
  for (const p of Object.keys(from ?? {})) if (!(p in to)) removed.push(p);
  return { added, changed, removed };
}

const newId = () => `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

export type SaveResult = { checkpoint?: Checkpoint; tooBig?: boolean };

/** Save a checkpoint if the folder differs from the last one (and always the first time). */
export function saveCheckpoint(root: string, o: { kind: CheckpointKind; label: string; conv?: string; node?: string; keepDays?: number }): Promise<SaveResult> {
  return locked(root, async () => {
    const ix = readIndex(root);
    const last = ix.checkpoints[ix.checkpoints.length - 1];
    const prev = last ? readManifest(root, last.id) : undefined;
    const { manifest, tooBig } = await scan(root, prev, true);
    if (tooBig) return { tooBig: true };
    const d = diff(prev, manifest);
    if (last && !d.added.length && !d.changed.length && !d.removed.length) return {};
    const kind = last ? o.kind : 'start';
    const cp: Checkpoint = {
      id: newId(),
      at: Date.now(),
      kind,
      label: (last ? o.label : 'Before CruzCode changed anything').trim().slice(0, 200) || 'Checkpoint',
      conv: last ? o.conv : undefined,
      node: last ? o.node : undefined,
      added: d.added.slice(0, CAP),
      changed: d.changed.slice(0, CAP),
      removed: d.removed.slice(0, CAP),
      counts: { added: d.added.length, changed: d.changed.length, removed: d.removed.length },
      files: Object.keys(manifest).length,
    };
    writeJson(manifestFile(root, cp.id), manifest);
    ix.checkpoints.push(cp);
    writeJson(indexFile(root), ix);
    prune(root, o.keepDays ?? DEFAULT_KEEP_DAYS);
    return { checkpoint: cp };
  });
}

/** Newest first. */
export function listCheckpoints(root: string): Checkpoint[] {
  return [...readIndex(root).checkpoints].reverse();
}

export type RestorePlan = { target: Checkpoint; write: string[]; remove: string[]; outside: string[] };

/** What going back to a checkpoint would do, without doing it. `outside`: files changed since the last checkpoint. */
export function planRestore(root: string, id: string): Promise<RestorePlan> {
  return locked(root, () => plan(root, id));
}
async function plan(root: string, id: string): Promise<RestorePlan> {
  const ix = readIndex(root);
  const target = ix.checkpoints.find((c) => c.id === id);
  const want = target && readManifest(root, id);
  if (!target || !want) throw new Error('That checkpoint no longer exists.');
  const last = ix.checkpoints[ix.checkpoints.length - 1];
  const lastM = readManifest(root, last.id);
  const { manifest: now, tooBig } = await scan(root, lastM, false);
  if (tooBig) throw new Error('The folder now has too many files to check.');
  const d = diff(now, want); // from now to the target
  const o = diff(lastM, now);
  return { target, write: [...d.added, ...d.changed], remove: d.removed, outside: [...o.added, ...o.changed, ...o.removed] };
}

/** Go back to a checkpoint: first saves where you are (so this can be undone), then rewrites the files that differ.
 *  Files that didn't exist at that checkpoint go to Recently Deleted. Skipped files are never touched. */
export function restoreCheckpoint(root: string, id: string, o: { keepDays?: number } = {}): Promise<{ before?: Checkpoint; undoTo?: string; restored?: Checkpoint; trashed?: TrashItem; written: number; removed: number }> {
  return (async () => {
    const target = readIndex(root).checkpoints.find((c) => c.id === id);
    if (!target) throw new Error('That checkpoint no longer exists.');
    const name = `“${target.label.slice(0, 60)}”`;
    const before = (await saveCheckpoint(root, { kind: 'before', label: `Before going back to ${name}`, keepDays: o.keepDays })).checkpoint;
    // the checkpoint that undoes this: the one just saved, or the latest if nothing had changed since it
    const undoTo = before?.id ?? readIndex(root).checkpoints.at(-1)?.id;
    const res = await locked(root, async () => {
      const p = await plan(root, id);
      const want = readManifest(root, id)!;
      for (const rel of p.write) {
        const [hash, , , exec] = want[rel];
        const obj = objectFile(root, hash);
        if (!fs.existsSync(obj)) throw new Error(`The saved copy of ${rel} is missing, so nothing more was changed.`);
        const dest = path.join(root, ...rel.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        // replace, not write through: a hard-linked or read-only file is swapped for the saved one
        const tmp = `${dest}.cruz-restore-${process.pid}`;
        await fsp.copyFile(obj, tmp, fs.constants.COPYFILE_FICLONE);
        await fsp.chmod(tmp, exec ? 0o755 : 0o644).catch(() => {});
        await fsp.rename(tmp, dest); // modified now: build tools see the file changed and rebuild it
      }
      let trashed: TrashItem | undefined;
      if (p.remove.length) {
        trashed = putInTrash('ai-files', `Files removed going back to ${name}`, {
          move: p.remove.map((rel) => path.join(root, ...rel.split('/'))),
          meta: { root, count: p.remove.length, paths: p.remove.slice(0, CAP), by: 'checkpoint' },
          detail: path.basename(root),
        });
        // folders left empty by the move
        for (const rel of p.remove) {
          let dir = path.dirname(path.join(root, ...rel.split('/')));
          while (dir.startsWith(path.resolve(root) + path.sep)) {
            try {
              fs.rmdirSync(dir);
            } catch {
              break;
            }
            dir = path.dirname(dir);
          }
        }
      }
      return { trashed, written: p.write.length, removed: p.remove.length };
    });
    const restored = (await saveCheckpoint(root, { kind: 'restored', label: `Went back to ${name}`, conv: target.conv, node: target.node, keepDays: o.keepDays })).checkpoint;
    return { before, undoTo, restored, ...res };
  })();
}

/** Forget checkpoints older than keepDays (always keeping the newest), then the contents no checkpoint uses. */
function prune(root: string, keepDays: number) {
  if (!keepDays || keepDays <= 0) return;
  const ix = readIndex(root);
  const day = 86_400_000;
  if (ix.prunedAt && Date.now() - ix.prunedAt < day / 4) return;
  const cutoff = Date.now() - keepDays * day;
  const keep = ix.checkpoints.filter((c, i) => c.at >= cutoff || i === ix.checkpoints.length - 1);
  ix.prunedAt = Date.now();
  if (keep.length === ix.checkpoints.length) return writeJson(indexFile(root), ix);
  for (const c of ix.checkpoints) if (!keep.includes(c)) fs.rmSync(manifestFile(root, c.id), { force: true });
  ix.checkpoints = keep;
  writeJson(indexFile(root), ix);
  const used = new Set<string>();
  for (const c of keep) for (const e of Object.values(readManifest(root, c.id) ?? {})) used.add(e[0]);
  const objects = path.join(storeOf(root), 'objects');
  for (const sub of fs.existsSync(objects) ? fs.readdirSync(objects) : []) {
    for (const f of fs.readdirSync(path.join(objects, sub))) if (!used.has(sub + f)) fs.rmSync(path.join(objects, sub, f), { force: true });
  }
}

/** For tests and the settings page: how much disk the checkpoints of a folder use. */
export function checkpointBytes(root: string): number {
  let n = 0;
  const walkSize = (d: string) => {
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walkSize(p);
      else n += fs.statSync(p).size;
    }
  };
  walkSize(storeOf(root));
  return n;
}
