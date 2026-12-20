// Settings → GitHub → Your repositories: create, manage (rename, description, visibility, default branch,
// archive) and delete repositories. Deleting is guarded: you type the full owner/name, and a full backup of the
// repository is saved on this computer first unless you turn that off.
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Lock, Plus, Settings2, Trash2, Archive, AlertTriangle, GitFork, ExternalLink, Download } from 'lucide-react';
import { useStore } from '../store';
import { api, openUrl, reveal } from '../api';
import { Button, Field, inputCls, Toggle, Spinner, Modal } from './ui';

export type Repo = { fullName: string; name: string; owner: string; private: boolean; description: string; homepage: string; url: string; html: string; updated: string; defaultBranch: string; archived: boolean; fork: boolean; admin: boolean };

const GITIGNORES = ['', 'Node', 'Python', 'Swift', 'Rust', 'Go', 'Java', 'C++', 'Unity', 'VisualStudio'];
const LICENSES: [string, string][] = [
  ['', 'None'],
  ['mit', 'MIT'],
  ['apache-2.0', 'Apache 2.0'],
  ['gpl-3.0', 'GPL 3.0'],
  ['bsd-3-clause', 'BSD 3-Clause'],
  ['unlicense', 'The Unlicense'],
];
const toast = (t: string, k?: 'ok' | 'err') => useStore.getState().toast(t, k);

export function GitHubRepos({ login, busy, onClone }: { login: string; busy: string; onClone: (url: string) => void }) {
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState<Repo | null>(null);
  const [deleting, setDeleting] = useState<Repo | null>(null);
  const load = () =>
    api<{ repos: Repo[] }>('/api/github/repos').then(
      (r) => setRepos(r.repos),
      (e) => toast(e.message, 'err'),
    );
  useEffect(() => {
    void load();
  }, [login]);
  const shown = repos?.filter((r) => r.fullName.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <div className="flex-1 text-[13px] font-medium">Your repositories{repos ? ` (${repos.length})` : ''}</div>
        <input className={clsx(inputCls, 'max-w-[200px] py-1')} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…" />
        <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
          <Plus size={13} /> New repository
        </Button>
      </div>
      <div className="max-h-[340px] overflow-y-auto rounded-xl border border-line">
        {!repos && (
          <div className="p-4">
            <Spinner />
          </div>
        )}
        {shown?.length === 0 && <p className="p-4 text-[13px] text-muted">No repositories{q ? ' match' : ' yet'}.</p>}
        {shown?.map((r) => (
          <div key={r.fullName} className="flex items-center gap-2 border-b border-line/60 px-3 py-2 last:border-0">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 truncate text-[13px]">
                <span className="truncate">{r.fullName}</span>
                {r.private && <Lock size={11} className="shrink-0 text-muted" />}
                {r.fork && <GitFork size={11} className="shrink-0 text-muted" />}
                {r.archived && <span className="shrink-0 rounded bg-hover px-1.5 text-[10.5px] text-muted">Archived</span>}
              </div>
              {r.description && <div className="truncate text-[11.5px] text-muted">{r.description}</div>}
            </div>
            <Button size="iconSm" variant="ghost" title="Open on GitHub" onClick={() => openUrl(r.html)}>
              <ExternalLink size={13} />
            </Button>
            <Button size="iconSm" variant="ghost" title={r.admin ? 'Manage' : "You aren't an admin of this repository"} disabled={!r.admin} onClick={() => setManaging(r)}>
              <Settings2 size={13} />
            </Button>
            <Button size="sm" disabled={!!busy} onClick={() => onClone(r.url)}>
              {busy === r.url ? <Spinner size={12} /> : null} Clone
            </Button>
          </div>
        ))}
      </div>
      {creating && (
        <CreateRepo
          login={login}
          onClose={() => setCreating(false)}
          onCreated={(r) => setRepos((l) => [r, ...(l ?? [])])}
          onClone={onClone}
        />
      )}
      {managing && (
        <ManageRepo
          repo={managing}
          onClose={() => setManaging(null)}
          onSaved={(r) => {
            setRepos((l) => l?.map((x) => (x.fullName === managing.fullName ? r : x)) ?? null);
            setManaging(null);
          }}
          onDelete={() => {
            setDeleting(managing);
            setManaging(null);
          }}
        />
      )}
      {deleting && (
        <DeleteRepo
          repo={deleting}
          onClose={() => setDeleting(null)}
          onArchive={() => {
            setManaging(deleting);
            setDeleting(null);
          }}
          onDeleted={() => {
            setRepos((l) => l?.filter((x) => x.fullName !== deleting.fullName) ?? null);
            setDeleting(null);
          }}
        />
      )}
    </div>
  );
}

