// File tools: Read, Write, Edit, MultiEdit, LS, Glob, Grep.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { obj, ToolError } from './types.ts';
import type { Tool, ToolContext } from './types.ts';
import { showDiff, resultLine } from '../ui.ts';
import { assistOf, looseFind, reindent, closestLines } from '../assist.ts';

export function resolvePath(p: string, ctx: ToolContext): string {
  if (!p) throw new ToolError('A path is required.');
  if (p === '~' || p.startsWith('~/')) p = path.join(os.homedir(), p.slice(1));
  return path.resolve(ctx.cwd, p);
}

const rel = (p: string, ctx: ToolContext) => {
  const r = path.relative(ctx.cwd, p);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p;
};

const IMAGE_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
export const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', '.next', '.cache', '__pycache__', '.venv', 'venv', 'target', '.idea', '.DS_Store', 'coverage']);

function isBinary(buf: Buffer) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** CruzCode's own starter screen in a new app: there's nothing of the user's in it to lose. */
const isStarterFile = (file: string) => {
  try {
    return /(^|[\\/])App\.jsx?$/.test(file) && fs.readFileSync(file, 'utf8').startsWith('// The first screen. CruzCode replaces this with your app.');
  } catch {
    return false;
  }
};

/** Write needs a fresh Read so it never overwrites what the model hasn't seen. An assisted Edit does not: it only
 *  replaces text that is in the file right now, which already proves the model knows what it is changing. */
function mustHaveRead(file: string, ctx: ToolContext, exactEdit = false) {
  if (exactEdit) return;
  const seen = ctx.state.readFiles.get(file);
  if (seen === undefined && isStarterFile(file)) return;
  if (seen === undefined) {
    // hand over a short file right here: it saves small models a turn and a detour
    const size = fs.statSync(file).size;
    const text = size <= 6000 ? fs.readFileSync(file, 'utf8') : '';
    if (!text || text.includes('\0')) throw new ToolError(`You must Read ${file} before changing it.`);
    markRead(file, ctx);
    throw new ToolError(`Nothing was written: ${file} already exists and you hadn't read it. This is what it holds now:\n\n${text}\n\nIf it still needs your change, call the tool again; keep what should stay.`);
  }
  const now = fs.statSync(file).mtimeMs;
  if (now > seen + 1) throw new ToolError(`${file} changed on disk since you read it (by the user or a command). Read it again first.`);
}

function markRead(file: string, ctx: ToolContext) {
  try {
    ctx.state.readFiles.set(file, fs.statSync(file).mtimeMs);
  } catch {}
}

export const Read: Tool = {
  name: 'Read',
  description:
    'Read a file from the local filesystem. Returns lines numbered like `cat -n` (the number and a tab come before each line; they are not part of the file). ' +
    'Reads up to 2000 lines by default; use offset (1-based line) and limit for long files. Can show images to the model when the endpoint supports vision. ' +
    'Always read a file before editing it. Reading several files at once (several calls in one reply) is encouraged.',
  parameters: obj(
    {
      file_path: { type: 'string', description: 'Path of the file (absolute, or relative to the working directory)' },
      offset: { type: 'number', description: 'Line to start at (1-based)' },
      limit: { type: 'number', description: 'Number of lines to read' },
    },
    ['file_path'],
  ),
  readOnly: true,
  summarize: (i) => i.file_path + (i.offset ? `:${i.offset}` : ''),
  async run(i, ctx) {
    const file = resolvePath(i.file_path, ctx);
    let st: fs.Stats;
    try {
      st = await fsp.stat(file);
    } catch {
      const dir = path.dirname(file);
      let hint = '';
      try {
        const base = path.basename(file).toLowerCase();
        const near = (await fsp.readdir(dir)).filter((f) => f.toLowerCase().includes(base.split('.')[0])).slice(0, 5);
        if (near.length) hint = ` Similar names in ${rel(dir, ctx)}: ${near.join(', ')}`;
      } catch {}
      throw new ToolError(`File does not exist: ${file}.${hint}`);
    }
    if (st.isDirectory()) throw new ToolError(`${file} is a directory. Use LS to list it.`);
    const ext = path.extname(file).toLowerCase();
    if (IMAGE_EXT[ext]) {
      if (!ctx.provider.supportsVision) return `${file} is an image (${st.size} bytes). This model is not set up to see images (set "vision": true on the profile if it can).`;
      if (st.size > 8 * 1024 * 1024) throw new ToolError('Image is larger than 8 MB.');
      const data = (await fsp.readFile(file)).toString('base64');
      markRead(file, ctx);
      return { text: `Image ${file} is attached below.`, images: [`data:${IMAGE_EXT[ext]};base64,${data}`] };
    }
    if (st.size > 50 * 1024 * 1024 && !i.offset) throw new ToolError(`File is ${Math.round(st.size / 1e6)} MB; read it in parts with offset and limit, or search it with Grep.`);
    const buf = await fsp.readFile(file);
    if (isBinary(buf)) throw new ToolError(`${file} is a binary file (${st.size} bytes).`);
    markRead(file, ctx);
    const text = buf.toString('utf8');
    if (!text.length) return `(${file} is empty)`;
    const lines = text.split(/\r?\n/);
    const start = Math.max(1, Math.floor(i.offset ?? 1));
    const limit = Math.max(1, Math.floor(i.limit ?? 2000));
    const slice = lines.slice(start - 1, start - 1 + limit);
    let body = slice
      .map((l, k) => `${String(start + k).padStart(6)}\t${l.length > 2000 ? l.slice(0, 2000) + '… [line truncated]' : l}`)
      .join('\n');
    const end = start - 1 + slice.length;
    if (end < lines.length) body += `\n\n[Showing lines ${start}-${end} of ${lines.length}. Use offset=${end + 1} to read more.]`;
    return body;
  },
};

