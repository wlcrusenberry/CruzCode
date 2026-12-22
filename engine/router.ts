// Auto model routing: for each message, work out what kind of task it is and pick the best model across every
// connected server (Ollama here or on another computer, Tiiny, OpenAI-compatible). Pure heuristics, so it costs
// nothing and adds no delay: model names, sizes and the capabilities the servers report.
import { canChat, type ModelInfo } from './provider.ts';

export type TaskKind = 'code' | 'vision' | 'reasoning' | 'long' | 'chat';
export type Task = { kind: TaskKind; label: string; needsTools: boolean };
export type Candidate = { profile: string; profileType: string; model: ModelInfo };
export type Route = { profile: string; model: string; task: Task; reason: string; score: number };

const CODE =
  /```|\b(code|coding|function|class|method|bug|debug|error|exception|stack ?trace|script|program|app|application|website|web ?page|landing page|html|css|javascript|typescript|react|vue|svelte|node|python|swift|swiftui|kotlin|java|rust|golang|c\+\+|c#|sql|regex|api|endpoint|json|yaml|cli|compile|build|refactor|implement|unit tests?|lint|dockerfile|docker|deploy|dmg|package|xcode|vite|npm|pip|cargo|git|component|dashboard|game|artifact|scaffold)\b/i;
const REASON = /\b(prove|proof|math|calculate|compute|solve|equation|integral|derivative|probability|statistics|logic|puzzle|riddle|step[- ]by[- ]step|reason|analy[sz]e|analysis|compare|trade-?offs?|evaluate|plan|strategy|why does|why is|explain why)\b/i;

export function classify(o: { text: string; mode: 'chat' | 'project'; hasImages: boolean; attachedChars: number }): Task {
  const t = o.text;
  if (o.hasImages) return { kind: 'vision', label: 'image understanding', needsTools: o.mode === 'project' };
  if (o.mode === 'project') return { kind: 'code', label: 'coding in the project', needsTools: true };
  if (o.attachedChars > 24_000) return { kind: 'long', label: 'long documents', needsTools: false };
  if (CODE.test(t)) return { kind: 'code', label: 'coding', needsTools: false };
  if (REASON.test(t) || t.length > 1200) return { kind: 'reasoning', label: 'reasoning', needsTools: false };
  return { kind: 'chat', label: 'quick answer', needsTools: false };
}

/** Billions of parameters, from what the server reports or the model's name ("27B", ":30b", "8x7b", "e4b"). */
export function paramsB(m: ModelInfo): number {
  const fromText = (s?: string) => {
    if (!s) return 0;
    const moe = s.match(/(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*b\b/i);
    if (moe) return Number(moe[1]) * Number(moe[2]) * 0.6;
    const all = [...s.matchAll(/(?:^|[^a-z0-9.])e?(\d+(?:\.\d+)?)\s*([bm])(?![a-z])/gi)].map((x) => Number(x[1]) / (x[2].toLowerCase() === 'm' ? 1000 : 1));
    return all.length ? Math.max(...all) : 0;
  };
  return fromText(m.params) || fromText(m.id) || (m.size ? m.size / 0.6e9 : 0);
}

/** The models of a connection that can answer now. A Tiiny never loads one on demand (a model that isn't loaded answers
 *  404), so when it says which are loaded, Auto picks among those. */
export const answerable = (type: string, models: ModelInfo[], refused: (id: string) => boolean = () => false): ModelInfo[] =>
  type === 'tiiny' && models.some((m) => m.loaded && canChat(m) && !refused(m.id)) ? models.filter((m) => m.loaded) : models;

const isCoder = (id: string) => /coder|code|devstral|codestral|starcoder|codegemma|codellama|deepseek-?coder|granite-?code|qwq|swe/i.test(id);
const isEmbedding = (m: ModelInfo) => m.type === 'embedding' || /embed|bge-|nomic-embed|e5-|minilm|rerank/i.test(m.id);
const isMoE = (id: string) => /a3b|a\d+b|moe|30b-a|mixtral|gpt-oss/i.test(id);

function score(c: Candidate, task: Task): { s: number; why: string[] } {
  const m = c.model;
  const id = m.id.toLowerCase();
  const b = paramsB(m);
  const why: string[] = [];
  let s = 0;
  // size: bigger is smarter, with diminishing returns
  const size = b ? Math.min(Math.log2(b + 1) * 9, 50) : 20;
  const tools = m.tools !== false && (m.tools || /qwen|llama3\.[1-9]|mistral|devstral|gpt-oss|granite|hermes|command-r|glm|gemma[34]/i.test(id));
  switch (task.kind) {
    case 'code':
      s += size;
      if (isCoder(id)) (s += 30), why.push('a coding model');
      if (task.needsTools) {
        if (tools) (s += 25), why.push('uses tools');
        else s -= 40;
      } else if (tools) s += 5;
      if ((m.contextWindow ?? 0) >= 32768) s += 6;
      break;
    case 'vision':
      if (m.vision) (s += 120), why.push('can see images');
      else s -= 200;
      s += size * 0.6;
      break;
    case 'reasoning':
      s += size * 1.25;
      if (m.thinking && m.thinking !== 'none') (s += 22), why.push('thinks step by step');
      if (isCoder(id)) s -= 5;
      break;
    case 'long':
      s += size * 0.6;
      if ((m.contextWindow ?? 0) >= 65536) (s += 30), why.push('a long context window');
      else if ((m.contextWindow ?? 0) >= 32768) s += 12;
      break;
    case 'chat':
      // fast and good enough: mid-size models, ones already in memory, mixture-of-experts
      s += b ? 30 - Math.abs(Math.log2(Math.max(b, 1)) - Math.log2(12)) * 9 : 15;
      if (isMoE(id)) (s += 8), why.push('fast');
      if (isCoder(id)) s -= 8;
      break;
  }
  // vision-language specialists are a little weaker on plain text and code than text models of the same size
  if (task.kind !== 'vision' && /(^|[-_/:])vl([-_:.]|$)|llava|bakllava|moondream|vision/i.test(id)) s -= 8;
  if (m.loaded) (s += task.kind === 'chat' ? 18 : 7), why.push('already loaded');
  if (/uncensored|abliterated|heretic/i.test(id)) s += 1; // ties go to the user's unrestricted models
  return { s, why };
}

/** What Auto has seen each model do on each kind of task: `${kind}|${profile}|${model}` → outcomes. */
export type RouteStats = Record<string, { ok: number; fail: number }>;
export type RoutePrefs = Partial<Record<TaskKind, string>>;
export const statKey = (kind: TaskKind | string, profile: string, model: string) => `${kind}|${profile}|${model}`;

/** Score bonus from experience (scores run ~0-100): up to ±30 once a model has a few outcomes on this kind of task. */
export function learnedBonus(st?: { ok: number; fail: number }): number {
  if (!st) return 0;
  const n = st.ok + st.fail;
  if (n < 2) return 0;
  return Math.max(-30, Math.min(30, ((st.ok - 1.5 * st.fail) / (n + 2)) * 40));
}

/** The best model for this task; null if no server is connected. Your preference wins; then score + experience. */
export function route(cands: Candidate[], task: Task, opts: { stats?: RouteStats; prefs?: RoutePrefs; skip?: Set<string>; checks?: Record<string, { verdict: string }> } = {}): Route | null {
  // only models that can hold a conversation: never an image, video, speech or embedding model
  const usable = cands.filter((c) => !isEmbedding(c.model) && canChat(c.model) && !opts.skip?.has(`${c.profile}/${c.model.id}`));
  if (!usable.length) return null;
  const pref = opts.prefs?.[task.kind];
  const chosen = pref ? usable.find((c) => `${c.profile}/${c.model.id}` === pref) : undefined;
  if (chosen) return { profile: chosen.profile, model: chosen.model.id, task, reason: `${task.label} → ${chosen.model.id.replace(/:latest$/, '')}, your choice for ${task.label}`, score: 100 };
  let best: { c: Candidate; s: number; why: string[] } | null = null;
  for (const c of usable) {
    const r = score(c, task);
    const st = opts.stats?.[statKey(task.kind, c.profile, c.model.id)];
    const bonus = learnedBonus(st);
    // the model check: for work done through tools, avoid models that failed it and prefer ones that passed
    const verdict = task.needsTools ? opts.checks?.[`${c.profile}/${c.model.id}`]?.verdict : undefined;
    if (verdict === 'chat') (r.s -= 40), r.why.push('failed the Code mode check');
    else if (verdict === 'limited') r.s -= 8;
    else if (verdict === 'code') (r.s += 6), r.why.push('passed the Code mode check');
    if (bonus) {
      r.s += bonus;
      if (Math.abs(bonus) >= 1) r.why.push(`${bonus > 0 ? 'did well' : 'struggled'} on ${task.label} before (${st!.ok}/${st!.ok + st!.fail})`);
    }
    if (!best || r.s > best.s) best = { c, ...r };
  }
  const b = best!;
  const size = paramsB(b.c.model);
  const reason = `${task.label} → ${b.c.model.id.replace(/:latest$/, '')}${size ? ` (${size >= 1 ? Math.round(size) : size.toFixed(1)}B)` : ''}${b.why.length ? `, ${b.why.join(', ')}` : ''}`;
  return { profile: b.c.profile, model: b.c.model.id, task, reason, score: b.s };
}

/** Local = on this machine or the private network (Ollama, a Tiiny, LM Studio…), not a hosted service. */
export function isLocalUrl(url: string): boolean {
  let h = '';
  try {
    h = new URL(/^\w+:\/\//.test(url) ? url : `http://${url}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h.endsWith('.lan') ||
    h.endsWith('.home') ||
    h.endsWith('.tiiny') ||
    h === '::1' ||
    h === '[::1]' ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || // Tailscale
    !h.includes('.')
  );
}
