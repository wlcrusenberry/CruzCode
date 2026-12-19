// Per-model-family settings for agent work. Model makers publish sampling settings for their models; families also
// differ in how reliably they follow a tool-calling format. Your own settings on a connection always win.
import type { ModelInfo } from './provider.ts';
import { paramsB } from './router.ts';

export type Tuning = {
  family: string;
  temperature?: number;
  topP?: number;
  topK?: number;
  /** Extra instructions for this family, added to the system prompt. */
  hint?: string;
};

const TOOL_DISCIPLINE =
  'Use tools through function calling only: never write a tool call as text, JSON or a code block. ' +
  'Work one step at a time: call a tool, read its result, then decide the next step. When you say you will do something, do it with a tool call in the same reply.';

/** Families and their makers' recommended settings for instruction/agent use. Matched against the id and family. */
const FAMILIES: { re: RegExp; t: Omit<Tuning, 'hint'> & { hint?: string } }[] = [
  { re: /qwq|qwen.*(think|r1)|deepseek-?r1/i, t: { family: 'reasoning', temperature: 0.6, topP: 0.95, topK: 20 } },
  { re: /qwen[\w.-]*coder|qwen3-coder/i, t: { family: 'qwen-coder', temperature: 0.7, topP: 0.8, topK: 20 } },
  { re: /qwen/i, t: { family: 'qwen', temperature: 0.6, topP: 0.95, topK: 20 } },
  { re: /devstral|codestral/i, t: { family: 'devstral', temperature: 0.15 } },
  { re: /mistral|mixtral|ministral|magistral/i, t: { family: 'mistral', temperature: 0.3, hint: TOOL_DISCIPLINE } },
  { re: /gemma/i, t: { family: 'gemma', temperature: 0.6, topP: 0.95, topK: 64, hint: TOOL_DISCIPLINE } },
  { re: /llama|hermes|nemotron/i, t: { family: 'llama', temperature: 0.5, topP: 0.9, hint: TOOL_DISCIPLINE } },
  { re: /gpt-oss/i, t: { family: 'gpt-oss', temperature: 1.0, topP: 1.0 } },
  { re: /deepseek/i, t: { family: 'deepseek', temperature: 0.3 } },
  { re: /phi/i, t: { family: 'phi', temperature: 0.4, hint: TOOL_DISCIPLINE } },
  { re: /granite/i, t: { family: 'granite', temperature: 0.2, hint: TOOL_DISCIPLINE } },
  { re: /glm/i, t: { family: 'glm', temperature: 0.6, topP: 0.95 } },
];

export function modelTuning(model: string, info?: ModelInfo): Tuning {
  const hay = `${model} ${info?.family ?? ''}`;
  const f = FAMILIES.find((x) => x.re.test(hay));
  const t: Tuning = f ? { ...f.t } : { family: 'other', temperature: 0.4 };
  // small models of any family benefit from the explicit rules
  const b = paramsB({ id: model, ...(info ?? {}) } as ModelInfo);
  if (!t.hint && b && b <= 14) t.hint = TOOL_DISCIPLINE;
  return t;
}

/** Small models and short context windows get a lighter load: fewer tools, older results trimmed sooner. */
export function isLean(setting: 'auto' | 'on' | 'off', model: string, info: ModelInfo | undefined, contextWindow: number): boolean {
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  const b = paramsB({ id: model, ...(info ?? {}) } as ModelInfo);
  return (b > 0 && b <= 14) || contextWindow <= 16384;
}

/** Tools a small model rarely needs and often misuses; they stay out of its list in lean mode. */
export const LEAN_DROP = new Set(['MultiEdit', 'Task', 'NotebookEdit']);
