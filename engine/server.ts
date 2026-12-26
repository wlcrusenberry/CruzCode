// The app's backend: a private HTTP server on 127.0.0.1 that runs chats and the coding agent and streams their
// events to the window. CruzCode.app starts it (`cruz-engine --gui-server`); `cruz --gui` opens it in a browser.
//
// Security: the API needs the random token printed at startup, only the 127.0.0.1 host name is accepted (no DNS
// rebinding), and project previews are served under a second random token from sandboxed frames.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { HOME, VERSION, loadConfig, loadGlobalConfig, saveGlobalConfig, DEFAULT_CONFIG, endpointOf, DEFAULT_UPDATE_FEED, newerVersion, AUTO_APPROVE_NOTICE } from './config.ts';
import type { Config, Profile } from './config.ts';
import { Provider, canChat, friendly, notChatError } from './provider.ts';
import { makesPictures } from './tiinyview.ts';
import { makePicture, pictureName, sizeFor, wanted } from './pictures.ts';
import type { Wanted } from './pictures.ts';
import { openInstaller } from './installer.ts';
import type { ContentPart, ModelInfo } from './provider.ts';
import { Agent } from './agent.ts';
import { deviceAccess, localHostName } from './devices.ts';
import { syncApi } from './sync.ts';
import { Permissions, realish } from './permissions.ts';
import { allowChecks, answerSettings, checksAllowed, settingsToAsk, settingsAgreed } from './trust.ts';
import { crossChatContext, crossChatTools } from './crosschat.ts';
import { keepAwake } from './awake.ts';
import type { LoadPlan } from './tiinyapi.ts';
import { tiinyApi } from './tiinyapi.ts';
import { nameMigration } from './migrate.ts';
import { builtinTools } from './tools/index.ts';
import { WebFetch, WebSearch } from './tools/web.ts';
import { discoverSkills, makeSkillTool } from './tools/misc.ts';
import { listSkills, createSkill, installSkillFiles, installSkillFromGitHub, installSkillFolder, readSkill, updateSkill, deleteSkill, expandSkillCommand } from './skillstore.ts';
import { killAllShells } from './tools/shell.ts';
import { startMcpServers } from './mcp.ts';
import type { McpClient } from './mcp.ts';
import { expandMentions } from './context.ts';
import { setSink, setAsker, emit, spinner } from './ui.ts';
import type { AskRequest } from './ui.ts';
import { applyEvent, finishBlocks, blocksText } from './blocks.ts';
import type { Block } from './blocks.ts';
import * as store from './store.ts';
import type { Conversation, Node, Attachment, Project } from './store.ts';
import { systemPromptFor } from './chat.ts';
import { getBot } from './bots.ts';
import type { Bot } from './bots.ts';
import { botsApi } from './botsapi.ts';
import { createTiinyFirst, tiinyAddress, tiinyIsThere, tiinyOsInstalled } from './tiinyfirst.ts';
import { answerable, classify as classifyTask, route as routeTask, isLocalUrl, paramsB } from './router.ts';
import { assistOf } from './assist.ts';
import { teamOf } from './team.ts';
import { BUILD_DROP, BUILD_SKIP_SKILLS } from './buildprompt.ts';
import { recordActivity, recommendSkills, learnedSuggestions, dismissSuggestion, forgetActivity, activityCount, newSuggestionToAnnounce, draftFromExamples } from './activity.ts';
import { SKILL_CATALOG } from './skill-catalog.ts';
import { runBench, listTasks, listReports, loadReport } from './bench.ts';
import type { Candidate } from './router.ts';
import { detectChecks, missingForChecks, staticChecks, runCheck, failureReport, artifactProblems, appRunCommand, runApp } from './validate.ts';
import type { CheckResult } from './validate.ts';
import * as G from './git.ts';
import { classify, extractText } from './extract.ts';
import { detect, defaultTarget, scaffold } from './packaging.ts';
import { scaffoldWindows } from './packaging-win.ts';
import { uiDir } from './paths.ts';
import { adoptLoginPath, openWith, zipFolder, IS_MAC, IS_WIN } from './platform.ts';
import { vaultName, vaultGet, vaultSet, vaultDelete, VAULT_REF } from './vault.ts';
import { HOLD_DAYS, listTrash, restoreFromTrash, purgeTrash, emptyTrash, putInTrash, updateTrash, onTrash, startTrashSweeper, trashItemDir } from './trash.ts';
import type { TrashItem } from './trash.ts';
import { beforeTurn, afterTurn, needsFirstCopy, sweepGuards } from './guard.ts';
import { saveCheckpoint, listCheckpoints, planRestore, restoreCheckpoint, DEFAULT_KEEP_DAYS } from './checkpoints.ts';
import { checkModel } from './modelcheck.ts';
import { onApp, openApp, scaffoldApp, setAllowOrigin, stopAllApps, stopApp, LINKS } from './appbuild.ts';
import { closeAllData, closeData } from './backend.ts';
import { appChecks } from './appchecks.ts';
import { askBeforeInstalls, forgetStarter } from './consent.ts';
import { helperById, installSoftware, listSoftware, offerInstall, offerSoftwareOnPath, removeSoftware, softwareById, verify } from './software.ts';
import { appAction, isBuild, previewData, keysRoute, rememberReport } from './buildapi.ts';
import type { BuildDeps } from './buildapi.ts';
import { makeBackup, listBackups, restoreBackup } from './backup.ts';
import { adminView, changePassword, changeTexts, keepingAdmin, lock, lockedOut, reloadTexts, resetTexts, rules, setRules, texts, unlock, unlocked } from './admin.ts';
import { FEEDBACK_FORM, feedbackProblem, sendFeedback } from './feedback.ts';
import { routeStats, recordOutcome, resetRouteStats } from './routestats.ts';
import { knowledgeTool, needsSearch, embedKnowledge, embeddingModel } from './knowledge.ts';
import { CLOUD_SERVICES, cloudService } from './cloud.ts';
import { addStep, readLog } from './buildlog.ts';
import { startLog, log, tailLog, logFile, redact } from './log.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.map': 'application/json', '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav', '.pdf': 'application/pdf', '.xml': 'application/xml', '.csv': 'text/csv; charset=utf-8',
};
const mimeOf = (f: string) => MIME[path.extname(f).toLowerCase()] ?? 'application/octet-stream';

const mask = (k?: string) => (k ? `••••${k.slice(-4)}` : '');
const expandHome = (p: string) => p.replace(/^~(?=$|\/)/, os.homedir());

type ConnStatus = { ok: boolean; error: string; checking: boolean; models: ModelInfo[]; baseUrl: string; checkedAt: number };
type Run = { validation?: 'pass' | 'fail'; convId: string; nodeId: string; agent: Agent; blocks: Block[]; startedAt: number; status: string | null; stopped: boolean; changed: Set<string>; worked: boolean; abort: AbortController; letSleep?: () => void };

// ---------- native dialogs: through the app (Tauri) when there is one, else AppleScript ----------

/** How often a streaming reply is saved to disk. */
const CHECKPOINT_MS = Number(process.env.CRUZ_CHECKPOINT_MS) || 3000;

/** The model value that means: pick the best model for each message. */
const AUTO = '@auto';
/** `${profile}/${model}` that refused a chat message (image, video or speech models): Auto skips them until restart. */
const noChat = new Set<string>();
/** The keys the app was started with, taken out of the environment at once (see startGuiServer). */
const given: { token?: string; preview?: string } = {};

let hostSeq = 0;
const hostWaiters = new Map<number, (v: any) => void>();
const viaHost = () => process.env.CRUZ_HOST === 'tauri';

function hostRequest(req: any): Promise<any> {
  const id = ++hostSeq;
  return new Promise((resolve) => {
    hostWaiters.set(id, resolve);
    process.stdout.write(`@@${JSON.stringify({ id, ...req })}\n`);
  });
}

