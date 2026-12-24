// Left sidebar: new chat, search, then two sections: Projects (with their chats) and Chats (starred, your categories,
// then recent by date). Both have categories of your own: + adds one; drag a project or chat onto one, or use its ⋯
// menu. Deleting a category never deletes what's in it. Connection status at the bottom.
import { sure } from './Ask';
import { pickFolder } from './FolderPicker';
import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { Plus, Search, FolderKanban, Star, MoreHorizontal, Pencil, Trash2, PanelLeftClose, Settings, Code2, Globe, Smartphone, FolderInput, ChevronRight, Folder, Tag, Bot, Cpu } from 'lucide-react';
import { useStore, activeConn } from '../store';
import { api } from '../api';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { useAdmin } from '../lib/admin';
import { SyncButton } from './Sync';
import { CruzMark, Menu, Dot } from './ui';
import type { Category, ConversationMeta, Project } from '../types';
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
  const isAdmin = useAdmin((s) => !!s.key);
  const hidden = useStore((s) => s.server?.rules?.hide);
  const shown = (part: string) => isAdmin || !hidden?.includes(part);
  const server = useStore((s) => s.server);
  const convId = useStore((s) => (s.view.kind === 'chat' ? s.convId : null)); // the one marked as open
  const view = useStore((s) => s.view);
  const lives = useStore((s) => s.lives);
  const st = useStore.getState();
  const [showAll, setShowAll] = useState(false);
  const convs = server?.conversations ?? [];
  // chats in a project are listed under it, in Projects; what a bot's schedule wrote is on the bot's page
  const loose = useMemo(() => convs.filter((c) => c.via !== 'schedule').filter((c) => !c.projectId || !server?.projects.some((p) => p.id === c.projectId)), [convs, server?.projects]);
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
        {shown('coding') && <NavBtn icon={<Code2 size={16} />} label="New coding project" onClick={async () => {
          const r = await pickFolder({ prompt: 'Choose (or create) the folder for your project' });
          if (r.path) st.newChat({ mode: 'project', folder: r.path });
        }} />}
        <NavBtn icon={<Search size={16} />} label="Search" hint={kbd('⌘K')} onClick={() => st.setModal({ kind: 'search' })} />
        {shown('bots') && <NavBtn icon={<Bot size={16} />} label="Bots" active={view.kind === 'bots' || view.kind === 'bot'} onClick={() => st.setView({ kind: 'bots' })} />}
        {shown('models') && server?.profiles.some((p) => p.type === 'tiiny') && <NavBtn icon={<Cpu size={16} />} label="Tiiny Models" active={view.kind === 'models'} onClick={() => st.setView({ kind: 'models' })} />}
        <NavBtn icon={<Trash2 size={16} />} label="Recently Deleted" active={view.kind === 'trash'} onClick={() => st.setView({ kind: 'trash' })} />
      </div>
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <ProjectsSection convs={convs} convId={convId} lives={lives} />
        <ChatsSection convs={loose} convId={convId} lives={lives} showAll={showAll} onShowAll={() => setShowAll(true)} />
      </div>
      <div className="border-t border-line p-2">
        <SyncButton />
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

// ---------- folding, and categories ----------

const FOLD_KEY = 'cruz.sidebar.folded';
function useFolded() {
  const [folded, setFolded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]'));
    } catch {
      return new Set();
    }
  });
  const toggle = (k: string) =>
    setFolded((f) => {
      const n = new Set(f);
      n.has(k) ? n.delete(k) : n.add(k);
      localStorage.setItem(FOLD_KEY, JSON.stringify([...n]));
      return n;
    });
  return { isOpen: (k: string, byDefault = true) => (folded.has(k) ? !byDefault : byDefault), toggle };
}

