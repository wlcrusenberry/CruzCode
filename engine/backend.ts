// Saved data and logins for app projects: a PocketBase of the project's own, running on this computer while you
// build. The app's data is described in data/collections.json, where each kind of data says WHO can see it; CruzCode
// turns that choice into the database's access rules itself (the model never writes a rule), and then tries to break
// in as a stranger and as another user, on a throwaway copy, before the app is published.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { templatesDir } from './paths.ts';
import { IS_WIN, killTree } from './platform.ts';
import { ensureTool, runTool, toolEnv } from './toolchain.ts';
import { kindOf, setDataPort } from './appbuild.ts';
import type { CheckResult } from './validate.ts';

export type Who = 'only-me' | 'signed-in' | 'team' | 'everyone' | 'inbox';
export const WHO: Record<Who, { label: string; hint: string }> = {
  'only-me': { label: 'Only the person who added it', hint: 'Private: notes, expenses, health logs' },
  'signed-in': { label: 'Anyone signed in', hint: 'Members can read it; only its owner can change it' },
  team: { label: 'Anyone signed in, and they can change it', hint: 'Shared lists that everyone edits' },
  everyone: { label: 'Everyone, without signing in', hint: 'Public: blog posts, menus. Only its owner can change it' },
  inbox: { label: 'Only you, but anyone can send one', hint: 'Contact forms and sign-up lists' },
};
const TYPES = ['text', 'number', 'bool', 'date', 'email', 'url', 'select', 'json', 'link'] as const;
export type Field = { name: string; type: (typeof TYPES)[number]; required?: boolean; options?: string[]; to?: string };
export type Collection = { name: string; who: Who; fields: Field[] };

const planFile = (root: string) => path.join(root, 'data', 'collections.json');
export const usesData = (root: string) => fs.existsSync(planFile(root));

/** Read and check data/collections.json. Problems are written for the model that has to fix them. */
export function readPlan(root: string): { collections: Collection[]; problems: string[] } {
  const problems: string[] = [];
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(planFile(root), 'utf8'));
  } catch (e: any) {
    return { collections: [], problems: [`data/collections.json isn't valid JSON: ${e.message}`] };
  }
  const list = Array.isArray(raw) ? raw : raw?.collections;
  if (!Array.isArray(list)) return { collections: [], problems: ['data/collections.json must be {"collections": [ … ]}'] };
  const out: Collection[] = [];
  const names = new Set(list.map((c: any) => String(c?.name)));
  for (const c of list) {
    const name = String(c?.name ?? '');
    const at = `collection "${name}"`;
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) problems.push(`${at}: the name must be lowercase letters, numbers and _ only`);
    if (name === 'users') problems.push(`${at}: accounts are built in; don't list users. Use another name for profiles`);
    if (!(c?.who in WHO)) problems.push(`${at}: "who" must be one of ${Object.keys(WHO).join(', ')}`);
    if (out.some((x) => x.name === name)) problems.push(`${at} is listed twice`);
    const fields: Field[] = [];
    for (const f of Array.isArray(c?.fields) ? c.fields : []) {
      const fn = String(f?.name ?? '');
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(fn) || ['id', 'created', 'updated', 'owner'].includes(fn)) problems.push(`${at}, field "${fn}": use letters, numbers and _; id, created, updated and owner are built in`);
      if (!TYPES.includes(f?.type)) problems.push(`${at}, field "${fn}": type must be one of ${TYPES.join(', ')}`);
      if (f?.type === 'select' && !(Array.isArray(f.options) && f.options.length)) problems.push(`${at}, field "${fn}": a select needs "options": ["…"]`);
      if (f?.type === 'link' && (!names.has(String(f.to)) || f.to === name)) problems.push(`${at}, field "${fn}": "to" must name another collection in this file`);
      if (fields.some((x) => x.name === fn)) problems.push(`${at}: field "${fn}" is listed twice`);
      fields.push({ name: fn, type: f?.type, required: !!f?.required, options: f?.options, to: f?.to });
    }
    if (!fields.length) problems.push(`${at} has no fields`);
    out.push({ name, who: c?.who, fields });
  }
  return { collections: problems.length ? [] : out, problems };
}

