// What CruzCode says after trying the Tiiny Pocket at launch.
import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { startNote } from '../src/lib/tiinyStart';
import { SettingsModal } from '../src/components/Settings';
import { useStore } from '../src/store';
import { replies } from './setup';

const s = (tiinyStart: any) => ({ activeProfile: 'O', profiles: [{ name: 'O', label: 'Ollama', type: 'ollama' }, { name: 'T', label: 'My Tiiny', type: 'tiiny' }], conn: {}, conversations: [], projects: [], tiinyStart: { at: 1, ...tiinyStart } }) as any;

describe('the note at launch', () => {
  it('is quiet when all went as expected', () => {
    for (const status of ['idle', 'looking', 'using']) expect(startNote(s({ status, name: 'T' }))).toBeNull();
  });
  it('says what is used instead and what to do', () => {
    expect(startNote(s({ status: 'fallback', name: 'T', using: 'O', error: 'no answer' }))!.text).toMatch(/My Tiiny isn’t answering\. Using Ollama for now/);
    expect(startNote(s({ status: 'fallback', name: 'T', using: 'O', error: 'The server rejected the API key' }))).toMatchObject({ button: 'Fix it' });
    expect(startNote(s({ status: 'missing', using: 'O' }))).toMatchObject({ button: 'Set it up', tab: 'tiiny' });
    expect(startNote(s({ status: 'using', name: 'T', late: true }))!.text).toMatch(/My Tiiny is ready/);
  });
  it('Connect opens the Tiiny form directly', async () => {
    const note = startNote(s({ status: 'found', needsKey: true }))!;
    expect(note.text).toMatch(/API key/);
    replies['/api/config'] = { profiles: {} };
    replies['/api/connect'] = { ok: false, error: 'needs key' };
    const none = s({ status: 'found' });
    useStore.setState({ server: { ...none, profiles: none.profiles.slice(0, 1) } });
    render(<SettingsModal tab={note.tab} />);
    await act(() => new Promise((r) => setTimeout(r, 40)));
    expect(screen.getByDisplayValue('http://openai.api.tiiny')).toBeTruthy();
  });
});
