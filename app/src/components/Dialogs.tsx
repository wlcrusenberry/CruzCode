// Search (⌘K / Ctrl+K), keyboard shortcuts, Package as App (DMG on macOS, setup.exe on Windows), and toasts.
import { baseName } from '../lib/platform';
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Search, Package, Check, AlertTriangle, X, Code2, MessageSquare, Github, Upload } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { Modal, Button, Field, inputCls, Spinner, Toggle } from './ui';
import { ShortcutList } from './Settings';
import { IS_WIN } from '../lib/platform';
import { chatToCode } from '../lib/tocode';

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
            if (e.key === 'Enter' && list[i]) (e.preventDefault(), open(list[i].id)); // or the rest of the key press lands where focus goes back to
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
                CruzCode writes <code>packaging\build-installer.ps1</code> and helper scripts into the project, then runs them in this chat and fixes any errors. You approve each command unless Auto-approve is on. With Inno Setup installed you get a setup.exe, otherwise a .zip. The installer is unsigned, so Windows SmartScreen warns on first run; to sign it, set <code>SIGNTOOL_CMD</code> (see packaging\make-installer.ps1).
              </p>
            ) : (
            <p className="text-[12px] text-muted">
              CruzCode writes <code>packaging/build-dmg.sh</code> and helper scripts into the project, then runs them in this chat and fixes any errors. You approve each command unless Auto-approve is on. The result is ad-hoc signed: it opens on other Macs with right-click → Open. For public distribution, set <code>SIGN_IDENTITY</code> and <code>NOTARY_PROFILE</code> (see packaging/make-dmg.sh).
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
        <div key={t.id} role={t.kind === 'err' ? 'alert' : 'status'} className={clsx('fade-in pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-card px-4 py-3 text-[13px] shadow-pop', t.kind === 'err' ? 'border-err/50' : t.kind === 'ok' ? 'border-ok/40' : 'border-line')}>
          {t.kind === 'err' ? <AlertTriangle size={15} className="mt-0.5 shrink-0 text-err" /> : t.kind === 'ok' ? <Check size={15} className="mt-0.5 shrink-0 text-ok" /> : null}
          <div className="min-w-0 flex-1 break-words">{t.text}</div>
          {t.action && (
            // an action is done once: the notice goes away with it (so Undo can't be pressed twice)
            <button onClick={() => (useStore.setState({ toasts: useStore.getState().toasts.filter((x) => x.id !== t.id) }), t.action!.run())} className="shrink-0 font-medium text-accent hover:underline">
              {t.action.label}
            </button>
          )}
          <button title="Dismiss" aria-label="Dismiss" onClick={() => useStore.setState({ toasts: useStore.getState().toasts.filter((x) => x.id !== t.id) })} className="shrink-0 text-muted hover:text-fg">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

type GitStatus = { repo: boolean; gitMissing?: boolean; branch?: string; upstream?: string; ahead?: number; lastCommit?: any; files?: any[]; remotes?: { name: string; url: string }[] };

/** Publish or push the current project to GitHub, straight from the chat — no need to open the Git panel. */
export function PublishModal() {
  const conv = useStore((s) => s.conv);
  const toast = useStore((s) => s.toast);
  const close = () => useStore.getState().setModal(null);
  const [gh, setGh] = useState<{ login: string } | null>(null);
  const [st, setSt] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [priv, setPriv] = useState(true);
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState('Update');

  const load = async () => {
    setLoading(true);
    try {
      const g = await api<{ github: { login: string } | null }>('/api/github');
      setGh(g.github);
      if (conv?.mode === 'project' && conv.folder) {
        const r = await api<{ status: GitStatus }>('/api/git/status', { conv: conv.id });
        setSt(r.status);
        if (!name) setName(baseName(conv.folder).replace(/\s+/g, '-'));
      }
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => void load(), [conv?.id, conv?.mode, conv?.folder]);

  const origin = st?.remotes?.find((r) => r.name === 'origin');

  const createAndPush = async () => {
    setBusy(true);
    try {
      const r = await api<{ repo: { fullName: string }; pushed: boolean; note: string }>('/api/github/create-repo', { conv: conv!.id, name, private: priv });
      toast(r.pushed ? `Published to ${r.repo.fullName}` : `Created ${r.repo.fullName}. ${r.note}`, r.pushed ? 'ok' : 'err');
      if (r.pushed) close();
      else await load();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  const pushExisting = async () => {
    setBusy(true);
    try {
      if (st?.files?.length) await api('/api/git/commit', { conv: conv!.id, message: msg.trim() || 'Update', all: true });
      await api('/api/git/push', { conv: conv!.id });
      toast(`Pushed to ${origin ? origin.name : 'the remote'}`, 'ok');
      close();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  const addRemoteAndPush = async () => {
    setBusy(true);
    try {
      if (!st?.repo) await api('/api/git/init', { conv: conv!.id }).catch(() => {});
      await api('/api/git/remote-add', { conv: conv!.id, name: 'origin', url: url.trim() });
      if (st?.files?.length || !st?.lastCommit) await api('/api/git/commit', { conv: conv!.id, message: msg.trim() || 'Initial commit', all: true }).catch(() => {});
      await api('/api/git/push', { conv: conv!.id });
      toast('Pushed to the remote', 'ok');
      close();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const notProject = !conv || conv.mode !== 'project' || !conv.folder;
  return (
    <Modal title="Publish to GitHub" onClose={close} width={460}>
      {loading ? (
        <div className="flex justify-center p-6"><Spinner /></div>
      ) : notProject ? (
        <div className="space-y-4 p-1">
          <p className="text-[13.5px] text-fg-2">Publishing needs a project folder. Switch this chat to Code mode first, then CruzCode can push it to GitHub.</p>
          <Button variant="primary" onClick={async () => { const f = await chatToCode(conv!.id, false); if (f) await load(); }}>
            <Code2 size={14} /> Switch to Code mode
          </Button>
        </div>
      ) : st?.gitMissing ? (
        <p className="p-1 text-[13.5px] text-fg-2">Git isn’t installed yet. Open Settings → GitHub to install it, then come back.</p>
      ) : origin ? (
        <div className="space-y-3 p-1">
          <div className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-[12.5px]">
            <Github size={14} /> <span className="min-w-0 flex-1 truncate">{origin.url.replace(/^https:\/\/|\.git$/g, '')}</span>
          </div>
          <p className="text-[13px] text-fg-2">{st?.files?.length ? `${st.files.length} changed file${st.files.length > 1 ? 's' : ''} will be committed and pushed.` : st?.ahead ? `${st.ahead} commit${st.ahead > 1 ? 's' : ''} ready to push.` : 'Everything is already pushed.'}</p>
          {!!st?.files?.length && <Field label="Commit message"><input className={inputCls} value={msg} onChange={(e) => setMsg(e.target.value)} /></Field>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={busy || (!st?.files?.length && !st?.ahead)} onClick={pushExisting}>{busy ? <Spinner /> : <Upload size={14} />} Commit &amp; push</Button>
          </div>
        </div>
      ) : gh ? (
        <div className="space-y-3 p-1">
          <p className="text-[13px] text-fg-2">Create a repository as <b>@{gh.login}</b> and push this project to it.</p>
          <Field label="Repository name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="my-project" autoFocus /></Field>
          <Toggle on={priv} onChange={setPriv} label="Private repository" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={busy || !name.trim()} onClick={createAndPush}>{busy ? <Spinner /> : <Github size={14} />} Create &amp; push</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 p-1">
          <p className="text-[13px] text-fg-2">
            <button className="text-accent hover:underline" onClick={() => useStore.getState().setModal({ kind: 'settings', tab: 'github' })}>Connect GitHub</button> and CruzCode will create the repository and push for you — or paste an existing remote address:
          </p>
          <Field label="Remote URL"><input className={inputCls} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/you/repo.git" /></Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={busy || !url.trim()} onClick={addRemoteAndPush}>{busy ? <Spinner /> : <Upload size={14} />} Add remote &amp; push</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
