// The app-building part of the server: everything the preview, Check Application, Data and Publish panels ask for,
// under /api/app/<conversation>/<action>, plus the publishing keys under /api/publish-keys.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as A from './appbuild.ts';
import type { BuildKind } from './appbuild.ts';
import * as B from './backend.ts';
import { takePictures } from './browsershot.ts';
import * as D from './design.ts';
import { canUndo, rememberChoice, setLook, setWords, undoEdit } from './designedit.ts';
import * as S from './storecheck.ts';
import * as H from './hosting.ts';
import { KEY_NAMES, deleteKey, getKey, setKey } from './keys.ts';
import type { KeyName } from './keys.ts';
import { ensureTool, runTool } from './toolchain.ts';
import { askAgain } from './consent.ts';
import { zipFolder } from './platform.ts';
import type { Conversation } from './store.ts';
import { storeAction, checkStoreKey } from './storeapi.ts';

export type Job = { id: number; kind: string; title: string; status: 'running' | 'done' | 'failed'; log: string[]; url?: string; error?: string; note?: string; startedAt: number };
export type BuildDeps = {
  broadcast: (e: any) => void;
  log: (level: 'info' | 'warn' | 'error', text: string) => void;
  pickSavePath: (name: string) => Promise<string | null>;
  /** a turn is changing this folder right now */
  busy: (root: string) => boolean;
};

export const isBuild = (c: Conversation | undefined): c is Conversation & { build: BuildKind; folder: string } => !!c && c.mode === 'project' && (c.build === 'web' || c.build === 'mobile') && !!c.folder;

/** Once the preview runs: the app's data, with its helper files (missing when the check after the reply couldn't run). */
export async function previewData(root: string) {
  if (!B.usesData(root) || A.appState(root).phase !== 'ready') return;
  B.addData(root);
  await B.openData(root);
}

const reports = new Map<string, S.CheckReport>();
export const rememberReport = (root: string, r: S.CheckReport) => reports.set(root, r);

/** One publishing job at a time per project; its log goes to the window as it happens. */
const jobs = new Map<string, { job: Job; stop: AbortController }>();
let jobSeq = 0;
export function startJob(root: string, kind: string, title: string, d: BuildDeps, work: (log: (t: string) => void, signal: AbortSignal) => Promise<{ url?: string; note?: string }>): Job {
  if (jobs.get(root)?.job.status === 'running') throw new Error('Something is already being published for this app. Wait for it, or stop it first.');
  const job: Job = { id: ++jobSeq, kind, title, status: 'running', log: [], startedAt: Date.now() };
  const stop = new AbortController();
  jobs.set(root, { job, stop });
  const tell = () => d.broadcast({ type: 'app_job', root, job });
  tell();
  void work((t) => {
    for (const l of t.split('\n').map((x) => x.trimEnd()).filter(Boolean)) job.log.push(l.slice(0, 500));
    job.log = job.log.slice(-200);
    tell();
  }, stop.signal)
    .then(
      (r) => Object.assign(job, { status: 'done', ...r }),
      (e: any) => Object.assign(job, { status: 'failed', error: stop.signal.aborted ? 'Stopped.' : String(e?.message ?? e) }),
    )
    .then(() => {
      d.log(job.status === 'done' ? 'info' : 'warn', `${title}: ${job.status}${job.error ? ` (${job.error})` : ''}`);
      tell();
    });
  return job;
}

