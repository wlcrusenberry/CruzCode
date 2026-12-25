// The build log of a project: everything that happened while the AI worked on it, in plain text you can read, search
// and hand on. One file per project folder, in <data>/logs/projects (not in the project, so it is never published or
// packed into an installer): each request, each reply, every tool call with its whole input, result and time, what the
// helpers did, and why the work ended. Passwords and keys are masked before anything is written.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { redact } from './log.ts';
import { DATA_DIR } from './store.ts';

const MAX = 5_000_000; // then the file becomes "earlier", and a new one starts
const INPUT = 6000;
const RESULT = 12_000;
const THOUGHT = 3000;

export type Step =
  | { kind: 'start'; text: string; model: string; mode: string; chat: string; how?: string }
  | { kind: 'reply'; who?: string; text: string; thought: string; tokens?: number; ms: number; end?: string }
  | { kind: 'tool'; who?: string; name: string; input: string; result: string; ms: number }
  | { kind: 'note'; text: string }
  | { kind: 'problem'; text: string }
  | { kind: 'end'; why: string; ms: number; steps: number; files: string[] };

export function logOf(folder: string): string {
  const full = path.resolve(folder);
  const name = path.basename(full).replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 60) || 'project';
  return path.join(DATA_DIR, 'logs', 'projects', `${name}-${crypto.createHash('sha256').update(full).digest('hex').slice(0, 8)}.log`);
}
const earlier = (file: string) => file.replace(/\.log$/, '.earlier.log');

const two = (n: number) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
const took = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const cut = (t: string, max: number) => (t.length <= max ? t : `${t.slice(0, max * 0.6)}\n… [${t.length - max} characters left out] …\n${t.slice(-max * 0.4)}`);
const indent = (t: string) => t.replace(/\s+$/, '').split('\n').map((l) => `    ${l}`).join('\n');

/** Did this result report a failure? */
export const failed = (result: string) => /^(Error\b|Not run\b|Interrupted|A PreToolUse hook blocked)/.test(result) || /\n?\[Exit code (?!0\])[^\]]*\]/.test(result);

/** A tool call's input, readable: a command as a command, a file's text as text. */
function inputText(name: string, json: string): string {
  let o: any;
  try {
    o = JSON.parse(json);
  } catch {
    return json;
  }
  if (!o || typeof o !== 'object') return json;
  if (name === 'Bash' && typeof o.command === 'string') return `$ ${o.command}`;
  return Object.entries(o)
    .map(([k, v]) => {
      const t = typeof v === 'string' ? v : JSON.stringify(v);
      return t.includes('\n') ? `${k}:\n${indent(t)}` : `${k}: ${t}`;
    })
    .join('\n');
}

export function stepText(s: Step): string {
  const at = `[${stamp()}]`;
  const by = 'who' in s && s.who ? ` (${s.who})` : '';
  if (s.kind === 'start') return `\n${'='.repeat(78)}\n${at} REQUEST · ${s.chat} · ${s.model} · ${s.mode}${s.how ? ` · ${s.how}` : ''}\n${indent(cut(s.text, INPUT))}\n`;
  if (s.kind === 'reply') {
    const facts = [took(s.ms), s.tokens ? `${s.tokens} tokens` : '', s.thought ? `thought for ${s.thought.length} characters` : '', s.end && !['stop', 'tool_calls'].includes(s.end) ? `ended by: ${s.end === 'loop' ? 'repeating itself' : s.end}` : ''].filter(Boolean).join(' · ');
    return `${at} MODEL${by} · ${facts}\n${s.thought.trim() ? `${indent(`(thinking) ${cut(s.thought.trim(), THOUGHT)}`)}\n` : ''}${s.text.trim() ? `${indent(cut(s.text, INPUT))}\n` : ''}`;
  }
  if (s.kind === 'tool') return `${at} ${failed(s.result) ? 'FAILED' : 'STEP'}${by} · ${s.name} · ${took(s.ms)}\n${indent(cut(inputText(s.name, s.input), INPUT))}\n    ---\n${indent(cut(s.result || '(nothing)', RESULT))}\n`;
  if (s.kind === 'note') return `${at} NOTE · ${s.text}\n`;
  if (s.kind === 'problem') return `${at} PROBLEM · ${s.text}\n`;
  return `${at} END · ${s.why} · ${took(s.ms)} · ${s.steps} step${s.steps === 1 ? '' : 's'}${s.files.length ? ` · files changed: ${s.files.slice(0, 40).join(', ')}${s.files.length > 40 ? ` and ${s.files.length - 40} more` : ''}` : ' · no files changed'}\n`;
}

/** Add a step to a project's log. Logging must never stop the work, so problems here are ignored. */
export function addStep(folder: string, s: Step) {
  try {
    const file = logOf(folder);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let size = -1;
    try {
      size = fs.statSync(file).size;
    } catch {}
    if (size > MAX) {
      fs.renameSync(file, earlier(file));
      size = -1;
    }
    const head = size < 0 ? `CruzCode build log\nProject folder: ${path.resolve(folder)}\nStarted: ${stamp()}\nPasswords and keys are masked. Very long results are shortened.\n` : '';
    fs.appendFileSync(file, head + redact(stepText(s)), { mode: 0o600 });
  } catch {}
}

/** The end of a project's log, starting at a whole entry. */
export function readLog(folder: string, max = 400_000): { file: string; text: string; size: number; more: boolean; earlier: string | null } {
  const file = logOf(folder);
  const old = fs.existsSync(earlier(file)) ? earlier(file) : null;
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const from = Math.max(0, size - max);
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    let text = buf.toString('utf8');
    if (from) text = text.slice(Math.max(0, text.search(/^\[\d{4}-/m)));
    return { file, text, size, more: from > 0, earlier: old };
  } catch {
    return { file, text: '', size: 0, more: false, earlier: old };
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
}
