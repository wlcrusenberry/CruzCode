// Model requests on node:http instead of the built-in fetch. The built-in fetch abandons a response that sends
// nothing for 5 minutes ("Body Timeout Error") and waits at most 5 minutes for headers; a local model loading,
// or reading a long prompt on modest hardware, easily takes longer. Here there's no idle limit: a request ends
// when the reply does, or when its AbortSignal fires (Stop, or a caller's own timeout).
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

const NATIVE_FETCH = globalThis.fetch;

export function longFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}): Promise<Response> {
  // a replaced fetch (tests, wrappers) is honored
  if (globalThis.fetch !== NATIVE_FETCH) return globalThis.fetch(url, init as RequestInit);
  return new Promise((resolve, reject) => {
    const sig = init.signal;
    const abortErr = () => sig?.reason ?? new DOMException('This operation was aborted', 'AbortError');
    if (sig?.aborted) return reject(abortErr());
    let u: URL;
    try {
      u = new URL(url);
    } catch (e) {
      return reject(e);
    }
    const mod = u.protocol === 'https:' ? https : http;
    const headers: Record<string, string | number> = { ...(init.headers ?? {}) };
    if (init.body !== undefined) headers['content-length'] = Buffer.byteLength(init.body);
    const req = mod.request(u, { method: init.method ?? 'GET', headers }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) for (const x of [v].flat()) h.append(k, String(x));
      const status = res.statusCode ?? 502;
      const empty = status === 204 || status === 304 || init.method === 'HEAD';
      if (empty) res.resume();
      resolve(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream), { status, statusText: res.statusMessage, headers: h }));
    });
    const onAbort = () => req.destroy(abortErr());
    sig?.addEventListener('abort', onAbort, { once: true });
    req.on('close', () => sig?.removeEventListener('abort', onAbort));
    // the same shape as fetch's network errors, so friendly() explains them the same way
    req.on('error', (e: any) => reject(e?.name === 'AbortError' || e?.name === 'TimeoutError' ? e : Object.assign(new TypeError('fetch failed'), { cause: e })));
    req.setNoDelay(true);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}
