// Publishing a finished web app to the user's own hosting account: Cloudflare or Netlify for sites, Fly.io for apps
// that keep data in PocketBase. Keys arrive as arguments and are only ever sent in a header to the service they
// belong to, or in the environment of flyctl. They're masked in everything logged or thrown here.
//
// Written against (read 2026-12-21; never run with a real account):
//   Cloudflare  developers.cloudflare.com/workers/static-assets/direct-upload and the cloudflare/api-schemas OpenAPI file
//   Netlify     docs.netlify.com "Get started with the Netlify API" (file digest method) and open-api.netlify.com
//   Fly.io      docs.fly.io/machines/api (apps, volumes, machines), docs.fly.io/reference/configuration, flyctl's source
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { IS_WIN, killTree } from './platform.ts';

export type HostKind = 'cloudflare' | 'netlify' | 'fly';
export type HostLog = (text: string) => void;
export type HostAccount = { id: string; name: string };
export type HostKeyCheck = { ok: boolean; accounts: HostAccount[]; error?: string };

// ---------- shared by hosting.ts and stores.ts ----------

const STOPPED = 'Stopped. Nothing more was sent.';

/** Mask keys in a text. A key file (several lines) is masked line by line, so no part of it gets through. */
export function redactKeys(text: string, secrets: (string | undefined)[]): string {
  const parts = new Set<string>();
  for (const s of secrets) {
    if (!s) continue;
    for (const p of [s, s.trim(), encodeURIComponent(s.trim()), ...s.split(/\r?\n|\\n/), ...s.trim().split(/\s+/)]) if (p.length >= 8 && !p.startsWith('-----')) parts.add(p);
  }
  let out = text;
  for (const p of [...parts].sort((a, b) => b.length - a.length)) out = out.replaceAll(p, '••••');
  return out;
}

/** A service's address. Tests point it at a server on this computer; nothing else is accepted from the environment. */
export function apiBase(envName: string, real: string): string {
  const v = process.env[envName];
  return (v && /^http:\/\/(127\.0\.0\.1|localhost):\d+/.test(v) ? v : real).replace(/\/+$/, '');
}

/** Wait, unless stopped. Tests shorten every wait with CRUZ_TEST_WAIT_MS. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  const wait = process.env.CRUZ_TEST_WAIT_MS ? Math.min(ms, Number(process.env.CRUZ_TEST_WAIT_MS)) : ms;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error(STOPPED));
    const stop = () => {
      clearTimeout(t);
      reject(new Error(STOPPED));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, wait);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

export type ApiReply = { ok: boolean; status: number; json: any; text: string; headers: Headers };
export type ApiCall = { service: string; method?: string; headers?: Record<string, string>; body?: any; json?: unknown; signal?: AbortSignal };

/** One request. Busy answers, and lost connections where repeating is harmless, are tried again a few times. */
export async function callApi(url: string, o: ApiCall): Promise<ApiReply> {
  const method = o.method ?? 'GET';
  const repeatable = method !== 'POST' && method !== 'PATCH';
  const headers = { accept: 'application/json', ...(o.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.headers ?? {}) };
  for (let attempt = 1; ; attempt++) {
    if (o.signal?.aborted) throw new Error(STOPPED);
    let r: Response;
    let text: string;
    try {
      r = await fetch(url, { method, headers, body: o.json !== undefined ? JSON.stringify(o.json) : o.body, signal: o.signal });
      text = await r.text();
    } catch {
      if (o.signal?.aborted) throw new Error(STOPPED);
      if (repeatable && attempt < 4) {
        await pause(1000 * attempt, o.signal);
        continue;
      }
      // the original error isn't passed on: it can hold the address, and some upload addresses are secret
      throw new Error(`Couldn't reach ${o.service}. Check this computer's internet connection and try again.`);
    }
    if (attempt < 4 && (r.status === 429 || (repeatable && [502, 503, 504].includes(r.status)))) {
      const after = Number(r.headers.get('retry-after'));
      await pause(after > 0 ? Math.min(after, 60) * 1000 : 2000 * attempt, o.signal);
      continue;
    }
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { ok: r.ok, status: r.status, json, text, headers: r.headers };
  }
}

