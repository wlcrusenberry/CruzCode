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
  /** the engine's whole answer, for errors that carry a code */
  data: any;
  constructor(msg: string, status: number, data?: any) {
    super(msg);
    this.status = status;
    this.data = data;
  }
}

/** The key of this window's admin mode (Admin.tsx), sent along so the engine lets it past the admin's locks. */
let adminKey = '';
export const setAdminKey = (k: string) => void (adminKey = k);

export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'x-cruz-token': token, 'x-cruz-client': '1', ...(adminKey ? { 'x-cruz-admin': adminKey } : {}), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(j.error ?? `${res.status} ${res.statusText}`, res.status, j);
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

// a phone or tablet (or Docker's browser) opens links and keeps files itself: the computer's desktop isn't in front of it
const here = () => typeof location !== 'undefined' && !['127.0.0.1', 'localhost', ''].includes(location.hostname);
let linksHere = false;
/** In Docker there's no desktop to open links on: the browser showing CruzCode opens them in a new tab. */
export const openLinksInBrowser = (v: boolean) => void (linksHere = v);
let say = (_text: string, _kind: 'ok' | 'err') => {};
/** Where the results of these are shown (the store's toasts). */
export const onSay = (fn: typeof say) => void (say = fn);
const open = (body: { kind: string; target: string }) =>
  api('/api/open', body).then(
    () => true,
    (e) => (say(e.message, 'err'), false),
  );
/** Open a web link in the default browser (the app window never navigates away). False if that didn't work. */
export async function openUrl(url: string): Promise<boolean> {
  if (!linksHere && !here()) return open({ kind: 'url', target: url });
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}
export const reveal = (target: string) => open({ kind: 'reveal', target });
export const openPath = (target: string, kind: 'open' | 'terminal' | 'vscode' = 'open') => open({ kind, target });
/** Save something made here as a file: a Save dialog on the computer, a download on a phone. */
export async function saveFile(name: string, base64: string) {
  if (linksHere || here()) {
    const url = URL.createObjectURL(await (await fetch(`data:application/octet-stream;base64,${base64}`)).blob());
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  try {
    const r = await api('/api/save-file', { name, base64 });
    if (r.path) say(`Saved ${r.path}`, 'ok');
  } catch (e: any) {
    say(e.message, 'err');
  }
}
