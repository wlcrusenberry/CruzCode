// The Models page, its questions, the suggestion above the message box and Test connection.
import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ModelsPage } from '../src/components/Models';
import { LoadModelButton, TiinyConnect, TiinyHint } from '../src/components/TiinyHint';
import { TiinyHost, tiinyEvent, useTiiny } from '../src/lib/tiiny';
import { useStore } from '../src/store';
import { parseCatalog, parseDevice, parseRunning } from '@engine/tiinyview.ts';
import { calls, replies } from './setup';

const GB = 1024 ** 3;
const tick = (ms = 20) => act(() => new Promise((r) => setTimeout(r, ms)));
const store = parseCatalog([
  { model_id: 'q/chat-30b', name: 'Chat 30B', type: 'Text Generation', params: '30B', desc: 'Everyday <img src=x onerror=alert(1)> questions', npu_usage: 60, recommend_rank: 2, tags: [{ size: 18 * GB, update_title: 'Version 2', update_desc: '<b>Faster</b>' }] },
  { model_id: 'q/pictures', name: 'Pictures', type: 'Text-to-Image', npu_usage: 50, recommend_rank: 1, tags: [{ size: 12 * GB }] },
  { model_id: 'q/huge', name: 'Huge', type: 'Text-to-Video', recommend_rank: 3, tags: [{ size: 900 * GB }] },
  { model_id: 'q/odd', type: 'Weather' },
]);
const state = (device: any[], running: any[] = [], more: any = {}) => ({
  ok: true, profile: 'T', label: 'My Tiiny', address: 'http://192.168.1.50', device: parseDevice({ data: device }), running: parseRunning({ instances: { running } }), storage: { total: 500 * GB, free: 100 * GB }, npuUsed: 60, left: {},
  op: null, ask: null, queue: [], current: null, stopped: null, held: false, lost: [], inUse: [], ...more,
});
const sent = (a: string) => calls.filter((c) => c.path === `/api/tiiny/${a}`).map((c) => c.body);
const open = async (s: any, st: any = { ok: true, models: store }) => {
  replies['/api/tiiny/devices'] = { devices: [{ profile: 'T', label: 'My Tiiny', address: 'http://192.168.1.50' }], selected: 'T' };
  replies['/api/tiiny/state'] = s;
  replies['/api/tiiny/store'] = st;
  for (const a of ['load', 'load-cancel', 'unload', 'unload-all', 'download', 'pause', 'resume', 'cancel', 'delete', 'update', 'queue-resume', 'queue-clear', 'queue-remove', 'forget-lost']) replies[`/api/tiiny/${a}`] = { ok: true };
  render(<><ModelsPage /><TiinyHost /></>);
  await tick();
  await tick();
};
const tab = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));

beforeEach(() => {
  localStorage.clear();
  useTiiny.setState({ tick: 0, ask: null, confirm: null, problem: '', show: null });
  useStore.setState({ remote: false, server: { activeProfile: 'T', autoRoute: true, profiles: [{ name: 'T', type: 'tiiny', url: 'http://192.168.1.50', label: 'My Tiiny', model: 'auto', hasKey: true }], conn: {}, conversations: [], projects: [] } as any, toasts: [] });
});

