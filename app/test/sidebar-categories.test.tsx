// The sidebar: Projects and Chats sections, + adds a category, items go in by menu or by dragging, project chats
// sit under their project, and a category's ⋯ can delete it (keeping what's inside).
import { AskHost } from '../src/components/Ask';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Sidebar } from '../src/components/Sidebar';
import { useStore } from '../src/store';
import { calls } from './setup';

const tick = () => act(() => new Promise((r) => setTimeout(r, 20)));
const now = Date.now();
const conv = (id: string, title: string, extra: any = {}) => ({ id, title, createdAt: now, updatedAt: now, mode: 'chat', preview: '', ...extra });
const proj = (id: string, name: string, extra: any = {}) => ({ id, name, description: '', instructions: '', knowledge: [], createdAt: now, updatedAt: now, ...extra });

function setServer() {
  localStorage.clear();
  useStore.setState({
    view: { kind: 'chat' },
    lives: {},
    server: {
      profiles: [],
      conn: {},
      projects: [proj('p1', 'Website', { categoryId: 'pc1' }), proj('p2', 'Garden')],
      categories: { projects: [{ id: 'pc1', name: 'Work' }], chats: [{ id: 'cc1', name: 'Recipes' }] },
      conversations: [conv('c1', 'Pasta tonight', { categoryId: 'cc1' }), conv('c2', 'Loose chat'), conv('c3', 'Homepage copy', { projectId: 'p1' })],
    } as any,
  });
}

describe('Sidebar categories', () => {
  it('shows projects and chats in their categories; project chats stay with the project', async () => {
    setServer();
    render(<Sidebar />);
    expect(screen.getByText('Projects')).toBeTruthy();
    expect(screen.getByText('Chats')).toBeTruthy();
    expect(screen.getByText('Work')).toBeTruthy();
    expect(screen.getByText('Website')).toBeTruthy();
    expect(screen.getByText('Garden')).toBeTruthy();
    expect(screen.getByText('Recipes')).toBeTruthy();
    expect(screen.getByText('Pasta tonight')).toBeTruthy();
    expect(screen.getByText('Loose chat')).toBeTruthy();
    // a project's chat is under the project, shown when it's opened
    expect(screen.queryByText('Homepage copy')).toBeNull();
    fireEvent.click(screen.getByLabelText('Show chats in Website'));
    expect(screen.getByText('Homepage copy')).toBeTruthy();
  });

  it('+ adds a category; folding hides its contents', async () => {
    setServer();
    render(<Sidebar />);
    fireEvent.click(screen.getByLabelText('New chat category'));
    const input = screen.getByPlaceholderText('New chat category');
    fireEvent.change(input, { target: { value: 'Travel' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(calls.find((c) => c.path === '/api/categories')?.body).toEqual({ kind: 'chats', name: 'Travel' });
    fireEvent.click(screen.getByText('Recipes'));
    expect(screen.queryByText('Pasta tonight')).toBeNull();
  });

  it('dragging a chat onto a category files it; dropping on the section takes it out', async () => {
    setServer();
    render(<Sidebar />);
    const data = new Map<string, string>();
    const dt = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', get types() { return [...data.keys()]; }, dropEffect: '', effectAllowed: '' };
    fireEvent.dragStart(screen.getByText('Loose chat').closest('[draggable]')!, { dataTransfer: dt });
    const target = screen.getByText('Recipes').closest('div')!;
    fireEvent.dragOver(target, { dataTransfer: dt });
    fireEvent.drop(target, { dataTransfer: dt });
    await tick();
    expect(calls.find((c) => c.path === '/api/conversations/c2/update')?.body).toEqual({ categoryId: 'cc1' });
    fireEvent.drop(screen.getByText('Chats').closest('div')!, { dataTransfer: dt });
    await tick();
    expect(calls.filter((c) => c.path === '/api/conversations/c2/update').at(-1)?.body).toEqual({ categoryId: null });
  });

  it('a project menu files it; deleting a category asks and keeps its projects', async () => {
    setServer();
    render(<><Sidebar /><AskHost /></>);
    fireEvent.click(screen.getByLabelText('Garden options'));
    fireEvent.click(screen.getByText('In “Work”'));
    await tick();
    expect(calls.find((c) => c.path === '/api/projects/p2/update')?.body).toEqual({ categoryId: 'pc1' });
    fireEvent.click(screen.getByLabelText('Work options'));
    fireEvent.click(screen.getByText('Delete category'));
    await tick();
    expect(screen.getByRole('dialog').textContent).toMatch(/Its 1 project stays/);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await tick();
    expect(calls.find((c) => c.path === '/api/categories')?.body).toEqual({ kind: 'projects', id: 'pc1', remove: true });
  });
});
