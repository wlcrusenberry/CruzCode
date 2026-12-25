import { expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BuildLogPanel, entriesOf, excerpt } from '../src/components/BuildLog';
import { useStore } from '../src/store';
import { replies } from './setup';

const TEXT = `CruzCode build log
${'='.repeat(78)}
[2026-12-25 07:41:02] REQUEST · App · qwen · yolo
    Make it build
[2026-12-25 07:41:05] FAILED · Bash · 1.3 s
    $ swift build
    ---
    <b>error</b>: cannot find PEFile
[2026-12-25 07:41:09] STEP · Read · 0.0 s
    file_path: a.swift
[2026-12-25 07:41:12] END · stopped by you · 10.0 s · 2 steps · no files changed
`;

it('splits the log into entries', () => {
  const e = entriesOf(TEXT);
  expect(e.map((x) => x.bad)).toEqual([false, true, false, false]);
  expect(e[1].body).toBe('$ swift build\n---\n<b>error</b>: cannot find PEFile');
  expect(excerpt(e)).toContain('cannot find PEFile');
});

it('shows, searches and filters the log, as plain text', async () => {
  useStore.setState({ conv: { id: 'c1', title: 'T', mode: 'project', folder: '/p', nodes: {}, current: null } as any, live: null });
  replies['/api/build-log'] = { file: '/x/p.log', text: TEXT, size: 400, more: false, earlier: null };
  render(<BuildLogPanel conv="c1" />);
  await screen.findByText(/REQUEST · App/);
  expect(document.querySelector('pre b')).toBeNull();
  fireEvent.click(screen.getByText(/1 problem/));
  screen.getByText(/FAILED · Bash/);
  expect(screen.queryByText(/STEP · Read/)).toBeNull();
  fireEvent.change(screen.getByPlaceholderText('Search the log'), { target: { value: 'zzz' } });
  screen.getByText('Nothing matches.');
});

it('says so when there is nothing yet', async () => {
  replies['/api/build-log'] = { file: '/x', text: '', size: 0, more: false, earlier: null };
  render(<BuildLogPanel conv="c2" />);
  await screen.findByText(/Nothing yet/);
});
