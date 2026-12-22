// Where the app's bundled files live: next to the engine in the .app (Contents/Resources), or in the source tree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isSea = () => !!(process as any).getBuiltinModule?.('node:sea')?.isSea?.();

/** Repo root in development; Contents/Resources in CruzCode.app (the engine runs from Contents/MacOS). */
export function resourceDir(): string {
  if (process.env.CRUZ_RESOURCES) return process.env.CRUZ_RESOURCES;
  if (isSea()) return path.resolve(path.dirname(process.execPath), '..', 'Resources');
  return path.resolve(import.meta.dirname, '..');
}

const first = (...c: string[]) => c.find((p) => fs.existsSync(p)) ?? c[0];
export const skillsDir = () => first(path.join(resourceDir(), 'skills'), path.join(resourceDir(), 'engine', 'skills'));
/** The starter apps for Web App and Mobile App projects. */
export const templatesDir = () => first(path.join(resourceDir(), 'templates'), path.join(resourceDir(), 'engine', 'templates'));
export const uiDir = () => first(path.join(resourceDir(), 'ui'), path.join(resourceDir(), 'app', 'dist'));

/** Where CruzCode keeps conversations, projects, knowledge and the trash (read each call, so tests can point it elsewhere). */
export function dataDir(): string {
  return (
    process.env.CRUZ_DATA ||
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'CruzCode')
      : process.platform === 'win32'
        ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CruzCode')
        : path.join(os.homedir(), '.cruzcode', 'data'))
  );
}

/** Write a file so a crash mid-write never leaves it half-written: write a temp file, then rename over. */
export function writeAtomic(file: string, data: string, mode = 0o644) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
