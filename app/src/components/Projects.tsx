// Projects, like Claude's: a name, instructions, knowledge files, its conversations, and optionally a folder on
// disk so chats in it can switch to Project (coding) mode.
import { baseName } from '../lib/platform';
import { pickFolder } from './FolderPicker';
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Plus, FolderKanban, FileText, Trash2, Folder, ChevronLeft, Star, Upload, Code2, MessageSquare, Pencil } from 'lucide-react';
import { useStore } from '../store';
import { api, fileToBase64, reveal } from '../api';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { Button, Modal, Field, inputCls, fmtBytes, Spinner } from './ui';
import { Composer } from './Composer';

export function ProjectsList() {
  const server = useStore((s) => s.server);
  const [q, setQ] = useState('');
  const projects = (server?.projects ?? []).filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));
  const counts = new Map<string, number>();
  for (const c of server?.conversations ?? []) if (c.projectId) counts.set(c.projectId, (counts.get(c.projectId) ?? 0) + 1);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[920px] px-8 py-10">
        <div className="flex items-center justify-between">
          <h1 className="font-serif text-[30px]">Projects</h1>
          <Button variant="primary" onClick={() => useStore.getState().setModal({ kind: 'newProject' })}>
            <Plus size={15} /> New project
          </Button>
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects…" className={inputCls + ' mt-6 py-2'} />
        <div className="mt-6 grid grid-cols-1 gap-3 md:grid-cols-2">
          {projects.map((p) => (
            <button key={p.id} onClick={() => useStore.getState().setView({ kind: 'project', id: p.id })} className="flex flex-col rounded-2xl border border-line bg-card p-5 text-left hover:border-line-2 hover:bg-hover">
              <div className="flex items-center gap-2 text-[15px] font-semibold">
                {p.folder ? <Code2 size={16} className="text-accent" /> : <FolderKanban size={16} className="text-accent" />}
                <span className="truncate">{p.name}</span>
                {p.starred && <Star size={13} className="fill-current text-warn" />}
              </div>
              <div className="mt-1.5 line-clamp-2 min-h-[2.6em] text-[13px] text-fg-2">{p.description || p.instructions || 'No description'}</div>
              <div className="mt-3 text-[12px] text-muted">
                {counts.get(p.id) ?? 0} chats · {p.knowledge.length} files{p.folder ? ` · ${baseName(p.folder)}/` : ''} · updated {new Date(p.updatedAt).toLocaleDateString()}
              </div>
            </button>
          ))}
        </div>
        {!projects.length && (
          <div className="mt-16 text-center text-[13.5px] text-muted">
            <FolderKanban size={30} className="mx-auto mb-3 opacity-50" />
            Projects keep related chats together with shared instructions and knowledge files.
            <br />
            Link a folder to let CruzCode build and run code there.
          </div>
        )}
      </div>
    </div>
  );
}

const unsavedInstr = new Map<string, string>();

