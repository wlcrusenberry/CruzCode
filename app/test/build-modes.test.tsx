// Web App, Mobile App and "Discuss your idea": the plan card, the check panel, the guides, and what sends or not.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Message } from '../src/components/Message';
import { CheckPanel } from '../src/components/AppChecks';
import { DataPanel, PublishPanel } from '../src/components/AppPublish';
import { GuideModal } from '../src/components/Guides';
import { planMarkdown } from '../src/components/BuildModes';
import { GUIDES } from '../src/lib/guides-data';
import { splitPlan, useApp } from '../src/lib/appstate';
import { useStore } from '../src/store';
import { calls, replies } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const PLAN = 'This fits the web.\n\n<plan mode="web" name="Family List">\nWhy: a link is enough.\nWhat it does:\n- Add groceries\nSaved data: shared.\n</plan>';
const idea = (reply: string): any => ({
  id: 'c1', title: 'Groceries', mode: 'chat', build: 'idea', current: 'a1', profile: 'Pocket', model: '@auto',
  nodes: { u1: { id: 'u1', parent: null, role: 'user', content: 'a list', createdAt: 1 }, a1: { id: 'a1', parent: 'u1', role: 'assistant', content: reply, blocks: [{ t: 'text', text: reply }], createdAt: 2 } },
});
const info = (over: any = {}): any => ({ root: '/p/tea', app: { kind: 'mobile', phase: 'ready', message: '', port: 5000, phone: null, problem: null }, report: null, job: null, data: false, details: { id: 'com.me.tea' }, published: {}, store: {}, ...over });
const open = (build: 'web' | 'mobile', over: any = {}) => {
  useStore.setState({ conv: { ...idea(''), build, mode: 'project', folder: '/p/tea' }, convId: 'c1', live: null, modal: null });
  useApp.setState({ conv: 'c1', info: info(over) });
};

beforeEach(() => {
  localStorage.clear();
  replies['/api/publish-keys'] = { keys: {} };
});
afterEach(() => useApp.setState({ conv: null, info: null }));

describe('the plan', () => {
  it('is read out of the reply, also while it is still being written', () => {
    const p = splitPlan(PLAN);
    expect(p.before.trim()).toBe('This fits the web.');
    expect(p.plan).toMatchObject({ mode: 'web', name: 'Family List', done: true });
    expect(splitPlan('Hm <plan mode="mobile" name="Tea">\nWhy: carry').plan).toMatchObject({ mode: 'mobile', done: false });
    expect(splitPlan('Hm <pla').plan).toBeNull();
    expect(splitPlan('<plan mode="rocket">x</plan>').plan).toMatchObject({ mode: 'web', name: 'My app' });
    expect(planMarkdown(p.plan!.body)).toContain('**What it does**');
  });
  it('starts the suggested mode with the plan', async () => {
    replies['/api/send'] = { conv: 'c2' };
    useStore.setState({ conv: idea(PLAN), convId: 'c1' });
    render(<Message node={idea(PLAN).nodes.a1} conv={idea(PLAN)} isLast versionOf={() => ({ version: 1, versions: 1 })} />);
    expect(screen.queryByText(/<plan/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Start building in Web App/ }));
    await tick();
    const sent = calls.find((c) => c.path === '/api/send')!.body;
    expect(sent).toMatchObject({ build: 'web', appName: 'Family List', mode: 'project' });
    expect(sent.text).toContain('Add groceries');
  });
});

describe('Check Application', () => {
  it('groups what it found, links the rule, and never says approved', () => {
    const f = (o: any) => ({ id: o.title, level: 'block', store: 'Apple', detail: 'd', who: 'you', ...o });
    open('mobile', { report: { kind: 'mobile', version: '1.0.0', at: 1, rulesDate: '2026-12-21', checked: 24, verdict: '2 things to fix', findings: [f({ title: 'No app ID', open: 'details', rule: { name: 'Rule 2.3', url: 'https://developer.apple.com/x' } }), f({ title: 'Placeholder text', who: 'cruz' }), f({ title: 'Create the record', level: 'todo', who: 'store', open: 'apple-app-record' })] } });
    render(<CheckPanel />);
    expect(screen.getByText('2 things to fix')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Let CruzCode fix it/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Rule 2.3/ })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\bapproved\b/i);
    fireEvent.click(screen.getByRole('button', { name: 'Open app details' }));
    expect(useStore.getState().modal).toEqual({ kind: 'appDetails' });
    fireEvent.click(screen.getByRole('button', { name: /Show me how/ }));
    expect(useStore.getState().modal).toEqual({ kind: 'guide', id: 'apple-app-record' });
  });
});

describe('Sending to a store', () => {
  it('needs an uploaded build and the user’s tick each time', async () => {
    replies['/api/app/c1/store-info'] = { listing: {} };
    replies['/api/app/c1/store-submit'] = {};
    open('mobile', { store: { ios: { status: 'done', uploaded: 'TestFlight' } } });
    render(<PublishPanel />);
    await tick();
    const send = screen.getByRole('button', { name: 'Send to Apple' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await tick();
    expect(calls.find((c) => c.path === '/api/app/c1/store-submit')?.body).toMatchObject({ platform: 'ios', confirmed: true });
    expect(send.disabled).toBe(true);
  });
});

describe('Publishing a web app', () => {
  it('replaces another app of the same name only after a tick', async () => {
    replies['/api/publish-keys'] = { keys: { cloudflare: { hint: '…abcd', accounts: [{ id: 'a', name: 'Me' }] } } };
    replies['/api/app/c1/publish'] = {};
    open('web', { job: { id: 1, kind: 'publish', title: 'Publish', status: 'failed', log: [], startedAt: 1, error: `Your Cloudflare account already has something called "tea", and this app didn't put it there. Choose another name, or replace what's there.` } });
    render(<PublishPanel />);
    await tick();
    const go = screen.getByRole('button', { name: 'Replace it' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(go);
    await tick();
    expect(calls.find((c) => c.path === '/api/app/c1/publish')?.body).toMatchObject({ name: 'tea', replace: true, confirmed: true });
  });
  it('shows what people sent in the published app', async () => {
    replies['/api/app/c1/data'] = { who: { inbox: { label: 'Only you', hint: '' } }, problems: [], collections: [{ name: 'messages', who: 'inbox', fields: ['text'], count: 1 }] };
    replies['/api/app/c1/live-data'] = { collections: [{ name: 'messages', count: 7 }] };
    replies['/api/app/c1/live-rows'] = { rows: [{ text: 'Hello from a visitor' }] };
    open('web', { data: true, published: { fly: { name: 'tea', url: 'https://tea.fly.dev', at: 1 } } });
    render(<DataPanel />);
    await tick();
    expect(screen.getByText('1 saved here')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Published app' }));
    await tick();
    fireEvent.click(screen.getByText('7 saved online'));
    await tick();
    expect(screen.getByText(/Hello from a visitor/)).toBeTruthy();
  });
});

describe('Guides', () => {
  it('every guide has steps, a source and https links', () => {
    for (const g of GUIDES) {
      expect(g.steps.length, g.id).toBeGreaterThan(1);
      for (const u of [g.source.url, ...g.steps.flatMap((s) => (s.link ? [s.link.url] : []))]) expect(u, g.id).toMatch(/^https:\/\//);
    }
  });
  it('remembers the ticked steps', () => {
    const a = render(<GuideModal id="expo-account" />);
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    a.unmount();
    render(<GuideModal id="expo-account" />);
    expect(screen.getAllByRole('checkbox')[0].getAttribute('aria-checked')).toBe('true');
  });
});
