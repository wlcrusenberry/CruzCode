// Try the app's interface in a browser against the fake Tiiny: node test/gui-dev.ts  (then open the printed URL)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock, toolResults } from './mock-server.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-gui-home-'));
const demo = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-demo-'));
fs.writeFileSync(path.join(demo, 'README.md'), '# Demo project\n');
const mock = await startMock({
  script: (msgs) => {
    const n = toolResults(msgs).length;
    const lastUser = [...msgs].reverse().find((m: any) => m.role === 'user' && !String(m.content).includes('<tool_response'));
    if (String(lastUser?.content ?? '').includes('plain')) return { text: 'Just text, **no tools**.\n\n| a | b |\n|---|---|\n| 1 | 2 |' };
    if (n === 0) return { think: 'The user wants a greeting file. I will track it, write it, then check it.', text: "I'll create **hello.txt** and verify it.", calls: [{ name: 'TodoWrite', args: { todos: [{ content: 'Create hello.txt', status: 'in_progress' }, { content: 'Verify it', status: 'pending' }] } }, { name: 'Write', args: { file_path: 'hello.txt', content: 'hello\nworld\n' } }] };
    if (n === 2) return { calls: [{ name: 'Bash', args: { command: 'wc -l hello.txt && echo ok', description: 'Count lines' } }, ] };
    if (n === 3) return { calls: [{ name: 'TodoWrite', args: { todos: [{ content: 'Create hello.txt', status: 'completed' }, { content: 'Verify it', status: 'completed' }] } }] };
    return { text: '## Done\n\nCreated `hello.txt` with 2 lines:\n\n```text\nhello\nworld\n```\n\n- verified with `wc`\n- see [the docs](https://example.com)' };
  },
});
process.env.CRUZ_HOME = home;
process.env.CRUZ_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-gui-data-'));
process.env.CRUZ_PROJECTS_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cruz-gui-projects-')); // never the real ~/Cruz Projects
process.env.CRUZ_BASE_URL = mock.url;
process.env.CRUZ_TYPE = 'tiiny';
process.env.CRUZ_GUI_PORT ??= '47321';
process.env.CRUZ_GUI_TOKEN ??= 'devtoken';
const { startGuiServer } = await import('../engine/server.ts');
await startGuiServer({ project: process.argv[2] ?? demo });
console.log(`demo project: ${demo}`);
