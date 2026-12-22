// The conversation: header, messages on the current branch, the turn streaming in, and the message box.
import { sure } from './Ask';
import { ErrorBoundary } from './ErrorBoundary';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { ArrowDown, Star, MoreHorizontal, Download, Pencil, Trash2, PanelRight, FolderOpen, Package, Code2, FolderTree, Eye, Terminal, Boxes, Sparkles, LayoutTemplate, Bug, FileCode2, ShieldCheck, ChevronDown, GitBranch, MessageSquare, Upload, History } from 'lucide-react';
import { useStore, branchPath } from '../store';
import { api, reveal, openPath } from '../api';
import { chatToCode } from '../lib/tocode';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { BotFace, BotWelcome } from './Bots';
import { Message } from './Message';
import { TrustNotice } from './TrustNotice';
import { Composer } from './Composer';
import { Menu, Button, CruzMark, Spinner } from './ui';
import type { Node, PermissionMode } from '../types';
import { collectArtifacts } from '../lib/artifacts';
import { isBuild } from '../lib/appstate';
import { IdeaLink, MODE_INFO, modeOf } from './BuildModes';
import { checkApplication, useIsChecking } from './AppChecks';
import { setAutoApprove } from '../lib/autoapprove';
import { kbd, PACKAGE, FILE_MANAGER, THIS_COMPUTER } from '../lib/platform';

export function useArtifacts() {
  const conv = useStore((s) => s.conv);
  const live = useStore((s) => s.live);
  return useMemo(() => {
    const path = branchPath(conv);
    const nodes = path
      .filter((n) => n.role === 'assistant')
      .map((n) => {
        const blocks = live && live.node === n.id ? live.blocks : (n.blocks ?? []);
        return { id: n.id, text: blocks.filter((b) => b.t === 'text').map((b: any) => b.text).join('\n\n') };
      });
    const byId = collectArtifacts(nodes);
    const byKey = new Map<string, ReturnType<typeof collectArtifacts> extends Map<string, infer V> ? V extends (infer U)[] ? U : never : never>();
    for (const list of byId.values()) for (const v of list) byKey.set(v.key, v);
    return { byId, byKey };
  }, [conv, live]);
}

export function ChatView() {
  const conv = useStore((s) => s.conv);
  const convId = useStore((s) => s.convId);
  const live = useStore((s) => s.live);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const path = useMemo(() => branchPath(conv), [conv]);
  const { byKey } = useArtifacts();
  const liveHere = live && conv && live.conv === conv.id ? live : null;

  const versionOf = useCallback((key: string) => {
    const v = byKey.get(key);
    return { version: v?.version ?? 1, versions: v?.versions ?? 1 };
  }, [byKey]);

  // open the panel on an artifact as it starts streaming, like Claude does
  const autoOpened = useRef(new Set<string>());
  useEffect(() => {
    if (!liveHere) return;
    for (const [key, v] of byKey) {
      if (v.nodeId === liveHere.node && !autoOpened.current.has(key)) {
        autoOpened.current.add(key);
        useStore.getState().setPanel({ open: true, tab: 'artifact', artifactKey: key, adhoc: null });
      }
    }
  }, [byKey, liveHere]);

  // stay pinned to the bottom while a reply streams, unless the user scrolled up
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [conv, live, atBottom]);
  useEffect(() => {
    setAtBottom(true);
    setEditing(null);
  }, [convId]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };

  const editLast = () => {
    const last = [...path].reverse().find((n) => n.role === 'user');
    if (last && !live) setEditing({ id: last.id, text: last.content });
  };
  useEffect(() => {
    const h = () => editLast();
    window.addEventListener('cruz:editLast', h);
    return () => window.removeEventListener('cruz:editLast', h);
  });

  if (!conv) return <Welcome />;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <ChatHeader />
      <div ref={scroller} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[var(--chat-width,768px)] flex-col gap-7 px-6 pt-6 pb-10 [html[data-device=phone]_&]:gap-5 [html[data-device=phone]_&]:px-3 [html[data-device=phone]_&]:pt-4">
          {path.length === 0 && <EmptyConversation mode={conv.mode} build={conv.build} folder={conv.folder} />}
          {path.map((n, i) => (
            <ErrorBoundary key={n.id} label="This message" resetKey={n.content.length + (n.blocks?.length ?? 0) + (liveHere?.node === n.id ? liveHere.blocks.length : 0)}>
            <Message
              node={n}
              conv={conv}
              live={liveHere && liveHere.node === n.id ? liveHere : null}
              isLast={i === path.length - 1}
              onEdit={live ? undefined : (x: Node) => setEditing({ id: x.id, text: x.content })}
              versionOf={versionOf}
            />
            </ErrorBoundary>
          ))}
        </div>
      </div>
      <div className="relative mx-auto w-full max-w-[var(--chat-width,768px)] px-5 pb-4">
        {!atBottom && (
          <button title="Jump to the latest message" aria-label="Jump to the latest message" onClick={() => (setAtBottom(true), scroller.current && (scroller.current.scrollTop = scroller.current.scrollHeight))} className="absolute -top-11 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-card text-fg-2 shadow-pop hover:text-fg">
            <ArrowDown size={15} />
          </button>
        )}
        <TrustNotice conv={conv} />
        <Composer key={conv?.id ?? 'new'} conv={conv} editing={editing && conv?.nodes[editing.id] ? editing : null} onCancelEdit={() => setEditing(null)} onEditLast={editLast} />
        <div className="mt-1.5 text-center text-[11px] text-muted">CruzCode runs on your own model. It can make mistakes; check important work.</div>
      </div>
    </div>
  );
}