type Kind = 'projects' | 'chats';
const DRAG = 'application/x-cruz-item';
/** Put a project or chat in a category (null: none). */
function file(kind: Kind, id: string, categoryId: string | null) {
  const url = kind === 'projects' ? `/api/projects/${id}/update` : `/api/conversations/${id}/update`;
  return api(url, { categoryId }).catch((e) => useStore.getState().toast(e.message, 'err'));
}
const catApi = (body: any) => api('/api/categories', body).catch((e) => (useStore.getState().toast(e.message, 'err'), null));

/** A drop target for dragged projects or chats of this kind. */
function useDrop(kind: Kind, categoryId: string | null) {
  const [over, setOver] = useState(false);
  return {
    over,
    props: {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(`${DRAG}-${kind}`)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: React.DragEvent) => {
        setOver(false);
        const id = e.dataTransfer.getData(`${DRAG}-${kind}`);
        if (id) (e.preventDefault(), void file(kind, id, categoryId));
      },
    },
  };
}
const dragProps = (kind: Kind, id: string) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(`${DRAG}-${kind}`, id);
    e.dataTransfer.effectAllowed = 'move';
  },
});

/** "Move to category" menu entries for a project or chat. */
function categoryItems(kind: Kind, cats: Category[], current: string | null | undefined, id: string) {
  if (!cats.length) return [];
  const known = cats.some((c) => c.id === current) ? current : null;
  return [
    { divider: true, label: '' },
    ...cats.map((c) => ({ label: `In “${c.name}”`, icon: <Tag size={14} />, checked: known === c.id, onClick: () => void file(kind, id, known === c.id ? null : c.id) })),
    ...(known ? [{ label: 'No category', icon: <Tag size={14} />, onClick: () => void file(kind, id, null) }] : []),
  ];
}

function NewCategory({ kind, onDone }: { kind: Kind; onDone: () => void }) {
  const [name, setName] = useState('');
  const save = async () => {
    if (name.trim()) await catApi({ kind, name: name.trim() });
    onDone();
  };
  return (
    <input
      autoFocus
      value={name}
      placeholder={kind === 'projects' ? 'New project category' : 'New chat category'}
      aria-label="Category name"
      onChange={(e) => setName(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') (setName(''), onDone());
      }}
      className="mx-1 mb-1 w-[calc(100%-8px)] rounded-md border border-line-2 bg-bg px-2 py-1 text-[13px] outline-none focus:border-accent"
    />
  );
}

/** A section's title row: fold, the + for a new category, and a drop target for "no category". */
function SectionHead({ kind, title, open, onToggle, onAdd, onOpen }: { kind: Kind; title: string; open: boolean; onToggle: () => void; onAdd: () => void; onOpen?: () => void }) {
  const drop = useDrop(kind, null);
  return (
    <div {...drop.props} className={clsx('group flex items-center gap-1 rounded-md px-1.5 py-1', drop.over && 'bg-accent-soft')}>
      <button onClick={onToggle} className="flex flex-1 items-center gap-1 text-left text-[11.5px] font-semibold tracking-wide text-muted uppercase hover:text-fg" aria-expanded={open}>
        <ChevronRight size={12} className={clsx('transition-transform', open && 'rotate-90')} />
        {title}
      </button>
      {onOpen && (
        <button onClick={onOpen} className="rounded-md px-1.5 py-0.5 text-[11px] text-muted opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-fg [html.touch_&]:opacity-100" title="Open all projects">
          All
        </button>
      )}
      <button onClick={onAdd} className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg" title={`New ${kind === 'projects' ? 'project' : 'chat'} category`} aria-label={`New ${kind === 'projects' ? 'project' : 'chat'} category`}>
        <Plus size={14} />
      </button>
    </div>
  );
}

