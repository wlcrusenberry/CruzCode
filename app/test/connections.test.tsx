// New installs look for the Tiiny Pocket first and explain when it isn't there; cloud services need the agreement
// before a key can even be typed or sent.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SettingsModal } from '../src/components/Settings';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = (ms = 30) => act(() => new Promise((r) => setTimeout(r, ms)));
const fresh = () => useStore.setState({ server: { activeProfile: '', profiles: [], conn: {}, conversations: [], projects: [], version: '0.0.5' } as any });
const svcs = { services: [{ id: 'anthropic', name: 'Claude', company: 'Anthropic', keyUrl: 'https://example.com/keys', suggested: 'claude-b' }, { id: 'openai', name: 'ChatGPT', company: 'OpenAI', keyUrl: 'https://example.com/k' }] };

describe('Connections on a new install', () => {
  it('Tiiny not detected: says so, and offers a different source', async () => {
    fresh();
    replies['/api/config'] = { profiles: {} };
    replies['/api/discover'] = { found: [{ type: 'ollama', url: 'http://127.0.0.1:11434', models: 3 }], tiiny: false };
    render(<SettingsModal tab="connections" />);
    await tick();
    expect(screen.getByText('Tiiny Pocket not detected')).toBeTruthy();
    expect(screen.getByText(/Ollama is running on .* with 3 models/)).toBeTruthy();
    // the other sources only after choosing to
    expect(screen.queryByText('Cloud AI service')).toBeNull();
    fireEvent.click(screen.getAllByText('Use a different source')[0]);
    await tick();
    expect(screen.getByText('Cloud AI service')).toBeTruthy();
    const tiles = screen.getAllByRole('button').map((b) => b.textContent ?? '');
    expect(tiles.findIndex((t) => t.startsWith('Tiiny Pocket'))).toBeLessThan(tiles.findIndex((t) => t.startsWith('Ollama on')));
  });

  it('Tiiny found: opens it and connects by itself', async () => {
    fresh();
    replies['/api/config'] = { profiles: {} };
    replies['/api/discover'] = { found: [{ type: 'tiiny', url: 'http://openai.api.tiiny', models: 5 }], tiiny: true };
    replies['/api/connect'] = { ok: true, models: [{ id: 'qwen3-30b', loaded: true }] };
    render(<SettingsModal tab="connections" />);
    await tick(60);
    expect(calls.some((c) => c.path === '/api/connect' && c.body.type === 'tiiny')).toBe(true);
    expect(screen.getByText(/Connected · 1 model/)).toBeTruthy();
  });
});

describe('Cloud services', () => {
  it("nothing can be typed or sent until you agree to the service's rules", async () => {
    useStore.setState({ server: { activeProfile: 'T', profiles: [{ name: 'T', label: 'Tiiny', type: 'tiiny', url: 'x', model: 'auto' }], conn: {}, conversations: [], projects: [] } as any });
    replies['/api/config'] = { profiles: { T: { type: 'tiiny', url: 'x' } } };
    replies['/api/cloud-services'] = svcs;
    replies['/api/connect'] = { ok: true, models: [{ id: 'claude-a' }, { id: 'claude-b' }] };
    render(<SettingsModal tab="connections" />);
    await tick();
    fireEvent.click(screen.getByText('Cloud AI service'));
    await tick();
    fireEvent.click(screen.getByText('Claude'));
    await tick();
    expect(screen.getByText("Anthropic's rules apply to Claude")).toBeTruthy();
    expect(screen.getByText(/CruzCode's no-refusal promise covers only models you run yourself/)).toBeTruthy();
    const key = screen.getByPlaceholderText('paste your key') as HTMLInputElement;
    expect(key.disabled).toBe(true);
    expect((screen.getByText('Connect').closest('button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I understand that Anthropic's rules apply when I use Claude/));
    expect(key.disabled).toBe(false);
    fireEvent.change(key, { target: { value: 'my-key' } });
    fireEvent.click(screen.getByText('Connect'));
    await tick();
    expect(calls.find((c) => c.path === '/api/connect')?.body).toMatchObject({ cloud: 'anthropic', apiKey: 'my-key', agreed: true });
    // the suggested model is chosen; saving records the agreement, and doesn't take over as the default
    fireEvent.click(screen.getByText('Save and use'));
    await tick();
    const saved = calls.filter((c) => c.path === '/api/config' && c.body?.profiles).at(-1)!.body;
    expect(saved.profiles.Claude).toMatchObject({ cloud: 'anthropic', model: 'claude-b', apiKey: 'my-key' });
    expect(saved.profiles.Claude.cloudAgreed).toBeTruthy();
    expect(saved.activeProfile).toBeUndefined();
  });
});
