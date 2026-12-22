// The Agent Skills format, as Claude uses it: SKILL.md with YAML frontmatter (name, description, when_to_use,
// argument-hint, arguments, disable-model-invocation, user-invocable, allowed-tools, context, license, metadata…),
// a body with $ARGUMENTS / $0 / $name / ${CLAUDE_SKILL_DIR} substitutions, and !`command` lines whose output is
// put in before the model reads it. Unknown keys are kept and ignored, as Claude does.
import path from 'node:path';

export type SkillMeta = {
  name?: string;
  description?: string;
  whenToUse?: string;
  argumentHint?: string;
  /** Named arguments, in order ($name in the body). */
  argNames: string[];
  /** The model may load it on its own (disable-model-invocation: false). */
  modelInvocable: boolean;
  /** It can be run as /name (user-invocable: true). */
  userInvocable: boolean;
  /** Tools allowed without asking while the skill is in use, as permission rules. */
  allowedTools: string[];
  /** context: fork runs the skill in a subagent of its own. */
  fork: boolean;
  /** Everything in the frontmatter, as read. */
  raw: Record<string, any>;
};

// ---------- a small YAML reader: the subset skill files use ----------

function scalar(v: string): any {
  const t = v.trim();
  if (t === '') return '';
  if ((t.startsWith('"') && t.endsWith('"') && t.length > 1)) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length > 1) return t.slice(1, -1).replace(/''/g, "'");
  if (t.startsWith('[') && t.endsWith(']')) return splitFlow(t.slice(1, -1)).map(scalar);
  if (/^(true|yes|on)$/i.test(t)) return true;
  if (/^(false|no|off)$/i.test(t)) return false;
  if (/^(null|~)$/i.test(t)) return null;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t.replace(/\s+#.*$/, '');
}

