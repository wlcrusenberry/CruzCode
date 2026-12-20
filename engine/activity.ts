// Learning the user, locally: a short record of what each request was about (its key words, a snippet, the mode),
// kept in DATA_DIR/activity.json and never sent anywhere. From it Cruz-Vibe recommends skills from its catalog that match
// what you do most, and notices requests you keep repeating and offers to turn them into a skill of your own.
// Settings → Skills turns this off and forgets it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './store.ts';
import { SKILL_CATALOG, type CatalogSkill } from './skill-catalog.ts';

export type ActivityEntry = { t: number; mode: 'chat' | 'project'; words: string[]; snippet: string; conv?: string };
type ActivityFile = { entries: ActivityEntry[]; dismissed: string[]; notified: { id: string; t: number }[] };

const MAX_ENTRIES = 600;
const DAY = 86_400_000;
const file = () => path.join(DATA_DIR, 'activity.json');

const STOP = new Set(
  'the a an and or but if then else for to of in on at by with from into onto about as is are was were be been being am do does did done have has had having i me my mine we our you your he she it its they them their this that these those there here what which who whom whose when where why how can could would should will shall may might must not no yes please thanks thank hi hello hey just also very really so too more most less some any all each every both few many much other another such only own same than now again once make made making get got getting use using used want need like help write create build add show tell give find let lets one two new way thing things something anything it\'s i\'m don\'t can\'t won\'t doesnt dont cant wont im ive id youre theyre thats whats into out up down over under after before while because though although via per etc ok okay sure well still even back first last next time times day today'.split(
    /\s+/,
  ),
);

/** The words that say what a request is about. Short technical words (ui, ci, py, sql) are kept. */
export function keyWords(text: string): string[] {
  const words = String(text ?? '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[`*_#>[\](){}"“”‘’,;:!?|=<+~^\\]/g, ' ')
    .split(/[\s/]+/)
    .map((w) => w.replace(/^[.'-]+|[.'-]+$/g, '').replace(/^\./, ''))
    .filter((w) => w.length >= 2 && w.length <= 30 && !STOP.has(w) && !/^\d+$/.test(w));
  const ext = [...String(text).matchAll(/\.(py|tsx?|jsx?|swift|sql|csv|xlsx|sh|go|rs|java|rb|php|md)\b/gi)].map((m) => m[1].toLowerCase());
  return [...new Set([...words, ...ext])].slice(0, 40);
}

function read(): ActivityFile {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { entries: Array.isArray(j.entries) ? j.entries : [], dismissed: Array.isArray(j.dismissed) ? j.dismissed : [], notified: Array.isArray(j.notified) ? j.notified : [] };
  } catch {
    return { entries: [], dismissed: [], notified: [] };
  }
}
function write(a: ActivityFile) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(a), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

/** Note one request. Questions about Cruz-Vibe itself, empty and very short messages are skipped. */
export function recordActivity(e: { text: string; mode: 'chat' | 'project'; conv?: string; now?: number }) {
  const text = String(e.text ?? '').trim();
  if (text.length < 12 || text.startsWith('/')) return;
  const words = keyWords(text);
  if (words.length < 2) return;
  const a = read();
  a.entries.push({ t: e.now ?? Date.now(), mode: e.mode, words, snippet: text.replace(/\s+/g, ' ').slice(0, 220), conv: e.conv });
  if (a.entries.length > MAX_ENTRIES) a.entries = a.entries.slice(-MAX_ENTRIES);
  write(a);
}

export function forgetActivity() {
  fs.rmSync(file(), { force: true });
}

export function dismissSuggestion(id: string) {
  const a = read();
  if (!a.dismissed.includes(id)) a.dismissed.push(id);
  write(a);
}

export function activityCount(): number {
  return read().entries.length;
}

export type Recommendation = { id: string; kind: 'catalog'; name: string; description: string; reason: string; score: number; skill: CatalogSkill };
export type LearnedSuggestion = { id: string; kind: 'learned'; title: string; words: string[]; examples: string[]; reason: string; score: number };

/** A request counts for less as it ages: half as much every two weeks. */
const weight = (t: number, now: number) => Math.pow(0.5, Math.max(0, now - t) / (14 * DAY));

/**
 * Catalog skills that match what you do, best first. A skill needs at least three matching requests (one-offs don't
 * count), and isn't offered if you already have a skill by that name or said "not interested".
 */
