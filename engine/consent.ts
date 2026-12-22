// Asking before CruzCode downloads anything for the apps it builds: once for Node.js and the starter's packages, then
// for every package the starter doesn't have. What was agreed is kept in CruzCode's own data folder, never in the
// project, where the model could write it.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, templatesDir } from './paths.ts';
import { hasTool, setToolGate } from './toolchain.ts';
import type { ToolName } from './toolchain.ts';
import { askInstall, helperById, infoOf } from './software.ts';
import { kindOf, setPackageGate } from './appbuild.ts';
import type { PackageAnswer } from './appbuild.ts';

type Agreed = { starter?: string; projects?: Record<string, { always?: boolean; packages?: string[] }> };
const file = () => path.join(dataDir(), 'software.json');
const readJson = (f: string): any => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const agreed = (): Agreed => readJson(file()) ?? {};
function save(patch: Agreed) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ ...agreed(), ...patch }, null, 2), { mode: 0o600 });
}
/** The user said yes to Node.js and the starter's packages. */
export const agreeToStarter = () => save({ starter: new Date().toISOString() });
/** Node.js was removed in Settings: ask again before downloading it. */
export const forgetStarter = () => save({ starter: undefined });

// "Not now" holds until the user tries again themselves: the preview and the check after a reply would both ask
const declined = new Map<string, number>();
const HOLD = 30 * 60_000;
const isDeclined = (key: string) => Date.now() - (declined.get(key) ?? 0) < HOLD;
export const askAgain = () => declined.clear();

/** Not something the model can fix: the user said no, or nobody was there. `declined` tells the window so. */
class NotInstalled extends Error {
  declined = true;
}
const no = (k: number, what: string, it = 'it') => new NotInstalled(k === -1 ? 'Stopped.' : `${what} ${k === -2 ? `and nobody was there to agree to installing ${it}` : `and you chose not to install ${it} now`}. Try again when you want to.`);

async function askStarter() {
  if (agreed().starter) return;
  const what = 'Apps you build need a few building blocks,';
  if (isDeclined('starter')) throw no(1, what, 'them');
  const docker = process.env.CRUZ_IN_DOCKER === '1';
  const node = !hasTool('node') && !docker;
  const k = await askInstall(
    {
      id: 'starter',
      name: 'the building blocks for apps',
      why: 'Your app needs these to run while you build it. CruzCode keeps them in its own folder and in the app’s folder, and asks this only once.',
      size: node ? 'about 60 MB once, then 60 to 300 MB in each app’s folder' : '60 to 300 MB in each app’s folder',
      from: node ? 'nodejs.org and npmjs.com' : 'npmjs.com',
      items: [...(node ? [{ name: 'Node.js', about: 'runs the app while you build it' }] : []), { name: 'Web apps: React, Vite, Tailwind CSS and icons', about: 'the page, its look and the live preview' }, { name: 'Phone apps: Expo and React Native', about: 'the app on iPhone and Android' }],
    },
    ['Install', 'Not now'],
  );
  if (k === 0) return agreeToStarter();
  if (k > 0) declined.set('starter', Date.now());
  throw no(k, what, 'them');
}

/** A version, a range or a tag from npm: not an address, a folder or another package under this name. */
const plainSpec = (spec: string) => spec.split('||').every((p) => /^[\^~<>=v]*\s*\d[\w.+-]*(\s+(-\s+)?[<>=]*\s*\d[\w.+-]*)?$|^[a-z][\w-]*$|^\*?$/i.test(p.trim()));
const NAME = /^(@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~-][\w.~-]*$/i;
/** Packages this project asks for that weren't agreed to: not in the starter, not allowed before.
 *  (Being in node_modules proves nothing: the model can write there too.) */
