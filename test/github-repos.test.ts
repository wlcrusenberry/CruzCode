import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as G from '../engine/git.ts';

// A fake api.github.com: records calls, answers from a table.
function fakeGitHub(routes: Record<string, (body: any) => { status?: number; json?: any }>) {
  const calls: { method: string; path: string; body: any }[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const u = new URL(String(url));
    assert.equal(u.host, 'api.github.com', 'only GitHub is called');
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: u.pathname + u.search, body });
    const h = routes[`${method} ${u.pathname}`];
    const r = h ? h(body) : { status: 404, json: { message: 'Not Found' } };
    return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  }) as any;
  return { calls, restore: () => (globalThis.fetch = orig) };
}

function bareRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-gh-src-'));
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  g('add', '.');
  g('commit', '-qm', 'first');
  g('branch', 'feature');
  return dir;
}

const repoJson = (over: any = {}) => ({ full_name: 'me/proj', name: 'proj', owner: { login: 'me' }, private: true, description: '', homepage: '', clone_url: 'https://github.com/me/proj.git', html_url: 'https://github.com/me/proj', updated_at: '', default_branch: 'main', archived: false, fork: false, permissions: { admin: true }, ...over });

test('delete refuses unless the exact owner/name is typed, and calls nothing', async () => {
  const gh = fakeGitHub({});
  try {
    await assert.rejects(G.githubDeleteRepo('t', 'me/proj', 'proj', null), /type me\/proj exactly/);
    await assert.rejects(G.githubDeleteRepo('t', 'me/proj', 'me/Proj', null), /exactly/);
    await assert.rejects(G.githubDeleteRepo('t', '../../user', '../../user', null), /owner\/name/);
    assert.equal(gh.calls.length, 0);
  } finally {
    gh.restore();
  }
});

test('delete backs up every branch first; a failed backup deletes nothing', async () => {
  const src = bareRepo();
  const backups = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-gh-bk-'));
  let gh = fakeGitHub({ 'GET /repos/me/proj': () => ({ json: repoJson({ clone_url: src }) }), 'DELETE /repos/me/proj': () => ({ status: 204 }) });
  try {
    const r = await G.githubDeleteRepo('t', 'me/proj', 'me/proj', backups);
    assert.equal(r.deleted, 'me/proj');
    assert.ok(r.backup && fs.existsSync(r.backup));
    const refs = execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: r.backup!, encoding: 'utf8' });
    assert.match(refs, /refs\/heads\/main/);
    assert.match(refs, /refs\/heads\/feature/);
    assert.deepEqual(gh.calls.map((c) => c.method), ['GET', 'DELETE']);
  } finally {
    gh.restore();
  }
  gh = fakeGitHub({ 'GET /repos/me/proj': () => ({ json: repoJson({ clone_url: '/nonexistent/repo/path' }) }), 'DELETE /repos/me/proj': () => ({ status: 204 }) });
  try {
    await assert.rejects(G.githubDeleteRepo('t', 'me/proj', 'me/proj', backups), /Couldn't back up me\/proj, so it was not deleted/);
    assert.ok(!gh.calls.some((c) => c.method === 'DELETE'));
  } finally {
    gh.restore();
  }
});

test('delete: not an admin, or a token without delete_repo, is explained', async () => {
  let gh = fakeGitHub({ 'GET /repos/org/x': () => ({ json: repoJson({ full_name: 'org/x', permissions: { admin: false } }) }) });
  try {
    await assert.rejects(G.githubDeleteRepo('t', 'org/x', 'org/x', null), /aren't an admin/);
  } finally {
    gh.restore();
  }
  gh = fakeGitHub({ 'GET /repos/me/proj': () => ({ json: repoJson() }), 'DELETE /repos/me/proj': () => ({ status: 403, json: { message: 'Must have admin rights to Repository.' } }) });
  try {
    await assert.rejects(G.githubDeleteRepo('t', 'me/proj', 'me/proj', null), /delete_repo scope/);
  } finally {
    gh.restore();
  }
});

test('create (in your account or an org, with README / .gitignore / license) and update', async () => {
  const gh = fakeGitHub({
    'POST /user/repos': (b) => ({ status: 201, json: repoJson({ full_name: `me/${b.name}`, name: b.name, private: b.private }) }),
    'POST /orgs/acme/repos': (b) => ({ status: 201, json: repoJson({ full_name: `acme/${b.name}`, name: b.name }) }),
    'PATCH /repos/me/proj': (b) => ({ json: repoJson({ ...(b.name ? { name: b.name, full_name: `me/${b.name}` } : {}), description: b.description ?? '', private: b.private ?? true, archived: !!b.archived }) }),
  });
  try {
    const a = await G.githubCreateRepo('t', { name: 'my app', private: false, login: 'me', owner: 'me', gitignore: 'Node' });
    assert.equal(a.fullName, 'me/my-app');
    assert.deepEqual(gh.calls[0].body, { name: 'my-app', private: false, description: '', gitignore_template: 'Node', auto_init: true });
    const b = await G.githubCreateRepo('t', { name: 'tool', private: true, login: 'me', owner: 'acme', license: 'mit' });
    assert.equal(b.fullName, 'acme/tool');
    assert.equal(gh.calls[1].path, '/orgs/acme/repos');
    await assert.rejects(G.githubCreateRepo('t', { name: '../x', private: true }), /letters, numbers/);

    const u = await G.githubUpdateRepo('t', 'me/proj', { name: 'proj2', description: 'New', private: false, archived: true });
    assert.equal(u.fullName, 'me/proj2');
    assert.deepEqual(gh.calls.at(-1)!.body, { name: 'proj2', description: 'New', private: false, archived: true });
    await assert.rejects(G.githubUpdateRepo('t', 'me/proj', {}), /Nothing to change/);
  } finally {
    gh.restore();
  }
});
