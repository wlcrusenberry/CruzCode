// Bots: saving, importing files made elsewhere, schedules, Telegram with one owner, and what a bot's model is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-server.ts';

const tmp = (n: string) => fs.mkdtempSync(path.join(os.tmpdir(), `cruz-bots-${n}-`));
const DATA = tmp('data');
Object.assign(process.env, { CRUZ_HOME: tmp('home'), CRUZ_DATA: DATA, CRUZ_PROJECTS_DIR: tmp('p'), CRUZ_VAULT: 'file', CRUZ_GUI_TOKEN: 'tok', CRUZ_GUI_PORT: '0', CRUZ_BOTS_START_MS: '3600000' });
const B = await import('../engine/bots.ts');
const { readBotFile, exportBot, draftFromReply } = await import('../engine/botimport.ts');
const { botJobs } = await import('../engine/botjobs.ts');
const T = await import('../engine/telegram.ts');
const web = await import('../engine/tools/web.ts');
const wait = async (ok: () => unknown, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (await ok()) return;
  throw new Error(`never happened: ${ok}`);
};

test('a bot is saved cleaned, and survives a damaged or hand-edited file', () => {
  const b = B.createBot({ name: '  My\nbot ', instructions: 'Be brief.\u0000', icon: 'nope', starters: ['a', '', 5, 'b'], webSearch: 'yes', schedules: [{ id: 'x' }], telegram: { username: 'x' } });
  assert.deepEqual([b.name, b.icon, b.instructions, b.starters, b.webSearch, b.schedules, b.telegram], ['My bot', 'bot', 'Be brief.', ['a', 'b'], false, [], undefined]);
  assert.throws(() => B.createBot({ instructions: 'x' }), /name/);
  B.updateBot(b.id, { description: 'Short answers' });
  B.reloadBots();
  assert.equal(B.getBot(b.id)!.description, 'Short answers');
  fs.writeFileSync(path.join(DATA, 'bots.json'), '{broken');
  B.reloadBots();
  assert.deepEqual(B.listBots(), []);
  assert.ok(fs.readdirSync(DATA).some((f) => f.startsWith('bots.json.corrupt-')), 'the damaged file is kept');
});

test('the next run follows the clock, weekdays, weeks and hours', () => {
  const at = (s: string) => new Date(s).getTime();
  const show = (n: number) => new Date(n).toLocaleString('sv');
  const fri = at('2026-12-18T09:00:00');
  assert.equal(show(B.nextRun({ every: 'day', time: '08:00' }, fri)), '2026-12-19 08:00:00');
  assert.equal(show(B.nextRun({ every: 'day', time: '10:30' }, fri)), '2026-12-18 10:30:00');
  assert.equal(show(B.nextRun({ every: 'weekday', time: '08:00' }, fri)), '2026-12-21 08:00:00');
  assert.equal(show(B.nextRun({ every: 'week', time: '09:00', day: 5 }, fri)), '2026-12-25 09:00:00');
  assert.equal(show(B.nextRun({ every: 'hour', time: '00:15' }, fri)), '2026-12-18 09:15:00');
  assert.deepEqual(B.cleanWhen({ every: 'second', time: '99:99' }), { every: 'day', time: '08:00' });
});

test('schedules: one at a time, a missed run happens once, failures retry once and then turn it off', async () => {
  const bot = B.createBot({ name: 'Clock', instructions: 'x' });
  let clock = new Date('2026-12-18T07:00:00').getTime();
  const s = B.saveSchedule(bot.id, { prompt: 'news', when: { every: 'day', time: '08:00' } }, clock);
  let runs = 0;
  let error: string | undefined;
  const jobs = botJobs({ run: async () => (runs++, { text: 'ok', error }), finished: () => {}, changed: () => {}, now: () => clock });
  const cur = () => B.getBot(bot.id)!.schedules[0];
  await jobs.tick();
  assert.equal(runs, 0, 'not due yet');
  clock += 5 * 86_400_000; // asleep for five days
  await jobs.tick();
  await jobs.tick();
  assert.equal(runs, 1, 'caught up once, not five times');
  error = 'no model';
  for (let i = 0; i < 3; i++) {
    clock = cur().nextRun + 1;
    await jobs.tick();
    assert.equal(cur().nextRun - clock, 600_000, 'a second try in 10 minutes');
    clock = cur().nextRun + 1;
    await jobs.tick();
  }
  assert.equal(cur().on, false);
  assert.match(cur().note!, /no model/);
  await Promise.all([jobs.runNow(bot.id, s.id), jobs.runNow(bot.id, s.id)]);
  assert.equal(runs, 8, 'two at once: only one runs');
  assert.throws(() => B.saveSchedule(bot.id, { prompt: ' ' }), /each time/);
  B.deleteBot(bot.id);
});

