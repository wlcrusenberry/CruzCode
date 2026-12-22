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
      const ps = `$s='[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; $k=Add-Type -MemberDefinition $s -Name K -Namespace W -PassThru; $k::SetThreadExecutionState([uint32]'0x80000001') | Out-Null; while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 10 }`;
      return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true });
    }
    return spawn('systemd-inhibit', ['--what=sleep', '--why=CruzCode is working', 'sh', '-c', `while kill -0 ${process.pid} 2>/dev/null; do sleep 10; done`], { stdio: 'ignore' });
  } catch {
    return null;
  }
}

/** Hold the computer awake until the returned function is called. Nested holds share one keeper. */
export function keepAwake(): () => void {
  holders++;
  if (!proc) {
    const p = (proc = start());
    const gone = () => void (proc === p && (proc = null)); // a late word from an old keeper isn't about the new one
    p?.on('error', gone); // no such program here: carry on without it
    p?.on('exit', gone);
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

process.on('exit', () => proc?.kill());

/** Whether something is holding the computer awake right now (for tests and the status line). */
export const awakeHeld = () => holders > 0;
