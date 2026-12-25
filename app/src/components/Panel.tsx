// The right-hand panel: Artifacts (live preview / code, versions, copy, download, save as a project), and in
// Project mode the folder's Files and a live Preview of its web pages.
import { LINKS } from '../lib/links';
import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  X, Copy, Check, Download, ChevronLeft, ChevronRight, Code2, Eye, FolderDown, ExternalLink, RotateCw, Folder, FolderOpen, File as FileIcon,
  ChevronDown, ScrollText, Boxes, FolderTree, Terminal, Wand2, Package, GitBranch, History, ShieldCheck, Database, Rocket,
} from 'lucide-react';
import JSZip from 'jszip';
import { useStore } from '../store';
import { api, openPath, reveal, textToBase64, fileToBase64, saveFile } from '../api';
import { useArtifacts } from './ChatView';
import { GitPanel } from './GitPanel';
import { CheckpointsPanel } from './Checkpoints';
import { BuildLogPanel } from './BuildLog';
import { CodeBlock, Markdown } from './Markdown';
import { Button, Menu, copyText, Spinner, fmtBytes } from './ui';
import { fileNameFor, langOfPath, slugify } from '../lib/artifacts';
import type { Artifact, ArtifactFile } from '../lib/artifacts';
import { isBuild, useApp } from '../lib/appstate';
import { AppPreview } from './AppPreview';
import { CheckPanel } from './AppChecks';
import { DataPanel, PublishPanel } from './AppPublish';
import { PACKAGE, IS_WIN, FILE_MANAGER, baseName } from '../lib/platform';

export function Panel() {
  const device = useStore((s) => s.device);
  const drawer = useStore((s) => s.drawer);
  const panel = useStore((s) => s.panel);
  const conv = useStore((s) => s.conv);
  const setPanel = useStore((s) => s.setPanel);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const isProject = conv?.mode === 'project' && !!conv.folder;
  const app = isBuild(conv);
  const problems = useApp((s) => (s.conv === conv?.id ? (s.info?.report?.findings ?? []).filter((f) => f.level === 'block').length : 0));
  const tab = app ? (panel.tab === 'artifact' || panel.tab === 'preview' ? 'app' : panel.tab) : !isProject || ['app', 'check', 'data', 'publish'].includes(panel.tab) ? 'artifact' : panel.tab;

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!drag.current) return;
      const w = Math.min(Math.max(360, drag.current.w + (drag.current.x - e.clientX)), window.innerWidth - 420);
      setPanel({ width: w });
    };
    const up = () => {
      drag.current = null;
      document.body.style.cursor = '';
      document.querySelectorAll('iframe').forEach((f) => (f.style.pointerEvents = ''));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [setPanel]);

  return (
    <div
      className={clsx('flex h-full shrink-0 flex-col border-l border-line bg-panel', drawer ? 'fixed inset-y-0 right-0 z-30 shadow-pop pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]' : 'relative')}
      style={{ width: device === 'phone' ? '100%' : drawer ? 'min(760px, 92vw)' : panel.width }}
    >
      <div
        className="absolute top-0 bottom-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30"
        onMouseDown={(e) => {
          drag.current = { x: e.clientX, w: panel.width };
          document.body.style.cursor = 'col-resize';
          document.querySelectorAll('iframe').forEach((f) => (f.style.pointerEvents = 'none'));
        }}
      />
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&>button]:shrink-0">
        {app && (
          <>
            <TabBtn active={tab === 'app'} onClick={() => setPanel({ tab: 'app' })} icon={<Eye size={14} />} label="App" />
            <TabBtn active={tab === 'check'} onClick={() => setPanel({ tab: 'check' })} icon={<ShieldCheck size={14} />} label="Check" badge={problems} />
            <TabBtn active={tab === 'data'} onClick={() => setPanel({ tab: 'data' })} icon={<Database size={14} />} label="Data" />
            <TabBtn active={tab === 'publish'} onClick={() => setPanel({ tab: 'publish' })} icon={<Rocket size={14} />} label={conv!.build === 'mobile' ? 'Stores' : 'Publish'} />
          </>
        )}
        {!app && <TabBtn active={tab === 'artifact'} onClick={() => setPanel({ tab: 'artifact' })} icon={<Boxes size={14} />} label="Artifacts" />}
        {isProject && <TabBtn active={tab === 'files'} onClick={() => setPanel({ tab: 'files' })} icon={<FolderTree size={14} />} label="Files" />}
        {isProject && !app && <TabBtn active={tab === 'preview'} onClick={() => setPanel({ tab: 'preview' })} icon={<Eye size={14} />} label="Preview" />}
        {isProject && !app && <TabBtn active={tab === 'git'} onClick={() => setPanel({ tab: 'git' })} icon={<GitBranch size={14} />} label="Git" />}
        {isProject && <TabBtn active={tab === 'checkpoints'} onClick={() => setPanel({ tab: 'checkpoints' })} icon={<History size={14} />} label={app ? 'Undo' : 'Checkpoints'} />}
        {isProject && <TabBtn active={tab === 'log'} onClick={() => setPanel({ tab: 'log' })} icon={<ScrollText size={14} />} label="Log" />}
        </div>
        <Button variant="ghost" size="iconSm" className="shrink-0" onClick={() => setPanel({ open: false })} title="Close panel">
          <X size={16} />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {app && tab === 'app' && <AppPreview key={conv!.id} />}
        {app && tab === 'check' && <CheckPanel />}
        {app && tab === 'data' && <DataPanel key={conv!.id} />}
        {app && tab === 'publish' && <PublishPanel key={conv!.id} />}
        {tab === 'artifact' && <ArtifactView />}
        {tab === 'files' && isProject && <FilesView />}
        {tab === 'preview' && isProject && <LivePreview />}
        {tab === 'git' && isProject && <GitPanel />}
        {tab === 'checkpoints' && isProject && <CheckpointsPanel />}
        {tab === 'log' && isProject && <BuildLogPanel key={conv!.id} conv={conv!.id} />}
      </div>
    </div>
  );
}