/** What the service said, in its own words, from the shapes these services use. */
export function saidBy(r: ApiReply): string {
  const j = r.json;
  const list = Array.isArray(j?.errors) ? j.errors.map((e: any) => (typeof e === 'string' ? e : e?.detail || e?.message || e?.title)).filter(Boolean) : [];
  const said = list.length ? list.join(' ') : j?.error?.message ?? (typeof j?.error === 'string' ? j.error_description ?? j.error : undefined) ?? j?.message ?? (j?.errors && typeof j.errors === 'object' && !Array.isArray(j.errors) ? Object.entries(j.errors).map(([k, v]) => `${k} ${[v].flat().join(', ')}`).join('; ') : '');
  return String(said || (/^\s*</.test(r.text) ? '' : r.text) || `error ${r.status}`).trim().slice(0, 600);
}

export type Ran = { code: number | null; stdout: string; stderr: string };
/** Run a program (no shell). Its output is logged line by line with keys masked, so a key split over two chunks can't slip by. */
export function runProgram(file: string, args: string[], o: { cwd: string; env: Record<string, string | undefined>; secrets: (string | undefined)[]; log?: HostLog; quietStdout?: boolean; signal?: AbortSignal; timeoutMs?: number; input?: string }): Promise<Ran> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new Error(STOPPED));
    const child = spawn(file, args, { cwd: o.cwd, env: o.env, detached: !IS_WIN, windowsHide: true, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams;
    child.stdin?.on('error', () => {}); // it may end before reading everything
    child.stdin?.end(o.input);
    const all = { stdout: '', stderr: '' };
    const listen = (which: 'stdout' | 'stderr') => {
      let rest = '';
      const say = (line: string) => {
        const clean = redactKeys(line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), o.secrets).trimEnd();
        if (clean && !(which === 'stdout' && o.quietStdout)) o.log?.(clean);
      };
      child[which].setEncoding('utf8');
      child[which].on('data', (s: string) => {
        all[which] = (all[which] + s).slice(-2_000_000);
        const lines = (rest + s).split(/\r\n|\n|\r/);
        rest = lines.pop() ?? '';
        lines.forEach(say);
      });
      child[which].on('end', () => say(rest));
    };
    listen('stdout');
    listen('stderr');
    let ended = '';
    const stop = (why: string) => {
      ended = why;
      killTree(child, 'SIGKILL');
    };
    const onAbort = () => stop(STOPPED);
    const timer = setTimeout(() => stop('It took too long and was stopped. Check the internet connection and try again.'), o.timeoutMs ?? 45 * 60_000);
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const tidy = () => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (e: any) => {
      tidy();
      reject(new Error(`Couldn't start ${path.basename(file)} (${e.code ?? 'unknown error'}). Restart CruzCode and try again.`));
    });
    child.on('close', (code) => {
      tidy();
      if (ended) return reject(new Error(ended));
      const strip = (s: string) => redactKeys(s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), o.secrets);
      resolve({ code, stdout: strip(all.stdout), stderr: strip(all.stderr) });
    });
  });
}

/** Run a job so that whatever it logs or throws has the keys masked. */
export async function guarded<T>(secrets: (string | undefined)[], log: HostLog | undefined, job: (say: HostLog) => Promise<T>): Promise<T> {
  try {
    return await job((t) => log?.(redactKeys(t, secrets)));
  } catch (e: any) {
    throw new Error(redactKeys(String(e?.message ?? e), secrets)); // a new error: the old one's stack and cause stay here
  }
}

// ---------- the site's files ----------

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8', xml: 'application/xml', pdf: 'application/pdf', wasm: 'application/wasm',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm',
};
const mimeOf = (f: string) => MIME[path.extname(f).slice(1).toLowerCase()] ?? 'application/octet-stream';

/** Never published: hidden files and folders, .env files under any name, installed packages, and links (they can point anywhere). */
const isPrivate = (name: string) => name.startsWith('.') || name === 'node_modules' || /\.env(\.|$)/i.test(name);

