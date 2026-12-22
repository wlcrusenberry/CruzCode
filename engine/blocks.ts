// Turns the engine's UI events into the blocks an assistant message is drawn from. Shared by the engine (to store
// a finished turn) and the window (to draw it live), so both always agree.

export type DiffLine = { n: number; kind: ' ' | '-' | '+'; text: string };
export type Diff = { file: string; added: number; removed: number; lines: DiffLine[]; more: number };
/** New software, shown in full before anything is downloaded. */
export type InstallInfo = { id: string; name: string; why: string; size?: string; from?: string; note?: string; items?: { name: string; about?: string }[] };
/** install: a question about new software (only this computer may say yes); waitMs: give up on an answer after this. */
export type AskReq = { kind: 'choose' | 'text' | 'permission'; question: string; options?: string[]; def?: number; tool?: string; detail?: string; install?: InstallInfo; waitMs?: number };

export type Block =
  | { t: 'text'; text: string; open?: boolean }
  | { t: 'thinking'; text: string; open?: boolean }
  | { t: 'tool'; name: string; summary: string; sub?: boolean; result?: string; isError?: boolean; diff?: Diff; done?: boolean }
  | { t: 'todos'; todos: { content: string; status: string }[] }
  | { t: 'plan'; text: string }
  | { t: 'log'; text: string }
  /** Auto picked the model for this task. */
  | { t: 'route'; text: string }
  /** Files the AI deleted this turn, kept in Recently Deleted (trash item id). */
  | { t: 'kept'; id: string; label: string; count: number }
  /** The project folder after this reply was saved as a checkpoint (what changed, by count). */
  | { t: 'checkpoint'; id: string; added: number; changed: number; removed: number }
  /** `load`: the model isn't loaded on this Tiiny connection, so the message offers to load it. */
  | { t: 'error'; text: string; load?: { profile: string; model: string } }
  /** A picture an image model made. `prompt` is the whole description, for "another one". */
  | { t: 'picture'; att: { id: string; name: string; mime: string; size: number }; prompt: string; size: string }
  | { t: 'ask'; id: string; req: AskReq; answer?: string }
  /** Team mode: the agents working on parts of the task at the same time. */
  | { t: 'team'; workers: TeamWorker[]; note?: string };

export type TeamWorker = { id: string; title: string; status: 'waiting' | 'working' | 'done' | 'failed'; tools: number; activity?: string; report?: string; model?: string };

export function applyEvent(blocks: Block[], e: any): Block[] {
  const last = blocks[blocks.length - 1];
  switch (e.type) {
    case 'text':
      if (e.sub) break;
      if (last?.t === 'text' && last.open) last.text += e.text;
      else blocks.push({ t: 'text', text: e.text, open: true });
      break;
    case 'retract':
      // a reply CruzCode is asking again for (the model declined): take back its text
      if (last?.t === 'text') blocks.pop();
      break;
    case 'text_end':
      for (const b of blocks) if (b.t === 'text') b.open = false;
      break;
    case 'reasoning':
      if (last?.t === 'thinking' && last.open) last.text += e.text;
      else {
        closeText(blocks);
        blocks.push({ t: 'thinking', text: e.text, open: true });
      }
      break;
    case 'tool':
      closeAll(blocks);
      blocks.push({ t: 'tool', name: e.name, summary: e.summary ?? '', sub: !!e.sub });
      break;
    case 'tool_result': {
      const b = openTool(blocks, !!e.sub);
      if (b) Object.assign(b, { result: e.text, isError: !!e.isError, done: true });
      break;
    }
    case 'diff': {
      const b = openTool(blocks, false, ['Edit', 'Write', 'MultiEdit']) ?? openTool(blocks, true, ['Edit', 'Write', 'MultiEdit']);
      const diff: Diff = { file: e.file, added: e.added, removed: e.removed, lines: e.lines, more: e.more };
      if (b) Object.assign(b, { diff, done: true });
      else blocks.push({ t: 'tool', name: 'Edit', summary: e.file, diff, done: true });
      break;
    }
    case 'todos': {
      const prev = [...blocks].reverse().find((b) => b.t === 'todos') as Extract<Block, { t: 'todos' }> | undefined;
      if (prev && blocks.indexOf(prev) >= blocks.length - 2) prev.todos = e.todos;
      else blocks.push({ t: 'todos', todos: e.todos });
      break;
    }
    case 'team': {
      const b = [...blocks].reverse().find((x) => x.t === 'team') as Extract<Block, { t: 'team' }> | undefined;
      if (b && !b.workers.every((w) => w.status === 'done' || w.status === 'failed')) {
        b.workers = e.workers;
        if (e.note) b.note = e.note;
      } else {
        closeAll(blocks);
        blocks.push({ t: 'team', workers: e.workers, note: e.note });
      }
      break;
    }
    case 'plan':
      blocks.push({ t: 'plan', text: e.text });
      break;
    case 'log':
      blocks.push({ t: 'log', text: e.text });
      break;
    case 'error':
      closeAll(blocks);
      blocks.push({ t: 'error', text: e.text, ...(e.load ? { load: e.load } : {}) });
      break;
    case 'ask':
      closeAll(blocks);
      blocks.push({ t: 'ask', id: e.id, req: e.req });
      break;
    case 'ask_done': {
      const b = blocks.find((x) => x.t === 'ask' && x.id === e.id) as Extract<Block, { t: 'ask' }> | undefined;
      if (b) b.answer = e.answer;
      break;
    }
  }
  return blocks;
}

function closeText(blocks: Block[]) {
  for (const b of blocks) if (b.t === 'text') b.open = false;
}
function closeAll(blocks: Block[]) {
  for (const b of blocks) if (b.t === 'text' || b.t === 'thinking') b.open = false;
}
function openTool(blocks: Block[], sub: boolean, names?: string[]) {
  return blocks.find((b) => b.t === 'tool' && !b.done && !!b.sub === sub && (!names || names.includes(b.name))) as Extract<Block, { t: 'tool' }> | undefined;
}

/** At the end of a turn: nothing stays "running". */
export function finishBlocks(blocks: Block[]) {
  for (const b of blocks) {
    if (b.t === 'tool' && !b.done) b.done = true;
    if (b.t === 'text' || b.t === 'thinking') b.open = false;
    if (b.t === 'team') for (const w of b.workers) if (w.status === 'working' || w.status === 'waiting') w.status = 'failed';
  }
  return blocks;
}

export const blocksText = (blocks: Block[] = []) =>
  blocks.filter((b) => b.t === 'text').map((b) => (b as any).text as string).join('\n\n').trim();
