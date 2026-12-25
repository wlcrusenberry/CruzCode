// The engine's log: everything it prints to stderr (warnings, errors, the record of each turn) also goes to
// <data>/logs/engine.log, so problems in an app opened from Finder or the Start menu leave a trace.
// The log rotates at 2 MB (engine.log.1, .2) and never holds secrets: keys and tokens are masked on the way in.
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';

const MAX = 2_000_000;
const KEEP = 2;
let file = '';

/** Mask anything that looks like a credential. */
export function redact(s: string): string {
  return s
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '$1-••••')
    .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, '$1••••')
    .replace(/(authorization|x-api-key|api[_-]?key|token|password|secret)(["']?\s*[:=]\s*["']?)(Bearer\s+)?[^\s"',}&]{6,}/gi, '$1$2$3••••')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key ••••]')
    .replace(/\b([A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PASS|KEY|CREDENTIALS?)[A-Z0-9_]*\s*=\s*["']?)[^\s"']+/g, '$1••••')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/@]+@/gi, '$1••••@')
    .replace(/(\?|&)(token|key|api_key)=[^&\s]+/gi, '$1$2=••••');
}

function rotate() {
  try {
    if (fs.statSync(file).size < MAX) return;
  } catch {
    return;
  }
  try {
    for (let i = KEEP; i >= 1; i--) {
      const from = i === 1 ? file : `${file}.${i - 1}`;
      if (fs.existsSync(from)) fs.renameSync(from, `${file}.${i}`);
    }
  } catch {}
}

export function log(level: 'info' | 'warn' | 'error', ...args: any[]) {
  if (!file) return;
  try {
    const text = redact(args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 4, breakLength: 160 }))).join(' '));
    rotate();
    fs.appendFileSync(file, `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${text.replace(/\n/g, '\n    ')}\n`);
  } catch {} // logging must never take the engine down
}

/** Start logging to <dir>/engine.log and copy console.error / console.warn there. */
export function startLog(dir: string) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'engine.log');
  } catch {
    return;
  }
  const err = console.error.bind(console);
  const warn = console.warn.bind(console);
  console.error = (...a: any[]) => {
    log('error', ...a);
    err(...a);
  };
  console.warn = (...a: any[]) => {
    log('warn', ...a);
    warn(...a);
  };
}

export const logFile = () => file;

/** The last `lines` lines of the log (current file, then the previous one if needed). */
export function tailLog(lines = 2000): string {
  if (!file) return '';
  const read = (f: string) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  };
  let text = read(file);
  if (text.split('\n').length < lines) text = read(`${file}.1`) + text;
  return text.split('\n').slice(-lines).join('\n');
}