export const Write: Tool = {
  name: 'Write',
  description:
    'Write a file, replacing it if it exists (Read an existing file first). Creates parent directories. Prefer Edit for changes to existing files; ' +
    'use Write for new files or complete rewrites. Never create documentation files unless asked.',
  parameters: obj(
    {
      file_path: { type: 'string', description: 'Path of the file' },
      content: { type: 'string', description: 'The full content to write' },
    },
    ['file_path', 'content'],
  ),
  readOnly: false,
  summarize: (i) => i.file_path,
  async run(i, ctx) {
    const file = resolvePath(i.file_path, ctx);
    if (typeof i.content !== 'string') throw new ToolError('content must be a string.');
    const exists = fs.existsSync(file);
    let before = '';
    if (exists) {
      mustHaveRead(file, ctx);
      before = await fsp.readFile(file, 'utf8');
    }
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, i.content);
    markRead(file, ctx);
    const n = i.content.split('\n').length - (i.content.endsWith('\n') ? 1 : 0);
    if (!ctx.quiet) {
      if (exists) showDiff(rel(file, ctx), before, i.content);
      else resultLine(`Wrote ${n} lines to ${rel(file, ctx)}`);
    }
    return exists ? `Updated ${file} (${n} lines).` : `Created ${file} (${n} lines).`;
  },
};

/** Small-model help is on: edits may match ignoring whitespace, and need no prior Read (old_string proves what's there). */
const assisted = (ctx: ToolContext) => assistOf(ctx.config).repair;

function applyEdit(content: string, oldS: string, newS: string, replaceAll: boolean, file: string, loose = false, notes?: string[]): string {
  if (oldS === newS) throw new ToolError('old_string and new_string are the same; nothing to change.');
  const crlf = content.includes('\r\n');
  if (crlf && !oldS.includes('\r\n')) {
    oldS = oldS.replace(/\n/g, '\r\n');
    newS = newS.replace(/\n/g, '\r\n');
  }
  const count = oldS ? content.split(oldS).length - 1 : 0;
  if (count === 0) {
    if (loose && oldS.trim()) {
      const hit = looseFind(content, oldS);
      if (hit) {
        notes?.push('matched ignoring whitespace differences');
        return content.slice(0, hit.start) + reindent(hit.text, oldS, newS) + content.slice(hit.end);
      }
      const near = closestLines(content, oldS);
      if (near) throw new ToolError(`old_string was not found in ${file}. The closest lines in the file are:\n${near}\nCopy old_string exactly from the file (without the line numbers) and try again.`);
    }
    // help the model find what it meant: same text ignoring indentation / trailing spaces?
    const norm = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).join('\n');
    const hint = norm(content).includes(norm(oldS))
      ? ' The text exists with different indentation or whitespace: Read the file again and copy old_string exactly.'
      : ' Read the file again and copy old_string exactly, including whitespace.';
    throw new ToolError(`old_string was not found in ${file}.${hint}`);
  }
  if (count > 1 && !replaceAll)
    throw new ToolError(`old_string appears ${count} times in ${file}. Add surrounding lines to make it unique, or set replace_all to true.`);
  return replaceAll ? content.split(oldS).join(newS) : content.replace(oldS, () => newS);
}

