// Talks to the LLM: the Tiiny Pocket or any OpenAI-compatible /v1/chat/completions server. Nothing else.
//
// Local models vary a lot in how they call tools, so this supports two wire modes and moves between them:
//   native  - the OpenAI `tools` / `tool_calls` fields (needs a server-side chat template with tool support)
//   prompt  - tools described in the system prompt, calls written as <tool_call>{json}</tool_call> in the text
// In "auto" it starts native, falls back to prompt if the server rejects `tools`, and always parses tool calls
// a model writes into its text (a common failure of local chat templates).
import { appendFileSync } from 'node:fs';
import { longFetch } from './longfetch.ts';
import { endpointOf } from './config.ts';
import { ollamaModels, ollamaShow, ollamaBody } from './ollama.ts';
import type { Profile, ToolCallMode } from './config.ts';
import { cloudService, cloudModelList, serviceStopped } from './cloud.ts';
import { repairJson } from './assist.ts';
import { rules } from './admin.ts';

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type Msg =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[]; reasoning?: string }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

export type ToolSpec = { name: string; description: string; parameters: any };
export type Usage = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
export type ChatResult = { content: string; reasoning: string; toolCalls: ToolCall[]; usage?: Usage; finishReason?: string };

export type ChatOptions = {
  signal?: AbortSignal;
  onText?: (t: string) => void;
  onReasoning?: (t: string) => void;
  /** Called when the first byte of the reply arrives. */
  onStart?: () => void;
  maxTokens?: number;
  temperature?: number;
  noTools?: boolean;
  /** false: answer without a thinking phase this once, where the model can (after its thinking ran in circles) */
  think?: false;
  /** Sampling for this model family, used only where neither the call nor the connection sets a value. */
  sampling?: { temperature?: number; topP?: number; topK?: number };
};

export type ModelInfo = {
  id: string;
  /** Running now (Tiiny: on the NPU; Ollama: in memory). */
  loaded?: boolean;
  /** "switch" (can be turned on/off), "always", "none". */
  thinking?: string;
  type?: string;
  contextWindow?: number;
  size?: number;
  params?: string;
  quant?: string;
  family?: string;
  tools?: boolean;
  vision?: boolean;
  owner?: string;
  /** false: the server says this model can't hold a conversation (it makes images, video or speech, or embeddings). */
  chat?: boolean;
  /** An image model that can also start from a picture ("Image Editing"). */
  edits?: boolean;
};

const NOT_CHAT_TYPE = /text-to-(image|video|speech|audio|music)|image-to-(image|video)|video|speech|audio|tts|asr|transcri|diffusion|embed|rerank/i;
const CHAT_TYPE = /-to-text$|^text$|chat|llm|completion|instruct/i;
const NOT_CHAT_NAME = /(^|[\/_:-])(flux\d*(\.\d+)?|sdxl|sd-?3(\.5)?|stable-?diffusion|qwen-image|z-image|hidream|wan-?2(\.\d)?|hunyuan-?video|ltx-?video|cogvideo|minimax-h\d|whisper|kokoro|bark|musicgen|parler|xtts|f5-tts|tts)([\/_:.-]|$)/i;

/** Can this model answer a chat message? Uses what the server reports, then the model's name. */
export function canChat(m: ModelInfo): boolean {
  if (m.chat === false) return false;
  if (m.chat === true) return true;
  if (m.type && CHAT_TYPE.test(m.type)) return true;
  if (m.type && NOT_CHAT_TYPE.test(m.type)) return false;
  return !NOT_CHAT_NAME.test(m.id);
}

/** The server turned the model down because it doesn't do chat (an image or speech model, say). */
export const notChatError = (e: any): boolean => /does not support (chat|completion|generate)|not a chat model|not support(ed)? for chat|only supports (image|video|audio|embedding)/i.test(String(e?.message ?? e));

export class ProviderError extends Error {
  status?: number;
  constructor(msg: string, status?: number) {
    super(msg);
    this.status = status;
  }
}

let idCounter = 0;
export const newCallId = () => `call_${Date.now().toString(36)}_${(idCounter++).toString(36)}`;

export class Provider {
  profile: Profile;
  baseUrl: string;
  deviceUrl?: string;
  model: string;
  toolMode: 'native' | 'prompt';
  private toolModeSetting: ToolCallMode;
  private dropExtras = false;
  private thinkingMode?: string; // from the Tiiny's /v1/models entry: switch | always | none
  info?: ModelInfo;
  get isOllama() {
    return this.profile.type === 'ollama';
  }
  onNotice?: (msg: string) => void;

  constructor(profile: Profile) {
    this.profile = profile;
    const ep = endpointOf(profile);
    this.baseUrl = ep.baseUrl;
    this.deviceUrl = ep.deviceUrl;
    this.model = profile.model || 'auto';
    this.toolModeSetting = profile.toolCallMode ?? 'auto';
    this.toolMode = this.toolModeSetting === 'prompt' ? 'prompt' : 'native';
  }