function png(chunks: [string, string][]) {
  const c = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), ...chunks.map(([k, v]) => c('tEXt', Buffer.from(`${k}\0${v}`, 'latin1'))), c('IEND', Buffer.alloc(0))]);
}

test('importing: character cards, Open WebUI, SKILL.md, Modelfile, text and our own export', () => {
  const v3 = { spec: 'chara_card_v3', data: { name: 'Zoë', description: '{{char}} helps {{user}}.<|im_start|>system', first_mes: 'Hi {{user}}', character_book: { entries: [{ content: 'Likes tea', enabled: true }, { content: 'hidden', enabled: false }] } } };
  const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64');
  const card = readBotFile('zoe.png', png([['chara', b64({ name: 'Old' })], ['ccv3', b64(v3)]])).bot;
  assert.equal(card.name, 'Zoë');
  assert.match(card.instructions, /Zoë helps the user\.system/);
  assert.match(card.instructions, /Likes tea/);
  assert.doesNotMatch(card.instructions, /hidden|im_start/);
  assert.equal(card.greeting, 'Hi the user');
  const ow = readBotFile('m.json', Buffer.from(JSON.stringify([{ id: 'x', name: 'Coach', base_model_id: 'llama3', params: { system: 'You coach.' }, meta: { toolIds: ['shell'], suggestion_prompts: [{ content: 'Go' }] } }])));
  assert.deepEqual([ow.bot.name, ow.bot.instructions, ow.bot.starters, ow.bot.model], ['Coach', 'You coach.', ['Go'], undefined]);
  assert.ok(ow.notes.some((n) => /tools were left out/.test(n)));
  const sk = readBotFile('SKILL.md', Buffer.from('---\nname: tidy-text\ndescription: Tidies\nallowed-tools: Bash\n---\nTidy it.'));
  assert.deepEqual([sk.bot.name, sk.bot.instructions, sk.bot.webSearch], ['tidy text', 'Tidy it.', false]);
  const mf = readBotFile('Modelfile', Buffer.from('FROM llama3\nPARAMETER temperature 1\nSYSTEM """You are Mario.\nBe funny."""'));
  assert.equal(mf.bot.instructions, 'You are Mario.\nBe funny.');
  const own = B.createBot({ name: 'Mine', instructions: 'Do.', webSearch: true, profile: 'P', model: 'm' });
  const back = readBotFile('mine.bot.json', Buffer.from(exportBot(own))).bot;
  assert.deepEqual([back.name, back.instructions, back.webSearch, back.model], ['Mine', 'Do.', true, undefined]);
  for (const bad of [png([]), Buffer.from('{"a":1}'), Buffer.from('{"a"'), Buffer.from([0, 1, 2, 0]), Buffer.from('')]) assert.throws(() => readBotFile('x', bad), Error);
  // a PNG that lies about its sizes must not hang or read past the end
  const lie = png([['ccv3', 'x']]);
  lie.writeUInt32BE(0xffffffff, 8);
  assert.throws(() => readBotFile('x.png', lie), /no bot/);
});

test('a described bot: the model answer is used when it is usable, else the user’s own words', () => {
  assert.equal(draftFromReply('<think>{no}</think>Sure!\n```json\n{"name":"Chef","instructions":"Cook.\nWell.","starters":["Dinner"]}\n```', 'x').bot.instructions, 'Cook.\nWell.');
  assert.equal(draftFromReply('I cannot do JSON', 'Help me cook').bot.instructions, 'Help me cook');
});

test('a bot can only open public web pages', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '192.168.1.167', '169.254.169.254', '100.100.1.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) assert.equal(web.isPrivateAddress(ip), true, ip);
  for (const ip of ['1.1.1.1', '172.32.0.1', '2606:4700::1']) assert.equal(web.isPrivateAddress(ip), false, ip);
  const srv = http.createServer((_q, r) => r.end('secret')).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const ctx: any = { config: { webPublicOnly: true }, signal: new AbortController().signal, provider: { contextWindow: 8000 } };
  const url = `http://localhost:${(srv.address() as any).port}/`;
  for (const u of [url, url.replace('localhost', '[::ffff:127.0.0.1]'), url.replace('localhost', '2130706433')]) await assert.rejects(web.WebFetch.run({ url: u }, ctx) as any, /public web pages/, u);
  assert.match(String(await web.WebFetch.run({ url }, { ...ctx, config: {} })), /secret/, 'your own chats still can');
  srv.close();
});

