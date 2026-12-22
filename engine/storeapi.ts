// Sending a phone app to the App Store and Google Play: build (on Expo's servers), upload, and submit, one step at a
// time. Each step that sends something needs the user's own click, and submitting for review asks again.
import fs from 'node:fs';
import path from 'node:path';
import { readNotes, saveNotes } from './appbuild.ts';
import { usesData } from './backend.ts';
import { checkApplication, readDetails } from './storecheck.ts';
import { ensureTool } from './toolchain.ts';
import { getKey } from './keys.ts';
import type { KeyName } from './keys.ts';
import * as T from './stores.ts';
import type { BuildDeps, Job } from './buildapi.ts';

/** Check a store key really works, and return the fields to keep. */
export async function checkStoreKey(n: KeyName, b: any): Promise<Record<string, string>> {
  const s = (k: string) => String(b[k] ?? '').trim();
  if (n === 'expo') {
    const r = await T.checkExpoToken(s('token'));
    if (!r.ok) throw new Error(r.error ?? 'Expo refused that token.');
    return { token: s('token'), accounts: JSON.stringify((r.accounts ?? []).map((a) => ({ id: a, name: a }))) };
  }
  if (n === 'apple') {
    const key = { keyId: s('keyId'), issuerId: s('issuerId'), p8: s('p8') };
    if (!key.keyId || !key.issuerId || !/PRIVATE KEY/.test(key.p8)) throw new Error('Fill in the Key ID and Issuer ID, and choose the .p8 file you downloaded from Apple.');
    const r = await T.checkAppleKey(key);
    if (!r.ok) throw new Error(r.error ?? 'Apple refused that key.');
    return { ...key, ...(s('teamId') ? { teamId: s('teamId') } : {}) };
  }
  let j: any;
  try {
    j = JSON.parse(s('json'));
  } catch {}
  if (!j?.client_email || !j?.private_key) throw new Error('That isn’t a Google service account key. Choose the .json file you downloaded from Google Cloud.');
  if (!s('packageName')) throw new Error('Set the app ID under App details first: Google checks the key against your app.');
  // only what's needed, so it stays small enough for every system's key store
  const json = JSON.stringify({ type: j.type, project_id: j.project_id, private_key_id: j.private_key_id, private_key: j.private_key, client_email: j.client_email, client_id: j.client_id, token_uri: j.token_uri });
  const r = await T.checkGoogleKey({ json, packageName: s('packageName') });
  if (!r.ok) throw new Error(r.error ?? 'Google refused that key.');
  return { json, email: j.client_email };
}

type Platform = 'ios' | 'android';
type StoreNote = { buildId?: string; status?: string; buildUrl?: string; artifactUrl?: string; version?: string; buildNumber?: string; error?: string; terminal?: { command: string; reason: string } | null; uploaded?: string; uploadedAt?: number; versionCode?: number; track?: string; submitted?: number; submittedUrl?: string };
const noteOf = (root: string, p: Platform): StoreNote => readNotes(root).store?.[p] ?? {};
const keep = (root: string, p: Platform, patch: StoreNote) => saveNotes(root, { store: { ...(readNotes(root).store ?? {}), [p]: { ...noteOf(root, p), ...patch } } });

const need = (n: KeyName, what: string): Record<string, string> => {
  const k = getKey(n);
  if (!k) throw new Error(`Connect ${what} first.`);
  return k;
};
const appleKey = () => need('apple', 'your Apple key') as unknown as T.AppleKey & { teamId?: string };

