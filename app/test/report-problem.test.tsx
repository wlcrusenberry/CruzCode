// Feedback: a problem report carries a safe, editable summary; suggestions and messages carry only the version; Send
// hands it to the engine; a failure keeps the text; nothing is sent before something is written.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FeedbackModal } from '../src/components/ReportProblem';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 30)));
const SUMMARY = 'CruzCode 0.0.7 on Linux 6.8 (x64)\n\nConnections\n- ollama: connected, 3 models';
const sent = () => calls.filter((c) => c.path === '/api/feedback').map((c) => c.body);
const type = (hint: RegExp, value: string) => fireEvent.change(screen.getByPlaceholderText(hint), { target: { value } });
const open = async (kind?: any) => {
  replies['/api/report-summary'] = { text: SUMMARY };
  replies['/api/feedback'] = { ok: true };
  calls.length = 0;
  useStore.setState({ modal: { kind: 'feedback', tab: kind } } as any);
  render(<FeedbackModal kind={kind} />);
  await tick();
};

describe('Feedback', () => {
  it('a problem report shows what is included, sends it and closes', async () => {
    await open();
    expect(screen.getByText(/isn’t posted anywhere public/).textContent).toMatch(/Formspree/);
    expect(screen.getByText('Send').closest('button')!.disabled).toBe(true);
    type(/What you did/, 'It closes when I click Settings');
    type(/only if you'd like a reply/, 'sam@example.com');
    fireEvent.change(screen.getByLabelText('Included details'), { target: { value: 'edited details' } });
    fireEvent.click(screen.getByText('Send'));
    await tick();
    expect(sent()).toEqual([{ kind: 'problem', first: 'It closes when I click Settings', second: '', details: 'edited details', email: 'sam@example.com' }]);
    expect(useStore.getState().modal).toBe(null);
  });

  it('a suggestion or message carries only the version', async () => {
    await open('idea');
    expect(screen.queryByLabelText('Included details')).toBeNull();
    type(/A new feature/, 'Themes');
    fireEvent.click(screen.getByText('Send'));
    await tick();
    expect(sent()[0]).toMatchObject({ kind: 'idea', first: 'Themes', details: 'CruzCode 0.0.7 on Linux 6.8 (x64)' });
  });

  it('a failure says why, keeps the text and can be tried again', async () => {
    await open('message');
    replies['/api/feedback'] = { __status: 502, error: 'Too many messages have been sent for now.' };
    type(/A question/, 'Hello');
    fireEvent.click(screen.getByText('Send'));
    await tick();
    expect(screen.getByRole('alert').textContent).toMatch(/Too many messages/);
    expect((screen.getByPlaceholderText(/A question/) as HTMLTextAreaElement).value).toBe('Hello');
    expect(screen.getByText('Send').closest('button')!.disabled).toBe(false);
  });

  it('a wrong email address is caught before sending', async () => {
    await open('message');
    type(/A question/, 'Hello');
    type(/only if you'd like a reply/, 'sam');
    fireEvent.click(screen.getByText('Send'));
    await tick();
    expect(screen.getByRole('alert').textContent).toMatch(/email address/);
    expect(sent()).toEqual([]);
  });
});
