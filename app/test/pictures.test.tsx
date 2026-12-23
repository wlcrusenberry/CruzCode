// A picture in a reply: shown, opened full size, saved; and image models in the model menu.
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PictureCard } from '../src/components/Message';
import { AutoOffNote, ModelPicker } from '../src/components/Composer';
import { useStore } from '../src/store';

const calls: { url: string; body?: any }[] = [];
vi.stubGlobal('fetch', async (url: any, init?: any) => {
  calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : undefined });
  if (String(url).startsWith('/api/attachment')) return new Response('PNG', { status: 200 });
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
});
afterEach(() => (cleanup(), calls.splice(0)));

const b: any = { t: 'picture', att: { id: 'a1', name: 'a-red-boat.png', mime: 'image/png', size: 3 }, prompt: 'a red boat <b>', size: '1024x1024' };
test('a picture shows, opens full size, and saves under its name', async () => {
  render(<PictureCard b={b} />);
  expect(screen.getByAltText('a red boat <b>').getAttribute('src')).toContain('/api/attachment?id=a1');
  fireEvent.click(screen.getByTitle('Show full size'));
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByText('Save picture'));
  await waitFor(() => expect(calls.find((c) => c.url.includes('/api/save-file'))?.body).toEqual({ name: 'a-red-boat.png', base64: btoa('PNG') }));
});
test('a picture that is gone says so', () => {
  render(<PictureCard b={b} />);
  fireEvent.error(screen.getByAltText('a red boat <b>'));
  expect(screen.getByText(/no longer on this computer/)).toBeTruthy();
});
test('the model menu offers image models in a chat only, and never makes one the default', async () => {
  const models = [{ id: 'x/talk', chat: true, loaded: true }, { id: 'x/paint', chat: false, type: 'Text-to-Image', edits: true, loaded: true }, { id: 'x/film', chat: false, type: 'Text-to-Video', loaded: true }];
  const server: any = { profiles: [{ name: 'T', type: 'tiiny', label: 'Tiiny', model: 'auto', url: '' }], activeProfile: 'T', conn: { T: { ok: true, error: '', checking: false, models } }, modelChecks: {} };
  const draft: any = { mode: 'chat', folder: null, projectId: null, webSearch: false };
  useStore.setState({ server, draft });
  const { unmount } = render(<ModelPicker conv={null} />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.queryByText('x/film')).toBeNull();
  fireEvent.click(screen.getByText('x/paint'));
  expect(useStore.getState().draft.model).toBe('x/paint');
  expect(calls.some((c) => c.url.includes('/api/config'))).toBe(false);
  unmount();
  useStore.setState({ draft: { ...draft, mode: 'project' } });
  render(<ModelPicker conv={null} />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.queryByText('x/paint')).toBeNull();
});

test('picking a model is for that chat: Auto stays on for new ones until its switch says otherwise', async () => {
  const models = [{ id: 'x/talk', chat: true }];
  const server: any = { autoRoute: true, profiles: [{ name: 'T', type: 'ollama', label: 'Ollama', model: 'x/talk', url: '' }], activeProfile: 'T', conn: { T: { ok: true, error: '', checking: false, models } }, modelChecks: {} };
  useStore.setState({ server, conv: null, draft: { mode: 'chat', folder: null, projectId: null, webSearch: false } } as any);
  calls.length = 0;
  const config = () => calls.filter((c) => c.url.includes('/api/config')).map((c: any) => (typeof c.body === 'string' ? JSON.parse(c.body) : c.body));
  const r = render(<ModelPicker conv={null} />);
  fireEvent.click(screen.getByRole('button'));
  fireEvent.click(screen.getByText('x/talk'));
  expect(useStore.getState().draft.model).toBe('x/talk');
  expect(config()).toEqual([]);
  fireEvent.click(screen.getByRole('button'));
  fireEvent.click(screen.getByRole('switch', { name: 'Use Auto for new chats' }));
  expect(config()).toEqual([{ autoRoute: false }]);
  r.unmount();
  localStorage.clear();
  useStore.setState({ server: { ...server, autoRoute: false } });
  render(<AutoOffNote conv={null} />);
  fireEvent.click(screen.getByText('Turn on Auto'));
  expect(config().at(-1)).toEqual({ autoRoute: true });
  fireEvent.click(screen.getByText('Keep it off'));
  expect(screen.queryByText('Turn on Auto')).toBeNull();
});
