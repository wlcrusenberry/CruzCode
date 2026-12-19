// A fake Tiiny / OpenAI-compatible server for tests. Replies follow a script chosen by the first user message.
import http from 'node:http';

type Reply = { text?: string; think?: string; calls?: { name: string; args: any }[] };
export type MockOpts = { rejectTools?: boolean; key?: string; /** ms between streamed chunks */ delayMs?: number; /** also offer an embedding model */ embed?: boolean; /** more /v1/models entries, as a real server sends them */ extraModels?: any[]; /** which models are running (default qwen3-30b) */ running?: string[]; /** these answer chat with 400 "does not support chat" */ noChat?: string[]; script: (msgs: any[], promptMode: boolean, body?: any) => Reply };

export function startMock(opts: MockOpts): Promise<{ url: string; requests: any[]; embedCalls: number[]; close: () => void }> {
  const requests: any[] = [];
  const embedCalls: number[] = [];
  const server = http.createServer(async (req, res) => {
    if (opts.key && req.headers.authorization !== `Bearer ${opts.key}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'bad key' } }));
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'qwen3-30b', thinking: 'switch' }, { id: 'other-model' }, ...(opts.embed ? [{ id: 'nomic-embed-text' }] : []), ...(opts.extraModels ?? [])] }));
    }
    if (opts.embed && req.method === 'POST' && req.url === '/v1/embeddings') {
      let body = '';
      for await (const c of req) body += c;
      const j = JSON.parse(body);
      embedCalls.push(j.input.length);
      // a toy meaning model: words map to topics, so "lava" and "magma" land near each other
      const topics: Record<string, number> = { volcano: 0, lava: 0, magma: 0, eruption: 0, ocean: 1, whale: 1, tide: 1, reef: 1, piano: 2, chord: 2, melody: 2, sonata: 2 };
      const vec = (t: string) => {
        const v = [0.01, 0.01, 0.01];
        for (const w of t.toLowerCase().match(/[a-z]+/g) ?? []) if (w in topics) v[topics[w]] += 1;
        return v;
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: j.input.map((t: string, i: number) => ({ index: i, embedding: vec(t) })) }));
    }
    if (req.method === 'GET' && req.url === '/api/v1/models/running') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ instances: { running: (opts.running ?? ['qwen3-30b']).map((model_id) => ({ model_id })) } }));
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      for await (const c of req) body += c;
      const j = JSON.parse(body);
      requests.push(j);
      if (opts.noChat?.includes(j.model)) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: `Model '${j.model}' does not support chat.` } }));
      }
      if (opts.rejectTools && j.tools) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'tools are not supported by this chat template' } }));
      }
      const promptMode = !j.tools;
      const r = opts.script(j.messages, promptMode, j);
      if (j.stream === false) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: r.text ?? '' }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 10 } }));
      }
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
      resolve({ url: `http://127.0.0.1:${port}`, requests, embedCalls, close: () => { server.closeAllConnections(); server.close(); } });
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
