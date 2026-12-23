// Admin mode in the window: changed words show in text, tooltips and hints, follow React's own updates, and stay out of
// chats, code and boxes; clicking words opens the editor instead of pressing the button; the password page.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { findAt, ownWords, showTexts } from '../src/lib/texts';
import { AdminHost, AdminSettings } from '../src/components/Admin';
import { useAdmin } from '../src/lib/admin';
import { Toasts } from '../src/components/Dialogs';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 30)));
beforeEach(() => {
  calls.length = 0;
  useStore.setState({ server: { texts: {} } } as any);
});
afterEach(() => {
  showTexts({});
  useAdmin.setState({ key: '', editing: false, found: null });
  useStore.setState({ server: null });
});

describe('Changed text', () => {
  function Sample() {
    const [n, setN] = useState(0);
    return (
      <div>
        <button title="Save it" onClick={() => setN(n + 1)}> Save </button>
        <p>{n ? 'Saved' : 'Not saved'}</p>
        <input placeholder="Your name" defaultValue="Save" />
        <pre>Save</pre>
        <div data-own>Save</div>
        <select><option>Save</option><option value="s">Save</option></select>
        {n > 0 && <span>Save</span>}
      </div>
    );
  }
  it('shows everywhere the app says it, and nowhere else', async () => {
    const { container: c } = render(<Sample />);
    showTexts({ Save: 'Keep', 'Save it': 'Keep it', 'Your name': '<b>Who?</b>', Saved: 'Kept' });
    const b = c.querySelector('button')!;
    expect(b.textContent!.trim()).toBe('Keep');
    expect(b.title).toBe('Keep it');
    expect(c.querySelector('input')!.placeholder).toBe('<b>Who?</b>');
    expect(c.querySelector('input')!.value).toBe('Save');
    expect(c.querySelector('pre')!.textContent).toBe('Save');
    expect(c.querySelector('[data-own]')!.textContent).toBe('Save');
    expect([...c.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Save', 'Keep']);
    // what React writes later is changed too
    fireEvent.click(b);
    await tick();
    expect(c.querySelector('p')!.textContent).toBe('Kept');
    expect(c.querySelector('span')!.textContent).toBe('Keep');
    expect(ownWords(b).trim()).toBe('Save');
    // changed again, then put back
    showTexts({ Save: 'Store' });
    expect(b.textContent!.trim()).toBe('Store');
    expect(b.title).toBe('Save it');
    showTexts({});
    expect(b.textContent!.trim()).toBe('Save');
    expect(c.querySelector('p')!.textContent).toBe('Saved');
  });
  it('finds the words, tooltip and hint of what was clicked, in the original wording', () => {
    const { container: c } = render(<Sample />);
    showTexts({ Save: 'Keep' });
    expect(findAt(0, 0, c.querySelector('button')).found).toEqual([{ what: 'Text', orig: 'Save', now: 'Keep' }, { what: 'Tooltip', orig: 'Save it', now: 'Save it' }]);
    expect(findAt(0, 0, c.querySelector('input')).found).toEqual([{ what: 'Hint in the empty box', orig: 'Your name', now: 'Your name' }]);
    expect(findAt(0, 0, c.querySelector('pre'))).toEqual({ found: [], own: true });
  });
});

describe('Admin mode', () => {
  it('a wrong password says so; the right one turns it on', async () => {
    render(<AdminSettings />);
    expect(screen.queryByLabelText('Admin password')).toBeNull();
    fireEvent.click(screen.getByRole('switch'));
    const box = () => screen.getByLabelText('Admin password') as HTMLInputElement;
    expect(box().type).toBe('password');
    replies['/api/admin/unlock'] = { __status: 401, error: 'That password isn’t right.' };
    fireEvent.change(box(), { target: { value: 'guess' } });
    fireEvent.click(screen.getByText('Turn on'));
    await tick();
    expect(screen.getByRole('alert').textContent).toMatch(/isn’t right/);
    expect(box().value).toBe('');
    expect(calls.filter((c) => c.path === '/api/admin/unlock')).toHaveLength(1);
    replies['/api/admin/unlock'] = { key: 'k1' };
    replies['/api/admin'] = { defaultPassword: true, log: [], rules: {}, texts: {} };
    fireEvent.change(box(), { target: { value: 'good' } });
    fireEvent.click(screen.getByText('Turn on'));
    await tick();
    expect(useAdmin.getState()).toMatchObject({ key: 'k1', editing: false });
    // the default password is pointed out; a new one must be typed twice the same
    fireEvent.click(screen.getByText('Change password'));
    const type = (l: string, value: string) => fireEvent.change(screen.getByLabelText(l), { target: { value } });
    type('Current password', 'good');
    type('New password', 'better one');
    type('New password again', 'better two');
    fireEvent.click(screen.getByText('Save password'));
    expect(screen.getByRole('alert').textContent).toMatch(/aren’t the same/);
    replies['/api/admin'] = replies['/api/admin/password'] = { defaultPassword: false, log: [], rules: {}, texts: {} };
    type('New password again', 'better one');
    fireEvent.click(screen.getByText('Save password'));
    await tick();
    expect(calls.find((c) => c.path === '/api/admin/password')!.body).toEqual({ current: 'good', next: 'better one' });
    screen.getByText('You’ve set your own password.');
    // a lock and a hidden part
    replies['/api/admin'] = replies['/api/admin/rules'] = { defaultPassword: false, log: [], rules: { settings: true, hide: ['bots'] }, texts: {} };
    fireEvent.click(screen.getByRole('switch', { name: 'Settings and connections' }));
    await tick();
    expect(calls.find((c) => c.path === '/api/admin/rules')!.body).toEqual({ rules: { settings: true } });
    expect(useStore.getState().server!.rules).toEqual({ settings: true, hide: ['bots'] });
    expect(screen.getByRole('switch', { name: 'Bots' }).getAttribute('aria-checked')).toBe('false');
  });

  it('a click on words edits them instead of pressing; “Use the app” presses again', async () => {
    let pressed = 0;
    replies['/api/admin/texts'] = { texts: { Launch: 'Go' } };
    render(
      <>
        <button onClick={() => pressed++}>Launch</button>
        <div data-own>my chat</div>
        <button>Holiday plans</button>
        <AdminHost />
        <Toasts />
      </>,
    );
    useStore.setState({ server: { texts: {}, conversations: [{ title: 'Holiday plans' }] } } as any);
    act(() => useAdmin.setState({ key: 'k1', editing: true }));
    fireEvent.click(screen.getByText('Launch'));
    expect(pressed).toBe(0);
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Go' } });
    fireEvent.click(screen.getByText('Save'));
    await tick();
    expect(calls.find((c) => c.path === '/api/admin/texts')!.body).toEqual({ set: { Launch: 'Go' } });
    expect(screen.queryByLabelText('Text')).toBeNull();
    fireEvent.click(screen.getByText('my chat'));
    fireEvent.click(screen.getByText('Holiday plans'));
    expect(useAdmin.getState().found).toBeNull();
    fireEvent.click(screen.getByText('Use the app'));
    fireEvent.click(screen.getByText('Go'));
    expect(pressed).toBe(1);
    fireEvent.click(screen.getByLabelText('Turn off admin mode'));
    expect(screen.queryByText('Admin mode')).toBeNull();
    expect(useAdmin.getState().key).toBe('');
  });
});
