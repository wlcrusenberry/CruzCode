// Model check badges: the verdict in words, checking…, and Check it runs the check.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CheckLine } from '../src/components/ModelCheck';
import { useStore } from '../src/store';
import { calls } from './setup';

describe('Model check', () => {
  it('shows the verdict and runs a check', async () => {
    useStore.setState({ server: { modelChecks: { 'Box/qwen3': { verdict: 'code', passed: 3, at: 1 } }, modelChecking: [] } as any });
    const { rerender } = render(<CheckLine profile="Box" model="qwen3" />);
    expect(screen.getByText('Code ✓')).toBeTruthy();
    expect(screen.getByText('Good for Code mode')).toBeTruthy();
    fireEvent.click(screen.getByText('Check again'));
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(calls.find((c) => c.path === '/api/model-check')?.body).toEqual({ profile: 'Box', model: 'qwen3' });

    act(() => useStore.setState({ server: { modelChecks: {}, modelChecking: ['Box/llama'] } as any }));
    rerender(<CheckLine profile="Box" model="llama" />);
    expect(screen.getByText(/Checking how it does in Code mode/)).toBeTruthy();
    expect(screen.queryByText('Check it')).toBeNull();

    act(() => useStore.setState({ server: { modelChecks: { 'Box/llama': { verdict: 'chat', passed: 0, at: 1 } }, modelChecking: [] } as any }));
    expect(screen.getByText('Best for chat')).toBeTruthy();
  });
});
