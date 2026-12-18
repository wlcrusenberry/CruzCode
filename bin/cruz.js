#!/usr/bin/env node
// Node 22.18+ / 23.6+ runs the TypeScript sources directly (type stripping); no build step, no dependencies.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18) || (major === 23 && minor < 6)) {
  console.error(`cruz needs Node.js 22.18 or newer (you have ${process.versions.node}).`);
  process.exit(1);
}
process.removeAllListeners('warning');
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') console.error(w); });
await import('../engine/cli.ts');
