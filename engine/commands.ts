// Slash commands for the interactive prompt, plus your own from .cruz/commands/*.md and ~/.cruz/commands/*.md.
import fs from 'node:fs';
import path from 'node:path';
import { HOME, saveGlobalConfig, loadGlobalConfig, projectDir } from './config.ts';
import type { Config, PermissionMode } from './config.ts';
import type { Agent } from './agent.ts';
import type { Provider } from './provider.ts';
import type { McpClient } from './mcp.ts';
import type { SkillInfo } from './tools/misc.ts';
import { renderTodos } from './tools/misc.ts';
import { Session } from './session.ts';
import { memoryFiles } from './context.ts';
import { color, println, choose, spinner } from './ui.ts';
import { runSetup } from './setup.ts';

export type App = {
  cfg: Config;
  agent: Agent;
  provider: Provider;
  root: string;
  mcp: McpClient[];
  skills: SkillInfo[];
  switchProfile(name: string): Promise<void>;
  newSession(resumeId?: string): void;
  exit(): void;
};

type Cmd = { desc: string; args?: string; run(app: App, args: string): Promise<string | void> };

export function customCommands(root: string): Record<string, { file: string; desc: string }> {
  const out: Record<string, { file: string; desc: string }> = {};
  for (const dir of [path.join(HOME, 'commands'), path.join(root, '.cruz', 'commands'), path.join(root, '.claude', 'commands')]) {
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    } catch {
      continue;
    }
    for (const f of files) {
      const file = path.join(dir, f);
      const text = fs.readFileSync(file, 'utf8');
      const desc = text.match(/^description:\s*(.*)$/m)?.[1] ?? text.replace(/^---[\s\S]*?---\s*/, '').split('\n')[0].slice(0, 60);
      out[f.replace(/\.md$/, '')] = { file, desc };
    }
  }
  return out;
}

