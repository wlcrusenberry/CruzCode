// /api/tiiny/…: what the Models page and the message box ask for. Answers never hold the API key.
// A paired phone may look (what's installed, the store, a suggestion). Everything that changes the Tiiny, the queue or
// a connection belongs to the app on the computer.
import path from 'node:path';
import type { Profile } from './config.ts';
import type { ModelInfo } from './provider.ts';
import { route } from './router.ts';
import type { TaskKind } from './router.ts';
import { cleanAddress, deviceOf, getCatalog, getDevice, getIcon, getRunning, getStorage, getSystem, isTiinyName, TiinyError } from './tiiny.ts';
import type { Device } from './tiiny.ts';
import { mergeModels } from './tiinyview.ts';
import { createTiinyJobs } from './tiinyjobs.ts';
import type { JobsDeps, Outcome, Timing } from './tiinyjobs.ts';
import { CLEARLY, isMaking, needOf, scoreFor, suggest, suits } from './tiinysuggest.ts';
import type { Need } from './tiinysuggest.ts';
import type { Row, TiinyUpdates } from './tiinyview.ts';

export type TiinyDeps = {
  dataDir: string;
  profiles: () => Record<string, Profile>;
  activeProfile: () => string;
  /** The model lists the connections reported last. */
  models: (profile: string) => ModelInfo[];
  /** Models answering a CruzCode chat (or being checked) now. */
  inUse: () => { url: string; model: string }[];
  attachments: (ids: string[]) => { name: string; image: boolean; chars: number }[];
  /** Ask a connection for its model list again. */
  refresh: (profile: string) => void;
  broadcast: (e: any) => void;
  log: JobsDeps['log'];
  timing?: Partial<Timing>;
};
export type LoadPlan = { profile: string; id: string; name: string; need: Need; text: string; type?: string; edits: boolean };
/** Whether a picture model can also change a picture it is given. */
const canEdit = (m: Row) => /^image-to-image$/i.test(m.type ?? '') || m.features.some((x) => /image editing/i.test(x));
export type Reply = { code: number; body?: any; png?: Buffer };
const ok = (body: any): Reply => ({ code: 200, body });

/** How long the window waits for a change to finish. Longer ones (a load) report through an event. */
const PATIENCE = 20_000;
const ONLY_HERE = 'Only the CruzCode app on this computer can do that.';

const sameTiiny = (url: string, base: string) => {
  try {
    return cleanAddress(url) === base;
  } catch {
    return false;
  }
};