function CreateRepo({ login, onClose, onCreated, onClone }: { login: string; onClose: () => void; onCreated: (r: Repo) => void; onClone: (url: string) => void }) {
  const [owners, setOwners] = useState<string[]>([login]);
  const [f, setF] = useState({ owner: login, name: '', description: '', private: true, readme: true, gitignore: '', license: '' });
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Repo | null>(null);
  useEffect(() => {
    api<{ owners: string[] }>('/api/github/owners').then((r) => setOwners(r.owners), () => {});
  }, []);
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const valid = /^[\w.-]+$/.test(f.name.trim().replace(/\s+/g, '-'));
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<{ repo: Repo }>('/api/github/repos/create', f);
      toast(`Created ${r.repo.fullName}`, 'ok');
      setMade(r.repo);
      onCreated(r.repo);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  if (made)
    return (
      <Modal title={`Created ${made.fullName}`} onClose={onClose}>
        <p className="text-[13px] text-fg-2">The repository is ready on GitHub.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => openUrl(made.html)}>
            <ExternalLink size={13} /> Open on GitHub
          </Button>
          <Button variant="primary" onClick={() => (onClose(), onClone(made.url))}>
            <Download size={13} /> Clone and open it
          </Button>
        </div>
      </Modal>
    );
  return (
    <Modal title="New repository" onClose={onClose}>
      <div className="space-y-3">
        <div className="grid grid-cols-[minmax(0,2fr)_auto_minmax(0,3fr)] items-end gap-2">
          <Field label="Owner">
            <select className={inputCls} value={f.owner} onChange={(e) => set('owner', e.target.value)}>
              {owners.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </Field>
          <span className="pb-2 text-muted">/</span>
          <Field label="Name">
            <input className={inputCls} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="my-project" autoFocus />
          </Field>
        </div>
        <Field label="Description (optional)">
          <input className={inputCls} value={f.description} onChange={(e) => set('description', e.target.value)} />
        </Field>
        <div className="flex gap-2">
          <Button variant={f.private ? 'primary' : 'outline'} onClick={() => set('private', true)}>
            <Lock size={13} /> Private
          </Button>
          <Button variant={!f.private ? 'primary' : 'outline'} onClick={() => set('private', false)}>
            Public
          </Button>
        </div>
        <Toggle on={f.readme} onChange={(v) => set('readme', v)} label="Add a README" />
        <div className="grid grid-cols-2 gap-3">
          <Field label=".gitignore">
            <select className={inputCls} value={f.gitignore} onChange={(e) => set('gitignore', e.target.value)}>
              {GITIGNORES.map((g) => (
                <option key={g} value={g}>
                  {g || 'None'}
                </option>
              ))}
            </select>
          </Field>
          <Field label="License">
            <select className={inputCls} value={f.license} onChange={(e) => set('license', e.target.value)}>
              {LICENSES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!valid || busy} onClick={create}>
          {busy ? <Spinner size={12} /> : <Plus size={13} />} Create repository
        </Button>
      </div>
    </Modal>
  );
}