type SiteFile = { rel: string; full: string; size: number };
function listFiles(dir: string, rel = ''): SiteFile[] {
  const out: SiteFile[] = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (isPrivate(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else if (e.isFile()) out.push({ rel: r, full: path.join(dir, r), size: fs.statSync(path.join(dir, r)).size });
  }
  return out;
}

function siteFiles(dir: string): SiteFile[] {
  if (!fs.existsSync(path.join(dir, 'index.html'))) throw new Error("There's no finished website to publish yet (no index.html). Build the app first, then publish it.");
  return listFiles(dir);
}

/** A name every host accepts: small letters, digits and dashes. */
function hostName(name: string, max: number): string {
  const s = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, max).replace(/^-+|-+$/g, '');
  if (!s) throw new Error('Give the app a web name with at least one letter or number, like "my-shop".');
  return s;
}

const cleanToken = (t: string) => String(t ?? '').trim();
const badToken = (t: string) => !t || /[\r\n]/.test(t) || /[^\x20-\x7e]/.test(t);
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

const WHERE: Record<HostKind, { label: string; keys: string }> = {
  cloudflare: { label: 'Cloudflare', keys: 'dash.cloudflare.com/profile/api-tokens (template "Edit Cloudflare Workers")' },
  netlify: { label: 'Netlify', keys: 'app.netlify.com/user/applications (Personal access tokens)' },
  fly: { label: 'Fly.io', keys: 'fly.io/dashboard (Tokens, for the whole organization)' },
};

/** A refused request as a sentence that says what to do. */
function refused(kind: HostKind, r: ApiReply, doing: string): Error {
  const { label, keys } = WHERE[kind];
  const said = saidBy(r);
  if (r.status === 401) return new Error(`${label} didn't accept the key. Make a new one at ${keys} and paste the whole key. (${label} said: "${said}")`);
  if (r.status === 402 || /payment method|credit card|billing|overdue/i.test(said)) return new Error(`${label} needs a payment method before it will ${doing}. Add one on ${label}'s website, then publish again. (${label} said: "${said}")`);
  if (r.status === 403) return new Error(`The ${label} key isn't allowed to ${doing}. Make a new key at ${keys} and try again. (${label} said: "${said}")`);
  if (r.status === 429) return new Error(`${label} is getting too many requests right now. Wait a few minutes, then publish again.`);
  if (r.status >= 500) return new Error(`${label} is having trouble right now (error ${r.status}). Wait a few minutes, then try again.`);
  return new Error(`${label} couldn't ${doing}. It said: "${said}"`);
}

// ---------- checking a key ----------

const cfApi = () => apiBase('CRUZ_TEST_CF_API', 'https://api.cloudflare.com/client/v4');
const netlifyApi = () => apiBase('CRUZ_TEST_NETLIFY_API', 'https://api.netlify.com/api/v1');
const flyApi = () => apiBase('CRUZ_TEST_FLY_API', 'https://api.machines.dev/v1');
const flyGraph = () => apiBase('CRUZ_TEST_FLY_GRAPHQL', 'https://api.fly.io/graphql');

