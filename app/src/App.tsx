// The window: sidebar, the main view (chat, projects), the right panel, dialogs, and keyboard shortcuts.
import { useEffect } from 'react';
import { PanelLeftOpen, WifiOff } from 'lucide-react';
import { useStore, branchPath, stopConversation } from './store';
import { api } from './api';
import { checkForUpdates } from './lib/updates';
import { Sidebar } from './components/Sidebar';
import { ChatView } from './components/ChatView';
import { Panel } from './components/Panel';
import { SettingsModal, applyAppearance } from './components/Settings';
import { ProjectsList, ProjectPage, NewProjectModal } from './components/Projects';
import { SearchModal, ShortcutsModal, PackageModal, Toasts } from './components/Dialogs';
import { copyText } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';
import { exportDiagnostics } from './lib/diagnostics';
import { kbd } from './lib/platform';

export function App() {
  const view = useStore((s) => s.view);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const panelOpen = useStore((s) => s.panel.open);
  const modal = useStore((s) => s.modal);
  const connected = useStore((s) => s.connected);
  const server = useStore((s) => s.server);

  useEffect(() => {
    applyAppearance();
    useStore.getState().init();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyAppearance);
    // the native app's menu calls window.cruzCommand(...)
    (window as any).cruzCommand = (cmd: string) => runCommand(cmd);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // first run: no connection yet → open the connection settings
  useEffect(() => {
    if (server && !server.profiles.length && !sessionStorage.getItem('cruz.onboarded')) {
      sessionStorage.setItem('cruz.onboarded', '1');
      useStore.getState().setModal({ kind: 'settings', tab: 'connections' });
    }
  }, [server?.profiles.length]);

  return (
    <div className="flex h-full">
      {sidebarOpen && <Sidebar />}
      <main className="relative flex min-w-0 flex-1">
        {!sidebarOpen && (
          <button onClick={() => (useStore.setState({ sidebarOpen: true }), localStorage.setItem('cruz.sidebar', '1'))} className="absolute top-2.5 left-3 z-20 rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg" title={`Show sidebar (${kbd('⌘B')})`}>
            <PanelLeftOpen size={16} />
          </button>
        )}
        <div className={`flex min-w-0 flex-1 flex-col ${!sidebarOpen ? 'pl-8' : ''}`}>
          <ErrorBoundary label="This view" full resetKey={view.kind + ((view as any).id ?? '')}>
            {view.kind === 'chat' && <ChatView />}
            {view.kind === 'projects' && <ProjectsList />}
            {view.kind === 'project' && <ProjectPage id={view.id} />}
          </ErrorBoundary>
        </div>
        {panelOpen && view.kind === 'chat' && (
          <ErrorBoundary label="The side panel">
            <Panel />
          </ErrorBoundary>
        )}
      </main>
      {!connected && (
        <div className="fixed top-3 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-warn/50 bg-card px-4 py-1.5 text-[12.5px] shadow-pop">
          <WifiOff size={13} className="text-warn" /> Reconnecting to the Cruz engine…
        </div>
      )}
      {modal?.kind === 'settings' && <SettingsModal tab={modal.tab} />}
      {modal?.kind === 'search' && <SearchModal />}
      {modal?.kind === 'shortcuts' && <ShortcutsModal />}
      {modal?.kind === 'package' && <PackageModal />}
      {modal?.kind === 'newProject' && <NewProjectModal />}
      <Toasts />
    </div>
  );
}

function runCommand(cmd: string) {
  const st = useStore.getState();
  switch (cmd) {
    case 'new':
      return st.newChat();
    case 'search':
      return st.setModal({ kind: 'search' });
    case 'settings':
      return st.setModal({ kind: 'settings' });
    case 'newProject':
      return st.setModal({ kind: 'newProject' });
    case 'shortcuts':
      return st.setModal({ kind: 'shortcuts' });
    case 'stop':
      return stopConversation();
    case 'diagnostics':
      return exportDiagnostics();
    case 'updates':
      return checkForUpdates();
    case 'toggleSidebar': {
      const v = !st.sidebarOpen;
      localStorage.setItem('cruz.sidebar', v ? '1' : '0');
      return useStore.setState({ sidebarOpen: v });
    }
    case 'togglePanel':
      return st.setPanel({ open: !st.panel.open });
    case 'regenerate': {
      const last = branchPath(st.conv).pop();
      if (st.conv && last?.role === 'assistant' && !st.live) return api('/api/send', { conv: st.conv.id, regenerate: last.id }).catch((e) => st.toast(e.message, 'err'));
      return;
    }
    case 'copyLast': {
      const last = [...branchPath(st.conv)].reverse().find((n) => n.role === 'assistant');
      if (last) void copyText(last.content).then(() => st.toast('Copied the last reply', 'ok'));
      return;
    }
    case 'package':
      return st.conv?.mode === 'project' ? st.setModal({ kind: 'package' }) : st.toast('Packaging works in Code mode: switch this chat to Code and choose the project folder.', 'info');
  }
}

function onKey(e: KeyboardEvent) {
  const st = useStore.getState();
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape' && st.live && !st.modal) {
    void stopConversation();
    return;
  }
  if (!mod) return;
  const k = e.key.toLowerCase();
  const map: Record<string, string> = { n: 'new', k: 'search', ',': 'settings', '/': 'shortcuts', '.': 'stop', b: 'toggleSidebar', '\\': 'togglePanel', r: 'regenerate' };
  let cmd = e.shiftKey ? ({ o: 'newProject', c: 'copyLast' } as Record<string, string>)[k] : map[k];
  if (k === 'c' && !e.shiftKey) return; // plain copy
  if (cmd) {
    e.preventDefault();
    runCommand(cmd);
  }
}
