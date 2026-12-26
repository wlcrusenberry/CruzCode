// The Tiiny Model Store, the parts that only work on data: reading the device's answers (any field can be missing),
// joining the store's list with the device's, categories, search, sorting, space and time left. No network and no
// Node imports: the engine and the window both use this file, so they always agree on what a model's state is.

export type Category = 'chat' | 'image' | 'audio' | '3d' | 'video' | 'other';
export const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'image', label: 'Image' },
  { id: 'audio', label: 'Audio' },
  { id: '3d', label: '3D' },
  { id: 'video', label: 'Video' },
  { id: 'other', label: 'Other' },
];
const TYPES: Record<string, Category> = {
  'text generation': 'chat',
  'image-text-to-text': 'chat',
  'text-to-image': 'image',
  'image-to-image': 'image',
  'text-to-speech': 'audio',
  asr: 'audio',
  'music generation': 'audio',
  'image-to-3d': '3d',
  'text-to-video': 'video',
};
export const categoryOf = (type?: string): Category => TYPES[String(type ?? '').trim().toLowerCase()] ?? 'other';

/** A model in the Tiiny's store list. Only `id` and `name` are certain. */
export type StoreModel = {
  id: string;
  name: string;
  type?: string;
  params?: string;
  desc?: string;
  features: string[];
  input: string[];
  output: string[];
  contextWindow?: number;
  npu?: number;
  loadTime?: string;
  downloads?: number;
  likes?: number;
  rank?: number;
  /** ms */
  created?: number;
  updated?: number;
  /** Download size in bytes (the largest build). */
  size?: number;
  updateTitle?: string;
  updateDesc?: string;
};
export type Presence = 'installed' | 'absent' | 'paused' | 'failed' | 'downloading';
/** A row of the device's own list. */
export type DeviceModel = { id: string; name?: string; type?: string; presence: Presence; status: string; progress?: number; needUpdate: boolean; size?: number; npu?: number; version?: string; error?: string };
export type Instance = { id: string; ready: boolean; progress?: number; npu?: number; active: number };
export type Running = { running: Instance[]; pending: string[] };
export type Fit = { unloadRequired: boolean; unload: string[]; npuRequired?: number; npuAvailable?: number };
export type Storage = { total?: number; used?: number; free: number };

export type ModelState = 'available' | 'queued' | 'starting' | 'downloading' | 'paused' | 'failed' | 'installed' | 'loading' | 'loaded';
export type Row = StoreModel & {
  state: ModelState;
  /** Download or load progress, 0-100. */
  progress?: number;
  needUpdate: boolean;
  installed: boolean;
  /** On the device but not in the store: the user imported it. */
  imported: boolean;
  /** Requests it is answering now. */
  active: number;
  version?: string;
  /** The space it takes on the device now, when the device says. */
  onDevice?: number;
  category: Category;
  /** False when its id isn't in the owner/name form the device's addresses need. */
  manageable: boolean;
};

// ---------- reading what the device sends ----------

const str = (v: any): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return undefined;
  return v.trim() || undefined;
};
const num = (v: any): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? parseFloat(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const pos = (v: any) => {
  const n = num(v);
  return n !== undefined && n >= 0 ? n : undefined;
};
const strings = (v: any): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(str).filter((x): x is string => !!x);
const time = (v: any) => {
  const n = num(v);
  return n && n > 0 ? (n > 1e12 ? n : n * 1000) : undefined;
};
const pct = (v: any) => {
  const n = num(v);
  return n === undefined ? undefined : Math.max(0, Math.min(100, n));
};

/** Exactly "owner/name", each part letters, digits, "_", "." and "-", and neither "." nor "..". */
export function validId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length > 300 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(id)) return false;
  return id.split('/').every((p) => p !== '.' && p !== '..');
}
export const shortName = (id: string) => id.split('/').pop() || id;

