// Help for smaller local models. Most of their failures in an agent are not wrong ideas but wrong shapes: a tool
// called "read_file" instead of Read, "path" instead of file_path, JSON with single quotes, line numbers copied from
// Read output into an edit, an edit whose indentation is off by a few spaces. Each repair here fixes one of those
// shapes when the intent is unambiguous, and leaves anything ambiguous to the model with a clear error.
import type { AssistConfig, Config } from './config.ts';
import type { ToolCall } from './provider.ts';

export function assistOf(cfg: Config | undefined): Required<Omit<AssistConfig, 'planner'>> & { planner: string } {
  const a = cfg?.assist ?? {};
  const on = a.enabled !== false;
  return {
    enabled: on,
    repair: on && a.repair !== false,
    tune: on && a.tune !== false,
    lean: on ? (a.lean ?? 'auto') : 'off',
    planner: on ? (a.planner ?? 'off') : 'off',
  };
}

// ---------- JSON ----------

/** Parse JSON the way small models write it: code fences, single quotes, bare keys, Python literals, comments,
 *  trailing commas, raw newlines inside strings, missing closing brackets, or a whole object encoded as a string. */
export function repairJson(text: string): any {
  if (typeof text !== 'string') return text;
  const attempt = (t: string) => {
    try {
      return { ok: true, v: JSON.parse(t) };
    } catch {
      return { ok: false, v: undefined };
    }
  };
  let r = attempt(text);
  if (r.ok) return typeof r.v === 'string' && /^\s*[{[]/.test(r.v) ? (repairJson(r.v) ?? r.v) : r.v;
  let t = text.trim().replace(/^```[\w-]*\s*/, '').replace(/```\s*$/, '').trim();
  const start = t.search(/[{[]/);
  if (start > 0) t = t.slice(start);
  t = normalizeJsonish(t);
  r = attempt(t);
  if (r.ok) return r.v;
  r = attempt(closeBrackets(t));
  return r.ok ? r.v : undefined;
}

/** One pass over the text, outside and inside strings, turning JSON-ish into JSON. */
function normalizeJsonish(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      // a string: re-emit it double-quoted with raw control characters escaped
      const q = ch;
      let j = i + 1;
      let body = '';
      while (j < s.length && s[j] !== q) {
        if (s[j] === '\\' && j + 1 < s.length) {
          const nx = s[j + 1];
          body += nx === "'" ? "'" : `\\${nx}`;
          j += 2;
          continue;
        }
        const c = s[j];
        if (c === '\n') body += '\\n';
        else if (c === '\r') body += '\\r';
        else if (c === '\t') body += '\\t';
        else if (c === '"' && q === "'") body += '\\"';
        else body += c;
        j++;
      }
      out += `"${body}"`;
      i = j + 1;
      continue;
    }
    if (ch === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && s[i + 1] === '*') {
      const e = s.indexOf('*/', i + 2);
      i = e < 0 ? s.length : e + 2;
      continue;
    }
    const word = s.slice(i).match(/^[A-Za-z_$][\w$]*/);
    if (word) {
      const w = word[0];
      const after = s.slice(i + w.length).match(/^\s*:/);
      if (after) out += `"${w}"`; // a bare key
      else out += w === 'True' ? 'true' : w === 'False' ? 'false' : w === 'None' || w === 'undefined' ? 'null' : w;
      i += w.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

/** Append whatever closing quotes and brackets a cut-off object needs. */
function closeBrackets(s: string): string {
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if ((ch === '}' || ch === ']') && stack.length) stack.pop();
  }
  return (inStr ? s + '"' : s).replace(/,\s*$/, '') + stack.reverse().join('');
}

// ---------- tool names ----------

/** Names other agents and model trainers use for Cruz-Vibe's tools. */
const NAME_ALIASES: Record<string, string> = {
  readfile: 'Read', read_file: 'Read', open_file: 'Read', view_file: 'Read', view: 'Read', cat: 'Read', get_file: 'Read', file_read: 'Read', readfiles: 'Read',
  writefile: 'Write', write_file: 'Write', create_file: 'Write', save_file: 'Write', file_write: 'Write', createfile: 'Write', write_to_file: 'Write',
  editfile: 'Edit', edit_file: 'Edit', str_replace: 'Edit', str_replace_editor: 'Edit', replace_in_file: 'Edit', replace: 'Edit', modify_file: 'Edit', apply_edit: 'Edit', search_replace: 'Edit', file_edit: 'Edit', update_file: 'Edit',
  multi_edit: 'MultiEdit', edits: 'MultiEdit',
  bash: 'Bash', shell: 'Bash', run: 'Bash', run_command: 'Bash', execute: 'Bash', execute_command: 'Bash', exec: 'Bash', terminal: 'Bash', run_shell_command: 'Bash', cmd: 'Bash', command: 'Bash', run_terminal_cmd: 'Bash', sh: 'Bash',
  ls: 'LS', list: 'LS', list_dir: 'LS', list_directory: 'LS', list_files: 'LS', listdir: 'LS', dir: 'LS', directory: 'LS',
  glob: 'Glob', find: 'Glob', find_files: 'Glob', file_search: 'Glob', search_files: 'Glob',
  grep: 'Grep', search: 'Grep', search_code: 'Grep', code_search: 'Grep', grep_search: 'Grep', ripgrep: 'Grep', rg: 'Grep', search_text: 'Grep',
  todo: 'TodoWrite', todowrite: 'TodoWrite', todo_write: 'TodoWrite', update_todos: 'TodoWrite', todos: 'TodoWrite',
  web_search: 'WebSearch', websearch: 'WebSearch', google: 'WebSearch',
  web_fetch: 'WebFetch', fetch: 'WebFetch', fetch_url: 'WebFetch', browse: 'WebFetch', open_url: 'WebFetch',
};

const norm = (s: string) => s.toLowerCase().replace(/^(functions?|tools?)[.:]/, '').replace(/[^a-z0-9]/g, '');

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** The tool a model meant, or null. Exact and case-insensitive names first, then known aliases, then a close spelling. */
export function resolveToolName(name: string, available: string[]): string | null {
  if (available.includes(name)) return name;
  const n = norm(name);
  const byNorm = available.find((a) => norm(a) === n);
  if (byNorm) return byNorm;
  const raw = name.toLowerCase().replace(/^(functions?|tools?)[.:]/, '');
  const alias = NAME_ALIASES[raw] ?? NAME_ALIASES[n];
  if (alias && available.includes(alias)) return alias;
  if (n.length >= 4) {
    const close = available.filter((a) => editDistance(norm(a), n) <= (n.length > 6 ? 2 : 1));
    if (close.length === 1) return close[0];
  }
  return null;
}

// ---------- arguments ----------

/** What models call each parameter. Only used when the real name is missing and the alias is not a real parameter. */
const PARAM_ALIASES: Record<string, string[]> = {
  file_path: ['path', 'file', 'filename', 'file_name', 'filepath', 'target_file', 'target', 'absolute_path', 'relative_path', 'name', 'uri'],
  content: ['contents', 'text', 'data', 'body', 'file_content', 'file_text', 'code', 'source', 'new_content'],
  old_string: ['old', 'old_str', 'old_text', 'search', 'find', 'from', 'original', 'before', 'target_text', 'old_code', 'search_text', 'existing'],
  new_string: ['new', 'new_str', 'new_text', 'replace', 'replacement', 'to', 'after', 'updated', 'new_code', 'replace_text', 'with'],
  command: ['cmd', 'commands', 'script', 'shell', 'bash', 'run', 'code', 'command_line', 'input'],
  pattern: ['query', 'regex', 'search', 'glob', 'expression', 'term', 'text', 'q', 'keyword'],
  path: ['dir', 'directory', 'folder', 'root', 'cwd', 'file_path', 'location', 'dir_path'],
  url: ['link', 'href', 'address', 'uri', 'website'],
  query: ['q', 'search', 'term', 'text', 'keywords'],
  todos: ['items', 'tasks', 'list', 'todo'],
  edits: ['changes', 'replacements', 'operations'],
  replace_all: ['all', 'global', 'replaceall'],
  offset: ['start', 'start_line', 'line', 'from_line'],
  limit: ['count', 'lines', 'max_lines', 'num_lines'],
};

const LINE_PREFIX = /^\s*\d+(\t|→|│|\|| {2,}|: )/;

/** Edit text copied from Read output carries "  12\t" prefixes on every line: take them off. */
export function stripLinePrefixes(s: string): string {
  if (typeof s !== 'string' || !s) return s;
  const lines = s.split('\n');
  const content = lines.filter((l) => l.trim() !== '');
  if (!content.length || !content.every((l) => LINE_PREFIX.test(l))) return s;
  // the numbers must count up by one, or this is data that merely starts with numbers
  const nums = content.map((l) => Number(l.match(/^\s*(\d+)/)![1]));
  if (!nums.every((n, k) => k === 0 || n === nums[k - 1] + 1)) return s;
  return lines.map((l) => l.replace(LINE_PREFIX, '')).join('\n');
}

export type Repaired = { name: string; input: any; notes: string[] } | { error: string; kind: string };

/**
 * Turn what a model sent into a call Cruz-Vibe can run, or a precise error. Never guesses between two real options.
 * `available` are the tools offered this turn with their JSON schemas.
 */
export function repairCall(call: ToolCall, available: { name: string; parameters: any }[]): Repaired {
  const notes: string[] = [];
  const names = available.map((t) => t.name);
  let rawName = String(call.function.name ?? '').trim();
  let rawArgs: any = call.function.arguments;

  // {"name": "Read", "arguments": {...}} wrapped inside the arguments of a call named "tool_call" / "function"
  const early = typeof rawArgs === 'string' ? repairJson(rawArgs) : rawArgs;
  if (!names.includes(rawName) && early && typeof early === 'object' && typeof early.name === 'string' && (early.arguments || early.parameters)) {
    rawName = early.name;
    rawArgs = early.arguments ?? early.parameters;
    notes.push('unwrapped a nested call');
  }

  const name = resolveToolName(rawName, names);
  if (!name) return { kind: 'unknown-tool', error: `there is no tool named "${rawName}". Available tools: ${names.join(', ')}` };
  if (name !== rawName) notes.push(`"${rawName}" → ${name}`);
  const tool = available.find((t) => t.name === name)!;

  let input = typeof rawArgs === 'string' ? (rawArgs.trim() === '' ? {} : repairJson(rawArgs)) : rawArgs;
  if (input !== undefined && typeof rawArgs === 'string') {
    try {
      JSON.parse(rawArgs);
    } catch {
      if (rawArgs.trim()) notes.push('fixed malformed JSON');
    }
  }
  const props: Record<string, any> = tool.parameters?.properties ?? {};
  const required: string[] = tool.parameters?.required ?? [];
  // a bare string for a one-required-parameter tool: Bash("ls"), Read("a.txt")
  if (typeof input === 'string' && required.length >= 1) {
    input = { [required[0]]: input };
    notes.push(`a bare value → ${required[0]}`);
  }
  if (input === undefined || input === null || typeof input !== 'object' || Array.isArray(input))
    return { kind: 'bad-json', error: `the arguments for ${name} were not a JSON object: ${String(call.function.arguments).slice(0, 300)}` };
  input = { ...input };

  // rename aliased parameters, only into real, missing parameters
  for (const [real, aliases] of Object.entries(PARAM_ALIASES)) {
    if (!(real in props) || input[real] !== undefined) continue;
    const hit = aliases.find((a) => input[a] !== undefined && !(a in props));
    if (hit) {
      input[real] = input[hit];
      delete input[hit];
      notes.push(`${hit} → ${real}`);
    }
  }
  // case and separator differences: "filePath", "File_Path"
  for (const k of Object.keys(input)) {
    if (k in props) continue;
    const real = Object.keys(props).find((p) => norm(p) === norm(k));
    if (real && input[real] === undefined) {
      input[real] = input[k];
      delete input[k];
      notes.push(`${k} → ${real}`);
    }
  }
  // exactly one required parameter missing and exactly one unknown key: that is the one
  const missing = required.filter((k) => input[k] === undefined || input[k] === null);
  const unknown = Object.keys(input).filter((k) => !(k in props));
  if (missing.length === 1 && unknown.length === 1) {
    input[missing[0]] = input[unknown[0]];
    delete input[unknown[0]];
    notes.push(`${unknown[0]} → ${missing[0]}`);
  }
  // line numbers copied from Read output into edits
  if (name === 'Edit' || name === 'MultiEdit') {
    const fix = (o: any) => {
      for (const k of ['old_string', 'new_string']) {
        if (typeof o[k] !== 'string') continue;
        const s = stripLinePrefixes(o[k]);
        if (s !== o[k]) {
          o[k] = s;
          notes.push(`removed line numbers from ${k}`);
        }
      }
    };
    if (name === 'Edit') fix(input);
    else if (Array.isArray(input.edits)) input.edits.forEach((e: any) => e && typeof e === 'object' && fix(e));
  }
  return { name, input, notes };
}

// ---------- edits that miss by whitespace ----------

/**
 * Find old_string in content when only whitespace differs (indentation, trailing spaces, tabs vs spaces, blank
 * lines at the ends). Returns the exact span of the file it matches, only if there is exactly one such span.
 */
export function looseFind(content: string, old: string): { start: number; end: number; text: string } | null {
  const oldLines = old.replace(/^\s*\n|\n\s*$/g, '').split('\n');
  while (oldLines.length && !oldLines[0].trim()) oldLines.shift();
  while (oldLines.length && !oldLines[oldLines.length - 1].trim()) oldLines.pop();
  if (!oldLines.length) return null;
  const key = (l: string) => l.trim().replace(/\s+/g, ' ');
  const want = oldLines.map(key);
  if (want.join('').length < 3) return null;
  const lines = content.split('\n');
  const offsets: number[] = [];
  let pos = 0;
  for (const l of lines) {
    offsets.push(pos);
    pos += l.length + 1;
  }
  const hits: number[] = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    let ok = true;
    for (let k = 0; k < want.length && ok; k++) ok = key(lines[i + k]) === want[k];
    if (ok) hits.push(i);
    if (hits.length > 1) return null;
  }
  if (hits.length !== 1) return null;
  const i = hits[0];
  const start = offsets[i];
  const last = i + want.length - 1;
  const end = offsets[last] + lines[last].length;
  return { start, end, text: content.slice(start, end) };
}

/** Re-indent new_string to the file's indentation: each indent the model used for old_string maps to the indent of
 *  the file line it matched, so nested levels follow the file (2 spaces → 4, spaces → tabs). */
export function reindent(matched: string, old: string, neu: string): string {
  const trimEnds = (s: string) => s.replace(/^\s*\n|\n\s*$/g, '');
  const ind = (l: string) => l.match(/^[ \t]*/)![0];
  const fileLines = trimEnds(matched).split('\n').filter((l) => l.trim());
  const oldLines = trimEnds(old).split('\n').filter((l) => l.trim());
  const map = new Map<string, string>();
  oldLines.forEach((l, k) => {
    if (fileLines[k] !== undefined && !map.has(ind(l))) map.set(ind(l), ind(fileLines[k]));
  });
  const body = trimEnds(neu);
  if ([...map].every(([a, b]) => a === b)) return body;
  // indents the model used that old_string didn't show: scale by the ratio seen between two known levels
  const known = [...map].map(([a, b]) => [a.replace(/\t/g, '    ').length, b.replace(/\t/g, '    ').length] as const).sort((x, y) => x[0] - y[0]);
  const base = known[0];
  const step = known.length > 1 && known[known.length - 1][0] !== base[0] ? (known[known.length - 1][1] - base[1]) / (known[known.length - 1][0] - base[0]) : 1;
  const useTabs = [...map.values()].some((v) => v.includes('\t'));
  return body
    .split('\n')
    .map((l) => {
      if (!l.trim()) return l;
      const i = ind(l);
      if (map.has(i)) return map.get(i)! + l.slice(i.length);
      const width = Math.max(0, Math.round(base[1] + (i.replace(/\t/g, '    ').length - base[0]) * step));
      return (useTabs ? '\t'.repeat(Math.round(width / 4)) : ' '.repeat(width)) + l.slice(i.length);
    })
    .join('\n');
}

/** For an edit that found nothing: the most similar lines of the file, to show the model what is really there. */
export function closestLines(content: string, old: string, context = 2): string | null {
  const want = old.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!want.length) return null;
  const lines = content.split('\n');
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9_]+/g) ?? []);
  const target = words(want.join(' '));
  if (!target.size) return null;
  let best = -1;
  let bestScore = 0;
  const span = Math.max(1, want.length);
  for (let i = 0; i < lines.length; i++) {
    const w = words(lines.slice(i, i + span).join(' '));
    let common = 0;
    for (const x of w) if (target.has(x)) common++;
    const score = common / Math.max(target.size, 1);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  if (best < 0 || bestScore < 0.4) return null;
  const from = Math.max(0, best - context);
  const to = Math.min(lines.length, best + span + context);
  return lines.slice(from, to).map((l, k) => `${String(from + k + 1).padStart(6)}\t${l}`).join('\n');
}

