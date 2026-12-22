// cruz: a coding agent for your terminal that runs on your own model (a Tiiny Pocket or any OpenAI-compatible server).
// first: moves Cruz-Vibe's folders to CruzCode's names before anything reads them
import { nameMigration } from './migrate.ts';
import { shellFor } from './platform.ts';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { HOME, VERSION, loadConfig, activeProfile } from './config.ts';
import { isLocalUrl } from './router.ts';
import type { Config, PermissionMode } from './config.ts';
import { Provider, friendly } from './provider.ts';
import type { ContentPart } from './provider.ts';
import { Agent } from './agent.ts';
import { Permissions } from './permissions.ts';
import { Session } from './session.ts';
import { builtinTools } from './tools/index.ts';
import { discoverSkills } from './tools/misc.ts';
import { killAllShells } from './tools/shell.ts';
import { startMcpServers } from './mcp.ts';
import type { McpClient } from './mcp.ts';
import { runHooks } from './hooks.ts';
import { expandMentions } from './context.ts';
import { startGuiServer } from './server.ts';
import { answerSettings, settingsToAsk } from './trust.ts';
import { offerSoftwareOnPath } from './software.ts';
import { benchMain } from './bench-cli.ts';
import { runSetup } from './setup.ts';
import { runCommand, commandNames, addMemory } from './commands.ts';
import type { App } from './commands.ts';
import { color, println, setReadline, spinner, isTTY } from './ui.ts';

type Args = {
  print?: string | true;
  cont?: boolean;
  resume?: string | true;
  model?: string;
  profile?: string;
  mode?: PermissionMode;
  allow: string[];
  deny: string[];
  setup?: boolean;
  gui?: 'browser' | 'app' | 'serve';
  json?: boolean;
  maxTurns?: number;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  prompt: string[];
};

const HELP = `cruz ${VERSION}: a coding agent that runs on your own model

Usage
  cruz                       interactive session in this folder
  cruz "fix the failing test"   start with a prompt
  cruz bench                 measure a model on real coding tasks (cruz bench --help)
  cruz -p "summarize src/"   print mode: answer and exit (stdin is appended)

Options
  -p, --print [prompt]         non-interactive; prints the final answer
  -c, --continue               continue the latest conversation here
  -r, --resume [id]            resume a conversation (pick from a list without an id)
  -m, --model <id>             model to use (or "auto")
      --profile <name>         connection from ~/.cruz/config.json
      --mode <mode>            default | acceptEdits | plan | yolo
      --yolo                   never ask for permission (same as --mode yolo)
      --allow <rule>           allow a tool without asking, e.g. "Bash(npm test:*)" (repeatable)
      --deny <rule>            refuse a tool (repeatable)
      --system-prompt <text>   replace the built-in guidance
      --append-system-prompt <text>
      --max-turns <n>
      --output-format json     with -p: print JSON with the answer and token usage
      --setup                  (re)connect to a Tiiny or another endpoint
      --gui [folder]           open the CruzCode window in your browser
      --serve                  run the CruzCode window's server only (Docker): open the address it prints
  -v, --version
  -h, --help

Environment
  CRUZ_BASE_URL, CRUZ_API_KEY, CRUZ_MODEL, CRUZ_CONTEXT, CRUZ_TYPE=tiiny
      use an endpoint without the config file
  CRUZ_HOME                  where config and history live (default ~/.cruz)
`;

function parseArgs(argv: string[]): Args {
  const a: Args = { allow: [], deny: [], prompt: [] };
  const next = (i: number) => (argv[i + 1] !== undefined && !argv[i + 1].startsWith('-') ? argv[i + 1] : undefined);
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) {
        console.error(`${x} needs a value`);
        process.exit(2);
      }
      return v;
    };
    switch (x) {
      case '-p': case '--print': {
        const v = next(i);
        a.print = v ?? true;
        if (v !== undefined) i++;
        break;
      }
      case '-c': case '--continue': a.cont = true; break;
      case '-r': case '--resume': {
        const v = next(i);
        a.resume = v ?? true;
        if (v !== undefined) i++;
        break;
      }
      case '-m': case '--model': a.model = val(); break;
      case '--profile': a.profile = val(); break;
      case '--mode': a.mode = val() as PermissionMode; break;
      case '--yolo': case '--dangerously-skip-permissions': a.mode = 'yolo'; break;
      case '--allow': case '--allowedTools': a.allow.push(...val().split(/,\s*/)); break;
      case '--deny': case '--disallowedTools': a.deny.push(...val().split(/,\s*/)); break;
      case '--setup': a.setup = true; break;
      case '--gui': a.gui = 'browser'; break;
      case '--gui-server': a.gui = 'app'; break;
      case '--serve': a.gui = 'serve'; break;
      case '--output-format': a.json = val() === 'json'; break;
      case '--max-turns': a.maxTurns = Number(val()); break;
      case '--system-prompt': a.systemPrompt = val(); break;
      case '--append-system-prompt': a.appendSystemPrompt = val(); break;
      case '-v': case '--version': console.log(VERSION); process.exit(0);
      case '-h': case '--help': console.log(HELP); process.exit(0);
      default:
        if (x.startsWith('-')) {
          console.error(`Unknown option ${x}. See cruz --help.`);
          process.exit(2);
        }
        a.prompt.push(x);
    }
  }
  return a;
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

