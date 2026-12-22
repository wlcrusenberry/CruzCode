// Runs bots on their schedules while CruzCode is open: one at a time, each run a chat of its own. A run missed while the
// computer slept or CruzCode was closed happens once, late. A failed run is tried once more after 10 minutes; three
// failed runs in a row turn the schedule off.
import { listBots, getBot, saveBots, nextRun } from './bots.ts';
import type { Bot, Schedule } from './bots.ts';

export type RunResult = { conv?: string; text: string; error?: string };
export type JobDeps = {
  /** the bot answers `prompt` in a chat of its own; never throws */
  run: (bot: Bot, prompt: string) => Promise<RunResult>;
  finished: (bot: Bot, s: Schedule, r: RunResult) => void;
  changed: () => void;
  now?: () => number;
};
const RETRY_MS = 10 * 60_000;
export const FAILS_OFF = 3;

export function botJobs(d: JobDeps) {
  const now = d.now ?? Date.now;
  let busy: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  const find = (botId: string, sid: string) => {
    const bot = getBot(botId);
    const s = bot?.schedules.find((x) => x.id === sid);
    return bot && s ? { bot, s } : null;
  };

  /** One run; `manual` ("Run now") changes nothing about when it runs next. */
  const runOne = async (botId: string, sid: string, manual = false): Promise<RunResult | null> => {
    if (busy) return null;
    const it = find(botId, sid);
    if (!it) return null;
    busy = sid;
    d.changed();
    let r: RunResult;
    try {
      r = await d.run(it.bot, it.s.prompt);
    } catch (e: any) {
      r = { text: '', error: String(e?.message ?? e) };
    } finally {
      busy = null;
    }
    // the bot or schedule may have been changed or deleted while it ran
    const after = find(botId, sid);
    if (after) {
      const s = after.s;
      s.lastRun = now();
      s.note = r.error ? r.error.slice(0, 300) : undefined;
      if (!manual) {
        const next = nextRun(s.when, now());
        if (!r.error) (s.failures = 0), (s.retry = undefined), (s.nextRun = next);
        else if (!s.retry && now() + RETRY_MS < next) (s.retry = true), (s.nextRun = now() + RETRY_MS);
        else {
          s.failures++;
          s.retry = undefined;
          s.nextRun = next;
          if (s.failures >= FAILS_OFF) (s.on = false), (s.note = `Turned off after ${FAILS_OFF} failed runs. The last problem: ${r.error}`.slice(0, 300));
        }
      }
      saveBots();
      d.finished(after.bot, s, r);
    }
    d.changed();
    return r;
  };

  const tick = async () => {
    if (busy) return;
    const due = listBots()
      .flatMap((b) => b.schedules.filter((s) => s.on && s.nextRun <= now()).map((s) => ({ b: b.id, s: s.id, at: s.nextRun })))
      .sort((x, y) => x.at - y.at)[0];
    if (due) await runOne(due.b, due.s);
  };
  return {
    tick,
    runNow: (botId: string, sid: string) => runOne(botId, sid, true),
    running: () => busy,
    start: () => {
      timer ??= setInterval(() => void tick().catch(() => {}), 20_000);
      timer.unref();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
