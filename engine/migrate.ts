// The app was called Cruz-Vibe until 0.0.4. The first time CruzCode starts, it moves Cruz-Vibe's folders to their
// new names (settings, chats and projects, the projects folder) and leaves a link at each old name, so nothing that
// pointed there breaks and an older copy of the app still finds everything. Saved paths in your chats and projects
// are updated to the new names. Runs before anything else in the engine reads a folder (imported first by cli.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OLD = 'Cruz' + '-Vibe';
const OLD_LOWER = 'cruz' + '-vibe';

export type Moved = { from: string; to: string; linked: boolean };

function realDir(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Move one folder to its new name and leave a link behind. Never overwrites: if the new one exists, nothing moves. */
export function moveFolder(from: string, to: string): Moved | null {
  if (!realDir(from) || fs.existsSync(to)) return null;
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  } catch {
    // couldn't move it (another disk, in use): use it where it is, through a link at the new name
    try {
      fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
      return { from, to, linked: true };
    } catch {
      return null;
    }
  }
  let linked = false;
  try {
    fs.symlinkSync(to, from, process.platform === 'win32' ? 'junction' : 'dir');
    linked = true;
  } catch {}
  return { from, to, linked };
}

/** Rewrite saved paths (in .json files under `dir`) from the old folder names to the new ones. */
export function rewritePaths(dir: string, pairs: [string, string][]): number {
  const subs: [string, string][] = [];
  for (const [a, b] of pairs) {
    subs.push([a, b]);
    const ja = JSON.stringify(a).slice(1, -1);
    if (ja !== a) subs.push([ja, JSON.stringify(b).slice(1, -1)]); // Windows paths are written with \\ in JSON
  }
  let changed = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 6) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) walk(p, depth + 1);
      else if (e.isFile() && e.name.endsWith('.json')) {
        try {
          if (fs.statSync(p).size > 64 * 1024 * 1024) continue;
          const text = fs.readFileSync(p, 'utf8');
          let next = text;
          for (const [a, b] of subs) next = next.split(a).join(b);
          if (next === text) continue;
          JSON.parse(next); // only write what still reads back
          fs.writeFileSync(p + '.renaming', next);
          fs.renameSync(p + '.renaming', p);
          changed++;
        } catch {}
      }
    }
  };
  walk(dir, 0);
  return changed;
}

/** The folders Cruz-Vibe used and the ones CruzCode uses. Folders set by environment variables are left alone. */
export function renamePlan(home = os.homedir(), platform = process.platform, env = process.env): [string, string][] {
  const out: [string, string][] = [];
  if (!env.CRUZ_HOME) out.push([path.join(home, '.' + OLD_LOWER), path.join(home, '.cruzcode')]);
  if (!env.CRUZ_DATA) {
    if (platform === 'darwin') out.push([path.join(home, 'Library', 'Application Support', OLD), path.join(home, 'Library', 'Application Support', 'CruzCode')]);
    else if (platform === 'win32') {
      const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
      out.push([path.join(appData, OLD), path.join(appData, 'CruzCode')]);
    }
    // elsewhere the data is inside ~/.cruz-vibe and moves with it
  }
  if (!env.CRUZ_PROJECTS_DIR) out.push([path.join(home, `${OLD} Projects`), path.join(home, 'CruzCode Projects')]);
  return out;
}

export function migrateFromOldName(plan = renamePlan()): Moved[] {
  const moved = plan.map(([a, b]) => moveFolder(a, b)).filter((m): m is Moved => !!m);
  if (!moved.length) return moved;
  // saved paths point at the old names: point them at the new ones (the links cover anything missed). Only the
  // app's own settings and data are rewritten, never files in your project folders.
  const pairs = moved.map((m) => [m.from, m.to] as [string, string]);
  for (const m of moved) if (!/ Projects$/.test(m.to)) rewritePaths(m.to, pairs);
  return moved;
}

/** Only the installed app moves folders (the desktop app, or the packaged engine); never tests or development runs. */
export function shouldMigrate(env = process.env): boolean {
  if (env.NODE_TEST_CONTEXT || env.CRUZ_NO_MIGRATE) return false;
  const sea = !!(process as any).getBuiltinModule?.('node:sea')?.isSea?.();
  return sea || env.CRUZ_MIGRATE === '1';
}

/** What happened at this start (for the log). */
export const nameMigration: Moved[] = (() => {
  try {
    return shouldMigrate() ? migrateFromOldName() : [];
  } catch {
    return [];
  }
})();
