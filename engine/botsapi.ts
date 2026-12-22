// The window's side of bots: /api/bots…, plus what runs without the window (schedules and Telegram).
import * as B from './bots.ts';
import type { Bot, Schedule } from './bots.ts';
import { readBotFile, exportBot, draftMessages, draftFromReply, MAX_IMPORT } from './botimport.ts';
import { botJobs } from './botjobs.ts';
import type { RunResult } from './botjobs.ts';
import { telegramLink, tg, cleanToken } from './telegram.ts';
import type { TelegramLink } from './telegram.ts';
import { setKey, getKey, deleteKey } from './keys.ts';

export type BotDeps = {
  pushState: () => void;
  broadcast: (e: any) => void;
  log: (level: 'info' | 'warn', text: string) => void;
  pickSavePath: (name: string) => Promise<string | null>;
  writeFile: (file: string, text: string) => void;
  /** the bot answers in a chat of its own, or goes on in `conv`; resolves when the answer is finished */
  run: (bot: Bot, text: string, o: { conv?: string; via: 'schedule' | 'telegram' }) => Promise<RunResult>;
  /** one short answer from a connected model */
  ask: (messages: any[]) => Promise<string>;
};
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export function botsApi(d: BotDeps) {
  const links = new Map<string, TelegramLink>();
  let over = false;
  const slot = (id: string) => `bot-${id}` as const;

  const connect = (bot: Bot) => {
    links.get(bot.id)?.stop();
    links.delete(bot.id);
    const token = bot.telegram?.on ? getKey(slot(bot.id))?.token : undefined;
    if (!token) return;
    const id = bot.id;
    links.set(
      id,
      telegramLink(token, bot.telegram!.username, {
        owner: () => B.getBot(id)?.telegram?.owner,
        changed: d.pushState,
        answer: async (text) => {
          const b = B.getBot(id);
          if (!b?.telegram) return 'This bot was removed from CruzCode.';
          if (/^\/new\b/.test(text)) {
            b.telegram.conv = undefined;
            B.saveBots();
            return 'Starting over. What would you like to talk about?';
          }
          const r = await d.run(b, text, { conv: b.telegram.conv, via: 'telegram' });
          const now = B.getBot(id);
          if (now?.telegram && r.conv && now.telegram.conv !== r.conv) (now.telegram.conv = r.conv), B.saveBots();
          return r.error ? `That didn’t work: ${r.error}` : r.text;
        },
      }),
    );
  };

  const jobs = botJobs({
    run: (bot, prompt) => d.run(bot, prompt, { via: 'schedule' }),
    changed: d.pushState,
    finished: (bot, s, r) => {
      d.log(r.error ? 'warn' : 'info', `schedule of bot ${bot.id}: ${r.error ?? 'done'}`);
      d.broadcast({ type: 'bot_done', bot: bot.id, name: bot.name, conv: r.conv, error: r.error, off: !s.on });
      if (s.telegram && !r.error) void links.get(bot.id)?.send(r.text).catch((e) => d.log('warn', `telegram: ${e.message}`));
    },
  });

  /** What the window knows about each bot. No secrets. */
  const list = () => {
    const running = jobs.running();
    return B.listBots().map((b) => ({ ...b, schedules: b.schedules.map((s) => ({ ...s, running: s.id === running || undefined })), telegram: b.telegram && { ...b.telegram, conv: undefined, status: links.get(b.id)?.status() ?? { state: 'off' } } }));
  };
  const need = (id: string) => {
    const b = B.getBot(id);
    if (!b) throw fail(404, 'That bot no longer exists.');
    return b;
  };

  /** POST /api/bots (create), /api/bots/draft, /api/bots/import */
  const route = async (what: string, b: any): Promise<any> => {
    if (what === 'create') return { bot: B.createBot(b) };
    if (what === 'import') {
      const data = Buffer.from(String(b.data ?? ''), 'base64');
      if (data.length > MAX_IMPORT) throw fail(400, 'That file is too large to be a bot (the limit is 10 MB).');
      return { draft: readBotFile(String(b.name ?? 'bot'), data) };
    }
    if (what === 'draft') {
      const text = String(b.text ?? '').trim();
      if (!text) throw fail(400, 'Say what the bot should do.');
      return { draft: draftFromReply(await d.ask(draftMessages(text)), text) };
    }
    throw fail(404, 'not found');
  };

  /** POST /api/bots/:id/:action */
  const action = async (id: string, act: string, b: any): Promise<any> => {
    const bot = need(id);
    switch (act) {
      case 'update':
        return { bot: B.updateBot(id, b) };
      case 'duplicate':
        return { bot: B.duplicateBot(id) };
      case 'delete': {
        links.get(id)?.stop();
        links.delete(id);
        return { ok: true, trashed: B.deleteBot(id)?.id };
      }
      case 'export': {
        const dest = await d.pickSavePath(`${bot.name.replace(/[^\w .-]+/g, '').trim().slice(0, 60) || 'bot'}.bot.json`);
        if (!dest) return { cancelled: true };
        d.writeFile(dest, exportBot(bot));
        return { path: dest };
      }
      case 'schedule':
        return { schedule: B.saveSchedule(id, b) };
      case 'schedule-remove':
        B.removeSchedule(id, String(b.id ?? ''));
        return { ok: true };
      case 'schedule-run': {
        if (jobs.running()) throw fail(409, 'Another scheduled run is still working. Try again when it is done.');
        void jobs.runNow(id, String(b.id ?? ''));
        return { ok: true };
      }
      case 'telegram-connect': {
        if (b.agreed !== true) throw fail(400, 'Read and accept the note about Telegram first.');
        const token = cleanToken(b.token);
        const me = await tg(token, 'getMe');
        const username = String(me?.username ?? '');
        if (!/^\w{3,40}$/.test(username)) throw fail(400, 'Telegram didn’t recognize that as a bot.');
        const other = B.listBots().find((x) => x.id !== id && x.telegram?.username === username);
        if (other) throw fail(400, `“${other.name}” already uses that Telegram bot. Create another one with BotFather.`);
        const same = bot.telegram?.username === username;
        setKey(slot(id), { token });
        bot.telegram = { username, on: true, owner: same ? bot.telegram!.owner : undefined, conv: same ? bot.telegram!.conv : undefined };
        B.saveBots();
        connect(bot);
        if (!bot.telegram.owner) links.get(id)?.newCode();
        return { ok: true };
      }
      case 'telegram-code':
        if (!links.has(id)) connect(bot);
        links.get(id)?.newCode();
        return { ok: true };
      case 'telegram-confirm': {
        const link = links.get(id);
        const who = link?.claim();
        if (!link || !who || !bot.telegram || who.id !== Number(b.id)) throw fail(400, 'That request is no longer waiting. Open the link again.');
        if (b.yes === true) {
          bot.telegram.owner = who;
          B.saveBots();
          link.clearClaim();
          void link.send(`Connected. You are talking to “${bot.name}” in CruzCode on your computer. I answer only you, and only while CruzCode is open.`).catch(() => {});
        } else link.newCode();
        return { ok: true };
      }
      case 'telegram-switch':
        if (!bot.telegram) throw fail(400, 'Telegram isn’t connected.');
        bot.telegram.on = b.on === true;
        B.saveBots();
        connect(bot);
        return { ok: true };
      case 'telegram-disconnect':
        links.get(id)?.stop();
        links.delete(id);
        bot.telegram = undefined;
        for (const s of bot.schedules) s.telegram = undefined;
        B.saveBots();
        deleteKey(slot(id));
        return { ok: true };
    }
    throw fail(404, 'not found');
  };

  return {
    list,
    route: async (what: string, b: any) => {
      const r = await route(what, b);
      d.pushState();
      return r;
    },
    action: async (id: string, act: string, b: any) => {
      const r = await action(id, act, b);
      d.pushState();
      return r;
    },
    start: () => {
      if (over) return;
      for (const b of B.listBots()) if (b.telegram?.on) connect(b);
      jobs.start();
    },
    /** after a safety copy is put back: everything is read again */
    reload: () => {
      for (const l of links.values()) l.stop();
      links.clear();
      B.reloadBots();
      for (const b of B.listBots()) if (b.telegram?.on) connect(b);
    },
    stop: () => {
      over = true;
      jobs.stop();
      for (const l of links.values()) l.stop();
      links.clear();
    },
  };
}
export type { Schedule };
