// Building the phone app and sending it to the stores, with the user's own Expo, Apple and Google keys.
//
// Expo builds the app (eas-cli, run from the Node that CruzCode supplies). Everything after that goes straight from
// this computer to Apple or Google, so their keys are never handed to Expo's submit service. Keys are masked in all
// that's logged or thrown; the only one written down is Apple's key file, readable by the user only, while eas runs.
//
// Written against (read 2026-12-21; never run with a real account):
//   Apple   App Store Connect API, Apple's OpenAPI file 4.6.1 and "Generating tokens for API requests"
//   Google  androidpublisher v3 discovery document, its upload and tracks guides, OAuth 2.0 service accounts
//   Expo    the source of eas-cli 28.5.0. The two Expo account questions use the address eas-cli itself uses, which
//           Expo doesn't document.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { IS_WIN } from './platform.ts';
import { apiBase, callApi, guarded, pause, runProgram, saidBy } from './hosting.ts';
import type { ApiReply, HostLog } from './hosting.ts';

export type AppleKey = { keyId: string; issuerId: string; p8: string };
export type KeyCheck = { ok: boolean; detail?: string; error?: string };

const EAS = 'eas-cli@28.5.0';
const EXPO_KEYS = 'expo.dev/settings/access-tokens';
const APPLE_KEYS = 'appstoreconnect.apple.com/access/integrations/api';

// ---------- Expo ----------

type ExpoWho = { who: string; accounts: string[] };
async function expoWho(token: string, signal?: AbortSignal): Promise<ExpoWho> {
  if (!token || /[^\x21-\x7e]/.test(token)) throw new Error(`Add your Expo key first. Make one at ${EXPO_KEYS} and paste the whole key.`);
  const query = '{ meActor { __typename id ... on UserActor { username } ... on Robot { firstName } accounts { id name } } }';
  const r = await callApi(`${apiBase('CRUZ_TEST_EXPO_API', 'https://api.expo.dev')}/graphql`, { service: 'Expo', method: 'POST', headers: { Authorization: `Bearer ${token}` }, json: { query }, signal });
  const me = r.json?.data?.meActor;
  if (r.status === 401 || r.status === 403 || (r.ok && !me && !r.json?.errors)) throw new Error(`Expo didn't accept the key. Make a new one at ${EXPO_KEYS} and paste the whole key.`);
  if (!me) throw new Error(`Expo couldn't check the key. It said: "${saidBy(r)}"`);
  return { who: me.username ?? me.firstName ?? 'a robot account', accounts: (me.accounts ?? []).map((a: any) => String(a.name)) };
}

export async function checkExpoToken(token: string): Promise<KeyCheck & { accounts?: string[] }> {
  const key = String(token ?? '').trim();
  try {
    const me = await guarded([key], undefined, () => expoWho(key));
    return { ok: true, detail: `Signed in to Expo as ${me.who}.`, accounts: me.accounts };
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
}

/** The node program and npm's npx beside it, given either the program or the folder it's in. */
function nodeAndNpx(nodeBin: string): { node: string; npx: string } {
  let node = nodeBin;
  if (fs.existsSync(nodeBin) && fs.statSync(nodeBin).isDirectory()) node = [path.join(nodeBin, 'bin', 'node'), path.join(nodeBin, IS_WIN ? 'node.exe' : 'node')].find((f) => fs.existsSync(f)) ?? '';
  const dir = path.dirname(node);
  const npx = [path.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js'), path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js')].find((f) => fs.existsSync(f));
  if (!node || !fs.existsSync(node) || !npx) throw new Error('The tools for building phone apps are missing or incomplete. Set them up again in CruzCode, then try once more.');
  return { node, npx };
}

function easEnv(node: string, expoToken: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  // settings from the user's own terminal (another login, another project) must not steer this
  for (const k of Object.keys(env)) if (/^(CRUZ|EXPO|EAS)_/i.test(k)) delete env[k];
  const PATH = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[PATH] = path.dirname(node) + path.delimiter + (env[PATH] ?? '');
  // EAS_NO_VCS: the project needn't be a Git repository; .gitignore still decides what isn't sent
  return { ...env, EXPO_TOKEN: expoToken, EAS_NO_VCS: '1', NO_COLOR: '1', CI: '1' };
}