const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export const COMMANDS: Record<string, Cmd> = {
  help: {
    desc: 'Show commands and shortcuts',
    async run(app) {
      println(color.bold('\nCommands'));
      for (const [n, c] of Object.entries(COMMANDS)) println(`  ${color.cyan('/' + n)}${c.args ? ' ' + color.gray(c.args) : ''}  ${color.gray(c.desc)}`);
      const custom = customCommands(app.root);
      if (Object.keys(custom).length) {
        println(color.bold('\nYour commands'));
        for (const [n, c] of Object.entries(custom)) println(`  ${color.cyan('/' + n)}  ${color.gray(c.desc)}`);
      }
      println(color.bold('\nShortcuts'));
      println(`  ${color.cyan('!command')}   run a shell command yourself; its output is shared with the agent`);
      println(`  ${color.cyan('#note')}      save a note to this project's CRUZ.md memory`);
      println(`  ${color.cyan('@path')}      attach a file to your message`);
      println(`  ${color.cyan('\\')} at end   continue the message on the next line`);
      println(`  ${color.cyan('esc / ctrl+c')}  interrupt the agent · ctrl+c twice (or ctrl+d) to quit`);
      println(`  ${color.cyan('shift+tab')}  cycle mode: default → accept edits → plan\n`);
    },
  },
  clear: {
    desc: 'Start a fresh conversation',
    async run(app) {
      app.newSession();
      println(color.gray('Started a new conversation.'));
    },
  },
  compact: {
    desc: 'Summarize the conversation to free context',
    args: '[what to keep]',
    async run(app, args) {
      const before = app.agent.estimateTokens();
      const ok = await app.agent.compact(undefined, args);
      println(ok ? color.gray(`Compacted: ~${fmtK(before)} → ~${fmtK(app.agent.estimateTokens())} tokens.`) : color.gray('Nothing to compact yet.'));
    },
  },
  context: {
    desc: 'How full the context window is',
    async run(app) {
      const used = app.agent.estimateTokens();
      const win = app.provider.contextWindow;
      const pct = Math.min(100, Math.round((used / win) * 100));
      const bar = '█'.repeat(Math.round(pct / 4)).padEnd(25, '░');
      println(`${bar} ${pct}%  ~${fmtK(used)} of ${fmtK(win)} tokens · ${app.agent.messages.length} messages`);
      println(color.gray(`Auto-compacts at ${Math.round((app.cfg.autoCompactAt ?? 0.8) * 100)}%. Set contextWindow on the profile to match your model.`));
    },
  },
  model: {
    desc: 'Show or switch the model',
    args: '[model id]',
    async run(app, args) {
      if (args) {
        app.provider.model = args.trim();
        if (args.trim() === 'auto') await app.provider.resolveModel().catch(() => {});
        println(color.gray(`Model: ${app.provider.model}`));
        return;
      }
      spinner.start('Listing models…');
      const models = await app.provider.listModels().catch((e) => {
        spinner.stop();
        println(color.red(e.message));
        return [];
      });
      spinner.stop();
      if (!models.length) return;
      const k = await choose(`Current: ${color.bold(app.provider.model)}`, models.map((m) => `${m.id}${m.loaded ? color.green(' (loaded)') : ''}`), Math.max(0, models.findIndex((m) => m.id === app.provider.model)));
      if (k < 0) return;
      app.provider.model = models[k].id;
      const saved = loadGlobalConfig();
      if (saved?.profiles[app.cfg.activeProfile]) {
        saved.profiles[app.cfg.activeProfile].model = models[k].id;
        saveGlobalConfig(saved);
      }
      println(color.gray(`Model: ${app.provider.model} (saved)`));
    },
  },
  endpoint: {
    desc: 'Switch or add a connection (Tiiny / custom API)',
    async run(app) {
      const names = Object.keys(app.cfg.profiles);
      const k = await choose('Connections', [...names.map((n) => `${n}  ${color.gray(app.cfg.profiles[n].url)}${n === app.cfg.activeProfile ? color.green(' (active)') : ''}`), 'Add a new connection'], Math.max(0, names.indexOf(app.cfg.activeProfile)));
      if (k < 0) return;
      if (k === names.length) {
        const saved = await runSetup(loadGlobalConfig());
        app.cfg.profiles = { ...app.cfg.profiles, ...saved.profiles };
        await app.switchProfile(saved.activeProfile);
      } else await app.switchProfile(names[k]);
    },
  },
  mode: {
    desc: 'Permission mode: default, acceptEdits, plan, yolo',
    args: '[mode]',
    async run(app, args) {
      const modes: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'yolo'];
      let m = args.trim() as PermissionMode;
      if (!modes.includes(m)) {
        const k = await choose(`Mode (now ${app.agent.mode})`, [
          'default: ask before edits and commands',
          'acceptEdits: edit files in this project without asking',
          'plan: research only, then propose a plan',
          `yolo: never ask ${color.red('(the agent can run anything)')}`,
        ], modes.indexOf(app.agent.mode));
        if (k < 0) return;
        m = modes[k];
      }
      app.agent.mode = m;
      println(color.gray(`Mode: ${m}`));
    },
  },
  plan: {
    desc: 'Turn on plan mode (optionally with a task)',
    args: '[task]',
    async run(app, args) {
      app.agent.mode = 'plan';
      println(color.gray('Plan mode on: the agent researches and proposes a plan before changing anything.'));
      return args || undefined;
    },
  },
  permissions: {
    desc: 'Show allow/deny rules',
    async run(app) {
      println(color.bold('Allow: ') + ((app.cfg.permissions?.allow ?? []).join(', ') || color.gray('none')));
      println(color.bold('Deny:  ') + ((app.cfg.permissions?.deny ?? []).join(', ') || color.gray('none')));
      println(color.gray(`Edit them in ${path.join(app.root, '.cruz', 'settings.local.json')} or ~/.cruz/config.json.`));
    },
  },
  usage: {
    desc: 'Tokens used in this session',
    async run(app) {
      const u = app.agent.usage;
      println(`${u.calls} model calls · ${fmtK(u.prompt)} prompt tokens · ${fmtK(u.completion)} output tokens`);
      println(color.gray('All of it ran on your own model; there is no cost meter.'));
    },
  },
  todos: {
    desc: "Show the agent's task list",
    async run(app) {
      if (!app.agent.state.todos.length) println(color.gray('No tasks.'));
      else renderTodos(app.agent.state.todos);
    },
  },
  resume: {
    desc: 'Resume an earlier conversation in this project',
    args: '[id]',
    async run(app, args) {
      const list = Session.list(app.root);
      if (!list.length) return void println(color.gray('No saved conversations for this project.'));
      let id = args.trim();
      if (!id) {
        const k = await choose('Resume which?', list.slice(0, 15).map((s) => `${s.title} ${color.gray(`· ${new Date(s.updated).toLocaleString()} · ${s.messages} msgs`)}`));
        if (k < 0) return;
        id = list[k].id;
      }
      app.newSession(id);
      println(color.gray(`Resumed ${id} (${app.agent.messages.length} messages).`));
    },
  },
  init: {
    desc: 'Write a CRUZ.md describing this project',
    async run() {
      return `Analyze this codebase and create a CRUZ.md file in the project root with what a coding agent needs to work here: ` +
        `how to build, test, lint and run (exact commands, including running a single test); the architecture and where the important parts live; ` +
        `conventions and gotchas that are not obvious from one file. Read existing README, package/build files, and any CLAUDE.md, AGENTS.md or .cursorrules first. ` +
        `Keep it concise (under ~100 lines). If CRUZ.md exists, improve it instead.`;
    },
  },
  memory: {
    desc: 'Show memory files, or add a note to CRUZ.md',
    args: '[note]',
    async run(app, args) {
      if (args.trim()) return void addMemory(app.root, args.trim());
      const files = memoryFiles(app.root);
      if (!files.length) println(color.gray('No memory files. Add one with /init, or "#" + a note.'));
      for (const f of files) println(`${color.cyan(f.file)} ${color.gray(`(${f.text.split('\n').length} lines)`)}`);
    },
  },
  tools: {
    desc: 'List the tools the agent has',
    async run(app) {
      for (const t of app.agent.tools) println(`  ${color.cyan(t.name)}${t.readOnly ? color.gray(' (read-only)') : ''}  ${color.gray(t.description.split('. ')[0].slice(0, 90))}`);
    },
  },
  mcp: {
    desc: 'MCP server status',
    async run(app) {
      if (!app.mcp.length) return void println(color.gray('No MCP servers. Add them under "mcpServers" in ~/.cruz/config.json or .mcp.json.'));
      for (const c of app.mcp)
        println(`  ${c.status === 'ready' ? color.green('●') : color.red('●')} ${c.name}  ${color.gray(c.status === 'ready' ? `${c.tools.length} tools` : c.error)}`);
    },
  },
  thinking: {
    desc: "Show or hide the model's reasoning",
    async run(app) {
      app.cfg.showThinking = !app.cfg.showThinking;
      println(color.gray(`Reasoning is now ${app.cfg.showThinking ? 'shown' : 'hidden'}.`));
    },
  },
  bashes: {
    desc: 'Background shells',
    async run(app) {
      const s = [...app.agent.state.shells.values()];
      if (!s.length) return void println(color.gray('None.'));
      for (const b of s) println(`  ${b.id}  ${b.exitCode === null ? color.green('running') : color.gray(`exit ${b.exitCode}`)}  ${b.command}`);
    },
  },
  status: {
    desc: 'Connection, model, mode and files',
    async run(app) {
      const p = app.provider.profile;
      println(`${color.bold('Connection')} ${app.cfg.activeProfile} (${p.type}) ${color.gray(app.provider.baseUrl)}`);
      println(`${color.bold('Model')}      ${app.provider.model} · context ${fmtK(app.provider.contextWindow)} · tool calls: ${app.provider.toolMode}`);
      println(`${color.bold('Mode')}       ${app.agent.mode}`);
      println(`${color.bold('Directory')}  ${app.agent.cwd}`);
      println(`${color.bold('Session')}    ${app.agent.session?.file ?? 'not saved'}`);
      println(`${color.bold('Config')}     ${path.join(HOME, 'config.json')}`);
      println(`${color.bold('Data')}       ${projectDir(app.root)}`);
    },
  },
  exit: {
    desc: 'Quit',
    async run(app) {
      app.exit();
    },
  },
};