  get contextWindow() {
    if (this.profile.contextWindow) return this.profile.contextWindow;
    // Ollama allocates memory for the whole window, so default to a sensible size the model supports
    if (this.info?.contextWindow) return this.isOllama ? Math.min(this.info.contextWindow, 32768) : this.info.contextWindow;
    return 32768;
  }
  get supportsVision() {
    return this.profile.vision ?? this.info?.vision ?? false;
  }

  private headers(): Record<string, string> {
    if (this.profile.cloud && rules().noCloud) throw new Error('An admin turned off cloud AI services in this app.');
    const h: Record<string, string> = { 'Content-Type': 'application/json', ...(this.profile.headers ?? {}) };
    if (this.profile.apiKey) h.Authorization = `Bearer ${this.profile.apiKey}`;
    return h;
  }

  /** Some servers repeat the key they refused: it never goes into a message. */
  private noKey(text: string): string {
    for (const k of [this.profile.apiKey, ...Object.values(this.profile.headers ?? {}).map((v) => String(v).replace(/^Bearer /i, ''))]) if (k && k.length > 5) text = text.split(k).join('••••');
    return text;
  }

  private async getJson(url: string, timeoutMs = 10000): Promise<any> {
    const res = await fetch(url, { headers: this.headers(), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      // the server's own words, not just the status
      const body = await res.text().catch(() => '');
      throw new ProviderError(`${explainStatus(res.status, this.noKey(body), !!this.deviceUrl)} (${url})`, res.status);
    }
    return res.json();
  }

  /** Vectors for texts from an embedding model on the same server (Ollama /api/embed, or OpenAI /embeddings). */
  async embed(model: string, input: string[], timeoutMs = 120000): Promise<number[][]> {
    const url = this.isOllama ? `${this.baseUrl}/api/embed` : `${this.baseUrl}/embeddings`;
    const res = await fetch(url, { method: 'POST', headers: this.headers(), body: JSON.stringify({ model, input }), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new ProviderError(`Embeddings from ${model}: ${res.status} ${res.statusText}`, res.status);
    const j: any = await res.json();
    const v = this.isOllama ? j.embeddings : j.data?.map((d: any) => d.embedding);
    if (!Array.isArray(v) || v.length !== input.length || !v.every((x: any) => Array.isArray(x) && x.length)) throw new ProviderError(`Embeddings from ${model}: unexpected reply`);
    return v;
  }

  /** Every model the endpoint offers. On a Tiiny, `loaded` says which are running on the NPU now. */
  async listModels(): Promise<ModelInfo[]> {
    const list = await this.listRaw();
    for (const m of list) m.chat = canChat(m); // settled here, so every picker and Auto agree
    return list;
  }

  /** A request beside chat (pictures). `path` is under /v1, or already starts with it; always this server, never another. */
  send(path: string, o: { body?: unknown; signal?: AbortSignal }): Promise<Response> {
    const url = path.startsWith('/images/') ? this.baseUrl + path : new URL(this.baseUrl).origin + path;
    return longFetch(url, { method: o.body === undefined ? 'GET' : 'POST', headers: this.headers(), body: o.body === undefined ? undefined : JSON.stringify(o.body), signal: o.signal });
  }
  refused(status: number, body: string): ProviderError {
    return new ProviderError(explainStatus(status, this.noKey(body), !!this.deviceUrl), status);
  }

  private async listRaw(): Promise<ModelInfo[]> {
    if (this.isOllama) return ollamaModels(this.baseUrl, this.headers());
    if (this.profile.cloud) {
      const own = await cloudModelList(this.profile.cloud, this.profile.apiKey, AbortSignal.timeout(20000)).catch((e) => {
        throw new ProviderError(this.noKey(String(e.message)), e.status);
      });
      if (own) return own.map((m) => ({ id: m.id, chat: true, tools: true, vision: true }) as ModelInfo);
    }
    const models = new Map<string, ModelInfo>();
    let v1Err: any;
    try {
      const j = await this.getJson(`${this.baseUrl}/models`);
      for (const m of j?.data ?? j?.models ?? []) {
        const id = m.id ?? m.name ?? m.model;
        if (!id) continue;
        const caps: string[] = Array.isArray(m.capabilities) ? m.capabilities.map((c: any) => String(c).toLowerCase()) : [];
        const th = m.thinking;
        models.set(id, {
          id,
          // older TiinyOS: "switch" | "always" | "none"; newer: { supported, toggleable }
          thinking: typeof th === 'string' ? th : th && typeof th === 'object' ? (th.toggleable ? 'switch' : th.supported ? 'always' : 'none') : undefined,
          type: m.type,
          contextWindow: m.context_length ?? m.max_model_len ?? m.context_window ?? m.meta?.n_ctx_train ?? undefined,
          owner: m.owned_by,
          edits: /^image-to-image$/i.test(String(m.type ?? '')) || (Array.isArray(m.supported) && m.supported.some((x: any) => /image editing/i.test(String(x)))) || undefined,
          vision: typeof m.vision === 'boolean' ? m.vision : typeof m.supports_vision === 'boolean' ? m.supports_vision : undefined,
          chat:
            typeof m.supports_chat === 'boolean'
              ? m.supports_chat
              : caps.length && !caps.some((c) => /chat|text|completion|llm|tool/.test(c)) && caps.some((c) => /image|video|audio|speech|embed/.test(c))
                ? false
                : undefined,
        });
      }
    } catch (e) {
      v1Err = e;
    }
    if (this.deviceUrl) {
      try {
        const run = await this.getJson(`${this.deviceUrl}/api/v1/models/running`);
        const running: any[] = run?.instances?.running ?? run?.running ?? [];
        for (const r of running) {
          const id = r.model_id ?? r.id;
          if (!id) continue;
          const cur: ModelInfo = models.get(id) ?? { id };
          cur.loaded = true;
          models.set(id, cur);
        }
      } catch {
        /* the TiinyOS proxy address (openai.api.tiiny) has no device routes; /v1/models is enough */
      }
    }
    if (!models.size && v1Err) throw v1Err;
    return [...models.values()];
  }

  /** Turn model "auto" into a concrete id, preferring a chat model that is already loaded. */
  async resolveModel(): Promise<string> {
    let models: ModelInfo[] = [];
    try {
      models = await this.listModels();
    } catch (e: any) {
      if (this.model !== 'auto') return this.model;
      throw new ProviderError(`Could not list models at ${this.baseUrl}: ${friendly(e)}`);
    }
    if (this.model === 'auto') {
      const pick = models.find((m) => m.loaded && canChat(m)) ?? models.find(canChat);
      if (!pick) throw new ProviderError(models.length ? 'This endpoint has no chat models, only ones that make images, video or speech. Load a chat model on your device first.' : 'The endpoint lists no models. Load a chat model on your device first.');
      this.model = pick.id;
    }
    const info = models.find((m) => m.id === this.model);
    if (!info && models.length) throw new ProviderError(`The model "${this.model}" is not available at this endpoint. Pick one from the model list.`);
    this.info = info;
    this.thinkingMode = info?.thinking;
    if (this.isOllama && info?.tools === false && this.toolModeSetting === 'auto') this.toolMode = 'prompt';
    return this.model;
  }

  /** Details for the current model without listing everything (Ollama: /api/show). */
  async describeModel(): Promise<ModelInfo | undefined> {
    if (this.info?.id === this.model) return this.info;
    if (this.isOllama) {
      try {
        this.info = { id: this.model, ...(await ollamaShow(this.baseUrl, this.headers(), this.model)) };
        if (this.info.tools === false && this.toolModeSetting === 'auto') this.toolMode = 'prompt';
      } catch {}
      return this.info;
    }
    await this.resolveModel().catch(() => {});
    return this.info;
  }

  // ---------- request building ----------

  private wireMessages(messages: Msg[], tools: ToolSpec[]): any[] {
    if (this.toolMode === 'native') {
      return messages.map((m) => {
        if (m.role === 'assistant') {
          const o: any = { role: 'assistant', content: m.content ?? '' };
          if (m.tool_calls?.length) o.tool_calls = m.tool_calls;
          return o;
        }
        if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
        return m;
      });
    }
    // prompt mode: tools in the system prompt, calls and results as plain text turns
    const out: any[] = [];
    for (const m of messages) {
      if (m.role === 'system') {
        out.push({ role: 'system', content: m.content + (tools.length ? '\n\n' + toolPrompt(tools) : '') });
      } else if (m.role === 'assistant') {
        const calls = (m.tool_calls ?? [])
          .map((c) => `<tool_call>\n${JSON.stringify({ name: c.function.name, arguments: safeParse(c.function.arguments) ?? {} })}\n</tool_call>`)
          .join('\n');
        out.push({ role: 'assistant', content: [m.content, calls].filter(Boolean).join('\n') || '(no reply)' });
      } else if (m.role === 'tool') {
        const block = `<tool_response name="${m.name}">\n${m.content}\n</tool_response>`;
        const prev = out[out.length - 1];
        if (prev?.role === 'user' && typeof prev.content === 'string' && prev.content.startsWith('<tool_response'))
          prev.content += '\n' + block;
        else out.push({ role: 'user', content: block });
      } else if (m.role === 'user' && out[out.length - 1]?.role === 'user') {
        // some chat templates require alternating turns
        const prev = out[out.length - 1];
        prev.content = mergeContent(prev.content, m.content);
      } else out.push(m);
    }
    return out;
  }

  private body(messages: Msg[], tools: ToolSpec[], opts: ChatOptions) {
    if (this.isOllama) {
      const th = opts.think === false ? 'off' : (this.profile.thinking ?? 'default');
      const native = this.toolMode === 'native';
      return ollamaBody({
        model: this.model,
        messages: native ? messages : this.wireMessages(messages, tools),
        tools: native ? tools : [],
        numCtx: this.contextWindow,
        temperature: opts.temperature ?? this.profile.temperature ?? opts.sampling?.temperature,
        topP: this.profile.topP ?? opts.sampling?.topP,
        topK: this.profile.topP === undefined && this.profile.temperature === undefined ? opts.sampling?.topK : undefined,
        // a ceiling so a reply that never ends can't run forever; far above any real reply
        maxTokens: opts.maxTokens ?? this.profile.maxTokens ?? 16384,
        think: this.dropExtras || th === 'default' || this.info?.thinking === 'none' ? undefined : th === 'on',
        keepAlive: this.profile.keepAlive,
      });
    }
    const b: any = {
      model: this.model,
      messages: this.wireMessages(messages, tools),
      stream: true,
    };
    const maxTokens = opts.maxTokens ?? this.profile.maxTokens;
    if (maxTokens) b.max_tokens = maxTokens;
    // cloud services: only what the owner set (their newer models reject tuned sampling values)
    const tuned = this.profile.cloud ? undefined : opts.sampling;
    const temp = opts.temperature ?? this.profile.temperature ?? tuned?.temperature;
    if (temp !== undefined) b.temperature = temp;
    const topP = this.profile.topP ?? tuned?.topP;
    if (topP !== undefined) b.top_p = topP;
    if (this.toolMode === 'native' && tools.length) {
      b.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
      b.tool_choice = 'auto';
    }
    if (!this.dropExtras) {
      b.stream_options = { include_usage: true };
      const th = opts.think === false ? 'off' : (this.profile.thinking ?? 'default');
      if (th !== 'default' && !this.profile.cloud) {
        if (this.thinkingMode === 'always') b.reasoning_effort = th === 'on' ? 'medium' : 'low';
        else b.chat_template_kwargs = { enable_thinking: th === 'on' };
      }
    }
    return b;
  }

  // ---------- the call ----------

  async chat(messages: Msg[], tools: ToolSpec[], opts: ChatOptions = {}): Promise<ChatResult> {
    if (this.model === 'auto') await this.resolveModel();
    else if (this.isOllama && this.info?.id !== this.model) await this.describeModel();
    const useTools = opts.noTools ? [] : tools;
    let attempt = 0;
    for (;;) {
      attempt++;
      const res = await this.post(this.body(messages, useTools, opts), opts.signal).catch((e) => e as Error);
      if (res instanceof Error) {
        if (opts.signal?.aborted) throw res;
        if (attempt < 4) {
          await sleep(500 * 2 ** attempt, opts.signal);
          continue;
        }
        throw new ProviderError(`Could not reach ${this.baseUrl}: ${friendly(res)}`);
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const status = res.status;
        if ((status === 400 || status === 422) && !this.dropExtras && !notChatError(text)) {
          this.dropExtras = true; // optional fields (stream_options, thinking switches) some servers refuse
          continue;
        }
        if (this.isOllama && status === 400 && /think/i.test(text) && !this.dropExtras) {
          this.dropExtras = true;
          continue;
        }
        if ((status === 400 || status === 422 || status === 500) && this.toolMode === 'native' && useTools.length && this.toolModeSetting === 'auto' && /tool|function|template/i.test(text + status)) {
          this.toolMode = 'prompt';
          this.onNotice?.('The server refused native tool calling; using prompt-based tool calls instead.');
          continue;
        }
        if ((status === 429 || status >= 500) && attempt < 4) {
          await sleep(1000 * 2 ** attempt, opts.signal);
          continue;
        }
        throw new ProviderError(explainStatus(status, this.noKey(text), !!this.deviceUrl), status);
      }
      return this.readStream(res, useTools, opts);
    }
  }

  /**
   * One reply held to a JSON schema: Ollama's `format`, or `response_format` on OpenAI-compatible servers (json_schema,
   * then json_object, then plain text, as each server allows). The reply is parsed leniently either way.
   */
  async structured(messages: Msg[], schema: any, opts: { signal?: AbortSignal; maxTokens?: number } = {}): Promise<{ value: any; usage?: Usage }> {
    if (this.model === 'auto') await this.resolveModel();
    const maxTokens = opts.maxTokens ?? 2000;
    const plain = messages.map((m) => (m.role === 'tool' ? { role: 'user' as const, content: `Result of ${m.name}:\n${m.content}` } : m.role === 'assistant' ? { role: 'assistant' as const, content: [m.content, ...(m.tool_calls ?? []).map((c) => `${c.function.name}(${c.function.arguments})`)].filter(Boolean).join('\n') || '(no reply)' } : m));
    const send = async (body: any) => {
      const res = await longFetch(this.isOllama ? `${this.baseUrl}/api/chat` : `${this.baseUrl}/chat/completions`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal: opts.signal });
      return res;
    };
    if (this.isOllama) {
      const b = ollamaBody({ model: this.model, messages: plain, tools: [], numCtx: this.contextWindow, temperature: 0, maxTokens, think: this.info?.thinking && this.info.thinking !== 'none' ? false : undefined, keepAlive: this.profile.keepAlive });
      b.stream = false;
      b.format = schema;
      let res = await send(b);
      if (!res.ok && b.think !== undefined) {
        delete b.think;
        res = await send(b);
      }
      if (!res.ok) throw new ProviderError(`HTTP ${res.status} asking for structured output`, res.status);
      const j: any = await res.json();
      return { value: repairJsonLike(j.message?.content ?? ''), usage: { prompt_tokens: j.prompt_eval_count, completion_tokens: j.eval_count } };
    }
    const formats: any[] = [{ type: 'json_schema', json_schema: { name: 'arguments', schema, strict: false } }, { type: 'json_object' }, undefined];
    for (const rf of formats) {
      const b: any = { model: this.model, messages: plain, stream: false, temperature: 0, max_tokens: maxTokens };
      if (rf) b.response_format = rf;
      const res = await send(b);
      if (!res.ok) {
        if ((res.status === 400 || res.status === 422) && rf) continue;
        throw new ProviderError(`HTTP ${res.status} asking for structured output`, res.status);
      }
      const j: any = await res.json();
      return { value: repairJsonLike(j.choices?.[0]?.message?.content ?? ''), usage: j.usage };
    }
    return { value: undefined };
  }

  private post(body: any, signal?: AbortSignal) {
    return longFetch(this.isOllama ? `${this.baseUrl}/api/chat` : `${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal,
    });
  }

  private async readStream(res: Response, tools: ToolSpec[], opts: ChatOptions): Promise<ChatResult> {
    const ctype = res.headers.get('content-type') ?? '';
    const filter = new TagFilter((t) => opts.onText?.(t), (t) => opts.onReasoning?.(t));
    let reasoning = '';
    let usage: Usage | undefined;
    let finishReason: string | undefined;
    const slots = new Map<number, { id: string; name: string; args: string }>();
    let started = false;
    const start = () => {
      if (!started) {
        started = true;
        opts.onStart?.();
      }
    };

    const trace = process.env.CRUZ_STREAM_LOG;
    const watch = new LoopWatch();
    let looped = false;
    const handle = (d: any) => {
      if (trace && d.choices?.[0]) {
        const dl = d.choices[0].delta ?? d.choices[0].message ?? {};
        const t = (dl.reasoning_content ?? dl.reasoning ?? '') + (typeof dl.content === 'string' ? dl.content : '') + (dl.tool_calls ? JSON.stringify(dl.tool_calls) : '');
        if (t) appendFileSync(trace, t);
      }
      if (d.error) throw new ProviderError(`The model server reported an error: ${this.noKey(String(d.error.message ?? JSON.stringify(d.error)))}`);
      if (d.usage) usage = d.usage;
      const ch = d.choices?.[0];
      if (!ch) return;
      if (ch.finish_reason) finishReason = ch.finish_reason;
      const delta = ch.delta ?? ch.message ?? {};
      const r = delta.reasoning_content ?? delta.reasoning;
      if (typeof r === 'string' && r) {
        start();
        reasoning += r;
        opts.onReasoning?.(r);
        if (watch.push(r)) looped = true;
      }
      if (typeof delta.content === 'string' && delta.content) {
        start();
        filter.push(delta.content);
        if (watch.push(delta.content)) looped = true;
      }
      for (const tc of delta.tool_calls ?? []) {
        start();
        const idx = tc.index ?? slots.size;
        const s = slots.get(idx) ?? { id: '', name: '', args: '' };
        if (tc.id) s.id = tc.id;
        if (tc.function?.name) s.name += tc.function.name;
        if (tc.function?.arguments) s.args += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
        slots.set(idx, s);
      }
    };

    // Ollama streams newline-delimited JSON objects in its own shape: adapt each to the OpenAI delta shape
    const ollamaLine = (o: any) => {
      if (o.error) throw new ProviderError(`Ollama reported an error: ${this.noKey(String(o.error))}`);
      const m = o.message ?? {};
      const delta: any = {};
      if (m.thinking) delta.reasoning_content = m.thinking;
      if (m.content) delta.content = m.content;
      if (m.tool_calls?.length)
        delta.tool_calls = m.tool_calls.map((c: any, k: number) => ({ index: slots.size + k, id: newCallId(), function: { name: c.function?.name, arguments: JSON.stringify(c.function?.arguments ?? {}) } }));
      const d: any = { choices: [{ delta, finish_reason: o.done ? (o.done_reason === 'length' ? 'length' : 'stop') : undefined }] };
      if (o.done) d.usage = { prompt_tokens: o.prompt_eval_count, completion_tokens: o.eval_count };
      handle(d);
    };

    if (!ctype.includes('event-stream') && ctype.includes('application/json') && !this.isOllama) {
      handle(await res.json()); // a server that ignored stream:true
    } else {
      // no limit unless the owner set one: a slow local model is still working, and Stop always works
      const idleMs = (this.profile.idleTimeout ?? 0) * 1000;
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let done = false;
      try {
      while (!done) {
        let timer: NodeJS.Timeout | undefined;
        const chunk = idleMs
          ? await Promise.race([
              reader.read(),
              new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new ProviderError(`The model sent nothing for ${idleMs / 1000} seconds, the limit set in this connection's Advanced settings (Wait limit), so CruzCode stopped waiting.`)), idleMs))),
            ]).finally(() => clearTimeout(timer))
          : await reader.read();
        if (chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (this.isOllama) {
            if (!line) continue;
            let o: any;
            try {
              o = JSON.parse(line);
            } catch {
              continue;
            }
            ollamaLine(o);
            if (o.done || looped) done = true;
            if (looped) break;
            continue;
          }
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            done = true;
            break;
          }
          try {
            handle(JSON.parse(data));
          } catch (e) {
            if (e instanceof ProviderError) throw e;
          }
          if (looped) {
            done = true;
            break;
          }
        }
      }
      } finally {
        // on a normal end, a loop, a timeout or an error alike: also ends the request, so the server stops generating
        reader.cancel().catch(() => {});
      }
    }
    filter.flush();

    let toolCalls: ToolCall[] = [...slots.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, s]) => s.name)
      .map(([, s]) => ({ id: s.id || newCallId(), type: 'function', function: { name: s.name.trim(), arguments: s.args || '{}' } }));

    let content = filter.visible;
    reasoning += filter.reasoning;
    const stopped = this.profile.cloud ? serviceStopped(finishReason, cloudService(this.profile.cloud)?.company ?? 'The service') : null;
    if (stopped) {
      this.onNotice?.(stopped);
      if (!content.trim() && !slots.size) throw new ProviderError(stopped);
    }
    if (looped) {
      // the model was stuck repeating itself: the stream was cut, and the repeated tail is dropped
      finishReason = 'loop';
      content = dropRepeats(content);
      reasoning = dropRepeats(reasoning);
      this.onNotice?.('The model got stuck repeating itself, so CruzCode stopped that reply.');
    }
    if (!toolCalls.length && tools.length) {
      const names = new Set(tools.map((t) => t.name));
      // after a loop, parse the text with the repeats cut, or each repeated call would run again
      const parsed = parseTextToolCalls(looped ? dropRepeats(filter.raw) : filter.raw, names, this.toolMode === 'prompt');
      if (parsed.calls.length) {
        toolCalls = parsed.calls;
        content = looped ? dropRepeats(parsed.text) : parsed.text;
      }
    }
    return { content: content.trim(), reasoning, toolCalls: uniqueCalls(toolCalls), usage, finishReason };
  }
}

