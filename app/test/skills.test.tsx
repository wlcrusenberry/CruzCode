// Settings → Skills: list, turn off, write a new one, remove one only after confirming.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Skills } from '../src/components/Skills';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const list = [
  { name: 'build-app', description: 'Scaffold apps', source: 'built-in', enabled: true, files: 1, dir: '/r/build-app' },
  { name: 'release-notes', description: 'Write release notes', source: 'yours', enabled: true, files: 3, dir: '/h/release-notes' },
];

describe('Skills', () => {
  it('lists skills, toggles one off, and removes yours only after confirming', async () => {
    replies['/api/skills'] = { skills: list };
    render(<Skills />);
    await tick();
    expect(screen.getByText('build-app')).toBeTruthy();
    expect(screen.getByText('Built in')).toBeTruthy();
    expect(screen.getAllByTitle('Remove')).toHaveLength(1); // built-in skills can't be removed
    fireEvent.click(screen.getAllByRole('switch')[1]);
    await tick();
    expect(calls.find((c) => c.path === '/api/skills/toggle')?.body).toEqual({ name: 'release-notes', enabled: false });
    fireEvent.click(screen.getByTitle('Remove'));
    expect(screen.getByText(/deletes the skill’s folder/)).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/skills/delete')).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' }).at(-1)!);
    await tick();
    expect(calls.find((c) => c.path === '/api/skills/delete')?.body).toEqual({ name: 'release-notes' });
  });

  it('writes a new skill', async () => {
    replies['/api/skills'] = { skills: [] };
    replies['/api/skills/create'] = { ok: true };
    render(<Skills />);
    await tick();
    fireEvent.click(screen.getByText('Write a skill'));
    fireEvent.change(screen.getByPlaceholderText('release-notes'), { target: { value: 'haiku' } });
    fireEvent.change(screen.getByPlaceholderText(/Write release notes from the git history/), { target: { value: 'When asked for a haiku' } });
    fireEvent.change(screen.getByPlaceholderText(/Run git log/), { target: { value: '5-7-5' } });
    fireEvent.click(screen.getByText('Add skill'));
    await tick();
    expect(calls.find((c) => c.path === '/api/skills/create')?.body).toEqual({ name: 'haiku', description: 'When asked for a haiku', body: '5-7-5' });
  });
});
