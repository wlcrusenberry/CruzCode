// Decides whether a tool call runs, asks the user, or is refused.
//
// Rules look like Claude Code's: "Bash(npm test:*)", "Bash(git status)", "Edit(src/**)", "WebFetch(domain:docs.python.org)",
// "mcp__github", "mcp__github__create_issue", or a bare tool name. Deny rules win over allow rules.
import fs from 'node:fs';
import path from 'node:path';
import { addProjectRule } from './trust.ts';
import { gitRunsPrograms } from './gitsafe.ts';
import type { Config, PermissionMode } from './config.ts';
import type { Tool } from './tools/types.ts';
import { choose, canAsk, ask, color, truncateMiddle } from './ui.ts';

export type Decision = { allow: true } | { allow: false; reason: string };

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

// Commands that only read run without asking. The line is read the way a shell reads it (quotes and all) and anything
// that isn't plainly understood asks: a variable, a backslash, a wildcard next to options, a redirect, a program given by
// its path (./ls could be anything). Options are listed, not excluded, because "-o" can also be written "--outp".
const ANY = /^/;
const SAFE: Record<string, RegExp> = {
  ls: ANY, pwd: ANY, cat: ANY, head: ANY, tail: ANY, wc: ANY, echo: ANY, which: ANY, whoami: ANY, uname: ANY, stat: ANY, du: ANY, df: ANY, printf: /^[^-]/,
  grep: ANY, egrep: ANY, fgrep: ANY, basename: ANY, dirname: ANY, realpath: ANY, readlink: ANY, cut: ANY, tr: ANY, cmp: ANY,
  printenv: ANY, true: ANY, false: ANY, test: /^-([a-uw-zA-QS-Z]|eq|ne|lt|le|gt|ge|nt|ot|ef)$/, type: ANY, jq: ANY, nl: ANY, column: ANY, md5: ANY, md5sum: ANY, shasum: ANY, sha256sum: ANY, id: ANY, uptime: ANY, ps: ANY, lsof: /^-[^D]*$/,
  diff: ANY,
  file: /^(-[bhiIkLnNprsv]+|--brief|--mime(-type|-encoding)?)$/,
  tree: /^(-[adfghilpqrstuvACDFNS]+|-[LIP])$/,
  rg: /^(-[acFhHiIlLnNoPqsSuUvwx]+|-[ABCegmtT]\d*|--(files|hidden|no-ignore|glob|type|type-not|count|json|heading|no-heading|line-number|no-line-number|ignore-case|smart-case|fixed-strings|files-with-matches|files-without-match|max-count|max-depth|context|after-context|before-context|sort|stats|multiline|only-matching|word-regexp|no-messages|color|iglob)(=.*)?)$/,
  sort: /^(-[bdfgiMhnRrVcCmsuz]+|-[kt].*|--(reverse|unique|numeric-sort|human-numeric-sort|version-sort|ignore-case))$/,
  find: /^-(i?name|i?path|i?regex|type|maxdepth|mindepth|size|[acm]time|[acm]min|newer|empty|not|o|a|and|or|print0?|prune|perm|user|group|L|H|P|E)$/,
};
// options that name no program and write no file, for the parts of git below ("-O" and "--output" are not among them)
const GIT_OPT = /^(--|-\d+|-[abcdeghiklmnprstuvwz]+|-[UMCn]\d+|-[LSG].*|--(stat|shortstat|numstat|dirstat|name-only|name-status|oneline|cached|staged|short|long|branch|show-current|graph|all|decorate|no-decorate|no-color|patch|no-patch|raw|summary|follow|abbrev-commit|abbrev-ref|show-toplevel|show-prefix|git-dir|is-inside-work-tree|verify|others|exclude-standard|modified|deleted|ignored|stage|word-diff|reverse|merges|no-merges|merge-base|first-parent|tags|always|dirty|exact-match|list|ignore-all-space|ignore-space-change|ignore-blank-lines|check|find-renames|minimal|histogram|patience|line-porcelain|porcelain|no-ext-diff|no-textconv|numbered|email|cc)|--(porcelain|decorate|since|until|after|before|author|committer|grep|max-count|skip|format|pretty|date|unified|untracked-files|ignored|diff-filter|abbrev|sort|color|word-diff|color-moved|find-renames|stat|match|inter-hunk-context)=.*)$/;
const GIT_READS = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog']);

function gitSafe(a: string[]): boolean {
  const [sub, ...rest] = a;
  if (GIT_READS.has(sub)) return rest.every((x) => !x.startsWith('-') || GIT_OPT.test(x));
  if (sub === 'grep') return rest.every((x) => !x.startsWith('-') || /^-(-|[nilwEFcvah]+)$/.test(x));
  if (sub === 'branch') return rest.every((x) => /^(-a|-r|-v+|--list|--all|--show-current)$/.test(x));
  if (sub === 'remote') return !rest.length || (rest.length === 1 && rest[0] === '-v') || (rest.length === 2 && rest[0] === 'get-url' && !rest[1].startsWith('-'));
  if (sub === 'tag') return !rest.length || (rest.length === 1 && /^(-l|--list)$/.test(rest[0]));
  if (sub === 'stash') return rest.length === 1 && rest[0] === 'list';
  if (sub === 'config') return rest.length === 2 && rest[0] === '--get' && !rest[1].startsWith('-');
  return false;
}

