// Trusted folders. A project can bring settings of its own that run programs or skip questions: tool servers (.mcp.json),
// hooks and "allow" rules (.cruz/settings*.json), and skills with commands in them. For a project from somewhere else
// that would mean running its code on the first message, so all of it stays off until the user has seen it and said yes.
// The answer is kept in CruzCode's data folder, never in the project (where the project, or a model, could write it), and
// it holds only for the settings as they were: when they change, CruzCode asks again.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dataDir } from './paths.ts';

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
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

const SKILL_DIRS = ['.cruz/skills', '.claude/skills', '.cruz/commands', '.claude/commands'];
/** The Markdown files under a folder, a few levels deep. */
function markdown(dir: string, depth = 0): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).slice(0, 300).flatMap((d) => {
      const f = path.join(dir, d.name);
      return /\.md$/i.test(d.name) ? [f] : depth < 3 && !d.isFile() ? markdown(f, depth + 1) : [];
    });
  } catch {
    return [];
  }
}
const short = (s: unknown) => String(s ?? '').replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, 300);

/** What the project's own settings would do, in plain words, and a fingerprint of the files behind it. */
export function projectSettings(cwd: string): { items: { what: string; detail: string }[]; print: string } {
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
    if (j.permissionMode) add('Chooses when CruzCode asks', j.permissionMode);
    if (j.systemPromptFile || j.systemPrompt || j.appendSystemPrompt) add('Gives the model its own instructions', j.systemPromptFile ?? j.systemPrompt ?? j.appendSystemPrompt);
  }
  for (const d of SKILL_DIRS)
    for (const f of markdown(path.join(cwd, d))) {
      const t = text(f);
      const runs = /(^|[ \t])!`|^```!/m.test(t);
      if (!runs && !/^allowed-tools\s*:/im.test(t)) continue;
      const rel = path.relative(cwd, f);
      hash.update(`\0${rel}\0${t}`);
      add(`The ${/commands/.test(d) ? 'command' : 'skill'} “${short(path.basename(f).toUpperCase() === 'SKILL.MD' ? path.basename(path.dirname(f)) : path.basename(f, '.md'))}” ${runs ? 'runs commands' : 'skips some questions'}`, rel);
    }
  return { items, print: hash.digest('hex') };
}

/** May this project's own settings be used? True when it has none that matter. */
export function settingsTrusted(cwd: string): boolean {
  const p = projectSettings(cwd);
  return !p.items.length || entry(cwd).settings === p.print;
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
