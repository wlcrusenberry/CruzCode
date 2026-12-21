// The store: replies streaming in several chats at once, each kept apart, and stopping the right one.
import { describe, expect, it, beforeEach } from 'vitest';
import { useStore, handleEvent, stopConversation } from '../src/store';
import { calls } from './setup';

const text = (conv: string) => (useStore.getState().lives[conv]?.blocks ?? []).map((b: any) => b.text ?? '').join('');

describe('parallel replies', () => {
  beforeEach(() => useStore.setState({ lives: {}, live: null, convId: 'A', conv: null, toasts: [] }));

  it('keeps each conversation\'s streaming text apart and follows the open chat', () => {
    handleEvent({ type: 'turn_start', conv: 'A', node: 'a1' });
    handleEvent({ type: 'turn_start', conv: 'B', node: 'b1' });
    handleEvent({ type: 'ev', conv: 'A', node: 'a1', e: { type: 'text', text: 'apples ' } });
    handleEvent({ type: 'ev', conv: 'B', node: 'b1', e: { type: 'text', text: 'boats ' } });
    handleEvent({ type: 'ev', conv: 'A', node: 'a1', e: { type: 'text', text: 'again' } });
    expect(text('A')).toBe('apples again');
    expect(text('B')).toBe('boats ');
    expect(useStore.getState().live?.conv).toBe('A');
    // B finishes: A keeps streaming
    handleEvent({ type: 'turn_end', conv: 'B', node: 'b1' });
    expect(useStore.getState().lives.B).toBeUndefined();
    expect(useStore.getState().live?.conv).toBe('A');
    handleEvent({ type: 'status', conv: 'A', node: 'a1', text: 'Validating…' });
    expect(useStore.getState().live?.status).toBe('Validating…');
    handleEvent({ type: 'turn_end', conv: 'A', node: 'a1' });
    expect(useStore.getState().live).toBeNull();
  });

  it('restores every running reply on reconnect', () => {
    handleEvent({ type: 'hello', state: { conversations: [] }, previewToken: 'p', runs: [{ conv: 'A', node: 'a1', blocks: [{ t: 'text', text: 'so far' }], status: 'Thinking…' }, { conv: 'C', node: 'c1', blocks: [], status: null }] });
    expect(Object.keys(useStore.getState().lives).sort()).toEqual(['A', 'C']);
    expect(text('A')).toBe('so far');
    expect(useStore.getState().live?.node).toBe('a1');
  });

  it('a new reply in the same chat replaces the finished one', () => {
    handleEvent({ type: 'ev', conv: 'A', node: 'a1', e: { type: 'text', text: 'old' } });
    handleEvent({ type: 'ev', conv: 'A', node: 'a2', e: { type: 'text', text: 'new' } });
    expect(text('A')).toBe('new');
  });

  it('stops only the open conversation', async () => {
    await stopConversation();
    expect(calls.at(-1)).toEqual({ path: '/api/stop', body: { conv: 'A' } });
    await stopConversation('B');
    expect(calls.at(-1)).toEqual({ path: '/api/stop', body: { conv: 'B' } });
  });

  it('offers an update the engine found', async () => {
    // idle: the update window, with what's new
    useStore.setState({ modal: null, lives: {} } as any);
    handleEvent({ type: 'update', update: { version: '9.9.9', notes: 'Fixes' } });
    await new Promise((r) => setTimeout(r, 50));
    expect((useStore.getState().modal as any)?.update?.version).toBe('9.9.9');
    // a reply running: only a small notice, so nothing interrupts it
    useStore.setState({ modal: null, lives: { c1: {} } } as any);
    handleEvent({ type: 'update', update: { version: '9.9.10' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(useStore.getState().modal).toBe(null);
    const t = useStore.getState().toasts.at(-1);
    expect(t?.text).toMatch(/9\.9\.10 is available/);
    expect(t?.action?.label).toBe("See what's new");
    t?.action?.run();
    expect((useStore.getState().modal as any)?.update?.version).toBe('9.9.10');
    useStore.setState({ modal: null, lives: {} } as any);
  });
});
