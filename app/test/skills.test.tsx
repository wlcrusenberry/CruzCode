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
    fireEvent.click(screen.getAllByRole('switch').at(-1)!);
    await tick();
    expect(calls.find((c) => c.path === '/api/skills/toggle')?.body).toEqual({ name: 'release-notes', enabled: false });
    fireEvent.click(screen.getByTitle('Remove'));
    expect(screen.getByText(/removes the skill’s folder.*restore it from Recently Deleted for 7 days/)).toBeTruthy();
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

describe('Skills: recommendations and GitHub links', () => {
  it('shows recommendations, adds one, and drafts a skill from repeated requests', async () => {
    replies['/api/skills'] = { skills: [] };
    replies['/api/skills/suggestions'] = {
      enabled: true,
      requests: 12,
      recommended: [{ id: 'catalog:csv-data-analysis', name: 'csv-data-analysis', description: 'Analyze data', reason: "You've worked on data and spreadsheets 5 times in the last month (csv, chart)." }],
      learned: [{ id: 'learned:abc', title: 'warehouse status report', examples: ['Write the weekly status report'], reason: "You've asked for this 3 times over 3 days." }],
    };
    render(<Skills />);
    await tick();
    expect(screen.getByText(/data and spreadsheets 5 times/)).toBeTruthy();
    replies['/api/skills/suggestions/accept'] = { skill: { name: 'csv-data-analysis' } };
    fireEvent.click(screen.getByRole('button', { name: /Add$/ }));
    await tick();
    expect(calls.find((c) => c.path === '/api/skills/suggestions/accept')?.body).toEqual({ id: 'catalog:csv-data-analysis' });
    replies['/api/skills/suggestions/accept'] = { draft: { name: 'warehouse-report', description: 'Weekly reports', body: '1. Do it' } };
    fireEvent.click(screen.getByRole('button', { name: /Create/ }));
    await tick();
    expect((screen.getByPlaceholderText('release-notes') as HTMLInputElement).value).toBe('warehouse-report');
  });

  it('pasting a GitHub link installs it; several skills ask which', async () => {
    replies['/api/skills'] = { skills: [] };
    replies['/api/skills/suggestions'] = { enabled: true, requests: 0, recommended: [], learned: [] };
    replies['/api/skills/install-url'] = { repo: 'acme/skills', choices: [{ path: 'skills/a', name: 'a', description: 'A' }, { path: 'skills/b', name: 'b', description: 'B' }] };
    render(<Skills />);
    await tick();
    const box = screen.getByLabelText('GitHub link to a skill');
    fireEvent.paste(box, { clipboardData: { getData: () => 'https://github.com/acme/skills' } });
    await tick();
    expect(calls.find((c) => c.path === '/api/skills/install-url')?.body).toEqual({ url: 'https://github.com/acme/skills' });
    expect(screen.getByText(/acme\/skills has 2 skills/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    replies['/api/skills/install-url'] = { repo: 'acme/skills', installed: [{ name: 'b' }] };
    fireEvent.click(screen.getByRole('button', { name: /Install 1/ }));
    await tick();
    expect(calls.filter((c) => c.path === '/api/skills/install-url').at(-1)?.body).toEqual({ url: 'https://github.com/acme/skills', pick: ['skills/b'] });
  });
});
