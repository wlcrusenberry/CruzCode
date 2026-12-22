// Where secrets (API keys, the GitHub token) live, instead of the plain config file:
//   macOS   the login Keychain (generic passwords, service "CruzCode"), through /usr/bin/security
//   Windows Windows Data Protection (DPAPI): encrypted to the user's Windows account, in %APPDATA%\CruzCode\secrets
//   other   the config file (readable only by the user), as before
// The config file then keeps "@vault" in place of each secret. Secrets never travel on a command line: they go
// to the helper programs on stdin, so other processes can't read them from the process list.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const VAULT_REF = '@vault';
const SERVICE = () => process.env.CRUZ_VAULT_SERVICE || 'CruzCode';
const cache = new Map<string, string | null>();

export type VaultKind = 'keychain' | 'dpapi' | 'secret' | 'file';
export function vaultKind(): VaultKind {
  const forced = process.env.CRUZ_VAULT as VaultKind | undefined;
  if (forced === 'keychain' || forced === 'dpapi' || forced === 'secret' || forced === 'file') return forced;
  if (process.env.NODE_TEST_CONTEXT) return 'file'; // a test run on its own must never reach the user's real vault
  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/security')) return 'keychain';
  if (process.platform === 'win32') return 'dpapi';
  if (process.platform === 'linux' && hasSecretTool()) return 'secret';
  return 'file';
}
export const vaultName = () => ({ keychain: 'macOS Keychain', dpapi: 'Windows Data Protection', secret: 'the desktop keyring', file: 'the config file' })[vaultKind()];

// Linux: the desktop keyring (GNOME Keyring, KWallet) through libsecret's secret-tool, when it and a session bus exist
let secretToolSeen: boolean | undefined;
function hasSecretTool(): boolean {
  if (secretToolSeen === undefined) {
    secretToolSeen = !!process.env.DBUS_SESSION_BUS_ADDRESS && spawnSync('/bin/sh', ['-c', 'command -v secret-tool'], { encoding: 'utf8' }).status === 0;
  }
  return secretToolSeen;
}
const secretAttrs = (name: string) => ['service', SERVICE(), 'account', name];

// the `security` tool's interactive mode reads commands from stdin; quote for its parser
const sq = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function dpapiDir() {
  const base = process.env.CRUZ_DATA || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CruzCode');
  return path.join(base, 'secrets');
}
const dpapiFile = (name: string) => path.join(dpapiDir(), crypto.createHash('sha256').update(name).digest('hex').slice(0, 32) + '.dpapi');
const ps = (script: string, input: string) =>
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input, encoding: 'utf8', windowsHide: true, timeout: 20000 });

/** Store a secret. Returns false if this system's vault couldn't take it (the caller keeps it in the file). */
export function vaultSet(name: string, secret: string): boolean {
  const kind = vaultKind();
  if (kind === 'file') return false;
  try {
    if (kind === 'keychain') {
      // `security -i` reads one command per line: a line break in a name or secret would start a second command
      if (/[\x00-\x1f\x7f]/.test(name + secret)) return false;
      const r = spawnSync('/usr/bin/security', ['-i'], { input: `add-generic-password -U -s ${sq(SERVICE())} -a ${sq(name)} -l ${sq(`CruzCode: ${name}`)} -w ${sq(secret)}\n`, encoding: 'utf8', timeout: 20000 });
      if (r.status !== 0 || /error|fail/i.test(r.stderr ?? '')) return false;
    } else if (kind === 'secret') {
      const r = spawnSync('secret-tool', ['store', `--label=CruzCode: ${name}`, ...secretAttrs(name)], { input: secret, encoding: 'utf8', timeout: 20000 });
      if (r.status !== 0) return false; // keyring locked or unavailable: the caller keeps it in the file
    } else {
      const r = ps('[Console]::In.ReadToEnd() | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString', secret);
      const enc = (r.stdout ?? '').trim();
      if (r.status !== 0 || !enc) return false;
      fs.mkdirSync(dpapiDir(), { recursive: true });
      fs.writeFileSync(dpapiFile(name), enc, { mode: 0o600 });
    }
    cache.set(name, secret);
    unread.delete(name);
    return true;
  } catch {
    return false;
  }
}

// secrets the system's key store wouldn't hand over just now (locked, or too slow to answer), and when that was
const unread = new Map<string, number>();
const RETRY_MS = 30_000;
/** The key store couldn't be read for this one, so nobody knows whether it holds a secret: don't treat it as empty. */
export const vaultUnread = (name: string) => unread.has(name);

/** Read a secret, or undefined if there is none (or it can't be read now: see vaultUnread). */
export function vaultGet(name: string): string | undefined {
  if (cache.has(name)) return cache.get(name) ?? undefined;
  if (Date.now() - (unread.get(name) ?? -RETRY_MS) < RETRY_MS) return undefined;
  let v: string | null = null;
  let failed = false;
  try {
    const kind = vaultKind();
    if (kind === 'keychain') {
      const r = spawnSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE(), '-a', name, '-w'], { encoding: 'utf8', timeout: 20000 });
      if (r.status === 0) v = r.stdout.replace(/\n$/, '');
      else if (r.status !== 44) failed = true; // 44: there is no such entry
      else if (!process.env.CRUZ_VAULT_SERVICE) {
        // saved before the app was renamed (Keychain service "Cruz-Vibe"): copy it to the new name, keep the old one
        const old = spawnSync('/usr/bin/security', ['find-generic-password', '-s', 'Cruz' + '-Vibe', '-a', name, '-w'], { encoding: 'utf8', timeout: 20000 });
        if (old.status === 0) {
          v = old.stdout.replace(/\n$/, '');
          if (v) vaultSet(name, v);
        }
      }
    } else if (kind === 'secret') {
      const r = spawnSync('secret-tool', ['lookup', ...secretAttrs(name)], { encoding: 'utf8', timeout: 20000 });
      if (r.status === 0 && r.stdout) v = r.stdout;
      else failed = r.status === null || !!r.stderr?.trim(); // nothing saved: status 1 and not a word
    } else if (kind === 'dpapi' && fs.existsSync(dpapiFile(name))) {
      const r = ps(
        '$s = [Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))',
        fs.readFileSync(dpapiFile(name), 'utf8'),
      );
      if (r.status === 0) v = (r.stdout ?? '').replace(/\r?\n$/, '');
      else failed = true;
    }
  } catch {
    failed = true;
  }
  if (failed) {
    unread.set(name, Date.now());
    return undefined;
  }
  unread.delete(name);
  cache.set(name, v);
  return v ?? undefined;
}

export function vaultDelete(name: string) {
  cache.delete(name);
  unread.delete(name);
  try {
    const kind = vaultKind();
    if (kind === 'keychain') spawnSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE(), '-a', name], { encoding: 'utf8', timeout: 20000 });
    else if (kind === 'dpapi') fs.rmSync(dpapiFile(name), { force: true });
    else if (kind === 'secret') spawnSync('secret-tool', ['clear', ...secretAttrs(name)], { encoding: 'utf8', timeout: 20000 });
  } catch {}
}

/** For tests: forget what was read. */
export const vaultClearCache = () => (cache.clear(), unread.clear());