function TabBtn({ active, onClick, icon, label, badge }: { active: boolean; onClick: () => void; icon: any; label: string; badge?: number }) {
  return (
    <button onClick={onClick} className={clsx('flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px]', active ? 'bg-hover text-fg' : 'text-muted hover:text-fg')}>
      {icon} {label}
      {!!badge && <span className="rounded-full bg-err/20 px-1.5 text-[11px] text-err" title={`${badge} to fix`}>{badge}</span>}
    </button>
  );
}

// ---------- artifacts ----------

function ArtifactView() {
  const panel = useStore((s) => s.panel);
  const setPanel = useStore((s) => s.setPanel);
  const { byId, byKey } = useArtifacts();
  const sel = panel.adhoc ?? (panel.artifactKey ? byKey.get(panel.artifactKey) : undefined) ?? [...byKey.values()].pop();
  const [view, setView] = useState<'preview' | 'code'>('preview');
  const versions = sel && 'nodeId' in sel ? byId.get(sel.id) ?? [] : [];
  const vIndex = sel && 'key' in sel ? versions.findIndex((v) => v.key === (sel as any).key) : -1;
  const previewable = sel && sel.type !== 'code';
  useEffect(() => {
    if (sel && !sel.complete) setView(sel.type === 'project' ? 'preview' : 'code');
    else if (sel?.complete && sel.type !== 'project') setView('preview');
  }, [sel?.complete, (sel as any)?.key]);

  if (!sel)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-10 text-center text-[13px] text-muted">
        <Boxes size={28} className="opacity-60" />
        <div className="font-medium text-fg-2">No artifacts yet</div>
        <div>Ask CruzCode for a web page, a React component, a diagram, a document or a whole project. It opens here with a live preview.</div>
      </div>
    );

  const all = [...byId.values()].map((l) => l[l.length - 1]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <Menu
          width={320}
          trigger={() => (
            <button className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 hover:bg-hover">
              <span className="truncate text-[14px] font-medium">{sel.title}</span>
              {!sel.complete && <Spinner size={12} />}
              {all.length > 1 && <ChevronDown size={14} className="shrink-0 text-muted" />}
            </button>
          )}
          items={all.map((a) => ({ label: a.title, hint: a.type, checked: a.id === sel.id, onClick: () => setPanel({ artifactKey: a.key, adhoc: null }) }))}
        />
        {versions.length > 1 && (
          <div className="flex items-center text-[12px] text-muted">
            <button title="Earlier version" aria-label="Earlier version" disabled={vIndex <= 0} onClick={() => setPanel({ artifactKey: versions[vIndex - 1].key })} className="rounded p-0.5 hover:bg-hover disabled:opacity-30">
              <ChevronLeft size={14} />
            </button>
            <span className="tabular-nums">
              v{vIndex + 1} / {versions.length}
            </span>
            <button title="Later version" aria-label="Later version" disabled={vIndex >= versions.length - 1} onClick={() => setPanel({ artifactKey: versions[vIndex + 1].key })} className="rounded p-0.5 hover:bg-hover disabled:opacity-30">
              <ChevronRight size={14} />
            </button>
          </div>
        )}
        <div className="flex-1" />
        {previewable && (
          <div className="flex rounded-lg border border-line p-0.5 text-[12px]">
            <button onClick={() => setView('preview')} className={clsx('flex items-center gap-1 rounded-md px-2 py-1', view === 'preview' ? 'bg-hover text-fg' : 'text-muted')}>
              <Eye size={13} /> {sel.type === 'project' ? 'Files' : 'Preview'}
            </button>
            <button onClick={() => setView('code')} className={clsx('flex items-center gap-1 rounded-md px-2 py-1', view === 'code' ? 'bg-hover text-fg' : 'text-muted')}>
              <Code2 size={13} /> {sel.type === 'project' ? 'Run' : 'Code'}
            </button>
          </div>
        )}
        <ArtifactActions a={sel} />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {sel.type === 'project' ? (
          view === 'preview' ? <ProjectArtifact a={sel} /> : <ProjectRun a={sel} />
        ) : view === 'code' || sel.type === 'code' ? (
          <div className="h-full overflow-auto p-3">
            <CodeBlock code={sel.content} lang={sel.language ?? sel.type} lines streaming={!sel.complete} />
          </div>
        ) : (
          <ArtifactPreview a={sel} />
        )}
      </div>
    </div>
  );
}