/** Change who can see one kind of data (the user's choice in the Data panel). */
export function setWho(root: string, name: string, who: string) {
  if (!(who in WHO)) throw new Error('Unknown choice');
  const raw = JSON.parse(fs.readFileSync(planFile(root), 'utf8'));
  const c = (Array.isArray(raw) ? raw : raw.collections)?.find((x: any) => x.name === name);
  if (!c) throw new Error(`There is no data called ${name}.`);
  c.who = who;
  fs.writeFileSync(planFile(root), JSON.stringify(raw, null, 2) + '\n');
}

// ---------- the rules: written here, never by a model ----------

const SIGNED = '@request.auth.id != ""';
const MINE = 'owner = @request.auth.id';
const KEEP_OWNER = '(@request.body.owner:isset = false || @request.body.owner = owner)';
export function rulesFor(who: Who) {
  const createMine = `${SIGNED} && @request.body.owner = @request.auth.id`;
  if (who === 'inbox') return { listRule: null, viewRule: null, createRule: '@request.body.owner:isset = false', updateRule: null, deleteRule: null };
  const read = who === 'everyone' ? '' : who === 'only-me' ? MINE : SIGNED;
  if (who === 'team') return { listRule: read, viewRule: read, createRule: createMine, updateRule: `${SIGNED} && ${KEEP_OWNER}`, deleteRule: SIGNED };
  return { listRule: read, viewRule: read, createRule: createMine, updateRule: `${MINE} && ${KEEP_OWNER}`, deleteRule: MINE };
}

