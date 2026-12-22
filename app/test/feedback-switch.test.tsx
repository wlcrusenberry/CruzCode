// Report a problem, Suggest a feature and Message the developer are on only when there's a form to send to, in the window
// and in the app menu alike.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { FEEDBACK_FORM } from '@engine/feedback.ts';
import { FEEDBACK_ON } from '../src/components/ReportProblem';

const read = (p: string) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

describe('Feedback on or off', () => {
  it('in the window and in the app menu alike', () => {
    expect(FEEDBACK_ON).toBe(FEEDBACK_FORM !== '');
    expect(FEEDBACK_FORM).toMatch(/^[a-z0-9]*$/);
    expect(read('../../src-tauri/src/main.rs')).toContain(`const FEEDBACK_ON: bool = ${FEEDBACK_ON};`);
  });
  it('every button and command that opens it checks the switch', () => {
    const lines = (read('../src/App.tsx') + read('../src/components/Settings.tsx')).split('\n').filter((l) => l.includes("'feedback'"));
    expect(lines.length).toBe(7);
    for (const l of lines) expect(l).toContain('FEEDBACK_ON');
  });
});
