// A fake engine for interface tests: every /api call is recorded and answered from `replies`.
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// Node 26's own localStorage global (off without --localstorage-file) shadows jsdom's: use in-memory storage
class MemoryStorage {
  m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}
vi.stubGlobal('localStorage', new MemoryStorage());
vi.stubGlobal('sessionStorage', new MemoryStorage());

export const calls: { path: string; body: any }[] = [];
export const replies: Record<string, any> = {};

vi.stubGlobal('fetch', async (input: any, init?: any) => {
  const url = String(input);
  const p = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  const body = init?.body ? JSON.parse(init.body) : undefined;
  calls.push({ path: p, body });
  const r = replies[p] ?? {};
  return new Response(JSON.stringify(r), { status: r.__status ?? 200, headers: { 'content-type': 'application/json' } });
});
// no live event stream in tests
vi.stubGlobal(
  'EventSource',
  class {
    close() {}
    addEventListener() {}
    onmessage = null;
    onerror = null;
    onopen = null;
  },
);
if (!('matchMedia' in window)) (window as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
(globalThis as any).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= function () {};

afterEach(() => {
  cleanup();
  calls.length = 0;
  for (const k of Object.keys(replies)) delete replies[k];
});
