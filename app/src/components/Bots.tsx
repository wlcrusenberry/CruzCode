// Bots: a gallery of saved assistants, ready-made ones to add, and each bot's own page: what it does, its files and
// skills, a schedule, and Telegram.
import { sure } from './Ask';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import clsx from 'clsx';
import { Bot as BotGlyph, PenLine, Lightbulb, FileText, Mail, ClipboardList, Search, Sun, MessageCircle, Map as MapGlyph, BookOpen, Heart, Code2, ChefHat, Plane, Star, Plus, Upload, ChevronLeft, ChevronRight, MessageSquare, MoreHorizontal, Copy, Trash2, Download, Clock, Send, Sparkles, X, Play, Globe, TriangleAlert } from 'lucide-react';
import { BOT_STARTERS, BOT_ICONS, BOT_COLORS } from '@engine/bot-starters.ts';
import type { BotIcon, BotColor } from '@engine/bot-starters.ts';
import { useStore } from '../store';
import { api, fileToBase64, openUrl } from '../api';
import { deletedToast, HOLD_NOTE } from '../lib/trash';
import { Button, Field, Menu, Modal, Spinner, Toggle, inputCls, fmtBytes } from './ui';
import type { Bot, BotFields, BotSchedule } from '../types';

const GLYPH: Record<BotIcon, any> = { bot: BotGlyph, pen: PenLine, bulb: Lightbulb, file: FileText, mail: Mail, notes: ClipboardList, search: Search, sun: Sun, chat: MessageCircle, map: MapGlyph, book: BookOpen, heart: Heart, code: Code2, food: ChefHat, plane: Plane, star: Star };
const ICON_NAMES: Record<BotIcon, string> = { bot: 'Robot', pen: 'Pen', bulb: 'Light bulb', file: 'Page', mail: 'Envelope', notes: 'Clipboard', search: 'Magnifier', sun: 'Sun', chat: 'Speech bubble', map: 'Map', book: 'Book', heart: 'Heart', code: 'Code', food: 'Chef’s hat', plane: 'Plane', star: 'Star' };
const TINT: Record<BotColor, string> = { clay: '#c15f3c', blue: '#3f76c4', green: '#3c8a5c', violet: '#7b62bd', amber: '#a9761b', rose: '#bf4f73' };

export function BotFace({ icon, color, size = 36 }: { icon: BotIcon; color: BotColor; size?: number }) {
  const G = GLYPH[icon] ?? BotGlyph;
  const c = TINT[color] ?? TINT.clay;
  return (
    <span className="flex shrink-0 items-center justify-center rounded-xl" style={{ width: size, height: size, color: c, background: `color-mix(in srgb, ${c} 15%, transparent)` }}>
      <G size={Math.round(size * 0.52)} />
    </span>
  );
}

const EMPTY: BotFields = { name: '', icon: 'bot', color: 'clay', description: '', instructions: '', greeting: '', starters: [], webSearch: false, artifacts: false, skills: [] };
type Draft = { bot: BotFields; from: string; notes: string[] };
const open = (id: string, draft?: Draft) => useStore.getState().setView({ kind: 'bot', id, draft });
export const chatWithBot = (b: Pick<Bot, 'id' | 'webSearch' | 'profile' | 'model'>) => useStore.getState().newChat({ botId: b.id, webSearch: b.webSearch, model: b.model, profile: b.profile });
const oops = (e: any) => useStore.getState().toast(e.message, 'err');

/** Show a drafted bot, unless the user has gone elsewhere meanwhile: then say it's ready. */
const showDraft = (d: Draft) => {
  if (useStore.getState().view.kind === 'bots') open('new', d);
  else useStore.getState().toast('Your new bot is ready to look over.', 'ok', { label: 'Open', run: () => open('new', d) });
};
// changes to a bot not saved yet, kept when the page is left some other way than its Back link
const unsaved = new Map<string, BotFields>();

