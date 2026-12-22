// "Install Java?": in the chat, as a dialog, on a paired phone, and the list in Settings.
import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { InstallButtons, InstallDetails, InstallHost } from '../src/components/InstallAsk';
import { SoftwareSettings } from '../src/components/Software';
import { useInstalls } from '../src/lib/installs';
import { handleEvent, useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const req: any = { kind: 'choose', question: 'Install Java?', options: ['Install', 'Not now'], def: 0, install: { id: 'java', name: 'Java', why: 'Runs Java programs.', size: 'about 200 MB', from: 'adoptium.net', items: [{ name: 'recharts', about: '<b>charts</b>' }] } };
beforeEach(() => (useStore.setState({ remote: false } as any), useInstalls.setState({ asks: [], progress: {} })));

describe('New software', () => {
  it('says what, why, how big and from where, as plain text', () => {
    render(<InstallDetails req={req} />);
    for (const t of ['Runs Java programs.', 'about 200 MB', 'adoptium.net', 'recharts']) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText(/<b>charts<\/b>/)).toBeTruthy();
  });
  it('is a dialog when no reply is running, and goes away once answered', async () => {
    render(<InstallHost />);
    act(() => handleEvent({ type: 'install_ask', id: 'ask1', req }));
    expect(screen.getByText('Install Java?')).toBeTruthy();
    fireEvent.click(screen.getByText('Install'));
    await tick();
    expect(calls.find((c) => c.path === '/api/answer')?.body).toEqual({ id: 'ask1', value: 0 });
    act(() => handleEvent({ type: 'install_done', id: 'ask1' }));
    expect(screen.queryByText('Install Java?')).toBeNull();
  });
  it('closing the dialog means Not now', async () => {
    render(<InstallHost />);
    act(() => handleEvent({ type: 'install_ask', id: 'ask2', req: { ...req, options: ['Install', 'Always for this app', 'Not now'] } }));
    fireEvent.click(screen.getByLabelText('Close'));
    await tick();
    expect(calls.find((c) => c.path === '/api/answer')?.body).toEqual({ id: 'ask2', value: 2 });
  });
  it('a paired phone can only turn it down', () => {
    useStore.setState({ remote: true } as any);
    render(<InstallButtons id="a" req={req} />);
    expect(screen.queryByText('Install')).toBeNull();
    expect(screen.getByText('Not now')).toBeTruthy();
    expect(screen.getByText(/on the computer/)).toBeTruthy();
  });
  it('Settings: install shows progress, then a failure in full', async () => {
    replies['/api/software'] = { software: [{ id: 'java', name: 'Java', why: 'Runs Java.', from: 'adoptium.net', size: 'about 200 MB', where: 'none', version: '', bytes: 0, canInstall: true }, { id: 'go', name: 'Go', why: 'Runs Go.', from: 'go.dev', where: 'cruzcode', version: '1.27.5', bytes: 5e6, canInstall: true }] };
    render(<SoftwareSettings />);
    await tick();
    expect(screen.getByLabelText('Remove Go')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Install Java'));
    act(() => handleEvent({ type: 'software', id: 'java', text: 'Downloading Java: 35%' }));
    expect(screen.getByText('Downloading Java: 35%')).toBeTruthy();
    act(() => handleEvent({ type: 'software', id: 'java', done: true, ok: false, error: 'No space left' }));
    await tick();
    expect(screen.getByText(/Not installed: No space left/)).toBeTruthy();
  });
});
