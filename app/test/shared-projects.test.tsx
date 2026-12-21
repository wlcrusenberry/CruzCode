// Settings → Instructions: shared memory needs agreeing to a notice; deleting a project asks whether everything goes;
// a chat started from a project page starts in Code mode.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SharedMemory } from '../src/components/Settings';
import { DeleteProjectDialog, ProjectPage } from '../src/components/Projects';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));

describe('shared memory', () => {
  it('is turned on only after agreeing to the notice', async () => {
    let saved: boolean | null = null;
    replies['/api/config'] = { ok: true };
    render(<SharedMemory on={false} onSaved={(v) => (saved = v)} />);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByText('Let chats see each other?')).toBeTruthy();
    const turnOn = screen.getByText('Turn on').closest('button')!;
    expect(turnOn.disabled).toBe(true);
    fireEvent.click(turnOn);
    expect(calls.some((c) => c.path === '/api/config' && c.body?.crossChat === true)).toBe(false);
    fireEvent.click(screen.getByLabelText(/I understand that my chats and projects will be shared/));
    expect(turnOn.disabled).toBe(false);
    fireEvent.click(turnOn);
    await tick();
    expect(calls.some((c) => c.path === '/api/config' && c.body?.crossChat === true)).toBe(true);
    expect(saved).toBe(true);
    expect(screen.queryByText('Let chats see each other?')).toBeNull();
  });

  it('cancelling the notice leaves it off; turning it off needs no notice', async () => {
    render(<SharedMemory on={false} onSaved={() => {}} />);
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(calls.some((c) => c.path === '/api/config')).toBe(false);
    let saved: boolean | null = null;
    render(<SharedMemory on={true} onSaved={(v) => (saved = v)} />);
    fireEvent.click(screen.getAllByRole('switch')[1]);
    await tick();
    expect(calls.some((c) => c.path === '/api/config' && c.body?.crossChat === false)).toBe(true);
    expect(saved).toBe(false);
  });
});

describe('deleting a project', () => {
  const plan = { chats: [{ id: 'c1', title: 'Pasta' }, { id: 'c2', title: 'Soup' }], knowledge: 1, attachments: 0, folders: [{ path: '/Users/me/Cruz-Vibe Projects/Recipes' }, { path: '/Users/me', kept: 'it holds more than this project' }] };

  it('asks whether everything goes, shows exactly which folders, and sends the choice', async () => {
    replies['/api/projects/p1/delete-plan'] = { plan };
    replies['/api/projects/p1/delete'] = { ok: true, trashed: 't1' };
    render(<DeleteProjectDialog id="p1" name="Recipes" onClose={() => {}} />);
    await tick();
    expect(screen.getByText(/Do you also want to delete all the data and files/)).toBeTruthy();
    expect(screen.getByText('/Users/me/Cruz-Vibe Projects/Recipes')).toBeTruthy();
    expect(screen.getByText(/because it holds more than this project/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Yes, delete everything/));
    fireEvent.click(screen.getByText('Delete everything'));
    await tick();
    expect(calls.find((c) => c.path === '/api/projects/p1/delete')?.body).toEqual({ everything: true });
  });

  it('by default deletes just the project', async () => {
    replies['/api/projects/p1/delete-plan'] = { plan };
    replies['/api/projects/p1/delete'] = { ok: true, trashed: 't1' };
    render(<DeleteProjectDialog id="p1" name="Recipes" onClose={() => {}} />);
    await tick();
    fireEvent.click(screen.getByText('Delete project'));
    await tick();
    expect(calls.find((c) => c.path === '/api/projects/p1/delete')?.body).toEqual({ everything: false });
  });

  it('a phone or other remote browser is not offered deleting files', async () => {
    useStore.setState({ remote: true } as any);
    replies['/api/projects/p1/delete-plan'] = { plan };
    render(<DeleteProjectDialog id="p1" name="Recipes" onClose={() => {}} />);
    await tick();
    expect(screen.queryByText(/Yes, delete everything/)).toBeNull();
    useStore.setState({ remote: false } as any);
  });
});

describe('a project page', () => {
  it('starts new chats in Code mode, in the project folder', () => {
    const server: any = { activeProfile: 'P', profiles: [], conn: {}, conversations: [], projects: [{ id: 'p1', name: 'Recipes', description: '', instructions: '', folder: null, knowledge: [], createdAt: 0, updatedAt: 0 }] };
    useStore.setState({ server, draft: { ...useStore.getState().draft, mode: 'chat' } } as any);
    render(<ProjectPage id="p1" />);
    expect(useStore.getState().draft.mode).toBe('project');
    expect(useStore.getState().draft.projectId).toBe('p1');
    expect(screen.getByText('New project folder')).toBeTruthy();
  });
});
