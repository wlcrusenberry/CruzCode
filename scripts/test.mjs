// `npm test`: the engine tests, with the vault kept in files so no test touches the real Keychain or DPAPI.
// A script rather than `CRUZ_VAULT=file node …` in package.json, which Windows' cmd.exe can't run.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Folders of its own from the very start: a test that sets them too late (an import that reads them first) would
// otherwise run on the settings and chats of whoever runs the tests.
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-test-'));
const own = { CRUZ_HOME: path.join(box, 'home'), CRUZ_DATA: path.join(box, 'data'), CRUZ_PROJECTS_DIR: path.join(box, 'projects') };
for (const d of Object.values(own)) fs.mkdirSync(d);

// a test that waits forever (say, for an approval nobody gives) fails after 3 minutes (10 on Windows, where installing an app's packages is slow) instead of stalling every check,
// and a server left open by a failed test can't keep the run alive
const r = spawnSync(process.execPath, ['--test', `--test-timeout=${process.platform === 'win32' ? 600000 : 180000}`, '--test-force-exit', ...(process.argv.slice(2).length ? process.argv.slice(2) : ['test/'])], {
  stdio: 'inherit',
  // no automatic model checks: they'd send extra requests to the tests' scripted model servers (modelcheck tests run them)
  env: { ...process.env, ...own, CRUZ_VAULT: 'file', CRUZ_NO_AUTO_MODEL_CHECK: '1' },
});
process.exit(r.status ?? 1);
