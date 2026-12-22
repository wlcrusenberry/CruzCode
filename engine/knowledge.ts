// Project knowledge search. When a project's files fit in the model's context they all go in, as before. When
// they don't (a small local model, a big set of files), CruzCode splits them into passages and gives the model only
// the passages that match the question:
//   - keyword search (BM25), always available, no model needed;
//   - plus meaning search, when the model server also offers an embedding model (e.g. Ollama's
//     nomic-embed-text): passage vectors are computed once and cached on disk.
// The model can also search for more itself with the KnowledgeSearch tool.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { knowledgeOwner, knowledgeText, DATA_DIR } from './store.ts';
import type { Provider, ModelInfo } from './provider.ts';
import { obj } from './tools/types.ts';
import type { Tool } from './tools/types.ts';

const CHUNK = 1400;
const OVERLAP = 200;
const STOP = new Set(
  'a an and are as at be but by for from has have i if in into is it its of on or that the their them then there these they this to was were will with you your we our not no do does did what which who how when where why can could should would about'.split(' '),
);

export type Chunk = { kid: string; name: string; i: number; text: string; hash: string; tf: Map<string, number>; len: number };
type Index = { sig: string; chunks: Chunk[]; df: Map<string, number>; avg: number; vectors?: { model: string; v: (number[] | null)[] } };
const cache = new Map<string, Index>();

export function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((w) => w.length > 1 && !STOP.has(w));
}

/** Split text into overlapping passages, breaking at paragraph or line ends where possible. */
export function chunkText(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let pos = 0;
  while (pos < text.length) {
    let end = Math.min(text.length, pos + CHUNK);
    if (end < text.length) {
      const para = text.lastIndexOf('\n\n', end);
      const line = text.lastIndexOf('\n', end);
      const cut = para > pos + CHUNK / 2 ? para : line > pos + CHUNK / 2 ? line : end;
      end = cut;
    }
    const piece = text.slice(pos, end).trim();
    if (piece) out.push({ text: piece, start: pos });
    if (end >= text.length) break;
    pos = Math.max(end - OVERLAP, pos + 1);
  }
  return out;
}

function totalChars(projectId: string): number {
  return (knowledgeOwner(projectId)?.files ?? []).reduce((n, k) => n + (k.chars ?? 0), 0);
}

export function knowledgeIndex(projectId: string): Index {
  const p = knowledgeOwner(projectId);
  const sig = (p?.files ?? []).map((k) => k.id).join(',');
  const hit = cache.get(projectId);
  if (hit && hit.sig === sig) return hit;
  const chunks: Chunk[] = [];
  for (const k of p?.files ?? []) {
    const text = knowledgeText(projectId, k.id);
    chunkText(text).forEach((c, i) => {
      const toks = tokenize(`${k.name} ${c.text}`);
      const tf = new Map<string, number>();
      for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
      chunks.push({ kid: k.id, name: k.name, i, text: c.text, hash: crypto.createHash('sha1').update(c.text).digest('hex'), tf, len: toks.length });
    });
  }
  const df = new Map<string, number>();
  for (const c of chunks) for (const t of c.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const idx: Index = { sig, chunks, df, avg: chunks.reduce((n, c) => n + c.len, 0) / Math.max(1, chunks.length) };
  cache.set(projectId, idx);
  return idx;
}

function bm25(idx: Index, query: string): number[] {
  const q = [...new Set(tokenize(query))];
  const N = idx.chunks.length;
  const k1 = 1.4;
  const b = 0.75;
  return idx.chunks.map((c) => {
    let s = 0;
    for (const t of q) {
      const f = c.tf.get(t);
      if (!f) continue;
      const n = idx.df.get(t) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * c.len) / (idx.avg || 1)));
    }
    return s;
  });
}

const cosine = (a: number[], b: number[]) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
};

/** The passages that best match the query, as many as fit in `budgetChars`, in document order. */
export function searchKnowledge(projectId: string, query: string, budgetChars: number, queryVec?: number[] | null): Chunk[] {
  const idx = knowledgeIndex(projectId);
  if (!idx.chunks.length) return [];
  const lex = bm25(idx, query);
  const maxLex = Math.max(...lex, 0);
  const useVec = !!(queryVec && idx.vectors && idx.vectors.v.length === idx.chunks.length);
  const score = idx.chunks.map((c, i) => {
    const l = maxLex > 0 ? lex[i] / maxLex : 0;
    if (!useVec) return l;
    const v = idx.vectors!.v[i];
    return 0.4 * l + 0.6 * (v ? Math.max(0, cosine(queryVec!, v)) : 0);
  });
  // only passages reasonably close to the best match: leftover room is not padded with unrelated text
  const top = Math.max(...score, 0);
  const order = idx.chunks
    .map((_, i) => i)
    .filter((i) => score[i] > 0 && score[i] >= top * 0.35)
    .sort((a, b) => score[b] - score[a]);
  const picked: number[] = [];
  let left = budgetChars;
  for (const i of order) {
    const n = idx.chunks[i].text.length + 60;
    if (n > left) continue;
    picked.push(i);
    left -= n;
    if (left < 300) break;
  }
  return picked.sort((a, b) => a - b).map((i) => idx.chunks[i]);
}

