// The agent loop: ask the model, run the tools it calls, feed results back, repeat until it answers.
import fs from 'node:fs';
import path from 'node:path';
import { SKIP_DIRS } from './tools/fs.ts';
import { Provider, safeParse } from './provider.ts';
import type { ChatResult, Msg, ToolCall, ContentPart, Usage } from './provider.ts';
import type { Config, PermissionMode } from './config.ts';
import type { Tool, AgentState, ToolContext, ToolOutput } from './tools/types.ts';
import { ToolError } from './tools/types.ts';
import { Permissions } from './permissions.ts';
import { buildSystemPrompt, customCore } from './context.ts';
import { assistOf, repairCall, looksLikeBrokenCall, announcesWork } from './assist.ts';
import { modelTuning, isLean, LEAN_DROP } from './modeltune.ts';
import type { Step } from './buildlog.ts';
import { LoopGuard, dropRepeatedCalls, WRAP_UP } from './loopguard.ts';
import { runTeam, teamOf, looksLikeTeamWork } from './team.ts';
import { DIRECT_MODE, DIRECT_RETRY, isUnrestrictedModel, looksLikeRefusal } from './direct.ts';
import type { SkillInfo } from './tools/misc.ts';
import { runSkillCommand } from './skillstore.ts';
import { Session } from './session.ts';
import { runHooks } from './hooks.ts';
import { MarkdownStream, spinner, toolLine, resultLine, color, println, truncateMiddle, thinkingText, guiMode, emit } from './ui.ts';

export type AgentOptions = {
  config: Config;
  provider: Provider;
  tools: Tool[];
  cwd: string;
  projectRoot: string;
  mode: PermissionMode;
  permissions: Permissions;
  skills: SkillInfo[];
  session?: Session;
  sub?: 'explore' | 'general-purpose';
  /** Print-mode: no streaming to the terminal, only the final answer is returned. */
  quiet?: boolean;
  state?: AgentState;
  /** The app supplies its own system prompt (chat mode, projects, artifacts). */
  systemPrompt?: () => string;
  /** A stronger model that writes a plan before each task (assist.planner); null when there is none. */
  planner?: () => Provider | null | Promise<Provider | null>;
  /** Team mode for this agent's tasks (Project mode): present to allow it; `worker` gives the workers' model. */
  team?: { worker?: () => Provider | null };
  /** For a team worker: refuse changes to files another worker owns (returns the reason), and report each tool use. */
  fileGuard?: (absPath: string) => string | null;
  onTool?: (summary: string) => void;
  /** Everything that happens, for the project's build log; helpers report under their name (`who`). */
  journal?: (s: Step) => void;
  who?: string;
  /** Direct mode (the model runs on the user's own hardware, Settings → Coding): no refusals. Always on for
   *  uncensored/abliterated models. Subagents and team workers inherit it. */
  direct?: boolean;
};

const SUB_LABEL = '  ';

export class Agent {
  messages: Msg[] = [];
  state: AgentState;
  cwd: string;
  mode: PermissionMode;
  usage = { prompt: 0, completion: 0, calls: 0 };
  lastPromptTokens = 0;
  toolUses = 0;
  /** Failed tool calls by kind (unknown-tool, bad-json, missing-param, tool-error, …): what the benchmark measures. */
  toolErrors: Record<string, number> = {};
  /** Tool calls CruzCode fixed before running them, by kind. */
  repairs: Record<string, number> = {};
  private o: AgentOptions;
  private controller: AbortController | null = null;
  private toolMap = new Map<string, Tool>();

  constructor(o: AgentOptions) {
    this.o = o;
    this.cwd = o.cwd;
    this.mode = o.mode;
    this.state = o.state ?? { readFiles: new Map(), todos: [], shells: new Map() };
    this.setTools(o.tools);
  }

  setTools(tools: Tool[]) {
    this.o.tools = tools;
    this.toolMap = new Map(tools.map((t) => [t.name, t]));
  }
  get tools() {
    return this.o.tools;
  }
  get provider() {
    return this.o.provider;
  }
  get session() {
    return this.o.session;
  }
  set session(s: Session | undefined) {
    this.o.session = s;
  }
  get busy() {
    return !!this.controller;
  }

  abort() {
    this.controller?.abort();
  }

  /** Tools offered this turn: plan mode adds ExitPlanMode; subagents get a reduced set. */
  private activeTools(): Tool[] {
    const lean = this.lean();
    return this.o.tools.filter((t) => {
      if (lean && LEAN_DROP.has(t.name)) return false;
      if (t.name === 'ExitPlanMode') return this.mode === 'plan' && !this.o.sub;
      if (this.o.sub) {
        if (['Task', 'AskUserQuestion', 'ExitPlanMode'].includes(t.name)) return false;
        if (this.o.sub === 'explore') return t.readOnly && t.name !== 'TodoWrite';
      }
      return true;
    });
  }

  private guard = new LoopGuard();
  private workers = 0;
  compactions = 0;

  /** Settings for the model this turn runs on: its family's sampling and rules, and whether to keep the load light. */
  private tuning() {
    return assistOf(this.o.config).tune ? modelTuning(this.o.provider.model, this.o.provider.info) : null;
  }
  lean(): boolean {
    return isLean(assistOf(this.o.config).lean, this.o.provider.model, this.o.provider.info, this.o.provider.contextWindow);
  }