// ---------- helpers ----------

/** The same call (name and arguments) twice in one reply runs once. */
export function uniqueCalls(calls: ToolCall[]): ToolCall[] {
  const seen = new Set<string>();
  return calls.filter((c) => {
    const k = c.function.name + '\0' + c.function.arguments;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Chat-template control tokens a model can leak as text when its template is incomplete, e.g. Gemma's `<|channel>thought`. */
const CONTROL_TOKENS = /<\|(?:channel|message|start|end|im_start|im_end|eot_id|start_header_id|end_header_id)\|?>(?:thought|analysis|final)?/g;

/**
 * Watches a streamed reply for a model stuck in a loop: the last stretch (whitespace ignored) is one short piece
 * repeated over and over. Some models never send their end-of-reply token and would otherwise run until a timeout.
 * The stretch is long (1500 characters, at least 8 repeats) so ordinary text, code and tables never trip it.
 */
export class LoopWatch {
  private tail = '';
  private since = 0;
  private min: number;
  private maxPeriod: number;
  constructor(min = 1500, maxPeriod = 300) {
    this.min = min;
    this.maxPeriod = maxPeriod;
  }
  private blank = 0; // whitespace in a row: a model can also get stuck printing only newlines
  push(t: string): boolean {
    const s = t.replace(/\s+/g, '');
    if (!s) {
      this.blank += t.length;
      return this.blank > 4000;
    }
    this.blank = 0;
    this.tail = (this.tail + s).slice(-(Math.max(this.min, this.maxPeriod * 8) + 64));
    this.since += s.length;
    if (this.since < 100 || this.tail.length < this.min) return false;
    this.since = 0;
    return isLooping(this.tail, this.min, this.maxPeriod);
  }
}

export function isLooping(s: string, min = 1500, maxPeriod = 300): boolean {
  const n = s.length;
  for (let p = 1; p <= maxPeriod; p++) {
    const span = Math.max(min, p * 8);
    if (span > n) break;
    let ok = true;
    for (let i = n - span + p; i < n; i++)
      if (s.charCodeAt(i) !== s.charCodeAt(i - p)) {
        ok = false;
        break;
      }
    if (ok) return true;
  }
  return false;
}

/** Text with the run it ended in (one piece repeated, whitespace ignored) cut back to a single copy. */
export function dropRepeats(text: string, maxPeriod = 300): string {
  const t = text.replace(CONTROL_TOKENS, '').replace(/<\|[^\s<]{0,30}$/, ''); // and a token cut off mid-way
  const idx: number[] = [];
  let c = '';
  for (let i = 0; i < t.length; i++)
    if (!/\s/.test(t[i])) {
      idx.push(i);
      c += t[i];
    }
  const n = c.length;
  let best = -1;
  let bestP = 0;
  for (let p = 1; p <= maxPeriod && p * 4 <= n; p++) {
    let k = n - 1;
    while (k - p >= 0 && c.charCodeAt(k) === c.charCodeAt(k - p)) k--;
    const runStart = k - p + 1; // c[runStart..] is the piece repeated
    if (n - runStart >= p * 4 && (best < 0 || runStart < best)) {
      best = runStart;
      bestP = p;
    }
  }
  if (best < 0) return t.trim();
  return t.slice(0, idx[best + bestP - 1] + 1).trim();
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    }, { once: true });
  });
}

