// Rich Markdown: GitHub tables and task lists, LaTeX (KaTeX), highlighted code blocks with copy/preview buttons.
import { memo, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Check, Copy, Play, WrapText, Download } from 'lucide-react';
import clsx from 'clsx';
import { highlight, escapeHtml, normLang } from '../lib/highlight';
import { copyText } from './ui';
import { openUrl, api, textToBase64 } from '../api';
import { useStore } from '../store';
import { EXT, slugify } from '../lib/artifacts';

// local models often write \( \) and \[ \] for math; remark-math wants $ and $$
const fixMath = (s: string) =>
  s
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `\n$$\n${m.trim()}\n$$\n`)
    .replace(/\\\((.+?)\\\)/g, (_, m) => `$${m}$`);

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div className={clsx('md', streaming && 'streaming')}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: true }]]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                if (href) void openUrl(href);
              }}
              title={href}
            >
              {children}
            </a>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, node }) => {
            const raw = String(children ?? '');
            const lang = /language-([\w+#.-]+)/.exec(className ?? '')?.[1];
            const block = !!lang || raw.includes('\n') || (node as any)?.position?.start?.line !== (node as any)?.position?.end?.line;
            if (!block) return <code>{children}</code>;
            return <CodeBlock code={raw.replace(/\n$/, '')} lang={lang} streaming={streaming} />;
          },
        }}
      >
        {fixMath(text)}
      </ReactMarkdown>
    </div>
  );
});

const PREVIEWABLE = new Set(['html', 'svg', 'jsx', 'tsx', 'mermaid', 'xml']);

export function CodeBlock({ code, lang, streaming, lines, maxHeight }: { code: string; lang?: string; streaming?: boolean; lines?: boolean; maxHeight?: number }) {
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const l = normLang(lang);
  useEffect(() => {
    let off = false;
    const t = setTimeout(
      () => {
        highlight(code, l)
          .then((h) => !off && setHtml(h))
          .catch(() => {});
      },
      streaming ? 250 : 0,
    );
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [code, l, streaming]);

  const canPreview = !streaming && PREVIEWABLE.has(l) && (l !== 'xml' || /^\s*<svg/i.test(code)) && code.split('\n').length > 3;
  const preview = () => {
    const type = l === 'html' ? 'html' : l === 'mermaid' ? 'mermaid' : l === 'svg' || l === 'xml' ? 'svg' : 'react';
    useStore.getState().setPanel({ open: true, tab: 'artifact', artifactKey: null, adhoc: { id: 'snippet', type, title: `${l.toUpperCase()} preview`, content: code, complete: true, language: l } });
  };
  const save = async () => {
    const name = `${slugify(code.split('\n')[0]).slice(0, 24) || 'snippet'}.${EXT[l] ?? (l || 'txt')}`;
    const r = await api('/api/save-file', { name, base64: await textToBase64(code) });
    if (r.path) useStore.getState().toast(`Saved ${r.path}`, 'ok');
  };

  return (
    <div className="code-block group/code overflow-hidden rounded-xl border border-line bg-code">
      <div className="flex h-8 items-center justify-between border-b border-line px-3 text-[11.5px] text-muted">
        <span className="font-mono">{lang || 'text'}</span>
        <div className="flex items-center gap-0.5 opacity-70 group-hover/code:opacity-100">
          {canPreview && (
            <button onClick={preview} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-fg" title="Preview in the panel">
              <Play size={12} /> Preview
            </button>
          )}
          <button onClick={() => setWrap(!wrap)} className={clsx('rounded p-1 hover:bg-hover hover:text-fg', wrap && 'text-accent')} title="Wrap lines">
            <WrapText size={13} />
          </button>
          <button onClick={save} className="rounded p-1 hover:bg-hover hover:text-fg" title="Save as file">
            <Download size={13} />
          </button>
          <button
            onClick={async () => {
              await copyText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            }}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-fg"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      <div className={clsx('code overflow-auto px-4 py-3', lines && 'code-lines', wrap && '[&_pre]:!whitespace-pre-wrap')} style={{ maxHeight }}>
        {html ? <div dangerouslySetInnerHTML={{ __html: html }} /> : <pre className="code" dangerouslySetInnerHTML={{ __html: escapeHtml(code) }} />}
      </div>
    </div>
  );
}
