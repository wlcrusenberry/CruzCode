// Point and change, and the Layout part of the Check tab.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LayoutCheck, PointPanel, readPicked } from '../src/components/DesignTools';
import { AppPreview } from '../src/components/AppPreview';
import { measureApp } from '../src/lib/design';
import { useApp } from '../src/lib/appstate';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = (ms = 20) => act(() => new Promise((r) => setTimeout(r, ms)));
const css = { color: '#112233', 'background-color': '', 'font-size': 18, bold: false, 'padding-top': 8, 'padding-left': 16, 'border-radius': 4 };
const part = { at: '/p/tea/src/App.jsx:6:7', near: '', tag: 'button', count: 3, label: 'Add', text: 'Add', css };
const info = (over: any = {}): any => ({ root: '/p/tea', app: { kind: 'web', phase: 'ready', message: '', port: 5000, phone: null, problem: null }, report: null, design: null, canUndo: false, job: null, data: false, details: null, published: {}, store: {}, ...over });
const sent = (p: string) => calls.filter((c) => c.path === p).map((c) => c.body);

beforeEach(() => {
  calls.length = 0;
  useStore.setState({ conv: { id: 'c1', title: 'Tea', mode: 'project', build: 'web', folder: '/p/tea', nodes: {} } as any, convId: 'c1', live: null, remote: false, server: {} as any });
  useApp.setState({ conv: 'c1', info: info() });
  replies['/api/app/c1/edit'] = info({ canUndo: true });
});
afterEach(() => useApp.setState({ conv: null, info: null }));

