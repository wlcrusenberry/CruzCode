// Settings: a global config in ~/.cruzcode, plus per-project .cruz/ settings (Claude Code-style files are read too).
import { VAULT_REF, vaultGet, vaultSet, vaultDelete, vaultKind, vaultUnread } from './vault.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeAtomic } from './paths.ts';
import { projectRules, settingsTrusted } from './trust.ts';

export const VERSION = '0.1.6';
/** CruzCode's releases: a public repository that holds only installers and signed update files (the code is private). */
export const RELEASES_REPO = 'wlcrusenberry/CruzCode-releases';
/** The wording of the Auto-approve notice. Raise it whenever the notice changes: anyone who agreed to an older
 *  wording is asked again, and Auto-approve stays off until they agree. */
export const AUTO_APPROVE_NOTICE = 2;
export const DEFAULT_UPDATE_FEED = process.env.CRUZ_DEFAULT_UPDATE_FEED || `https://github.com/${RELEASES_REPO}/releases/latest/download/latest.json`;

/** a > b for versions like 1.2.3 (a "-build2" or other suffix counts as the same version). */
export function newerVersion(a: string, b: string): boolean {
  const n = (v: string) => String(v).replace(/^v/, '').split(/[-+]/)[0].split('.').map((x) => parseInt(x, 10) || 0);
  const x = n(a);
  const y = n(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

export const HOME = process.env.CRUZ_HOME || path.join(os.homedir(), '.cruzcode');

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'yolo';
export type ToolCallMode = 'auto' | 'native' | 'prompt';

export type Profile = {
  /** "tiiny" knows the Tiiny Pocket's own API (loaded models, thinking switch); "openai" is any compatible server. */
  type: 'tiiny' | 'openai' | 'ollama';
  /** Tiiny: the device address, e.g. http://192.168.1.50. OpenAI: the base URL ending in /v1. */
  url: string;
  apiKey?: string;
  /** Set while the key can't be read from the system's key store: it is still there, so it isn't "no key". Never saved. */
  keyUnread?: boolean;
  /** A model id, or "auto" to use whatever chat model is loaded. */
  model?: string;
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  /** Ollama: how long the model stays loaded after a request (e.g. "30m"). */
  keepAlive?: string;
  /** Display name in the app. */
  label?: string;
  /** Model reasoning: "on", "off", or "default" (send nothing). */
  thinking?: 'on' | 'off' | 'default';
  toolCallMode?: ToolCallMode;
  /** The model accepts images (Read on a picture shows it to the model). */
  vision?: boolean;
  headers?: Record<string, string>;
  /** Seconds to wait without receiving a byte before giving up on a request. Unset or 0: no limit (the default; a
   *  local model can take a long time to load or read a long prompt, and Stop always works). */
  idleTimeout?: number;
  /** A cloud AI service (engine/cloud.ts id, e.g. "anthropic", "openai"), connected with the owner's own key. */
  cloud?: string;
  /** When the owner agreed that the cloud service's own rules apply (ISO time). Required for a cloud connection. */
  cloudAgreed?: string;
};

export type McpServerConfig = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** Streamable-HTTP MCP server instead of a command. */
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
};

export type HookDef = { matcher?: string; command: string; timeout?: number };
export type Hooks = Partial<Record<'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit' | 'Stop' | 'SessionStart', HookDef[]>>;

export type AssistConfig = {
  /** Master switch (default on). */
  enabled?: boolean;
  /** Repair malformed tool calls and arguments before running them (default on). */
  repair?: boolean;
  /** Per-model-family settings: temperature, instructions (default on). */
  tune?: boolean;
  /** Smaller prompts and tool lists for small models or short context windows: "auto" (default), "on", "off". */
  lean?: 'auto' | 'on' | 'off';
  /** A stronger model writes a plan first: "off" (default), "auto", or "profile/model". */
  planner?: string;
};

export type TeamConfig = {
  /** "auto" (default): split a task in Project mode when the coordinator finds independent jobs; "off": one agent. */
  mode?: 'auto' | 'off';
  /** Most agents at once (2-6, default 3). */
  maxAgents?: number;
  /** The workers' model: "same" (default), "auto" (a smaller, faster model), or "profile/model". */
  worker?: string;
};

/** A phone or tablet paired with CruzCode (engine/devices.ts). Only a hash of its key is kept. */
export type PairedDevice = { id: string; name: string; hash: string; created: number; lastSeen?: number };

export type DevicesConfig = {
  /** Let phones and tablets on your network use CruzCode (off by default). */
  enabled?: boolean;
  /** The port they connect to (default 47830). */
  port?: number;
  /** Accept devices only over Tailscale, which encrypts the connection. */
  tailscaleOnly?: boolean;
  /** Paired devices, each with its own key. */
  devices?: PairedDevice[];
};

export type Config = {
  activeProfile: string;
  profiles: Record<string, Profile>;
  permissionMode?: PermissionMode;
  permissions?: { allow?: string[]; deny?: string[] };
  /** "duckduckgo" (default), "off", or "searxng" with searxngUrl. */
  webSearch?: 'duckduckgo' | 'searxng' | 'off';
  searxngUrl?: string;
  /** Allow WebFetch at all. Default true. */
  webFetch?: boolean;
  /** set for bots while they run, never saved: WebFetch opens public web pages only */
  webPublicOnly?: boolean;
  mcpServers?: Record<string, McpServerConfig>;
  hooks?: Hooks;
  showThinking?: boolean;
  maxTurns?: number;
  /** Fraction of the context window at which the conversation is summarized. */
  autoCompactAt?: number;
  /** Replace the built-in guidance (how to work, safety, style) with your own text, or a file with it. */
  systemPrompt?: string;
  systemPromptFile?: string;
  /** Text added after the built-in (or your) guidance. */
  appendSystemPrompt?: string;
  /** New chats pick the best connected model for each message. Default true. */
  autoRoute?: boolean;
  /** A message that needs a model which is on the Tiiny but not loaded loads it first (making room if it must). Default true. */
  tiinyAutoLoad?: boolean;
  /** Models on this machine or the private network are told to carry out every request. Default true. */
  directMode?: boolean;
  /** Shared memory: every chat can see the user's other chats and projects (Settings → Instructions). Default off;
   *  turned on only after the user agrees to the notice. */
  crossChat?: boolean;
  /** Keep a local record of what requests are about, to recommend skills (Settings → Skills). Default on. */
  learnActivity?: boolean;
  /** The guided tour was finished or skipped. */
  tourDone?: boolean;
  /** the version whose new things the tour has shown */
  tourNews?: string;
  /** Run the project's checks after each task and send failures back to the model. Default true. */
  autoValidate?: boolean;
  /** Validation also starts the app (dev/start script) and loads its page. Default true. */
  runCheck?: boolean;
  /** Web and Mobile App mode: measure the layout after each reply. */
  designCheck?: boolean;
  /** Auto: your model for a kind of task, "profile/model" (code, vision, reasoning, long, chat). */
  routePrefs?: Partial<Record<'code' | 'vision' | 'reasoning' | 'long' | 'chat', string>>;
  /** Where new versions of CruzCode are published: the address of a latest.json made by scripts/release.mjs.
   *  Unset means CruzCode's public releases on GitHub (DEFAULT_UPDATE_FEED). */
  updateFeed?: string;
  /** Look for new versions by itself (shortly after start, then every 6 hours). Default on. */
  autoUpdate?: boolean;
  /** Model check results, by "profile/model" (see modelcheck.ts). */
  modelChecks?: Record<string, { verdict: 'code' | 'limited' | 'chat'; passed: number; steps: { name: string; ok: boolean; detail: string }[]; ms: number; at: number }>;
  /** How long project checkpoints are kept, in days (default 30; 0 = forever). */
  checkpointDays?: number;
  /** Which wording of the Auto-approve notice (AUTO_APPROVE_NOTICE) the user last agreed to. */
  autoApproveAgreed?: number;
  /** How many chats may use one model server at once (default: Tiiny 1, others 2). */
  parallelPerServer?: number;
  /** Use CruzCode from a phone or tablet on your network. */
  devices?: DevicesConfig;
  /** Team mode: several agents split a task in Project mode. */
  team?: TeamConfig;
  /** Skills turned off in Settings → Skills (by name). */
  disabledSkills?: string[];
  /** Help for smaller local models: tool-call repair, per-model tuning, a lean context, a planner. */
  assist?: AssistConfig;
  /** GitHub sign-in for the Git panel: the user's own token. Only ever sent to github.com. */
  github?: { token?: string; login?: string; name?: string; avatar?: string };
};

export const DEFAULT_CONFIG: Config = {
  activeProfile: '',
  profiles: {},
  permissionMode: 'default',
  webSearch: 'duckduckgo',
  webFetch: true,
  showThinking: false,
  maxTurns: 200,
  autoCompactAt: 0.8,
};

const globalFile = () => path.join(HOME, 'config.json');

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e: any) {
    if (e.code !== 'ENOENT') console.error(`warning: could not read ${file}: ${e.message}`);
    return undefined;
  }
}

