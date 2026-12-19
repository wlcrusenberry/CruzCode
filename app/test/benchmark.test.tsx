// Settings → Benchmark: pick a model, start a run, watch progress, open a past report.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Benchmark } from '../src/components/Benchmark';
import { useStore, handleEvent } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const server = { conn: { Ollama: { ok: true, models: [{ id: 'gemma-4-12b' }, { id: 'qwen-27b' }, { id: 'nomic-embed', type: 'embedding' }] } } } as any;

describe('Benchmark', () => {
  it('starts a run with the chosen model and planner', async () => {
    useStore.setState({ server, bench: null });
    replies['/api/bench'] = { tasks: [{ id: 'fix-mean', title: 'Fix an off-by-one bug', skill: 'fix' }], reports: [], running: null };
    render(<Benchmark />);
    await tick();
    expect(screen.getByText('No runs yet.')).toBeTruthy();
    const [model, planner] = screen.getAllByRole('combobox') as HTMLSelectElement[];
    expect([...model.options].map((o) => o.textContent)).toEqual(['gemma-4-12b · Ollama', 'qwen-27b · Ollama']);
    fireEvent.change(planner, { target: { value: 'qwen-27b' } });
    fireEvent.click(screen.getByText('Run benchmark'));
    await tick();
    expect(calls.find((c) => c.path === '/api/bench/run')?.body).toEqual({ profile: 'Ollama', model: 'gemma-4-12b', planner: 'qwen-27b' });
  });

  it('shows progress while running, and Stop stops it', async () => {
    useStore.setState({ server, bench: null });
    replies['/api/bench'] = { tasks: [], reports: [], running: null };
    render(<Benchmark />);
    await tick();
    act(() => handleEvent({ type: 'bench', running: { profile: 'Ollama', model: 'gemma-4-12b', planner: null, index: 1, of: 10, task: 'Add a function', results: [{ task: 'fix-mean', ok: true, detail: '', seconds: 61, steps: 4, toolErrors: {} }] } }));
    expect(screen.getByText(/Task 2 of 10: Add a function/)).toBeTruthy();
    expect(screen.getByText('fix-mean')).toBeTruthy();
    fireEvent.click(screen.getByText('Stop'));
    await tick();
    expect(calls.some((c) => c.path === '/api/bench/stop')).toBe(true);
  });

  it('lists past reports and opens one', async () => {
    useStore.setState({ server, bench: null });
    replies['/api/bench'] = { tasks: [], reports: [{ id: 'r1', label: '', model: 'qwen-27b', profile: 'Ollama', startedAt: '2026-12-19T12:00:00Z', version: '2.2.0', passed: 8, total: 10, passRate: 80, seconds: 900, toolErrors: 3, repairs: 5 }], running: null };
    replies['/api/bench/report'] = { report: { results: [{ task: 'precise-edit', ok: false, detail: 'route 15 is wrong', seconds: 80, steps: 9, toolErrors: {} }] } };
    render(<Benchmark />);
    await tick();
    expect(screen.getByText('8/10')).toBeTruthy();
    expect(screen.getByText(/3 failed tool calls · 5 repaired/)).toBeTruthy();
    fireEvent.click(screen.getByText('qwen-27b', { selector: 'div' }));
    await tick();
    expect(screen.getByText('route 15 is wrong')).toBeTruthy();
  });
});
