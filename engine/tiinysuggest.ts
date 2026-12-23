// Which model on (or for) the user's Tiiny suits this request? Pure: from the words, the attachments and the mode it
// works out what kind of model is needed, then looks at what is loaded, installed and in the store. It only ever
// suggests; nothing is switched, loaded or downloaded here. Most requests get no suggestion at all.
import { classify, route } from './router.ts';
import type { TaskKind } from './router.ts';
import type { ModelInfo } from './provider.ts';
import { bytesLeft, gb, shortBy } from './tiinyview.ts';
import type { Row } from './tiinyview.ts';

export type Need = TaskKind | 'image' | 'speech' | 'transcribe' | 'music' | 'video' | '3d';
const MAKES: Partial<Record<Need, { types: string[]; job: string }>> = {
  image: { types: ['text-to-image', 'image-to-image'], job: 'making pictures' },
  speech: { types: ['text-to-speech'], job: 'turning text into speech' },
  transcribe: { types: ['asr'], job: 'turning speech into text' },
  music: { types: ['music generation'], job: 'making music' },
  video: { types: ['text-to-video'], job: 'making video' },
  '3d': { types: ['image-to-3d'], job: 'making 3D models' },
};
const CHAT_JOB: Record<TaskKind, string> = { code: 'coding', vision: 'reading pictures', reasoning: 'step-by-step reasoning', long: 'long documents', chat: 'chat' };

const MAKE = '(?:make|create|generate|produce|draw|paint|sketch|design|render|illustrate|give me|compose)';
const near = (thing: string) => new RegExp(`\\b${MAKE}\\b[^.?!\\n]{0,50}\\b(?:${thing})\\b`, 'i');
const IMAGE = near('image|picture|photo|photograph|illustration|artwork|portrait|painting|drawing|wallpaper|poster|logo');
const DRAW = /^\s*(?:please\s+)?(?:draw|paint|sketch)\s+(?:me\s+)?(?:an?|the|some|my)\b/i;
/** Changing a picture they attached. */
const EDIT = /\b(?:remove|erase|replace|change|swap|recolou?r|colou?ri[sz]e|brighten|darken|blur|restore|retouch|restyle|turn|add)\b[^.?!\n]{0,60}\b(?:background|photo|photograph|picture|image|sky|colou?rs?|hair|shirt|dress|lighting|painting|cartoon|sketch|watermark|person|people|face)\b/i;
const VIDEO = near('video|movie clip|video clip|short film');
const MUSIC = near('music|melody|soundtrack|jingle|instrumental|beat|song');
const THREE_D = /\b3-?d (?:model|mesh|object|asset|print)\b|\b(?:stl|glb|gltf) file\b/i;
const SPEECH = /\b(?:text[- ]to[- ]speech|voice-?over|read (?:this|it|that|the [\w ]{1,30}) (?:aloud|out loud)|(?:into|to|as) (?:speech|spoken audio)|narrat(?:e|ion of) (?:this|the|my))\b/i;
const TRANSCRIBE = /\b(?:transcribe|transcription of|speech[- ]to[- ]text)\b/i;
/** Talking about it, or asking for words or code around it, isn't a request to make it. */
const ABOUT = /^\s*(?:how|what|why|when|who|which|where|is|are|does|do|did|should|explain|tell me|summari[sz]e)\b/i;
const NOT_MEDIA = /\b(?:app|application|website|web ?page|page|component|gallery|slider|carousel|script|function|class|code|program|docker|disk|container|html|css|svg|ascii|react|python|javascript|canvas|chart|diagram|prompts?|ideas?|captions?|titles?|descriptions?|alt text|lyrics|outline|storyboard|game|player|editor|upload|button|database|api)\b/i;
const AUDIO_FILE = /\.(?:mp3|wav|m4a|flac|ogg|aac|opus)$/i;

export type Request = { text: string; mode: 'chat' | 'project'; images: number; names?: string[]; attachedChars: number };

export function needOf(r: Request): Need {
  const t = r.text.trim();
  // Code mode builds things out of files: "make a logo component" is code
  if (r.mode === 'chat' && !ABOUT.test(t)) {
    if (TRANSCRIBE.test(t) || (r.names?.some((n) => AUDIO_FILE.test(n)) && !NOT_MEDIA.test(t))) return 'transcribe';
    if (!NOT_MEDIA.test(t)) {
      if (SPEECH.test(t)) return 'speech';
      if (THREE_D.test(t) && (r.images > 0 || new RegExp(`\\b${MAKE}\\b`, 'i').test(t))) return '3d';
      if (VIDEO.test(t)) return 'video';
      if (MUSIC.test(t)) return 'music';
      if (IMAGE.test(t) || DRAW.test(t) || (r.images > 0 && EDIT.test(t) && !/\b(?:text|table|list|words|caption)\b/i.test(t))) return 'image';
    }
  }
  return classify({ text: t, mode: r.mode, hasImages: r.images > 0, attachedChars: r.attachedChars }).kind;
}
export const isMaking = (n: Need) => !!MAKES[n];

