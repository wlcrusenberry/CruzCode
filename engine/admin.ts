// Admin mode: with the password, the owner changes the wording of the app itself (labels, buttons, hints), locks parts of
// it, and switches things off for everyone who uses this computer. The wording is kept in ~/.cruzcode/ui-text.json as
// { the app's own words: the new words }; the password (scrambled), rules and activity in ~/.cruzcode/admin.json.
// It is a lock on a door, not a safe: whoever can open files on this computer can remove admin.json, which brings back the
// default password and no rules (that is also the way back in when the password is forgotten).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.ts';
import { writeAtomic } from './paths.ts';
import { onTrash, putInTrash } from './trash.ts';

/** salt:scrypt(the default password), used until the owner sets one. CRUZ_ADMIN_HASH replaces it in tests. */
const HASH = '0f7fa673076703aef071bd309ffb4342:6646f54d73d2748ebcb65af2d0f9dbaae8c3074d3d09e263c454a975e9264d34';
const MAX_CHANGES = 5000;
const MAX_LENGTH = 5000;
const TRIES = 5;
const WAIT_MS = 30_000;

export const hashPassword = (password: string, salt: Buffer): Promise<Buffer> =>
  new Promise((ok, no) => crypto.scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (e, k) => (e ? no(e) : ok(k))));

let key = ''; // this run's admin key, held by the window that gave the password; gone when the app closes
let wrong = 0;
let waitUntil = 0;
let checking = false;

/** The key for changing text, for the right password. Throws words to show. After 5 wrong tries it waits 30 seconds. */
export async function unlock(password: string, now = Date.now()): Promise<string> {
  await check(password, now);
  note('Admin mode turned on');
  return (key ||= crypto.randomBytes(24).toString('hex'));
}
async function check(password: string, now: number): Promise<void> {
  if (now < waitUntil) throw new Error(`Too many wrong tries. Wait ${Math.ceil((waitUntil - now) / 1000)} seconds, then try again.`);
  if (checking) throw new Error('Still checking the last try.');
  checking = true;
  try {
    const [salt, want] = (saved().password || process.env.CRUZ_ADMIN_HASH || HASH).split(':').map((h) => Buffer.from(h, 'hex'));
    if (!crypto.timingSafeEqual(await hashPassword(password.slice(0, 200), salt), want)) {
      if (++wrong >= TRIES) (wrong = 0), (waitUntil = now + WAIT_MS);
      note('Wrong password');
      throw new Error('That password isn’t right.');
    }
  } finally {
    checking = false;
  }
  wrong = waitUntil = 0;
}
export const lock = () => void (key = '');
export const unlocked = (k: unknown) => {
  const a = Buffer.from(String(k ?? ''));
  const b = Buffer.from(key);
  return !!key && a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ---------- the password, the rules and what was done ----------
export type Rules = {
  /** only with admin mode on: settings and connections; installing software, skills, models and updates; erasing for good */
  settings?: boolean;
  installs?: boolean;
  erase?: boolean;
  /** off for everyone, until an admin allows it again */
  noCloud?: boolean;
  noAutoApprove?: boolean;
  /** parts of the sidebar only an admin sees */
  hide?: string[];
};
type Saved = { password?: string; rules: Rules; log: { at: number; what: string }[] };
const adminFile = () => path.join(HOME, 'admin.json');
const KEEP_LOG = 200;
let state: Saved | null = null;
const FLAGS = ['settings', 'installs', 'erase', 'noCloud', 'noAutoApprove'] as const;

function cleanRules(r: any): Rules {
  const out: Rules = {};
  for (const k of FLAGS) if (r?.[k] === true) out[k] = true;
  const hide = Array.isArray(r?.hide) ? [...new Set<string>(r.hide.filter((h: unknown) => typeof h === 'string' && /^[a-z]{1,20}$/.test(h)))].slice(0, 20) : [];
  if (hide.length) out.hide = hide;
  return out;
}
function saved(): Saved {
  if (state) return state;
  let j: any = {};
  try {
    j = JSON.parse(fs.readFileSync(adminFile(), 'utf8'));
  } catch {} // none yet
  return (state = {
    ...(typeof j?.password === 'string' && /^[0-9a-f]{32}:[0-9a-f]{64}$/.test(j.password) ? { password: j.password } : {}),
    rules: cleanRules(j?.rules),
    log: Array.isArray(j?.log) ? j.log.filter((e: any) => typeof e?.at === 'number' && typeof e?.what === 'string').slice(-KEEP_LOG) : [],
  });
}
function save(next: Saved) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 }); // a new install has no settings folder yet
  writeAtomic(adminFile(), JSON.stringify(next, null, 2) + '\n', 0o600);
  state = next;
}
function note(what: string) {
  try {
    save({ ...saved(), log: [...saved().log, { at: Date.now(), what: what.slice(0, 300) }].slice(-KEEP_LOG) });
  } catch {} // a full disk mustn't lock the admin out
}
export const rules = (): Rules => saved().rules;
export const adminView = () => ({ defaultPassword: !saved().password, log: [...saved().log].reverse() });

