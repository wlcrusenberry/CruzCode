// The keys for publishing: hosting tokens, Expo, Apple and Google. Kept in the system's own key store (Keychain,
// Windows data protection, Linux keyring); only where there is none, in a file that only this user can read.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, writeAtomic } from './paths.ts';
import { vaultDelete, vaultGet, vaultSet } from './vault.ts';

export const KEY_NAMES = ['cloudflare', 'netlify', 'fly', 'expo', 'apple', 'google'] as const;
export type KeyName = (typeof KEY_NAMES)[number];
/** `data-<app>`: the owner's password for a published app's database, made by CruzCode. `bot-<id>`: a bot's Telegram token.
 *  `sync-<pair>`: the secret shared with a paired computer. */
type Slot = KeyName | `data-${string}` | `bot-${string}` | `sync-${string}`;
const file = () => path.join(dataDir(), 'publish-keys.json');
const vaultId = (n: Slot) => `publish-${n}`;
const readFile = (): Record<string, string> => {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    return {};
  }
};
function writeFile(all: Record<string, string>) {
  if (!Object.keys(all).length) return fs.rmSync(file(), { force: true });
  fs.mkdirSync(dataDir(), { recursive: true });
  writeAtomic(file(), JSON.stringify(all), 0o600);
}

/** Save a key's fields. Stored as one line (the key stores refuse line breaks), and read back to be sure. */
export function setKey(n: Slot, value: Record<string, string>): { where: 'system' | 'file' } {
  const packed = Buffer.from(JSON.stringify(value)).toString('base64');
  const { [n]: _, ...rest } = readFile();
  if (vaultSet(vaultId(n), packed) && vaultGet(vaultId(n)) === packed) {
    writeFile(rest);
    return { where: 'system' };
  }
  writeFile({ ...rest, [n]: packed });
  return { where: 'file' };
}
export function getKey(n: Slot): Record<string, string> | null {
  const packed = readFile()[n] ?? vaultGet(vaultId(n));
  if (!packed) return null;
  try {
    return JSON.parse(Buffer.from(packed, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}
export function deleteKey(n: Slot) {
  const { [n]: _, ...rest } = readFile();
  writeFile(rest);
  vaultDelete(vaultId(n));
}
