// What syncs between two paired computers, and how two versions of it become one (Settings → Sync).
//
// Everything is an item with a key and a fingerprint: a chat (c:<id>), a project's details (p:<id>), a bot (b:<id>), the
// sidebar's categories (cats) and your instructions (you). What only makes sense on one computer stays out of both the
// item and its fingerprint: folders on disk, the chosen connection and model, Auto-approve, a bot's schedules and Telegram.
// Files that belong to items (attachments, knowledge) never change once made, so they are copied when missing.
//
// Chats are trees of messages with ids of their own, so two versions of a chat become one with every message of both.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from './store.ts';
import type { Conversation, Node, Project, Categories, Knowledge } from './store.ts';
import { listBots, getBot, putBot, deleteBot, botFields } from './bots.ts';
import type { Bot } from './bots.ts';

export type Item = { k: string; h: string; at: number; n: number; name: string };
/** An item as it travels: `v` is what syncs, `x` hints for a computer that has never seen it. */
export type Sent = { k: string; v: any; x?: any; h: string };
/** What both computers had after the last sync: fingerprints, and the small values a three-way merge needs. */
export type Base = { rev: string; items: Record<string, { h: string; v?: any }> };
export type Kept = { at: number; what: string; text: string; from: string };
export type You = { aboutMe: string; appendSystemPrompt: string };
export type DataHost = {
  busy: (conv: string) => boolean;
  you: () => You;
  setYou: (y: You) => void;
  hasProfile: (name: string) => boolean;
  /** a chat was replaced or removed: whatever the engine holds for it is out of date */
  convChanged: (id: string) => void;
};

const ID = /^[\w-]{1,80}$/;
export const okKey = (k: unknown): k is string => typeof k === 'string' && (/^[cpb]:[\w-]{1,80}$/.test(k) || k === 'cats' || k === 'you');