/** The knowledge part of the system prompt: everything when it fits, else the passages relevant to `query`. */
export function knowledgeForPrompt(projectId: string, query: string, budgetChars: number, queryVec?: number[] | null): string {
  const p = knowledgeOwner(projectId);
  if (!p?.files.length) return '';
  const head = p.kind === 'bot' ? 'Your knowledge files' : 'Project knowledge';
  if (totalChars(projectId) <= budgetChars) {
    const docs = p.files.map((k) => `<document name="${k.name.replace(/"/g, "'")}">\n${knowledgeText(projectId, k.id)}\n</document>`);
    return `## ${head}\nFiles the user added to this ${p.kind}. Use them when relevant.\n\n${docs.join('\n\n')}`;
  }
  const hits = searchKnowledge(projectId, query, budgetChars, queryVec);
  const list = p.files.map((k) => `- ${k.name} (${Math.round((k.chars ?? 0) / 1000)}k characters)`).join('\n');
  const body = hits.length
    ? hits.map((c) => `<excerpt document="${c.name.replace(/"/g, "'")}" part="${c.i + 1}">\n${c.text}\n</excerpt>`).join('\n\n')
    : '(No passage matched this message. Use KnowledgeSearch with other words if the files may help.)';
  return `## ${head}\nThe ${p.kind}'s files are too long to include whole, so these are the passages that best match the user's message. To find more, call the KnowledgeSearch tool with a question or keywords.\n\nFiles:\n${list}\n\nRelevant passages:\n${body}`;
}

/** Whether the project's knowledge is bigger than what fits (so search is in use). */
export const needsSearch = (projectId: string | null | undefined, budgetChars: number) => !!projectId && totalChars(projectId) > budgetChars;

// ---------- meaning search (embeddings) ----------

/** An embedding model among the server's models, if it has one. */
export function embeddingModel(models: ModelInfo[]): string | undefined {
  return models.find((m) => /embed|bge-|\bbge\b|e5-|gte-|minilm|arctic-embed/i.test(m.id) || m.type === 'embedding')?.id;
}

const vecFile = (projectId: string, model: string) => path.join(DATA_DIR, 'knowledge', projectId, `vectors-${model.replace(/[^\w.-]+/g, '_')}.json`);

/** Compute (or load) passage vectors for a project. Cached by passage hash, so only new text is embedded. */
export async function embedKnowledge(projectId: string, provider: Provider, model: string, signal?: AbortSignal): Promise<void> {
  const idx = knowledgeIndex(projectId);
  if (idx.vectors?.model === model && idx.vectors.v.every(Boolean)) return;
  let saved: Record<string, number[]> = {};
  try {
    saved = JSON.parse(fs.readFileSync(vecFile(projectId, model), 'utf8'));
  } catch {}
  const todo = idx.chunks.filter((c) => !saved[c.hash]);
  for (let i = 0; i < todo.length; i += 32) {
    if (signal?.aborted) return;
    const batch = todo.slice(i, i + 32);
    const v = await provider.embed(model, batch.map((c) => `${c.name}\n${c.text}`));
    batch.forEach((c, k) => (saved[c.hash] = v[k]));
  }
  const keep: Record<string, number[]> = {};
  for (const c of idx.chunks) if (saved[c.hash]) keep[c.hash] = saved[c.hash];
  try {
    fs.writeFileSync(vecFile(projectId, model), JSON.stringify(keep));
  } catch {}
  idx.vectors = { model, v: idx.chunks.map((c) => keep[c.hash] ?? null) };
}

/** The KnowledgeSearch tool for conversations in a project with knowledge files. */
export function knowledgeTool(projectId: string, getVec: (q: string) => Promise<number[] | null>): Tool {
  return {
    name: 'KnowledgeSearch',
    description: "Search the knowledge files (documents the user added) for passages about a question or keywords. Returns the best-matching passages with their file names.",
    parameters: obj({ query: { type: 'string', description: 'What to look for: a question or keywords' } }, ['query']),
    readOnly: true,
    summarize: (i) => String(i.query ?? ''),
    async run(i) {
      const q = String(i.query ?? '').trim();
      if (!q) return 'Error: query is empty.';
      let vec: number[] | null = null;
      try {
        vec = await getVec(q);
      } catch {}
      const hits = searchKnowledge(projectId, q, 12000, vec);
      if (!hits.length) return `No passage in the files matches "${q}". Try other words.`;
      return hits.map((c) => `[${c.name}, part ${c.i + 1}]\n${c.text}`).join('\n\n---\n\n');
    },
  };
}
