// Finds artifacts in a reply as it streams: <artifact id type title>…</artifact>. Also understands the
// <antArtifact identifier="…" type="application/vnd.ant.react"> form that many local models learned.

export type ArtifactType = 'html' | 'react' | 'svg' | 'markdown' | 'mermaid' | 'code' | 'project';
export type ArtifactFile = { path: string; content: string; complete: boolean };
export type Artifact = {
  id: string;
  type: ArtifactType;
  title: string;
  language?: string;
  filename?: string;
  content: string;
  files?: ArtifactFile[];
  complete: boolean;
};
export type Segment = { kind: 'md'; text: string } | { kind: 'artifact'; art: Artifact; index: number };

const TYPE_MAP: Record<string, ArtifactType> = {
  html: 'html', 'text/html': 'html',
  react: 'react', jsx: 'react', tsx: 'react', 'application/vnd.ant.react': 'react',
  svg: 'svg', 'image/svg+xml': 'svg',
  markdown: 'markdown', md: 'markdown', 'text/markdown': 'markdown', document: 'markdown',
  mermaid: 'mermaid', 'application/vnd.ant.mermaid': 'mermaid', diagram: 'mermaid',
  code: 'code', 'application/vnd.ant.code': 'code',
  project: 'project', app: 'project', files: 'project',
};

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = m[3] ?? m[4] ?? '';
  return out;
}

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'artifact';

