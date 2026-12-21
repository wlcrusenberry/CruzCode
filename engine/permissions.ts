// Decides whether a tool call runs, asks the user, or is refused.
//
// Rules look like Claude Code's: "Bash(npm test:*)", "Bash(git status)", "Edit(src/**)", "WebFetch(domain:docs.python.org)",
// "mcp__github", "mcp__github__create_issue", or a bare tool name. Deny rules win over allow rules.
import fs from 'node:fs';
import path from 'node:path';
import { addProjectAllowRule } from './config.ts';
import type { Config, PermissionMode } from './config.ts';
import type { Tool } from './tools/types.ts';
import { choose, canAsk, ask, color, truncateMiddle } from './ui.ts';

export type Decision = { allow: true } | { allow: false; reason: string };

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

// commands that only read, run without asking (each part of a pipeline / && chain is checked)
const SAFE_CMDS = new Set([
  'ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'echo', 'printf', 'which', 'whoami', 'date', 'uname', 'file', 'stat', 'du', 'df',
  'grep', 'egrep', 'fgrep', 'rg', 'tree', 'basename', 'dirname', 'realpath', 'readlink', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp',
  'printenv', 'true', 'false', 'test', 'type', 'jq', 'less', 'more', 'nl', 'column', 'md5', 'md5sum', 'shasum', 'sha256sum',
  'hostname', 'id', 'uptime', 'ps', 'lsof', 'node', 'python3', 'python', 'npm', 'git', 'cargo', 'go', 'find',
]);
// for these, only some sub-commands / flags are read-only
const SAFE_SUB: Record<string, RegExp> = {
  git: /^git\s+(?!.*--output)(status|diff|log|show|branch(\s+(-a|-r|--list|-v+))*\s*$|remote(\s+-v)?\s*$|rev-parse|ls-files|blame|describe|tag\s*$|config\s+--get|stash\s+list|shortlog|grep)\b/,
  npm: /^npm\s+(ls|list|view|outdated|--version|-v)\b/,
  cargo: /^cargo\s+(--version|tree|metadata)\b/,
  go: /^go\s+(version|env|list|doc)\b/,
  node: /^node\s+(--version|-v)\s*$/,
  python: /^python3?\s+(--version|-V)\s*$/,
  python3: /^python3?\s+(--version|-V)\s*$/,
  find: /^find\b(?!.*\s-(delete|exec|execdir|ok|okdir|fprint\w*|fls)\b)/,
  sort: /^sort\b(?!.*\s(-\w*o|--output|--compress-program))/,
};
// flags that make an otherwise read-only command run a program or write a file
const UNSAFE_FLAGS: Record<string, RegExp> = {
  rg: /\s--pre(-glob)?\b/,
  git: /\s(-O|--open-files-in-pager|--ext-diff|--textconv)/,
  tree: /\s(-\w*o|--output)\b/,
  less: /\s(-\w*[oO]|--log-file|--LOG-FILE)/,
};

/** uniq's second file name is where it writes. */
function uniqWrites(p: string): boolean {
  const args = p.split(/\s+/).slice(1).filter((a) => !a.startsWith('-'));
  return args.length > 1;
}