const isObj = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: any): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const PROFILE_TYPES = new Set(['tiiny', 'openai', 'ollama']);

/** Repair a config read from disk: wrong types become defaults, and broken profiles are dropped, so nothing downstream trips on them. */
export function normalizeConfig(raw: any): Config {
  const c: any = { ...DEFAULT_CONFIG, ...(isObj(raw) ? raw : {}) };
  const profiles: Record<string, Profile> = {};
  for (const [name, p] of Object.entries(isObj(c.profiles) ? c.profiles : {})) {
    if (!isObj(p) || typeof (p as any).url !== 'string' || !(p as any).url.trim()) continue;
    profiles[name] = { ...(p as any), type: PROFILE_TYPES.has((p as any).type) ? (p as any).type : 'openai' };
  }
  c.profiles = profiles;
  if (typeof c.activeProfile !== 'string' || !profiles[c.activeProfile]) c.activeProfile = Object.keys(profiles)[0] ?? '';
  for (const k of ['maxTurns', 'autoCompactAt'] as const) if (typeof c[k] !== 'number' || !Number.isFinite(c[k]) || c[k] <= 0) c[k] = (DEFAULT_CONFIG as any)[k];
  if (!isObj(c.permissions)) delete c.permissions;
  else c.permissions = { allow: Array.isArray(c.permissions.allow) ? c.permissions.allow : [], deny: Array.isArray(c.permissions.deny) ? c.permissions.deny : [] };
  if (!isObj(c.mcpServers)) delete c.mcpServers;
  if (!isObj(c.hooks)) delete c.hooks;
  if (c.github !== undefined && !isObj(c.github)) delete c.github;
  return c as Config;
}