/** The line without its harmless redirects: joining stderr to stdout, or throwing output away. Only ones that stand
 *  outside quotes, on the same line as their command, and end there: ">&2.txt" is a file. */
const REDIRECT = /[ \t]+(?:\d?>&\d|(?:\d|&)?>>?[ \t]*\/dev\/null)(?=[ \t;|&]|$)/y;
function harmless(s: string): string {
  if (s.includes('\\')) return s;
  let out = '';
  let q = '';
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (q) q = c === q ? '' : q;
    else if (c === "'" || c === '"') q = c;
    else if (c === ' ' || c === '\t') {
      REDIRECT.lastIndex = i;
      const m = REDIRECT.exec(s);
      if (m) {
        out += ' ';
        i += m[0].length;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

type Word = { text: string; glob: boolean };
/** The commands in a line, each as its words, or null when the line does more than run plain commands. */
function readLine(cmd: string): Word[][] | null {
  const s = harmless(cmd);
  const lines: Word[][] = [[]];
  let word: Word | null = null;
  const put = (t: string) => ((word ??= { text: '', glob: false }).text += t);
  const end = () => (word && lines.at(-1)!.push(word), (word = null));
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"') {
      const j = s.indexOf(c, i + 1);
      if (j < 0) return null;
      const inner = s.slice(i + 1, j);
      if (c === '"' ? /[`\\!\n]|\$(?!$)/.test(inner) || (process.platform === 'win32' && inner.includes('%')) : /[\n]/.test(inner)) return null;
      put(inner);
      i = j;
    } else if (c === ' ' || c === '\t') end();
    else if (c === ';' || c === '|' || c === '&') {
      end();
      if (s[i + 1] === c && c !== ';') i++;
      else if (c === '&') return null; // left running in the background
      lines.push([]);
    } else if (c === '!' && !word && s[i + 1] === ' ' && lines.at(-1)!.length) put(c); // find … ! -name …
    else if (/[$`\\<>(){}\n\r#!]/.test(c) || (c === '^' && process.platform === 'win32') || (c === '%' && process.platform === 'win32')) return null;
    else {
      put(c);
      if (/[*?[\]]/.test(c)) word!.glob = true;
    }
  }
  end();
  // "a |" or "a && && b" isn't a line to reason about; one ";" at the end is
  if (!lines.at(-1)!.length && lines.length > 1 && /;\s*$/.test(s)) lines.pop();
  return lines.every((l) => l.length) ? lines : null;
}

function splitCommand(cmd: string): string[] | null {
  cmd = harmless(cmd);
  // anything that writes files, substitutes commands or backgrounds is never "safe"
  if (/[`]|\$\(|>|<\(|[\n\r]|(^|[^&])&($|[^&])/.test(cmd)) return null;
  return cmd.split(/&&|\|\||;|\|/).map((s) => s.trim()).filter(Boolean);
}

export function isSafeBash(cmd: string): boolean {
  const lines = readLine(cmd.trim());
  return !!lines?.every((words) => {
    const [name, ...args] = words.map((w) => w.text);
    if (words[0].glob) return false;
    // a different folder can be a different repository
    if (name === 'cd') return args.length === 1 && !args[0].startsWith('-') && !words[1].glob && !lines.some((l) => l[0].text === 'git');
    if (name === 'sed') return args[0] === '-n' && /^(\d+|\$)(,(\d+|\$))?p$/.test(args[1] ?? '') && !words.slice(1).some((w) => w.glob) && args.slice(2).every((x) => !x.startsWith('-'));
    if (/^(node|npm|go|python3?)$/.test(name) && args.length === 1 && args[0] !== 'ls' && args[0] !== 'list') return name === 'go' ? args[0] === 'version' : args[0] === '--version' || args[0] === (name.startsWith('python') ? '-V' : '-v');
    if (name === 'npm') return /^(ls|list)$/.test(args[0] ?? '') && args.slice(1).every((x) => !x.startsWith('-') || /^(-g|--all|--json|--depth=\d+)$/.test(x));
    if (name === 'git') return !words.some((w) => w.glob) && gitSafe(args[0] === '--no-pager' ? args.slice(1) : args);
    if (name === 'date') return args.every((x) => x.startsWith('+') || x === '-u');
    if (name === 'hostname') return !args.length;
    // the second file is where it writes, and "-" counts as the first
    if (name === 'uniq') return !words.some((w) => w.glob) && args.filter((x) => !/^-([cduiD]+|[fsw]\d+)$/.test(x)).every((x, i) => i === 0 && (x === '-' || !x.startsWith('-')));
    if (!Object.hasOwn(SAFE, name)) return false;
    const rule = SAFE[name];
    if (rule === ANY) return true;
    // a wildcard can turn into an option when a file is named like one
    return !words.slice(1).some((w) => w.glob && /^[*?[]/.test(w.text)) && args.every((x) => !x.startsWith('-') || x === '--' || rule.test(x));
  });
}

/** Files that decide what runs later: changing one always asks, also when edits are accepted. */
const DECIDES = /(^|[\\/])(\.git|\.cruz|\.claude|\.husky|\.vscode|\.githooks)([\\/]|$)|(^|[\\/])(\.mcp\.json|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|\.envrc|\.gitattributes)$/i;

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
      // it was given for this project: not for a command that first goes elsewhere, or a shell that already has
      const parts = splitCommand(cmd);
      if (!parts?.length || !this.insideProject('.') || (parts.length > 1 && /(^|[\s;|&])(cd|chdir|pushd|popd)(\s|$)/.test(cmd.replace(/['"\\]/g, '')))) return false;
      return parts.every((p) => bashMatches(r.spec, p) || this.onlyReads(p));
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

  /** A command that only reads, here in this project. */
  onlyReads(cmd: string): boolean {
    const git = (s: string) => /git/i.test(s.replace(/['"\\]/g, '')); // however it is quoted
    // "cd src && git status": the repository is the one there
    const m = /^cd ([\w./-]+) && ([^]*)$/.exec(cmd.trim());
    if (m && !m[1].startsWith('-') && git(m[2])) return isSafeBash(m[2]) && !/\bcd\b/.test(m[2].replace(/['"\\]/g, '')) && !gitRunsPrograms(path.resolve(this.cwd(), m[1]));
    return isSafeBash(cmd) && !(git(cmd) && gitRunsPrograms(this.cwd()));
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

  private decides(p: string) {
    const abs = path.resolve(this.cwd(), p);
    return [[this.projectRoot, abs], [realish(this.projectRoot), realish(abs)]].some(([root, f]) => DECIDES.test(path.relative(root, f)));
  }

  /** Rules a skill's allowed-tools grants: used without asking for the rest of this session. Deny rules still win. */
  allowForSession(rules: string[]) {
    for (const r of rules) if (r && !this.sessionRules.includes(r)) this.sessionRules.push(r);
  }

  /** Would this call go ahead without asking anyone? (For a skill's !`command` lines, which never prompt.) */
  allowedWithoutAsking(tool: Tool, input: any, mode: PermissionMode): boolean {
    if (this.matchesAny(this.cfg.permissions?.deny, tool, input, true)) return false;
    const bashSafe = tool.name === 'Bash' && this.onlyReads(String(input.command ?? ''));
    if (mode === 'plan') return bashSafe;
    if (mode === 'yolo' || bashSafe) return true;
    return this.matchesAny(this.cfg.permissions?.allow, tool, input) || this.matchesAny(this.sessionRules, tool, input);
  }

  async check(tool: Tool, input: any, mode: PermissionMode, setMode: (m: PermissionMode) => void): Promise<Decision> {
    if (this.matchesAny(this.cfg.permissions?.deny, tool, input, true))
      return { allow: false, reason: `A deny rule in the settings blocks this ${tool.name} call.` };

    const bashSafe = tool.name === 'Bash' && !input.run_in_background && this.onlyReads(String(input.command ?? ''));

    // other programs' tools (MCP) can't be taken at their word that they only read, so in Plan mode they ask
    if (mode === 'plan' && !tool.readOnly && !bashSafe && !tool.name.startsWith('mcp__'))
      return { allow: false, reason: 'Plan mode is on: nothing may be changed yet. Keep researching with read-only tools, then present the plan with ExitPlanMode.' };

    if (mode === 'yolo') return { allow: true };
    // web tools send text to another computer (a prompt-injected model could put secrets in a search), so they ask
    if (tool.readOnly && tool.name !== 'WebFetch' && tool.name !== 'WebSearch') return { allow: true };
    if (bashSafe) return { allow: true };
    if (this.matchesAny(this.cfg.permissions?.allow, tool, input) || this.matchesAny(this.sessionRules, tool, input)) return { allow: true };
    if (EDIT_TOOLS.has(tool.name) && mode === 'acceptEdits' && this.insideProject(String(input.file_path ?? '')) && !this.decides(String(input.file_path ?? ''))) return { allow: true };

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
          addProjectRule(this.projectRoot, rule);
        } catch {}
      }
      return { allow: true };
    }
    const why = await ask(color.gray('What should it do instead? (enter to just stop) '));
    return { allow: false, reason: why ? `The user declined this ${tool.name} call and said: ${why}` : `The user declined this ${tool.name} call. Stop and wait for their next instruction.` };
  }
}