function unfence(s: string): string {
  const t = s.replace(/^\n+/, '').replace(/\s+$/, '');
  const m = t.match(/^```[\w+-]*[^\n]*\n([\s\S]*?)\n?```$/);
  return m ? m[1] : t.replace(/^```[\w+-]*[^\n]*\n/, '');
}

function parseFiles(body: string, done: boolean): ArtifactFile[] {
  const files: ArtifactFile[] = [];
  const re = /<file\s+([^>]*)>([\s\S]*?)(<\/file>|$)/g;
  for (const m of body.matchAll(re)) {
    const a = attrs(m[1]);
    const p = a.path ?? a.name ?? a.filename;
    if (!p) continue;
    files.push({ path: p.replace(/^\.?\/+/, ''), content: unfence(m[2]), complete: !!m[3] || done });
  }
  if (files.length) return files;
  // fallback: "### path/to/file" or "**path**" followed by a fenced block
  for (const m of body.matchAll(/(?:^|\n)(?:#{1,4}\s*|\*\*|`)([\w./@-]+\.[\w]+)(?:\*\*|`)?\s*\n+```[\w+-]*\n([\s\S]*?)(\n```|$)/g))
    files.push({ path: m[1].replace(/^\.?\/+/, ''), content: m[2], complete: !!m[3] || done });
  return files;
}

function inferType(t: string | undefined, lang: string | undefined, content: string): ArtifactType {
  const key = (t ?? '').toLowerCase();
  if (TYPE_MAP[key]) {
    const ty = TYPE_MAP[key];
    if (ty === 'code' && lang && /^(html?)$/i.test(lang)) return 'html';
    if (ty === 'code' && lang && /^(jsx|tsx)$/i.test(lang) && /export\s+default/.test(content)) return 'react';
    if (ty === 'code' && lang && /^svg$/i.test(lang)) return 'svg';
    return ty;
  }
  if (/<file\s/.test(content)) return 'project';
  if (/^\s*<svg[\s>]/i.test(content)) return 'svg';
  if (/^\s*(<!doctype html|<html)/i.test(content)) return 'html';
  if (/export\s+default/.test(content) && /return\s*\(?\s*</.test(content)) return 'react';
  return 'code';
}

export function parseSegments(text: string): Segment[] {
  const segs: Segment[] = [];
  const open = /<(artifact|antArtifact)\b([^>]*)>/gi;
  let pos = 0;
  let index = 0;
  let m: RegExpExecArray | null;
  while ((m = open.exec(text))) {
    if (m.index > pos) segs.push({ kind: 'md', text: text.slice(pos, m.index) });
    const tag = m[1];
    const a = attrs(m[2]);
    const closeRe = new RegExp(`</${tag}>`, 'i');
    const rest = text.slice(m.index + m[0].length);
    const close = rest.search(closeRe);
    const done = close >= 0;
    const raw = done ? rest.slice(0, close) : rest;
    const type = inferType(a.type, a.language, raw);
    const art: Artifact = {
      id: a.id || a.identifier || slugify(a.title || `artifact-${index + 1}`),
      type,
      title: a.title || a.name || a.id || a.identifier || 'Artifact',
      language: a.language || (type === 'react' ? 'tsx' : type === 'html' ? 'html' : type === 'svg' ? 'xml' : type === 'mermaid' ? 'mermaid' : type === 'markdown' ? 'markdown' : undefined),
      filename: a.filename || a.file,
      content: type === 'project' ? raw : unfence(raw),
      complete: done,
    };
    if (type === 'project') art.files = parseFiles(raw, done);
    segs.push({ kind: 'artifact', art, index: index++ });
    if (!done) return segs;
    pos = m.index + m[0].length + close + `</${tag}>`.length;
    open.lastIndex = pos;
  }
  // hide a tag that is still arriving ("<arti")
  let tail = text.slice(pos);
  const partial = tail.match(/<[a-zA-Z]*$/);
  if (partial && ('<artifact'.startsWith(partial[0].toLowerCase()) || '<antartifact'.startsWith(partial[0].toLowerCase()))) tail = tail.slice(0, -partial[0].length);
  if (tail) segs.push({ kind: 'md', text: tail });
  return segs;
}

export type ArtifactVersion = Artifact & { key: string; nodeId: string; version: number; versions: number };

/** Every artifact on the branch, numbered: the same id written again is a new version. */
export function collectArtifacts(nodes: { id: string; text: string }[]): Map<string, ArtifactVersion[]> {
  const byId = new Map<string, ArtifactVersion[]>();
  for (const n of nodes) {
    for (const s of parseSegments(n.text)) {
      if (s.kind !== 'artifact') continue;
      const list = byId.get(s.art.id) ?? [];
      list.push({ ...s.art, key: `${n.id}:${s.index}`, nodeId: n.id, version: list.length + 1, versions: 0 });
      byId.set(s.art.id, list);
    }
  }
  for (const list of byId.values()) for (const v of list) v.versions = list.length;
  return byId;
}

export const EXT: Record<string, string> = {
  html: 'html', react: 'tsx', svg: 'svg', markdown: 'md', mermaid: 'mmd',
  python: 'py', javascript: 'js', typescript: 'ts', tsx: 'tsx', jsx: 'jsx', bash: 'sh', shell: 'sh', sh: 'sh', zsh: 'sh', rust: 'rs', go: 'go',
  swift: 'swift', java: 'java', kotlin: 'kt', c: 'c', cpp: 'cpp', 'c++': 'cpp', csharp: 'cs', ruby: 'rb', php: 'php', sql: 'sql', json: 'json',
  yaml: 'yml', toml: 'toml', css: 'css', scss: 'scss', lua: 'lua', r: 'r', dart: 'dart', xml: 'xml', dockerfile: 'Dockerfile',
};

export function fileNameFor(a: Artifact): string {
  if (a.filename) return a.filename;
  const ext = a.type === 'code' ? EXT[(a.language ?? '').toLowerCase()] ?? 'txt' : EXT[a.type] ?? 'txt';
  return `${slugify(a.title)}.${ext}`;
}

export function langOfPath(p: string): string {
  const ext = p.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby', rs: 'rust', go: 'go',
    swift: 'swift', kt: 'kotlin', java: 'java', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', sh: 'bash', zsh: 'bash', bash: 'bash',
    json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'toml', md: 'markdown', html: 'html', htm: 'html', css: 'css', scss: 'scss', sql: 'sql', xml: 'xml',
    svg: 'xml', vue: 'vue', svelte: 'svelte', lua: 'lua', dart: 'dart', r: 'r', plist: 'xml', mmd: 'mermaid', ini: 'ini', env: 'dotenv', dockerfile: 'docker',
  };
  if (/(^|\/)Dockerfile$/.test(p)) return 'docker';
  if (/(^|\/)Makefile$/.test(p)) return 'make';
  return map[ext] ?? 'text';
}
