// Admin mode (Settings → Admin): after the password, a small bar floats over the app. With "Change text" on, clicking any
// of the app's words opens a box to rewrite them; "Use the app" gives normal clicks back, to reach other screens.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { ArrowUpDown, MousePointerClick, Pencil, RotateCcw, X } from 'lucide-react';
import clsx from 'clsx';
import { api } from '../api';
import { useStore } from '../store';
import { findAt, showTexts, type Found } from '../lib/texts';
import { deletedToast } from '../lib/trash';
import { sure } from './Ask';
import { Button, Modal, Toggle, inputCls } from './ui';

type Admin = { key: string; editing: boolean; found: Found[] | null };
export const useAdmin = create<Admin>(() => ({ key: '', editing: false, found: null }));
const toast = (t: string, kind: 'ok' | 'err' | 'info' = 'info') => useStore.getState().toast(t, kind);
const off = () => useAdmin.setState({ key: '', editing: false, found: null });

export function leaveAdmin() {
  void api('/api/admin/lock', { key: useAdmin.getState().key }).catch(() => {});
  off();
}
/** `set`: the app's words → the new ones, or null to put them back. */
async function change(set: Record<string, string | null>): Promise<boolean> {
  try {
    const r = await api('/api/admin/texts', { key: useAdmin.getState().key, set });
    useStore.setState((s) => ({ server: s.server && { ...s.server, texts: r.texts } }));
    return true;
  } catch (e: any) {
    if (e.status === 403) off();
    toast(e.message, 'err');
    return false;
  }
}

/** Names the user gave: renamed where they're listed, not here. */
function isName(t: string) {
  const s = useStore.getState().server as any;
  if (!s) return false;
  const names = [...(s.conversations ?? []).map((c: any) => c.title), ...(s.projects ?? []).map((p: any) => p.name), ...(s.bots ?? []).map((b: any) => b.name), ...Object.values(s.categories ?? {}).flat().map((c: any) => c?.name), ...(s.profiles ?? []).flatMap((p: any) => [p.label, p.name, p.model])];
  return names.includes(t);
}

const BLOCKED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'dragstart'];
function pick(e: Event) {
  const el = e.target as Element | null;
  if (!(el instanceof Element)) return;
  if (el.closest('[data-admin]')) {
    // an open menu closes on a press outside it: not on the bar, so its words can be changed too
    if (e.type === 'mousedown' && el.closest('[data-admin-bar]')) e.stopImmediatePropagation();
    return;
  }
  if (!useAdmin.getState().editing) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.type !== 'click') return;
  const m = e as MouseEvent;
  const r = findAt(m.clientX, m.clientY, el);
  if (r.own) return toast('Chats, code and names you gave aren’t the app’s own text, so they stay as they are here.');
  const found = r.found.filter((f) => !isName(f.orig));
  if (found.length) useAdmin.setState({ found });
  else toast(r.found.length ? 'That’s a name you gave. Rename it where it’s listed.' : 'No text to change there. Click right on the words.');
}

/** Shows the changed words everywhere, and the bar while admin mode is on. */
export function AdminHost() {
  const { key, editing, found } = useAdmin();
  const texts = useStore((s) => s.server?.texts);
  const [low, setLow] = useState(false);
  useEffect(() => showTexts(texts), [texts]);
  useEffect(() => {
    if (!key) return;
    for (const t of BLOCKED) window.addEventListener(t, pick, true);
    return () => BLOCKED.forEach((t) => window.removeEventListener(t, pick, true));
  }, [key]);
  useEffect(() => {
    document.documentElement.classList.toggle('changing-text', !!key && editing);
  }, [key, editing]);
  if (!key) return null;
  const mode = (on: boolean, label: string, Icon: any) => (
    <button aria-pressed={editing === on} onClick={() => useAdmin.setState({ editing: on })} className={clsx('flex items-center gap-1.5 rounded-full px-3 py-1', editing === on ? 'bg-accent text-white' : 'text-fg-2 hover:bg-hover')}>
      <Icon size={13} /> {label}
    </button>
  );
  return (
    <div data-admin className="relative z-[220]">
      <div data-admin-bar role="toolbar" aria-label="Admin mode" className={clsx('fixed left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-accent/60 bg-card p-1 text-[12.5px] whitespace-nowrap shadow-pop', low ? 'bottom-3' : 'top-3')}>
        <span className="px-2 font-medium">Admin mode</span>
        {mode(true, 'Change text', Pencil)}
        {mode(false, 'Use the app', MousePointerClick)}
        <button onClick={() => setLow(!low)} title="Move this bar out of the way" aria-label="Move this bar out of the way" className="rounded-full p-1.5 text-muted hover:bg-hover hover:text-fg">
          <ArrowUpDown size={13} />
        </button>
        <button onClick={leaveAdmin} title="Turn off admin mode" aria-label="Turn off admin mode" className="rounded-full p-1.5 text-muted hover:bg-hover hover:text-fg">
          <X size={14} />
        </button>
      </div>
      {found && <Editor key={found.map((f) => f.orig).join('|')} found={found} />}
    </div>
  );
}

