// Search (⌘K / Ctrl+K), keyboard shortcuts, Package as App (DMG on macOS, setup.exe on Windows), and toasts.
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Search, Package, Check, AlertTriangle, X, Code2, MessageSquare } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Modal, Button, Field, inputCls, Spinner } from './ui';
import { ShortcutList } from './Settings';
import { IS_WIN } from '../lib/platform';

export function SearchModal() {
  const server = useStore((s) => s.server);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ id: string; title: string; snippet: string; updatedAt: number }[] | null>(null);
  const [i, setI] = useState(0);
  const close = () => useStore.getState().setModal(null);
  useEffect(() => {
    if (!q.trim()) return setResults(null);
    const t = setTimeout(() => api(`/api/search?q=${encodeURIComponent(q)}`).then((r) => (setResults(r.results), setI(0))), 120);
    return () => clearTimeout(t);
  }, [q]);
  const list = results ?? (server?.conversations ?? []).slice(0, 12).map((c) => ({ id: c.id, title: c.title, snippet: c.preview, updatedAt: c.updatedAt }));
  const open = (id: string) => (close(), useStore.getState().openConversation(id));
  return (
    <Modal bare onClose={close} width={620}>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={17} className="text-muted" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setI((x) => Math.min(x + 1, list.length - 1)));
            if (e.key === 'ArrowUp') (e.preventDefault(), setI((x) => Math.max(x - 1, 0)));
            if (e.key === 'Enter' && list[i]) open(list[i].id);
          }}
          placeholder="Search your conversations…"
          className="h-13 flex-1 bg-transparent py-4 text-[15px] outline-none placeholder:text-muted"
        />
      </div>
      <div className="max-h-[56vh] overflow-y-auto p-2">
        {!results && <div className="px-3 pt-1 pb-2 text-[11.5px] font-medium text-muted">Recent</div>}
        {list.map((r, k) => {
          const meta = server?.conversations.find((c) => c.id === r.id);
          return (
            <button key={r.id} onMouseEnter={() => setI(k)} onClick={() => open(r.id)} className={clsx('flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left', k === i && 'bg-hover')}>
              {meta?.mode === 'project' ? <Code2 size={15} className="mt-0.5 shrink-0 text-muted" /> : <MessageSquare size={15} className="mt-0.5 shrink-0 text-muted" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px]">{r.title}</span>
                <span className="block truncate text-[12px] text-muted">{r.snippet}</span>
              </span>
              <span className="shrink-0 text-[11px] text-muted">{new Date(r.updatedAt).toLocaleDateString()}</span>
            </button>
          );
        })}
        {results && !results.length && <div className="p-6 text-center text-[13px] text-muted">No conversations match.</div>}
      </div>
    </Modal>
  );
}

export function ShortcutsModal() {
  return (
    <Modal title="Keyboard shortcuts" onClose={() => useStore.getState().setModal(null)} width={460}>
      <div className="p-5">
        <ShortcutList />
      </div>
    </Modal>
  );
}

type Detection = { kind: string; label: string; name: string; version: string; bundleId: string; route: string; hasPackaging: boolean; needs: string[]; webDir?: string; target?: 'mac' | 'windows'; supported?: boolean };

