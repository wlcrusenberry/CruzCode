// TodoWrite, Task (subagents), AskUserQuestion, ExitPlanMode, Skill.
import fs from 'node:fs';
import path from 'node:path';
import { obj, ToolError } from './types.ts';
import type { Tool, Todo } from './types.ts';
import { color, println, choose, canAsk, ask, renderMarkdown, emit, guiMode } from '../ui.ts';
import { loadGlobalConfig } from '../config.ts';
import { listSkills, loadSkillText } from '../skillstore.ts';
import { isProjectFile, trustedSkills } from '../trust.ts';
import { listingText } from '../skillformat.ts';

export function renderTodos(todos: Todo[]) {
  if (guiMode()) return emit({ type: 'todos', todos });
  if (!todos.length) return;
  for (const t of todos) {
    const mark = t.status === 'completed' ? color.green('☑') : t.status === 'in_progress' ? color.orange('◐') : color.gray('☐');
    const text = t.status === 'completed' ? color.gray(t.content) : t.status === 'in_progress' ? color.bold(t.content) : t.content;
    println(`    ${mark} ${text}`);
  }
}

export const TodoWrite: Tool = {
  name: 'TodoWrite',
  description:
    'Keep a task list for work with several steps; the user sees it. Send the whole list each time. Exactly one item should be in_progress while you work. ' +
    'Mark items completed as soon as they are done. Skip it for simple one-step requests.',
  parameters: obj(
    {
      todos: {
        type: 'array',
        items: obj({ content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, ['content', 'status']),
      },
    },
    ['todos'],
  ),
  readOnly: true,
  summarize: (i) => `${i.todos?.filter((t: Todo) => t.status === 'completed').length ?? 0}/${i.todos?.length ?? 0} done`,
  async run(i, ctx) {
    if (!Array.isArray(i.todos)) throw new ToolError('todos must be an array.');
    ctx.state.todos = i.todos.map((t: any) => ({ content: String(t.content ?? ''), status: ['pending', 'in_progress', 'completed'].includes(t.status) ? t.status : 'pending' }));
    if (!ctx.quiet) renderTodos(ctx.state.todos);
    const left = ctx.state.todos.filter((t) => t.status !== 'completed').length;
    return `Task list updated (${left} not done). Keep working through it.`;
  },
};

export const Task: Tool = {
  name: 'Task',
  description:
    'Hand a self-contained task to a subagent with a fresh context, and get back its final report. Good for broad searches ("where is X handled?") or ' +
    'research that would fill your context with file contents. subagent_type "explore" is read-only and fast; "general-purpose" can also edit and run commands. ' +
    'Write a complete prompt: the subagent sees none of this conversation. Several Task calls in one reply run one after another.',
  parameters: obj(
    {
      description: { type: 'string', description: '3-5 word summary' },
      prompt: { type: 'string', description: 'The full task, with every detail the subagent needs and what to report back' },
      subagent_type: { type: 'string', enum: ['explore', 'general-purpose'] },
    },
    ['description', 'prompt'],
  ),
  readOnly: true, // the subagent asks for permission itself for anything that writes
  summarize: (i) => `${i.subagent_type ?? 'general-purpose'}: ${i.description ?? ''}`,
  async run(i, ctx) {
    if (ctx.isSub) throw new ToolError('Subagents cannot start subagents.');
    return ctx.runSubagent(String(i.prompt ?? ''), i.subagent_type === 'explore' ? 'explore' : 'general-purpose', String(i.description ?? 'task'));
  },
};

export const AskUserQuestion: Tool = {
  name: 'AskUserQuestion',
  description: 'Ask the user a question when you truly cannot proceed without their decision. Give 2-4 short options; they can also type their own answer.',
  parameters: obj({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question']),
  readOnly: true,
  summarize: (i) => i.question,
  async run(i, ctx) {
    if (!canAsk()) return 'The user is not available to answer. Make the most reasonable choice, and say which one you made.';
    // Auto-approve: the user may have walked away and expects the work to go on without waiting for them
    if (ctx.mode() === 'yolo')
      return 'Auto-approve is on: the user may be away and asked you not to wait for answers. Make the most reasonable choice yourself, keep going, and list the choices you made in your final summary.';
    const opts: string[] = Array.isArray(i.options) ? i.options.map(String).slice(0, 6) : [];
    if (!opts.length) {
      const a = await ask(`${color.cyan('?')} ${i.question}\n${color.cyan('›')} `);
      return a ? `The user answered: ${a}` : 'The user gave no answer.';
    }
    const k = await choose(`${color.cyan('?')} ${color.bold(i.question)}`, [...opts, 'Type something else']);
    if (k === opts.length) {
      const a = await ask(color.cyan('› '));
      return `The user answered: ${a}`;
    }
    return `The user chose: ${opts[k]}`;
  },
};

export const ExitPlanMode: Tool = {
  name: 'ExitPlanMode',
  description: 'In plan mode, present your finished plan (markdown) to the user for approval. Only call this once you have researched enough to give a concrete plan.',
  parameters: obj({ plan: { type: 'string' } }, ['plan']),
  readOnly: true,
  summarize: () => '',
  async run(i, ctx) {
    if (guiMode()) emit({ type: 'plan', text: String(i.plan ?? '') });
    else println('\n' + color.bold('Plan') + '\n' + renderMarkdown(String(i.plan ?? '')) + '\n');
    if (!canAsk()) {
      ctx.setMode('default');
      return 'Plan recorded. Proceed with it.';
    }
    const k = await choose('Proceed with this plan?', ['Yes, and accept edits automatically', 'Yes, and ask before each edit', 'No, keep planning']);
    if (k === 2) {
      const why = await ask(color.gray('What should change? ') );
      return `The user did not approve the plan. Stay in plan mode and revise it.${why ? ` Their feedback: ${why}` : ''}`;
    }
    ctx.setMode(k === 0 ? 'acceptEdits' : 'default');
    return 'The user approved the plan. Plan mode is off: carry it out now, keeping a TodoWrite list.';
  },
};

// ---------- skills: folders with a SKILL.md, as in Claude Code ----------

export type SkillInfo = {
  name: string;
  description: string;
  file: string;
  whenToUse?: string;
  argumentHint?: string;
  argNames?: string[];
  modelInvocable?: boolean;
  userInvocable?: boolean;
  allowedTools?: string[];
  /** From a project folder the user hasn't trusted: its !`command` lines don't run. */
  noShell?: boolean;
  fork?: boolean;
};

/** Skills CruzCode can use from this folder (built-in, yours, your Claude skills, the project's), minus the ones
 *  turned off in Settings. With no folder (Chat mode), built-in skills are left out: they are about projects on disk. */
export function discoverSkills(cwd: string | null, o: { includeBuiltIn?: boolean } = {}): SkillInfo[] {
  const disabled = loadGlobalConfig()?.disabledSkills ?? [];
  // a project's own skills are instructions only, until the user trusts the folder (trust.ts)
  const agreed = cwd ? trustedSkills(cwd) : null;
  const off = (file: string) => !!cwd && isProjectFile(cwd, file) && !agreed!.has(file);
  return listSkills(cwd, disabled)
    .filter((s) => s.enabled && (cwd || o.includeBuiltIn || s.source !== 'built-in'))
    .map((s) => ({
      name: s.name,
      description: s.description,
      file: s.file,
      whenToUse: s.whenToUse,
      argumentHint: s.argumentHint,
      argNames: s.argNames,
      modelInvocable: s.modelInvocable,
      userInvocable: s.userInvocable,
      allowedTools: off(s.file) ? [] : s.allowedTools,
      noShell: off(s.file),
      fork: s.fork,
    }));
}

/** Skills the model may pick by itself (disable-model-invocation: true ones only run when you type /name). */
export const modelSkills = (skills: SkillInfo[]) => skills.filter((s) => s.modelInvocable !== false);

export function makeSkillTool(all: SkillInfo[]): Tool {
  const skills = modelSkills(all);
  return {
    name: 'Skill',
    description:
      'Load a skill: instructions (and often scripts and reference files) for a kind of task. When a task matches a listed skill, call this first, then follow what it says. Pass args when the skill takes arguments. Skills: ' +
      skills.map((s) => `"${s.name}"${s.argumentHint ? ` ${s.argumentHint}` : ''} (${listingText({ description: s.description, whenToUse: s.whenToUse })})`).join('; '),
    parameters: obj({ name: { type: 'string' }, args: { type: 'string', description: 'Arguments for the skill, if it takes any' } }, ['name']),
    readOnly: true,
    summarize: (i) => [i.name, i.args].filter(Boolean).join(' '),
    async run(i, ctx) {
      const want = String(i.name ?? '').replace(/^\//, '');
      const s = skills.find((k) => k.name === want) ?? skills.find((k) => k.name === want.replace(/^[\w.-]+:/, '') || k.name.toLowerCase() === want.toLowerCase());
      if (!s) throw new ToolError(`No skill "${i.name}". Available: ${skills.map((k) => k.name).join(', ')}`);
      if (s.allowedTools?.length) ctx.skillAccess?.allow(s.allowedTools);
      let text: string;
      try {
        text = loadSkillText(s, String(i.args ?? ''), { run: s.noShell ? undefined : ctx.skillAccess?.run, sessionId: ctx.skillAccess?.sessionId, projectDir: ctx.skillAccess?.projectDir ?? ctx.cwd });
      } catch (e: any) {
        throw new ToolError(e?.message ?? String(e));
      }
      // context: fork runs the skill in a subagent of its own and returns what it found
      if (s.fork && !ctx.isSub) return ctx.runSubagent(text, 'general-purpose', `skill ${s.name}`);
      return text;
    },
  };
}