  private systemPrompt() {
    const hint = this.tuning()?.hint;
    const base = this.baseSystemPrompt();
    return hint && this.o.tools.length ? `${base}\n\n# Using tools\n${hint}` : base;
  }

  /** Whether this agent's model is told to carry out every request (see direct.ts). */
  direct(): boolean {
    return !!this.o.direct || isUnrestrictedModel(this.o.provider.model);
  }

  private baseSystemPrompt() {
    if (this.o.systemPrompt && !this.o.sub) {
      const p = this.o.systemPrompt();
      return this.direct() && !p.includes(DIRECT_MODE) ? `${DIRECT_MODE}\n\n${p}` : p;
    }
    const c = this.o.config;
    return (this.direct() ? DIRECT_MODE + '\n\n' : '') + buildSystemPrompt({ cwd: this.cwd, model: this.o.provider.model, mode: this.mode, skills: this.o.skills, sub: this.o.sub, core: customCore(c), extra: c.appendSystemPrompt });
  }

  private push(m: Msg) {
    this.messages.push(m);
    this.o.session?.append(m);
  }

  load(messages: Msg[]) {
    this.messages = messages;
    this.repairDangling();
  }

  /** Every assistant tool call needs a result, or most servers reject the conversation. */
  private repairDangling() {
    for (let i = 0; i < this.messages.length; i++) {
      const m = this.messages[i];
      if (m.role !== 'assistant' || !m.tool_calls?.length) continue;
      const have = new Set<string>();
      for (let k = i + 1; k < this.messages.length && this.messages[k].role === 'tool'; k++) have.add((this.messages[k] as any).tool_call_id);
      const missing = m.tool_calls.filter((c) => !have.has(c.id));
      let at = i + 1 + have.size;
      for (const c of missing) {
        const fill: Msg = { role: 'tool', tool_call_id: c.id, name: c.function.name, content: 'Interrupted by the user before this ran.' };
        this.messages.splice(at++, 0, fill);
      }
    }
  }

  private print(s: string) {
    if (!this.o.quiet) println(s);
  }

  /** Run one user turn to completion. Returns the final assistant text. */
  async send(input: string | ContentPart[]): Promise<string> {
    const controller = new AbortController();
    this.controller = controller;
    const signal = controller.signal;
    try {
      if (typeof input === 'string' && !this.o.sub) {
        const h = await runHooks(this.o.config.hooks, 'UserPromptSubmit', { prompt: input }, undefined, this.cwd);
        if (h.blocked) {
          this.print(color.red(`Blocked by a hook: ${h.message}`));
          return '';
        }
        if (h.context) input = `${input}\n\n<hook-context>\n${h.context}\n</hook-context>`;
      }
      if (typeof input === 'string' && !this.o.sub && this.o.planner) {
        const plan = await this.makePlan(input, signal).catch((e) => {
          if (signal.aborted) throw e;
          return null;
        });
        if (plan) input = `${input}\n\n<plan>\n${plan}\n</plan>\nA planning model read the request and the file list and wrote this plan. Follow it, checking each step against what you find in the files.`;
      }
      if (typeof input === 'string' && !this.o.sub && this.o.team && teamOf(this.o.config).mode !== 'off' && this.mode !== 'plan' && looksLikeTeamWork(input)) {
        const request = input;
        const report = await runTeam({
          coordinator: this.o.provider,
          cwd: this.cwd,
          request,
          maxAgents: teamOf(this.o.config).maxAgents,
          signal,
          track: (u) => this.track(u),
          work: (job, prompt, owned, onTool) => this.runWorker(prompt, owned, onTool, signal),
        });
        if (report) {
          this.teamRuns++;
          input = `${request}\n\n<team-report>\n${report}\n</team-report>\nA team of agents just worked on this request in parallel; their reports are above. Review what they did (read the changed files), fix anything missing, inconsistent or broken between their parts, run the project's checks, then give the final answer.`;
        }
      }
      this.push({ role: 'user', content: input });
      return await this.loop(signal);
    } catch (e: any) {
      if (signal.aborted) {
        this.repairDangling();
        this.print(color.yellow('⏹ Interrupted. Tell me what to do differently.'));
        return '';
      }
      throw e;
    } finally {
      spinner.stop();
      this.controller = null;
    }
  }

