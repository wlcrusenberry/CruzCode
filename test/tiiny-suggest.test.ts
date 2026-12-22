// Which model a request calls for, and what is suggested for it: only when there is something useful to say.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { needOf, suggest } from '../engine/tiinysuggest.ts';
import type { Input, Request } from '../engine/tiinysuggest.ts';
import { mergeModels, parseCatalog, parseDevice, parseRunning } from '../engine/tiinyview.ts';
import { CATALOG, GB } from './fake-tiiny.ts';

const Q30 = 'Qwen/Qwen3-30B-A3B';
const CODER = 'Qwen/Qwen3-Coder-30B';
const VL = 'Qwen/Qwen3-VL-8B';
const IMG = 'Qwen/Qwen-Image-2.1';
const TINY = 'acme/tiny-chat';
const req = (text: string, more: Partial<Request> = {}): Request => ({ text, mode: 'chat', images: 0, attachedChars: 0, ...more });
const rows = (installed: string[], loaded: string[] = [], catalog = CATALOG) =>
  mergeModels(parseCatalog(catalog), parseDevice({ data: installed.map((id) => ({ id, status: 'downloaded' })) }), parseRunning({ instances: { running: loaded.map((model_id) => ({ model_id })) } }));
const ask = (text: string, o: Partial<Input> & { more?: Partial<Request> }) => suggest({ request: req(text, o.more), rows: [], free: 400 * GB, chosen: null, ...o });

describe('what a request needs', () => {
  const cases: [string, string, Partial<Request>?][] = [
    ['hi there', 'chat'],
    ['fix this python function', 'code'],
    ['add a login page', 'code', { mode: 'project' }],
    ['what is in this?', 'vision', { images: 1 }],
    ['prove that the square root of 2 is irrational', 'reasoning'],
    ['summarize the attached report', 'long', { attachedChars: 90_000 }],
    ['draw a cat in a spacesuit', 'image'],
    ['Create a picture of a mountain lake', 'image'],
    ['turn this text into speech', 'speech'],
    ['read this aloud please', 'speech'],
    ['transcribe my meeting', 'transcribe'],
    ['what did they decide?', 'chat'],
    ['here you go', 'transcribe', { names: ['call.m4a'] }],
    ['compose a calm piano melody', 'music'],
    ['make a short video of waves', 'video'],
    ['make a 3D model from this photo', '3d', { images: 1 }],
    // talk about media, or code around it, is not a request to make it
    ['how do I make a video?', 'chat'],
    ['create an image gallery website', 'code'],
    ['make a logo component', 'code', { mode: 'project' }],
    ['write a song about rain', 'chat'],
    ['give me ideas for a video title', 'chat'],
  ];
  for (const [text, need, more] of cases) test(`${text} → ${need}`, () => assert.equal(needOf(req(text, more)), need));
});

describe('what is suggested', () => {
  test('nothing for everyday chat, or when the right model is already there', () => {
    assert.equal(ask('hi there', { rows: rows([Q30, CODER], [Q30]) }), null);
    assert.equal(ask('hi there', { rows: rows([Q30, CODER], [Q30]), chosen: Q30 }), null);
    assert.equal(ask('fix this python function', { rows: rows([CODER, Q30], [CODER]) }), null);
    assert.equal(ask('what is in this?', { rows: rows([VL], [VL]), more: { images: 1 } }), null);
    assert.equal(ask('fix this python function', { rows: rows([Q30], [Q30]), chosen: 'someone/unknown' }), null);
  });

  test('Load it: a clearly better installed model, with its cost', () => {
    const s = ask('fix this python function', { rows: rows([TINY, CODER], [TINY]) })!;
    assert.deepEqual([s.action, s.id, s.npu], ['load', CODER, 60]);
    assert.match(s.text, /coding model.*not loaded \(19\.0 GB, 60% of the NPU\)/);
  });

  test('Use it: another loaded model suits the job better than the chosen one', () => {
    const s = ask('what is in this?', { rows: rows([Q30, VL], [Q30, VL]), chosen: Q30, more: { images: 1 } })!;
    assert.deepEqual([s.action, s.id], ['use', VL]);
  });

  test('the chosen model isn’t loaded: load it, or use the loaded one that is as good', () => {
    assert.deepEqual(((s) => [s!.action, s!.id])(ask('hello', { rows: rows([Q30]), chosen: Q30 })), ['load', Q30]);
    const s = ask('hello', { rows: rows([TINY, Q30], [Q30]), chosen: TINY })!;
    assert.deepEqual([s.action, s.id], ['use', Q30]);
    assert.match(s.text, /isn’t loaded on your Tiiny, so it can’t answer/);
  });

  test('Download: only when nothing installed does the job; it says size, NPU and space', () => {
    const s = ask('what is in this?', { rows: rows([Q30], [Q30]), more: { images: 1 } })!;
    assert.deepEqual([s.action, s.id], ['download', VL]);
    assert.match(s.text, /can see pictures \(6\.0 GB, 30% of the NPU, leaving 394\.0 GB free\)/);
    const full = ask('what is in this?', { rows: rows([Q30], [Q30]), free: 5 * GB, more: { images: 1 } })!;
    assert.equal(full.action, 'see');
    assert.match(full.text, /needs 3\.0 GB more free space/);
  });

  test('pictures: the image model, saying the chat makes them once it is loaded', () => {
    const none = ask('draw a cat in a spacesuit', { rows: rows([Q30], [Q30]) })!;
    assert.deepEqual([none.action, none.id, none.chat], ['download', IMG, false]);
    const has = ask('draw a cat in a spacesuit', { rows: rows([Q30, IMG], [Q30]) })!;
    assert.deepEqual([has.action, has.id], ['load', IMG]);
    assert.match(has.text, /To make pictures here, load/);
    const ready = ask('draw a cat in a spacesuit', { rows: rows([Q30, IMG], [Q30, IMG]) })!;
    assert.deepEqual([ready.action, ready.id], ['see', IMG]);
    assert.match(ready.text, /will make this picture here in the chat/);
    assert.match(ask('make a short video of a cat', { rows: rows([Q30], [Q30]), free: 900 * GB })?.text ?? '', /use it from TiinyOS/);
  });

  test('quiet when another connection does as well, when it is on its way, or when the store is unknown', () => {
    assert.equal(ask('fix this python function', { rows: rows([TINY, CODER], [TINY]), elsewhere: 95 }), null);
    const coming = rows([Q30], [Q30]).map((r) => (r.id === VL ? { ...r, state: 'downloading' as const } : r));
    assert.equal(ask('what is in this?', { rows: coming, more: { images: 1 } }), null);
    assert.equal(ask('what is in this?', { rows: rows([Q30], [Q30], []), more: { images: 1 } }), null);
  });
});
