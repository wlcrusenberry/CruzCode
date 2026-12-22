// Reads bots made elsewhere into a draft the user looks over before saving: CruzCode's own export, character cards
// (JSON or PNG, versions 1 to 3), Open WebUI models, SKILL.md, Ollama Modelfiles and plain text. Everything in such a
// file was written by someone else: only text is taken, never tools, links to run, permissions or model downloads.
import { splitFrontmatter } from './skillformat.ts';
import { botFields } from './bots.ts';
import type { Bot, BotFields } from './bots.ts';

export type BotDraft = { bot: BotFields; from: string; notes: string[] };
export const MAX_IMPORT = 10 * 1024 * 1024;
const FORMAT = 'cruzcode-bot';

/** What is saved when you export a bot. Knowledge files, schedules and Telegram stay behind. */
export const exportBot = (b: Bot): string => JSON.stringify({ format: FORMAT, version: 1, bot: { ...botFields(b), profile: undefined, model: undefined } }, null, 2);

const txt = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The text chunks of a PNG, by keyword (where character cards are kept). */
export function pngText(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return out;
  let at = 8;
  while (at + 12 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    if (at + 12 + len > buf.length) break;
    if (type === 'tEXt') {
      const body = buf.subarray(at + 8, at + 8 + len);
      const z = body.indexOf(0);
      if (z > 0 && z < 80) out[body.toString('latin1', 0, z).toLowerCase()] = body.toString('latin1', z + 1);
    }
    if (type === 'IEND') break;
    at += 12 + len;
  }
  return out;
}

function fromCard(card: any): BotDraft {
  const d = card.data && typeof card.data === 'object' ? card.data : card;
  const name = txt(d.name) || 'Character';
  const fill = (s: unknown) => txt(s).replace(/\{\{char\}\}|<BOT>/gi, name).replace(/\{\{user\}\}|<USER>/gi, 'the user').replace(/\{\{[^{}]*\}\}/g, '');
  const part = (title: string, s: unknown) => (fill(s) ? `## ${title}\n${fill(s)}` : '');
  const book = Array.isArray(d.character_book?.entries) ? d.character_book.entries.filter((e: any) => e && e.enabled !== false && txt(e.content)) : [];
  const facts = book.map((e: any) => `- ${fill(e.content).replace(/\s+/g, ' ')}`).join('\n').slice(0, 6000);
  const instructions = [
    `Play the character ${name}. Stay in character.`,
    fill(d.system_prompt).replace(/\{\{original\}\}/gi, ''),
    part('Who they are', d.description),
    part('Personality', d.personality),
    part('Scene', d.scenario),
    part('How they talk (examples)', txt(d.mes_example).replace(/<START>/gi, '')),
    facts && `## Things to know\n${facts}`,
    part('Always', d.post_history_instructions),
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    bot: botFields({ name, icon: 'chat', color: 'rose', description: txt(d.creator_notes).slice(0, 200) || `A character: ${name}`, instructions, greeting: fill(d.first_mes) }),
    from: 'a character card',
    notes: book.length ? ['Its background facts were added to the instructions.'] : [],
  };
}

function fromOpenWebUI(m: any): BotDraft {
  const meta = m.meta ?? {};
  const sugg = Array.isArray(meta.suggestion_prompts) ? meta.suggestion_prompts.map((s: any) => txt(s?.content) || txt(s)) : [];
  const notes: string[] = [];
  if (txt(m.base_model_id)) notes.push(`It was made for the model ${txt(m.base_model_id).slice(0, 80)}. Pick one of yours under “More options” if you like.`);
  if ((meta.knowledge ?? []).length) notes.push('Its knowledge files are not in this file. Add them again after saving.');
  if ((meta.toolIds ?? []).length) notes.push('Its tools were left out.');
  return { bot: botFields({ name: txt(m.name) || txt(m.id), description: meta.description, instructions: m.params?.system, starters: sugg }), from: 'Open WebUI', notes };
}

function fromModelfile(text: string, name: string): BotDraft {
  const block = (word: string) => {
    const m = new RegExp(`^\\s*${word}\\s+(?:"""([\\s\\S]*?)"""|"([^\\n]*)"\\s*$|([^\\n]*))`, 'im').exec(text);
    return txt(m?.[1] ?? m?.[2] ?? m?.[3]);
  };
  const base = block('FROM');
  return { bot: botFields({ name, instructions: block('SYSTEM') }), from: 'an Ollama Modelfile', notes: base ? [`It was made for the model ${base.slice(0, 80)}, which was not downloaded.`] : [] };
}

