// Bash, BashOutput, KillShell.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { obj, ToolError } from './types.ts';
import type { Tool, BgShell, ToolContext } from './types.ts';
import { spinner, truncateMiddle } from '../ui.ts';
import { shellFor, killTree, IS_WIN } from '../platform.ts';
import { missingSoftware, offerInstall, offerNote } from '../software.ts';
import type { Software } from '../software.ts';

const MARK = '__CRUZ_CWD__';
const MAX_OUT = 30000;

const env = () => ({
  ...process.env,
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  GIT_EDITOR: 'true',
  EDITOR: 'true',
  GIT_TERMINAL_PROMPT: '0',
  NO_COLOR: '1',
  TERM: 'dumb',
  CRUZ: '1',
});

export function clip(s: string, max = MAX_OUT): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.3);
  const tail = max - head;
  return `${s.slice(0, head)}\n\n… [${s.length - max} characters cut from the middle] …\n\n${s.slice(-tail)}`;
}

type Result = { text: string; isError?: boolean };
/** A command failed because a program isn't installed: ask, install, check. Null when that isn't what happened, or
 *  when nobody is watching this run at all (print mode, the benchmark). */
async function offerMissing(text: string, command: string, failed: boolean, ctx: ToolContext, seen: Set<string>): Promise<{ note: string; installed: boolean } | null> {
  if ((ctx.quiet && !ctx.isSub) || ctx.signal.aborted) return null;
  const s: Software | null = missingSoftware(text, command, failed);
  if (!s || seen.has(s.id)) return null;
  seen.add(s.id);
  const o = await offerInstall(s, { signal: ctx.signal, log: (t) => spinner.start(t) });
  spinner.stop();
  return { note: offerNote(s, o), installed: o.result === 'installed' };
}

export const Bash: Tool = {
  name: 'Bash',
  description:
    'Run a shell command (bash) in the working directory. The directory persists between calls (cd works); environment variables do not. ' +
    'stdin is closed, so commands cannot prompt; pass flags like -y. Timeout defaults to 120000 ms (max 600000). ' +
    'Set run_in_background for servers and long jobs, then read them with BashOutput. ' +
    'Prefer Read/Grep/Glob/LS over cat/grep/find/ls. Quote paths with spaces. Chain dependent commands with &&.',
  parameters: obj(
    {
      command: { type: 'string' },
      description: { type: 'string', description: 'What the command does, in 5-10 words' },
      timeout: { type: 'number', description: 'Milliseconds' },
      run_in_background: { type: 'boolean' },
    },
    ['command'],
  ),
  readOnly: false,
  summarize: (i) => truncateMiddle(i.command ?? '', 120),
  async run(i, ctx) {
    const command: string = i.command;
    if (!command?.trim()) throw new ToolError('command is empty.');
    if (i.run_in_background) return startBackground(command, ctx);
    const at = ctx.cwd;
    const seen = new Set<string>();
    const notes: string[] = [];
    for (;;) {
      const r = await runOnce(i, ctx);
      const m = await offerMissing(r.text, command, !!r.isError, ctx, seen);
      if (m) notes.push(m.note);
      if (m?.installed) {
        ctx.setCwd(at); // a `cd` at its start must work the second time too
        continue;
      }
      if (!notes.length) return r;
      return { ...r, text: `${notes.join('\n')}${m ? '' : '\n[The whole command was run again. Its result:]'}\n${r.text}` };
    }
  },
};

async function runOnce(i: any, ctx: ToolContext): Promise<Result> {
  const command: string = i.command;
  const timeout = Math.min(Math.max(Number(i.timeout) || 120000, 1000), 600000);
  const sh = shellFor(command);
  // bash and sh report the final directory so `cd` carries over; cmd.exe (Windows without Git Bash) can't
  const script = sh.kind === 'cmd' ? command : `${command}\n__cruz_ec=$?\nprintf '\\n${MARK}%s\\n' "$PWD"\nexit $__cruz_ec`;
  const run = shellFor(script);
  if (!ctx.quiet) spinner.start(`Running ${truncateMiddle(i.description || command, 60)}`);
  return new Promise((resolve) => {
    let p: ReturnType<typeof spawn>;
    try {
      p = spawn(run.file, run.args, { cwd: ctx.cwd, env: env(), stdio: ['ignore', 'pipe', 'pipe'], detached: !IS_WIN, windowsHide: true });
    } catch (e: any) {
      return resolve({ text: `Failed to start shell: ${e?.message ?? e}`, isError: true });
    }
    let out = '';
    let timedOut = false;
    let settled = false;
    let lingering = false;
    const onData = (d: Buffer) => {
      out += d.toString();
      if (out.length > 5_000_000) out = clip(out, 2_000_000);
    };
    p.stdout!.on('data', onData);
    p.stderr!.on('data', onData);
    // A process the command started (`server &`, a daemon) can keep the output pipes open after the shell itself
    // has exited or been killed, and then 'close' never comes. Don't wait on it: give the pipes a moment, then let go.
    let grace: NodeJS.Timeout | undefined;
    const letGo = (ms: number, code: number | null, sig: NodeJS.Signals | null) => {
      clearTimeout(grace);
      grace = setTimeout(() => {
        lingering = true;
        p.stdout?.destroy();
        p.stderr?.destroy();
        finish(code, sig);
      }, ms);
      grace.unref?.();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(p);
      setTimeout(() => killTree(p, 'SIGKILL'), 2000).unref?.();
      letGo(4000, null, 'SIGTERM');
    }, timeout);
    const onAbort = () => {
      killTree(p);
      setTimeout(() => killTree(p, 'SIGKILL'), 1000).unref?.();
      letGo(3000, null, 'SIGTERM');
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    p.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ text: `Failed to start shell: ${e.message}`, isError: true });
    });
    p.on('exit', (code, sig) => letGo(2000, code, sig));
    p.on('close', (code, sig) => finish(code, sig));
    function finish(code: number | null, sig: NodeJS.Signals | null) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      ctx.signal.removeEventListener('abort', onAbort);
      const m = out.match(new RegExp(`\\n?${MARK}(.*)\\n?$`));
      if (m) {
        const dir = m[1].trim();
        const d = IS_WIN && /^\/[a-z]\//i.test(dir) ? `${dir[1]}:${dir.slice(2)}` : dir; // Git Bash's /c/Users → C:/Users
        if (d && d !== ctx.cwd && fs.existsSync(d)) ctx.setCwd(d);
        out = out.slice(0, m.index);
      }
      out = clip(out.replace(/\s+$/, ''));
      let text = out || '(no output)';
      if (timedOut) text += `\n[Command timed out after ${timeout} ms and was stopped]`;
      else if (ctx.signal.aborted) text += '\n[Interrupted by the user]';
      else if (code !== 0) text += `\n[Exit code ${code ?? sig}]`;
      if (lingering && !timedOut && !ctx.signal.aborted)
        text += '\n[A process this command started is still running and holding its output; CruzCode stopped waiting for it. To run something in the background, use run_in_background.]';
      resolve({ text, isError: timedOut || (code !== 0 && code !== null) || !!sig });
    }
  });
}

