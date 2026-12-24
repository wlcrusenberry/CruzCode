// Local storage for the app: conversations (as message trees, so edits and regenerations branch like Claude),
// Projects (instructions + knowledge files + an optional folder), and attachments. Plain JSON files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Msg, ContentPart } from './provider.ts';
import { dataDir, writeAtomic } from './paths.ts';
import { putInTrash, onTrash } from './trash.ts';
import type { TrashItem } from './trash.ts';
import type { Block } from './blocks.ts';

export const DATA_DIR = dataDir();
export const PROJECTS_DIR = process.env.CRUZ_PROJECTS_DIR || path.join(os.homedir(), 'CruzCode Projects');

const dir = (...p: string[]) => {
  const d = path.join(DATA_DIR, ...p);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
export const newId = (prefix = '') => prefix + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');

// ---------- conversations ----------

export type Attachment = { id: string; name: string; mime: string; size: number; kind: 'image' | 'text' | 'document' | 'binary'; chars?: number };

export type Node = {
  id: string;
  parent: string | null;
  role: 'user' | 'assistant';
  createdAt: number;
  /** user: what they typed. assistant: the final answer text (for copying and search). */
  content: string;
  attachments?: Attachment[];
  /** user: the message as sent to the model (attachments expanded). */
  sent?: string | ContentPart[];
  /** assistant: what the window shows (text, thinking, tool cards, …). */
  blocks?: Block[];
  /** assistant: the model-facing messages this turn added (user message included). */
  llm?: Msg[];
  /** assistant: the whole model-facing history after a compaction during this turn (replaces everything before). */
  base?: Msg[];
  model?: string;
  /** assistant: why Auto picked this model. user: sent by CruzCode itself (an automatic fix request). */
  route?: string;
  /** assistant: the kind of task and the server Auto chose (for learning from outcomes). */
  routeKind?: string;
  routeProfile?: string;
  auto?: boolean;
  /** user: the skill this message ran with /name. */
  skill?: string;
  error?: string;
  stopped?: boolean;
  /** assistant: still being written, or cut off because CruzCode closed mid-reply (saved progress shows). */
  interrupted?: boolean;
  usage?: { prompt: number; completion: number };
  ms?: number;
};

export type Conversation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  starred?: boolean;
  projectId?: string | null;
  /** a category in the sidebar's Chats section (categories.json); chats in a project are listed with their project */
  categoryId?: string | null;
  /** chat: Claude.ai-style chat with artifacts. project: the coding agent working in `folder`. */
  mode: 'chat' | 'project';
  /** web, mobile: Code mode building an app with a live preview (appbuild.ts). idea: a chat that shapes an idea into a plan. */
  build?: 'web' | 'mobile' | 'idea';
  folder?: string | null;
  profile?: string;
  model?: string;
  permissionMode?: 'default' | 'acceptEdits' | 'plan' | 'yolo';
  webSearch?: boolean;
  /** the bot this chat is with (bots.ts) */
  botId?: string | null;
  /** started by a bot's schedule, or the bot's chat on Telegram: always Chat mode, nobody at the window */
  via?: 'schedule' | 'telegram';
  nodes: Record<string, Node>;
  /** The leaf of the branch on screen. */
  current: string | null;
};

export type ConversationMeta = Pick<Conversation, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'starred' | 'projectId' | 'categoryId' | 'mode' | 'build' | 'folder' | 'model' | 'permissionMode' | 'botId' | 'via'> & { preview: string };

const convFile = (id: string) => path.join(dir('conversations'), `${id.replace(/[^\w-]/g, '')}.json`);
const convCache = new Map<string, Conversation>();
let metaCache: Map<string, ConversationMeta> | null = null;

