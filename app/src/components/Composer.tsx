// The message box: grows with the text, takes files and images (button, drag and drop, paste), and holds the
// model picker, Chat/Code switch, web search toggle, and send/stop.
import { baseName } from '../lib/platform';
import { pickFolder } from './FolderPicker';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckBadge } from './ModelCheck';
import clsx from 'clsx';
import { create } from 'zustand';
import { ArrowUp, Square, Paperclip, X, FileText, Globe, Code2, MessageSquare, Folder, ChevronDown, Check, Settings2, Eye, Wrench, Brain, Loader2, Sparkles, AlertTriangle, Image as ImageIcon } from 'lucide-react';
import { api, fileToBase64, attachmentUrl } from '../api';
import { isBuild } from '../lib/appstate';
import { MODE_INFO } from './BuildModes';
import { enterCode } from '../lib/tocode';
import { useStore, activeConn, stopConversation } from '../store';
import type { Attachment, Conversation, ModelInfo } from '../types';
import { fmtBytes, fmtCtx, Spinner, Toggle } from './ui';
import { setAutoApprove } from '../lib/autoapprove';
import { codeFitness, type BenchScore } from '../lib/fitness';
import { TiinyHint } from './TiinyHint';
import { useRoom } from '../lib/room';
import { openModels } from '../lib/tiiny';
import { makesPictures } from '@engine/tiinyview.ts';

export type Pending = { key: string; name: string; size: number; uploading: boolean; att?: Attachment; preview?: string; error?: string };

// What you were writing, per chat ('new' for one not started yet). It lives outside the message box, so looking at
// another chat, an upload that finishes meanwhile or a failed send never loses it. An edit has a draft of its own.
type Draft = { text: string; files: Pending[] };
const EMPTY: Draft = { text: '', files: [] };
const useDrafts = create<{ d: Record<string, Draft> }>(() => ({ d: {} }));
const change = (key: string, fn: (x: Draft) => Draft) =>
  useDrafts.setState(({ d }) => {
    const { [key]: was, ...rest } = d;
    const next = fn(was ?? EMPTY);
    return { d: next.text || next.files.length ? { ...rest, [key]: next } : rest };
  });

/** Put text in a chat's message box, ahead of anything typed there. */
export const backToBox = (conv: string, items: { text: string }[]) => change(conv, (x) => ({ ...x, text: [...items.map((i) => i.text), x.text].filter(Boolean).join('\n\n') }));