export function parseCatalog(raw: any): StoreModel[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : null;
  if (!list) throw new Error('The store list came back in a form CruzCode doesn’t know.');
  const out = new Map<string, StoreModel>();
  for (const m of list) {
    if (!m || typeof m !== 'object' || !validId(m.model_id) || out.has(m.model_id)) continue;
    const tags: any[] = (Array.isArray(m.tags) ? m.tags : []).filter((t: any) => t && typeof t === 'object');
    const bySize = [...tags].sort((a, b) => (num(b.size) ?? 0) - (num(a.size) ?? 0));
    const note = bySize.find((t) => str(t.update_title) || str(t.update_desc));
    out.set(m.model_id, {
      id: m.model_id,
      name: str(m.name) ?? shortName(m.model_id),
      type: str(m.type),
      params: str(m.params),
      desc: str(m.desc),
      features: strings(m.supported),
      input: strings(m.input),
      output: strings(m.output),
      contextWindow: pos(m.context_window) || undefined,
      npu: pos(m.npu_usage),
      loadTime: str(m.load_time),
      downloads: pos(m.downloads),
      likes: pos(m.likes),
      rank: num(m.recommend_rank),
      created: time(m.created_time),
      updated: time(m.udpate_time ?? m.update_time), // the device really spells it "udpate_time"
      size: num(bySize[0]?.size) || undefined,
      updateTitle: str(note?.update_title),
      updateDesc: str(note?.update_desc),
    });
  }
  return [...out.values()];
}

export function presenceOf(status: unknown): Presence {
  const s = String(status ?? '').trim().toLowerCase();
  if (['', 'downloaded', 'running', 'stopped', 'loading', 'unloading'].includes(s)) return 'installed';
  if (s === 'not_downloaded') return 'absent';
  if (s === 'download_stop' || s.includes('pause')) return 'paused';
  if (s === 'error') return 'failed';
  return 'downloading';
}

export function parseDevice(raw: any): DeviceModel[] {
  const list = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : null;
  if (!list) throw new Error('The list of models on the device came back in a form CruzCode doesn’t know.');
  const out: DeviceModel[] = [];
  for (const m of list) {
    const id = str(m?.id);
    if (!id || out.some((x) => x.id === id)) continue;
    out.push({
      id,
      name: str(m.display_name),
      type: str(m.type),
      presence: presenceOf(m.status),
      status: String(m.status ?? '').trim().toLowerCase(),
      progress: pct(m.progress),
      needUpdate: m.need_update === true,
      size: pos(m.size) || undefined,
      npu: pos(m.npu_usage),
      version: str(m.version),
      error: str(m.error_message) ?? str(m.error?.message) ?? str(m.error) ?? str(m.detail),
    });
  }
  return out;
}

export function parseRunning(raw: any): Running {
  if (!raw || typeof raw !== 'object' || !raw.instances || typeof raw.instances !== 'object') throw new Error('The list of loaded models came back in a form CruzCode doesn’t know.');
  const idOf = (x: any) => (typeof x === 'string' ? x : str(x?.model_id));
  const running: Instance[] = [];
  for (const r of Array.isArray(raw.instances.running) ? raw.instances.running : []) {
    const id = idOf(r);
    if (!id) continue;
    const status = str(r?.status)?.toLowerCase();
    const progress = pct(r?.progress);
    running.push({ id, ready: (!status || status === 'running') && (progress === undefined || progress >= 100), progress, npu: pos(r?.npu_usage), active: pos(r?.active_request_count) ?? 0 });
  }
  const pending = [...(Array.isArray(raw.instances.pending) ? raw.instances.pending : []), ...(Array.isArray(raw.pending) ? raw.pending : [])].map(idOf).filter((x): x is string => !!x);
  return { running, pending: [...new Set(pending)] };
}

export function parseFit(raw: any): Fit {
  const ids = Array.isArray(raw?.model_id) ? raw.model_id : raw?.model_id ? [raw.model_id] : [];
  return { unloadRequired: raw?.unload_required === true, unload: [...new Set(ids.filter((x: any) => typeof x === 'string' && x))] as string[], npuRequired: pos(raw?.npu_required), npuAvailable: pos(raw?.npu_available) };
}