function Editor({ found }: { found: Found[] }) {
  const [v, setV] = useState(found.map((f) => f.now));
  const [busy, setBusy] = useState(false);
  const close = () => useAdmin.setState({ found: null });
  const save = async (set: Record<string, string | null>) => {
    setBusy(true);
    if (await change(set)) close();
    setBusy(false);
  };
  const changed = found.some((f) => f.now !== f.orig);
  return (
    <Modal
      title="Change this text"
      onClose={close}
      width={520}
      footer={
        <>
          {changed && (
            <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => void save(Object.fromEntries(found.map((f) => [f.orig, null])))}>
              <RotateCcw size={13} /> Put back the original
            </Button>
          )}
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={busy || v.every((t, i) => t === found[i].now)} onClick={() => void save(Object.fromEntries(found.map((f, i) => [f.orig, v[i].trim() === f.orig ? null : v[i].trim()])))}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3 p-5 text-[13px] text-fg-2">
        {found.map((f, i) => (
          <label key={f.orig} className="block">
            <span className="text-fg">{f.what}</span>
            <textarea autoFocus={i === 0} onFocus={(e) => e.target.select()} rows={Math.min(6, Math.ceil(f.now.length / 60) || 1)} maxLength={5000} className={clsx(inputCls, 'mt-1')} value={v[i]} onChange={(e) => setV(v.map((t, k) => (k === i ? e.target.value : t)))} />
            {f.now !== f.orig && <span className="mt-1 block text-[12px] text-muted">Originally: {f.orig}</span>}
            {/\d/.test(f.orig) && <span className="mt-1 block text-[12px] text-muted">This has a number in it. If the number changes, the original wording comes back.</span>}
          </label>
        ))}
        <p className="text-[12px] text-muted">It changes everywhere the app uses exactly these words. Leave a box empty to hide them.</p>
      </div>
    </Modal>
  );
}

/** Settings → Admin. */
export function AdminSettings() {
  const key = useAdmin((s) => s.key);
  const texts = useStore((s) => s.server?.texts) ?? {};
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const list = Object.entries(texts);
  const turnOn = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api('/api/admin/unlock', { password });
      useAdmin.setState({ key: r.key, editing: true });
      setAsking(false);
      useStore.getState().setModal(null);
    } catch (e: any) {
      setErr(e.message);
    }
    setPassword('');
    setBusy(false);
  };
  const resetAll = async () => {
    if (!(await sure(`Put back all of the app’s original text? Your ${list.length === 1 ? 'change goes' : `${list.length} changes go`} to Recently Deleted for 7 days.`, 'Put it back'))) return;
    try {
      const r = await api('/api/admin/reset', { key });
      if (r.trashed) deletedToast('Your text changes', r.trashed);
    } catch (e: any) {
      if (e.status === 403) off();
      toast(e.message, 'err');
    }
  };
  return (
    <div data-admin className="space-y-4">
      <h3 className="text-[15px] font-semibold">Admin mode</h3>
      <p className="text-[13px] text-fg-2">Change the app’s own wording: buttons, titles, descriptions, hints and tooltips. Turn it on, then click any words. Changes are kept on this computer, stay after updates, and show on your paired phone too.</p>
      <Toggle on={!!key || asking} label="Admin mode" onChange={(v) => (setErr(''), setPassword(''), key ? leaveAdmin() : setAsking(v))} />
      {asking && !key && (
        <form className="max-w-xs space-y-2" onSubmit={(e) => (e.preventDefault(), void turnOn())}>
          <input autoFocus type="password" autoComplete="off" aria-label="Admin password" placeholder="Admin password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} />
          {err && <p role="alert" className="text-[12.5px] text-err">{err}</p>}
          <Button type="submit" variant="primary" disabled={!password || busy}>
            {busy ? 'Checking…' : 'Turn on'}
          </Button>
        </form>
      )}
      {key && <p className="text-[12.5px] text-muted">On until you turn it off or close the app. Close Settings, or click words right here.</p>}
      <div className="border-t border-line pt-4">
        <div className="flex items-center justify-between">
          <h3 className="text-[14px] font-semibold">Changed text ({list.length})</h3>
          {key && list.length > 0 && <Button variant="ghost" onClick={() => void resetAll()}>Put everything back</Button>}
        </div>
        {!list.length && <p className="mt-1 text-[12.5px] text-muted">Nothing yet.</p>}
        <ul className="mt-2 space-y-1">
          {list.map(([orig, now]) => (
            <li key={orig} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-[12.5px]">
              <div className="min-w-0 flex-1">
                <div className="truncate text-muted">{orig}</div>
                <div className="truncate text-fg">{now || '(hidden)'}</div>
              </div>
              {key && (
                <>
                  <Button variant="ghost" onClick={() => useAdmin.setState({ found: [{ what: 'Text', orig, now }] })}>Edit</Button>
                  <Button variant="ghost" onClick={() => void change({ [orig]: null })}>Put back</Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
