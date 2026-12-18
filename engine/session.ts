// Conversations saved as JSON lines in ~/.cruz/projects/<project>/<id>.jsonl, for --continue and /resume.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { projectDir } from './config.ts';
import type { Msg } from './provider.ts';

export type SessionMeta = { id: string; file: string; updated: number; title: string; messages: number };

export class Session {
  id: string;
  file: string;
  private dir: string;

  constructor(cwd: string, id?: string) {
    this.dir = projectDir(cwd);
    this.id = id ?? `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString('hex')}`;
    this.file = path.join(this.dir, `${this.id}.jsonl`);
  }

  append(m: Msg) {
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.appendFileSync(this.file, JSON.stringify(m) + '\n', { mode: 0o600 });
    } catch {}
  }

  /** Replace the whole file, e.g. after compaction. */
  rewrite(messages: Msg[]) {
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file, messages.map((m) => JSON.stringify(m)).join('\n') + (messages.length ? '\n' : ''), { mode: 0o600 });
    } catch {}
  }

  load(): Msg[] {
    try {
      // a line cut short by a crash mid-write is skipped, not allowed to lose the whole session
      const out: Msg[] = [];
      for (const l of fs.readFileSync(this.file, 'utf8').split('\n')) {
        if (!l.trim()) continue;
        try {
          out.push(JSON.parse(l));
        } catch {}
      }
      return out;
    } catch {
      return [];
    }
  }

  static list(cwd: string): SessionMeta[] {
    const dir = projectDir(cwd);
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    } catch {
      return [];
    }
    return files
      .map((f) => {
        const file = path.join(dir, f);
        const st = fs.statSync(file);
        let title = '';
        let messages = 0;
        try {
          const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
          messages = lines.length;
          for (const l of lines) {
            const m = JSON.parse(l);
            if (m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('<tool_response') && !m.content.startsWith('[Conversation summary')) {
              title = m.content.replace(/\s+/g, ' ').slice(0, 70);
              break;
            }
          }
        } catch {}
        return { id: f.replace(/\.jsonl$/, ''), file, updated: st.mtimeMs, title: title || '(empty)', messages };
      })
      .sort((a, b) => b.updated - a.updated);
  }
}
