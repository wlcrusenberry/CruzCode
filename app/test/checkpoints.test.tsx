// The Checkpoints panel: the timeline newest first, and going back shows what will happen before doing it.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CheckpointsPanel } from '../src/components/Checkpoints';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 30)));
const cp = (id: string, kind: string, label: string, extra: any = {}) => ({ id, at: Date.now() - 60_000, kind, label, added: [], changed: [], removed: [], counts: { added: 0, changed: 0, removed: 0 }, files: 3, ...extra });

describe('Checkpoints', () => {
  it('lists checkpoints and goes back after showing what will change', async () => {
    useStore.setState({ conv: { id: 'c1', title: 'T', mode: 'project', folder: '/p', nodes: { n1: { id: 'n1' } }, current: 'n2' } as any, live: null });
    replies['/api/conversations/c1/checkpoints'] = {
      keepDays: 30,
      checkpoints: [
        cp('b', 'reply', 'Add a login page', { changed: ['index.html'], added: ['login.html'], counts: { added: 1, changed: 1, removed: 0 }, conv: 'c1', node: 'n2' }),
        cp('a', 'reply', 'Make the homepage', { added: ['index.html'], counts: { added: 1, changed: 0, removed: 0 }, conv: 'c1', node: 'n1' }),
        cp('s', 'start', 'Before CruzCode changed anything'),
      ],
    };
    render(<CheckpointsPanel />);
    await tick();
    expect(screen.getByText('Add a login page')).toBeTruthy();
    expect(screen.getByText(/1 changed · 1 added/)).toBeTruthy();
    // the newest is where you are: no Go back on it
    expect(screen.getAllByText('Go back')).toHaveLength(2);

    replies['/api/conversations/c1/checkpoints/plan'] = { target: {}, write: ['index.html'], remove: ['login.html'], outside: ['notes.txt'] };
    fireEvent.click(screen.getAllByText('Go back')[0]);
    await tick();
    expect(screen.getByText('Go back to this checkpoint?')).toBeTruthy();
    expect(screen.getByText(/1 file will be put back as it was/)).toBeTruthy();
    expect(screen.getByText(/will move to Recently Deleted/)).toBeTruthy();
    expect(screen.getByText(/made outside CruzCode since the last checkpoint \(notes\.txt\)/)).toBeTruthy();
    expect(screen.getByText(/can't be undone/)).toBeTruthy();

    replies['/api/conversations/c1/checkpoints/restore'] = { undoTo: 'b', written: 1, removed: 1, rewound: false };
    fireEvent.click(screen.getByText('Files only'));
    await tick();
    expect(calls.find((c) => c.path === '/api/conversations/c1/checkpoints/restore')?.body).toEqual({ id: 'a', rewind: false });
    expect(useStore.getState().toasts.some((t) => /Went back to “Make the homepage”: 1 file put back, 1 file moved to Recently Deleted/.test(t.text) && t.action?.label === 'Undo')).toBe(true);
  });

  it('offers the conversation too only for a reply in this chat', async () => {
    useStore.setState({ conv: { id: 'c1', title: 'T', mode: 'project', folder: '/p', nodes: { n1: { id: 'n1' } }, current: 'n1' } as any, live: null });
    replies['/api/conversations/c1/checkpoints'] = { keepDays: 0, checkpoints: [cp('b', 'reply', 'Later', { conv: 'c1', node: 'n1' }), cp('a', 'reply', 'In this chat', { conv: 'c1', node: 'n1' }), cp('o', 'reply', 'Another chat', { conv: 'c2', node: 'x' })] };
    replies['/api/conversations/c1/checkpoints/plan'] = { target: {}, write: [], remove: [], outside: [] };
    render(<CheckpointsPanel />);
    await tick();
    expect(screen.getByText(/Kept for ever/)).toBeTruthy();
    fireEvent.click(screen.getAllByText('Go back')[0]);
    await tick();
    expect(screen.getByText('Files and conversation')).toBeTruthy();
    expect(screen.getByText('The files already match this checkpoint.')).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getAllByText('Go back')[1]);
    await tick();
    expect(screen.queryByText('Files and conversation')).toBeNull();
  });
});
