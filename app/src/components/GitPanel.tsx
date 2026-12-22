// Git for the project folder: changes and diffs, stage/unstage/discard, commit (with a suggested message),
// branches (switch, create, merge, delete), push/pull/fetch, and GitHub (connect, publish, clone).
import { baseName } from '../lib/platform';
import { askText, sure } from './Ask';
import { useCallback, useEffect, useState } from 'react';
import clsx from 'clsx';
import {
  GitBranch, GitCommitHorizontal, GitMerge, ArrowUp, ArrowDown, RefreshCw, Plus, Minus, Undo2, Check, ChevronDown, ChevronRight, Sparkles, Github, Trash2, Upload, Cloud, FolderGit2, X, Download,
} from 'lucide-react';
import { useStore } from '../store';
import { api, openUrl } from '../api';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { Button, Menu, Spinner, Toggle, inputCls } from './ui';
import type { MenuItem } from './ui';
import { kbd } from '../lib/platform';

type FileStatus = { path: string; orig?: string; index: string; work: string; staged: boolean; unstaged: boolean; untracked: boolean; conflicted: boolean };
type Status = {
  repo: boolean;
  gitMissing?: boolean;
  root?: string;
  branch?: string;
  detached?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  files: FileStatus[];
  remotes: { name: string; url: string; github: boolean }[];
  merging?: boolean;
  lastCommit?: { hash: string; subject: string };
};
type Branch = { name: string; current: boolean; remote: boolean; upstream?: string; track?: string; subject: string; date: string };
type Commit = { hash: string; author: string; date: string; subject: string; refs: string };
type GH = { login: string; name?: string; avatar?: string } | null;

const LETTER: Record<string, { t: string; c: string }> = {
  M: { t: 'M', c: 'text-warn' },
  A: { t: 'A', c: 'text-ok' },
  D: { t: 'D', c: 'text-err' },
  R: { t: 'R', c: 'text-accent' },
  C: { t: 'C', c: 'text-accent' },
  T: { t: 'T', c: 'text-warn' },
  U: { t: '!', c: 'text-err' },
  '?': { t: 'U', c: 'text-ok' },
};