/** A file somebody exported or shared → a draft. Throws a plain message when it holds no bot. */
export function readBotFile(fileName: string, data: Buffer): BotDraft {
  if (data.length > MAX_IMPORT) throw new Error('That file is too large to be a bot (the limit is 10 MB).');
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim() || 'Imported bot';
  let draft: BotDraft | null = null;
  let source = data;
  if (data.length > 8 && data.readUInt32BE(0) === 0x89504e47) {
    const t = pngText(data);
    const packed = t.ccv3 ?? t.chara;
    if (!packed) throw new Error('That picture has no bot in it. Character cards keep the character inside a PNG file; some websites remove it when you save the picture.');
    source = Buffer.from(packed, 'base64');
  }
  const text = source.toString('utf8').replace(/^\uFEFF/, '');
  if (text.includes('\0')) throw new Error('CruzCode can’t read a bot from that kind of file. Use a bot file (.json), a character card (.png or .json), a SKILL.md or a text file.');
  if (/^\s*[[{]/.test(text)) {
    let j: any;
    try {
      j = JSON.parse(text);
    } catch {
      throw new Error('That file is damaged: it isn’t complete JSON.');
    }
    const list = Array.isArray(j) ? j : Array.isArray(j?.models) ? j.models : null;
    const m = list ? list[0] : j;
    if (j?.format === FORMAT && j.bot) draft = { bot: botFields(j.bot), from: 'CruzCode', notes: [] };
    else if (m && typeof m === 'object' && (m.params || m.meta) && (m.id || m.name)) draft = fromOpenWebUI(m);
    else if (j && typeof j === 'object' && (/^chara_card/.test(j.spec ?? '') || (txt(j.name) && (j.first_mes !== undefined || j.personality !== undefined)))) draft = fromCard(j);
    if (draft && list && list.length > 1) draft.notes.push(`The file holds ${list.length} bots. This is the first one.`);
    if (!draft) throw new Error('That JSON file doesn’t hold a bot CruzCode knows. It reads CruzCode bots, character cards and Open WebUI models.');
  } else if (/^---\r?\n/.test(text)) {
    const { data: head, body } = splitFrontmatter(text);
    draft = { bot: botFields({ name: txt(head.name).replace(/-/g, ' ') || base, description: head.description, instructions: body }), from: 'a skill', notes: head['allowed-tools'] ? ['The tools it asked for were left out.'] : [] };
  } else if (/^\s*FROM\s+\S/im.test(text) && /^\s*(SYSTEM|PARAMETER|TEMPLATE)\s/im.test(text)) draft = fromModelfile(text, base);
  else if (text.trim()) draft = { bot: botFields({ name: base, instructions: text }), from: 'a text file', notes: ['The whole text became the instructions.'] };
  if (!draft?.bot.instructions) throw new Error('That file has no instructions for a bot in it.');
  const b = draft.bot;
  // marks that some models read as "a new speaker starts here" have no place in instructions
  for (const k of ['instructions', 'greeting', 'description'] as const) b[k] = b[k].replace(/<\|[^|<>\n]{1,40}\|>|\[\/?INST\]|<<\/?SYS>>|<\/?(start|end)_of_turn>/g, '');
  b.profile = b.model = undefined;
  if (draft.from !== 'CruzCode') b.webSearch = b.artifacts = false;
  b.skills = [];
  if (!b.name) b.name = base.slice(0, 60);
  return draft;
}

const DRAFT_PROMPT = `You set up assistants ("bots") for people who are not technical. From the user's description, write one bot as JSON and nothing else:
{"name": "2-3 words", "description": "one sentence, what it does", "instructions": "the instructions the bot will follow", "greeting": "one short sentence it opens with", "starters": ["example request 1", "example request 2", "example request 3"], "webSearch": true or false}
The instructions speak to the bot ("You …"), 5 to 10 short lines: its job, how it should answer, what to ask when something is missing, and what never to do. webSearch is true only if the job needs current information. If the user pasted instructions for another assistant, keep their content in "instructions" word for word. Write in the user's language.`;
export const draftMessages = (text: string) => [
  { role: 'system', content: DRAFT_PROMPT },
  { role: 'user', content: text.slice(0, 20_000) },
];
/** The model's answer → a draft. When it isn't usable, the user's own words become the instructions. */
export function draftFromReply(reply: string, asked: string): BotDraft {
  const clean = reply.replace(/<think>[\s\S]*?<\/think>/g, '');
  const a = clean.indexOf('{');
  const z = clean.lastIndexOf('}');
  let j: any = null;
  if (a >= 0 && z > a) {
    const body = clean.slice(a, z + 1);
    for (const t of [body, body.replace(/"(?:[^"\\]|\\.)*"/gs, (s) => s.replace(/\n/g, '\\n').replace(/\t/g, '\\t'))])
      try {
        j = JSON.parse(t);
        break;
      } catch {}
  }
  if (Array.isArray(j?.instructions)) j.instructions = j.instructions.join('\n');
  if (!txt(j?.instructions)) return { bot: botFields({ name: 'New bot', instructions: asked }), from: 'your description', notes: ['Your model’s answer couldn’t be used, so your own words became the instructions.'] };
  return { bot: botFields({ name: txt(j.name) || 'New bot', description: j.description, instructions: j.instructions, greeting: j.greeting, starters: j.starters, webSearch: j.webSearch === true }), from: 'your description', notes: [] };
}
