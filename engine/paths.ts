// Where the app's bundled files live: next to the engine in the .app (Contents/Resources), or in the source tree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isSea = () => !!(process as any).getBuiltinModule?.('node:sea')?.isSea?.();

/** Repo root in development; Contents/Resources in Cruz-Vibe.app (the engine runs from Contents/MacOS). */
export function resourceDir(): string {
  if (process.env.CRUZ_RESOURCES) return process.env.CRUZ_RESOURCES;
  if (isSea()) return path.resolve(path.dirname(process.execPath), '..', 'Resources');
  return path.resolve(import.meta.dirname, '..');
}

const first = (...c: string[]) => c.find((p) => fs.existsSync(p)) ?? c[0];
export const skillsDir = () => first(path.join(resourceDir(), 'skills'), path.join(resourceDir(), 'engine', 'skills'));
export const uiDir = () => first(path.join(resourceDir(), 'ui'), path.join(resourceDir(), 'app', 'dist'));

/** Where Cruz-Vibe keeps conversations, projects, knowledge and the trash (read each call, so tests can point it elsewhere). */
export function dataDir(): string {
  return (
    process.env.CRUZ_DATA ||
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'Cruz-Vibe')
      : process.platform === 'win32'
        ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Cruz-Vibe')
        : path.join(os.homedir(), '.cruz-vibe', 'data'))
  );
}
