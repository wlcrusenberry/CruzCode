// One message: the user's bubble, or CruzCode's reply drawn from its blocks (thinking, text with artifacts, tool
// cards, diffs, to-dos, permission questions), with copy / edit / regenerate and ‹ 1/2 › version switching.
import { memo, useMemo, useState } from 'react';
import clsx from 'clsx';
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Pencil, RefreshCw, Brain, Terminal, FileText, FilePen, Search, Globe, ListTodo, Bot, AlertTriangle, FolderTree, Wrench, ShieldQuestion, Code2, FileCode2, Image as ImageIcon, Boxes, Network, Paperclip, CircleStop, Info, Sparkles, ShieldCheck, ShieldAlert, Users, Loader2, X, Circle, TerminalSquare, Trash2, Download } from 'lucide-react';
import { Markdown } from './Markdown';
import { Button, copyText, Modal, Spinner, fmtBytes } from './ui';
import { InstallButtons, InstallDetails } from './InstallAsk';
import { api, attachmentUrl, fileToBase64, saveFile } from '../api';
import { useStore, siblings } from '../store';
import { restoreItem } from '../lib/trash';
import type { Block, Conversation, Node } from '../types';
import { parseSegments } from '../lib/artifacts';
import type { Artifact } from '../lib/artifacts';
import { kbd } from '../lib/platform';
import { offersCode, chatToCode } from '../lib/tocode';
import { CheckpointNote } from './Checkpoints';
import { splitPlan } from '../lib/appstate';
import { IdeaFallback, PlanCard } from './BuildModes';
import { LoadModelButton } from './TiinyHint';

const NO_PLAN = { before: '', plan: null, after: '' };

type Props = { node: Node; conv: Conversation; live?: { blocks: Block[]; status: string | null } | null; isLast: boolean; onEdit?: (n: Node) => void; versionOf: (key: string) => { version: number; versions: number } };

export const Message = memo(function Message({ node, conv, live, isLast, onEdit, versionOf }: Props) {
  if (node.role === 'user') return <UserMessage node={node} conv={conv} onEdit={onEdit} />;
  return <AssistantMessage node={node} conv={conv} live={live} isLast={isLast} versionOf={versionOf} />;
});

