// Shared memory across chats (Settings → Instructions, off by default): when it's on, the model in any chat knows
// what other chats and projects exist, gets the one you name, and can look any of them up with three read-only tools.
import { listConversations, getConversation, listProjects, getProject, pathTo, knowledgeText } from './store.ts';
import type { Conversation, Project } from './store.ts';
import { obj } from './tools/types.ts';
import type { Tool } from './tools/types.ts';

const INDEX_CHATS = 40; // most recent chats listed in the prompt
const NAMED_BUDGET = 12_000; // characters of a chat or project you named, added to the prompt
const READ_LIMIT = 24_000; // characters a ReadChat returns

const norm = (s: string) => s.toLowerCase().replace(/[“”"'`]/g, '').replace(/\s+/g, ' ').trim();
const when = (t: number) => new Date(t).toISOString().slice(0, 10);
const UNNAMED = new Set(['new chat', 'untitled', 'untitled chat', '']);

/** A chat's messages on its current branch, as plain text: what was asked and what was answered. */
export function chatTranscript(c: Conversation, limit = READ_LIMIT): string {
  const lines = pathTo(c, c.current).map((n) => `${n.role === 'user' ? 'USER' : 'ASSISTANT'}: ${(n.content ?? '').trim() || (n.role === 'assistant' ? '(worked with tools)' : '')}`);
  let text = lines.join('\n\n');
  if (text.length > limit) {
    // keep how it started and how it ended
    const head = Math.floor(limit * 0.3);
    text = text.slice(0, head) + `\n\n[… ${text.length - limit} characters in the middle left out …]\n\n` + text.slice(-(limit - head));
  }
  return text;
}

function chatHeader(c: Conversation): string {
  const p = c.projectId ? getProject(c.projectId) : undefined;
  return `Chat “${c.title}” (id ${c.id}; ${c.mode === 'project' ? `Code mode${c.folder ? ` in ${c.folder}` : ''}` : 'Chat mode'}${p ? `; project “${p.name}”` : ''}; last updated ${when(c.updatedAt)})`;
}

/** A project: what it is, its instructions, files and chats, and the start of its knowledge files. */
export function projectSummary(p: Project, limit = NAMED_BUDGET): string {
  const chats = listConversations().filter((m) => m.projectId === p.id);
  const parts = [
    `Project “${p.name}” (id ${p.id}${p.folder ? `; folder ${p.folder}` : ''}; updated ${when(p.updatedAt)})`,
    p.description ? `Description: ${p.description}` : '',
    p.instructions ? `Instructions:\n${p.instructions}` : '',
    chats.length ? `Chats in it:\n${chats.map((m) => `- “${m.title}” (id ${m.id}, ${when(m.updatedAt)}): ${m.preview.slice(0, 120)}`).join('\n')}` : 'No chats yet.',
    p.knowledge.length ? `Knowledge files: ${p.knowledge.map((k) => k.name).join(', ')}` : '',
  ].filter(Boolean);
  let text = parts.join('\n\n');
  for (const k of p.knowledge) {
    if (text.length > limit - 500) break;
    const body = knowledgeText(p.id, k.id).slice(0, Math.min(3000, limit - text.length - 200));
    if (body) text += `\n\n--- ${k.name} (start) ---\n${body}`;
  }
  return text.slice(0, limit);
}

/** Find a chat by id, exact title, or a title containing the words. */
export function findChat(ref: string, exclude?: string): Conversation | undefined {
  const r = norm(ref);
  if (!r) return undefined;
  const metas = listConversations().filter((m) => m.id !== exclude);
  const hit = metas.find((m) => m.id === ref.trim()) ?? metas.find((m) => norm(m.title) === r) ?? metas.find((m) => norm(m.title).includes(r)) ?? metas.find((m) => r.includes(norm(m.title)) && !UNNAMED.has(norm(m.title)));
  return hit ? getConversation(hit.id) : undefined;
}

export function findProject(ref: string): Project | undefined {
  const r = norm(ref);
  if (!r) return undefined;
  const all = listProjects();
  return all.find((p) => p.id === ref.trim()) ?? all.find((p) => norm(p.name) === r) ?? all.find((p) => norm(p.name).includes(r));
}

/** Chats whose title or messages match the words of `q`, best first. */
export function searchChats(q: string, exclude?: string, max = 10): { c: Conversation; score: number; snippet: string }[] {
  const words = norm(q).split(' ').filter((w) => w.length > 2);
  if (!words.length) return [];
  const out: { c: Conversation; score: number; snippet: string }[] = [];
  for (const m of listConversations()) {
    if (m.id === exclude) continue;
    const c = getConversation(m.id);
    if (!c) continue;
    const title = norm(c.title);
    const body = Object.values(c.nodes).map((n) => n.content ?? '').join('\n');
    const low = body.toLowerCase();
    let score = 0;
    let at = -1;
    for (const w of words) {
      if (title.includes(w)) score += 3;
      const i = low.indexOf(w);
      if (i >= 0) {
        score += 1;
        if (at < 0) at = i;
      }
    }
    if (score) out.push({ c, score, snippet: at >= 0 ? body.slice(Math.max(0, at - 80), at + 160).replace(/\s+/g, ' ') : m.preview });
  }
  return out.sort((a, b) => b.score - a.score || b.c.updatedAt - a.c.updatedAt).slice(0, max);
}

/**
 * The prompt section: the list of other chats and projects, plus the content of any you named in this message
 * (so even a model that doesn't use tools knows what you mean).
 */
export function crossChatContext(convId: string, userText: string, budget = NAMED_BUDGET * 2): string {
  const others = listConversations().filter((m) => m.id !== convId);
  const projects = listProjects();
  if (!others.length && !projects.length) return '';
  const lines = [
    '# Your other chats and projects',
    'The user turned on shared memory: you can see their other chats and projects. When they refer to one ("the chat about…", "my X project", "what we decided before"), find it in the lists below and read it with ReadChat or ReadProject (or SearchChats when unsure which one) before answering. Say which chat or project you used.',
  ];
  if (projects.length) lines.push(`Projects:\n${projects.slice(0, 30).map((p) => `- “${p.name}” (id ${p.id})${p.description ? `: ${p.description.slice(0, 100)}` : ''}`).join('\n')}`);
  if (others.length)
    lines.push(
      `Recent chats:\n${others
        .slice(0, INDEX_CHATS)
        .map((m) => `- “${m.title}” (id ${m.id}, ${m.mode === 'project' ? 'Code' : 'Chat'}, ${when(m.updatedAt)}${m.projectId ? `, project ${getProject(m.projectId)?.name ?? ''}` : ''})`)
        .join('\n')}${others.length > INDEX_CHATS ? `\n(${others.length - INDEX_CHATS} older chats: use SearchChats)` : ''}`,
    );

  // the chats and projects this message names, word for word
  const said = ` ${norm(userText)} `;
  let left = budget;
  const named: string[] = [];
  for (const p of projects) {
    const n = norm(p.name);
    if (n.length < 3 || !said.includes(n) || left < 2000) continue;
    const t = projectSummary(p, Math.min(NAMED_BUDGET, left));
    named.push(t);
    left -= t.length;
  }
  for (const m of others) {
    const n = norm(m.title);
    if (n.length < 4 || UNNAMED.has(n) || !said.includes(n) || left < 2000) continue;
    const c = getConversation(m.id);
    if (!c) continue;
    const t = `${chatHeader(c)}\n${chatTranscript(c, Math.min(NAMED_BUDGET, left))}`;
    named.push(t);
    left -= t.length;
  }
  if (named.length) lines.push(`The user's message names these; here is what they contain:\n\n${named.join('\n\n=====\n\n')}`);
  return lines.join('\n\n');
}

/** The tools: look up other chats and projects. Read-only; never the current chat. */
export function crossChatTools(convId: string): Tool[] {
  return [
    {
      name: 'SearchChats',
      description: "Search the user's other chats (titles and messages) for words. Returns the best matches with their ids and a snippet. Use it to find the chat the user is referring to.",
      parameters: obj({ query: { type: 'string', description: 'Words to look for' } }, ['query']),
      readOnly: true,
      summarize: (i) => String(i.query ?? ''),
      async run(i) {
        const hits = searchChats(String(i.query ?? ''), convId);
        if (!hits.length) return `No other chat matches "${i.query}". Try other words, or check the list of chats in your instructions.`;
        return hits.map((h) => `- “${h.c.title}” (id ${h.c.id}, ${when(h.c.updatedAt)}): …${h.snippet}…`).join('\n');
      },
    },
    {
      name: 'ReadChat',
      description: "Read another of the user's chats: its messages, start to end. Give its id (from the list or SearchChats) or its title.",
      parameters: obj({ chat: { type: 'string', description: 'The chat id or title' } }, ['chat']),
      readOnly: true,
      summarize: (i) => String(i.chat ?? ''),
      async run(i) {
        const ref = String(i.chat ?? '');
        if (ref.trim() === convId) return 'That is this chat: its messages are already above.';
        const c = findChat(ref, convId);
        if (!c) return `No chat matches "${ref}". Use SearchChats to find it.`;
        return `${chatHeader(c)}\n\n${chatTranscript(c)}`;
      },
    },
    {
      name: 'ReadProject',
      description: "Read one of the user's projects: its description, instructions, chats and knowledge files. Give its id or name.",
      parameters: obj({ project: { type: 'string', description: 'The project id or name' } }, ['project']),
      readOnly: true,
      summarize: (i) => String(i.project ?? ''),
      async run(i) {
        const p = findProject(String(i.project ?? ''));
        if (!p) return `No project matches "${i.project}". Projects: ${listProjects().map((x) => `“${x.name}”`).join(', ') || 'none'}.`;
        return projectSummary(p, READ_LIMIT);
      },
    },
  ];
}
