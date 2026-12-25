// Point and change: click a part of the app in the preview, then change its words or look here, or ask for more in the
// chat. And the layout section of the Check tab.
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Eye, Ruler, Send, Undo2, Wrench, X } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { appCall, ask, tryCall, useApp } from '../lib/appstate';
import { Button, Spinner, inputCls } from './ui';

export type Picked = { at: string; near: string; tag: string; count: number; label: string; text: string | null; css: { color: string; 'background-color': string; 'font-size': number; bold: boolean; 'padding-top': number; 'padding-left': number; 'border-radius': number } };

const NAMES: Record<string, string> = { button: 'Button', a: 'Link', h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', p: 'Text', span: 'Text', label: 'Label', input: 'Box to fill in', textarea: 'Box to fill in', select: 'List to pick from', img: 'Picture', li: 'Item in a list', ul: 'List', ol: 'List', nav: 'Menu', header: 'Top of the page', footer: 'Bottom of the page', table: 'Table', form: 'Form' };
/** What was sent by the page, checked before it's used: the page is the app being built, not CruzCode. */
export function readPicked(d: any): Picked | null {
  if (!d || typeof d !== 'object') return null;
  const s = (v: any, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');
  const n = (v: any) => (Number.isFinite(v) ? Math.min(400, Math.max(0, Math.round(v))) : 0);
  const hex = (v: any) => (/^#[0-9a-f]{6}$/i.test(v) ? String(v) : '');
  const c = d.css ?? {};
  return { at: s(d.at, 1000), near: s(d.near, 1000), tag: s(d.tag, 20), count: Math.max(1, n(d.count)), label: s(d.label, 60), text: typeof d.text === 'string' ? d.text.slice(0, 2000) : null, css: { color: hex(c.color), 'background-color': hex(c['background-color']), 'font-size': n(c['font-size']), bold: !!c.bold, 'padding-top': n(c['padding-top']), 'padding-left': n(c['padding-left']), 'border-radius': n(c['border-radius']) } };
}

type Props = { picked: Picked | null; mobile: boolean; busy: boolean; onTry: (css: Record<string, string>) => void; onSettle: () => void; onClose: () => void };
export function PointPanel({ picked, mobile, busy, onTry, onSettle, onClose }: Props) {
  const canUndo = useApp((s) => !!s.info?.canUndo);
  const [words, setWords] = useState('');
  const [css, setCss] = useState(picked?.css);
  const [say, setSay] = useState('');
  const [note, setNote] = useState('');
  const same = picked && `${picked.at}|${picked.text}|${JSON.stringify(picked.css)}`;
  useEffect(() => {
    setWords(picked?.text ?? '');
    setCss(picked?.css);
  }, [same]);
  useEffect(() => setNote(''), [picked?.at, picked?.label]);

  const save = async (body: any) => {
    setNote('');
    try {
      await appCall('edit', body);
    } catch (e: any) {
      setNote(e.message);
      setWords(picked?.text ?? '');
      setCss(picked?.css);
    }
    onSettle();
  };
  const section = useRef<HTMLElement>(null);
  const leaving = useRef(false); // Escape drops half-typed words instead of saving them
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // another box, a menu or an open window has its own use for Escape
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"]') || (t.closest?.('input, textarea, select, [contenteditable="true"], [role="menu"]') && !section.current?.contains(t))) return;
      e.preventDefault();
      e.stopPropagation();
      leaving.current = true;
      onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  const look = (l: Record<string, string>) => save({ at: picked!.at, look: l });
  const send = async () => {
    const text = say.trim();
    if (!text || !picked) return;
    const at = picked.at || picked.near;
    const where = /([^/\\]+):(\d+):\d+$/.exec(at);
    setSay('');
    await ask(`In the preview I clicked on ${NAMES[picked.tag]?.toLowerCase() ? `the ${NAMES[picked.tag].toLowerCase()}` : 'the part'}${picked.label ? ` “${picked.label}”` : ''}${where ? ` (${where[1]}, line ${where[2]})` : ''}. Change only that part: ${text}`);
  };
  const range = (name: string, value: number, max: number, min: number, css1: (v: number) => Record<string, string>, set: (v: number) => void) => (
    <label className="flex items-center gap-2">
      <span className="w-24 shrink-0 text-fg-2">{name}</span>
      <input type="range" aria-label={name} min={min} max={Math.max(max, value)} value={value} disabled={busy} onChange={(e) => (set(+e.target.value), onTry(css1(+e.target.value)))} onPointerUp={(e) => look(css1(+e.currentTarget.value))} onKeyUp={(e) => /^(Arrow|Page|Home|End)/.test(e.key) && look(css1(+e.currentTarget.value))} className="min-w-0 flex-1 accent-accent" />
      <span className="w-9 text-right text-[12px] text-muted">{value}px</span>
    </label>
  );
  const pad = (v: number) => {
    const { 'padding-top': y, 'padding-left': x } = picked!.css;
    return { padding: y ? `${v}px ${Math.min(400, Math.round((v * x) / y))}px` : `${v}px ${Math.max(v, x)}px` };
  };
  return (
    <section ref={section} aria-label="Point and change" className="max-h-[46%] shrink-0 overflow-y-auto border-t border-line px-3 py-2.5 text-[13px]">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{picked ? `${NAMES[picked.tag] ?? 'Part of the page'}${picked.label ? `: ${picked.label}` : ''}` : 'Click any part of the app to change it'}</span>
        <Button size="sm" variant="ghost" disabled={!canUndo || busy} onClick={async () => (await tryCall('edit', { undo: true }), onSettle())}>
          <Undo2 size={13} /> Undo change
        </Button>
        <Button size="iconSm" variant="ghost" title="Stop pointing" onClick={onClose}>
          <X size={14} />
        </Button>
      </div>
      {busy && <p className="mt-1 text-[12.5px] text-muted">CruzCode is working on the app. You can change things when it’s done.</p>}
      {note && (
        <p role="alert" className="mt-1.5 flex gap-1.5 text-[12.5px] text-warn">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {note}
        </p>
      )}
      {picked && css && (
        <div className="mt-2 space-y-2">
          {picked.text !== null && (
            <textarea
              aria-label="Words"
              rows={picked.text.length > 60 ? 3 : 1}
              className={inputCls}
              value={words}
              disabled={busy}
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), e.currentTarget.blur())}
              onBlur={() => !leaving.current && words.trim() !== picked.text && words.trim() && void save({ at: picked.at, was: picked.text, words })}
            />
          )}
          {picked.at && !mobile && (
            <>
              {picked.count > 1 && <p className="text-[12px] text-muted">Changes to the look go to all {picked.count} like this.</p>}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <Color name="Text color" value={css.color} disabled={busy} onTry={(v) => (setCss({ ...css, color: v }), onTry({ color: v }))} onSave={(v) => look({ color: v })} />
                <Color name="Background" value={css['background-color']} disabled={busy} onTry={(v) => (setCss({ ...css, 'background-color': v }), onTry({ 'background-color': v }))} onSave={(v) => look({ 'background-color': v })} />
                <label className="flex items-center gap-2 text-fg-2">
                  <input type="checkbox" checked={css.bold} disabled={busy} onChange={(e) => (setCss({ ...css, bold: e.target.checked }), void look({ 'font-weight': e.target.checked ? '700' : '400' }))} /> Bold
                </label>
              </div>
              {range('Text size', css['font-size'], 72, 10, (v) => ({ 'font-size': `${v}px` }), (v) => setCss({ ...css, 'font-size': v }))}
              {range('Space inside', css['padding-top'], 64, 0, pad, (v) => setCss({ ...css, 'padding-top': v }))}
              {range('Round corners', css['border-radius'], 40, 0, (v) => ({ 'border-radius': `${v}px` }), (v) => setCss({ ...css, 'border-radius': v }))}
            </>
          )}
          <div className="flex gap-2">
            <input aria-label="Say what to change" className={inputCls} placeholder={mobile ? 'Say what to change: “make this bigger”' : 'Or say it: “add a search box next to this”'} value={say} disabled={busy} onChange={(e) => setSay(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void send()} />
            <Button variant="primary" disabled={busy || !say.trim()} onClick={send} title="Send it to the chat">
              <Send size={14} />
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function Color({ name, value, disabled, onTry, onSave }: { name: string; value: string; disabled: boolean; onTry: (v: string) => void; onSave: (v: string) => void }) {
  // the color window sends many changes while it's open: saved once, when it has been still for a moment
  const [timer, setTimer] = useState<any>(null);
  useEffect(() => () => clearTimeout(timer), [timer]);
  return (
    <label className="flex items-center gap-2 text-fg-2">
      <input
        type="color"
        aria-label={name}
        value={value || '#ffffff'}
        disabled={disabled}
        className="h-7 w-10 cursor-pointer rounded border border-line-2 bg-bg p-0.5"
        onChange={(e) => {
          const v = e.target.value;
          onTry(v);
          setTimer(setTimeout(() => onSave(v), 600));
        }}
      />
      {name}
    </label>
  );
}

const SIZES: Record<string, string> = { phone: 'phone', tablet: 'tablet', computer: 'computer' };
/** The Check tab's section about the layout: measured, not judged by a model. */
export function LayoutCheck() {
  const live = useStore((s) => s.live);
  const conv = useStore((s) => s.conv)!;
  const remote = useStore((s) => s.remote);
  const docker = useStore((s) => !!s.server?.docker);
  const report = useApp((s) => (s.conv === conv.id ? s.info?.design : null));
  const [busy, setBusy] = useState('');
  if (remote || docker) return null;
  const run = async (k: string, fn: () => Promise<any>) => {
    setBusy(k);
    try {
      await fn();
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    }
    setBusy('');
  };
  const opinion = async () => {
    const { pictures } = await appCall<{ pictures: { name: string; data: string }[] }>('pictures');
    const ids: string[] = [];
    for (const p of pictures) ids.push((await api<{ attachment: { id: string } }>('/api/upload', { name: p.name, mime: 'image/png', data: p.data })).attachment.id);
    await api('/api/send', { conv: conv.id, attachments: ids, text: `These are pictures of the app as it looks now${pictures.length > 1 ? ', on a computer and on a phone' : ''}. Don’t change anything yet. As a designer, tell me up to 4 things that would make it look better, most important first, each with what you would do about it. Look at what stands out, whether the colors and shapes belong together, balance, and crowded or empty areas. Leave out anything that is already good.` });
  };
  const list = report?.problems ?? [];
  return (
    <section className="mt-6 border-t border-line pt-4">
      <h3 className="text-[15px] font-semibold">Layout</h3>
      <p className="mt-0.5 text-[12.5px] text-fg-2">Measures the app on {conv.build === 'mobile' ? 'a phone screen' : 'a phone, a tablet and a computer screen'}: words cut off or on top of each other, faint text, anything too wide or too small to tap.</p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button disabled={!!busy || !!live} onClick={() => run('check', () => appCall('design'))}>
          {busy === 'check' ? <Spinner size={13} /> : <Ruler size={14} />} {report ? 'Check the layout again' : 'Check the layout'}
        </Button>
        {conv.build === 'web' && (
          <Button disabled={!!busy || !!live} onClick={() => run('opinion', opinion)} title="Sends pictures of the app to the model in this chat. It works best with a larger model that can see pictures.">
            {busy === 'opinion' ? <Spinner size={13} /> : <Eye size={14} />} Ask the AI’s opinion
          </Button>
        )}
      </div>
      {report && (
        <div role="status" className="mt-3">
          {!list.length ? (
            <p className="text-ok">No layout problems found.</p>
          ) : (
            <>
              <Button variant="primary" disabled={!!live || !!busy} onClick={() => run('fix', async () => ask((await appCall<{ text: string }>('design-fix')).text))}>
                <Wrench size={14} /> Let CruzCode fix {list.length === 1 ? 'it' : `these ${list.length}`}
              </Button>
              <ul className="mt-3 space-y-2">
                {list.map((p, i) => (
                  <li key={i} className="flex gap-2.5 rounded-xl border border-line px-3 py-2.5">
                    <AlertTriangle size={15} className={p.bad >= 3 ? 'mt-0.5 shrink-0 text-err' : 'mt-0.5 shrink-0 text-warn'} aria-hidden />
                    <div className="min-w-0">
                      <div className="font-medium">
                        {p.title} <span className="text-[11.5px] font-normal text-muted">{p.sizes.map((s) => SIZES[s] ?? '').join(', ')}</span>
                      </div>
                      <div className="text-[12.5px] break-words text-fg-2">
                        {p.text && `“${p.text}”: `}
                        {p.what}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!!report.repaired.length && <p className="mt-2 text-[12.5px] text-muted">Repaired by CruzCode: {report.repaired.join('. ')}.</p>}
        </div>
      )}
    </section>
  );
}