function BranchNav({ conv, node }: { conv: Conversation; node: Node }) {
  const sibs = siblings(conv, node);
  if (sibs.length < 2) return null;
  const i = sibs.findIndex((s) => s.id === node.id);
  const go = (k: number) => api(`/api/conversations/${conv.id}/update`, { current: sibs[k].id });
  const busy = !!useStore.getState().live;
  return (
    <div className="flex items-center text-[12px] text-muted">
      <button title="Earlier version of this message" aria-label="Earlier version of this message" disabled={i <= 0 || busy} onClick={() => go(i - 1)} className="rounded p-0.5 hover:bg-hover hover:text-fg disabled:opacity-30">
        <ChevronLeft size={14} />
      </button>
      <span className="tabular-nums">
        {i + 1} / {sibs.length}
      </span>
      <button title="Later version of this message" aria-label="Later version of this message" disabled={i >= sibs.length - 1 || busy} onClick={() => go(i + 1)} className="rounded p-0.5 hover:bg-hover hover:text-fg disabled:opacity-30">
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

function CopyBtn({ text, label }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      title="Copy"
      onClick={async () => {
        await copyText(text);
        setOk(true);
        setTimeout(() => setOk(false), 1300);
      }}
      className="flex items-center gap-1 rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg"
    >
      {ok ? <Check size={14} /> : <Copy size={14} />}
      {label && <span className="text-[12px]">{label}</span>}
    </button>
  );
}

function UserMessage({ node, conv, onEdit }: { node: Node; conv: Conversation; onEdit?: (n: Node) => void }) {
  const [expanded, setExpanded] = useState(false);
  const long = node.content.length > 1600 || node.content.split('\n').length > 24;
  return (
    <div data-own className="group/msg flex flex-col items-end gap-1.5 fade-in">
      {!!node.attachments?.length && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {node.attachments.map((a) =>
            a.kind === 'image' ? (
              <img key={a.id} src={attachmentUrl(a.id)} alt={a.name} className="h-28 max-w-[220px] rounded-xl border border-line object-cover" />
            ) : (
              <div key={a.id} className="flex items-center gap-2 rounded-xl border border-line bg-card px-3 py-2 text-[12.5px]">
                <Paperclip size={14} className="text-muted" />
                <div>
                  <div className="max-w-[220px] truncate font-medium">{a.name}</div>
                  <div className="text-[11px] text-muted">{fmtBytes(a.size)}{a.chars ? ` · ${a.chars.toLocaleString()} chars` : ''}</div>
                </div>
              </div>
            ),
          )}
        </div>
      )}
      {node.auto && (
        <div className="flex items-center gap-1.5 text-[11.5px] text-muted">
          <ShieldAlert size={12} className="text-warn" /> Sent automatically by CruzCode's validation
        </div>
      )}
      {node.skill && (
        <div className="flex items-center gap-1.5 text-[11.5px] text-muted">
          <Sparkles size={12} className="text-accent" /> Skill: {node.skill}
        </div>
      )}
      {node.content && (
        <div className={clsx('relative max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 leading-relaxed', node.auto ? 'border border-line bg-bg-2 text-[13px] text-fg-2' : 'bg-user text-[15px]')}>
          <div className={clsx('whitespace-pre-wrap break-words', long && !expanded && 'max-h-80 overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]')}>{node.content}</div>
          {long && (
            <button onClick={() => setExpanded(!expanded)} className="mt-1 flex items-center gap-1 text-[12px] text-muted hover:text-fg">
              {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />} {expanded ? 'Show less' : 'Show more'}
            </button>
          )}
        </div>
      )}
      <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
        <BranchNav conv={conv} node={node} />
        <CopyBtn text={node.content} />
        {onEdit && (
          <button title="Edit" onClick={() => onEdit(node)} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
            <Pencil size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function AssistantMessage({ node, conv, live, isLast, versionOf }: { node: Node; conv: Conversation; live?: Props['live']; isLast: boolean; versionOf: Props['versionOf'] }) {
  const raw = live?.blocks ?? node.blocks ?? [];
  // a saved error with no error block (older conversations, the command-line tool) still shows; so does plain content
  const blocks: Block[] = useMemo(() => {
    let b = raw;
    if (!live && !b.length && node.content) b = [{ t: 'text', text: node.content } as Block];
    if (!live && node.error && !b.some((x) => x.t === 'error')) b = [...b, { t: 'error', text: node.error } as Block];
    return b;
  }, [raw, live, node.content, node.error]);
  const streaming = !!live;
  const text = useMemo(() => blocks.filter((b) => b.t === 'text').map((b: any) => b.text).join('\n\n'), [blocks]);
  let artIndex = 0;
  const lastText = blocks.map((b) => b.t).lastIndexOf('text');
  const regenerate = async () => {
    try {
      await api('/api/send', { conv: conv.id, regenerate: node.id });
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    }
  };
  return (
    <div data-own className="group/msg fade-in">
      <div className="flex flex-col gap-3">
        {blocks.map((b, i) => {
          switch (b.t) {
            case 'thinking':
              return <Thinking key={i} text={b.text} live={streaming && !!b.open} />;
            case 'text': {
              const segs = parseSegments(b.text);
              return (
                <div key={i} className="text-[15px]">
                  {segs.map((s, k) => {
                    const { before, plan, after } = s.kind === 'md' && conv.build === 'idea' ? splitPlan(s.text) : NO_PLAN;
                    return s.kind === 'md' && plan ? (
                      <div key={k}>
                        {before.trim() && <Markdown text={before} streaming={false} />}
                        <PlanCard plan={plan} streaming={streaming} />
                        {after.trim() && <Markdown text={after} streaming={streaming && i === lastText} />}
                      </div>
                    ) : s.kind === 'md' ? (
                      s.text.trim() ? <Markdown key={k} text={s.text} streaming={streaming && i === lastText} /> : null
                    ) : (
                      <ArtifactCard key={k} art={s.art} artKey={`${node.id}:${artIndex++}`} versionOf={versionOf} />
                    );
                  })}
                </div>
              );
            }
            case 'tool':
              return <ToolCard key={i} b={b} />;
            case 'todos':
              return <Todos key={i} todos={b.todos} />;
            case 'plan':
              return (
                <div key={i} className="rounded-xl border border-accent/40 bg-accent-soft/40 p-4">
                  <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-accent">
                    <ListTodo size={15} /> Proposed plan
                  </div>
                  <Markdown text={b.text} />
                </div>
              );
            case 'kept':
              return <KeptNote key={i} id={b.id} label={b.label} count={b.count} />;
            case 'checkpoint':
              return <CheckpointNote key={i} id={b.id} added={b.added} changed={b.changed} removed={b.removed} />;
            case 'picture':
              return <PictureCard key={i} b={b} />;
            case 'route':
              return (
                <div key={i} className="flex w-fit items-center gap-1.5 rounded-full border border-line bg-bg-2 px-2.5 py-1 text-[12px] text-fg-2" title="Auto picked this model for the task">
                  <Sparkles size={12} className="shrink-0 text-accent" /> Auto: {b.text}
                </div>
              );
            case 'log': {
              const ok = b.text.startsWith('✓');
              const bad = b.text.startsWith('✗');
              const Icon = ok ? ShieldCheck : bad ? ShieldAlert : Info;
              return (
                <div key={i} className={clsx('flex items-start gap-2 text-[12.5px]', ok ? 'text-ok' : bad ? 'text-warn' : 'text-muted')}>
                  <Icon size={13} className="mt-0.5 shrink-0" /> {b.text.replace(/^[✓✗]\s*/, '')}
                </div>
              );
            }
            case 'error':
              return (
                <div key={i} className="flex items-start gap-2.5 rounded-xl border border-err/40 bg-err/10 px-4 py-3 text-[13.5px]">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0 text-err" />
                  <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{b.text}</div>
                  {!streaming && isLast && b.load && <LoadModelButton load={b.load} />}
                  {!streaming && isLast && (
                    <Button size="sm" variant="outline" onClick={regenerate}>
                      <RefreshCw size={13} /> Retry
                    </Button>
                  )}
                </div>
              );
            case 'ask':
              return <AskCard key={i} b={b} />;
            case 'team':
              return <TeamCard key={i} b={b} />;
          }
        })}
        {streaming && (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <span className="caret" />
            <span>{live?.status ?? (blocks.length ? '' : 'Thinking…')}</span>
          </div>
        )}
        {!streaming && node.interrupted && !node.stopped && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-[12.5px] text-fg-2">
            <CircleStop size={13} className="text-warn" /> CruzCode closed before this reply finished. What it wrote so far is saved.
            {isLast && (
              <button
                className="ml-auto rounded-md border border-line px-2.5 py-1 text-fg hover:bg-hover"
                onClick={() => api('/api/send', { conv: conv.id, text: 'Continue where you left off: finish the task from the point where you were interrupted.' }).catch((e: any) => useStore.getState().toast(e.message, 'err'))}
              >
                Continue
              </button>
            )}
          </div>
        )}
        {!streaming && node.stopped && (
          <div className="flex items-center gap-1.5 text-[12.5px] text-muted">
            <CircleStop size={13} /> Stopped
          </div>
        )}
        {!streaming && isLast && conv.build === 'idea' && !node.error && !splitPlan(text).plan && <IdeaFallback conv={conv} text={text} />}
        {!streaming && isLast && conv.mode === 'chat' && conv.build !== 'idea' && !node.error && offersCode(conv.nodes[node.parent ?? '']?.content ?? '', text) && <DoInCode conv={conv} />}
      </div>
      {!streaming && (
        <div className={clsx('mt-2 flex items-center gap-0.5 transition-opacity', isLast ? 'opacity-100' : 'opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100')}>
          {text && <CopyBtn text={text} />}
          <button title={`Regenerate (${kbd('⌘R')})`} onClick={regenerate} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
            <RefreshCw size={14} />
          </button>
          <BranchNav conv={conv} node={node} />
          <span className="ml-2 text-[11.5px] text-muted" title={node.usage ? `${node.usage.prompt.toLocaleString()} prompt + ${node.usage.completion.toLocaleString()} reply tokens` : ''}>
            {node.model}
            {node.ms ? ` · ${(node.ms / 1000).toFixed(1)}s` : ''}
            {node.usage?.completion && node.ms ? ` · ${Math.round(node.usage.completion / (node.ms / 1000))} tok/s` : ''}
          </span>
        </div>
      )}
    </div>
  );
}

/** A picture made in the chat: click for the full size, or save it. */
export function PictureCard({ b }: { b: Extract<Block, { t: 'picture' }> }) {
  const [full, setFull] = useState(false);
  const [gone, setGone] = useState(false);
  const url = attachmentUrl(b.att.id);
  const [w, h] = b.size.split('x').map(Number);
  const save = async () => {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('This picture is no longer on this computer.');
      await saveFile(b.att.name, await fileToBase64(await r.blob()));
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    }
  };
  if (gone) return <div className="rounded-xl border border-line bg-bg-2 px-4 py-3 text-[13px] text-muted">This picture is no longer on this computer.</div>;
  return (
    <div className="flex w-fit max-w-full flex-col gap-1.5">
      <button onClick={() => setFull(true)} title="Show full size" className="overflow-hidden rounded-xl border border-line">
        <img src={url} alt={b.prompt} width={w || undefined} height={h || undefined} onError={() => setGone(true)} className="block h-auto max-h-[60vh] w-auto max-w-full" />
      </button>
      <Button size="sm" variant="outline" className="w-fit" onClick={() => void save()}>
        <Download size={13} /> Save picture
      </Button>
      {full && (
        <Modal title="Picture" width={1400} onClose={() => setFull(false)}>
          <img src={url} alt={b.prompt} className="mx-auto max-h-[78vh] max-w-full" />
        </Modal>
      )}
    </div>
  );
}

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  const words = text.trim().split(/\s+/).length;
  return (
    <div className="rounded-xl border border-line bg-bg-2/60">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3.5 py-2 text-[13px] text-fg-2 hover:text-fg">
        <Brain size={14} className={clsx(live && 'pulse text-accent')} />
        <span>{live ? 'Thinking…' : 'Thought process'}</span>
        <span className="text-[11.5px] text-muted">{words.toLocaleString()} words</span>
        <ChevronDown size={14} className={clsx('ml-auto transition-transform', open && 'rotate-180')} />
      </button>
      {(open || live) && (
        <div className={clsx('border-t border-line px-4 py-3 text-[13px] leading-relaxed whitespace-pre-wrap text-fg-2', live && !open && 'max-h-28 overflow-hidden [mask-image:linear-gradient(to_top,black_60%,transparent)] flex flex-col justify-end')}>
          {live && !open ? text.slice(-900) : text}
        </div>
      )}
    </div>
  );
}

const TOOL_ICON: Record<string, any> = {
  Bash: Terminal, Shell: Terminal, BashOutput: Terminal, KillShell: Terminal, Read: FileText, Write: FilePen, Edit: FilePen, MultiEdit: FilePen,
  Glob: FolderTree, LS: FolderTree, Grep: Search, WebFetch: Globe, WebSearch: Globe, TodoWrite: ListTodo, Task: Bot, Skill: Boxes, AskUserQuestion: ShieldQuestion,
};
const TOOL_LABEL: Record<string, string> = { Bash: 'Ran', Read: 'Read', Write: 'Wrote', Edit: 'Edited', MultiEdit: 'Edited', Glob: 'Listed', LS: 'Listed', Grep: 'Searched', WebFetch: 'Fetched', WebSearch: 'Searched the web', TodoWrite: 'Updated to-dos', Task: 'Subagent', Skill: 'Loaded skill' };

function ToolCard({ b }: { b: Extract<Block, { t: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const Icon = TOOL_ICON[b.name] ?? (b.name.startsWith('mcp__') ? Network : Wrench);
  const running = !b.done;
  const diff = b.diff;
  const hasBody = !!(b.result || diff);
  const showDiff = diff && (open || diff.lines.length <= 14);
  return (
    <div className={clsx('overflow-hidden rounded-xl border bg-card/60', b.isError ? 'border-err/40' : 'border-line', b.sub && 'ml-6')}>
      <button onClick={() => hasBody && setOpen(!open)} className="flex w-full min-w-0 items-center gap-2.5 px-3.5 py-2 text-left text-[13px]">
        {running ? <Spinner size={13} /> : <Icon size={14} className={clsx('shrink-0', b.isError ? 'text-err' : 'text-fg-2')} />}
        <span className="shrink-0 font-medium">{TOOL_LABEL[b.name] ?? b.name.replace(/^mcp__/, '').replace(/__/g, ' · ')}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted">{b.summary}</span>
        {diff && (
          <span className="shrink-0 font-mono text-[11.5px]">
            <span className="text-ok">+{diff.added}</span> <span className="text-err">−{diff.removed}</span>
          </span>
        )}
        {hasBody && <ChevronDown size={14} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-180')} />}
      </button>
      {showDiff && <DiffView diff={diff!} />}
      {!diff && b.result && (open || b.isError) && (
        <pre className={clsx('max-h-80 overflow-auto border-t border-line bg-code px-4 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap', b.isError ? 'text-err' : 'text-fg-2')}>{b.result}</pre>
      )}
    </div>
  );
}

function DiffView({ diff }: { diff: NonNullable<Extract<Block, { t: 'tool' }>['diff']> }) {
  return (
    <div className="max-h-96 overflow-auto border-t border-line bg-code py-1.5 font-mono text-[12px] leading-[1.55]">
      {diff.lines.map((l, i) => (
        <div key={i} className={clsx('flex whitespace-pre', l.kind === '+' && 'bg-[var(--add)]', l.kind === '-' && 'bg-[var(--del)]')}>
          <span className="w-12 shrink-0 pr-3 text-right text-muted/70 select-none">{l.n || ''}</span>
          <span className={clsx('w-4 shrink-0 select-none', l.kind === '+' ? 'text-ok' : l.kind === '-' ? 'text-err' : 'text-muted')}>{l.kind === ' ' ? '' : l.kind}</span>
          <span className="pr-4">{l.text}</span>
        </div>
      ))}
      {diff.more > 0 && <div className="px-4 py-1 text-muted">… {diff.more} more lines</div>}
    </div>
  );
}

/** Team mode: each agent working on part of the task, live. */
function TeamCard({ b }: { b: Extract<Block, { t: 'team' }> }) {
  const [open, setOpen] = useState<string | null>(null);
  const done = b.workers.filter((w) => w.status === 'done').length;
  return (
    <div className="rounded-xl border border-line bg-bg-2/70 p-3">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
        <Users size={14} className="text-accent" /> Team of {b.workers.length} agents
        <span className="font-normal text-muted">
          · {done}/{b.workers.length} done
        </span>
      </div>
      <ul className="space-y-1">
        {b.workers.map((w) => (
          <li key={w.id} className="text-[12.5px]">
            <button className="flex w-full items-center gap-2 text-left" onClick={() => setOpen(open === w.id ? null : w.id)} disabled={!w.report}>
              {w.status === 'working' ? <Loader2 size={13} className="shrink-0 animate-spin text-accent" /> : w.status === 'done' ? <Check size={13} className="shrink-0 text-ok" /> : w.status === 'failed' ? <X size={13} className="shrink-0 text-err" /> : <Circle size={13} className="shrink-0 text-muted" />}
              <span className="shrink-0 font-medium">{w.title}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{w.status === 'working' ? w.activity ?? 'starting…' : w.status === 'waiting' ? 'waiting for another agent' : `${w.tools} tool uses${w.model ? ` · ${w.model}` : ''}`}</span>
            </button>
            {open === w.id && w.report && <div className="mt-1 ml-5 rounded-lg bg-bg px-3 py-2 text-[12.5px]"><Markdown text={w.report} /></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Todos({ todos }: { todos: { content: string; status: string }[] }) {
  if (!todos.length) return null;
  const done = todos.filter((t) => t.status === 'completed').length;
  return (
    <div className="rounded-xl border border-line bg-card/60 px-4 py-3">
      <div className="mb-2 flex items-center gap-2 text-[12.5px] font-medium text-fg-2">
        <ListTodo size={14} /> To-dos <span className="text-muted">{done}/{todos.length}</span>
      </div>
      <ul className="space-y-1 text-[13.5px]">
        {todos.map((t, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className={clsx('mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border', t.status === 'completed' ? 'border-ok bg-ok text-white' : t.status === 'in_progress' ? 'border-accent' : 'border-line-2')}>
              {t.status === 'completed' && <Check size={9} strokeWidth={3} />}
              {t.status === 'in_progress' && <span className="pulse h-1.5 w-1.5 rounded-full bg-accent" />}
            </span>
            <span className={clsx(t.status === 'completed' && 'text-muted line-through', t.status === 'in_progress' && 'font-medium')}>{t.content}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AskCard({ b }: { b: Extract<Block, { t: 'ask' }> }) {
  const [text, setText] = useState('');
  const r = b.req;
  const reply = (value: number | string) => api('/api/answer', { id: b.id, value });
  if (b.answer !== undefined)
    return (
      <div className="flex items-center gap-2 text-[12.5px] text-muted">
        <ShieldQuestion size={13} /> {r.kind === 'permission' ? `${r.tool ?? 'Action'}:` : r.question} <span className="text-fg-2">{b.answer || '(no answer)'}</span>
      </div>
    );
  if (r.install)
    return (
      <div className="space-y-3 rounded-xl border border-accent/50 bg-card p-4 shadow-pop" role="group" aria-label={r.question}>
        <div className="flex items-center gap-2 text-[13.5px] font-semibold">
          <Download size={15} className="text-accent" /> {r.question}
        </div>
        <InstallDetails req={r} />
        <InstallButtons id={b.id} req={r} />
      </div>
    );
  return (
    <div className="rounded-xl border border-accent/50 bg-card p-4 shadow-pop">
      <div className="mb-2 flex items-center gap-2 text-[13.5px] font-semibold">
        <ShieldQuestion size={15} className="text-accent" /> {r.kind === 'permission' ? `Allow ${r.tool ?? 'this action'}?` : r.question}
      </div>
      {r.kind === 'permission' && r.question && <div className="mb-2 text-[13px] text-fg-2">{r.question}</div>}
      {r.detail && <pre className="mb-3 max-h-60 overflow-auto rounded-lg border border-line bg-code px-3 py-2 font-mono text-[12px] whitespace-pre-wrap">{r.detail}</pre>}
      {r.kind === 'text' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void reply(text);
          }}
          className="flex gap-2"
        >
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} className="flex-1 rounded-lg border border-line-2 bg-bg px-3 py-1.5 text-[13.5px] outline-none focus:border-accent" />
          <Button variant="primary" type="submit">
            Send
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {(r.options ?? ['Yes', 'No']).map((o, i) => (
            <Button key={i} size="sm" variant={i === (r.def ?? 0) ? 'primary' : /^no\b|deny|don't/i.test(o) ? 'ghost' : 'outline'} onClick={() => reply(i)}>
              {o}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

const ART_ICON: Record<string, any> = { html: Code2, react: Code2, svg: ImageIcon, markdown: FileText, mermaid: Network, code: FileCode2, project: Boxes };
const ART_LABEL: Record<string, string> = { html: 'Web page', react: 'React component', svg: 'Image', markdown: 'Document', mermaid: 'Diagram', code: 'Code', project: 'Project' };

function ArtifactCard({ art, artKey, versionOf }: { art: Artifact; artKey: string; versionOf: Props['versionOf'] }) {
  const panel = useStore((s) => s.panel);
  const setPanel = useStore((s) => s.setPanel);
  const Icon = ART_ICON[art.type] ?? FileCode2;
  const v = versionOf(artKey);
  const selected = panel.open && panel.tab === 'artifact' && panel.artifactKey === artKey;
  const lines = art.type === 'project' ? `${art.files?.length ?? 0} files` : `${art.content.split('\n').length} lines`;
  return (
    <button
      onClick={() => setPanel({ open: !selected || !panel.open, tab: 'artifact', artifactKey: artKey, adhoc: null })}
      className={clsx('my-3 flex w-full max-w-md items-center gap-3 rounded-xl border bg-card p-2.5 text-left transition-colors hover:border-line-2 hover:bg-hover', selected ? 'border-accent/70' : 'border-line')}
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line bg-bg-2 text-fg-2">{art.complete ? <Icon size={19} /> : <Spinner size={16} />}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{art.title}</span>
        <span className="block truncate text-[12px] text-muted">
          {art.complete ? `${ART_LABEL[art.type]} · ${lines}${v.versions > 1 ? ` · version ${v.version} of ${v.versions}` : ''}` : `Writing… ${lines}`}
        </span>
      </span>
    </button>
  );
}

/** Under a chat reply whose request needs to run something: move the chat to Code mode and do it there. */
function DoInCode({ conv }: { conv: Conversation }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-accent/40 bg-accent-soft/30 px-4 py-3 text-[13px]" role="group" aria-label="Do it in Code mode">
      <TerminalSquare size={16} className="shrink-0 text-accent" />
      <div className="min-w-0 flex-1 text-fg-2">
        Chat can't install, build or run anything. Code mode can: CruzCode works in {conv.folder ? 'this chat\u2019s project folder' : 'a new project folder'} on your computer and carries out this request.
      </div>
      <Button
        size="sm"
        variant="primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await chatToCode(conv.id, true);
          setBusy(false);
        }}
      >
        {busy ? <Spinner /> : <Code2 size={14} />} Do it in Code mode
      </Button>
    </div>
  );
}

/** Under a Code-mode reply: files the AI deleted this turn, kept in Recently Deleted, with Restore. */
function KeptNote({ id, label, count }: { id: string; label: string; count: number }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  return (
    <div className="flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-line bg-bg-2 px-3 py-2 text-[12.5px] text-fg-2">
      <Trash2 size={13} className="shrink-0 text-muted" />
      <span>
        The AI deleted {count === 1 ? <b className="font-medium">{label}</b> : `${count} files`}. CruzCode kept {count === 1 ? 'it' : 'them'} in Recently Deleted for 7 days.
      </span>
      {state === 'done' ? (
        <span className="text-ok">Restored</span>
      ) : (
        <button
          disabled={state === 'busy'}
          className="text-accent hover:underline disabled:opacity-60"
          onClick={async () => {
            setState('busy');
            const r = await restoreItem(id);
            setState(r ? 'done' : 'idle');
          }}
        >
          {state === 'busy' ? 'Restoring…' : 'Restore'}
        </button>
      )}
      <button className="text-muted hover:text-fg hover:underline" onClick={() => useStore.getState().setView({ kind: 'trash' })}>
        Recently Deleted
      </button>
    </div>
  );
}
