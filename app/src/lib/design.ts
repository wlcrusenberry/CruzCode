// The window's half of the design check: opens the app unseen at each size, lets the page script measure it, and hands
// the answer to the engine. No browser needed: it's the same preview, in frames nobody sees.
import { api } from '../api';
import { useStore } from '../store';

const SIZE: Record<string, [number, number]> = { phone: [390, 844], tablet: [820, 1100], computer: [1280, 860] };

let seq = 0;
/** One size: resolves with what the page reported, or an error after a while. */
function measureAt(port: number, size: string): Promise<any> {
  return new Promise((resolve) => {
    const [w, h] = SIZE[size] ?? SIZE.computer;
    const origin = `http://127.0.0.1:${port}`;
    const id = `m${++seq}`;
    const f = document.createElement('iframe');
    f.title = 'Design check';
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    // on screen but see-through: browsers slow down pages that are off screen
    f.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:${h}px;opacity:0;pointer-events:none;z-index:-1;border:0`;
    const done = (r: any) => {
      clearTimeout(timer);
      window.removeEventListener('message', on);
      f.remove();
      resolve(r);
    };
    const on = (e: MessageEvent) => {
      if (e.origin !== origin || e.source !== f.contentWindow) return;
      if (e.data?.cruzPreview && e.data.kind === 'loaded') f.contentWindow?.postMessage({ cruzDesign: true, kind: 'measure', size, id }, origin);
      if (e.data?.cruzDesign && e.data.kind === 'measured' && e.data.data?.id === id) done(e.data.data);
    };
    const timer = setTimeout(() => done({ size, error: 'no answer' }), 15_000);
    window.addEventListener('message', on);
    f.src = `${origin}/`;
    document.body.append(f);
  });
}

/** The engine asked for a look at an app, whichever chat is on screen. */
export async function measureApp(e: { conv: string; id: number; port: number; sizes: string[] }) {
  const { remote, server } = useStore.getState();
  if (remote || server?.docker || !e.port) return; // the preview is only on the computer itself
  const answer = (pages: any) => api(`/api/app/${e.conv}/measured`, { id: e.id, pages }).catch(() => {});
  void answer('started');
  const pages = await Promise.all(e.sizes.map((s) => measureAt(e.port, s)));
  await answer(pages);
}