export function Composer({ conv, editing, onCancelEdit, onEditLast, autoFocus, placeholder }: { conv: Conversation | null; editing?: { id: string; text: string } | null; onCancelEdit?: () => void; onEditLast?: () => void; autoFocus?: boolean; placeholder?: string }) {
  const draftKey = editing ? `edit:${editing.id}` : (conv?.id ?? 'new');
  const { text, files } = useDrafts((s) => s.d[draftKey] ?? EMPTY);
  const setText = (t: string) => change(draftKey, (x) => ({ ...x, text: t }));
  const setFiles = (fn: (f: Pending[]) => Pending[]) => change(draftKey, (x) => ({ ...x, files: fn(x.files) }));
  const [sending, setSending] = useState(false);
  const cancelEdit = () => (change(draftKey, () => EMPTY), onCancelEdit?.());
  const [drag, setDrag] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const live = useStore((s) => s.live);
  const draft = useStore((s) => s.draft);
  const busy = !!live;
  const mode = conv?.mode ?? draft.mode;
  const bot = useStore((s) => (mode === 'chat' ? s.server?.bots?.find((b) => b.id === (conv ? conv.botId : draft.botId)) : undefined));
  const folder = conv ? conv.folder : draft.folder;
  const building = conv ? conv.build : draft.build;
  const webSearch = conv?.webSearch ?? draft.webSearch;

  useLayoutEffect(() => {
    if (editing) {
      setText(editing.text);
      setTimeout(() => {
        ta.current?.focus();
        ta.current?.setSelectionRange(editing.text.length, editing.text.length);
      }, 10);
    }
  }, [editing]);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.4) + 'px';
  }, [text]);

  const addFiles = async (list: FileList | File[]) => {
    for (const f of Array.from(list)) {
      if (f.size > 40 * 1024 * 1024) {
        useStore.getState().toast(`${f.name} is larger than 40 MB`, 'err');
        continue;
      }
      const key = `${f.name}-${f.size}-${Math.random()}`;
      const preview = f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined;
      setFiles((x) => [...x, { key, name: f.name || 'pasted.png', size: f.size, uploading: true, preview }]);
      try {
        const r = await api<{ attachment: Attachment }>('/api/upload', { name: f.name || 'pasted.png', mime: f.type, data: await fileToBase64(f) });
        setFiles((x) => x.map((p) => (p.key === key ? { ...p, uploading: false, att: r.attachment } : p)));
      } catch (e: any) {
        setFiles((x) => x.map((p) => (p.key === key ? { ...p, uploading: false, error: e.message } : p)));
      }
    }
  };

  const send = async () => {
    const t = text.trim();
    const atts = files.filter((f) => f.att).map((f) => f.att!.id);
    if ((!t && !atts.length) || busy || sending || files.some((f) => f.uploading)) return;
    const st = useStore.getState();
    // a new chat in a project gets the project's folder, made on first send if the project has none
    if (mode === 'project' && !folder && !building && !(!conv && draft.projectId)) {
      st.toast('Choose a project folder first (the folder button below).', 'err');
      return;
    }
    const body: any = { text: t, attachments: atts };
    if (conv) body.conv = conv.id;
    else Object.assign(body, { mode: draft.mode, build: draft.build, folder: draft.build ? undefined : draft.folder, projectId: draft.projectId, botId: draft.botId, webSearch: draft.webSearch, model: draft.model, profile: draft.profile, permissionMode: (draft as any).permissionMode });
    if (editing) body.editOf = editing.id;
    const key = draftKey;
    // an edit stays open until it's sent; anything else leaves the box at once
    if (!editing) change(key, () => EMPTY);
    setSending(true);
    try {
      const r = await api<{ conv: string }>('/api/send', body);
      if (editing) cancelEdit();
      if (!conv) await st.openConversation(r.conv);
    } catch (e: any) {
      // back where it was written, before anything typed since
      if (!editing) change(key, (x) => ({ text: [text, x.text].filter(Boolean).join('\n\n'), files: [...files, ...x.files] }));
      st.toast(e.message, 'err');
    } finally {
      setSending(false);
    }
  };

  const stop = () => stopConversation(live?.conv);

  const setOpt = async (patch: Partial<Conversation> & Record<string, any>) => {
    if (conv) await api(`/api/conversations/${conv.id}/update`, patch);
    else useStore.setState({ draft: { ...useStore.getState().draft, ...patch } as any });
  };

  const chooseFolder = async () => {
    const r = await pickFolder({ prompt: 'Choose the project folder CruzCode should work in' });
    if (r.path) await setOpt({ folder: r.path, mode: 'project' });
  };

  const canSend = (text.trim() || files.some((f) => f.att)) && !sending && !files.some((f) => f.uploading);

  return (
    <div
      className={clsx('@container relative rounded-2xl border bg-card shadow-pop transition-colors', drag ? 'border-accent' : 'border-line-2 focus-within:border-fg-2/40')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
      }}
    >
      {editing && (
        <div className="flex items-center justify-between border-b border-line px-4 py-1.5 text-[12px] text-muted">
          <span>Editing your message: sending creates a new version of the conversation from here.</span>
          <button onClick={cancelEdit} className="hover:text-fg">
            Cancel
          </button>
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {files.map((f) => (
            <div key={f.key} className={clsx('group/f relative flex items-center gap-2 rounded-xl border bg-bg-2 py-1.5 pr-7 pl-1.5 text-[12px]', f.error ? 'border-err/60' : 'border-line')}>
              {f.preview || f.att?.kind === 'image' ? (
                <img src={f.preview ?? attachmentUrl(f.att!.id)} className="h-9 w-9 rounded-lg object-cover" />
              ) : (
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-card text-muted">{f.uploading ? <Spinner size={13} /> : <FileText size={16} />}</span>
              )}
              <div className="max-w-[160px]">
                <div className="truncate font-medium">{f.name}</div>
                <div className="text-[11px] text-muted">{f.error ?? (f.uploading ? 'Uploading…' : `${fmtBytes(f.size)}${f.att?.kind === 'binary' ? ' · not readable' : ''}`)}</div>
              </div>
              <button title="Remove this file" aria-label="Remove this file" onClick={() => setFiles((x) => x.filter((p) => p.key !== f.key))} className="absolute top-1 right-1 rounded-full p-0.5 text-muted hover:bg-hover hover:text-fg">
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {mode === 'project' && <FitnessNote conv={conv} />}
      <AutoOffNote conv={conv} />
      <TiinyHint conv={conv} text={text} attachments={files.flatMap((f) => (f.att ? [f.att.id] : []))} mode={mode} off={busy || !!editing || !!conv?.build} />
      <textarea
        data-tour="composer"
        id="composer"
        ref={ta}
        rows={1}
        autoFocus={autoFocus}
        value={text}
        placeholder={placeholder ?? (bot ? `Message ${bot.name}…` : building ? (building === 'idea' ? 'What would you like to make? Say it in your own words…' : conv?.current ? 'What should change?' : `Describe the ${building === 'web' ? 'web' : 'phone'} app you want…`) : mode === 'project' ? 'Describe what to build or change…' : 'How can I help you today?')}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const fl = Array.from(e.clipboardData.files);
          if (fl.length) {
            e.preventDefault();
            void addFiles(fl);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          } else if (e.key === 'ArrowUp' && !text && onEditLast) {
            e.preventDefault();
            onEditLast();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            if (busy) void stop();
            else if (editing) cancelEdit();
          }
        }}
        className="block max-h-[40vh] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none placeholder:text-muted"
      />
      <div className="flex items-center gap-1 px-2.5 pt-1 pb-2.5">
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => (e.target.files && void addFiles(e.target.files), (e.target.value = ''))} />
        <IconBtn title="Attach files or images" onClick={() => fileInput.current?.click()}>
          <Paperclip size={16} />
        </IconBtn>
        {(conv && isBuild(conv)) || bot ? null : <div data-tour="mode" className="ml-0.5 flex shrink-0 items-center rounded-lg border border-line p-0.5 text-[12.5px]">
          <button onClick={() => setOpt({ mode: 'chat', build: undefined })} className={clsx('flex items-center gap-1 rounded-md px-2 py-1', mode === 'chat' ? 'bg-hover text-fg' : 'text-muted hover:text-fg')} title="Chat with artifacts">
            <MessageSquare size={13} /> <span className="@max-[540px]:hidden">Chat</span>
          </button>
          <button
            onClick={() => (folder ? setOpt({ mode: 'project', build: undefined }) : (!conv && useStore.setState({ draft: { ...useStore.getState().draft, build: undefined } }), enterCode(conv ?? null)))}
            className={clsx('flex items-center gap-1 rounded-md px-2 py-1', mode === 'project' && !building ? 'bg-hover text-fg' : 'text-muted hover:text-fg')}
            title="Project mode: CruzCode reads, writes and runs code in a folder"
          >
            <Code2 size={13} /> <span className="@max-[540px]:hidden">Code</span>
          </button>
          {!conv && (['web', 'mobile'] as const).map((b) => {
            const m = MODE_INFO[b];
            return (
              <button key={b} onClick={() => setOpt({ mode: 'project', build: b })} aria-pressed={building === b} className={clsx('flex items-center gap-1 rounded-md px-2 py-1 whitespace-nowrap', building === b ? 'bg-hover text-fg' : 'text-muted hover:text-fg')} title={m.hint}>
                <m.icon size={13} /> <span className="@max-[640px]:hidden">{m.label}</span>
              </button>
            );
          })}
        </div>}
        {building ? null : mode === 'project' ? (
          <button onClick={chooseFolder} className="flex min-w-0 items-center gap-1 rounded-lg px-2 py-1.5 text-[12.5px] text-fg-2 hover:bg-hover" title={folder ?? 'Choose a folder'}>
            <Folder size={14} className="shrink-0" />
            <span className="max-w-[160px] truncate @max-[540px]:max-w-[70px]">{folder ? baseName(folder) : !conv && draft.projectId ? 'New project folder' : 'Choose folder…'}</span>
          </button>
        ) : (
          <IconBtn title={webSearch ? 'Web search is on' : 'Web search is off'} onClick={() => setOpt({ webSearch: !webSearch })} active={webSearch}>
            <Globe size={16} />
          </IconBtn>
        )}
        {mode === 'project' && <AutoApproveSwitch conv={conv} />}
        <div className="flex-1" />
        <ModelPicker conv={conv} />
        {busy ? (
          <button onClick={stop} title="Stop (Esc)" className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-fg text-bg hover:opacity-85">
            <Square size={12} fill="currentColor" />
          </button>
        ) : (
          <button onClick={send} disabled={!canSend} title="Send (Enter)" className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-white transition-opacity hover:bg-accent-2 disabled:opacity-35">
            <ArrowUp size={17} strokeWidth={2.4} />
          </button>
        )}
      </div>
      {drag && <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-2xl bg-accent/10 text-[13px] font-medium text-accent">Drop files to attach</div>}
    </div>
  );
}

/** Code mode: Auto-approve on or off for this chat (or the chat about to start). Turning it on shows the notice. */
export function AutoApproveSwitch({ conv }: { conv: Conversation | null }) {
  const draft = useStore((s) => s.draft) as any;
  const fallback = useStore((s) => s.server?.defaults?.permissionMode);
  const draftMode = draft.permissionMode ?? fallback;
  const on = (conv ? conv.permissionMode : draftMode) === 'yolo';
  const flip = () => {
    if (conv) return void setAutoApprove(conv, !on);
    // a chat not started yet: remember it on the draft; it is sent with the first message
    const target = { id: 'new', permissionMode: draftMode };
    void setAutoApprove(target, !on, async (patch) => useStore.setState({ draft: { ...useStore.getState().draft, ...patch } as any }));
  };
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={flip}
      title={on ? 'Auto-approve is on: CruzCode writes, deletes and runs commands without asking' : 'Auto-approve: let CruzCode work without asking, so you can walk away'}
      className={clsx('flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px]', on ? 'bg-err/15 text-err' : 'text-fg-2 hover:bg-hover hover:text-fg')}
    >
      <span className={clsx('relative h-4 w-7 rounded-full transition-colors', on ? 'bg-err' : 'bg-line-2')}>
        <span className={clsx('absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all', on ? 'left-[14px]' : 'left-0.5')} />
      </span>
      <span className="@max-[540px]:hidden">Auto-approve</span>
    </button>
  );
}

