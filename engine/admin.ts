// Admin mode: with the password, the owner can change the wording of the app itself (labels, buttons, hints). The changes
// are kept in ~/.cruzcode/ui-text.json as { the app's own words: the new words } and every window shows them.
// It is a lock on a door, not a safe: a short password can be guessed by someone with this code and time, and whoever
// uses this computer can open the file. Admin mode gives nothing but wording: no keys, no settings, no files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './config.ts';
import { writeAtomic } from './paths.ts';
import { onTrash, putInTrash } from './trash.ts';

/** salt:scrypt(password). CRUZ_ADMIN_HASH replaces it (tests use a password of their own). */
const HASH = '2c969865f77444d943cf60181d827522:481281babdc2ffd974050a0bdb602e4ea2a47d865115ee7c2fd6d1724e99c2d1';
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
  if (now < waitUntil) throw new Error(`Too many wrong tries. Wait ${Math.ceil((waitUntil - now) / 1000)} seconds, then try again.`);
  if (checking) throw new Error('Still checking the last try.');
  checking = true;
  try {
    const [salt, want] = (process.env.CRUZ_ADMIN_HASH || HASH).split(':').map((h) => Buffer.from(h, 'hex'));
    if (!crypto.timingSafeEqual(await hashPassword(password.slice(0, 200), salt), want)) {
      if (++wrong >= TRIES) (wrong = 0), (waitUntil = now + WAIT_MS);
      throw new Error('That password isn’t right.');
    }
  } finally {
    checking = false;
  }
  wrong = 0;
  return (key ||= crypto.randomBytes(24).toString('hex'));
}
export const lock = () => void (key = '');
export const unlocked = (k: unknown) => {
  const a = Buffer.from(String(k ?? ''));
  const b = Buffer.from(key);
  return !!key && a.length === b.length && crypto.timingSafeEqual(a, b);
};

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
  return next;
}
/** Every change goes to Recently Deleted for 7 days, and the app's own words come back. */
export function resetTexts() {
  const now = texts();
  const n = Object.keys(now).length;
  if (!n) return null;
  const item = putInTrash('texts', `${n} text change${n === 1 ? '' : 's'}`, { meta: { texts: { ...now } } });
  write(clean({}));
  return item;
}
/** Changes made since the reset win over the restored ones. */
onTrash('texts', { restore: (item) => write(clean({ ...clean(item.meta?.texts), ...texts() })) });
/** Read the file again (a safety copy was put back). */
export const reloadTexts = () => void (cache = null);