// ---------- replies that should have called a tool ----------

/** The reply announces work ("Let me update the file:") but calls nothing: the model meant to continue. */
export function announcesWork(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 1500) return false;
  const tail = t.split(/\n\s*\n/).pop()!.trim();
  if (/```\s*$/.test(t) && /\b(bash|sh|shell)\b/.test(t.slice(t.lastIndexOf('```', t.length - 4)))) return true;
  if (/\b(let me know|i'll be (happy|glad)|i will be (happy|glad)|let me explain|i'll explain)\b/i.test(tail)) return false;
  return /(^|\.\s+|\n)(let me|let's|i'll|i will|i'm going to|i am going to|now i('ll| will)|next,? i('ll| will)|first,? i('ll| will))\b(?:[^.?!]|[.?!](?=\S)){0,160}(:|\.\.\.|…|\.)?\s*$/i.test(tail) && !/\?\s*$/.test(tail);
}

/** A reply that contains something shaped like a tool call that could not be read. */
export function looksLikeBrokenCall(text: string, toolNames: string[]): boolean {
  if (/<tool_call|<function=|"arguments"\s*:|"parameters"\s*:/.test(text)) return true;
  const named = toolNames.some((n) => new RegExp(`(^|[\\s\`"'])${n}\\s*\\(`, 'm').test(text));
  return named && /\(\s*[{"'a-z_]/i.test(text);
}