function IconBtn({ children, title, onClick, active }: { children: any; title: string; onClick: () => void; active?: boolean }) {
  return (
    <button title={title} onClick={onClick} className={clsx('flex h-8 w-8 items-center justify-center rounded-lg hover:bg-hover', active ? 'text-accent' : 'text-fg-2 hover:text-fg')}>
      {children}
    </button>
  );
}

export function ModelBadges({ m }: { m: ModelInfo }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-muted">
      {m.tools && <Wrench size={11} aria-label="Tools" />}
      {m.vision && <Eye size={11} aria-label="Vision" />}
      {m.thinking && m.thinking !== 'none' && <Brain size={11} aria-label="Thinking" />}
    </span>
  );
}

export function ModelPicker({ conv, up = true }: { conv: Conversation | null; up?: boolean }) {
  const server = useStore((s) => s.server);
  const draft = useStore((s) => s.draft);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as any) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  const room = useRoom(ref, open, up, 420);
  if (!server) return null;
  const profileName = conv?.profile ?? draft.profile ?? server.activeProfile;
  const ac = activeConn(server, profileName);
  const autoDefault = server.autoRoute !== false;
  const model = conv?.model || draft.model || (autoDefault ? '@auto' : ac?.profile?.model) || '';
  const isAuto = model === '@auto';
  const status = ac?.conn;
  const chatting = (conv?.mode ?? draft.mode) === 'chat' && !(conv?.build ?? draft.build);
  const pick = async (profile: string, id: string, picture = false) => {
    setOpen(false);
    if (conv) await api(`/api/conversations/${conv.id}/update`, { profile, model: id });
    else useStore.setState({ draft: { ...useStore.getState().draft, model: id, profile } });
    if (picture) return; // for this chat only: new chats and Code mode need a model that writes
    // with Auto on for new chats, a pick is for this chat only; with it off, it is also the model new chats start with
    if (id === '@auto') autoDefault || (await api('/api/config', { autoRoute: true }));
    else if (!autoDefault) await api('/api/config', { profiles: { [profile]: { model: id } }, activeProfile: profile, autoRoute: false });
  };
  if (!server.profiles.length)
    return (
      <button onClick={() => useStore.getState().setModal({ kind: 'settings', tab: 'connections' })} className="rounded-lg px-2.5 py-1.5 text-[12.5px] whitespace-nowrap text-accent hover:bg-hover">
        Connect a model…
      </button>
    );
  return (
    <div ref={ref} className="relative min-w-0">
      <button data-tour="model" onClick={() => setOpen(!open)} className="flex max-w-[260px] min-w-0 items-center gap-1.5 rounded-lg px-2.5 @max-[540px]:max-w-[170px] py-1.5 text-[12.5px] text-fg-2 hover:bg-hover hover:text-fg" title={status?.error || `${ac?.profile?.label}: ${model}`}>
        {status?.checking ? <Loader2 size={12} className="spin" /> : <span className={clsx('h-1.5 w-1.5 shrink-0 rounded-full', status?.ok ? 'bg-ok' : status ? 'bg-err' : 'bg-muted')} />}
        {isAuto && <Sparkles size={12} className="shrink-0 text-accent" />}
        <span className="truncate @max-[360px]:hidden">{isAuto ? 'Auto' : model === 'auto' || !model ? 'Whatever is loaded' : model.replace(/:latest$/, '')}</span>
        <ChevronDown size={13} className="shrink-0" />
      </button>
      {open && (
        <div className={clsx('fade-in absolute right-0 z-40 flex w-[380px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl border border-line bg-card shadow-pop', room.up ? 'bottom-full mb-1.5' : 'top-full mt-1.5')} style={{ maxHeight: Math.min(room.max, 560) }}>
          <div className="shrink-0 border-b border-line p-2">
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models…" className="w-full rounded-lg bg-bg-2 px-3 py-1.5 text-[13px] outline-none placeholder:text-muted" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {'auto best model for each task'.includes(q.toLowerCase()) && (
              <ModelRow
                active={isAuto}
                onClick={() => pick(profileName, '@auto')}
                title="Auto: best model for each task"
                sub="Picks a coder, vision, reasoning or fast model per message, from every connection"
                badges={<Sparkles size={12} className="text-accent" />}
              />
            )}
            {server.profiles.map((p) => {
              const c = server.conn[p.name];
              const models = (c?.models ?? []).filter((m) => m.type !== 'embedding' && m.chat !== false && m.id.toLowerCase().includes(q.toLowerCase()));
              const painters = p.type === 'tiiny' && chatting ? (c?.models ?? []).filter((m) => makesPictures(m) && m.id.toLowerCase().includes(q.toLowerCase())) : [];
              return (
                <div key={p.name} className="mb-1">
                  <div className="flex items-center gap-2 px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                    <span className={clsx('h-1.5 w-1.5 rounded-full', c?.ok ? 'bg-ok' : c?.checking ? 'bg-warn' : 'bg-err')} />
                    {p.label}
                    <span className="truncate font-normal normal-case">{p.type === 'ollama' ? 'Ollama' : p.type === 'tiiny' ? 'Tiiny' : 'OpenAI-compatible'}</span>
                  </div>
                  {c?.error && <div className="px-2.5 pb-1 text-[12px] text-err">{c.error}</div>}
                  {c?.checking && !models.length && <div className="px-2.5 pb-1 text-[12px] text-muted">Connecting…</div>}
                  {p.type === 'tiiny' && 'whatever is loaded'.includes(q.toLowerCase()) && (
                    <ModelRow active={profileName === p.name && model === 'auto'} onClick={() => pick(p.name, 'auto')} title="Whatever is loaded" sub={noChatLoaded(c) ? 'No chat model is loaded on it right now' : 'Whatever chat model the Tiiny has loaded'} />
                  )}
                  {p.type === 'tiiny' && noChatLoaded(c) && !q && (
                    <button onClick={() => (setOpen(false), openModels())} className="mx-2.5 mb-1.5 text-left text-[12px] text-accent hover:underline">
                      Load one on the Tiiny Models page…
                    </button>
                  )}
                  {models.map((m) => (
                    <ModelRow
                      key={m.id}
                      active={profileName === p.name && model === m.id}
                      onClick={() => pick(p.name, m.id)}
                      title={m.id.replace(/:latest$/, '')}
                      sub={[m.params, m.quant, m.contextWindow ? `${fmtCtx(m.contextWindow)} context` : '', m.size ? fmtBytes(m.size) : '', m.loaded ? 'loaded' : ''].filter(Boolean).join(' · ')}
                      badges={
                        <>
                          <ModelBadges m={m} />
                          <CheckBadge k={`${p.name}/${m.id}`} />
                        </>
                      }
                    />
                  ))}
                  {painters.map((m) => (
                    <ModelRow
                      key={m.id}
                      active={profileName === p.name && model === m.id}
                      onClick={() => pick(p.name, m.id, true)}
                      title={m.id}
                      sub={m.edits ? 'Makes and changes pictures: every message becomes one' : 'Makes pictures: every message becomes one'}
                      badges={<ImageIcon size={12} className="text-muted" aria-label="Makes pictures" />}
                    />
                  ))}
                </div>
              );
            })}
          </div>
          <div className="shrink-0 border-t border-line px-4 py-2.5">
            <Toggle on={autoDefault} label="Use Auto for new chats" onChange={(v) => void api('/api/config', { autoRoute: v }).then(() => v || localStorage.setItem(AUTO_KEPT_OFF, '1'), (e) => useStore.getState().toast(e.message, 'err'))} />
          </div>
          <button onClick={() => (setOpen(false), useStore.getState().setModal({ kind: 'settings', tab: 'connections' }))} className="flex w-full shrink-0 items-center gap-2 border-t border-line px-4 py-2.5 text-[12.5px] text-fg-2 hover:bg-hover">
            <Settings2 size={13} /> Manage connections…
          </button>
        </div>
      )}
    </div>
  );
}