/** eas.json: how Expo builds the store version. Kept if the project has its own; the data address is always current. */
function easConfig(root: string, dataUrl?: string) {
  const f = path.join(root, 'eas.json');
  let j: any = {};
  try {
    j = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {}
  j.cli ??= { appVersionSource: 'remote' };
  const p = ((j.build ??= {}).production ??= { autoIncrement: true });
  if (dataUrl) p.env = { ...(p.env ?? {}), EXPO_PUBLIC_DATA_URL: dataUrl };
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n');
}

export async function storeAction(root: string, action: string, b: any, d: BuildDeps, startJob: (root: string, kind: string, title: string, d: BuildDeps, work: (log: (t: string) => void, signal: AbortSignal) => Promise<{ url?: string; note?: string }>) => Job): Promise<any> {
  if (action === 'store-listing') {
    const l = b.listing ?? {};
    const clean = Object.fromEntries(['description', 'keywords', 'whatsNew', 'copyright', 'firstName', 'lastName', 'phone', 'email', 'demoUser', 'notes'].map((k) => [k, String(l[k] ?? '').slice(0, 4000)]));
    saveNotes(root, { listing: clean });
    return { listing: clean };
  }
  if (action === 'store-info') return { listing: readNotes(root).listing ?? {} };
  const p = b.platform as Platform;
  if (p !== 'ios' && p !== 'android') throw new Error('Unknown action');
  const store = p === 'ios' ? 'the App Store' : 'Google Play';
  const details = readDetails(root);
  const n = noteOf(root, p);

  if (action === 'store-build') {
    if (d.busy(root)) throw new Error('Wait for the reply to finish first.');
    const expo = need('expo', 'your Expo account');
    const apple = p === 'ios' ? appleKey() : null;
    const mine = (s: string) => s === 'Both' || s === (p === 'ios' ? 'Apple' : 'Google');
    const stops = (await checkApplication(root, 'mobile')).findings.filter((f) => f.level === 'block' && mine(f.store));
    if (stops.length) throw new Error(`Fix this first (see Check):\n${stops.map((f) => `• ${f.title}`).join('\n')}`);
    const dataUrl = readNotes(root).published?.fly?.url;
    if (usesData(root) && !dataUrl) throw new Error('This app saves data online, so its data service must be online before the store version is built. Use “Put the data online” first.');
    return {
      job: startJob(root, 'store', `Build for ${store}`, d, async (log, signal) => {
        easConfig(root, usesData(root) ? dataUrl : undefined);
        const nodeBin = await ensureTool('node', log);
        const r = await T.startStoreBuild({ platform: p, root, nodeBin, expoToken: expo.token, appleKey: apple ?? undefined, teamId: apple?.teamId, account: b.account || undefined, log, signal });
        if ('command' in r) {
          keep(root, p, { terminal: { command: r.command, reason: r.reason }, status: 'needs you' });
          return { note: 'One step needs you: see “First iPhone build” below.' };
        }
        keep(root, p, { terminal: null, buildId: r.buildId, status: r.status, buildUrl: r.url, artifactUrl: undefined, error: undefined, uploaded: undefined, uploadedAt: undefined, submitted: undefined });
        log('Expo is building the app. This usually takes 10 to 40 minutes; you can close CruzCode and come back.');
        let last = '';
        for (;;) {
          const s = await T.buildStatus({ buildId: r.buildId, expoToken: expo.token, root, nodeBin, signal });
          if (s.status !== last) log({ queued: 'Waiting for a free builder…', building: 'Building…', done: '✓ Built.', failed: 'The build failed.' }[(last = s.status) as 'done']);
          keep(root, p, { status: s.status, artifactUrl: s.artifactUrl, version: s.version, buildNumber: s.buildNumber, error: s.error });
          if (s.status === 'failed') throw new Error(`Expo couldn't build the app: ${s.error ?? 'see its log'}`);
          if (s.status === 'done') return { url: r.url };
          await new Promise((res) => setTimeout(res, 20_000));
          if (signal.aborted) throw new Error('Stopped watching. Expo keeps building; press Refresh later.');
        }
      }),
    };
  }
  if (action === 'store-refresh') {
    if (!n.buildId) return { store: readNotes(root).store };
    const s = await T.buildStatus({ buildId: n.buildId, expoToken: need('expo', 'your Expo account').token, root, nodeBin: await ensureTool('node') });
    keep(root, p, { status: s.status, artifactUrl: s.artifactUrl, version: s.version, buildNumber: s.buildNumber, error: s.error });
    return { store: readNotes(root).store };
  }
  if (action === 'store-upload') {
    if (b.confirmed !== true) throw new Error('Confirm first.');
    if (n.status !== 'done' || !n.artifactUrl) throw new Error('Build the app first.');
    return {
      job: startJob(root, 'store', `Upload to ${store}`, d, async (log, signal) => {
        if (p === 'ios') {
          const r = await T.uploadToApple({ key: appleKey(), bundleId: details.id!, ipaUrl: n.artifactUrl, version: n.version ?? details.version!, buildNumber: n.buildNumber ?? '1', log, signal });
          keep(root, p, { uploaded: 'TestFlight', uploadedAt: Date.now() });
          return { url: r.url, note: 'It is on TestFlight now (Apple may still be checking it). Nothing has been sent for review yet.' };
        }
        const r = await T.uploadToGoogle({ json: need('google', 'your Google key').json, packageName: details.id!, aabUrl: n.artifactUrl, track: 'internal', releaseNotes: readNotes(root).listing?.whatsNew || undefined, log, signal });
        keep(root, p, { uploaded: 'internal testing', uploadedAt: Date.now(), versionCode: r.versionCode, track: r.track });
        return { url: 'https://play.google.com/console/developers/app-list', note: r.note ?? 'It is on the internal testing track. The public can’t see it yet.' };
      }),
    };
  }
  if (action === 'store-submit') {
    if (b.confirmed !== true) throw new Error('Confirm first.');
    if (!n.uploaded) throw new Error('Upload the app first.');
    const l = readNotes(root).listing ?? {};
    return {
      job: startJob(root, 'store', `Submit to ${store}`, d, async (log, signal) => {
        if (p === 'ios') {
          const key = appleKey();
          const app = await T.appleApp({ key, bundleId: details.id! });
          if (!app.found) throw new Error(app.reason);
          const contact = l.firstName && l.lastName && l.phone && l.email ? { firstName: l.firstName, lastName: l.lastName, phone: l.phone, email: l.email, demoUser: l.demoUser || undefined, demoPassword: String(b.demoPassword ?? '') || undefined, notes: l.notes || undefined } : undefined;
          const r = await T.submitToAppleReview({ key, appId: app.appId, version: n.version ?? details.version!, buildNumber: n.buildNumber, description: l.description ?? '', keywords: l.keywords ?? '', whatsNew: l.whatsNew || undefined, copyright: l.copyright || undefined, supportUrl: details.supportUrl ?? '', usesEncryption: details.usesEncryption, releaseWhenApproved: false, contact, log, signal });
          keep(root, p, { submitted: Date.now(), submittedUrl: r.url });
          return { url: r.url, note: 'Sent to Apple’s reviewers. Apple decides, usually by email within a few days. If it’s approved, you choose when it goes public.' };
        }
        const r = await T.promoteOnGoogle({ json: need('google', 'your Google key').json, packageName: details.id!, from: n.track ?? 'internal', to: 'production', versionCode: n.versionCode, releaseNotes: l.whatsNew || undefined, log, signal });
        keep(root, p, { submitted: Date.now(), submittedUrl: 'https://play.google.com/console/developers/app-list' });
        return { url: 'https://play.google.com/console/developers/app-list', note: r.note ?? 'Sent to Google for review. Google decides; new apps can take a week or more. Once approved, it goes public by itself.' };
      }),
    };
  }
  throw new Error('Unknown action');
}
