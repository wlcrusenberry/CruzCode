// The agent loop: ask the model, run the tools it calls, feed results back, repeat until it answers.
import { Provider, safeParse } from './provider.ts';
import type { Msg, ToolCall, ContentPart, Usage } from './provider.ts';
import type { Config, PermissionMode } from './config.ts';
import type { Tool, AgentState, ToolContext, ToolOutput } from './tools/types.ts';
import { ToolError } from './tools/types.ts';
import { Permissions } from './permissions.ts';
import { buildSystemPrompt, customCore } from './context.ts';
import type { SkillInfo } from './tools/misc.ts';
import { Session } from './session.ts';
import { runHooks } from './hooks.ts';
import { MarkdownStream, spinner, toolLine, resultLine, color, println, truncateMiddle, thinkingText, guiMode } from './ui.ts';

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
    return this.o.tools.filter((t) => {
      if (t.name === 'ExitPlanMode') return this.mode === 'plan' && !this.o.sub;
      if (this.o.sub) {
        if (['Task', 'AskUserQuestion', 'ExitPlanMode'].includes(t.name)) return false;
        if (this.o.sub === 'explore') return t.readOnly && t.name !== 'TodoWrite';
      }
      return true;
    });
  }

  compactions = 0;

  private systemPrompt() {
    if (this.o.systemPrompt && !this.o.sub) return this.o.systemPrompt();
    const c = this.o.config;
    return buildSystemPrompt({ cwd: this.cwd, model: this.o.provider.model, mode: this.mode, skills: this.o.skills, sub: this.o.sub, core: customCore(c), extra: c.appendSystemPrompt });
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
    let lastSig = '';
    let repeats = 0;
    let nudges = 0;
    let system = this.systemPrompt();
    let systemMode = this.mode;

    for (let turn = 0; turn < maxTurns; turn++) {
      if (signal.aborted) throw new Error('aborted');
      if (systemMode !== this.mode) {
        system = this.systemPrompt();
        systemMode = this.mode;
      }
      await this.maybeCompact(system, signal);

      const tools = this.activeTools();
      const specs = tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
      const md = new MarkdownStream(this.o.sub ? SUB_LABEL : '');
      let reasoning = 0;
      const showThinking = this.o.config.showThinking && !this.o.quiet && !this.o.sub;
      let thinkingOpen = false;
      if (!this.o.quiet) spinner.start(this.o.sub ? `${color.gray('subagent')} working…` : 'Thinking…');

      const res = await this.o.provider.chat([{ role: 'system', content: system }, ...this.messages], specs, {
        signal,
        onText: (t) => {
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
          if (this.o.quiet || this.o.sub) return;
          if (guiMode()) {
            thinkingText(t, true, false);
            spinner.update(`Thinking… ${Math.round(reasoning / 4)} tokens`);
          } else if (showThinking) {
            thinkingText(t, true, !thinkingOpen);
            thinkingOpen = true;
          } else spinner.update(`Thinking… ${color.gray(`${Math.round(reasoning / 4)} tokens`)}`);
        },
      });
      if (thinkingOpen && !guiMode()) process.stdout.write('\n');
      md.end();
      spinner.stop();
      this.track(res.usage);

      // a model that keeps emitting the same calls is stuck: say so in the results
      const sig = JSON.stringify(res.toolCalls.map((c) => [c.function.name, c.function.arguments]));
      repeats = res.toolCalls.length && sig === lastSig ? repeats + 1 : 0;
      lastSig = sig;

      this.push({ role: 'assistant', content: res.content, ...(res.toolCalls.length ? { tool_calls: res.toolCalls } : {}) });

      if (!res.toolCalls.length) {
        if (res.finishReason === 'length' && nudges < 3) {
          nudges++;
          this.push({ role: 'user', content: 'Your reply was cut off by the token limit. Continue exactly where you stopped.' });
          continue;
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
        let content = r.text;
        if (repeats >= 2 && k === results.length - 1)
          content += `\n\n[Note: you have made this exact call ${repeats + 1} times in a row with the same result. Stop repeating it; try a different approach or explain what is blocking you.]`;
        this.push({ role: 'tool', tool_call_id: res.toolCalls[k].id, name: res.toolCalls[k].function.name, content });
        if (r.images) images.push(...r.images);
      });
      if (images.length)
        this.push({ role: 'user', content: [{ type: 'text', text: 'Images from the tool results above:' }, ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))] });
    }
    return `Stopped after ${maxTurns} steps (maxTurns). Say "continue" to keep going.`;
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
    };
  }

  private resultBudget() {
    // keep any one tool result to about a quarter of the context window
    return Math.max(4000, Math.min(80000, Math.floor(this.o.provider.contextWindow * 3.5 * 0.25)));
  }

  private async runTool(call: ToolCall, signal: AbortSignal): Promise<{ text: string; images?: string[] }> {
    const name = call.function.name;
    const tool = this.toolMap.get(name) ?? this.activeTools().find((t) => t.name.toLowerCase() === name.toLowerCase());
    const sub = !!this.o.sub;
    if (!tool) {
      this.print(`${sub ? SUB_LABEL : ''}${color.red('⏺')} ${name} ${color.gray('(unknown tool)')}`);
      return { text: `Error: there is no tool named "${name}". Available tools: ${this.activeTools().map((t) => t.name).join(', ')}` };
    }
    let input = safeParse(call.function.arguments);
    if (input === undefined || typeof input !== 'object' || Array.isArray(input)) {
      this.print(`${sub ? SUB_LABEL : ''}${color.red('⏺')} ${tool.name} ${color.gray('(bad arguments)')}`);
      return { text: `Error: the arguments for ${tool.name} were not a valid JSON object: ${truncateMiddle(call.function.arguments, 300)}` };
    }
    input = coerce(input, tool.parameters);
    const missing = (tool.parameters?.required ?? []).filter((k: string) => input[k] === undefined || input[k] === null);
    if (missing.length) return { text: `Error: ${tool.name} is missing required parameter(s): ${missing.join(', ')}. Parameters: ${JSON.stringify(tool.parameters.properties)}` };

    if (!this.o.quiet) toolLine(tool.name, tool.summarize?.(input) ?? '', sub);
    this.toolUses++;

    const decision = await this.o.permissions.check(tool, input, this.mode, (m) => (this.mode = m));
    if (!decision.allow) {
      if (!this.o.quiet) resultLine(decision.reason.split('\n')[0], true, sub);
      return { text: decision.reason };
    }
    const pre = await runHooks(this.o.config.hooks, 'PreToolUse', { tool_name: tool.name, tool_input: input }, tool.name, this.cwd);
    if (pre.blocked) {
      if (!this.o.quiet) resultLine(`Blocked by hook: ${pre.message}`, true, sub);
      return { text: `A PreToolUse hook blocked this call: ${pre.message}` };
    }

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

    const budget = this.resultBudget();
    if (text.length > budget) {
      const head = Math.floor(budget * 0.4);
      text = `${text.slice(0, head)}\n\n… [${text.length - budget} characters cut to fit the context; narrow the request (offset/limit, head_limit, a filter) to see the rest] …\n\n${text.slice(-(budget - head))}`;
    }
    const post = await runHooks(this.o.config.hooks, 'PostToolUse', { tool_name: tool.name, tool_input: input, tool_response: text }, tool.name, this.cwd);
    if (post.blocked) text += `\n\n[PostToolUse hook: ${post.message}]`;
    else if (post.context) text += `\n\n[Hook: ${post.context}]`;

    if (!this.o.quiet) this.showResult(tool.name, text, isError, sub);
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

  // ---------- subagents ----------

  private async runSubagent(prompt: string, kind: 'explore' | 'general-purpose', description: string, signal: AbortSignal): Promise<string> {
    const sub = new Agent({ ...this.o, sub: kind, session: undefined, mode: this.mode === 'plan' ? 'plan' : this.mode, state: { readFiles: this.state.readFiles, todos: [], shells: this.state.shells } });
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
      this.messages = [
        { role: 'user', content: `[Conversation summary: earlier messages were condensed to save context]\n\n${r.content}` },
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

const columns = () => (process.stdout.columns && process.stdout.columns > 20 ? process.stdout.columns : 100);