async function pickFolder(prompt: string): Promise<string | null> {
  if (viaHost()) return (await hostRequest({ kind: 'pickFolder', title: prompt }))?.path ?? null;
  if (!IS_MAC) return null;
  const r = spawnSync('/usr/bin/osascript', ['-e', `POSIX path of (choose folder with prompt ${JSON.stringify(prompt)})`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim().replace(/\/$/, '') : null;
}
async function pickSavePath(defaultName: string): Promise<string | null> {
  if (process.env.CRUZ_SAVE_DRY) return path.join(process.env.CRUZ_SAVE_DRY, defaultName); // tests: no dialog on the screen
  if (viaHost()) return (await hostRequest({ kind: 'saveFile', name: defaultName }))?.path ?? null;
  if (!IS_MAC) return null;
  const r = spawnSync('/usr/bin/osascript', ['-e', `POSIX path of (choose file name with prompt "Save as" default name ${JSON.stringify(defaultName)} default location (path to downloads folder))`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// ---------- the server ----------

/** In Docker the server listens on the container's network (published to 127.0.0.1 on the computer); else only on 127.0.0.1. */
const listenHost = () => process.env.CRUZ_LISTEN_HOST || '127.0.0.1';
/** Docker: the window's key is kept in the data volume, so a bookmark keeps working when the container is replaced. */
function dockerToken(): string {
  const f = path.join(store.DATA_DIR, 'window-token');
  try {
    const t = fs.readFileSync(f, 'utf8').trim();
    if (/^[0-9a-f]{48}$/.test(t)) return t;
  } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, t, { mode: 0o600 });
  return t;
}
const IN_DOCKER = () => !!process.env.CRUZ_IN_DOCKER;
/** Where Ollama usually is: on this computer, or, from inside Docker, on the computer running Docker. */
export const ollamaDefault = () => process.env.CRUZ_OLLAMA_URL || (IN_DOCKER() ? 'http://host.docker.internal:11434' : 'http://127.0.0.1:11434');

/** The app's own port, the same at every launch. */
const appPort = () => Number(process.env.CRUZ_APP_PORT) || 47317;

const BG_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const bgDir = () => path.join(store.DATA_DIR, 'backgrounds');
/** The stored picture for an id, or null (ids are only ever ours: no paths). */
function bgFile(id: string): string | null {
  if (!/^[a-z0-9]+-[0-9a-f]{6}$/.test(id)) return null;
  for (const ext of Object.keys(BG_TYPES)) {
    const f = path.join(bgDir(), id + ext);
    if (fs.existsSync(f)) return f;
  }
  return null;
}
function listBackgrounds() {
  let names: string[] = [];
  try {
    names = fs.readdirSync(bgDir());
  } catch {
    return [];
  }
  return names
    .filter((n) => BG_TYPES[path.extname(n).toLowerCase()])
    .sort()
    .map((n) => {
      const id = n.replace(/\.\w+$/, '');
      let name = id;
      try {
        name = JSON.parse(fs.readFileSync(path.join(bgDir(), id + '.json'), 'utf8')).name || id;
      } catch {}
      return { id, name };
    });
}
function looksLikeImage(b: Buffer, ext: string) {
  if (ext === '.png') return b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (ext === '.gif') return b.subarray(0, 3).toString() === 'GIF';
  if (ext === '.webp') return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
  return b[0] === 0xff && b[1] === 0xd8;
}

/** What a paired phone or tablet can't do: reach saved keys, install or replace software, erase for good, or act on the
 *  computer's own windows and files. Everything else is the point of pairing: chats, projects and coding. */
/** Header and environment values are often keys: shown as set, never what they are. */
const hideValues = (o: Record<string, unknown>) => Object.fromEntries(Object.keys(o).map((k) => [k, '••••']));

const COMPUTER_ONLY = new Set([
  '/api/trash/purge', '/api/trash/empty', '/api/connect',
  '/api/github/install', '/api/github/connect', '/api/github/disconnect', '/api/github/repos/delete',
  '/api/update/install', '/api/backups', '/api/backups/restore', '/api/export-all',
  '/api/skills/install-url', '/api/skills/install', '/api/skills/update',
  '/api/open', '/api/pick-folder', '/api/save-file', '/api/diagnostics', '/api/github/repos/update', '/api/trust',
]);

export async function startGuiServer(opts: { port?: number; openBrowser?: boolean; project?: string; app?: boolean }) {
  startLog(path.join(store.DATA_DIR, 'logs'));
  log('info', `CruzCode ${VERSION} engine starting · ${process.platform} ${os.release()} ${process.arch} · Node ${process.version} · ${opts.app ? 'app' : 'browser'} mode`);
  for (const m of nameMigration) log('info', `renamed from the old name: ${m.from} → ${m.to}${m.linked ? ' (link left at the old name)' : ''}`);
  if (opts.app) adoptLoginPath();
  offerSoftwareOnPath();
  askBeforeInstalls();
  given.token = process.env.CRUZ_GUI_TOKEN || given.token;
  given.preview = process.env.CRUZ_PREVIEW_TOKEN || given.preview;
  const token = given.token || (IN_DOCKER() ? dockerToken() : crypto.randomBytes(24).toString('hex'));
  const previewToken = given.preview || crypto.randomBytes(16).toString('hex');
  const updateToken = crypto.randomBytes(16).toString('hex');
  // everything started from here on (the model's commands, a project's own programs) must not inherit the key to this app
  delete process.env.CRUZ_GUI_TOKEN;
  delete process.env.CRUZ_PREVIEW_TOKEN;
  const clients = new Set<http.ServerResponse>();
  const phones = new WeakSet<http.ServerResponse>(); // the ones among them on a paired phone
  const pending = new Map<string, { resolve: (v: string | number) => void; req: AskRequest; run?: Run }>();
  const conn = new Map<string, ConnStatus>();
  const providers = new Map<string, Provider>();
  const agents = new Map<string, { used: number; key: string; agent: Agent; mcp: McpClient[]; mcpKey: string; setUserText: (t: string, vec?: number[] | null) => void }>();
  // turns run in parallel, one per conversation; each turn's async work carries its Run, so engine events
  // (text, tools, questions) land in the right conversation
  const runs = new Map<string, Run>();
  const turnContext = new AsyncLocalStorage<Run>();
  const firstRun = () => runs.values().next().value as Run | undefined;
  const runInfo = (r: Run) => ({ conv: r.convId, node: r.nodeId, status: r.status });

  const broadcast = (e: any) => {
    let data: string;
    try {
      data = `data: ${JSON.stringify(e)}\n\n`;
    } catch (err: any) {
      return console.error(`[cruz] event not sent: ${err?.message ?? err}`);
    }
    for (const c of clients) {
      if (c.destroyed || c.writableEnded) {
        clients.delete(c);
        continue;
      }
      try {
        c.write(data);
      } catch {
        clients.delete(c);
      }
    }
  };

  // engine UI events → blocks of the running turn
  const onRunEvent = (run: Run, e: any) => {
    if (e.type === 'status') {
      run.status = e.text;
      return broadcast({ type: 'status', conv: run.convId, node: run.nodeId, text: e.text });
    }
    if (e.type === 'user' || e.type === 'state' || e.type === 'turn_end' || e.type === 'reset') return;
    if (e.type === 'tool' && !e.sub) {
      if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(e.name)) {
        const f = String(e.summary ?? '').split(/\s+[(·—-]\s*|\s{2,}/)[0].trim();
        if (f) run.changed.add(f);
      }
    }
    if (e.type === 'diff' && e.file) (run.changed.add(e.file), (run.worked = true));
    applyEvent(run.blocks, e);
    broadcast({ type: 'ev', conv: run.convId, node: run.nodeId, e });
  };
  setSink((e) => {
    const run = turnContext.getStore();
    if (run && runs.get(run.convId) === run) onRunEvent(run, e);
  });
  let askSeq = 0;
  const askWindow = (req: AskRequest, run?: Run) =>
    new Promise<string | number>((resolve) => {
      const id = `ask${++askSeq}`;
      pending.set(id, { resolve, req, run });
      if (req.waitMs) setTimeout(() => answer(id, -2), req.waitMs).unref();
      if (run) onRunEvent(run, { type: 'ask', id, req });
      else if (req.install) broadcast({ type: 'install_ask', id, req }); // no reply is running: a dialog
      else emit({ type: 'ask', id, req });
    });
  // Questions about new software: only a window on this computer can say yes, so with none open the answer is "nobody
  // there" at once. A reply asks about the same thing once, also when several agents need it or it was turned down.
  // With Auto-approve on the user may be away: the work goes on without an answer after a while.
  const AWAY_WAIT = Number(process.env.CRUZ_AWAY_WAIT_MS) || 5 * 60_000;
  const installAsks = new WeakMap<Run, Map<string, Promise<string | number>>>();
  const askInstallOnce = async (req: AskRequest, run?: Run): Promise<string | number> => {
    if (![...clients].some((c) => !phones.has(c) && !c.destroyed)) return -2;
    if (!run) return askWindow({ ...req, waitMs: 10 * 60_000 }); // then the preview says so, with Try again
    const asked = installAsks.get(run) ?? new Map<string, Promise<string | number>>();
    installAsks.set(run, asked);
    const id = req.install!.id;
    const p = asked.get(id) ?? askWindow(run.agent.mode === 'yolo' ? { ...req, waitMs: AWAY_WAIT } : req, run);
    asked.set(id, p);
    const v = await p;
    if (Number(v) === 0) asked.delete(id);
    return v;
  };
  setAsker((req) => {
    const run = turnContext.getStore();
    if (req.install) return askInstallOnce(req, run && runs.get(run.convId) === run ? run : undefined);
    return askWindow(req, run);
  });
  const answer = (id: string, value: string | number) => {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    const label = p.req.kind === 'text' ? String(value) : Number(value) === -2 ? 'No answer' : Number(value) < 0 ? 'Stopped' : (p.req.options?.[Number(value)] ?? String(value));
    if (p.run && runs.get(p.run.convId) === p.run) onRunEvent(p.run, { type: 'ask_done', id, answer: label });
    else if (p.req.install) broadcast({ type: 'install_done', id });
    p.resolve(value);
    return true;
  };
  /** Cancel open questions: one turn's, or all. */
  const cancelAsks = (run?: Run) => {
    for (const [id, p] of pending) if (!run || p.run === run) answer(id, p.req.kind === 'text' ? '' : -1);
  };

  const stopRun = (r?: Run) => {
    if (!r) return;
    r.stopped = true;
    r.abort.abort();
    r.agent.abort();
    cancelAsks(r);
  };

  // ---------- config and connections ----------
  const globalCfg = (): Config => loadGlobalConfig() ?? { ...DEFAULT_CONFIG, profiles: {} };
  // Auto-approve only works for someone who agreed to the notice as it reads now. Without that, a chat set to
  // Auto-approve asks before acting, exactly like the default mode, whatever the app or a saved setting says.
  const keepDays = () => {
    const d = globalCfg().checkpointDays;
    return typeof d === 'number' && d >= 0 ? d : DEFAULT_KEEP_DAYS;
  };
  const autoApproveAgreed = () => (globalCfg().autoApproveAgreed ?? 0) >= AUTO_APPROVE_NOTICE;
  const allowedMode = <M extends string>(m: M): M | 'default' => (m === 'yolo' && (rules().noAutoApprove || !autoApproveAgreed()) ? 'default' : m);
  /** Auto-approve is chosen somewhere (the default, or a Code chat) but not agreed to as the notice reads now. */
  const autoApproveNeedsAgreement = () => !rules().noAutoApprove && !autoApproveAgreed() && (globalCfg().permissionMode === 'yolo' || store.listConversations().some((c) => c.mode === 'project' && c.permissionMode === 'yolo'));

  // Recently Deleted for connections: the settings go to the trash; the API key waits where keys live — the system
  // vault (Keychain / Windows Data Protection), or, where there is none, an owner-only file like the config itself
  const trashConnection = (name: string, prof: Profile): TrashItem => {
    if (prof.keyUnread && !prof.apiKey) throw new Error('The key for this connection can’t be read right now because your computer’s key store is locked or busy, so deleting it could lose the key. Unlock it, then try again.');
    const { apiKey, keyUnread: _, ...rest } = prof;
    const item = putInTrash('connection', name, { meta: { name, profile: rest, key: false }, detail: prof.url });
    if (apiKey && apiKey !== VAULT_REF) {
      let key: 'vault' | 'file' = 'vault';
      if (!vaultSet(`trash:${item.id}`, apiKey)) {
        fs.writeFileSync(path.join(trashItemDir(item.id), 'secret'), apiKey, { mode: 0o600 });
        key = 'file';
      }
      updateTrash({ ...item, meta: { ...item.meta, key } });
    }
    return item;
  };
  const trashedKey = (item: TrashItem): string | undefined => {
    if (item.meta?.key === 'file') {
      try {
        return fs.readFileSync(path.join(trashItemDir(item.id), 'secret'), 'utf8');
      } catch {
        return undefined;
      }
    }
    return item.meta?.key ? vaultGet(`trash:${item.id}`) : undefined;
  };
  onTrash('connection', {
    restore(item) {
      const g = globalCfg();
      const base = String(item.meta?.name ?? 'Connection');
      let name = base;
      for (let i = 2; g.profiles[name]; i++) name = `${base} (restored${i > 2 ? ' ' + (i - 1) : ''})`;
      const apiKey = trashedKey(item);
      g.profiles[name] = { ...(item.meta?.profile ?? {}), ...(apiKey ? { apiKey } : {}) };
      saveGlobalConfig(g);
      if (item.meta?.key === 'vault') vaultDelete(`trash:${item.id}`);
      providers.clear();
      checkSoon(name);
      if (item.meta?.key && !apiKey) return 'Its API key couldn’t be recovered from the keychain: add it again in Settings.';
      return name !== base ? `A connection named “${base}” exists now, so it came back as “${name}”.` : undefined;
    },
    purge(item) {
      if (item.meta?.key === 'vault') vaultDelete(`trash:${item.id}`); // a 'file' key goes with the item's folder
    },
  });

  const providerFor = (profileName: string, model?: string): Provider => {
    const prof = globalCfg().profiles[profileName];
    if (!prof) throw new Error('Connect a model first: Settings → Connections.');
    const m = (model === AUTO ? '' : model) || prof.model || 'auto';
    const key = `${profileName}|${m}|${JSON.stringify(prof)}`;
    let p = providers.get(key);
    if (!p) {
      p = new Provider({ ...prof, model: m });
      p.onNotice = (msg) => emit({ type: 'log', text: msg });
      const cached = conn.get(profileName)?.models.find((x) => x.id === m);
      if (cached) p.info = cached;
      providers.set(key, p);
    }
    return p;
  };

  const checkConnection = async (name: string) => {
    const prof = globalCfg().profiles[name];
    if (!prof) return;
    const prev = conn.get(name);
    conn.set(name, { ok: prev?.ok ?? false, error: '', checking: true, models: prev?.models ?? [], baseUrl: prev?.baseUrl ?? '', checkedAt: Date.now() });
    pushState();
    let baseUrl = '';
    try {
      const p = new Provider({ ...prof });
      baseUrl = p.baseUrl;
      const models = await p.listModels();
      conn.set(name, { ok: true, error: '', checking: false, models, baseUrl, checkedAt: Date.now() });
      // a model on your own devices, picked for this connection and never checked: check it now, in the background
      const m = prof.model && prof.model !== 'auto' ? models.find((x) => x.id === prof.model) : undefined;
      if (m && !prof.cloud && !globalCfg().modelChecks?.[`${name}/${m.id}`] && !process.env.CRUZ_NO_AUTO_MODEL_CHECK) void startModelCheck(name, m.id);
    } catch (e: any) {
      let error: string;
      try {
        error = friendlyConn(e, prof);
      } catch {
        error = String(e?.message ?? e);
      }
      conn.set(name, { ok: false, error, checking: false, models: [], baseUrl, checkedAt: Date.now() });
    }
    pushState();
  };

  // ---------- the model check (modelcheck.ts): can this model work in Code mode? ----------
  const modelChecking = new Set<string>();
  const startModelCheck = async (profileName: string, model: string) => {
    const key = `${profileName}/${model}`;
    if (modelChecking.has(key)) return;
    const prof = globalCfg().profiles[profileName];
    if (!prof) return;
    modelChecking.add(key);
    broadcast({ type: 'model_check', key, running: true });
    pushState();
    const limit = Math.max(1, Number((globalCfg() as any).parallelPerServer) || (prof.type === 'tiiny' ? 1 : 2));
    const ac = new AbortController();
    let release = () => {};
    try {
      // waits its turn on the server like a chat does (a Tiiny Pocket answers one at a time)
      release = await acquireSlot(prof.url ?? profileName, limit, ac.signal, () => {});
      const p = new Provider({ ...prof, model });
      const r = await checkModel(p, ac.signal);
      const g = globalCfg();
      g.modelChecks = { ...(g.modelChecks ?? {}), [key]: r };
      saveGlobalConfig(g);
      log('info', `model check ${key}: ${r.verdict} (${r.passed}/3, ${Math.round(r.ms / 1000)} s)`);
      broadcast({ type: 'model_check', key, result: r });
    } catch (e: any) {
      let msg: string;
      try {
        msg = friendly(e);
      } catch {
        msg = String(e?.message ?? e);
      }
      log('warn', `model check ${key}: ${msg}`);
      broadcast({ type: 'model_check', key, error: msg });
    } finally {
      release();
      modelChecking.delete(key);
      pushState();
    }
  };

  // ---------- at launch: the Tiiny Pocket first (tiinyfirst.ts) ----------
  /** Is a Tiiny Pocket there through TiinyOS? One that wants its key counts. */
  const lookForTiiny = () =>
    new Provider({ type: 'tiiny', url: tiinyAddress() }).listModels().then(
      (m) => ({ ok: true, models: m.length, needsKey: false }),
      (e) => ({ ok: tiinyIsThere(e?.status), models: 0, needsKey: e?.status === 401 || e?.status === 403 }),
    );
  const start = createTiinyFirst({
    profiles: () => globalCfg().profiles,
    saved: () => globalCfg().activeProfile,
    check: (n) => checkConnection(n),
    result: (n) => conn.get(n),
    answers: (n) => new Provider({ ...globalCfg().profiles[n] }).listModels().then(() => true, () => false),
    look: lookForTiiny,
    installed: tiinyOsInstalled,
    changed: () => pushState(),
  });
  const activeNow = () => start.active();

  /** Check a connection in the background; a failure there is shown in its status, never thrown. */
  const checkSoon = (name: string) => {
    checkConnection(name).catch((e) => console.error(`[cruz] connection check failed: ${e?.message ?? e}`));
  };

  /** A report for troubleshooting: versions, connections and settings (no secrets), and the recent log. */
  const diagnostics = () => {
    const g = globalCfg();
    const safe = structuredClone(g) as any;
    for (const p of Object.values(safe.profiles ?? {}) as any[]) {
      if (p.apiKey) p.apiKey = '••••';
      if (p.headers) p.headers = hideValues(p.headers);
    }
    for (const m of Object.values(safe.mcpServers ?? {}) as any[]) for (const k of ['env', 'headers']) if (m?.[k]) m[k] = hideValues(m[k]);
    if (safe.github?.token) safe.github.token = '••••';
    if (safe.devices?.devices) safe.devices.devices = safe.devices.devices.map((d: any) => ({ ...d, hash: '••••' }));
    const conns = [...conn.entries()].map(([n, s]) => `  ${n}: ${s.ok ? 'connected' : `not connected (${s.error || 'unchecked'})`} · ${s.baseUrl} · ${s.models.length} models`);
    return redact(
      [
        `CruzCode diagnostics · ${new Date().toISOString()}`,
        `Version ${VERSION} · ${process.platform} ${os.release()} ${process.arch} · Node ${process.version}`,
        `Data: ${store.DATA_DIR}`,
        `Secrets: ${vaultName()}`,
        `Running: ${runs.size ? [...runs.values()].map((r) => `${r.convId} (${Math.round((Date.now() - r.startedAt) / 1000)} s)`).join(', ') : 'idle'}`,
        '',
        'Connections:',
        ...(conns.length ? conns : ['  (none)']),
        '',
        'Settings (secrets removed):',
        JSON.stringify(safe, null, 2),
        '',
        `Log (${logFile() || 'not started'}), most recent last:`,
        tailLog(2000),
      ].join('\n'),
    );
  };

  /** For Report a problem: short and safe to share (no addresses, paths, settings or chat text), shown to
   *  the user to read and edit before anything is sent. */
  const reportSummary = () => {
    const home = os.homedir();
    const tidy = (t: string) => redact(t.split(home).join('~')).replace(/https?:\/\/[^\s"')]+/g, '<address>').replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<address>');
    const g = globalCfg();
    const conns = Object.entries(g.profiles ?? {}).map(([n, p]) => {
      const s = conn.get(n);
      return `- ${p.cloud ? `cloud (${p.cloud})` : p.type}: ${s?.ok ? `connected, ${s.models.length} models` : `not connected${s?.error ? ` (${tidy(s.error).slice(0, 160)})` : ''}`}`;
    });
    const problems = tailLog(3000)
      .split('\n')
      .filter((l) => /^\S+ (WARN|ERROR) /.test(l))
      .slice(-25)
      .map((l) => tidy(l).slice(0, 300));
    return [
      `CruzCode ${VERSION} on ${{ darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform as string] ?? process.platform} ${os.release()} (${process.arch})${process.env.CRUZ_IN_DOCKER ? ', in Docker' : ''}`,
      '',
      'Connections',
      ...(conns.length ? conns : ['- none']),
      '',
      `Recent warnings and errors (${problems.length})`,
      ...(problems.length ? problems : ['none']),
    ].join('\n');
  };

  // ---------- updates ----------
  // your own feed when Settings → About has one, else CruzCode's public releases on GitHub
  const updateFeed = () => {
    const f = String(globalCfg().updateFeed ?? '').trim();
    return /^https?:\/\//i.test(f) ? f : DEFAULT_UPDATE_FEED;
  };
  /** The feed's latest.json, checked, with each platform's url resolved against the feed address. */
  const updateManifest = async () => {
    const feed = updateFeed();
    if (!feed) throw new Error('No update feed is set');
    const r = await fetch(feed, { signal: AbortSignal.timeout(20000), headers: { accept: 'application/json' } });
    if (r.status === 404) throw new Error('No release has been published yet');
    if (!r.ok) throw new Error(`The update feed answered ${r.status} ${r.statusText}`);
    const m: any = await r.json();
    if (!m || typeof m.version !== 'string' || !m.platforms || typeof m.platforms !== 'object') throw new Error('The update feed is not a CruzCode latest.json');
    for (const pl of Object.values(m.platforms) as any[]) if (pl?.url) pl.url = new URL(String(pl.url), feed).toString();
    return m;
  };
  let lastUpdate: any = null;
  const checkForUpdate = async (): Promise<any> => {
    if (!viaHost()) {
      // no app around us (browser mode): report what the feed offers
      const m = await updateManifest();
      return { configured: true, update: newerVersion(m.version, VERSION) ? { version: m.version, current: VERSION, notes: m.notes ?? '', date: m.pub_date ?? null } : null, current: VERSION, appOnly: true };
    }
    const r = await hostRequest({ kind: 'checkUpdate', url: `http://127.0.0.1:${port}/u/${updateToken}/latest.json` });
    if (r?.error) throw new Error(r.error);
    lastUpdate = r?.update ?? null;
    return { configured: true, update: lastUpdate, current: VERSION };
  };
  /** Auto-approve off in every chat that chose it, and for new ones: back to asking first. */
  const stopAutoApprove = () => {
    const g = globalCfg();
    if (g.permissionMode === 'yolo') g.permissionMode = 'default';
    saveGlobalConfig(g);
    for (const m of store.listConversations()) {
      if (m.permissionMode !== 'yolo') continue;
      const c = store.getConversation(m.id);
      if (!c) continue;
      c.permissionMode = 'default';
      store.saveConversation(c, false);
      const agent = agents.get(c.id)?.agent;
      if (agent && c.mode === 'project') agent.mode = 'default';
      const live = runs.get(c.id);
      if (live?.letSleep) (live.letSleep(), (live.letSleep = undefined));
      broadcast({ type: 'conv', conv: c });
    }
  };
  const autoCheck = async () => {
    if (globalCfg().autoUpdate === false) return;
    void tiiny.updates().then(
      (all) => {
        const updates = all.filter((u) => u.system?.available || u.models.length);
        if (updates.length) broadcast({ type: 'tiiny-updates', updates });
      },
      () => {},
    );
    try {
      const r = await checkForUpdate();
      if (r.update) {
        log('info', `update available: ${r.update.version}`);
        broadcast({ type: 'update', update: r.update });
      }
    } catch (e: any) {
      log('warn', `update check failed: ${e?.message ?? e}`);
    }
  };

  const state = () => {
    const g = globalCfg();
    return {
      type: 'state',
      version: VERSION,
      tourDone: !!g.tourDone,
      tourNews: g.tourNews,
      dataDir: store.DATA_DIR,
      projectsDir: store.PROJECTS_DIR,
      configFile: path.join(HOME, 'config.json'),
      platform: process.platform,
      secretStore: vaultName(),
      logFile: logFile(),
      home: os.homedir(),
      activeProfile: activeNow(),
      tiinyStart: start.view(),
      github: githubPublic(),
      texts: texts(),
      rules: rules(),
      autoRoute: g.autoRoute !== false,
      tiinyAutoLoad: g.tiinyAutoLoad !== false,
      autoValidate: g.autoValidate !== false,
      profiles: Object.entries(g.profiles).map(([name, p]) => ({ name, type: p.type, url: p.url, label: p.label ?? name, model: p.model ?? '', hasKey: !!p.apiKey, cloud: p.cloud })),
      conn: Object.fromEntries(conn),
      conversations: store.listConversations(),
      projects: store.listProjects(),
      bots: bots.list(),
      categories: store.listCategories(),
      active: firstRun() ? runInfo(firstRun()!) : null,
      running: [...runs.values()].map(runInfo),
      defaults: { permissionMode: g.permissionMode ?? 'default', webSearch: g.webSearch ?? 'duckduckgo' },
      modelChecks: Object.fromEntries(Object.entries(g.modelChecks ?? {}).map(([k, v]) => [k, { verdict: v.verdict, passed: v.passed, at: v.at }])),
      modelChecking: [...modelChecking],
      autoApprove: { notice: AUTO_APPROVE_NOTICE, agreed: autoApproveAgreed(), needsAgreement: autoApproveNeedsAgreement() },
      docker: IN_DOCKER() ? { image: process.env.CRUZ_DOCKER_IMAGE || 'ghcr.io/wlcrusenberry/cruzcode', projects: store.PROJECTS_DIR } : undefined,
    };
  };
  const pushState = () => broadcast(state());

  // ---------- project knowledge: meaning search when the server has an embedding model ----------
  /** The query as a vector (passages embedded first), or null to use keyword search alone. */
  const queryVector = async (profileName: string, projectId: string, text: string): Promise<number[] | null> => {
    const model = embeddingModel(conn.get(profileName)?.models ?? []);
    const prof = globalCfg().profiles[profileName];
    // never upload a project's files to a cloud service to index them: keyword search instead
    if (!model || !prof || prof.cloud || !text.trim()) return null;
    try {
      const p = new Provider({ ...prof });
      await embedKnowledge(projectId, p, model);
      return (await p.embed(model, [text.slice(0, 4000)]))[0] ?? null;
    } catch (e: any) {
      log('warn', `knowledge embeddings (${model}) unavailable, using keyword search: ${e?.message ?? e}`);
      return null;
    }
  };

  /** Team workers' model (Settings → Coding → Team): the chat's own, a set model, or with "auto" a smaller, faster
   *  connected model that can use tools. */
  const workerFor = (main: Provider): Provider | null => {
    const g = globalCfg();
    const w = g.team?.worker ?? 'same';
    if (w === 'same' || !w) return null;
    if (w !== 'auto') {
      const at = w.indexOf('/');
      return at > 0 && g.profiles[w.slice(0, at)] ? providerFor(w.slice(0, at), w.slice(at + 1)) : null;
    }
    const mainB = paramsB(main.info ?? ({ id: main.model } as any));
    const cands: Candidate[] = [];
    for (const [name, st] of conn)
      if (st.ok && g.profiles[name] && !g.profiles[name].cloud)
        for (const m of st.models) if (m.id !== main.model && m.tools !== false && paramsB(m) > 0 && paramsB(m) < mainB) cands.push({ profile: name, profileType: g.profiles[name].type, model: m });
    const r = routeTask(cands, { kind: 'code', label: 'team work', needsTools: true });
    return r ? providerFor(r.profile, r.model) : null;
  };

  /** The benchmark run in progress, if any (one at a time). */
  const bench: { state: null | { profile: string; model: string; planner: string | null; index: number; of: number; task: string; results: any[] }; abort: AbortController | null } = { state: null, abort: null };

  /** The planner for a project chat (Settings → Coding → Planner): a set model, or with "auto" the strongest
   *  connected model when it is clearly bigger than the one doing the work. */
  const plannerFor = (worker: Provider): Provider | null => {
    const g = globalCfg();
    const setting = assistOf(g).planner;
    if (!setting || setting === 'off') return null;
    if (setting !== 'auto') {
      const at = setting.indexOf('/');
      const prof = setting.slice(0, at);
      const model = setting.slice(at + 1);
      return at > 0 && g.profiles[prof] && model ? providerFor(prof, model) : null;
    }
    const cands: Candidate[] = [];
    for (const [name, st] of conn) if (st.ok && g.profiles[name] && !g.profiles[name].cloud) for (const m of answerable(g.profiles[name].type, st.models, (id) => noChat.has(`${name}/${id}`))) cands.push({ profile: name, profileType: g.profiles[name].type, model: m });
    const r = routeTask(cands, { kind: 'reasoning', label: 'planning', needsTools: false });
    if (!r || r.model === worker.model) return null;
    const best = cands.find((c) => c.profile === r.profile && c.model.id === r.model)!.model;
    const workerB = paramsB(worker.info ?? ({ id: worker.model } as any));
    return paramsB(best) >= Math.max(workerB, 1) * 1.5 ? providerFor(r.profile, r.model) : null;
  };

  // ---------- agents: one per conversation, rebuilt when its mode, folder or model changes ----------
  const agentFor = async (c: Conversation): Promise<Agent> => {
    const g = globalCfg();
    const profileName = c.profile && g.profiles[c.profile] ? c.profile : activeNow();
    if (!g.profiles[profileName]) throw new Error('Connect a model first: Settings → Connections.');
    const provider = providerFor(profileName, c.model);
    const folder = c.mode === 'project' ? c.folder : null;
    if (c.mode === 'project' && (!folder || !fs.existsSync(folder))) throw new Error('Choose a folder for this project first: Project mode works in a folder on disk.');
    const bot = botOf(c);
    const kbId = knowledgeIdOf(c);
    const hasKnowledge = !!store.knowledgeOwner(kbId)?.files.length;
    const skillKey = discoverSkills(c.mode === "project" ? (folder ?? null) : null).map((s) => s.name).join(',');
    const shared = g.crossChat === true && !bot; // a bot knows only what you gave it
    const key = `${c.mode}|${c.build ?? ''}|${folder}|${profileName}|${provider.model}|${c.webSearch ? 1 : 0}|${shared ? 1 : 0}|${hasKnowledge ? kbId : 0}|${bot ? `${bot.id}:${bot.updatedAt}` : ''}|${skillKey}|${c.mode === 'project' && !isBuild(c) && folder ? settingsAgreed(folder) : ''}|${JSON.stringify(g.profiles[profileName])}`;
    const cached = agents.get(c.id);
    if (cached?.key === key) {
      cached.used = Date.now();
      return cached.agent;
    }

    const root = folder ?? os.homedir();
    // chats and bots read public web pages only (nobody is asked first there): nothing on this computer or the home network
    const cfg = c.mode === 'project' ? loadConfig(isBuild(c) ? null : root) : { ...loadConfig(null), webPublicOnly: true };
    const skills = discoverSkills(c.mode === 'project' ? root : null).filter((s) => (bot ? bot.skills.includes(s.name) : !isBuild(c) || !BUILD_SKIP_SKILLS.has(s.name)));
    // tool servers go on from message to message, until the settings they came from change
    const mcpKey = c.mode === 'project' && Object.keys(cfg.mcpServers ?? {}).length ? `${root}|${JSON.stringify(cfg.mcpServers)}` : '';
    let mcp: McpClient[] = cached?.mcp ?? [];
    if (mcpKey !== (cached?.mcpKey ?? '')) {
      for (const m of mcp) m.close();
      if (cached) ((cached.mcp = []), (cached.mcpKey = ''));
      mcp = mcpKey ? await startMcpServers(cfg.mcpServers, root) : [];
    }
    const tools = c.mode === 'project' ? [...builtinTools(cfg, skills).filter((t) => !isBuild(c) || !BUILD_DROP.has(t.name)), ...mcp.flatMap((m) => m.tools)] : [...(c.webSearch ? [WebSearch, WebFetch] : []), ...(skills.length ? [makeSkillTool(skills)] : [])];
    if (shared && !bot) tools.push(...crossChatTools(c.id));
    if (hasKnowledge && kbId) {
      const pid = kbId;
      tools.push(knowledgeTool(pid, (q) => queryVector(profileName, pid, q)));
    }
    let agent!: Agent;
    const permissions = new Permissions(cfg, root, () => agent?.cwd ?? root);
    let userText = '';
    let queryVec: number[] | null = null;
    agent = new Agent({
      config: cfg,
      provider,
      direct: isLocalUrl(globalCfg().profiles[profileName]?.url ?? '') && globalCfg().directMode !== false,
      tools,
      cwd: root,
      projectRoot: root,
      mode: c.mode === 'project' ? allowedMode(c.permissionMode ?? cfg.permissionMode ?? 'default') : 'yolo',
      permissions,
      skills,
      state: cached?.agent.state,
      planner: c.mode === 'project' ? () => plannerFor(provider) : undefined,
      journal: c.mode === 'project' && c.folder ? (s) => addStep(root, s) : undefined,
      team: c.mode === 'project' && !isBuild(c) ? { worker: () => workerFor(provider) } : undefined, // one small app is one job
      systemPrompt: () =>
        systemPromptFor({
          conv: store.getConversation(c.id) ?? c,
          cfg: { ...cfg, aboutMe: (globalCfg() as any).aboutMe } as any,
          model: provider.model,
          contextWindow: provider.contextWindow,
          mode: agent.mode,
          skills,
          cwd: agent.cwd,
          userText,
          queryVec,
          local: isLocalUrl(globalCfg().profiles[profileName]?.url ?? ''),
          directMode: globalCfg().directMode !== false,
          bot,
          shared: globalCfg().crossChat === true && !bot ? crossChatContext(c.id, userText, Math.floor(provider.contextWindow * 3.5 * 0.2)) : undefined,
        }),
    });
    if (cached && c.mode === 'project' && cached.agent.cwd.startsWith(root)) agent.cwd = cached.agent.cwd;
    agents.set(c.id, {
      used: Date.now(),
      key,
      agent,
      mcp,
      mcpKey,
      setUserText: (t, vec) => {
        userText = t;
        queryVec = vec ?? null;
      },
    });
    return agent;
  };

  const dropAgent = (id: string) => {
    const a = agents.get(id);
    if (!a) return;
    a.agent.abort();
    killAllShells(a.agent.state.shells);
    for (const m of a.mcp) m.close();
    agents.delete(id);
  };
  // a chat nobody has used for a while gives its memory and tool servers back (its history is on disk)
  setInterval(() => {
    for (const [id, a] of agents) if (Date.now() - a.used > 3600_000 && !runs.has(id) && !starting.has(id) && ![...a.agent.state.shells.values()].some((s) => s.exitCode === null)) dropAgent(id);
  }, 600_000).unref();

  // ---------- a turn ----------
  const userContent = (c: Conversation, text: string, atts: Attachment[], provider: Provider, cwd: string): string | ContentPart[] => {
    let body = c.mode === 'project' ? expandMentions(text, cwd) : text;
    const images: ContentPart[] = [];
    const budget = Math.floor(provider.contextWindow * 3.5 * 0.4);
    let used = 0;
    const notes: string[] = [];
    for (const a of atts) {
      const file = store.attachmentPath(a);
      const where = c.mode === 'project' ? ` (saved at ${file})` : '';
      if (a.kind === 'image') {
        if (provider.supportsVision) {
          images.push({ type: 'image_url', image_url: { url: `data:${a.mime || 'image/png'};base64,${fs.readFileSync(file).toString('base64')}` } });
          notes.push(`[Image attached: ${a.name}]`);
        } else notes.push(`[Image attached: ${a.name}${where}. The current model can't see images; say so if the image matters.]`);
        continue;
      }
      let t = store.attachmentText(a);
      if (t === undefined) {
        notes.push(`[File attached: ${a.name} (${Math.round(a.size / 1024)} kB, binary)${where}]`);
        continue;
      }
      if (used + t.length > budget) t = t.slice(0, Math.max(2000, budget - used)) + `\n… [cut: ${a.name} is too long for the context window]`;
      used += t.length;
      notes.push(`<attachment name="${a.name.replace(/"/g, "'")}"${where ? ` path="${file}"` : ''}>\n${t}\n</attachment>`);
    }
    if (notes.length) body = `${body}\n\n${notes.join('\n\n')}`;
    return images.length ? [{ type: 'text', text: body }, ...images] : body;
  };

  const titleFrom = (text: string) => {
    const t = text.replace(/\s+/g, ' ').replace(/^[#>*\-\s]+/, '').trim();
    if (!t) return 'New chat';
    const words = t.split(' ').slice(0, 8).join(' ');
    return (words.length > 60 ? words.slice(0, 57) + '…' : words).replace(/[.?!:,;]+$/, '');
  };

  /** The project's folder; a project without one gets a new folder named after it, linked to the project. */
  const projectFolder = (proj: Project): string => {
    if (proj.folder && fs.existsSync(proj.folder)) return proj.folder;
    const folder = makeProjectFolder(proj.name);
    store.updateProject(proj.id, { folder });
    log('info', `project ${proj.id} → new folder ${folder}`);
    return folder;
  };
  // ---------- Web App and Mobile App projects (appbuild.ts, buildapi.ts) ----------
  const startPreview = (root: string, kind: 'web' | 'mobile') =>
    void openApp(root, kind)
      .then(() => previewData(root))
      .catch((e) => log('warn', `preview of ${root}: ${e?.message ?? e}`));
  if (viaHost()) setAllowOrigin((p) => Promise.race([hostRequest({ kind: 'previewOrigin', port: p }), new Promise((r) => setTimeout(r, 2000))]).then(() => {}));
  onApp((root) => broadcast({ type: 'app', root }));
  const buildDeps: BuildDeps = {
    broadcast,
    log: (level, text) => log(level, text),
    pickSavePath,
    busy: (root) =>
      [...runs.values()].some((r) => {
        const rc = store.getConversation(r.convId);
        return !!rc?.folder && path.resolve(rc.folder) === path.resolve(root);
      }),
  };
  /** The previews and databases started here end with the app. */
  const stopPreviews = () => {
    bots.stop();
    for (const id of [...agents.keys()])
      try {
        dropAgent(id); // with the commands it still has running
      } catch {}
    stopAllApps();
    closeAllData();
  };
  process.on('exit', stopPreviews);
  /** The bot a chat is with. In Code mode a chat is the coding agent's, not the bot's. */
  const botOf = (c: Conversation): Bot | undefined => (c.mode === 'chat' ? getBot(c.botId) : undefined);
  /** Whose knowledge files a chat searches: its bot's when it has some, else its project's. */
  const knowledgeIdOf = (c: Conversation): string | null => {
    const b = botOf(c);
    return b?.knowledge.length ? b.id : (c.projectId ?? null);
  };
  const defaultModel = (profile?: string, model?: string) => {
    const g = globalCfg();
    // Auto chooses among your own devices only: with nothing but cloud connections, start on your default model
    return { profile: profile ?? activeNow(), model: model ?? (g.autoRoute !== false && Object.values(g.profiles).some((p) => !p.cloud) ? AUTO : g.profiles[activeNow()]?.model) };
  };
  const newConversation = (b: any) => {
    const g = globalCfg();
    const proj = store.getProject(b.projectId);
    const build = ['web', 'mobile', 'idea'].includes(b.build) ? (b.build as Conversation['build']) : undefined;
    const mode = build === 'idea' ? 'chat' : build || b.mode === 'project' ? 'project' : 'chat';
    if (build === 'web' || build === 'mobile') {
      // an app gets a folder of its own with the starter app in it, and its preview starts at once
      const name = String(b.appName || '').trim() || 'My app';
      b.folder = b.folder ?? makeProjectFolder(b.appName ? name : titleFrom(String(b.text ?? '')) || name);
      scaffoldApp(b.folder, build, name);
      b.permissionMode ??= g.permissionMode === 'yolo' ? 'yolo' : 'acceptEdits'; // its own folder, with checkpoints: no asking per file
      startPreview(b.folder, build);
    }
    const bot = getBot(b.botId);
    if (bot) {
      const own = bot.profile && g.profiles[bot.profile] && bot.model ? bot : undefined;
      return store.createConversation({ mode: 'chat', botId: bot.id, projectId: null, folder: null, ...(b.model ? defaultModel(b.profile, b.model) : defaultModel(own?.profile, own?.model)), webSearch: typeof b.webSearch === 'boolean' ? b.webSearch : bot.webSearch, permissionMode: g.permissionMode ?? 'default' });
    }
    return store.createConversation({
      ...(build ? { build } : {}),
      ...(b.appName ? { title: String(b.appName).slice(0, 60) } : {}),
      projectId: proj?.id ?? null,
      mode,
      folder: b.folder ?? (mode === 'project' && proj ? projectFolder(proj) : (proj?.folder ?? null)),
      ...defaultModel(b.profile, b.model),
      webSearch: !!b.webSearch,
      permissionMode: ['default', 'acceptEdits', 'plan', 'yolo'].includes(b.permissionMode) && !(b.permissionMode === 'yolo' && rules().noAutoApprove) ? b.permissionMode : (g.permissionMode ?? 'default'),
    });
  };

  const githubPublic = () => {
    const gh = globalCfg().github;
    return gh?.token ? { login: gh.login, name: gh.name, avatar: gh.avatar } : null;
  };
  /** A commit message for the current changes, written by a fast connected model. */
  /** Remember what a request was about (locally) and, at most once a day, mention a new skill suggestion. */
  const noteActivity = (text: string, mode: 'chat' | 'project', conv: string) => {
    try {
      recordActivity({ text, mode, conv });
      const mine = listSkills(null).map((x) => ({ name: x.name, description: x.description }));
      const n = newSuggestionToAnnounce(mine);
      if (n) broadcast({ type: 'skill_suggestion', id: n.id, title: n.title });
    } catch (e: any) {
      log('warn', 'activity', e?.message ?? e);
    }
  };

  /** Any connected model that can write: the active one, or Auto's pick for a chat task. */
  const anyChatModel = (): Provider | null => {
    const g = globalCfg();
    const cands: Candidate[] = [];
    for (const [name, st] of conn) if (st.ok && g.profiles[name] && !g.profiles[name].cloud) for (const m of answerable(g.profiles[name].type, st.models, (id) => noChat.has(`${name}/${id}`))) cands.push({ profile: name, profileType: g.profiles[name].type, model: m });
    const r = routeTask(cands, { kind: 'chat', label: 'skill draft', needsTools: false });
    return r ? providerFor(r.profile, r.model) : null;
  };

  const suggestCommit = async (root: string, convId: string | null): Promise<string> => {
    const st = await G.status(root);
    if (!st.files.length) throw new Error('Nothing to commit.');
    const staged = st.files.some((f) => f.staged);
    let d = (await G.git(root, ['diff', ...(staged ? ['--cached'] : ['HEAD']), '--stat', '-p', '--no-color'])).out;
    const untracked = st.files.filter((f) => f.untracked).map((f) => f.path);
    if (untracked.length) d += `\nNew files: ${untracked.slice(0, 40).join(', ')}`;
    if (d.length > 14_000) d = d.slice(0, 14_000) + '\n… (diff cut)';
    const g = globalCfg();
    const c = convId ? store.getConversation(convId) : undefined;
    let prov: Provider;
    if (c && c.model && c.model !== AUTO) prov = providerFor(c.profile ?? activeNow(), c.model);
    else prov = quickModel();
    const res = await prov.chat(
      [
        { role: 'system', content: 'You write git commit messages. Reply with only the message: a summary line under 72 characters in the imperative mood, then (only if useful) a blank line and a few short bullet points. No code fences, no quotes, no preamble.' },
        { role: 'user', content: d },
      ] as any,
      [],
      { noTools: true, maxTokens: 300, temperature: 0.2 },
    );
    return res.content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^```\w*\n?|```$/g, '').trim();
  };

  /** CruzCode checks the model's work after each task and hands failures back to it, a few rounds at most. */
  const vlog = (run: Run, text: string) => {
    run.blocks.push({ t: 'log', text });
    broadcast({ type: 'ev', conv: run.convId, node: run.nodeId, e: { type: 'log', text } });
  };
  const checksDeclined = new Set<string>();
  const validateTurn = async (run: Run, c: Conversation, agent: Agent, final: string): Promise<string> => {
    const MAX = 3;
    if (c.mode === 'project') {
      if (!(run.worked || agent.changes > 0) || agent.mode === 'plan') return final;
      const sent: { design?: boolean } = {};
      for (let attempt = 1; attempt <= MAX && !run.stopped; attempt++) {
        const root = c.folder!;
        const building = isBuild(c);
        if (!building && attempt === 1)
          for (const s of missingForChecks(root, [...run.changed])) {
            const o = await offerInstall(s, { signal: run.abort.signal, log: (t) => broadcast({ type: 'status', conv: run.convId, node: run.nodeId, text: (run.status = t) }) });
            if (run.stopped) return final;
            vlog(run, o.result === 'installed' ? `✓ ${s.label} installed and checked${o.version ? ` (${o.version})` : ''}` : o.result === 'failed' ? `${s.label} is not installed: ${o.error}` : `${s.label} isn't installed, so its checks were left out. You can install it in Settings → Software.`);
          }
        let checks = building ? [] : detectChecks(root, [...run.changed]);
        const statics = building ? [] : staticChecks(root, [...run.changed]);
        // run the app too, when code changed and the project has a dev/start script
        const codeChanged = [...run.changed].some((f) => !/\.(md|txt|png|jpe?g|gif|svg|ico)$/i.test(f));
        let appRun = !building && codeChanged && globalCfg().runCheck !== false ? appRunCommand(root) : null;
        // these run the project's own code (its scripts, tests and build files), so the first time in a project asks
        const code = [...checks.filter((x) => !/syntax/.test(x.label)), ...(appRun ? [appRun] : [])];
        if (code.length && agent.mode !== 'yolo' && !checksAllowed(root)) {
          const k = !checksDeclined.has(root) ? await askWindow({ kind: 'choose', question: 'Let CruzCode check its work by running this project?', options: ['Yes, in this project', 'Not now'], detail: `It would run: ${code.map((x) => x.cmd).join(' · ')}` }, run) : 1;
          if (run.stopped) return final;
          if (Number(k) === 0) allowChecks(root);
          else {
            if (Number(k) === 1) checksDeclined.add(root); // not asked again until CruzCode restarts
            checks = checks.filter((x) => /syntax/.test(x.label));
            appRun = null;
          }
        }
        if (!building && !checks.length && !statics.length && !appRun) return final;
        if (attempt === 1 && !building) vlog(run, `Validating: ${[...statics.map((x) => x.label), ...checks.map((x) => x.label), ...(appRun ? [appRun.label] : [])].join(', ')}`);
        run.status = 'Validating…';
        broadcast({ type: 'status', conv: run.convId, node: run.nodeId, text: 'Validating…' });
        const results: CheckResult[] = [...statics];
        if (building) {
          const say = (t: string) => {
            run.status = t;
            broadcast({ type: 'status', conv: run.convId, node: run.nodeId, text: t });
          };
          try {
            results.push(...(await appChecks(root, c.build as 'web' | 'mobile', { say, reload: () => broadcast({ type: 'app_reload', root }), onReport: (r) => rememberReport(root, r), onFix: (what) => vlog(run, what), design: globalCfg().designCheck !== false ? { ask: (e) => broadcast({ ...e, conv: c.id }), sent } : undefined, signal: run.abort.signal })));
          } catch (e: any) {
            // not something the model can fix (no internet for a package, a missing tool)
            vlog(run, `Couldn't check the app: ${e?.message ?? e}`);
            return final;
          }
          if (run.stopped) return final;
          broadcast({ type: 'app', root });
        }
        for (const ch of checks) {
          if (run.stopped) return final;
          const r = await runCheck(ch, root, run.abort.signal);
          results.push(r);
          if (!r.ok && /install$/.test(ch.label)) break; // nothing else can pass without dependencies
        }
        if (appRun && !run.stopped && results.every((r) => r.ok)) {
          run.status = 'Running the app…';
          broadcast({ type: 'status', conv: run.convId, node: run.nodeId, text: run.status });
          results.push(await runApp(root, appRun, run.abort.signal));
        }
        const failed = results.filter((r) => !r.ok);
        run.validation = failed.length ? 'fail' : 'pass';
        if (!failed.length) {
          vlog(run, `✓ Validation passed: ${results.map((r) => r.label).join(', ')}`);
          return final;
        }
        vlog(run, `✗ Validation failed (${attempt}/${MAX}): ${failed.map((r) => r.label).join(', ')}${attempt < MAX ? ' · fixing…' : ''}`);
        if (attempt === MAX) {
          run.blocks.push({ t: 'error', text: `Validation still fails after ${MAX} rounds of fixes:\n\n${failed.map((r) => `${r.label}\n${r.output.split('\n').slice(-15).join('\n')}`).join('\n\n')}` });
          broadcast({ type: 'ev', conv: run.convId, node: run.nodeId, e: { type: 'error', text: 'Validation still fails; see the details above.' } });
          return final;
        }
        run.changed.clear();
        const again = await agent.send(failureReport(results, attempt, MAX, building));
        if (again) final = again;
      }
      return final;
    }
    // chat: check the reply's artifacts
    for (let attempt = 1; attempt <= 2 && !run.stopped; attempt++) {
      const problems = artifactProblems(final);
      if (!problems.length) {
        if (/<artifact\b/.test(final)) {
          vlog(run, '✓ Artifact checked');
          run.validation = 'pass';
        }
        return final;
      }
      vlog(run, `✗ Artifact check failed: ${problems.join('; ')}${attempt < 2 ? ' · fixing…' : ''}`);
      run.validation = 'fail';
      if (attempt === 2) return final;
      const again = await agent.send(`CruzCode checked your artifact and found problems:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nFix them and write the whole artifact again with the same id.`);
      if (again) final = again;
    }
    return final;
  };

  // ---------- how many turns may use one model server at once ----------
  // A Tiiny runs one model at a time on its NPU, so its turns queue; other servers take 2 (Settings: parallelPerServer)
  const slots = new Map<string, { used: number; queue: (() => void)[] }>();
  const acquireSlot = (key: string, limit: number, signal: AbortSignal, onWait: () => void): Promise<() => void> => {
    const s = slots.get(key) ?? { used: 0, queue: [] };
    slots.set(key, s);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      s.used--;
      s.queue.shift()?.();
    };
    if (s.used < limit) {
      s.used++;
      return Promise.resolve(release);
    }
    onWait();
    return new Promise((resolve) => {
      const go = () => {
        signal.removeEventListener('abort', cancel);
        s.used++;
        resolve(release);
      };
      const cancel = () => {
        s.queue = s.queue.filter((f) => f !== go);
        resolve(() => {});
      };
      s.queue.push(go);
      signal.addEventListener('abort', cancel, { once: true });
    });
  };

  // one turn at a time per conversation: `starting` closes the gap between the check and runs.set() while
  // startTurn awaits. Other conversations run alongside.
  const starting = new Set<string>();
  /** A new, empty folder in ~/CruzCode Projects named after `name` ("My app", then "My app-2", …). */
  const makeProjectFolder = (name: string): string => {
    const safe = String(name || 'project').replace(/[^\w .-]+/g, '-').replace(/^[.\s-]+/, '').trim().slice(0, 60) || 'project';
    let root = path.join(store.PROJECTS_DIR, safe);
    for (let i = 2; fs.existsSync(root); i++) root = path.join(store.PROJECTS_DIR, `${safe}-${i}`);
    fs.mkdirSync(root, { recursive: true });
    return root;
  };
  /** The user message the conversation's current branch ends with (or answers). */
  const lastUserNode = (c: Conversation): Node | undefined => {
    let n = c.current ? c.nodes[c.current] : undefined;
    while (n && n.role !== 'user') n = n.parent ? c.nodes[n.parent] : undefined;
    return n;
  };

  const send = async (b: any): Promise<{ conv: string; node: string }> => {
    const key = b.conv ? String(b.conv) : `new:${Math.random()}`;
    if (runs.has(key) || starting.has(key)) throw Object.assign(new Error('CruzCode is still answering in this chat. Stop it first, or wait.'), { code: 409 });
    starting.add(key);
    try {
      return await startTurn(b);
    } finally {
      starting.delete(key);
    }
  };
  // ---------- the Tiiny's models: store, downloads, loading (tiinyapi.ts) ----------
  const tiiny = tiinyApi({
    dataDir: store.DATA_DIR,
    profiles: () => globalCfg().profiles,
    activeProfile: () => activeNow(),
    models: (n) => conn.get(n)?.models ?? [],
    inUse: () => [
      ...[...runs.values()].map((r) => ({ url: r.agent.provider.profile.url, model: r.agent.provider.model })),
      ...[...modelChecking].map((k) => ({ url: globalCfg().profiles[k.split('/')[0]]?.url ?? '', model: k.split('/').slice(1).join('/') })),
    ],
    attachments: (ids) => ids.flatMap((id) => {
      const a = store.findAttachment(id);
      return a ? [{ name: a.name, image: a.kind === 'image', chars: a.kind === 'image' ? 0 : (store.attachmentText(a)?.length ?? 0) }] : [];
    }),
    refresh: checkSoon,
    broadcast,
    log,
  });

  // ---------- bots ----------
  /** Told when the reply being written in a chat is finished (a bot's schedule or Telegram waits for it). */
  const turnDone = new Map<string, (n: Node) => void>();
  const BOT_RUN_MS = 20 * 60_000;
  const BOT_RUNS_KEPT = 60;
  /** A bot answers with nobody at the window: Chat mode always, so it has no commands and no files. */
  const runBot = async (bot: Bot, text: string, o: { conv?: string; via: 'schedule' | 'telegram' }) => {
    let c = o.conv ? store.getConversation(o.conv) : undefined;
    if (c?.mode !== 'chat' || c.botId !== bot.id) c = undefined; // moved to Code mode or deleted meanwhile: a fresh chat
    if (c && (runs.has(c.id) || starting.has(c.id))) return { conv: c.id, text: '', error: 'I’m still answering in this chat. Try again in a moment.' };
    if (!c) {
      c = newConversation({ botId: bot.id });
      c.via = o.via;
      c.title = o.via === 'telegram' ? `${bot.name} on Telegram` : `${bot.name}, ${new Date().toLocaleDateString('en', { month: 'short', day: 'numeric' })}`;
      store.saveConversation(c);
    }
    const id = c.id;
    const ended = new Promise<Node>((r) => turnDone.set(id, r));
    let late = false;
    const t0 = Date.now();
    const limit = setInterval(() => {
      if (Date.now() - t0 > BOT_RUN_MS) ((late = true), stopRun(runs.get(id))); // again if it was still starting
    }, 5000);
    try {
      await send({ conv: id, text });
      const n = await ended;
      const error = n.error ?? (late ? 'It took more than 20 minutes, so it was stopped.' : n.stopped ? 'It was stopped.' : undefined);
      if (o.via === 'schedule') for (const old of store.listConversations().filter((m) => m.via === 'schedule' && m.botId === bot.id && !m.starred).slice(BOT_RUNS_KEPT)) (dropAgent(old.id), store.deleteConversation(old.id));
      return { conv: id, text: n.content, error };
    } catch (e: any) {
      const empty = !Object.keys(store.getConversation(id)?.nodes ?? {}).length;
      if (empty) store.dropEmpty(id);
      return { conv: empty ? undefined : id, text: '', error: friendly(e) };
    } finally {
      clearInterval(limit);
      turnDone.delete(id);
    }
  };
  /** A quick helper answer (a commit message, a bot's first draft): your own devices first, else the connection in use. */
  const quickModel = (): Provider => {
    const g = globalCfg();
    const cands: Candidate[] = [];
    for (const [name, s] of conn) if (s.ok && g.profiles[name] && !g.profiles[name].cloud) for (const m of s.models) cands.push({ profile: name, profileType: g.profiles[name].type, model: m });
    const r = routeTask(cands, { kind: 'chat', label: 'a short answer', needsTools: false });
    if (r) return providerFor(r.profile, r.model);
    if (g.profiles[activeNow()]?.model) return providerFor(activeNow());
    throw new Error('Connect a model first.');
  };
  const bots = botsApi({
    pushState: () => pushState(),
    broadcast,
    log: (level, text) => log(level, text),
    pickSavePath,
    writeFile: (f, text) => fs.writeFileSync(f, text),
    run: runBot,
    ask: async (messages) => (await quickModel().chat(messages, [], { noTools: true, maxTokens: 2500, temperature: 0.4 })).content,
  });
  /** The picture this message asks for and the model that will make it, or null: then it is an ordinary message. */
  type PictureJob = Wanted & { profile: string; model: string; edits: boolean; whole: string };
  const pictureFor = async (c: Conversation, text: string, atts: Attachment[], parent: string | null, load?: LoadPlan | null): Promise<PictureJob | null> => {
    if (c.mode !== 'chat' || c.build || c.via || botOf(c)) return null;
    const g = globalCfg();
    const mine = c.profile && g.profiles[c.profile] ? c.profile : activeNow();
    const names = (c.model === AUTO ? [mine, ...Object.keys(g.profiles).filter((n) => n !== mine)] : [mine]).filter((n) => g.profiles[n]?.type === 'tiiny');
    if (!names.length) return null;
    // an image model chosen for this chat: every message is a picture
    let picked: ModelInfo | undefined;
    if (c.model && c.model !== AUTO && c.model !== 'auto') {
      picked = conn.get(mine)?.models.find((m) => m.id === c.model);
      if (!picked && !canChat({ id: c.model })) picked = { id: c.model, chat: false, type: 'Text-to-Image', edits: true }; // chosen earlier, not loaded now
      if (picked && !makesPictures(picked)) picked = undefined;
    }
    const last = parent ? c.nodes[parent]?.blocks?.find((x) => x.t === 'picture') : undefined;
    const before = last?.t === 'picture' ? { prompt: last.prompt, id: last.att.id } : undefined;
    const images = atts.filter((a) => a.kind === 'image').map((a) => a.id);
    const ask = (edits: boolean) => wanted({ text, images, before, always: !!picked, edits });
    if (!ask(true)) return null;
    const find = () => {
      const all = names.flatMap((n) => {
        const list = conn.get(n)?.models ?? [];
        const knows = list.some((m) => m.loaded); // through TiinyOS nothing says what is loaded, and only loaded models are listed
        return list.filter((m) => makesPictures(m) && (m.loaded || !knows)).map((m) => ({ profile: n, m }));
      });
      return all.find((x) => x.m.edits) ?? all[0];
    };
    let by = load && load.need === 'image' ? { profile: load.profile, m: { id: load.id, chat: false, type: load.type, edits: load.edits } as ModelInfo } : picked ? { profile: mine, m: picked } : find();
    if (!by) {
      // it may have been loaded a moment ago
      await Promise.all(names.map((n) => checkConnection(n)));
      by = find();
    }
    if (!by) return null;
    const edits = !!by.m.edits;
    const w = ask(edits)!;
    return { ...w, profile: by.profile, model: by.m.id, edits, whole: before && w.from[0] === before.id ? `${before.prompt}. ${w.prompt}` : w.prompt };
  };
  const drawPicture = async (run: Run, asst: Node, provider: Provider, job: PictureJob) => {
    if (job.from.length && !job.edits) throw new Error(`${job.model} makes pictures from words only, so it can’t change a picture you give it. Load an image model that lists “Image Editing” on the Tiiny Models page, or send the message without the picture.`);
    const size = sizeFor(job.whole);
    const began = Date.now();
    const tell = () => {
      const s = Math.round((Date.now() - began) / 1000);
      run.status = `Making your picture${s < 5 ? '' : s < 60 ? ` · ${s} s` : ` · ${Math.floor(s / 60)} min ${s % 60} s`}…`;
      broadcast({ type: 'status', conv: run.convId, node: asst.id, text: run.status });
    };
    tell();
    const clock = setInterval(tell, 1000);
    try {
      const images = job.from.map((id) => store.findAttachment(id)).filter((a): a is Attachment => !!a).map((a) => `data:${a.mime || 'image/png'};base64,${fs.readFileSync(store.attachmentPath(a)).toString('base64')}`);
      const pic = await makePicture(provider, { prompt: job.prompt, size, images, signal: run.abort.signal });
      if (run.stopped) return;
      const att = store.saveAttachment(pictureName(job.prompt, pic.ext), pic.mime, pic.data, 'image');
      asst.attachments = [att]; // so deleting or backing up the chat takes the picture along
      run.blocks.push({ t: 'picture', att, prompt: job.whole, size });
    } finally {
      clearInterval(clock);
    }
  };
  const startTurn = async (b: any): Promise<{ conv: string; node: string }> => {
    const c = (b.conv ? store.getConversation(String(b.conv)) : undefined) ?? newConversation(b);
    const g0 = globalCfg();
    let routed: ReturnType<typeof routeTask> = null;
    const retryUser = b.retryOf ? c.nodes[String(b.retryOf)] : undefined;
    const askedBefore = retryUser ?? (b.regenerate ? c.nodes[c.nodes[String(b.regenerate)]?.parent ?? ''] : undefined);
    const askText = askedBefore ? askedBefore.content : String(b.text ?? '');
    const askAtts = askedBefore ? (askedBefore.attachments ?? []) : (((b.attachments ?? []) as string[]).map((id) => store.findAttachment(id)).filter(Boolean) as Attachment[]);
    // the right model may be on the Tiiny but not loaded: then this turn loads it first
    let toLoad: LoadPlan | null = null;
    const near = c.profile && g0.profiles[c.profile] ? c.profile : activeNow();
    const wantsTiiny = c.model === AUTO ? Object.values(g0.profiles).some((p) => p.type === 'tiiny') : g0.profiles[near]?.type === 'tiiny';
    if (g0.tiinyAutoLoad !== false && !b.noLoad && !c.via && wantsTiiny) toLoad = await tiiny.plan({ profile: near, model: c.model || g0.profiles[near]?.model || 'auto', text: askText, mode: c.mode, attachments: askAtts.map((a) => a.id), prefs: g0.routePrefs });
    // a model that failed the Code mode check isn't worth the wait
    if (toLoad && c.model === AUTO && c.mode === 'project' && g0.modelChecks?.[`${toLoad.profile}/${toLoad.id}`]?.verdict === 'chat') toLoad = null;
    const pic = await pictureFor(c, askText, askAtts, askedBefore ? askedBefore.parent : b.editOf ? (c.nodes[String(b.editOf)]?.parent ?? null) : c.current, toLoad);
    if (toLoad && pic ? pic.model !== toLoad.id : toLoad?.need === 'image' && c.model !== toLoad.id) toLoad = null; // not a picture after all, or one a loaded model makes
    if (c.mode === 'project' && conn.get(c.profile ?? activeNow())?.models.some((m) => m.id === c.model && makesPictures(m))) throw new Error(`${c.model} makes pictures and can’t work in Code mode. Choose a chat model from the model menu.`);
    if (c.model === AUTO && !pic) {
      // Auto: pick the best model for this message from every connected server
      const prevUser = retryUser ?? (b.regenerate ? c.nodes[c.nodes[String(b.regenerate)]?.parent ?? ''] : undefined);
      const text = prevUser ? prevUser.content : String(b.text ?? '');
      const atts = prevUser ? (prevUser.attachments ?? []) : (((b.attachments ?? []) as string[]).map((id) => store.findAttachment(id)).filter(Boolean) as Attachment[]);
      const attachedChars = atts.reduce((n, a) => n + (a.kind === 'image' ? 0 : (store.attachmentText(a)?.length ?? 0)), 0);
      const task = classifyTask({ text, mode: c.mode, hasImages: atts.some((a) => a.kind === 'image'), attachedChars });
      if (toLoad) routed = { profile: toLoad.profile, model: toLoad.id, task, reason: `${task.label} → ${toLoad.name}, loaded on your Tiiny for this`, score: 100 };
      // what a Tiiny has loaded can change outside CruzCode: read its list again rather than trust the last one
      if (!routed) await Promise.all([...conn].filter(([n, x]) => x.ok && g0.profiles[n]?.type === 'tiiny').map(([n]) => checkConnection(n)));
      if (!routed && ![...conn.values()].some((x) => x.ok)) await Promise.all(Object.keys(g0.profiles).map((n) => checkConnection(n)));
      const cands: Candidate[] = [];
      for (const [name, st] of conn) if (st.ok && g0.profiles[name] && !g0.profiles[name].cloud) for (const m of answerable(g0.profiles[name].type, st.models, (id) => noChat.has(`${name}/${id}`))) cands.push({ profile: name, profileType: g0.profiles[name].type, model: m });
      routed ??= routeTask(cands, task, { stats: routeStats(), prefs: g0.routePrefs, skip: noChat, checks: g0.modelChecks });
      if (routed && b.loadNote) routed.reason += `. ${b.loadNote}`;
      if (!routed)
        throw new Error(
          cands.length || !Object.values(g0.profiles).some((p) => p.cloud)
            ? 'Auto needs a connected model server. Check Settings → Connections.'
            : 'Auto only uses models on your own devices, and none is connected. To use a cloud service, pick its model from the model menu.',
        );
    }
    // "whatever is loaded" is looked up for every message: it can change between two of them
    const whatever = !pic && !routed && c.model === 'auto' && g0.profiles[near]?.type === 'tiiny';
    const current = whatever ? (toLoad?.id ?? (await new Provider({ ...g0.profiles[near], model: 'auto' }).resolveModel())) : undefined;
    const agent = await agentFor(pic ? { ...c, profile: pic.profile, model: pic.model } : routed ? { ...c, profile: routed.profile, model: routed.model } : current ? { ...c, profile: near, model: current } : c);
    const provider = agent.provider;
    if (pic) {
      // an image model has nothing to describe: no context size, no tools
    } else if (provider.model === 'auto') await provider.resolveModel();
    else await provider.describeModel();

    let userNode: Node;
    if (retryUser) {
      // the same message again: Auto's first pick couldn't chat, or the chat just moved to Code mode
      userNode = retryUser;
      if (b.fresh) userNode.sent = userContent(c, userNode.content, userNode.attachments ?? [], provider, agent.cwd);
    } else if (b.regenerate) {
      const a = c.nodes[String(b.regenerate)];
      // regenerating an Auto reply means it wasn't good enough: Auto learns from that
      if (a?.routeKind && a.routeProfile && a.model && !a.error) recordOutcome(a.routeKind, a.routeProfile, a.model, false);
      if (!a?.parent) throw new Error('Nothing to regenerate');
      userNode = c.nodes[a.parent];
      if (!userNode) throw new Error('Nothing to regenerate');
    } else {
      const text = String(b.text ?? '').trim();
      const atts = ((b.attachments ?? []) as string[]).map((id) => store.findAttachment(id)).filter(Boolean) as Attachment[];
      if (!text && !atts.length) throw new Error('Empty message');
      const parent = b.editOf ? (c.nodes[String(b.editOf)]?.parent ?? null) : c.current;
      userNode = { id: store.newId('n'), parent, role: 'user', createdAt: Date.now(), content: text, attachments: atts.length ? atts : undefined };
      // "/skill-name …" runs one of your skills on the rest of the message
      // "/name args" runs a skill as Claude does: arguments filled in, !`commands` run when the rules allow, allowed-tools granted
      const viaSkill = expandSkillCommand(text, discoverSkills(c.mode === 'project' ? agent.cwd : null), {
        run: c.mode === 'project' ? (cmd) => agent.skillShell(cmd) : undefined,
        sessionId: c.id,
        projectDir: c.mode === 'project' ? agent.cwd : undefined,
      });
      if (viaSkill?.allowedTools.length && c.mode === 'project') agent.allowSkillTools(viaSkill.allowedTools);
      userNode.sent = userContent(c, viaSkill?.text ?? text, atts, provider, agent.cwd);
      if (viaSkill) userNode.skill = viaSkill.name;
      c.nodes[userNode.id] = userNode;
      if (!b.auto && !c.via && globalCfg().learnActivity !== false) noteActivity(text, c.mode === 'project' ? 'project' : 'chat', c.id);
      if (!Object.values(c.nodes).some((n) => n.role === 'assistant') && !((c.build || c.via) && c.title && c.title !== 'New chat')) c.title = titleFrom(text || atts[0]?.name || 'New chat');
    }
    if (b.auto) userNode.auto = true;
    const asst: Node = { id: store.newId('n'), parent: userNode.id, role: 'assistant', createdAt: Date.now(), content: '', blocks: [], model: provider.model, route: routed?.reason, routeKind: routed?.task.kind, routeProfile: routed?.profile, interrupted: true };
    c.nodes[asst.id] = asst;
    c.current = asst.id;
    if (!routed && !pic && !whatever) c.model = provider.model;
    store.saveConversation(c);

    const run: Run = { convId: c.id, nodeId: asst.id, agent, blocks: routed ? [{ t: 'route', text: routed.reason }] : [], startedAt: Date.now(), status: 'Thinking…', stopped: false, changed: new Set(), worked: false, abort: new AbortController() };
    runs.set(c.id, run);
    agent.changes = 0;
    // Auto-approve runs unattended: keep the computer from sleeping until this turn ends
    if (c.mode === 'project' && agent.mode === 'yolo') run.letSleep = keepAwake();
    broadcast({ type: 'conv', conv: c });
    broadcast({ type: 'turn_start', conv: c.id, node: asst.id, status: run.status, blocks: run.blocks });
    pushState();
    const u0 = { ...agent.usage };
    let baseLen = agent.messages.length;
    let comp = agent.compactions;
    // save the reply as it streams, so a crash, quit or power cut keeps everything written so far
    let lastSaved = '';
    const checkpoint = () => {
      try {
        const blocks = finishBlocks(structuredClone(run.blocks));
        const sig = JSON.stringify(blocks).length + ':' + agent.messages.length;
        if (sig === lastSaved) return;
        lastSaved = sig;
        const snap: Node = { ...asst, blocks, content: blocksText(blocks), interrupted: true, ms: Date.now() - run.startedAt };
        if (agent.compactions === comp && agent.messages.length >= baseLen) snap.llm = structuredClone(agent.messages.slice(baseLen));
        const fresh = store.getConversation(c.id) ?? c;
        fresh.nodes[asst.id] = snap;
        store.saveConversation(fresh, false);
      } catch (e: any) {
        console.error(`[cruz] checkpoint: ${e?.message ?? e}`);
      }
    };
    const saver = setInterval(checkpoint, CHECKPOINT_MS);
    let release = () => {};
    const profName = pic?.profile ?? routed?.profile ?? (c.profile && globalCfg().profiles[c.profile] ? c.profile : activeNow());
    const prof = globalCfg().profiles[profName];
    const limit = Math.max(1, Number((globalCfg() as any).parallelPerServer) || (prof?.type === 'tiiny' ? 1 : 2));
    log('info', `turn start · conv ${c.id} · ${c.mode} · ${provider.model}${routed ? ` (auto: ${routed.reason})` : ''}`);
    if (c.mode === 'project' && c.folder) addStep(c.folder, { kind: 'start', text: userNode.content, model: provider.model, mode: c.permissionMode ?? 'default', chat: c.title, how: routed ? `chosen by Auto: ${routed.reason}` : undefined });
    let retry = false;
    let loadFailed = false;
    let loadNote = '';
    // Code mode: files the AI deletes this turn go to Recently Deleted (see guard.ts). Never the home folder chat runs in.
    const watchRoot = c.mode === 'project' && c.folder && path.resolve(c.folder) !== path.resolve(os.homedir()) && fs.existsSync(c.folder) ? c.folder : null;
    let guarded: string | null = null;
    const announceKept = (t: TrashItem) => {
      log('info', `kept ${t.meta?.count ?? 1} file(s) deleted in ${t.meta?.root} (${t.meta?.by}) in Recently Deleted`);
      broadcast({ type: 'ai_deleted', conv: c.id, id: t.id, label: t.label, count: t.meta?.count ?? 1 });
    };
    void turnContext.run(run, async () => {
      try {
        release = await acquireSlot(prof?.url ?? profName, limit, run.abort.signal, () => {
          run.status = 'Waiting for the model server (another chat is using it)…';
          broadcast({ type: 'status', conv: c.id, node: asst.id, text: run.status });
        });
        if (run.stopped) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (toLoad) {
          run.status = `Loading ${toLoad.name} on your Tiiny…`;
          broadcast({ type: 'status', conv: c.id, node: asst.id, text: run.status });
          const stop = new Promise<never>((_, no) => run.abort.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
          stop.catch(() => {});
          try {
            await Promise.race([tiiny.bringUp(toLoad), stop]);
          } catch (e) {
            loadFailed = !run.stopped;
            throw e;
          }
          if (!pic) await provider.describeModel(); // now it can say what it can do
          run.status = 'Thinking…';
          broadcast({ type: 'status', conv: c.id, node: asst.id, text: run.status });
        }
        if (watchRoot) {
          try {
            if (needsFirstCopy(watchRoot)) {
              run.status = 'Making a safety copy of the project…';
              broadcast({ type: 'status', conv: c.id, node: asst.id, text: run.status });
            }
            const g = await beforeTurn(watchRoot);
            if (g.watching) guarded = watchRoot;
            else log('warn', `${watchRoot} has too many files to keep a safety copy: deletions this turn can't be undone`);
            if (g.recovered) announceKept(g.recovered);
            if (run.status === 'Making a safety copy of the project…') broadcast({ type: 'status', conv: c.id, node: asst.id, text: (run.status = 'Thinking…') });
          } catch (e: any) {
            log('warn', `safety copy of ${watchRoot}: ${e?.message ?? e}`);
          }
          // a checkpoint of anything changed outside CruzCode since the last one (the first time: the starting point)
          try {
            const s = await saveCheckpoint(watchRoot, { kind: 'yours', label: 'Changes made outside CruzCode', keepDays: keepDays() });
            if (s.tooBig) log('warn', `${watchRoot} has too many files for checkpoints`);
            if (s.checkpoint) broadcast({ type: 'checkpoints', folder: watchRoot });
          } catch (e: any) {
            log('warn', `checkpoint of ${watchRoot}: ${e?.message ?? e}`);
          }
        }
        const history = store.historyOf(c, userNode.parent);
        agent.load(history.map((m) => ({ ...m })) as any);
        baseLen = agent.messages.length;
        comp = agent.compactions;
        if (pic) {
          await drawPicture(run, asst, provider, pic);
          // what a chat model reads later, so "what did you just make?" has an answer
          if (!run.stopped) agent.messages.push({ role: 'user', content: userNode.content }, { role: 'assistant', content: `[A picture was made with ${pic.model} and shown to the user. Its description: ${pic.whole}]` });
          return;
        }
        let vec: number[] | null = null;
        const kb = Math.floor(provider.contextWindow * 3.5 * 0.35);
        const kbId = knowledgeIdOf(c);
        if (kbId && needsSearch(kbId, kb)) {
          run.status = 'Searching the project files…';
          broadcast({ type: 'status', conv: c.id, node: asst.id, text: run.status });
          const prof = routed?.profile ?? (c.profile && globalCfg().profiles[c.profile] ? c.profile : activeNow());
          vec = await queryVector(prof, kbId, userNode.content);
        }
        agents.get(c.id)?.setUserText(userNode.content, vec);
        let final = await agent.send(userNode.sent ?? userNode.content);
        if (globalCfg().autoValidate !== false && !run.stopped) final = await validateTurn(run, c, agent, final);
        if (!run.blocks.some((x) => x.t === 'text') && final) run.blocks.push({ t: 'text', text: final });
      } catch (e: any) {
        spinner.stop();
        if (run.stopped) return; // stopped by the user (perhaps while waiting for the server): not an error
        if (loadFailed && routed && !b.noLoad) {
          // Auto goes on with what is available, and says why
          loadNote = String(e?.message ?? e);
          retry = true;
          log('warn', `auto: ${toLoad!.id} couldn't be loaded; answering with what is available: ${loadNote}`);
          return;
        }
        if (routed && notChatError(e) && !run.blocks.some((x) => x.t !== 'route') && (b.retries ?? 0) < 4) {
          // Auto picked a model that makes images, video or speech: never pick it for chat again, and try the next one
          noChat.add(`${routed.profile}/${provider.model}`);
          retry = true;
          log('warn', `auto: ${provider.model} on ${routed.profile} can't chat; skipping it and trying the next model`);
          return;
        }
        let msg: string;
        try {
          msg = friendly(e);
        } catch {
          msg = String(e?.message ?? e);
        }
        // offer to load it
        const load = loadFailed ? { profile: profName, model: provider.model } : prof?.type === 'tiiny' && e?.status === 404 && /is not loaded/i.test(msg) ? { profile: profName, model: provider.model } : undefined;
        if (load && !loadFailed) {
          msg = `${provider.model} isn’t loaded on your Tiiny, so it can’t answer. Load it, then try again.`;
          checkSoon(profName);
        }
        asst.error = msg;
        run.blocks.push({ t: 'error', text: msg, load });
        broadcast({ type: 'ev', conv: c.id, node: asst.id, e: { type: 'error', text: msg, load } });
        if (/reach|refused|unreachable|timed out|unknown host|HTTP 5|API key/i.test(msg)) checkSoon(c.profile ?? activeNow());
      } finally {
        // always end the turn, even if saving fails: a stuck `active` would block every later message
        clearInterval(saver);
        delete asst.interrupted;
        if (guarded) {
          try {
            const kept = await afterTurn(guarded);
            if (kept) {
              run.blocks.push({ t: 'kept', id: kept.id, label: kept.label, count: kept.meta?.count ?? 1 });
              announceKept(kept);
            }
          } catch (e: any) {
            log('warn', `checking ${guarded} for deleted files: ${e?.message ?? e}`);
          }
        }
        // the folder after this reply, as a checkpoint you can go back to (only if the reply changed something)
        if (watchRoot && !retry) {
          try {
            const label = (userNode.content || userNode.attachments?.[0]?.name || 'Reply').replace(/\s+/g, ' ').trim();
            const s = await saveCheckpoint(watchRoot, { kind: 'reply', label, conv: c.id, node: asst.id, keepDays: keepDays() });
            if (s.checkpoint) {
              const k = s.checkpoint.counts;
              run.blocks.push({ t: 'checkpoint', id: s.checkpoint.id, added: k.added, changed: k.changed, removed: k.removed });
              broadcast({ type: 'checkpoints', folder: watchRoot });
            }
          } catch (e: any) {
            log('warn', `checkpoint of ${watchRoot}: ${e?.message ?? e}`);
          }
        }
        if (c.mode === 'project' && c.folder) {
          if (asst.error) addStep(c.folder, { kind: 'problem', text: asst.error });
          addStep(c.folder, { kind: 'end', why: run.stopped ? 'stopped by you' : retry ? 'trying again with another model' : asst.error ? 'stopped by a problem' : 'finished', ms: Date.now() - run.startedAt, steps: run.blocks.filter((x) => x.t === 'tool').length, files: [...run.changed] });
        }
        if (retry) starting.add(c.id); // still answering: no second message or delete in between
        if (runs.get(c.id) === run) runs.delete(c.id);
        run.letSleep?.();
        release();
        if (retry) {
          // drop the failed attempt without a trace and answer the same message with the next model
          try {
            const fresh = store.getConversation(c.id) ?? c;
            delete fresh.nodes[asst.id];
            fresh.current = userNode.id;
            store.saveConversation(fresh);
            broadcast({ type: 'conv', conv: fresh });
            await startTurn({ conv: c.id, retryOf: userNode.id, retries: (b.retries ?? 0) + 1, noLoad: b.noLoad || loadFailed, loadNote: loadNote || b.loadNote });
          } catch (e: any) {
            const msg = String(e?.message ?? e);
            asst.error = msg;
            asst.blocks = finishBlocks([...run.blocks, { t: 'error', text: msg }]);
            asst.content = blocksText(asst.blocks);
            const fresh = store.getConversation(c.id) ?? c;
            fresh.nodes[asst.id] = asst;
            fresh.current = asst.id;
            store.saveConversation(fresh);
            broadcast({ type: 'turn_end', conv: c.id, node: asst });
            turnDone.get(c.id)?.(asst);
          } finally {
            starting.delete(c.id);
          }
          try {
            pushState();
          } catch {}
          return;
        }
        try {
          cancelAsks(run);
          if (agent.compactions !== comp || agent.messages.length < baseLen) asst.base = agent.messages;
          else asst.llm = agent.messages.slice(baseLen);
          asst.stopped = run.stopped || undefined;
          asst.blocks = finishBlocks(run.blocks);
          asst.content = blocksText(asst.blocks);
          asst.usage = { prompt: agent.usage.prompt - u0.prompt, completion: agent.usage.completion - u0.completion };
          asst.ms = Date.now() - run.startedAt;
          const fresh = store.getConversation(c.id) ?? c;
          fresh.nodes[asst.id] = asst;
          store.saveConversation(fresh);
          broadcast({ type: 'turn_end', conv: c.id, node: asst, contextPct: contextPct(fresh) });
          if (routed && !run.stopped) {
            const good = asst.error ? false : run.validation ? run.validation === 'pass' : true;
            recordOutcome(routed.task.kind, routed.profile, provider.model, good);
          }
          log(asst.error ? 'warn' : 'info', `turn end · conv ${c.id} · ${asst.ms} ms · ${asst.usage?.completion ?? 0} tokens${asst.stopped ? ' · stopped' : ''}${asst.error ? ` · error: ${asst.error}` : ''}`);
        } catch (e: any) {
          console.error(`[cruz] could not save the reply: ${e?.message ?? e}`);
          broadcast({ type: 'turn_end', conv: c.id, node: { ...asst, error: asst.error ?? `Couldn't save this reply: ${e?.message ?? e}` } });
        }
        turnDone.get(c.id)?.(asst);
        try {
          pushState();
        } catch {}
      }
    }).catch((e) => console.error(`[cruz] turn failed: ${e?.stack ?? e}`));
    return { conv: c.id, node: asst.id };
  };

  // ---------- files of a project folder ----------
  const folderOf = (convId: string | null, projectId?: string | null): string => {
    const c = convId ? store.getConversation(convId) : undefined;
    const f = c?.folder ?? store.getProject(projectId ?? c?.projectId)?.folder;
    if (!f || !fs.existsSync(f)) throw new Error('This conversation has no project folder');
    return f;
  };
  /** In CruzCode's projects folder, or a folder one of the projects or chats already uses. */
  const knownFolder = (f: string): boolean => {
    const want = realish(path.resolve(expandHome(f)));
    const under = (top: string) => want === top || want.startsWith(top + path.sep);
    return under(realish(path.resolve(store.PROJECTS_DIR))) || [...store.listProjects(), ...store.listConversations()].some((x: any) => x.folder && under(realish(path.resolve(x.folder))));
  };
  /** The project folder a skills request is about, if any. */
  const skillRoot = (url: URL): string | null => {
    if (!url.searchParams.get('conv') && !url.searchParams.get('project')) return null;
    try {
      return folderOf(url.searchParams.get('conv'), url.searchParams.get('project'));
    } catch {
      return null;
    }
  };
  // a path inside the project, checked after following links, so a link in the project can't lead outside it
  const inside = (root: string, rel: string) => {
    const abs = path.resolve(root, rel);
    for (const [r0, a0] of [[root, abs], [realish(root), realish(abs)]]) {
      const r = path.relative(r0, a0);
      if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('Path outside the project');
    }
    return abs;
  };
  const SKIP = new Set(['.git', 'node_modules', '.venv', '.venv-build', 'venv', '__pycache__', '.DS_Store', '.next', '.cache', 'target', '.build', 'DerivedData', '.cruz', '.cruzapp', '.expo']);
  const tree = (root: string) => {
    const out: { path: string; dir: boolean; size: number; mtime: number }[] = [];
    const walk = (d: string, depth: number) => {
      if (out.length > 3000 || depth > 12) return;
      let ents: fs.Dirent[] = [];
      try {
        ents = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const e of ents) {
        if (SKIP.has(e.name)) continue;
        const abs = path.join(d, e.name);
        let st: fs.Stats;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        out.push({ path: path.relative(root, abs), dir: e.isDirectory(), size: st.size, mtime: st.mtimeMs });
        if (e.isDirectory() && !e.name.endsWith('.app')) walk(abs, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  };

  const contextPct = (c: Conversation) => {
    try {
      const prov = agents.get(c.id)?.agent.provider ?? providerFor(c.profile ?? activeNow(), c.model);
      const hist = store.historyOf(c, c.current);
      const chars = hist.reduce((s, m: any) => s + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
      return Math.min(100, Math.round(((chars / 3.5 + 2500) / prov.contextWindow) * 100));
    } catch {
      return 0;
    }
  };

  // ---------- HTTP ----------
  const readBody = async (req: http.IncomingMessage, max = 60_000_000): Promise<any> => {
    if ((req as any).cruzBody) return (req as any).cruzBody; // already read, to check a phone's request
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > max) throw new Error('Upload too large');
      chunks.push(c);
    }
    const s = Buffer.concat(chunks).toString('utf8');
    return s ? JSON.parse(s) : {};
  };
  const json = (res: http.ServerResponse, code: number, body: any) => {
    if (res.headersSent || res.writableEnded || res.destroyed) {
      if (!res.writableEnded) res.end();
      return;
    }
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  // Artifact previews run in sandboxed frames that inherit this policy: they can run scripts but reach no network
  // except this server (connect-src 'self' covers only the window's own origin, not the frames' opaque one).
  const CSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: http://127.0.0.1:*",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: http://127.0.0.1:*",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self' blob: data: http://127.0.0.1:*",
    "worker-src 'self' blob:",
    "media-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');

  /** Send a file; a read error ends the response instead of crashing the engine. */
  const pipeFile = (file: string, res: http.ServerResponse, after = '') => {
    const st = fs.createReadStream(file);
    st.on('error', (e) => {
      console.error(`[cruz] read ${file}: ${e.message}`);
      res.destroy();
    });
    res.on('close', () => st.destroy());
    if (after) st.on('end', () => res.end(after));
    st.pipe(res, { end: !after });
  };
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return null;
    }
  };

  const serveStatic = (res: http.ServerResponse, pathname: string) => {
    const root = uiDir();
    const rel = decode(pathname);
    if (rel === null || rel.includes('\0')) return json(res, 400, { error: 'bad path' });
    let file = path.join(root, rel);
    if (path.relative(root, file).startsWith('..') || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
    if (!fs.existsSync(file)) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      return res.end(`The CruzCode interface is not built. Run: npm run build:ui  (looked in ${root})`);
    }
    const html = file.endsWith('.html');
    res.writeHead(200, {
      'content-type': mimeOf(file),
      'cache-control': html ? 'no-store' : 'public, max-age=31536000, immutable',
      'referrer-policy': 'no-referrer',
      'access-control-allow-origin': '*',
      ...(html ? { 'content-security-policy': CSP } : {}),
    });
    pipeFile(file, res);
  };

  // ---------- Settings → Software (software.ts): the click in Settings is the yes ----------
  async function softwareRoute(req: http.IncomingMessage, res: http.ServerResponse, action: string) {
    if (req.method === 'GET') return json(res, 200, { software: await listSoftware() });
    const b = await readBody(req);
    const s = softwareById(String(b.id)) ?? helperById(String(b.id));
    if (req.method !== 'POST' || !s) return json(res, 404, { error: 'Unknown software' });
    if (action === 'check') return json(res, 200, await verify(s));
    if (action === 'install') {
      // answers at once; the window follows along by events, however long the download takes
      const tell = (x: any) => broadcast({ type: 'software', id: s.id, ...x });
      tell({ text: 'Starting…' });
      void installSoftware(s, (text) => tell({ text })).then((r) => {
        log(r.ok ? 'info' : 'warn', `software ${s.id}: ${r.ok ? `installed ${r.version ?? ''}` : r.error}`);
        tell({ done: true, ...r });
      });
      return json(res, 200, { started: true });
    }
    if (action !== 'remove') return json(res, 404, { error: 'Unknown action' });
    if (runs.size) return json(res, 409, { error: 'Wait for the running replies to finish (or stop them) first.' });
    if (s.id === 'node') (stopAllApps(), forgetStarter());
    if (s.id === 'pocketbase') closeAllData();
    removeSoftware(s);
    log('info', `software ${s.id}: removed`);
    return json(res, 200, { software: await listSoftware() });
  }

  let port = 0;
  const serve = (remote: boolean) => (req: http.IncomingMessage, res: http.ServerResponse) => {
    req.on('error', () => {});
    res.on('error', () => {});
    handle(req, res, remote).catch((e: any) => {
      console.error(`[cruz] ${req.method} ${req.url}: ${e?.stack ?? e}`);
      try {
        json(res, 500, { error: e?.message ?? String(e) });
      } catch {
        res.destroy();
      }
    });
  };
  const server = http.createServer(serve(false));

  // ---------- phones and tablets on your network (engine/devices.ts) ----------
  const devices = deviceAccess({
    handle: serve(true),
    cfg: () => globalCfg().devices ?? {},
    save: (d) => {
      const g = globalCfg();
      g.devices = d;
      saveGlobalConfig(g);
    },
    log,
  });
  // ---------- sync with the user's other computer (engine/sync.ts) ----------
  const sync = syncApi({
    app: 'cruzcode',
    appName: 'CruzCode',
    version: process.env.CRUZ_TEST_VERSION || VERSION,
    computer: localHostName().replace(/-/g, ' '),
    docker: IN_DOCKER(),
    busy: (id) => runs.has(id) || starting.has(id),
    you: () => ({ aboutMe: String((globalCfg() as any).aboutMe ?? ''), appendSystemPrompt: globalCfg().appendSystemPrompt ?? '' }),
    setYou: (y) => {
      const g = globalCfg();
      (g as any).aboutMe = y.aboutMe || undefined;
      g.appendSystemPrompt = y.appendSystemPrompt || undefined;
      saveGlobalConfig(g);
      for (const [id, a] of agents) if (!runs.has(id)) a.key = '';
    },
    hasProfile: (n) => !!globalCfg().profiles[n],
    convChanged: (id) => {
      dropAgent(id);
      const c = store.getConversation(id);
      if (c) broadcast({ type: 'conv', conv: c });
    },
    backup: () => void makeBackup('before-sync', VERSION),
    open: (f) => openWith('open', f),
    broadcast,
    refresh: pushState,
    log,
  });
  server.on('clientError', (_e, sock) => {
    if (sock.writable) sock.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    else sock.destroy();
  });
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, remote = false) {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      return json(res, 400, { error: 'bad url' });
    }
    // phones and tablets were already checked (host, network, paired device) in engine/devices.ts
    // (in Docker, the port on the computer can be any the user published; the name must still be this computer)
    if (!remote && req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}` && !(IN_DOCKER() && /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(req.headers.host ?? '')))
      return json(res, 403, { error: 'bad host' });
    const p = url.pathname;
    if (remote && (p.startsWith('/u/') || p.startsWith('/api/devices') || p.startsWith('/api/sync') || p.startsWith('/api/admin') || COMPUTER_ONLY.has(p))) return json(res, 403, { error: 'Only the CruzCode app on this computer can do that.' });

    // the update manifest for the app's updater: the user's feed, with relative download links made absolute
    if (p === `/u/${updateToken}/latest.json`) {
      try {
        return json(res, 200, await updateManifest());
      } catch (e: any) {
        return json(res, 502, { error: e?.message ?? String(e) });
      }
    }

    // project previews: /p/<previewToken>/<conversation id>/<file>, loaded in sandboxed frames
    if (p.startsWith('/p/')) {
      const [, , t, convId, ...rest] = p.split('/');
      if (t !== previewToken) return json(res, 401, { error: 'unauthorized' });
      try {
        const root = folderOf(convId);
        const rel = decode(rest.join('/'));
        if (rel === null || rel.includes('\0')) return json(res, 400, { error: 'bad path' });
        let file = inside(root, rel || 'index.html');
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = inside(root, path.relative(root, path.join(file, 'index.html')));
        if (!fs.existsSync(file)) return json(res, 404, { error: 'not found' });
        // the page runs in a sandbox of its own even when opened outside the app's frame
        res.writeHead(200, {
          'content-type': mimeOf(file),
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'content-security-policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock',
        });
        return pipeFile(file, res, /^text\/html/.test(mimeOf(file)) ? `<script>${LINKS}</script>` : '');
      } catch (e: any) {
        return json(res, 404, { error: e.message });
      }
    }
    if (!p.startsWith('/api/') && p !== '/events') return serveStatic(res, p);

    if (!remote) {
      const given = req.headers['x-cruz-token'] ?? url.searchParams.get('token');
      if (typeof given !== 'string' || given.length !== token.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token)))
        return json(res, 401, { error: 'unauthorized' });
    }

    // what an admin locked needs the key of a window with admin mode on
    const isAdmin = unlocked(req.headers['x-cruz-admin']);
    if (!isAdmin) {
      const why = await lockedOut(req.method ?? 'GET', p, async () => ((req as any).cruzBody ??= await readBody(req)), {
        known: (n) => !!globalCfg().profiles[n],
        installs: (b) => {
          const q = pending.get(String(b?.id))?.req;
          return !!q?.install && Number(b.value) !== (q.options?.length ?? 0) - 1; // the last one is always "no"
        },
      });
      if (why) return json(res, 403, { error: why });
    }

    if (remote && req.method === 'POST' && p !== '/api/upload') {
      // folders a phone names must be ones CruzCode already works in
      const b = ((req as any).cruzBody = await readBody(req));
      for (const f of [b?.folder, b?.dest]) if (f && !knownFolder(String(f))) return json(res, 403, { error: 'Choose folders in the CruzCode app on the computer. From here you can use your projects.' });
    }

    try {
      const gm = p.match(/^\/api\/git\/([\w-]+)$/);
      if (gm && req.method === 'POST' && gm[1] !== 'clone') {
        const b = await readBody(req);
        const root = folderOf(b.conv ? String(b.conv) : null, b.project ? String(b.project) : null);
        const token = globalCfg().github?.token;
        if (gm[1] === 'status') return json(res, 200, { status: await G.status(root), github: githubPublic() });
        if (gm[1] === 'suggest-message') return json(res, 200, { message: await suggestCommit(root, b.conv ? String(b.conv) : null) });
        const out = await G.action(root, gm[1], b, token);
        if (['commit', 'checkout', 'merge', 'pull', 'discard', 'stash-pop', 'init'].includes(gm[1])) broadcast({ type: 'fs_changed', root });
        return json(res, 200, out);
      }
      const am = p.match(/^\/api\/app\/([\w-]+)\/([\w-]+)$/);
      if (am) {
        const c = store.getConversation(am[1]);
        if (!isBuild(c)) return json(res, 404, { error: 'This chat isn’t building an app.' });
        // a paired phone can look and check; running programs, keys and publishing stay on the computer
        if (remote && !['state', 'check', 'data'].includes(am[2])) return json(res, 403, { error: 'Only the CruzCode app on this computer can do that.' });
        return json(res, 200, await appAction(c, am[2], req.method === 'POST' ? await readBody(req) : {}, buildDeps));
      }
      if (p === '/api/software' || p.startsWith('/api/software/')) {
        if (remote) return json(res, 403, { error: 'Only the CruzCode app on this computer can do that.' });
        return await softwareRoute(req, res, p.slice('/api/software/'.length));
      }
      const tm = p.match(/^\/api\/tiiny\/([\w-]+)$/);
      if (tm) {
        const r = await tiiny.handle(req.method ?? 'GET', tm[1], url.searchParams, () => readBody(req, 1_000_000), remote);
        if (!r.png) return json(res, r.code, r.body);
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
        return void res.end(r.png);
      }
      if (p === '/api/trust') {
        // a project's own settings that run programs or skip questions: shown to the user, who decides (trust.ts)
        const b = req.method === 'POST' ? await readBody(req) : null;
        const c = store.getConversation(String(b?.conv ?? url.searchParams.get('conv') ?? ''));
        const root = c?.mode === 'project' && !isBuild(c) && c.folder && fs.existsSync(c.folder) ? c.folder : null;
        if (b && root) {
          answerSettings(root, String(b.print ?? ''), b.yes === true);
          log('info', `project settings ${b.yes === true ? 'trusted' : 'left off'}: ${root}`);
        }
        const ask = root ? settingsToAsk(root) : null;
        return json(res, 200, { ask: ask ? { folder: root, print: ask.print, items: ask.items.slice(0, 100) } : null });
      }
      const ym = p.match(/^\/api\/sync(?:\/([\w/-]+))?$/);
      if (ym) {
        try {
          const r = await sync.handle(req.method ?? 'GET', ym[1] ?? '', req.method === 'POST' ? await readBody(req) : {});
          return r === undefined ? json(res, 404, { error: 'not found' }) : json(res, 200, r);
        } catch (e: any) {
          return json(res, 409, { error: e?.message ?? String(e), code: e?.code });
        }
      }
      if (p === '/api/publish-keys') {
        if (remote) return json(res, 403, { error: 'Only the CruzCode app on this computer can do that.' });
        return json(res, 200, await keysRoute(req.method ?? 'GET', req.method === 'POST' ? await readBody(req) : {}));
      }
      const bm = p.match(/^\/api\/bots(?:\/([\w-]+))?(?:\/([\w-]+))?$/);
      if (bm && req.method === 'POST') {
        // a paired phone can chat with bots; making and changing them, schedules and Telegram stay on the computer
        if (remote) return json(res, 403, { error: 'Bots are set up in the CruzCode app on the computer. Here you can chat with them.' });
        const b = await readBody(req);
        try {
          if (bm[2] === 'knowledge') return json(res, 200, addKnowledgeFile(bm[1], b));
          if (bm[2] === 'knowledge-remove') {
            const t = store.removeKnowledge(bm[1], String(b.id ?? ''));
            pushState();
            return json(res, 200, { ok: true, trashed: t?.id });
          }
          return json(res, 200, bm[2] ? await bots.action(bm[1], bm[2], b) : await bots.route(bm[1] ?? 'create', b));
        } catch (e: any) {
          return json(res, e?.status ?? 400, { error: e?.status || !(e instanceof TypeError) ? friendly(e) : 'Something went wrong.' });
        }
      }
      const m = p.match(/^\/api\/(conversations|projects)\/([\w-]+)(?:\/([\w-]+))?(?:\/([\w-]+))?$/);
      if (m) return await entityRoute(req, res, m[1], m[2], m[3], m[4], remote);
      const route = `${req.method} ${p}`;
      switch (route) {
        case 'GET /events': {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
          res.write(`data: ${JSON.stringify({ type: 'hello', state: state(), previewToken, run: firstRun() ? { ...runInfo(firstRun()!), blocks: firstRun()!.blocks } : null, runs: [...runs.values()].map((r) => ({ ...runInfo(r), blocks: r.blocks })) })}\n\n`);
          if (lastUpdate) res.write(`data: ${JSON.stringify({ type: 'update', update: lastUpdate })}\n\n`); // found before this window was listening
          clients.add(res);
          if (remote) phones.add(res);
          for (const [id, q] of pending) if (q.req.install && !q.run) res.write(`data: ${JSON.stringify({ type: 'install_ask', id, req: q.req })}\n\n`);
          const hb = setInterval(() => {
            if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n');
          }, 20000);
          const done = () => {
            clearInterval(hb);
            clients.delete(res);
          };
          res.on('error', done);
          res.on('close', done);
          req.on('close', done);
          return;
        }
        case 'GET /api/state':
          return json(res, 200, { ...state(), remote });
        // Phones and tablets on your network (Settings → Devices). Only the app on this computer reaches these.
        case 'GET /api/devices':
          return json(res, 200, devices.info());
        case 'POST /api/devices': {
          const b = await readBody(req);
          const g = globalCfg();
          const d = { ...(g.devices ?? {}) };
          delete (d as any).token; // the shared key of 2.3.x: devices now pair one by one
          if (typeof b.enabled === 'boolean') d.enabled = b.enabled;
          if (typeof b.tailscaleOnly === 'boolean') d.tailscaleOnly = b.tailscaleOnly;
          if (b.port !== undefined) {
            const n = Math.round(Number(b.port));
            if (!(n >= 1024 && n <= 65535)) return json(res, 400, { error: 'Choose a port from 1024 to 65535.' });
            d.port = n;
          }
          g.devices = d;
          saveGlobalConfig(g);
          await devices.restart();
          return json(res, 200, devices.info());
        }
        case 'POST /api/devices/pair':
          if (!devices.info().running) return json(res, 400, { error: 'Turn on phone and tablet access first.' });
          return json(res, 200, devices.pair());
        case 'POST /api/devices/remove': {
          const b = await readBody(req);
          return json(res, 200, devices.remove(b.all ? 'all' : String(b.id ?? '')));
        }
        case 'POST /api/send': {
          const b = await readBody(req);
          try {
            return json(res, 200, await send({ ...b, noLoad: remote })); // a phone doesn't change what is loaded
          } catch (e: any) {
            return json(res, e.code === 409 ? 409 : 400, { error: friendly(e) });
          }
        }
        case 'POST /api/stop': {
          // stop one conversation's turn, or every turn when no conversation is named
          const b = await readBody(req).catch(() => ({}));
          const targets = b.conv ? [runs.get(String(b.conv))].filter(Boolean) as Run[] : [...runs.values()];
          for (const r of targets) stopRun(r);
          if (!b.conv) cancelAsks();
          return json(res, 200, { ok: true, stopped: targets.length });
        }
        case 'POST /api/answer': {
          const b = await readBody(req);
          // a paired phone can turn new software down, never agree to it
          const q = pending.get(String(b.id))?.req;
          if (remote && q?.install && Number(b.value) !== (q.options?.length ?? 0) - 1) return json(res, 403, { error: 'New software can only be installed from the CruzCode app on the computer.' });
          return json(res, 200, { ok: answer(String(b.id), b.value) });
        }
        case 'GET /api/search':
          return json(res, 200, { results: store.searchConversations(url.searchParams.get('q') ?? '') });
        case 'POST /api/conversations': {
          const c = newConversation(await readBody(req));
          pushState();
          return json(res, 200, { conv: c });
        }
        case 'POST /api/projects': {
          const b = await readBody(req);
          const pr = store.createProject({ name: b.name, description: b.description ?? '', instructions: b.instructions ?? '', folder: b.folder ?? null });
          pushState();
          return json(res, 200, { project: pr });
        }
        case 'POST /api/upload': {
          const b = await readBody(req);
          const data = Buffer.from(String(b.data ?? ''), 'base64');
          const name = String(b.name ?? 'file').slice(0, 200);
          const kind = classify(name, String(b.mime ?? ''), data);
          const text = extractText(name, kind, data);
          const a = store.saveAttachment(name, String(b.mime ?? ''), data, kind === 'document' && !text ? 'binary' : kind, text);
          return json(res, 200, { attachment: a });
        }
        case 'GET /api/attachment': {
          const a = store.findAttachment(url.searchParams.get('id') ?? '');
          if (!a) return json(res, 404, { error: 'not found' });
          if (!fs.existsSync(store.attachmentPath(a))) return json(res, 404, { error: 'not found' });
          const mime = String(a.mime || mimeOf(a.name)).toLowerCase();
          const shown = /^image\/(png|jpe?g|gif|webp|avif|bmp|heic|svg\+xml)$/.test(mime);
          // pictures are shown; anything else is a download, never a page on this address
          res.writeHead(200, { 'content-type': shown ? mime : 'application/octet-stream', ...(shown ? {} : { 'content-disposition': 'attachment' }), 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'", 'cache-control': 'private, max-age=86400' });
          return pipeFile(store.attachmentPath(a), res);
        }
        // Background pictures you uploaded (Settings → Appearance), kept in DATA_DIR/backgrounds.
        case 'GET /api/backgrounds':
          return json(res, 200, { backgrounds: listBackgrounds() });
        case 'POST /api/backgrounds': {
          const b = await readBody(req, 22 * 1024 * 1024);
          const ext = path.extname(String(b.fileName ?? '')).toLowerCase();
          if (!BG_TYPES[ext]) return json(res, 400, { error: 'Choose a JPEG, PNG, WebP or GIF picture.' });
          const data = Buffer.from(String(b.data ?? ''), 'base64');
          if (!data.length) return json(res, 400, { error: 'The picture is empty.' });
          if (data.length > 15 * 1024 * 1024) return json(res, 400, { error: 'That picture is over 15 MB.' });
          if (!looksLikeImage(data, ext)) return json(res, 400, { error: "That file isn't a picture." });
          fs.mkdirSync(bgDir(), { recursive: true });
          const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
          fs.writeFileSync(path.join(bgDir(), id + ext), data);
          const name = path.basename(String(b.fileName), ext).replace(/[^\w .()-]/g, '').slice(0, 60) || 'Picture';
          fs.writeFileSync(path.join(bgDir(), id + '.json'), JSON.stringify({ name }));
          return json(res, 200, { id, name });
        }
        case 'GET /api/backgrounds/file': {
          const f = bgFile(url.searchParams.get('id') ?? '');
          if (!f) return json(res, 404, { error: 'not found' });
          res.writeHead(200, { 'content-type': BG_TYPES[path.extname(f)], 'cache-control': 'private, max-age=86400' });
          return pipeFile(f, res);
        }
        case 'POST /api/backgrounds/delete': {
          const b = await readBody(req);
          const f = bgFile(String(b.id ?? ''));
          if (!f) return json(res, 404, { error: 'not found' });
          const side = f.replace(/\.\w+$/, '.json');
          let label = 'Background picture';
          try {
            label = JSON.parse(fs.readFileSync(side, 'utf8')).name || label;
          } catch {}
          const t = putInTrash('background', label, { move: [f, side] });
          return json(res, 200, { ok: true, trashed: t.id });
        }
        case 'GET /api/trash': {
          const items = listTrash().map((t) => ({
            id: t.id,
            kind: t.kind,
            label: t.label,
            detail: t.detail,
            deletedAt: t.deletedAt,
            purgeAt: t.purgeAt,
            size: t.size,
            count: t.files.length,
          }));
          return json(res, 200, { items, holdDays: HOLD_DAYS });
        }
        case 'POST /api/trash/restore': {
          const b = await readBody(req);
          const r = await restoreFromTrash(String(b.id ?? ''));
          if ((r.item.kind === 'files' || r.item.kind === 'ai-files') && r.item.meta?.root) broadcast({ type: 'fs_changed', root: r.item.meta.root });
          if (r.item.kind === 'skill') for (const [id, a] of agents) if (!runs.has(id)) a.key = '';
          pushState();
          log('info', `restored ${r.item.kind} “${r.item.label}” from Recently Deleted`);
          const placed = Object.entries(r.placed).filter(([a, b2]) => a !== b2).map(([, b2]) => path.basename(b2));
          const note = [r.note, placed.length ? `Something new is in its place, so it came back as ${placed.join(', ')}.` : ''].filter(Boolean).join(' ');
          return json(res, 200, { ok: true, kind: r.item.kind, label: r.item.label, convId: r.item.kind === 'conversation' ? r.item.meta?.id : undefined, projectId: r.item.kind === 'project' ? r.item.meta?.project?.id : undefined, note: note || undefined });
        }
        case 'POST /api/trash/purge': {
          const b = await readBody(req);
          purgeTrash(String(b.id ?? ''));
          return json(res, 200, { ok: true });
        }
        case 'POST /api/trash/empty': {
          const n = emptyTrash();
          log('info', `emptied Recently Deleted (${n} item${n === 1 ? '' : 's'})`);
          return json(res, 200, { ok: true, erased: n });
        }
        case 'GET /api/config': {
          const g = globalCfg();
          const profiles: Record<string, any> = {};
          for (const [n, pr] of Object.entries(g.profiles)) profiles[n] = { ...pr, apiKey: mask(pr.apiKey), ...(pr.headers ? { headers: hideValues(pr.headers) } : {}) };
          return json(res, 200, {
            activeProfile: g.activeProfile,
            profiles,
            systemPrompt: g.systemPrompt ?? '',
            appendSystemPrompt: g.appendSystemPrompt ?? '',
            aboutMe: (g as any).aboutMe ?? '',
            webSearch: g.webSearch ?? 'duckduckgo',
            searxngUrl: g.searxngUrl ?? '',
            webFetch: g.webFetch !== false,
            permissionMode: g.permissionMode ?? 'default',
            autoRoute: g.autoRoute !== false,
            tiinyAutoLoad: g.tiinyAutoLoad !== false,
            directMode: g.directMode !== false,
            crossChat: g.crossChat === true,
            learnActivity: g.learnActivity !== false,
            autoValidate: g.autoValidate !== false,
            runCheck: g.runCheck !== false,
            designCheck: g.designCheck !== false,
            routePrefs: g.routePrefs ?? {},
            parallelPerServer: g.parallelPerServer ?? null,
            assist: { enabled: assistOf(g).enabled, planner: assistOf(g).planner },
            team: teamOf(g),
            updateFeed: g.updateFeed ?? '',
            defaultUpdateFeed: DEFAULT_UPDATE_FEED,
            checkpointDays: keepDays(),
            autoUpdate: g.autoUpdate !== false,
            configFile: path.join(HOME, 'config.json'),
          });
        }
        case 'POST /api/config': {
          const b = await readBody(req);
          const g = globalCfg();
          const changed = new Set<string>();
          const trashed: string[] = [];
          // a paired phone can pick a connection's model, but not change, add or remove the connection itself: with a new
          // address, the saved key would be sent there. Where updates and searches come from stays on the computer too.
          if (remote && (['updateFeed', 'searxngUrl', 'autoUpdate'].some((k) => b[k] !== undefined) || Object.entries((b.profiles ?? {}) as Record<string, any>).some(([n, pr]) => !g.profiles[n] || !pr || Object.keys(pr).some((k) => k !== 'model'))))
            return json(res, 403, { error: 'Only the CruzCode app on this computer can change connections and where updates come from.' });
          if (b.profiles) {
            for (const [n, pr] of Object.entries(b.profiles as Record<string, any>)) {
              changed.add(n);
              if (pr === null) {
                if (g.profiles[n]) trashed.push(trashConnection(n, g.profiles[n]).id);
                delete g.profiles[n];
                conn.delete(n);
                continue;
              }
              const old = g.profiles[n];
              const next: Profile = { ...(old ?? {}), ...pr };
              if (next.cloud) {
                const svc = cloudService(next.cloud);
                if (!svc) return json(res, 400, { error: `Unknown cloud service: ${next.cloud}` });
                if (!next.cloudAgreed) return json(res, 400, { error: `Agree that ${svc.company}'s rules apply before connecting ${svc.name}.` });
                next.type = 'openai';
                next.url = svc.url;
              }
              if (typeof pr.apiKey === 'string' && pr.apiKey.startsWith('••••')) next.apiKey = old?.apiKey;
              if (pr.headers && typeof pr.headers === 'object') next.headers = Object.fromEntries(Object.entries(pr.headers as Record<string, string>).map(([k, v]) => [k, v === '••••' ? (old?.headers?.[k] ?? '') : v]));
              for (const k of Object.keys(next) as (keyof Profile)[]) if (next[k] === '' || next[k] === null) delete next[k];
              g.profiles[n] = next;
            }
            if (!g.profiles[g.activeProfile]) g.activeProfile = Object.keys(g.profiles)[0] ?? '';
          }
          if (typeof b.activeProfile === 'string' && g.profiles[b.activeProfile]) {
            g.activeProfile = b.activeProfile;
            start.chosen();
          }
          for (const k of ['systemPrompt', 'appendSystemPrompt', 'searxngUrl', 'aboutMe'] as const)
            if (typeof b[k] === 'string') {
              if (b[k].trim()) (g as any)[k] = b[k];
              else delete (g as any)[k];
            }
          if (typeof b.webFetch === 'boolean') g.webFetch = b.webFetch;
          if (typeof b.tourNews === 'string' && /^[\d.]{1,20}$/.test(b.tourNews)) g.tourNews = b.tourNews;
          for (const k of ['autoRoute', 'tiinyAutoLoad', 'directMode', 'crossChat', 'autoValidate', 'runCheck', 'designCheck', 'learnActivity', 'tourDone'] as const) if (typeof b[k] === 'boolean') g[k] = b[k];
          if (b.routePrefs && typeof b.routePrefs === 'object') {
            const prefs: Record<string, string> = {};
            for (const k of ['code', 'vision', 'reasoning', 'long', 'chat']) if (typeof b.routePrefs[k] === 'string' && b.routePrefs[k]) prefs[k] = b.routePrefs[k];
            g.routePrefs = prefs;
          }
          if (typeof b.updateFeed === 'string') {
            const f = b.updateFeed.trim();
            if (f && !/^https?:\/\/\S+$/i.test(f)) return json(res, 400, { error: 'The update feed must be an http(s) address of a latest.json' });
            if (f) g.updateFeed = f;
            else delete g.updateFeed;
          }
          if (typeof b.autoUpdate === 'boolean') g.autoUpdate = b.autoUpdate;
          if (b.team && typeof b.team === 'object') {
            const t = { ...(g.team ?? {}) };
            if (b.team.mode === 'auto' || b.team.mode === 'off') t.mode = b.team.mode;
            if (b.team.maxAgents !== undefined) t.maxAgents = Math.min(6, Math.max(2, Math.round(Number(b.team.maxAgents)) || 3));
            if (typeof b.team.worker === 'string') {
              const w = b.team.worker.trim();
              if (w === 'same' || w === 'auto' || /^[^/\s]+\/\S+$/.test(w)) t.worker = w;
              else return json(res, 400, { error: 'Team workers must be same, auto, or connection/model' });
            }
            g.team = t;
          }
          if (b.assist && typeof b.assist === 'object') {
            const a = { ...(g.assist ?? {}) };
            if (typeof b.assist.enabled === 'boolean') a.enabled = b.assist.enabled;
            if (typeof b.assist.planner === 'string') {
              const pl = b.assist.planner.trim();
              if (pl === 'off' || pl === 'auto' || /^[^/\s]+\/\S+$/.test(pl)) a.planner = pl;
              else return json(res, 400, { error: 'Planner must be off, auto, or connection/model' });
            }
            g.assist = a;
          }
          if (b.parallelPerServer !== undefined) {
            const n = Math.round(Number(b.parallelPerServer));
            if (n >= 1 && n <= 8) g.parallelPerServer = n;
            else delete g.parallelPerServer;
          }
          if (['duckduckgo', 'searxng', 'off'].includes(b.webSearch)) g.webSearch = b.webSearch;
          if (['default', 'acceptEdits', 'plan', 'yolo'].includes(b.permissionMode) && !(b.permissionMode === 'yolo' && rules().noAutoApprove)) g.permissionMode = b.permissionMode;
          if (b.checkpointDays !== undefined) {
            const d = Math.round(Number(b.checkpointDays));
            if (Number.isFinite(d) && d >= 0 && d <= 3650) g.checkpointDays = d;
          }
          saveGlobalConfig(g);
          providers.clear();
          for (const [id, a] of agents) if (!runs.has(id)) a.key = '';
          pushState();
          for (const n of changed) if (g.profiles[n]) checkSoon(n);
          if (changed.size) tiiny.devicesChanged();
          return json(res, 200, { ok: true, trashed });
        }
        case 'POST /api/connect': {
          // try an endpoint before saving it: returns its models to choose from
          const b = await readBody(req);
          let key = b.apiKey as string | undefined;
          const type: Profile['type'] = ['tiiny', 'ollama'].includes(b.type) ? b.type : 'openai';
          if (key?.startsWith('••••')) {
            // the saved key only goes back to the server it was saved for, never to a new address
            const saved = globalCfg().profiles[b.name];
            const same = saved && (b.cloud ? saved.cloud === b.cloud : saved.type === type && endpointOf(saved).baseUrl === endpointOf({ type, url: String(b.url ?? '') }).baseUrl);
            key = same ? saved.apiKey : undefined;
            if (!same) return json(res, 200, { ok: false, error: 'The address changed, so enter the API key again (the saved key only goes to the server it was saved for).' });
          }
          const svc = b.cloud ? cloudService(String(b.cloud)) : undefined;
          if (b.cloud && !svc) return json(res, 200, { ok: false, error: `Unknown cloud service: ${b.cloud}` });
          if (svc && rules().noCloud) return json(res, 200, { ok: false, error: 'An admin turned off cloud AI services in this app.' });
          if (svc && !b.agreed) return json(res, 200, { ok: false, error: `Agree that ${svc.company}'s rules apply first. Nothing is sent to ${svc.company} until you do.` });
          if (svc && !key) return json(res, 200, { ok: false, error: `Enter your ${svc.company} API key. Get one at ${svc.keyUrl}` });
          const prof: Profile = svc ? { type: 'openai', url: svc.url, apiKey: key, cloud: svc.id } : { type, url: String(b.url ?? ''), apiKey: key || undefined };
          const prov = new Provider(prof);
          try {
            return json(res, 200, { ok: true, models: await prov.listModels(), baseUrl: prov.baseUrl });
          } catch (e: any) {
            return json(res, 200, { ok: false, error: friendlyConn(e, prof), baseUrl: prov.baseUrl });
          }
        }
        case 'POST /api/refresh': {
          const b = await readBody(req);
          await checkConnection(String(b.profile ?? activeNow()));
          return json(res, 200, { ok: true });
        }
        case 'GET /api/cloud-services':
          return json(res, 200, { services: CLOUD_SERVICES.map(({ id, name, company, keyUrl, suggested }) => ({ id, name, company, keyUrl, suggested })) });
        case 'GET /api/discover': {
          // first run: look for Ollama on this Mac and TiinyOS's local proxy
          const probe = async (type: Profile['type'], u: string) => {
            try {
              const models = await new Provider({ type, url: u }).listModels();
              return { type, url: u, models: models.length, ok: true };
            } catch {
              return { type, url: u, ok: false, models: 0 };
            }
          };
          // the Tiiny Pocket comes first: new installs look for it before anything else
          const [t, o] = await Promise.all([lookForTiiny(), probe('ollama', ollamaDefault())]);
          return json(res, 200, { found: [{ type: 'tiiny', url: tiinyAddress(), ...t }, o].filter((f) => f.ok), tiiny: t.ok });
        }
        case 'POST /api/pick-folder': {
          const b = await readBody(req);
          if (IN_DOCKER()) return json(res, 200, { path: null, browse: store.PROJECTS_DIR });
          return json(res, 200, { path: await pickFolder(String(b.prompt ?? 'Choose a folder for CruzCode')) });
        }
        case 'GET /api/dirs': {
          // Docker: the in-window folder picker lists folders under the shared projects folder, and nowhere else
          if (!IN_DOCKER()) return json(res, 404, { error: 'not found' });
          const top = path.resolve(store.PROJECTS_DIR);
          const want = path.resolve(top, String(url.searchParams.get('path') ?? '.'));
          if (want !== top && !want.startsWith(top + path.sep)) return json(res, 400, { error: 'Only folders in the shared projects folder can be used.' });
          try {
            const dirs = fs.readdirSync(want, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort((a, b) => a.localeCompare(b));
            return json(res, 200, { path: want, top, dirs });
          } catch (e: any) {
            return json(res, 400, { error: e.code === 'ENOENT' ? 'That folder no longer exists.' : e.message });
          }
        }
        case 'POST /api/mkdir': {
          if (!IN_DOCKER()) return json(res, 404, { error: 'not found' });
          const b = await readBody(req);
          const top = path.resolve(store.PROJECTS_DIR);
          const name = String(b.name ?? '').trim();
          const parent = path.resolve(top, String(b.parent ?? '.'));
          if (!name || /[\\/\0]/.test(name) || name === '.' || name === '..' || (parent !== top && !parent.startsWith(top + path.sep))) return json(res, 400, { error: 'Pick a simple folder name.' });
          fs.mkdirSync(path.join(parent, name), { recursive: true });
          return json(res, 200, { path: path.join(parent, name) });
        }
        case 'POST /api/save-file': {
          // generated content saved where the user chooses (artifacts, exports, zips)
          const b = await readBody(req);
          const dest = await pickSavePath(String(b.name ?? 'cruz-export.txt'));
          if (!dest) return json(res, 200, { cancelled: true });
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, b.base64 !== undefined ? Buffer.from(String(b.base64), 'base64') : String(b.text ?? ''));
          return json(res, 200, { path: dest });
        }
        case 'POST /api/project-folder': {
          const b = await readBody(req).catch(() => ({}));
          return json(res, 200, { folder: makeProjectFolder(String(b.name ?? 'project')) });
        }
        case 'POST /api/write-project': {
          // a "project" artifact becomes a real folder (~/CruzCode Projects/<name>, or one the user picked)
          const b = await readBody(req);
          const safe = String(b.name ?? 'project').replace(/[^\w .-]+/g, '-').replace(/^[.\s]+/, '').trim().slice(0, 80) || 'project';
          let root = b.folder ? path.resolve(expandHome(String(b.folder))) : path.join(store.PROJECTS_DIR, safe);
          if (!b.folder && !b.overwrite) for (let i = 2; fs.existsSync(root); i++) root = path.join(store.PROJECTS_DIR, `${safe}-${i}`);
          fs.mkdirSync(root, { recursive: true });
          const written: string[] = [];
          for (const f of b.files ?? []) {
            const abs = inside(root, String(f.path).replace(/^\/+/, ''));
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, String(f.content ?? ''));
            if (/\.(sh|command)$/.test(abs) || String(f.content ?? '').startsWith('#!')) fs.chmodSync(abs, 0o755);
            written.push(path.relative(root, abs));
          }
          return json(res, 200, { folder: root, files: written });
        }
        case 'POST /api/open': {
          const b = await readBody(req);
          const target = String(b.target ?? '');
          if (b.kind === 'url') {
            if (!/^(https?:\/\/|mailto:)/i.test(target)) return json(res, 400, { error: 'Only web links can be opened' });
            openWith('url', target);
          } else {
            const t = expandHome(target);
            if (!fs.existsSync(t)) return json(res, 404, { error: 'Not found' });
            openWith(b.kind === 'reveal' ? 'reveal' : b.kind === 'terminal' ? 'terminal' : b.kind === 'vscode' ? 'vscode' : 'open', t);
          }
          return json(res, 200, { ok: true });
        }
        case 'GET /api/build-log':
          return json(res, 200, readLog(folderOf(url.searchParams.get('conv'), url.searchParams.get('project'))));
        case 'GET /api/fs/tree': {
          const root = folderOf(url.searchParams.get('conv'), url.searchParams.get('project'));
          return json(res, 200, { root, files: tree(root) });
        }
        case 'GET /api/fs/read': {
          const root = folderOf(url.searchParams.get('conv'), url.searchParams.get('project'));
          const file = inside(root, url.searchParams.get('path') ?? '');
          const st = fs.statSync(file);
          if (st.size > 2_000_000) return json(res, 200, { tooLarge: true, size: st.size });
          const buf = fs.readFileSync(file);
          if (buf.subarray(0, 8000).includes(0)) return json(res, 200, { binary: true, size: st.size });
          return json(res, 200, { content: buf.toString('utf8'), size: st.size });
        }
        case 'GET /api/package/detect': {
          const root = folderOf(url.searchParams.get('conv'));
          const target = url.searchParams.get('target') === 'windows' ? 'windows' : url.searchParams.get('target') === 'mac' ? 'mac' : defaultTarget();
          return json(res, 200, { detection: detect(root, target), folder: root });
        }
        case 'POST /api/package/scaffold': {
          const b = await readBody(req);
          const root = folderOf(String(b.conv));
          const target = b.target === 'windows' || b.target === 'mac' ? b.target : defaultTarget();
          return json(res, 200, target === 'windows' ? scaffoldWindows(root, { name: b.name, bundleId: b.bundleId, version: b.version }) : scaffold(root, { name: b.name, bundleId: b.bundleId, version: b.version, route: b.route }));
        }
        case 'GET /api/github': {
          return json(res, 200, { github: githubPublic(), ghCli: !!G.ghCliToken(), ghInstalled: G.ghInstalled(), git: G.gitAvailable(), platform: process.platform });
        }
        case 'POST /api/github/install': {
          // opens a visible Terminal / PowerShell window with the install steps; Settings re-checks until it's there
          const b = await readBody(req);
          const tool = b.tool === 'git' || b.tool === 'gh' || b.tool === 'gh-login' ? b.tool : null;
          if (!tool) return json(res, 400, { error: 'Unknown tool' });
          const r = openInstaller(tool, path.join(HOME, 'tmp'));
          log('info', `opened the ${tool} installer in a terminal`);
          return json(res, 200, { ok: true, file: r.file });
        }
        case 'POST /api/github/connect': {
          const b = await readBody(req);
          const token = b.useGhCli ? G.ghCliToken() : String(b.token ?? '').trim();
          if (!token) throw new Error(b.useGhCli ? 'The GitHub CLI is not signed in. Run: gh auth login' : 'Paste a personal access token.');
          const user = await G.githubUser(token);
          const g = globalCfg();
          g.github = user;
          saveGlobalConfig(g);
          pushState();
          return json(res, 200, { github: githubPublic() });
        }
        case 'POST /api/github/disconnect': {
          const g = globalCfg();
          delete g.github;
          saveGlobalConfig(g);
          pushState();
          return json(res, 200, { ok: true });
        }
        case 'GET /api/github/repos': {
          const t = globalCfg().github?.token;
          if (!t) throw new Error('Connect GitHub first.');
          return json(res, 200, { repos: await G.githubRepos(t, url.searchParams.get('q') ?? '') });
        }
        // Managing repositories on GitHub (Settings → GitHub)
        case 'GET /api/github/owners': {
          const gh = globalCfg().github;
          if (!gh?.token) throw new Error('Connect GitHub first.');
          return json(res, 200, { owners: await G.githubOwners(gh.token, gh.login ?? '') });
        }
        case 'GET /api/github/branches': {
          const t = globalCfg().github?.token;
          if (!t) throw new Error('Connect GitHub first.');
          return json(res, 200, { branches: await G.githubBranches(t, url.searchParams.get('repo') ?? '') });
        }
        case 'POST /api/github/repos/create': {
          const gh = globalCfg().github;
          if (!gh?.token) throw new Error('Connect GitHub first.');
          const b = await readBody(req);
          const repo = await G.githubCreateRepo(gh.token, { name: String(b.name ?? ''), private: b.private !== false, description: b.description ? String(b.description) : '', owner: b.owner ? String(b.owner) : undefined, login: gh.login, readme: !!b.readme, gitignore: b.gitignore ? String(b.gitignore) : undefined, license: b.license ? String(b.license) : undefined });
          return json(res, 200, { repo });
        }
        case 'POST /api/github/repos/update': {
          const t = globalCfg().github?.token;
          if (!t) throw new Error('Connect GitHub first.');
          const b = await readBody(req);
          const ch: any = {};
          for (const k of ['name', 'description', 'homepage', 'defaultBranch'] as const) if (typeof b[k] === 'string') ch[k] = b[k];
          for (const k of ['private', 'archived'] as const) if (typeof b[k] === 'boolean') ch[k] = b[k];
          return json(res, 200, { repo: await G.githubUpdateRepo(t, String(b.repo ?? ''), ch) });
        }
        case 'POST /api/github/repos/delete': {
          const t = globalCfg().github?.token;
          if (!t) throw new Error('Connect GitHub first.');
          const b = await readBody(req);
          const r = await G.githubDeleteRepo(t, String(b.repo ?? ''), String(b.confirm ?? ''), b.backup === false ? null : path.join(store.DATA_DIR, 'repo-backups'));
          log('info', `deleted GitHub repository ${r.deleted}${r.backup ? ` (backup: ${r.backup})` : ' (no backup)'}`);
          return json(res, 200, r);
        }
        case 'POST /api/github/create-repo': {
          // create a GitHub repository and connect the project folder to it (origin), then push
          const b = await readBody(req);
          const t = globalCfg().github?.token;
          if (!t) throw new Error('Connect GitHub first.');
          const root = folderOf(String(b.conv));
          const st = await G.status(root);
          if (!st.repo) await G.action(root, 'init', {});
          const repo = await G.githubCreateRepo(t, { name: b.name || path.basename(root), private: b.private !== false, description: b.description });
          await G.action(root, 'remote-add', { name: 'origin', url: repo.url });
          let pushed = false;
          let note = '';
          const st2 = await G.status(root);
          if (!st2.lastCommit) {
            await G.action(root, 'commit', { message: 'Initial commit', all: true }).catch((e) => (note = e.message));
          }
          try {
            await G.action(root, 'push', {}, t);
            pushed = true;
          } catch (e: any) {
            note = e.message;
          }
          return json(res, 200, { repo, pushed, note });
        }
        case 'POST /api/git/clone': {
          const b = await readBody(req);
          const name = String(b.name || String(b.url).split('/').pop() || 'repo').replace(/\.git$/, '').replace(/[^\w.-]+/g, '-');
          const dest = b.dest ? expandHome(String(b.dest)) : path.join(store.PROJECTS_DIR, name);
          await G.clone(String(b.url), dest, globalCfg().github?.token);
          return json(res, 200, { folder: dest });
        }
        case 'POST /api/diagnostics': {
          const dest = await pickSavePath(`CruzCode-diagnostics-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`);
          if (!dest) return json(res, 200, { cancelled: true });
          fs.writeFileSync(dest, diagnostics());
          log('info', `diagnostics exported to ${dest}`);
          return json(res, 200, { path: dest });
        }
        case 'POST /api/auto-approve': {
          // {agree: N}: the user ticked the box under notice N (only the current wording counts).
          // {off: true}: they declined: Auto-approve off everywhere it was chosen, back to asking first.
          const b = await readBody(req);
          const g = globalCfg();
          if (rules().noAutoApprove && b.off !== true) return json(res, 403, { error: 'An admin turned off Auto-approve in this app.' });
          if (b.agree !== undefined) {
            if (remote) return json(res, 403, { error: 'Agree to Auto-approve in the CruzCode app on the computer.' });
            if (b.agree !== AUTO_APPROVE_NOTICE) return json(res, 409, { error: 'The Auto-approve notice has changed. Read it again before agreeing.' });
            g.autoApproveAgreed = AUTO_APPROVE_NOTICE;
            saveGlobalConfig(g);
            // chats already set to Auto-approve (held back until now) work unattended from their next step
            for (const [id, a] of agents) if (store.getConversation(id)?.permissionMode === 'yolo' && store.getConversation(id)?.mode === 'project') a.agent.mode = 'yolo';
            log('info', `Auto-approve notice ${AUTO_APPROVE_NOTICE} agreed to`);
          } else if (b.off === true) {
            stopAutoApprove();
            log('info', 'Auto-approve turned off everywhere (notice declined)');
          } else return json(res, 400, { error: 'Send agree or off' });
          pushState();
          return json(res, 200, { ok: true });
        }
        case 'GET /api/model-check': {
          const key = new URL(req.url ?? '', 'http://x').searchParams.get('key') ?? '';
          return json(res, 200, { result: globalCfg().modelChecks?.[key] ?? null, running: modelChecking.has(key) });
        }
        case 'POST /api/model-check': {
          const b = await readBody(req);
          const name = String(b.profile ?? '');
          if (!globalCfg().profiles[name] || !b.model) return json(res, 400, { error: 'Pick a connection and a model' });
          void startModelCheck(name, String(b.model));
          return json(res, 200, { started: true });
        }
        case 'POST /api/feedback': {
          const url = process.env.CRUZ_FEEDBACK_URL || (FEEDBACK_FORM ? `https://formspree.io/f/${FEEDBACK_FORM}` : '');
          if (!url) return json(res, 503, { error: 'Feedback is turned off for now.' });
          const fb = await readBody(req);
          const bad = feedbackProblem(fb);
          if (bad) return json(res, 400, { error: bad });
          try {
            await sendFeedback(fb, { app: 'CruzCode', version: VERSION, url });
          } catch (e: any) {
            log('warn', `feedback wasn't sent: ${e?.message ?? e}`);
            return json(res, 502, { error: e?.message ?? String(e) });
          }
          log('info', 'feedback sent');
          return json(res, 200, { ok: true });
        }
        // admin mode: the password first; the key it gives comes with every request of that window
        case 'POST /api/admin/unlock':
          try {
            return json(res, 200, { key: await unlock(String((await readBody(req)).password ?? '')) });
          } catch (e: any) {
            return json(res, 401, { error: e?.message ?? String(e) });
          }
        case 'POST /api/admin/lock':
          if (isAdmin) lock();
          return json(res, 200, { ok: true });
        case 'GET /api/admin':
        case 'POST /api/admin/texts':
        case 'POST /api/admin/reset':
        case 'POST /api/admin/password':
        case 'POST /api/admin/rules': {
          if (!isAdmin) return json(res, 403, { error: 'Admin mode is off. Turn it on in Settings → Admin first.' });
          try {
            const ab = req.method === 'POST' ? await readBody(req) : {};
            let trashed: string | undefined;
            if (p === '/api/admin/texts') changeTexts(ab.set);
            else if (p === '/api/admin/reset') trashed = resetTexts()?.id;
            else if (p === '/api/admin/password') await changePassword(String(ab.current ?? ''), String(ab.next ?? ''));
            else if (p === '/api/admin/rules') {
              const was = rules();
              const now = setRules(ab.rules);
              if (now.noAutoApprove && !was.noAutoApprove) stopAutoApprove();
              // cloud models leave the lists, or come back
              if (!!now.noCloud !== !!was.noCloud) for (const [n, pr] of Object.entries(globalCfg().profiles)) if (pr.cloud) checkSoon(n);
            }
            if (req.method === 'POST') pushState();
            return json(res, 200, { ...adminView(), texts: texts(), rules: rules(), trashed });
          } catch (e: any) {
            return json(res, 400, { error: e?.message ?? String(e) });
          }
        }
        case 'GET /api/report-summary':
          return json(res, 200, { text: reportSummary(), version: VERSION, platform: process.platform });
        case 'GET /api/update':
          try {
            return json(res, 200, await checkForUpdate());
          } catch (e: any) {
            const msg = e?.message ?? String(e);
            // CruzCode's own releases with nothing published yet: you have the latest there is
            if (updateFeed() === DEFAULT_UPDATE_FEED && /No release has been published yet|answered 404/.test(msg)) return json(res, 200, { configured: true, update: null, current: VERSION });
            return json(res, 200, { configured: true, error: msg, current: VERSION });
          }
        case 'POST /api/update/install': {
          if (!viaHost()) return json(res, 400, { error: 'Updates are installed by the CruzCode app.' });
          if (runs.size) return json(res, 409, { error: 'Wait for the running replies to finish (or stop them) before updating.' });
          // a safety copy of your data first (updates don't touch it, but nothing is left to chance)
          const ub = await readBody(req);
          if (!ub.withoutBackup) {
            try {
              const b = makeBackup('update', VERSION);
              log('info', `safety copy before updating: ${b.id} (${b.files} files)`);
            } catch (e: any) {
              log('error', `safety copy before updating failed: ${e?.message ?? e}`);
              return json(res, 500, { error: `CruzCode couldn't make a safety copy of your data first (${e?.message ?? e}), so it didn't update.`, backupFailed: true });
            }
          }
          log('info', 'installing update');
          const r = await hostRequest({ kind: 'installUpdate', url: `http://127.0.0.1:${port}/u/${updateToken}/latest.json` });
          if (r?.error) return json(res, 500, { error: r.error });
          broadcast({ type: 'update_installed', update: r?.update ?? null });
          return json(res, 200, { installed: !!r?.installed, update: r?.update ?? null });
        }
        // sidebar categories for projects and for chats: add, rename, move, remove (what's in one is never deleted)
        case 'POST /api/categories': {
          const b = await readBody(req);
          const kind = b.kind === 'projects' ? 'projects' : b.kind === 'chats' ? 'chats' : null;
          if (!kind) return json(res, 400, { error: 'Say whether it is for projects or chats.' });
          try {
            let out: any = {};
            if (b.remove) out = { moved: store.removeCategory(kind, String(b.id)) };
            else if (b.id && b.to !== undefined) store.moveCategory(kind, String(b.id), Number(b.to));
            else if (b.id) out = { category: store.renameCategory(kind, String(b.id), b.name) };
            else out = { category: store.addCategory(kind, b.name) };
            pushState();
            return json(res, 200, out);
          } catch (e: any) {
            return json(res, 400, { error: e.message });
          }
        }
        // safety copies of your data (backup.ts): made before every update, or now; restoring restarts CruzCode
        case 'GET /api/backups':
          return json(res, 200, { backups: listBackups() });
        case 'POST /api/backups': {
          try {
            return json(res, 200, { backup: makeBackup('manual', VERSION) });
          } catch (e: any) {
            return json(res, 500, { error: `Couldn't make the copy: ${e?.message ?? e}` });
          }
        }
        case 'POST /api/backups/restore': {
          if (remote) return json(res, 403, { error: 'Only the CruzCode app on this computer can do that.' });
          if (runs.size) return json(res, 409, { error: 'Wait for the running replies to finish (or stop them) first.' });
          const b = await readBody(req);
          try {
            const r = keepingAdmin(() => restoreBackup(String(b.id ?? ''), VERSION));
            reloadTexts();
            log('info', `restored backup ${r.restored.id} (saved ${r.before.id} first)`);
            // read everything again from what was put back; the app also restarts, to be sure nothing old is kept
            store.reloadFromDisk();
            bots.reload();
            pushState();
            json(res, 200, { restored: r.restored, before: r.before, restarting: viaHost() });
            if (viaHost()) setTimeout(() => void hostRequest({ kind: 'relaunch' }).catch(() => {}), 600);
            return;
          } catch (e: any) {
            return json(res, 400, { error: e?.message ?? String(e) });
          }
        }
        case 'GET /api/skills': {
          const root = skillRoot(url);
          return json(res, 200, { skills: listSkills(root, globalCfg().disabledSkills ?? []).map(({ file, dir, ...s }) => ({ ...s, dir })) });
        }
        case 'GET /api/skills/get': {
          try {
            const root = skillRoot(url);
            const r = readSkill(String(url.searchParams.get('name') ?? ''), root);
            return json(res, 200, { text: r.text, source: r.entry.source, dir: r.entry.dir });
          } catch (e: any) {
            return json(res, 404, { error: e.message });
          }
        }
        // Skill recommendations, learned from your activity (kept on this computer)
        case 'GET /api/skills/suggestions': {
          const g = globalCfg();
          const enabled = g.learnActivity !== false;
          const mine = listSkills(null);
          const all = listSkills(null).map((x) => ({ name: x.name, description: x.description }));
          return json(res, 200, {
            enabled,
            requests: activityCount(),
            recommended: enabled ? recommendSkills(mine.map((x) => x.name)).map(({ skill, ...r }) => r) : [],
            learned: enabled ? learnedSuggestions(all) : [],
          });
        }
        case 'POST /api/skills/suggestions/accept': {
          const b = await readBody(req);
          const id = String(b.id ?? '');
          if (id.startsWith('catalog:')) {
            const s = SKILL_CATALOG.find((x) => `catalog:${x.name}` === id);
            if (!s) return json(res, 404, { error: 'That suggestion is gone.' });
            return json(res, 200, { skill: createSkill(s.name, s.description, s.body) });
          }
          const l = learnedSuggestions(listSkills(null).map((x) => ({ name: x.name, description: x.description })), { limit: 50 }).find((x) => x.id === id);
          if (!l) return json(res, 404, { error: 'That suggestion is gone.' });
          // a first draft for you to edit: written by a connected model when there is one
          let draft = draftFromExamples(l);
          const prov = anyChatModel();
          if (prov) {
            try {
              const r = await prov.structured(
                [
                  { role: 'system', content: 'You write skills for an AI assistant. A skill has a short kebab-case name, a description that says exactly when to use it (the assistant reads it to decide), and numbered, concrete instructions (5-8 steps) for doing that kind of task well. Reply with JSON only.' },
                  { role: 'user', content: `The user keeps making requests like these:\n${l.examples.map((e) => `- ${e}`).join('\n')}\n\nWrite a skill that captures how to handle this kind of request.` },
                ],
                { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, body: { type: 'string' } }, required: ['name', 'description', 'body'] },
                { maxTokens: 1500, signal: AbortSignal.timeout(180_000) },
              );
              const v = r.value;
              if (v && typeof v.name === 'string' && typeof v.description === 'string' && typeof v.body === 'string' && v.body.trim()) draft = { name: v.name.trim().slice(0, 60), description: v.description.trim(), body: v.body.trim() };
            } catch (e: any) {
              log('warn', 'skill draft', e?.message ?? e);
            }
          }
          return json(res, 200, { draft, written: draft.body !== draftFromExamples(l).body });
        }
        case 'POST /api/skills/suggestions/dismiss': {
          const b = await readBody(req);
          dismissSuggestion(String(b.id ?? ''));
          return json(res, 200, { ok: true });
        }
        case 'POST /api/skills/suggestions/forget':
          forgetActivity();
          return json(res, 200, { ok: true });
        case 'POST /api/skills/install-url': {
          // a GitHub link: one skill installs; several come back as choices, and the app sends the picks
          const b = await readBody(req);
          try {
            const r = await installSkillFromGitHub(String(b.url ?? ''), { token: globalCfg().github?.token, pick: Array.isArray(b.pick) ? b.pick.map(String) : undefined });
            return json(res, 200, r);
          } catch (e: any) {
            return json(res, 400, { error: e.message });
          }
        }
        case 'POST /api/skills/create':
        case 'POST /api/skills/install':
        case 'POST /api/skills/update':
        case 'POST /api/skills/delete':
        case 'POST /api/skills/toggle': {
          const b = await readBody(req);
          try {
            let skill: any = null;
            let trashed: string | undefined;
            if (route === 'POST /api/skills/create') skill = createSkill(String(b.name ?? ''), String(b.description ?? ''), String(b.body ?? ''));
            else if (route === 'POST /api/skills/install') {
              if (typeof b.data === 'string') {
                const all = installSkillFiles(String(b.fileName ?? 'skill.zip'), Buffer.from(b.data, 'base64'));
                skill = all[0];
                if (all.length > 1) skill = { ...skill, name: all.map((x) => x.name).join('”, “') };
              }
              else if (typeof b.folder === 'string') skill = installSkillFolder(b.folder);
              else {
                const dir = await pickFolder('Choose a skill folder (it has a SKILL.md)');
                if (!dir) return json(res, 200, { cancelled: true });
                skill = installSkillFolder(dir);
              }
            } else if (route === 'POST /api/skills/update') skill = updateSkill(String(b.name ?? ''), String(b.text ?? ''));
            else if (route === 'POST /api/skills/delete') trashed = deleteSkill(String(b.name ?? '')).id;
            else {
              const g = globalCfg();
              const off = new Set(g.disabledSkills ?? []);
              if (b.enabled) off.delete(String(b.name));
              else off.add(String(b.name));
              g.disabledSkills = [...off];
              saveGlobalConfig(g);
            }
            for (const [id, a] of agents) if (!runs.has(id)) a.key = '';
            return json(res, 200, { ok: true, trashed, skill: skill && { name: skill.name, description: skill.description, source: skill.source } });
          } catch (e: any) {
            return json(res, 400, { error: e?.message ?? String(e) });
          }
        }
        case 'GET /api/bench':
          return json(res, 200, { tasks: listTasks(), reports: listReports(), running: bench.state });
        case 'GET /api/bench/report': {
          const id = String(url.searchParams.get('id') ?? '');
          if (!/^[\w.-]+$/.test(id)) return json(res, 400, { error: 'bad report id' });
          try {
            return json(res, 200, { report: loadReport(id) });
          } catch {
            return json(res, 404, { error: 'No such report' });
          }
        }
        case 'POST /api/bench/run': {
          const b = await readBody(req);
          if (bench.state) return json(res, 409, { error: 'A benchmark is already running.' });
          const g = globalCfg();
          const profileName = String(b.profile ?? '');
          const profile = g.profiles[profileName];
          const model = String(b.model ?? '');
          if (!profile || !model) return json(res, 400, { error: 'Pick a connected model to test.' });
          const planner = typeof b.planner === 'string' && b.planner ? b.planner : undefined;
          const tasks = Array.isArray(b.tasks) ? b.tasks.map(String) : [];
          const ctrl = new AbortController();
          bench.abort = ctrl;
          bench.state = { profile: profileName, model, planner: planner ?? null, index: 0, of: 0, task: '', results: [] };
          broadcast({ type: 'bench', running: bench.state });
          runBench({
            config: g,
            profileName,
            profile,
            model,
            planner,
            tasks,
            repeat: Math.min(5, Math.max(1, Number(b.repeat) || 1)),
            label: typeof b.label === 'string' ? b.label.slice(0, 80) : undefined,
            signal: ctrl.signal,
            onProgress: (p) => {
              if (!bench.state) return;
              bench.state.index = p.index;
              bench.state.of = p.of;
              bench.state.task = p.type === 'start' ? p.task.title : '';
              if (p.type === 'done') bench.state.results.push(p.result);
              broadcast({ type: 'bench', running: bench.state });
            },
          })
            .then((r) => {
              log('info', `benchmark ${model}: ${r.summary.passed}/${r.summary.total}`);
              broadcast({ type: 'bench', running: null, finished: { id: r.id, model, ...r.summary } });
            })
            .catch((e) => broadcast({ type: 'bench', running: null, error: String(e?.message ?? e) }))
            .finally(() => {
              bench.state = null;
              bench.abort = null;
            });
          return json(res, 200, { ok: true });
        }
        case 'POST /api/bench/stop':
          bench.abort?.abort();
          return json(res, 200, { ok: true });
        case 'GET /api/route-stats':
          return json(res, 200, { stats: routeStats() });
        case 'POST /api/route-stats/reset':
          resetRouteStats();
          return json(res, 200, { ok: true });
        case 'GET /api/diagnostics':
          return json(res, 200, { text: diagnostics() });
        case 'POST /api/export-all': {
          const dest = await pickSavePath(`CruzCode-backup-${new Date().toISOString().slice(0, 10)}.zip`);
          if (!dest) return json(res, 200, { cancelled: true });
          const r = zipFolder(store.DATA_DIR, dest);
          return json(res, r.ok ? 200 : 500, r.ok ? { path: dest } : { error: r.error });
        }
        default:
          return json(res, 404, { error: 'not found' });
      }
    } catch (e: any) {
      return json(res, e instanceof SyntaxError ? 400 : 500, { error: e instanceof SyntaxError ? `Bad request: ${e.message}` : (e?.message ?? String(e)) });
    }
  }

  /** A file added to a project's or bot's knowledge. */
  const addKnowledgeFile = (owner: string, b: any) => {
    const data = Buffer.from(String(b.data ?? ''), 'base64');
    const name = String(b.name ?? 'file').slice(0, 200);
    const text = extractText(name, classify(name, String(b.mime ?? ''), data), data);
    if (!text) throw new Error(`CruzCode can't read text from ${name}. Add text, code, Markdown, PDF or Word files.`);
    const k = store.addKnowledge(owner, name, text, data.length);
    pushState();
    return { knowledge: k };
  };

  // /api/conversations/:id[/action] and /api/projects/:id[/action[/sub]]
  async function entityRoute(req: http.IncomingMessage, res: http.ServerResponse, kind: string, id: string, action?: string, sub?: string, remote = false) {
    if (kind === 'conversations') {
      const c = store.getConversation(id);
      if (!c) return json(res, 404, { error: 'No such conversation' });
      if (req.method === 'GET' && !action) return json(res, 200, { conv: c, contextPct: contextPct(c) });
      if (action === 'checkpoints') {
        // the checkpoints of this chat's project folder (shared by every chat working in it)
        const root = c.mode === 'project' && c.folder && fs.existsSync(c.folder) && path.resolve(c.folder) !== path.resolve(os.homedir()) ? c.folder : null;
        if (!root) return json(res, 200, { folder: null, checkpoints: [] });
        if (req.method === 'GET' && !sub) return json(res, 200, { folder: root, keepDays: keepDays(), checkpoints: listCheckpoints(root) });
        const b = req.method === 'POST' ? await readBody(req) : {};
        const target = String(b.id ?? new URL(req.url ?? '', 'http://x').searchParams.get('id') ?? '');
        if (req.method === 'GET' && sub === 'plan') {
          try {
            return json(res, 200, await planRestore(root, target));
          } catch (e: any) {
            return json(res, 400, { error: e?.message ?? String(e) });
          }
        }
        if (req.method === 'POST' && sub === 'restore') {
          // never while a reply is changing the same folder
          const busy = [...runs.values()].some((r) => {
            const rc = store.getConversation(r.convId);
            return rc?.folder && path.resolve(rc.folder) === path.resolve(root);
          });
          if (busy) return json(res, 409, { error: 'A reply is working in this folder. Wait for it to finish, or stop it, before going back.' });
          try {
            const out = await restoreCheckpoint(root, target, { keepDays: keepDays() });
            log('info', `checkpoint: ${root} back to ${target} (${out.written} written, ${out.removed} to Recently Deleted)`);
            // and the conversation too, if asked: back to the reply that made that checkpoint (other branches are kept)
            const cp = listCheckpoints(root).find((x) => x.id === target);
            let rewound = false;
            if (b.rewind && cp?.node && cp.conv === c.id && c.nodes[cp.node]) {
              c.current = cp.node;
              store.saveConversation(c);
              broadcast({ type: 'conv', conv: c });
              rewound = true;
            }
            broadcast({ type: 'checkpoints', folder: root });
            broadcast({ type: 'fs_changed', root });
            pushState();
            return json(res, 200, { ...out, rewound });
          } catch (e: any) {
            return json(res, 400, { error: e?.message ?? String(e) });
          }
        }
        return json(res, 404, { error: 'Unknown checkpoint action' });
      }
      if (req.method === 'POST' && action === 'update') {
        const b = await readBody(req);
        if (b.permissionMode !== undefined && !['default', 'acceptEdits', 'plan', 'yolo'].includes(b.permissionMode)) return json(res, 400, { error: 'Unknown permission mode' });
        if (b.permissionMode === 'yolo' && rules().noAutoApprove) return json(res, 403, { error: 'An admin turned off Auto-approve in this app.' });
        if (b.categoryId && !store.listCategories().chats.some((x) => x.id === b.categoryId)) return json(res, 400, { error: 'That category no longer exists.' });
        for (const k of ['title', 'starred', 'projectId', 'categoryId', 'mode', 'build', 'folder', 'model', 'profile', 'permissionMode', 'webSearch'] as const) if (b[k] !== undefined) (c as any)[k] = b[k];
        store.normalizeConversation(c); // the kind of app only means something in its own mode
        if (b.current && c.nodes[b.current]) c.current = store.deepestLeaf(c, b.current);
        const agent = agents.get(c.id)?.agent;
        if (agent && b.permissionMode && c.mode === 'project') agent.mode = allowedMode(b.permissionMode);
        // Auto-approve switched while a turn runs: start or stop keeping the computer awake now
        const live = runs.get(c.id);
        if (live && b.permissionMode) {
          if (allowedMode(b.permissionMode) === 'yolo' && c.mode === 'project' && !live.letSleep) live.letSleep = keepAwake();
          else if (b.permissionMode !== 'yolo' && live.letSleep) (live.letSleep(), (live.letSleep = undefined));
        }
        store.saveConversation(c, false);
        broadcast({ type: 'conv', conv: c });
        pushState();
        return json(res, 200, { conv: c, contextPct: contextPct(c) });
      }
      if (req.method === 'POST' && action === 'to-code') {
        // Chat → Code mode in one step: a folder of its own if it has none, then (optionally) the last request again
        const b = await readBody(req).catch(() => ({}));
        if (runs.has(id) || starting.has(id)) return json(res, 409, { error: 'CruzCode is still answering in this chat. Stop it first, or wait.' });
        const created = !c.folder || !fs.existsSync(c.folder);
        const proj = store.getProject(c.projectId);
        // a chat in a project works in the project's folder; any other gets a folder of its own
        if (created) c.folder = proj ? projectFolder(proj) : makeProjectFolder(c.title && c.title !== 'New chat' ? c.title : 'project');
        c.mode = 'project';
        store.saveConversation(c, false);
        broadcast({ type: 'conv', conv: c });
        pushState();
        log('info', `conv ${c.id} → Code mode in ${c.folder}${created ? ' (new folder)' : ''}`);
        const last = b.rerun ? lastUserNode(c) : undefined;
        const turn = last ? await send({ conv: c.id, retryOf: last.id, fresh: true }) : null;
        return json(res, 200, { conv: store.getConversation(c.id) ?? c, folder: c.folder, created, turn });
      }
      if (req.method === 'POST' && action === 'delete') {
        if (runs.has(id) || starting.has(id)) return json(res, 409, { error: 'CruzCode is still answering in this chat. Stop it first, or wait.' });
        dropAgent(id);
        if (isBuild(c) && !store.listConversations().some((x) => x.id !== id && x.folder === c.folder)) (stopApp(c.folder), closeData(c.folder));
        const t = store.deleteConversation(id);
        pushState();
        return json(res, 200, { ok: true, trashed: t?.id });
      }
      if (req.method === 'POST' && action === 'export') {
        const b = await readBody(req);
        const md = b.format !== 'json';
        const name = `${c.title.replace(/[^\w .-]+/g, '').trim().slice(0, 60) || 'conversation'}.${md ? 'md' : 'json'}`;
        const dest = await pickSavePath(name);
        if (!dest) return json(res, 200, { cancelled: true });
        fs.writeFileSync(dest, md ? store.conversationMarkdown(c) : JSON.stringify(c, null, 2));
        return json(res, 200, { path: dest });
      }
      return json(res, 404, { error: 'not found' });
    }
    const pr = store.getProject(id);
    if (!pr) return json(res, 404, { error: 'No such project' });
    if (req.method === 'POST' && action === 'update') {
      const pb = await readBody(req);
      if (pb.categoryId && !store.listCategories().projects.some((x) => x.id === pb.categoryId)) return json(res, 400, { error: 'That category no longer exists.' });
      const out = store.updateProject(id, pb);
      pushState();
      return json(res, 200, { project: out });
    }
    if (req.method === 'GET' && action === 'delete-plan') return json(res, 200, { plan: store.projectDeletePlan(id) });
    if (req.method === 'POST' && action === 'delete') {
      const b = await readBody(req).catch(() => ({}));
      if (b.everything && remote) return json(res, 403, { error: 'Deleting a project with its files can only be done in the CruzCode app on the computer.' });
      if (b.everything) {
        // everything that belongs to the project goes: first make sure none of its chats is working
        const chats = store.listConversations().filter((m) => m.projectId === id);
        if (chats.some((m) => runs.has(m.id) || starting.has(m.id))) return json(res, 409, { error: 'A chat in this project is still working. Stop it first, or wait.' });
        for (const m of chats) dropAgent(m.id);
        // their previews and databases hold files in the folders that are about to move
        const folders = new Set(chats.map((m) => m.folder).filter((f): f is string => !!f));
        for (const f of folders) (stopApp(f), closeData(f));
        if (folders.size) await new Promise((ok) => setTimeout(ok, IS_WIN ? 700 : 50));
        const t = store.deleteProjectEverything(id);
        log('info', `project ${id} deleted with everything (${chats.length} chats)`);
        pushState();
        return json(res, 200, { ok: true, trashed: t?.id, everything: true });
      }
      const t = store.deleteProject(id);
      pushState();
      return json(res, 200, { ok: true, trashed: t?.id });
    }
    if (req.method === 'POST' && action === 'knowledge' && !sub) {
      const b = await readBody(req);
      try {
        return json(res, 200, addKnowledgeFile(id, b));
      } catch (e: any) {
        return json(res, 400, { error: e?.message ?? String(e) });
      }
    }
    if (req.method === 'POST' && action === 'knowledge' && sub) {
      const t = store.removeKnowledge(id, sub);
      pushState();
      return json(res, 200, { ok: true, trashed: t?.id });
    }
    if (req.method === 'GET' && action === 'knowledge' && sub) return json(res, 200, { text: store.knowledgeText(id, sub) });
    return json(res, 404, { error: 'not found' });
  }

  // the engine must outlive any one bad turn, request or tool: log stray errors instead of exiting
  process.on('uncaughtException', (e) => console.error(`[cruz] uncaught: ${e?.stack ?? e}`));
  process.on('unhandledRejection', (e: any) => console.error(`[cruz] unhandled rejection: ${e?.stack ?? e}`));
  process.stdout.on('error', () => {}); // the app went away mid-write; stdin's close handles the exit

  await new Promise<void>((resolve, reject) => {
    const listen = (p: number) =>
      server.listen(p, listenHost(), () => {
        server.off('error', retry);
        resolve();
      });
    // The app keeps one address from launch to launch, so the window's saved settings (sidebar, tour, panels)
    // stay with it; if another program has that port, any free one will do.
    const preferred = opts.port ?? Number(process.env.CRUZ_GUI_PORT ?? (process.env.CRUZ_GUI_APP ? appPort() : 0));
    const retry = (e: any) => {
      if (e?.code === 'EADDRINUSE' && preferred !== 0 && !opts.port && !process.env.CRUZ_GUI_PORT) {
        server.once('error', reject);
        listen(0);
      } else reject(e);
    };
    server.once('error', retry);
    listen(preferred);
  });
  server.on('error', (e) => console.error(`[cruz] server: ${e.message}`));
  // erase what has been in Recently Deleted for 7 days: now, then hourly
  startTrashSweeper((n) => log('info', `erased ${n} item${n === 1 ? '' : 's'} held 7 days in Recently Deleted`));
  const guardSweep = () => {
    try {
      sweepGuards();
    } catch {}
  };
  guardSweep();
  setInterval(guardSweep, 6 * 3_600_000).unref?.();
  port = (server.address() as any).port;
  await devices.restart();
  void sync.start(); // the window doesn’t wait for it
  const url = `http://127.0.0.1:${port}/?token=${token}`;
  process.stdout.write(`CRUZ_GUI_URL=${url}\n`);
  if (IN_DOCKER()) {
    const shown = `http://127.0.0.1:${process.env.CRUZ_PUBLISHED_PORT || port}/?token=${token}`;
    process.stdout.write(`\n  CruzCode ${VERSION} is running.\n  Open this address in your browser (keep it private: it is the key to this window):\n\n    ${shown}\n\n  Your projects folder in the container: ${store.PROJECTS_DIR}\n  Ollama on this computer: ${ollamaDefault()}\n\n`);
  }

  if (opts.app) {
    // the app owns this process: it answers dialog requests on stdin, and when stdin closes, we exit
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        hostWaiters.get(msg.id)?.(msg);
        hostWaiters.delete(msg.id);
      } catch {}
    });
    rl.on('close', () => process.exit(0));
  }
  const shutdown = () => {
    for (const id of agents.keys()) dropAgent(id);
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  // check every saved connection in the background, and use the Tiiny Pocket first
  start.run().catch((e) => log('warn', `looking for the Tiiny Pocket failed: ${e?.message ?? e}`));
  // bots answer on Telegram and run on schedule once the connections have had time to be checked
  setTimeout(() => bots.start(), Number(process.env.CRUZ_BOTS_START_MS) || 6_000).unref();
  // in the app: look for a new version at every start (once a window is there to show it), then every 6 hours
  if (viaHost()) {
    setTimeout(() => void autoCheck(), 2_500).unref();
    setInterval(() => void autoCheck(), 6 * 3600_000).unref();
  }
  if (opts.project) {
    const proj = path.resolve(expandHome(opts.project));
    if (fs.existsSync(proj)) store.createConversation({ mode: 'project', folder: proj, title: path.basename(proj), profile: activeNow() });
  }
  if (opts.openBrowser) openWith('url', url);
  return {
    url,
    port,
    close: () => {
      stopPreviews();
      tiiny.close();
      start.stop();
      server.close();
      devices.close();
      sync.close();
    },
  };
}

function friendlyConn(e: any, prof: Profile): string {
  const msg = friendly(e);
  if (prof.type === 'ollama' && /refused/i.test(msg))
    return /127\.0\.0\.1|localhost/.test(prof.url)
      ? 'Ollama is not running on this Mac. Start the Ollama app (or run `ollama serve`) and try again.'
      : `Couldn't reach Ollama at ${prof.url}. On that computer set OLLAMA_HOST=0.0.0.0, restart Ollama, and allow port 11434 through its firewall.`;
  if (prof.type === 'tiiny' && /refused|reached|reaching|doesn't exist|longer than/i.test(msg))
    return `Couldn't reach the Tiiny at ${prof.url}: ${msg} Check that it's on and on the same network, and that TiinyOS is open.`;
  const svc = cloudService(prof.cloud);
  if (svc && (e?.status === 401 || e?.status === 403 || /HTTP 40[13]/.test(msg)))
    return `${svc.company} rejected the API key. ${svc.company} said: "${msg.replace(/^.*?HTTP 40[13]\)?:?\s*/, '') || 'not authorized'}". Check that you copied the whole key, or make a new one at ${svc.keyUrl}`;
  if (svc) return `${svc.company}: ${msg}`;
  return msg;
}
