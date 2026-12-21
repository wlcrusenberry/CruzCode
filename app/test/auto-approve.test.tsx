// Code mode's Auto-approve switch: on only after agreeing to the notice; off goes back to the mode it had.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AutoApproveSwitch } from '../src/components/Composer';
import { AutoApproveHost } from '../src/lib/autoapprove';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const conv = (permissionMode: string) => ({ id: 'c1', title: 'T', mode: 'project', folder: '/p', permissionMode, nodes: {}, current: null }) as any;

describe('Auto-approve', () => {
  it('turns on only after the notice is agreed to, and reflects the mode', async () => {
    replies['/api/conversations/c1/update'] = { ok: true };
    const { rerender } = render(
      <>
        <AutoApproveHost />
        <AutoApproveSwitch conv={conv('acceptEdits')} />
      </>,
    );
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    await tick();
    expect(screen.getByText('Turn on Auto-approve?')).toBeTruthy();
    expect(screen.getByText(/kept in Recently Deleted for 7 days/)).toBeTruthy();
    expect(screen.getByText(/can contain hidden instructions written to trick an AI/)).toBeTruthy();
    expect(screen.getByText(/I accept the risk and responsibility for what it does/)).toBeTruthy();
    const turnOn = screen.getByText('Turn on Auto-approve').closest('button')!;
    expect(turnOn.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/will make changes and run commands on my computer without asking me/));
    fireEvent.click(turnOn);
    await tick();
    expect(calls.find((c) => c.path === '/api/conversations/c1/update')?.body).toEqual({ permissionMode: 'yolo' });
    rerender(
      <>
        <AutoApproveHost />
        <AutoApproveSwitch conv={conv('yolo')} />
      </>,
    );
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    // off: straight back to the mode it had, with no notice
    calls.length = 0;
    fireEvent.click(screen.getByRole('switch'));
    await tick();
    expect(calls.find((c) => c.path === '/api/conversations/c1/update')?.body).toEqual({ permissionMode: 'acceptEdits' });
  });

  it('cancelling the notice changes nothing; a new chat keeps the choice on its draft', async () => {
    render(
      <>
        <AutoApproveHost />
        <AutoApproveSwitch conv={conv('default')} />
      </>,
    );
    fireEvent.click(screen.getByRole('switch'));
    await tick();
    fireEvent.click(screen.getByText('Cancel'));
    await tick();
    expect(calls.some((c) => c.path === '/api/conversations/c1/update')).toBe(false);
    expect(screen.queryByText('Turn on Auto-approve?')).toBeNull();
  });

  it('a chat not started yet: the choice goes on the draft', async () => {
    render(
      <>
        <AutoApproveHost />
        <AutoApproveSwitch conv={null} />
      </>,
    );
    fireEvent.click(screen.getByRole('switch'));
    await tick();
    fireEvent.click(screen.getByLabelText(/without asking me/));
    fireEvent.click(screen.getByText('Turn on Auto-approve').closest('button')!);
    await tick();
    expect((useStore.getState().draft as any).permissionMode).toBe('yolo');
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  });
});

describe('Auto-approve notice changed', () => {
  const server = (needsAgreement: boolean) => useStore.setState({ server: { autoApprove: { notice: 2, agreed: !needsAgreement, needsAgreement } } as any });

  it('turning it on records which notice was agreed to, before the chat is switched', async () => {
    server(false);
    replies['/api/conversations/c1/update'] = { ok: true };
    render(
      <>
        <AutoApproveHost />
        <AutoApproveSwitch conv={conv('default')} />
      </>,
    );
    fireEvent.click(screen.getByRole('switch'));
    await tick();
    fireEvent.click(screen.getByLabelText(/without asking me/));
    fireEvent.click(screen.getByText('Turn on Auto-approve').closest('button')!);
    await tick();
    const agree = calls.findIndex((c) => c.path === '/api/auto-approve');
    expect(calls[agree].body).toEqual({ agree: 2 });
    expect(agree).toBeLessThan(calls.findIndex((c) => c.path === '/api/conversations/c1/update'));
  });

  it('asks again when it was agreed to an older notice: keep on needs the box ticked', async () => {
    server(true);
    render(<AutoApproveHost />);
    await tick();
    expect(screen.getByText('The Auto-approve notice has changed')).toBeTruthy();
    expect(screen.getByText(/has been updated since you agreed to it/)).toBeTruthy();
    expect(screen.getByText(/can contain hidden instructions written to trick an AI/)).toBeTruthy();
    const keep = screen.getByText('Keep Auto-approve on').closest('button')!;
    expect(keep.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I accept the risk and responsibility/));
    fireEvent.click(keep);
    await tick();
    expect(calls.find((c) => c.path === '/api/auto-approve')?.body).toEqual({ agree: 2 });
  });

  it('declining (or closing the window) turns it off everywhere', async () => {
    server(true);
    render(<AutoApproveHost />);
    await tick();
    fireEvent.click(screen.getByText('Turn off Auto-approve'));
    await tick();
    expect(calls.find((c) => c.path === '/api/auto-approve')?.body).toEqual({ off: true });
    expect(screen.queryByText('The Auto-approve notice has changed')).toBeNull();
  });
});
