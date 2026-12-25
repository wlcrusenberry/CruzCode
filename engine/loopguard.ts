// Stops a model that keeps doing the same thing. Local models can get stuck running one command again and again, or
// taking turns between two or three, and a note asking them to stop is often ignored. So this one acts: a call that
// gave the same result three times with nothing changed in between isn't run again, the repeats are taken out of what
// the model reads (seeing them makes it repeat more), and if it still goes on, the turn ends with an explanation.
import type { Msg } from './provider.ts';

/** How often a call may give the same result, with nothing changed in between, before it is held back. */
const SAME = 3;
/** Waiting for something (a background command, a "sleep") and pressing the same button are normal, up to a point. */
const PATIENT = 12;
/** Steps in a row that brought nothing new, whatever the calls were. */
const STALE = 10;
/** Warnings before the turn ends. Real progress sets them back, but never past TOTAL in one turn. */
const STRIKES = 3;
const TOTAL = 10;

export type Did = { name: string; input: any; readOnly: boolean; /** a command that only reads */ reads?: boolean };

const WORDS_ONLY = new Set(['description', 'timeout']); // these don't change what a command does

/** The same key for calls that do the same thing. */
export function callKey(name: string, input: any): string {
  const tidy = (v: any): any =>
    Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, tidy(v[k])])) : typeof v === 'string' ? v.trim() : v;
  const o = input && typeof input === 'object' ? { ...input } : { input };
  if (name === 'Bash') for (const k of WORDS_ONLY) delete o[k];
  return `${name} ${JSON.stringify(tidy(o))}`;
}

/** A result without what differs on every run by itself: how long it took and the time of day. */
export const plainResult = (text: string) =>
  text.replace(/\b\d+(\.\d+)?\s?(ms|s|sec|secs|seconds?|minutes?)\b/gi, '#').replace(/\b\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\b/g, '#').replace(/\s+/g, ' ').trim();

const EMPTY = /^(\(no output\)|\(?command (ran|finished|completed)[^\n]*)?$/i;

export class LoopGuard {
  private calls = new Map<string, { result: string; same: number; runs: number }>();
  private results = new Set<string>();
  private stale = 0;
  private strikes = 0;
  private total = 0;

  private limit(d: Did): number {
    if (d.name === 'BashOutput' || (d.name === 'Bash' && /\bsleep\s+\d/.test(String(d.input?.command ?? '')))) return PATIENT;
    return d.name.startsWith('Browser') && !d.readOnly ? PATIENT : SAME;
  }

  /** The answer to give instead of running this call once more, or null to go ahead. */
  hold(d: Did): string | null {
    const c = this.calls.get(callKey(d.name, d.input));
    if (!c || c.same < this.limit(d)) return null;
    this.strike();
    return `Not run: this exact ${d.name} call already gave the same result ${c.same} times, and nothing was changed in between, so it would only do so again. The result was:\n${c.result.slice(0, 1200) || '(no output)'}\n\nDo not call it again. Use what it already tells you: read the file it points to, change something, or try a really different way. If you can't get further, stop calling tools and tell the user what is blocking you.`;
  }

  /** Remember what a call gave. Returns a note to add to its result when it brought nothing new. */
  ran(d: Did, text: string, isError: boolean): string {
    const key = callKey(d.name, d.input);
    const result = plainResult(text);
    const was = this.calls.get(key);
    const known = this.results.has(result);
    const c = { result: text, same: was && plainResult(was.result) === result ? was.same + 1 : 1, runs: (was?.runs ?? 0) + 1 };
    const quiet = EMPTY.test(text.trim());
    // the same change made over and over (there and back again) is no progress
    const changed =
      !isError && !d.readOnly && !d.reads && d.name !== 'TodoWrite' && c.runs < SAME && (d.name !== 'Bash' || quiet || !known);
    if (changed) {
      // what was run before may give something else now
      for (const x of this.calls.values()) x.same = 0;
      this.strikes = 0;
    }
    this.calls.set(key, c);
    this.results.add(result);
    this.stale = changed || !known ? 0 : this.stale + 1;
    if (this.stale >= STALE && this.limit(d) === SAME) {
      this.stale = 0;
      this.strike();
      return `[Note: the last ${STALE} steps brought nothing new. You are going in circles. Say to yourself what you know, then do something really different, or stop and tell the user what is blocking you.]`;
    }
    return c.same >= 2 && this.limit(d) === SAME ? `[Note: this is the same result as before (${c.same} times now), and nothing was changed in between. Running it again won't help: use what it tells you.]` : '';
  }

  /** A call that could not even start (no such tool, unreadable input). */
  refused(name: string, args: string) {
    const key = `! ${name} ${args}`;
    const runs = (this.calls.get(key)?.runs ?? 0) + 1;
    this.calls.set(key, { result: '', same: 0, runs });
    if (runs >= SAME) this.strike();
  }

  /** The model repeated itself, in its calls or in its text. */
  strike() {
    this.strikes++;
    this.total++;
  }

  get stuck(): boolean {
    return this.strikes > 0;
  }
  get over(): boolean {
    return this.strikes >= STRIKES || this.total >= TOTAL;
  }
}

/** Take repeated calls with the same answer out of the history, all but the last of each: a model that reads its own
 *  repeats goes on repeating. Only whole pairs go (one call and its result), so the order of messages stays valid. */
export function dropRepeatedCalls(messages: Msg[]): number {
  const seen = new Set<string>();
  let gone = 0;
  for (let i = messages.length - 2; i >= 0; i--) {
    const a = messages[i] as any;
    const t = messages[i + 1] as any;
    if (a.role !== 'assistant' || a.tool_calls?.length !== 1 || t.role !== 'tool' || t.tool_call_id !== a.tool_calls[0].id) continue;
    if (messages[i + 2]?.role === 'tool') continue;
    let input: any = a.tool_calls[0].function.arguments;
    try {
      input = JSON.parse(input);
    } catch {}
    const text = String(t.content).split(/\n\n\[Note: |\nDo not call it again/)[0].replace(/^Not run: this exact [^\n]*\n/, '');
    const key = `${callKey(a.tool_calls[0].function.name, input)}\n${plainResult(text).slice(0, 600)}`;
    if (!seen.has(key)) seen.add(key);
    else if (!String(a.content ?? '').trim()) {
      messages.splice(i, 2);
      gone++;
    }
  }
  return gone;
}

export const WRAP_UP =
  'Stop here: you kept repeating the same steps without getting further. Do not call tools. In a few plain sentences, tell the user: what you were trying to do, what is already done, what exactly is blocking you (with the key error message), and one or two different ways to go on.';
