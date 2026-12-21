// What you type stays with its own chat, and Escape does one thing at a time: close a menu, close the top dialog,
// or stop the reply, never all three.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Composer } from '../src/components/Composer';
import { Menu, Modal } from '../src/components/ui';
import { calls } from './setup';

const chat = (id: string) => ({ id, title: id, mode: 'chat', folder: null, nodes: {}, current: null }) as any;
const box = () => screen.getByPlaceholderText('How can I help you today?') as HTMLTextAreaElement;

describe('drafts', () => {
  it('keeps a draft per chat, and never carries it into another chat', () => {
    const { rerender } = render(<Composer key="a" conv={chat('a')} />);
    fireEvent.change(box(), { target: { value: 'for chat A' } });
    rerender(<Composer key="b" conv={chat('b')} />);
    expect(box().value).toBe('');
    fireEvent.change(box(), { target: { value: 'for chat B' } });
    rerender(<Composer key="a" conv={chat('a')} />);
    expect(box().value).toBe('for chat A');
    rerender(<Composer key="b" conv={chat('b')} />);
    expect(box().value).toBe('for chat B');
  });
});

describe('Escape', () => {
  it('in a dialog opened from another dialog, closes only the top one', () => {
    function Two() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(true);
      return (
        <>
          {outer && <Modal title="Settings" onClose={() => setOuter(false)}>outer</Modal>}
          {inner && <Modal title="Delete repository" onClose={() => setInner(false)}>inner</Modal>}
        </>
      );
    }
    render(<Two />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText('Delete repository')).toBeNull();
    expect(screen.getByText('Settings')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText('Settings')).toBeNull();
  });

  it('with a menu open in a dialog, closes the menu and leaves the dialog', async () => {
    let closed = false;
    render(
      <Modal title="Settings" onClose={() => (closed = true)}>
        <Menu trigger={() => <button>More</button>} items={[{ label: 'Rename' }]} />
      </Modal>,
    );
    fireEvent.click(screen.getByText('More'));
    expect(screen.getByText('Rename')).toBeTruthy();
    await act(async () => void fireEvent.keyDown(window, { key: 'Escape' }));
    expect(screen.queryByText('Rename')).toBeNull();
    expect(closed).toBe(false);
  });

  it('closing a menu never reaches the window\'s Escape (which stops a streaming reply)', async () => {
    let reached = 0;
    const appKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && reached++;
    window.addEventListener('keydown', appKey);
    try {
      render(<Menu trigger={() => <button>Model</button>} items={[{ label: 'qwen' }]} />);
      fireEvent.click(screen.getByText('Model'));
      await act(async () => void fireEvent.keyDown(window, { key: 'Escape' }));
      expect(reached).toBe(0);
      expect(calls.some((c) => c.path === '/api/stop')).toBe(false);
    } finally {
      window.removeEventListener('keydown', appKey);
    }
  });
});
