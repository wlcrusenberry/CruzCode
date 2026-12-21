// Components: a broken piece doesn't take the window down, an interrupted reply offers Continue, and shortcuts are
// shown the way this system writes them.
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { Message } from '../src/components/Message';
import { ShortcutList } from '../src/components/Settings';
import { kbd } from '../src/lib/platform';
import type { Conversation, Node } from '../src/types';
import { calls } from './setup';

function Boom(): JSX.Element {
  throw new Error('kaboom');
}

describe('ErrorBoundary', () => {
  it('shows the error in place and keeps the rest', () => {
    const quiet = console.error;
    console.error = () => {};
    render(
      <div>
        <p>still here</p>
        <ErrorBoundary label="This message">
          <Boom />
        </ErrorBoundary>
      </div>,
    );
    console.error = quiet;
    expect(screen.getByText('still here')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/This message couldn't be shown.*kaboom/);
    expect(screen.getByText('Try again')).toBeTruthy();
  });
});

const user: Node = { id: 'u', parent: null, role: 'user', createdAt: 1, content: 'Write a long story' };
const reply = (extra: Partial<Node>): Node => ({ id: 'a', parent: 'u', role: 'assistant', createdAt: 2, content: 'Once upon a time', blocks: [{ t: 'text', text: 'Once upon a time' } as any], ...extra });
const conv = (a: Node): Conversation => ({ id: 'c1', title: 't', createdAt: 1, updatedAt: 2, mode: 'chat', nodes: { u: user, a }, current: 'a' }) as Conversation;
const versionOf = () => ({ version: 1, versions: 1 });

describe('Message', () => {
  it('an interrupted reply says so and Continue asks the model to carry on', async () => {
    const a = reply({ interrupted: true });
    render(<Message node={a} conv={conv(a)} isLast versionOf={versionOf} />);
    expect(screen.getByText(/closed before this reply finished/)).toBeTruthy();
    fireEvent.click(screen.getByText('Continue'));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls.find((c) => c.path === '/api/send')?.body).toMatchObject({ conv: 'c1', text: expect.stringMatching(/^Continue where you left off/) });
  });

  it('a finished reply has no banner; text renders', () => {
    const a = reply({});
    render(<Message node={a} conv={conv(a)} isLast versionOf={versionOf} />);
    expect(screen.queryByText(/closed before this reply finished/)).toBeNull();
    expect(screen.getByText('Once upon a time')).toBeTruthy();
  });

  it('an error reply shows the error', () => {
    const a = reply({ error: 'The model server stopped answering', content: '', blocks: [] });
    render(<Message node={a} conv={conv(a)} isLast versionOf={versionOf} />);
    expect(screen.getByText(/The model server stopped answering/)).toBeTruthy();
  });
});

describe('shortcuts', () => {
  it('are written for this system (jsdom is not a Mac: Ctrl)', () => {
    expect(kbd('⌘ ⇧ O')).toBe('Ctrl+Shift+O');
    expect(kbd('⌘↩')).toBe('Ctrl+Enter');
    expect(kbd('⌘ .  or  Esc')).toBe('Ctrl+.  or  Esc');
    render(<ShortcutList />);
    expect(screen.getByText('Ctrl+N')).toBeTruthy();
    expect(screen.queryByText(/⌘/)).toBeNull();
  });
});

describe('Background', () => {
  it('no built-in picture: the default and the old "default" choice are plain; uploads still work', async () => {
    const { backgroundUrl } = await import('../src/components/Settings');
    expect(backgroundUrl('none')).toBe(null);
    expect(backgroundUrl('default')).toBe(null);
    expect(backgroundUrl('custom:abc')).toMatch(/^\/api\/backgrounds\/file\?id=abc/);
  });
});