function ArtifactActions({ a }: { a: Artifact }) {
  const [copied, setCopied] = useState(false);
  const download = async () => {
    if (a.type === 'project') return downloadZip(a);
    await saveFile(fileNameFor(a), await textToBase64(a.content));
  };
  const openInBrowser = async () => {
    const st = useStore.getState();
    const dir = `${st.server?.dataDir}/previews/${slugify(a.title)}`;
    const content = a.type === 'html' ? a.content : a.type === 'svg' ? a.content : `<!doctype html><meta charset="utf-8"><pre>${a.content.replace(/</g, '&lt;')}</pre>`;
    const name = a.type === 'svg' ? 'image.svg' : 'index.html';
    const r = await api('/api/write-project', { folder: dir, files: [{ path: name, content }], overwrite: true });
    await openPath(`${r.folder}/${name}`);
  };
  return (
    <div className="flex items-center gap-0.5">
      <Button
        variant="ghost"
        size="iconSm"
        title="Copy"
        onClick={async () => {
          await copyText(a.type === 'project' ? (a.files ?? []).map((f) => `// ${f.path}\n${f.content}`).join('\n\n') : a.content);
          setCopied(true);
          setTimeout(() => setCopied(false), 1300);
        }}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </Button>
      <Button variant="ghost" size="iconSm" title={a.type === 'project' ? 'Download as .zip' : `Download ${fileNameFor(a)}`} onClick={download} disabled={!a.complete}>
        <Download size={14} />
      </Button>
      {(a.type === 'html' || a.type === 'svg') && (
        <Button variant="ghost" size="iconSm" title="Open in your browser" onClick={openInBrowser} disabled={!a.complete}>
          <ExternalLink size={14} />
        </Button>
      )}
    </div>
  );
}

async function downloadZip(a: Artifact) {
  const zip = new JSZip();
  const root = zip.folder(slugify(a.title))!;
  for (const f of a.files ?? []) root.file(f.path, f.content, { unixPermissions: f.path.endsWith('.sh') || f.content.startsWith('#!') ? 0o755 : 0o644 });
  const blob = await zip.generateAsync({ type: 'blob', platform: 'UNIX' });
  await saveFile(`${slugify(a.title)}.zip`, await fileToBase64(blob));
}

/** Write a project artifact to disk; optionally switch this chat to Project mode there. */
export async function saveProject(a: Artifact, thenOpen: boolean) {
  const st = useStore.getState();
  const r = await api<{ folder: string; files: string[] }>('/api/write-project', { name: a.title, files: (a.files ?? []).map((f) => ({ path: f.path, content: f.content })) });
  if (thenOpen && st.conv) {
    await api(`/api/conversations/${st.conv.id}/update`, { mode: 'project', folder: r.folder });
    st.setPanel({ open: true, tab: 'files' });
    st.toast(`Saved ${r.files.length} files to ${r.folder}. This chat is now in Project mode there.`, 'ok');
  } else st.toast(`Saved ${r.files.length} files to ${r.folder}`, 'ok', { label: `Show in ${FILE_MANAGER}`, run: () => reveal(r.folder) });
  return r.folder;
}