/** A Tiiny lists only what it has loaded, and that can be image or video models alone. */
export const noChatLoaded = (c?: { ok: boolean; models: ModelInfo[] }) => !!c?.ok && !c.models.some((m) => m.type !== 'embedding' && m.chat !== false);

function ModelRow({ title, sub, active, onClick, badges }: { title: string; sub?: string; active: boolean; onClick: () => void; badges?: any }) {
  return (
    <button onClick={onClick} className={clsx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left hover:bg-hover', active && 'bg-hover')}>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[13px]">{title}</span>
          {badges}
        </span>
        {sub && <span className="block truncate text-[11.5px] text-muted">{sub}</span>}
      </span>
      {active && <Check size={14} className="shrink-0 text-accent" />}
    </button>
  );
}

// ---------- is this model up to Code mode? ----------
let scoreCache: { at: number; scores: BenchScore[] } | null = null;
async function benchScores(): Promise<BenchScore[]> {
  if (scoreCache && Date.now() - scoreCache.at < 60_000) return scoreCache.scores;
  const r = await api<{ reports: BenchScore[] }>('/api/bench').catch(() => ({ reports: [] as BenchScore[] }));
  scoreCache = { at: Date.now(), scores: r.reports ?? [] };
  return scoreCache.scores;
}

/** A quiet warning above the message box when the chosen model is likely too small for coding. */
const AUTO_KEPT_OFF = 'cruz.autoKeptOff';
/** Auto is off for new chats, which used to happen just by picking a model: say so once, with the way back. */
export function AutoOffNote({ conv }: { conv: Conversation | null }) {
  const server = useStore((s) => s.server);
  const [gone, setGone] = useState(() => !!localStorage.getItem(AUTO_KEPT_OFF));
  if (gone || conv || server?.autoRoute !== false || !server.profiles.some((p) => !p.cloud)) return null;
  const turnOn = () =>
    api('/api/config', { autoRoute: true }).then(
      () => useStore.setState((s) => ({ draft: { ...s.draft, model: undefined, profile: undefined } })),
      (e) => useStore.getState().toast(e.message, 'err'),
    );
  return (
    <div role="status" className="mx-3 mt-2.5 flex items-start gap-2 rounded-lg bg-bg-2 px-3 py-2 text-[12.5px] text-fg-2">
      <Sparkles size={14} className="mt-0.5 shrink-0 text-accent" />
      <span className="flex-1">Auto is off, so new chats always use the same model. With Auto on, each message goes to the model that suits it.</span>
      <button onClick={() => void turnOn()} className="shrink-0 font-medium text-accent hover:underline">Turn on Auto</button>
      <button onClick={() => (localStorage.setItem(AUTO_KEPT_OFF, '1'), setGone(true))} className="shrink-0 text-muted hover:text-fg">Keep it off</button>
    </div>
  );
}

export function FitnessNote({ conv }: { conv: Conversation | null }) {
  const server = useStore((s) => s.server);
  const draft = useStore((s) => s.draft);
  const [scores, setScores] = useState<BenchScore[]>([]);
  const [hidden, setHidden] = useState<string[]>(() => JSON.parse(localStorage.getItem('cruz.fitnessOk') ?? '[]'));
  useEffect(() => {
    void benchScores().then(setScores);
  }, [conv?.id]);
  if (!server) return null;
  const ac = activeConn(server, conv?.profile ?? draft.profile ?? server.activeProfile);
  const id = conv?.model || draft.model || (server.autoRoute !== false ? '@auto' : ac?.profile?.model) || '';
  const info = ac?.conn?.models.find((m) => m.id === id) ?? (id ? { id } : undefined);
  const fit = codeFitness(info, scores);
  if (fit.level !== 'weak' || hidden.includes(id)) return null;
  const keep = () => {
    const next = [...hidden, id];
    localStorage.setItem('cruz.fitnessOk', JSON.stringify(next));
    setHidden(next);
  };
  return (
    <div role="status" className="mx-3 mt-2.5 flex items-start gap-2 rounded-lg bg-warn/10 px-3 py-2 text-[12.5px] text-fg-2">
      <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
      <div className="min-w-0 flex-1">
        <b className="font-medium text-fg">{id.replace(/:latest$/, '')}</b> may struggle in Code mode. {fit.reason} For coding, choose a 12B or larger model, or Auto.{' '}
        <button className="text-accent hover:underline" onClick={() => useStore.getState().setModal({ kind: 'settings', tab: 'benchmark' })}>
          Test it
        </button>
      </div>
      <button className="shrink-0 text-muted hover:text-fg" onClick={keep} title="Don’t warn about this model again">
        Use it anyway
      </button>
    </div>
  );
}
