// Settings → Sync: pairing, the first-sync preview, Sync now, and the notice that has to be agreed to before automatic sync.
import { beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const calls: [string, any][] = [];
let answers: Record<string, (b: any) => any> = {};
const opened: string[] = [];
vi.mock('../src/api', async (orig) => ({
  ...(await orig<any>()),
  openUrl: async (u: string) => void opened.push(u),
  api: async (p: string, b?: any) => {
    if (b !== undefined) calls.push([p, b]);
    const r = answers[p]?.(b);
    if (r instanceof Error) throw r;
    return r ?? {};
  },
}));
import { ApiError } from '../src/api';
import { SyncButton, SyncSettings } from '../src/components/Sync';
import { AskHost } from '../src/components/Ask';
import { syncEvent, useSync } from '../src/lib/sync';

const pair = (more: any = {}) => ({ id: 'AAAAAAAAAAAA', name: 'Desktop', version: '0.1.10', addresses: ['100.1.1.1'], created: 1, auto: false, ...more });
const last = { at: Date.now(), ms: 2300, got: 3, sent: 1, merged: 0, removedHere: 0, removedThere: 0, files: 2, bytes: 5000, skipped: [], by: 'here' };
const info = (more: any = {}) => ({
  unavailable: '', name: 'MacBook', version: '0.1.10', appName: 'CruzCode', notice: 1, error: '', port: 47831, addresses: ['192.168.1.5'], offer: null,
  tailscale: { installed: false, state: 'missing', peers: [], canInstall: true }, platform: 'darwin', installing: null, pairs: [], kept: [], progress: null,
  here: { chats: 12, projects: 3, bots: 1, files: 4, bytes: 9_000_000 }, ...more,
});
const look = { name: 'Desktop', first: true, get: 5, put: 2, merge: 0, dropHere: 0, dropThere: 0, chatsHere: 2, chatsThere: 5, skipped: [], bytes: 20_000_000, speed: 4_000_000, seconds: 6, many: 0 };
const show = (i: any) => {
  answers = { '/api/sync': () => i, '/api/sync/preview': () => look, '/api/sync/now': () => ({ result: last }), ...answers };
  render(
    <>
      <SyncSettings />
      <AskHost />
    </>,
  );
};
beforeEach(() => {
  cleanup();
  calls.length = opened.length = 0;
  answers = {};
  useSync.setState({ info: null, progress: null });
});
const called = (p: string) => calls.filter((c) => c[0] === p).map((c) => c[1]);

test('Tailscale missing: offers to install it, only after asking, with instructions and links', async () => {
  show(info());
  fireEvent.click(await screen.findByRole('button', { name: /Install Tailscale/ }));
  expect(called('/api/sync/tailscale/install')).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Download and open' }));
  await waitFor(() => expect(called('/api/sync/tailscale/install')).toHaveLength(1));
  expect(screen.getByText(/isn’t installed on this computer/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Download page/ }));
  fireEvent.click(screen.getByRole('button', { name: /^Windows/ }));
  expect(opened).toEqual(['https://tailscale.com/download', 'https://tailscale.com/kb/1022/install-windows']);
});
test('Tailscale on Linux gives the commands instead of a button; connected folds the steps away', async () => {
  show(info({ platform: 'linux', tailscale: { installed: false, state: 'missing', peers: [], canInstall: false } }));
  await screen.findByText(/install\.sh/);
  expect(screen.queryByRole('button', { name: /Install Tailscale/ })).toBeNull();
  cleanup();
  answers = {};
  useSync.setState({ info: null });
  show(info({ tailscale: { installed: true, state: 'connected', address: '100.9.9.9', peers: [{ name: 'D', os: 'windows', address: '100.1.1.1', online: true }], canInstall: true } }));
  await screen.findByText(/Tailscale is connected \(100\.9\.9\.9\)/);
});
test('pairing: showing a code, and joining with one', async () => {
  answers['/api/sync/offer'] = () => info({ offer: { code: 'ABCD-EFGH-JKMN-PQRS', expires: Date.now() + 600_000 } });
  answers['/api/sync/join'] = () => ({ ...info({ pairs: [pair()] }), paired: 'AAAAAAAAAAAA' });
  show(info());
  fireEvent.click(await screen.findByRole('button', { name: 'Show a code' }));
  await screen.findByText('ABCD-EFGH-JKMN-PQRS');
  fireEvent.change(screen.getByLabelText('Code from the other computer'), { target: { value: 'WXYZ-2222-3333-4444' } });
  fireEvent.click(screen.getByRole('button', { name: 'Pair' }));
  await screen.findByText('Desktop');
  expect(called('/api/sync/join')).toEqual([{ code: 'WXYZ-2222-3333-4444', address: '' }]);
});
test('the first sync shows what will happen before anything does', async () => {
  show(info({ pairs: [pair()] }));
  fireEvent.click(await screen.findByRole('button', { name: /Sync now/ }));
  await screen.findByText(/First sync with Desktop/);
  expect(screen.getByText(/2 chats will go to Desktop, and 5 will come here/)).toBeTruthy();
  expect(called('/api/sync/now')).toEqual([]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Sync now' }).at(-1)!);
  await waitFor(() => expect(called('/api/sync/now')).toEqual([{ pair: 'AAAAAAAAAAAA', okDeletes: false }]));
});
test('automatic sync turns on only after the box is ticked', async () => {
  answers['/api/sync/auto'] = () => info({ pairs: [pair({ last, auto: true })] });
  show(info({ pairs: [pair({ last })] }));
  const toggle = await screen.findByRole('switch', { name: /Sync automatically/ });
  fireEvent.click(toggle);
  await screen.findByText('Turn on automatic sync?');
  await screen.findByText(/would move about/);
  for (const t of ['What is copied', 'How much, and how long', 'Your internet data', 'Deleting and changing', 'It isn’t a backup']) expect(screen.getByText(t)).toBeTruthy();
  const on = screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement;
  expect(on.disabled).toBe(true);
  fireEvent.click(on);
  expect(called('/api/sync/auto')).toEqual([]);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(on);
  await waitFor(() => expect(called('/api/sync/auto')).toEqual([{ pair: 'AAAAAAAAAAAA', on: true, agreed: 1 }]));
  await waitFor(() => expect(screen.getByRole('switch', { name: /Sync automatically/ }).getAttribute('aria-checked')).toBe('true'));
});
test('cancelling the notice leaves automatic sync off', async () => {
  show(info({ pairs: [pair({ last })] }));
  fireEvent.click(await screen.findByRole('switch', { name: /Sync automatically/ }));
  await screen.findByText('Turn on automatic sync?');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(called('/api/sync/auto')).toEqual([]);
});
test('many deletions are asked about, and only then synced', async () => {
  answers['/api/sync/now'] = (b) => (b.okDeletes ? { result: last } : new ApiError('14 chats were deleted.', 409, { code: 'deletes' }));
  show(info({ pairs: [pair({ last })] }));
  fireEvent.click(await screen.findByRole('button', { name: /Sync now/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Sync and move them' }));
  await waitFor(() => expect(called('/api/sync/now').map((b) => b.okDeletes)).toEqual([false, true]));
});
test('the sidebar button: only with a paired computer; shows progress', async () => {
  const { container } = render(<SyncButton />);
  expect(container.textContent).toBe('');
  useSync.setState({ info: info({ pairs: [pair({ last })] }) as any });
  answers['/api/sync/now'] = () => ({ result: last });
  fireEvent.click(await screen.findByRole('button', { name: /Sync with Desktop/ }));
  await waitFor(() => expect(called('/api/sync/now')).toHaveLength(1));
  expect(syncEvent({ type: 'sync_progress', progress: { pair: 'AAAAAAAAAAAA', phase: 'items', done: 2, total: 9, bytes: 0, totalBytes: 0, by: 'here' } })).toBe(true);
  await screen.findByText('Chats and projects: 2 of 9');
});
