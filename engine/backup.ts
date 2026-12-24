// Safety copies of your data: made before every update (and on request), kept in the data folder, restorable
// from Settings → Data. Updates never touch your data, which lives outside the app; this is a second guard.
//   <data>/backups/<id>/{data/, home/, backup.json}
// Copied: conversations, projects, knowledge, attachments, settings, connections and your skills. Not copied (to
// keep it small): project checkpoints, Recently Deleted, logs, and earlier backups.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.ts';

export type Backup = { id: string; at: number; version: string; reason: 'update' | 'manual' | 'before-restore' | 'before-sync'; bytes: number; files: number };

const KEEP = 5;
// sync: what this computer and a paired one last had in common is about now, not about a copy from earlier
const SKIP_DATA = new Set(['sync', 'backups', 'checkpoints', 'trash', 'logs', 'tools']);
const SKIP_HOME = new Set(['tmp', 'backups']);

const homeDir = () => process.env.CRUZ_HOME || path.join(process.env.HOME || process.env.USERPROFILE || '', '.cruzcode');
export const backupsDir = () => path.join(dataDir(), 'backups');

/** The two folders that hold your data, and what to leave out of each (the data folder can sit inside home on Linux). */
function roots() {
  const data = path.resolve(dataDir());
  const home = path.resolve(homeDir());
  const inside = (a: string, b: string) => a !== b && a.startsWith(b + path.sep);
  const nestedData = inside(data, home) ? path.relative(home, data).split(path.sep)[0] : null;
  return [
    { name: 'data', dir: data, skip: SKIP_DATA },
    ...(home !== data && !inside(home, data) ? [{ name: 'home', dir: home, skip: new Set([...SKIP_HOME, ...(nestedData ? [nestedData] : [])]) }] : []),
  ];
}

function copyTree(src: string, dst: string, skipTop: Set<string>): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  const walk = (s: string, d: string, top: boolean) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(s, { withFileTypes: true });
    } catch {
      return;
    }
    fs.mkdirSync(d, { recursive: true });
    for (const e of entries) {
      if (top && skipTop.has(e.name)) continue;
      const a = path.join(s, e.name);
      const b = path.join(d, e.name);
      if (e.isDirectory()) walk(a, b, false);
      else if (e.isFile()) {
        fs.copyFileSync(a, b, fs.constants.COPYFILE_FICLONE);
        bytes += fs.statSync(b).size;
        files++;
      }
    }
  };
  walk(src, dst, true);
  return { bytes, files };
}

export function listBackups(): Backup[] {
  const out: Backup[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(backupsDir());
  } catch {}
  for (const n of names) {
    try {
      const b = JSON.parse(fs.readFileSync(path.join(backupsDir(), n, 'backup.json'), 'utf8'));
      if (b && b.id === n) out.push(b);
    } catch {} // a copy that didn't finish has no backup.json: ignored, and removed by the next prune
  }
  return out.sort((a, b) => b.at - a.at);
}

function prune(keep: number, spare?: string) {
  const good = new Set(listBackups().slice(0, keep).map((b) => b.id));
  if (spare) good.add(spare);
  let names: string[] = [];
  try {
    names = fs.readdirSync(backupsDir());
  } catch {}
  for (const n of names) if (!good.has(n)) fs.rmSync(path.join(backupsDir(), n), { recursive: true, force: true });
}

/** Copy your data now. The copy only counts once backup.json is written, so a half-made copy is never offered. */
export function makeBackup(reason: Backup['reason'], version: string, keep = KEEP, spare?: string): Backup {
  const at = Date.now();
  const id = `${new Date(at).toISOString().replace(/[:.]/g, '-')}-${reason}`;
  const dir = path.join(backupsDir(), id);
  let bytes = 0;
  let files = 0;
  for (const r of roots()) {
    const c = copyTree(r.dir, path.join(dir, r.name), r.skip);
    bytes += c.bytes;
    files += c.files;
  }
  const b: Backup = { id, at, version, reason, bytes, files };
  fs.writeFileSync(path.join(dir, 'backup.json'), JSON.stringify(b, null, 2));
  prune(keep, spare);
  return b;
}

/** Put a backup back: first copies where you are now (so this can be undone), then replaces your data with it.
 *  CruzCode must restart afterwards, since it keeps some of your data in memory. */
export function restoreBackup(id: string, version: string): { before: Backup; restored: Backup } {
  const b = listBackups().find((x) => x.id === id);
  if (!b) throw new Error('That backup no longer exists.');
  const before = makeBackup('before-restore', version, KEEP + 1, id); // never clearing away the one being put back
  const src = path.join(backupsDir(), id);
  if (!roots().some((r) => fs.existsSync(path.join(src, r.name)))) throw new Error('That backup’s files are missing, so nothing was changed.');
  for (const r of roots()) {
    const from = path.join(src, r.name);
    if (!fs.existsSync(from)) continue;
    // clear what the backup replaces (never the backups themselves or what backups leave out)
    for (const n of fs.existsSync(r.dir) ? fs.readdirSync(r.dir) : []) if (!r.skip.has(n)) fs.rmSync(path.join(r.dir, n), { recursive: true, force: true });
    copyTree(from, r.dir, new Set());
  }
  // forget what paired computers had in common, so the next sync joins both instead of taking old data for deletions
  const sync = path.join(dataDir(), 'sync');
  for (const n of fs.existsSync(sync) ? fs.readdirSync(sync) : []) if (n.endsWith('.base.json')) fs.rmSync(path.join(sync, n), { force: true });
  return { before, restored: b };
}
