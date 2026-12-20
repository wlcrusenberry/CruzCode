// Settings → GitHub: install Git or the GitHub CLI in a terminal window, then notice when it's there.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { GitTools, toolDone, type ToolsInfo } from '../src/components/GitTools';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));

describe('Git tools', () => {
  it('offers to install what is missing, waits, and notices when it is done', async () => {
    replies['/api/github/install'] = { ok: true };
    let next: ToolsInfo = { git: true, ghInstalled: false, ghCli: false, platform: 'darwin' };
    const reload = async () => next;
    render(<GitTools info={{ git: true, ghInstalled: false, ghCli: false, platform: 'darwin' }} reload={reload} />);
    expect(screen.queryByText('Install Git')).toBeNull();
    fireEvent.click(screen.getByText('Install GitHub CLI'));
    await tick();
    expect(calls.find((c) => c.path === '/api/github/install')?.body).toEqual({ tool: 'gh' });
    expect(screen.getByRole('status').textContent).toMatch(/Terminal window opened/);
    // still installing: keeps waiting
    fireEvent.click(screen.getByText('Check now'));
    await tick();
    expect(screen.queryByRole('status')).toBeTruthy();
    // installed and signed in: done
    next = { git: true, ghInstalled: true, ghCli: true, platform: 'darwin' };
    fireEvent.click(screen.getByText('Check now'));
    await tick();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows Install Git, Sign in, and PowerShell on Windows', async () => {
    render(<GitTools info={{ git: false, ghInstalled: true, ghCli: false, platform: 'win32' }} reload={async () => undefined} />);
    expect(screen.getByText('Install Git')).toBeTruthy();
    expect(screen.getByText('Sign in')).toBeTruthy();
    expect(screen.getByText('Installed, not signed in yet.')).toBeTruthy();
    replies['/api/github/install'] = { ok: true };
    fireEvent.click(screen.getByText('Install Git'));
    await tick();
    expect(screen.getByRole('status').textContent).toMatch(/PowerShell window opened/);
  });

  it('knows when each install is finished', () => {
    const i = (o: Partial<ToolsInfo>): ToolsInfo => ({ git: false, ghInstalled: false, ghCli: false, ...o });
    expect(toolDone('git', i({ git: true }))).toBe(true);
    expect(toolDone('gh', i({ ghInstalled: true }))).toBe(false); // still signing in
    expect(toolDone('gh', i({ ghInstalled: true, ghCli: true }))).toBe(true);
    expect(toolDone('gh-login', i({ ghCli: true }))).toBe(true);
  });
});