/** Repair a conversation read from disk so a hand-edited or damaged file can't crash the app. */
export function normalizeConversation(raw: any, id?: string): Conversation | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const c = raw as Conversation;
  if (typeof c.id !== 'string' || !c.id) {
    if (!id) return undefined;
    c.id = id;
  }
  const nodes: Record<string, Node> = {};
  if (c.nodes && typeof c.nodes === 'object')
    for (const [k, n] of Object.entries(c.nodes as Record<string, any>)) {
      if (!n || typeof n !== 'object' || (n.role !== 'user' && n.role !== 'assistant')) continue;
      n.id = typeof n.id === 'string' ? n.id : k;
      if (typeof n.content !== 'string') n.content = String(n.content ?? '');
      if (n.parent !== null && typeof n.parent !== 'string') n.parent = null;
      if (typeof n.createdAt !== 'number') n.createdAt = 0;
      if (n.blocks !== undefined && !Array.isArray(n.blocks)) delete n.blocks;
      nodes[n.id] = n;
    }
  for (const n of Object.values(nodes)) if (n.parent && !nodes[n.parent]) n.parent = null;
  c.nodes = nodes;
  if (typeof c.current !== 'string' || !nodes[c.current]) c.current = Object.values(nodes).sort((a, b) => b.createdAt - a.createdAt)[0]?.id ?? null;
  if (typeof c.title !== 'string') c.title = 'Untitled';
  if (c.mode !== 'chat' && c.mode !== 'project') c.mode = 'chat';
  if (c.build !== undefined && !(c.mode === 'project' ? ['web', 'mobile'] : ['idea']).includes(c.build)) delete c.build;
  if (typeof c.createdAt !== 'number') c.createdAt = 0;
  if (typeof c.updatedAt !== 'number') c.updatedAt = c.createdAt;
  return c;
}

function metaOf(c: Conversation): ConversationMeta {
  const first = Object.values(c.nodes).find((n) => n.role === 'user' && !n.parent);
  return { id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, starred: c.starred, projectId: c.projectId, categoryId: c.categoryId ?? null, mode: c.mode, build: c.build, folder: c.folder, model: c.model, permissionMode: c.permissionMode, botId: c.botId, via: c.via, preview: (first?.content ?? '').slice(0, 140) };
}

export function listConversations(): ConversationMeta[] {
  if (!metaCache) {
    metaCache = new Map();
    for (const f of fs.readdirSync(dir('conversations'))) {
      if (!f.endsWith('.json')) continue;
      try {
        const c = normalizeConversation(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'conversations', f), 'utf8')), f.slice(0, -5));
        if (c) metaCache.set(c.id, metaOf(c));
      } catch {}
    }
  }
  return [...metaCache.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getConversation(id: string): Conversation | undefined {
  if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) return undefined; // ids only, never a path
  const hit = convCache.get(id);
  if (hit) return hit;
  try {
    const c = normalizeConversation(JSON.parse(fs.readFileSync(convFile(id), 'utf8')), id);
    if (!c) return undefined;
    convCache.set(id, c);
    if (convCache.size > 30) convCache.delete(convCache.keys().next().value!);
    return c;
  } catch {
    return undefined;
  }
}

export function createConversation(init: Partial<Conversation> = {}): Conversation {
  const now = Date.now();
  const c: Conversation = { id: newId('c'), title: 'New chat', createdAt: now, updatedAt: now, mode: 'chat', nodes: {}, current: null, ...init };
  saveConversation(c);
  return c;
}

export function saveConversation(c: Conversation, touch = true) {
  if (touch) c.updatedAt = Date.now();
  convCache.set(c.id, c);
  writeAtomic(convFile(c.id), JSON.stringify(c));
  listConversations();
  metaCache!.set(c.id, metaOf(c));
}

/** Takes back a chat that was made but never got a message. */
export function dropEmpty(id: string) {
  const c = getConversation(id);
  if (!c || Object.keys(c.nodes).length) return;
  convCache.delete(id);
  metaCache?.delete(id);
  fs.rmSync(convFile(id), { force: true });
}