export const Edit: Tool = {
  name: 'Edit',
  description:
    'Replace exact text in a file. old_string must match the file exactly (whitespace and indentation included, without the line-number prefix from Read) ' +
    'and be unique unless replace_all is true. Read the file first. To create a new file, use an empty old_string.',
  parameters: obj(
    {
      file_path: { type: 'string', description: 'Path of the file' },
      old_string: { type: 'string', description: 'Exact text to replace' },
      new_string: { type: 'string', description: 'Replacement text' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
    },
    ['file_path', 'old_string', 'new_string'],
  ),
  readOnly: false,
  summarize: (i) => i.file_path,
  async run(i, ctx) {
    const file = resolvePath(i.file_path, ctx);
    if (!fs.existsSync(file)) {
      if (i.old_string) throw new ToolError(`File does not exist: ${file}. To create it, use an empty old_string or Write.`);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, i.new_string ?? '');
      markRead(file, ctx);
      if (!ctx.quiet) resultLine(`Created ${rel(file, ctx)}`);
      return `Created ${file}.`;
    }
    mustHaveRead(file, ctx, assisted(ctx));
    const before = await fsp.readFile(file, 'utf8');
    const notes: string[] = [];
    const after = applyEdit(before, i.old_string ?? '', i.new_string ?? '', !!i.replace_all, file, assisted(ctx), notes);
    await fsp.writeFile(file, after);
    markRead(file, ctx);
    if (!ctx.quiet) showDiff(rel(file, ctx), before, after);
    return `Edited ${file}${notes.length ? ` (${notes.join('; ')})` : ''}.`;
  },
};

