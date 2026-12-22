// A Model Context Protocol client: stdio servers (a command) and streamable-HTTP servers (a url).
// Their tools are offered to the model as mcp__<server>__<tool>.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { McpServerConfig } from './config.ts';
import { VERSION } from './config.ts';
import type { Tool, ToolOutput } from './tools/types.ts';

const PROTOCOL = '2025-06-18';

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class McpClient {
  name: string;
  cfg: McpServerConfig;
  status: 'starting' | 'ready' | 'failed' = 'starting';
  error = '';
  tools: Tool[] = [];
  private proc?: ChildProcess;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private buf = '';
  private sessionId?: string;

  constructor(name: string, cfg: McpServerConfig) {
    this.name = name;
    this.cfg = cfg;
  }

  async start(cwd: string): Promise<void> {
    try {
      if (this.cfg.url) {
        // nothing to spawn
      } else if (this.cfg.command) {
        this.proc = spawn(this.cfg.command, this.cfg.args ?? [], {
          cwd: this.cfg.cwd ?? cwd,
          env: { ...process.env, ...(this.cfg.env ?? {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.proc.stdout!.on('data', (d) => this.onData(d.toString()));
        this.proc.stderr!.on('data', () => {}); // servers log here
        this.proc.on('error', (e) => this.fail(e.message));
        this.proc.on('exit', (c) => this.fail(`exited with code ${c}`));
      } else throw new Error('needs "command" or "url"');

      await this.request('initialize', {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: 'cruz', version: VERSION },
      }, 30000);
      await this.notify('notifications/initialized');
      const list: any[] = [];
      let cursor: string | undefined;
      do {
        const r = await this.request('tools/list', cursor ? { cursor } : {});
        list.push(...(r.tools ?? []));
        cursor = r.nextCursor;
      } while (cursor);
      this.tools = list.map((t) => this.wrap(t));
      this.status = 'ready';
    } catch (e: any) {
      this.fail(e.message);
    }
  }

  private fail(msg: string) {
    if (this.status === 'failed') return;
    this.status = 'failed';
    this.error = msg;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`MCP server ${this.name} ${msg}`));
    }
    this.pending.clear();
  }

  private onData(s: string) {
    this.buf += s;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (line) this.onMessage(line);
    }
  }

  private onMessage(line: string) {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id !== undefined && this.pending.has(m.id) && (m.result !== undefined || m.error)) {
      const p = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message ?? JSON.stringify(m.error)));
      else p.resolve(m.result);
    } else if (m.id !== undefined && m.method) {
      // a request from the server (ping, roots/list, …): answer so it doesn't wait
      const result = m.method === 'roots/list' ? { roots: [] } : {};
      this.send({ jsonrpc: '2.0', id: m.id, result });
    }
  }

  private send(msg: any) {
    this.proc?.stdin?.write(JSON.stringify(msg) + '\n');
  }

  private async notify(method: string, params?: any) {
    const msg = { jsonrpc: '2.0', method, ...(params ? { params } : {}) };
    if (this.cfg.url) await this.http(msg).catch(() => {});
    else this.send(msg);
  }

  request(method: string, params: any, timeout = 120000, signal?: AbortSignal): Promise<any> {
    const id = ++this.seq;
    const msg = { jsonrpc: '2.0', id, method, params };
    if (this.cfg.url) return this.http(msg, signal).then((r) => {
      if (r?.error) throw new Error(r.error.message ?? JSON.stringify(r.error));
      return r?.result;
    });
    if (this.status === 'failed') return Promise.reject(new Error(`MCP server ${this.name} is not running (${this.error})`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      signal?.addEventListener('abort', () => {
        this.pending.delete(id);
        clearTimeout(timer);
        this.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } });
        reject(new Error('Interrupted'));
      }, { once: true });
      this.send(msg);
    });
  }

  private async http(msg: any, signal?: AbortSignal): Promise<any> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL,
      ...(this.cfg.headers ?? {}),
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    const res = await fetch(this.cfg.url!, { method: 'POST', headers, body: JSON.stringify(msg), signal: signal ?? AbortSignal.timeout(120000) });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (res.status === 202 || msg.id === undefined) return undefined;
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const type = res.headers.get('content-type') ?? '';
    if (type.includes('event-stream')) {
      const text = await res.text();
      for (const block of text.split(/\n\n/)) {
        const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
        if (!data) continue;
        try {
          const j = JSON.parse(data);
          if (j.id === msg.id) return j;
        } catch {}
      }
      throw new Error('no response in the event stream');
    }
    return res.json();
  }

  private wrap(t: any): Tool {
    const full = `mcp__${this.name}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    return {
      name: full,
      description: `${t.description ?? t.title ?? t.name} (MCP server "${this.name}")`,
      parameters: t.inputSchema ?? { type: 'object', properties: {} },
      readOnly: false, // a server's own claim (readOnlyHint) decides nothing: your allow rules do
      summarize: (i) => JSON.stringify(i).slice(0, 100),
      run: async (input, ctx): Promise<ToolOutput> => {
        const r = await this.request('tools/call', { name: t.name, arguments: input ?? {} }, 600000, ctx.signal);
        const images: string[] = [];
        const parts: string[] = [];
        for (const c of r?.content ?? []) {
          if (c.type === 'text') parts.push(c.text);
          else if (c.type === 'image' && c.data) images.push(`data:${c.mimeType ?? 'image/png'};base64,${c.data}`);
          else if (c.type === 'resource') parts.push(c.resource?.text ?? `[resource ${c.resource?.uri}]`);
          else parts.push(JSON.stringify(c));
        }
        if (!parts.length && r?.structuredContent) parts.push(JSON.stringify(r.structuredContent, null, 2));
        return { text: parts.join('\n') || '(no content)', images: images.length && ctx.provider.supportsVision ? images : undefined, isError: !!r?.isError };
      },
    };
  }

  close() {
    try {
      this.proc?.kill();
    } catch {}
  }
}

export async function startMcpServers(servers: Record<string, McpServerConfig> | undefined, cwd: string): Promise<McpClient[]> {
  const clients = Object.entries(servers ?? {})
    .filter(([, c]) => !c.disabled)
    .map(([n, c]) => new McpClient(n, c));
  await Promise.all(clients.map((c) => c.start(cwd)));
  return clients;
}
