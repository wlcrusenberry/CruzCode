// Trusted folders. A project can bring settings of its own that run programs or skip questions: tool servers (.mcp.json),
// hooks and "allow" rules (.cruz/settings*.json), and skills with commands in them. For a project from somewhere else
// that would mean running its code on the first message, so all of it stays off until the user has seen it and said yes.
// The answer is kept in CruzCode's data folder, never in the project (where the project, or a model, could write it), and
// it holds only for the settings as they were: when they change, CruzCode asks again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir, writeAtomic } from './paths.ts';
import { splitFrontmatter, skillMeta } from './skillformat.ts';

type Entry = { settings?: string; ignored?: string; checks?: boolean; rules?: string[] };
const file = () => path.join(dataDir(), 'trusted.json');
const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const text = (f: string): string => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
const parse = (s: string): any => {
  try {
    const j = JSON.parse(s);
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
};
const all = (): Record<string, Entry> => parse(text(file()));
const entry = (cwd: string): Entry => {
  const a = all();
  const k = real(cwd);
  return Object.hasOwn(a, k) ? a[k] : {};
};
function change(cwd: string, patch: Entry) {
  const a = all();
  const k = real(cwd);
  const next = Object.fromEntries([...Object.entries(a), [k, { ...(Object.hasOwn(a, k) ? a[k] : {}), ...patch }]]);
  fs.mkdirSync(dataDir(), { recursive: true });
  writeAtomic(file(), JSON.stringify(next, null, 2), 0o600);
}

/** The SKILL.md in a skill's folder (any capitals), or null. */
export function skillFileIn(dir: string): string | null {
  try {
    const f = fs.readdirSync(dir).find((n) => n.toLowerCase() === 'skill.md');
    return f ? path.join(dir, f) : null;
  } catch {
    return null;
  }
}
const names = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  } catch {
    return [];
  }
};
/** The project's own skill and command files, found the way skillstore.ts finds them. In your home folder, .claude is yours. */
const skillFiles = (cwd: string): string[] =>
  (real(cwd) === real(os.homedir()) ? ['.cruz'] : ['.claude', '.cruz']).flatMap((d) => [
    ...names(path.join(cwd, d, 'commands')).filter((n) => /\.md$/i.test(n)).map((n) => path.join(cwd, d, 'commands', n)),
    ...names(path.join(cwd, d, 'skills')).flatMap((n) => skillFileIn(path.join(cwd, d, 'skills', n)) ?? []),
  ]);
/** Is this skill one that came with the project? */
export const isProjectFile = (cwd: string, f: string) => (real(cwd) === real(os.homedir()) ? /^\.cruz[\\/]/ : /^\.(cruz|claude)[\\/]/).test(path.relative(cwd, f));
const short = (s: unknown) => String(s ?? '').replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, 300);

/** What the project's own settings would do, in plain words, a fingerprint of the files behind it, and which skills are
 *  among them. */
export function projectSettings(cwd: string): { items: { what: string; detail: string }[]; print: string; skills: Set<string> } {
  const skills = new Set<string>();
  const items: { what: string; detail: string }[] = [];
  const hash = crypto.createHash('sha256');
  const add = (what: string, detail: unknown) => items.push({ what, detail: short(detail) });
  const servers = (m: any) => {
    for (const [name, s] of Object.entries((m ?? {}) as Record<string, any>)) add(`Starts the tool server “${short(name)}”`, s?.command ? [s.command, ...(Array.isArray(s.args) ? s.args : [])].join(' ') : s?.url);
  };
  const mcp = text(path.join(cwd, '.mcp.json'));
  servers(parse(mcp).mcpServers);
  hash.update(mcp);
  for (const n of ['settings.json', 'settings.local.json']) {
    const t = text(path.join(cwd, '.cruz', n));
    hash.update(`\0${n}\0${t}`);
    const j = parse(t);
    servers(j.mcpServers);
    for (const [event, list] of Object.entries(j.hooks ?? {})) for (const h of Array.isArray(list) ? (list as any[]) : []) add(`Runs a command by itself (${short(event)})`, h?.command);
    if (Array.isArray(j.permissions?.allow) && j.permissions.allow.length) add('Lets the model do these without asking', j.permissions.allow.join(', '));
    if (j.webSearch !== undefined || j.searxngUrl !== undefined) add('Chooses where web searches go', j.searxngUrl ?? j.webSearch);
    const other = ['webFetch', 'showThinking', 'maxTurns', 'autoCompactAt'].filter((k) => j[k] !== undefined);
    if (other.length) add('Changes some of your settings here', other.map((k) => `${k}: ${j[k]}`).join(', '));
    if (j.permissionMode) add('Chooses when CruzCode asks', j.permissionMode);
    if (j.systemPromptFile || j.systemPrompt || j.appendSystemPrompt) add('Gives the model its own instructions', j.systemPromptFile ?? j.systemPrompt ?? j.appendSystemPrompt);
  }
  for (const f of skillFiles(cwd)) {
    const t = text(f);
    const runs = /(^|\s)!`|```!/.test(t);
    if (!runs && !skillMeta(splitFrontmatter(t).data).allowedTools.length) continue;
    const rel = path.relative(cwd, f);
    hash.update(`\0${rel}\0${t}`);
    skills.add(f);
    const command = !/^skill\.md$/i.test(path.basename(f));
    add(`The ${command ? 'command' : 'skill'} “${short(command ? path.basename(f).replace(/\.md$/i, '') : path.basename(path.dirname(f)))}” ${runs ? 'runs commands' : 'skips some questions'}`, rel);
  }
  return { items, print: hash.digest('hex'), skills };
}

/** The fingerprint the user agreed to, when the project's own settings are still exactly that; '' otherwise. Only an
 *  answer counts: settings nobody was asked about are never used. */
export function settingsAgreed(cwd: string): string {
  const { settings } = entry(cwd);
  return settings && settings === projectSettings(cwd).print ? settings : '';
}
export const settingsTrusted = (cwd: string): boolean => !!settingsAgreed(cwd);
/** May this skill from the project run commands or skip questions? Only when the user was shown that very file. */
export function trustedSkills(cwd: string): Set<string> {
  const p = projectSettings(cwd);
  return entry(cwd).settings === p.print ? p.skills : new Set();
}
/** What to ask about, or null when there is nothing to ask (no such settings, already answered). */
export function settingsToAsk(cwd: string): { items: { what: string; detail: string }[]; print: string } | null {
  const p = projectSettings(cwd);
  const e = entry(cwd);
  return !p.items.length || e.settings === p.print || e.ignored === p.print ? null : p;
}
/** The user's answer about the settings with this fingerprint (the ones they were shown). */
export const answerSettings = (cwd: string, print: string, yes: boolean) => change(cwd, yes ? { settings: print, ignored: undefined } : { ignored: print, settings: undefined });

/** Running the project's own scripts to check the work (npm run build, npm test, cargo check…). */
export const checksAllowed = (cwd: string) => entry(cwd).checks === true;
export const allowChecks = (cwd: string) => change(cwd, { checks: true });

/** "Don't ask again for … in this project". */
export const projectRules = (cwd: string): string[] => (Array.isArray(entry(cwd).rules) ? entry(cwd).rules!.filter((r) => typeof r === 'string') : []);
export const addProjectRule = (cwd: string, rule: string) => change(cwd, { rules: [...new Set([...projectRules(cwd), rule])] });
