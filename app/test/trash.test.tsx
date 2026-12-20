// Recently Deleted page and the Undo toast after a delete.
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { TrashPage, erasedIn, ago } from '../src/components/Trash';
import { deletedToast } from '../src/lib/trash';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const DAY = 86_400_000;
const now = Date.now();

describe('Recently Deleted', () => {
  it('lists deleted items with how long until they are erased, and restores one', async () => {
    replies['/api/trash'] = {
      holdDays: 7,
      items: [
        { id: 'tabc1234', kind: 'conversation', label: 'Trip plan', detail: 'Chat', deletedAt: now - 2 * 3_600_000, purgeAt: now + 7 * DAY - 2 * 3_600_000, size: 2048, count: 1 },
        { id: 'tdef5678', kind: 'branch', label: 'experiment', detail: 'timer', deletedAt: now - 6 * DAY, purgeAt: now + DAY - 1, size: 0, count: 0 },
      ],
    };
    replies['/api/trash/restore'] = { ok: true, kind: 'conversation', label: 'Trip plan', convId: 'c1' };
    render(<TrashPage />);
    await tick();
    expect(screen.getByText('Trip plan')).toBeTruthy();
    expect(screen.getByText(/Things you delete stay here for 7 days/)).toBeTruthy();
    expect(screen.getByText('Erased in 7 days')).toBeTruthy();
    expect(screen.getByText('Erased in 1 day')).toBeTruthy();
    expect(screen.getByText(/Git branch · timer/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Restore/ })[0]);
    await tick();
    expect(calls.find((c) => c.path === '/api/trash/restore')?.body).toEqual({ id: 'tabc1234' });
    expect(useStore.getState().toasts.some((t) => t.text.includes('Restored “Trip plan”') && t.action?.label === 'Open')).toBe(true);
  });

  it('deletes one for good only after confirming, and can empty everything', async () => {
    replies['/api/trash'] = { holdDays: 7, items: [{ id: 'tabc1234', kind: 'skill', label: 'pdf-tools', deletedAt: now, purgeAt: now + 7 * DAY, size: 10, count: 1 }] };
    replies['/api/trash/empty'] = { ok: true, erased: 1 };
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    render(<TrashPage />);
    await tick();
    fireEvent.click(screen.getByRole('button', { name: 'Delete pdf-tools for good' }));
    await tick();
    expect(calls.some((c) => c.path === '/api/trash/purge')).toBe(false); // said no
    fireEvent.click(screen.getByRole('button', { name: 'Delete pdf-tools for good' }));
    await tick();
    expect(calls.find((c) => c.path === '/api/trash/purge')?.body).toEqual({ id: 'tabc1234' });
    fireEvent.click(screen.getByRole('button', { name: /Empty now/ }));
    await tick();
    expect(calls.some((c) => c.path === '/api/trash/empty')).toBe(true);
    confirm.mockRestore();
  });

  it('shows an empty state', async () => {
    replies['/api/trash'] = { holdDays: 7, items: [] };
    render(<TrashPage />);
    await tick();
    expect(screen.getByText(/Nothing has been deleted in the last 7 days/)).toBeTruthy();
  });

  it('a delete offers Undo, which restores it', async () => {
    useStore.setState({ toasts: [] });
    replies['/api/trash/restore'] = { ok: true, kind: 'project', label: 'Garden', projectId: 'p1' };
    deletedToast('The project “Garden”', 'tgarden99', { reopen: true });
    const t = useStore.getState().toasts.at(-1)!;
    expect(t.text).toBe('The project “Garden” moved to Recently Deleted for 7 days.');
    expect(t.action?.label).toBe('Undo');
    t.action!.run();
    await tick();
    expect(calls.find((c) => c.path === '/api/trash/restore')?.body).toEqual({ id: 'tgarden99' });
    expect(useStore.getState().view).toEqual({ kind: 'project', id: 'p1' }); // reopened
  });

  it('formats times', () => {
    expect(ago(now - 30_000, now)).toBe('just now');
    expect(ago(now - 3 * DAY, now)).toBe('3 days ago');
    expect(erasedIn(now + 30 * 60_000, now)).toBe('Erased within the hour');
    expect(erasedIn(now + 6.5 * DAY, now)).toBe('Erased in 7 days');
  });
});
