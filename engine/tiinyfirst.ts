// At every launch CruzCode tries the Tiiny Pocket first, then your default connection, then the others. What it lands
// on is used until CruzCode closes or you pick something yourself; the default you saved is never changed.
import fs from 'node:fs';
import type { Profile } from './config.ts';

export type TiinyStart = {
  /** looking · using (it answered) · fallback (saved, not answering) · found (not added yet) · missing (TiinyOS is here, but no Tiiny) */
  status: 'idle' | 'looking' | 'using' | 'fallback' | 'found' | 'missing';
  name?: string;
  /** The connection used instead. */
  using?: string;
  error?: string;
  needsKey?: boolean;
  /** It answered only after another connection was already in use. */
  late?: boolean;
  at: number;
};
type Deps = {
  profiles: () => Record<string, Profile>;
  saved: () => string;
  /** Check a connection and show its status. */
  check: (name: string) => Promise<unknown>;
  result: (name: string) => { ok: boolean; error: string } | undefined;
  /** The same question without touching the status, for looking again. */
  answers: (name: string) => Promise<boolean>;
  /** Is there a Tiiny behind TiinyOS on this computer? */
  look: () => Promise<{ ok: boolean; needsKey?: boolean }>;
  installed: () => boolean;
  changed: () => void;
  timing?: Partial<typeof TIMING>;
};
const TIMING = { wait: 8000, every: 15_000, until: 5 * 60_000 };

/** The address TiinyOS gives this computer. It only exists while TiinyOS is open. */
export const tiinyAddress = () => process.env.CRUZ_TIINY_URL || 'http://openai.api.tiiny';
export const tiinyOsInstalled = () => (process.env.CRUZ_TIINYOS ? process.env.CRUZ_TIINYOS === '1' : process.platform === 'darwin' && fs.existsSync('/Applications/TiinyOS.app'));
/** It wants its key, or its services are still starting: a Tiiny is there all the same. */
export const tiinyIsThere = (status?: number) => [401, 403, 502, 503].includes(status ?? 0);

export function createTiinyFirst(d: Deps) {
  const T = { ...TIMING, ...d.timing };
  let picked: string | undefined;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let view: TiinyStart = { status: 'idle', at: 0 };
  const show = (v: Omit<TiinyStart, 'at'>) => {
    view = { ...v, at: Date.now() };
    d.changed();
  };
  const isTiiny = (n: string) => d.profiles()[n]?.type === 'tiiny';
  const inTime = (p: Promise<unknown>) => Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, T.wait).unref())]);
  const ok = (n: string) => !!d.result(n)?.ok;

  async function run() {
    const names = Object.keys(d.profiles());
    const saved = d.saved();
    const first = (list: string[]) => list.sort((a, b) => Number(b === saved) - Number(a === saved));
    const tiinys = first(names.filter(isTiiny));
    if (tiinys.length) {
      picked = tiinys[0];
      show({ status: 'looking', name: picked });
    }
    const checks = new Map(names.map((n) => [n, d.check(n).catch(() => {})]));
    if (!names.length) return; // the first-run screen looks for it
    if (!tiinys.length) {
      if (!(await added())) again(added);
      return;
    }
    for (const n of tiinys) {
      await inTime(checks.get(n)!);
      if (stopped) return;
      if (ok(n)) return use(n);
    }
    // a cloud service only when it is the default you chose: never picked for you
    const others = first(names.filter((n) => !isTiiny(n) && (n === saved || !d.profiles()[n].cloud)));
    let next: string | undefined;
    for (const n of others) {
      await inTime(checks.get(n)!);
      if (stopped) return;
      if (ok(n)) {
        next = n;
        break;
      }
    }
    picked = next;
    show({ status: 'fallback', name: tiinys[0], using: next, error: d.result(tiinys[0])?.error || 'It didn’t answer.' });
    again(async () => {
      for (const n of tiinys) {
        if (!isTiiny(n) || !(await d.answers(n).catch(() => false)) || stopped) continue;
        await d.check(n);
        if (stopped || !ok(n)) continue;
        use(n, true);
        return true;
      }
      return false;
    });
  }
  function use(name: string, late = false) {
    picked = name;
    show({ status: 'using', name, late });
  }
  /** No Tiiny added yet: is there one to offer? */
  async function added() {
    if (Object.keys(d.profiles()).some(isTiiny)) return true;
    const r = await d.look().catch(() => ({ ok: false, needsKey: false }));
    if (stopped) return true;
    if (r.ok) show({ status: 'found', needsKey: r.needsKey });
    else if (!d.installed()) return true; // nothing says there is a Tiiny: don't bring it up
    else if (view.status !== 'missing') show({ status: 'missing', using: d.saved() });
    return r.ok;
  }
  /** TiinyOS often opens after CruzCode: keep looking for a few minutes. */
  function again(look: () => Promise<boolean>) {
    const end = Date.now() + T.until;
    const next = () => {
      if (stopped || Date.now() > end) return;
      timer = setTimeout(() => void look().then((done) => done || next(), next), T.every);
      timer.unref();
    };
    next();
  }
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  return {
    run,
    /** The connection in use: what the launch landed on, else the saved default. */
    active: () => (picked && d.profiles()[picked] ? picked : d.saved()),
    view: () => view,
    /** You picked a connection yourself: that one it is. */
    chosen: () => {
      stop();
      picked = undefined;
      view = { status: 'idle', at: 0 };
    },
    stop,
  };
}