/** One category: fold, rename, delete (what's in it stays), and a drop target. */
function CategoryGroup({ kind, cat, count, open, onToggle, children }: { kind: Kind; cat: Category; count: number; open: boolean; onToggle: () => void; children: any }) {
  const drop = useDrop(kind, cat.id);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(cat.name);
  return (
    <div className="mb-0.5">
      <div {...drop.props} className={clsx('group relative flex items-center rounded-lg', drop.over ? 'bg-accent-soft' : 'hover:bg-hover/70')}>
        {renaming ? (
          <input
            autoFocus
            value={name}
            aria-label="Category name"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => (setRenaming(false), name.trim() && name !== cat.name && void catApi({ kind, id: cat.id, name: name.trim() }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') (setName(cat.name), setRenaming(false));
            }}
            className="mx-1 my-0.5 w-full rounded-md border border-line-2 bg-bg px-2 py-1 text-[13px] outline-none"
          />
        ) : (
          <button onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left text-[13px] text-fg-2" aria-expanded={open}>
            <ChevronRight size={13} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-90')} />
            <Folder size={13} className="shrink-0 text-accent" />
            <span data-own className="truncate font-medium">{cat.name}</span>
            <span className="text-[11px] text-muted">{count}</span>
          </button>
        )}
        {!renaming && (
          <Menu
            align="right"
            className="absolute right-1 opacity-0 group-hover:opacity-100 [&:has(div.absolute)]:opacity-100 [html.touch_&]:opacity-100"
            trigger={() => (
              <button className="rounded-md p-1 text-muted hover:bg-line hover:text-fg" aria-label={`${cat.name} options`} title="Category options">
                <MoreHorizontal size={15} />
              </button>
            )}
            items={() => [
              { label: 'Rename', icon: <Pencil size={14} />, onClick: () => setRenaming(true) },
              {
                label: 'Delete category',
                icon: <Trash2 size={14} />,
                danger: true,
                onClick: async () => {
                  const what = kind === 'projects' ? (count === 1 ? 'project stays; it just won’t be' : 'projects stay; they just won’t be') : count === 1 ? 'chat stays; it just won’t be' : 'chats stay; they just won’t be';
                  if (count && !(await sure(`Delete the category “${cat.name}”? Its ${count} ${what} in a category.`, 'Delete'))) return;
                  await catApi({ kind, id: cat.id, remove: true });
                },
              },
            ]}
          />
        )}
      </div>
      {open && <div className="ml-3 border-l border-line pl-1">{count ? children : <div className="px-2.5 py-1 text-[12px] text-muted">Drag {kind === 'projects' ? 'projects' : 'chats'} here</div>}</div>}
    </div>
  );
}

// ---------- Projects ----------

function ProjectsSection({ convs, convId, lives }: { convs: ConversationMeta[]; convId: string | null; lives: Record<string, unknown> }) {
  const server = useStore((s) => s.server);
  const view = useStore((s) => s.view);
  const f = useFolded();
  const [adding, setAdding] = useState(false);
  const projects = server?.projects ?? [];
  const cats = server?.categories?.projects ?? [];
  const sorted = [...projects].sort((a, b) => Number(!!b.starred) - Number(!!a.starred) || b.updatedAt - a.updatedAt);
  const inCat = (id: string) => sorted.filter((p) => p.categoryId === id);
  const none = sorted.filter((p) => !p.categoryId || !cats.some((c) => c.id === p.categoryId));
  const open = f.isOpen('projects');
  const row = (p: Project) => <ProjectRow key={p.id} p={p} cats={cats} chats={convs.filter((c) => c.projectId === p.id)} active={view.kind === 'project' && view.id === p.id} convId={convId} lives={lives} />;
  return (
    <div className="mb-3" data-tour="projects">
      <SectionHead kind="projects" title="Projects" open={open} onToggle={() => f.toggle('projects')} onAdd={() => (setAdding(true), !open && f.toggle('projects'))} onOpen={() => useStore.getState().setView({ kind: 'projects' })} />
      {open && (
        <>
          {adding && <NewCategory kind="projects" onDone={() => setAdding(false)} />}
          {cats.map((c) => (
            <CategoryGroup key={c.id} kind="projects" cat={c} count={inCat(c.id).length} open={f.isOpen(`pcat:${c.id}`)} onToggle={() => f.toggle(`pcat:${c.id}`)}>
              {inCat(c.id).map(row)}
            </CategoryGroup>
          ))}
          {none.map(row)}
          {!projects.length && (
            <button onClick={() => useStore.getState().setView({ kind: 'projects' })} className="w-full px-3 py-1.5 text-left text-[12.5px] text-muted hover:text-fg">
              No projects yet. Create one…
            </button>
          )}
        </>
      )}
    </div>
  );
}

