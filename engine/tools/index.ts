import type { Config } from '../config.ts';
import type { Tool } from './types.ts';
import { Read, Write, Edit, MultiEdit, LS, Glob, Grep } from './fs.ts';
import { Bash, BashOutput, KillShell } from './shell.ts';
import { WebFetch, WebSearch } from './web.ts';
import { TodoWrite, Task, AskUserQuestion, ExitPlanMode, makeSkillTool } from './misc.ts';
import type { SkillInfo } from './misc.ts';

export function builtinTools(cfg: Config, skills: SkillInfo[]): Tool[] {
  const tools: Tool[] = [Bash, BashOutput, KillShell, Read, Write, Edit, MultiEdit, Glob, Grep, LS, TodoWrite, Task, AskUserQuestion, ExitPlanMode];
  if (cfg.webFetch !== false) tools.push(WebFetch);
  if (cfg.webSearch !== 'off') tools.push(WebSearch);
  if (skills.length) tools.push(makeSkillTool(skills));
  return tools;
}
