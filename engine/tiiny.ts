// The Tiiny's own controls (not its chat API): which models it has, what is loaded, its store, and free space.
// Every call goes out from here, never from the window, so the key stays in the engine. Errors keep the device's own
// words, with the key cut out of them in case the device repeats it.
import type { Profile } from './config.ts';
import { validId, parseCatalog, parseDevice, parseRunning, parseFit, parseStorage, parseSystem } from './tiinyview.ts';
import type { StoreModel, DeviceModel, Running, Fit, Storage, System } from './tiinyview.ts';

/** One Tiiny as the engine talks to it. Never sent to the window: it holds the key. */
export type Device = { base: string; key: string; headers?: Record<string, string> };

export type TiinyErrorKind =
  | 'unreachable' // refused, no route, no such name
  | 'timeout' // no answer in time
  | 'key' // 401
  | 'locked' // 502 from the device: locked after a restart
  | 'notTiiny' // it answered, but not like a Tiiny
  | 'proxy' // a *.api.tiiny name: TiinyOS on this computer passes chat on, not the model controls
  | 'device' // any other error the device reported
  | 'refused'; // CruzCode's own checks said no

export class TiinyError extends Error {
  kind: TiinyErrorKind;
  status?: number;
  /** What the device said, if anything. */
  words?: string;
  constructor(kind: TiinyErrorKind, message: string, o: { status?: number; words?: string } = {}) {
    super(message);
    this.kind = kind;
    this.status = o.status;
    this.words = o.words;
  }
}
export const refuse = (message: string) => new TiinyError('refused', message);

/** "192.168.1.50/" → "http://192.168.1.50". Throws on anything that isn't a web address. */
export function cleanAddress(input: string): string {
  let s = String(input ?? '').trim();
  if (!s) throw refuse('Enter the Tiiny’s address, such as 192.168.1.50.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw refuse('That isn’t an address. It should look like http://192.168.1.50.');
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) throw refuse('That isn’t an address. It should look like http://192.168.1.50.');
  return u.origin;
}
/** Names that only work on a computer running TiinyOS. */
export const isTiinyName = (base: string) => /\.tiiny(:\d+)?$/i.test(base);

export function deviceOf(p: Profile): Device {
  return { base: cleanAddress(p.url), key: p.apiKey ?? '', headers: p.headers };
}

const enc = (id: string) => encodeURIComponent(checked(id));
const raw = (id: string) => checked(id);
function checked(id: string): string {
  if (!validId(id)) throw refuse('That model id isn’t valid. It should be owner/name.');
  return id;
}

const MAX_JSON = 30_000_000;
async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const c of (res.body ?? []) as any) {
    n += c.length;
    if (n > max) return null; // leaving the loop cancels the download
    parts.push(c);
  }
  return Buffer.concat(parts);
}

/** The device's own words in an error body: error.message, error, or detail. */
export function deviceWords(body: string, key = ''): string {
  let j: any;
  try {
    j = JSON.parse(body);
  } catch {
    return '';
  }
  const pick = (v: any): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => pick(x?.msg ?? x)).filter(Boolean).join('; ') : v && typeof v === 'object' ? pick(v.message ?? v.msg) : '');
  return hideKey((pick(j?.error) || pick(j?.detail) || pick(j?.message)).replace(/\s+/g, ' ').trim(), key).slice(0, 400);
}
const hideKey = (s: string, key: string) => (key.length >= 4 ? s.split(key).join('••••') : s);
const said = (w: string) => (w ? ` It said: “${w}”` : '');

const NOT_TIINY = 'This address isn’t a Tiiny. Another device or a sign-in page answered. Check the IP address in TiinyOS: Settings → Networks.';
const PROXY = 'This connection goes through TiinyOS on this computer, which passes on chats but not the model controls. Use the Tiiny’s IP address instead: TiinyOS → Settings → Networks.';

function failure(dev: Device, status: number, body: string): TiinyError {
  const words = deviceWords(body, dev.key);
  const o = { status, words: words || undefined };
  if (status === 401) return new TiinyError('key', `API key rejected. Copy it again from TiinyOS: your avatar → Settings → API Key.${said(words)}`, o);
  if (status === 502) return new TiinyError('locked', `The Tiiny is locked, which happens after it restarts. Open the TiinyOS app once to unlock it, then try again.${said(words)}`, o);
  if (status === 404 && isTiinyName(dev.base)) return new TiinyError('proxy', PROXY, o);
  if (status >= 300 && status < 400) return new TiinyError('notTiiny', NOT_TIINY, o);
  return new TiinyError('device', words ? `The Tiiny said: “${words}”` : `The Tiiny answered with an error (HTTP ${status}).`, o);
}