export const MultiEdit: Tool = {
  name: 'MultiEdit',
  description:
    'Make several Edit-style replacements in one file, applied in order and all-or-nothing. Each edit has old_string, new_string and optional replace_all. Read the file first.',
  parameters: obj(
    {
      file_path: { type: 'string' },
      edits: {
        type: 'array',
        items: obj({ old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, ['old_string', 'new_string']),
      },
    },
    ['file_path', 'edits'],
  ),
  readOnly: false,
  summarize: (i) => `${i.file_path}, ${i.edits?.length ?? 0} edits`,
  async run(i, ctx) {
    const file = resolvePath(i.file_path, ctx);
    if (!Array.isArray(i.edits) || !i.edits.length) throw new ToolError('edits must be a non-empty array.');
    mustHaveRead(file, ctx, assisted(ctx));
    const before = await fsp.readFile(file, 'utf8');
    let cur = before;
    i.edits.forEach((e: any, k: number) => {
      try {
        cur = applyEdit(cur, e.old_string ?? '', e.new_string ?? '', !!e.replace_all, file, assisted(ctx));
      } catch (err: any) {
        throw new ToolError(`Edit ${k + 1} failed, nothing was changed: ${err.message}`);
      }
    });
    await fsp.writeFile(file, cur);
    markRead(file, ctx);
    if (!ctx.quiet) showDiff(rel(file, ctx), before, cur);
    return `Applied ${i.edits.length} edits to ${file}.`;
  },
};

export const LS: Tool = {
  name: 'LS',
  description: 'List a directory. Directories end with "/". Prefer Glob and Grep when you know what you are looking for.',
  parameters: obj({ path: { type: 'string', description: 'Directory (default: working directory)' }, ignore: { type: 'array', items: { type: 'string' }, description: 'Glob patterns to leave out' } }),
  readOnly: true,
  summarize: (i) => i.path ?? '.',
  async run(i, ctx) {
    const dir = resolvePath(i.path ?? '.', ctx);
    const ents = await fsp.readdir(dir, { withFileTypes: true });
    const names = ents
      .filter((e) => !(i.ignore ?? []).some((g: string) => path.matchesGlob(e.name, g)))
      .map((e) => (e.isDirectory() ? e.name + '/' : e.name))
      .sort((a, b) => (a.endsWith('/') === b.endsWith('/') ? a.localeCompare(b) : a.endsWith('/') ? -1 : 1));
    if (!names.length) return `${dir} is empty.`;
    const shown = names.slice(0, 500);
    return `${dir}\n` + shown.map((n) => `  ${n}`).join('\n') + (names.length > 500 ? `\n  … ${names.length - 500} more` : '');
  },
};

export const Glob: Tool = {
  name: 'Glob',
  description: 'Find files by glob pattern such as "**/*.ts" or "src/**/test_*.py". Returns paths sorted by most recently modified. Skips node_modules, .git and build folders unless the pattern names them.',
  parameters: obj({ pattern: { type: 'string' }, path: { type: 'string', description: 'Directory to search (default: working directory)' } }, ['pattern']),
  readOnly: true,
  summarize: (i) => i.pattern + (i.path ? ` in ${i.path}` : ''),
  async run(i, ctx) {
    const root = resolvePath(i.path ?? '.', ctx);
    const pattern: string = i.pattern;
    const named = (d: string) => pattern.includes(d);
    const found: { p: string; m: number }[] = [];
    for await (const f of fsp.glob(pattern, {
      cwd: root,
      exclude: (name: any) => {
        const base = typeof name === 'string' ? path.basename(name) : name.name;
        return SKIP_DIRS.has(base) && !named(base);
      },
    } as any)) {
      if (ctx.signal.aborted) break;
      const abs = path.resolve(root, String(f));
      try {
        const st = fs.statSync(abs);
        if (st.isFile()) found.push({ p: abs, m: st.mtimeMs });
      } catch {}
      if (found.length > 5000) break;
    }
    if (!found.length) return 'No files found.';
    found.sort((a, b) => b.m - a.m);
    const list = found.slice(0, 200).map((f) => rel(f.p, ctx));
    return list.join('\n') + (found.length > 200 ? `\n… ${found.length - 200} more (narrow the pattern)` : '');
  },
};

// ---------- Grep ----------

let rgPath: string | null | undefined;
function findRg(): string | null {
  if (rgPath !== undefined) return rgPath;
  // spawnSync looks only at real executables on PATH, never shell functions or aliases
  const r = spawnSync('rg', ['--version'], { encoding: 'utf8' });
  rgPath = r.status === 0 && /ripgrep/.test(r.stdout) ? 'rg' : null;
  return rgPath;
}

const TYPE_EXT: Record<string, string[]> = {
  js: ['js', 'mjs', 'cjs', 'jsx'], ts: ['ts', 'tsx', 'mts', 'cts'], py: ['py'], rust: ['rs'], go: ['go'], java: ['java'],
  c: ['c', 'h'], cpp: ['cpp', 'cc', 'hpp', 'hh', 'cxx'], rb: ['rb'], php: ['php'], css: ['css', 'scss', 'less'],
  html: ['html', 'htm'], json: ['json'], md: ['md', 'markdown'], swift: ['swift'], kotlin: ['kt', 'kts'], sh: ['sh', 'bash', 'zsh'],
  yaml: ['yml', 'yaml'], toml: ['toml'], sql: ['sql'], cs: ['cs'],
};

export const Grep: Tool = {
  name: 'Grep',
  description:
    'Search file contents with a regular expression (ripgrep syntax). output_mode: "files_with_matches" (default, paths only), "content" (matching lines; supports -n, -A, -B, -C), or "count". ' +
    'Filter with glob (e.g. "*.ts") or type (e.g. "py"). Use this instead of running grep in Bash.',
  parameters: obj(
    {
      pattern: { type: 'string', description: 'Regular expression' },
      path: { type: 'string', description: 'File or directory (default: working directory)' },
      glob: { type: 'string' },
      type: { type: 'string' },
      output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
      '-i': { type: 'boolean', description: 'Case insensitive' },
      '-n': { type: 'boolean', description: 'Line numbers (content mode, default true)' },
      '-A': { type: 'number' },
      '-B': { type: 'number' },
      '-C': { type: 'number' },
      multiline: { type: 'boolean' },
      head_limit: { type: 'number', description: 'Return only the first N lines/entries' },
    },
    ['pattern'],
  ),
  readOnly: true,
  summarize: (i) => `"${i.pattern}"${i.path ? ` in ${i.path}` : ''}${i.glob ? ` ${i.glob}` : ''}`,
  async run(i, ctx) {
    const target = resolvePath(i.path ?? '.', ctx);
    const mode = i.output_mode ?? 'files_with_matches';
    const limit = i.head_limit ?? (mode === 'content' ? 300 : 200);
    let lines: string[];
    if (findRg()) lines = await rgSearch(i, target, mode, ctx);
    else lines = await jsSearch(i, target, mode, ctx);
    if (!lines.length) return 'No matches found.';
    const outLines = lines.map((l) => (l.startsWith(ctx.cwd + path.sep) ? l.slice(ctx.cwd.length + 1) : l));
    return outLines.slice(0, limit).join('\n') + (outLines.length > limit ? `\n… ${outLines.length - limit} more (use head_limit or narrow the search)` : '');
  },
};

function rgSearch(i: any, target: string, mode: string, ctx: ToolContext): Promise<string[]> {
  const args = ['--color=never', '--no-heading', '--max-columns=500'];
  if (mode === 'files_with_matches') args.push('-l');
  else if (mode === 'count') args.push('-c');
  else {
    if (i['-n'] !== false) args.push('-n');
    for (const k of ['-A', '-B', '-C']) if (i[k] !== undefined) args.push(k, String(i[k]));
  }
  if (i['-i']) args.push('-i');
  if (i.multiline) args.push('-U', '--multiline-dotall');
  if (i.glob) args.push('--glob', i.glob);
  if (i.type) args.push('--type', i.type);
  args.push('--', i.pattern, target);
  return new Promise((resolve, reject) => {
    const p = spawn(rgPath!, args, { cwd: ctx.cwd, signal: ctx.signal });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => {
      out += d;
      if (out.length > 2_000_000) p.kill();
    });
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 2 && !out) reject(new ToolError(err.trim() || 'ripgrep failed'));
      else resolve(out.split('\n').filter(Boolean));
    });
  });
}

