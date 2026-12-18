// Text out of uploaded files. Documents (PDF, Word, OpenDocument, EPUB, RTF) are read by docread.ts on every platform;
// on macOS PDFKit (through JavaScript for Automation) and textutil are tried first, and docread.ts is the fallback.
// Everything else is read as UTF-8 text when it looks like text.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Attachment } from './store.ts';
import { documentText } from './docread.ts';

const TEXT_EXT = /\.(txt|md|markdown|mdx|csv|tsv|json|jsonl|ya?ml|toml|ini|cfg|conf|env|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|kts|swift|m|mm|c|h|cc|cpp|hpp|cs|php|pl|lua|r|sql|sh|bash|zsh|fish|ps1|bat|dockerfile|makefile|gradle|vue|svelte|astro|tex|log|gitignore|lock|plist|graphql|proto|ex|exs|erl|hs|scala|clj|dart|zig|nim|vim|el|patch|diff|srt|vtt)$/i;

export function classify(name: string, mime: string, data: Buffer): Attachment['kind'] {
  if (/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(mime) || /\.(png|jpe?g|gif|webp|bmp)$/i.test(name)) return 'image';
  if (/\.(pdf|docx?|docm|dotx|rtf|odt|ott|pages|epub)$/i.test(name) || /pdf|msword|officedocument\.wordprocessing|rtf/i.test(mime)) return 'document';
  if (TEXT_EXT.test(name) || /^text\//.test(mime) || /json|xml|javascript|typescript/.test(mime)) return 'text';
  // no extension: text if it decodes cleanly and has no NUL bytes
  const head = data.subarray(0, 8000);
  if (!head.includes(0) && (head.toString('utf8').match(/\uFFFD/g)?.length ?? 0) < 3) return 'text';
  return 'binary';
}

export function extractText(name: string, kind: Attachment['kind'], data: Buffer): string | undefined {
  if (kind === 'text') return data.toString('utf8');
  if (kind !== 'document') return undefined;
  let native: string | undefined;
  try {
    native = process.platform === 'darwin' ? macText(name, data) : undefined;
  } catch {}
  if (native && native.trim()) return native;
  try {
    const t = documentText(name, data);
    return t && t.trim() ? t : native;
  } catch {
    return native;
  }
}

/** PDFKit and textutil, the macOS tools. */
function macText(name: string, data: Buffer): string | undefined {
  const tmp = path.join(os.tmpdir(), `cruz-${process.pid}-${Date.now()}${path.extname(name)}`);
  fs.writeFileSync(tmp, data);
  try {
    if (/\.pdf$/i.test(name)) {
      const js = `ObjC.import('PDFKit'); const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(${JSON.stringify(tmp)})); d ? d.string.js : ''`;
      const r = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', maxBuffer: 50_000_000, timeout: 60_000 });
      return r.status === 0 ? r.stdout.trim() : undefined;
    }
    const r = spawnSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', tmp], { encoding: 'utf8', maxBuffer: 50_000_000, timeout: 60_000 });
    return r.status === 0 ? r.stdout.trim() : undefined;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