const MODES: { id: PermissionMode; label: string; hint: string }[] = [
  { id: 'default', label: 'Ask', hint: 'Ask before edits and commands' },
  { id: 'acceptEdits', label: 'Auto-edit', hint: 'Edit files freely, ask before commands' },
  { id: 'plan', label: 'Plan', hint: 'Read only; propose a plan first' },
  { id: 'yolo', label: 'Auto-approve', hint: 'Never ask: writes, deletes and runs commands on its own' },
];

function ChatHeader() {
  const conv = useStore((s) => s.conv)!;
  const server = useStore((s) => s.server);
  const panel = useStore((s) => s.panel);
  const setPanel = useStore((s) => s.setPanel);
  const contextPct = useStore((s) => s.contextPct);
  const project = server?.projects.find((p) => p.id === conv.projectId);
  const bot = conv.mode === 'chat' ? server?.bots?.find((b) => b.id === conv.botId) : undefined;
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(conv.title);
  useEffect(() => setTitle(conv.title), [conv.title]);
  const update = (patch: any) => api(`/api/conversations/${conv.id}/update`, patch);
  const exportAs = async (format: 'md' | 'json') => {
    const r = await api('/api/conversations/' + conv.id + '/export', { format });
    if (r.path) useStore.getState().toast(`Exported to ${r.path}`, 'ok');
  };
  const del = async () => {
    if (!(await sure(`Delete “${conv.title}”? ${HOLD_NOTE}`, 'Delete'))) return;
    const r = await api(`/api/conversations/${conv.id}/delete`, {});
    useStore.getState().newChat();
    deletedToast(`“${conv.title}”`, r.trashed, { reopen: true });
  };
  const proj = conv.mode === 'project';
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line/70 px-4 [html[data-device=phone]_&]:gap-0.5 [html[data-device=phone]_&]:px-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {project && (
          <button onClick={() => useStore.getState().setView({ kind: 'project', id: project.id })} className="max-w-[160px] truncate text-[13px] text-muted hover:text-fg [html[data-device=phone]_&]:hidden">
            {project.name} /
          </button>
        )}
        {bot && (
          <button onClick={() => useStore.getState().setView({ kind: 'bot', id: bot.id })} title={`Chat with ${bot.name}. Open its page.`} aria-label={`Open ${bot.name}`} className="shrink-0 rounded-lg hover:opacity-80">
            <BotFace icon={bot.icon} color={bot.color} size={24} />
          </button>
        )}
        {renaming ? (
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => (setRenaming(false), title.trim() && title !== conv.title && update({ title: title.trim() }))}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            className="min-w-0 flex-1 rounded-md border border-line-2 bg-bg px-2 py-0.5 text-[14px] outline-none"
          />
        ) : (
          <button onClick={() => setRenaming(true)} className="min-w-0 truncate rounded-md px-1.5 py-0.5 text-[14px] font-medium hover:bg-hover" title="Rename">
            {conv.title}
          </button>
        )}
        {proj && conv.folder && !isBuild(conv) && (
          <button onClick={() => reveal(conv.folder!)} className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-muted hover:bg-hover hover:text-fg [html[data-device=phone]_&]:hidden [html[data-device=tablet]_&]:hidden" title={conv.folder}>
            <FolderOpen size={13} /> <span className="max-w-[180px] truncate">{conv.folder.replace(server?.home ?? '', '~')}</span>
          </button>
        )}
      </div>
      {isBuild(conv) ? <BuildHeader /> : !bot && <ModeToggle conv={conv} />}
      {proj && (
        <Menu
          align="right"
          width={300}
          trigger={() => {
            const m = MODES.find((x) => x.id === (conv.permissionMode ?? 'default')) ?? MODES[0];
            return (
              <button title={m.hint} className={clsx('flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[12px] whitespace-nowrap', m.id === 'yolo' ? 'border-err/50 text-err' : 'border-line text-fg-2 hover:text-fg')}>
                {!(isBuild(conv) && panel.open) && <ShieldCheck size={13} />} <span className="[html[data-device=phone]_&]:hidden">{m.label}</span> <ChevronDown size={12} className="opacity-60" />
              </button>
            );
          }}
          items={MODES.map((m) => ({ label: m.label, hint: m.hint, checked: (conv.permissionMode ?? 'default') === m.id, onClick: () => void (m.id === 'yolo' ? setAutoApprove(conv, true, update) : update({ permissionMode: m.id })) }))}
        />
      )}
      {contextPct > 0 && !(isBuild(conv) && panel.open && contextPct < 55) && (
        <div className="hidden items-center gap-1.5 text-[11px] text-muted md:flex" title={`About ${contextPct}% of the model's context window is used. Older parts are summarized automatically when it fills.`}>
          <div className="h-1.5 w-12 overflow-hidden rounded-full bg-line">
            <div className={clsx('h-full rounded-full', contextPct > 80 ? 'bg-err' : contextPct > 55 ? 'bg-warn' : 'bg-ok')} style={{ width: `${Math.max(3, contextPct)}%` }} />
          </div>
          {contextPct}%
        </div>
      )}
      {proj && !isBuild(conv) && (
        <>
          <Button variant="ghost" size="sm" onClick={() => useStore.getState().setModal({ kind: 'package' })} title={`Package this project as ${PACKAGE.short}`}>
            <Package size={14} /> <span className={clsx('[html[data-device=phone]_&]:hidden', panel.open && 'hidden 2xl:inline')}>Package</span>
          </Button>
          <Button variant="ghost" size="icon" title="Project files" onClick={() => setPanel({ open: !(panel.open && panel.tab === 'files'), tab: 'files' })} className={clsx(panel.open && panel.tab === 'files' && 'text-accent')}>
            <FolderTree size={16} />
          </Button>
          <Button variant="ghost" size="icon" title="Git" onClick={() => setPanel({ open: !(panel.open && panel.tab === 'git'), tab: 'git' })} className={clsx(panel.open && panel.tab === 'git' && 'text-accent')}>
            <GitBranch size={16} />
          </Button>
          <Button variant="ghost" size="icon" title="Checkpoints: go back to any earlier point" onClick={() => setPanel({ open: !(panel.open && panel.tab === 'checkpoints'), tab: 'checkpoints' })} className={clsx(panel.open && panel.tab === 'checkpoints' && 'text-accent')}>
            <History size={16} />
          </Button>
          <Button variant="ghost" size="icon" title="Live preview" onClick={() => setPanel({ open: !(panel.open && panel.tab === 'preview'), tab: 'preview' })} className={clsx(panel.open && panel.tab === 'preview' && 'text-accent')}>
            <Eye size={16} />
          </Button>
        </>
      )}
      <Button variant="ghost" size="icon" title={isBuild(conv) ? 'Show or hide the app' : `Artifacts panel (${kbd('⌘\\')})`} onClick={() => (isBuild(conv) ? setPanel({ open: !panel.open }) : setPanel({ open: !(panel.open && panel.tab === 'artifact'), tab: 'artifact' }))} className={clsx(panel.open && panel.tab === 'artifact' && 'text-accent')}>
        <PanelRight size={16} />
      </Button>
      <Menu
        align="right"
        trigger={() => (
          <Button variant="ghost" size="icon" title="More">
            <MoreHorizontal size={16} />
          </Button>
        )}
        items={[
          { label: conv.starred ? 'Unstar' : 'Star', icon: <Star size={14} />, onClick: () => update({ starred: !conv.starred }) },
          { label: 'Rename', icon: <Pencil size={14} />, onClick: () => setRenaming(true) },
          { label: 'Export as Markdown', icon: <Download size={14} />, onClick: () => exportAs('md') },
          { label: 'Export as JSON', icon: <Download size={14} />, onClick: () => exportAs('json') },
          ...(proj && conv.folder
            ? [
                { divider: true, label: '' },
                { label: `Open folder in ${FILE_MANAGER}`, icon: <FolderOpen size={14} />, onClick: () => openPath(conv.folder!) },
                { label: 'Open in Terminal', icon: <Terminal size={14} />, onClick: () => openPath(conv.folder!, 'terminal') },
                { label: 'Open in VS Code', icon: <Code2 size={14} />, onClick: () => openPath(conv.folder!, 'vscode') },
                { label: 'Publish to GitHub', icon: <Upload size={14} />, onClick: () => useStore.getState().setModal({ kind: 'publish' }) },
              ]
            : []),
          { divider: true, label: '' },
          { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onClick: del },
        ]}
      />
    </div>
  );
}

