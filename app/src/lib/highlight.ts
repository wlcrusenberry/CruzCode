// Syntax highlighting with Shiki: one highlighter, grammars loaded on demand, the JavaScript regex engine (no
// WebAssembly), and light/dark themes at once so switching themes needs no re-highlighting.
import { createHighlighterCore } from 'shiki/core';
import type { HighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { bundledLanguages } from 'shiki/langs';

let hl: Promise<HighlighterCore> | null = null;
const loaded = new Set<string>();

const ALIAS: Record<string, string> = {
  js: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', rb: 'ruby', rs: 'rust',
  yml: 'yaml', md: 'markdown', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', kt: 'kotlin', golang: 'go', htm: 'html', svg: 'xml',
  plist: 'xml', dockerfile: 'docker', objc: 'objective-c', text: 'text', plaintext: 'text', txt: 'text', mmd: 'mermaid', ps1: 'powershell',
};

export const normLang = (l?: string) => {
  const k = (l ?? '').toLowerCase().trim();
  return ALIAS[k] ?? k;
};

function get() {
  hl ??= createHighlighterCore({
    themes: [import('shiki/themes/github-light-default.mjs'), import('shiki/themes/github-dark-default.mjs')],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return hl;
}

const cache = new Map<string, string>();

export async function highlight(code: string, lang?: string): Promise<string> {
  const l = normLang(lang);
  const key = `${l}\u0000${code}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const h = await get();
  let use = 'text';
  if (l && l !== 'text' && l in bundledLanguages) {
    if (!loaded.has(l)) {
      await h.loadLanguage((bundledLanguages as any)[l]);
      loaded.add(l);
    }
    use = l;
  }
  const html = h.codeToHtml(code, { lang: use, themes: { light: 'github-light-default', dark: 'github-dark-default' }, defaultColor: 'light' });
  if (cache.size > 400) cache.clear();
  cache.set(key, html);
  return html;
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