function splitFlow(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = '';
  for (const ch of s) {
    if (q) {
      cur += ch;
      if (ch === q) q = '';
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

const indentOf = (l: string) => l.length - l.trimStart().length;

/** Parse YAML frontmatter: scalars, quoted strings, | and > blocks, lists, and nested maps. Never throws. */
export function parseYaml(src: string): Record<string, any> {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  const block = (min: number): any => {
    // a list or a map at indent ≥ min
    while (i < lines.length && !lines[i].trim()) i++;
    if (i >= lines.length) return null;
    const ind = indentOf(lines[i]);
    if (ind < min) return null;
    if (lines[i].trimStart().startsWith('- ') || lines[i].trim() === '-') {
      const arr: any[] = [];
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim() || l.trimStart().startsWith('#')) {
          i++;
          continue;
        }
        if (indentOf(l) !== ind || !(l.trimStart().startsWith('- ') || l.trim() === '-')) break;
        const rest = l.trimStart().slice(1).trim();
        i++;
        if (!rest) arr.push(block(ind + 1));
        else if (/^[\w.-]+:\s/.test(rest) || /^[\w.-]+:$/.test(rest)) {
          // a map inside a list item: re-read it as a block indented past the dash
          lines[i - 1] = ' '.repeat(ind + 2) + rest;
          i--;
          arr.push(block(ind + 2));
        } else arr.push(scalar(rest));
      }
      return arr;
    }
    const obj: Record<string, any> = {};
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim() || l.trimStart().startsWith('#')) {
        i++;
        continue;
      }
      if (indentOf(l) < ind) break;
      if (indentOf(l) > ind) {
        i++;
        continue;
      }
      const m = l.trim().match(/^("[^"]*"|'[^']*'|[^:]+?):(\s+|$)(.*)$/);
      if (!m) {
        i++;
        continue;
      }
      const key = String(scalar(m[1]));
      const val = m[3];
      i++;
      if (/^[|>][+-]?\s*$/.test(val.trim())) {
        // a block of text: | keeps line breaks, > folds them into spaces
        const fold = val.trim().startsWith('>');
        const body: string[] = [];
        let bi = -1;
        while (i < lines.length && (!lines[i].trim() || indentOf(lines[i]) > ind)) {
          if (lines[i].trim() && bi < 0) bi = indentOf(lines[i]);
          body.push(lines[i].slice(Math.max(0, bi)));
          i++;
        }
        while (body.length && !body[body.length - 1].trim()) body.pop();
        obj[key] = fold ? body.join('\n').replace(/([^\n])\n(?!\n)/g, '$1 ').trim() : body.join('\n');
      } else if (val.trim() === '') obj[key] = block(ind + 1) ?? '';
      else {
        // a plain value that goes on over more-indented lines
        let v = val;
        while (i < lines.length && lines[i].trim() && indentOf(lines[i]) > ind && !/^\s*[\w.-]+:\s/.test(lines[i]) && !/^['"[]/.test(val.trim())) v += ' ' + lines[i++].trim();
        // an argument hint like [env] or [a] [b] is text, not a list
        obj[key] = /^argument[-_]hint$/.test(key) && /^\[/.test(v.trim()) ? v.trim() : scalar(v);
      }
    }
    return obj;
  };
  try {
    const r = block(0);
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  } catch {
    return {};
  }
}

/** Split a skill file into its frontmatter (read as YAML) and body. */
export function splitFrontmatter(text: string): { data: Record<string, any>; body: string } {
  const t = text.replace(/^\uFEFF/, '');
  const m = t.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { data: {}, body: t };
  return { data: parseYaml(m[1]), body: t.slice(m[0].length) };
}

const asBool = (v: any, dflt: boolean) => (v === undefined || v === null || v === '' ? dflt : typeof v === 'boolean' ? v : /^(true|yes|on|1)$/i.test(String(v)));
const asList = (v: any): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? (v.includes(',') ? v.split(',') : v.split(/\s+(?![^(]*\))/)) : []).map((s) => s.trim()).filter(Boolean);

export function skillMeta(data: Record<string, any>): SkillMeta {
  const str = (k: string) => (data[k] === undefined || data[k] === null ? undefined : String(data[k]).trim() || undefined);
  const args = data.arguments;
  return {
    name: str('name'),
    description: str('description'),
    whenToUse: str('when_to_use') ?? str('when-to-use'),
    argumentHint: str('argument-hint') ?? str('argument_hint'),
    argNames: Array.isArray(args) ? args.map((a: any) => String(typeof a === 'object' && a ? (a.name ?? '') : a)).filter(Boolean) : typeof args === 'string' ? asList(args) : [],
    modelInvocable: !asBool(data['disable-model-invocation'] ?? data.disable_model_invocation, false),
    userInvocable: asBool(data['user-invocable'] ?? data.user_invocable, true),
    allowedTools: asList(data['allowed-tools'] ?? data.allowed_tools),
    fork: String(data.context ?? '').trim() === 'fork',
    raw: data,
  };
}

/** What the model sees in the list of skills: the description and when to use it, cut at 1,536 characters. */
export function listingText(m: { description: string; whenToUse?: string }): string {
  const t = [m.description, m.whenToUse].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return t.length > 1536 ? t.slice(0, 1535) + '…' : t;
}

// ---------- rendering a skill for the model ----------

/** Split arguments the way a shell would: spaces separate, quotes group. */
export function splitArgs(s: string): string[] {
  const out: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : (m[2] ?? m[3]));
  return out;
}

export type RenderEnv = {
  dir: string;
  args?: string;
  argNames?: string[];
  sessionId?: string;
  projectDir?: string;
  pluginRoot?: string;
  /** Runs a !`command` line; returns its output, or null when it may not run here (the line is replaced by a note). */
  run?: (command: string) => { ok: boolean; out: string } | null;
};

/** Fill in $ARGUMENTS, $N, $name and ${CLAUDE_…} the way Claude Code does, and run the skill's own !`command` lines.
 *  Only commands written in the skill itself run: the arguments (which a model may have copied from a web page) are put
 *  in afterwards, and one that goes inside a command must be a plain word. */
export function renderSkillBody(body: string, env: RenderEnv): string {
  const raw = (env.args ?? '').trim();
  const list = splitArgs(raw);
  const names = env.argNames ?? [];
  const vars: Record<string, string> = {
    CLAUDE_SKILL_DIR: env.dir,
    CLAUDE_SESSION_ID: env.sessionId ?? '',
    CLAUDE_PROJECT_DIR: env.projectDir ?? '',
    CLAUDE_EFFORT: 'medium',
    CLAUDE_PLUGIN_ROOT: env.pluginRoot ?? env.dir,
    CLAUDE_PLUGIN_DATA: path.join(env.pluginRoot ?? env.dir, '.data'),
  };
  let usedArgs = false;
  const named = names.map((n) => n.replace(/[^\w-]/g, '')).filter(Boolean).join('|');
  const TOKEN = new RegExp(`\\\\\\$|\\$\\{(CLAUDE_[A-Z_]+)\\}|\\$ARGUMENTS\\[(\\d+)\\]|\\$(ARGUMENTS)\\b|\\$(\\d+)\\b${named ? `|\\$(${named})\\b` : ''}`, 'g');
  /** One pass, so nothing that was put in is looked at again. `plain` checks each argument on its way in. */
  const fill = (s: string, plain?: (v: string) => void) =>
    s.replace(TOKEN, (m, v, idx, whole, n, name) => {
      if (m === '\\$') return '$';
      if (v) return Object.hasOwn(vars, v) ? vars[v] : m;
      usedArgs = true;
      const val = whole ? raw : idx !== undefined ? list[Number(idx)] : n !== undefined ? list[Number(n)] : (list[names.indexOf(name)] ?? '');
      if (val === undefined) return m;
      plain?.(val);
      return val;
    });

  // !`command` (at line start or after a space) and ```! blocks: their output goes in before the model reads it
  const exec = (code: string): string => {
    let ok = true;
    const cmd = fill(code, (v) => (ok &&= !v || /^[\w@+=:,./][\w@%+=:,./-]*( [\w@+=:,./][\w@%+=:,./-]*)*$/.test(v)));
    const r = ok && env.run ? env.run(cmd) : null;
    if (!r) return `[not run automatically: \`${cmd}\`; run it with the Bash tool if you need its output]`;
    if (!r.ok) throw new Error(`The skill's command \`${cmd}\` failed:\n${r.out.trim().slice(-2000)}`);
    return r.out.replace(/\s+$/, '');
  };
  let out = '';
  let at = 0;
  for (const m of body.matchAll(/^```![^\n]*\n([\s\S]*?)\n```[ \t]*$|(^|[ \t])!`([^`\n]+)`/gm)) {
    out += fill(body.slice(at, m.index)) + (m[1] !== undefined ? exec(m[1]) : m[2] + exec(m[3]));
    at = m.index + m[0].length;
  }
  out += fill(body.slice(at));
  if (raw && !usedArgs) out = `${out.trimEnd()}\n\nARGUMENTS: ${raw}`;
  return out;
}

/** The message the model gets when a skill loads, as in Claude Code: where its files are, then its instructions. */
export function skillMessage(name: string, dir: string, rendered: string): string {
  return `Base directory for this skill: ${dir}\n\n<skill name="${name}">\n${rendered.trim()}\n</skill>\n\nFiles the instructions mention (scripts/, references/, assets/…) are relative to the base directory. Read a reference only when you need it, and run scripts rather than reading them.`;
}
