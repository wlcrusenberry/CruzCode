// Pictures of the app being built, for a model that can see. Uses the Chrome, Edge, Brave or Chromium already on this
// computer, unseen, with an empty profile of its own that is deleted afterwards. It only opens the preview's address.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { IS_WIN, killTree } from './platform.ts';

export function findBrowser(): string | null {
  const env = process.env;
  const list =
    process.platform === 'darwin'
      ? ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].flatMap((n) => ['/Applications', path.join(os.homedir(), 'Applications')].map((d) => path.join(d, `${n}.app`, 'Contents', 'MacOS', n)))
      : IS_WIN
        ? [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean).flatMap((d) => ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'].map((p) => path.join(d!, p)))
        : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'].flatMap((n) => ['/usr/bin', '/usr/local/bin', '/snap/bin'].map((d) => path.join(d, n)));
  return list.find((p) => fs.existsSync(p)) ?? null;
}

/** PNG pictures of a page at the given widths. */
export async function takePictures(url: string, sizes: [number, number][]): Promise<Buffer[]> {
  const bin = findBrowser();
  if (!bin) throw new Error('This needs Chrome, Edge or Brave on this computer to take pictures of the app. Install one of them and try again.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-pictures-'));
  const p = spawn(bin, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--disable-sync', '--disable-background-networking', '--mute-audio', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: !IS_WIN, windowsHide: true });
  const gone = new Promise<void>((r) => p.once('exit', () => r()));
  let sock: WebSocket | undefined;
  try {
    const address = await new Promise<string>((ok, no) => {
      let s = '';
      const late = setTimeout(() => no(new Error('The browser took too long to start.')), 20_000);
      p.once('error', no);
      p.once('exit', () => no(new Error('The browser closed before it could take a picture.')));
      p.stderr!.on('data', (d) => {
        s += d;
        const m = /ws:\/\/127\.0\.0\.1:\S+/.exec(s);
        if (m) clearTimeout(late), ok(m[0]);
      });
    });
    const ws = (sock = new WebSocket(address));
    await new Promise<void>((ok, no) => ((ws.onopen = () => ok()), (ws.onerror = () => no(new Error('The browser didn’t answer.')))));
    let id = 0;
    const calls = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      const c = calls.get(m.id);
      if (!c) return;
      calls.delete(m.id);
      if (m.error) c.no(new Error(m.error.message));
      else c.ok(m.result);
    };
    const send = (method: string, params: any = {}, sessionId?: string): Promise<any> =>
      new Promise((ok, no) => {
        const n = ++id;
        const late = setTimeout(() => (calls.delete(n), no(new Error('The browser stopped answering.'))), 20_000);
        calls.set(n, { ok: (v) => (clearTimeout(late), ok(v)), no: (x) => (clearTimeout(late), no(x)) });
        ws.send(JSON.stringify({ id: n, method, params, sessionId }));
      });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const out: Buffer[] = [];
    for (const [width, height] of sizes) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
      await send('Page.navigate', { url }, sessionId);
      let tall = height;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const r = await send('Runtime.evaluate', { expression: `document.readyState==='complete'&&document.body.innerText.trim()?document.documentElement.scrollHeight:0`, returnByValue: true }, sessionId).catch(() => null);
        if (!r?.result?.value) continue;
        await new Promise((ok) => setTimeout(ok, 700));
        tall = Math.min(Math.max(height, r.result.value), 2400);
        break;
      }
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: tall, scale: 1 } }, sessionId);
      out.push(Buffer.from(shot.data, 'base64'));
    }
    return out;
  } finally {
    sock?.close();
    killTree(p, 'SIGKILL');
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
