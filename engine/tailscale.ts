// Is Tailscale here, and is it connected? (Settings → Sync.) It is what lets two computers reach each other away from
// home. Only reads its status through its own command-line tool; signing in and settings stay in Tailscale's own app.
// Installing downloads the official installer, checks it is signed by Tailscale, and opens it for the user to go through.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

export type Tailscale = {
  installed: boolean;
  /** connected: ready. signin: installed, nobody signed in. off: turned off or not running. */
  state: 'missing' | 'signin' | 'off' | 'connected';
  address?: string;
  /** the user's other computers on it */
  peers: { name: string; os: string; address: string; online: boolean }[];
  /** CruzCode can fetch and open the installer here; elsewhere there are only instructions */
  canInstall: boolean;
};
export const DOWNLOADS: Record<string, { url: string; file: string }> = {
  darwin: { url: 'https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg', file: 'Tailscale-latest-macos.pkg' },
  win32: { url: 'https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe', file: 'tailscale-setup-latest.exe' },
};

const run = (cmd: string, args: string[], ms = 5000): Promise<{ ok: boolean; out: string }> =>
  new Promise((done) => {
    // TAILSCALE_BE_CLI: on a Mac the app and the tool are one program; this makes sure it never opens the app
    execFile(cmd, args, { timeout: ms, windowsHide: true, maxBuffer: 8 << 20, env: { ...process.env, TAILSCALE_BE_CLI: '1' } }, (e, out, err) => done({ ok: !e, out: `${out ?? ''}${e ? (err ?? '') : ''}` }));
  });

function places(): string[] {
  if (process.env.CRUZ_TAILSCALE !== undefined) return process.env.CRUZ_TAILSCALE ? [process.env.CRUZ_TAILSCALE] : []; // tests
  if (process.platform === 'darwin') return ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale'];
  if (process.platform === 'win32') return [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files'].filter(Boolean).map((d) => path.join(d!, 'Tailscale', 'tailscale.exe'));
  return ['/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale', '/snap/bin/tailscale'];
}

/** What `tailscale status --json` says, in the few words the app needs. */
export function readStatus(j: any): Pick<Tailscale, 'state' | 'address' | 'peers'> {
  const v4 = (n: any): string => (Array.isArray(n?.TailscaleIPs) ? n.TailscaleIPs : []).find((a: any) => /^100\.[\d.]+$/.test(String(a))) ?? '';
  const state = j?.BackendState === 'Running' ? 'connected' : j?.BackendState === 'NeedsLogin' || j?.BackendState === 'NeedsMachineAuth' ? 'signin' : 'off';
  const mine = j?.Self?.UserID;
  const peers = Object.values((j?.Peer ?? {}) as Record<string, any>)
    // the user's own computers: not phones, not shared or service machines
    .filter((p) => v4(p) && p.UserID === mine && !/^(ios|android|tvos)$/i.test(String(p.OS ?? '')))
    .map((p) => ({ name: String(p.HostName ?? '').slice(0, 60) || String(p.DNSName ?? '').split('.')[0], os: String(p.OS ?? '').slice(0, 20), address: v4(p), online: p.Online === true }));
  return { state, address: state === 'connected' ? v4(j?.Self) || undefined : undefined, peers: state === 'connected' ? peers : [] };
}

let last: { at: number; v: Promise<Tailscale> } | null = null;
export function tailscale(fresh = false): Promise<Tailscale> {
  if (!fresh && last && Date.now() - last.at < 8000) return last.v;
  const v = (async (): Promise<Tailscale> => {
    const canInstall = !!DOWNLOADS[process.platform];
    const bin = places().find((p) => fs.existsSync(p));
    if (!bin) return { installed: false, state: 'missing', peers: [], canInstall };
    const r = await run(bin, ['status', '--json']);
    try {
      return { installed: true, canInstall, ...readStatus(JSON.parse(r.out.slice(r.out.indexOf('{')))) };
    } catch {
      return { installed: true, state: 'off', peers: [], canInstall };
    }
  })();
  last = { at: Date.now(), v };
  return v;
}

/** Signed by Tailscale? Asked of the system, so a file that was swapped on the way is never opened. */
async function signed(file: string): Promise<boolean> {
  if (process.platform === 'darwin') {
    const r = await run('/usr/sbin/pkgutil', ['--check-signature', file], 30_000);
    return r.ok && /Developer ID Installer: Tailscale Inc\. \(W5364U7YZB\)/.test(r.out);
  }
  const q = file.replace(/'/g, "''");
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s = Get-AuthenticodeSignature -LiteralPath '${q}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`], 60_000);
  return r.ok && /^\s*Valid\|.*O="?Tailscale Inc/m.test(r.out);
}

/** Fetch the official installer and open it. The user goes through it themselves. */
export async function installTailscale(open: (file: string) => void, say: (pct: number) => void): Promise<void> {
  const d = DOWNLOADS[process.platform];
  if (!d) throw new Error('On this system, install Tailscale with the command shown.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-tailscale-'));
  const file = path.join(dir, d.file);
  try {
    const r = await fetch(d.url, { signal: AbortSignal.timeout(15 * 60_000) });
    if (!r.ok || !r.body) throw new Error(`Tailscale’s download page answered with an error (${r.status}).`);
    const total = Number(r.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(file, { mode: 0o600 });
    let n = 0;
    for await (const c of r.body as any) {
      n += c.length;
      if (n > 600_000_000) throw new Error('The download is larger than it should be, so it was stopped.');
      if (!out.write(c)) await new Promise((ok) => out.once('drain', () => ok(null)));
      if (total) say(Math.min(99, Math.round((n / total) * 100)));
    }
    await new Promise<void>((ok, no) => out.end((e?: Error | null) => (e ? no(e) : ok())));
    if (!(await signed(file))) throw new Error('The downloaded installer isn’t signed by Tailscale, so it wasn’t opened. Use the download page instead.');
  } catch (e: any) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e?.name === 'TimeoutError' ? new Error('The download took too long. Try again, or use the download page.') : e?.message === 'fetch failed' ? new Error('Tailscale’s download page couldn’t be reached. Check your internet connection.') : e;
  }
  if (process.platform !== 'win32') return open(file);
  const w = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${file.replace(/'/g, "''")}' -ErrorAction Stop`], 5 * 60_000);
  if (!w.ok) throw new Error('The installer didn’t start. If Windows asked for permission, choose Yes, or use the download page.');
}
