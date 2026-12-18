#!/usr/bin/env node
// Fails if any source file mentions an Anthropic API endpoint, key variable or SDK. Cruz talks only to the
// model servers the user configures (Ollama, Tiiny, OpenAI-compatible).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['engine', 'app/src', 'app/preview', 'src-tauri/src', 'bin', 'scripts'];
const BANNED = [/api\.anthropic\.com/i, /ANTHROPIC_API_KEY/, /@anthropic-ai\//, /x-api-key[^\n]*anthropic/i, /claude\.ai\/api/i, /anthropic-version/i];
const SELF = fileURLToPath(import.meta.url);
const hits = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) {
      if (!['node_modules', 'target', 'dist', 'gen'].includes(e.name)) walk(p);
    } else if (/\.(ts|tsx|js|mjs|cjs|rs|json|html|md|sh|swift)$/.test(e.name) && p !== SELF) {
      const lines = fs.readFileSync(p, 'utf8').split('\n');
      lines.forEach((l, i) => BANNED.forEach((re) => re.test(l) && hits.push(`${path.relative(ROOT, p)}:${i + 1}: ${l.trim().slice(0, 120)}`)));
    }
  }
};
for (const d of DIRS) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));
// the built UI too, when present
const dist = path.join(ROOT, 'app', 'dist');
if (fs.existsSync(dist)) walk(dist);
if (hits.length) {
  console.error(`✗ Found Anthropic endpoints or keys:\n${hits.join('\n')}`);
  process.exit(1);
}
console.log('✓ No Anthropic endpoints, keys or SDKs in the source or the built UI.');