function splitCommand(cmd: string): string[] | null {
  // harmless redirects first: joining stderr to stdout, or throwing output away
  cmd = cmd.replace(/\s\d?>&\d\b/g, ' ').replace(/\s(?:\d|&)?>>?\s*\/dev\/null\b/g, ' ');
  // anything that writes files, substitutes commands or backgrounds is never "safe"
  if (/[`]|\$\(|>|<\(|\n|(^|[^&])&($|[^&])/.test(cmd)) return null;
  return cmd.split(/&&|\|\||;|\|/).map((s) => s.trim()).filter(Boolean);
}

export function isSafeBash(cmd: string): boolean {
  const parts = splitCommand(cmd.trim());
  if (!parts) return false;
  return parts.every((p) => {
    const first = p.split(/\s+/)[0].replace(/^.*\//, '');
    if (!SAFE_CMDS.has(first)) return false;
    const sub = SAFE_SUB[first];
    if (UNSAFE_FLAGS[first]?.test(p)) return false;
    if (first === 'uniq' && uniqWrites(p)) return false;
    return sub ? sub.test(p.replace(/^\S*\//, '')) : true;
  });
}

/** The real path of p (links followed), or of its nearest folder that exists with the rest added back. */
export function realish(p: string): string {
  let rest = '';
  for (let d = p; ; ) {
    try {
      return path.join(fs.realpathSync(d), rest);
    } catch {
      const up = path.dirname(d);
      if (up === d) return p;
      rest = path.join(path.basename(d), rest);
      d = up;
    }
  }
}

type Rule = { tool: string; spec?: string };
function parseRule(r: string): Rule {
  const m = r.trim().match(/^([\w.*-]+)(?:\((.*)\))?$/);
  return m ? { tool: m[1], spec: m[2] } : { tool: r.trim() };
}

/** The commands a deny rule is checked against: every piece of the line, including the inside of `$(…)`, backticks
 *  and `bash -c '…'`, with any directory taken off the program name (so /bin/rm is rm). */
function denyParts(cmd: string): string[] {
  const out: string[] = [];
  const add = (c: string) => {
    for (let p of c.split(/&&|\|\||;|\||&|\n|\$\(|`|\(|\)/)) {
      p = p.trim();
      if (!p) continue;
      const inner = p.match(/^(?:\S*\/)?(?:ba|z|da)?sh\s+(?:-\w+\s+)*-c\s+(['"])([\s\S]*)\1\s*$/);
      if (inner) add(inner[2]);
      out.push(p.replace(/^\S*\//, ''));
    }
  };
  add(cmd);
  return out;
}

function bashMatches(spec: string | undefined, cmd: string): boolean {
  if (spec === undefined || spec === '*') return true;
  if (spec.endsWith(':*')) {
    const prefix = spec.slice(0, -2);
    return cmd === prefix || cmd.startsWith(prefix + ' ');
  }
  if (spec.endsWith('*')) return cmd.startsWith(spec.slice(0, -1));
  return cmd === spec;
}

export class Permissions {
  private cfg: Config;
  private cwd: () => string;
  private projectRoot: string;
  private sessionRules: string[] = [];

  constructor(cfg: Config, projectRoot: string, cwd: () => string) {
    this.cfg = cfg;
    this.projectRoot = projectRoot;
    this.cwd = cwd;
  }

  private ruleMatches(rule: string, tool: Tool, input: any, deny = false): boolean {
    const r = parseRule(rule);
    const name = tool.name;
    if (r.tool.startsWith('mcp__')) {
      if (r.tool.endsWith('*')) return name.startsWith(r.tool.slice(0, -1));
      return name === r.tool || name.startsWith(r.tool + '__');
    }
    if (r.tool === 'Bash' && name === 'Bash') {
      const cmd = String(input.command ?? '').trim();
      if (r.spec === undefined) return true;
      // deny: any piece of the command matching is enough
      if (deny) return denyParts(cmd).some((p) => bashMatches(r.spec, p));
      // allow: every piece has to be covered, so "npm test && rm -rf ~" or "npm test | sh" doesn't ride on "npm test:*";
      // and a rule never covers command substitution, backgrounding, redirects to files or several lines
      const parts = splitCommand(cmd);
      return !!parts && parts.length > 0 && parts.every((p) => bashMatches(r.spec, p) || isSafeBash(p));
    }
    if (r.tool === 'Edit' && EDIT_TOOLS.has(name)) {
      if (!r.spec) return true;
      const rel = path.relative(this.projectRoot, path.resolve(this.cwd(), String(input.file_path ?? '')));
      return path.matchesGlob(rel, r.spec);
    }
    if (r.tool === 'WebFetch' && name === 'WebFetch') {
      if (!r.spec) return true;
      try {
        const host = new URL(input.url).hostname;
        const d = r.spec.replace(/^domain:/, '');
        return host === d || host.endsWith('.' + d);
      } catch {
        return false;
      }
    }
    return r.tool === name && r.spec === undefined;
  }

  private matchesAny(rules: string[] | undefined, tool: Tool, input: any, deny = false) {
    return (rules ?? []).some((r) => this.ruleMatches(r, tool, input, deny));
  }

  private insideProject(p: string) {
    const abs = path.resolve(this.cwd(), p);
    // checked as written and again with links followed, so editing through a link that leads outside still asks
    for (const [root, file] of [[this.projectRoot, abs], [realish(this.projectRoot), realish(abs)]]) {
      const rel = path.relative(root, file);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
    }
    return true;
  }

  /** Rules a skill's allowed-tools grants: used without asking for the rest of this session. Deny rules still win. */
  allowForSession(rules: string[]) {
    for (const r of rules) if (r && !this.sessionRules.includes(r)) this.sessionRules.push(r);
  }

  /** Would this call go ahead without asking anyone? (For a skill's !`command` lines, which never prompt.) */
  allowedWithoutAsking(tool: Tool, input: any, mode: PermissionMode): boolean {
    if (this.matchesAny(this.cfg.permissions?.deny, tool, input, true)) return false;
    const bashSafe = tool.name === 'Bash' && isSafeBash(String(input.command ?? ''));
    if (mode === 'plan') return bashSafe;
    if (mode === 'yolo' || bashSafe) return true;
    return this.matchesAny(this.cfg.permissions?.allow, tool, input) || this.matchesAny(this.sessionRules, tool, input);
  }

  async check(tool: Tool, input: any, mode: PermissionMode, setMode: (m: PermissionMode) => void): Promise<Decision> {
    if (this.matchesAny(this.cfg.permissions?.deny, tool, input, true))
      return { allow: false, reason: `A deny rule in the settings blocks this ${tool.name} call.` };

    const bashSafe = tool.name === 'Bash' && !input.run_in_background && isSafeBash(String(input.command ?? ''));

    if (mode === 'plan' && !tool.readOnly && !bashSafe)
      return { allow: false, reason: 'Plan mode is on: nothing may be changed yet. Keep researching with read-only tools, then present the plan with ExitPlanMode.' };

    if (mode === 'yolo') return { allow: true };
    // web tools send text to another computer (a prompt-injected model could put secrets in a search), so they ask
    if (tool.readOnly && tool.name !== 'WebFetch' && tool.name !== 'WebSearch') return { allow: true };
    if (bashSafe) return { allow: true };
    if (this.matchesAny(this.cfg.permissions?.allow, tool, input) || this.matchesAny(this.sessionRules, tool, input)) return { allow: true };
    if (EDIT_TOOLS.has(tool.name) && mode === 'acceptEdits' && this.insideProject(String(input.file_path ?? ''))) return { allow: true };

    return this.askUser(tool, input, setMode);
  }

  private suggestRule(tool: Tool, input: any): string {
    if (tool.name === 'Bash') {
      const words = String(input.command ?? '').trim().split(/\s+/);
      const take = ['git', 'npm', 'npx', 'yarn', 'pnpm', 'cargo', 'go', 'docker', 'make', 'pip', 'uv', 'python', 'python3', 'bun', 'kubectl', 'brew'].includes(words[0]) ? 2 : 1;
      return `Bash(${words.slice(0, take).join(' ')}:*)`;
    }
    if (tool.name === 'WebFetch') {
      try {
        return `WebFetch(domain:${new URL(input.url).hostname})`;
      } catch {}
    }
    return tool.name;
  }

  private async askUser(tool: Tool, input: any, setMode: (m: PermissionMode) => void): Promise<Decision> {
    if (!canAsk())
      return { allow: false, reason: `${tool.name} needs permission and nobody is here to give it. (Run with --allow "${this.suggestRule(tool, input)}" or --yolo.)` };

    const detail = tool.name === 'Bash' ? color.yellow(String(input.command)) : tool.summarize ? tool.summarize(input) : JSON.stringify(input).slice(0, 300);
    const isEdit = EDIT_TOOLS.has(tool.name);
    const rule = this.suggestRule(tool, input);
    const options = [
      'Yes',
      isEdit ? 'Yes, and accept all edits for the rest of this session' : `Yes, and don't ask again for ${color.cyan(rule)} in this project`,
      'No, and tell the agent what to do instead',
    ];
    const header = `\n${color.orange('▲')} ${color.bold(`Allow ${tool.name}?`)}${tool.name === 'Bash' && input.description ? color.gray(`  ${truncateMiddle(input.description, 80)}`) : ''}\n    ${detail}`;
    const k = await choose(header, options, 0, { kind: 'permission', tool: tool.name, detail: tool.name === 'Bash' ? String(input.command) : tool.summarize ? tool.summarize(input) : JSON.stringify(input).slice(0, 300) });
    if (k < 0 || Number.isNaN(k)) return { allow: false, reason: `The user stopped this ${tool.name} call.` };
    if (k === 0) return { allow: true };
    if (k === 1) {
      if (isEdit) setMode('acceptEdits');
      else {
        this.sessionRules.push(rule);
        try {
          addProjectAllowRule(this.projectRoot, rule);
        } catch {}
      }
      return { allow: true };
    }
    const why = await ask(color.gray('What should it do instead? (enter to just stop) '));
    return { allow: false, reason: why ? `The user declined this ${tool.name} call and said: ${why}` : `The user declined this ${tool.name} call. Stop and wait for their next instruction.` };
  }
}
