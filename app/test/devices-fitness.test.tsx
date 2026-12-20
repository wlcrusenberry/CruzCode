// Settings → Phone & tablet (pairing, device list, Tailscale), and the small-model warning in Code mode.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Devices } from '../src/components/Devices';
import { FitnessNote } from '../src/components/Composer';
import { codeFitness, paramsB } from '../src/lib/fitness';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const base = { enabled: true, port: 47830, tailscaleOnly: false, running: true, error: '', addresses: [{ address: '192.168.1.5', tailscale: false }, { address: '100.90.1.2', tailscale: true }], pair: null, devices: [] as any[] };

describe('Phone & tablet', () => {
  it('pairs with a one-time code, Tailscale first, and never shows a key', async () => {
    replies['/api/devices'] = base;
    replies['/api/devices/pair'] = {
      ...base,
      pair: { urls: [{ url: 'http://100.90.1.2:47830/pair?c=abc', tailscale: true }, { url: 'http://192.168.1.5:47830/pair?c=abc', tailscale: false }], expires: Date.now() + 600_000 },
    };
    render(<Devices />);
    await tick();
    expect(screen.getByText(/isn’t encrypted/)).toBeTruthy();
    fireEvent.click(screen.getByText('Pair a device'));
    await tick();
    expect(calls.some((c) => c.path === '/api/devices/pair')).toBe(true);
    expect(screen.getByLabelText('QR code to pair your phone')).toBeTruthy();
    expect(screen.getByText(/works once and expires in (9|10):/)).toBeTruthy();
    expect(screen.getByText('Turn on Tailscale on the phone or tablet.')).toBeTruthy();
    expect(screen.getByRole('option', { name: /100\.90\.1\.2 \(Tailscale, encrypted\)/ })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/token=/);
  });

  it('lists paired devices and removes one', async () => {
    replies['/api/devices'] = { ...base, devices: [{ id: 'd1', name: 'iPhone · Safari', created: Date.now() - 86400000, lastSeen: Date.now() - 120000 }] };
    replies['/api/devices/remove'] = base;
    render(<Devices />);
    await tick();
    expect(screen.getByText('iPhone · Safari')).toBeTruthy();
    expect(screen.getByText(/last used 2 min ago/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Remove iPhone · Safari'));
    await tick();
    expect(calls.find((c) => c.path === '/api/devices/remove')?.body).toEqual({ id: 'd1' });
    expect(screen.getByText('None yet.')).toBeTruthy();
  });

  it('Tailscale only: says so, and turns it on', async () => {
    replies['/api/devices'] = base;
    replies['/api/devices/post'] = base;
    render(<Devices />);
    await tick();
    fireEvent.click(screen.getByRole('switch', { name: /Only over Tailscale/ }));
    await tick();
    expect(calls.find((c) => c.path === '/api/devices' && c.body?.tailscaleOnly === true)).toBeTruthy();
  });
});

describe('small models in Code mode', () => {
  it('reads sizes from Ollama and from names', () => {
    expect(paramsB({ id: 'x', params: '12.2B' })).toBe(12.2);
    expect(paramsB({ id: 'x', params: '8x7B' })).toBe(56);
    expect(paramsB({ id: 'x', params: '360M' })).toBeCloseTo(0.36);
    expect(paramsB({ id: 'qwen3:4b' })).toBe(4);
    expect(paramsB({ id: 'huihui_ai/gemma-4-abliterated:12b' })).toBe(12);
    expect(paramsB({ id: 'llama3.2:latest' })).toBe(null);
  });

  it('a benchmark score decides first; otherwise under 7B is flagged', () => {
    const s = (model: string, passed: number) => ({ model, passed, total: 10, passRate: passed / 10, startedAt: '2026-12-19' });
    expect(codeFitness({ id: 'qwen3:4b' }).level).toBe('weak');
    expect(codeFitness({ id: 'qwen3:4b' }, [s('qwen3:4b', 9)]).level).toBe('good');
    expect(codeFitness({ id: 'big:latest', params: '27B' }, [s('big', 2)])).toEqual({ level: 'weak', reason: 'It scored 2/10 on Cruz-Vibe’s coding benchmark.' });
    expect(codeFitness({ id: 'gemma', params: '12B' }).level).toBe('good');
    expect(codeFitness({ id: '@auto' }).level).toBe('unknown');
  });

  it('shows the warning for a small model, and stays away once dismissed', async () => {
    replies['/api/bench'] = { reports: [] };
    useStore.setState({
      server: { activeProfile: 'p', autoRoute: false, profiles: [{ name: 'p', label: 'Ollama', model: 'qwen3:4b' }], conn: { p: { ok: true, models: [{ id: 'qwen3:4b', params: '4.0B' }] } } } as any,
      draft: { ...useStore.getState().draft, mode: 'project' } as any,
    });
    const { unmount } = render(<FitnessNote conv={null} />);
    await tick();
    expect(screen.getByRole('status').textContent).toMatch(/qwen3:4b may struggle in Code mode/);
    fireEvent.click(screen.getByText('Use it anyway'));
    expect(screen.queryByRole('status')).toBeNull();
    unmount();
    render(<FitnessNote conv={null} />);
    await tick();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