/** Does the key work, and which accounts can it publish to? For Fly.io the account id is the organization's slug. */
export async function checkHostKey(kind: HostKind, token: string): Promise<HostKeyCheck> {
  const key = cleanToken(token);
  if (badToken(key)) return { ok: false, accounts: [], error: `That doesn't look like a ${WHERE[kind].label} key. Copy the whole key again from ${WHERE[kind].keys}.` };
  const auth = { Authorization: `Bearer ${key}` };
  try {
    return await guarded([key], undefined, async () => {
      if (kind === 'cloudflare') {
        const r = await callApi(`${cfApi()}/accounts?per_page=50`, { service: 'Cloudflare', headers: auth });
        // Cloudflare answers 400 to a key that isn't shaped like one
        if (!r.ok) throw refused(kind, r.status === 400 ? { ...r, status: 401 } : r, 'list your accounts');
        const accounts = (r.json?.result ?? []).map((a: any) => ({ id: String(a.id), name: String(a.name) }));
        if (!accounts.length) throw new Error(`The key works, but it can't see any Cloudflare account. Make a new one at ${WHERE.cloudflare.keys} and pick your account under "Account Resources".`);
        const w = await callApi(`${cfApi()}/accounts/${encodeURIComponent(accounts[0].id)}/workers/subdomain`, { service: 'Cloudflare', headers: auth });
        if (w.status === 401 || w.status === 403) throw new Error(`The key works, but it isn't allowed to publish. Make a new one at ${WHERE.cloudflare.keys}.`);
        return { ok: true, accounts };
      }
      if (kind === 'netlify') {
        const r = await callApi(`${netlifyApi()}/accounts`, { service: 'Netlify', headers: auth });
        if (!r.ok) throw refused(kind, r, 'list your teams');
        return { ok: true, accounts: (Array.isArray(r.json) ? r.json : []).map((a: any) => ({ id: String(a.slug || a.id), name: String(a.name || a.slug) })) };
      }
      // Fly.io documents no "list my organizations" request. This is the GraphQL address flyctl has always used; the
      // query's shape was confirmed by its "must be authenticated" answer. Not verified: that a key made for a single
      // organization may ask it (if not, the user sees Fly.io's own words here).
      const r = await callApi(flyGraph(), { service: 'Fly.io', method: 'POST', headers: auth, json: { query: '{ organizations { nodes { slug name } } }' } });
      const errors = r.json?.errors;
      if (!r.ok || (errors?.length && !r.json?.data)) throw refused(kind, errors?.[0]?.extensions?.code === 'UNAUTHORIZED' ? { ...r, status: 401 } : r, 'list your organizations');
      const accounts = (r.json?.data?.organizations?.nodes ?? []).map((a: any) => ({ id: String(a.slug), name: String(a.name || a.slug) }));
      if (!accounts.length) throw new Error(`The key works, but it can't see any Fly.io organization. Make a new one at ${WHERE.fly.keys}.`);
      return { ok: true, accounts };
    });
  } catch (e: any) {
    return { ok: false, accounts: [], error: e.message };
  }
}

// ---------- Cloudflare: a Worker that is only files ----------

const CF_TAG = 'cruzcode';
const CF_MAX_FILE = 25 * 1024 * 1024; // developers.cloudflare.com/workers/platform/limits: 25 MiB a file, 20,000 files (free)

/** The panel offers "Replace it" when it sees this sentence. */
const inUse = (label: string, name: string) => `Your ${label} account already has something called "${name}", and this app didn't put it there. Choose another name, or replace what's there.`;