export async function changePassword(current: string, next: string): Promise<void> {
  if (next.length < 6) throw new Error('Use at least 6 characters.');
  if (next.length > 200) throw new Error('That’s too long. Use up to 200 characters.');
  await check(current, Date.now());
  if (next === current) throw new Error('That’s the password you have now. Choose a different one.');
  const salt = crypto.randomBytes(16);
  save({ ...saved(), password: `${salt.toString('hex')}:${(await hashPassword(next, salt)).toString('hex')}` });
  note('Password changed');
}
const NAMES: Record<(typeof FLAGS)[number], string> = { settings: 'Lock settings', installs: 'Lock installing', erase: 'Lock erasing for good', noCloud: 'Turn off cloud AI', noAutoApprove: 'Turn off Auto-approve' };
export function setRules(patch: any): Rules {
  const was = rules();
  const next = cleanRules({ ...was, ...(patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}) });
  const did = [...FLAGS.filter((k) => !!was[k] !== !!next[k]).map((k) => `${NAMES[k]}: ${next[k] ? 'on' : 'off'}`), ...(String(was.hide ?? '') !== String(next.hide ?? '') ? [`Hidden from the sidebar: ${next.hide?.join(', ') || 'nothing'}`] : [])];
  if (did.length) (save({ ...saved(), rules: next }), did.forEach(note));
  return next;
}
/** Run while a safety copy is put back: the admin's password, rules and activity stay as they are now. */
export function keepingAdmin<T>(fn: () => T): T {
  const now = saved();
  const had = fs.existsSync(adminFile());
  try {
    return fn();
  } finally {
    if (had) save(now);
    else (fs.rmSync(adminFile(), { force: true }), (state = null));
  }
}

const LOCKED = 'Locked by an admin. Turn on admin mode in Settings → Admin to do this.';
const DAILY = new Set(['activeProfile', 'autoRoute', 'tourDone', 'tourNews']); // choosing a model, taking the tour
const SETTINGS = new Set(['/api/connect', '/api/github/connect', '/api/github/disconnect', '/api/backups/restore', '/api/publish-keys', '/api/auto-approve', '/api/devices', '/api/devices/pair', '/api/devices/remove', '/api/sync/offer', '/api/sync/join', '/api/sync/unpair', '/api/sync/auto', '/api/sync/name']);
const INSTALLS = /^\/api\/(software\/.+|sync\/tailscale\/install|github\/install|update\/install|skills\/(install-url|create|install|update|delete|toggle|suggestions\/accept)|tiiny\/(download|resume|update|delete))$/;
const ERASE = /^\/api\/(trash\/(purge|empty)|github\/repos\/delete|tiiny\/delete)$/;
const PROJECT = /^\/api\/projects\/[\w-]+\/delete$/;

/** Why this request is refused while admin mode is off, or null. `body` is read only when it decides; `installs` says
 *  whether an answer agrees to install something. */
