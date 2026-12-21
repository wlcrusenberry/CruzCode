// The About page: what CruzCode is, live numbers from this install, and the logo's hidden nod to the old name.
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AboutPage } from '../src/components/About';
import { useStore } from '../src/store';
import { replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 1100)));

describe('About', () => {
  it('says what CruzCode is and counts what is on this computer', async () => {
    replies['/api/skills'] = { skills: [{ enabled: true }, { enabled: false }, { enabled: true }] };
    useStore.setState({
      server: {
        version: '9.9.9',
        conversations: [{}, {}, {}],
        projects: [{}],
        conn: { a: { ok: true, models: [{ id: 'm1' }, { id: 'm2' }] }, b: { ok: false, models: [{ id: 'x' }] } },
      } as any,
    });
    render(<AboutPage />);
    expect(screen.getByText(/An AI that lives on your computer/)).toBeTruthy();
    expect(screen.getByText('Version 9.9.9')).toBeTruthy();
    expect(screen.getByText('Your models, your rules.')).toBeTruthy();
    expect(screen.getByText('Skills, Claude-compatible')).toBeTruthy();
    expect(screen.getByRole('img', { name: /closed loop inside your computer/ })).toBeTruthy();
    await tick();
    await tick(); // the skills count arrives a moment later and counts up
    const stat = (label: string) => screen.getByText(label).previousElementSibling?.textContent;
    expect(stat('models ready')).toBe('2');
    expect(stat('chats')).toBe('3');
    expect(stat('projects')).toBe('1');
    expect(stat('skills on')).toBe('2');
  });

  it('seven taps on the logo wake the old name', () => {
    const toasts: string[] = [];
    useStore.setState({ toast: ((t: string) => toasts.push(t)) as any });
    render(<AboutPage />);
    const logo = screen.getByLabelText('CruzCode logo');
    for (let i = 0; i < 7; i++) fireEvent.click(logo);
    expect(toasts.some((t) => /Vibe mode/.test(t))).toBe(true);
  });
});
