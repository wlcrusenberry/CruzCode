// Cruz-Vibe → CruzCode: the first start moves the old folders to the new names, leaves links behind, updates saved
// paths in the app's own data (never in your projects), and never overwrites anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CRUZ_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-ren-h-'));
const M = await import('../engine/migrate.ts');
const OLD = 'Cruz' + '-Vibe';

test('moves Cruz-Vibe folders to CruzCode, links the old names, and updates saved paths', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-ren-')));
  const oldData = path.join(home, 'Library', 'Application Support', OLD);
  const oldProjects = path.join(home, `${OLD} Projects`);
  const oldHome = path.join(home, '.cruz' + '-vibe');
  fs.mkdirSync(path.join(oldData, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(oldProjects, 'Site'), { recursive: true });
  fs.mkdirSync(oldHome, { recursive: true });
  fs.writeFileSync(path.join(oldData, 'conversations', 'c1.json'), JSON.stringify({ folder: path.join(oldProjects, 'Site'), note: 'hi' }));
  fs.writeFileSync(path.join(oldHome, 'config.json'), JSON.stringify({ x: 1 }));
  const mine = JSON.stringify({ name: 'site', docs: oldProjects });
  fs.writeFileSync(path.join(oldProjects, 'Site', 'package.json'), mine);

  const plan = M.renamePlan(home, 'darwin', {});
  assert.equal(plan.length, 3);
  const moved = M.migrateFromOldName(plan);
  assert.equal(moved.length, 3);
  const newData = path.join(home, 'Library', 'Application Support', 'CruzCode');
  const newProjects = path.join(home, 'CruzCode Projects');
  assert.ok(fs.lstatSync(newData).isDirectory() && !fs.lstatSync(newData).isSymbolicLink());
  assert.ok(fs.lstatSync(oldData).isSymbolicLink(), 'a link is left at the old name');
  assert.equal(JSON.parse(fs.readFileSync(path.join(newData, 'conversations', 'c1.json'), 'utf8')).folder, path.join(newProjects, 'Site'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.cruzcode', 'config.json'), 'utf8')).x, 1);
  assert.equal(fs.readFileSync(path.join(newProjects, 'Site', 'package.json'), 'utf8'), mine, 'files in your projects are never changed');
  assert.ok(fs.existsSync(path.join(oldProjects, 'Site')), 'old paths still work through the link');

  // a second start does nothing
  assert.deepEqual(M.migrateFromOldName(plan), []);
});

test('never overwrites a CruzCode folder that already exists, and leaves folders set by the environment alone', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-ren2-')));
  fs.mkdirSync(path.join(home, '.cruz' + '-vibe'));
  fs.mkdirSync(path.join(home, '.cruzcode'));
  fs.writeFileSync(path.join(home, '.cruzcode', 'keep'), 'new');
  assert.deepEqual(M.migrateFromOldName([[path.join(home, '.cruz' + '-vibe'), path.join(home, '.cruzcode')]]), []);
  assert.equal(fs.readFileSync(path.join(home, '.cruzcode', 'keep'), 'utf8'), 'new');
  assert.ok(fs.existsSync(path.join(home, '.cruz' + '-vibe')));
  assert.deepEqual(M.renamePlan(home, 'darwin', { CRUZ_HOME: 'x', CRUZ_DATA: 'y', CRUZ_PROJECTS_DIR: 'z' }), []);
  const win = M.renamePlan('C:\\Users\\me', 'win32', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' });
  assert.ok(win.some(([a, b]) => a.endsWith(OLD) && b.endsWith('CruzCode')));
});

test('only the installed app moves folders, never tests or development', () => {
  assert.deepEqual(M.nameMigration, []);
  assert.equal(M.shouldMigrate({ NODE_TEST_CONTEXT: 'child' } as any), false);
  assert.equal(M.shouldMigrate({} as any), false, 'running from source');
  assert.equal(M.shouldMigrate({ CRUZ_MIGRATE: '1' } as any), true);
});

test('Windows paths saved in JSON (with doubled backslashes) are updated too', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-ren3-'));
  fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify({ folder: `C:\\Users\\me\\${OLD} Projects\\App` }));
  assert.equal(M.rewritePaths(dir, [[`C:\\Users\\me\\${OLD} Projects`, 'C:\\Users\\me\\CruzCode Projects']]), 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'p.json'), 'utf8')).folder, 'C:\\Users\\me\\CruzCode Projects\\App');
});