/** A stable id, so the same collection is the same one on this computer and once published. */
const fieldId = (c: string, f: Field) => idOf([c, f.name, f.type, f.to ?? ''].join('.')); // another type is another field: a field's type can't change
const idOf = (s: string) => 'cz' + crypto.createHash('sha256').update(s).digest('hex').slice(0, 13);
/** The collections as PocketBase wants them. */
export function toPocketBase(list: Collection[]) {
  return list.map((c) => ({
    id: idOf(c.name),
    name: c.name,
    type: 'base',
    fields: [
      ...c.fields.map((f) => ({
        id: fieldId(c.name, f),
        name: f.name,
        hidden: false,
        required: f.type === 'bool' || f.type === 'number' ? false : !!f.required, // PocketBase counts 0 and false as missing
        ...(f.type === 'link' ? { type: 'relation', collectionId: idOf(f.to!), maxSelect: 1, cascadeDelete: true } : f.type === 'select' ? { type: 'select', values: f.options, maxSelect: 1 } : f.type === 'json' ? { type: 'json', maxSize: 200_000 } : { type: f.type }),
      })),
      { id: idOf(`${c.name}.owner`), name: 'owner', type: 'relation', collectionId: '_pb_users_auth_', maxSelect: 1, required: c.who !== 'inbox', cascadeDelete: true },
      { id: idOf(`${c.name}.created`), name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      { id: idOf(`${c.name}.updated`), name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
    ],
    ...rulesFor(c.who),
  }));
}
/** Accounts: people see and change only their own. */
const USER_RULES = { listRule: 'id = @request.auth.id', viewRule: 'id = @request.auth.id', createRule: '', updateRule: 'id = @request.auth.id', deleteRule: 'id = @request.auth.id' };

// Fits the plan onto a database that already holds data, here and once published. Data the plan no longer mentions is
// locked, never deleted; a field it no longer mentions is kept but hidden and not required (or nothing could be saved
// any more), and gives up its name if a new field has it. Plain old JavaScript: PocketBase runs this same text.
const FIT = `function fit(have, want) {
  var out = want.map(function (w) { return Object.assign({}, w, { fields: w.fields.slice() }); });
  have.forEach(function (h) {
    if (String(h.id).indexOf('cz') !== 0) return;
    var w = out.filter(function (x) { return x.id === h.id; })[0];
    if (!w) {
      out.push(Object.assign({}, h, { listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null }));
      return;
    }
    var names = w.fields.map(function (f) { return f.name; });
    var ids = w.fields.map(function (f) { return f.id; });
    h.fields.forEach(function (f) {
      if (String(f.id).indexOf('cz') !== 0 || ids.indexOf(f.id) >= 0) return;
      var old = Object.assign({}, f, { required: false, hidden: true });
      if (names.indexOf(f.name) >= 0) old.name = f.name + '_old_' + String(f.id).slice(-5);
      if (old.cascadeDelete) old.cascadeDelete = false;
      w.fields.push(old);
    });
  });
  return out;
}`;
const fit = new Function(`${FIT}; return fit;`)() as (have: any[], want: any[]) => any[];
const allCollections = async (at: number | string, token: string) => {
  const r = await call(at, 'GET', '/api/collections?perPage=500', undefined, token);
  if (r.status !== 200) throw new Error(`The app's database didn't answer (${r.status}).`);
  return r.body.items as any[];
};

// ---------- running it ----------

type Db = { port: number; child: ChildProcess; admin: { email: string; password: string }; token: string; applied: string };
const dbs = new Map<string, Db>();
const opening = new Map<string, Promise<Db>>();
const ADMIN = 'cruzcode@example.test';

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

type Reply = { status: number; body: any };
async function call(at: number | string, method: string, p: string, body?: any, token?: string): Promise<Reply> {
  const r = await fetch(`${typeof at === 'number' ? `http://127.0.0.1:${at}` : at}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// the database ends with CruzCode even after a crash or a forced quit: a small parent holds it and watches its own input
const HOLDER = `const c=require('node:child_process').spawn(process.argv[1],process.argv.slice(2),{stdio:'ignore',windowsHide:true});const end=()=>{c.kill('SIGKILL');process.exit(1)};c.on('exit',end);c.on('error',end);process.stdin.on('end',end);process.stdin.on('error',end);process.stdin.resume()`;
const running = new Set<ChildProcess>();
const dead = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

async function startDb(dir: string, password: string): Promise<Db> {
  const bin = await ensureTool('pocketbase');
  const node = await ensureTool('node');
  fs.mkdirSync(dir, { recursive: true });
  const mig = path.join(dir, '..', 'migrations');
  const common = ['--dir', dir, '--migrationsDir', mig];
  const up = await runTool(bin, ['superuser', 'upsert', ADMIN, password, ...common], { cwd: dir, timeoutMs: 30_000 });
  if (!up.ok) throw new Error(`The app's database couldn't start. ${up.output.split('\n').pop()}`);
  const port = await freePort();
  const child = spawn(node, ['-e', HOLDER, bin, 'serve', '--http', `127.0.0.1:${port}`, '--automigrate=0', ...common], { cwd: dir, env: toolEnv(), detached: !IS_WIN, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  running.add(child);
  child.stdin!.on('error', () => {});
  child.on('error', () => running.delete(child));
  child.on('exit', () => running.delete(child));
  for (let i = 0; ; i++) {
    if (await call(port, 'GET', '/api/health').then((r) => r.status === 200, () => false)) break;
    if (i > 200 || dead(child)) {
      killTree(child, 'SIGKILL');
      throw new Error("The app's database didn't start. Try again.");
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  const a = await call(port, 'POST', '/api/collections/_superusers/auth-with-password', { identity: ADMIN, password });
  return { port, child, admin: { email: ADMIN, password }, token: a.body.token, applied: '' };
}

/** One at a time: the preview starting and a check can both ask at once, and the database refuses to make a table twice. */
const applying = new WeakMap<Db, Promise<unknown>>();
function applyPlan(db: Db, list: Collection[]): Promise<void> {
  const next = (applying.get(db) ?? Promise.resolve()).catch(() => {}).then(() => applyNow(db, list));
  applying.set(db, next);
  return next;
}
async function applyNow(db: Db, list: Collection[]) {
  const key = JSON.stringify(list);
  if (db.applied === key) return;
  const r = await call(db.port, 'PUT', '/api/collections/import', { collections: fit(await allCollections(db.port, db.token), toPocketBase(list)), deleteMissing: false }, db.token);
  if (r.status !== 204 && r.status !== 200) throw new Error(`The data description was refused: ${r.body?.message ?? r.status} ${JSON.stringify(r.body?.data ?? {}).slice(0, 600)}`);
  const u = await call(db.port, 'PATCH', '/api/collections/users', USER_RULES, db.token);
  if (u.status !== 200) throw new Error(`Accounts couldn't be set up: ${u.body?.message}`);
  db.applied = key;
}

/** The project's database, running and matching data/collections.json. */
export async function openData(root: string): Promise<{ port: number }> {
  const { collections, problems } = readPlan(root);
  if (problems.length) throw new Error(problems.join('\n'));
  let db = dbs.get(root);
  if (!db || dead(db.child)) {
    let p = opening.get(root);
    if (p && closing.has(p)) {
      await p.catch(() => {}); // stopped while it was starting: that one ends first
      return openData(root);
    }
    if (!p) {
      // a new password every time, never written down: nothing in the project's folder opens its database
      p = startDb(path.join(root, '.cruzapp', 'data'), crypto.randomBytes(18).toString('hex')).finally(() => opening.delete(root));
      opening.set(root, p);
    }
    db = await p;
    if (closing.has(p)) {
      killTree(db.child, 'SIGKILL');
      throw new Error('The app’s database was stopped.');
    }
    dbs.set(root, db);
  }
  await applyPlan(db, collections);
  setDataPort(root, db.port);
  return { port: db.port };
}
const closing = new WeakSet<Promise<Db>>();
export function closeData(root: string) {
  const p = opening.get(root);
  if (p) closing.add(p);
  const db = dbs.get(root);
  dbs.delete(root);
  setDataPort(root, 0);
  if (db) killTree(db.child, 'SIGKILL');
}
export const closeAllData = () => {
  [...dbs.keys(), ...opening.keys()].forEach(closeData);
  for (const c of running) killTree(c, 'SIGKILL'); // the throwaway ones of a data check too
};

/** How many records each kind of data holds (for the Data panel). */
export async function dataSummary(root: string): Promise<{ name: string; who: Who; fields: string[]; count: number }[]> {
  const { collections } = readPlan(root);
  await openData(root);
  const db = dbs.get(root)!;
  return Promise.all(
    collections.map(async (c) => ({ name: c.name, who: c.who, fields: c.fields.map((f) => f.name), count: (await call(db.port, 'GET', `/api/collections/${c.name}/records?perPage=1`, undefined, db.token)).body?.totalItems ?? 0 })),
  );
}
export async function dataRows(root: string, name: string): Promise<any[]> {
  if (!readPlan(root).collections.some((c) => c.name === name)) throw new Error('No such data');
  await openData(root);
  const db = dbs.get(root)!;
  return (await call(db.port, 'GET', `/api/collections/${name}/records?perPage=50&sort=-created`, undefined, db.token)).body?.items ?? [];
}

/** The app's side: src/lib/data.js and its place-specific helper, and a first collections.json to fill in. */
export function addData(root: string): boolean {
  const kind = kindOf(root);
  if (!kind) throw new Error('This folder is not a web or phone app.');
  const from = path.join(templatesDir(), 'data');
  const put = (src: string, dest: string) => {
    const to = path.join(root, dest);
    if (fs.existsSync(to)) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(from, src), to);
    return true;
  };
  put(`place-${kind}.js`, 'src/lib/dataPlace.js');
  return put('data.js', 'src/lib/data.js');
}

// ---------- the stranger test ----------

export type Leak = { collection: string; problem: string };

const sample = (f: Field, n: number): any =>
  f.type === 'number' ? n : f.type === 'bool' ? true : f.type === 'date' ? '2026-01-02 10:00:00.000Z' : f.type === 'email' ? `sample${n}@example.test` : f.type === 'url' ? `https://example.test/${n}` : f.type === 'select' ? f.options![0] : f.type === 'json' ? { n } : `sample ${n}`;

/** Attack an app's data on a throwaway copy: as a stranger and as another user. Rules can be passed to test the test. */
export async function strangerTest(list: Collection[], tamper?: (cols: any[]) => any[]): Promise<Leak[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-stranger-'));
  const password = crypto.randomBytes(12).toString('hex');
  const leaks: Leak[] = [];
  let db: Db | null = null;
  try {
    db = await startDb(path.join(dir, 'data'), password);
    await applyPlan(db, list);
    const { port, token: admin } = db;
    if (tamper) {
      const r = await call(port, 'PUT', '/api/collections/import', { collections: tamper(toPocketBase(list)), deleteMissing: false }, admin);
      if (r.status >= 300) throw new Error(`test setup: ${JSON.stringify(r.body)}`);
    }
    const user = async (n: string) => {
      const email = `${n}@example.test`;
      const u = await call(port, 'POST', '/api/collections/users/records', { email, password, passwordConfirm: password });
      const a = await call(port, 'POST', '/api/collections/users/auth-with-password', { identity: email, password });
      if (!a.body.token) throw new Error('Signing up and in failed in the test copy of the app.');
      return { id: u.body.id as string, token: a.body.token as string };
    };
    const [alice, bob] = [await user('alice'), await user('bob')];
    // links need something to point at: each collection gets one record first, in an order that satisfies them
    const made = new Map<string, string>();
    const record = (c: Collection, owner: string | null, n: number) => ({ ...Object.fromEntries(c.fields.map((f) => [f.name, f.type === 'link' ? (made.get(f.to!) ?? '') : sample(f, n)])), ...(owner ? { owner } : {}) });
    const path_ = (c: Collection) => `/api/collections/${c.name}/records`;
    const add = async (c: Collection) => {
      const r = await call(port, 'POST', path_(c), record(c, c.who === 'inbox' ? null : alice.id, 1), admin);
      if (r.status !== 200) throw new Error(`A sample couldn't be saved in ${c.name}: ${JSON.stringify(r.body?.data ?? r.body)}`);
      return r.body.id as string;
    };
    let rest = [...list];
    while (rest.length) {
      const ready = rest.filter((c) => c.fields.every((f) => f.type !== 'link' || !f.required || made.has(f.to!)));
      if (!ready.length) throw new Error(`These collections need each other, so nothing can be added first: ${rest.map((c) => c.name).join(', ')}. Make one of the links not required.`);
      for (const c of ready) made.set(c.name, await add(c));
      rest = rest.filter((c) => !ready.includes(c));
    }
    for (const c of list) {
      const p = path_(c);
      const bad = (problem: string) => leaks.some((l) => l.collection === c.name && l.problem === problem) || leaks.push({ collection: c.name, problem });
      let id = await add(c);
      const sees = async (t?: string) => ((await call(port, 'GET', `${p}?perPage=200`, undefined, t)).body.items ?? []).some((x: any) => x.id === id) || (await call(port, 'GET', `${p}/${id}`, undefined, t)).status === 200;
      const strangerReads = c.who === 'everyone';
      const othersRead = c.who === 'everyone' || c.who === 'signed-in' || c.who === 'team';
      if (!strangerReads && (await sees())) bad('people who are not signed in can read it');
      if (!othersRead && (await sees(bob.token))) bad('other users can read it');
      for (const [label, t] of [['people who are not signed in', undefined], ['other users', bob.token]] as const) {
        const mayEdit = c.who === 'team' && !!t;
        if (!mayEdit) {
          if ((await call(port, 'PATCH', `${p}/${id}`, record(c, null, 2), t)).status === 200) bad(`${label} can change it`);
          if ((await call(port, 'DELETE', `${p}/${id}`, undefined, t)).status === 204) {
            bad(`${label} can delete it`);
            id = await add(c);
          }
        }
        if ((await call(port, 'POST', p, record(c, alice.id, 3), t)).status === 200) bad(`${label} can add things in someone else's name`);
      }
      if (c.who === 'inbox') {
        if ((await call(port, 'POST', p, record(c, null, 4))).status !== 200) bad('visitors cannot send one, but they should be able to');
        continue;
      }
      if (!(await sees(alice.token))) bad('the person who added it cannot see it');
      if ((await call(port, 'POST', p, record(c, alice.id, 5), alice.token)).status !== 200) bad('signed-in people cannot add one, but they should be able to');
      if ((await call(port, 'PATCH', `${p}/${id}`, record(c, null, 6), alice.token)).status !== 200) bad('the person who added it cannot change it');
      if ((await call(port, 'PATCH', `${p}/${id}`, { owner: bob.id }, c.who === 'team' ? bob.token : alice.token)).status === 200) bad('ownership can be handed to someone else');
    }
    const people = (await call(port, 'GET', '/api/collections/users/records', undefined, bob.token)).body.items ?? [];
    if (people.some((x: any) => x.id === alice.id)) leaks.push({ collection: 'accounts', problem: 'users can see each other’s accounts' });
    if (((await call(port, 'GET', '/api/collections/users/records')).body.items ?? []).length) leaks.push({ collection: 'accounts', problem: 'people who are not signed in can see accounts' });
    if ((await call(port, 'DELETE', `/api/collections/users/records/${alice.id}`, undefined, bob.token)).status === 204) leaks.push({ collection: 'accounts', problem: 'users can delete each other’s accounts' });
    return leaks;
  } finally {
    if (db) killTree(db.child, 'SIGKILL');
    await new Promise((r) => setTimeout(r, IS_WIN ? 500 : 50)); // Windows holds the files until the program is gone
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** After each reply: is the data description right, does the database accept it, and is it safe? */
export async function dataCheck(root: string): Promise<CheckResult | null> {
  if (!usesData(root)) return null;
  const t0 = Date.now();
  const done = (ok: boolean, output = ''): CheckResult => ({ label: 'data and logins', ok, output, ms: Date.now() - t0 });
  const { collections, problems } = readPlan(root);
  if (problems.length) return done(false, problems.join('\n'));
  addData(root);
  try {
    await openData(root);
    const leaks = await strangerTest(collections);
    return done(!leaks.length, leaks.map((l) => `${l.collection}: ${l.problem}`).join('\n'));
  } catch (e: any) {
    if (e?.declined) throw e; // PocketBase wasn't installed: nothing the model can fix
    return done(false, String(e?.message ?? e));
  }
}

// ---------- the published database ----------

/** One file PocketBase runs on its next start, bringing the live database to this app's description. Made new for every
 *  publish, so going back to an earlier description also takes effect, and handed over directly: a file someone (or the
 *  model) put in the project is never run. CRUZ_OWNER_KEY, a secret on the server, becomes the owner's password. */
export function migrationFor(root: string): { name: string; body: string } {
  const { collections, problems } = readPlan(root);
  if (problems.length) throw new Error(problems.join('\n'));
  const body = `// Written by CruzCode from data/collections.json. Don't edit: change that file and publish again.
migrate((app) => {
  ${FIT.replaceAll('\n', '\n  ')}
  const have = JSON.parse(JSON.stringify(app.findAllCollections('base')));
  app.importCollections(fit(have, ${JSON.stringify(toPocketBase(collections), null, 2).replaceAll('\n', '\n  ')}), false);
  const users = app.findCollectionByNameOrId('users');
  Object.assign(users, ${JSON.stringify(USER_RULES)});
  app.save(users);
  const key = $os.getenv('CRUZ_OWNER_KEY');
  if (key) {
    let owner;
    try {
      owner = app.findAuthRecordByEmail('_superusers', '${ADMIN}');
    } catch (_) {
      owner = new Record(app.findCollectionByNameOrId('_superusers'));
      owner.set('email', '${ADMIN}');
    }
    owner.set('password', key);
    app.save(owner);
  }
}, (app) => {});
`;
  return { name: `${Date.now()}_cruzcode_${crypto.randomBytes(4).toString('hex')}.js`, body };
}

const signIn = async (url: string, password: string): Promise<string> => {
  const a = await call(url, 'POST', '/api/collections/_superusers/auth-with-password', { identity: ADMIN, password });
  if (!a.body?.token) throw new Error('CruzCode couldn’t open the published app’s data. Publish the app again to connect it.');
  return a.body.token;
};
/** Compare the rules that are really in force in the published app with the user's choices. */
export async function liveLeaks(root: string, url: string, password: string): Promise<string[]> {
  const live = await allCollections(url, await signIn(url, password));
  const want = toPocketBase(readPlan(root).collections);
  const same = (a: any, b: any) => ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule'].every((k) => (a?.[k] ?? null) === (b[k] ?? null));
  const locked = { listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null };
  const bad = live.filter((c) => String(c.id).startsWith('cz') && !same(c, want.find((w) => w.id === c.id) ?? locked)).map((c) => String(c.name));
  bad.push(...want.filter((w) => !live.some((c) => c.id === w.id)).map((w) => w.name));
  if (!same(live.find((c) => c.name === 'users'), USER_RULES)) bad.push('accounts');
  return bad;
}
/** What people saved or sent in the published app. */
export async function liveSummary(root: string, url: string, password: string) {
  const token = await signIn(url, password);
  return Promise.all(readPlan(root).collections.map(async (c) => ({ name: c.name, count: (await call(url, 'GET', `/api/collections/${c.name}/records?perPage=1`, undefined, token)).body?.totalItems ?? 0 })));
}
export async function liveRows(root: string, url: string, password: string, name: string): Promise<any[]> {
  if (!readPlan(root).collections.some((c) => c.name === name)) throw new Error('No such data');
  return (await call(url, 'GET', `/api/collections/${name}/records?perPage=50&sort=-created`, undefined, await signIn(url, password))).body?.items ?? [];
}