/** Moves the chat to Recently Deleted (restorable for 7 days). */
export function deleteConversation(id: string): TrashItem | undefined {
  const c = getConversation(id);
  convCache.delete(id);
  metaCache?.delete(id);
  if (!c) return undefined;
  return putInTrash('conversation', c.title || 'Untitled chat', { move: [convFile(id)], meta: { id, mode: c.mode, projectId: c.projectId ?? null }, detail: c.mode === 'project' ? 'Code' : 'Chat' });
}

/** Root → leaf list of nodes on the branch ending at `leaf`. */
export function pathTo(c: Conversation, leaf: string | null): Node[] {
  const out: Node[] = [];
  const seen = new Set<string>(); // a cycle in parent links (a damaged file) must not loop forever
  for (let n = leaf ? c.nodes[leaf] : undefined; n && !seen.has(n.id); n = n.parent ? c.nodes[n.parent] : undefined) {
    seen.add(n.id);
    out.unshift(n);
  }
  return out;
}

export function childrenOf(c: Conversation, parent: string | null): Node[] {
  return Object.values(c.nodes).filter((n) => n.parent === parent).sort((a, b) => a.createdAt - b.createdAt);
}

/** The newest leaf under a node: where to land after switching to another version. */
export function deepestLeaf(c: Conversation, id: string): string {
  let cur = id;
  for (;;) {
    const kids = childrenOf(c, cur);
    if (!kids.length) return cur;
    cur = kids[kids.length - 1].id;
  }
}

/** The model-facing history along a branch. */
export function historyOf(c: Conversation, leaf: string | null): Msg[] {
  let h: Msg[] = [];
  for (const n of pathTo(c, leaf)) {
    if (n.role !== 'assistant') continue;
    if (n.base) h = [...n.base];
    else if (n.llm) h.push(...n.llm);
  }
  return h;
}