/** In a Web App or Mobile App chat: what kind it is, and Check Application, always one click away. */
function BuildHeader() {
  const conv = useStore((s) => s.conv)!;
  const live = useStore((s) => s.live);
  const checking = useIsChecking();
  const wide = !useStore((s) => s.panel.open); // beside the preview there's little room: the title comes first
  const m = MODE_INFO[modeOf(conv)];
  return (
    <>
      <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-fg-2 [html[data-device=phone]_&]:hidden" title={m.hint}>
        <m.icon size={13} /> <span className="hidden 2xl:inline">{m.label}</span>
      </span>
      <Button size="sm" onClick={checkApplication} disabled={checking || !!live} aria-label="Check Application" title="Check Application: compare the app with the rules and look for problems">
        {checking ? <Spinner size={12} /> : <ShieldCheck size={13} />} <span className={clsx('[html[data-device=phone]_&]:hidden', !wide && 'hidden 2xl:inline')}>Check Application</span>
      </Button>
    </>
  );
}

/** Chat ↔ Code switch shown in every conversation's header; always reflects the live mode. */
function ModeToggle({ conv }: { conv: { id: string; mode: 'chat' | 'project'; folder?: string | null; title?: string } }) {
  const [busy, setBusy] = useState(false);
  const proj = conv.mode === 'project';
  const toChat = () => !proj || api(`/api/conversations/${conv.id}/update`, { mode: 'chat' });
  const toCode = async () => {
    if (proj) return;
    setBusy(true);
    await chatToCode(conv.id, false);
    setBusy(false);
  };
  return (
    <div className="flex shrink-0 items-center rounded-lg border border-line p-0.5 text-[12px]" role="group" aria-label="Chat or Code mode" title={proj ? 'Code mode: CruzCode can read, write and run code, install packages, and build apps in this folder.' : 'Chat mode: answers and artifacts only — no file or command access.'}>
      <button onClick={toChat} aria-pressed={!proj} className={clsx('flex items-center gap-1 rounded-md px-2 py-1', !proj ? 'bg-hover text-fg' : 'text-muted hover:text-fg')}>
        <MessageSquare size={13} /> <span className="[html[data-device=phone]_&]:hidden">Chat</span>
      </button>
      <button onClick={toCode} disabled={busy} aria-pressed={proj} className={clsx('flex items-center gap-1 rounded-md px-2 py-1', proj ? 'bg-hover text-fg' : 'text-muted hover:text-fg')}>
        {busy ? <Spinner size={12} /> : <Code2 size={13} />} <span className="[html[data-device=phone]_&]:hidden">Code</span>
      </button>
    </div>
  );
}