export function addMemory(root: string, note: string) {
  const file = path.join(root, 'CRUZ.md');
  const prefix = fs.existsSync(file) ? (fs.readFileSync(file, 'utf8').endsWith('\n') ? '' : '\n') : '# Project notes\n\n';
  fs.appendFileSync(file, `${prefix}- ${note}\n`);
  println(color.gray(`Saved to ${file}`));
}

/** Runs a slash command. Returns a prompt to send to the agent, or undefined when the command handled everything. */
export async function runCommand(app: App, line: string): Promise<string | undefined> {
  const m = line.match(/^\/(\S+)\s*([\s\S]*)$/);
  if (!m) return line;
  const [, name, args] = m;
  const cmd = COMMANDS[name];
  if (cmd) return (await cmd.run(app, args)) ?? undefined;
  const custom = customCommands(app.root)[name];
  if (custom) {
    let body = fs.readFileSync(custom.file, 'utf8').replace(/^---[\s\S]*?---\s*/, '');
    body = body.includes('$ARGUMENTS') ? body.replaceAll('$ARGUMENTS', args) : body + (args ? `\n\n${args}` : '');
    const parts = args.split(/\s+/);
    body = body.replace(/\$(\d)/g, (_, d) => parts[Number(d) - 1] ?? '');
    return body;
  }
  println(color.red(`Unknown command /${name}. Type /help.`));
  return undefined;
}

export function commandNames(root: string): string[] {
  return [...Object.keys(COMMANDS), ...Object.keys(customCommands(root))].map((n) => '/' + n);
}