export async function lockedOut(method: string, p: string, body: () => Promise<any>, o: { known: (profile: string) => boolean; installs: (b: any) => boolean }): Promise<string | null> {
  const r = rules();
  if (method !== 'POST' || !(r.settings || r.installs || r.erase)) return null;
  if (r.erase && (ERASE.test(p) || (PROJECT.test(p) && (await body())?.everything))) return LOCKED;
  if (r.installs && (INSTALLS.test(p) || (p === '/api/answer' && o.installs(await body())))) return LOCKED;
  if (r.settings) {
    if (p === '/api/auto-approve') return (await body())?.off === true ? null : LOCKED; // declining it is always fine
    if (SETTINGS.has(p)) return LOCKED;
    if (p === '/api/config') {
      const b = (await body()) ?? {};
      const modelOnly = (v: any) => !!v && typeof v === 'object' && Object.entries(v).every(([n, x]: [string, any]) => o.known(n) && !!x && Object.keys(x).every((k) => k === 'model'));
      if (!Object.keys(b).every((k) => DAILY.has(k) || (k === 'profiles' && modelOnly(b.profiles)))) return LOCKED;
    }
  }
  return null;
}

// ---------- the changed words ----------
export type Texts = Record<string, string>;
const file = () => path.join(HOME, 'ui-text.json');
let cache: Texts | null = null;

/** Only text to text, within limits, whatever is in the file. */
function clean(t: any): Texts {
  const out: Texts = Object.create(null);
  if (t && typeof t === 'object' && !Array.isArray(t))
    for (const [k, v] of Object.entries(t).slice(0, MAX_CHANGES)) if (k.trim() && k.length <= MAX_LENGTH && typeof v === 'string' && v.length <= MAX_LENGTH) out[k] = v;
  return out;
}
export function texts(): Texts {
  if (cache) return cache;
  try {
    cache = clean(JSON.parse(fs.readFileSync(file(), 'utf8')));
  } catch {
    cache = clean({}); // none yet, or a damaged file: the app's own words
  }
  return cache;
}
function write(t: Texts) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 }); // a new install has no settings folder yet
  writeAtomic(file(), JSON.stringify(t, null, 2) + '\n');
  cache = t;
}
/** null puts the app's own words back. */
export function changeTexts(set: any): Texts {
  if (!set || typeof set !== 'object' || Array.isArray(set)) throw new Error('Nothing to change.');
  const next = clean(texts());
  for (const [k, v] of Object.entries(set)) {
    if (!k.trim() || k.length > MAX_LENGTH || (v !== null && typeof v !== 'string')) throw new Error('That text can’t be changed.');
    if (typeof v === 'string' && v.length > MAX_LENGTH) throw new Error('That’s too long. Keep it under 5,000 characters.');
    if (v === null || v === k) delete next[k];
    else next[k] = v as string;
  }
  if (Object.keys(next).length > MAX_CHANGES) throw new Error('That’s the most text that can be changed. Put some back first.');
  write(next);
  const [[k, v]] = Object.entries(set).length ? Object.entries(set) : [['', null]];
  const cut = (t: unknown) => String(t).slice(0, 80);
  if (k) note(Object.keys(set).length > 1 ? `Changed ${Object.keys(set).length} texts` : v === null || v === k ? `Put back the text “${cut(k)}”` : `Changed the text “${cut(k)}” to “${cut(v)}”`);
  return next;
}
/** Every change goes to Recently Deleted for 7 days, and the app's own words come back. */
export function resetTexts() {
  const now = texts();
  const n = Object.keys(now).length;
  if (!n) return null;
  const item = putInTrash('texts', `${n} text change${n === 1 ? '' : 's'}`, { meta: { texts: { ...now } } });
  write(clean({}));
  note('Put back all of the app’s text');
  return item;
}
/** Changes made since the reset win over the restored ones. */
onTrash('texts', { restore: (item) => write(clean({ ...clean(item.meta?.texts), ...texts() })) });
/** Read the file again (a safety copy was put back). */
export const reloadTexts = () => void (cache = null);