export function BotsPage() {
  const server = useStore((s) => s.server);
  const remote = useStore((s) => s.remote);
  const bots = server?.bots ?? [];
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'draft' | 'import' | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const shown = [...bots].sort((a, b) => Number(!!b.starred) - Number(!!a.starred));
  const describe = async () => {
    if (!text.trim() || busy) return;
    setBusy('draft');
    try {
      showDraft((await api<{ draft: Draft }>('/api/bots/draft', { text })).draft);
    } catch (e: any) {
      oops(e);
    } finally {
      setBusy(null);
    }
  };
  const importFile = async (f?: File) => {
    if (!f) return;
    setBusy('import');
    try {
      showDraft((await api<{ draft: Draft }>('/api/bots/import', { name: f.name, data: await fileToBase64(f) })).draft);
    } catch (e: any) {
      oops(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[920px] px-8 py-10 [html[data-device=phone]_&]:px-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-serif text-[30px]">Bots</h1>
          {!remote && (
            <div className="flex gap-2">
              <Button onClick={() => picker.current?.click()} disabled={!!busy} title="Bring in a bot file, a character card (PNG or JSON), an Open WebUI model, a SKILL.md or a text file. You look it over before anything is saved.">
                {busy === 'import' ? <Spinner /> : <Upload size={15} />} Import
              </Button>
              <Button variant="primary" onClick={() => open('new')}>
                <Plus size={15} /> New bot
              </Button>
              <input ref={picker} type="file" className="hidden" aria-label="Bot file" accept=".json,.png,.md,.txt,.modelfile,*" onChange={(e) => (void importFile(e.target.files?.[0]), (e.target.value = ''))} />
            </div>
          )}
        </div>
        <p className="mt-2 max-w-[620px] text-[13.5px] text-fg-2">A bot is an assistant you set up once and use again: it remembers its job, its files and how you like things done. It can also work on a schedule or answer you on Telegram.</p>

        {!remote && (
          <form className="mt-6 rounded-2xl border border-line bg-card p-4" onSubmit={(e) => (e.preventDefault(), void describe())}>
            <label htmlFor="bot-idea" className="text-[13.5px] font-medium">What should your bot do?</label>
            <textarea id="bot-idea" value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="For example: plan a week of simple dinners from what’s in my fridge. You can also paste instructions from a ChatGPT GPT or a Gem." className={inputCls + ' mt-2 resize-y py-2'} />
            <div className="mt-2 flex items-center justify-between gap-3">
              <span className="text-[12px] text-muted">Your model fills in the form. You check it before saving.</span>
              <Button type="submit" size="sm" disabled={!text.trim() || !!busy}>
                {busy === 'draft' ? <Spinner /> : <Sparkles size={14} />} {busy === 'draft' ? 'Writing…' : 'Set it up for me'}
              </Button>
            </div>
          </form>
        )}

        {shown.length > 0 && (
          <div className="mt-8 grid grid-cols-1 gap-3 md:grid-cols-2">
            {shown.map((b) => (
              <div key={b.id} className="flex flex-col rounded-2xl border border-line bg-card p-4">
                <button onClick={() => (remote ? chatWithBot(b) : open(b.id))} className="flex items-start gap-3 text-left" title={remote ? 'Chat' : 'Open this bot’s page'}>
                  <BotFace icon={b.icon} color={b.color} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[15px] font-semibold">
                      <span className="truncate">{b.name}</span>
                      {b.starred && <Star size={13} className="shrink-0 fill-current text-warn" />}
                    </span>
                    <span className="mt-0.5 line-clamp-2 text-[13px] text-fg-2">{b.description || b.instructions || 'No description yet'}</span>
                  </span>
                </button>
                <div className="mt-3 flex items-center gap-3 text-[12px] text-muted">
                  <Button size="sm" onClick={() => chatWithBot(b)}>
                    <MessageSquare size={13} /> Chat
                  </Button>
                  {b.schedules.some((s) => s.on) && (
                    <span className="flex items-center gap-1" title="Runs on a schedule"><Clock size={13} /> {when(b.schedules.filter((s) => s.on).sort((x, y) => x.nextRun - y.nextRun)[0].nextRun)}</span>
                  )}
                  {b.telegram?.on && <TelegramDot b={b} />}
                </div>
              </div>
            ))}
          </div>
        )}

        {!remote && (
          <>
            <h2 className="mt-10 text-[15px] font-semibold">Ready-made bots</h2>
            <p className="mt-1 text-[13px] text-muted">Add one and change anything you like.</p>
            <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2">
              {BOT_STARTERS.map((s) => (
                <button key={s.key} onClick={() => open('new', { bot: { ...EMPTY, ...s, webSearch: !!s.webSearch }, from: '', notes: s.needs ? [s.needs] : [] })} className="flex items-start gap-3 rounded-xl border border-line px-3.5 py-3 text-left hover:border-line-2 hover:bg-hover">
                  <BotFace icon={s.icon} color={s.color} size={30} />
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-medium">{s.name}</span>
                    <span className="block text-[12.5px] text-fg-2">{s.description}</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** "today 08:00", "tomorrow 08:00", "Fri 08:00" */
function when(t: number, now = Date.now()) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  return days === 0 ? `today ${time}` : days === 1 ? `tomorrow ${time}` : days === -1 ? `yesterday ${time}` : `${d.toLocaleDateString([], { weekday: 'short', ...(Math.abs(days) > 6 ? { month: 'short', day: 'numeric' } : {}) })} ${time}`;
}
function TelegramDot({ b }: { b: Bot }) {
  const st = b.telegram?.status;
  const bad = st?.state === 'error';
  return (
    <span className={clsx('flex items-center gap-1', bad && 'text-err')} title={bad ? st?.error : st?.state === 'on' ? 'Answers you on Telegram' : 'Telegram isn’t finished setting up'}>
      <Send size={13} /> Telegram{bad ? ' problem' : ''}
    </span>
  );
}

const pick = (b: BotFields): BotFields => ({ name: b.name, icon: b.icon, color: b.color, description: b.description, instructions: b.instructions, greeting: b.greeting, starters: b.starters, profile: b.profile, model: b.model, webSearch: b.webSearch, artifacts: b.artifacts, skills: b.skills });

export function BotPage({ id, draft }: { id: string; draft?: Draft }) {
  const server = useStore((s) => s.server);
  const saved = server?.bots?.find((b) => b.id === id);
  const isNew = id === 'new';
  const [f, setF] = useState<BotFields>(() => pick(draft?.bot ?? unsaved.get(id) ?? saved ?? EMPTY));
  const [more, setMore] = useState(false);
  const [skills, setSkills] = useState<{ name: string; description: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const knowledge = useRef<HTMLInputElement>(null);
  // only what the user changed here is kept; an untouched page follows changes made elsewhere (a phone)
  const edited = useRef(isNew || unsaved.has(id));
  useEffect(() => {
    if (!edited.current && saved) setF(pick(saved));
  }, [saved]);
  useEffect(() => {
    if (edited.current && (f.name || f.instructions)) unsaved.set(id, f);
    else unsaved.delete(id);
  }, [f]);
  useEffect(() => {
    void api<{ skills: any[] }>('/api/skills').then((r) => setSkills(r.skills.filter((s) => !s.disabled))).catch(() => {});
  }, []);
  if (!server) return null;
  if (!isNew && !saved) return <div className="p-10 text-muted">This bot no longer exists.</div>;
  const set = (p: Partial<BotFields>) => ((edited.current = true), setF((x) => ({ ...x, ...p })));
  const dirty = isNew || JSON.stringify(pick(saved!)) !== JSON.stringify(f);
  const save = async (): Promise<Bot | null> => {
    setBusy(true);
    try {
      const r = await api<{ bot: Bot }>(isNew ? '/api/bots' : `/api/bots/${id}/update`, { ...f, profile: f.profile ?? '', model: f.model ?? '' });
      edited.current = false;
      unsaved.delete(id);
      setF(pick(r.bot));
      if (isNew) open(r.bot.id);
      else useStore.getState().toast('Saved', 'ok');
      return r.bot;
    } catch (e: any) {
      oops(e);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const chat = async () => {
    const b = dirty ? await save() : saved!;
    if (b) chatWithBot(b);
  };
  const upload = async (files: File[]) => {
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        await api(`/api/bots/${id}/knowledge`, { name: file.name, mime: file.type, data: await fileToBase64(file) });
      } catch (e: any) {
        oops(e);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const back = async () => {
    if (dirty && (f.name || f.instructions) && !(await sure(isNew ? 'Leave without saving this bot?' : 'Leave without saving your changes?', 'Leave'))) return;
    unsaved.delete(id);
    useStore.getState().setView({ kind: 'bots' });
  };
  const models = Object.entries(server.conn).flatMap(([p, c]) => (c.ok ? c.models.filter((m) => m.chat !== false).map((m) => ({ key: `${p}\n${m.id}`, profile: p, id: m.id, label: server.profiles.find((x) => x.name === p)?.label ?? p, cloud: server.profiles.find((x) => x.name === p)?.cloud })) : []));
  const chosen = f.model ? `${f.profile}\n${f.model}` : '';
  const cloud = server.profiles.find((x) => x.name === f.profile)?.cloud;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[760px] px-8 py-8 [html[data-device=phone]_&]:px-4">
        <button onClick={() => void back()} className="flex items-center gap-1 text-[13px] text-muted hover:text-fg">
          <ChevronLeft size={15} /> Bots
        </button>
        <div className="mt-3 flex items-center gap-3">
          <Menu
            width={240}
            trigger={() => (
              <button title="Change the picture and color" aria-label="Change the picture and color" className="rounded-xl hover:opacity-80">
                <BotFace icon={f.icon} color={f.color} size={46} />
              </button>
            )}
            items={[...BOT_COLORS.map((c) => ({ label: <span className="flex items-center gap-2 capitalize"><i className="h-3 w-3 rounded-full" style={{ background: TINT[c] }} />{c}</span>, checked: f.color === c, onClick: () => set({ color: c }) })), { divider: true, label: '' }, ...BOT_ICONS.map((i) => ({ label: ICON_NAMES[i], icon: <IconOf i={i} />, checked: f.icon === i, onClick: () => set({ icon: i }) }))]}
          />
          <h1 className="min-w-0 flex-1 truncate font-serif text-[27px]">{f.name || 'New bot'}</h1>
          {!isNew && saved && (
            <Menu
              align="right"
              trigger={() => (
                <Button variant="ghost" size="icon" title="More" aria-label="More">
                  <MoreHorizontal size={16} />
                </Button>
              )}
              items={[
                { label: saved.starred ? 'Unstar' : 'Star', icon: <Star size={14} />, onClick: () => void api(`/api/bots/${id}/update`, { starred: !saved.starred }).catch(oops) },
                { label: 'Duplicate', icon: <Copy size={14} />, onClick: () => void api<{ bot: Bot }>(`/api/bots/${id}/duplicate`, {}).then((r) => open(r.bot.id)).catch(oops) },
                { label: 'Export to a file', hint: 'Without its files, schedules or Telegram', icon: <Download size={14} />, onClick: () => void api(`/api/bots/${id}/export`, {}).then((r: any) => r.path && useStore.getState().toast(`Exported to ${r.path}`, 'ok')).catch(oops) },
                { divider: true, label: '' },
                {
                  label: 'Delete bot',
                  icon: <Trash2 size={14} />,
                  danger: true,
                  onClick: async () => {
                    if (!(await sure(`Delete “${saved.name}”? Your chats with it stay. ${HOLD_NOTE}`, 'Delete'))) return;
                    unsaved.delete(id);
                    void api<{ trashed?: string }>(`/api/bots/${id}/delete`, {}).then((r) => (useStore.getState().setView({ kind: 'bots' }), deletedToast(`“${saved.name}”`, r.trashed))).catch(oops);
                  },
                },
              ]}
            />
          )}
          <Button onClick={() => void chat()} disabled={busy || !f.name.trim()}>
            <MessageSquare size={14} /> {dirty ? 'Save and chat' : 'Chat'}
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || !dirty || !f.name.trim()}>
            {busy ? <Spinner /> : null} Save
          </Button>
        </div>

        {isNew && draft && (draft.from || draft.notes.length > 0) && (
          <div className="mt-5 rounded-xl border border-line bg-hover/60 px-4 py-3 text-[13px] text-fg-2">
            {draft.from && <div>{draft.from === 'your description' ? 'Written from your description. Change anything, then save.' : `Read from ${draft.from}. Someone else may have written it, so read the instructions before you save. It got no permissions.`}</div>}
            {draft.notes.map((n) => <div key={n} className={draft.from ? 'mt-1' : ''}>{n}</div>)}
          </div>
        )}

        <div className="mt-6 space-y-5">
          <Field label="Name">
            <input value={f.name} maxLength={60} autoFocus={isNew && !f.name} onChange={(e) => set({ name: e.target.value })} aria-label="Name" className={inputCls + ' py-2'} />
          </Field>
          <Field label="What it does" hint="One sentence, for you and for the bot.">
            <input value={f.description} maxLength={300} onChange={(e) => set({ description: e.target.value })} aria-label="What it does" className={inputCls + ' py-2'} />
          </Field>
          <Field label="Instructions" hint="Tell it how to work, as you would a new colleague: the job, the tone, what to ask, what never to do.">
            <textarea value={f.instructions} maxLength={20000} onChange={(e) => set({ instructions: e.target.value })} aria-label="Instructions" rows={9} className={inputCls + ' resize-y py-2 leading-relaxed'} />
          </Field>
          <Field label="Opening line" hint="What it says when a chat starts.">
            <input value={f.greeting} maxLength={2000} onChange={(e) => set({ greeting: e.target.value })} aria-label="Opening line" className={inputCls + ' py-2'} />
          </Field>
          <Field label="Example requests" hint="Buttons shown at the start of a chat. One per line, up to six.">
            <textarea value={f.starters.join('\n')} rows={3} onChange={(e) => set({ starters: e.target.value ? e.target.value.split('\n').slice(0, 6) : [] })} aria-label="Example requests" className={inputCls + ' resize-y py-2'} />
          </Field>

          <button onClick={() => setMore(!more)} aria-expanded={more} className="flex items-center gap-1 text-[13.5px] font-medium text-fg-2 hover:text-fg">
            <ChevronRight size={15} className={clsx('transition-transform', more && 'rotate-90')} /> More options: model, web search, skills
          </button>
          {more && (
            <div className="space-y-5 rounded-2xl border border-line p-4">
              <Field label="Model" hint={cloud ? undefined : 'Leave it on “Same as my chats” unless this bot needs a particular one.'}>
                <select value={chosen} aria-label="Model" onChange={(e) => { const [profile, model] = e.target.value.split('\n'); set({ profile: profile || undefined, model: model || undefined }); }} className={inputCls + ' py-2'}>
                  <option value="">Same as my chats</option>
                  {chosen && !models.some((m) => m.key === chosen) && <option value={chosen}>{f.model} (not connected now)</option>}
                  {models.map((m) => <option key={m.key} value={m.key}>{m.id}, on {m.label}</option>)}
                </select>
              </Field>
              {cloud && <Warn>This bot’s messages and files go to that cloud service, under its rules, and each answer can cost money. That includes scheduled runs.</Warn>}
              <Row title="Web search" hint="It can look things up and read public web pages. It can’t reach anything on your own network.">
                <Toggle on={f.webSearch} onChange={(v) => set({ webSearch: v })} label="Web search" />
              </Row>
              <Row title="Pages, documents and mini apps" hint="It can make things that open beside the chat. Leave this off for bots that just answer: small models do better with less to think about.">
                <Toggle on={f.artifacts} onChange={(v) => set({ artifacts: v })} label="Pages, documents and mini apps" />
              </Row>
              {skills.length > 0 && (
                <div>
                  <div className="text-[13px] font-medium">Skills it may use</div>
                  <div className="mt-2 max-h-[220px] space-y-1 overflow-y-auto">
                    {skills.map((s) => (
                      <label key={s.name} className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-hover" title={s.description}>
                        <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={f.skills.includes(s.name)} onChange={(e) => set({ skills: e.target.checked ? [...f.skills, s.name] : f.skills.filter((x) => x !== s.name) })} />
                        <span className="min-w-0"><span className="font-medium">{s.name}</span> <span className="line-clamp-1 text-[12px] text-muted">{s.description}</span></span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {isNew ? (
          <p className="mt-6 text-[12.5px] text-muted">After saving you can add files, a schedule and Telegram.</p>
        ) : (
          <>
            <Section title="Knowledge" hint="Files it can answer from: text, Markdown, PDF, Word or code. They go only to the model this bot uses." action={
              <Button size="sm" onClick={() => knowledge.current?.click()} disabled={!!uploading}>{uploading ? <Spinner /> : <Upload size={13} />} Add files</Button>
            }>
              <input ref={knowledge} type="file" multiple className="hidden" aria-label="Knowledge files" onChange={(e) => (void upload(Array.from(e.target.files ?? [])), (e.target.value = ''))} />
              {saved!.knowledge.map((k) => (
                <div key={k.id} className="flex items-center gap-2 border-t border-line px-1 py-2 text-[13px] first:border-t-0">
                  <FileText size={14} className="shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate">{k.name}</span>
                  <span className="text-[12px] text-muted">{fmtBytes(k.size)}</span>
                  <button aria-label={`Remove ${k.name}`} title="Remove (kept for 7 days in Recently Deleted)" className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg" onClick={() => void api<{ trashed?: string }>(`/api/bots/${id}/knowledge-remove`, { id: k.id }).then((r) => deletedToast(`“${k.name}”`, r.trashed)).catch(oops)}><X size={14} /></button>
                </div>
              ))}
              {!saved!.knowledge.length && <Empty>No files yet.</Empty>}
            </Section>
            <Schedules bot={saved!} cloud={!!cloud} />
            <Telegram bot={saved!} />
            <Results bot={saved!} />
          </>
        )}
      </div>
    </div>
  );
}
const IconOf = ({ i }: { i: BotIcon }) => {
  const G = GLYPH[i];
  return <G size={14} />;
};
const Empty = ({ children }: { children: ReactNode }) => <div className="px-1 py-2 text-[13px] text-muted">{children}</div>;
const Warn = ({ children }: { children: ReactNode }) => (
  <div className="flex gap-2 rounded-lg bg-warn/10 px-3 py-2 text-[12.5px] text-fg-2">
    <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warn" />
    <span>{children}</span>
  </div>
);
const Row = ({ title, hint, children }: { title: string; hint: string; children: ReactNode }) => (
  <div className="flex items-start justify-between gap-4">
    <div>
      <div className="text-[13px] font-medium">{title}</div>
      <div className="text-[12px] text-muted">{hint}</div>
    </div>
    {children}
  </div>
);
function Section({ title, hint, action, children }: { title: string; hint: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-9" aria-label={title}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <p className="mt-0.5 max-w-[540px] text-[12.5px] text-muted">{hint}</p>
        </div>
        {action}
      </div>
      <div className="mt-2 rounded-xl border border-line px-3 py-1.5">{children}</div>
    </section>
  );
}

const EVERY: { v: BotSchedule['when']['every']; label: string }[] = [
  { v: 'day', label: 'Every day' },
  { v: 'weekday', label: 'Monday to Friday' },
  { v: 'week', label: 'Every week' },
  { v: 'hour', label: 'Every hour' },
];
const sayWhen = (w: BotSchedule['when']) => (w.every === 'hour' ? `Every hour, ${Number(w.time.slice(3))} min past` : `${w.every === 'week' ? `Every ${DAYS[w.day ?? 1]}` : EVERY.find((e) => e.v === w.every)!.label} at ${w.time}`);

function Schedules({ bot, cloud }: { bot: Bot; cloud: boolean }) {
  const [edit, setEdit] = useState<Partial<BotSchedule> | null>(null);
  const call = (action: string, body: any) => api(`/api/bots/${bot.id}/${action}`, body);
  const start = () => setEdit({ prompt: '', when: { every: 'day', time: '08:00', day: 1 }, on: true, telegram: !!bot.telegram?.owner });
  return (
    <Section title="Schedule" hint="It works by itself at the times you choose. This happens only while CruzCode is open and the computer is awake; a run missed meanwhile happens once, as soon as it can." action={<Button size="sm" onClick={start}><Plus size={13} /> Add</Button>}>
      {bot.schedules.map((s) => (
        <div key={s.id} className="border-t border-line px-1 py-2.5 text-[13px] first:border-t-0">
          <div className="flex items-start gap-3">
            <button onClick={() => setEdit(s)} className="min-w-0 flex-1 text-left" title="Change">
              <span className="block font-medium">{sayWhen(s.when)}</span>
              <span className="line-clamp-2 text-fg-2">{s.prompt}</span>
              <span className="mt-0.5 block text-[12px] text-muted">{s.running ? 'Working now…' : s.on ? `Next: ${when(s.nextRun)}` : 'Off'}{s.lastRun ? ` · Last: ${when(s.lastRun)}` : ''}{s.telegram ? ' · Sent to Telegram' : ''}</span>
            </button>
            <button title="Run now" aria-label="Run now" disabled={s.running} onClick={() => void call('schedule-run', { id: s.id }).catch(oops)} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-50">{s.running ? <Spinner /> : <Play size={14} />}</button>
            <Toggle on={s.on} label={`Schedule on: ${s.prompt}`} onChange={(on) => void call('schedule', { ...s, on }).catch(oops)} />
          </div>
          {s.note && <div className="mt-1.5 text-[12.5px] text-err">{s.note}</div>}
        </div>
      ))}
      {!bot.schedules.length && <Empty>Nothing scheduled.</Empty>}
      {edit && <ScheduleModal bot={bot} s={edit} cloud={cloud} onClose={() => setEdit(null)} call={call} />}
    </Section>
  );
}
function ScheduleModal({ bot, s, cloud, onClose, call }: { bot: Bot; s: Partial<BotSchedule>; cloud: boolean; onClose: () => void; call: (a: string, b: any) => Promise<any> }) {
  const [v, setV] = useState({ prompt: s.prompt ?? '', every: s.when!.every, time: s.when!.time, day: s.when!.day ?? 1, telegram: !!s.telegram });
  const [busy, setBusy] = useState(false);
  const save = () => (setBusy(true), void call('schedule', { id: s.id, prompt: v.prompt, when: { every: v.every, time: v.time, day: v.day }, telegram: v.telegram, on: s.id ? s.on : true }).then(onClose).catch((e) => (setBusy(false), oops(e))));
  return (
    <Modal title={s.id ? 'Change schedule' : 'New schedule'} onClose={onClose} width={480} footer={
      <>
        {s.id && <Button variant="ghost" className="mr-auto" onClick={() => void call('schedule-remove', { id: s.id }).then(onClose).catch(oops)}><Trash2 size={14} /> Remove</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={save} disabled={busy || !v.prompt.trim()}>Save</Button>
      </>
    }>
      <div className="space-y-4 p-5">
        <Field label="What should it do each time?">
          <textarea autoFocus value={v.prompt} rows={3} maxLength={4000} aria-label="What should it do each time?" onChange={(e) => setV({ ...v, prompt: e.target.value })} placeholder="For example: write today’s briefing on technology and gardening." className={inputCls + ' resize-y py-2'} />
        </Field>
        <div className="flex gap-3">
          <Field label="How often">
            <select value={v.every} aria-label="How often" onChange={(e) => setV({ ...v, every: e.target.value as any })} className={inputCls + ' py-2'}>{EVERY.map((e) => <option key={e.v} value={e.v}>{e.label}</option>)}</select>
          </Field>
          {v.every === 'week' && (
            <Field label="Day">
              <select value={v.day} aria-label="Day" onChange={(e) => setV({ ...v, day: Number(e.target.value) })} className={inputCls + ' py-2'}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
            </Field>
          )}
          <Field label={v.every === 'hour' ? 'Starting at' : 'Time'}>
            <input type="time" required value={v.time} aria-label="Time" onChange={(e) => e.target.value && setV({ ...v, time: e.target.value })} className={inputCls + ' py-2'} />
          </Field>
        </div>
        {bot.telegram?.owner && (
          <Row title="Send me the result on Telegram" hint="The answer then also passes through Telegram’s servers.">
            <Toggle on={v.telegram} onChange={(t) => setV({ ...v, telegram: t })} label="Send me the result on Telegram" />
          </Row>
        )}
        {cloud && <Warn>This bot uses a cloud model, so every run can cost money{v.every === 'hour' ? ': up to 24 a day' : ''}.</Warn>}
        {!bot.webSearch && /\b(news|today|weather|latest|price|briefing)\b/i.test(v.prompt) && <Warn>This sounds like it needs current information, but web search is off for this bot. Turn it on under “More options”.</Warn>}
      </div>
    </Modal>
  );
}

const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} onClick={(e) => (e.preventDefault(), void openUrl(href))} className="text-accent underline underline-offset-2">{children}</a>;

function Telegram({ bot }: { bot: Bot }) {
  const t = bot.telegram;
  const [setup, setSetup] = useState(false);
  const call = (action: string, body: any = {}) => api(`/api/bots/${bot.id}/${action}`, body);
  const st = t?.status;
  return (
    <Section title="Telegram" hint="Message this bot from your phone. It answers only you, and only while CruzCode is open on this computer." action={!t && <Button size="sm" onClick={() => setSetup(true)}><Send size={13} /> Connect</Button>}>
      {!t && <Empty>Not connected.</Empty>}
      {t && (
        <div className="px-1 py-2 text-[13px]">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium">@{t.username}</div>
              <div className="text-[12.5px] text-muted">{!t.on ? 'Off' : t.owner ? `Answers only ${t.owner.name}` : 'One step left: tell it who you are'}</div>
            </div>
            <Button size="sm" variant="ghost" onClick={async () => (await sure(`Disconnect @${t.username}? CruzCode forgets its token. The bot stays in Telegram until you delete it there.`, 'Disconnect')) && void call('telegram-disconnect').catch(oops)}>Disconnect</Button>
            <Toggle on={t.on} label="Answer on Telegram" onChange={(on) => void call('telegram-switch', { on }).catch(oops)} />
          </div>
          {t.on && st?.error && <div className="mt-2 text-err">{st.error}</div>}
          {t.on && !t.owner && st?.claim && (
            <div className="mt-3 rounded-lg bg-hover px-3 py-2.5">
              <div><b>{st.claim.name}</b> opened your link. Is this you?</div>
              <div className="mt-2 flex gap-2">
                <Button size="sm" variant="primary" onClick={() => void call('telegram-confirm', { id: st.claim!.id, yes: true }).catch(oops)}>Yes, that’s me</Button>
                <Button size="sm" onClick={() => void call('telegram-confirm', { id: st.claim!.id, yes: false }).catch(oops)}>No</Button>
              </div>
            </div>
          )}
          {t.on && !t.owner && !st?.claim && (st?.link ? (
            <div className="mt-3 rounded-lg bg-hover px-3 py-2.5 text-fg-2">
              Open <Out href={st.link}>this link</Out> on this computer, or send it to your phone, and press Start in Telegram. It works once, for 10 minutes. Then come back here to confirm.
              <div className="mt-1.5 text-[12px] break-all text-muted select-all">{st.link}</div>
            </div>
          ) : <Button size="sm" className="mt-3" onClick={() => void call('telegram-code').catch(oops)}>Get a new link</Button>)}
          {t.on && st?.state === 'error' && /token/.test(st.error ?? '') && <Button size="sm" className="mt-3" onClick={() => setSetup(true)}>Enter a new token</Button>}
        </div>
      )}
      {setup && <TelegramSetup bot={bot} onClose={() => setSetup(false)} />}
    </Section>
  );
}
function TelegramSetup({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const [token, setToken] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    setBusy(true);
    try {
      await api(`/api/bots/${bot.id}/telegram-connect`, { token, agreed });
      onClose();
    } catch (e: any) {
      oops(e);
      setBusy(false);
    }
  };
  const step = 'mt-1 list-decimal space-y-2 pl-5 text-[13.5px] text-fg-2';
  return (
    <Modal title="Connect Telegram" onClose={onClose} width={520} footer={
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={() => void connect()} disabled={!token.trim() || !agreed || busy}>{busy && <Spinner />} Connect</Button>
      </>
    }>
      <div className="p-5">
      <ol className={step}>
        <li>Open <Out href="https://t.me/BotFather">BotFather</Out> in Telegram. It’s Telegram’s own bot for making bots, and has a blue check mark.</li>
        <li>Send it <code>/newbot</code>. Give your bot a name, then a username that ends in “bot”.</li>
        <li>BotFather answers with a token, like <code>123456789:ABC-xyz</code>. Copy it and paste it here. Don’t share it with anyone: it controls the bot.</li>
        <li>So nobody can add your bot to a group, send <code>/setjoingroups</code> to BotFather, choose your bot, then “Disable”.</li>
      </ol>
      <label className="mt-4 block text-[13px] font-medium" htmlFor="tg-token">Token</label>
      <input id="tg-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} className={inputCls + ' mt-1 py-2'} />
      <label className="mt-4 flex items-start gap-2.5 rounded-xl border border-line px-3 py-2.5 text-[13px] text-fg-2">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 accent-[var(--color-accent)]" />
        <span>I understand that messages to and from this bot pass through Telegram’s servers and are not end-to-end encrypted, even though the model runs on my own device. That includes anything the bot quotes from its files. I accept that risk.</span>
      </label>
      </div>
    </Modal>
  );
}

function Results({ bot }: { bot: Bot }) {
  const all = useStore((s) => s.server?.conversations) ?? [];
  const list = all.filter((c) => c.botId === bot.id).slice(0, 12);
  if (!list.length) return null;
  return (
    <Section title="Chats and results" hint="Your latest chats with this bot, and what its schedules wrote.">
      {list.map((c) => (
        <button key={c.id} onClick={() => void useStore.getState().openConversation(c.id)} className="flex w-full items-center gap-2 border-t border-line px-1 py-2 text-left text-[13px] first:border-t-0 hover:text-accent">
          {c.via === 'schedule' ? <Clock size={14} className="shrink-0 text-muted" /> : c.via === 'telegram' ? <Send size={14} className="shrink-0 text-muted" /> : <MessageSquare size={14} className="shrink-0 text-muted" />}
          <span className="min-w-0 flex-1 truncate">{c.title}</span>
          <span className="text-[12px] text-muted">{when(c.updatedAt)}</span>
        </button>
      ))}
    </Section>
  );
}

/** The start of a chat with a bot: who it is, its opening line and example requests. */
export function BotWelcome({ bot, onStarter }: { bot: Bot; onStarter: (text: string) => void }) {
  return (
    <>
      <div className="mb-6 text-center">
        <div className="flex justify-center"><BotFace icon={bot.icon} color={bot.color} size={52} /></div>
        <h1 className="mt-3 font-serif text-[28px]">{bot.name}</h1>
        <p className="mx-auto mt-1 max-w-[520px] text-[14px] whitespace-pre-line text-fg-2">{bot.greeting || bot.description}</p>
        {bot.webSearch && <p className="mt-1.5 flex items-center justify-center gap-1 text-[12px] text-muted"><Globe size={12} /> Can search the web</p>}
      </div>
      {bot.starters.length > 0 && (
        <div className="order-last mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {bot.starters.map((s) => <button key={s} onClick={() => onStarter(s)} className="rounded-xl border border-line px-3.5 py-2.5 text-left text-[13px] text-fg-2 hover:border-line-2 hover:bg-hover hover:text-fg">{s.trim()}{/\s$/.test(s) ? '…' : ''}</button>)}
        </div>
      )}
    </>
  );
}
