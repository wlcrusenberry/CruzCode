// The window: sidebar, the main view (chat, projects), the right panel, dialogs, and keyboard shortcuts.
import { AskHost, PreviewLinks, asking } from './components/Ask';
import { BotsPage, BotPage } from './components/Bots';
import { useEffect } from 'react';
import { chatToCode } from './lib/tocode';
import { PanelLeftOpen, WifiOff, Menu } from 'lucide-react';
import { watchDevice } from './lib/device';
import { startNote } from './lib/tiinyStart';
import { useStore, branchPath, stopConversation } from './store';
import { api } from './api';
import { checkForUpdates } from './lib/updates';
import { Sidebar } from './components/Sidebar';
import { ChatView } from './components/ChatView';
import { Panel } from './components/Panel';
import { SettingsModal, applyAppearance } from './components/Settings';
import { ProjectsList, ProjectPage, NewProjectModal } from './components/Projects';
import { TrashPage } from './components/Trash';
import { ModelsPage } from './components/Models';
import { TiinyHost } from './lib/tiiny';
import { SearchModal, ShortcutsModal, PackageModal, PublishModal, Toasts } from './components/Dialogs';
import { copyText } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Tour, hasNews, startTour, tourDone } from './components/Tour';
import { exportDiagnostics } from './lib/diagnostics';
import { FEEDBACK_ON, FeedbackModal } from './components/ReportProblem';
import { FolderPicker } from './components/FolderPicker';
import { AutoApproveHost } from './lib/autoapprove';
import { InstallHost } from './components/InstallAsk';
import { AdminHost } from './components/Admin';
import { GuideModal } from './components/Guides';
import { AppDetailsModal, AppIconModal } from './components/AppChecks';
import { refreshApp } from './lib/appstate';
import { UpdateDialog } from './components/UpdateDialog';
import { kbd } from './lib/platform';