/** eas prints only JSON on its standard output when asked to; anything before it (npm notices) is skipped. */
function jsonFrom(out: string): any {
  for (let i = out.search(/[[{]/); i >= 0 && i < out.length; ) {
    try {
      return JSON.parse(out.slice(i));
    } catch {}
    const next = out.slice(i + 1).search(/[[{]/);
    if (next < 0) break;
    i += next + 1;
  }
  return null;
}

const lastLines = (s: string, n = 8) => s.trim().split(/\r?\n/).filter((l) => l.trim() && !/^npm (warn|notice)/i.test(l) && !/without version control system/.test(l)).slice(-n).join('\n');

function easFailed(what: string, r: { stdout: string; stderr: string }): Error {
  const said = lastLines(r.stderr) || lastLines(r.stdout) || 'nothing';
  if (/FREE_TIER_LIMIT|free (plan|tier).{0,60}(limit|builds)|used (its|all).{0,40}builds/i.test(said)) return new Error(`Your Expo account has used all its free builds for now. Wait for next month or choose a paid plan at expo.dev, then build again. (Expo said: "${said}")`);
  if (/bearer token is invalid|not logged in|EXPO_TOKEN|must be logged in/i.test(said)) return new Error(`Expo didn't accept the key. Make a new one at ${EXPO_KEYS}. (Expo said: "${said}")`);
  if (/No lockfile/i.test(said)) return new Error("The app's parts aren't installed yet. Run the app once in CruzCode so they are, then build again.");
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(said)) return new Error(`Couldn't reach Expo or the npm download service. Check the internet connection and try again. (The message was: "${said}")`);
  return new Error(`${what} didn't work. Expo's last words were:\n${said}`);
}

export type StoreBuild = { buildId: string; status: 'queued' | 'building' | 'done' | 'failed'; url: string; needsTerminal?: false };
/** eas has to ask something it won't take from CruzCode. The command holds no key. */
export type NeedsTerminal = { needsTerminal: true; command: string; reason: string };

const STATUS: Record<string, StoreBuild['status']> = { NEW: 'queued', IN_QUEUE: 'queued', IN_PROGRESS: 'building', FINISHED: 'done', ERRORED: 'failed', CANCELED: 'failed', PENDING_CANCEL: 'failed' };
const buildUrl = (b: any) => (b?.app?.ownerAccount?.name && b?.app?.slug ? `https://expo.dev/accounts/${b.app.ownerAccount.name}/projects/${b.app.slug}/builds/${b.id}` : `https://expo.dev/builds/${b?.id ?? ''}`);

function appConfig(root: string): any {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).expo ?? {};
  } catch {
    throw new Error("Couldn't read the app's settings file (app.json). Ask CruzCode to repair it, then build again.");
  }
}

/** eas sends the whole project folder except what .easignore (or else .gitignore) names. Private files must be named. */
function checkNothingPrivateIsSent(root: string) {
  const ignore = [path.join(root, '.easignore'), path.join(root, '.gitignore')].find((f) => fs.existsSync(f));
  const lines = ignore ? fs.readFileSync(ignore, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!')) : [];
  const covered = (name: string) => lines.some((l) => new RegExp(`^${l.replace(/^\*\*\/|^\/|\/$/g, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`).test(name));
  const open = fs.readdirSync(root).filter((f) => (/^\.env(\.|$)/.test(f) && !/example|sample/.test(f)) || /\.(p8|p12|jks|keystore)$/i.test(f)).filter((f) => !covered(f));
  if (open.length) throw new Error(`The app's folder holds private files that would be sent to Expo: ${open.join(', ')}. Add each name on its own line to the file ${ignore ? path.basename(ignore) : '.gitignore'} in that folder, then build again.`);
}

export async function startStoreBuild(o: { platform: 'ios' | 'android'; root: string; nodeBin: string; expoToken: string; appleKey?: AppleKey; teamId?: string; account?: string; log?: HostLog; signal?: AbortSignal }): Promise<StoreBuild | NeedsTerminal> {
  const token = String(o.expoToken ?? '').trim();
  const secrets = [token, o.appleKey?.p8];
  return guarded(secrets, o.log, async (say) => {
    const { node, npx } = nodeAndNpx(o.nodeBin);
    let app = appConfig(o.root);
    const id = o.platform === 'ios' ? app.ios?.bundleIdentifier : app.android?.package;
    if (!id) throw new Error(`The app has no ${o.platform === 'ios' ? 'Apple' : 'Android'} app ID yet (something like com.yourname.app). Set one in the app's settings, then build again. It can't be changed after the app is in the store.`);
    checkNothingPrivateIsSent(o.root);
    const env = easEnv(node, token);
    const eas = (args: string[]) => runProgram(node, [npx, '--yes', EAS, ...args], { cwd: o.root, env, secrets, log: say, quietStdout: true, signal: o.signal });

    if (!app.extra?.eas?.projectId) {
      if (['app.config.js', 'app.config.ts'].some((f) => fs.existsSync(path.join(o.root, f)))) throw new Error('This app keeps its settings in app.config.js, which Expo can\'t fill in by itself. Ask CruzCode to move them to app.json, then build again.');
      const me = await expoWho(token, o.signal);
      const account = o.account ?? app.owner ?? (me.accounts.length === 1 ? me.accounts[0] : undefined);
      if (!account) throw new Error(`Your Expo key can use more than one account (${me.accounts.join(', ')}). Choose which one this app belongs to, then build again.`);
      say(`Adding the app to the Expo account "${account}"…`);
      const r = await eas(['init', '--account', account, '--non-interactive', '--json']);
      if (r.code !== 0) throw easFailed('Adding the app to your Expo account', r);
      app = appConfig(o.root);
      if (!app.extra?.eas?.projectId) throw easFailed('Adding the app to your Expo account', r);
    }

    let tmp = '';
    try {
      if (o.platform === 'ios' && o.appleKey) {
        const apple = appleClient(o.appleKey, secrets, o.signal);
        const team = o.teamId ?? (await appleTeam(apple, id));
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-key-'));
        const file = path.join(tmp, 'key.p8');
        fs.writeFileSync(file, normalP8(o.appleKey.p8), { mode: 0o600 });
        Object.assign(env, { EXPO_ASC_API_KEY_PATH: file, EXPO_ASC_KEY_ID: o.appleKey.keyId.trim(), EXPO_ASC_ISSUER_ID: o.appleKey.issuerId.trim(), EXPO_APPLE_TEAM_ID: team });
      }
      say('Sending the app to Expo to be built…');
      const r = await eas(['build', '--platform', o.platform, '--profile', 'production', '--non-interactive', '--json', '--no-wait']);
      const found = jsonFrom(r.stdout);
      const b = Array.isArray(found) ? found[0] : found;
      if (r.code === 0 && b?.id) return { buildId: String(b.id), status: STATUS[b.status] ?? 'queued', url: buildUrl(b) };
      const said = `${r.stderr}\n${r.stdout}`;
      if (o.platform === 'ios' && /Credentials are not set up|interactive mode|authentication with an ASC API key is required|Distribution Certificate is not validated/i.test(said)) {
        // eas-cli 28.5.0 never makes an app's first Apple certificate without asking, even with a key
        const q = (s: string) => (IS_WIN ? `"${s}"` : `'${s.replaceAll("'", `'\\''`)}'`);
        const run = `${q(node)} ${q(npx)} --yes ${EAS} credentials:configure-build --platform ios --profile production`;
        const command = IS_WIN ? `cmd /d /c "cd /d ${q(o.root)} && set "EAS_NO_VCS=1" && ${run}"` : `cd ${q(o.root)} && EAS_NO_VCS=1 ${run}`;
        return { needsTerminal: true, command, reason: 'The first time an iPhone app is built, Apple needs a signing certificate, and Expo only makes one while asking you a few questions. Run this command in a terminal, sign in to Expo and Apple when it asks, and accept the suggested answers. Then build again here. This is needed once for each app.' };
      }
      throw easFailed('Starting the build', r);
    } finally {
      if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

export type BuildState = { status: StoreBuild['status']; artifactUrl?: string; logsUrl?: string; error?: string; version?: string; buildNumber?: string };

export async function buildStatus(o: { buildId: string; expoToken: string; root: string; nodeBin: string; signal?: AbortSignal }): Promise<BuildState> {
  const token = String(o.expoToken ?? '').trim();
  return guarded([token], undefined, async () => {
    if (!/^[\w-]+$/.test(o.buildId)) throw new Error('That build number isn\'t valid. Start a new build.');
    const { node, npx } = nodeAndNpx(o.nodeBin);
    const r = await runProgram(node, [npx, '--yes', EAS, 'build:view', o.buildId, '--json'], { cwd: o.root, env: easEnv(node, token), secrets: [token], signal: o.signal, timeoutMs: 5 * 60_000 });
    const b = jsonFrom(r.stdout);
    if (r.code !== 0 || !b?.id) throw easFailed('Asking Expo about the build', r);
    const status = STATUS[b.status] ?? 'building';
    const out: BuildState = { status, logsUrl: buildUrl(b) };
    const artifact = b.artifacts?.applicationArchiveUrl ?? b.artifacts?.buildUrl;
    if (artifact) out.artifactUrl = artifact;
    if (b.appVersion) out.version = String(b.appVersion);
    if (b.appBuildVersion) out.buildNumber = String(b.appBuildVersion);
    if (status === 'failed') out.error = b.status === 'ERRORED' ? `Expo couldn't build the app. It said: "${b.error?.message ?? 'no reason given'}" The full story is at ${out.logsUrl}` : 'The build was cancelled on Expo. Start it again when you\'re ready.';
    return out;
  });
}

/** The finished app: a file on this computer, or the build's address, which is fetched to a temporary folder. */
async function withFile<T>(from: { file?: string; url?: string }, name: string, say: HostLog, signal: AbortSignal | undefined, job: (file: string) => Promise<T>): Promise<T> {
  if (from.file) {
    if (!fs.existsSync(from.file)) throw new Error(`Couldn't find the finished app at ${from.file}. Build it again.`);
    return job(from.file);
  }
  if (!from.url || !/^(https:\/\/|http:\/\/127\.0\.0\.1[:/])/.test(from.url)) throw new Error('There\'s no finished app to send yet. Build it first.');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-app-'));
  try {
    say('Fetching the finished app from Expo…');
    const file = path.join(tmp, name);
    try {
      const r = await fetch(from.url, { signal });
      if (!r.ok || !r.body) throw new Error(r.status === 404 || r.status === 403 ? 'gone' : 'network');
      await pipeline(Readable.fromWeb(r.body as any), fs.createWriteStream(file));
    } catch (e: any) {
      if (signal?.aborted) throw new Error('Stopped. Nothing was sent to the store.');
      throw new Error(e?.message === 'gone' ? 'Expo no longer has this build (it keeps them for a limited time). Build the app again.' : "Couldn't fetch the finished app from Expo. Check the internet connection and try again.");
    }
    return await job(file);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- Apple ----------

/** The key as Apple's file has it, also when it was pasted without line breaks. */
function normalP8(p8: string): string {
  const body = String(p8 ?? '').replace(/\\n/g, '\n').replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)?.join('\n') ?? ''}\n-----END PRIVATE KEY-----\n`;
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

type AppleCall = (method: string, path: string, body?: unknown) => Promise<ApiReply>;
/** Signs a pass with the key (it lasts 15 minutes; Apple allows 20) and renews it during long jobs. */
function appleClient(key: AppleKey, secrets: (string | undefined)[], signal?: AbortSignal): AppleCall {
  const keyId = String(key?.keyId ?? '').trim();
  const issuerId = String(key?.issuerId ?? '').trim();
  if (!/^[A-Z0-9]{8,14}$/i.test(keyId)) throw new Error(`The Key ID should be about 10 letters and numbers. Copy it from ${APPLE_KEYS}.`);
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(issuerId)) throw new Error(`The Issuer ID should look like 12345678-abcd-…. It's shown above the list of keys at ${APPLE_KEYS}. Use a team key: individual keys have no Issuer ID and can't be used here.`);
  let pk: crypto.KeyObject;
  try {
    pk = crypto.createPrivateKey(normalP8(key.p8));
    if (pk.asymmetricKeyType !== 'ec') throw new Error();
  } catch {
    throw new Error('That isn\'t a complete Apple key file. Choose the AuthKey_….p8 file you downloaded from App Store Connect. Apple lets you download it only once; if it\'s lost, make a new key.');
  }
  secrets.push(key.p8, normalP8(key.p8));
  let pass = '';
  let until = 0;
  return (method, p, body) => {
    const now = Math.floor(Date.now() / 1000);
    if (now > until - 300) {
      until = now + 900;
      const head = `${b64({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${b64({ iss: issuerId, iat: now, exp: until, aud: 'appstoreconnect-v1' })}`;
      pass = `${head}.${crypto.sign('sha256', Buffer.from(head), { key: pk, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
      secrets.push(pass);
    }
    return callApi(`${apiBase('CRUZ_TEST_APPLE_API', 'https://api.appstoreconnect.apple.com')}${p}`, { service: 'Apple', method, headers: { Authorization: `Bearer ${pass}` }, ...(body ? { json: body } : {}), signal });
  };
}

function appleRefused(r: ApiReply, doing: string): Error {
  // for a refused submission Apple lists what's missing in meta.associatedErrors (free-form in its OpenAPI file)
  const deeper = (r.json?.errors ?? []).flatMap((e: any) => Object.values(e?.meta?.associatedErrors ?? {}).flat().map((x: any) => x?.detail ?? x?.title)).filter(Boolean);
  const said = [saidBy(r), ...new Set<string>(deeper)].join(' ').slice(0, 1500);
  if (r.status === 401) return new Error(`Apple didn't accept the key. Check that the Key ID, the Issuer ID and the .p8 file belong together, that the key is still active at ${APPLE_KEYS}, and that this computer's clock is right.`);
  if (r.status === 403 && /agreement/i.test(said)) return new Error(`Apple has a new or expired agreement waiting for you. Accept it at appstoreconnect.apple.com/business, then try again. (Apple said: "${said}")`);
  if (r.status === 403) return new Error(`This Apple key isn't allowed to ${doing}. Make a new team key with the "App Manager" role at ${APPLE_KEYS}. (Apple said: "${said}")`);
  if (r.status === 429) return new Error('Apple is getting too many requests from this key. Wait an hour, then try again.');
  if (r.status >= 500) return new Error(`Apple is having trouble right now (error ${r.status}). Wait a few minutes, then try again.`);
  return new Error(`Apple couldn't ${doing}. It said: "${said}"`);
}

const q = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

export async function checkAppleKey(key: AppleKey): Promise<KeyCheck> {
  const secrets: (string | undefined)[] = [key?.p8];
  try {
    return await guarded(secrets, undefined, async () => {
      const r = await appleClient(key, secrets)('GET', `/v1/apps${q({ limit: '1' })}`);
      if (!r.ok) throw appleRefused(r, 'see your apps');
      const n = r.json?.meta?.paging?.total;
      return { ok: true, detail: typeof n === 'number' ? `The key works. It can see ${n} app${n === 1 ? '' : 's'} in App Store Connect.` : 'The key works.' };
    });
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
}

/** The team ID, read from any app ID of the team. seedId is the team ID except for some app IDs made before 2011. */
async function appleTeam(apple: AppleCall, bundleId: string): Promise<string> {
  for (const params of [{ 'filter[identifier]': bundleId, limit: '200' }, { limit: '1' }] as Record<string, string>[]) {
    const r = await apple('GET', `/v1/bundleIds${q(params)}`);
    if (!r.ok) throw appleRefused(r, 'look up your team');
    const seed = (r.json?.data ?? []).map((d: any) => d.attributes?.seedId).find((s: any) => /^[A-Z0-9]{10}$/.test(s ?? ''));
    if (seed) return seed;
  }
  throw new Error('CruzCode couldn\'t find your Apple team ID. Copy it from developer.apple.com/account (under Membership details) into the Apple settings, then build again.');
}

export type AppleApp = { found: true; appId: string; name: string; locale: string } | { found: false; reason: string };

async function findAppleApp(apple: AppleCall, bundleId: string): Promise<AppleApp> {
  const r = await apple('GET', `/v1/apps${q({ 'filter[bundleId]': bundleId, limit: '200' })}`);
  if (!r.ok) throw appleRefused(r, 'look for the app');
  const a = (r.json?.data ?? []).find((d: any) => d.attributes?.bundleId === bundleId); // the filter also returns longer IDs
  if (a) return { found: true, appId: String(a.id), name: String(a.attributes.name), locale: String(a.attributes.primaryLocale ?? 'en-US') };
  return { found: false, reason: `App Store Connect has no app with the ID ${bundleId} yet, and Apple only lets you create it by hand. Go to appstoreconnect.apple.com/apps, press +, choose New App, and pick ${bundleId} as the Bundle ID. If it isn't in the list, register it first at developer.apple.com/account/resources/identifiers.` };
}

export async function appleApp(o: { key: AppleKey; bundleId: string }): Promise<AppleApp> {
  const secrets: (string | undefined)[] = [o.key?.p8];
  return guarded(secrets, undefined, () => findAppleApp(appleClient(o.key, secrets), o.bundleId));
}

/**
 * Send a finished build to App Store Connect, where it appears under TestFlight. This uses Apple's own "build uploads"
 * requests: reserve, send the parts to the addresses Apple gives, say it's complete, wait for the result. Apple's
 * OpenAPI file documents each request; the order is the one Expo's own open-source uploader uses.
 */
export async function uploadToApple(o: { key: AppleKey; bundleId: string; ipaPath?: string; ipaUrl?: string; version: string; buildNumber: string; log?: HostLog; signal?: AbortSignal }): Promise<{ appId: string; uploadId: string; status: 'ready' | 'processing'; url: string }> {
  const secrets: (string | undefined)[] = [o.key?.p8];
  return guarded(secrets, o.log, async (say) => {
    const apple = appleClient(o.key, secrets, o.signal);
    const app = await findAppleApp(apple, o.bundleId);
    if (!app.found) throw new Error(app.reason);
    return withFile({ file: o.ipaPath, url: o.ipaUrl }, 'app.ipa', say, o.signal, async (file) => {
      const size = fs.statSync(file).size;
      const made = await apple('POST', '/v1/buildUploads', { data: { type: 'buildUploads', attributes: { cfBundleShortVersionString: o.version, cfBundleVersion: o.buildNumber, platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: app.appId } } } } });
      if (made.status === 409) throw new Error(`Apple already has version ${o.version} (${o.buildNumber}), or won't take that number any more. Build the app again so it gets a new number, then upload that. (Apple said: "${saidBy(made)}")`);
      if (!made.ok) throw appleRefused(made, 'start the upload');
      const uploadId = String(made.json.data.id);
      const url = `https://appstoreconnect.apple.com/apps/${app.appId}/testflight/ios`;
      const res = await apple('POST', '/v1/buildUploadFiles', { data: { type: 'buildUploadFiles', attributes: { assetType: 'ASSET', fileName: path.basename(file), fileSize: size, uti: 'com.apple.ipa' }, relationships: { buildUpload: { data: { type: 'buildUploads', id: uploadId } } } } });
      if (!res.ok) throw appleRefused(res, 'take the app file');
      const parts: any[] = res.json.data.attributes?.uploadOperations ?? [];
      if (!parts.length) throw new Error('Apple didn\'t say where to send the app. Try the upload again in a few minutes.');
      const fd = await fs.promises.open(file, 'r');
      try {
        for (const [i, part] of parts.entries()) {
          say(`Sending part ${i + 1} of ${parts.length} to Apple…`);
          const buf = new Uint8Array(part.length);
          let got = 0;
          while (got < part.length) {
            const { bytesRead } = await fd.read(buf, got, part.length - got, part.offset + got);
            if (!bytesRead) throw new Error('The app file changed while it was being sent. Try the upload again.');
            got += bytesRead;
          }
          // these addresses carry their own permission, so the key's pass isn't sent to them
          const headers = Object.fromEntries([['content-type', 'application/octet-stream'], ...(part.requestHeaders ?? []).map((h: any) => [String(h.name).toLowerCase(), String(h.value)])]);
          const r = await callApi(part.url, { service: 'Apple', method: part.method ?? 'PUT', headers, body: buf, signal: o.signal });
          if (!r.ok) throw new Error(`Apple didn't take part ${i + 1} of the app (error ${r.status}). Try the upload again.`);
        }
      } finally {
        await fd.close();
      }
      const fileId = String(res.json.data.id);
      const commit = await apple('PATCH', `/v1/buildUploadFiles/${fileId}`, { data: { type: 'buildUploadFiles', id: fileId, attributes: { uploaded: true } } });
      if (!commit.ok) throw appleRefused(commit, 'finish the upload');

      say('Apple is checking the app. This usually takes 5 to 30 minutes…');
      const end = Date.now() + 40 * 60_000;
      while (Date.now() < end) {
        const r = await apple('GET', `/v1/buildUploads/${uploadId}`);
        if (!r.ok) throw appleRefused(r, 'report on the upload');
        const state = r.json?.data?.attributes?.state ?? {};
        if (state.state === 'COMPLETE') {
          say('Apple has accepted the app. It\'s now in TestFlight.');
          return { appId: app.appId, uploadId, status: 'ready' as const, url };
        }
        if (state.state === 'FAILED') throw new Error(`Apple refused the app: ${(state.errors ?? []).map((e: any) => e.description ?? e.code).filter(Boolean).join(' ') || 'it gave no reason. Look for an email from Apple.'}`);
        await pause(15_000, o.signal);
      }
      say('Apple is still checking the app. It will email you when it\'s ready.');
      return { appId: app.appId, uploadId, status: 'processing' as const, url };
    });
  });
}

export type ReviewContact = { firstName: string; lastName: string; phone: string; email: string; demoUser?: string; demoPassword?: string; notes?: string };
const EDITABLE = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'];

/**
 * Fill in the store page and send the version to Apple's reviewers. Only call this after the user has said yes.
 * With releaseWhenApproved false (the default), an approved version waits until the user releases it.
 */
export async function submitToAppleReview(o: { key: AppleKey; appId: string; version: string; buildNumber?: string; whatsNew?: string; description: string; keywords: string; supportUrl: string; marketingUrl?: string; promotionalText?: string; copyright?: string; locale?: string; usesEncryption?: boolean; releaseWhenApproved?: boolean; contact?: ReviewContact; log?: HostLog; signal?: AbortSignal }): Promise<{ submissionId: string; versionId: string; status: string; url: string }> {
  const secrets: (string | undefined)[] = [o.key?.p8, o.contact?.demoPassword];
  return guarded(secrets, o.log, async (say) => {
    if (!o.description?.trim()) throw new Error('Write a description for the App Store first.');
    if (o.description.length > 4000) throw new Error('The description is too long: the App Store allows 4,000 characters.');
    if (Buffer.byteLength(o.keywords ?? '') > 100) throw new Error('The keywords are too long: the App Store allows 100 characters in all, commas included.');
    if (!/^https?:\/\/\S+$/.test(o.supportUrl ?? '')) throw new Error('Add the address of a page where people can get help (starting with https://). Apple requires one.');
    const apple = appleClient(o.key, secrets, o.signal);
    const must = async (doing: string, method: string, p: string, body?: unknown) => {
      const r = await apple(method, p, body);
      if (!r.ok) throw appleRefused(r, doing);
      return r.json;
    };
    const appRef = { app: { data: { type: 'apps', id: o.appId } } };
    const url = `https://appstoreconnect.apple.com/apps/${encodeURIComponent(o.appId)}/distribution`;

    const running = (await must('look at earlier submissions', 'GET', `/v1/reviewSubmissions${q({ 'filter[app]': o.appId, 'filter[platform]': 'IOS', 'filter[state]': 'READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES,CANCELING,COMPLETING' })}`)).data ?? [];
    const busy = running.find((s: any) => ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'CANCELING', 'COMPLETING'].includes(s.attributes?.state));
    if (busy) throw new Error(`Apple is already working on a submission for this app (${String(busy.attributes.state).toLowerCase().replaceAll('_', ' ')}). Wait for the answer, or cancel it at ${url}, then submit again.`);

    // the build
    const builds = (await must('look for the uploaded build', 'GET', `/v1/builds${q({ 'filter[app]': o.appId, 'filter[preReleaseVersion.version]': o.version, 'filter[preReleaseVersion.platform]': 'IOS', ...(o.buildNumber ? { 'filter[version]': o.buildNumber } : {}), sort: '-uploadedDate', limit: '20' })}`)).data ?? [];
    const build = builds.find((b: any) => b.attributes?.processingState === 'VALID' && !b.attributes?.expired);
    if (!build) throw new Error(builds.some((b: any) => b.attributes?.processingState === 'PROCESSING') ? 'Apple is still checking the uploaded app. Try again in about half an hour.' : `Apple has no usable build of version ${o.version}. Upload one to TestFlight first.`);
    if (build.attributes.usesNonExemptEncryption == null) {
      if (o.usesEncryption === undefined) throw new Error('Apple asks whether the app contains its own encryption. Most apps only use normal secure connections (https), and then the answer is no. Answer that question, then submit again.');
      await must('save the answer about encryption', 'PATCH', `/v1/builds/${build.id}`, { data: { type: 'builds', id: build.id, attributes: { usesNonExemptEncryption: o.usesEncryption } } });
    }

    // the version
    const versions = (await must("look at the app's versions", 'GET', `/v1/apps/${encodeURIComponent(o.appId)}/appStoreVersions${q({ 'filter[platform]': 'IOS', limit: '200' })}`)).data ?? [];
    const stateOf = (v: any) => String(v.attributes?.appVersionState ?? '');
    const same = versions.find((v: any) => v.attributes?.versionString === o.version);
    if (same && ![...EDITABLE, 'READY_FOR_REVIEW'].includes(stateOf(same))) throw new Error(`Version ${o.version} has already been sent to the App Store (${stateOf(same).toLowerCase().replaceAll('_', ' ')}). Give the app a higher version number, then build and upload it again.`);
    const attributes = { versionString: o.version, releaseType: o.releaseWhenApproved ? 'AFTER_APPROVAL' : 'MANUAL', ...(o.copyright ? { copyright: o.copyright } : {}) };
    let version = same ?? versions.find((v: any) => EDITABLE.includes(stateOf(v))); // Apple keeps one version open at a time
    if (version) await must('update the version', 'PATCH', `/v1/appStoreVersions/${version.id}`, { data: { type: 'appStoreVersions', id: version.id, attributes } });
    else version = (await must('create the version', 'POST', '/v1/appStoreVersions', { data: { type: 'appStoreVersions', attributes: { platform: 'IOS', ...attributes }, relationships: appRef } })).data;
    const vid = String(version.id);
    await must('attach the build', 'PATCH', `/v1/appStoreVersions/${vid}/relationships/build`, { data: { type: 'builds', id: build.id } });

    // the store page
    say('Filling in the App Store page…');
    const first = !versions.some((v: any) => String(v.id) !== vid);
    if (!first && !o.whatsNew?.trim()) throw new Error('Write a line or two about what\'s new in this version. Apple requires it for updates.');
    const texts: Record<string, string> = { description: o.description, keywords: o.keywords, supportUrl: o.supportUrl };
    if (o.marketingUrl) texts.marketingUrl = o.marketingUrl;
    if (o.promotionalText) texts.promotionalText = o.promotionalText;
    // Apple refuses "what's new" on an app's first version. That's known behaviour; the API pages don't mention it.
    if (!first && o.whatsNew) texts.whatsNew = o.whatsNew;
    const locale = o.locale ?? (await must('open the app', 'GET', `/v1/apps/${encodeURIComponent(o.appId)}`)).data?.attributes?.primaryLocale ?? 'en-US';
    const pages = (await must('open the store page', 'GET', `/v1/appStoreVersions/${vid}/appStoreVersionLocalizations${q({ limit: '200' })}`)).data ?? [];
    const page = pages.find((l: any) => l.attributes?.locale === locale);
    if (page) await must('save the store page', 'PATCH', `/v1/appStoreVersionLocalizations/${page.id}`, { data: { type: 'appStoreVersionLocalizations', id: page.id, attributes: texts } });
    else await must('save the store page', 'POST', '/v1/appStoreVersionLocalizations', { data: { type: 'appStoreVersionLocalizations', attributes: { locale, ...texts }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: vid } } } } });

    if (o.contact) {
      const c = o.contact;
      const about = { contactFirstName: c.firstName, contactLastName: c.lastName, contactPhone: c.phone, contactEmail: c.email, demoAccountRequired: !!c.demoUser, ...(c.demoUser ? { demoAccountName: c.demoUser, demoAccountPassword: c.demoPassword ?? '' } : {}), ...(c.notes ? { notes: c.notes } : {}) };
      const now = await apple('GET', `/v1/appStoreVersions/${vid}/appStoreReviewDetail`);
      if (!now.ok && now.status !== 404) throw appleRefused(now, 'open the contact details');
      const id = now.json?.data?.id;
      if (id) await must('save the contact details', 'PATCH', `/v1/appStoreReviewDetails/${id}`, { data: { type: 'appStoreReviewDetails', id, attributes: about } });
      else await must('save the contact details', 'POST', '/v1/appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes: about, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: vid } } } } });
    }

    // the submission: one that was started before, or sent back by Apple, is used again
    say('Sending it to Apple\'s reviewers…');
    const open = running.find((s: any) => ['READY_FOR_REVIEW', 'UNRESOLVED_ISSUES'].includes(s.attributes?.state));
    const sid = String(open?.id ?? (await must('start the submission', 'POST', '/v1/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: appRef } })).data.id);
    const items = open ? (await must('look at the submission', 'GET', `/v1/reviewSubmissions/${sid}/items${q({ include: 'appStoreVersion', limit: '200' })}`)).data ?? [] : [];
    if (!items.some((i: any) => String(i.relationships?.appStoreVersion?.data?.id) === vid)) {
      const add = await apple('POST', '/v1/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: sid } }, appStoreVersion: { data: { type: 'appStoreVersions', id: vid } } } } });
      if (add.status === 409 || add.status === 422) throw new Error(`Apple needs something more before it can review the app. Finish it at ${url} (often: screenshots, the privacy answers, the age rating or the price), then submit again. ${appleRefused(add, 'add this version').message}`);
      if (!add.ok) throw appleRefused(add, 'add this version');
    }
    const sent = await must('take the submission', 'PATCH', `/v1/reviewSubmissions/${sid}`, { data: { type: 'reviewSubmissions', id: sid, attributes: { submitted: true } } });
    say('Sent. Apple usually answers by email within a day or two.');
    return { submissionId: sid, versionId: vid, status: String(sent?.data?.attributes?.state ?? 'WAITING_FOR_REVIEW'), url };
  });
}

// ---------- Google ----------

export type ReleaseNotes = string | { language: string; text: string }[];
export type GoogleRelease = { versionCode: number; track: string; status: 'completed' | 'draft' | 'inProgress'; note?: string };

const PLAY = 'play.google.com/console';
type GoogleCall = (method: string, path: string, body?: unknown) => Promise<ApiReply>;
type Google = { call: GoogleCall; token: () => Promise<string>; email: string };

function googleClient(json: string, packageName: string, secrets: (string | undefined)[], signal?: AbortSignal): Google {
  let k: any = null;
  try {
    k = JSON.parse(json);
  } catch {}
  if (k?.type !== 'service_account' || !k.client_email || !k.private_key) throw new Error('That isn\'t a Google service account key. Choose the .json file you downloaded from console.cloud.google.com (IAM, Service accounts, Keys).');
  secrets.push(k.private_key, k.private_key_id);
  if (!/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(packageName ?? '')) throw new Error('The Android app ID should look like com.yourname.app.');
  let pk: crypto.KeyObject;
  try {
    pk = crypto.createPrivateKey(k.private_key);
  } catch {
    throw new Error('The Google key file is damaged. Make a new key for the service account at console.cloud.google.com and choose the new file.');
  }
  let access = '';
  let until = 0;
  const token = async () => {
    const now = Math.floor(Date.now() / 1000);
    if (now < until - 300) return access;
    // the address is fixed, not read from the key file: a doctored file could name another one
    const aud = 'https://oauth2.googleapis.com/token';
    const head = `${b64({ alg: 'RS256', typ: 'JWT', kid: k.private_key_id })}.${b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud, iat: now, exp: now + 3600 })}`;
    const assertion = `${head}.${crypto.sign('sha256', Buffer.from(head), pk).toString('base64url')}`;
    secrets.push(assertion);
    const r = await callApi(apiBase('CRUZ_TEST_GOOGLE_TOKEN', aud), { service: 'Google', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(), signal });
    if (!r.ok || !r.json?.access_token) throw new Error(r.status >= 500 ? 'Google is having trouble right now. Wait a few minutes, then try again.' : `Google didn't accept the key. It may have been deleted, or this computer's clock may be wrong. Make a new key for the service account and try again. (Google said: "${saidBy(r)}")`);
    access = String(r.json.access_token);
    until = now + Number(r.json.expires_in ?? 3600);
    secrets.push(access);
    return access;
  };
  const base = () => `${apiBase('CRUZ_TEST_GOOGLE_API', 'https://androidpublisher.googleapis.com')}/androidpublisher/v3/applications/${packageName}/edits`;
  return { email: k.client_email, token, call: async (method, p, body) => callApi(`${base()}${p}`, { service: 'Google', method, headers: { Authorization: `Bearer ${await token()}` }, ...(body ? { json: body } : {}), signal }) };
}

function googleRefused(r: ApiReply, doing: string, email: string, packageName: string): Error {
  const said = saidBy(r);
  if (r.status === 404) return new Error(`Google Play has no app with the ID ${packageName} yet, or it belongs to another account. Create it by hand at ${PLAY}, upload the first app file there if Google asks for it, then try again. (Google said: "${said}")`);
  if (r.status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(said)) return new Error(`Turn on the "Google Play Android Developer API" for this key's project at console.cloud.google.com, wait a few minutes, then try again. (Google said: "${said}")`);
  if (/already been used/i.test(said)) return new Error(`Google Play already has a build with this number. Build the app again so it gets a new one, then upload that. (Google said: "${said}")`);
  if (/in review/i.test(said)) return new Error(`Google is still reviewing an earlier change. Wait until that's finished, then try again. (Google said: "${said}")`);
  if (r.status === 401 || r.status === 403) return new Error(`The key works, but it isn't allowed to ${doing}. In ${PLAY}, open Users and permissions, invite ${email}, and allow it to manage releases for this app. It can take a day to work. (Google said: "${said}")`);
  if (r.status === 429) return new Error('Google is getting too many requests from this key. Wait a while, then try again.');
  if (r.status >= 500) return new Error(`Google is having trouble right now (error ${r.status}). Wait a few minutes, then try again.`);
  return new Error(`Google Play couldn't ${doing}. It said: "${said}"`);
}

/** Changes on Google Play are made in an "edit": nothing happens until it's committed, and a failed one is thrown away. */
async function inEdit<T>(g: Google, packageName: string, job: (id: string, must: (doing: string, method: string, path: string, body?: unknown) => Promise<any>) => Promise<{ value: T; keep: boolean }>): Promise<T> {
  const must = async (doing: string, method: string, p: string, body?: unknown) => {
    const r = await g.call(method, p, body);
    if (!r.ok) throw googleRefused(r, doing, g.email, packageName);
    return r.json;
  };
  const id = encodeURIComponent(String((await must('open the app', 'POST', '', {})).id));
  let kept = false;
  try {
    const { value, keep } = await job(id, must);
    kept = keep;
    return value;
  } finally {
    // best effort: Google drops unused edits by itself, and an earlier error matters more
    if (!kept) await g.call('DELETE', `/${id}`).catch(() => {});
  }
}

export async function checkGoogleKey(o: { json: string; packageName: string }): Promise<KeyCheck> {
  const secrets: (string | undefined)[] = [];
  try {
    return await guarded(secrets, undefined, async () => {
      const g = googleClient(o.json, o.packageName, secrets);
      await inEdit(g, o.packageName, async () => ({ value: null, keep: false }));
      return { ok: true, detail: `The key works for ${o.packageName}.` };
    });
  } catch (e: any) {
    return { ok: false, error: e.message };
  }
}

function notesFor(notes: ReleaseNotes | undefined): { language: string; text: string }[] | undefined {
  const list = typeof notes === 'string' ? (notes.trim() ? [{ language: 'en-US', text: notes.trim() }] : []) : notes ?? [];
  if (list.some((n) => [...n.text].length > 500)) throw new Error('The release notes are too long: Google Play allows 500 characters.');
  return list.length ? list : undefined;
}

/** Google's guide calls internal testing "qa"; Expo's and fastlane's tools send "internal". So the app's own list decides. */
async function trackName(must: (doing: string, method: string, path: string) => Promise<any>, id: string, track: string): Promise<string> {
  if (track !== 'internal' && track !== 'qa') return track;
  const names = ((await must('list the tracks', 'GET', `/${id}/tracks`)).tracks ?? []).map((t: any) => t.track);
  return [track, 'internal', 'qa'].find((n) => names.includes(n)) ?? 'internal';
}

/** Put a release on a track and commit. An app that was never published only takes drafts, so then it's made one. */
async function release(g: Google, packageName: string, id: string, track: string, body: { versionCodes: string[]; releaseNotes?: { language: string; text: string }[]; userFraction?: number }, say: HostLog): Promise<GoogleRelease> {
  const versionCode = Number(body.versionCodes[0]);
  let status: GoogleRelease['status'] = body.userFraction ? 'inProgress' : 'completed';
  let note: string | undefined;
  const commitQuery: Record<string, string> = { changesInReviewBehavior: 'ERROR_IF_IN_REVIEW' }; // Google's default would cancel a review that's running
  // at most three rounds: each of the two known refusals below changes the request once
  for (let round = 1; ; round++) {
    const { userFraction, ...rest } = body;
    let r = await g.call('PUT', `/${id}/tracks/${encodeURIComponent(track)}`, { track, releases: [{ ...rest, status, ...(status === 'inProgress' ? { userFraction } : {}) }] });
    if (r.ok) r = await g.call('POST', `/${id}:commit${q(commitQuery)}`);
    if (r.ok) return { versionCode, track, status, ...(note ? { note } : {}) };
    const said = saidBy(r);
    // neither message is in Google's reference; both are what its service is known to answer
    if (round < 3 && status !== 'draft' && /draft app/i.test(said)) {
      status = 'draft';
      note = `The app hasn't been published on Google Play before, so this release is saved as a draft. Open ${PLAY}, finish the store page and the questions there, then send the release yourself.`;
      say(note);
    } else if (round < 3 && !commitQuery.changesNotSentForReview && /changesNotSentForReview/i.test(said)) {
      commitQuery.changesNotSentForReview = 'true';
      delete commitQuery.changesInReviewBehavior;
      note = `The release is saved, but Google wants you to send it yourself: open ${PLAY}, go to Publishing overview, and press "Send for review".`;
      say(note);
    } else throw googleRefused(r, 'save the release', g.email, packageName);
  }
}

/** Upload a finished app file and put it on a track ('internal' for testing). The key never leaves this computer. */
export async function uploadToGoogle(o: { json: string; packageName: string; aabPath?: string; aabUrl?: string; track: string; releaseNotes?: ReleaseNotes; log?: HostLog; signal?: AbortSignal }): Promise<GoogleRelease> {
  const secrets: (string | undefined)[] = [];
  return guarded(secrets, o.log, async (say) => {
    const notes = notesFor(o.releaseNotes);
    const g = googleClient(o.json, o.packageName, secrets, o.signal);
    return withFile({ file: o.aabPath, url: o.aabUrl }, 'app.aab', say, o.signal, (file) =>
      inEdit(g, o.packageName, async (id, must) => {
        const track = await trackName(must, id, o.track);
        const size = fs.statSync(file).size;
        say(`Sending the app to Google Play (${(size / 1024 / 1024).toFixed(1)} MB)…`);
        const start = await callApi(`${apiBase('CRUZ_TEST_GOOGLE_API', 'https://androidpublisher.googleapis.com')}/upload/androidpublisher/v3/applications/${o.packageName}/edits/${id}/bundles?uploadType=resumable`, {
          service: 'Google', method: 'POST', signal: o.signal, body: '',
          headers: { Authorization: `Bearer ${await g.token()}`, 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(size) },
        });
        const to = start.headers.get('location');
        if (!start.ok || !to) throw googleRefused(start, 'take the app file', g.email, o.packageName);
        secrets.push(to); // whoever has this address can upload
        // never repeated by itself: a second try needs a new edit, which the user starts by pressing upload again
        const r = await sendOnce(to, await fs.openAsBlob(file), await g.token(), o.signal);
        if (!r.ok || !r.json?.versionCode) throw googleRefused(r, 'take the app file', g.email, o.packageName);
        const done = await release(g, o.packageName, id, track, { versionCodes: [String(r.json.versionCode)], releaseNotes: notes }, say);
        if (!done.note) say(`Build ${done.versionCode} is on the "${track}" track.`);
        return { value: done, keep: true };
      }),
    );
  });
}

async function sendOnce(url: string, body: Blob, token: string, signal?: AbortSignal): Promise<ApiReply> {
  try {
    const r = await fetch(url, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body, signal });
    const text = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { ok: r.ok, status: r.status, json, text, headers: r.headers };
  } catch {
    throw new Error(signal?.aborted ? 'Stopped. Nothing changed on Google Play.' : 'The connection to Google was lost while sending the app. Nothing changed on Google Play; try again.');
  }
}

/** Give a tested release to everyone (or to a share of users: userFraction 0.1 is 10%). Only call this after the user has said yes. */
export async function promoteOnGoogle(o: { json: string; packageName: string; from: string; to?: string; versionCode?: number; releaseNotes?: ReleaseNotes; userFraction?: number; log?: HostLog; signal?: AbortSignal }): Promise<GoogleRelease> {
  const secrets: (string | undefined)[] = [];
  return guarded(secrets, o.log, async (say) => {
    if (o.userFraction !== undefined && !(o.userFraction > 0 && o.userFraction < 1)) throw new Error('The share of users must be between 0 and 1, for example 0.1 for one in ten. Leave it out to release to everyone.');
    const notes = notesFor(o.releaseNotes);
    const g = googleClient(o.json, o.packageName, secrets, o.signal);
    return inEdit(g, o.packageName, async (id, must) => {
      const from = await trackName(must, id, o.from);
      const releases: any[] = (await must(`open the "${from}" track`, 'GET', `/${id}/tracks/${encodeURIComponent(from)}`)).releases ?? [];
      const codes = (r: any): number[] => (r.versionCodes ?? []).map(Number);
      const tested = releases
        .filter((r) => r.status === 'completed' || r.status === 'inProgress')
        .filter((r) => !o.versionCode || codes(r).includes(o.versionCode))
        .sort((a, b) => Math.max(...codes(b)) - Math.max(...codes(a)))[0];
      if (!tested || !codes(tested).length) throw new Error(o.versionCode ? `Build ${o.versionCode} isn't a tested release on the "${from}" track. Upload it there first.` : `There's no tested release on the "${from}" track yet. Upload one there first.`);
      const to = o.to ?? 'production';
      const done = await release(g, o.packageName, id, to, { versionCodes: tested.versionCodes.map(String), releaseNotes: notes ?? tested.releaseNotes, userFraction: o.userFraction }, say);
      if (!done.note) say(`Build ${done.versionCode} is on its way to the "${to}" track. Google reviews it first, which can take a few days.`);
      return { value: done, keep: true };
    });
  });
}
