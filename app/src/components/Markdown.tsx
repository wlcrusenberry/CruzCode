// Rich Markdown: GitHub tables and task lists, LaTeX (KaTeX), highlighted code blocks with copy/preview buttons.
import { createContext, memo, useContext, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Check, Copy, Play, WrapText, Download } from 'lucide-react';
import clsx from 'clsx';
import { highlight, escapeHtml, normLang } from '../lib/highlight';
import { copyText } from './ui';
import { openUrl, saveFile, textToBase64 } from '../api';
import { useStore } from '../store';
import { EXT, slugify } from '../lib/artifacts';

// local models often write \( \) and \[ \] for math; remark-math wants $ and $$
const fixMath = (s: string) =>
  s
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => `\n$$\n${m.trim()}\n$$\n`)
    .replace(/\\\((.+?)\\\)/g, (_, m) => `$${m}$`);

const Streaming = createContext(false);
// one object for good: a new one on every token would rebuild every code block each time
const COMPONENTS: Components = {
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
  code: function Code({ className, children, node }) {
    const streaming = useContext(Streaming);
    const raw = String(children ?? '');
    const lang = /language-([\w+#.-]+)/.exec(className ?? '')?.[1];
    const block = !!lang || raw.includes('\n') || (node as any)?.position?.start?.line !== (node as any)?.position?.end?.line;
    if (!block) return <code>{children}</code>;
    return <CodeBlock code={raw.replace(/\n$/, '')} lang={lang} streaming={streaming} />;
  },
};
const REMARK: any = [remarkGfm, [remarkMath, { singleDollarTextMath: true }]];
const REHYPE: any = [[rehypeKatex, { throwOnError: false, strict: false }]];

const Part = memo(function Part({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} components={COMPONENTS}>
      {fixMath(text)}
    </ReactMarkdown>
  );
});

/** A reply being written, cut where nothing can reach across (after a code block, before a heading), so the finished
 *  parts aren't worked out again for every word. The finished reply is shown whole. */
export function parts(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let fence = '';
  let indented = false;
  let math = false;
  for (const line of text.split('\n')) {
    const f = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && !math && /^#{1,6} /.test(line) && cur.length) (out.push(cur.join('\n')), (cur = []));
    cur.push(line);
    if (fence) {
      if (!f || f[2][0] !== fence[0] || f[2].length < fence.length || f[3].trim()) continue;
      fence = '';
      if (!f[1] && !indented) (out.push(cur.join('\n')), (cur = [])); // an indented one may belong to a list that goes on
    } else if (f) ((fence = f[2]), (indented = !!f[1]));
    else if (/^\s*(\$\$|\\\[|\\\])\s*$/.test(line)) math = !math;
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div data-own className={clsx('md', streaming && 'streaming')}>
      <Streaming.Provider value={!!streaming}>{streaming ? parts(text).map((t, i) => <Part key={i} text={t} />) : <Part text={text} />}</Streaming.Provider>
    </div>
  );
});

const PREVIEWABLE = new Set(['html', 'svg', 'jsx', 'tsx', 'mermaid', 'xml']);

export const CodeBlock = memo(function CodeBlock({ code, lang, streaming, lines, maxHeight }: { code: string; lang?: string; streaming?: boolean; lines?: boolean; maxHeight?: number }) {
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
    await saveFile(name, await textToBase64(code));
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
});