async function* walk(dir: string, signal: AbortSignal): AsyncGenerator<string> {
  let ents: fs.Dirent[];
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (signal.aborted) return;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) yield* walk(p, signal);
    } else if (e.isFile()) yield p;
  }
}

async function jsSearch(i: any, target: string, mode: string, ctx: ToolContext): Promise<string[]> {
  let re: RegExp;
  try {
    re = new RegExp(i.pattern, (i['-i'] ? 'i' : '') + (i.multiline ? 'gs' : 'g'));
  } catch (e: any) {
    throw new ToolError(`Invalid regular expression: ${e.message}`);
  }
  const exts = i.type ? TYPE_EXT[i.type] : null;
  const st = await fsp.stat(target);
  const files: string[] = [];
  if (st.isFile()) files.push(target);
  else for await (const f of walk(target, ctx.signal)) files.push(f);
  const out: string[] = [];
  const before = i['-B'] ?? i['-C'] ?? 0;
  const after = i['-A'] ?? i['-C'] ?? 0;
  for (const f of files) {
    if (exts && !exts.includes(path.extname(f).slice(1))) continue;
    if (i.glob && !path.matchesGlob(path.basename(f), i.glob) && !path.matchesGlob(path.relative(target, f), i.glob)) continue;
    let buf: Buffer;
    try {
      const s = await fsp.stat(f);
      if (s.size > 5_000_000) continue;
      buf = await fsp.readFile(f);
    } catch {
      continue;
    }
    if (isBinary(buf)) continue;
    const text = buf.toString('utf8');
    re.lastIndex = 0;
    if (mode === 'files_with_matches') {
      if (re.test(text)) out.push(f);
      continue;
    }
    const lines = text.split(/\r?\n/);
    const hits: number[] = [];
    if (i.multiline) {
      for (const m of text.matchAll(re)) hits.push(text.slice(0, m.index).split('\n').length - 1);
    } else {
      const lre = new RegExp(i.pattern, i['-i'] ? 'i' : '');
      lines.forEach((l, k) => lre.test(l) && hits.push(k));
    }
    if (!hits.length) continue;
    if (mode === 'count') {
      out.push(`${f}:${hits.length}`);
      continue;
    }
    const show = new Set<number>();
    for (const h of hits) for (let k = Math.max(0, h - before); k <= Math.min(lines.length - 1, h + after); k++) show.add(k);
    const hitSet = new Set(hits);
    let last = -2;
    for (const k of [...show].sort((a, b) => a - b)) {
      if (last >= 0 && k > last + 1) out.push('--');
      const sep = hitSet.has(k) ? ':' : '-';
      out.push(i['-n'] === false ? `${f}${sep}${lines[k]}` : `${f}${sep}${k + 1}${sep}${lines[k].slice(0, 500)}`);
      last = k;
    }
    if (out.length > 20000) break;
  }
  return out;
}