function ManageRepo({ repo, onClose, onSaved, onDelete }: { repo: Repo; onClose: () => void; onSaved: (r: Repo) => void; onDelete: () => void }) {
  const [f, setF] = useState({ name: repo.name, description: repo.description, homepage: repo.homepage, private: repo.private, defaultBranch: repo.defaultBranch, archived: repo.archived });
  const [branches, setBranches] = useState<string[]>([repo.defaultBranch]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ branches: string[] }>(`/api/github/branches?repo=${encodeURIComponent(repo.fullName)}`).then((r) => r.branches.length && setBranches(r.branches), () => {});
  }, [repo.fullName]);
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const save = async () => {
    const ch: any = { repo: repo.fullName };
    for (const [k, v] of Object.entries(f)) if ((repo as any)[k] !== v) ch[k] = v;
    if (Object.keys(ch).length === 1) return onClose();
    setBusy(true);
    try {
      const r = await api<{ repo: Repo }>('/api/github/repos/update', ch);
      toast(`Saved ${r.repo.fullName}`, 'ok');
      onSaved(r.repo);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Manage ${repo.fullName}`} onClose={onClose}>
      <div className="space-y-3">
        <Field label="Name" hint={f.name !== repo.name ? 'GitHub redirects the old address to the new one. Update the remote in any clones.' : undefined}>
          <input className={inputCls} value={f.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Description">
          <input className={inputCls} value={f.description} onChange={(e) => set('description', e.target.value)} />
        </Field>
        <Field label="Website">
          <input className={inputCls} value={f.homepage} onChange={(e) => set('homepage', e.target.value)} placeholder="https://" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Visibility">
            <select className={inputCls} value={f.private ? 'private' : 'public'} onChange={(e) => set('private', e.target.value === 'private')}>
              <option value="private">Private</option>
              <option value="public">Public</option>
            </select>
          </Field>
          <Field label="Default branch">
            <select className={inputCls} value={f.defaultBranch} onChange={(e) => set('defaultBranch', e.target.value)}>
              {branches.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </Field>
        </div>
        <Toggle on={f.archived} onChange={(v) => set('archived', v)} label="Archived (read-only)" />
      </div>
      <div className="mt-5 rounded-xl border border-err/40 p-3">
        <div className="flex items-center gap-3">
          <div className="flex-1 text-[12.5px]">
            <div className="font-medium text-err">Delete this repository</div>
            <div className="text-muted">Asks you to confirm, and saves a backup first.</div>
          </div>
          <Button size="sm" variant="danger" onClick={onDelete}>
            <Trash2 size={13} /> Delete…
          </Button>
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !f.name.trim()} onClick={save}>
          {busy ? <Spinner size={12} /> : null} Save
        </Button>
      </div>
    </Modal>
  );
}

function DeleteRepo({ repo, onClose, onDeleted, onArchive }: { repo: Repo; onClose: () => void; onDeleted: () => void; onArchive: () => void }) {
  const [typed, setTyped] = useState('');
  const [backup, setBackup] = useState(true);
  const [busy, setBusy] = useState(false);
  const match = typed.trim() === repo.fullName;
  const del = async () => {
    if (!match) return;
    setBusy(true);
    try {
      const r = await api<{ deleted: string; backup: string | null }>('/api/github/repos/delete', { repo: repo.fullName, confirm: typed.trim(), backup });
      useStore.getState().toast(r.backup ? `Deleted ${r.deleted}. Backup saved on this computer.` : `Deleted ${r.deleted}`, 'ok');
      if (r.backup) void reveal(r.backup).catch(() => {});
      onDeleted();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Delete ${repo.fullName}?`} onClose={() => !busy && onClose()}>
      <div className="flex gap-3 rounded-xl border border-err/40 bg-err/10 p-3 text-[13px]">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-err" />
        <div>
          This permanently deletes <b>{repo.fullName}</b> on GitHub: its code, branches, issues, pull requests, releases and wiki. Cruz-Vibe can't undo it. (GitHub may let the owner restore a deleted repository for a short time from their GitHub settings.)
        </div>
      </div>
      {!repo.archived && (
        <p className="mt-3 text-[12.5px] text-fg-2">
          Only want it out of the way?{' '}
          <button className="text-accent hover:underline" onClick={onArchive}>
            <Archive size={11} className="mr-0.5 inline" /> Archive it instead
          </button>{' '}
          (read-only, can be undone).
        </p>
      )}
      <div className="mt-3">
        <Toggle on={backup} onChange={setBackup} label="First save a full backup (every branch and tag) on this computer" />
      </div>
      <Field label={<>To confirm, type <b className="select-all font-mono">{repo.fullName}</b></>}>
        <input className={inputCls} value={typed} onChange={(e) => setTyped(e.target.value)} onPaste={(e) => e.preventDefault()} autoFocus autoComplete="off" spellCheck={false} aria-label="Repository name to confirm" />
      </Field>
      <p className="mt-1 text-[11.5px] text-muted">Deleting needs a token with the delete_repo scope (classic) or Administration: read and write (fine-grained).</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="danger" disabled={!match || busy} onClick={del}>
          {busy ? <Spinner size={12} /> : <Trash2 size={13} />} {busy ? (backup ? 'Backing up and deleting…' : 'Deleting…') : 'Delete this repository'}
        </Button>
      </div>
    </Modal>
  );
}