export function newPackages(root: string): string[] {
  const all = (pkg: any): Record<string, string> => ({ ...(pkg?.peerDependencies ?? {}), ...(pkg?.optionalDependencies ?? {}), ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) });
  // "overrides" can swap a package deep inside for another one
  const swaps = (o: any, at = ''): [string, string][] => Object.entries(o && typeof o === 'object' ? o : {}).flatMap(([k, v]) => (v && typeof v === 'object' ? swaps(v, `${at}${k} › `) : plainSpec(String(v)) ? [] : [[`${at}${k}`, String(v)] as [string, string]]));
  const mine = agreed().projects?.[path.resolve(root)];
  if (mine?.always) return [];
  const starter = all(readJson(path.join(templatesDir(), kindOf(root) ?? 'web', 'package.json')));
  const pkg = readJson(path.join(root, 'package.json'));
  return [...Object.entries(all(pkg)), ...swaps(pkg?.overrides), ...swaps(pkg?.resolutions)]
    .map(([name, spec]) => ({ name, plain: plainSpec(String(spec)), key: plainSpec(String(spec)) ? name : `${name} (from ${String(spec).slice(0, 120)})` }))
    .filter((p) => !mine?.packages?.includes(p.key) && !(p.plain && Object.hasOwn(starter, p.name)))
    .map((p) => p.key);
}

/** What npm says a package is for; null when npm has no such package, '' when it can't be asked. */
async function about(name: string): Promise<string | null> {
  if (!NAME.test(name)) return '';
  const base = (process.env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/+$/, '');
  try {
    const r = await fetch(`${base}/${name.replace('/', '%2f')}/latest`, { signal: AbortSignal.timeout(5000) });
    if (r.status === 404) return null;
    const d = r.ok ? ((await r.json()) as any)?.description : '';
    return typeof d === 'string' ? d.replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) : '';
  } catch {
    return '';
  }
}

/** Before npm runs: null to go ahead, or why not. Looks again after every answer, as the project can change meanwhile. */
async function askPackages(root: string): Promise<PackageAnswer | null> {
  for (;;) {
    await askStarter();
    const names = newPackages(root);
    if (!names.length) return null;
    const list = names.join(', ');
    const refused = { forModel: `The user chose not to install: ${list}. Take ${names.length > 1 ? 'them' : 'it'} out of package.json and build this without ${names.length > 1 ? 'them' : 'it'}.`, forUser: `This app asks for ${list}, and you chose not to install ${names.length > 1 ? 'them' : 'it'}. Click Try again to be asked again, or tell CruzCode to do it another way.` };
    const key = `${path.resolve(root)}|${list}`;
    if (isDeclined(key)) return refused;
    const said = await Promise.all(names.slice(0, 40).map(about));
    const unknown = names.filter((_, i) => said[i] === null);
    if (unknown.length) return { forModel: `npm has no package named ${unknown.join(', ')}. Use a real one, or do it without.`, forUser: `This app asks for ${unknown.join(', ')}, which doesn’t exist on npm. Ask CruzCode to fix it.`, fixable: true };
    const many = names.length > 1;
    const k = await askInstall(
      {
        id: `packages:${list}`,
        name: many ? `${names.length} packages for this app` : names[0],
        why: `This app wants to use ${many ? 'these ready-made parts' : 'this ready-made part'}, made by other people. ${many ? 'They go' : 'It goes'} into this app’s folder only.`,
        from: 'npmjs.com',
        items: names.map((name, i) => ({ name, about: said[i] || undefined })),
      },
      ['Install', 'Always for this app', 'Not now'],
    );
    if (k === 0 || k === 1) {
      const projects = agreed().projects ?? {};
      const was = projects[path.resolve(root)] ?? {};
      save({ projects: { ...projects, [path.resolve(root)]: { always: was.always || k === 1, packages: [...new Set([...(was.packages ?? []), ...names])] } } });
      continue;
    }
    if (k < 0) throw no(k, `This app asks for ${list},`, many ? 'them' : 'it');
    declined.set(key, Date.now());
    return refused;
  }
}

async function askTool(t: ToolName) {
  if (t === 'node') return askStarter();
  const s = helperById(t)!;
  if (isDeclined(t)) throw no(1, `This needs ${s.label},`);
  const k = await askInstall(infoOf(s), ['Install', 'Not now']);
  if (k === 0) return;
  if (k > 0 && t !== 'flyctl') declined.set(t, Date.now()); // publishing is a click of its own each time
  throw no(k, `This needs ${s.label},`);
}

/** From here on, nothing is downloaded for an app without a yes. */
export function askBeforeInstalls() {
  setToolGate(askTool);
  setPackageGate(askPackages);
}
