// A bot's own Telegram connection: CruzCode asks Telegram for new messages (nothing on this computer is opened to the
// internet) and answers one person, the owner, in a private chat. Everyone else, and every group, is ignored without a
// reply. The token is part of each address, so addresses never go into a message or the log.
import crypto from 'node:crypto';

export type TgMessage = { id: number; from: number; name: string; text: string; date: number; private: boolean };
export class TelegramError extends Error {
  code: number;
  retryAfter: number;
  constructor(code: number, message: string, retryAfter = 0) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}
let base = 'https://api.telegram.org';
/** Tests talk to a stand-in. */
export const setTelegramBase = (u: string) => void (base = u);

export const cleanToken = (t: unknown) => {
  const m = /\b(\d{5,20}:[A-Za-z0-9_-]{30,100})(?![\w-])/.exec(String(t ?? ''));
  if (!m) throw new Error('That isn’t a Telegram bot token. It looks like 123456789:ABC-xyz… and BotFather sends it after you create the bot.');
  return m[1];
};

export async function tg(token: string, method: string, body: Record<string, unknown> = {}, signal?: AbortSignal, timeout = 20_000): Promise<any> {
  let r: Response;
  let j: any;
  try {
    const t = AbortSignal.timeout(timeout);
    r = await fetch(`${base}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, t]) : t, redirect: 'error' });
    j = await r.json();
  } catch (e: any) {
    if (signal?.aborted) throw new TelegramError(-1, 'stopped');
    throw new TelegramError(0, 'Couldn’t reach Telegram. Check your internet connection.');
  }
  if (j?.ok) return j.result;
  const code = Number(j?.error_code) || r.status;
  if (code === 401 || code === 404) throw new TelegramError(401, 'Telegram doesn’t accept this token any more. Get a new one from BotFather and connect again.');
  if (code === 409) throw new TelegramError(409, 'Another program is answering as this Telegram bot. Stop it, or create a new bot for CruzCode.');
  throw new TelegramError(code, String(j?.description ?? `Telegram answered ${code}`).split(token).join('…').slice(0, 200), Number(j?.parameters?.retry_after) || 0);
}

/** Cuts a long answer at paragraph, line or word ends so each part fits in one Telegram message. */
export function splitMessage(text: string, max = 4000): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max);
    let cut = Math.max(head.lastIndexOf('\n\n'), 0);
    if (cut < max / 2) cut = head.lastIndexOf('\n');
    if (cut < max / 2) cut = head.lastIndexOf(' ');
    if (cut < max / 2) cut = /[\uD800-\uDBFF]$/.test(head) ? max - 1 : max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

export async function sendText(token: string, chat: number, text: string, signal?: AbortSignal) {
  for (const part of splitMessage(text).slice(0, 10))
    for (let tries = 0; ; tries++) {
      try {
        await tg(token, 'sendMessage', { chat_id: chat, text: part, link_preview_options: { is_disabled: true } }, signal);
        break;
      } catch (e: any) {
        if (e.code !== 429 || tries >= 3) throw e;
        await new Promise((r) => setTimeout(r, Math.min(60, e.retryAfter || 2) * 1000));
      }
    }
}

export type TgStatus = { state: 'off' | 'connecting' | 'waiting' | 'on' | 'error'; error?: string; link?: string; claim?: { id: number; name: string } };
export type TgDeps = {
  owner: () => { id: number; name: string } | undefined;
  /** the owner's message → the answer */
  answer: (text: string) => Promise<string>;
  changed: () => void;
  now?: () => number;
};
const STALE_MS = 10 * 60_000; // messages sent while CruzCode was closed are not answered hours later
const CODE_MS = 10 * 60_000;

/** One connection. `link()` gives a one-time link; whoever opens it is shown in the app, and becomes the owner only when the user says so there. */
export function telegramLink(token: string, username: string, d: TgDeps) {
  const now = d.now ?? Date.now;
  let status: TgStatus = { state: 'connecting' };
  let code: { text: string; until: number } | null = null;
  let claim: { id: number; name: string } | undefined;
  const ctl = new AbortController();
  let working = false;
  const set = (s: TgStatus) => {
    const was = JSON.stringify(status);
    status = s;
    if (JSON.stringify(s) !== was) d.changed();
  };
  const idle = () => set({ state: d.owner() ? 'on' : 'waiting', claim, link: !d.owner() && code && code.until > now() ? `https://t.me/${username}?start=${code.text}` : undefined });

  const read = (u: any): TgMessage | null => {
    const m = u?.message;
    if (!m?.from || m.from.is_bot || !Number.isSafeInteger(m.from.id)) return null;
    return { id: m.message_id, from: m.from.id, name: [m.from.first_name, m.from.last_name].filter(Boolean).join(' ').slice(0, 80) || 'Someone', text: typeof m.text === 'string' ? m.text : '', date: Number(m.date) * 1000, private: m.chat?.type === 'private' && m.chat.id === m.from.id };
  };

  const handle = async (m: TgMessage) => {
    if (!m.private) return;
    const owner = d.owner();
    if (!owner) {
      const given = /^\/start ([\w-]{8,64})$/.exec(m.text)?.[1];
      if (given && code && code.until > now() && given.length === code.text.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(code.text))) {
        code = null; // works once
        claim = { id: m.from, name: m.name };
        idle();
        await sendText(token, m.from, 'Almost done. Go back to CruzCode on your computer and confirm that this is you.', ctl.signal).catch(() => {});
      }
      return;
    }
    if (m.from !== owner.id || m.date < now() - STALE_MS) return;
    if (!m.text) return void (await sendText(token, owner.id, 'I can only read text messages here.', ctl.signal));
    if (/^\/start\b/.test(m.text)) return void (await sendText(token, owner.id, 'I’m ready. Send me a message, or /new to start over.', ctl.signal));
    if (working) return void (await sendText(token, owner.id, 'I’m still working on your last message. Send this again when I’m done.', ctl.signal));
    working = true;
    // the answer is worked out beside the loop, so new messages are still read meanwhile
    void (async () => {
      const typing = () => void tg(token, 'sendChatAction', { chat_id: owner.id, action: 'typing' }, ctl.signal).catch(() => {});
      typing();
      const t = setInterval(typing, 5000);
      try {
        const reply = await d.answer(m.text).catch((e) => `That didn’t work: ${e?.message ?? e}`);
        clearInterval(t);
        await sendText(token, owner.id, reply || '(no answer)', ctl.signal);
      } catch (e: any) {
        if (e.code !== -1) set({ ...status, error: `The last answer couldn’t be sent: ${e.message}` });
      } finally {
        clearInterval(t);
        working = false;
      }
    })();
  };

  const loop = async () => {
    let offset = 0;
    let wait = 0;
    let ready = false;
    while (!ctl.signal.aborted) {
      try {
        if (!ready) {
          await tg(token, 'deleteWebhook', {}, ctl.signal); // a bot used elsewhere before may have one, which blocks reading
          ready = true;
          idle();
        }
        const ups = await tg(token, 'getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, ctl.signal, 70_000);
        if (status.state === 'error') idle();
        wait = 0;
        for (const u of Array.isArray(ups) ? ups : []) {
          offset = Math.max(offset, Number(u.update_id) + 1);
          const m = read(u);
          if (m) await handle(m).catch(() => {});
        }
        if (code && code.until <= now()) (code = null), idle();
      } catch (e: any) {
        if (ctl.signal.aborted) return;
        set({ state: 'error', error: e.message });
        if (e.code === 401) return; // a new token is needed: asking again can't help
        wait = Math.min(300, e.retryAfter || (wait ? wait * 2 : 5));
        await new Promise<void>((r) => {
          const t = setTimeout(r, wait * 1000);
          ctl.signal.addEventListener('abort', () => (clearTimeout(t), r()), { once: true });
        });
      }
    }
  };
  void loop();

  return {
    status: () => status,
    newCode: () => {
      code = { text: crypto.randomBytes(18).toString('base64url'), until: now() + CODE_MS };
      claim = undefined;
      idle();
    },
    claim: () => claim,
    clearClaim: () => {
      claim = undefined;
      idle();
    },
    refresh: idle,
    send: (text: string) => (d.owner() ? sendText(token, d.owner()!.id, text, ctl.signal) : Promise.resolve()),
    stop: () => {
      ctl.abort();
      status = { state: 'off' };
    },
  };
}
export type TelegramLink = ReturnType<typeof telegramLink>;
