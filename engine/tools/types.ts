import type { Config, PermissionMode } from '../config.ts';
import type { Provider } from '../provider.ts';
import type { ChildProcess } from 'node:child_process';

export type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string };

export type BgShell = {
  id: string;
  command: string;
  proc: ChildProcess;
  output: string;
  readFrom: number;
  exitCode: number | null;
  startedAt: number;
};

export type AgentState = {
  /** absolute path -> mtime when last read; Edit/Write refuse to overwrite files the model hasn't seen */
  readFiles: Map<string, number>;
  todos: Todo[];
  shells: Map<string, BgShell>;
};

export type ToolContext = {
  cwd: string;
  setCwd(dir: string): void;
  signal: AbortSignal;
  state: AgentState;
  config: Config;
  provider: Provider;
  isSub: boolean;
  /** Print nothing to the terminal (print mode and subagents). */
  quiet: boolean;
  mode(): PermissionMode;
  setMode(m: PermissionMode): void;
  runSubagent(prompt: string, kind: string, description: string): Promise<string>;
  /** Skills: grant a skill's allowed-tools, and run its !`command` lines when the permission rules allow them. */
  skillAccess?: { allow(rules: string[]): void; run?: (command: string) => { ok: boolean; out: string } | null; sessionId?: string; projectDir?: string };
};

export type ToolOutput = string | { text: string; images?: string[]; isError?: boolean };

export type Tool = {
  name: string;
  description: string;
  parameters: any;
  /** Safe to run without asking, in plan mode, and in parallel with other read-only calls. */
  readOnly: boolean;
  /** Short text shown after the tool name, e.g. the file path or command. */
  summarize?(input: any): string;
  run(input: any, ctx: ToolContext): Promise<ToolOutput>;
};

export class ToolError extends Error {}

export const obj = (properties: Record<string, any>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