export async function publishCloudflare(o: { token: string; accountId: string; name: string; dir: string; log?: HostLog; signal?: AbortSignal; overwrite?: boolean; onClaim?: () => void }): Promise<{ url: string }> {
  const key = cleanToken(o.token);
  return guarded([key], o.log, async (say) => {
    if (badToken(key)) throw new Error(`Add your Cloudflare key first. You can make one at ${WHERE.cloudflare.keys}.`);
    const name = hostName(o.name, 63);
    const acct = `${cfApi()}/accounts/${encodeURIComponent(o.accountId)}/workers`;
    const script = `${acct}/scripts/${name}`;
    const call = (url: string, c: Partial<ApiCall> = {}) => callApi(url, { service: 'Cloudflare', signal: o.signal, headers: { Authorization: `Bearer ${key}` }, ...c });

    // two files Cloudflare reads as settings rather than pages
    const all = siteFiles(o.dir);
    const setting = (n: string) => (all.some((f) => f.rel === n) ? fs.readFileSync(path.join(o.dir, n), 'utf8') : '');
    const headersFile = setting('_headers');
    // "/* /index.html 200" is another host's way to say what not_found_handling says below; Cloudflare refuses it as a loop
    const redirects = setting('_redirects').split(/\r?\n/).filter((l) => !/^\s*\/\*\s+\/(index\.html)?\s+200/.test(l)).join('\n').trim();
    const files = all.filter((f) => f.rel !== '_headers' && f.rel !== '_redirects');
    const big = files.find((f) => f.size > CF_MAX_FILE);
    if (big) throw new Error(`"${big.rel}" is ${mb(big.size)}. Cloudflare takes files up to 25 MB: make it smaller, or remove it, and publish again.`);
    if (files.length > 100_000) throw new Error(`The app has ${files.length} files, more than Cloudflare takes. Remove the ones it doesn't need and publish again.`);

    // never replace something in the account that this app didn't put there, another CruzCode app included
    const list = await call(`${acct}/scripts`);
    if (!list.ok) throw refused('cloudflare', list, 'publish to this account');
    const existing = (list.json?.result ?? []).find((s: any) => s.id === name);
    if (existing && !o.overwrite) throw new Error(inUse('Cloudflare', name));

    say(`Preparing ${files.length} files…`);
    const byHash = new Map<string, SiteFile>();
    const manifest: Record<string, { hash: string; size: number }> = {};
    for (const f of files) {
      // the first 32 characters of a SHA-256, as in Cloudflare's own example
      const hash = crypto.createHash('sha256').update(fs.readFileSync(f.full).toString('base64') + path.extname(f.rel).slice(1)).digest('hex').slice(0, 32);
      byHash.set(hash, f);
      manifest[`/${f.rel}`] = { hash, size: f.size };
    }
    const session = await call(`${script}/assets-upload-session`, { method: 'POST', json: { manifest } });
    if (!session.ok || !session.json?.result?.jwt) throw refused('cloudflare', session, 'start the upload');
    const upload: string = session.json.result.jwt;
    const buckets: string[][] = session.json.result.buckets ?? [];
    let done = buckets.length ? '' : upload; // nothing new to send: the first answer already is the receipt
    for (const [i, bucket] of buckets.entries()) {
      say(`Uploading part ${i + 1} of ${buckets.length}…`);
      const form = new FormData();
      for (const hash of bucket) {
        const f = byHash.get(hash);
        if (!f) throw new Error('Cloudflare asked for a file the app doesn\'t have. Build the app again, then publish it.');
        form.append(hash, new File([fs.readFileSync(f.full).toString('base64')], hash, { type: mimeOf(f.rel) }));
      }
      const r = await call(`${acct}/assets/upload?base64=true`, { method: 'POST', headers: { Authorization: `Bearer ${upload}` }, body: form });
      if (!r.ok) throw new Error(redactKeys(refused('cloudflare', r.status === 401 || r.status === 403 ? { ...r, status: 400 } : r, 'store the files').message, [upload]));
      if (r.json?.result?.jwt) done = r.json.result.jwt;
    }
    if (!done) throw new Error('Cloudflare didn\'t confirm that every file arrived. Publish again: files already sent are skipped.');

    say('Putting the new version online…');
    const config: Record<string, unknown> = { html_handling: 'auto-trailing-slash', not_found_handling: 'single-page-application' };
    if (headersFile.trim()) config._headers = headersFile;
    if (redirects) config._redirects = redirects;
    const meta = { compatibility_date: '2026-12-01', assets: { jwt: done, config }, tags: [...new Set([...(existing?.tags ?? []), CF_TAG])].slice(0, 10) };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    o.onClaim?.();
    const put = await call(script, { method: 'PUT', body: form });
    if (!put.ok) throw new Error(redactKeys(refused('cloudflare', put, 'put the app online').message, [upload, done]));

    // the account's own part of the address (<name>.<subdomain>.workers.dev), chosen once per account
    let sub: string = (await call(`${acct}/subdomain`)).json?.result?.subdomain ?? '';
    if (!sub) {
      const wanted = `${name.slice(0, 40)}-${crypto.randomBytes(3).toString('hex')}`;
      const made = await call(`${acct}/subdomain`, { method: 'PUT', json: { subdomain: wanted } });
      if (!made.ok) throw new Error(`The app is uploaded, but your Cloudflare account has no web address yet. Open Workers & Pages once at dash.cloudflare.com, then publish again. (Cloudflare said: "${saidBy(made)}")`);
      sub = made.json?.result?.subdomain ?? wanted;
      say(`Your Cloudflare account now has the web address ${sub}.workers.dev.`);
    }
    const on = await call(`${script}/subdomain`, { method: 'POST', json: { enabled: true, previews_enabled: false } });
    if (!on.ok) throw refused('cloudflare', on, 'turn on the web address');
    const url = `https://${name}.${sub}.workers.dev`;
    say(`Published: ${url} (a new address can take a minute to start working).`);
    return { url };
  });
}

// ---------- Netlify: tell it every file's checksum, send the ones it lacks ----------

