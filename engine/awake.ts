// Keeps the computer from going to sleep while Auto-approve runs work unattended (the screen may still turn off).
// macOS: caffeinate. Windows: a hidden PowerShell holding SetThreadExecutionState. Linux: systemd-inhibit if present.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

let holders = 0;
let proc: ChildProcess | null = null;

function start(): ChildProcess | null {
  try {
    if (process.platform === 'darwin') return spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
    if (process.platform === 'win32') {
      // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, held as long as this process lives
      const ps = `$s='[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; $k=Add-Type -MemberDefinition $s -Name K -Namespace W -PassThru; $k::SetThreadExecutionState([uint32]'0x80000001') | Out-Null; while ($true) { Start-Sleep -Seconds 3600 }`;
      return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true });
    }
    return spawn('systemd-inhibit', ['--what=sleep', '--why=Cruz-Vibe is working', 'sleep', 'infinity'], { stdio: 'ignore' });
  } catch {
    return null;
  }
}

/** Hold the computer awake until the returned function is called. Nested holds share one keeper. */
export function keepAwake(): () => void {
  holders++;
  if (!proc) {
    proc = start();
    proc?.on('error', () => (proc = null)); // no such program here: carry on without it
    proc?.on('exit', () => (proc = null));
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders = Math.max(0, holders - 1);
    if (!holders && proc) {
      proc.kill();
      proc = null;
    }
  };
}

/** Whether something is holding the computer awake right now (for tests and the status line). */
export const awakeHeld = () => holders > 0;
