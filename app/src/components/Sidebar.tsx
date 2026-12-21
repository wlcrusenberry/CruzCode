// Left sidebar: new chat, search, Projects, starred and recent conversations by date, connection status.
import { pickFolder } from './FolderPicker';
import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { Plus, Search, FolderKanban, Star, MoreHorizontal, Pencil, Trash2, PanelLeftClose, Settings, Code2, FolderInput, MessageSquare } from 'lucide-react';
import { useStore, activeConn } from '../store';
import { api } from '../api';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { CruzMark, Menu, Dot, Kbd } from './ui';
import type { ConversationMeta } from '../types';
import { kbd } from '../lib/platform';

const DAY = 86400000;
function group(list: ConversationMeta[]) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const t = start.getTime();
  const g: [string, ConversationMeta[]][] = [['Today', []], ['Yesterday', []], ['Previous 7 days', []], ['Previous 30 days', []], ['Older', []]];
  for (const c of list) {
    const u = c.updatedAt;
    const i = u >= t ? 0 : u >= t - DAY ? 1 : u >= t - 7 * DAY ? 2 : u >= t - 30 * DAY ? 3 : 4;
    g[i][1].push(c);
  }
  return g.filter(([, l]) => l.length);
}

export function Sidebar() {
  const server = useStore((s) => s.server);
  const convId = useStore((s) => s.convId);
  const view = useStore((s) => s.view);
  const lives = useStore((s) => s.lives);
  const st = useStore.getState();
  const [showAll, setShowAll] = useState(false);
  const convs = server?.conversations ?? [];
  const starred = convs.filter((c) => c.starred);
  const recent = useMemo(() => group(convs.filter((c) => !c.starred).slice(0, showAll ? 2000 : 60)), [convs, showAll]);
  const ac = activeConn(server);

  return (
    <div className="flex h-full w-[264px] shrink-0 flex-col border-r border-line bg-sidebar [[role=dialog]_&]:w-full pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex h-12 items-center gap-2 px-3 pl-4" data-tauri-drag-region>
        <CruzMark size={22} />
        <span className="font-serif text-[19px] tracking-tight">CruzCode</span>
        <div className="flex-1" />
        <button
          onClick={() => (useStore.getState().drawer ? useStore.setState({ drawerOpen: false }) : (useStore.setState({ sidebarOpen: false }), localStorage.setItem('cruz.sidebar', '0')))}
          className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg [html.touch_&]:p-2.5"
          title={`Hide sidebar (${kbd('⌘B')})`}
        >
          <PanelLeftClose size={16} />
        </button>
      </div>
      <div className="space-y-0.5 px-2">
        <NavBtn icon={<Plus size={16} className="text-accent" />} label="New chat" hint={kbd('⌘N')} onClick={() => st.newChat()} strong />
        <NavBtn icon={<Code2 size={16} />} label="New coding project" onClick={async () => {
          const r = await pickFolder({ prompt: 'Choose (or create) the folder for your project' });
          if (r.path) st.newChat({ mode: 'project', folder: r.path });
        }} />
        <NavBtn icon={<Search size={16} />} label="Search" hint={kbd('⌘K')} onClick={() => st.setModal({ kind: 'search' })} />
        <NavBtn icon={<FolderKanban size={16} />} label="Projects" active={view.kind === 'projects' || view.kind === 'project'} onClick={() => st.setView({ kind: 'projects' })} />
        <NavBtn icon={<Trash2 size={16} />} label="Recently Deleted" active={view.kind === 'trash'} onClick={() => st.setView({ kind: 'trash' })} />
      </div>
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {starred.length > 0 && <Section title="Starred" items={starred} convId={convId} lives={lives} />}
        {recent.map(([title, items]) => (
          <Section key={title} title={title} items={items} convId={convId} lives={lives} />
        ))}
        {!convs.length && <div className="px-3 py-6 text-center text-[12.5px] text-muted">Your conversations will appear here.</div>}
        {convs.length > 60 && !showAll && (
          <button onClick={() => setShowAll(true)} className="w-full px-3 py-2 text-left text-[12.5px] text-muted hover:text-fg">
            Show all {convs.length}…
          </button>
        )}
      </div>
      <div className="border-t border-line p-2">
        <button data-tour="connection" onClick={() => st.setModal({ kind: 'settings', tab: 'connections' })} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-hover" title={ac?.conn?.error || ac?.conn?.baseUrl}>
          <Dot state={!ac?.profile ? 'off' : ac.conn?.checking ? 'wait' : ac.conn?.ok ? 'ok' : 'err'} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{ac?.profile?.label ?? 'No model connected'}</span>
            <span className="block truncate text-[11.5px] text-muted">{ac?.profile ? (ac.conn?.ok ? `${ac.conn.models.length} models · ${ac.profile.model || 'auto'}` : ac.conn?.checking ? 'Connecting…' : ac.conn?.error || 'Not connected') : 'Click to connect'}</span>
          </span>
          <span data-tour="settings" onClick={(e) => (e.stopPropagation(), st.setModal({ kind: 'settings' }))} className="rounded-md p-1 text-muted hover:bg-line hover:text-fg" title={`Settings (${kbd('⌘,')})`}>
            <Settings size={15} />
          </span>
        </button>
      </div>
    </div>
  );
}