let shellSeq = 0;
function startBackground(command: string, ctx: ToolContext): string {
  const id = `bash_${++shellSeq}`;
  const run = shellFor(command);
  const p = spawn(run.file, run.args, { cwd: ctx.cwd, env: env(), stdio: ['ignore', 'pipe', 'pipe'], detached: !IS_WIN, windowsHide: true });
  const sh: BgShell = { id, command, proc: p, output: '', readFrom: 0, exitCode: null, startedAt: Date.now() };
  const onData = (d: Buffer) => {
    sh.output += d.toString();
    if (sh.output.length > 2_000_000) {
      const cut = sh.output.length - 1_000_000;
      sh.output = sh.output.slice(cut);
      sh.readFrom = Math.max(0, sh.readFrom - cut);
    }
  };
  p.stdout!.on('data', onData);
  p.stderr!.on('data', onData);
  p.on('close', (code) => (sh.exitCode = code ?? -1));
  p.on('error', (e) => {
    sh.output += `\n[failed to start: ${e.message}]`;
    sh.exitCode = -1;
  });
  ctx.state.shells.set(id, sh);
  return `Started in the background with id ${id}. Read its output with BashOutput (bash_id "${id}"); stop it with KillShell.`;
}

export const BashOutput: Tool = {
  name: 'BashOutput',
  description: 'Read new output from a background shell started with run_in_background, and whether it is still running. Optional filter: a regex that keeps only matching lines.',
  parameters: obj({ bash_id: { type: 'string' }, filter: { type: 'string' } }, ['bash_id']),
  readOnly: true,
  summarize: (i) => i.bash_id,
  async run(i, ctx) {
    const sh = ctx.state.shells.get(i.bash_id);
    if (!sh) throw new ToolError(`No background shell ${i.bash_id}. Running: ${[...ctx.state.shells.keys()].join(', ') || 'none'}`);
    let chunk = sh.output.slice(sh.readFrom);
    sh.readFrom = sh.output.length;
    if (i.filter) {
      let re: RegExp;
      try {
        re = new RegExp(i.filter);
      } catch (e: any) {
        throw new ToolError(`filter is not a valid regular expression: ${e.message}`);
      }
      chunk = chunk.split('\n').filter((l) => re.test(l)).join('\n');
    }
    const status = sh.exitCode === null ? `running (${Math.round((Date.now() - sh.startedAt) / 1000)}s)` : `exited with code ${sh.exitCode}`;
    // a background command that ended because a program is missing: install it, then it can be started again
    const m = sh.exitCode ? await offerMissing(chunk, sh.command, true, ctx, new Set()) : null;
    const note = m ? `${m.note}${m.installed ? ' Start the command again.' : ''}\n` : '';
    return `${note}[${sh.id}: ${status}]\n${clip(chunk.trim()) || '(no new output)'}`;
  },
};

export const KillShell: Tool = {
  name: 'KillShell',
  description: 'Stop a background shell by id.',
  parameters: obj({ shell_id: { type: 'string' } }, ['shell_id']),
  readOnly: false,
  summarize: (i) => i.shell_id,
  async run(i, ctx) {
    const sh = ctx.state.shells.get(i.shell_id);
    if (!sh) throw new ToolError(`No background shell ${i.shell_id}.`);
    if (sh.exitCode === null) killTree(sh.proc);
    ctx.state.shells.delete(i.shell_id);
    return `Stopped ${i.shell_id}.`;
  },
};

export function killAllShells(shells: Map<string, BgShell>) {
  for (const sh of shells.values()) if (sh.exitCode === null) killTree(sh.proc, 'SIGKILL');
}