function mergeContent(a: string | ContentPart[], b: string | ContentPart[]): string | ContentPart[] {
  if (typeof a === 'string' && typeof b === 'string') return a + '\n\n' + b;
  const toParts = (x: string | ContentPart[]): ContentPart[] => (typeof x === 'string' ? [{ type: 'text', text: x }] : x);
  return [...toParts(a), ...toParts(b)];
}

export function friendly(e: any): string {
  const c = e?.cause;
  const code = c?.code ? ` (${c.code})` : '';
  if (c?.code === 'ECONNREFUSED') return `the connection was refused${code}: nothing is answering at that address. Is the server running, and is the address right?`;
  if (c?.code === 'ENOTFOUND') return `the address ${c.hostname ?? ''} doesn't exist on this network${code}. Check the spelling, or that the device is on.`.replace('  ', ' ');
  if (c?.code === 'EHOSTUNREACH' || c?.code === 'ENETUNREACH') return `the device can't be reached${code}. Is it on, and on the same network?`;
  if (c?.code === 'ECONNRESET' || c?.code === 'EPIPE' || c?.code === 'UND_ERR_SOCKET') return `the server closed the connection in the middle of the reply${code}. It may have crashed or run out of memory; its own log says why.`;
  if (c?.code === 'ETIMEDOUT') return `the network gave up reaching the server${code}. Is it on, and on the same network?`;
  if (e?.name === 'TimeoutError') return 'it took longer than the time allowed for that check';
  return c?.message ? `${c.message}${code}` : (e?.message ?? String(e));
}