export function recommendSkills(installed: string[], o: { now?: number; limit?: number } = {}): Recommendation[] {
  const now = o.now ?? Date.now();
  const a = read();
  const have = new Set(installed.map((n) => n.toLowerCase()));
  const out: Recommendation[] = [];
  for (const s of SKILL_CATALOG) {
    const id = `catalog:${s.name}`;
    if (have.has(s.name) || a.dismissed.includes(id)) continue;
    const sig = new Set(s.words);
    let score = 0;
    let n = 0;
    let recent = 0;
    const hits = new Map<string, number>();
    for (const e of a.entries) {
      const m = e.words.filter((w) => sig.has(w));
      if (!m.length) continue;
      n++;
      if (now - e.t < 30 * DAY) recent++;
      score += weight(e.t, now) * Math.min(2, m.length);
      for (const w of m) hits.set(w, (hits.get(w) ?? 0) + 1);
    }
    if (n < 3 || score < 2) continue;
    const top = [...hits.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([w]) => w);
    out.push({
      id,
      kind: 'catalog',
      name: s.name,
      description: s.description,
      reason: `You've worked on ${s.topic} ${recent || n} time${(recent || n) === 1 ? '' : 's'}${recent ? ' in the last month' : ''} (${top.join(', ')}).`,
      score,
      skill: s,
    });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, o.limit ?? 4);
}

const jaccard = (a: Set<string>, b: Set<string>) => {
  let i = 0;
  for (const x of a) if (b.has(x)) i++;
  return i / (a.size + b.size - i || 1);
};

/**
 * Requests you keep making: groups of at least three similar requests over the last two months, on at least two
 * different days or in two different conversations. Each is offered as "make this a skill".
 */
export function learnedSuggestions(existing: { name: string; description: string }[], o: { now?: number; limit?: number } = {}): LearnedSuggestion[] {
  const now = o.now ?? Date.now();
  const a = read();
  const recent = a.entries.filter((e) => now - e.t < 60 * DAY);
  const sets = recent.map((e) => new Set(e.words));
  const used = new Set<number>();
  const groups: number[][] = [];
  for (let i = recent.length - 1; i >= 0; i--) {
    if (used.has(i)) continue;
    const g = [i];
    for (let j = i - 1; j >= 0; j--) if (!used.has(j) && jaccard(sets[i], sets[j]) >= 0.3) g.push(j);
    if (g.length >= 3) {
      for (const k of g) used.add(k);
      groups.push(g);
    }
  }
  const skillWords = existing.map((s) => new Set(keyWords(`${s.name} ${s.description}`)));
  const out: LearnedSuggestion[] = [];
  for (const g of groups) {
    const es = g.map((k) => recent[k]);
    const days = new Set(es.map((e) => Math.floor(e.t / DAY))).size;
    const convs = new Set(es.map((e) => e.conv ?? e.t)).size;
    if (days < 2 && convs < 2) continue;
    const freq = new Map<string, number>();
    for (const e of es) for (const w of e.words) freq.set(w, (freq.get(w) ?? 0) + 1);
    const common = [...freq.entries()].filter(([, c]) => c >= Math.ceil(es.length / 2)).sort((x, y) => y[1] - x[1]).map(([w]) => w).slice(0, 5);
    if (common.length < 2) continue;
    const id = 'learned:' + crypto.createHash('sha1').update([...common].sort().join(' ')).digest('hex').slice(0, 12);
    if (a.dismissed.includes(id)) continue;
    // already covered by one of your skills
    if (skillWords.some((sw) => common.filter((w) => sw.has(w)).length >= Math.min(2, common.length))) continue;
    out.push({
      id,
      kind: 'learned',
      title: common.slice(0, 3).join(' '),
      words: common,
      examples: es.slice(0, 4).map((e) => e.snippet),
      reason: `You've asked for this ${es.length} times${days > 1 ? ` over ${days} days` : ''}. A skill would give Cruz-Vibe your way of doing it every time.`,
      score: es.reduce((s, e) => s + weight(e.t, now), 0),
    });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, o.limit ?? 3);
}

/** For a gentle heads-up: the best new suggestion not mentioned before, at most one a day. */
export function newSuggestionToAnnounce(installed: { name: string; description: string }[], now = Date.now()): { id: string; title: string } | null {
  const a = read();
  if (a.notified.some((x) => now - x.t < DAY)) return null;
  const cands = [
    ...recommendSkills(installed.map((s) => s.name), { now, limit: 1 }).map((r) => ({ id: r.id, title: r.name })),
    ...learnedSuggestions(installed, { now, limit: 1 }).map((r) => ({ id: r.id, title: `a skill for “${r.title}”` })),
  ].filter((c) => !a.notified.some((x) => x.id === c.id));
  if (!cands.length) return null;
  a.notified.push({ id: cands[0].id, t: now });
  a.notified = a.notified.slice(-100);
  write(a);
  return cands[0];
}

/** A first draft of a skill made from requests you repeat, for when no model is connected to write one. */
export function draftFromExamples(s: { words: string[]; examples: string[] }): { name: string; description: string; body: string } {
  return {
    name: s.words.slice(0, 3).join('-'),
    description: `Use when the user asks about ${s.words.slice(0, 4).join(', ')}, for requests like: "${s.examples[0]}"`,
    body: `Requests this skill is for:\n${s.examples.map((e) => `- ${e}`).join('\n')}\n\nHow to do them:\n1. \n2. \n3. `,
  };
}