/** Package as App: detect the project type, write packaging scripts, then have the agent build and verify. */
export function PackageModal() {
  const conv = useStore((s) => s.conv);
  const live = useStore((s) => s.live);
  const [d, setD] = useState<Detection | null>(null);
  const [err, setErr] = useState('');
  const [name, setName] = useState('');
  const [bundleId, setBundleId] = useState('');
  const [version, setVersion] = useState('');
  const [route, setRoute] = useState<'webview' | 'electron'>('webview');
  const [busy, setBusy] = useState(false);
  const close = () => useStore.getState().setModal(null);
  useEffect(() => {
    if (!conv?.folder) return setErr('Open a project folder first: switch this chat to Code mode and choose a folder.');
    api(`/api/package/detect?conv=${conv.id}`)
      .then((r) => {
        setD(r.detection);
        setName(r.detection.name);
        setBundleId(r.detection.bundleId);
        setVersion(r.detection.version);
      })
      .catch((e) => setErr(e.message));
  }, [conv?.id, conv?.folder]);
  const web = d && (d.kind === 'static-web' || d.kind === 'web-build');
  const go = async () => {
    if (!conv || !d) return;
    setBusy(true);
    try {
      const r = await api('/api/package/scaffold', { conv: conv.id, name, bundleId, version, route });
      const text =
        d.target === 'windows'
          ? `Package this project as a Windows app with an installer. I added packaging scripts for a ${d.label.toLowerCase()} (${r.files.join(', ')}). ` +
            `Use the package-windows skill: read packaging\\build-installer.ps1, adjust it if this project needs anything different, run it with \`${r.command}\`, and fix every error until dist\\ contains the installer (or the .zip). ` +
            `Then verify it (an .exe that starts with MZ, or a .zip that unpacks to the app) and tell me where it is.`
          : `Package this project as a macOS app inside a .dmg installer. I added packaging scripts for a ${d.label.toLowerCase()} (${r.files.join(', ')}). ` +
            `Use the package-dmg skill: read packaging/build-dmg.sh, adjust it if this project needs anything different, run it, and fix every error until dist/ contains the .dmg. ` +
            `Then verify the DMG (attach it read-only, check the app and the Applications link, detach) and tell me where it is.`;
      close();
      await api('/api/send', { conv: conv.id, text });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <Package size={17} className="text-accent" /> {d?.target === 'windows' || (!d && IS_WIN) ? 'Package as a Windows app (setup.exe)' : 'Package as a Mac app (.dmg)'}
        </span>
      }
      onClose={close}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!d || d.supported === false || busy || !!live || !name.trim()} onClick={go}>
            {busy ? <Spinner size={13} /> : <Package size={14} />} {d?.hasPackaging ? 'Rebuild scripts and package' : 'Add scripts and package'}
          </Button>
        </>
      }
    >
      <div className="space-y-4 p-5 text-[13.5px]">
        {err && (
          <div className="flex items-start gap-2 rounded-lg border border-err/40 bg-err/10 px-3 py-2 text-err">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {err}
          </div>
        )}
        {!d && !err && <Spinner />}
        {d && (
          <>
            <div className="rounded-xl border border-line bg-bg-2 p-3.5">
              <div className="text-[12px] text-muted">Detected</div>
              <div className="font-medium">{d.label}</div>
              <div className={clsx('mt-1 text-[12.5px]', d.supported === false ? 'text-err' : 'text-fg-2')}>{route === 'electron' && web && d.target !== 'windows' ? 'npm run build → Electron + electron-builder → .dmg and .zip' : d.route}</div>
            </div>
            {web && d.target !== 'windows' && (
              <Field label="App shell">
                <div className="grid grid-cols-2 gap-2">
                  {(['webview', 'electron'] as const).map((r) => (
                    <button key={r} onClick={() => setRoute(r)} className={clsx('rounded-xl border p-3 text-left', route === r ? 'border-accent bg-accent-soft/30' : 'border-line hover:bg-hover')}>
                      <div className="text-[13px] font-medium">{r === 'webview' ? 'Native window (recommended)' : 'Electron'}</div>
                      <div className="text-[12px] text-muted">{r === 'webview' ? 'A small Swift + WebKit app. A few hundred KB, no downloads.' : 'Chromium + Node. ~100 MB per app; needs npm downloads.'}</div>
                    </button>
                  ))}
                </div>
              </Field>
            )}
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-3">
                <Field label="App name">
                  <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
              </div>
              <div className="col-span-2">
                <Field label="Bundle identifier">
                  <input className={inputCls + ' font-mono text-[12.5px]'} value={bundleId} onChange={(e) => setBundleId(e.target.value)} />
                </Field>
              </div>
              <Field label="Version">
                <input className={inputCls} value={version} onChange={(e) => setVersion(e.target.value)} />
              </Field>
            </div>
            {d.needs.length > 0 && (
              <div className="text-[12.5px] text-fg-2">
                <div className="mb-1 font-medium">Needs on this {d.target === 'windows' ? 'PC' : 'Mac'}</div>
                <ul className="list-disc space-y-0.5 pl-5 text-muted">
                  {d.needs.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            )}
            {d.target === 'windows' ? (
              <p className="text-[12px] text-muted">
                Cruz writes <code>packaging\build-installer.ps1</code> and helper scripts into the project, then runs them in this chat and fixes any errors. You approve each command unless the chat is in Full auto. With Inno Setup installed you get a setup.exe, otherwise a .zip. The installer is unsigned, so Windows SmartScreen warns on first run; to sign it, set <code>SIGNTOOL_CMD</code> (see packaging\make-installer.ps1).
              </p>
            ) : (
            <p className="text-[12px] text-muted">
              Cruz writes <code>packaging/build-dmg.sh</code> and helper scripts into the project, then runs them in this chat and fixes any errors. You approve each command unless the chat is in Full auto. The result is ad-hoc signed: it opens on other Macs with right-click → Open. For public distribution, set <code>SIGN_IDENTITY</code> and <code>NOTARY_PROFILE</code> (see packaging/make-dmg.sh).
            </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[60] flex max-w-sm flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className={clsx('fade-in pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-card px-4 py-3 text-[13px] shadow-pop', t.kind === 'err' ? 'border-err/50' : t.kind === 'ok' ? 'border-ok/40' : 'border-line')}>
          {t.kind === 'err' ? <AlertTriangle size={15} className="mt-0.5 shrink-0 text-err" /> : t.kind === 'ok' ? <Check size={15} className="mt-0.5 shrink-0 text-ok" /> : null}
          <div className="min-w-0 flex-1 break-words">{t.text}</div>
          {t.action && (
            <button onClick={t.action.run} className="shrink-0 font-medium text-accent hover:underline">
              {t.action.label}
            </button>
          )}
          <button onClick={() => useStore.setState({ toasts: useStore.getState().toasts.filter((x) => x.id !== t.id) })} className="shrink-0 text-muted hover:text-fg">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
