// The Bots screens: making one from a description, importing, starting a chat, a schedule, and Telegram's two steps.
import { beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useStore } from '../src/store';

const calls: { url: string; body: any }[] = [];
let answer: (url: string, body: any) => any = () => ({});
vi.mock('../src/api', async (orig) => ({ ...(await orig<any>()), api: vi.fn(async (url: string, body: any) => (calls.push({ url, body }), answer(url, body))) }));
const { BotsPage, BotPage } = await import('../src/components/Bots');
const { ChatView } = await import('../src/components/ChatView');

const bot = (o: any = {}) => ({ id: 'b1', name: 'Pirate', icon: 'bot', color: 'clay', description: 'Talks like one', instructions: 'Arr.', greeting: 'Ahoy!', starters: ['Tell a tale'], webSearch: false, artifacts: false, skills: [], knowledge: [], schedules: [], createdAt: 1, updatedAt: 1, ...o });
const state = (bots: any[]) => ({ profiles: [{ name: 'P', type: 'ollama', label: 'Mine', url: '', model: 'm', hasKey: false }], activeProfile: 'P', conn: { P: { ok: true, models: [{ id: 'm' }], checking: false, error: '', baseUrl: '', checkedAt: 0 } }, conversations: [], projects: [], bots, defaults: {} }) as any;
beforeEach(() => {
  cleanup();
  calls.length = 0;
  answer = (url) => (url === '/api/skills' ? { skills: [] } : {});
  useStore.setState({ server: state([bot()]), view: { kind: 'bots' }, remote: false, conv: null, convId: null });
});

test('describing a bot opens a filled-in form, and nothing is saved until you save', async () => {
  const draft = { bot: bot({ id: undefined, name: 'Chef', instructions: '<b>Cook</b>' }), from: 'your description', notes: [] };
  answer = (url) => (url === '/api/bots/draft' ? { draft } : url === '/api/bots' ? { bot: bot({ id: 'b2', name: 'Chef' }) } : { skills: [] });
  render(<BotsPage />);
  fireEvent.change(screen.getByLabelText('What should your bot do?'), { target: { value: 'plan dinners' } });
  fireEvent.click(screen.getByText('Set it up for me'));
  await waitFor(() => expect(useStore.getState().view).toMatchObject({ kind: 'bot', id: 'new' }));
  expect(calls.some((c) => c.url === '/api/bots')).toBe(false);
  cleanup();
  render(<BotPage id="new" draft={draft as any} />);
  expect((screen.getByLabelText('Instructions') as HTMLTextAreaElement).value).toBe('<b>Cook</b>');
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.find((c) => c.url === '/api/bots')?.body.name).toBe('Chef'));
});

test('an imported bot says who may have written it', () => {
  render(<BotPage id="new" draft={{ bot: bot(), from: 'a character card', notes: ['Its tools were left out.'] } as any} />);
  screen.getByText(/Someone else may have written it/);
  screen.getByText('Its tools were left out.');
});

test('Chat starts a chat with the bot: its opening line, its examples, no Code switch', async () => {
  render(<BotsPage />);
  fireEvent.click(screen.getByText('Chat'));
  expect(useStore.getState().draft.botId).toBe('b1');
  cleanup();
  render(<ChatView />);
  screen.getByText('Ahoy!');
  screen.getByText('Tell a tale');
  expect(screen.queryByText('Code')).toBeNull();
  answer = (url) => (url === '/api/send' ? { conv: 'c1' } : { conv: { id: 'c1', title: 'hello', mode: 'chat', botId: 'b1', nodes: {}, current: null }, contextPct: 0 });
  const box = screen.getByPlaceholderText('Message Pirate…');
  fireEvent.change(box, { target: { value: 'hello' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(calls.find((c) => c.url === '/api/send')?.body).toMatchObject({ text: 'hello', botId: 'b1', mode: 'chat' }));
});

test('a schedule is saved with its time, and warns when it needs the web', async () => {
  render(<BotPage id="b1" />);
  fireEvent.click(screen.getByText('Add'));
  fireEvent.change(screen.getByLabelText('What should it do each time?'), { target: { value: 'today’s news' } });
  screen.getByText(/web search is off for this bot/);
  fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'week' } });
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('Time'), { target: { value: '09:15' } });
  fireEvent.click(screen.getAllByText('Save').at(-1)!);
  await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/b1/schedule')?.body).toMatchObject({ prompt: 'today’s news', when: { every: 'week', time: '09:15', day: 5 }, on: true }));
});

test('Telegram needs the note accepted, then a yes from you', async () => {
  const { unmount } = render(<BotPage id="b1" />);
  fireEvent.click(screen.getByText('Connect'));
  const connect = () => screen.getAllByText('Connect').at(-1)!.closest('button')!;
  fireEvent.change(screen.getByLabelText('Token'), { target: { value: '123456:abc' } });
  expect(connect().disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(connect().disabled).toBe(false);
  unmount();
  useStore.setState({ server: state([bot({ telegram: { username: 'x_bot', on: true, status: { state: 'waiting', claim: { id: 42, name: 'Sam' } } } })]) });
  render(<BotPage id="b1" />);
  screen.getByText(/Is this you/);
  fireEvent.click(screen.getByText('Yes, that’s me'));
  await waitFor(() => expect(calls.find((c) => c.url === '/api/bots/b1/telegram-confirm')?.body).toEqual({ id: 42, yes: true }));
});

test('a paired phone can chat with bots but not change them', () => {
  useStore.setState({ remote: true });
  render(<BotsPage />);
  expect(screen.queryByText('New bot')).toBeNull();
  expect(screen.queryByText('Import')).toBeNull();
  screen.getByText('Chat');
});
