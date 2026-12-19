// GitHub repositories: deleting needs the exact owner/name typed, and backs up first by default.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { GitHubRepos } from '../src/components/GitHubRepos';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const repo = { fullName: 'me/proj', name: 'proj', owner: 'me', private: true, description: 'A project', homepage: '', url: 'u', html: 'h', updated: '', defaultBranch: 'main', archived: false, fork: false, admin: true };

describe('GitHubRepos', () => {
  it('deletes only after the full name is typed, with a backup', async () => {
    replies['/api/github/repos'] = { repos: [repo, { ...repo, fullName: 'org/other', name: 'other', admin: false }] };
    replies['/api/github/branches'] = { branches: ['main', 'dev'] };
    replies['/api/github/repos/delete'] = { deleted: 'me/proj', backup: '/b/me__proj.git' };
    render(<GitHubRepos login="me" busy="" onClone={() => {}} />);
    await tick();
    const manage = screen.getAllByTitle(/Manage|admin/);
    expect((manage[1] as HTMLButtonElement).disabled).toBe(true); // not an admin: can't manage or delete
    fireEvent.click(manage[0]);
    await tick();
    fireEvent.click(screen.getByText('Delete…'));
    const del = screen.getByRole('button', { name: /Delete this repository/ }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    const input = screen.getByLabelText('Repository name to confirm');
    fireEvent.change(input, { target: { value: 'proj' } });
    expect(del.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'me/proj' } });
    expect(del.disabled).toBe(false);
    fireEvent.click(del);
    await tick();
    expect(calls.find((c) => c.path === '/api/github/repos/delete')?.body).toEqual({ repo: 'me/proj', confirm: 'me/proj', backup: true });
    expect(screen.queryByText('me/proj')).toBeNull();
  });

  it('creates a repository', async () => {
    replies['/api/github/repos'] = { repos: [] };
    replies['/api/github/owners'] = { owners: ['me', 'acme'] };
    replies['/api/github/repos/create'] = { repo: { ...repo, fullName: 'acme/new-thing', name: 'new-thing' } };
    render(<GitHubRepos login="me" busy="" onClone={() => {}} />);
    await tick();
    fireEvent.click(screen.getByText('New repository'));
    await tick();
    fireEvent.change(screen.getByDisplayValue('me'), { target: { value: 'acme' } });
    fireEvent.change(screen.getByPlaceholderText('my-project'), { target: { value: 'new-thing' } });
    fireEvent.click(screen.getByText('Create repository'));
    await tick();
    expect(calls.find((c) => c.path === '/api/github/repos/create')?.body).toMatchObject({ owner: 'acme', name: 'new-thing', private: true, readme: true });
    expect(screen.getByText('Created acme/new-thing')).toBeTruthy();
  });
});
