// Settings → Skills: add skills (a .zip or SKILL.md, a folder, or written here), turn them on and off, edit and
// remove your own. A skill is a folder with a SKILL.md: a name, when to use it, and instructions.
import { useEffect, useRef, useState } from 'react';
import { Upload, FolderOpen, Plus, Trash2, Pencil, Sparkles, Github, Download } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Button, Field, inputCls, Toggle, Spinner, Modal } from './ui';

type Skill = { name: string; description: string; source: 'built-in' | 'yours' | 'project'; enabled: boolean; files: number; dir: string };

const SOURCE: Record<Skill['source'], string> = { 'built-in': 'Built in', yours: 'Yours', project: 'This project' };

export function Skills() {
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [editing, setEditing] = useState<null | { name?: string; text?: string }>(null);
  const [confirm, setConfirm] = useState<Skill | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const toast = (t: string, k?: 'ok' | 'err') => useStore.getState().toast(t, k);
  const load = () => api('/api/skills').then((r) => setSkills(r.skills ?? []), (e) => toast(e.message, 'err'));
  useEffect(() => {
    void load();
  }, []);

  const run = async (path: string, body: any, done?: string) => {
    try {
      const r = await api(path, body);
      if (r?.cancelled) return;
      if (done) toast(done, 'ok');
      await load();
      return r;
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  const upload = async (f: File) => {
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const r = await run('/api/skills/install', { fileName: f.name, data: btoa(bin) });
    if (r?.skill) toast(`Added the skill “${r.skill.name}”`, 'ok');
  };

  const openEditor = async (s: Skill) => {
    try {
      const r = await api(`/api/skills/get?name=${encodeURIComponent(s.name)}`);
      setEditing({ name: s.name, text: r.text });
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Skills</h2>
        <p className="mt-1 text-[13px] text-fg-2">
          A skill teaches Cruz how to do one kind of task: a folder with a <code>SKILL.md</code> (a name, when to use it, and instructions) plus any scripts or templates it needs. Cruz loads a skill when a request matches its description, and you can run one directly by starting a message with <code>/its-name</code>. Your skills work in every chat and project.
        </p>
      </div>
      <FromGitHub onInstalled={load} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => fileRef.current?.click()}>
          <Upload size={13} /> Upload .zip or SKILL.md
        </Button>
        <Button onClick={() => run('/api/skills/install', {}, 'Added the skill')}>
          <FolderOpen size={13} /> Add a folder…
        </Button>
        <Button onClick={() => setEditing({})}>
          <Plus size={13} /> Write a skill
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".zip,.md,.markdown,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void upload(f);
          }}
        />
      </div>

      {skills === null ? (
        <Spinner />
      ) : (
        <div className="divide-y divide-line rounded-xl border border-line">
          {skills.length === 0 && <p className="p-4 text-[13px] text-muted">No skills yet.</p>}
          {skills.map((s) => (
            <div key={`${s.source}:${s.name}`} className="flex items-start gap-3 px-3 py-2.5">
              <Sparkles size={15} className="mt-0.5 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[13.5px]">
                  <span className="truncate font-medium">{s.name}</span>
                  <span className="shrink-0 rounded bg-hover px-1.5 py-px text-[11px] text-muted">{SOURCE[s.source]}</span>
                  {s.files > 1 && <span className="shrink-0 text-[11.5px] text-muted">{s.files} files</span>}
                </div>
                <p className="mt-0.5 line-clamp-2 text-[12.5px] text-muted">{s.description || 'No description: the model won’t know when to use it.'}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="iconSm" variant="ghost" title={s.source === 'yours' ? 'Edit' : 'View'} onClick={() => openEditor(s)}>
                  <Pencil size={13} />
                </Button>
                {s.source === 'yours' && (
                  <Button size="iconSm" variant="ghost" title="Remove" onClick={() => setConfirm(s)}>
                    <Trash2 size={13} />
                  </Button>
                )}
                <Toggle on={s.enabled} onChange={(v) => run('/api/skills/toggle', { name: s.name, enabled: v })} />
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && <SkillEditor initial={editing} readOnly={!!editing.name && skills?.find((s) => s.name === editing.name)?.source !== 'yours'} onClose={() => setEditing(null)} onSaved={load} />}
      {confirm && (
        <Modal title={`Remove “${confirm.name}”?`} onClose={() => setConfirm(null)}>
          <p className="text-[13px] text-fg-2">This deletes the skill’s folder and its files from {confirm.dir}.</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => setConfirm(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={async () => {
                await run('/api/skills/delete', { name: confirm.name }, `Removed “${confirm.name}”`);
                setConfirm(null);
              }}
            >
              Remove
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Paste a GitHub link: one skill installs right away; a repository with several asks which ones. */
function FromGitHub({ onInstalled }: { onInstalled: () => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<{ repo: string; list: { path: string; name: string; description: string }[] } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const toast = (t: string, k?: 'ok' | 'err') => useStore.getState().toast(t, k);
  const looksLikeGitHub = (t: string) => /^(https?:\/\/)?(www\.)?(github\.com|raw\.githubusercontent\.com)\/\S+/i.test(t.trim()) || /^[\w.-]+\/[\w.-]+$/.test(t.trim());
  const install = async (u: string, pick?: string[]) => {
    setBusy(true);
    try {
      const r = await api('/api/skills/install-url', { url: u, pick });
      if (r.choices) {
        setChoices({ repo: r.repo, list: r.choices });
        setPicked(new Set());
      } else {
        const names = r.installed.map((x: any) => `“${x.name}”`).join(', ');
        toast(`Installed ${names} from ${r.repo}`, 'ok');
        setUrl('');
        setChoices(null);
        onInstalled();
      }
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-line p-3">
      <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium">
        <Github size={14} /> Install from GitHub
      </div>
      <div className="flex gap-2">
        <input
          className={inputCls}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onPaste={(e) => {
            const t = e.clipboardData.getData('text');
            if (looksLikeGitHub(t) && !url.trim()) {
              e.preventDefault();
              setUrl(t.trim());
              void install(t.trim()); // pasting a link installs it straight away
            }
          }}
          onKeyDown={(e) => e.key === 'Enter' && url.trim() && !busy && install(url.trim())}
          placeholder="Paste a link: https://github.com/owner/repo/tree/main/skills/my-skill"
          aria-label="GitHub link to a skill"
        />
        <Button variant="primary" disabled={!url.trim() || busy} onClick={() => install(url.trim())}>
          {busy ? <Spinner size={12} /> : <Download size={13} />} Install
        </Button>
      </div>
      <p className="mt-1.5 text-[11.5px] text-muted">A repository, a folder in one, or a SKILL.md link. Private repositories work once GitHub is connected.</p>
      {choices && (
        <div className="mt-3 rounded-lg border border-line">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[12.5px]">
            <span className="flex-1">
              {choices.repo} has {choices.list.length} skills. Choose which to install:
            </span>
            <button className="text-accent hover:underline" onClick={() => setPicked(picked.size === choices.list.length ? new Set() : new Set(choices.list.map((c) => c.path)))}>
              {picked.size === choices.list.length ? 'None' : 'All'}
            </button>
          </div>
          <div className="max-h-60 overflow-y-auto">
            {choices.list.map((c) => (
              <label key={c.path} className="flex cursor-pointer items-start gap-2.5 px-3 py-2 hover:bg-hover">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-[var(--accent)]"
                  checked={picked.has(c.path)}
                  onChange={(e) => {
                    const n = new Set(picked);
                    e.target.checked ? n.add(c.path) : n.delete(c.path);
                    setPicked(n);
                  }}
                />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium">{c.name}</span>
                  <span className="line-clamp-2 block text-[11.5px] text-muted">{c.description || c.path}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-3 py-2">
            <Button size="sm" onClick={() => setChoices(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={!picked.size || busy} onClick={() => install(url.trim(), [...picked])}>
              Install {picked.size || ''}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function SkillEditor({ initial, readOnly, onClose, onSaved }: { initial: { name?: string; text?: string }; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const isNew = !initial.name;
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [text, setText] = useState(initial.text ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      if (isNew) await api('/api/skills/create', { name, description, body });
      else await api('/api/skills/update', { name: initial.name, text });
      useStore.getState().toast(isNew ? `Added the skill “${name}”` : 'Saved', 'ok');
      onSaved();
      onClose();
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={isNew ? 'Write a skill' : readOnly ? initial.name! : `Edit “${initial.name}”`} onClose={onClose} width={760}>
      {isNew ? (
        <div className="space-y-3">
          <Field label="Name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="release-notes" autoFocus />
          </Field>
          <Field label="When to use it" hint="The model reads this to decide when the skill applies. Be specific.">
            <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Write release notes from the git history when asked for a changelog or release notes" />
          </Field>
          <Field label="Instructions">
            <textarea className={`${inputCls} h-64 font-mono text-[12.5px]`} value={body} onChange={(e) => setBody(e.target.value)} placeholder={'1. Run git log since the last tag\n2. Group the changes: features, fixes, other\n3. …'} />
          </Field>
        </div>
      ) : (
        <textarea className={`${inputCls} h-[420px] font-mono text-[12.5px]`} value={text} readOnly={readOnly} onChange={(e) => setText(e.target.value)} />
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</Button>
        {!readOnly && (
          <Button variant="primary" disabled={busy} onClick={save}>
            {isNew ? 'Add skill' : 'Save'}
          </Button>
        )}
      </div>
    </Modal>
  );
}
