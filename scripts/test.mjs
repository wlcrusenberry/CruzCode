// `npm test`: the engine tests, with the vault kept in files so no test touches the real Keychain or DPAPI.
// A script rather than `CRUZ_VAULT=file node …` in package.json, which Windows' cmd.exe can't run.
import { spawnSync } from 'node:child_process';

// a test that waits forever (say, for an approval nobody gives) fails after 3 minutes instead of stalling every check
const r = spawnSync(process.execPath, ['--test', '--test-timeout=180000', ...(process.argv.slice(2).length ? process.argv.slice(2) : ['test/'])], {
  stdio: 'inherit',
  env: { ...process.env, CRUZ_VAULT: 'file' },
});
process.exit(r.status ?? 1);
