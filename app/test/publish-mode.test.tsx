// The header Chat/Code toggle (always reflects mode) and Publish-to-GitHub from the chat.
import { describe, expect, it, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PublishModal } from '../src/components/Dialogs';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const projectConv = { id: 'c1', mode: 'project', folder: '/Users/me/Cruz-Vibe Projects/timer', title: 'timer', nodes: {}, current: null };

beforeEach(() => useStore.setState({ conv: projectConv as any }));

describe('Publish to GitHub from the chat', () => {
  it('offers to create a repo and push when GitHub is connected and there is no remote', async () => {
    replies['/api/github'] = { github: { login: 'warren' }, git: true };
    replies['/api/git/status'] = { status: { repo: true, branch: 'main', remotes: [], files: [{ path: 'a.js' }], lastCommit: null } };
    replies['/api/github/create-repo'] = { repo: { fullName: 'warren/timer' }, pushed: true, note: '' };
    render(<PublishModal />);
    await tick();
    expect(screen.getByText(/Create a repository as/)).toBeTruthy();
    expect((screen.getByPlaceholderText('my-project') as HTMLInputElement).value).toBe('timer');
    fireEvent.click(screen.getByRole('button', { name: /Create & push/ }));
    await tick();
    const call = calls.find((c) => c.path === '/api/github/create-repo');
    expect(call?.body).toMatchObject({ conv: 'c1', name: 'timer', private: true });
  });

  it('pushes to an existing remote, committing changes first', async () => {
    replies['/api/github'] = { github: { login: 'warren' }, git: true };
    replies['/api/git/status'] = { status: { repo: true, branch: 'main', remotes: [{ name: 'origin', url: 'https://github.com/warren/timer.git' }], files: [{ path: 'a.js' }], ahead: 0 } };
    replies['/api/git/commit'] = { ok: true };
    replies['/api/git/push'] = { ok: true };
    render(<PublishModal />);
    await tick();
    expect(screen.getByText(/github\.com\/warren\/timer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Commit & push/ }));
    await tick();
    expect(calls.some((c) => c.path === '/api/git/commit')).toBe(true);
    expect(calls.some((c) => c.path === '/api/git/push')).toBe(true);
  });

  it('points to Settings when GitHub is not connected and there is no remote', async () => {
    replies['/api/github'] = { github: null, git: true };
    replies['/api/git/status'] = { status: { repo: true, branch: 'main', remotes: [], files: [] } };
    render(<PublishModal />);
    await tick();
    expect(screen.getByText('Connect GitHub')).toBeTruthy();
    expect(screen.getByPlaceholderText('https://github.com/you/repo.git')).toBeTruthy();
  });

  it('asks to switch to Code mode when the chat has no project folder', async () => {
    useStore.setState({ conv: { id: 'c2', mode: 'chat', folder: null, nodes: {}, current: null } as any });
    replies['/api/github'] = { github: { login: 'warren' }, git: true };
    render(<PublishModal />);
    await tick();
    expect(screen.getByText(/Switch this chat to Code mode first/)).toBeTruthy();
  });
});
