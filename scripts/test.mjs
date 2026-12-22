// `npm test`: the engine tests, with the vault kept in files so no test touches the real Keychain or DPAPI.
// A script rather than `CRUZ_VAULT=file node …` in package.json, which Windows' cmd.exe can't run.
import { spawnSync } from 'node:child_process';

// a test that waits forever (say, for an approval nobody gives) fails after 3 minutes (10 on Windows, where installing an app's packages is slow) instead of stalling every check,
// and a server left open by a failed test can't keep the run alive
const r = spawnSync(process.execPath, ['--test', `--test-timeout=${process.platform === 'win32' ? 600000 : 180000}`, '--test-force-exit', ...(process.argv.slice(2).length ? process.argv.slice(2) : ['test/'])], {
  stdio: 'inherit',
  // no automatic model checks: they'd send extra requests to the tests' scripted model servers (modelcheck tests run them)
  env: { ...process.env, CRUZ_VAULT: 'file', CRUZ_NO_AUTO_MODEL_CHECK: '1' },
});
process.exit(r.status ?? 1);
