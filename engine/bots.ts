// Bots: saved assistants, each with its own instructions, model, knowledge files and skills. A bot chats like any other
// chat and has no commands or file access. It can also run on a schedule (botjobs.ts) and answer its owner on
// Telegram (telegram.ts). Stored in <data>/bots.json; a Telegram token is kept with the other secrets, never here.
import { writeAtomic } from './paths.ts';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, newId, addKnowledgeOwner } from './store.ts';
import type { Knowledge } from './store.ts';
import { putInTrash, onTrash } from './trash.ts';
import type { TrashItem } from './trash.ts';
import { deleteKey } from './keys.ts';
import { BOT_ICONS, BOT_COLORS } from './bot-starters.ts';
import type { BotIcon, BotColor } from './bot-starters.ts';

/** hour: every hour, at the minute of `time`. day, weekday (Mon-Fri), week (on `day`, 0 = Sunday): at `time`, local. */
export type When = { every: 'hour' | 'day' | 'weekday' | 'week'; time: string; day?: number };
export type Schedule = {
  id: string;
  prompt: string;
  when: When;
  on: boolean;
  nextRun: number;
  lastRun?: number;
  /** regular runs that failed in a row; after 3 the schedule turns itself off */
  failures: number;
  /** why it is off, or what went wrong last time */
  note?: string;
  /** a second try after a failure is waiting */
  retry?: boolean;
  telegram?: boolean;
};
export type BotTelegram = { username: string; on: boolean; owner?: { id: number; name: string }; conv?: string };
export type Bot = {
  id: string;
  name: string;
  icon: BotIcon;
  color: BotColor;
  description: string;
  instructions: string;
  greeting: string;
  starters: string[];
  /** both empty: the model your chats use */
  profile?: string;
  model?: string;
  webSearch: boolean;
  /** may write documents, pages and small apps that open beside the chat */
  artifacts: boolean;
  /** names of the skills it may use */
  skills: string[];
  knowledge: Knowledge[];
  schedules: Schedule[];
  telegram?: BotTelegram;
  starred?: boolean;
  createdAt: number;
  updatedAt: number;
};

export const LIMITS = { name: 60, description: 300, instructions: 20_000, greeting: 2000, starter: 200, starters: 6, schedules: 10, prompt: 4000 };
const file = () => path.join(DATA_DIR, 'bots.json');
let bots: Bot[] | null = null;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, max);
const line = (v: unknown, max: number) => str(v, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);

export type BotFields = Pick<Bot, 'name' | 'icon' | 'color' | 'description' | 'instructions' | 'greeting' | 'starters' | 'profile' | 'model' | 'webSearch' | 'artifacts' | 'skills'>;
/** Only the parts of a bot a person fills in, cleaned and cut to size. Anything else in `raw` is ignored. */
export function botFields(raw: any): BotFields {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    name: line(r.name, LIMITS.name),
    icon: BOT_ICONS.includes(r.icon) ? r.icon : 'bot',
    color: BOT_COLORS.includes(r.color) ? r.color : 'clay',
    description: line(r.description, LIMITS.description),
    instructions: str(r.instructions, LIMITS.instructions).trim(),
    greeting: str(r.greeting, LIMITS.greeting).trim(),
    starters: (Array.isArray(r.starters) ? r.starters : []).map((s: any) => str(s, LIMITS.starter).replace(/\s+/g, ' ').trimStart()).filter((s: string) => s.trim()).slice(0, LIMITS.starters),
    profile: line(r.profile, 100) || undefined,
    model: line(r.model, 200) || undefined,
    webSearch: r.webSearch === true,
    artifacts: r.artifacts === true,
    skills: [...new Set((Array.isArray(r.skills) ? r.skills : []).map((s: any) => line(s, 100)).filter(Boolean))].slice(0, 50) as string[],
  };
}

export function cleanWhen(w: any): When {
  const every = ['hour', 'day', 'weekday', 'week'].includes(w?.every) ? (w.every as When['every']) : 'day';
  const t = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(w?.time ?? ''));
  const day = Number(w?.day);
  return { every, time: t ? `${t[1].padStart(2, '0')}:${t[2]}` : '08:00', ...(every === 'week' ? { day: Number.isInteger(day) && day >= 0 && day <= 6 ? day : 1 } : {}) };
}

