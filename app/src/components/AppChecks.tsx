// Check Application: what the app would be refused for, who can fix it, and the official rule behind each. Also the
// two small forms it opens (app details, app icon). It never says "approved": Apple and Google decide that.
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, Check, CircleX, ExternalLink, ListChecks, ShieldCheck, Upload, Wrench } from 'lucide-react';
import { useStore } from '../store';
import { openUrl, fileToBase64 } from '../api';
import { appCall, ask, tryCall, useApp } from '../lib/appstate';
import type { Finding } from '../lib/appstate';
import { Button, Field, Modal, Spinner, Toggle, inputCls } from './ui';
import { GuideLink, openGuide } from './Guides';
import { LayoutCheck } from './DesignTools';

export async function checkApplication() {
  useStore.getState().setPanel({ open: true, tab: 'check' });
  checking.set(true);
  await tryCall('check');
  await tryCall('state');
  checking.set(false);
}
const checking = (() => {
  // one flag shared by the header button and the panel
  const listeners = new Set<(v: boolean) => void>();
  let on = false;
  return { get: () => on, set: (v: boolean) => ((on = v), listeners.forEach((l) => l(v))), listeners };
})();
export function useIsChecking() {
  const [v, set] = useState(checking.get());
  useEffect(() => (checking.listeners.add(set), () => void checking.listeners.delete(set)), []);
  return v;
}

const act = (f: Finding) => {
  if (f.open === 'details') return useStore.getState().setModal({ kind: 'appDetails' });
  if (f.open === 'icon') return useStore.getState().setModal({ kind: 'appIcon' });
  if (f.open) openGuide(f.open);
};

