// Chat → Code mode in one click: when to offer it, and what the button does.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Message } from '../src/components/Message';
import { offersCode } from '../src/lib/tocode';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const conv = (mode: 'chat' | 'project', userText: string, reply: string): any => ({
  id: 'c1',
  title: 'Timer',
  mode,
  current: 'a1',
  nodes: {
    u1: { id: 'u1', parent: null, role: 'user', content: userText, createdAt: 1 },
    a1: { id: 'a1', parent: 'u1', role: 'assistant', content: reply, blocks: [{ t: 'text', text: reply }], createdAt: 2 },
  },
});
const show = (c: any) => render(<Message node={c.nodes.a1} conv={c} isLast versionOf={() => ({ version: 1, versions: 1 })} />);

describe('Do it in Code mode', () => {
  it('knows which requests need to run something', () => {
    for (const t of ['Build it into a DMG', 'install express for me', 'compile this to an exe', 'run the tests', 'npm install', 'set up a Python venv'])
      expect(offersCode(t, 'Here is the code.'), t).toBe(true);
    for (const t of ['What is a closure?', 'Write me a poem', 'Explain this regex']) expect(offersCode(t, 'Sure.'), t).toBe(false);
    expect(offersCode('Make my app', 'Click Do it in Code mode below and I will build it.')).toBe(true);
  });

  it('shows under a chat reply that needs it, and moves the chat to Code mode and redoes the request', async () => {
    replies['/api/conversations/c1/to-code'] = { folder: '/Users/me/Cruz Projects/Timer', created: true, turn: { conv: 'c1', node: 'a2' } };
    show(conv('chat', 'Build my timer into a DMG', 'Here is the plan.'));
    fireEvent.click(screen.getByRole('button', { name: /Do it in Code mode/ }));
    await tick();
    expect(calls.find((c) => c.path === '/api/conversations/c1/to-code')?.body).toEqual({ rerun: true });
  });

  it('stays out of the way for plain questions and in Code mode', () => {
    const a = show(conv('chat', 'What is a closure?', 'A function with its scope.'));
    expect(screen.queryByRole('button', { name: /Do it in Code mode/ })).toBeNull();
    a.unmount();
    show(conv('project', 'Build it into a DMG', 'Built.'));
    expect(screen.queryByRole('button', { name: /Do it in Code mode/ })).toBeNull();
  });
});