function explainStatus(status: number, body: string, tiiny: boolean): string {
  let msg = body;
  try {
    const j = JSON.parse(body);
    msg = j.error?.message ?? j.detail ?? j.message ?? body;
  } catch {}
  msg = String(msg).slice(0, 500);
  if (status === 401 || status === 403) return `The server rejected the API key (HTTP ${status})${msg ? `: ${msg}` : '.'} ${tiiny ? 'Copy it again from TiinyOS → Settings → API Key.' : ''}`.trim();
  if (status === 429) return `The server says too many requests, or your account's limit or credit is used up (HTTP 429)${msg ? `: ${msg}` : '.'}`;
  if (status === 502 && tiiny) return 'The Tiiny answered 502: its services are not up yet. Open the TiinyOS app (or turn on its Auto Start) and try again.';
  if (status === 404) return `HTTP 404: ${msg || 'not found'}. Check the base URL and that the model id exists (/models lists them).`;
  return `HTTP ${status}: ${msg || 'request failed'}`;
}

function repairJsonLike(text: string): any {
  return repairJson(String(text).replace(/<think>[\s\S]*?<\/think>/g, ''));
}

export function safeParse(s: string): any {
  if (typeof s !== 'string') return s;
  try {
    return JSON.parse(s);
  } catch {}
  // lenient repairs for small models: code fences, trailing commas, a balanced object inside other text
  let t = s.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  t = t.replace(/,\s*([}\]])/g, '$1');
  try {
    return JSON.parse(t);
  } catch {}
  const obj = firstBalancedObject(t);
  if (obj) {
    try {
      return JSON.parse(obj.replace(/,\s*([}\]])/g, '$1'));
    } catch {}
  }
  return undefined;
}

