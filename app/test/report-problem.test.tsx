// Feedback: problem reports carry a safe, editable summary; suggestions and messages carry only the version; each
// opens the right GitHub page filled in; nothing opens before something is written.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FeedbackModal, feedbackUrl } from '../src/components/ReportProblem';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 30)));
const SUMMARY = '**CruzCode 0.0.7** on Linux 6.8 (x64)\n\n**Connections**\n- ollama: connected, 3 models';
const opened = () => new URL(calls.find((c) => c.path === '/api/open')!.body.target);

describe('Feedback', () => {
  it('a problem report shows what is included and opens a filled-in issue', async () => {
    replies['/api/report-summary'] = { text: SUMMARY };
    render(<FeedbackModal />);
    await tick();
    expect((screen.getByLabelText('Included details') as HTMLTextAreaElement).value).toMatch(/ollama: connected/);
    const go = screen.getByText('Continue on GitHub').closest('button')!;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/What you did/), { target: { value: 'The AppImage closes when I click Settings' } });
    fireEvent.click(go);
    await tick();
    const u = opened();
    expect(u.origin + u.pathname).toBe('https://github.com/wlcrusenberry/CruzCode-releases/issues/new');
    expect(u.searchParams.get('labels')).toBe('bug');
    expect(u.searchParams.get('title')).toBe('The AppImage closes when I click Settings');
    expect(u.searchParams.get('body')).toMatch(/What happened\?\*\*\nThe AppImage closes[\s\S]*ollama: connected, 3 models/);
  });

  it('a suggestion is an Ideas discussion with just the version', async () => {
    replies['/api/report-summary'] = { text: SUMMARY };
    render(<FeedbackModal kind="idea" />);
    await tick();
    expect(screen.queryByLabelText('Included details')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/A new feature/), { target: { value: 'Dark and light themes' } });
    fireEvent.click(screen.getByText('Continue on GitHub'));
    await tick();
    const u = opened();
    expect(u.pathname).toBe('/wlcrusenberry/CruzCode-releases/discussions/new');
    expect(u.searchParams.get('category')).toBe('ideas');
    expect(u.searchParams.get('body')).toMatch(/Dark and light themes[\s\S]*CruzCode 0\.0\.7/);
    expect(u.searchParams.get('body')).not.toMatch(/ollama/);
  });

  it('a message opens a discussion; switching tabs keeps it one window', async () => {
    replies['/api/report-summary'] = { text: SUMMARY };
    render(<FeedbackModal />);
    await tick();
    fireEvent.click(screen.getByRole('tab', { name: /Message the developer/ }));
    fireEvent.change(screen.getByPlaceholderText(/A question/), { target: { value: 'Love it, thanks!' } });
    fireEvent.click(screen.getByText('Continue on GitHub'));
    await tick();
    const u = opened();
    expect(u.pathname).toBe('/wlcrusenberry/CruzCode-releases/discussions/new');
    expect(u.searchParams.get('category')).toBe('general');
    expect(u.searchParams.get('body')).toMatch(/^Love it, thanks!\n\n_Sent from CruzCode 0\.0\.7 on Linux/);
  });

  it('keeps the link short enough for a browser', () => {
    const u = feedbackUrl('problem', 'x', 'y'.repeat(50_000));
    expect(u.length).toBeLessThanOrEqual(7200);
    expect(new URL(u).searchParams.get('body')).toMatch(/shortened to fit/);
  });
});