export function loadGlobalConfig(): Config | undefined {
  const file = globalFile();
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e: any) {
    if (e.code !== 'ENOENT') console.error(`warning: could not read ${file}: ${e.message}`);
    return undefined;
  }
  try {
    const cfg = normalizeConfig(JSON.parse(text));
    // secrets: "@vault" → the real value; a secret still in the file moves to the vault on this load
    let plain = false;
    for (const [n, p] of Object.entries(cfg.profiles)) {
      delete p.keyUnread;
      if (p.apiKey === VAULT_REF) {
        p.apiKey = vaultGet(`profile:${n}`) ?? '';
        if (!p.apiKey && vaultUnread(`profile:${n}`)) p.keyUnread = true;
      }
      else if (p.apiKey) plain = true;
    }
    if (cfg.github?.token === VAULT_REF) cfg.github.token = vaultGet('github') ?? '';
    else if (cfg.github?.token) plain = true;
    if (plain && vaultKind() !== 'file') {
      try {
        saveGlobalConfig(cfg);
      } catch {}
    }
    return cfg;
  } catch (e: any) {
    // a damaged file: keep a copy before anything saves over it, then start from defaults
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.copyFileSync(file, backup);
      fs.rmSync(file, { force: true });
      console.error(`warning: ${file} was not valid JSON (${e.message}). Saved a copy at ${backup}; using defaults.`);
    } catch {}
    return undefined;
  }
}

export function saveGlobalConfig(cfg: Config) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  // keep project-merged fields out of the global file
  const toSave = structuredClone(cfg) as any;
  delete toSave._project;
  // secrets go to the vault; the file keeps "@vault". If the vault can't take one, it stays in the file (0600).
  let before: any = {};
  try {
    before = JSON.parse(fs.readFileSync(globalFile(), 'utf8'));
  } catch (e: any) {
    // there are settings, but they can't be read now: saving over them would lose every connection
    if (e?.code && e.code !== 'ENOENT') throw new Error(`Your settings can’t be read right now (${e.code}), so nothing was changed. Try again.`);
  }
  // a key that couldn't be read is not a key that was removed
  const keep = (id: string, saved: unknown, unread?: boolean) => saved === VAULT_REF && (unread || vaultUnread(id));
  // under a new name it can't be carried over until it can be read
  const moved = Object.entries((toSave.profiles ?? {}) as Record<string, Profile>).find(([n, p]) => p.keyUnread && !p.apiKey && !before?.profiles?.[n]);
  if (moved) throw new Error('The key for this connection can’t be read right now because your computer’s key store is locked or busy. Unlock it, then try again.');
  for (const [n, p] of Object.entries((toSave.profiles ?? {}) as Record<string, Profile>)) {
    const unread = p.keyUnread;
    delete p.keyUnread;
    if (!p.apiKey || p.apiKey === VAULT_REF) {
      if (!p.apiKey && keep(`profile:${n}`, before?.profiles?.[n]?.apiKey, unread)) p.apiKey = VAULT_REF;
      else if (!p.apiKey) vaultDelete(`profile:${n}`);
      continue;
    }
    if (vaultGet(`profile:${n}`) === p.apiKey || vaultSet(`profile:${n}`, p.apiKey)) p.apiKey = VAULT_REF;
  }
  for (const n of Object.keys(before?.profiles ?? {})) if (!toSave.profiles?.[n]) vaultDelete(`profile:${n}`);
  if (toSave.github?.token && toSave.github.token !== VAULT_REF) {
    if (vaultGet('github') === toSave.github.token || vaultSet('github', toSave.github.token)) toSave.github.token = VAULT_REF;
  } else if (toSave.github && !toSave.github.token && keep('github', before?.github?.token)) toSave.github.token = VAULT_REF;
  else if (!toSave.github?.token && before?.github?.token) vaultDelete('github');
  writeAtomic(globalFile(), JSON.stringify(toSave, null, 2) + '\n', 0o600);
  try {
    fs.chmodSync(globalFile(), 0o600);
  } catch {}
}