function firstBalancedObject(s: string, from = 0): string | null {
  const start = s.indexOf('{', from);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

export function toolPrompt(tools: ToolSpec[]): string {
  const list = tools
    .map((t) => `## ${t.name}\n${t.description}\nParameters (JSON Schema): ${JSON.stringify(t.parameters)}`)
    .join('\n\n');
  return `# Tools

You have tools. To use one, write a tool call in exactly this format and nothing after it:
<tool_call>
{"name": "<tool name>", "arguments": {<arguments as JSON>}}
</tool_call>

You may write several <tool_call> blocks in one reply. Then stop: the results come back in <tool_response> blocks. Never invent a result yourself. When you need no tool, just answer.

${list}`;
}

/** Find tool calls a model wrote as text: Hermes/Qwen <tool_call>, Llama/Qwen-coder <function=...>, or bare JSON. */
export function parseTextToolCalls(text: string, names: Set<string>, loose: boolean): { calls: ToolCall[]; text: string } {
  const calls: ToolCall[] = [];
  let rest = text;
  const add = (name: string, args: any) => {
    if (!name) return;
    calls.push({ id: newCallId(), type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) } });
  };

  rest = rest.replace(/<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g, (_, body: string) => {
    const fn = body.match(/^<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/);
    if (fn) {
      add(fn[1], xmlParams(fn[2]));
      return '';
    }
    const j = safeParse(body);
    if (j && (j.name || j.function)) add(j.name ?? j.function?.name ?? j.function, j.arguments ?? j.parameters ?? j.function?.arguments ?? {});
    return '';
  });

  rest = rest.replace(/<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/g, (_, name: string, body: string) => {
    const j = safeParse(body);
    add(name, j && typeof j === 'object' ? j : xmlParams(body));
    return '';
  });

  if (!calls.length && loose) {
    // ```json {"name": "...", "arguments": {...}} ``` or a bare object naming a known tool
    let pos = 0;
    let obj: string | null;
    while ((obj = firstBalancedObject(rest, pos))) {
      const j = safeParse(obj);
      const name = j?.name ?? j?.tool;
      if (name && names.has(name) && (j.arguments || j.parameters || j.args)) {
        add(name, j.arguments ?? j.parameters ?? j.args);
        rest = rest.replace(obj, '');
      } else pos = rest.indexOf(obj, pos) + 1;
    }
    rest = rest.replace(/```(?:json)?\s*```/g, '');
  }
  // unknown names are kept: the agent answers them with "unknown tool", which helps the model correct itself
  return { calls, text: rest.trim() };
}