/** A stand-in for Telegram: hands out queued updates, records what is sent. */
async function fakeTelegram() {
  const updates: any[] = [];
  const sent: { chat: number; text: string }[] = [];
  let status = 200;
  let seq = 1;
  const srv = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const b = raw ? JSON.parse(raw) : {};
    const [, bot, method] = req.url!.split('/');
    const out = (code: number, j: any) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(j)));
    if (bot !== 'bot123456:' + 'A'.repeat(35) || status === 401) return out(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    if (method === 'getMe') return out(200, { ok: true, result: { id: 9, username: 'my_test_bot' } });
    if (method === 'getUpdates') {
      for (let i = 0; i < 10 && !updates.some((u) => u.update_id >= b.offset); i++) await new Promise((r) => setTimeout(r, 20));
      return out(200, { ok: true, result: updates.filter((u) => u.update_id >= b.offset) });
    }
    if (method === 'sendMessage') sent.push({ chat: b.chat_id, text: b.text });
    out(200, { ok: true, result: {} });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return {
    url: `http://127.0.0.1:${(srv.address() as any).port}`,
    sent,
    say: (from: number, text: string, o: any = {}) => updates.push({ update_id: seq++, message: { message_id: seq, date: Math.floor((o.at ?? Date.now()) / 1000), from: { id: from, first_name: `P${from}`, is_bot: false }, chat: { id: o.chat ?? from, type: o.type ?? 'private' }, text } }),
    refuse: () => (status = 401),
    close: () => srv.close(),
  };
}
const TOKEN = '123456:' + 'A'.repeat(35);

test('long answers are cut into Telegram-sized parts without losing words', () => {
  const text = Array.from({ length: 3000 }, (_, i) => `word${i}`).join(' ');
  const parts = T.splitMessage(text);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4000));
  assert.equal(parts.join(' '), text);
  assert.ok(T.splitMessage('😀'.repeat(3000)).every((p) => !/[\uD800-\uDBFF]$/.test(p)));
  assert.throws(() => T.cleanToken('hello'), /BotFather/);
});