export function GitPanel() {
  const conv = useStore((s) => s.conv);
  const toast = useStore((s) => s.toast);
  const live = useStore((s) => s.live);
  const [st, setSt] = useState<Status | null>(null);
  const [gh, setGh] = useState<GH>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [sel, setSel] = useState<{ path: string; staged: boolean } | null>(null);
  const [diff, setDiff] = useState('');
  const [view, setView] = useState<'changes' | 'history'>('changes');
  const [log, setLog] = useState<Commit[]>([]);
  const [publish, setPublish] = useState(false);

  const call = useCallback(<T = any,>(action: string, body: any = {}) => api<T>(`/api/git/${action}`, { conv: conv?.id, ...body }), [conv?.id]);
  const refresh = useCallback(async () => {
    if (!conv) return;
    try {
      const r = await call<{ status: Status; github: GH }>('status');
      setSt(r.status);
      setGh(r.github);
      setErr('');
    } catch (e: any) {
      setErr(e.message);
    }
  }, [call, conv]);

  useEffect(() => {
    void refresh();
  }, [refresh, live?.node]); // again when a turn ends (the model may have changed files)
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && void refresh(), 6000);
    window.addEventListener('focus', refresh);
    return () => (clearInterval(t), window.removeEventListener('focus', refresh));
  }, [refresh]);
  useEffect(() => {
    if (view === 'history' && st?.repo) void call<{ log: Commit[] }>('log', { n: 80 }).then((r) => setLog(r.log)).catch(() => {});
  }, [view, st?.lastCommit?.hash]);
  useEffect(() => {
    // keep the open diff on its file as it moves between Staged and Changes; close it once committed
    if (!sel || !st) return;
    const f = st.files.find((x) => x.path === sel.path);
    if (!f) setSel(null);
    else if (sel.staged ? !f.staged : !f.unstaged) setSel({ path: sel.path, staged: !sel.staged });
  }, [st]);
  useEffect(() => {
    if (!sel) return setDiff('');
    void call<{ diff: string }>('diff', sel).then((r) => setDiff(r.diff)).catch((e) => setDiff(String(e.message)));
  }, [sel?.path, sel?.staged, st]);

  const run = async (label: string, action: string, body: any = {}, ok?: string) => {
    setBusy(label);
    try {
      const r = await call(action, body);
      if (r?.conflicts) toast(r.message, 'err');
      else if (ok) toast(ok, 'ok');
      await refresh();
      return r;
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };

  if (!conv) return null;
  if (err) return <div className="p-5 text-[13px] text-err">{err}</div>;
  if (!st) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (st.gitMissing)
    return (
      <Empty icon={<FolderGit2 size={22} />} title="Git isn't installed">
        <p>CruzCode needs Git for commits, push and pull.</p>
        <div className="mt-4 flex justify-center">
          <Button variant="primary" onClick={() => api('/api/github/install', { tool: 'git' }).then(() => useStore.getState().toast('Follow the steps in the window that opened. Then reopen this panel.', 'info')).catch((e) => useStore.getState().toast(e.message, 'err'))}>
            <Download size={14} /> Install Git
          </Button>
        </div>
      </Empty>
    );
  if (!st.repo)
    return (
      <Empty icon={<FolderGit2 size={22} />} title="This folder isn't a Git repository">
        <p>Start tracking changes here, then publish it to GitHub when you're ready.</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button variant="primary" disabled={!!busy} onClick={() => run('init', 'init', {}, 'Repository created')}>
            {busy === 'init' ? <Spinner /> : <GitBranch size={14} />} Initialize repository
          </Button>
          <Button onClick={() => useStore.getState().setModal({ kind: 'settings', tab: 'github' } as any)}>
            <Github size={14} /> Clone from GitHub…
          </Button>
        </div>
      </Empty>
    );

  const staged = st.files.filter((f) => f.staged);
  const changes = st.files.filter((f) => f.unstaged);
  const conflicted = st.files.filter((f) => f.conflicted);
  const origin = st.remotes.find((r) => r.name === 'origin') ?? st.remotes[0];
  const commit = async (push: boolean) => {
    const r = await run('commit', 'commit', { message: msg, all: !staged.length }, push ? undefined : 'Committed');
    if (!r) return;
    setMsg('');
    if (push) await run('push', 'push', {}, 'Committed and pushed');
  };
  const suggest = async () => {
    setBusy('suggest');
    try {
      const r = await call<{ message: string }>('suggest-message');
      setMsg(r.message);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-[13px]">
      {/* branch + sync */}
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        <BranchMenu st={st} call={call} run={run} />
        <div className="flex-1" />
        {origin ? (
          <>
            <Button size="sm" variant="ghost" title="Fetch from all remotes" disabled={!!busy} onClick={() => run('fetch', 'fetch', {}, 'Fetched')}>
              {busy === 'fetch' ? <Spinner size={12} /> : <RefreshCw size={13} />}
            </Button>
            <Button size="sm" variant="outline" title={`Pull from ${st.upstream ?? origin.name}`} disabled={!!busy} onClick={() => run('pull', 'pull', {}, 'Pulled')}>
              {busy === 'pull' ? <Spinner size={12} /> : <ArrowDown size={13} />} Pull{st.behind ? ` ${st.behind}` : ''}
            </Button>
            <Button size="sm" variant={st.ahead || !st.upstream ? 'primary' : 'outline'} title={st.upstream ? `Push to ${st.upstream}` : `Push and track ${origin.name}/${st.branch}`} disabled={!!busy || !st.lastCommit} onClick={() => run('push', 'push', {}, 'Pushed')}>
              {busy === 'push' ? <Spinner size={12} /> : <ArrowUp size={13} />} Push{st.ahead ? ` ${st.ahead}` : ''}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="primary" onClick={() => setPublish(true)}>
            <Upload size={13} /> Publish to GitHub
          </Button>
        )}
      </div>
      {origin && (
        <div className="flex items-center gap-1.5 border-b border-line px-3 py-1.5 text-[11.5px] text-muted">
          {origin.github ? <Github size={12} /> : <Cloud size={12} />}
          <button className="truncate hover:text-fg hover:underline" title="Open in browser" onClick={() => openUrl(webUrl(origin.url))}>
            {origin.url.replace(/^https:\/\/|\.git$/g, '').replace(/^git@([^:]+):/, '$1/')}
          </button>
          <span className="flex-1" />
          {gh ? <span title="Connected to GitHub">@{gh.login}</span> : origin.github && <button className="text-accent hover:underline" onClick={() => useStore.getState().setModal({ kind: 'settings', tab: 'github' } as any)}>Connect GitHub</button>}
        </div>
      )}
      {publish && <PublishForm conv={conv.id} gh={gh} onDone={() => (setPublish(false), void refresh())} />}

      {st.merging && (
        <div className="flex items-center gap-2 border-b border-line bg-warn/10 px-3 py-2 text-[12.5px]">
          <GitMerge size={14} className="text-warn" />
          <span className="flex-1">{conflicted.length ? `Merge in progress: ${conflicted.length} conflicted file${conflicted.length > 1 ? 's' : ''}. Fix them, then commit.` : 'Merge ready: commit to finish it.'}</span>
          <Button size="sm" variant="ghost" onClick={() => run('abort', 'merge-abort', {}, 'Merge aborted')}>Abort</Button>
        </div>
      )}

      <div className="flex gap-1 border-b border-line px-3 pt-1.5">
        {(['changes', 'history'] as const).map((v) => (
          <button key={v} onClick={() => setView(v)} className={clsx('-mb-px border-b-2 px-2 pb-1.5 text-[12.5px] capitalize', view === v ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg')}>
            {v === 'changes' ? `Changes${st.files.length ? ` (${st.files.length})` : ''}` : 'History'}
          </button>
        ))}
      </div>

      {view === 'history' ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {log.map((c) => (
            <div key={c.hash} className="border-b border-line/60 px-3 py-2">
              <div className="flex items-center gap-2">
                <GitCommitHorizontal size={13} className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 truncate">{c.subject}</span>
              </div>
              <div className="mt-0.5 flex gap-2 pl-5 text-[11.5px] text-muted">
                <code>{c.hash}</code> {c.author} · {c.date}
                {c.refs && <span className="truncate text-accent">{c.refs.replace(/HEAD -> /, '')}</span>}
              </div>
            </div>
          ))}
          {!log.length && <div className="p-5 text-center text-muted">No commits yet.</div>}
        </div>
      ) : (
        <>
          {/* commit box */}
          <div className="border-b border-line p-3">
            <div className="relative">
              <textarea
                value={msg}
                onChange={(e) => setMsg(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && msg.trim() && void commit(false)}
                rows={msg.split('\n').length > 2 ? 4 : 2}
                placeholder={`Commit message (${kbd('⌘↩')} to commit${staged.length ? ' staged' : ' all'})`}
                className={clsx(inputCls, 'resize-none pr-9')}
              />
              <button title="Suggest a message from the changes" disabled={!!busy || !st.files.length} onClick={suggest} className="absolute top-1.5 right-1.5 rounded-md p-1 text-muted hover:bg-hover hover:text-accent disabled:opacity-40">
                {busy === 'suggest' ? <Spinner size={13} /> : <Sparkles size={14} />}
              </button>
            </div>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="primary" className="flex-1" disabled={!!busy || !msg.trim() || !st.files.length} onClick={() => commit(false)}>
                {busy === 'commit' ? <Spinner size={12} /> : <Check size={13} />} Commit {staged.length ? `${staged.length} staged` : 'all'}
              </Button>
              {origin && (
                <Button size="sm" disabled={!!busy || !msg.trim() || !st.files.length} onClick={() => commit(true)}>
                  Commit & Push
                </Button>
              )}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {!st.files.length && <div className="p-6 text-center text-muted">No changes. {st.lastCommit && <div className="mt-1 text-[12px]">Last commit: {st.lastCommit.subject}</div>}</div>}
            {staged.length > 0 && (
              <Section title="Staged" count={staged.length} actions={<IconBtn title="Unstage all" onClick={() => run('u', 'unstage', { all: true })}><Minus size={13} /></IconBtn>}>
                {staged.map((f) => (
                  <FileRow key={'s' + f.path} f={f} staged sel={sel} onSelect={setSel} actions={<IconBtn title="Unstage" onClick={() => run('u', 'unstage', { paths: [f.path] })}><Minus size={13} /></IconBtn>} />
                ))}
              </Section>
            )}
            {changes.length > 0 && (
              <Section
                title="Changes"
                count={changes.length}
                actions={
                  <>
                    <IconBtn title="Discard all changes" onClick={async () => { if (!(await sure(`Discard ALL uncommitted changes, including new files? ${HOLD_NOTE}`, 'Discard all'))) return; const r = await run('d', 'discard', { all: true }); deletedToast('The discarded changes', r?.trashed, { after: refresh }); }}><Undo2 size={13} /></IconBtn>
                    <IconBtn title="Stage all" onClick={() => run('s', 'stage', { all: true })}><Plus size={13} /></IconBtn>
                  </>
                }
              >
                {changes.map((f) => (
                  <FileRow
                    key={'c' + f.path}
                    f={f}
                    staged={false}
                    sel={sel}
                    onSelect={setSel}
                    actions={
                      <>
                        <IconBtn title="Discard changes" onClick={async () => { if (!(await sure(`Discard changes to ${f.path}? ${HOLD_NOTE}`, 'Discard'))) return; const r = await run('d', 'discard', { paths: [f.path] }); deletedToast(`Your changes to ${f.path}`, r?.trashed, { after: refresh }); }}><Undo2 size={13} /></IconBtn>
                        <IconBtn title="Stage" onClick={() => run('s', 'stage', { paths: [f.path] })}><Plus size={13} /></IconBtn>
                      </>
                    }
                  />
                ))}
              </Section>
            )}
            {sel && (
              <div className="border-t border-line">
                <div className="flex items-center gap-2 bg-bg-2 px-3 py-1.5 text-[12px]">
                  <span className="min-w-0 flex-1 truncate font-mono">{sel.path}</span>
                  <span className="text-muted">{sel.staged ? 'staged' : 'working tree'}</span>
                  <IconBtn title="Close" onClick={() => setSel(null)}><X size={13} /></IconBtn>
                </div>
                <DiffView text={diff} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function BranchMenu({ st, call, run }: { st: Status; call: (a: string, b?: any) => Promise<any>; run: (l: string, a: string, b?: any, ok?: string) => Promise<any> }) {
  const [list, setList] = useState<Branch[]>([]);
  const load = () => call('branches').then((r: any) => setList(r.branches)).catch(() => {});
  useEffect(() => void load(), [st.branch]);
  const local = list.filter((b) => !b.remote);
  const remote = list.filter((b) => b.remote && !local.some((l) => b.name.endsWith('/' + l.name)));
  const items = (): MenuItem[] => [
    {
      label: 'New branch…',
      icon: <Plus size={14} />,
      onClick: async () => {
        const n = await askText(`New branch from ${st.branch ?? 'HEAD'}`, 'Create');
        if (n) void run('checkout', 'checkout', { branch: n, create: true }, `Switched to new branch ${n}`);
      },
    },
    { divider: true, label: '' },
    ...local.map((b) => ({
      label: (
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{b.name}</span>
          <span className="truncate text-[11px] text-muted">{b.date}{b.track ? ` · ${b.track}` : ''}</span>
        </span>
      ),
      checked: b.current,
      icon: <GitBranch size={14} />,
      onClick: () => !b.current && run('checkout', 'checkout', { branch: b.name }, `Switched to ${b.name}`),
    })),
    ...(remote.length ? [{ divider: true, label: '' } as MenuItem] : []),
    ...remote.slice(0, 15).map((b) => ({ label: <span className="truncate text-fg-2">{b.name}</span>, icon: <Cloud size={14} />, onClick: () => run('checkout', 'checkout', { branch: b.name.replace(/^[^/]+\//, ''), remote: true }, `Checked out ${b.name}`) })),
    { divider: true, label: '' },
    ...local
      .filter((b) => !b.current)
      .slice(0, 12)
      .map((b) => ({ label: `Merge ${b.name} into ${st.branch}`, icon: <GitMerge size={14} />, onClick: () => run('merge', 'merge', { branch: b.name }, `Merged ${b.name}`) })),
    ...local
      .filter((b) => !b.current)
      .slice(0, 12)
      .map((b) => ({
        label: `Delete ${b.name}`,
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: async () => {
          if (!(await sure(`Delete branch ${b.name}? ${HOLD_NOTE}`, 'Delete branch'))) return;
          let r = await run('del', 'delete-branch', { branch: b.name });
          if (!r && (await sure(`Delete ${b.name} anyway? It has commits that aren’t merged. ${HOLD_NOTE}`, 'Delete anyway'))) r = await run('del', 'delete-branch', { branch: b.name, force: true });
          deletedToast(`The branch ${b.name}`, r?.trashed);
        },
      })),
    ...(st.branch ? [{ label: `Rename ${st.branch}…`, onClick: async () => { const n = await askText(`Rename ${st.branch}`, 'Rename', st.branch); if (n && n !== st.branch) void run('rename', 'rename-branch', { from: st.branch, to: n }); } } as MenuItem] : []),
  ];
  return (
    <Menu
      width={300}
      items={items}
      trigger={(open) => (
        <button onClick={() => void load()} className={clsx('flex max-w-[220px] items-center gap-1.5 rounded-lg px-2 py-1 font-medium hover:bg-hover', open && 'bg-hover')}>
          <GitBranch size={14} className="shrink-0 text-accent" />
          <span className="truncate">{st.branch ?? (st.detached ? 'detached HEAD' : 'main')}</span>
          <ChevronDown size={13} className="shrink-0 text-muted" />
        </button>
      )}
    />
  );
}

function PublishForm({ conv, gh, onDone }: { conv: string; gh: GH; onDone: () => void }) {
  const folder = useStore((s) => s.conv?.folder ?? '');
  const toast = useStore((s) => s.toast);
  const [name, setName] = useState(baseName(folder).replace(/\s+/g, '-'));
  const [priv, setPriv] = useState(true);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      if (gh) {
        const r = await api('/api/github/create-repo', { conv, name, private: priv });
        toast(r.pushed ? `Published to ${r.repo.fullName}` : `Created ${r.repo.fullName}. ${r.note}`, r.pushed ? 'ok' : 'err');
      } else {
        await api('/api/git/remote-add', { conv, name: 'origin', url });
        toast('Remote added. Push when ready.', 'ok');
      }
      onDone();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 border-b border-line bg-bg-2 p-3">
      {gh ? (
        <>
          <div className="text-[12.5px] text-fg-2">Create a repository on GitHub as <b>@{gh.login}</b> and push this project to it.</div>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="repository-name" />
          <Toggle on={priv} onChange={setPriv} label="Private repository" />
        </>
      ) : (
        <>
          <div className="text-[12.5px] text-fg-2">
            <button className="text-accent hover:underline" onClick={() => useStore.getState().setModal({ kind: 'settings', tab: 'github' } as any)}>Connect GitHub</button> to create the repository for you, or paste the address of an existing remote:
          </div>
          <input className={inputCls} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/you/repo.git" />
        </>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={busy || (gh ? !name.trim() : !url.trim())} onClick={go}>
          {busy && <Spinner size={12} />} {gh ? 'Create and push' : 'Add remote'}
        </Button>
      </div>
    </div>
  );
}

function Section({ title, count, actions, children }: { title: string; count: number; actions?: any; children: any }) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div className="group/sec flex items-center gap-1 px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
        <button onClick={() => setOpen(!open)} className="flex flex-1 items-center gap-1 text-left">
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {title} <span className="font-normal">{count}</span>
        </button>
        <span className="flex opacity-0 group-hover/sec:opacity-100 focus-within:opacity-100">{actions}</span>
      </div>
      {open && children}
    </div>
  );
}

function FileRow({ f, staged, sel, onSelect, actions }: { f: FileStatus; staged: boolean; sel: { path: string; staged: boolean } | null; onSelect: (s: { path: string; staged: boolean }) => void; actions: any }) {
  const code = f.conflicted ? 'U' : staged ? f.index : f.untracked ? '?' : f.work;
  const l = LETTER[code] ?? { t: code, c: 'text-muted' };
  const name = f.path.split('/').pop();
  const dir = f.path.slice(0, f.path.length - (name?.length ?? 0)).replace(/\/$/, '');
  const active = sel?.path === f.path && sel.staged === staged;
  return (
    <div onClick={() => onSelect({ path: f.path, staged })} className={clsx('group/row flex cursor-pointer items-center gap-2 px-3 py-1 hover:bg-hover', active && 'bg-hover')}>
      <span className="min-w-0 flex-1 truncate">
        <span className={clsx(code === 'D' && 'line-through')}>{name}</span> {dir && <span className="text-[11.5px] text-muted">{dir}</span>}
      </span>
      <span className="flex opacity-0 group-hover/row:opacity-100 focus-within:opacity-100" onClick={(e) => e.stopPropagation()}>{actions}</span>
      <span className={clsx('w-3 text-center font-mono text-[11.5px] font-semibold', l.c)} title={f.conflicted ? 'conflict' : undefined}>{l.t}</span>
    </div>
  );
}

function IconBtn({ title, onClick, children }: { title: string; onClick: () => void; children: any }) {
  return (
    <button title={title} onClick={onClick} className="rounded p-1 text-muted hover:bg-line hover:text-fg">
      {children}
    </button>
  );
}

function DiffView({ text }: { text: string }) {
  if (!text.trim()) return <div className="p-3 text-[12px] text-muted">No textual changes (binary file or mode change).</div>;
  const lines = text.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity|rename (from|to))/.test(l));
  return (
    <pre className="overflow-x-auto py-1 font-mono text-[11.5px] leading-[1.55]">
      {lines.slice(0, 3000).map((l, i) => (
        <div key={i} className={clsx('px-3 whitespace-pre', l.startsWith('+') ? 'bg-ok/12 text-ok' : l.startsWith('-') ? 'bg-err/12 text-err' : l.startsWith('@@') ? 'bg-accent/8 text-accent' : 'text-fg-2')}>
          {l || ' '}
        </div>
      ))}
    </pre>
  );
}

function Empty({ icon, title, children }: { icon: any; title: string; children: any }) {
  return (
    <div className="flex h-full flex-col items-center justify-center p-8 text-center">
      <div className="mb-3 rounded-2xl bg-hover p-3 text-fg-2">{icon}</div>
      <div className="mb-1.5 text-[15px] font-semibold">{title}</div>
      <div className="max-w-[360px] text-[13px] text-fg-2">{children}</div>
    </div>
  );
}

const webUrl = (u: string) => u.replace(/^git@([^:]+):/, 'https://$1/').replace(/\.git$/, '');