const type = (m: Row) => (m.type ?? '').trim().toLowerCase();
const has = (list: string[], re: RegExp) => list.some((x) => re.test(x));
const seesImages = (m: Row) => type(m) === 'image-text-to-text' || (m.category === 'chat' && has(m.input, /image|vision/i));
const infoOf = (m: Row): ModelInfo => ({
  id: m.id,
  chat: true,
  params: m.params,
  size: m.size,
  contextWindow: m.contextWindow,
  vision: seesImages(m),
  tools: has(m.features, /tool|function/i) ? true : undefined,
  thinking: has(m.features, /think|reason/i) ? 'switch' : undefined,
});

/** Can this model do the job at all? */
export function suits(m: Row, need: Need): boolean {
  const makes = MAKES[need];
  if (makes) return makes.types.includes(type(m));
  if (m.category !== 'chat') return false;
  if (need === 'vision') return seesImages(m);
  if (need === 'long') return (m.contextWindow ?? 0) >= 32768;
  return true;
}
/** How good it is for the job, on the scale Auto uses. Being loaded doesn't count here. */
export function scoreFor(m: Row, need: Need, mode: 'chat' | 'project'): number {
  if (isMaking(need)) return 50 - Math.min(m.rank ?? 40, 40) + Math.min(10, Math.log10((m.downloads ?? 0) + 1) * 2);
  const kind = need as TaskKind;
  return route([{ profile: 'x', profileType: 'tiiny', model: infoOf(m) }], { kind, label: CHAT_JOB[kind], needsTools: mode === 'project' })?.score ?? -999;
}

export type Suggestion = {
  /** Same need, same advice: dismissing it once hides it. */
  key: string;
  need: Need;
  action: 'use' | 'load' | 'download' | 'see';
  id: string;
  name: string;
  /** The whole line, in plain words. */
  text: string;
  size?: number;
  npu?: number;
  /** A model CruzCode can chat with. Picture models draw into the chat; sound, video and 3D models run in TiinyOS. */
  chat: boolean;
};

export const CLEARLY = 15; // points on Auto's 0-100 scale: a real difference, not a close call
const STORE_CLEARLY = 25; // a download is a bigger ask

export type Input = {
  request: Request;
  rows: Row[];
  /** Free bytes on the Tiiny, when known. */
  free?: number;
  /** The model the chat is set to, or null when CruzCode picks (Auto, or "whatever is loaded"). */
  chosen: string | null;
  /** The best score a model on another connection has for this, when Auto may use it. */
  elsewhere?: number;
};