async function main() {
  void nameMigration;
  if (process.argv[2] === 'bench') {
    try {
      process.exit(await benchMain(process.argv.slice(3)));
    } catch (e: any) {
      console.error(`Error: ${e?.message ?? e}`);
      process.exit(1);
    }
  }
  const args = parseArgs(process.argv.slice(2));
  const root = process.cwd();
  if (args.gui) {
    const dir = args.prompt[0] ?? process.env.CRUZ_GUI_PROJECT;
    if (args.gui === 'serve') return startGuiServer({ port: Number(process.env.CRUZ_GUI_PORT) || 47317 });
    return startGuiServer({ openBrowser: args.gui === 'browser', app: args.gui === 'app', project: dir ? path.resolve(dir) : args.gui === 'browser' ? root : undefined });
  }
  offerSoftwareOnPath();
  let cfg: Config = loadConfig(root);
  const interactive = args.print === undefined;

  if (args.setup || !activeProfile(cfg) || (args.profile && !cfg.profiles[args.profile])) {
    if (args.profile && !cfg.profiles[args.profile] && Object.keys(cfg.profiles).length) {
      console.error(`No connection named "${args.profile}". Known: ${Object.keys(cfg.profiles).join(', ')}`);
      process.exit(2);
    }
    if (!process.stdin.isTTY) {
      console.error('CruzCode is not connected to a model yet. Run `cruz --setup` in a terminal, or set CRUZ_BASE_URL.');
      process.exit(2);
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    setReadline(rl);
    await runSetup();
    rl.close();
    setReadline(null);
    cfg = loadConfig(root);
    if (args.setup && !args.prompt.length) {
      println('Run `cruz` to start.');
      return;
    }
  }
  // a project that brings settings of its own: they stay off until you say yes (trust.ts)
  const asks = settingsToAsk(root);
  if (asks && interactive && process.stdin.isTTY) {
    println(color.yellow('This folder has settings of its own that run programs or skip questions:'));
    for (const x of asks.items.slice(0, 30)) println(`  • ${x.what}: ${color.gray(x.detail)}`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const said = await new Promise<string>((r) => rl.question('Use them? Say yes only if you know where this project came from. (y/N) ', r));
    rl.close();
    answerSettings(root, asks.print, /^y(es)?$/i.test(said.trim()));
    cfg = loadConfig(root);
  } else if (asks) console.error("This folder's own settings are not used: you haven't said you trust them. Run `cruz` here once to be asked.");
  if (args.profile) cfg.activeProfile = args.profile;
  if (args.allow.length) (cfg.permissions ??= {}).allow = [...(cfg.permissions.allow ?? []), ...args.allow];
  if (args.deny.length) (cfg.permissions ??= {}).deny = [...(cfg.permissions.deny ?? []), ...args.deny];
  if (args.maxTurns) cfg.maxTurns = args.maxTurns;
  if (args.systemPrompt) cfg.systemPrompt = args.systemPrompt;
  if (args.appendSystemPrompt) cfg.appendSystemPrompt = args.appendSystemPrompt;

  let provider = new Provider({ ...activeProfile(cfg)! });
  if (args.model) provider.model = args.model;
  provider.onNotice = (m) => interactive && println(color.gray(`ℹ ${m}`));

  const skills = discoverSkills(root);
  let mcp: McpClient[] = [];
  if (Object.keys(cfg.mcpServers ?? {}).length) {
    if (interactive) spinner.start('Starting MCP servers…');
    mcp = await startMcpServers(cfg.mcpServers, root);
    spinner.stop();
    for (const c of mcp) if (c.status === 'failed' && interactive) println(color.yellow(`MCP server "${c.name}" failed: ${c.error}`));
  }
  const allTools = () => [...builtinTools(cfg, skills), ...mcp.flatMap((c) => c.tools)];

  let agent!: Agent;
  const permissions = new Permissions(cfg, root, () => agent?.cwd ?? root);
  const makeAgent = (session?: Session) =>
    new Agent({
      config: cfg,
      provider,
      tools: allTools(),
      cwd: root,
      projectRoot: root,
      mode: args.mode ?? cfg.permissionMode ?? 'default',
      permissions,
      skills,
      session,
      quiet: !interactive,
      team: {},
      direct: isLocalUrl(provider.baseUrl) && cfg.directMode !== false,
    });

  // which conversation
  let session: Session | undefined = new Session(root);
  if (args.cont) {
    const last = Session.list(root)[0];
    if (last) session = new Session(root, last.id);
  } else if (typeof args.resume === 'string') session = new Session(root, args.resume);
  agent = makeAgent(session);
  if (session) agent.load(session.load());

  const cleanup = () => {
    killAllShells(agent.state.shells);
    for (const c of mcp) c.close();
  };
  process.on('exit', cleanup);

  await runHooks(cfg.hooks, 'SessionStart', { source: args.cont || args.resume ? 'resume' : 'startup' }, undefined, root);

  // ---------- print mode ----------
  if (!interactive) {
    const stdin = await readStdin();
    const prompt = [typeof args.print === 'string' ? args.print : '', ...args.prompt, stdin].filter(Boolean).join('\n\n');
    if (!prompt.trim()) {
      console.error('Nothing to do: give a prompt after -p or on stdin.');
      process.exit(2);
    }
    try {
      if (provider.model === 'auto') await provider.resolveModel();
      const answer = await agent.send(expandMentions(prompt, root));
      if (args.json)
        console.log(JSON.stringify({ result: answer, model: provider.model, session_id: session?.id, usage: agent.usage, tool_uses: agent.toolUses }));
      else console.log(answer);
      process.exit(0);
    } catch (e: any) {
      console.error(`Error: ${friendly(e)}`);
      process.exit(1);
    }
  }

  // ---------- interactive ----------
  const histFile = path.join(HOME, 'history');
  let history: string[] = [];
  try {
    history = fs.readFileSync(histFile, 'utf8').split('\n').filter(Boolean).reverse().slice(0, 500);
  } catch {}

  const completer = (line: string): [string[], string] => {
    if (line.startsWith('/') && !line.includes(' ')) {
      const all = commandNames(root);
      const hits = all.filter((c) => c.startsWith(line));
      return [hits.length ? hits : all, line];
    }
    const m = line.match(/@([^\s]*)$/);
    if (m) {
      const partial = m[1];
      const dir = path.resolve(agent.cwd, partial.endsWith('/') ? partial : path.dirname(partial) || '.');
      const base = partial.endsWith('/') ? '' : path.basename(partial);
      try {
        const prefix = partial.endsWith('/') ? partial : partial.slice(0, partial.length - base.length);
        const ents = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name.startsWith(base) && !e.name.startsWith('.git'));
        return [ents.map((e) => '@' + prefix + e.name + (e.isDirectory() ? '/' : '')), '@' + partial];
      } catch {}
    }
    return [[], line];
  };

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, completer, history, historySize: 500, terminal: isTTY });
  setReadline(rl);

  const modeTag = () => (agent.mode === 'default' ? '' : agent.mode === 'yolo' ? color.red(' [yolo]') : agent.mode === 'plan' ? color.cyan(' [plan]') : color.magenta(' [accept edits]'));
  const promptStr = () => `${color.orange('›')}${modeTag()} `;
  const setPrompt = () => rl.setPrompt(promptStr());

  const banner = () => {
    const p = provider.profile;
    println(`${color.orange('✻')} ${color.bold('CruzCode')} ${color.gray(`v${VERSION}`)}  ${color.gray('·')}  ${provider.model}  ${color.gray(`via ${cfg.activeProfile} (${p.type === 'tiiny' ? 'Tiiny Pocket' : provider.baseUrl})`)}`);
    println(color.gray(`  ${root}`));
    println(color.gray('  /help for commands · esc to interrupt · shift+tab to change mode\n'));
  };

  // connect before the first prompt so problems show up now
  spinner.start(`Connecting to ${provider.baseUrl}…`);
  try {
    await provider.resolveModel();
    spinner.stop();
  } catch (e: any) {
    spinner.stop();
    println(color.red(`Could not connect: ${friendly(e)}`));
    println(color.gray('You can still type; fix it with /endpoint or /model, or cruz --setup.\n'));
  }
  banner();
  if (agent.messages.length) println(color.gray(`Resumed ${session?.id} (${agent.messages.length} messages).\n`));

  let pendingContext = '';
  const queue: string[] = [];
  let lastCtrlC = 0;

  const app: App = {
    cfg,
    get agent() {
      return agent;
    },
    get provider() {
      return provider;
    },
    root,
    mcp,
    skills,
    async switchProfile(name) {
      cfg.activeProfile = name;
      provider = new Provider({ ...cfg.profiles[name] });
      provider.onNotice = (m) => println(color.gray(`ℹ ${m}`));
      spinner.start('Connecting…');
      try {
        await provider.resolveModel();
        spinner.stop();
        println(color.green(`✓ ${name}: ${provider.model}`));
      } catch (e: any) {
        spinner.stop();
        println(color.red(`Could not connect: ${friendly(e)}`));
      }
      const msgs = agent.messages;
      const s = agent.session;
      const mode = agent.mode;
      agent = makeAgent(s);
      agent.messages = msgs;
      agent.mode = mode;
    },
    newSession(resumeId) {
      const mode = agent.mode;
      killAllShells(agent.state.shells);
      const s = new Session(root, resumeId);
      agent = makeAgent(s);
      agent.mode = mode;
      if (resumeId) agent.load(s.load());
    },
    exit() {
      rl.close();
    },
  } as App;

  const runInput = async (raw: string) => {
    let text = raw.trim();
    if (!text) return;
    try {
      fs.mkdirSync(HOME, { recursive: true });
      fs.appendFileSync(histFile, raw.replace(/\n/g, ' ') + '\n');
    } catch {}

    if (text.startsWith('!')) {
      // run it yourself; the agent sees the command and its output with your next message
      const cmd = text.slice(1).trim();
      const sh = shellFor(cmd);
      const r = spawnSync(sh.file, sh.args, { cwd: agent.cwd, encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'], maxBuffer: 20_000_000 });
      const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd();
      if (output) println(output);
      pendingContext += `<user-ran-command>\n$ ${cmd}\n${output.slice(-8000)}\n[exit ${r.status}]\n</user-ran-command>\n`;
      return;
    }
    if (text.startsWith('#') && !text.startsWith('##')) {
      addMemory(root, text.slice(1).trim());
      return;
    }
    if (text.startsWith('/')) {
      const r = await runCommand(app, text);
      if (r === undefined) return;
      text = r;
    }
    let content: string | ContentPart[] = expandMentions(text, agent.cwd);
    if (pendingContext) {
      content = `${pendingContext}\n${content}`;
      pendingContext = '';
    }
    try {
      await agent.send(content);
    } catch (e: any) {
      spinner.stop();
      println(color.red(`Error: ${friendly(e)}`));
    }
    const used = agent.estimateTokens();
    const pct = Math.round((used / provider.contextWindow) * 100);
    if (pct >= 50) println(color.gray(`  context ${pct}% full${pct >= 70 ? ' · /compact to free space' : ''}`));
    println();
  };

  let busy = false;
  let buffer = '';
  const drain = async () => {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const next = queue.shift()!;
      await runInput(next);
    }
    busy = false;
    setPrompt();
    rl.prompt();
  };

  rl.on('line', (line) => {
    if (line.endsWith('\\')) {
      buffer += line.slice(0, -1) + '\n';
      rl.setPrompt(color.gray('… '));
      if (!busy) rl.prompt();
      return;
    }
    const full = buffer + line;
    buffer = '';
    if (!full.trim()) {
      if (!busy) {
        setPrompt();
        rl.prompt();
      }
      return;
    }
    if (busy) {
      queue.push(full);
      println(color.gray(`  (queued: runs when the agent is done)`));
      return;
    }
    queue.push(full);
    void drain();
  });

  rl.on('SIGINT', () => {
    if (agent.busy) {
      agent.abort();
      return;
    }
    const now = Date.now();
    if (rl.line || buffer) {
      buffer = '';
      (rl as any).line = '';
      process.stdout.write('\n');
      setPrompt();
      rl.prompt();
      return;
    }
    if (now - lastCtrlC < 2000) rl.close();
    else {
      lastCtrlC = now;
      println(color.gray('\n(press ctrl+c again to quit)'));
      setPrompt();
      rl.prompt();
    }
  });

  if (isTTY) {
    process.stdin.on('keypress', (_s, key) => {
      if (!key) return;
      if (key.name === 'escape' && agent.busy) agent.abort();
      if (key.name === 'tab' && key.shift && !agent.busy) {
        const order: PermissionMode[] = ['default', 'acceptEdits', 'plan'];
        agent.mode = order[(order.indexOf(agent.mode) + 1) % order.length];
        setPrompt();
        (rl as any)._refreshLine?.();
      }
    });
  }

  rl.on('close', () => {
    println(color.gray(session ? `\nResume this conversation with: cruz --resume ${agent.session?.id ?? session.id}` : ''));
    cleanup();
    process.exit(0);
  });

  if (args.resume === true) {
    queue.push('/resume');
  }
  const initial = args.prompt.join(' ').trim();
  if (initial) queue.push(initial);
  if (queue.length) void drain();
  else {
    setPrompt();
    rl.prompt();
  }
}

main().catch((e) => {
  spinner.stop();
  console.error(color.red(`Fatal: ${e?.stack ?? e}`));
  process.exit(1);
});