export function ProjectPage({ id }: { id: string }) {
  const server = useStore((s) => s.server);
  const p = server?.projects.find((x) => x.id === id);
  const [instr, setInstr] = useState<string | null>(() => unsavedInstr.get(id) ?? null);
  const [uploading, setUploading] = useState(0);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [deleting, setDeleting] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);
  // a chat started from this page belongs to the project and starts in Code mode, working in the project's folder
  // (made for it on the first message if it has none). The Chat/Code switch still changes it.
  useEffect(() => {
    if (p) useStore.setState({ conv: null, convId: null, draft: { ...useStore.getState().draft, projectId: p.id, folder: p.folder ?? null, mode: 'project' } });
  }, [p?.id]);
  useEffect(() => {
    if (p) useStore.setState({ draft: { ...useStore.getState().draft, folder: p.folder ?? null } });
  }, [p?.folder]);
  // instructions are saved when you leave the box, or the page; if that fails they wait here for the next try
  const typed = (t: string) => (unsavedInstr.set(id, t), setInstr(t));
  const saveInstr = () => {
    const t = unsavedInstr.get(id);
    if (t === undefined) return;
    void api(`/api/projects/${id}/update`, { instructions: t }).then(
      () => {
        if (unsavedInstr.get(id) !== t) return; // more was typed meanwhile
        unsavedInstr.delete(id);
        setInstr(null);
      },
      (e) => useStore.getState().toast(`The instructions weren’t saved: ${e.message}`, 'err'),
    );
  };
  useEffect(() => saveInstr, []);
  if (!server) return null;
  if (!p) return <div className="p-10 text-muted">This project no longer exists.</div>;
  const chats = server.conversations.filter((c) => c.projectId === p.id);
  const update = (patch: any) => api(`/api/projects/${p.id}/update`, patch);
  const upload = async (files: FileList) => {
    for (const f of Array.from(files)) {
      setUploading((n) => n + 1);
      try {
        await api(`/api/projects/${p.id}/knowledge`, { name: f.name, mime: f.type, data: await fileToBase64(f) });
      } catch (e: any) {
        useStore.getState().toast(e.message, 'err');
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const chooseFolder = async () => {
    const r = await pickFolder({ prompt: `Choose the folder for ${p.name}` });
    if (r.path) await update({ folder: r.path });
  };
  const totalChars = p.knowledge.reduce((s, k) => s + k.chars, 0);
  return (
    <div className="flex h-full overflow-hidden [html[data-device=phone]_&]:block [html[data-device=phone]_&]:overflow-y-auto">
      <div className="min-w-0 flex-1 overflow-y-auto [html[data-device=phone]_&]:overflow-visible">
        <div className="mx-auto max-w-[760px] px-8 py-8 [html[data-device=phone]_&]:px-4">
          <button onClick={() => useStore.getState().setView({ kind: 'projects' })} className="mb-4 flex items-center gap-1 text-[12.5px] text-muted hover:text-fg">
            <ChevronLeft size={14} /> All projects
          </button>
          {editing ? (
            <div className="space-y-2">
              <input autoFocus className={inputCls + ' text-[20px] font-semibold'} value={name} onChange={(e) => setName(e.target.value)} />
              <input className={inputCls} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Description" />
              <div className="flex gap-2">
                <Button variant="primary" size="sm" onClick={async () => (await update({ name: name.trim() || p.name, description: desc }), setEditing(false))}>
                  Save
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="group flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h1 className="font-serif text-[28px] leading-tight">{p.name}</h1>
                {p.description && <p className="mt-1 text-[14px] text-fg-2">{p.description}</p>}
              </div>
              <Button variant="ghost" size="icon" onClick={() => (setName(p.name), setDesc(p.description), setEditing(true))} title="Rename">
                <Pencil size={15} />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => update({ starred: !p.starred })} title="Star">
                <Star size={15} className={clsx(p.starred && 'fill-current text-warn')} />
              </Button>
            </div>
          )}
          <div className="mt-6">
            <Composer conv={null} placeholder={`Start a chat in ${p.name}…`} />
          </div>
          <div className="mt-8">
            <div className="mb-2 text-[12.5px] font-medium text-muted">Chats in this project</div>
            {chats.length ? (
              <div className="divide-y divide-line rounded-xl border border-line">
                {chats.map((c) => (
                  <button key={c.id} onClick={() => useStore.getState().openConversation(c.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover">
                    {c.mode === 'project' ? <Code2 size={14} className="shrink-0 text-muted" /> : <MessageSquare size={14} className="shrink-0 text-muted" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px]">{c.title}</span>
                      <span className="block truncate text-[12px] text-muted">{c.preview}</span>
                    </span>
                    <span className="shrink-0 text-[11.5px] text-muted">{new Date(c.updatedAt).toLocaleDateString()}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">No chats yet. Start one above.</div>
            )}
          </div>
        </div>
      </div>
      <div className="w-[330px] shrink-0 overflow-y-auto border-l border-line bg-panel p-5 [html[data-device=phone]_&]:w-full [html[data-device=phone]_&]:border-t [html[data-device=phone]_&]:border-l-0">
        <div className="mb-1 text-[13px] font-semibold">Instructions</div>
        <p className="mb-2 text-[12px] text-muted">Every chat in this project follows these.</p>
        <textarea
          className={inputCls + ' h-36 resize-y text-[13px]'}
          value={instr ?? p.instructions}
          placeholder="e.g. Use TypeScript and Tailwind. Explain changes briefly."
          onChange={(e) => typed(e.target.value)}
          onBlur={saveInstr}
        />
        <div className="mt-6 mb-1 flex items-center justify-between">
          <div className="text-[13px] font-semibold">Knowledge</div>
          <Button size="sm" variant="ghost" onClick={() => fileIn.current?.click()}>
            {uploading ? <Spinner size={12} /> : <Upload size={13} />} Add files
          </Button>
          <input ref={fileIn} type="file" multiple hidden onChange={(e) => (e.target.files && void upload(e.target.files), (e.target.value = ''))} />
        </div>
        <p className="mb-2 text-[12px] text-muted">Documents, code and notes CruzCode should use. Text, Markdown, code, PDF and Word files.{totalChars ? ` About ${Math.round(totalChars / 3.5 / 1000)}K tokens.` : ''}</p>
        <div
          className="space-y-1.5"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
          }}
        >
          {p.knowledge.map((k) => (
            <div key={k.id} className="group flex items-center gap-2 rounded-lg border border-line px-2.5 py-2">
              <FileText size={14} className="shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px]">{k.name}</div>
                <div className="text-[11px] text-muted">{fmtBytes(k.size)} · {k.chars.toLocaleString()} chars</div>
              </div>
              <button onClick={async () => deletedToast(`“${k.name}”`, (await api(`/api/projects/${p.id}/knowledge/${k.id}`, {})).trashed)} className="rounded p-1 text-muted opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-err" title="Remove">
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          {!p.knowledge.length && <div className="rounded-lg border border-dashed border-line px-3 py-5 text-center text-[12px] text-muted">Drop files here</div>}
        </div>
        <div className="mt-6 mb-1 text-[13px] font-semibold">Folder</div>
        <p className="mb-2 text-[12px] text-muted">Link a folder so chats here can work on real files in Code mode.</p>
        {p.folder ? (
          <div className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-2">
            <Folder size={14} className="shrink-0 text-muted" />
            <button onClick={() => reveal(p.folder!)} className="min-w-0 flex-1 truncate text-left font-mono text-[12px] hover:underline" title={p.folder}>
              {p.folder.replace(server.home, '~')}
            </button>
            <button onClick={chooseFolder} className="text-[12px] text-muted hover:text-fg">
              Change
            </button>
          </div>
        ) : (
          <Button size="sm" onClick={chooseFolder}>
            <Folder size={13} /> Choose folder…
          </Button>
        )}
        <div className="mt-10 border-t border-line pt-4">
          <Button
            size="sm"
            variant="ghost"
            className="text-err"
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={13} /> Delete project
          </Button>
          {deleting && <DeleteProjectDialog id={p.id} name={p.name} onClose={() => setDeleting(false)} />}
        </div>
      </div>
    </div>
  );
}

type DeletePlan = { chats: { id: string; title: string }[]; knowledge: number; attachments: number; folders: { path: string; kept?: string }[] };

/** Deleting a project: just the project (its chats stay, out of the project), or everything that belongs to it. */
export function DeleteProjectDialog({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const remote = useStore((s) => s.remote);
  const [plan, setPlan] = useState<DeletePlan | null>(null);
  const [everything, setEverything] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ plan: DeletePlan }>(`/api/projects/${id}/delete-plan`).then((r) => setPlan(r.plan), (e) => useStore.getState().toast(e.message, 'err'));
  }, [id]);
  const going = plan?.folders.filter((f) => !f.kept) ?? [];
  const kept = plan?.folders.filter((f) => f.kept) ?? [];
  const run = async () => {
    setBusy(true);
    try {
      const r = await api<{ trashed?: string }>(`/api/projects/${id}/delete`, { everything });
      onClose();
      useStore.getState().setView({ kind: 'projects' });
      deletedToast(everything ? `The project “${name}” and everything in it` : `The project “${name}”`, r.trashed, { reopen: true });
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
      setBusy(false);
    }
  };
  const n = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`;
  return (
    <Modal
      title={`Delete “${name}”?`}
      onClose={onClose}
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" disabled={busy || !plan} onClick={run}>
            {busy ? <Spinner /> : <Trash2 size={13} />} {everything ? 'Delete everything' : 'Delete project'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-5 text-[13.5px]">
        {!plan ? (
          <Spinner />
        ) : (
          <>
            <p className="text-fg-2">Do you also want to delete all the data and files that belong to this project?</p>
            <label className={clsx('flex cursor-pointer gap-3 rounded-xl border p-3', !everything ? 'border-accent bg-accent-soft/40' : 'border-line')}>
              <input type="radio" name="del" className="mt-1" checked={!everything} onChange={() => setEverything(false)} />
              <span>
                <span className="block font-medium">No, just the project</span>
                <span className="block text-[12.5px] text-fg-2">
                  Its instructions and knowledge files go. {plan.chats.length ? `Its ${n(plan.chats.length, 'chat')} stay, moved out of the project.` : ''} Files on disk are not touched.
                </span>
              </span>
            </label>
            {!remote && (
              <label className={clsx('flex cursor-pointer gap-3 rounded-xl border p-3', everything ? 'border-err bg-err/10' : 'border-line')}>
                <input type="radio" name="del" className="mt-1" checked={everything} onChange={() => setEverything(true)} />
                <span className="min-w-0">
                  <span className="block font-medium">Yes, delete everything</span>
                  <span className="block text-[12.5px] text-fg-2">
                    The project, {n(plan.chats.length, 'chat')}, {n(plan.knowledge, 'knowledge file')}
                    {plan.attachments ? `, ${n(plan.attachments, 'attachment')} only its chats use` : ''}
                    {going.length ? ', and these folders with all their files:' : '.'}
                  </span>
                  {going.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5">
                      {going.map((f) => (
                        <li key={f.path} className="truncate font-mono text-[12px] text-err" title={f.path}>
                          {f.path}
                        </li>
                      ))}
                    </ul>
                  )}
                  {kept.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 text-[12px] text-muted">
                      {kept.map((f) => (
                        <li key={f.path} className="truncate" title={f.path}>
                          Kept: <span className="font-mono">{f.path}</span>, because {f.kept}.
                        </li>
                      ))}
                    </ul>
                  )}
                </span>
              </label>
            )}
            <p className="text-[12.5px] text-muted">{everything ? 'All of it goes to Recently Deleted together, and can be restored together for 7 days.' : HOLD_NOTE}</p>
          </>
        )}
      </div>
    </Modal>
  );
}

export function NewProjectModal() {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const close = () => useStore.getState().setModal(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api('/api/projects', { name: name.trim(), description: desc.trim(), folder });
      close();
      useStore.getState().setView({ kind: 'project', id: r.project.id });
    } catch (e: any) {
      setBusy(false);
      useStore.getState().toast(e.message, 'err');
    }
  };
  return (
    <Modal
      title="New project"
      onClose={close}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !name.trim()} onClick={create}>
            Create project
          </Button>
        </>
      }
    >
      <div className="space-y-4 p-5">
        <Field label="Name">
          <input autoFocus className={inputCls} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && (e.preventDefault(), void create())} />
        </Field>
        <Field label="What is it about? (optional)">
          <input className={inputCls} value={desc} onChange={(e) => setDesc(e.target.value)} />
        </Field>
        <Field label="Folder on disk (optional)" hint="For coding: chats in this project can read, write and run code there.">
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={async () => setFolder((await pickFolder({ prompt: 'Choose a folder for the project' })).path ?? folder)}>
              <Folder size={13} /> {folder ? 'Change…' : 'Choose…'}
            </Button>
            {folder && <span className="truncate font-mono text-[12px] text-muted">{folder}</span>}
          </div>
        </Field>
      </div>
    </Modal>
  );
}
