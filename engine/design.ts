// The design check: the CruzCode window opens the app unseen at phone, tablet and computer size, and the page script
// (designprobe.ts) reports what a ruler can find. What has an exact answer is put right here, without a model; what
// doesn't goes to the model. A repair stays only when a second look finds fewer problems.
import path from 'node:path';
import fs from 'node:fs';
import { appState } from './appbuild.ts';
import type { BuildKind } from './appbuild.ts';
import { canUndo, chosen, joinEdits, setLook, spot, undoEdit } from './designedit.ts';
import type { Look } from './designedit.ts';
import type { CheckResult } from './validate.ts';

export type Problem = { kind: string; title: string; sizes: string[]; count: number; bad: number; what: string; text: string; where: string; at: string; cure?: Look };
export type DesignReport = { at: number; sizes: string[]; problems: Problem[]; repaired: string[] };
type Raw = { size: string; kind: string; tag: string; cls: string; at: string; near: string; text: string; what: string; bad: number; cure?: Look; now?: string[] };

const KINDS: Record<string, { title: string; fixed: string; hint: string }> = {
  contrast: { title: 'Text that’s hard to read', fixed: 'Made faint text easier to read', hint: 'Use a darker or lighter color.' },
  'tiny-text': { title: 'Very small text', fixed: 'Made tiny text bigger', hint: 'Use at least 12px.' },
  'cut-off': { title: 'Words cut off', fixed: '', hint: 'Let the box grow with its words: no fixed height or width, and let text wrap.' },
  'too-wide': { title: 'Wider than the screen', fixed: '', hint: 'Make it fit: no fixed width, let rows wrap or stack on small screens (flex-wrap, grid-cols-1 sm:grid-cols-2), min-w-0 on flexible children; put a wide table in a box with overflow-x-auto.' },
  'pushed-in': { title: 'An empty strip on phones', fixed: '', hint: 'Remove the left margin or padding on small screens and keep it from md: up.' },
  squashed: { title: 'Columns squeezed on phones', fixed: '', hint: 'Stack them on small screens.' },
  overlap: { title: 'Words on top of each other', fixed: '', hint: 'Give each its own space, or move the one on top to where there is no text.' },
  'small-target': { title: 'Small buttons', fixed: 'Made small buttons easier to tap', hint: 'Make it at least 44px high and wide.' },
  'broken-image': { title: 'A picture that doesn’t load', fixed: '', hint: 'Use a picture that exists in the project, or draw it with SVG or CSS. Never invent an address.' },
  stretched: { title: 'A stretched picture', fixed: 'Fixed stretched pictures', hint: 'Add object-cover.' },
  uneven: { title: 'Out of line', fixed: '', hint: 'Give all items in the row the same margin and padding.' },
};

const reports = new Map<string, DesignReport>();
export const designReport = (root: string) => reports.get(root) ?? null;

// ---------- asking the window ----------

