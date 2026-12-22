// The "new version" window: shows what's new, Update installs, Later stays quiet about that version until next start.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { UpdateDialog } from '../src/components/UpdateDialog';
import { offerUpdate } from '../src/lib/updates';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const u = { version: '0.0.5', current: '0.0.4', notes: '## Fixed\n- The X button closes the app\n- Faster start' };

describe('Update window', () => {
  it("shows what's new and installs on Update", async () => {
    replies['/api/update/install'] = { installed: true };
    render(<UpdateDialog update={u} />);
    expect(screen.getByText('CruzCode 0.0.5 is available')).toBeTruthy();
    expect(screen.getByText(/You have 0.0.4/)).toBeTruthy();
    expect(screen.getByText('The X button closes the app')).toBeTruthy();
    fireEvent.click(screen.getByText('Update'));
    await tick();
    expect(calls.some((c) => c.path === '/api/update/install')).toBe(true);
    expect(screen.getByText(/Restarting CruzCode/)).toBeTruthy();
  });

  it('says why an update failed and lets you try again', async () => {
    replies['/api/update/install'] = { __status: 500, error: 'The signature did not match' };
    render(<UpdateDialog update={u} />);
    fireEvent.click(screen.getByText('Update'));
    await tick();
    expect(screen.getByRole('alert').textContent).toMatch(/signature did not match/);
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('Later: automatic checks stop asking about that version', async () => {
    useStore.setState({ modal: null, lives: {}, remote: false } as any);
    offerUpdate(u);
    expect((useStore.getState().modal as any)?.kind).toBe('update');
    render(<UpdateDialog update={u} />);
    fireEvent.click(screen.getByText('Later'));
    expect(useStore.getState().modal).toBe(null);
    offerUpdate(u);
    expect(useStore.getState().modal).toBe(null);
    // asking yourself (Check now) still shows it, and a newer version does too
    offerUpdate(u, { asked: true });
    expect((useStore.getState().modal as any)?.update.version).toBe('0.0.5');
    useStore.setState({ modal: null } as any);
    offerUpdate({ ...u, version: '0.0.6' });
    expect((useStore.getState().modal as any)?.update.version).toBe('0.0.6');
  });

  it('waits for an open window or a running reply, then asks', async () => {
    sessionStorage.clear();
    useStore.setState({ modal: { kind: 'search' }, lives: {}, tour: false, remote: false } as any);
    offerUpdate({ ...u, version: '0.0.7' });
    expect((useStore.getState().modal as any).kind).toBe('search');
    act(() => useStore.setState({ modal: null, lives: { c: {} } } as any));
    await act(() => new Promise((r) => setTimeout(r, 450)));
    expect(useStore.getState().modal).toBe(null);
    act(() => useStore.setState({ lives: {} } as any));
    await act(() => new Promise((r) => setTimeout(r, 450)));
    expect((useStore.getState().modal as any)?.update.version).toBe('0.0.7');
  });

  it('promises in plain words that nothing is lost', () => {
    render(<UpdateDialog update={u} />);
    expect(screen.getByText('Your data stays')).toBeTruthy();
    expect(screen.getByText(/saves a safety copy first/)).toBeTruthy();
  });
});