export function parseStorage(raw: any): Storage {
  const d = raw?.data ?? raw;
  const total = pos(d?.total_bytes);
  const used = pos(d?.used_bytes);
  const free = pos(d?.remaining_bytes) ?? (total !== undefined && used !== undefined ? Math.max(0, total - used) : undefined);
  if (free === undefined) throw new Error('The Tiiny didn’t say how much space is free.');
  return { total, used, free };
}

// ---------- the Tiiny's own software ----------

/** The software on the Tiiny itself (TiinyOS's "service"), and whether a newer one is waiting. */
export type System = { current: string; available: boolean; latest?: string; subtitle?: string; notes?: string; required?: boolean; busy?: boolean; restart?: boolean; /** it couldn't ask its update server */ offline?: boolean };
/** One Tiiny's updates: its own and its models'. */
export type TiinyUpdates = { profile: string; label: string; system?: System; models: { id: string; name: string }[]; /** why the Tiiny's own version isn't known */ error?: string };

/** Notes are written in Markdown; they are shown as plain words, with a link's address beside its name. */
const plainNotes = (s: string) => s.replace(/\[([^\]\n]*)\]\(([^)\s]*)\)/g, '$1 ($2)').replace(/\*\*|__/g, '').replace(/^#+ +/gm, '').replace(/^[-*] +/gm, '• ').trim().slice(0, 4000);
/** `status`: what is installed and offered. `versions`: the notes. `device`: whether it can reach its update server. Any may be missing. */
export function parseSystem(status: any, versions: any, device: any): System | undefined {
  const s = status?.data;
  const v = versions?.data;
  const d = device?.data;
  const current = str(s?.current_version) ?? str(d?.versions?.current) ?? str(v?.current_version);
  if (!current) return undefined;
  const latest = str(s?.available_version) ?? str(v?.latest);
  // the Tiiny decides whether that is newer; version numbers aren't compared here
  const targets: unknown[] = Array.isArray(v?.version_selection?.target_versions) ? v.version_selection.target_versions : [];
  const available = typeof s?.update_available === 'boolean' ? s.update_available : targets.length > 0;
  const info = (Array.isArray(v?.versions) ? v.versions : []).map((x: any) => x?.info ?? x).find((x: any) => str(x?.version) === latest);
  const reach = Array.isArray(d?.backend_connectivity) ? d.backend_connectivity : [];
  return {
    current,
    available,
    ...(available ? { latest, subtitle: str(info?.subtitle), notes: str(info?.description) && plainNotes(info.description), required: info?.required === true || undefined } : {}),
    busy: (str(d?.activity?.status) ?? 'idle') !== 'idle' || undefined,
    restart: d?.reboot_pending === true || undefined,
    offline: d?.network?.status === 'offline' || (reach.length > 0 && reach.every((x: any) => x?.reachable === false)) || undefined,
  };
}

// ---------- joining the lists ----------

export const npuUsed = (r: Running) => Math.round(r.running.reduce((n, x) => n + (x.npu ?? 0), 0));

/** Store + device + what's loaded + CruzCode's queue → one row per model. */
export function mergeModels(store: StoreModel[], device: DeviceModel[], running: Running, queue: { waiting?: string[]; starting?: string } = {}): Row[] {
  const dev = new Map(device.map((d) => [d.id, d]));
  const inst = new Map(running.running.map((r) => [r.id, r]));
  const pending = new Set(running.pending);
  const row = (m: StoreModel, d: DeviceModel | undefined, imported: boolean): Row => {
    const run = inst.get(m.id);
    let state: ModelState = 'available';
    let progress: number | undefined;
    if (d?.presence === 'installed' || (!d && run)) {
      if (run?.ready) state = 'loaded';
      else if (run || pending.has(m.id) || d?.status === 'loading') (state = 'loading'), (progress = run?.progress ?? (d?.status === 'loading' ? d.progress : undefined));
      else state = 'installed';
    } else if (d?.presence === 'downloading') (state = 'downloading'), (progress = d.progress);
    else if (d?.presence === 'paused') (state = 'paused'), (progress = d.progress);
    else if (d?.presence === 'failed') state = 'failed';
    if (state === 'available' || state === 'failed') {
      if (queue.starting === m.id) state = 'starting';
      else if (queue.waiting?.includes(m.id)) state = 'queued';
    }
    const installed = state === 'installed' || state === 'loading' || state === 'loaded';
    return { ...m, type: m.type ?? d?.type, size: m.size ?? d?.size, npu: m.npu ?? d?.npu ?? run?.npu, state, progress, needUpdate: installed && !!d?.needUpdate, installed, imported, active: run?.active ?? 0, version: d?.version, onDevice: installed ? d?.size : undefined, category: categoryOf(m.type ?? d?.type), manageable: validId(m.id) };
  };
  const out = store.map((m) => row(m, dev.get(m.id), false));
  const known = new Set(store.map((m) => m.id));
  for (const d of device) if (!known.has(d.id) && d.presence !== 'absent') out.push(row({ id: d.id, name: d.name ?? shortName(d.id), features: [], input: [], output: [] }, d, true));
  return out;
}

// ---------- browsing ----------

export type Sort = 'recommended' | 'downloads' | 'likes' | 'newest' | 'smallest' | 'name';
export const SORTS: { id: Sort; label: string }[] = [
  { id: 'recommended', label: 'Recommended' },
  { id: 'downloads', label: 'Most downloaded' },
  { id: 'likes', label: 'Most liked' },
  { id: 'newest', label: 'Newest' },
  { id: 'smallest', label: 'Smallest download' },
  { id: 'name', label: 'Name' },
];

/** Every word typed must be somewhere in the name, id, description, type or features. */
export function matches(m: StoreModel, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [m.name, m.id, m.desc, m.type, ...m.features].filter(Boolean).join('\n').toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function sortModels<T extends StoreModel>(list: T[], by: Sort): T[] {
  const name = (a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || a.id.localeCompare(b.id);
  // a model without the value goes last, whichever way the list runs
  const on = (get: (m: T) => number | undefined, dir: 1 | -1) => (a: T, b: T) => {
    const x = get(a);
    const y = get(b);
    if (x === undefined || y === undefined) return x === y ? name(a, b) : x === undefined ? 1 : -1;
    return (x - y) * dir || name(a, b);
  };
  const cmp = { recommended: on((m) => m.rank, 1), downloads: on((m) => m.downloads, -1), likes: on((m) => m.likes, -1), newest: on((m) => m.created, -1), smallest: on((m) => m.size, 1), name }[by] ?? name;
  return [...list].sort(cmp);
}

export type Browse = { q: string; category: Category | 'all'; hideInstalled: boolean; sort: Sort };
/** The rows to show, and how many each category has under the same search. */
export function browse(rows: Row[], o: Browse): { rows: Row[]; counts: Record<Category | 'all', number> } {
  const found = rows.filter((m) => (!o.hideInstalled || !m.installed) && matches(m, o.q));
  const counts = { all: found.length, chat: 0, image: 0, audio: 0, '3d': 0, video: 0, other: 0 };
  for (const m of found) counts[m.category]++;
  return { rows: sortModels(o.category === 'all' ? found : found.filter((m) => m.category === o.category), o.sort), counts };
}

// ---------- space and time ----------

/** Kept free on the device on top of a download. */
export const SPARE_BYTES = 2 * 1024 ** 3;
/** What a download still has to fetch: a paused one only what is left. */
export const bytesLeft = (m: { size?: number; state?: ModelState; progress?: number }) => ((m.size ?? 0) * (m.state === 'paused' || m.state === 'downloading' ? 100 - (m.progress ?? 0) : 100)) / 100;
/** Bytes missing for a download (0: it fits). */
export const shortBy = (need: number, free: number) => Math.max(0, Math.ceil(need + SPARE_BYTES - free));
export const gb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.ceil(n / 1024 ** 2))} MB`);

export type Sample = { at: number; progress: number };
const WINDOW_MS = 4 * 60_000;
/** Add a reading, keeping the last few minutes. A drop (a resumed download) starts over. */
export function addSample(list: Sample[], at: number, progress: number): Sample[] {
  const last = list[list.length - 1];
  if (last && progress < last.progress) return [{ at, progress }];
  return [...list.filter((s) => at - s.at <= WINDOW_MS), { at, progress }];
}
/** Seconds left, from how fast progress rose lately; undefined until there is enough to go by. */
export function timeLeft(list: Sample[]): number | undefined {
  const a = list[0];
  const b = list[list.length - 1];
  if (!a || b.at - a.at < 8000 || b.progress <= a.progress) return undefined;
  return Math.round(((100 - b.progress) * (b.at - a.at)) / (b.progress - a.progress) / 1000);
}
export function sayTime(s: number): string {
  if (s < 60) return 'under a minute left';
  const m = Math.round(s / 60);
  if (m < 60) return `about ${m} min left`;
  const h = Math.floor(m / 60);
  return `about ${h} h${m % 60 ? ` ${m % 60} min` : ''} left`;
}

// ---------- what can be done now ----------

export type Action = 'load' | 'unload' | 'download' | 'pause' | 'resume' | 'cancel' | 'update' | 'delete';
export type Ctx = { free?: number; busy?: string; offline?: boolean; phone?: boolean; otherDownload?: string; inUse?: string[]; storeDown?: boolean };

/** The main button for a model's state. */
export const mainAction = (m: Row): Action | null =>
  ({ available: 'download', queued: null, starting: null, downloading: 'pause', paused: 'resume', failed: 'download', installed: 'load', loading: null, loaded: 'unload' })[m.state] as Action | null;

/** Why an action can't be done now, or '' if it can. */
export function whyNot(m: Row, action: Action, c: Ctx): string {
  if (c.phone) return 'Do this in the CruzCode app on your computer. A paired phone can only look.';
  if (!m.manageable) return 'This model’s id isn’t in the form the Tiiny’s controls need, so manage it in TiinyOS.';
  if (c.offline) return 'The Tiiny isn’t answering.';
  if (c.busy) return `Wait for the Tiiny to finish: ${c.busy}`;
  const used = m.active > 0 ? `Another app is using it now (${m.active} request${m.active === 1 ? '' : 's'}).` : c.inUse?.includes(m.id) ? 'A CruzCode chat is using it now.' : '';
  const space = (need: number) => (c.free === undefined ? '' : shortBy(need, c.free) ? `Not enough space: free ${gb(shortBy(need, c.free))} more first.` : '');
  switch (action) {
    case 'unload':
      return used;
    case 'delete':
      return m.state === 'loaded' ? 'Unload it before deleting it.' : m.state === 'loading' ? 'It is loading. Wait, then unload it before deleting it.' : used;
    case 'update':
      if (m.state !== 'installed') return 'Unload it before updating it.';
      if (c.storeDown || m.imported) return 'The store can’t be read, so the new version might not download.';
      return used || (c.otherDownload ? `Wait for the download of ${c.otherDownload} first.` : '') || space((m.size ?? 0) - (m.onDevice ?? 0));
    case 'download':
    case 'resume':
      if (action === 'resume' && c.otherDownload) return `One download at a time: ${c.otherDownload} is downloading.`;
      return space(bytesLeft(m));
    default:
      return '';
  }
}

/** Does this model make pictures? (a model as connections list it) */
export const makesPictures = (m: { chat?: boolean; type?: string }) => m.chat === false && /^\s*(?:text|image)-to-image\s*$/i.test(m.type ?? '');
