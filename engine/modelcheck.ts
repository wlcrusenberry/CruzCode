// The model check: a short test of whether a model can work in Code mode, where everything happens through tools.
// Three steps, the way Code mode uses a model: call a tool with the right arguments, use what the tool returned,
// and write a file with exact content. No time limit (local models can take a while to load); errors are reported
// as errors, never as a verdict.
//   code     passed all three: good for Code mode
//   limited  calls tools but stumbled on a later step: may struggle with bigger coding tasks
//   chat     didn't call a tool: best for chat
import type { Msg, ToolSpec, ChatResult } from './provider.ts';

export type Verdict = 'code' | 'limited' | 'chat';
export type CheckResult = { verdict: Verdict; passed: number; steps: { name: string; ok: boolean; detail: string }[]; ms: number; at: number };
type Chatter = { chat(messages: Msg[], tools: ToolSpec[], opts?: { signal?: AbortSignal }): Promise<ChatResult> };

const TOOLS: ToolSpec[] = [
  { name: 'read_file', description: 'Read a text file in the project and return its contents.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'File path, relative to the project' } }, required: ['path'] } },
  {
    name: 'write_file',
    description: 'Create or overwrite a file in the project with the given content.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string', description: 'The complete file content' } }, required: ['path', 'content'] },
  },
];
const SYSTEM = 'You are a coding assistant working in a project folder. You can only see and change files by calling the tools. Call a tool whenever the user asks you to read or write a file.';
const WORD = 'pelican';

const args = (r: ChatResult, name: string): Record<string, any> | null => {
  const call = r.toolCalls.find((c) => c.function.name === name);
  if (!call) return null;
  try {
    const a = JSON.parse(call.function.arguments || '{}');
    return a && typeof a === 'object' ? a : null;
  } catch {
    return null;
  }
};

export async function checkModel(p: Chatter, signal?: AbortSignal): Promise<CheckResult> {
  const t0 = Date.now();
  const steps: CheckResult['steps'] = [];
  const done = (): CheckResult => {
    const passed = steps.filter((s) => s.ok).length;
    return { verdict: !steps[0]?.ok ? 'chat' : passed === 3 ? 'code' : 'limited', passed, steps, ms: Date.now() - t0, at: Date.now() };
  };

  // 1. call a tool, with the right argument
  const ask: Msg[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: 'Read the file notes.txt and tell me the secret word written in it.' },
  ];
  const r1 = await p.chat(ask, TOOLS, { signal });
  const a1 = args(r1, 'read_file');
  const call1 = r1.toolCalls.find((c) => c.function.name === 'read_file');
  steps.push({ name: 'Calls a tool', ok: !!a1 && /notes\.txt$/.test(String(a1.path ?? '')), detail: a1 ? `read_file(${JSON.stringify(a1.path)})` : r1.toolCalls.length ? `called ${r1.toolCalls[0].function.name} with unreadable arguments` : 'answered without calling a tool' });
  if (!steps[0].ok || !call1) return done();

  // 2. use what the tool returned
  const r2 = await p.chat(
    [...ask, { role: 'assistant', content: r1.content ?? '', tool_calls: [call1] }, { role: 'tool', tool_call_id: call1.id, name: 'read_file', content: `Notes\nThe secret word is: ${WORD}\n` }],
    TOOLS,
    { signal },
  );
  const said = `${r2.content ?? ''}`.toLowerCase();
  steps.push({ name: 'Uses the result', ok: said.includes(WORD), detail: said.includes(WORD) ? 'found the word in the file' : r2.toolCalls.length ? 'called another tool instead of answering' : 'missed what the file said' });

  // 3. write a file with exact content
  const r3 = await p.chat(
    [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: "Create the file hello.py containing exactly this one line: print('hi')" },
    ],
    TOOLS,
    { signal },
  );
  const a3 = args(r3, 'write_file');
  const ok3 = !!a3 && /hello\.py$/.test(String(a3.path ?? '')) && String(a3.content ?? '').trim() === "print('hi')";
  steps.push({ name: 'Writes a file exactly', ok: ok3, detail: a3 ? `write_file(${JSON.stringify(a3.path)}, ${JSON.stringify(String(a3.content ?? '').slice(0, 60))})` : 'did not call write_file' });
  return done();
}

export const VERDICT_LABEL: Record<Verdict, string> = { code: 'Good for Code mode', limited: 'Limited in Code mode', chat: 'Best for chat' };