/** A web app's finished files, built fresh. An app with data is attacked by the stranger test first. */
async function buildSite(root: string, kind: BuildKind, log: (t: string) => void, signal: AbortSignal): Promise<string> {
  if (A.needsInstall(root)) {
    const r = await A.installApp(root, log, signal);
    if (!r.ok) throw new Error(`The app's packages couldn't be installed. ${r.output}`);
  }
  const { report, problems } = await S.codeRules(root, kind);
  if (report.findings.some((f) => f.id === 'starter')) throw new Error('The app is still the empty starter. Describe it in the chat first.');
  if (problems) throw new Error(`Fix this first, then publish:\n${problems}`);
  if (B.usesData(root)) {
    log('Trying to get at the data as a stranger…');
    const r = await B.dataCheck(root);
    if (r && !r.ok) throw new Error(`Not published: the data isn't safe or complete yet.\n${r.output}`);
    log('✓ Strangers and other users were kept out.');
  }
  const out = path.join('.cruzapp', 'publish');
  if (kind === 'mobile') {
    // the app itself goes to the stores; this address holds its data service
    const name = (S.readDetails(root).name || 'This app').replace(/[<>&]/g, '');
    fs.mkdirSync(path.join(root, out), { recursive: true });
    fs.writeFileSync(path.join(root, out, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${name}</h1><p>This is the data service of the ${name} app.</p>`);
    return path.join(root, out);
  }
  log('Building the app…');
  const r = await runTool(await ensureTool('node'), [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn'], { cwd: root, signal, timeoutMs: 5 * 60_000 });
  if (!r.ok) throw new Error(`The app doesn't build yet. Ask CruzCode to fix it.\n${r.output.replaceAll(root, '').split('\n').slice(0, 15).join('\n')}`);
  return path.join(root, out);
}

/** The published database itself is asked which rules it follows: the test before publishing only saw a copy. */
async function checkLive(root: string, url: string, ownerKey: string, log: (t: string) => void, signal: AbortSignal): Promise<string | undefined> {
  log('Checking who can see the data in the published app…');
  for (let i = 0; ; i++) {
    const r = await B.liveLeaks(root, url, ownerKey).then((bad) => ({ bad }), (e) => ({ error: String(e?.message ?? e) }));
    if ('bad' in r) {
      if (r.bad.length) throw new Error(`The app is online at ${url}, but its access rules aren't what you chose for: ${r.bad.join(', ')}. Publish again. If this stays, take the app offline on Fly.io until it's fixed.`);
      log('✓ The published app follows your choices.');
      return undefined;
    }
    if (signal.aborted) throw new Error('Stopped');
    if (i >= 20) return `The app is online, but CruzCode couldn’t check its access rules there (${r.error}). Publish again to repeat the check.`;
    await new Promise((ok) => setTimeout(ok, 3000)); // a new address needs a moment
  }
}

/** The published app's address and the owner's password for its data. */
function livePlace(root: string): { url: string; password: string } {
  const p = A.readNotes(root).published?.fly;
  const password = p && getKey(`data-${p.name}`)?.password;
  if (!password) throw new Error('This computer has no login for the published app’s data. Publish the app again to connect it.');
  return { url: p.url, password };
}

function publishApp(root: string, kind: BuildKind, b: any, d: BuildDeps): Job {
  const host = String(b.host) as H.HostKind;
  if (!['cloudflare', 'netlify', 'fly'].includes(host)) throw new Error('Choose where to publish.');
  if (b.confirmed !== true) throw new Error('Confirm publishing first.');
  if (B.usesData(root) && host !== 'fly') throw new Error('This app saves data, so it needs a place that can run its database: choose Fly.io.');
  const key = getKey(host);
  if (!key?.token) throw new Error(`Connect your ${host} account first.`);
  const name = A.slugOf(String(b.name || path.basename(root)));
  const before = A.readNotes(root).published?.[host] ?? {};
  const account = String(b.account || before.account || '');
  // names this app has used itself; anything else with that name is another app, replaced only when the user says so
  const mine = `${account}/${name}`;
  const claimed: string[] = A.readNotes(root).claimed?.[host] ?? [];
  const again = (before.name === name && (before.account ?? '') === account) || claimed.includes(mine);
  const onClaim = () => {
    const all = A.readNotes(root).claimed ?? {};
    A.saveNotes(root, { claimed: { ...all, [host]: [...new Set([...(all[host] ?? []), mine])] } });
  };
  const overwrite = again || b.replace === true;
  return startJob(root, 'publish', `Publish to ${{ cloudflare: 'Cloudflare', netlify: 'Netlify', fly: 'Fly.io' }[host]}`, d, async (log, signal) => {
    const dir = await buildSite(root, kind, log, signal);
    let note = host === 'netlify' ? 'New Netlify teams start with private sites. If other people can’t open it, choose “Make public” for the site on Netlify.' : undefined;
    let out: { url: string; siteId?: string };
    if (host === 'cloudflare') out = await H.publishCloudflare({ token: key.token, accountId: account, name, dir, log, signal, overwrite, onClaim });
    else if (host === 'netlify') out = await H.publishNetlify({ token: key.token, account, siteId: A.readNotes(root).netlifySite?.[mine], name, dir, log, signal, onSite: (id: string) => A.saveNotes(root, { netlifySite: { ...(A.readNotes(root).netlifySite ?? {}), [mine]: id } }) });
    else {
      const data = B.usesData(root);
      // the owner's way in to what people save and send; kept in this computer's key store
      const ownerKey = data ? (getKey(`data-${name}`)?.password ?? crypto.randomBytes(24).toString('hex')) : undefined;
      if (ownerKey) setKey(`data-${name}`, { password: ownerKey });
      out = await H.publishFly({ token: key.token, org: account, name, dir, flyctl: await ensureTool('flyctl', log), region: String(b.region || 'iad'), migration: data ? B.migrationFor(root) : undefined, ownerKey, log, signal, overwrite, onClaim });
      if (ownerKey) note = await checkLive(root, out.url, ownerKey, log, signal);
    }
    A.saveNotes(root, { published: { ...(A.readNotes(root).published ?? {}), [host]: { name, account, url: out.url, siteId: out.siteId, at: Date.now() } }, lastHost: host });
    return { url: out.url, note };
  });
}

const SKIP = new Set(['node_modules', '.cruzapp', '.expo', 'dist', '.git', '.DS_Store']);
/** The whole project as a zip, without downloaded packages, private keys or the test data on this computer. */
export function exportZip(root: string, dest: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-export-'));
  try {
    const to = path.join(tmp, path.basename(root));
    fs.cpSync(root, to, { recursive: true, filter: (s) => !SKIP.has(path.basename(s)) && !/^\.env(\.|$)|\.(p8|p12|jks|keystore|mobileprovision)$|^credentials\.json$/.test(path.basename(s)) });
    fs.rmSync(dest, { force: true });
    const r = zipFolder(to, dest);
    if (!r.ok) throw new Error(`Couldn't make the zip file: ${r.error}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const readable = (n: KeyName) => {
  const k = getKey(n);
  if (!k) return null;
  // enough to recognize a key, never the key
  return { accounts: k.accounts ? JSON.parse(k.accounts) : undefined, hint: k.keyId || k.email || `…${(k.token ?? '').slice(-4)}` };
};
/** GET lists what's connected, POST saves (after checking it works) or removes. Only in the app on this computer. */
export async function keysRoute(method: string, b: any): Promise<any> {
  const list = () => ({ keys: Object.fromEntries(KEY_NAMES.map((n) => [n, readable(n)])) });
  if (method === 'GET') return list();
  const n = String(b.name) as KeyName;
  if (!KEY_NAMES.includes(n)) throw new Error('Unknown key');
  if (b.remove) {
    deleteKey(n);
    return list();
  }
  let value: Record<string, string>;
  if (n === 'cloudflare' || n === 'netlify' || n === 'fly') {
    const token = String(b.token ?? '').trim();
    const r = await H.checkHostKey(n, token);
    if (!r.ok) throw new Error(r.error ?? 'That key was refused.');
    value = { token, accounts: JSON.stringify(r.accounts) };
  } else value = await checkStoreKey(n, b);
  const { where } = setKey(n, value);
  return { ...list(), where };
}

export async function appAction(c: Conversation & { build: BuildKind; folder: string }, action: string, b: any, d: BuildDeps): Promise<any> {
  const root = c.folder;
  const kind = c.build;
  const state = () => ({ root, app: A.appState(root), report: reports.get(root) ?? null, design: D.designReport(root), canUndo: canUndo(root), job: jobs.get(root)?.job ?? null, data: B.usesData(root), details: kind === 'mobile' ? S.readDetails(root) : null, published: A.readNotes(root).published ?? {}, store: A.readNotes(root).store ?? {} });
  const notNow = () => {
    if (d.busy(root)) throw new Error('CruzCode is changing this app right now. Wait until it’s done.');
  };
  switch (action) {
    case 'state':
      return state();
    case 'open':
      void A.openApp(root, kind).then(() => previewData(root)).catch((e) => d.log('warn', `preview data: ${e?.message ?? e}`));
      return state();
    case 'restart':
      askAgain(); // Try again: a "Not now" from before no longer counts
      void A.restartApp(root, kind).then(() => previewData(root)).catch((e) => d.log('warn', `preview data: ${e?.message ?? e}`));
      return state();
    case 'stop':
      A.stopApp(root);
      B.closeData(root);
      return state();
    case 'report':
      A.reportFromPage(root, String(b.kind), String(b.data ?? ''));
      return { ok: true };
    case 'measured':
      D.designMeasured(root, Number(b.id), b.pages);
      return { ok: true };
    case 'design': {
      notNow();
      const r = await D.checkDesign(root, kind, (e) => d.broadcast({ ...e, conv: c.id }), { repair: b.repair === true });
      if (!r) throw new Error('The preview has to be open to look at the layout. Open the App tab, wait until the app shows, and try again.');
      return state();
    }
    case 'design-fix': {
      const r = D.designReport(root);
      if (!r?.problems.length) throw new Error('There’s nothing to fix.');
      return { text: D.fixRequest(r) };
    }
    case 'pictures': {
      const st = A.appState(root);
      if (st.phase !== 'ready') throw new Error('The app isn’t running yet. Open the App tab and wait until it shows.');
      const [computer, phone] = await takePictures(`http://127.0.0.1:${st.port}/`, [[1280, 860], [390, 844]]);
      return { pictures: [{ name: 'computer.png', data: computer.toString('base64') }, { name: 'phone.png', data: phone.toString('base64') }] };
    }
    case 'edit': {
      notNow();
      if (b.undo) undoEdit(root);
      else if (typeof b.words === 'string') setWords(root, String(b.at ?? ''), String(b.was ?? ''), b.words);
      else {
        setLook(root, String(b.at ?? ''), b.look ?? {});
        rememberChoice(root, b.look);
      }
      return state();
    }
    case 'phone':
      if (kind !== 'mobile') throw new Error('Only phone apps open in Expo Go.');
      await A.phoneMode(root, !!b.on);
      if (B.usesData(root)) await B.openData(root);
      return state();
    case 'check': {
      const r = await S.checkApplication(root, kind);
      if (kind === 'web' || B.usesData(root)) {
        // the full check also builds the app, and tries the data as a stranger
        if (A.needsInstall(root)) {
          const i = await A.installApp(root);
          if (i.answer) throw new Error(i.answer.forUser);
        }
        const compiled = await A.compileCheck(root, kind);
        r.checked++;
        if (!compiled.ok) r.findings.unshift({ id: 'build', level: 'block', store: kind === 'web' ? 'Web' : 'Both', who: 'cruz', title: 'The app doesn’t build', detail: compiled.output.slice(0, 1200) });
        const data = await B.dataCheck(root);
        if (data) r.checked++;
        if (data && !data.ok) r.findings.unshift({ id: 'data', level: 'block', store: kind === 'web' ? 'Web' : 'Both', who: 'cruz', title: 'The saved data isn’t safe or complete', detail: data.output.slice(0, 1200) });
        const blocks = r.findings.filter((f) => f.level === 'block').length;
        if (blocks) r.verdict = `${blocks} ${blocks === 1 ? 'thing' : 'things'} to fix`;
      }
      rememberReport(root, r);
      d.broadcast({ type: 'app', root });
      return { report: r };
    }
    case 'todo': {
      const done = new Set<string>(A.readNotes(root).storeDone ?? []);
      if (b.done) done.add(String(b.id));
      else done.delete(String(b.id));
      A.saveNotes(root, { storeDone: [...done] });
      const r = reports.get(root);
      for (const f of r?.findings ?? []) if (f.id === b.id) f.done = !!b.done;
      return state();
    }
    case 'details':
      S.saveDetails(root, b);
      rememberReport(root, await S.checkApplication(root, kind, true));
      return state();
    case 'icon':
      S.saveIcon(root, Buffer.from(String(b.png ?? ''), 'base64'));
      rememberReport(root, await S.checkApplication(root, kind, true));
      return state();
    case 'data':
      return { who: B.WHO, ...(B.usesData(root) ? { problems: B.readPlan(root).problems, collections: B.readPlan(root).problems.length ? [] : await B.dataSummary(root) } : { problems: [], collections: [] }) };
    case 'rows':
      return { rows: await B.dataRows(root, String(b.name)) };
    case 'live-data': {
      const l = livePlace(root);
      return { collections: await B.liveSummary(root, l.url, l.password) };
    }
    case 'live-rows': {
      const l = livePlace(root);
      return { rows: await B.liveRows(root, l.url, l.password, String(b.name)) };
    }
    case 'who':
      if (d.busy(root)) throw new Error('Wait for the reply to finish first.');
      B.setWho(root, String(b.name), String(b.who));
      await B.openData(root);
      return { leaks: await B.strangerTest(B.readPlan(root).collections) };
    case 'export': {
      const dest = await d.pickSavePath(`${A.slugOf(path.basename(root))}.zip`);
      if (!dest) return { cancelled: true };
      exportZip(root, dest);
      return { path: dest };
    }
    case 'publish':
      if (kind !== 'web' && !B.usesData(root)) throw new Error('Phone apps go to the stores.');
      if (d.busy(root)) throw new Error('Wait for the reply to finish first.');
      return { job: publishApp(root, kind, b, d) };
    case 'job-stop':
      jobs.get(root)?.stop.abort();
      return { ok: true };
    default:
      return kind === 'mobile' ? storeAction(root, action, b, d, startJob) : Promise.reject(new Error('Unknown action'));
  }
}
