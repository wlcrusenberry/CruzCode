// Where the app's bundled files live: next to the engine in the .app (Contents/Resources), or in the source tree.
import fs from 'node:fs';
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