/** The first time after `from` that `when` names, in local time (so 08:00 stays 08:00 when the clocks change). */
export function nextRun(when: When, from = Date.now()): number {
  const [h, m] = when.time.split(':').map(Number);
  const d = new Date(from);
  if (when.every === 'hour') {
    d.setMinutes(m, 0, 0);
    while (d.getTime() <= from) d.setTime(d.getTime() + 3600_000);
    return d.getTime();
  }
  d.setHours(h, m, 0, 0);
  const fits = () => d.getTime() > from && (when.every === 'day' || (when.every === 'week' ? d.getDay() === (when.day ?? 1) : d.getDay() > 0 && d.getDay() < 6));
  for (let i = 0; i < 9 && !fits(); i++) {
    d.setDate(d.getDate() + 1);
    d.setHours(h, m, 0, 0);
  }
  return d.getTime();
}

function normalize(raw: any): Bot | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^[\w-]{1,80}$/.test(raw.id)) return null;
  const f = botFields(raw);
  const num = (v: any, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const tg = raw.telegram;
  return {
    ...f,
    name: f.name || 'Untitled bot',
    id: raw.id,
    knowledge: (Array.isArray(raw.knowledge) ? raw.knowledge : []).filter((k: any) => k && typeof k.id === 'string' && /^[\w-]+$/.test(k.id) && typeof k.name === 'string'),
    schedules: (Array.isArray(raw.schedules) ? raw.schedules : [])
      .filter((s: any) => s && typeof s.id === 'string' && typeof s.prompt === 'string')
      .slice(0, LIMITS.schedules)
      .map((s: any) => {
        const when = cleanWhen(s.when);
        return { id: s.id, prompt: str(s.prompt, LIMITS.prompt), when, on: s.on === true, nextRun: num(s.nextRun, nextRun(when)), lastRun: num(s.lastRun, 0) || undefined, failures: num(s.failures, 0), note: s.note ? line(s.note, 300) : undefined, retry: s.retry === true || undefined, telegram: s.telegram === true || undefined };
      }),
    telegram:
      tg && typeof tg.username === 'string'
        ? { username: tg.username, on: tg.on !== false, owner: tg.owner && Number.isSafeInteger(tg.owner.id) ? { id: tg.owner.id, name: line(tg.owner.name, 80) || 'You' } : undefined, conv: typeof tg.conv === 'string' ? tg.conv : undefined }
        : undefined,
    starred: raw.starred === true || undefined,
    createdAt: num(raw.createdAt, Date.now()),
    updatedAt: num(raw.updatedAt, Date.now()),
  };
}

export function listBots(): Bot[] {
  if (!bots) {
    try {
      const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
      bots = (Array.isArray(raw) ? raw : []).map(normalize).filter((b): b is Bot => !!b);
    } catch (e: any) {
      // a damaged file is kept beside the new one, never overwritten
      if (e?.code !== 'ENOENT') {
        try {
          fs.copyFileSync(file(), `${file()}.corrupt-${Date.now()}`);
        } catch {}
      }
      bots = [];
    }
  }
  return bots;
}
export const saveBots = () => writeAtomic(file(), JSON.stringify(listBots(), null, 1));
export const reloadBots = () => void (bots = null);
export const getBot = (id?: string | null) => (id ? listBots().find((b) => b.id === id) : undefined);
const must = (id: string): Bot => {
  const b = getBot(id);
  if (!b) throw new Error('That bot no longer exists.');
  return b;
};