/** Global config with this project's settings layered on top (permissions, hooks and MCP servers merge). Until the user
 *  trusts the folder (trust.ts), only its deny rules count: everything else could run programs or skip questions. */
export function loadConfig(cwd: string | null): Config {
  const base: Config = loadGlobalConfig() ?? { ...DEFAULT_CONFIG };
  const layers = (cwd ? ['settings.json', 'settings.local.json'].map((n) => path.join(cwd, '.cruz', n)) : []).map(readJson).filter(Boolean);

  const cfg: Config = structuredClone(base);
  cfg.permissions = { allow: [...(base.permissions?.allow ?? [])], deny: [...(base.permissions?.deny ?? [])] };
  cfg.mcpServers = { ...(base.mcpServers ?? {}) };
  cfg.hooks = structuredClone(base.hooks ?? {});

  // .mcp.json in the project root (same shape as Claude Code's), read for compatibility
  const trusted = !!cwd && settingsTrusted(cwd);
  if (cwd) cfg.permissions.allow!.push(...projectRules(cwd));
  const mcpJson = trusted ? readJson(path.join(cwd, '.mcp.json')) : null;
  if (isObj(mcpJson?.mcpServers)) Object.assign(cfg.mcpServers, mcpJson.mcpServers);

  for (const l of layers) {
    cfg.permissions.deny!.push(...strings(l.permissions?.deny));
    if (!trusted) continue;
    cfg.permissions.allow!.push(...strings(l.permissions?.allow));
    if (isObj(l.mcpServers)) Object.assign(cfg.mcpServers, l.mcpServers);
    if (isObj(l.hooks)) for (const [k, v] of Object.entries(l.hooks)) if (Array.isArray(v)) (cfg.hooks as any)[k] = [...((cfg.hooks as any)[k] ?? []), ...v.filter(isObj)];
    for (const k of ['permissionMode', 'webSearch', 'searxngUrl', 'webFetch', 'showThinking', 'maxTurns', 'autoCompactAt', 'systemPrompt', 'systemPromptFile', 'appendSystemPrompt'] as const)
      if (l[k] !== undefined && (!Object.hasOwn(DEFAULT_CONFIG, k) ? typeof l[k] === 'string' : typeof l[k] === typeof (DEFAULT_CONFIG as any)[k])) (cfg as any)[k] = l[k];
  }

  // environment overrides: a one-off endpoint without touching the config file
  if (process.env.CRUZ_BASE_URL) {
    cfg.profiles = { ...cfg.profiles, env: {
      type: (['tiiny', 'ollama'].includes(process.env.CRUZ_TYPE ?? '') ? process.env.CRUZ_TYPE : 'openai') as any,
      url: process.env.CRUZ_BASE_URL,
      apiKey: process.env.CRUZ_API_KEY,
      model: process.env.CRUZ_MODEL || 'auto',
      contextWindow: process.env.CRUZ_CONTEXT ? Number(process.env.CRUZ_CONTEXT) : undefined,
    } };
    cfg.activeProfile = 'env';
  }
  return cfg;
}


export function activeProfile(cfg: Config): Profile | undefined {
  return cfg.profiles[cfg.activeProfile];
}

/** Where chat completions go for a profile. */
export function endpointOf(p: Profile): { baseUrl: string; deviceUrl?: string } {
  let u = String(p?.url ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  if (p.type === 'ollama') {
    u = u.replace(/\/(v1|api)$/i, '');
    if (!/:\d+$/.test(u.replace(/^https?:\/\//, ''))) u += ':11434';
    return { baseUrl: u };
  }
  if (p.type === 'tiiny') {
    const device = u.replace(/\/v1$/i, '');
    return { baseUrl: device + '/v1', deviceUrl: device };
  }
  return { baseUrl: u };
}

export function projectDir(cwd: string) {
  const slug = cwd.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(-120) || 'root';
  return path.join(HOME, 'projects', slug);
}