export function App() {
  const view = useStore((s) => s.view);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const panelOpen = useStore((s) => s.panel.open);
  const modal = useStore((s) => s.modal);
  const connected = useStore((s) => s.connected);
  const server = useStore((s) => s.server);
  const drawer = useStore((s) => s.drawer);
  const drawerOpen = useStore((s) => s.drawerOpen);

  useEffect(() => {
    applyAppearance();
    const unwatch = watchDevice();
    useStore.getState().init();
    // the native app's menu calls window.cruzCommand(...)
    (window as any).cruzCommand = (cmd: string) => runCommand(cmd);
    window.addEventListener('keydown', onKey);
    return () => (window.removeEventListener('keydown', onKey), unwatch());
  }, []);

  // in drawer layouts, moving somewhere closes the drawer
  const convId = useStore((s) => s.convId);
  useEffect(() => {
    if (useStore.getState().drawerOpen) useStore.setState({ drawerOpen: false });
  }, [convId, view.kind, (view as any).id, modal?.kind]);

  // a chat that builds an app: what the engine knows about it (preview, last check, publishing)
  const build = useStore((s) => s.conv?.build);
  useEffect(() => {
    if (connected) refreshApp(true);
  }, [convId, build, connected]);

  // first run: the tour (which ends by opening the connection settings when nothing is connected yet)
  useEffect(() => {
    if (!server || (tourDone() && !hasNews()) || sessionStorage.getItem('cruz.toured')) return;
    sessionStorage.setItem('cruz.toured', '1');
    sessionStorage.setItem('cruz.onboarded', '1');
    // after an update: only what's new, and never over a question that is already on screen
    const t = setTimeout(() => (tourDone() ? !useStore.getState().modal && startTour('new') : startTour()), 700);
    return () => clearTimeout(t);
  }, [!!server]);

  // at launch the Tiiny Pocket is tried first: say what came of it, once
  const startAt = server?.tiinyStart?.at;
  useEffect(() => {
    const note = server && startNote(server);
    if (!note || document.documentElement.dataset.device === 'phone' || sessionStorage.getItem('cruz.tiinyStart') === String(startAt)) return;
    sessionStorage.setItem('cruz.tiinyStart', String(startAt));
    const { button, tab } = note;
    useStore.getState().toast(note.text, note.kind, button ? { label: button, run: () => useStore.getState().setModal({ kind: 'settings', tab }) } : undefined);
  }, [startAt]);

  // no connection yet → open the connection settings
  useEffect(() => {
    if (server && !server.profiles.length && !sessionStorage.getItem('cruz.onboarded')) {
      sessionStorage.setItem('cruz.onboarded', '1');
      useStore.getState().setModal({ kind: 'settings', tab: 'connections' });
    }
  }, [server?.profiles.length]);

  const showSidebar = drawer ? drawerOpen : sidebarOpen;
  return (
    <div className="flex h-full">
      {showSidebar &&
        (drawer ? (
          <div className="fixed inset-0 z-40 flex" role="dialog" aria-label="Sidebar">
            <div className="slide-in-left h-full w-[min(86vw,320px)] shadow-pop" style={{ background: 'var(--sidebar)' }}>
              <Sidebar />
            </div>
            <div className="flex-1 bg-black/50" onClick={() => useStore.setState({ drawerOpen: false })} />
          </div>
        ) : (
          <Sidebar />
        ))}
      <main className="relative flex min-w-0 flex-1">
        {!showSidebar && (
          <button
            onClick={() => (drawer ? useStore.setState({ drawerOpen: true }) : (useStore.setState({ sidebarOpen: true }), localStorage.setItem('cruz.sidebar', '1')))}
            className="absolute top-2.5 left-2 z-20 rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg [html.touch_&]:p-2.5"
            title={drawer ? 'Menu' : `Show sidebar (${kbd('⌘B')})`}
            aria-label={drawer ? 'Menu' : 'Show sidebar'}
          >
            {drawer ? <Menu size={18} /> : <PanelLeftOpen size={16} />}
          </button>
        )}
        <div className={`flex min-w-0 flex-1 flex-col ${!showSidebar ? (drawer ? 'pl-10' : 'pl-8') : ''}`}>
          <ErrorBoundary label="This view" full resetKey={view.kind + ((view as any).id ?? '')}>
            {view.kind === 'chat' && <ChatView />}
            {view.kind === 'projects' && <ProjectsList />}
            {view.kind === 'project' && <ProjectPage key={view.id} id={view.id} />}
            {view.kind === 'trash' && <TrashPage />}
            {view.kind === 'models' && <ModelsPage />}
            {view.kind === 'bots' && <BotsPage />}
            {view.kind === 'bot' && <BotPage key={view.id} id={view.id} draft={view.draft} />}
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
          <WifiOff size={13} className="text-warn" /> Reconnecting to the CruzCode engine…
        </div>
      )}
      {modal?.kind === 'settings' && <SettingsModal tab={modal.tab} />}
      {modal?.kind === 'search' && <SearchModal />}
      {modal?.kind === 'shortcuts' && <ShortcutsModal />}
      {modal?.kind === 'package' && <PackageModal />}
      {modal?.kind === 'newProject' && <NewProjectModal />}
      {modal?.kind === 'publish' && <PublishModal />}
      {modal?.kind === 'update' && <UpdateDialog update={modal.update} />}
      {modal?.kind === 'guide' && <GuideModal key={modal.id} id={modal.id} />}
      {modal?.kind === 'appDetails' && <AppDetailsModal />}
      {modal?.kind === 'appIcon' && <AppIconModal />}
      {FEEDBACK_ON && modal?.kind === 'feedback' && <FeedbackModal kind={modal.tab} />}
      {modal?.kind === 'folders' && <FolderPicker prompt={modal.prompt} done={modal.done} />}
      <AutoApproveHost />
      <TiinyHost />
      <InstallHost />
      <AskHost />
      <PreviewLinks />
      <Toasts />
      <Tour />
      <AdminHost />
    </div>
  );
}

function runCommand(cmd: string) {
  if (asking()) return;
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
    case 'tour':
      return startTour();
    case 'help':
      return st.setModal({ kind: 'settings', tab: 'help' });
    case 'about':
      return st.setModal({ kind: 'settings', tab: 'about' });
    case 'stop':
      return stopConversation();
    case 'diagnostics':
      return exportDiagnostics();
    case 'report':
      return FEEDBACK_ON && st.setModal({ kind: 'feedback', tab: 'problem' });
    case 'suggest':
      return FEEDBACK_ON && st.setModal({ kind: 'feedback', tab: 'idea' });
    case 'message':
      return FEEDBACK_ON && st.setModal({ kind: 'feedback', tab: 'message' });
    case 'updates':
      return checkForUpdates();
    case 'toggleSidebar': {
      if (st.drawer) return useStore.setState({ drawerOpen: !st.drawerOpen });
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
      if (st.conv?.mode === 'project') return st.setModal({ kind: 'package' });
      // packaging runs in Code mode: move this chat there first, then open Package
      if (st.conv) return void chatToCode(st.conv.id, false).then((f) => f && useStore.getState().setModal({ kind: 'package' }));
      return st.toast('Packaging works in Code mode: click Code under the message box first.', 'info');
  }
}

function onKey(e: KeyboardEvent) {
  if (asking()) return; // answer that first
  const st = useStore.getState();
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape') {
    // Escape stops the reply only when nothing else used it: a menu or dialog closing, or a text field (the message
    // box stops the reply itself; a rename box or search field just cancels)
    const t = e.target as HTMLElement | null;
    const inField = !!t?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]');
    if (st.live && !st.modal && !e.defaultPrevented && !inField) void stopConversation();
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
