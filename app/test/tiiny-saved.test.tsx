// A Tiiny's address and key are typed once, and long model lists stay inside the window.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SettingsModal } from '../src/components/Settings';
import { ModelPicker, noChatLoaded } from '../src/components/Composer';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = (ms = 40) => act(() => new Promise((r) => setTimeout(r, ms)));
const O = { name: 'Ollama', label: 'Ollama', type: 'ollama', url: 'u', model: '' };
const T = { name: 'My Tiiny', label: 'My Tiiny', type: 'tiiny', url: '192.168.1.5', model: 'auto' };
const server = (profiles: any[], conn = {}) => useStore.setState({ server: { activeProfile: profiles[0]?.name ?? '', profiles, conn, conversations: [], projects: [] } as any });
const saves = () => calls.filter((c) => c.path === '/api/config' && c.body?.profiles);
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
const press = async (name: string) => (fireEvent.click(screen.getByRole('button', { name })), await tick());

describe('a Tiiny is entered once', () => {
  beforeEach(() => {
    calls.length = 0;
    server([O]);
    replies['/api/config'] = { profiles: { Ollama: { type: 'ollama', url: 'u' }, 'My Tiiny': { type: 'tiiny', url: '192.168.1.5', apiKey: '••••1234' } } };
  });
  const form = async (connect: any) => {
    replies['/api/connect'] = { ok: false, error: 'no answer' };
    render(<SettingsModal tab="tiiny" />);
    await tick();
    expect(saves()).toHaveLength(0); // looking by itself saves nothing
    replies['/api/connect'] = connect;
    type(screen.getByDisplayValue('http://openai.api.tiiny'), '192.168.1.5');
    type(screen.getByPlaceholderText('optional'), 'my-key');
    await press('Connect');
  };
  it('Connect saves the address and key, without a second button', async () => {
    await form({ ok: true, models: [] });
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ profiles: { 'Tiiny Pocket': { type: 'tiiny', url: '192.168.1.5', apiKey: 'my-key', model: 'auto' } }, activeProfile: 'Tiiny Pocket' });
    expect(screen.getByText(/Address and key saved/)).toBeTruthy();
    await press('Save and use');
    expect(Object.keys(saves()[1].body.profiles)).toEqual(['Tiiny Pocket']); // the same one, not a second
  });
  it('also when the Tiiny is off; correcting it changes the same connection', async () => {
    await form({ ok: false, error: 'no answer' });
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body.activeProfile).toBeUndefined();
    replies['/api/connect'] = { ok: true, models: [] };
    type(screen.getByPlaceholderText('optional'), 'right-key');
    await press('Connect');
    expect(saves()[1].body.profiles).toEqual({ 'Tiiny Pocket': { type: 'tiiny', url: '192.168.1.5', apiKey: 'right-key' } });
  });
  it('details that work are not replaced by ones that don’t', async () => {
    server([T, O], { 'My Tiiny': { ok: true, models: [] } });
    render(<SettingsModal tab="tiiny" />);
    await tick();
    expect(screen.getByDisplayValue('192.168.1.5')).toBeTruthy(); // opened the saved one
    replies['/api/connect'] = { ok: false, error: 'no' };
    type(screen.getByDisplayValue('192.168.1.5'), '192.168.1.99');
    await press('Reconnect');
    expect(saves()).toHaveLength(0);
  });
  it('the Tiiny tile opens the saved one', async () => {
    server([O, T]);
    render(<SettingsModal tab="connections" />);
    await tick();
    fireEvent.click(screen.getByText('saved'));
    await tick();
    expect(screen.getByText('Edit My Tiiny')).toBeTruthy();
    expect(screen.getByDisplayValue('••••1234')).toBeTruthy();
    fireEvent.click(screen.getByText('Add a different Tiiny'));
    await tick();
    expect(screen.getByDisplayValue('http://openai.api.tiiny')).toBeTruthy();
  });
});

describe('the model list', () => {
  const at = (top: number) => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 30, height: 30, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => '' } as DOMRect);
  const open = (top: number) => {
    const spy = at(top);
    server([O], { Ollama: { ok: true, models: Array.from({ length: 40 }, (_, i) => ({ id: `model-${i}` })) } });
    const { container } = render(<ModelPicker conv={null} />);
    fireEvent.click(container.querySelector('[data-tour=model]')!);
    spy.mockRestore();
    return screen.getByPlaceholderText('Search models…').parentElement!.parentElement!;
  };
  it('is never taller than the space it opens into', () => {
    const h = window.innerHeight;
    const low = open(h - 60); // message box at the bottom: opens up
    expect(low.className).toContain('bottom-full');
    expect(parseFloat(low.style.maxHeight)).toBeLessThan(h - 60);
  });
  it('opens down when there is more room below', () => {
    const el = open(200);
    expect(el.className).toContain('top-full');
    expect(parseFloat(el.style.maxHeight)).toBeLessThanOrEqual(window.innerHeight - 230);
  });
  it('knows when a Tiiny has only image or video models loaded', () => {
    expect(noChatLoaded({ ok: true, models: [{ id: 'a', chat: false }] })).toBe(true);
    expect(noChatLoaded({ ok: true, models: [{ id: 'a' }] })).toBe(false);
    expect(noChatLoaded({ ok: false, models: [] })).toBe(false);
  });
});