describe('Models page', () => {
  it('shows the device, loaded and installed models, updates waiting, and the right buttons', async () => {
    await open(state([{ id: 'q/chat-30b', status: 'running', need_update: true }, { id: 'me/mine', display_name: 'Mine', status: 'downloaded', size: 2 * GB }], [{ model_id: 'q/chat-30b', npu_usage: 60 }]));
    expect(screen.getByText('60% of 100%')).toBeTruthy();
    expect(screen.getByText('100.0 GB of 500.0 GB')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Installed 1 update/ })).toBeTruthy();
    expect(screen.getByText(/added by you/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load Mine' }));
    await tick();
    expect(sent('load')).toEqual([{ profile: 'T', id: 'me/mine' }]);
    // a loaded model can't be deleted or updated: the button says why and sends nothing
    const del = screen.getByRole('button', { name: /Delete Chat 30B\. Not now: Unload it/ });
    expect(del.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(del);
    await tick();
    expect(sent('delete')).toEqual([]);
    expect(useTiiny.getState().confirm).toBeNull();
  });

  it('says which version the Tiiny has, and what is new when an update waits', async () => {
    replies['/api/tiiny/updates'] = { ok: true, updates: [{ profile: 'T', label: 'My Tiiny', system: { current: '0.1.64', available: false }, models: [] }] };
    await open(state([]));
    expect(screen.getByText(/has version 0\.1\.64, the latest/)).toBeTruthy();
    replies['/api/tiiny/updates'] = { ok: true, updates: [{ profile: 'T', label: 'My Tiiny', system: { current: '0.1.64', available: true, latest: '0.1.65', notes: '<b>Faster</b>' }, models: [] }] };
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await tick();
    expect(screen.getByText(/from 0\.1\.64 to 0\.1\.65/)).toBeTruthy();
    expect(screen.getByText('<b>Faster</b>')).toBeTruthy();
  });
  it('tells about an update once, and again when the next one comes', () => {
    const e = (latest: string) => ({ type: 'tiiny-updates', updates: [{ profile: 'T', label: 'My Tiiny', system: { current: '1', available: true, latest }, models: [{ id: 'a/b', name: 'b' }] }] });
    const said = () => useStore.getState().toasts.map((t) => t.text);
    act(() => void tiinyEvent(e('2')));
    act(() => void tiinyEvent(e('2')));
    expect(said()).toEqual(['My Tiiny has updates: version 2 and 1 model update.']);
    act(() => void tiinyEvent(e('3')));
    expect(said()).toHaveLength(2);
  });

  it('deletes only after a confirmation that names the model and the space', async () => {
    await open(state([{ id: 'q/chat-30b', status: 'downloaded', size: 18 * GB }]));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 30B' }));
    const box = screen.getByRole('dialog', { name: /^Delete Chat 30B/ });
    expect(box.textContent).toMatch(/Chat 30B from the Tiiny and frees 18\.0 GB/);
    expect(sent('delete')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await tick();
    expect(sent('delete')).toEqual([{ profile: 'T', id: 'q/chat-30b', confirmed: true }]);
  });

  it('store: search, category, no results with Clear filters, sort and filters remembered, what doesn’t fit', async () => {
    await open(state([]));
    tab(/Store/);
    const names = () => screen.getAllByRole('listitem').map((li) => within(li).getAllByRole('button')[0].textContent);
    expect(names()).toEqual(['Pictures', 'Chat 30B', 'Huge', 'odd']);
    expect(screen.getByText(/Doesn’t fit: free 802\.0 GB more/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Download Huge\. Not now: Not enough space/ })).toBeTruthy();
    const n = calls.length;
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'PICT' } });
    expect(names()).toEqual(['Pictures']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('No models match')).toBeTruthy();
    expect(calls.length).toBe(n); // typing asks nobody
    fireEvent.click(screen.getByText('Clear filters'));
    fireEvent.click(screen.getByRole('button', { name: 'Other 1' }));
    expect(names()).toEqual(['odd']);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'name' } });
    expect(JSON.parse(localStorage.getItem('cruz.models')!)).toMatchObject({ tab: 'store', category: 'other', sort: 'name' });
  });

  it('details: everything as plain text, and only the fields the device sent', async () => {
    await open(state([{ id: 'q/chat-30b', status: 'downloaded', need_update: true }]));
    fireEvent.click(screen.getByRole('button', { name: 'Chat 30B' }));
    const box = screen.getByRole('dialog', { name: 'Chat 30B' });
    expect(box.textContent).toContain('Everyday <img src=x onerror=alert(1)> questions');
    expect(box.textContent).toContain('<b>Faster</b>');
    expect(box.querySelector('img[src="x"]')).toBeNull();
    expect(box.textContent).toContain('q/chat-30b');
    expect(box.textContent).not.toContain('Likes');
  });

  it('downloads: progress, time left, the queue, and why it stopped', async () => {
    await open(state([{ id: 'q/pictures', status: 'downloading', progress: 34 }], [], { left: { 'q/pictures': 600 }, queue: [{ id: 'q/chat-30b', name: 'Chat 30B', size: 18 * GB }] }));
    const area = screen.getByRole('region', { name: 'Downloads' });
    expect(area.textContent).toMatch(/Downloading 34% · about 10 min left/);
    expect(within(area).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('34');
    fireEvent.click(within(area).getByRole('button', { name: 'Pause Pictures' }));
    fireEvent.click(within(area).getByRole('button', { name: 'Remove Chat 30B from the queue' }));
    await tick();
    expect(sent('pause')).toEqual([{ profile: 'T', id: 'q/pictures' }]);
    expect(sent('queue-remove')).toEqual([{ profile: 'T', id: 'q/chat-30b' }]);
    replies['/api/tiiny/state'] = state([{ id: 'q/pictures', status: 'error' }], [], { queue: [{ id: 'q/pictures', name: 'Pictures' }, { id: 'q/chat-30b', name: 'Chat 30B' }], stopped: { id: 'q/pictures', name: 'Pictures', error: 'It needs its own internet connection.' } });
    act(() => void tiinyEvent({ type: 'tiiny', profiles: ['T'] }));
    await tick();
    expect(area.textContent).toMatch(/The queue stopped: Pictures failed\. It needs its own internet connection/);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await tick();
    expect(sent('queue-resume')).toHaveLength(1);
  });

  it('an update that lost the model offers it again', async () => {
    await open(state([], [], { lost: [{ id: 'q/pictures', name: 'Pictures', error: 'No internet.' }] }));
    expect(screen.getByText(/its old version was deleted for an update that didn’t finish/)).toBeTruthy();
    fireEvent.click(screen.getByText('Download again'));
    await tick();
    expect(sent('download')).toEqual([{ profile: 'T', id: 'q/pictures' }]);
  });

  it('store unavailable: installed models stay, with Retry', async () => {
    await open(state([{ id: 'q/chat-30b', display_name: 'Chat', status: 'downloaded' }]), { ok: false, error: 'It is offline.' });
    expect(screen.getByText('The store is unavailable.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load Chat' })).toBeTruthy();
    replies['/api/tiiny/store'] = { ok: true, models: store };
    fireEvent.click(screen.getByText('Retry'));
    await tick();
    expect(screen.queryByText('The store is unavailable.')).toBeNull();
  });

  it.each([['unreachable', 'Can’t reach the Tiiny'], ['key', 'API key rejected'], ['locked', 'The Tiiny is locked'], ['notTiiny', 'This address isn’t a Tiiny']])('failure %s has its own title', async (kind, title) => {
    await open({ ok: false, kind, error: 'Details here.', queue: [], lost: [] });
    expect(screen.getByRole('alert').textContent).toContain(title);
    expect(screen.getByRole('alert').textContent).toContain('Details here.');
  });

  it('load that needs room asks; Cancel puts things back', async () => {
    await open(state([{ id: 'q/chat-30b', status: 'downloaded' }]));
    const ask = { id: 'q/chat-30b', name: 'Chat 30B', unload: [{ id: 'q/pictures', name: 'Pictures' }], unloaded: 0, npuRequired: 60, npuAvailable: 40 };
    replies['/api/tiiny/load'] = { ok: true, ask };
    fireEvent.click(screen.getByRole('button', { name: 'Load Chat 30B' }));
    await tick();
    expect(screen.getByRole('dialog').textContent).toMatch(/has to unload Pictures.*needs 60% of the NPU, and 40% is free/);
    replies['/api/tiiny/load'] = { ok: true };
    fireEvent.click(screen.getByText('Unload and load'));
    await tick();
    expect(sent('load')[1]).toEqual({ profile: 'T', id: 'q/chat-30b', unload: ['q/pictures'] });
    act(() => useTiiny.setState({ ask: { profile: 'T', ask } }));
    fireEvent.click(screen.getByText('Cancel'));
    await tick();
    expect(sent('load-cancel')).toHaveLength(1);
  });

  it('a paired phone sees everything and can change nothing', async () => {
    useStore.setState({ remote: true });
    await open(state([{ id: 'q/chat-30b', status: 'downloaded' }]));
    fireEvent.click(screen.getByRole('button', { name: /Load Chat 30B\. Not now: Do this in the CruzCode app/ }));
    await tick();
    expect(sent('load')).toEqual([]);
  });
});