export function suggest(o: Input): Suggestion | null {
  const { rows, chosen } = o;
  const mode = o.request.mode;
  const need = needOf(o.request);
  const making = isMaking(need);
  const job = MAKES[need]?.job ?? CHAT_JOB[need as TaskKind];
  const best = (list: Row[]) => list.map((m) => ({ m, s: scoreFor(m, need, mode) })).sort((a, b) => b.s - a.s || (a.m.size ?? 0) - (b.m.size ?? 0))[0] as { m: Row; s: number } | undefined;
  const fit = rows.filter((m) => m.manageable && suits(m, need));
  const installed = best(fit.filter((m) => m.installed));
  const loaded = best(fit.filter((m) => m.state === 'loaded'));
  const inUse = chosen ? rows.find((m) => m.id === chosen) : undefined;
  const cost = (m: Row) => [m.size ? gb(m.size) : 'size unknown', m.npu !== undefined ? `${Math.round(m.npu)}% of the NPU` : ''].filter(Boolean).join(', ');
  const why = (m: Row) => {
    const w: string[] = [];
    if (need === 'vision') w.push('it can see pictures');
    if (need === 'code' && /cod(e|er|ing)/i.test(`${m.id} ${m.features.join(' ')}`)) w.push('it is a coding model');
    if (need === 'long' && m.contextWindow) w.push(`it reads up to ${Math.round(m.contextWindow / 1024)}K tokens at once`);
    if (need === 'reasoning' && has(m.features, /think|reason/i)) w.push('it thinks step by step');
    if (m.params && !w.length) w.push(`it is a larger model (${m.params})`);
    return w.join(' and ') || `it suits ${job} better`;
  };
  const make = (action: Suggestion['action'], m: Row, text: string): Suggestion => ({ key: `${need}|${action}|${m.id}`, need, action, id: m.id, name: m.name, text, size: m.size, npu: m.npu, chat: m.category === 'chat' });

  // pictures, sound, video, 3D: a chat model can't do it, so say what can
  if (making) {
    if (need === 'image') {
      if (loaded) return make('see', loaded.m, `${loaded.m.name} on your Tiiny will make this picture here in the chat.`);
      if (installed) return make('load', installed.m, `To make pictures here, load ${installed.m.name} on your Tiiny first (${cost(installed.m)}).`);
      return store(true, -Infinity);
    }
    const where = 'CruzCode chats can’t run this kind of model: use it from TiinyOS.';
    if (loaded) return make('see', loaded.m, `${loaded.m.name} on your Tiiny is loaded and made for ${job}. ${where}`);
    if (installed) return make('load', installed.m, `This needs a model for ${job}. ${installed.m.name} is on your Tiiny but not loaded (${cost(installed.m)}). ${where}`);
    return store(true, -Infinity);
  }

  if (inUse && inUse.state !== 'loaded' && inUse.state !== 'loading' && inUse.installed) {
    // the chosen model would answer "is not loaded"
    if (loaded && scoreFor(loaded.m, need, mode) >= scoreFor(inUse, need, mode) - CLEARLY) return make('use', loaded.m, `${inUse.name} isn’t loaded on your Tiiny, so it can’t answer. ${loaded.m.name} is loaded and suits ${job}.`);
    if (suits(inUse, need)) return make('load', inUse, `${inUse.name} isn’t loaded on your Tiiny, so it can’t answer yet (${cost(inUse)}).`);
  }
  if (need === 'chat') {
    if (chosen || loaded || o.elsewhere !== undefined) return null;
    if (installed) return make('load', installed.m, `No chat model is loaded on your Tiiny. ${installed.m.name} is installed (${cost(installed.m)}).`);
    return store(true, -Infinity);
  }

  // what would answer now, and how well
  const now = chosen ? (inUse && suits(inUse, need) ? scoreFor(inUse, need, mode) : inUse ? -Infinity : null) : Math.max(loaded?.s ?? -Infinity, o.elsewhere ?? -Infinity);
  if (now === null) return null; // a chosen model CruzCode knows nothing about: leave it alone
  if (installed && installed.m.id !== chosen && installed.s >= now + CLEARLY) {
    const m = installed.m;
    if (m.state === 'loaded') return chosen ? make('use', m, `For ${job}, ${m.name} would do better: ${why(m)}. It is already loaded.`) : null;
    if (m.state === 'installed') {
      // a loaded one nearly as good saves the wait
      if (chosen && loaded && loaded.m.id !== chosen && loaded.s >= now + CLEARLY && loaded.s > installed.s - CLEARLY) return make('use', loaded.m, `For ${job}, ${loaded.m.name} would do better: ${why(loaded.m)}. It is already loaded.`);
      return make('load', m, `For ${job}, ${m.name} would do better: ${why(m)}. It is on your Tiiny but not loaded (${cost(m)}).`);
    }
    return null; // loading already
  }
  return store(now === -Infinity, Math.max(now, installed?.s ?? -Infinity));

  function store(only: boolean, beat: number): Suggestion | null {
    const offer = fit.filter((m) => m.state === 'available' && (m.npu ?? 0) <= 100);
    const room = (m: Row) => o.free === undefined || !shortBy(bytesLeft(m), o.free);
    const top = best(offer.filter(room)) ?? (only ? best(offer) : undefined);
    // something for this is on its way already
    if (!top || fit.some((m) => ['downloading', 'paused', 'queued', 'starting', 'loading'].includes(m.state))) return null;
    if (!only && top.s < beat + STORE_CLEARLY) return null;
    const m = top.m;
    const lead = only ? `Nothing on your Tiiny is made for ${job}.` : `For ${job}, a model in the Tiiny store would do clearly better.`;
    const tail = need === 'image' ? ' Once it is loaded, CruzCode makes pictures right in the chat.' : making ? ' CruzCode chats can’t run this kind of model: use it from TiinyOS.' : '';
    if (!room(m)) return make('see', m, `${lead} ${m.name} would suit (${cost(m)}), but it needs ${gb(shortBy(bytesLeft(m), o.free!))} more free space.${tail}`);
    const after = o.free !== undefined && m.size ? `, leaving ${gb(o.free - m.size)} free` : '';
    return make('download', m, making ? `${lead} ${m.name} is, and it’s in the store (${cost(m)}${after}).${tail}` : `${lead} ${m.name} is in the store: ${why(m)} (${cost(m)}${after}).${tail}`);
  }
}
