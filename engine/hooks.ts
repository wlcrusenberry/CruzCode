// Shell hooks, run at points in the agent loop. Same contract as Claude Code's command hooks:
// the event is sent as JSON on stdin; exit code 2 blocks (stderr goes back to the model); other non-zero codes are warnings.
import { spawn } from 'node:child_process';
import type { Hooks } from './config.ts';
import { shellFor } from './platform.ts';

export type HookResult = { blocked: boolean; message: string; context: string };

export async function runHooks(hooks: Hooks | undefined, event: keyof Hooks, payload: any, toolName?: string, cwd = process.cwd()): Promise<HookResult> {
  const defs = (hooks?.[event] ?? []).filter((h) => {
    if (!h.matcher || h.matcher === '*' || !toolName) return true;
    try {
      return new RegExp(`^(?:${h.matcher})$`).test(toolName);
    } catch {
      return h.matcher === toolName;
    }
  });
  const res: HookResult = { blocked: false, message: '', context: '' };
  for (const h of defs) {
    const r = await runOne(h.command, { hook_event_name: event, cwd, ...payload }, (h.timeout ?? 60) * 1000, cwd);
    if (r.code === 2) {
      res.blocked = true;
      res.message += (r.stderr || r.stdout || `Blocked by hook: ${h.command}`).trim() + '\n';
    } else if (r.code === 0 && r.stdout.trim()) {
      // JSON output may say {"decision":"block","reason":...}; plain text is extra context
      let j: any;
      try {
        j = JSON.parse(r.stdout);
      } catch {}
      if (j?.decision === 'block') {
        res.blocked = true;
        res.message += (j.reason ?? 'Blocked by hook') + '\n';
      } else if (j?.additionalContext || j?.hookSpecificOutput?.additionalContext) {
        res.context += (j.additionalContext ?? j.hookSpecificOutput.additionalContext) + '\n';
      } else if (!j) res.context += r.stdout.trim() + '\n';
    } else if (r.code !== 0) {
      process.stderr.write(`hook "${h.command}" exited ${r.code}: ${r.stderr.trim().slice(0, 300)}\n`);
    }
  }
  res.message = res.message.trim();
  res.context = res.context.trim();
  return res;
}

function runOne(command: string, input: any, timeout: number, cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const sh = shellFor(command);
    let p: ReturnType<typeof spawn>;
    try {
      p = spawn(sh.file, sh.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CRUZ_PROJECT_DIR: cwd }, windowsHide: true });
    } catch (e: any) {
      return resolve({ code: 1, stdout: '', stderr: String(e?.message ?? e) });
    }
    let stdout = '';
    let stderr = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout!.on('data', (d) => (stdout += d));
    p.stderr!.on('data', (d) => (stderr += d));
    p.on('error', (e) => resolve({ code: 1, stdout: '', stderr: e.message }));
    p.on('close', (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    p.stdin!.on('error', () => {});
    p.stdin!.end(JSON.stringify(input));
  });
}
