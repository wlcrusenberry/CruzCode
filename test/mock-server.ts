// A fake Tiiny / OpenAI-compatible server for tests. Replies follow a script chosen by the first user message.
import http from 'node:http';

type Reply = { text?: string; think?: string; calls?: { name: string; args: any }[] };
export type MockOpts = { rejectTools?: boolean; key?: string; /** ms between streamed chunks */ delayMs?: number; script: (msgs: any[], promptMode: boolean) => Reply };

export function startMock(opts: MockOpts): Promise<{ url: string; requests: any[]; close: () => void }> {
  const requests: any[] = [];
  const server = http.createServer(async (req, res) => {
    if (opts.key && req.headers.authorization !== `Bearer ${opts.key}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'bad key' } }));
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'qwen3-30b', thinking: 'switch' }, { id: 'other-model' }] }));
    }
    if (req.method === 'GET' && req.url === '/api/v1/models/running') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ instances: { running: [{ model_id: 'qwen3-30b' }] } }));
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      for await (const c of req) body += c;
      const j = JSON.parse(body);
      requests.push(j);
      if (opts.rejectTools && j.tools) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'tools are not supported by this chat template' } }));
      }
      const promptMode = !j.tools;
      const r = opts.script(j.messages, promptMode);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (d: any) => res.write(`data: ${JSON.stringify(d)}\n\n`);
      if (r.think) send({ choices: [{ delta: { reasoning_content: r.think } }] });
      let text = r.text ?? '';
      if (promptMode && r.calls) text += r.calls.map((c) => `\n<tool_call>\n${JSON.stringify({ name: c.name, arguments: c.args })}\n</tool_call>`).join('');
      // stream in small pieces, splitting tags across chunks on purpose
      for (let i = 0; i < text.length; i += 7) {
        send({ choices: [{ delta: { content: text.slice(i, i + 7) } }] });
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      }
      if (!promptMode && r.calls) {
        r.calls.forEach((c, idx) => {
          const args = JSON.stringify(c.args);
          send({ choices: [{ delta: { tool_calls: [{ index: idx, id: `c${idx}`, type: 'function', function: { name: c.name, arguments: '' } }] } }] });
          for (let i = 0; i < args.length; i += 10) send({ choices: [{ delta: { tool_calls: [{ index: idx, function: { arguments: args.slice(i, i + 10) } }] } }] });
        });
      }
      send({ choices: [{ delta: {}, finish_reason: r.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      server.unref(); // a failed test must not keep the run open
      const port = (server.address() as any).port;
      resolve({ url: `http://127.0.0.1:${port}`, requests, close: () => { server.closeAllConnections(); server.close(); } });
    }),
  );
}

/** Messages after the last real user message, in both wire formats. */
export function toolResults(msgs: any[]): string[] {
  const out: string[] = [];
  for (const m of msgs) {
    if (m.role === 'tool') out.push(m.content);
    if (m.role === 'user' && typeof m.content === 'string' && m.content.includes('<tool_response')) out.push(m.content);
  }
  return out;
}
