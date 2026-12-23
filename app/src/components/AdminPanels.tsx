// The rest of Settings → Admin, shown while admin mode is on: the password, locks, switches, the sidebar, moving the
// setup to another computer, and what was done.
import { useEffect, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { api, saveFile, textToBase64 } from '../api';
import { useStore } from '../store';
import { useAdmin } from '../lib/admin';
import type { AdminRules } from '../types';
import { sure } from './Ask';
import { Button, Toggle, inputCls } from './ui';

type View = { defaultPassword: boolean; log: { at: number; what: string }[]; rules: AdminRules; texts: Record<string, string> };
const toast = (t: string, kind: 'ok' | 'err' | 'info' = 'info') => useStore.getState().toast(t, kind);

const LOCKS: [keyof AdminRules, string, string][] = [
  ['settings', 'Settings and connections', 'Connections, keys, instructions, coding settings, GitHub sign-in, paired phones and restoring safety copies. Choosing a model still works.'],
  ['installs', 'Installing and updating', 'Software, skills, app updates and downloading models from the app’s own pages. Commands a model runs in a coding project still follow that project’s approval setting.'],
  ['erase', 'Erasing for good', 'Emptying Recently Deleted, and deleting a project with its files, a GitHub repository or a model on the Tiiny. Ordinary deleting still works, and stays undoable for 7 days.'],
];
const OFF: [keyof AdminRules, string, string][] = [
  ['noCloud', 'Turn off cloud AI', 'Nothing is sent to Claude, ChatGPT, Gemini, Grok or other cloud services connected as such. Your own devices and servers keep working.'],
  ['noAutoApprove', 'Turn off Auto-approve', 'Coding projects always ask before running commands. Chats using Auto-approve go back to asking.'],
];
const PARTS: [string, string][] = [
  ['coding', 'New coding project'],
  ['bots', 'Bots'],
  ['models', 'Tiiny Models'],
];
const NONE = { settings: false, installs: false, erase: false, noCloud: false, noAutoApprove: false, hide: [] };

const H = ({ children }: { children: React.ReactNode }) => <h3 className="text-[14px] font-semibold">{children}</h3>;

export function AdminPanels() {
  const [view, setView] = useState<View | null>(null);
  const texts = useStore((s) => s.server?.texts); // a changed text is new activity
  const file = useRef<HTMLInputElement>(null);
  const got = (r: View) => {
    setView(r);
    useStore.setState((s) => ({ server: s.server && { ...s.server, texts: r.texts, rules: r.rules } }));
  };
  const failed = (e: any) => {
    if (e.status === 403) useAdmin.setState({ key: '', editing: false, found: null });
    toast(e.message, 'err');
  };
  useEffect(() => {
    api('/api/admin').then(setView, failed);
  }, [texts]);
  const save = (rules: AdminRules) => api('/api/admin/rules', { rules }).then(got, failed);
  if (!view) return null;
  const { rules } = view;
  const row = ([k, label, about]: [keyof AdminRules, string, string]) => (
    <div key={k}>
      <Toggle on={!!rules[k]} label={label} onChange={(v) => void save({ [k]: v })} />
      <p className="mt-1 text-[12.5px] text-muted">{about}</p>
    </div>
  );
  const exportSetup = async () => saveFile('CruzCode admin setup.json', await textToBase64(JSON.stringify({ cruzcodeAdmin: 1, texts: view.texts, rules }, null, 2)));
  const importSetup = async (f: File) => {
    let j: any;
    try {
      j = JSON.parse(await f.text());
    } catch {}
    if (j?.cruzcodeAdmin !== 1 || typeof j.texts !== 'object' || typeof j.rules !== 'object') return toast('That isn’t an admin setup file saved from this app.', 'err');
    if (!(await sure(`Use the setup in “${f.name}”? Its locks and switches replace the ones here, and its changed text is added to yours. Your password stays the same.`, 'Use it'))) return;
    try {
      if (Object.keys(j.texts ?? {}).length) await api('/api/admin/texts', { set: j.texts });
      got(await api('/api/admin/rules', { rules: { ...NONE, ...j.rules } }));
      toast('Setup loaded.', 'ok');
    } catch (e: any) {
      failed(e);
    }
  };
  return (
    <>
      <Password isDefault={view.defaultPassword} onChanged={got} />
      <section className="space-y-3 border-t border-line pt-4">
        <H>Needs admin mode</H>
        {LOCKS.map(row)}
      </section>
      <section className="space-y-3 border-t border-line pt-4">
        <H>Off for everyone</H>
        {OFF.map(row)}
      </section>
      <section className="space-y-3 border-t border-line pt-4">
        <H>Show in the sidebar</H>
        <p className="text-[12.5px] text-muted">Parts you turn off are hidden while admin mode is off.</p>
        {PARTS.map(([id, label]) => (
          <div key={id}><Toggle on={!rules.hide?.includes(id)} label={label} onChange={(v) => void save({ hide: v ? (rules.hide ?? []).filter((h) => h !== id) : [...(rules.hide ?? []), id] })} /></div>
        ))}
      </section>
      <section className="space-y-2 border-t border-line pt-4">
        <H>Use this setup on another computer</H>
        <p className="text-[12.5px] text-muted">Save your changed text, locks and switches to a file, then load it there. Your password isn’t in the file.</p>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => void exportSetup()}><Download size={13} /> Save to a file</Button>
          <Button variant="outline" onClick={() => file.current?.click()}><Upload size={13} /> Load a file</Button>
          <input ref={file} type="file" accept=".json,application/json" aria-label="Admin setup file" className="hidden" onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void importSetup(f);
          }} />
        </div>
      </section>
      <section className="border-t border-line pt-4">
        <H>Recent admin activity</H>
        <ul data-own className="mt-2 max-h-48 space-y-1 overflow-y-auto text-[12.5px]">
          {view.log.map((l, i) => (
            <li key={i} className="flex gap-3">
              <span className="w-36 shrink-0 text-muted">{new Date(l.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
              <span className="min-w-0 flex-1 break-words text-fg-2">{l.what}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Password({ isDefault, onChanged }: { isDefault: boolean; onChanged: (v: View) => void }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ current: '', next: '', again: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const shut = () => (setOpen(false), setErr(''), setV({ current: '', next: '', again: '' }));
  const save = async () => {
    if (v.next !== v.again) return setErr('The two new passwords aren’t the same.');
    setBusy(true);
    setErr('');
    try {
      onChanged(await api('/api/admin/password', { current: v.current, next: v.next }));
      shut();
      toast('Admin password changed.', 'ok');
    } catch (e: any) {
      setErr(e.message);
    }
    setBusy(false);
  };
  const box = (k: keyof typeof v, label: string) => (
    <input type="password" autoComplete="off" aria-label={label} placeholder={label} className={inputCls} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
  );
  return (
    <section className="space-y-2 border-t border-line pt-4">
      <H>Password</H>
      <p className={isDefault ? 'text-[12.5px] text-err' : 'text-[12.5px] text-muted'}>{isDefault ? 'You’re using the default password, which is the same in every copy of the app. Set your own.' : 'You’ve set your own password.'}</p>
      {!open && <Button variant={isDefault ? 'primary' : 'outline'} onClick={() => setOpen(true)}>Change password</Button>}
      {open && (
        <form className="max-w-xs space-y-2" onSubmit={(e) => (e.preventDefault(), void save())}>
          {box('current', 'Current password')}
          {box('next', 'New password')}
          {box('again', 'New password again')}
          {err && <p role="alert" className="text-[12.5px] text-err">{err}</p>}
          <p className="text-[12px] text-muted">At least 6 characters. Nobody can look it up for you, so keep it somewhere safe.</p>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy || !v.current || !v.next || !v.again}>{busy ? 'Saving…' : 'Save password'}</Button>
            <Button variant="ghost" onClick={shut}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
