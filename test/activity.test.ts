import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-activity-'));
const A = await import('../engine/activity.ts');
const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 19);

test('key words: what a request is about, without filler', () => {
  const w = A.keyWords('Can you please help me clean up this CSV file and make a chart of sales by month? see data.csv');
  for (const x of ['clean', 'csv', 'chart', 'sales', 'month']) assert.ok(w.includes(x), x);
  for (const x of ['can', 'you', 'please', 'help', 'me', 'this', 'make']) assert.ok(!w.includes(x), x);
});

test('recommends a matching skill only after repeated use; not twice, not when dismissed, not when installed', () => {
  A.forgetActivity();
  A.recordActivity({ text: 'Summarize this CSV and give me the median price per region', mode: 'chat', now: now - 10 * DAY });
  A.recordActivity({ text: 'Make a chart from my spreadsheet of monthly expenses', mode: 'chat', now: now - 3 * DAY });
  assert.equal(A.recommendSkills([], { now }).length, 0, 'two requests are not a pattern');
  A.recordActivity({ text: 'Load sales.xlsx into pandas and plot revenue by quarter', mode: 'project', now: now - DAY });
  A.recordActivity({ text: 'ok', mode: 'chat', now }); // too short: ignored
  const r = A.recommendSkills([], { now });
  assert.equal(r[0].name, 'csv-data-analysis');
  assert.match(r[0].reason, /data and spreadsheets 3 times in the last month/);
  assert.equal(A.recommendSkills(['csv-data-analysis'], { now }).length, 0, 'already installed');
  A.dismissSuggestion(r[0].id);
  assert.equal(A.recommendSkills([], { now }).length, 0, 'dismissed');
  assert.equal(A.activityCount(), 3);
});

test('notices requests you repeat and offers to make them a skill', () => {
  A.forgetActivity();
  A.recordActivity({ text: 'Write the weekly status report for the warehouse team from these notes', mode: 'chat', conv: 'a', now: now - 14 * DAY });
  A.recordActivity({ text: 'Weekly status report for the warehouse team again, notes below', mode: 'chat', conv: 'b', now: now - 7 * DAY });
  A.recordActivity({ text: 'Can you do this weeks warehouse team status report from my notes', mode: 'chat', conv: 'c', now: now - DAY });
  A.recordActivity({ text: 'What is the capital of Australia and its population', mode: 'chat', conv: 'd', now });
  const l = A.learnedSuggestions([], { now });
  assert.equal(l.length, 1);
  for (const w of ['warehouse', 'status', 'report']) assert.ok(l[0].words.includes(w), w);
  assert.equal(l[0].examples.length, 3);
  assert.match(l[0].reason, /3 times over 3 days/);
  assert.equal(A.learnedSuggestions([{ name: 'warehouse-report', description: 'Weekly status report for the warehouse team' }], { now }).length, 0, 'covered by an existing skill');
  const d = A.draftFromExamples(l[0]);
  assert.ok(d.name && d.description && d.body.includes('warehouse'));
});

test('a heads-up at most once a day, never twice for the same suggestion', () => {
  const first = A.newSuggestionToAnnounce([], now);
  assert.ok(first);
  assert.equal(A.newSuggestionToAnnounce([], now + 1000), null, 'not again the same day');
  assert.equal(A.newSuggestionToAnnounce([], now + 2 * DAY), null, 'same suggestion is not announced twice');
  A.forgetActivity();
  assert.equal(A.activityCount(), 0);
  assert.ok(!fs.existsSync(path.join(process.env.CRUZ_DATA!, 'activity.json')));
});