function xmlParams(body: string): Record<string, any> {
  const args: Record<string, any> = {};
  for (const m of body.matchAll(/<parameter=([\w.-]+)>\n?([\s\S]*?)\n?<\/parameter>/g)) {
    const v = m[2];
    const parsed = safeParse(v);
    args[m[1]] = parsed !== undefined && typeof parsed !== 'string' && /^[\[{0-9tfn-]/.test(v.trim()) ? parsed : v;
  }
  return args;
}

/**
 * Streams visible text while routing <think>…</think> to reasoning and hiding tool-call markup.
 * `raw` keeps everything outside <think> so text tool calls can be parsed afterwards.
 */
class TagFilter {
  visible = '';
  reasoning = '';
  raw = '';
  private buf = '';
  private inside: null | { close: string; kind: 'think' | 'hide' } = null;
  private onText: (t: string) => void;
  private onReasoning: (t: string) => void;
  private static OPEN: Array<{ open: string; close: string; kind: 'think' | 'hide' }> = [
    { open: '<think>', close: '</think>', kind: 'think' },
    { open: '<thinking>', close: '</thinking>', kind: 'think' },
    { open: '<|channel>', close: '<channel|>', kind: 'think' }, // Gemma
    { open: '<channel|>', close: '', kind: 'think' }, // its end on its own: nothing to show
    { open: '<tool_call>', close: '</tool_call>', kind: 'hide' },
    { open: '<function=', close: '</function>', kind: 'hide' },
  ];
  constructor(onText: (t: string) => void, onReasoning: (t: string) => void) {
    this.onText = onText;
    this.onReasoning = onReasoning;
  }
  private emit(t: string) {
    if (!this.visible) t = t.replace(/^[a-z]{0,8}\|>/, ''); // the tail of a cut-off marker
    if (!t) return;
    this.visible += t;
    this.raw += t;
    this.onText(t);
  }
  push(chunk: string) {
    this.buf += chunk;
    for (;;) {
      if (this.inside) {
        const { close, kind } = this.inside;
        const i = this.buf.indexOf(close);
        const take = i >= 0 ? this.buf.slice(0, i) : this.buf.slice(0, Math.max(0, this.buf.length - close.length + 1));
        if (kind === 'think') {
          this.reasoning += take;
          this.onReasoning(take);
        } else this.raw += take;
        if (i < 0) {
          this.buf = this.buf.slice(take.length);
          return;
        }
        if (kind === 'hide') this.raw += close;
        this.buf = this.buf.slice(i + close.length);
        this.inside = null;
        continue;
      }
      const lt = this.buf.indexOf('<');
      if (lt < 0) {
        this.emit(this.buf);
        this.buf = '';
        return;
      }
      this.emit(this.buf.slice(0, lt));
      this.buf = this.buf.slice(lt);
      const full = TagFilter.OPEN.find((t) => this.buf.startsWith(t.open));
      if (full) {
        if (full.kind === 'hide') this.raw += full.open;
        this.buf = this.buf.slice(full.open.length);
        this.inside = { close: full.close, kind: full.kind };
        continue;
      }
      if (TagFilter.OPEN.some((t) => t.open.startsWith(this.buf))) return; // might be a tag still arriving
      this.emit('<');
      this.buf = this.buf.slice(1);
    }
  }
  flush() {
    if (this.inside?.kind === 'think') this.reasoning += this.buf;
    else if (this.inside) this.raw += this.buf;
    else this.emit(this.buf);
    this.buf = '';
    this.inside = null;
  }
}