describe('suggestions', () => {
  const s = { key: 'code|load|q/chat-30b', need: 'code', action: 'load', id: 'q/chat-30b', name: 'Chat 30B', text: 'For coding, Chat 30B would do better.', chat: true, profile: 'T' };
  const hint = (text: string) => <TiinyHint conv={null} text={text} attachments={[]} mode="chat" />;

  it('one line after a pause in typing; Load it goes through the engine; dismissed stays dismissed', async () => {
    replies['/api/tiiny/suggest'] = { suggestion: s };
    replies['/api/tiiny/load'] = { ok: true };
    const r = render(hint('hi'));
    await tick(1000);
    expect(sent('suggest')).toEqual([]);
    r.rerender(hint('fix this function'));
    await tick(1000);
    expect(sent('suggest')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toContain('For coding, Chat 30B would do better.');
    expect(sent('load')).toEqual([]);
    fireEvent.click(screen.getByLabelText('Dismiss this suggestion'));
    expect(screen.queryByRole('status')).toBeNull();
    r.rerender(hint('fix this other function'));
    await tick(1000);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('sending past a suggestion hides it from then on; Use it changes only this chat', async () => {
    replies['/api/tiiny/suggest'] = { suggestion: { ...s, key: 'k1' } };
    const r = render(hint('fix this function'));
    await tick(1000);
    r.rerender(hint(''));
    r.rerender(hint('fix that function'));
    await tick(1000);
    expect(screen.queryByRole('status')).toBeNull();
    replies['/api/tiiny/suggest'] = { suggestion: { ...s, key: 'k2', action: 'use' } };
    r.rerender(hint('fix those functions'));
    await tick(1000);
    fireEvent.click(screen.getByText('Use it'));
    await tick();
    expect(useStore.getState().draft).toMatchObject({ profile: 'T', model: 'q/chat-30b' });
    expect(calls.some((c) => c.path === '/api/config')).toBe(false);
  });

  it('no advice to load what CruzCode loads by itself', async () => {
    useStore.setState({ server: { ...useStore.getState().server!, tiinyAutoLoad: true } } as any);
    replies['/api/tiiny/suggest'] = { suggestion: { ...s, key: 'k9' } };
    render(hint('fix this function'));
    await tick(1000);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('nothing is asked when no Tiiny is involved', async () => {
    useStore.setState({ draft: { mode: 'chat', folder: null, projectId: null, webSearch: false }, server: { ...useStore.getState().server!, autoRoute: false, activeProfile: 'O', profiles: [{ name: 'O', type: 'ollama', url: '', label: 'O', model: 'x', hasKey: false }] } as any });
    render(hint('fix this function'));
    await tick(1000);
    expect(sent('suggest')).toEqual([]);
  });

  it('a reply from a model that isn’t loaded has a Load button', async () => {
    replies['/api/tiiny/load'] = { ok: true };
    render(<LoadModelButton load={{ profile: 'T', model: 'q/chat-30b' }} />);
    fireEvent.click(screen.getByText('Load chat-30b'));
    await tick();
    expect(sent('load')).toEqual([{ profile: 'T', id: 'q/chat-30b' }]);
  });
});

it('Test connection says what is wrong, and where to find the address and key', async () => {
  replies['/api/tiiny/test'] = { ok: false, kind: 'key', error: 'API key rejected.' };
  render(<TiinyConnect p={{ type: 'tiiny', url: 'http://192.168.1.50', apiKey: '••••abcd' }} name="T" />);
  expect(screen.getByText(/Settings → Networks/)).toBeTruthy();
  fireEvent.click(screen.getByText('Test connection'));
  await tick();
  expect(screen.getByText('API key rejected.')).toBeTruthy();
});
