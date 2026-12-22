// What the 0.1.0 review found in the interface: each of these once lost something the user wrote, or didn't ask.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AskHost, PreviewLinks, askText, sure } from '../src/components/Ask';
import { BotPage } from '../src/components/Bots';
import { LINKS } from '../src/lib/links';
import { Composer } from '../src/components/Composer';
import { Markdown, parts } from '../src/components/Markdown';
import { NewProjectModal, ProjectPage } from '../src/components/Projects';
import { Modal, Button } from '../src/components/ui';
import { baseName } from '../src/lib/platform';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
const chat = (id: string) => ({ id, title: id, mode: 'chat', folder: null, nodes: {}, current: null }) as any;
const box = () => document.getElementById('composer') as HTMLTextAreaElement;
const real = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = real;
});

describe('questions', () => {
  it('nothing uses the browser’s confirm, prompt or alert, which don’t ask in the desktop app', () => {
    const bad: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.tsx?$/.test(e.name)) fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => !/^\s*(\/\/|\*)/.test(l) && /(?<![\w.$'])(window\.)?(confirm|prompt|alert)\(/.test(l) && bad.push(`${f}:${i + 1}`));
      }
    };
    walk(path.resolve('app/src'));
    expect(bad).toEqual([]);
  });
  it('waits for the answer; Escape is no', async () => {
    render(<AskHost />);
    let got: any = 'waiting';
    act(() => void sure('Delete it? It stays 7 days.', 'Delete').then((x) => (got = x)));
    await tick();
    expect(got).toBe('waiting');
    expect(screen.getByRole('dialog', { name: 'Delete it?' })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Cancel');
    fireEvent.keyDown(window, { key: 'Escape' });
    await tick();
    expect(got).toBe(false);
    act(() => void askText('Rename main', 'Rename', 'main').then((x) => (got = x)));
    await tick();
    fireEvent.change(screen.getByLabelText('Rename main', { selector: 'input' }), { target: { value: ' dev ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await tick();
    expect(got).toBe('dev');
  });
  it('a preview’s link opens only after a yes, and only from a preview', async () => {
    render(<><AskHost /><PreviewLinks /><iframe title="p" /></>);
    const from = (source: any) => act(() => void window.dispatchEvent(new MessageEvent('message', { data: { cruzOpen: 'https://example.com/x' }, source })));
    from(window);
    await tick();
    expect(screen.queryByRole('dialog')).toBeNull();
    from(document.querySelector('iframe')!.contentWindow);
    await tick();
    expect(screen.getByRole('dialog').textContent).toContain('https://example.com/x');
    expect(calls.some((c) => c.path === '/api/open')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await tick();
    expect(calls.find((c) => c.path === '/api/open')?.body).toEqual({ kind: 'url', target: 'https://example.com/x' });
  });
});

describe('what you write is kept', () => {
  const failSend = () => {
    globalThis.fetch = vi.fn(async (u: any, o: any) => (String(u).includes('/api/send') ? new Response('{"error":"no"}', { status: 500 }) : real(u, o))) as any;
  };
  it('a failed send brings back the text and files, even after switching chats, and keeps what was typed since', async () => {
    replies['/api/upload'] = { attachment: { id: 'a1', name: 'n.txt', kind: 'text', size: 1 } };
    const { rerender } = render(<Composer key="f1" conv={chat('f1')} />);
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'n.txt')] } });
    await tick();
    fireEvent.change(box(), { target: { value: 'my long question' } });
    failSend();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('');
    fireEvent.change(box(), { target: { value: 'and more' } });
    rerender(<Composer key="f2" conv={chat('f2')} />);
    await tick();
    expect(box().value).toBe('');
    rerender(<Composer key="f1" conv={chat('f1')} />);
    expect(box().value).toBe('my long question\n\nand more');
    expect(screen.getByText('n.txt')).toBeTruthy();
  });
  it('an upload that ends while you look at another chat is done when you come back', async () => {
    replies['/api/upload'] = { attachment: { id: 'a2', name: 'u.txt', kind: 'text', size: 1 } };
    const { rerender } = render(<Composer key="u1" conv={chat('u1')} />);
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'u.txt')] } });
    rerender(<Composer key="u2" conv={chat('u2')} />);
    await tick();
    rerender(<Composer key="u1" conv={chat('u1')} />);
    expect(screen.getByText('u.txt')).toBeTruthy();
    expect(screen.queryByText('Uploading…')).toBeNull();
  });
  it('editing an old message leaves your draft alone; a failed edit stays an edit', async () => {
    const c = chat('e1');
    const { rerender } = render(<Composer conv={c} />);
    fireEvent.change(box(), { target: { value: 'half a thought' } });
    rerender(<Composer conv={c} editing={{ id: 'n1', text: 'old words' }} />);
    expect(box().value).toBe('old words');
    failSend();
    fireEvent.keyDown(box(), { key: 'Enter' });
    await tick();
    expect(box().value).toBe('old words');
    rerender(<Composer conv={c} />);
    expect(box().value).toBe('half a thought');
  });
  it('project instructions are saved when the page is left', async () => {
    useStore.setState({ server: { projects: [{ id: 'p1', name: 'One', description: '', instructions: '', knowledge: [], updatedAt: 0 }], conversations: [], profiles: [], conn: {}, home: '/h', bots: [] } as any });
    const { unmount } = render(<ProjectPage id="p1" />);
    fireEvent.change(screen.getByPlaceholderText(/Use TypeScript/), { target: { value: 'Be brief' } });
    unmount();
    await tick();
    expect(calls.filter((c) => c.path === '/api/projects/p1/update').map((c) => c.body)).toEqual([{ instructions: 'Be brief' }]);
  });
  it('instructions that couldn’t be saved are tried again and still there later', async () => {
    useStore.setState({ server: { projects: [{ id: 'p2', name: 'Two', description: '', instructions: '', knowledge: [], updatedAt: 0 }], conversations: [], profiles: [], conn: {}, home: '/h', bots: [] } as any });
    replies['/api/projects/p2/update'] = { __status: 500, error: 'busy' };
    const { unmount } = render(<ProjectPage id="p2" />);
    const area = () => screen.getByPlaceholderText(/Use TypeScript/) as HTMLTextAreaElement;
    fireEvent.change(area(), { target: { value: 'Keep me' } });
    fireEvent.blur(area());
    await tick();
    unmount();
    await tick();
    expect(calls.filter((c) => c.path === '/api/projects/p2/update')).toHaveLength(2);
    replies['/api/projects/p2/update'] = {};
    render(<ProjectPage id="p2" />);
    expect(area().value).toBe('Keep me');
  });
  it('an untouched bot page follows changes made elsewhere; an edited one keeps your words', async () => {
    const bot = (description: string) => ({ id: 'b7', name: 'Tea', icon: 'bot', color: 'clay', description, instructions: '', greeting: '', starters: [], webSearch: false, artifacts: false, skills: [], knowledge: [], schedules: [] });
    const server = (d: string) => useStore.setState({ server: { projects: [], conversations: [], profiles: [], conn: {}, home: '/h', bots: [bot(d)] } as any });
    server('first');
    render(<BotPage id="b7" />);
    act(() => server('from the phone'));
    const field = screen.getByDisplayValue('from the phone');
    fireEvent.change(field, { target: { value: 'mine' } });
    act(() => server('phone again'));
    expect(screen.getByDisplayValue('mine')).toBeTruthy();
  });
  it('pressing Enter twice makes one project', async () => {
    replies['/api/projects'] = { project: { id: 'p9' } };
    render(<NewProjectModal />);
    const name = document.querySelector('input')!;
    fireEvent.change(name, { target: { value: 'Garden' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    fireEvent.keyDown(name, { key: 'Enter' });
    await tick();
    expect(calls.filter((c) => c.path === '/api/projects')).toHaveLength(1);
  });
  it('a chat that can’t be opened doesn’t close the one you went to', async () => {
    let fail = () => {};
    globalThis.fetch = vi.fn((u: any, o: any) => (String(u).includes('/api/conversations/slow') ? new Promise((r) => (fail = () => r(new Response('{"error":"gone"}', { status: 500 })))) : real(u, o))) as any;
    const slow = useStore.getState().openConversation('slow');
    useStore.setState({ convId: 'b', conv: chat('b') });
    fail();
    await slow;
    expect(useStore.getState().convId).toBe('b');
  });
});

describe('the rest', () => {
  it('a finished code block stays the same while the reply grows', () => {
    const t = '# A\n\n```js\nlet a = 1;\n```\n\nthen';
    const { container, rerender } = render(<Markdown text={t} streaming />);
    const was = container.querySelector('.code-block');
    rerender(<Markdown text={`${t} more words`} streaming />);
    expect(container.querySelector('.code-block')).toBe(was);
    const all = '1. a\n\n   ```\n   # no\n   ```\n2. b\n\n````md\n```\n# in\n```\n````\n# H\n$$\n# x\n$$\nend';
    expect(parts(all).join('\n')).toBe(all);
    expect(parts(all)).toHaveLength(2);
    expect(parts('- a\n  ```sh\n# comment\n  ```\n- b')).toHaveLength(1);
    expect(fs.readFileSync('engine/appbuild.ts', 'utf8')).toContain(LINKS); // two copies, kept the same
  });
  it('a dialog keeps the keyboard, gives it back, and isn’t closed by a stray click once written in', () => {
    let closed = 0;
    const { rerender } = render(<button>Before</button>);
    screen.getByText('Before').focus();
    rerender(<><button>Before</button><Modal title="Skill" onClose={() => closed++}><textarea aria-label="t" /><Button>Last</Button></Modal></>);
    const d = screen.getByRole('dialog', { name: 'Skill' });
    expect(d.contains(document.activeElement)).toBe(true);
    fireEvent.input(screen.getByLabelText('t'), { target: { value: 'words' } });
    fireEvent.mouseDown(d.parentElement!);
    expect(closed).toBe(0);
    rerender(<button>Before</button>);
    expect(document.activeElement?.textContent).toBe('Before');
  });
  it('names a folder on any system', () => {
    expect([baseName('C:\\Users\\me\\Tea timer'), baseName('/a/b/c/'), baseName('x')]).toEqual(['Tea timer', 'c', 'x']);
  });
});
