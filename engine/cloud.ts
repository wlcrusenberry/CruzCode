// Cloud AI services, used only when the owner adds one with their own API key and agrees that the service's own rules
// apply. They speak the same OpenAI-style chat API as local servers, so they share the Provider code; this file holds
// only their addresses and the one model list that needs its own headers.
//
// The owner's rule: no Anthropic keys or endpoints anywhere in the code, except this opt-in Claude connection. This is
// the only file the no-Anthropic check (scripts/check-no-anthropic.mjs) allows to name Anthropic's address.

export type CloudService = {
  id: string;
  /** What the owner sees, e.g. "Claude (Anthropic)". */
  name: string;
  company: string;
  /** OpenAI-compatible base URL, ending before /chat/completions. */
  url: string;
  /** Where to get an API key. */
  keyUrl: string;
  /** Suggested model when the list is long. */
  suggested?: string;
};

export const CLOUD_SERVICES: CloudService[] = [
  { id: 'anthropic', name: 'Claude', company: 'Anthropic', url: 'https://api.anthropic.com/v1', keyUrl: 'https://platform.claude.com/keys/api-keys', suggested: 'claude-sonnet-5-5' },
  { id: 'openai', name: 'ChatGPT', company: 'OpenAI', url: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'xai', name: 'Grok', company: 'xAI', url: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai' },
  { id: 'gemini', name: 'Gemini', company: 'Google', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'mistral', name: 'Mistral', company: 'Mistral AI', url: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys' },
  { id: 'deepseek', name: 'DeepSeek', company: 'DeepSeek', url: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'groq', name: 'Groq', company: 'Groq', url: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys' },
  { id: 'openrouter', name: 'OpenRouter', company: 'OpenRouter', url: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
];

export const cloudService = (id: string | undefined): CloudService | undefined => CLOUD_SERVICES.find((s) => s.id === id);

/** Claude's model list uses Anthropic's own headers (its chat requests accept the OpenAI-style Bearer key). */
export async function cloudModelList(id: string, apiKey: string | undefined, signal: AbortSignal): Promise<any[] | null> {
  if (id !== 'anthropic') return null;
  const s = cloudService(id)!;
  const res = await fetch(`${s.url}/models?limit=1000`, { headers: { 'x-api-key': apiKey ?? '', 'anthropic-version': '2023-06-01' }, signal });
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      msg = JSON.parse(text).error?.message ?? text;
    } catch {}
    throw Object.assign(new Error(`${s.company} answered HTTP ${res.status}: ${String(msg).slice(0, 300)}`), { status: res.status });
  }
  return (JSON.parse(text).data ?? []).map((m: any) => ({ id: m.id, name: m.display_name ?? m.id }));
}

/** A notice for a reply the service itself stopped (its safety system or content policy), or null. */
export function serviceStopped(finishReason: string | undefined, company: string): string | null {
  if (finishReason === 'content_filter') return `${company}'s content filter stopped this reply. That's ${company}'s rule, not CruzCode's; a model you run yourself has no such filter.`;
  if (finishReason === 'refusal') return `${company}'s model declined this request under ${company}'s usage policy. That's ${company}'s rule, not CruzCode's; a model you run yourself has no such filter.`;
  return null;
}