describe('Point and change', () => {
  const panel = (o: any = {}) => {
    const p = { picked: readPicked(part), mobile: false, busy: false, onTry: vi.fn(), onSettle: vi.fn(), onClose: vi.fn(), ...o };
    render(<PointPanel {...p} />);
    return p;
  };
  it('changes words once, and a size when the slider is let go', async () => {
    const p = panel();
    const words = screen.getByLabelText('Words');
    fireEvent.change(words, { target: { value: 'New plant' } });
    expect(sent('/api/app/c1/edit')).toHaveLength(0);
    fireEvent.blur(words);
    await tick();
    expect(sent('/api/app/c1/edit')).toEqual([{ at: part.at, was: 'Add', words: 'New plant' }]);
    const size = screen.getByLabelText('Text size');
    fireEvent.change(size, { target: { value: '24' } });
    expect(p.onTry).toHaveBeenLastCalledWith({ 'font-size': '24px' });
    fireEvent.pointerUp(size);
    await tick();
    expect(sent('/api/app/c1/edit')[1]).toEqual({ at: part.at, look: { 'font-size': '24px' } });
    // the space keeps its shape: twice as wide as it is high
    fireEvent.change(screen.getByLabelText('Space inside'), { target: { value: '12' } });
    expect(p.onTry).toHaveBeenLastCalledWith({ padding: '12px 24px' });
    expect(screen.getByText(/all 3 like this/)).toBeTruthy();
    expect(p.onSettle).toHaveBeenCalledTimes(2);
  });
  it('says why something can’t be changed, and puts the old words back', async () => {
    replies['/api/app/c1/edit'] = { __status: 400, error: 'Ask for it in words instead.' };
    panel();
    fireEvent.change(screen.getByLabelText('Words'), { target: { value: 'x' } });
    fireEvent.blur(screen.getByLabelText('Words'));
    await tick();
    expect(screen.getByRole('alert').textContent).toContain('Ask for it in words');
    expect((screen.getByLabelText('Words') as HTMLTextAreaElement).value).toBe('Add');
  });
  it('sends a request in words to the chat, with the place', async () => {
    panel();
    fireEvent.change(screen.getByLabelText('Say what to change'), { target: { value: 'put a search box next to it' } });
    fireEvent.click(screen.getByTitle('Send it to the chat'));
    await tick();
    expect(sent('/api/send')[0].text).toBe('In the preview I clicked on the button “Add” (App.jsx, line 6). Change only that part: put a search box next to it');
  });
  it('waits while CruzCode works, and offers phone apps words only', () => {
    panel({ busy: true, mobile: true });
    expect((screen.getByLabelText('Words') as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByLabelText('Text size')).toBeNull();
    expect(screen.getByText(/working on the app/)).toBeTruthy();
  });
  it('Escape leaves without saving half-typed words, and leaves other boxes alone', async () => {
    const p = panel();
    const other = document.body.appendChild(document.createElement('input'));
    fireEvent.keyDown(other, { key: 'Escape' });
    expect(p.onClose).not.toHaveBeenCalled();
    other.remove();
    const words = screen.getByLabelText('Words');
    fireEvent.change(words, { target: { value: 'half' } });
    fireEvent.keyDown(words, { key: 'Escape' });
    fireEvent.blur(words);
    await tick();
    expect(p.onClose).toHaveBeenCalledTimes(1);
    expect(sent('/api/app/c1/edit')).toHaveLength(0);
  });
  it('takes only sensible things from the page', () => {
    expect(readPicked(null)).toBeNull();
    const p = readPicked({ at: { x: 1 }, tag: 'b'.repeat(99), count: -4, text: 5, css: { color: 'red;}', 'font-size': 1e9 } })!;
    expect(p).toMatchObject({ at: '', count: 1, text: null, css: { color: '', 'font-size': 400 } });
    expect(p.tag.length).toBe(20);
  });
  it('listens to the preview’s own frame only', async () => {
    const { container } = render(<AppPreview />);
    fireEvent.click(screen.getByTitle(/Point and change/));
    const from = (source: any, origin: string) => act(() => void window.dispatchEvent(new MessageEvent('message', { data: { cruzDesign: true, kind: 'picked', data: part }, origin, source })));
    from(window, 'http://127.0.0.1:5000');
    from(container.querySelector('iframe')!.contentWindow, 'http://evil.example');
    expect(screen.queryByLabelText('Words')).toBeNull();
    from(container.querySelector('iframe')!.contentWindow, 'http://127.0.0.1:5000');
    expect(screen.getByLabelText('Words')).toBeTruthy();
  });
});

describe('Layout check', () => {
  it('lists what it measured and sends it to be fixed', async () => {
    useApp.setState({ info: info({ design: { at: 1, sizes: ['phone'], repaired: ['Made tiny text bigger'], problems: [{ kind: 'cut-off', title: 'Words cut off', sizes: ['phone', 'tablet'], bad: 3, what: '<b>cut</b>', text: 'Hello' }] } }) });
    replies['/api/app/c1/design-fix'] = { text: 'Fix these' };
    render(<LayoutCheck />);
    expect(screen.getByText(/<b>cut<\/b>/)).toBeTruthy();
    expect(screen.getByText('phone, tablet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Let CruzCode fix it/ }));
    await tick();
    expect(sent('/api/send')[0].text).toBe('Fix these');
  });
  it('asks for an opinion with pictures, and is not offered on a phone', async () => {
    replies['/api/app/c1/pictures'] = { pictures: [{ name: 'computer.png', data: 'AA' }, { name: 'phone.png', data: 'BB' }] };
    replies['/api/upload'] = { attachment: { id: 'a1' } };
    const { unmount } = render(<LayoutCheck />);
    fireEvent.click(screen.getByRole('button', { name: /Ask the AI/ }));
    await tick(50);
    expect(sent('/api/send')[0]).toMatchObject({ conv: 'c1', attachments: ['a1', 'a1'] });
    unmount();
    useStore.setState({ remote: true });
    const { container } = render(<LayoutCheck />);
    expect(container.textContent).toBe('');
  });
  it('measures in unseen frames, answers the engine, and leaves nothing behind', async () => {
    const work = measureApp({ conv: 'c9', id: 7, port: 5000, sizes: ['phone', 'tablet'] });
    const frames = [...document.querySelectorAll('iframe[title="Design check"]')] as HTMLIFrameElement[];
    expect(frames.map((f) => f.style.width)).toEqual(['390px', '820px']);
    for (const f of frames) {
      const post = vi.spyOn(f.contentWindow!, 'postMessage').mockImplementation(() => {});
      const say = (data: any, origin = 'http://127.0.0.1:5000') => window.dispatchEvent(new MessageEvent('message', { data, origin, source: f.contentWindow }));
      say({ cruzPreview: true, kind: 'loaded' });
      const { id, size } = post.mock.calls[0][0] as any;
      say({ cruzDesign: true, kind: 'measured', data: { id, size: 'wrong' } }, 'http://127.0.0.1:6000');
      say({ cruzDesign: true, kind: 'measured', data: { id, size, problems: [] } });
    }
    await work;
    expect(document.querySelectorAll('iframe[title="Design check"]')).toHaveLength(0);
    const said = sent('/api/app/c9/measured');
    expect(said[0]).toEqual({ id: 7, pages: 'started' });
    expect(said[1].pages.map((p: any) => p.size)).toEqual(['phone', 'tablet']);
  });
});
