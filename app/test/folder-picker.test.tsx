// Docker's folder picker: lists the shared projects folder, goes into folders, makes one, returns the choice.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FolderPicker } from '../src/components/FolderPicker';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 30)));

describe('Folder picker (Docker)', () => {
  it('browses, makes a folder and returns it', async () => {
    replies['/api/dirs'] = { path: '/projects', top: '/projects', dirs: ['site', 'api'] };
    let chosen: string | null | undefined;
    render(<FolderPicker prompt="Choose the project folder" done={(p) => (chosen = p)} />);
    await tick();
    expect(screen.getByText('site')).toBeTruthy();
    replies['/api/mkdir'] = { path: '/projects/new-app' };
    replies['/api/dirs'] = { path: '/projects/new-app', top: '/projects', dirs: [] };
    fireEvent.change(screen.getByPlaceholderText('New folder name'), { target: { value: 'new-app' } });
    fireEvent.click(screen.getByText('New folder'));
    await tick();
    expect(calls.find((c) => c.path === '/api/mkdir')?.body).toEqual({ parent: '/projects', name: 'new-app' });
    expect(screen.getByText('No folders here yet.')).toBeTruthy();
    fireEvent.click(screen.getByText('Use this folder'));
    expect(chosen).toBe('/projects/new-app');
  });
});