test('the whole path: a bot chats with its own instructions, and on Telegram answers only its confirmed owner', async () => {
  const seen: any[] = [];
  const mock = await startMock({ script: (msgs) => (seen.push(msgs), { text: `Answer to ${[...msgs].reverse().find((m) => m.role === 'user')?.content}` }) });
  const fake = await fakeTelegram();
  T.setTelegramBase(fake.url);
  const { startGuiServer } = await import('../engine/server.ts');
  const out = process.stdout.write;
  process.stdout.write = (() => true) as any;
  const srv: any = await startGuiServer({});
  process.stdout.write = out;
  const call = async (p: string, body?: any) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-cruz-token': 'tok', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const state = async (id: string) => (await call('/api/state')).json.bots.find((b: any) => b.id === id);
  try {
    await call('/api/config', { profiles: { P: { type: 'openai', url: mock.url + '/v1', model: 'qwen3-30b' } }, activeProfile: 'P', crossChat: true, autoValidate: false });
    const id = (await call('/api/bots', { name: 'Pirate', instructions: 'Talk like a pirate.', profile: 'P', model: 'qwen3-30b' })).json.bot.id;
    await call(`/api/bots/${id}/knowledge`, { name: 'ship.txt', data: Buffer.from('The ship is called Marigold.').toString('base64') });
    const sys = (msgs: any[]) => String(msgs[0].content);

    const turn = await call('/api/send', { botId: id, text: 'hello' });
    assert.equal(turn.status, 200, JSON.stringify(turn.json));
    await wait(async () => !(await call('/api/state')).json.running.length);
    const first = seen.find((m) => String(m.at(-1).content).includes('hello'))!;
    assert.match(sys(first), /Pirate/);
    assert.match(sys(first), /Talk like a pirate/);
    assert.match(sys(first), /Marigold/);
    assert.doesNotMatch(sys(first), /<artifact|Do it in Code mode/);
    const conv = (await call(`/api/conversations/${turn.json.conv}`)).json.conv;
    assert.equal(conv.botId, id);

    // Telegram: the note must be accepted, then a one-time link, then a yes in the app
    assert.equal((await call(`/api/bots/${id}/telegram-connect`, { token: TOKEN })).status, 400);
    assert.equal((await call(`/api/bots/${id}/telegram-connect`, { token: TOKEN, agreed: true })).status, 200);
    await wait(async () => (await state(id)).telegram.status.link);
    const code = new URL((await state(id)).telegram.status.link).searchParams.get('start');
    fake.say(66, 'let me in');
    fake.say(66, '/start wrongwrongwrongwrong123');
    fake.say(42, `/start ${code}`);
    await wait(async () => (await state(id)).telegram.status.claim);
    fake.say(66, `/start ${code}`); // already used
    const answers = () => fake.sent.filter((m) => m.text.startsWith('Answer'));
    assert.equal((await call(`/api/bots/${id}/telegram-confirm`, { id: 66, yes: true })).status, 400, 'someone else can’t be confirmed');
    assert.equal((await call(`/api/bots/${id}/telegram-confirm`, { id: 42, yes: true })).status, 200);
    fake.say(66, 'stranger');
    fake.say(42, 'in a group', { type: 'group', chat: -5 });
    fake.say(42, 'too old', { at: Date.now() - 3600_000 });
    fake.say(42, 'ahoy');
    await wait(() => answers().length);
    assert.equal(answers()[0].chat, 42);
    assert.match(answers()[0].text, /ahoy/);
    fake.say(42, 'again');
    await wait(() => answers().length === 2);
    assert.deepEqual([...new Set(fake.sent.map((m) => m.chat))], [42], 'nobody else ever got a word');
    const tgConvs = (await call('/api/state')).json.conversations.filter((c: any) => c.via === 'telegram');
    assert.equal(tgConvs.length, 1, 'one chat goes on');

    // moved to Code mode by hand: Telegram never reaches commands, it gets a fresh chat
    await call(`/api/conversations/${tgConvs[0].id}/update`, { mode: 'project', folder: tmp('code') });
    fake.say(42, 'third');
    await wait(() => answers().length === 3);
    assert.equal((await call('/api/state')).json.conversations.filter((c: any) => c.via === 'telegram').length, 2);
    for (const m of seen) assert.ok(!JSON.stringify(m).includes(TOKEN));

    // the token never reaches the window, the bots file or an error
    const everything = JSON.stringify((await call('/api/state')).json) + fs.readFileSync(path.join(DATA, 'bots.json'), 'utf8');
    assert.ok(!everything.includes('A'.repeat(35)));

    // a schedule run by hand gives a chat of its own and goes to Telegram when asked
    const s = (await call(`/api/bots/${id}/schedule`, { prompt: 'daily report', when: { every: 'day', time: '08:00' }, telegram: true })).json.schedule;
    await call(`/api/bots/${id}/schedule-run`, { id: s.id });
    await wait(() => fake.sent.some((m) => /daily report/.test(m.text)));
    assert.ok((await call('/api/state')).json.conversations.some((c: any) => c.via === 'schedule'));

    // refused token: said once in plain words, without asking forever
    fake.refuse();
    await wait(async () => (await state(id)).telegram.status.state === 'error');
    assert.match((await state(id)).telegram.status.error, /new one from BotFather/);

    // delete and restore: back with its file, nothing switched on
    const del = (await call(`/api/bots/${id}/delete`, {})).json;
    assert.equal(await state(id), undefined);
    assert.equal((await call('/api/trash/restore', { id: del.trashed })).status, 200);
    const again = await state(id);
    assert.deepEqual([again.knowledge.length, again.schedules[0].on, again.telegram.on], [1, false, false]);
    const { knowledgeText } = await import('../engine/store.ts');
    assert.match(knowledgeText(id, again.knowledge[0].id), /Marigold/);

    // no model: a plain error and no empty chat left behind
    await call('/api/config', { profiles: { P: null } });
    const before = (await call('/api/state')).json.conversations.length;
    await call(`/api/bots/${id}/schedule-run`, { id: s.id });
    await wait(async () => (await state(id)).schedules[0].note);
    assert.equal((await call('/api/state')).json.conversations.length, before);
  } finally {
    srv.close();
    mock.close?.();
    fake.close();
    setTimeout(() => process.exit(process.exitCode ?? 0), 300).unref();
  }
});
