// Settings → GitHub: is Git there, is the GitHub CLI there and signed in, and a button to install what's missing.
// Installing opens a Terminal (Mac) or PowerShell (Windows) window with the steps; this keeps checking until done.
import { useEffect, useRef, useState } from 'react';
import { Check, Download, LogIn, RefreshCw, TerminalSquare } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { Button, Spinner } from './ui';

export type ToolsInfo = { git: boolean; ghInstalled?: boolean; ghCli: boolean; platform?: string };
type Tool = 'git' | 'gh' | 'gh-login';

const POLL_MS = 3000;
const GIVE_UP_MS = 20 * 60_000;

/** True once what the user set out to do is done. */
export const toolDone = (tool: Tool, i: ToolsInfo): boolean => (tool === 'git' ? i.git : tool === 'gh' ? !!i.ghInstalled && i.ghCli : i.ghCli);

export function GitTools({ info, reload }: { info: ToolsInfo; reload: () => Promise<ToolsInfo | undefined> }) {
  const toast = useStore((s) => s.toast);
  const [waiting, setWaiting] = useState<{ tool: Tool; since: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const win = info.platform === 'win32';
  const term = win ? 'PowerShell' : 'Terminal';

  // while an install runs in the terminal, check every few seconds until the tool shows up
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const t = setInterval(async () => {
      if (stop) return;
      if (Date.now() - waiting.since > GIVE_UP_MS) return setWaiting(null);
      const i = await reloadRef.current().catch(() => undefined);
      if (!stop && i && toolDone(waiting.tool, i)) {
        setWaiting(null);
        toast(waiting.tool === 'git' ? 'Git is installed' : waiting.tool === 'gh' ? 'The GitHub CLI is installed and signed in' : 'Signed in to GitHub', 'ok');
      }
    }, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [waiting]);

  const install = async (tool: Tool) => {
    try {
      await api('/api/github/install', { tool });
      setWaiting({ tool, since: Date.now() });
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };
  const checkNow = async () => {
    setChecking(true);
    const i = await reload().catch(() => undefined);
    setChecking(false);
    if (i && waiting && toolDone(waiting.tool, i)) setWaiting(null);
  };

  const row = (label: string, ok: boolean, detail: string, action?: { tool: Tool; label: string; icon: any }) => (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className={ok ? 'text-ok' : 'text-warn'} aria-hidden>
        {ok ? <Check size={16} /> : <span className="inline-block h-2.5 w-2.5 rounded-full bg-warn" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium">{label}</div>
        <div className="text-[12px] text-muted">{detail}</div>
      </div>
      {action && (
        <Button size="sm" variant={ok ? 'outline' : 'primary'} disabled={!!waiting} onClick={() => install(action.tool)}>
          {waiting?.tool === action.tool ? <Spinner /> : <action.icon size={14} />} {action.label}
        </Button>
      )}
    </div>
  );

  const ghDetail = info.ghCli ? 'Installed and signed in.' : info.ghInstalled ? 'Installed, not signed in yet.' : 'Not installed. Optional: it lets Cruz-Vibe use your GitHub sign-in instead of a token.';
  return (
    <div className="rounded-xl border border-line" aria-label="Git tools">
      <div className="divide-y divide-line">
        {row('Git', info.git, info.git ? 'Installed.' : `Not installed. Cruz-Vibe needs it for commits, push and pull.`, info.git ? undefined : { tool: 'git', label: 'Install Git', icon: Download })}
        {row(
          'GitHub CLI (gh)',
          info.ghCli,
          ghDetail,
          info.ghCli ? undefined : info.ghInstalled ? { tool: 'gh-login', label: 'Sign in', icon: LogIn } : { tool: 'gh', label: 'Install GitHub CLI', icon: Download },
        )}
      </div>
      {waiting && (
        <div className="flex items-start gap-3 border-t border-line bg-accent/5 px-4 py-3 text-[12.5px]" role="status">
          <TerminalSquare size={16} className="mt-0.5 shrink-0 text-accent" />
          <div className="flex-1">
            {waiting.tool === 'git' && !win
              ? 'A Terminal window opened, and macOS will offer to install the Command Line Developer Tools. Click Install there.'
              : `A ${term} window opened with the steps. Follow it there${waiting.tool === 'git' ? '' : ': it ends by signing you in to GitHub in your browser'}.`}{' '}
            Cruz-Vibe checks again every few seconds and updates this page when it's done.
          </div>
          <div className="flex shrink-0 gap-1.5">
            <Button size="sm" variant="outline" disabled={checking} onClick={checkNow}>
              {checking ? <Spinner /> : <RefreshCw size={13} />} Check now
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setWaiting(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
