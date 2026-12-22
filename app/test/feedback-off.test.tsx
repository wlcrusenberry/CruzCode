// Report a problem, Suggest a feature and Message the developer are greyed out in Settings while FEEDBACK_ON is off,
// and the app menu's off switch agrees with the window's.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { FEEDBACK_ON } from '../src/components/ReportProblem';

const read = (p: string) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

describe('Feedback is turned off', () => {
  it('in the window and in the app menu alike', () => {
    expect(FEEDBACK_ON).toBe(false);
    expect(read('../../src-tauri/src/main.rs')).toContain(`const FEEDBACK_ON: bool = ${FEEDBACK_ON};`);
  });
  it('every button and command that opens it checks the switch', () => {
    const lines = (read('../src/App.tsx') + read('../src/components/Settings.tsx')).split('\n').filter((l) => l.includes("'feedback'"));
    expect(lines.length).toBe(7);
    for (const l of lines) expect(l).toContain('FEEDBACK_ON');
  });
});
