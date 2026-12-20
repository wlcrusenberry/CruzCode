// Ollama's native API (/api/tags, /api/show, /api/chat). Used instead of Ollama's OpenAI-compatible routes because
// only the native API lets Cruz-Vibe set the context window (num_ctx): Ollama's default of a few thousand tokens is far
// too small for coding.
import type { Msg, ToolSpec, ModelInfo, ContentPart } from './provider.ts';

export async function ollamaModels(base: string, headers: Record<string, string>): Promise<ModelInfo[]> {
  const res = await fetch(`${base}/api/tags`, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw Object.assign(new Error(`${res.status} ${res.statusText} from ${base}/api/tags`), { status: res.status });
  const j: any = await res.json();
  const list: any[] = j?.models ?? [];
  let running = new Set<string>();
  try {
    const ps: any = await (await fetch(`${base}/api/ps`, { headers, signal: AbortSignal.timeout(4000) })).json();
    running = new Set((ps?.models ?? []).map((m: any) => m.name ?? m.model));
  } catch {}
  const out: ModelInfo[] = list.map((m) => ({
    id: m.name ?? m.model,
    size: m.size,
    params: m.details?.parameter_size,
    quant: m.details?.quantization_level,
    family: m.details?.family,
    loaded: running.has(m.name ?? m.model),
    type: /embed/i.test(`${m.name} ${m.details?.family ?? ''}`) ? 'embedding' : 'chat',
  }));
  // details (context length, tools, vision, thinking) from /api/show, a few at a time
  let i = 0;
  const worker = async () => {
    while (i < out.length) {
      const m = out[i++];
      try {
        const info = await ollamaShow(base, headers, m.id);
        Object.assign(m, info);
      } catch {}
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}

export async function ollamaShow(base: string, headers: Record<string, string>, model: string): Promise<Partial<ModelInfo>> {
  const r = await fetch(`${base}/api/show`, { method: 'POST', headers, body: JSON.stringify({ model }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) return {};
  const s: any = await r.json();
  const caps: string[] = s.capabilities ?? [];
  const mi = s.model_info ?? {};
  const ctxKey = Object.keys(mi).find((k) => k.endsWith('.context_length'));
  return {
    contextWindow: ctxKey ? Number(mi[ctxKey]) : undefined,
    tools: caps.length ? caps.includes('tools') : undefined,
    vision: caps.includes('vision'),
    thinking: caps.includes('thinking') ? 'switch' : caps.length ? 'none' : undefined,
    type: caps.length && !caps.includes('completion') && caps.includes('embedding') ? 'embedding' : caps.length && !caps.includes('completion') && caps.includes('image') ? 'image' : 'chat',
    // image generators (x/flux2-klein, x/z-image-turbo…) list "image" but not "completion"
    chat: caps.length ? caps.includes('completion') : undefined,
  };
}

const b64 = (url: string) => url.replace(/^data:[^;]+;base64,/, '');

/** OpenAI-style messages (as Cruz-Vibe keeps them) to Ollama's shape. */
export function toOllamaMessages(messages: any[]): any[] {
  return messages.map((m) => {
    if (m.role === 'user' && Array.isArray(m.content)) {
      const parts = m.content as ContentPart[];
      return {
        role: 'user',
        content: parts.filter((p) => p.type === 'text').map((p: any) => p.text).join('\n\n'),
        images: parts.filter((p) => p.type === 'image_url').map((p: any) => b64(p.image_url.url)),
      };
    }
    if (m.role === 'assistant') {
      const o: any = { role: 'assistant', content: m.content ?? '' };
      if (m.tool_calls?.length)
        o.tool_calls = m.tool_calls.map((c: any) => {
          let args: any = c.function.arguments;
          try {
            args = typeof args === 'string' ? JSON.parse(args || '{}') : args;
          } catch {
            args = {};
          }
          return { function: { name: c.function.name, arguments: args } };
        });
      return o;
    }
    if (m.role === 'tool') return { role: 'tool', content: m.content, tool_name: m.name };
    return { role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) };
  });
}

export function ollamaBody(o: {
  model: string;
  messages: any[];
  tools: ToolSpec[];
  numCtx: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTokens?: number;
  think?: boolean;
  keepAlive?: string;
}) {
  const b: any = { model: o.model, messages: toOllamaMessages(o.messages), stream: true, options: { num_ctx: o.numCtx } };
  if (o.temperature !== undefined) b.options.temperature = o.temperature;
  if (o.topP !== undefined) b.options.top_p = o.topP;
  if (o.topK !== undefined) b.options.top_k = o.topK;
  if (o.maxTokens) b.options.num_predict = o.maxTokens;
  if (o.tools.length) b.tools = o.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
  if (o.think !== undefined) b.think = o.think;
  if (o.keepAlive) b.keep_alive = o.keepAlive;
  return b;
}

export type { Msg };