export function conversationMarkdown(c: Conversation): string {
  const lines = [`# ${c.title}`, '', `_Exported from CruzCode · ${new Date(c.updatedAt).toLocaleString()}_`, ''];
  for (const n of pathTo(c, c.current)) {
    if (n.role === 'user') {
      lines.push('## You', '', n.content);
      for (const a of n.attachments ?? []) lines.push(`- 📎 ${a.name}`);
    } else {
      lines.push(`## CruzCode${n.model ? ` (${n.model})` : ''}`, '');
      for (const b of n.blocks ?? []) {
        if (b.t === 'text') lines.push(b.text);
        else if (b.t === 'tool') lines.push(`> **${b.name}** ${b.summary ?? ''}${b.result ? `\n> \`\`\`\n> ${b.result.split('\n').slice(0, 8).join('\n> ')}\n> \`\`\`` : ''}`);
        else if (b.t === 'picture') lines.push(`_Picture: ${b.att.name}_`);
        else if (b.t === 'error') lines.push(`> ⚠️ ${b.text}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function searchConversations(q: string): { id: string; title: string; snippet: string; updatedAt: number }[] {
  const needle = q.toLowerCase();
  const out: { id: string; title: string; snippet: string; updatedAt: number }[] = [];
  for (const m of listConversations()) {
    if (m.title.toLowerCase().includes(needle)) {
      out.push({ id: m.id, title: m.title, snippet: m.preview, updatedAt: m.updatedAt });
      continue;
    }
    const c = getConversation(m.id);
    if (!c) continue;
    for (const n of Object.values(c.nodes)) {
      const i = n.content.toLowerCase().indexOf(needle);
      if (i >= 0) {
        out.push({ id: m.id, title: m.title, snippet: n.content.slice(Math.max(0, i - 50), i + 90), updatedAt: m.updatedAt });
        break;
      }
    }
    if (out.length >= 50) break;
  }
  return out;
}

/** Forget what's held in memory and read everything from disk again (after a safety copy is put back). */
export function reloadFromDisk() {
  convCache.clear();
  metaCache = null;
  projects = null;
  categories = null;
}

// ---------- sidebar categories: for projects, and for chats that aren't in a project ----------
// Deleting a category never deletes what's in it: those projects and chats just have no category again.

export type CategoryKind = 'projects' | 'chats';
export type Category = { id: string; name: string };
export type Categories = Record<CategoryKind, Category[]>;
const catFile = () => path.join(dir(), 'categories.json');
let categories: Categories | null = null;

export function listCategories(): Categories {
  if (!categories) {
    categories = { projects: [], chats: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(catFile(), 'utf8'));
      for (const k of ['projects', 'chats'] as const)
        if (Array.isArray(raw?.[k])) categories[k] = raw[k].filter((c: any) => c && typeof c.id === 'string' && typeof c.name === 'string').map((c: any) => ({ id: c.id, name: c.name }));
    } catch {}
  }
  return categories;
}
const saveCategories = () => writeAtomic(catFile(), JSON.stringify(listCategories(), null, 1));
/** The whole list as it should be (sync). Nothing is moved out of a category here. */
export function putCategories(c: Categories) {
  categories = c;
  saveCategories();
}
const catName = (name: string) => {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!n) throw new Error('Give the category a name.');
  return n;
};
export function addCategory(kind: CategoryKind, name: string): Category {
  const c = { id: newId('cat'), name: catName(name) };
  listCategories()[kind].push(c);
  saveCategories();
  return c;
}
export function renameCategory(kind: CategoryKind, id: string, name: string): Category {
  const c = listCategories()[kind].find((x) => x.id === id);
  if (!c) throw new Error('That category no longer exists.');
  c.name = catName(name);
  saveCategories();
  return c;
}
/** Move a category up or down the list. */
export function moveCategory(kind: CategoryKind, id: string, to: number) {
  const list = listCategories()[kind];
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw new Error('That category no longer exists.');
  const [c] = list.splice(i, 1);
  list.splice(Math.max(0, Math.min(list.length, to)), 0, c);
  saveCategories();
}
/** Removes the category; its projects or chats stay, with no category. */
export function removeCategory(kind: CategoryKind, id: string): number {
  const cats = listCategories();
  cats[kind] = cats[kind].filter((x) => x.id !== id);
  saveCategories();
  let n = 0;
  if (kind === 'projects') {
    for (const p of listProjects()) if (p.categoryId === id) (delete p.categoryId, n++);
    if (n) saveProjects();
  } else
    for (const m of listConversations())
      if (m.categoryId === id) {
        const c = getConversation(m.id);
        if (c) (delete c.categoryId, saveConversation(c, false), n++);
      }
  return n;
}

// ---------- projects (Claude-style: instructions, knowledge, conversations) ----------

export type Knowledge = { id: string; name: string; size: number; chars: number; addedAt: number };
export type Project = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  /** A folder on disk: conversations in this project can use Project (coding) mode there. */
  folder?: string | null;
  knowledge: Knowledge[];
  createdAt: number;
  updatedAt: number;
  starred?: boolean;
  /** a category in the sidebar's Projects section */
  categoryId?: string | null;
};

const projFile = () => path.join(dir(), 'projects.json');
let projects: Project[] | null = null;

export function listProjects(): Project[] {
  if (!projects) {
    try {
      const raw = JSON.parse(fs.readFileSync(projFile(), 'utf8'));
      projects = Array.isArray(raw) ? raw.filter((p: any) => p && typeof p === 'object' && typeof p.id === 'string') : [];
    } catch (e: any) {
      if (e?.code !== 'ENOENT' && fs.existsSync(projFile())) {
        try {
          fs.copyFileSync(projFile(), `${projFile()}.corrupt-${Date.now()}`);
        } catch {}
      }
      projects = [];
    }
  }
  return projects!;
}
const saveProjects = () => writeAtomic(projFile(), JSON.stringify(listProjects(), null, 1));

export function getProject(id?: string | null) {
  return id ? listProjects().find((p) => p.id === id) : undefined;
}
export function createProject(init: Partial<Project>): Project {
  const now = Date.now();
  const p: Project = { id: newId('p'), name: init.name?.trim() || 'Untitled project', description: '', instructions: '', folder: null, knowledge: [], createdAt: now, updatedAt: now, ...init };
  listProjects().unshift(p);
  saveProjects();
  return p;
}
/** A project exactly as given, new or in place of the one with its id (sync). */
export function putProject(p: Project) {
  const i = listProjects().findIndex((x) => x.id === p.id);
  if (i < 0) listProjects().unshift(p);
  else listProjects()[i] = p;
  saveProjects();
}
export function updateProject(id: string, patch: Partial<Project>) {
  const p = getProject(id);
  if (!p) throw new Error('No such project');
  for (const k of ['name', 'description', 'instructions', 'folder', 'starred', 'categoryId'] as const) if (patch[k] !== undefined) (p as any)[k] = patch[k];
  // filing a project in a category isn't a change to the project
  if (Object.keys(patch).some((k) => k !== 'categoryId')) p.updatedAt = Date.now();
  saveProjects();
  return p;
}
/** Moves the project and its knowledge files to Recently Deleted; its chats stay, moved out of the project (restore moves them back). */
export function deleteProject(id: string): TrashItem | undefined {
  const p = getProject(id);
  if (!p) return undefined;
  projects = listProjects().filter((x) => x.id !== id);
  saveProjects();
  const convIds: string[] = [];
  for (const m of listConversations()) {
    if (m.projectId !== id) continue;
    const c = getConversation(m.id);
    if (c) {
      convIds.push(c.id);
      c.projectId = null;
      saveConversation(c, false);
    }
  }
  return putInTrash('project', p.name, { move: [path.join(DATA_DIR, 'knowledge', id)], meta: { project: p, convIds }, detail: convIds.length ? `${convIds.length} chat${convIds.length > 1 ? 's' : ''}` : undefined });
}
export type DeletePlan = {
  chats: { id: string; title: string }[];
  knowledge: number;
  attachments: number;
  /** Folders on disk that go too; `kept` ones stay, with the reason. */
  folders: { path: string; kept?: string }[];
};

// folders never deleted with a project: they hold far more than one project's files
const BIG_FOLDERS = ['Desktop', 'Documents', 'Downloads', 'Library', 'Applications', 'Pictures', 'Music', 'Movies', 'Public', 'Projects', 'Developer', 'Code', 'src', 'repos', 'OneDrive', 'iCloud Drive'];
const within = (child: string, parent: string) => {
  const r = path.relative(parent, child);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

/** Why `folder` must not be deleted along with a project, or undefined when it may. */
function folderKeepReason(folder: string, projectId: string, convIds: Set<string>): string | undefined {
  const f = path.resolve(folder);
  if (!fs.existsSync(f)) return 'it no longer exists';
  const home = os.homedir();
  for (const special of [home, DATA_DIR, PROJECTS_DIR, path.parse(f).root]) if (within(special, f)) return 'it holds more than this project';
  if (path.dirname(f) === home && BIG_FOLDERS.some((b) => b.toLowerCase() === path.basename(f).toLowerCase())) return 'it is one of your main folders';
  if (f.split(path.sep).filter(Boolean).length < 3) return 'it is too close to the top of the disk';
  for (const p of listProjects()) if (p.id !== projectId && p.folder && (within(path.resolve(p.folder), f) || within(f, path.resolve(p.folder)))) return `the project “${p.name}” uses it`;
  for (const m of listConversations()) {
    if (convIds.has(m.id) || !m.folder || m.mode !== 'project') continue;
    if (within(path.resolve(m.folder), f) || within(f, path.resolve(m.folder))) return `the chat “${m.title}” uses it`;
  }
  return undefined;
}

/** What deleting a project with everything in it would take: its chats, knowledge, attachments and folders. */
export function projectDeletePlan(id: string): DeletePlan | undefined {
  const p = getProject(id);
  if (!p) return undefined;
  const chats = listConversations().filter((m) => m.projectId === id);
  const ids = new Set(chats.map((m) => m.id));
  const cand = [p.folder, ...chats.map((m) => (m.mode === 'project' ? m.folder : null))].filter((f): f is string => !!f).map((f) => path.resolve(f));
  const uniq = [...new Set(cand)].filter((f, _, all) => !all.some((o) => o !== f && within(f, o))); // a folder inside another goes with it
  return {
    chats: chats.map((m) => ({ id: m.id, title: m.title })),
    knowledge: p.knowledge.length,
    attachments: ownAttachments(ids).length,
    folders: uniq.map((f) => ({ path: f, kept: folderKeepReason(f, id, ids) })),
  };
}

/** Attachments used by these chats and no other. */
function ownAttachments(ids: Set<string>): Attachment[] {
  const mine = new Map<string, Attachment>();
  const others = new Set<string>();
  for (const m of listConversations()) {
    const c = getConversation(m.id);
    if (!c) continue;
    for (const n of Object.values(c.nodes)) for (const a of n.attachments ?? []) (ids.has(m.id) ? mine.set(a.id, a) : others.add(a.id));
  }
  return [...mine.values()].filter((a) => !others.has(a.id));
}

/**
 * Deletes a project with everything that belongs to it: its chats, knowledge files, the attachments only its chats
 * used, and its folders on disk (except ones that hold more than this project). All of it goes to Recently Deleted
 * as one item, so it can come back together for 7 days.
 */
export function deleteProjectEverything(id: string): TrashItem | undefined {
  const p = getProject(id);
  const plan = projectDeletePlan(id);
  if (!p || !plan) return undefined;
  const ids = new Set(plan.chats.map((c) => c.id));
  const atts = ownAttachments(ids);
  projects = listProjects().filter((x) => x.id !== id);
  saveProjects();
  for (const cid of ids) {
    convCache.delete(cid);
    metaCache?.delete(cid);
  }
  const folders = plan.folders.filter((f) => !f.kept).map((f) => f.path);
  const move = [
    path.join(DATA_DIR, 'knowledge', id),
    ...[...ids].map((cid) => convFile(cid)),
    ...atts.flatMap((a) => [attachmentPath(a), attachmentPath(a) + '.txt', attachmentPath(a) + '.json']),
    ...folders,
  ];
  const bits = [plan.chats.length && `${plan.chats.length} chat${plan.chats.length > 1 ? 's' : ''}`, p.knowledge.length && `${p.knowledge.length} file${p.knowledge.length > 1 ? 's' : ''}`, folders.length && `${folders.length} folder${folders.length > 1 ? 's' : ''}`].filter(Boolean);
  return putInTrash('project', p.name, { move, meta: { project: p, convIds: [...ids], everything: true, folders }, detail: `Everything${bits.length ? `: ${bits.join(', ')}` : ''}` });
}

/** What can have knowledge files: a project, or a bot (bots.ts adds itself). */
export type KnowledgeOwner = { name: string; kind: 'project' | 'bot'; files: Knowledge[]; save: (files: Knowledge[]) => void };
const owners: ((id: string) => KnowledgeOwner | undefined)[] = [
  (id) => {
    const p = getProject(id);
    return p && { name: p.name, kind: 'project', files: p.knowledge, save: (files) => ((p.knowledge = files), (p.updatedAt = Date.now()), saveProjects()) };
  },
];
export const addKnowledgeOwner = (find: (id: string) => KnowledgeOwner | undefined) => void owners.push(find);
export function knowledgeOwner(id?: string | null): KnowledgeOwner | undefined {
  if (id) for (const find of owners) {
    const o = find(id);
    if (o) return o;
  }
  return undefined;
}

export function addKnowledge(projectId: string, name: string, text: string, size: number): Knowledge {
  const o = knowledgeOwner(projectId);
  if (!o) throw new Error('No such project');
  const k: Knowledge = { id: newId('k'), name, size, chars: text.length, addedAt: Date.now() };
  fs.writeFileSync(path.join(dir('knowledge', projectId), `${k.id}.txt`), text);
  o.save([...o.files, k]);
  return k;
}
/** Moves a knowledge file to Recently Deleted (restorable for 7 days). */
export function removeKnowledge(projectId: string, kid: string): TrashItem | undefined {
  const o = knowledgeOwner(projectId);
  const k = o?.files.find((x) => x.id === kid);
  if (!o || !k) return undefined;
  o.save(o.files.filter((x) => x.id !== kid));
  return putInTrash('knowledge', k.name, { move: [path.join(DATA_DIR, 'knowledge', projectId, `${kid}.txt`)], meta: { projectId, project: o.name, kind: o.kind, entry: k }, detail: o.name });
}
export function knowledgeText(projectId: string, kid: string): string {
  try {
    return fs.readFileSync(path.join(DATA_DIR, 'knowledge', projectId, `${kid}.txt`), 'utf8');
  } catch {
    return '';
  }
}

// ---------- attachments ----------

export function attachmentPath(a: Pick<Attachment, 'id' | 'name'>) {
  return path.join(dir('attachments'), `${a.id}-${a.name.replace(/[^\w.-]+/g, '_').slice(-80)}`);
}
export function saveAttachment(name: string, mime: string, data: Buffer, kind: Attachment['kind'], text?: string): Attachment {
  const a: Attachment = { id: newId('a'), name, mime, size: data.length, kind, chars: text?.length };
  fs.writeFileSync(attachmentPath(a), data);
  if (text !== undefined) fs.writeFileSync(attachmentPath(a) + '.txt', text);
  fs.writeFileSync(attachmentPath(a) + '.json', JSON.stringify(a));
  return a;
}
export function findAttachment(id: string): Attachment | undefined {
  const d = dir('attachments');
  const f = fs.readdirSync(d).find((x) => x.startsWith(id + '-') && x.endsWith('.json'));
  if (!f) return undefined;
  try {
    return JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
  } catch {
    return undefined;
  }
}
export function attachmentText(a: Attachment): string | undefined {
  try {
    return fs.readFileSync(attachmentPath(a) + '.txt', 'utf8');
  } catch {
    return undefined;
  }
}

// Recently Deleted: put records back together when something comes back from the trash.
onTrash('conversation', {
  restore(item) {
    const id = item.meta?.id;
    if (!id) return;
    convCache.delete(id);
    const c = getConversation(id);
    if (!c) return;
    if (c.projectId && !getProject(c.projectId)) c.projectId = null; // its project was deleted meanwhile
    saveConversation(c, false);
  },
});
onTrash('project', {
  restore(item) {
    const p = item.meta?.project as Project | undefined;
    if (!p) return;
    if (!getProject(p.id)) {
      listProjects().unshift({ ...p, updatedAt: Date.now() });
      saveProjects();
    }
    let n = 0;
    for (const cid of (item.meta.convIds ?? []) as string[]) {
      convCache.delete(cid); // deleted with everything: the file just came back
      const c = getConversation(cid);
      if (c && (!c.projectId || item.meta.everything)) {
        c.projectId = p.id;
        saveConversation(c, false);
        n++;
      }
    }
    if (item.meta.everything) {
      const folders = (item.meta.folders ?? []) as string[];
      return [n ? `Its ${n} chat${n > 1 ? 's are' : ' is'} back.` : '', folders.length ? `${folders.length > 1 ? 'Its folders are' : 'Its folder is'} back on disk.` : ''].filter(Boolean).join(' ') || undefined;
    }
    return n ? `Its ${n} chat${n > 1 ? 's are' : ' is'} back in the project.` : undefined;
  },
});
onTrash('knowledge', {
  check(item) {
    if (!knowledgeOwner(item.meta?.projectId)) throw new Error(`“${item.meta?.project ?? ''}”, which this file belonged to, was deleted. Restore ${item.meta?.kind === 'bot' ? 'the bot' : 'the project'} first.`);
  },
  restore(item) {
    const o = knowledgeOwner(item.meta?.projectId);
    const k = item.meta?.entry as Knowledge | undefined;
    if (!o || !k || o.files.some((x) => x.id === k.id)) return;
    o.save([...o.files, k]);
  },
});
