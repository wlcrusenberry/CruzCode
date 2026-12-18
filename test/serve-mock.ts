// Run the fake Tiiny on a port for trying the CLI by hand: node test/serve-mock.ts
import { startMock, toolResults } from './mock-server.ts';
const m = await startMock({
  script: (msgs) => {
    const n = toolResults(msgs).length;
    if (n === 0) return { think: 'The user wants a file.', text: "I'll create **hello.txt** and then check it.", calls: [{ name: 'TodoWrite', args: { todos: [{ content: 'Create hello.txt', status: 'in_progress' }, { content: 'Verify it', status: 'pending' }] } }, { name: 'Write', args: { file_path: 'hello.txt', content: 'hello\nworld\n' } }] };
    if (n === 2) return { calls: [{ name: 'Bash', args: { command: 'wc -l hello.txt && echo ok', description: 'Count lines' } }] };
    return { text: '## Done\n\nCreated `hello.txt` with 2 lines:\n\n```\nhello\nworld\n```\n- verified with `wc`' };
  },
});
process.stdout.write(m.url + '\n');
setInterval(() => {}, 1 << 30);