function NavBtn({ icon, label, hint, onClick, active, strong }: { icon: any; label: string; hint?: string; onClick: () => void; active?: boolean; strong?: boolean }) {
  return (
    <button onClick={onClick} className={clsx('group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13.5px] hover:bg-hover', active ? 'bg-hover text-fg' : 'text-fg-2 hover:text-fg', strong && 'font-medium text-fg')}>
      {icon}
      <span className="flex-1 text-left">{label}</span>
      {hint && <span className="text-[11px] text-muted opacity-0 group-hover:opacity-100 [html.touch_&]:hidden">{hint}</span>}
    </button>
  );
}

function Section({ title, items, convId, lives }: { title: string; items: ConversationMeta[]; convId: string | null; lives: Record<string, unknown> }) {
  return (
    <div className="mb-3">
      <div className="px-3 pb-1 text-[11.5px] font-medium text-muted">{title}</div>
      {items.map((c) => (
        <ConvRow key={c.id} c={c} active={c.id === convId} live={!!lives[c.id]} />
      ))}
    </div>
  );
}

function ConvRow({ c, active, live }: { c: ConversationMeta; active: boolean; live: boolean }) {
  const st = useStore.getState();
  const server = useStore((s) => s.server);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(c.title);
  const update = (patch: any) => api(`/api/conversations/${c.id}/update`, patch);
  return (
    <div className={clsx('group relative flex items-center rounded-lg', active ? 'bg-hover' : 'hover:bg-hover/70')}>
      {renaming ? (
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => (setRenaming(false), title.trim() && title !== c.title && update({ title: title.trim() }))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') (setTitle(c.title), setRenaming(false));
          }}
          className="mx-1 my-0.5 w-full rounded-md border border-line-2 bg-bg px-2 py-1 text-[13px] outline-none"
        />
      ) : (
        <button onClick={() => st.openConversation(c.id)} className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left text-[13px]" title={c.preview}>
          {c.mode === 'project' ? <Code2 size={13} className="shrink-0 text-muted" /> : null}
          <span className={clsx('truncate', active ? 'text-fg' : 'text-fg-2')}>{c.title}</span>
          {live && <span className="pulse ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
        </button>
      )}
      {!renaming && (
        <Menu
          align="right"
          className="absolute right-1 opacity-0 group-hover:opacity-100 [&:has(div.absolute)]:opacity-100"
          trigger={() => (
            <button className="rounded-md p-1 text-muted hover:bg-line hover:text-fg">
              <MoreHorizontal size={15} />
            </button>
          )}
          items={() => [
            { label: c.starred ? 'Unstar' : 'Star', icon: <Star size={14} />, onClick: () => update({ starred: !c.starred }) },
            { label: 'Rename', icon: <Pencil size={14} />, onClick: () => setRenaming(true) },
            ...(server?.projects.length
              ? [{ divider: true, label: '' }, ...server.projects.slice(0, 8).map((p) => ({ label: `Move to ${p.name}`, icon: <FolderInput size={14} />, checked: c.projectId === p.id, onClick: () => update({ projectId: c.projectId === p.id ? null : p.id }) }))]
              : []),
            { divider: true, label: '' },
            {
              label: 'Delete',
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: async () => {
                if (!confirm(`Delete “${c.title}”? ${HOLD_NOTE}`)) return;
                const open = useStore.getState().convId === c.id;
                const r = await api(`/api/conversations/${c.id}/delete`, {});
                if (open) st.newChat();
                deletedToast(`“${c.title}”`, r.trashed, { reopen: open });
              },
            },
          ]}
        />
      )}
    </div>
  );
}

export { MessageSquare, Kbd };