/** JSON with sorted keys and without empty values, so the same content always has the same fingerprint. */
export function stable(v: any): string {
  if (Array.isArray(v)) return `[${v.map((x) => stable(x ?? null)).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined && v[k] !== null).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
const print = (s: string) => crypto.createHash('sha256').update(s).digest('base64url').slice(0, 32);
const same = (a: any, b: any) => stable(a ?? null) === stable(b ?? null);

// ---------- items as they travel ----------
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const idOr = (v: unknown) => (typeof v === 'string' && ID.test(v) ? v : undefined);

const convOut = (c: Conversation) => ({
  id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, starred: c.starred || undefined, projectId: c.projectId || undefined, categoryId: c.categoryId || undefined,
  mode: c.mode, build: c.build, webSearch: c.webSearch || undefined, botId: c.botId || undefined, via: c.via, nodes: c.nodes, current: c.current,
});
const convExtra = (c: Conversation) => ({ profile: c.profile, model: c.model, folder: c.folder ? path.basename(c.folder.replace(/\\/g, '/')) : undefined });
const files = (l: Knowledge[]) => l.map((k) => ({ id: k.id, name: k.name, size: k.size, chars: k.chars, addedAt: k.addedAt }));
const projOut = (p: Project) => ({
  id: p.id, name: p.name, description: p.description, instructions: p.instructions, knowledge: files(p.knowledge ?? []), createdAt: p.createdAt, updatedAt: p.updatedAt, starred: p.starred || undefined, categoryId: p.categoryId || undefined,
});
const botOut = (b: Bot) => {
  const { profile: _p, model: _m, ...f } = botFields(b);
  return { id: b.id, ...f, knowledge: files(b.knowledge), starred: b.starred || undefined, createdAt: b.createdAt, updatedAt: b.updatedAt };
};
const catsOut = () => ({ projects: store.listCategories().projects.map((c) => ({ ...c })), chats: store.listCategories().chats.map((c) => ({ ...c })) });

/** Checked again on arrival: ids that become file names must be ids. */
const cleanFiles = (l: any): Knowledge[] =>
  (Array.isArray(l) ? l : []).filter((k) => k && idOr(k.id)).slice(0, 2000).map((k) => ({ id: k.id, name: text(k.name, 300) || 'file', size: time(k.size), chars: time(k.chars), addedAt: time(k.addedAt) }));
function cleanConv(id: string, v: any): Conversation {
  const nodes: Record<string, Node> = {};
  for (const [k, n] of Object.entries((v?.nodes ?? {}) as Record<string, any>)) {
    if (!ID.test(k) || !n || typeof n !== 'object' || n.id !== k) continue;
    if (n.attachments !== undefined) n.attachments = (Array.isArray(n.attachments) ? n.attachments : []).filter((a: any) => a && idOr(a.id) && typeof a.name === 'string');
    if (Array.isArray(n.blocks)) n.blocks = n.blocks.filter((b: any) => b && typeof b === 'object' && (b.t !== 'picture' || idOr(b.att?.id)));
    nodes[k] = n;
  }
  const c = store.normalizeConversation({ ...v, id, nodes, projectId: idOr(v?.projectId) ?? null, categoryId: idOr(v?.categoryId) ?? null, botId: idOr(v?.botId) ?? null });
  if (!c) throw new Error('That chat arrived damaged.');
  c.title = c.title.slice(0, 500);
  return c;
}

// ---------- which attachments and knowledge files an item needs ----------
function convRefs(c: Conversation): string[] {
  const out = new Set<string>();
  for (const n of Object.values(c.nodes)) {
    for (const a of n.attachments ?? []) if (idOr(a?.id)) out.add(`a:${a.id}`);
    for (const b of n.blocks ?? []) if (b.t === 'picture' && idOr(b.att?.id)) out.add(`a:${b.att.id}`);
  }
  return [...out];
}
const REF = /^(a:[\w-]{1,80}|k:[\w-]{1,80}\/[\w-]{1,80})$/;
const FILE = /^(attachments\/\w[\w.-]{0,200}|knowledge\/[\w-]{1,80}\/[\w-]{1,80}\.txt)$/;
const attDir = () => path.join(store.DATA_DIR, 'attachments');
const attNames = () => {
  try {
    return fs.readdirSync(attDir());
  } catch {
    return [];
  }
};

export function syncData(host: DataHost) {
  // chats are read and fingerprinted again only when their file changed
  const seen = new Map<string, { stamp: string; item: Item; refs: string[]; v: any }>();
  const chat = (id: string) => {
    let stamp = '';
    try {
      const st = fs.statSync(path.join(store.DATA_DIR, 'conversations', `${id}.json`));
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
    const had = seen.get(id);
    if (had?.stamp === stamp) return had;
    const c = store.getConversation(id);
    if (!c) return null;
    const s = stable(convOut(c));
    const one = { stamp, item: { k: `c:${id}`, h: print(s), at: c.updatedAt, n: s.length, name: c.title }, refs: convRefs(c), v: { title: c.title, starred: c.starred || undefined, projectId: c.projectId || undefined, categoryId: c.categoryId || undefined } };
    seen.set(id, one);
    return one;
  };
  const small = (k: string, v: any, at: number, name: string): Item => {
    const s = stable(v);
    return { k, h: print(s), at, n: s.length, name };
  };
  const youOut = () => ({ aboutMe: host.you().aboutMe || undefined, appendSystemPrompt: host.you().appendSystemPrompt || undefined });

  /** Everything here, and what can't be touched now (a chat being answered). */
  function manifest(): { items: Item[]; busy: string[] } {
    const items: Item[] = [];
    const busy: string[] = [];
    for (const m of store.listConversations()) {
      if (!ID.test(m.id)) continue;
      const it = chat(m.id)?.item;
      if (it) items.push(it);
      if (host.busy(m.id)) busy.push(`c:${m.id}`);
    }
    for (const p of store.listProjects()) if (ID.test(p.id)) items.push(small(`p:${p.id}`, projOut(p), p.updatedAt, p.name));
    for (const b of listBots()) if (ID.test(b.id)) items.push(small(`b:${b.id}`, botOut(b), b.updatedAt, b.name));
    items.push(small('cats', catsOut(), 0, 'Categories'), small('you', youOut(), 0, 'Your instructions'));
    return { items, busy };
  }
  function current(k: string): { h: string | null; v?: any; x?: any } {
    const id = k.slice(2);
    if (k.startsWith('c:')) {
      const c = store.getConversation(id);
      const h = c && chat(id)?.item.h;
      return c && h ? { h, v: convOut(c), x: convExtra(c) } : { h: null };
    }
    const p = k.startsWith('p:') ? store.getProject(id) : undefined;
    const b = k.startsWith('b:') ? getBot(id) : undefined;
    const v = p ? projOut(p) : b ? botOut(b) : k === 'cats' ? catsOut() : k === 'you' ? youOut() : undefined;
    return v ? { h: print(stable(v)), v, ...(b ? { x: { profile: b.profile, model: b.model } } : {}) } : { h: null };
  }
  const get = (k: string): Sent | null => {
    const c = okKey(k) ? current(k) : { h: null };
    return c.h ? { k, h: c.h, v: (c as any).v, x: (c as any).x } : null;
  };
  /** The small values kept with the last sync's fingerprints. */
  const baseValue = (k: string) => (k.startsWith('c:') ? chat(k.slice(2))?.v : current(k).v);

  /** Knowledge files taken off a list go to Recently Deleted; the rest of the list is as given. */
  const dropFiles = (owner: string, had: Knowledge[], next: Knowledge[]) => {
    for (const k of had) if (!next.some((x) => x.id === k.id)) store.removeKnowledge(owner, k.id);
  };

  /** Put one item in place. `expect` is the fingerprint it must still have here (null: it must not exist). */
  function put(s: { k: string; v: any; x?: any; expect: string | null }): string | null {
    if (!okKey(s.k) || !s.v || typeof s.v !== 'object') return 'It arrived damaged.';
    const id = s.k.slice(2);
    if (s.k.startsWith('c:') && host.busy(id)) return 'It is being answered now.';
    if (current(s.k).h !== s.expect) return 'It changed while syncing.';
    if (s.k.startsWith('c:')) {
      const c = cleanConv(id, s.v);
      const mine = store.getConversation(id);
      const profile = mine ? mine.profile : typeof s.x?.profile === 'string' && host.hasProfile(s.x.profile) ? s.x.profile : undefined;
      c.profile = profile;
      c.model = mine ? mine.model : profile || s.x?.model === '@auto' ? text(s.x?.model, 200) || undefined : '@auto';
      c.folder = mine ? mine.folder : folderHere(s.x?.folder);
      c.permissionMode = mine?.permissionMode;
      store.saveConversation(c, false);
      host.convChanged(id);
    } else if (s.k.startsWith('p:')) {
      const mine = store.getProject(id);
      const knowledge = cleanFiles(s.v.knowledge);
      if (mine) dropFiles(id, mine.knowledge ?? [], knowledge);
      store.putProject({
        id, name: text(s.v.name, 300) || 'Untitled project', description: text(s.v.description, 20_000), instructions: text(s.v.instructions, 400_000), knowledge, folder: mine?.folder ?? null,
        createdAt: time(s.v.createdAt), updatedAt: time(s.v.updatedAt), ...(s.v.starred === true ? { starred: true } : {}), ...(idOr(s.v.categoryId) ? { categoryId: s.v.categoryId } : {}),
      });
    } else if (s.k.startsWith('b:')) {
      const mine = getBot(id);
      const knowledge = cleanFiles(s.v.knowledge);
      if (mine) dropFiles(id, mine.knowledge, knowledge);
      const here = typeof s.x?.profile === 'string' && host.hasProfile(s.x.profile);
      putBot({ ...s.v, id, knowledge, profile: mine ? mine.profile : here ? s.x.profile : undefined, model: mine ? mine.model : here ? s.x?.model : undefined, schedules: mine?.schedules ?? [], telegram: mine?.telegram });
    } else if (s.k === 'cats') {
      const list = (l: any) => (Array.isArray(l) ? l : []).filter((c: any) => c && idOr(c.id) && typeof c.name === 'string').slice(0, 500).map((c: any) => ({ id: c.id, name: text(c.name, 60) }));
      store.putCategories({ projects: list(s.v.projects), chats: list(s.v.chats) });
    } else host.setYou({ aboutMe: text(s.v.aboutMe, 100_000), appendSystemPrompt: text(s.v.appendSystemPrompt, 400_000) });
    return null;
  }
  /** A coding chat's folder: the one of that name among this computer's projects, if there is one. */
  function folderHere(name: unknown): string | null {
    const n = text(name, 200);
    if (!n || n !== path.basename(n) || n.startsWith('.')) return null;
    const f = path.join(store.PROJECTS_DIR, n);
    return fs.existsSync(f) ? f : null;
  }
  /** To Recently Deleted, like a delete by hand. A project's folder on disk is never touched. */
  function remove(k: string, expect: string): string | null {
    if (!/^[cpb]:/.test(k) || !okKey(k)) return 'It arrived damaged.';
    const id = k.slice(2);
    if (k.startsWith('c:') && host.busy(id)) return 'It is being answered now.';
    const h = current(k).h;
    if (h === null) return null;
    if (h !== expect) return 'It changed while syncing.';
    if (k.startsWith('c:')) (store.deleteConversation(id), host.convChanged(id));
    else if (k.startsWith('p:')) store.deleteProject(id);
    else deleteBot(id);
    return null;
  }

  // ---------- attachments and knowledge files ----------
  function needed(only?: string[]): string[] {
    const out = new Set<string>();
    const wants = only && new Set(only);
    for (const m of store.listConversations()) if (!wants || wants.has(`c:${m.id}`)) for (const r of chat(m.id)?.refs ?? []) out.add(r);
    for (const o of [...store.listProjects(), ...listBots()]) if (!wants || wants.has(`p:${o.id}`) || wants.has(`b:${o.id}`)) for (const k of o.knowledge ?? []) if (ID.test(o.id) && idOr(k.id)) out.add(`k:${o.id}/${k.id}`);
    return [...out];
  }
  function missing(): string[] {
    const all = attNames().filter((n) => n.endsWith('.json'));
    const have = new Set(all.map((n) => n.split('-')[0])); // quick: ids rarely hold a dash
    return needed().filter((r) => (r[0] === 'a' ? !have.has(r.slice(2)) && !all.some((n) => n.startsWith(`${r.slice(2)}-`)) : !fs.existsSync(path.join(store.DATA_DIR, 'knowledge', `${r.slice(2)}.txt`))));
  }
  /** The files behind these references, the one that marks an attachment as complete last. */
  function filesFor(refs: string[]): { f: string; size: number }[] {
    const names = attNames();
    const out: { f: string; size: number }[] = [];
    const add = (f: string) => {
      try {
        const st = fs.lstatSync(path.join(store.DATA_DIR, f));
        if (st.isFile() && FILE.test(f)) out.push({ f, size: st.size });
      } catch {}
    };
    for (const r of refs.slice(0, 20_000)) {
      if (!REF.test(r)) continue;
      if (r[0] === 'k') add(`knowledge/${r.slice(2)}.txt`);
      else names.filter((n) => n.startsWith(`${r.slice(2)}-`) && !n.endsWith('.part')).sort((a, b) => Number(a.endsWith('.json')) - Number(b.endsWith('.json'))).forEach((n) => add(`attachments/${n}`));
    }
    return out;
  }
  function read(f: string, at: number, len: number): Buffer {
    if (!FILE.test(f)) throw new Error('That isn’t a file that syncs.');
    const fd = fs.openSync(path.join(store.DATA_DIR, f), 'r');
    try {
      const b = Buffer.alloc(len);
      return b.subarray(0, fs.readSync(fd, b, 0, len, at));
    } finally {
      fs.closeSync(fd);
    }
  }
  /** One piece of a file this computer is missing. Nothing that exists is ever written over. */
  function write(f: string, at: number, data: Buffer, last: boolean, wanted: (ref: string) => boolean) {
    const m = f.match(/^attachments\/([\w-]+?)-|^knowledge\/(.+)\.txt$/);
    if (!FILE.test(f) || !m) throw new Error('That isn’t a file that syncs.');
    const ref = m[2] ? `k:${m[2]}` : [...f.slice(12).matchAll(/-/g)].map((x) => `a:${f.slice(12, 12 + x.index)}`).find(wanted);
    if (!ref || !wanted(ref)) throw new Error('That file isn’t needed here.');
    const to = path.join(store.DATA_DIR, f);
    if (fs.existsSync(to)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const part = `${to}.part`;
    if (at === 0) fs.writeFileSync(part, data);
    else {
      if (fs.statSync(part).size !== at) throw new Error('A piece of a file went missing.');
      fs.appendFileSync(part, data);
    }
    if (last) fs.renameSync(part, to);
  }

  /** Changes whenever something that syncs may have changed. Cheap: looks at times, reads nothing. */
  function pulse(): string {
    const at = (f: string) => {
      try {
        return fs.statSync(path.join(store.DATA_DIR, f)).mtimeMs;
      } catch {
        return 0;
      }
    };
    const l = store.listConversations();
    return print([at('conversations'), at('projects.json'), at('bots.json'), at('categories.json'), stable(youOut()), l.length, l.some((m) => host.busy(m.id)) ? Date.now() : ''].join('|'));
  }
  return { manifest, get, put, remove, baseValue, needed, missing, filesFor, read, write, pulse };
}

// ---------- comparing and merging (pure) ----------
export type Plan = { get: Item[]; put: Item[]; merge: { k: string; here: Item; there: Item }[]; dropHere: Item[]; dropThere: Item[]; skipped: string[] };

export function planSync(here: { items: Item[]; busy: string[] }, there: { items: Item[]; busy: string[] }, base: Record<string, { h: string }>): Plan {
  const p: Plan = { get: [], put: [], merge: [], dropHere: [], dropThere: [], skipped: [] };
  const L = new Map(here.items.map((i) => [i.k, i]));
  const R = new Map(there.items.filter((i) => okKey(i.k)).map((i) => [i.k, i]));
  const busy = new Set([...here.busy, ...there.busy]);
  for (const k of new Set([...L.keys(), ...R.keys()])) {
    const l = L.get(k);
    const r = R.get(k);
    const was = base[k]?.h;
    if (l && r && l.h === r.h) continue;
    if (busy.has(k)) p.skipped.push((l ?? r)!.name);
    else if (l && r) was === l.h ? p.get.push(r) : was === r.h ? p.put.push(l) : p.merge.push({ k, here: l, there: r });
    else if (l) (was === l.h ? p.dropHere : p.put).push(l); // unchanged since both had it: it was deleted there. Changed since: it stays
    else if (r) (was === r.h ? p.dropThere : p.get).push(r);
  }
  return p;
}

const empty = (v: any) => v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length);
/** Field by field: what only one side changed wins; if both did, the newer side's. `clash` hears about the loser. */
function merge3(base: any, a: any, b: any, aNewer: boolean, clash: (field: string, lost: any, lostIsA: boolean) => void = () => {}): any {
  const out: any = {};
  for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (same(a[f], b[f])) out[f] = a[f];
    else if (base ? same(a[f], base[f]) : empty(a[f])) out[f] = b[f];
    else if (base ? same(b[f], base[f]) : empty(b[f])) out[f] = a[f];
    else {
      out[f] = aNewer ? a[f] : b[f];
      clash(f, aNewer ? b[f] : a[f], !aNewer);
    }
  }
  return out;
}
/** Lists of things with ids: everything either side has, minus what one side removed since they last agreed. */
function mergeList<T extends { id: string }>(base: T[] | undefined, a: T[], b: T[], aNewer: boolean): T[] {
  const A = new Map(a.map((x) => [x.id, x]));
  const B = new Map(b.map((x) => [x.id, x]));
  const O = new Map((base ?? []).map((x) => [x.id, x]));
  const [first, second] = aNewer ? [a, b] : [b, a];
  const out: T[] = [];
  for (const id of new Set([...first, ...second].map((x) => x.id))) {
    const x = A.get(id);
    const y = B.get(id);
    const o = O.get(id);
    if (x && y) out.push(same(x, y) ? x : o && same(x, o) ? y : o && same(y, o) ? x : aNewer ? x : y);
    else if (!o || !same(x ?? y, o)) out.push((x ?? y)!);
  }
  return out;
}
/** The same message on both sides: the finished one, or the one with more in it. */
function betterNode(a: Node, b: Node): Node {
  if (!!a.interrupted !== !!b.interrupted) return a.interrupted ? b : a;
  return stable(b).length > stable(a).length ? b : a;
}

/** One version from two. `aNewer`: which side was changed last, with the clocks' difference taken out. */
export function mergeItem(k: string, base: any, a: any, b: any, aNewer: boolean, clash: (field: string, lost: any, lostIsA: boolean) => void): any {
  if (k.startsWith('c:')) {
    const nodes: Record<string, Node> = {};
    for (const id of new Set([...Object.keys(a.nodes ?? {}), ...Object.keys(b.nodes ?? {})])) nodes[id] = a.nodes[id] && b.nodes[id] ? betterNode(a.nodes[id], b.nodes[id]) : (a.nodes[id] ?? b.nodes[id]);
    const pick = (v: any) => ({ title: v.title, starred: v.starred, projectId: v.projectId, categoryId: v.categoryId });
    const newer = aNewer ? a : b;
    return { ...newer, ...merge3(base, pick(a), pick(b), aNewer), nodes, createdAt: Math.min(a.createdAt, b.createdAt), updatedAt: Math.max(a.updatedAt, b.updatedAt) };
  }
  if (k === 'cats') return { projects: mergeList(base?.projects, a.projects, b.projects, aNewer), chats: mergeList(base?.chats, a.chats, b.chats, aNewer) };
  if (k === 'you') return merge3(base, a, b, aNewer, clash);
  const { knowledge: ka, updatedAt: ua, createdAt: ca, ...ra } = a;
  const { knowledge: kb, updatedAt: ub, createdAt: cb, ...rb } = b;
  return { ...merge3(base, ra, rb, aNewer, clash), knowledge: mergeList(base?.knowledge, ka ?? [], kb ?? [], aNewer), createdAt: Math.min(ca, cb), updatedAt: Math.max(ua, ub) };
}
