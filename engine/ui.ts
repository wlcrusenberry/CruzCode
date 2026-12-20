// Terminal rendering: colors, a spinner, streaming markdown, prompts and diffs. No dependencies.
import type { Interface as ReadlineInterface } from 'node:readline';

const out = process.stdout;
export const isTTY = !!out.isTTY;
const useColor = isTTY && !process.env.NO_COLOR;

const wrap = (open: string, close = '0') => (s: string) =>
  useColor ? `\x1b[${open}m${s}\x1b[${close}m` : s;

export const color = {
  bold: wrap('1', '22'),
  dim: wrap('2', '22'),
  italic: wrap('3', '23'),
  underline: wrap('4', '24'),
  red: wrap('31', '39'),
  green: wrap('32', '39'),
  yellow: wrap('33', '39'),
  blue: wrap('34', '39'),
  magenta: wrap('35', '39'),
  cyan: wrap('36', '39'),
  gray: wrap('90', '39'),
  orange: wrap('38;5;208', '39'),
  bgRed: wrap('48;5;52', '49'),
  bgGreen: wrap('48;5;22', '49'),
};

export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

/** Display width, counting East Asian wide characters and most emoji as 2 columns. */
export function visibleWidth(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const cp = ch.codePointAt(0)!;
    if (cp < 32 || (cp >= 0x300 && cp <= 0x36f) || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) continue;
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}

// ---------- GUI event layer ----------
// When the desktop app runs Cruz-Vibe, everything that would be drawn in the terminal becomes a structured event,
// and questions (permissions, choices) are answered from the window instead of readline.

export type DiffLine = { n: number; kind: ' ' | '-' | '+'; text: string };
export type AskRequest = { kind: 'choose' | 'text' | 'permission'; question: string; options?: string[]; def?: number; tool?: string; detail?: string };
export type UiEvent =
  | { type: 'text'; text: string; sub?: boolean }
  | { type: 'text_end' }
  | { type: 'reasoning'; text: string }
  | { type: 'status'; text: string | null }
  | { type: 'tool'; name: string; summary: string; sub: boolean }
  | { type: 'tool_result'; text: string; isError: boolean; sub: boolean }
  | { type: 'diff'; file: string; added: number; removed: number; lines: DiffLine[]; more: number }
  | { type: 'todos'; todos: { content: string; status: string }[] }
  | { type: 'plan'; text: string }
  | { type: 'log'; text: string }
  | { type: 'ask'; id: string; req: AskRequest }
  | { type: 'ask_done'; id: string; answer: string }
  | { type: string; [k: string]: any };

let sink: ((e: UiEvent) => void) | null = null;
let asker: ((req: AskRequest) => Promise<string | number>) | null = null;
export function setSink(s: ((e: UiEvent) => void) | null) {
  sink = s;
}
export function setAsker(a: ((req: AskRequest) => Promise<string | number>) | null) {
  asker = a;
}
export const guiMode = () => !!sink;
export function emit(e: UiEvent) {
  sink?.(e);
}

/** Model reasoning as it streams. */
export function thinkingText(t: string, show: boolean, first: boolean) {
  if (sink) return emit({ type: 'reasoning', text: t });
  if (!show) return;
  spinner.stop();
  if (first) out.write(color.gray('✻ '));
  out.write(color.gray(color.italic(t)));
}

export const columns = () => (out.columns && out.columns > 20 ? out.columns : 100);

// ---------- markdown ----------

function inline(s: string): string {
  // protect inline code first so ** inside code isn't styled
  const codes: string[] = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(color.cyan(c));
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s
    .replace(/\*\*([^*]+)\*\*/g, (_, t) => color.bold(t))
    .replace(/__([^_]+)__/g, (_, t) => color.bold(t))
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,!?:;]|$)/g, (_, p, t) => p + color.italic(t))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, t, u) => `${color.underline(t)} ${color.gray(`(${u})`)}`);
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

export type MdState = { inCode: boolean };