const GREETINGS = () => {
  const h = new Date().getHours();
  return h < 5 ? 'Up late?' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

const APP_STARTERS = {
  web: [
    { icon: LayoutTemplate, text: 'A booking page for a dog groomer: services with prices, a week of free times, and a form' },
    { icon: Boxes, text: 'A shared shopping list my family can log in to and tick off together' },
    { icon: Sparkles, text: 'A habit tracker with a weekly grid and streaks' },
    { icon: FileCode2, text: 'A unit converter for cooking: cups, grams, ounces and milliliters' },
  ],
  mobile: [
    { icon: Boxes, text: 'A plant watering reminder list: each plant shows the days until it needs water' },
    { icon: Sparkles, text: 'A workout timer with rounds, rest, and a big countdown' },
    { icon: LayoutTemplate, text: 'A tip calculator that splits the bill between friends' },
    { icon: FileCode2, text: 'A reading log: books, pages read today, and a yearly goal' },
  ],
  idea: [
    { icon: Sparkles, text: 'I run a small bakery and take orders by phone. It gets messy. What could help?' },
    { icon: Boxes, text: 'I want an app that helps my kids do their chores' },
    { icon: LayoutTemplate, text: 'I have an idea for an app but don’t know if it should be on phones or the web' },
    { icon: FileCode2, text: 'I want to track my car’s repairs and what they cost' },
  ],
};
const startersFor = (mode: 'chat' | 'project', build?: string) => (build && build in APP_STARTERS ? APP_STARTERS[build as keyof typeof APP_STARTERS] : STARTERS[mode]);

const STARTERS = {
  chat: [
    { icon: LayoutTemplate, text: 'Build a polished landing page for a coffee shop as an HTML artifact' },
    { icon: Sparkles, text: 'Make an interactive React dashboard with charts for monthly expenses' },
    { icon: Boxes, text: `Create a complete Pomodoro timer app as a project, with a README and a script to package it as ${PACKAGE.short}` },
    { icon: FileCode2, text: 'Explain how async/await works in JavaScript, with examples' },
  ],
  project: [
    { icon: Boxes, text: 'Scaffold a React + Vite + TypeScript to-do app here, install it, and make sure it builds' },
    { icon: Bug, text: 'Look around this project, run its tests, and fix anything that fails' },
    { icon: Package, text: `Package this project as ${PACKAGE.short}` },
    { icon: FileCode2, text: 'Explain how this codebase is organized' },
  ],
};

function fillComposer(t: string) {
  const ta = document.getElementById('composer') as HTMLTextAreaElement | null;
  if (!ta) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(ta, t);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.focus();
}

function EmptyConversation({ mode, build, folder }: { mode: 'chat' | 'project'; build?: string; folder?: string | null }) {
  return (
    <div className="flex flex-col items-center pt-[14vh] text-center">
      <CruzMark size={30} />
      <h2 className="mt-3 font-serif text-[26px]">{mode === 'project' && folder ? folder.split(/[\\/]/).pop() : 'New chat'}</h2>
      <p className="mt-1 max-w-md text-[13.5px] text-fg-2">
        {mode === 'project' ? 'CruzCode can read, write and run code in this folder. Describe what to build or change.' : 'Ask anything, or ask for a web page, app, document or diagram.'}
      </p>
      <div className="mt-6 grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
        {startersFor(mode, build).map((s) => (
          <button key={s.text} onClick={() => fillComposer(s.text)} className="flex items-start gap-2.5 rounded-xl border border-line px-3.5 py-2.5 text-left text-[13px] text-fg-2 hover:border-line-2 hover:bg-hover hover:text-fg">
            <s.icon size={15} className="mt-0.5 shrink-0 text-muted" />
            {s.text}
          </button>
        ))}
      </div>
    </div>
  );
}

function Welcome() {
  const server = useStore((s) => s.server);
  const draft = useStore((s) => s.draft);
  const project = server?.projects.find((p) => p.id === draft.projectId);
  const bot = server?.bots?.find((b) => b.id === draft.botId);
  const noConn = server && !server.profiles.length;
  const fill = fillComposer;
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col justify-center px-6 pb-[12vh]">
        {bot ? (
          <BotWelcome bot={bot} onStarter={fill} />
        ) : (
          <div className="mb-8 flex items-center justify-center gap-3">
            <CruzMark size={34} />
            <h1 className="font-serif text-[34px] font-normal tracking-tight text-fg">{project ? project.name : GREETINGS()}</h1>
          </div>
        )}
        {noConn ? (
          <ConnectPrompt />
        ) : (
          <>
            <Composer conv={null} autoFocus />
            {draft.mode === 'chat' && !bot && <IdeaLink />}
            {!bot && <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {startersFor(draft.mode, draft.build).map((s) => (
                <button key={s.text} onClick={() => fill(s.text)} className="flex items-start gap-2.5 rounded-xl border border-line px-3.5 py-2.5 text-left text-[13px] text-fg-2 hover:border-line-2 hover:bg-hover hover:text-fg">
                  <s.icon size={15} className="mt-0.5 shrink-0 text-muted" />
                  {s.text}
                </button>
              ))}
            </div>}
          </>
        )}
      </div>
    </div>
  );
}

function ConnectPrompt() {
  return (
    <div className="rounded-2xl border border-line bg-card p-6 text-center shadow-pop">
      <div className="text-[17px] font-semibold">Connect your model to start</div>
      <p className="mx-auto mt-2 max-w-md text-[13.5px] text-fg-2">Connect your Tiiny Pocket, Ollama on {THIS_COMPUTER} or another computer, or any OpenAI-compatible server. You can also add a cloud AI like Claude or ChatGPT with your own key; nothing goes to one unless you add it.</p>
      <Button variant="primary" className="mt-5" onClick={() => useStore.getState().setModal({ kind: 'settings', tab: 'connections' })}>
        Connect a model
      </Button>
    </div>
  );
}