/** onSite hears a new site's id as soon as it exists, so a failed first upload can be repeated to the same site. */
export async function publishNetlify(o: { token: string; account?: string; siteId?: string; name: string; dir: string; log?: HostLog; signal?: AbortSignal; onSite?: (siteId: string) => void }): Promise<{ url: string; siteId: string }> {
  const key = cleanToken(o.token);
  return guarded([key], o.log, async (say) => {
    if (badToken(key)) throw new Error(`Add your Netlify key first. You can make one at ${WHERE.netlify.keys}.`);
    const call = (p: string, c: Partial<ApiCall> = {}) => callApi(`${netlifyApi()}${p}`, { service: 'Netlify', signal: o.signal, ...c, headers: { Authorization: `Bearer ${key}`, ...(c.headers ?? {}) } });
    const files = siteFiles(o.dir);
    const odd = files.find((f) => /[#?]/.test(f.rel));
    if (odd) throw new Error(`Netlify doesn't take file names with # or ?. Rename "${odd.rel}" and publish again.`);

    let site: any;
    if (o.siteId) {
      const r = await call(`/sites/${encodeURIComponent(o.siteId)}`);
      if (r.status === 404) throw new Error('This app\'s Netlify site no longer exists, or this key belongs to another account. Publish it as a new site, or use the other key.');
      if (!r.ok) throw refused('netlify', r, 'open the site');
      site = r.json;
    } else {
      const base = hostName(o.name, 50);
      for (const name of [base, `${base}-${crypto.randomBytes(3).toString('hex')}`]) {
        const r = await call(o.account ? `/${encodeURIComponent(o.account)}/sites` : '/sites', { method: 'POST', json: { name } });
        if (r.ok) {
          site = r.json;
          break;
        }
        if (r.status !== 422) throw refused('netlify', r, 'create a site');
        if (name !== base) throw new Error(`Netlify couldn't create a site with that name. Choose another name. (Netlify said: "${saidBy(r)}")`);
        say(`The name "${base}" is taken on Netlify, so a few letters are added to it.`);
      }
    }
    const siteId = String(site.id);
    if (!o.siteId) o.onSite?.(siteId);

    try {
      const content = new Map<string, { rel: string; read: () => Buffer }>();
      const digest: Record<string, string> = {};
      const add = (rel: string, read: () => Buffer) => {
        const sha = crypto.createHash('sha1').update(read()).digest('hex');
        digest[`/${rel}`] = sha;
        content.set(sha, { rel, read });
      };
      for (const f of files) add(f.rel, () => fs.readFileSync(f.full));
      // every address opens the app, which shows the right page itself
      if (!digest['/_redirects']) add('_redirects', () => Buffer.from('/*  /index.html  200\n'));

      say(`Comparing ${files.length} files with what Netlify already has…`);
      const made = await call(`/sites/${siteId}/deploys`, { method: 'POST', json: { files: digest, async: true } });
      if (!made.ok) throw refused('netlify', made, 'start publishing');
      const deployId = String(made.json.id);
      let deploy = made.json;
      const follow = async (until: (d: any) => boolean, what: string) => {
        const end = Date.now() + 15 * 60_000;
        while (!until(deploy)) {
          if (deploy.state === 'error' || deploy.state === 'rejected') throw new Error(`Netlify couldn't publish the app. It said: "${deploy.error_message || 'no reason given'}"`);
          if (Date.now() > end) throw new Error(`Netlify is taking unusually long to ${what}. Look at app.netlify.com to see what it's doing, then publish again.`);
          await pause(1500, o.signal);
          const r = await call(`/sites/${siteId}/deploys/${deployId}`);
          if (!r.ok) throw refused('netlify', r, 'report on the publishing');
          deploy = r.json;
        }
      };
      await follow((d) => d.state === 'ready' || (Array.isArray(d.required) && ['prepared', 'uploading', 'uploaded', 'processing'].includes(d.state)), 'get ready');
      const wanted: string[] = [...new Set<string>(deploy.required ?? [])];
      for (const [i, sha] of wanted.entries()) {
        const f = content.get(sha);
        if (!f) continue;
        say(`Uploading ${i + 1} of ${wanted.length}: ${f.rel}`);
        const p = f.rel.split('/').map(encodeURIComponent).join('/');
        const r = await call(`/deploys/${deployId}/files/${p}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(f.read()) });
        if (!r.ok) throw refused('netlify', r, `store "${f.rel}"`);
      }
      say('Waiting for Netlify to put it online…');
      await follow((d) => d.state === 'ready', 'finish');
      const url = String(deploy.ssl_url || site.ssl_url || deploy.url || site.url).replace(/^http:/, 'https:');
      say(`Published: ${url}`);
      return { url, siteId };
    } catch (e: any) {
      // a new site whose first upload failed: say so, so the next try doesn't surprise anyone with a second one
      if (!o.siteId) say(`The site "${site.name ?? siteId}" was created on Netlify, but the app isn't on it yet.`);
      throw e;
    }
  });
}

// ---------- Fly.io: the site and PocketBase together on one small server with a disk ----------

const PB_VERSION = '0.40.6'; // the last release on GitHub, whose repository is archived
const PB_SHA256 = '0e1f609158ed945f809f8a02ae012aa0427129c66ebb63c1aee76f2c0309373f'; // linux_amd64, from that release's checksums.txt
const VOLUME = 'pb_data';

function dockerfile(): string {
  return `# Made by CruzCode: the website and PocketBase on one small server
FROM alpine:3.22
RUN apk add --no-cache ca-certificates unzip
ADD https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_amd64.zip /tmp/pb.zip
RUN echo "${PB_SHA256}  /tmp/pb.zip" | sha256sum -c - && unzip /tmp/pb.zip -d /pb && rm /tmp/pb.zip
COPY pb_migrations /pb/pb_migrations
COPY pb_public /pb/pb_public
EXPOSE 8080
CMD ["/pb/pocketbase", "serve", "--http=0.0.0.0:8080", "--dir=/pb/pb_data", "--publicDir=/pb/pb_public", "--migrationsDir=/pb/pb_migrations"]
`;
}

function flyToml(app: string, region: string): string {
  return `# Made by CruzCode
app = "${app}"
primary_region = "${region}"

[build]
  dockerfile = "Dockerfile"

[env]
  GOMEMLIMIT = "200MiB"

[mounts]
  source = "${VOLUME}"
  destination = "/pb/pb_data"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 0

  [[http_service.checks]]
    grace_period = "15s"
    interval = "30s"
    method = "GET"
    timeout = "5s"
    path = "/api/health"

[[vm]]
  size = "shared-cpu-1x"
  memory = "256mb"
`;
}

function copyInto(files: SiteFile[], dest: string) {
  fs.mkdirSync(dest, { recursive: true });
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(dest, f.rel)), { recursive: true });
    fs.copyFileSync(f.full, path.join(dest, f.rel));
  }
}

/** migration: the one database file CruzCode wrote for this publish. ownerKey: the password for the app's owner. */
export async function publishFly(o: { token: string; org: string; name: string; dir: string; flyctl: string; region: string; migration?: { name: string; body: string }; ownerKey?: string; log?: HostLog; signal?: AbortSignal; overwrite?: boolean; onClaim?: () => void }): Promise<{ url: string }> {
  const key = cleanToken(o.token);
  return guarded([key, o.ownerKey], o.log, async (say) => {
    if (badToken(key)) throw new Error(`Add your Fly.io key first. You can make one at ${WHERE.fly.keys}.`);
    if (!/^[a-z]{3}$/.test(o.region)) throw new Error('Choose where the server should run, for example "iad" (Virginia) or "lhr" (London).');
    const app = hostName(o.name, 50);
    const site = siteFiles(o.dir);
    const call = (p: string, c: Partial<ApiCall> = {}) => callApi(`${flyApi()}${p}`, { service: 'Fly.io', signal: o.signal, headers: { Authorization: `Bearer ${key}` }, ...c });

    const found = await call(`/apps/${app}`);
    let volumes: any[] = [];
    if (found.status === 404) {
      say(`Creating "${app}" on Fly.io…`);
      const made = await call('/apps', { method: 'POST', json: { name: app, org_slug: o.org } });
      if (!made.ok) {
        if (/taken|already exists/i.test(saidBy(made))) throw new Error(`Someone else on Fly.io already uses the name "${app}". Choose another name for this app.`);
        throw refused('fly', made, 'create the app');
      }
      o.onClaim?.();
    } else if (!found.ok) {
      // Fly.io's names are shared by everyone, and another owner's app answers "not allowed"
      if (found.status === 403) throw new Error(`This key can't open "${app}" on Fly.io. If the name belongs to someone else, choose another one; if it's yours, make a key for the organization it's in.`);
      throw refused('fly', found, 'look for the app');
    } else {
      const org = found.json?.organization?.slug;
      if (org && o.org && org !== o.org) throw new Error(`"${app}" already exists in your Fly.io organization "${org}". Publish to that organization, or choose another name.`);
      const v = await call(`/apps/${app}/volumes`);
      if (!v.ok) throw refused('fly', v, "look at the app's storage");
      volumes = (Array.isArray(v.json) ? v.json : []).filter((x: any) => x.name === VOLUME && !/destroy/i.test(String(x.state)));
      if (!o.overwrite) {
        const m = volumes.length ? null : await call(`/apps/${app}/machines`);
        if (!m || (Array.isArray(m.json) && m.json.length)) throw new Error(inUse('Fly.io', app));
      }
      o.onClaim?.();
    }
    // the saved data lives where its disk is, so an app that has one stays in that region
    const region = volumes.length ? String(volumes[0].region) : o.region;
    if (region !== o.region) say(`This app's data is in the region "${region}", so it stays there.`);
    if (!/^[a-z]{3}$/.test(region)) throw new Error('Fly.io reported a region CruzCode doesn\'t understand. Look at the app on fly.io/dashboard.');
    if (!volumes.length) {
      say('Creating a 1 GB disk for the saved data…');
      const made = await call(`/apps/${app}/volumes`, { method: 'POST', json: { name: VOLUME, region, size_gb: 1 } });
      if (!made.ok) throw refused('fly', made, 'create the disk');
    }

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-fly-'));
    try {
      copyInto(site, path.join(work, 'pb_public'));
      fs.mkdirSync(path.join(work, 'pb_migrations'));
      if (o.migration) fs.writeFileSync(path.join(work, 'pb_migrations', o.migration.name), o.migration.body);
      fs.writeFileSync(path.join(work, 'Dockerfile'), dockerfile());
      fs.writeFileSync(path.join(work, 'fly.toml'), flyToml(app, region));

      say('Building and starting the server on Fly.io. The first time takes a few minutes…');
      const env: Record<string, string | undefined> = { ...process.env };
      // settings from the user's own terminal (another key, another app) must not steer this
      for (const k of Object.keys(env)) if (/^FLY_|^FLYCTL_|^CRUZ_/i.test(k)) delete env[k];
      const flyEnv = { ...env, FLY_API_TOKEN: key, FLY_NO_UPDATE_CHECK: '1', FLY_SEND_METRICS: '0', NO_COLOR: '1' };
      if (o.ownerKey) {
        // through its input, so the password is never on a command line; it takes effect with the deploy below
        const set = await runProgram(o.flyctl, ['secrets', 'import', '--stage', '--app', app], { cwd: work, env: flyEnv, secrets: [key, o.ownerKey], signal: o.signal, input: `CRUZ_OWNER_KEY=${o.ownerKey}\n` });
        if (set.code !== 0) throw new Error(`Fly.io couldn't store the app's own password, so nothing was changed. (Fly.io said: "${`${set.stdout}\n${set.stderr}`.trim().split(/\r?\n/).slice(-3).join(' ')}")`);
      }
      const r = await runProgram(o.flyctl, ['deploy', work, '--config', path.join(work, 'fly.toml'), '--app', app, '--remote-only', '--ha=false', '--yes'], {
        cwd: work,
        env: flyEnv,
        secrets: [key],
        log: say,
        signal: o.signal,
      });
      if (r.code !== 0) {
        const said = `${r.stdout}\n${r.stderr}`.trim().split(/\r?\n/).filter((l) => l.trim()).slice(-6).join('\n');
        if (/payment method|credit card|billing/i.test(said)) throw new Error(`Fly.io needs a payment method before it will run the app. Add one at fly.io/dashboard, then publish again. (Fly.io said: "${said}")`);
        if (/unauthorized|not authorized|invalid token|token validation/i.test(said)) throw new Error(`Fly.io didn't accept the key for publishing. Make a new one at ${WHERE.fly.keys}. (Fly.io said: "${said}")`);
        throw new Error(`Fly.io couldn't start the app. Your saved data is untouched. Its last words were:\n${said || 'nothing'}`);
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    const url = `https://${app}.fly.dev`;
    say(`Published: ${url}`);
    return { url };
  });
}