export function createBot(raw: any): Bot {
  const f = botFields(raw);
  if (!f.name) throw new Error('Give the bot a name.');
  const now = Date.now();
  const b: Bot = { ...f, id: newId('b'), knowledge: [], schedules: [], createdAt: now, updatedAt: now };
  listBots().unshift(b);
  saveBots();
  return b;
}
/** A bot exactly as given, new or in place of the one with its id (sync). */
export function putBot(raw: any) {
  const b = normalize(raw);
  if (!b) throw new Error('That bot arrived damaged.');
  const i = listBots().findIndex((x) => x.id === b.id);
  if (i < 0) listBots().unshift(b);
  else listBots()[i] = b;
  saveBots();
}
export function updateBot(id: string, patch: any): Bot {
  const b = must(id);
  const f = botFields({ ...b, ...patch });
  if (!f.name) throw new Error('Give the bot a name.');
  Object.assign(b, f);
  if (typeof patch.starred === 'boolean') b.starred = patch.starred || undefined;
  b.updatedAt = Date.now();
  saveBots();
  return b;
}
/** A copy with the same instructions and files; schedules and Telegram stay with the original. */
export function duplicateBot(id: string): Bot {
  const b = must(id);
  const copy = createBot({ ...b, name: `${b.name.slice(0, LIMITS.name - 7)} (copy)` });
  const from = path.join(DATA_DIR, 'knowledge', b.id);
  if (b.knowledge.length && fs.existsSync(from)) {
    fs.cpSync(from, path.join(DATA_DIR, 'knowledge', copy.id), { recursive: true });
    copy.knowledge = structuredClone(b.knowledge);
    saveBots();
  }
  return copy;
}
/** To Recently Deleted with its files and schedules. Its chats stay. The Telegram token goes when the bot is erased for good. */
export function deleteBot(id: string): TrashItem | undefined {
  const b = getBot(id);
  if (!b) return undefined;
  bots = listBots().filter((x) => x.id !== id);
  saveBots();
  return putInTrash('bot', b.name, { move: [path.join(DATA_DIR, 'knowledge', id)], meta: { bot: b } });
}
onTrash('bot', {
  restore(item) {
    const b = normalize(item.meta?.bot);
    if (!b || getBot(b.id)) return;
    const had = b.schedules.some((s) => s.on) || b.telegram?.on;
    for (const s of b.schedules) s.on = false; // nothing starts by itself just because it came back
    if (b.telegram) b.telegram.on = false;
    listBots().unshift(b);
    saveBots();
    return had ? 'Its schedules and Telegram are off. Turn them on again on the bot’s page.' : undefined;
  },
  purge(item) {
    const id = item.meta?.bot?.id;
    if (typeof id === 'string' && !getBot(id)) deleteKey(`bot-${id}`);
  },
});
addKnowledgeOwner((id) => {
  const b = getBot(id);
  return b && { name: b.name, kind: 'bot', files: b.knowledge, save: (files) => ((b.knowledge = files), (b.updatedAt = Date.now()), saveBots()) };
});

// ---------- schedules ----------

export function saveSchedule(botId: string, raw: any, now = Date.now()): Schedule {
  const b = must(botId);
  const prompt = str(raw?.prompt, LIMITS.prompt).trim();
  if (!prompt) throw new Error('Write what the bot should do each time.');
  const old = raw?.id ? b.schedules.find((s) => s.id === raw.id) : undefined;
  if (raw?.id && !old) throw new Error('That schedule no longer exists.');
  const total = listBots().reduce((n, x) => n + x.schedules.filter((s) => s.on && s.id !== old?.id).length, 0);
  const on = raw?.on !== false;
  if (on && total >= LIMITS.schedules) throw new Error(`Up to ${LIMITS.schedules} schedules can be on at once. Turn one off first.`);
  if (!old && b.schedules.length >= LIMITS.schedules) throw new Error(`A bot can have up to ${LIMITS.schedules} schedules.`);
  const when = cleanWhen(raw?.when);
  const s: Schedule = { ...(old ?? { id: newId('s') }), prompt, when, on, nextRun: nextRun(when, now), failures: 0, note: undefined, retry: undefined, telegram: (raw?.telegram === true && !!b.telegram?.owner) || undefined };
  if (old) b.schedules[b.schedules.indexOf(old)] = s;
  else b.schedules.push(s);
  saveBots();
  return s;
}
export function removeSchedule(botId: string, sid: string) {
  const b = must(botId);
  b.schedules = b.schedules.filter((s) => s.id !== sid);
  saveBots();
}

// ---------- what a bot's model is told ----------

export function botPrompt(b: Bot): string {
  return [
    `You are “${b.name}”, an assistant the user set up in the CruzCode app.${b.description ? ` What you are for: ${b.description}` : ''}`,
    b.instructions ? `# Your instructions\n${b.instructions}` : '',
    b.greeting ? `# How you open a chat\nThe user has already seen this from you: “${b.greeting}”` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