export function CheckPanel() {
  const conv = useStore((s) => s.conv)!;
  const live = useStore((s) => s.live);
  const report = useApp((s) => (s.conv === conv.id ? s.info?.report : null));
  const busy = useIsChecking();
  const mobile = conv.build === 'mobile';
  const found = (report?.findings ?? []).filter((f) => f.level !== 'todo');
  const todo = (report?.findings ?? []).filter((f) => f.level === 'todo');
  const mine = found.filter((f) => f.who === 'cruz');
  const blocks = found.filter((f) => f.level === 'block').length;
  return (
    <div className="h-full overflow-y-auto px-4 py-4 text-[13.5px]">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">Check Application</div>
          <p className="mt-0.5 text-[12.5px] text-fg-2">
            {mobile ? 'Reads your app’s settings and code and compares them with Apple’s and Google’s rules.' : 'Builds the app, tries to get at its data as a stranger, and looks for common problems.'}
          </p>
        </div>
        <Button variant="primary" onClick={checkApplication} disabled={busy || !!live}>
          {busy ? <Spinner size={13} /> : <ShieldCheck size={14} />} {report ? 'Check again' : 'Check now'}
        </Button>
      </div>
      {report && (
        <>
          <div role="status" className={clsx('mt-4 flex items-start gap-2.5 rounded-xl px-3.5 py-3', blocks ? 'bg-err/10' : 'bg-ok/10')}>
            {blocks ? <CircleX size={17} className="mt-0.5 shrink-0 text-err" /> : <ShieldCheck size={17} className="mt-0.5 shrink-0 text-ok" />}
            <div>
              <div className="font-medium">{report.verdict}</div>
              <div className="text-[12px] text-muted">
                {report.version && `Version ${report.version} · `}
                {report.checked} checks · {new Date(report.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                {mobile && ` · rules as of ${report.rulesDate}`}
              </div>
              {mobile && <div className="mt-1 text-[12px] text-fg-2">Only Apple and Google can approve an app. They also judge things no check can: whether it’s useful, original and works well.</div>}
            </div>
          </div>
          {mine.length > 0 && (
            <Button className="mt-3" variant="primary" disabled={!!live} onClick={() => ask(`Check Application found these problems. Fix each one, and tell me in plain words what you changed:\n\n${mine.map((f, i) => `${i + 1}. ${f.title}. ${f.detail}`).join('\n')}`)}>
              <Wrench size={14} /> Let CruzCode fix {mine.length === 1 ? 'it' : `these ${mine.length}`}
            </Button>
          )}
          <Group title="CruzCode can fix" list={mine} />
          <Group title="You decide" list={found.filter((f) => f.who === 'you')} />
          {todo.length > 0 && (
            <section className="mt-5">
              <h3 className="mb-1.5 flex items-center gap-1.5 font-medium">
                <ListChecks size={15} className="text-muted" /> Done on the stores’ own sites
              </h3>
              <p className="mb-2 text-[12.5px] text-fg-2">Tick each when it’s done. You only need the ones for the stores you want.</p>
              <ul className="divide-y divide-line rounded-xl border border-line">
                {todo.map((f) => (
                  <li key={f.id} className="flex items-start gap-3 px-3 py-2.5">
                    <button
                      role="checkbox"
                      aria-checked={!!f.done}
                      aria-label={f.title}
                      onClick={() => tryCall('todo', { id: f.id, done: !f.done })}
                      className={clsx('mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded border', f.done ? 'border-ok bg-ok text-white' : 'border-line-2')}
                    >
                      {f.done && <Check size={12} />}
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className={clsx(f.done && 'text-muted')}>
                        {f.title} <span className="text-[11.5px] text-muted">{f.store}</span>
                      </div>
                      <div className="text-[12.5px] text-fg-2">{f.detail}</div>
                    </div>
                    {f.open && <GuideLink id={f.open} className="mt-0.5 shrink-0" />}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      <LayoutCheck />
    </div>
  );
}

function Group({ title, list }: { title: string; list: Finding[] }) {
  if (!list.length) return null;
  return (
    <section className="mt-5">
      <h3 className="mb-2 font-medium">{title}</h3>
      <ul className="space-y-2">
        {list.map((f) => (
          <li key={f.id} className="flex gap-2.5 rounded-xl border border-line px-3 py-2.5">
            {f.level === 'block' ? <CircleX size={15} className="mt-0.5 shrink-0 text-err" aria-label="Must be fixed" /> : <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warn" aria-label="Look at this" />}
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {f.title} {f.store !== 'Web' && <span className="text-[11.5px] font-normal text-muted">{f.store === 'Both' ? 'Apple and Google' : f.store}</span>}
              </div>
              <div className="mt-0.5 text-[12.5px] break-words whitespace-pre-wrap text-fg-2">{f.detail}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
                {f.open && (
                  <button onClick={() => act(f)} className="text-[12.5px] font-medium text-accent hover:underline">
                    {f.open === 'details' ? 'Open app details' : f.open === 'icon' ? 'Make an icon' : 'Show me how'}
                  </button>
                )}
                {f.open === 'privacy-policy' && f.store !== 'Web' && (
                  <button onClick={() => useStore.getState().setModal({ kind: 'appDetails' })} className="text-[12.5px] font-medium text-accent hover:underline">
                    I have the address
                  </button>
                )}
                {f.rule && (
                  <button onClick={() => openUrl(f.rule!.url)} title={f.rule.url} className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg hover:underline">
                    <ExternalLink size={11} /> {f.rule.name}
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The name, permanent ID, version and links the stores need. */
export function AppDetailsModal() {
  const d = useApp((s) => s.info?.details);
  const title = useStore((s) => s.conv?.title ?? '');
  const [v, setV] = useState({ name: d?.name && d.name !== 'My app' ? d.name : title.length <= 30 ? title : '', id: d?.id ?? '', version: d?.version ?? '1.0.0', privacyPolicyUrl: d?.privacyPolicyUrl ?? '', accountDeletionUrl: d?.accountDeletionUrl ?? '', supportUrl: d?.supportUrl ?? '', usesEncryption: !!d?.usesEncryption });
  const [err, setErr] = useState('');
  const close = () => useStore.getState().setModal(null);
  const here = { kind: 'appDetails' as const };
  const text = (k: 'name' | 'id' | 'version' | 'privacyPolicyUrl' | 'accountDeletionUrl' | 'supportUrl', placeholder: string) => (
    <input className={inputCls} value={v[k]} placeholder={placeholder} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
  );
  const save = async () => {
    try {
      await appCall('details', { ...v, id: v.id.trim() });
      close();
      useStore.getState().toast('Saved the app’s details', 'ok');
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const guide = (id: string) => (
    <button type="button" className="text-accent hover:underline" onClick={(e) => (e.preventDefault(), useStore.getState().setModal({ kind: 'guide', id, back: here }))}>
      Show me how
    </button>
  );
  return (
    <Modal
      title="App details"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4 px-5 py-4">
        <Field label="Name" hint="What people see under the icon and in the stores. Up to 30 letters.">
          {text('name', 'Tea Timer')}
        </Field>
        <Field label="App ID" hint="A permanent name for the stores: com, your name, the app’s name, with dots. Once the app is in a store it can never change.">
          {text('id', 'com.yourname.teatimer')}
        </Field>
        <Field label="Version" hint="Raise it for every update you send to the stores: 1.0.0, then 1.0.1.">
          {text('version', '1.0.0')}
        </Field>
        <Field label="Privacy policy address" hint={<>Both stores need one, even if the app collects nothing. {guide('privacy-policy')}</>}>
          {text('privacyPolicyUrl', 'https://…')}
        </Field>
        <Field label="Support address" hint="A page or profile where people can reach you. Apple needs one.">
          {text('supportUrl', 'https://…')}
        </Field>
        <Field label="Account deletion address" hint={<>Only if people can sign up in your app. {guide('account-deletion')}</>}>
          {text('accountDeletionUrl', 'https://…')}
        </Field>
        <div>
          <Toggle on={v.usesEncryption} onChange={(x) => setV({ ...v, usesEncryption: x })} label="The app has its own special encryption" />
          <div className="mt-1 text-[11.5px] text-muted">Leave off for nearly every app: normal secure web connections don’t count.</div>
        </div>
        {err && (
          <div role="alert" className="text-[13px] text-err">
            {err}
          </div>
        )}
      </div>
    </Modal>
  );
}

const COLORS = ['#0F766E', '#1D4ED8', '#B45309', '#BE123C', '#4D7C0F', '#7E22CE', '#1C1917', '#0E7490'];
/** Makes a store-ready icon: letters or a symbol on a color, or the user's own picture. Always 1024 × 1024, no see-through parts. */
export function AppIconModal() {
  const name = useApp((s) => s.info?.details?.name) ?? '';
  const [text, setText] = useState(name.slice(0, 1).toUpperCase() || 'A');
  const [color, setColor] = useState(COLORS[0]);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const c = canvas.current?.getContext('2d');
    if (!c) return;
    c.fillStyle = color;
    c.fillRect(0, 0, 1024, 1024);
    if (img) {
      const k = Math.max(1024 / img.width, 1024 / img.height);
      c.drawImage(img, (1024 - img.width * k) / 2, (1024 - img.height * k) / 2, img.width * k, img.height * k);
    } else {
      c.fillStyle = '#fff';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = `600 ${text.length > 1 ? 420 : 600}px system-ui, sans-serif`;
      c.fillText(text, 512, 540);
    }
  }, [text, color, img]);
  const close = () => useStore.getState().setModal(null);
  const save = () =>
    canvas.current!.toBlob(async (b) => {
      setBusy(true);
      const ok = b && (await tryCall('icon', { png: await fileToBase64(b) }));
      setBusy(false);
      if (!ok) return;
      close();
      useStore.getState().toast('The app has its icon', 'ok');
    }, 'image/png');
  return (
    <Modal
      title="App icon"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={busy}>
            {busy && <Spinner size={13} />} Use this icon
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap gap-6 px-5 py-5">
        <canvas ref={canvas} width={1024} height={1024} className="h-40 w-40 rounded-[36px]" role="img" aria-label="Your app icon" />
        <div className="min-w-[220px] flex-1 space-y-4">
          <Field label="Letters or a symbol">
            <input className={inputCls} value={text} maxLength={3} onChange={(e) => (setImg(null), setText(e.target.value))} />
          </Field>
          <div>
            <div className="mb-1.5 text-[12.5px] font-medium text-fg-2">Color</div>
            <div className="flex flex-wrap gap-2">
              {COLORS.map((c) => (
                <button key={c} aria-label={`Color ${c}`} aria-pressed={c === color} onClick={() => setColor(c)} className={clsx('h-7 w-7 rounded-full border-2', c === color ? 'border-fg' : 'border-transparent')} style={{ background: c }} />
              ))}
              <input type="color" aria-label="Another color" value={color} onChange={(e) => setColor(e.target.value)} className="h-7 w-9 cursor-pointer rounded bg-transparent" />
            </div>
          </div>
          <input
            ref={file}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const i = new Image();
              i.onload = () => setImg(i);
              i.src = URL.createObjectURL(f);
            }}
          />
          <Button size="sm" onClick={() => file.current?.click()}>
            <Upload size={13} /> Use my own picture
          </Button>
          <p className="text-[12px] text-muted">Use only pictures you made or have the right to use.</p>
        </div>
      </div>
    </Modal>
  );
}