function ProjectRow({ p, cats, chats, active, convId, lives }: { p: Project; cats: Category[]; chats: ConversationMeta[]; active: boolean; convId: string | null; lives: Record<string, unknown> }) {
  const f = useFolded();
  const open = f.isOpen(`proj:${p.id}`, false);
  const recent = [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <div>
      <div {...dragProps('projects', p.id)} className={clsx('group relative flex items-center rounded-lg', active ? 'bg-hover' : 'hover:bg-hover/70')}>
        <button onClick={() => f.toggle(`proj:${p.id}`)} className={clsx('rounded-md p-1 pl-1.5 text-muted hover:text-fg', !chats.length && 'invisible')} aria-label={open ? `Hide chats in ${p.name}` : `Show chats in ${p.name}`} aria-expanded={open}>
          <ChevronRight size={13} className={clsx('transition-transform', open && 'rotate-90')} />
        </button>
        <button onClick={() => useStore.getState().setView({ kind: 'project', id: p.id })} className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-7 text-left text-[13px]" title={p.description || p.name}>
          <FolderKanban size={13} className="shrink-0 text-muted" />
          <span data-own className={clsx('truncate', active ? 'text-fg' : 'text-fg-2')}>{p.name}</span>
          {p.starred && <Star size={11} className="shrink-0 fill-current text-accent" />}
          {chats.some((c) => lives[c.id]) && <span className="pulse ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
        </button>
        <Menu
          align="right"
          className="absolute right-1 opacity-0 group-hover:opacity-100 [&:has(div.absolute)]:opacity-100 [html.touch_&]:opacity-100"
          trigger={() => (
            <button className="rounded-md p-1 text-muted hover:bg-line hover:text-fg" aria-label={`${p.name} options`} title="Project options">
              <MoreHorizontal size={15} />
            </button>
          )}
          items={() => [
            { label: 'Open project', icon: <FolderKanban size={14} />, onClick: () => useStore.getState().setView({ kind: 'project', id: p.id }) },
            { label: p.starred ? 'Unstar' : 'Star', icon: <Star size={14} />, onClick: () => void api(`/api/projects/${p.id}/update`, { starred: !p.starred }) },
            ...(cats.length ? categoryItems('projects', cats, p.categoryId, p.id) : [{ divider: true, label: '' }, { label: 'Add a category with + above Projects', icon: <Tag size={14} />, disabled: true }]),
          ]}
        />
      </div>
      {open && chats.length > 0 && (
        <div className="ml-4 border-l border-line pl-1">
          {recent.slice(0, 8).map((c) => (
            <ConvRow key={c.id} c={c} active={c.id === convId} live={!!lives[c.id]} />
          ))}
          {recent.length > 8 && (
            <button onClick={() => useStore.getState().setView({ kind: 'project', id: p.id })} className="w-full px-2.5 py-1 text-left text-[12px] text-muted hover:text-fg">
              All {recent.length} chats…
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Chats ----------

function ChatsSection({ convs, convId, lives, showAll, onShowAll }: { convs: ConversationMeta[]; convId: string | null; lives: Record<string, unknown>; showAll: boolean; onShowAll: () => void }) {
  const server = useStore((s) => s.server);
  const f = useFolded();
  const [adding, setAdding] = useState(false);
  const cats = server?.categories?.chats ?? [];
  const known = (c: ConversationMeta) => !!c.categoryId && cats.some((x) => x.id === c.categoryId);
  const starred = convs.filter((c) => c.starred && !known(c));
  const rest = convs.filter((c) => !c.starred && !known(c));
  const recent = useMemo(() => group(rest.slice(0, showAll ? 2000 : 60)), [rest, showAll]);
  const open = f.isOpen('chats');
  return (
    <div>
      <SectionHead kind="chats" title="Chats" open={open} onToggle={() => f.toggle('chats')} onAdd={() => (setAdding(true), !open && f.toggle('chats'))} />
      {open && (
        <>
          {adding && <NewCategory kind="chats" onDone={() => setAdding(false)} />}
          {cats.map((cat) => {
            const items = convs.filter((c) => c.categoryId === cat.id).sort((a, b) => b.updatedAt - a.updatedAt);
            return (
              <CategoryGroup key={cat.id} kind="chats" cat={cat} count={items.length} open={f.isOpen(`ccat:${cat.id}`)} onToggle={() => f.toggle(`ccat:${cat.id}`)}>
                {items.map((c) => (
                  <ConvRow key={c.id} c={c} active={c.id === convId} live={!!lives[c.id]} />
                ))}
              </CategoryGroup>
            );
          })}
          <div className={clsx(cats.length > 0 && 'mt-2.5')}>
            {starred.length > 0 && <Section title="Starred" items={starred} convId={convId} lives={lives} />}
            {recent.map(([title, items]) => (
              <Section key={title} title={title} items={items} convId={convId} lives={lives} />
            ))}
          </div>
          {!convs.length && <div className="px-3 py-6 text-center text-[12.5px] text-muted">Your conversations will appear here.</div>}
          {rest.length > 60 && !showAll && (
            <button onClick={onShowAll} className="w-full px-3 py-2 text-left text-[12.5px] text-muted hover:text-fg">
              Show all {rest.length}…
            </button>
          )}
        </>
      )}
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
    <div {...(c.projectId ? {} : dragProps('chats', c.id))} className={clsx('group relative flex items-center rounded-lg', active ? 'bg-hover' : 'hover:bg-hover/70')}>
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
          {c.build === 'web' ? <Globe size={13} className="shrink-0 text-muted" aria-label="Web app" /> : c.build === 'mobile' ? <Smartphone size={13} className="shrink-0 text-muted" aria-label="Phone app" /> : c.mode === 'project' ? <Code2 size={13} className="shrink-0 text-muted" /> : null}
          <span data-own className={clsx('truncate', active ? 'text-fg' : 'text-fg-2')}>{c.title}</span>
          {live && <span className="pulse ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
        </button>
      )}
      {!renaming && (
        <Menu
          align="right"
          className="absolute right-1 opacity-0 group-hover:opacity-100 [&:has(div.absolute)]:opacity-100"
          trigger={() => (
            <button title="Chat options" aria-label="Chat options" className="rounded-md p-1 text-muted hover:bg-line hover:text-fg">
              <MoreHorizontal size={15} />
            </button>
          )}
          items={() => [
            { label: c.starred ? 'Unstar' : 'Star', icon: <Star size={14} />, onClick: () => update({ starred: !c.starred }) },
            { label: 'Rename', icon: <Pencil size={14} />, onClick: () => setRenaming(true) },
            ...(server?.projects.length
              ? [{ divider: true, label: '' }, ...server.projects.slice(0, 8).map((p) => ({ label: `Move to ${p.name}`, icon: <FolderInput size={14} />, checked: c.projectId === p.id, onClick: () => update({ projectId: c.projectId === p.id ? null : p.id }) }))]
              : []),
            ...(c.projectId ? [] : categoryItems('chats', server?.categories?.chats ?? [], c.categoryId, c.id)),
            { divider: true, label: '' },
            {
              label: 'Delete',
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: async () => {
                if (!(await sure(`Delete “${c.title}”? ${HOLD_NOTE}`, 'Delete'))) return;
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
