// Talking to the CruzCode engine: a token-protected HTTP API on 127.0.0.1 plus one event stream.

const TOKEN_KEY = 'cruz.token';

function takeToken(): string {
  const u = new URL(location.href);
  const t = u.searchParams.get('token');
  if (t) {
    sessionStorage.setItem(TOKEN_KEY, t);
    u.searchParams.delete('token');
    history.replaceState(null, '', u.pathname + u.search + u.hash); // keep the token out of the address and referrers
    return t;
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? '';
}
export const token = takeToken();

export class ApiError extends Error {
  status: number;
  constructor(msg: string, status: number) {
    super(msg);
    this.status = status;
  }
}

export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'x-cruz-token': token, 'x-cruz-client': '1', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(j.error ?? `${res.status} ${res.statusText}`, res.status);
  return j as T;
}

export function connectEvents(onEvent: (e: any) => void, onStatus: (connected: boolean) => void) {
  let es: EventSource | null = null;
  let retry = 500;
  const open = () => {
    es = new EventSource(`/events?token=${encodeURIComponent(token)}`);
    es.onopen = () => {
      retry = 500;
      onStatus(true);
    };
    es.onmessage = (m) => {
      try {
        onEvent(JSON.parse(m.data));
      } catch (err) {
        console.error(err);
      }
    };
    es.onerror = () => {
      onStatus(false);
      es?.close();
      setTimeout(open, retry);
      retry = Math.min(retry * 2, 5000);
    };
  };
  open();
  return () => es?.close();
}

export const attachmentUrl = (id: string) => `/api/attachment?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`;

export async function fileToBase64(f: Blob): Promise<string> {
  const buf = new Uint8Array(await f.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

export const textToBase64 = (t: string) => fileToBase64(new Blob([t]));

let linksHere = false;
/** In Docker there's no desktop to open links on: the browser showing CruzCode opens them in a new tab. */
export const openLinksInBrowser = (v: boolean) => void (linksHere = v);
/** Open a web link in the default browser (the app window never navigates away). */
export const openUrl = (url: string) => (linksHere ? Promise.resolve(void window.open(url, '_blank', 'noopener,noreferrer')) : api('/api/open', { kind: 'url', target: url }).catch(() => {}));
export const reveal = (target: string) => api('/api/open', { kind: 'reveal', target }).catch(() => {});
export const openPath = (target: string, kind: 'open' | 'terminal' | 'vscode' = 'open') => api('/api/open', { kind, target }).catch(() => {});