export function styleLine(line: string, st: MdState): string {
  if (/^\s*(```|~~~)/.test(line)) {
    st.inCode = !st.inCode;
    return color.gray(line);
  }
  if (st.inCode) return color.yellow(line);
  let m: RegExpMatchArray | null;
  if ((m = line.match(/^(#{1,6})\s+(.*)$/))) return color.bold(color.underline(inline(m[2])));
  if ((m = line.match(/^(\s*)[-*+]\s+(.*)$/))) return `${m[1]}${color.gray('•')} ${inline(m[2])}`;
  if ((m = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) return `${m[1]}${color.gray(m[2] + '.')} ${inline(m[3])}`;
  if ((m = line.match(/^>\s?(.*)$/))) return color.gray('│ ') + color.italic(inline(m[1]));
  if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) return color.gray('─'.repeat(Math.min(columns(), 60)));
  return inline(line);
}

export function renderMarkdown(text: string): string {
  const st: MdState = { inCode: false };
  return text.split('\n').map((l) => styleLine(l, st)).join('\n');
}

/**
 * Writes streamed text as it arrives, then re-draws each finished line with markdown styling.
 * Local models are often slow, so characters show immediately rather than waiting for a full line.
 */
export class MarkdownStream {
  private line = '';
  private st: MdState = { inCode: false };
  private started = false;
  private prefix: string;
  constructor(prefix = '') {
    this.prefix = prefix;
  }

  write(text: string) {
    if (!text) return;
    if (sink) {
      this.started = true;
      return emit({ type: 'text', text });
    }
    if (!this.started) {
      this.started = true;
      text = text.replace(/^\n+/, '');
      if (!text) return;
      out.write(this.prefix);
    }
    const parts = text.split('\n');
    parts.forEach((p, i) => {
      this.line += p;
      out.write(p);
      if (i < parts.length - 1) this.finishLine();
    });
  }

  private finishLine() {
    if (isTTY) {
      const w = visibleWidth((this.lineCount === 0 ? stripAnsi(this.prefix) : '') + this.line);
      const rows = Math.max(1, Math.ceil(w / columns()));
      if (rows > 1) out.write(`\x1b[${rows - 1}A`);
      out.write('\r\x1b[J' + (this.lineCount === 0 ? this.prefix : '') + styleLine(this.line, this.st));
    }
    out.write('\n');
    this.line = '';
    this.lineCount++;
  }
  private lineCount = 0;

  end() {
    if (sink) {
      if (this.started) emit({ type: 'text_end' });
      return;
    }
    if (this.line) this.finishLine();
    else if (this.started && this.lineCount === 0) out.write('\n');
  }
  get hasOutput() {
    return this.started;
  }
}

// ---------- spinner ----------

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export class Spinner {
  private timer: NodeJS.Timeout | null = null;
  private i = 0;
  private label = '';
  private t0 = 0;
  private guiOn = false;
  start(label: string) {
    if (sink) {
      this.guiOn = true;
      return emit({ type: 'status', text: stripAnsi(label) });
    }
    if (!isTTY) return;
    this.label = label;
    this.t0 = Date.now();
    if (this.timer) return;
    this.timer = setInterval(() => this.draw(), 90);
    this.draw();
  }
  update(label: string) {
    // in the app every turn has its own status line, so don't gate on a shared on/off flag
    if (sink) return emit({ type: 'status', text: stripAnsi(label) });
    this.label = label;
  }
  private draw() {
    const secs = Math.floor((Date.now() - this.t0) / 1000);
    const text = `${color.orange(FRAMES[this.i++ % FRAMES.length])} ${this.label} ${color.gray(`(${secs}s · esc or ctrl+c to interrupt)`)}`;
    out.write('\r\x1b[2K' + text.slice(0, columns() * 3));
  }
  stop() {
    if (sink) {
      if (this.guiOn) emit({ type: 'status', text: null });
      return;
    }
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    out.write('\r\x1b[2K');
  }
  get running() {
    return !!this.timer;
  }
}
export const spinner = new Spinner();

// ---------- prompts ----------

let rl: ReadlineInterface | null = null;
export function setReadline(r: ReadlineInterface | null) {
  rl = r;
}
export const canAsk = () => !!rl || !!asker;

export async function ask(question: string): Promise<string> {
  if (asker) return String(await asker({ kind: 'text', question: stripAnsi(question).trim() }));
  if (!rl) return '';
  spinner.stop();
  return new Promise((resolve) => rl!.question(question, (a) => resolve(a.trim())));
}

/** Numbered choice. Returns the index, or -1 when nothing could be asked. */
export async function choose(question: string, options: string[], def = 0, meta: Partial<AskRequest> = {}): Promise<number> {
  if (asker) return Number(await asker({ kind: 'choose', question: stripAnsi(question).trim(), options: options.map(stripAnsi), def, ...meta }));
  if (!rl) return -1;
  spinner.stop();
  out.write(question + '\n');
  options.forEach((o, i) => out.write(`  ${color.cyan(String(i + 1))}. ${o}\n`));
  for (;;) {
    const a = await ask(color.gray(`Choose 1-${options.length} [${def + 1}]: `));
    if (!a) return def;
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
    const byLetter = options.findIndex((o) => o.toLowerCase().startsWith(a.toLowerCase()));
    if (byLetter >= 0) return byLetter;
  }
}

// ---------- output helpers ----------

export function println(s = '') {
  if (sink) {
    const t = stripAnsi(s).replace(/^\n+|\n+$/g, '');
    if (t) emit({ type: 'log', text: t });
    return;
  }
  spinner.stop();
  out.write(s + '\n');
}

export function toolLine(name: string, summary: string, sub = false) {
  if (sink) return emit({ type: 'tool', name, summary: stripAnsi(summary), sub });
  const dot = sub ? color.gray('  ⎿ ') : color.green('⏺ ');
  println(`${dot}${color.bold(name)}${summary ? color.gray('(') + summary + color.gray(')') : ''}`);
}

export function resultLine(text: string, isError = false, sub = false) {
  if (sink) return emit({ type: 'tool_result', text: stripAnsi(text), isError, sub });
  const pad = sub ? '      ' : '  ';
  const lines = text.split('\n');
  const first = `${pad}${color.gray('⎿')}  ${isError ? color.red(lines[0]) : color.gray(lines[0])}`;
  println(first + (lines.length > 1 ? '\n' + lines.slice(1).map((l) => `${pad}   ${color.gray(l)}`).join('\n') : ''));
}

export function truncateMiddle(s: string, max: number) {
  s = s.replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}

/** A small unified-style diff of an edit: changed lines in red/green with a little context. */
export function showDiff(file: string, before: string, after: string, maxLines = 40) {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const ctx = 2;
  const from = Math.max(0, start - ctx);
  const width = String(Math.max(endA, endB) + ctx + 1).length;
  const rows: string[] = [];
  const num = (n: number) => color.gray(String(n + 1).padStart(width));
  for (let i = from; i < start; i++) rows.push(`${num(i)}   ${color.gray(a[i])}`);
  for (let i = start; i <= endA; i++) rows.push(`${num(i)} ${color.bgRed(color.red('- ' + a[i]))}`);
  for (let i = start; i <= endB; i++) rows.push(`${num(i)} ${color.bgGreen(color.green('+ ' + b[i]))}`);
  for (let i = endB + 1; i < Math.min(b.length, endB + 1 + ctx); i++) rows.push(`${num(i)}   ${color.gray(b[i])}`);
  const added = Math.max(0, endB - start + 1);
  const removed = Math.max(0, endA - start + 1);
  if (sink) {
    const lines: DiffLine[] = [];
    for (let i = from; i < start; i++) lines.push({ n: i + 1, kind: ' ', text: a[i] });
    for (let i = start; i <= endA; i++) lines.push({ n: i + 1, kind: '-', text: a[i] });
    for (let i = start; i <= endB; i++) lines.push({ n: i + 1, kind: '+', text: b[i] });
    for (let i = endB + 1; i < Math.min(b.length, endB + 1 + ctx); i++) lines.push({ n: i + 1, kind: ' ', text: b[i] });
    const cap = 400;
    return emit({ type: 'diff', file, added, removed, lines: lines.slice(0, cap), more: Math.max(0, lines.length - cap) });
  }
  resultLine(`${color.green(`+${added}`)} ${color.red(`-${removed}`)} in ${file}`);
  const shown = rows.slice(0, maxLines);
  for (const r of shown) println('     ' + r);
  if (rows.length > maxLines) println(color.gray(`     … ${rows.length - maxLines} more lines`));
}