export function ArtifactPreview({ a }: { a: Artifact }) {
  if (!a.complete && a.type !== 'markdown' && a.type !== 'svg')
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[13px] text-muted">
        <Spinner /> Writing {a.title}… ({a.content.split('\n').length} lines)
      </div>
    );
  switch (a.type) {
    case 'html':
      return <HtmlFrame html={a.content} a={a} />;
    case 'svg':
      return (
        <div className="flex h-full items-center justify-center overflow-auto bg-[conic-gradient(var(--bg-2)_25%,var(--bg)_0_50%,var(--bg-2)_0_75%,var(--bg)_0)] bg-[length:20px_20px] p-6">
          <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(a.content)}`} className="max-h-full max-w-full" alt={a.title} />
        </div>
      );
    case 'markdown':
      return (
        <div className="h-full overflow-y-auto px-8 py-6 text-[15px]">
          <Markdown text={a.content} streaming={!a.complete} />
        </div>
      );
    case 'mermaid':
      return <MermaidView code={a.content} />;
    case 'react':
      return <ReactFrame code={a.content} a={a} />;
    default:
      return null;
  }
}

const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock';

// Reports runtime errors from an HTML preview to the app, so CruzCode can validate and fix it.
const ERROR_REPORTER = `<script>${LINKS}(function(){var s=0;function r(m){if(s++<3)parent.postMessage({type:'cruz-html-error',message:String(m)},'*')}window.addEventListener('error',function(e){r((e.message||'Error')+(e.lineno?' (line '+e.lineno+')':''))});window.addEventListener('unhandledrejection',function(e){r('Unhandled promise rejection: '+(e.reason&&e.reason.message||e.reason))})})()</script>`;

const autoFixes = new Map<string, number>();
/** "Always validate": when the newest version of an artifact fails in the preview, send the error to CruzCode to fix (twice at most). */
function useAutoFix(a: Artifact | undefined, err: string | null, kind: string) {
  useEffect(() => {
    if (!err || !a) return;
    const nodeId = (a as any).nodeId as string | undefined;
    const t = setTimeout(() => {
      const st = useStore.getState();
      const conv = st.conv;
      if (!conv || !nodeId || st.live || conv.current !== nodeId || st.server?.autoValidate === false) return;
      const key = `${conv.id}:${a.id}`;
      const n = autoFixes.get(key) ?? 0;
      if (n >= 2) return;
      autoFixes.set(key, n + 1);
      void api('/api/send', { conv: conv.id, auto: true, text: `CruzCode validated the ${kind} artifact "${a.title}" and it fails in the preview:\n\n${err}\n\nFix the cause and write the whole artifact again with the same id.` }).catch(() => {});
    }, 1500);
    return () => clearTimeout(t);
  }, [err, a?.id, (a as any)?.nodeId]);
}

function HtmlFrame({ html, a }: { html: string; a?: Artifact }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setErr(null);
    const onMsg = (e: MessageEvent) => {
      if (e.source === ref.current?.contentWindow && e.data?.type === 'cruz-html-error') setErr((x) => x ?? e.data.message);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [html]);
  useAutoFix(a, err, 'HTML');
  const doc = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + ERROR_REPORTER) : ERROR_REPORTER + html;
  return <iframe ref={ref} title="Preview" sandbox={SANDBOX} srcDoc={doc} className="h-full w-full border-0 bg-white" referrerPolicy="no-referrer" />;
}

function ReactFrame({ code, a }: { code: string; a?: Artifact }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useAutoFix(a, err, 'React');
  const [ready, setReady] = useState(false);
  const dark = document.documentElement.classList.contains('dark');
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;
      if (e.data?.type === 'ready') setReady(true);
      if (e.data?.type === 'error') setErr(e.data.message);
      if (e.data?.type === 'rendered') setErr(null);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);
  useEffect(() => {
    if (ready) ref.current?.contentWindow?.postMessage({ type: 'render', code, dark }, '*');
  }, [ready, code, dark]);
  const fix = () => {
    const ta = document.getElementById('composer') as HTMLTextAreaElement | null;
    if (!ta || !err) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(ta, `The React artifact fails in the preview with this error:\n\n${err}\n\nPlease fix it and write the whole artifact again.`);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
  };
  return (
    <div className="relative h-full">
      <iframe ref={ref} title="Preview" sandbox={SANDBOX} src="/preview.html" className="h-full w-full border-0 bg-white" referrerPolicy="no-referrer" />
      {err && (
        <div className="absolute right-3 bottom-3 left-3 rounded-xl border border-err/50 bg-panel p-3 shadow-pop">
          <div className="mb-1 text-[12.5px] font-semibold text-err">The component failed to render</div>
          <pre className="max-h-32 overflow-auto font-mono text-[11.5px] whitespace-pre-wrap text-fg-2">{err}</pre>
          <Button size="sm" variant="outline" className="mt-2" onClick={fix}>
            <Wand2 size={13} /> Ask CruzCode to fix it
          </Button>
        </div>
      )}
    </div>
  );
}

let mermaidSeq = 0;
function MermaidView({ code }: { code: string }) {
  const [svg, setSvg] = useState('');
  const [err, setErr] = useState('');
  const dark = document.documentElement.classList.contains('dark');
  useEffect(() => {
    let off = false;
    void (async () => {
      try {
        const m = (await import('mermaid')).default;
        m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', fontFamily: '-apple-system, sans-serif' });
        const r = await m.render(`mmd${++mermaidSeq}`, code);
        if (!off) {
          setSvg(r.svg);
          setErr('');
        }
      } catch (e: any) {
        if (!off) setErr(String(e?.message ?? e));
      }
    })();
    return () => {
      off = true;
    };
  }, [code, dark]);
  if (err) return <div className="p-6 font-mono text-[12px] whitespace-pre-wrap text-err">{err}</div>;
  if (!svg) return <div className="flex h-full items-center justify-center text-muted"><Spinner /></div>;
  return <div className="flex h-full items-start justify-center overflow-auto p-6 [&_svg]:h-auto [&_svg]:max-w-full" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** A multi-file project from chat: file tree, highlighted files, and a preview when it's a plain web page. */
function ProjectArtifact({ a }: { a: Artifact }) {
  const files = a.files ?? [];
  const [sel, setSel] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const file = files.find((f) => f.path === sel) ?? files[files.length - 1];
  const html = useMemo(() => (a.complete ? inlineWebProject(files) : null), [a.complete, files]);
  useEffect(() => {
    if (!a.complete && files.length) setSel(files[files.length - 1].path);
  }, [files.length, a.complete]);
  return (
    <div className="flex h-full">
      <div className="w-52 shrink-0 overflow-y-auto border-r border-line py-2">
        {html && (
          <button onClick={() => setShowPreview(true)} className={clsx('mx-2 mb-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px]', showPreview ? 'bg-accent text-white' : 'bg-hover text-fg hover:bg-line')}>
            <Eye size={13} /> Live preview
          </button>
        )}
        <FileTree files={files.map((f) => ({ path: f.path, dir: false }))} selected={showPreview ? null : (file?.path ?? null)} onSelect={(p) => (setSel(p), setShowPreview(false))} writing={!a.complete ? files[files.length - 1]?.path : undefined} />
      </div>
      <div className="min-w-0 flex-1 overflow-auto">
        {showPreview && html ? (
          <HtmlFrame html={html} />
        ) : file ? (
          <div className="p-3">
            <div className="mb-2 flex items-center gap-2 px-1 font-mono text-[12px] text-muted">{file.path}{!file.complete && <Spinner size={11} />}</div>
            {file.path.endsWith('.md') && file.complete ? (
              <div className="px-2 text-[14.5px]">
                <Markdown text={file.content} />
              </div>
            ) : (
              <CodeBlock code={file.content} lang={langOfPath(file.path)} lines streaming={!file.complete} />
            )}
          </div>
        ) : (
          <div className="p-6 text-[13px] text-muted">Waiting for files…</div>
        )}
      </div>
    </div>
  );
}

/** What to do with a project artifact: save it, open it in Project mode, zip it, package it. */
function ProjectRun({ a }: { a: Artifact }) {
  const conv = useStore((s) => s.conv);
  const [busy, setBusy] = useState(false);
  const hasPackaging = (a.files ?? []).some((f) => f.path.startsWith('packaging/'));
  const pkg = (a.files ?? []).find((f) => f.path === 'package.json');
  const steps = useMemo(() => {
    const out: string[] = [];
    if (pkg) out.push('npm install', /"dev"/.test(pkg.content) ? 'npm run dev' : /"start"/.test(pkg.content) ? 'npm start' : 'npm run build');
    else if ((a.files ?? []).some((f) => f.path === 'requirements.txt')) {
      const main = (a.files ?? []).find((f) => /^(main|app)\.py$/.test(f.path))?.path ?? 'main.py';
      if (IS_WIN) out.push('py -3 -m venv .venv', '.venv\\Scripts\\pip install -r requirements.txt', `.venv\\Scripts\\python ${main}`);
      else out.push('python3 -m venv .venv && source .venv/bin/activate', 'pip install -r requirements.txt', `python3 ${main}`);
    } else if ((a.files ?? []).some((f) => f.path === 'index.html')) out.push(IS_WIN ? 'start index.html' : 'open index.html');
    if (hasPackaging) out.push(IS_WIN ? `powershell -ExecutionPolicy Bypass -File ${PACKAGE.script}` : PACKAGE.script);
    return out;
  }, [a]);
  const run = async (open: boolean) => {
    setBusy(true);
    try {
      await saveProject(a, open);
    } catch (e: any) {
      useStore.getState().toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="text-[15px] font-semibold">{a.title}</div>
      <div className="mt-1 text-[13px] text-muted">{a.files?.length ?? 0} files · {fmtBytes((a.files ?? []).reduce((s, f) => s + f.content.length, 0))}</div>
      <div className="mt-5 grid gap-2.5">
        <ActionRow icon={<Terminal size={16} />} title="Open in Project mode" desc="Save the files to a folder and let CruzCode install, run, test and keep improving the project there." onClick={() => run(true)} disabled={busy || !a.complete || !conv} primary />
        <ActionRow icon={<FolderDown size={16} />} title="Save to folder" desc={`Write the files into ${useStore.getState().server?.projectsDir.replace(useStore.getState().server?.home ?? '', '~')}/`} onClick={() => run(false)} disabled={busy || !a.complete} />
        <ActionRow icon={<Download size={16} />} title="Download as .zip" desc="One archive with every file." onClick={() => downloadZip(a)} disabled={!a.complete} />
        <ActionRow
          icon={<Package size={16} />}
          title={PACKAGE.title}
          desc={hasPackaging ? `This project includes packaging scripts. Open it in Project mode and CruzCode builds the ${PACKAGE.file}.` : `Open it in Project mode, then use Package to add scripts and build a ${PACKAGE.file}.`}
          onClick={async () => {
            await run(true);
            useStore.getState().setModal({ kind: 'package' });
          }}
          disabled={busy || !a.complete || !conv}
        />
      </div>
      {steps.length > 0 && (
        <div className="mt-6">
          <div className="mb-2 text-[12.5px] font-medium text-fg-2">To run it yourself, in the project folder:</div>
          <CodeBlock code={steps.join('\n')} lang="bash" />
        </div>
      )}
    </div>
  );
}

function ActionRow({ icon, title, desc, onClick, disabled, primary }: { icon: any; title: string; desc: string; onClick: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className={clsx('flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors disabled:opacity-45', primary ? 'border-accent/60 bg-accent-soft/40 hover:bg-accent-soft/70' : 'border-line hover:bg-hover')}>
      <span className={clsx('mt-0.5', primary ? 'text-accent' : 'text-fg-2')}>{icon}</span>
      <span>
        <span className="block text-[13.5px] font-medium">{title}</span>
        <span className="block text-[12.5px] text-muted">{desc}</span>
      </span>
    </button>
  );
}

/** index.html with its local CSS and scripts inlined, so a multi-file web project previews from chat. */
function inlineWebProject(files: ArtifactFile[]): string | null {
  const index = files.find((f) => /(^|\/)index\.html?$/.test(f.path) && !f.path.startsWith('node_modules'));
  if (!index) return null;
  const base = index.path.includes('/') ? index.path.slice(0, index.path.lastIndexOf('/') + 1) : '';
  const find = (ref: string) => {
    const clean = ref.replace(/^\.\//, '').replace(/^\//, '').split(/[?#]/)[0];
    return files.find((f) => f.path === base + clean || f.path === clean);
  };
  if (/<script[^>]+src=["'][^"']*\.(tsx?|jsx)["']/.test(index.content)) return null; // needs a build step
  let html = index.content.replace(/<link[^>]+href=["']([^"']+\.css)["'][^>]*>/g, (m, href) => {
    const f = find(href);
    return f ? `<style>\n${f.content}\n</style>` : m;
  });
  html = html.replace(/<script([^>]*)\ssrc=["']([^"']+\.m?js)["']([^>]*)><\/script>/g, (m, pre, src, post) => {
    const f = find(src);
    return f ? `<script${pre}${post}>\n${f.content.replace(/<\/script/gi, '<\\/script')}\n</script>` : m;
  });
  return html;
}

// ---------- project folder: files and live preview ----------

type TreeEntry = { path: string; dir: boolean; size?: number };

function FileTree({ files, selected, onSelect, writing }: { files: TreeEntry[]; selected: string | null; onSelect: (p: string) => void; writing?: string }) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const entries = useMemo(() => {
    // include parent folders of files that came without them (artifacts)
    const all = new Map<string, TreeEntry>();
    for (const f of files) {
      const parts = f.path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const d = parts.slice(0, i).join('/');
        if (!all.has(d)) all.set(d, { path: d, dir: true });
      }
      all.set(f.path, f);
    }
    const list = [...all.values()];
    list.sort((a, b) => {
      const pa = a.path.split('/');
      const pb = b.path.split('/');
      for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
        if (pa[i] === pb[i]) continue;
        const aDir = i < pa.length - 1 || a.dir;
        const bDir = i < pb.length - 1 || b.dir;
        if (aDir !== bDir) return aDir ? -1 : 1;
        return pa[i].localeCompare(pb[i]);
      }
      return pa.length - pb.length;
    });
    return list;
  }, [files]);
  const hidden = (p: string) => [...closed].some((c) => p.startsWith(c + '/'));
  return (
    <div className="text-[12.5px]">
      {entries
        .filter((e) => !hidden(e.path))
        .map((e) => {
          const depth = e.path.split('/').length - 1;
          const name = e.path.split('/').pop();
          const isClosed = closed.has(e.path);
          return (
            <button
              key={e.path}
              onClick={() => {
                if (e.dir) {
                  const n = new Set(closed);
                  if (isClosed) n.delete(e.path);
                  else n.add(e.path);
                  setClosed(n);
                } else onSelect(e.path);
              }}
              className={clsx('flex w-full items-center gap-1.5 py-[3px] pr-2 text-left hover:bg-hover', selected === e.path ? 'bg-hover text-fg' : 'text-fg-2')}
              style={{ paddingLeft: 10 + depth * 12 }}
              title={e.path}
            >
              {e.dir ? (isClosed ? <Folder size={13} className="shrink-0 text-muted" /> : <FolderOpen size={13} className="shrink-0 text-muted" />) : <FileIcon size={13} className="shrink-0 text-muted" />}
              <span className="truncate">{name}</span>
              {writing === e.path && <Spinner size={10} />}
            </button>
          );
        })}
    </div>
  );
}

function useTree() {
  const conv = useStore((s) => s.conv);
  const version = useStore((s) => s.filesVersion);
  const [tree, setTree] = useState<{ root: string; files: (TreeEntry & { mtime: number })[] } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!conv?.folder) return;
    let off = false;
    const t = setTimeout(() => {
      api(`/api/fs/tree?conv=${conv.id}`)
        .then((r) => !off && (setTree(r), setErr('')))
        .catch((e) => !off && setErr(e.message));
    }, 150);
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [conv?.id, conv?.folder, version]);
  return { tree, err };
}

function FilesView() {
  const conv = useStore((s) => s.conv)!;
  const panel = useStore((s) => s.panel);
  const setPanel = useStore((s) => s.setPanel);
  const version = useStore((s) => s.filesVersion);
  const previewToken = useStore((s) => s.previewToken);
  const { tree, err } = useTree();
  const [content, setContent] = useState<{ path: string; text?: string; note?: string } | null>(null);
  const sel = panel.file;
  useEffect(() => {
    if (!sel) return setContent(null);
    if (/\.(png|jpe?g|gif|webp|svg|ico)$/i.test(sel)) return setContent({ path: sel, note: 'image' });
    api(`/api/fs/read?conv=${conv.id}&path=${encodeURIComponent(sel)}`)
      .then((r) => setContent({ path: sel, text: r.content, note: r.binary ? 'Binary file' : r.tooLarge ? `Too large to show (${fmtBytes(r.size)})` : undefined }))
      .catch((e) => setContent({ path: sel, note: e.message }));
  }, [sel, version, conv.id]);
  if (err) return <div className="p-6 text-[13px] text-err">{err}</div>;
  if (!tree) return <div className="flex h-full items-center justify-center text-muted"><Spinner /></div>;
  return (
    <div className="flex h-full">
      <div className="w-56 shrink-0 overflow-y-auto border-r border-line py-2">
        <div className="mb-1 flex items-center justify-between px-3 text-[11px] font-semibold tracking-wide text-muted uppercase">
          <span className="truncate" title={tree.root}>{baseName(tree.root)}</span>
          <button onClick={() => reveal(tree.root)} title={`Show in ${FILE_MANAGER}`} className="rounded p-0.5 hover:bg-hover hover:text-fg">
            <ExternalLink size={12} />
          </button>
        </div>
        {tree.files.length ? <FileTree files={tree.files} selected={sel} onSelect={(p) => setPanel({ file: p })} /> : <div className="px-3 py-2 text-[12.5px] text-muted">Empty folder. Ask CruzCode to build something.</div>}
      </div>
      <div className="min-w-0 flex-1 overflow-auto">
        {!content ? (
          <div className="flex h-full items-center justify-center px-8 text-center text-[13px] text-muted">Select a file to view it. Files update as CruzCode works.</div>
        ) : content.note === 'image' ? (
          <div className="flex h-full items-center justify-center p-6">
            <img src={`/p/${previewToken}/${conv.id}/${content.path}`} className="max-h-full max-w-full" />
          </div>
        ) : content.note ? (
          <div className="p-6 text-[13px] text-muted">{content.note}</div>
        ) : (
          <div className="p-3">
            <div className="mb-2 flex items-center justify-between px-1 font-mono text-[12px] text-muted">
              <span>{content.path}</span>
              <button onClick={() => openPath(`${tree.root}/${content.path}`)} className="flex items-center gap-1 rounded px-1.5 py-0.5 font-sans hover:bg-hover hover:text-fg">
                <ExternalLink size={12} /> Open
              </button>
            </div>
            <CodeBlock code={content.text ?? ''} lang={langOfPath(content.path)} lines />
          </div>
        )}
      </div>
    </div>
  );
}

function LivePreview() {
  const conv = useStore((s) => s.conv)!;
  const previewToken = useStore((s) => s.previewToken);
  const version = useStore((s) => s.filesVersion);
  const live = useStore((s) => s.live);
  const { tree } = useTree();
  const pages = (tree?.files ?? []).filter((f) => /\.html?$/.test(f.path) && !/node_modules|^packaging\//.test(f.path)).map((f) => f.path);
  const [page, setPage] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const current = page && pages.includes(page) ? page : (pages.find((p) => p === 'index.html') ?? pages.find((p) => /(^|\/)index\.html$/.test(p)) ?? pages[0]);
  useEffect(() => {
    if (!live) setNonce((n) => n + 1);
  }, [version, live]);
  if (!tree) return <div className="flex h-full items-center justify-center text-muted"><Spinner /></div>;
  if (!current)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-10 text-center text-[13px] text-muted">
        <Eye size={26} className="opacity-60" />
        <div className="font-medium text-fg-2">Nothing to preview yet</div>
        <div>When the project has an HTML page (index.html, or a build in dist/), it shows here and reloads as CruzCode edits it. Apps with a dev server: ask CruzCode to start it, then open its address in your browser.</div>
      </div>
    );
  const src = `/p/${previewToken}/${conv.id}/${current.split('/').map(encodeURIComponent).join('/')}?v=${nonce}`;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
        <select value={current} onChange={(e) => setPage(e.target.value)} className="min-w-0 flex-1 rounded-md border border-line bg-bg px-2 py-1 font-mono text-[12px] outline-none">
          {pages.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <Button variant="ghost" size="iconSm" title="Reload" onClick={() => setNonce((n) => n + 1)}>
          <RotateCw size={14} />
        </Button>
        <Button variant="ghost" size="iconSm" title="Open in your browser" onClick={() => openPath(`${tree.root}/${current}`)}>
          <ExternalLink size={14} />
        </Button>
      </div>
      <iframe key={src} title="Live preview" sandbox={SANDBOX} src={src} className="min-h-0 flex-1 border-0 bg-white" referrerPolicy="no-referrer" />
    </div>
  );
}