export function tiinyApi(deps: TiinyDeps) {
  const devices = () => {
    const out: { profile: string; label: string; device: Device }[] = [];
    for (const [profile, p] of Object.entries(deps.profiles())) {
      if (p.type !== 'tiiny') continue;
      try {
        out.push({ profile, label: p.label || profile, device: deviceOf(p) });
      } catch {} // an address that isn't one: Settings shows it
    }
    return out;
  };
  const namesAt = (base: string) => devices().filter((d) => d.device.base === base).map((d) => d.profile);
  const jobs = createTiinyJobs({
    file: path.join(deps.dataDir, 'tiiny.json'),
    devices,
    activeProfile: deps.activeProfile,
    inUse: (base) => deps.inUse().filter((u) => sameTiiny(u.url, base)).map((u) => u.model),
    notify: (base, note) => deps.broadcast({ type: 'tiiny', profiles: namesAt(base), note }),
    modelsChanged: (base) => {
      looked.delete(base);
      namesAt(base).forEach(deps.refresh);
    },
    log: deps.log,
    timing: deps.timing,
  });

  const pick = (name: unknown) => {
    const all = devices();
    const want = name ? String(name) : jobs.selected();
    const d = all.find((x) => x.profile === want);
    if (!d) throw new TiinyError('refused', name ? 'That Tiiny isn’t connected any more.' : 'No Tiiny is connected. Add one in Settings → Connections.');
    return d;
  };
  const problem = (e: any) => (e instanceof TiinyError ? { ok: false, kind: e.kind, error: e.message, words: e.words } : { ok: false, kind: 'device', error: String(e?.message ?? e) });

  /** Quick changes answer here; a slow one goes on and its result comes as an event. */
  const settle = async (base: string, work: Promise<Outcome>): Promise<Reply> => {
    let late = false;
    let timer: NodeJS.Timeout | undefined;
    const done = work.then(
      (r) => {
        const ask = r.ask ? (jobs.local({ base, key: '' }).ask ?? undefined) : undefined;
        if (late && (r.ok || ask)) deps.broadcast({ type: 'tiiny', profiles: namesAt(base), ask, note: r.ok ? { kind: 'ok', text: r.ok } : undefined });
        return ok({ ok: true, message: r.ok, ask, queued: r.queued });
      },
      (e) => {
        if (late) deps.broadcast({ type: 'tiiny', profiles: namesAt(base), note: { kind: 'err', text: String(e?.message ?? e) } });
        return ok(problem(e));
      },
    );
    const waited = new Promise<Reply>((r) => {
      timer = setTimeout(() => ((late = true), r(ok({ ok: true, running: true }))), PATIENCE);
    });
    const r = await Promise.race([done, waited]);
    clearTimeout(timer);
    return r;
  };

  // the suggestion looks at the device at most twice a minute while the user types; the Models page always reads fresh
  const looked = new Map<string, { at: number; p: Promise<{ rows: ReturnType<typeof mergeModels>; free?: number }> }>();
  const look = (d: Device) => {
    const had = looked.get(d.base);
    if (had && Date.now() - had.at < 30_000) return had.p;
    const p = (async () => {
      const [dev, run, store, space] = await Promise.all([getDevice(d), getRunning(d), getCatalog(d, { maxAge: 10 * 60_000 }).catch(() => []), getStorage(d).catch(() => null)]);
      const l = jobs.local(d);
      return { rows: mergeModels(store, dev, run, { waiting: l.queue.map((q) => q.id), starting: l.current?.id }), free: space?.free };
    })();
    looked.set(d.base, { at: Date.now(), p });
    return p;
  };

  /** What is waiting on each Tiiny: its own software and its models. Only reads; one that is off says so in `error`. */
  async function updates(profile?: string): Promise<TiinyUpdates[]> {
    return Promise.all(
      devices()
        .filter((d) => !profile || d.profile === profile)
        .map(async ({ profile, label, device }) => {
          const [system, models] = await Promise.all([getSystem(device).then((s) => ({ s, e: '' }), (e) => ({ s: undefined, e: String(e?.message ?? e) })), getDevice(device).catch(() => [])]);
          return {
            profile,
            label,
            system: system.s,
            models: models.filter((m) => m.needUpdate && m.presence === 'installed').map((m) => ({ id: m.id, name: m.name ?? m.id.split('/').pop()! })),
            ...(system.s ? {} : { error: system.e || 'This Tiiny can’t say which version it has. That works from version 0.1.60 on: update it once in the TiinyOS app.' }),
          };
        }),
    );
  }

  /** The chat model last seen loaded on each Tiiny: the one to bring back when a picture model pushed it out. */
  const lastChat = new Map<string, string>();

  /** What suits the message (`suggestion`), or with `act` what must be loaded for it to be answered well (`plan`). */
  async function suggestion(b: any, act = false) {
    const profiles = deps.profiles();
    const auto = !b.model || b.model === '@auto';
    const chosenProfile = String(b.profile || deps.activeProfile());
    const all = devices();
    const d = auto ? (all.find((x) => x.profile === chosenProfile) ?? all.find((x) => x.profile === jobs.selected())) : all.find((x) => x.profile === chosenProfile);
    if (!d) return null;
    const atts = deps.attachments(Array.isArray(b.attachments) ? b.attachments.map(String).slice(0, 50) : []);
    const request = {
      text: String(b.text ?? '').slice(0, 8000),
      mode: b.mode === 'project' ? ('project' as const) : ('chat' as const),
      images: atts.filter((a) => a.image).length,
      names: atts.map((a) => a.name),
      attachedChars: atts.reduce((n, a) => n + a.chars, 0),
    };
    const need = needOf(request);
    let elsewhere: number | undefined;
    if (auto && !isMaking(need)) {
      const others = Object.entries(profiles)
        .filter(([, p]) => p.type !== 'tiiny' && !p.cloud)
        .flatMap(([n, p]) => deps.models(n).map((m) => ({ profile: n, profileType: p.type, model: { ...m, loaded: false } })));
      const r = route(others, { kind: need as TaskKind, label: '', needsTools: request.mode === 'project' });
      if (r && r.score > -100) elsewhere = r.score;
    }
    if (act) looked.delete(d.device.base); // what is loaded this moment decides
    const seen = await look(d.device);
    const talking = seen.rows.filter((m) => m.state === 'loaded' && m.category === 'chat');
    if (talking.length && !talking.some((m) => m.id === lastChat.get(d.device.base))) lastChat.set(d.device.base, talking[0].id);
    if (act) {
      const load = (id: string) => {
        const m = seen.rows.find((r) => r.id === id);
        return m && m.manageable && m.installed && m.state !== 'loaded' ? { profile: d.profile, id: m.id, name: m.name, need, text: '', type: m.type, edits: canEdit(m) } : null;
      };
      if (!auto && b.model !== 'auto') return load(String(b.model)); // the user's own choice
      const chatting = talking.length > 0;
      if (!isMaking(need)) {
        if (b.model === 'auto' && chatting) return null; // "whatever is loaded" is what they asked for
        const pref = b.prefs?.[need];
        if (typeof pref === 'string' && pref) return pref.startsWith(`${d.profile}/`) ? load(pref.slice(d.profile.length + 1)) : null;
        // with no chat model loaded the Tiiny does nothing: it goes first unless another connection is clearly better
        if (!chatting) elsewhere = need === 'chat' || elsewhere === undefined ? undefined : elsewhere - 2 * CLEARLY;
      }
    }
    // Auto never loads a model that may refuse over one that won't: with an unrestricted model for the job on the Tiiny,
    // only those are loaded by themselves. (One the user loaded, picked or set for this kind of task is their choice.)
    const open = (m: Row) => /uncensored|abliterated|heretic/i.test(`${m.id} ${m.name}`);
    let rows = act && seen.rows.some((m) => m.installed && open(m) && suits(m, need)) ? seen.rows.filter((m) => !suits(m, need) || open(m) || m.state === 'loaded') : seen.rows;
    // With no chat model loaded, the one the user normally uses comes back, unless another is clearly better for this.
    if (act && !talking.length && !isMaking(need)) {
      const can = rows.filter((m) => m.installed && m.manageable && suits(m, need));
      const top = Math.max(...can.map((m) => scoreFor(m, need, request.mode)));
      const usual = [profiles[d.profile]?.model, lastChat.get(d.device.base)].map((id) => can.find((m) => m.id === id)).find((m) => m && scoreFor(m, need, request.mode) >= top - CLEARLY);
      if (usual) rows = rows.filter((m) => m === usual || !suits(m, need));
    }
    const s = suggest({ request, rows, free: seen.free, chosen: auto || b.model === 'auto' ? null : String(b.model), elsewhere });
    if (act) {
      if (s?.action !== 'load' || (isMaking(s.need) && s.need !== 'image')) return null;
      const m = seen.rows.find((r) => r.id === s.id)!;
      return { profile: d.profile, id: s.id, name: s.name, need: s.need, text: s.text, type: m.type, edits: canEdit(m) };
    }
    return s && { ...s, profile: d.profile };
  }

  /** The model on the Tiiny to load before this message can be answered well, or null. Only looks. Never throws, never keeps a message waiting long. */
  async function plan(b: { profile: string; model: string; text: string; mode: string; attachments: string[]; prefs?: Record<string, string | undefined> }): Promise<LoadPlan | null> {
    let timer: NodeJS.Timeout | undefined;
    const enough = new Promise<null>((r) => (timer = setTimeout(() => r(null), 6000)));
    try {
      return (await Promise.race([suggestion(b, true), enough])) as LoadPlan | null;
    } catch {
      return null; // through TiinyOS, or not reachable: the message goes on as it would have
    } finally {
      clearTimeout(timer);
    }
  }
  /** Load it, unloading what the Tiiny says is in the way (never a model that is answering someone: that throws). */
  async function bringUp(p: LoadPlan): Promise<void> {
    const d = pick(p.profile).device;
    for (let yes: string[] = []; ; ) {
      const r = await jobs.load(d, p.id, yes);
      if (!r.ask) return;
      yes = [...yes, ...r.ask.unload.map((x) => x.id)];
    }
  }

  /** `action` is what follows /api/tiiny/. */
  async function handle(method: string, action: string, query: URLSearchParams, read: () => Promise<any>, remote: boolean): Promise<Reply> {
    try {
      if (method === 'GET') {
        if (action === 'devices') return ok({ devices: devices().map((d) => ({ profile: d.profile, label: d.label, address: d.device.base })), selected: jobs.selected() ?? null });
        if (action === 'updates') return ok({ ok: true, updates: await updates(query.get('profile') || undefined) });
        if (action === 'icon') {
          const png = await getIcon(pick(query.get('profile')).device, query.get('id') ?? '');
          return png ? { code: 200, png } : { code: 404, body: { error: 'No icon' } };
        }
        if (action === 'state' || action === 'store') {
          const d = pick(query.get('profile'));
          if (action === 'store')
            try {
              return ok({ ok: true, models: await getCatalog(d.device, { fresh: query.get('fresh') === '1' }) });
            } catch (e: any) {
              return ok(problem(e));
            }
          const about = { profile: d.profile, label: d.label, address: d.device.base };
          try {
            return ok({ ok: true, ...about, ...(await jobs.state(d.device)) });
          } catch (e: any) {
            return ok({ ...problem(e), ...about, ...jobs.local(d.device) });
          }
        }
        return { code: 404, body: { error: 'not found' } };
      }
      if (method !== 'POST') return { code: 405, body: { error: 'method' } };
      if (action === 'suggest') return ok({ suggestion: await suggestion(await read()).catch(() => null) }); // advice only: never an error
      if (remote) return { code: 403, body: { error: ONLY_HERE } };
      const b = await read();
      if (action === 'test') return ok(await test(b));
      if (action === 'select') {
        jobs.select(String(b.profile ?? ''));
        return ok({ ok: true });
      }
      const d = pick(b.profile).device;
      const id = String(b.id ?? '');
      const confirmed = () => {
        if (b.confirmed !== true) throw new TiinyError('refused', 'This needs the user’s confirmation.');
      };
      looked.delete(d.base);
      switch (action) {
        case 'load':
          return await settle(d.base, jobs.load(d, id, Array.isArray(b.unload) ? b.unload.map(String) : []));
        case 'load-cancel':
          return await settle(d.base, jobs.loadCancel(d));
        case 'unload':
          return await settle(d.base, jobs.unload(d, id));
        case 'unload-all':
          return await settle(d.base, jobs.unloadEverything(d));
        case 'download':
          return await settle(d.base, jobs.download(d, id));
        case 'pause':
          return await settle(d.base, jobs.pause(d, id));
        case 'resume':
          return await settle(d.base, jobs.resume(d, id));
        case 'cancel':
          return await settle(d.base, jobs.cancel(d, id));
        case 'delete':
          confirmed();
          return await settle(d.base, jobs.delete(d, id));
        case 'update':
          confirmed();
          return await settle(d.base, jobs.update(d, id));
        case 'queue-remove':
          jobs.queueRemove(d, id);
          return ok({ ok: true });
        case 'queue-resume':
          jobs.queueResume(d);
          return ok({ ok: true });
        case 'queue-clear':
          jobs.queueClear(d);
          return ok({ ok: true });
        case 'forget-lost':
          jobs.forgetLost(d, id);
          return ok({ ok: true });
      }
      return { code: 404, body: { error: 'not found' } };
    } catch (e: any) {
      if (e instanceof TiinyError) return ok(problem(e));
      throw e;
    }
  }

  /** Test connection: read-only, with an address and key that may not be saved yet. */
  async function test(b: any) {
    try {
      const base = cleanAddress(String(b.url ?? ''));
      const saved = b.name ? deps.profiles()[String(b.name)] : undefined;
      let key = String(b.apiKey ?? '').trim();
      if (key.startsWith('••••') || (!key && saved?.type === 'tiiny' && saved.apiKey)) {
        // the saved key only goes back to the Tiiny it was saved for, never to a new address
        if (!saved || saved.type !== 'tiiny' || cleanAddress(saved.url) !== base) return { ok: false, kind: 'key', error: 'The address changed, so enter the API key again (the saved key only goes to the Tiiny it was saved for).' };
        key = saved.apiKey ?? '';
      }
      const r = await getRunning({ base, key });
      const n = r.running.length;
      return { ok: true, message: `Connected to the Tiiny at ${base}. ${n ? `${n} model${n === 1 ? ' is' : 's are'} loaded.` : 'No model is loaded.'}`, controls: !isTiinyName(base) };
    } catch (e: any) {
      return problem(e);
    }
  }

  return { handle, updates, plan, bringUp, close: jobs.close, devicesChanged: () => (looked.clear(), jobs.devicesChanged()) };
}