async function request(dev: Device, method: 'GET' | 'POST' | 'DELETE', path: string, timeoutMs: number, body?: unknown): Promise<any> {
  const headers: Record<string, string> = { ...(dev.headers ?? {}), Accept: 'application/json' };
  if (dev.key) headers.Authorization = `Bearer ${dev.key}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  let text: string;
  try {
    // never follow a redirect: the key belongs to this address only
    res = await fetch(dev.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    const buf = await readCapped(res, MAX_JSON);
    if (!buf) throw new TiinyError('notTiiny', NOT_TIINY);
    text = buf.toString('utf8');
  } catch (e: any) {
    if (e instanceof TiinyError) throw e;
    const code = String(e?.cause?.code ?? e?.code ?? '');
    if (/^HPE_|ERR_SSL/.test(code)) throw new TiinyError('notTiiny', NOT_TIINY);
    const late = e?.name === 'TimeoutError' || /TIMEOUT|TIMEDOUT/.test(code);
    throw new TiinyError(late ? 'timeout' : 'unreachable', `Can’t reach the Tiiny at ${dev.base}. Check that it is on, on the same network, and that the address is right.${code ? ` (${code})` : ''}`);
  }
  if (!res.ok) throw failure(dev, res.status, text);
  if (!text.trim() && method !== 'GET') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw isTiinyName(dev.base) ? new TiinyError('proxy', PROXY) : new TiinyError('notTiiny', NOT_TIINY);
  }
}
/** A good answer in an unknown shape: also "not a Tiiny". */
function parsed<T>(fn: (j: any) => T, j: any): T {
  try {
    return fn(j);
  } catch (e: any) {
    throw new TiinyError('notTiiny', `This address answered, but not like a Tiiny. ${e?.message ?? ''}`.trim());
  }
}

const V1 = '/api/v1/models';
export const getDevice = async (d: Device): Promise<DeviceModel[]> => parsed(parseDevice, await request(d, 'GET', `${V1}/?including_downloading=true`, 15_000));
export const getRunning = async (d: Device): Promise<Running> => parsed(parseRunning, await request(d, 'GET', `${V1}/running`, 15_000));
export const getFit = async (d: Device, id: string): Promise<Fit> => parseFit(await request(d, 'GET', `${V1}/${enc(id)}/unload_candidate`, 30_000));
export const getStorage = async (d: Device): Promise<Storage> => parsed(parseStorage, await request(d, 'GET', '/api/v1/sys/storage', 5_000));
/** Its own software version and any update to it. Undefined: this Tiiny is too old to say (before 0.1.60). Only reads. */
export async function getSystem(d: Device): Promise<System | undefined> {
  const paths = ['/services/hardware-upgrade/status', '/upgrade/api/v2/versions', '/upgrade/api/v2/device'];
  const got = await Promise.all(paths.map((p) => request(d, 'GET', p, 20_000).catch((e) => e as Error)));
  const said = got.map((x) => (x instanceof Error ? undefined : x));
  const system = parseSystem(said[0], said[1], said[2]);
  if (system) return system;
  const bad = got.find((x) => x instanceof TiinyError && x.status !== 404);
  if (bad) throw bad;
  const proxy = got.find((x) => x instanceof TiinyError && x.kind === 'proxy');
  if (proxy) throw proxy;
  return undefined;
}
export const launch = async (d: Device, id: string) => request(d, 'POST', `${V1}/${enc(id)}/launch`, 120_000, { model_id: id });
export const stop = async (d: Device, id: string) => request(d, 'POST', `${V1}/${enc(id)}/stop`, 120_000);
export const unloadAll = async (d: Device) => request(d, 'POST', `${V1}/unload_all`, 120_000);
export const startDownload = async (d: Device, id: string) => request(d, 'POST', `${V1}/${raw(id)}/download`, 60_000);
export const pauseDownload = async (d: Device, id: string) => request(d, 'POST', `${V1}/${raw(id)}/pause_download`, 30_000);
export const remove = async (d: Device, id: string) => request(d, 'DELETE', `${V1}/${raw(id)}`, 120_000);

// ---------- the store list, kept for a minute per device ----------

const CATALOG_MS = 60_000;
const catalogs = new Map<string, { at: number; key: string; models: StoreModel[] }>();
const loading = new Map<string, Promise<StoreModel[]>>();

export function getCatalog(d: Device, o: { fresh?: boolean; maxAge?: number } = {}): Promise<StoreModel[]> {
  const had = catalogs.get(d.base);
  if (!o.fresh && had && had.key === d.key && Date.now() - had.at < (o.maxAge ?? CATALOG_MS)) return Promise.resolve(had.models);
  const k = `${d.base}\n${d.key}`;
  const going = loading.get(k);
  if (going) return going;
  const p = request(d, 'GET', `${V1}/online_models`, 30_000)
    .then((j) => {
      const models = parsed(parseCatalog, j);
      catalogs.set(d.base, { at: Date.now(), key: d.key, models });
      return models;
    })
    .finally(() => loading.delete(k));
  loading.set(k, p);
  return p;
}
/** The last store list read, however old (for a name or a size), without asking the device. */
export const lastCatalog = (d: Device): StoreModel[] => catalogs.get(d.base)?.models ?? [];

// ---------- icons ----------

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICON_MAX = 1024 * 1024;
const ICONS_KEPT = 400;
/** null: the device has none, or it isn't a picture; not asked again until CruzCode restarts. */
const icons = new Map<string, Buffer | null>();
const iconRetry = new Map<string, number>();

/** A model's picture (no key is sent), or null for the placeholder. */
export async function getIcon(d: Device, id: string): Promise<Buffer | null> {
  const path = `${V1}/online_models/${raw(id)}/icon`;
  const k = d.base + path;
  const had = icons.get(k);
  if (had !== undefined) return had;
  if ((iconRetry.get(k) ?? 0) > Date.now()) return null;
  try {
    const res = await fetch(d.base + path, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      if (res.status !== 404) throw new Error(String(res.status));
      icons.set(k, null);
      return null;
    }
    const b = await readCapped(res, ICON_MAX);
    const good = b && b.length > PNG.length && b.subarray(0, 8).equals(PNG) ? b : null;
    if (icons.size >= ICONS_KEPT) icons.delete(icons.keys().next().value!);
    icons.set(k, good);
    return good;
  } catch {
    iconRetry.set(k, Date.now() + 60_000); // off or locked: try again in a minute, not for every row drawn
    return null;
  }
}
