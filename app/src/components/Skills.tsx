// Settings → Skills: add skills (a .zip or SKILL.md, a folder, or written here), turn them on and off, edit and
// remove your own. A skill is a folder with a SKILL.md: a name, when to use it, and instructions.
import { useEffect, useRef, useState } from 'react';
import { Upload, FolderOpen, Plus, Trash2, Pencil, Sparkles, Github, Download, Lightbulb, Repeat } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { Button, Field, inputCls, Toggle, Spinner, Modal } from './ui';

type Skill = { name: string; description: string; source: 'built-in' | 'yours' | 'project' | 'claude' | 'command'; enabled: boolean; files: number; dir: string };

const SOURCE: Record<Skill['source'], string> = { 'built-in': 'Built in', yours: 'Yours', project: 'This project', claude: 'From Claude (~/.claude/skills)', command: 'Command' };

export function Skills() {
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [editing, setEditing] = useState<null | { name?: string; text?: string; draft?: { name: string; description: string; body: string } }>(null);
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
          A skill teaches CruzCode how to do one kind of task: a folder with a <code>SKILL.md</code> (a name, when to use it, and instructions) plus any scripts or templates it needs. CruzCode loads a skill when a request matches its description, and you can run one directly by starting a message with <code>/its-name</code> (add arguments after it). Skills use the same format as Claude's, so any Claude skill works here: skills in <code>~/.claude/skills</code> and a project's <code>.claude/skills</code> are picked up as they are, and you can install from a .zip or .skill file, a folder, or a GitHub repository (including plugin marketplaces). Your skills work in every chat and project.
        </p>
      </div>
      <Recommended onInstalled={load} onDraft={(draft) => setEditing({ draft })} />
      <FromGitHub onInstalled={load} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => fileRef.current?.click()}>
          <Upload size={13} /> Upload .zip, .skill or SKILL.md
        </Button>
        {!useStore.getState().remote && (
          <Button onClick={() => run('/api/skills/install', {}, 'Added the skill')}>
            <FolderOpen size={13} /> Add a folder…
          </Button>
        )}
        <Button onClick={() => setEditing({})}>
          <Plus size={13} /> Write a skill
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".zip,.skill,.md,.markdown,.txt"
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
          <p className="text-[13px] text-fg-2">This removes the skill’s folder and its files from {confirm.dir}. {HOLD_NOTE}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={() => setConfirm(null)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={async () => {
                const r = await run('/api/skills/delete', { name: confirm.name });
                setConfirm(null);
                if (r) deletedToast(`The skill “${confirm.name}”`, r.trashed, { after: load });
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

type Suggestions = {
  enabled: boolean;
  requests: number;
  recommended: { id: string; name: string; description: string; reason: string }[];
  learned: { id: string; title: string; examples: string[]; reason: string }[];
};

/** Skills CruzCode suggests from what you do (learned on this computer), and requests you repeat that could become a skill. */
function Recommended({ onInstalled, onDraft }: { onInstalled: () => void; onDraft: (d: { name: string; description: string; body: string }) => void }) {
  const [s, setS] = useState<Suggestions | null>(null);
  const [busy, setBusy] = useState('');
  const toast = (t: string, k?: 'ok' | 'err') => useStore.getState().toast(t, k);
  const load = () =>
    api<Partial<Suggestions>>('/api/skills/suggestions').then(
      (r) => setS({ enabled: r?.enabled !== false, requests: Number(r?.requests) || 0, recommended: Array.isArray(r?.recommended) ? r.recommended : [], learned: Array.isArray(r?.learned) ? r.learned : [] }),
      () => {},
    );
  useEffect(() => {
    void load();
  }, []);
  if (!s) return null;
  const accept = async (id: string) => {
    setBusy(id);
    try {
      const r = await api('/api/skills/suggestions/accept', { id });
      if (r.skill) {
        toast(`Added the skill “${r.skill.name}”`, 'ok');
        onInstalled();
      } else if (r.draft) onDraft(r.draft);
      await load();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy('');
    }
  };
  const dismiss = async (id: string) => {
    await api('/api/skills/suggestions/dismiss', { id }).catch(() => {});
    await load();
  };
  const setLearning = async (on: boolean) => {
    await api('/api/config', { learnActivity: on }).catch((e) => toast(e.message, 'err'));
    await load();
  };
  const forget = async () => {
    await api('/api/skills/suggestions/forget', {});
    toast('Forgot your activity', 'ok');
    await load();
  };
  const none = !s.recommended.length && !s.learned.length;
  return (
    <div className="rounded-xl border border-accent/30 bg-accent-soft/20 p-3">
      <div className="flex items-center gap-2">
        <Lightbulb size={14} className="text-accent" />
        <div className="flex-1 text-[13px] font-medium">Recommended for you</div>
        <Toggle on={s.enabled} onChange={setLearning} label="Learn from what I do" />
      </div>
      {!s.enabled ? (
        <p className="mt-1.5 text-[12px] text-muted">Turned off. CruzCode isn't noting anything about your requests.</p>
      ) : none ? (
        <p className="mt-1.5 text-[12px] text-muted">
          Nothing yet. As you use CruzCode it notes what your requests are about, on this computer only, and suggests skills that fit how you work.
          {s.requests > 0 && ` (${s.requests} request${s.requests === 1 ? '' : 's'} so far.)`}
        </p>
      ) : (
        <div className="mt-2 space-y-2">
          {s.recommended.map((r) => (
            <div key={r.id} className="flex items-start gap-3 rounded-lg border border-line bg-bg/60 px-3 py-2">
              <Sparkles size={14} className="mt-0.5 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium">{r.name}</div>
                <div className="text-[12px] text-fg-2">{r.reason}</div>
                <div className="mt-0.5 line-clamp-2 text-[11.5px] text-muted">{r.description}</div>
              </div>
              <div className="flex shrink-0 flex-col gap-1">
                <Button size="sm" variant="primary" disabled={!!busy} onClick={() => accept(r.id)}>
                  {busy === r.id ? <Spinner size={12} /> : <Plus size={12} />} Add
                </Button>
                <Button size="sm" variant="ghost" onClick={() => dismiss(r.id)}>
                  Not interested
                </Button>
              </div>
            </div>
          ))}
          {s.learned.map((l) => (
            <div key={l.id} className="flex items-start gap-3 rounded-lg border border-line bg-bg/60 px-3 py-2">
              <Repeat size={14} className="mt-0.5 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium">Make a skill for “{l.title}”</div>
                <div className="text-[12px] text-fg-2">{l.reason}</div>
                <ul className="mt-1 space-y-0.5">
                  {l.examples.slice(0, 3).map((e, i) => (
                    <li key={i} className="truncate text-[11.5px] text-muted">
                      “{e}”
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex shrink-0 flex-col gap-1">
                <Button size="sm" variant="primary" disabled={!!busy} onClick={() => accept(l.id)}>
                  {busy === l.id ? <Spinner size={12} /> : <Pencil size={12} />} {busy === l.id ? 'Drafting…' : 'Create'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => dismiss(l.id)}>
                  Not interested
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      {s.enabled && s.requests > 0 && (
        <button onClick={forget} className="mt-2 text-[11.5px] text-muted hover:text-fg hover:underline">
          Forget my activity
        </button>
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
  const looksLikeGitHub = (t: string) =>
    /^(https?:\/\/)?(www\.)?(github\.com|raw\.githubusercontent\.com|skills\.sh)\/\S+/i.test(t.trim()) || /^[\w.-]+\/[\w.-]+(@[\w.:-]+)?$/.test(t.trim()) || /^(npx|bunx|pnpm dlx|yarn dlx)\s+(-y\s+)?skills/i.test(t.trim());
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
        <Github size={14} /> Install from GitHub or skills.sh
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
          placeholder="Paste a GitHub or skills.sh link, or an npx skills add command"
          aria-label="GitHub link to a skill"
        />
        <Button variant="primary" disabled={!url.trim() || busy} onClick={() => install(url.trim())}>
          {busy ? <Spinner size={12} /> : <Download size={13} />} Install
        </Button>
      </div>
      <p className="mt-1.5 text-[11.5px] text-muted">A GitHub repository, a folder in one, or a SKILL.md link; a skill's page on skills.sh; or the “npx skills add …” command it shows. Private repositories work once GitHub is connected.</p>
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

function SkillEditor({ initial, readOnly, onClose, onSaved }: { initial: { name?: string; text?: string; draft?: { name: string; description: string; body: string } }; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const isNew = !initial.name;
  const [name, setName] = useState(initial.draft?.name ?? '');
  const [description, setDescription] = useState(initial.draft?.description ?? '');
  const [body, setBody] = useState(initial.draft?.body ?? '');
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
