#!/usr/bin/env node
// Development: the engine from source on :47321 (data in ./.dev-data so your real chats stay untouched unless
// you pass --real) plus Vite with hot reload on :5173. Open http://localhost:5173/?token=devtoken
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const real = process.argv.includes('--real');
const env = { ...process.env, CRUZ_GUI_PORT: '47321', CRUZ_GUI_TOKEN: 'devtoken', CRUZ_PREVIEW_TOKEN: 'devpreview' };
if (!real) {
  const d = path.join(ROOT, '.dev-data');
  fs.mkdirSync(d, { recursive: true });
  env.CRUZ_DATA = d;
}
const engine = spawn(process.execPath, [path.join(ROOT, 'bin', 'cruz.js'), '--gui-server'], { env, stdio: ['pipe', 'inherit', 'inherit'] });
const vite = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '5173'], { cwd: ROOT, stdio: 'inherit' });
console.log('\n  Cruz-Vibe dev: http://localhost:5173/?token=devtoken\n');
const stop = () => (engine.kill(), vite.kill(), process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
engine.on('exit', stop);