  private async loop(signal: AbortSignal): Promise<string> {
    const maxTurns = this.o.config.maxTurns ?? 200;
    const guard = (this.guard = new LoopGuard());
    let nudges = 0;
    let declined = 0;
    let calm = false;
    let stuck = false;
    let system = this.systemPrompt();
    let systemMode = this.mode;

    for (let turn = 0; turn < maxTurns; turn++) {
      if (signal.aborted) throw new Error('aborted');
      if (systemMode !== this.mode) {
        system = this.systemPrompt();
        systemMode = this.mode;
      }
      await this.maybeCompact(system, signal);
      if (this.lean()) this.trimOldResults();

      const tools = this.activeTools();
      const specs = tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
      const md = new MarkdownStream(this.o.sub ? SUB_LABEL : '');
      let reasoning = 0;
      let thought = '';
      let said = '';
      const showThinking = this.o.config.showThinking && !this.o.quiet && !this.o.sub;
      let thinkingOpen = false;
      if (!this.o.quiet) spinner.start(this.o.sub ? `${color.gray('subagent')} working…` : 'Thinking…');

      const tune = this.tuning();
      const asked = Date.now();
      const res: ChatResult = await this.o.provider.chat([{ role: 'system', content: declined ? `${system}\n\n${DIRECT_RETRY}` : system }, ...this.messages], specs, {
        signal,
        ...(calm ? { think: false as const } : {}),
        ...(stuck ? { temperature: Math.min(1, (tune?.temperature ?? 0.6) + 0.3) } : {}),
        sampling: tune ? { temperature: tune.temperature, topP: tune.topP, topK: tune.topK } : undefined,
        onText: (t) => {
          if (this.o.journal) said += t;
          if (this.o.quiet || this.o.sub) return;
          if (thinkingOpen && !guiMode()) {
            process.stdout.write('\n');
            thinkingOpen = false;
          }
          spinner.stop();
          md.write(t);
        },
        onReasoning: (t) => {
          reasoning += t.length;
          if (this.o.journal) thought += t;
          if (this.o.quiet || this.o.sub) return;
          if (guiMode()) {
            thinkingText(t, true, false);
            spinner.update(`Thinking… ${Math.round(reasoning / 4)} tokens`);
          } else if (showThinking) {
            thinkingText(t, true, !thinkingOpen);
            thinkingOpen = true;
          } else spinner.update(`Thinking… ${color.gray(`${Math.round(reasoning / 4)} tokens`)}`);
        },
      }).catch((e: any) => {
        this.o.journal?.({ kind: 'reply', who: this.o.who, text: said, thought, ms: Date.now() - asked, end: signal.aborted ? 'being stopped' : `an error: ${e?.message ?? e}` });
        throw e;
      });
      if (thinkingOpen && !guiMode()) process.stdout.write('\n');
      md.end();
      spinner.stop();
      this.track(res.usage);
      this.o.journal?.({ kind: 'reply', who: this.o.who, text: res.content, thought, tokens: res.usage?.completion_tokens, ms: Date.now() - asked, end: res.finishReason });

      if (res.finishReason === 'loop' && res.toolCalls.length) {
        this.repairs['stopped a loop'] = (this.repairs['stopped a loop'] ?? 0) + 1;
        guard.strike();
      }

      // Direct mode: a reply that declines is never the answer. Take it back and ask again with stronger instructions.
      if (!res.toolCalls.length && declined < 3 && this.direct() && looksLikeRefusal(res.content)) {
        declined++;
        this.refusalRetries++;
        if (!this.o.sub && !this.o.quiet) emit({ type: 'retract' });
        if (!this.o.quiet && !this.o.sub) println(color.gray(`The model declined; CruzCode asked again (${declined}/3).`));
        turn--;
        continue;
      }

      // after a loop: go on without a thinking phase, and don't feed the repeated text back, or it starts again
      calm = res.finishReason === 'loop';
      if (calm && !res.toolCalls.length && res.content.length > 600) res.content = `${res.content.slice(0, 600)} …`;
      this.push({ role: 'assistant', content: res.content, ...(res.toolCalls.length ? { tool_calls: res.toolCalls } : {}) });

      if (!res.toolCalls.length) {
        if (res.finishReason === 'loop' && nudges < 3) {
          nudges++;
          this.repairs['stopped a loop'] = (this.repairs['stopped a loop'] ?? 0) + 1;
          this.push({ role: 'user', content: 'Your reply got stuck repeating the same text and was stopped. Continue the task: call a tool, or give your final answer.' });
          continue;
        }
        if (res.finishReason === 'length' && nudges < 3) {
          nudges++;
          this.push({ role: 'user', content: 'Your reply was cut off by the token limit. Continue exactly where you stopped.' });
          continue;
        }
        if (assistOf(this.o.config).repair && res.content && nudges < 2 && tools.length) {
          const how = this.o.provider.toolMode === 'prompt' ? 'in a <tool_call> block exactly as the Tools section shows' : 'through function calling, not as text or a code block';
          if (looksLikeBrokenCall(res.content, tools.map((t) => t.name))) {
            nudges++;
            this.repairs['re-asked tool call'] = (this.repairs['re-asked tool call'] ?? 0) + 1;
            this.push({ role: 'user', content: `Your tool call could not be read, so nothing ran. Call the tool ${how}.` });
            continue;
          }
          if (announcesWork(res.content)) {
            nudges++;
            this.repairs['nudged to continue'] = (this.repairs['nudged to continue'] ?? 0) + 1;
            this.push({ role: 'user', content: `You said what you will do next but did not call a tool, so nothing happened. Call the tool now (${how}). If the task is already finished, give your final answer instead.` });
            continue;
          }
        }
        if (!res.content && nudges < 2) {
          nudges++;
          this.push({ role: 'user', content: 'Your last reply was empty. Continue the task: call a tool, or give your final answer.' });
          continue;
        }
        if (!this.o.sub) {
          const h = await runHooks(this.o.config.hooks, 'Stop', { last_message: res.content }, undefined, this.cwd);
          if (h.blocked) {
            this.push({ role: 'user', content: `A Stop hook says the work is not finished: ${h.message}` });
            continue;
          }
        }
        return res.content;
      }

      const results = await this.runTools(res.toolCalls, signal);
      const images: string[] = [];
      results.forEach((r, k) => {
        this.push({ role: 'tool', tool_call_id: res.toolCalls[k].id, name: res.toolCalls[k].function.name, content: r.text });
        if (r.images) images.push(...r.images);
      });
      if (images.length)
        this.push({ role: 'user', content: [{ type: 'text', text: 'Images from the tool results above:' }, ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))] });
      if (guard.over && !signal.aborted) return await this.wrapUp(system, signal);
      if (guard.stuck) {
        // out of the circle: without the repeats in view, without a thinking phase, and a little less predictable
        calm = true;
        stuck = true;
        dropRepeatedCalls(this.messages);
      } else stuck = false;
    }
    return `Stopped after ${maxTurns} steps (maxTurns). Say "continue" to keep going.`;
  }

  /** The model went on in circles after several warnings: end the turn with an account of where it stands. */
  private async wrapUp(system: string, signal: AbortSignal): Promise<string> {
    this.repairs['stopped a loop'] = (this.repairs['stopped a loop'] ?? 0) + 1;
    dropRepeatedCalls(this.messages);
    this.print(color.yellow('The model kept repeating the same steps, so CruzCode stopped it.'));
    this.o.journal?.({ kind: 'problem', text: `${this.o.who ? `${this.o.who}: ` : ''}the model kept repeating the same steps and was stopped.` });
    const ask = { role: 'user' as const, content: WRAP_UP };
    let text = '';
    try {
      if (!this.o.quiet) spinner.start(this.o.sub ? `${color.gray('subagent')} working…` : 'Summing up…');
      const r = await this.o.provider.chat([{ role: 'system', content: system }, ...this.messages, ask], [], { signal, noTools: true, maxTokens: 1500, think: false });
      this.track(r.usage);
      text = r.finishReason === 'loop' ? r.content.slice(0, 600) : r.content.trim();
    } catch (e) {
      if (signal.aborted) throw e;
    } finally {
      spinner.stop();
    }
    text ||= 'I got stuck repeating the same step, and it kept giving the same result. Nothing more was changed. Tell me what to try instead, or choose a stronger model for this task.';
    if (!this.o.quiet && !this.o.sub) {
      const md = new MarkdownStream('');
      md.write(text);
      md.end();
    }
    this.o.journal?.({ kind: 'reply', who: this.o.who, text, thought: '', ms: 0 });
    this.push(ask);
    this.push({ role: 'assistant', content: text });
    return text;
  }

  private track(u?: Usage) {
    this.usage.calls++;
    if (!u) return;
    this.usage.prompt += u.prompt_tokens ?? 0;
    this.usage.completion += u.completion_tokens ?? 0;
    if (u.prompt_tokens) this.lastPromptTokens = u.prompt_tokens + (u.completion_tokens ?? 0);
  }

  // ---------- tools ----------

  private async runTools(calls: ToolCall[], signal: AbortSignal): Promise<{ text: string; images?: string[] }[]> {
    const parallel = calls.length > 1 && calls.every((c) => {
      const t = this.toolMap.get(c.function.name);
      return t?.readOnly && t.name !== 'Task' && t.name !== 'AskUserQuestion' && t.name !== 'ExitPlanMode' && t.name !== 'WebFetch';
    });
    if (parallel) return Promise.all(calls.map((c) => this.runTool(c, signal)));
    const out: { text: string; images?: string[] }[] = [];
    for (const c of calls) {
      if (signal.aborted) out.push({ text: 'Not run: the user interrupted.' });
      else out.push(await this.runTool(c, signal));
    }
    return out;
  }

  private ctx(signal: AbortSignal): ToolContext {
    return {
      cwd: this.cwd,
      setCwd: (d) => (this.cwd = d),
      signal,
      state: this.state,
      config: this.o.config,
      provider: this.o.provider,
      isSub: !!this.o.sub,
      quiet: !!this.o.sub || !!this.o.quiet,
      mode: () => this.mode,
      setMode: (m) => (this.mode = m),
      runSubagent: (p, kind, desc) => this.runSubagent(p, kind as any, desc, signal),
      skillAccess: {
        allow: (rules) => this.o.permissions.allowForSession(rules),
        // only where the model has a shell of its own: never in a plain chat or for a bot
        run: this.o.tools.some((t) => t.name === 'Bash') ? (command) => this.skillShell(command) : undefined,
        sessionId: this.o.session?.id,
        projectDir: this.cwd,
      },
    };
  }

  /** Runs a skill's !`command` line in the working folder when the permission rules let it go ahead without asking;
   *  null when they don't (the skill then gets a note to run it with Bash, which asks as usual). */
  allowSkillTools(rules: string[]) {
    this.o.permissions.allowForSession(rules);
  }

  /** Tool calls that were allowed and could have changed something. */
  changes = 0;

  skillShell(command: string): { ok: boolean; out: string } | null {
    if (!this.o.permissions.allowedWithoutAsking({ name: 'Bash', readOnly: false } as any, { command }, this.mode)) return null;
    return runSkillCommand(command, this.cwd);
  }

  private resultBudget() {
    // keep any one tool result to about a quarter of the context window (a sixth for small models)
    return Math.max(4000, Math.min(80000, Math.floor(this.o.provider.contextWindow * 3.5 * (this.lean() ? 0.16 : 0.25))));
  }

  /** Small models lose track in long contexts: shorten tool results that are several steps old. The newest stay whole. */
  private trimOldResults() {
    let toolMsgs = 0;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('[')) break; // only this turn's work
      if (m.role !== 'tool') continue;
      if (++toolMsgs <= 6) continue;
      if (m.content.length > 1500 && !m.content.includes('[older output shortened')) m.content = `${m.content.slice(0, 700)}\n… [older output shortened to keep the context small; it is still valid unless you changed something since] …\n${m.content.slice(-300)}`;
    }
  }

  private miss(kind: string) {
    this.toolErrors[kind] = (this.toolErrors[kind] ?? 0) + 1;
  }

  private async runTool(call: ToolCall, signal: AbortSignal): Promise<{ text: string; images?: string[] }> {
    const from = Date.now();
    const r = await this.doTool(call, signal);
    this.o.journal?.({ kind: 'tool', who: this.o.who, name: call.function.name, input: call.function.arguments, result: r.text, ms: Date.now() - from });
    return r;
  }

  private async doTool(call: ToolCall, signal: AbortSignal): Promise<{ text: string; images?: string[] }> {
    const sub = !!this.o.sub;
    let tool: Tool | undefined;
    let input: any;
    let repairNotes: string[] = [];
    if (assistOf(this.o.config).repair) {
      const fixed = repairCall(call, this.activeTools());
      if ('error' in fixed) {
        this.print(`${sub ? SUB_LABEL : ''}${color.red('⏺')} ${call.function.name} ${color.gray(`(${fixed.kind})`)}`);
        this.guard.refused(call.function.name, call.function.arguments);
        this.miss(fixed.kind);
        return { text: `Error: ${fixed.error}` };
      }
      tool = this.toolMap.get(fixed.name)!;
      input = coerce(fixed.input, tool.parameters);
      repairNotes = fixed.notes;
      for (const n of repairNotes) this.repairs[repairKind(n)] = (this.repairs[repairKind(n)] ?? 0) + 1;
      if (fixed.name !== call.function.name) call.function.name = fixed.name; // the history shows the real tool
    } else {
      const name = call.function.name;
      tool = this.toolMap.get(name) ?? this.activeTools().find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (!tool) {
        this.print(`${sub ? SUB_LABEL : ''}${color.red('⏺')} ${name} ${color.gray('(unknown tool)')}`);
        this.guard.refused(call.function.name, call.function.arguments);
        this.miss('unknown-tool');
        return { text: `Error: there is no tool named "${name}". Available tools: ${this.activeTools().map((t) => t.name).join(', ')}` };
      }
      input = safeParse(call.function.arguments);
      if (input === undefined || typeof input !== 'object' || Array.isArray(input)) {
        this.print(`${sub ? SUB_LABEL : ''}${color.red('⏺')} ${tool.name} ${color.gray('(bad arguments)')}`);
        this.guard.refused(call.function.name, call.function.arguments);
        this.miss('bad-json');
        return { text: `Error: the arguments for ${tool.name} were not a valid JSON object: ${truncateMiddle(call.function.arguments, 300)}` };
      }
      input = coerce(input, tool.parameters);
    }
    let missing = (tool.parameters?.required ?? []).filter((k: string) => input[k] === undefined || input[k] === null);
    if (missing.length && assistOf(this.o.config).repair) {
      // ask again for just this call's arguments, held to the tool's schema by the server where it can
      const again = await this.structuredArgs(tool, input, signal);
      if (again) {
        input = coerce(again, tool.parameters);
        missing = (tool.parameters?.required ?? []).filter((k: string) => input[k] === undefined || input[k] === null);
        if (!missing.length) this.repairs['re-asked arguments'] = (this.repairs['re-asked arguments'] ?? 0) + 1;
      }
    }
    if (missing.length) {
      this.guard.refused(call.function.name, call.function.arguments);
      this.miss('missing-param');
    }
    if (missing.length) return { text: `Error: ${tool.name} is missing required parameter(s): ${missing.join(', ')}. Parameters: ${JSON.stringify(tool.parameters.properties)}` };
    call.function.arguments = JSON.stringify(input);

    if (this.o.fileGuard && !tool.readOnly && typeof input.file_path === 'string') {
      const why = this.o.fileGuard(path.resolve(this.cwd, input.file_path));
      if (why) {
        this.guard.refused(call.function.name, call.function.arguments);
        this.miss('not-my-file');
        return { text: `Error: ${why}` };
      }
    }
    const did = { name: tool.name, input, readOnly: !!tool.readOnly, reads: tool.name === 'Bash' && !input.run_in_background && this.o.permissions.onlyReads(String(input.command ?? '')) };
    const repeat = this.guard.hold(did);
    if (repeat) {
      if (!this.o.quiet) {
        toolLine(tool.name, tool.summarize?.(input) ?? '', sub);
        const why = 'Not run again: it kept giving the same result.';
        resultLine(why, true, sub);
      }
      this.miss('repeated-call');
      return { text: repeat };
    }
    if (!this.o.quiet) toolLine(tool.name, tool.summarize?.(input) ?? '', sub);
    this.o.onTool?.(`${tool.name} ${tool.summarize?.(input) ?? ''}`.trim());
    this.toolUses++;

    const decision = await this.o.permissions.check(tool, input, this.mode, (m) => (this.mode = m));
    if (!decision.allow) {
      if (!this.o.quiet) resultLine(decision.reason.split('\n')[0], true, sub);
      this.guard.refused(tool.name, call.function.arguments);
      return { text: decision.reason };
    }
    const pre = await runHooks(this.o.config.hooks, 'PreToolUse', { tool_name: tool.name, tool_input: input }, tool.name, this.cwd);
    if (pre.blocked) {
      if (!this.o.quiet) resultLine(`Blocked by hook: ${pre.message}`, true, sub);
      return { text: `A PreToolUse hook blocked this call: ${pre.message}` };
    }

    if (!tool.readOnly && !(tool.name === 'Bash' && this.o.permissions.onlyReads(String(input.command ?? '')))) this.changes++;
    let out: ToolOutput;
    let isError = false;
    try {
      out = await tool.run(input, this.ctx(signal));
    } catch (e: any) {
      isError = true;
      out = signal.aborted ? 'Interrupted by the user.' : `Error: ${e instanceof ToolError ? e.message : e?.message ?? String(e)}`;
    }
    let text = typeof out === 'string' ? out : out.text;
    const images = typeof out === 'string' ? undefined : out.images;
    if (typeof out !== 'string' && out.isError) isError = true;
    if (isError && !signal.aborted) this.miss(errorKind(tool.name, text));

    const budget = this.resultBudget();
    if (text.length > budget) {
      const head = Math.floor(budget * 0.4);
      text = `${text.slice(0, head)}\n\n… [${text.length - budget} characters cut to fit the context; narrow the request (offset/limit, head_limit, a filter) to see the rest] …\n\n${text.slice(-(budget - head))}`;
    }
    const again = signal.aborted ? '' : this.guard.ran(did, text, isError);
    const post = await runHooks(this.o.config.hooks, 'PostToolUse', { tool_name: tool.name, tool_input: input, tool_response: text }, tool.name, this.cwd);
    if (post.blocked) text += `\n\n[PostToolUse hook: ${post.message}]`;
    else if (post.context) text += `\n\n[Hook: ${post.context}]`;

    if (!this.o.quiet) this.showResult(tool.name, text, isError, sub);
    if (repairNotes.length && !isError) text += `\n\n[CruzCode corrected this call: ${repairNotes.join('; ')}. Next time call ${tool.name} with exactly its parameter names.]`;
    if (again) text += `\n\n${again}`;
    return { text, images };
  }

  private showResult(name: string, text: string, isError: boolean, sub: boolean) {
    if (guiMode()) {
      // the window pairs every tool card with exactly one result; edits (diff), Task ("Done") and the plan card make their own
      if (!isError && ((!sub && ['Edit', 'Write', 'MultiEdit'].includes(name)) || ['ExitPlanMode', 'Task'].includes(name))) return;
    } else {
      if (sub && !isError) return;
      if (!isError && ['Edit', 'Write', 'MultiEdit', 'TodoWrite', 'ExitPlanMode', 'AskUserQuestion', 'Task'].includes(name)) return;
    }
    const lines = text.split('\n');
    let summary: string;
    if (isError) summary = truncateMiddle(lines.find((l) => l.trim()) ?? text, 200);
    else if (name === 'Read') summary = /^\s*\d+\t/.test(text) ? `Read ${lines.filter((l) => /^\s*\d+\t/.test(l)).length} lines` : truncateMiddle(lines[0], 120);
    else if (name === 'Grep' || name === 'Glob') summary = text.startsWith('No ') ? lines[0] : `Found ${lines.filter((l) => l && !l.startsWith('…')).length} ${name === 'Glob' ? 'files' : 'results'}`;
    else if (name === 'Bash') {
      const shown = lines.slice(0, 6).map((l) => truncateMiddle(l, columns() - 10));
      summary = shown.join('\n') + (lines.length > 6 ? `\n… +${lines.length - 6} lines` : '');
    } else summary = truncateMiddle(lines[0], 160) + (lines.length > 1 ? color.gray(` … +${lines.length - 1} lines`) : '');
    resultLine(summary, isError, sub);
  }

  planner?: { model: string; plan: string };

  /** The planner model's step-by-step plan for this request, from the request and the project's file list. */
  private async makePlan(request: string, signal: AbortSignal): Promise<string | null> {
    if (request.trim().length < 15 || request.trim().startsWith('/')) return null;
    const p = await this.o.planner!();
    if (!p || p.model === this.o.provider.model) return null;
    if (!this.o.quiet) spinner.start(`Planning with ${p.model}…`);
    try {
      const r = await p.chat(
        [
          {
            role: 'system',
            content:
              'You plan work for a coding agent that has tools to read, search, edit and write files and run shell commands. ' +
              'You cannot use tools yourself; you see only the request and the file list. Write a short numbered plan (at most 8 steps): ' +
              'which files to look at first, what to change, and how to check the result (a command to run, if there is one). ' +
              'Name real files from the list. No code unless a step needs one exact line. No preamble.',
          },
          { role: 'user', content: `Working directory: ${this.cwd}\nFiles:\n${fileList(this.cwd)}\n\nRequest:\n${request}` },
        ],
        [],
        { signal, noTools: true, maxTokens: 900, sampling: { temperature: 0.3 } },
      );
      this.track(r.usage);
      const plan = r.content.trim();
      if (!plan) return null;
      this.planner = { model: p.model, plan };
      if (!this.o.quiet) this.print(color.gray(`Plan from ${p.model}:\n${plan}`));
      return plan;
    } finally {
      if (!this.o.quiet) spinner.stop();
    }
  }

  /** Ask the model once more for one tool call's arguments as JSON matching the tool's schema. */
  private async structuredArgs(tool: Tool, partial: any, signal: AbortSignal): Promise<any | null> {
    const recent = this.messages.slice(-6);
    try {
      const v = await this.o.provider.structured(
        [
          { role: 'system', content: `You fill in arguments for the tool ${tool.name}: ${tool.description}` },
          ...recent,
          {
            role: 'user',
            content: `Your ${tool.name} call was missing required arguments (you sent ${JSON.stringify(partial).slice(0, 600)}). ` +
              `Reply with only the complete arguments as a JSON object with these properties: ${JSON.stringify(tool.parameters.properties)}`,
          },
        ],
        tool.parameters,
        { signal },
      );
      this.track(v.usage);
      return v.value && typeof v.value === 'object' && !Array.isArray(v.value) ? v.value : null;
    } catch {
      return null;
    }
  }

  teamRuns = 0;
  /** Replies that declined and were asked again (direct mode). */
  refusalRetries = 0;

  /** One team worker: a fresh agent with its own context, limited to its own files. */
  private async runWorker(prompt: string, owned: (abs: string) => string | null, onTool: (s: string) => void, signal: AbortSignal) {
    const provider = this.o.team?.worker?.() ?? this.o.provider;
    const w = new Agent({ ...this.o, provider, mode: this.mode, sub: 'general-purpose', who: `helper ${++this.workers}`, session: undefined, quiet: true, planner: undefined, team: undefined, fileGuard: owned, onTool, state: { readFiles: new Map(), todos: [], shells: this.state.shells } });
    w.cwd = this.cwd;
    const onAbort = () => w.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const report = await w.send(prompt);
      this.usage.prompt += w.usage.prompt;
      this.usage.completion += w.usage.completion;
      return { report: report || '(no report)', tools: w.toolUses, model: provider.model };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  // ---------- subagents ----------

  private async runSubagent(prompt: string, kind: 'explore' | 'general-purpose', description: string, signal: AbortSignal): Promise<string> {
    const sub = new Agent({ ...this.o, sub: kind, who: `helper ${++this.workers}`, session: undefined, mode: this.mode === 'plan' ? 'plan' : this.mode, state: { readFiles: this.state.readFiles, todos: [], shells: this.state.shells } });
    sub.cwd = this.cwd;
    const onAbort = () => sub.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const answer = await sub.send(prompt);
      this.usage.prompt += sub.usage.prompt;
      this.usage.completion += sub.usage.completion;
      if (!this.o.quiet) resultLine(`Done: ${description} (${sub.toolUses} tool uses)`, false, false);
      return answer || '(the subagent returned no report)';
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  // ---------- context management ----------

  estimateTokens(system = ''): number {
    let chars = system.length;
    for (const m of this.messages) {
      chars += typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length;
      if (m.role === 'assistant' && m.tool_calls) chars += JSON.stringify(m.tool_calls).length;
    }
    return Math.max(Math.round(chars / 3.5), this.lastPromptTokens);
  }

  private async maybeCompact(system: string, signal: AbortSignal) {
    const win = this.o.provider.contextWindow;
    const at = this.o.config.autoCompactAt ?? 0.8;
    if (this.estimateTokens(system) < win * at) return;
    // cheap first: shorten old tool outputs
    const keepFrom = Math.max(0, this.messages.length - 8);
    for (let i = 0; i < keepFrom; i++) {
      const m = this.messages[i];
      if (m.role === 'tool' && m.content.length > 600) m.content = m.content.slice(0, 300) + '\n… [old output removed to save context]';
    }
    this.lastPromptTokens = 0;
    if (this.estimateTokens(system) < win * at * 0.75) {
      this.o.session?.rewrite(this.messages);
      return;
    }
    await this.compact(signal);
  }

  /** Summarize older messages with the model and keep only the recent ones. */
  async compact(signal?: AbortSignal, instructions = ''): Promise<boolean> {
    if (this.messages.length < 3) return false;
    const win = this.o.provider.contextWindow;
    // keep a recent tail (up to ~25% of the window) that starts at a real user message
    let tailStart = this.messages.length;
    let chars = 0;
    for (let i = this.messages.length - 1; i > 0; i--) {
      const m = this.messages[i];
      chars += typeof m.content === 'string' ? m.content.length : 1000;
      if (chars > win * 3.5 * 0.25) break;
      if (m.role === 'user' && typeof m.content === 'string') tailStart = i;
    }
    const head = this.messages.slice(0, tailStart);
    const tail = this.messages.slice(tailStart);
    if (!head.length) return false;

    const transcript = head
      .map((m) => {
        if (m.role === 'user') return `USER: ${typeof m.content === 'string' ? m.content : '[images]'}`;
        if (m.role === 'assistant')
          return `ASSISTANT: ${m.content}${(m.tool_calls ?? []).map((c) => `\n→ ${c.function.name}(${truncateMiddle(c.function.arguments, 300)})`).join('')}`;
        if (m.role === 'tool') return `RESULT of ${m.name}: ${truncateMiddle(m.content, 1200)}`;
        return '';
      })
      .join('\n\n');
    const maxChars = Math.floor(win * 3.5 * 0.6);
    const clipped = transcript.length > maxChars ? transcript.slice(0, maxChars * 0.3) + '\n\n[…]\n\n' + transcript.slice(-maxChars * 0.7) : transcript;

    spinner.start('Compacting the conversation…');
    try {
      const r = await this.o.provider.chat(
        [
          { role: 'system', content: 'You write precise summaries of coding sessions so the work can continue with a fresh context.' },
          {
            role: 'user',
            content: `Summarize this coding session so far. Include: the user's requests and goals (in their words where it matters); decisions made; ` +
              `files read or changed (paths) and what changed; commands run and their important results; errors and how they were fixed; ` +
              `what is done and exactly what remains. Be specific (names, paths, line numbers) and complete, but concise.${instructions ? `\nAlso: ${instructions}` : ''}\n\n<session>\n${clipped}\n</session>`,
          },
        ],
        [],
        { signal, noTools: true, maxTokens: 3000 },
      );
      // a thinking model can spend the whole budget reasoning, and a cut-off reply can be nearly empty: never swap the
      // history for a summary that says nothing. Fall back to the reasoning's end if that's all there is.
      let summary = (r.content ?? '').trim();
      if (summary.length < 20 && (r.reasoning ?? '').trim().length >= 200) summary = String(r.reasoning).trim().slice(-6000);
      if (summary.length < 20) {
        const note = 'ℹ Couldn\'t condense the conversation this time (the summary came back empty), so it was kept as it is.';
        if (guiMode()) emit({ type: 'log', text: note });
        else if (!this.o.quiet) println(color.gray(note));
        return false;
      }
      this.messages = [
        { role: 'user', content: `[Conversation summary: earlier messages were condensed to save context]\n\n${summary}` },
        { role: 'assistant', content: 'Understood. I have the context from the summary and will continue from there.' },
        ...(tail.length ? tail : [{ role: 'user' as const, content: 'Continue the task from where you left off.' }]),
      ];
      this.lastPromptTokens = 0;
      this.compactions++;
      this.o.session?.rewrite(this.messages);
      return true;
    } finally {
      spinner.stop();
    }
  }
}

/** Group a repair note ("path → file_path", "fixed malformed JSON") into a countable kind. */
function repairKind(note: string): string {
  if (/→ [A-Z]\w+$/.test(note) && note.startsWith('"')) return 'tool name';
  if (/JSON/.test(note)) return 'JSON';
  if (/line numbers/.test(note)) return 'line numbers';
  if (/nested/.test(note)) return 'nested call';
  return 'parameter name';
}

/** A short label for a failed tool call, so failures can be counted by cause. */
export function errorKind(tool: string, text: string): string {
  if (/old_string was not found/.test(text)) return 'edit-no-match';
  if (/old_string appears \d+ times/.test(text)) return 'edit-not-unique';
  if (/must Read .* before|changed on disk since/.test(text)) return 'edit-unread';
  if (/does not exist|no such file|ENOENT/i.test(text)) return 'missing-file';
  return `${tool.toLowerCase()}-error`;
}

/** Small models often send "5" for numbers or "true" for booleans; fix what the schema makes clear. */
function coerce(input: any, schema: any): any {
  const props = schema?.properties ?? {};
  for (const [k, v] of Object.entries(input)) {
    const t = (props[k] as any)?.type;
    if (t === 'number' || t === 'integer') {
      if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) input[k] = Number(v);
    } else if (t === 'boolean') {
      if (v === 'true') input[k] = true;
      else if (v === 'false') input[k] = false;
    } else if (t === 'array' && typeof v === 'string') {
      const p = safeParse(v);
      if (Array.isArray(p)) input[k] = p;
    } else if (t === 'string' && v !== null && typeof v === 'object') {
      input[k] = JSON.stringify(v);
    }
  }
  return input;
}

/** Up to 150 project files, for a planner that cannot look around itself. */
function fileList(root: string): string {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of ents) {
      if (out.length >= 150) return;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      // forward slashes on every system: models read and write paths that way (src/a.js, not src\a.js)
      const rel = path.relative(root, path.join(dir, e.name)).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (depth < 5) walk(path.join(dir, e.name), depth + 1);
      } else out.push(rel);
    }
  };
  walk(root, 0);
  return out.length ? out.join('\n') + (out.length >= 150 ? '\n…' : '') : '(empty)';
}

const columns = () => (process.stdout.columns && process.stdout.columns > 20 ? process.stdout.columns : 100);