const waiting = new Map<string, { id: number; busy: () => void; done: (r: Raw[] | null) => void }>();
let seq = 0;
/** What the window measured. Everything in it was written by the page, so it's cut to size and never trusted. */
export function designMeasured(root: string, id: number, pages: any) {
  const w = waiting.get(root);
  if (!w || w.id !== id) return;
  if (pages === 'started') return w.busy();
  if (!Array.isArray(pages) || !pages.length || pages.some((p) => !p || p.error)) return w.done(null);
  const t = (v: any, n: number) => String(v ?? '').replace(/[\0-\x1f`]/g, ' ').slice(0, n);
  const look = (c: any): Look | undefined => (c && typeof c === 'object' ? Object.fromEntries(Object.entries(c).slice(0, 8).map(([k, v]) => [t(k, 30), t(v, 30)])) : undefined);
  w.done(
    pages.slice(0, 4).flatMap((p) =>
      (Array.isArray(p.problems) ? p.problems : [])
        .slice(0, 200)
        .filter((x: any) => x && Object.hasOwn(KINDS, String(x.kind)))
        .map((x: any) => ({ size: t(p.size, 10), kind: String(x.kind), tag: t(x.tag, 30), cls: t(x.cls, 300), at: t(x.at, 1000), near: t(x.near, 1000), text: t(x.text, 60), what: t(x.what, 300), bad: Math.min(3, Math.max(1, Number(x.bad) || 1)), cure: look(x.cure), now: Array.isArray(x.now) ? x.now.slice(0, 4).map((v: any) => t(v, 40)) : [] })),
    ),
  );
}

export type Ask = (e: { type: 'app_measure'; root: string; id: number; port: number; sizes: string[] }) => void;
/** Null when no window with this app open answers. */
function look(root: string, sizes: string[], ask: Ask, signal?: AbortSignal): Promise<Raw[] | null> {
  waiting.get(root)?.done(null);
  return new Promise((resolve) => {
    const id = ++seq;
    const done = (r: Raw[] | null) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (waiting.get(root)?.id === id) waiting.delete(root);
      resolve(r);
    };
    const stop = () => done(null);
    let timer = setTimeout(stop, 3000); // nobody there
    const busy = () => (clearTimeout(timer), (timer = setTimeout(stop, 20_000)));
    signal?.addEventListener('abort', stop, { once: true });
    waiting.set(root, { id, busy, done });
    ask({ type: 'app_measure', root, id, port: appState(root).port, sizes });
  });
}

/** One entry per problem, however many sizes and repeats it shows up in. */
export function group(root: string, raw: Raw[]): Problem[] {
  const mine = chosen(root);
  const all = new Map<string, Problem>();
  for (const r of raw) {
    if (r.now?.some((n) => mine.includes(n))) continue; // the user picked this look
    const key = `${r.kind}|${r.at || `${r.near}|${r.tag}|${r.cls || r.text}`}`;
    const p = all.get(key);
    if (p) {
      if (!p.sizes.includes(r.size)) p.sizes.push(r.size);
      p.count++;
      p.bad = Math.max(p.bad, r.bad);
      continue;
    }
    const s = spot(root, r.at || r.near);
    const file = s ? `${path.relative(fs.realpathSync(root), s.file).replaceAll('\\', '/')}, line ${(r.at || r.near).split(':').at(-2)}` : '';
    all.set(key, { kind: r.kind, title: KINDS[r.kind].title, sizes: [r.size], count: 1, bad: r.bad, what: r.what, text: r.text, where: /^css-/.test(r.cls) ? 'The part that says' : `<${r.tag}${r.cls ? ` className="${r.cls}"` : ''}>${file ? `${r.at ? ' at ' : ' inside the element at '}${file}` : ''}`, at: s && r.at ? r.at : '', cure: r.cure });
  }
  return [...all.values()].sort((a, b) => b.bad - a.bad);
}
const score = (l: Problem[]) => l.reduce((n, p) => n + p.bad, 0);

/** Exact repairs, straight in the code. The number that changed something. */
function repair(root: string, list: Problem[]): { edits: number; what: string[] } {
  let edits = 0;
  const what = new Set<string>();
  // from the end of each file up: a change on a line moves what comes after it on that line
  const line = (p: Problem) => p.at.split(':').slice(-2).map(Number);
  for (const p of [...list].filter((x) => x.cure && x.at).sort((a, b) => line(b)[0] - line(a)[0] || line(b)[1] - line(a)[1]))
    try {
      if (setLook(root, p.at, p.cure!)) edits++, what.add(KINDS[p.kind].fixed);
    } catch {} // not simple enough: the model gets it
  joinEdits(root, edits);
  return { edits, what: [...what] };
}

// phone apps have no classes, and no Tailwind to advise
const PHONE: Record<string, string> = { 'too-wide': 'Make it fit: no fixed width, flexWrap: \'wrap\' on rows, flexShrink: 1 on text, or a horizontal ScrollView.', squashed: 'Put them under each other.', 'pushed-in': 'Remove the extra space on the left.', stretched: 'Use resizeMode="cover".' };
const forModel = (p: Problem) => {
  const phone = p.where === 'The part that says';
  return `- ${phone ? `${p.where} “${p.text}”` : `${p.where}${p.text ? ` (“${p.text}”)` : ''}`}: ${p.what} [${p.sizes.join(', ')}]. ${(phone && PHONE[p.kind]) || KINDS[p.kind].hint}`;
};

/** Measure, repair what has an exact answer, and report the rest. Null when no window could look. */
export async function checkDesign(root: string, kind: BuildKind, ask: Ask, o: { repair: boolean; signal?: AbortSignal }): Promise<DesignReport | null> {
  if (appState(root).phase !== 'ready') return null;
  const sizes = kind === 'mobile' ? ['phone'] : ['phone', 'tablet', 'computer'];
  const first = await look(root, sizes, ask, o.signal);
  if (!first) return null;
  let problems = group(root, first);
  let repaired: string[] = [];
  // all of them, or else without the bigger buttons, which are the ones that can push other things aside
  for (const list of o.repair && kind === 'web' ? [problems, problems.filter((p) => p.kind !== 'small-target')] : []) {
    if (repaired.length || o.signal?.aborted || (list !== problems && list.length === problems.length)) break;
    const r = repair(root, list);
    if (r.edits) {
      await new Promise((ok) => setTimeout(ok, 400)); // the dev server notices the files
      const again = await look(root, sizes, ask, o.signal);
      const left = again && group(root, again);
      const broken = appState(root).problem;
      if (left && !broken && score(left) < score(problems)) {
        problems = left;
        repaired = r.what;
      } else if (canUndo(root)) undoEdit(root);
    }
  }
  const report: DesignReport = { at: Date.now(), sizes, problems, repaired };
  reports.set(root, report);
  return report;
}

/** The step after every reply. Only clear faults go back to the model, and only once per reply: looks are never a reason to go in circles. */
export async function designStep(root: string, kind: BuildKind, ask: Ask, o: { sent: { design?: boolean }; onFix?: (t: string) => void; signal?: AbortSignal }): Promise<CheckResult | null> {
  const t0 = Date.now();
  const r = await checkDesign(root, kind, ask, { repair: true, signal: o.signal });
  if (!r) return null;
  for (const t of r.repaired) o.onFix?.(t);
  const serious = r.problems.filter((p) => p.bad >= 3).slice(0, 10);
  const back = serious.length > 0 && !o.sent.design;
  if (back) o.sent.design = true;
  return { label: 'the layout', ok: !back, output: back ? `CruzCode opened the app at ${r.sizes.join(', ')} size and measured it. Fix these with small edits, and keep everything else as it is.${r.repaired.length ? ' CruzCode has just changed some of these files itself, so Read a file again before you edit it.' : ''}\n${serious.map(forModel).join('\n')}` : '', ms: Date.now() - t0 };
}

/** The list for "Let CruzCode fix these". */
export const fixRequest = (r: DesignReport) => `Fix these layout problems with small edits. Keep everything else as it is, and tell me in plain words what you changed:\n${r.problems.slice(0, 15).map(forModel).join('\n')}`;
