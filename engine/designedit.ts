// Changes one part of a web app's code directly, without a model: the words of an element, or its look. The place comes
// from a click in the preview, and is checked here: only the project's own source files, only where a tag really is.
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './paths.ts';
import { readNotes, saveNotes } from './appbuild.ts';

export type Look = Record<string, string>;
type Change = { file: string; before: string; after: string };

const SKIP = new Set(['node_modules', '.cruzapp', 'dist', '.git', '.expo', 'build']);
const CODE = /\.(jsx?|tsx?)$/;

/** The project's own code files. */
function sources(root: string, match = CODE): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (out.length > 500) return;
      if (e.isDirectory() && !SKIP.has(e.name)) walk(path.join(d, e.name));
      else if (e.isFile() && match.test(e.name) && !/\.config\.|\.min\./.test(e.name)) out.push(path.join(d, e.name));
    }
  };
  walk(root);
  return out;
}

export type Spot = { file: string; src: string; start: number };
/** The tag a click points to ("file:line:column"), or null when that place isn't one in this project's code. */
export function spot(root: string, at: string): Spot | null {
  const m = /^(.*):(\d+):(\d+)$/.exec(at);
  if (!m) return null;
  let file: string;
  try {
    file = fs.realpathSync(path.resolve(root, m[1]));
    const rel = path.relative(fs.realpathSync(root), file);
    if (rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).some((p) => SKIP.has(p)) || !CODE.test(file) || fs.statSync(file).size > 1e6) return null;
  } catch {
    return null;
  }
  const src = fs.readFileSync(file, 'utf8');
  let start = 0;
  for (let l = 1; l < +m[2]; l++) {
    start = src.indexOf('\n', start) + 1;
    if (!start) return null;
  }
  start += +m[3] - 1;
  return /^<[A-Za-z]/.test(src.slice(start, start + 2)) ? { file, src, start } : null;
}

/** Past a quoted text or template that starts at i. */
function pastString(s: string, i: number): number {
  const q = s[i];
  for (i++; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === q) return i + 1;
    else if (q === '`' && s[i] === '$' && s[i + 1] === '{') i = pastBraces(s, i + 1) - 1;
  }
  return -1;
}
/** Past the } that closes the { at i. */
function pastBraces(s: string, i: number): number {
  let d = 0;
  for (; i < s.length && i >= 0; i++) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') {
      i = pastString(s, i) - 1;
      if (i < 0) return -1;
    } else if (c === '/' && s[i + 1] === '*') {
      i = s.indexOf('*/', i) + 1;
      if (!i) return -1;
    } else if (c === '/' && s[i + 1] === '/') {
      i = s.indexOf('\n', i);
      if (i < 0) return -1;
    } else if (c === '{') d++;
    else if (c === '}' && !--d) return i + 1;
  }
  return -1;
}
type Attr = { name: string; start: number; end: number; from: number; to: number; kind: 'text' | 'code' | 'none' };
type Tag = { name: string; nameEnd: number; attrs: Attr[]; end: number; closed: boolean };
/** Reads an opening tag: its attributes and where it ends. Null when it isn't plain enough to be sure. */
export function readTag(s: string, start: number): Tag | null {
  const n = /^<([A-Za-z][\w.:-]*)/.exec(s.slice(start, start + 200));
  if (!n) return null;
  let i = start + n[0].length;
  const tag: Tag = { name: n[1], nameEnd: i, attrs: [], end: 0, closed: false };
  while (i >= 0 && i < s.length) {
    if (/\s/.test(s[i])) i++;
    else if (s[i] === '>') return { ...tag, end: i + 1 };
    else if (s[i] === '/' && s[i + 1] === '>') return { ...tag, end: i + 2, closed: true };
    else if (s[i] === '/' && s[i + 1] === '*') i = s.indexOf('*/', i) + 2;
    else if (s[i] === '{') i = pastBraces(s, i); // {...props}
    else {
      const a = /^[A-Za-z_$][\w:.$-]*/.exec(s.slice(i, i + 200));
      if (!a) return null;
      const at: Attr = { name: a[0], start: i, end: 0, from: 0, to: 0, kind: 'none' };
      i += a[0].length;
      const eq = /^\s*=\s*/.exec(s.slice(i, i + 100));
      if (eq) {
        i += eq[0].length;
        at.from = i + 1;
        if (s[i] === '"' || s[i] === "'") {
          i = s.indexOf(s[i], i + 1) + 1; // no escapes in these
          if (!i) return null;
          at.kind = 'text';
        } else if (s[i] === '{') {
          i = pastBraces(s, i);
          at.kind = 'code';
        } else return null;
        at.to = i - 1;
      }
      at.end = i;
      tag.attrs.push(at);
    }
  }
  return null;
}

// ---------- undo ----------

const undos = new Map<string, Change[][]>();
export const canUndo = (root: string) => (undos.get(root)?.length ?? 0) > 0;
function commit(root: string, changes: Change[]) {
  for (const c of changes) writeAtomic(c.file, c.after);
  undos.set(root, [...(undos.get(root) ?? []), changes].slice(-50));
}
/** Put the last change back, unless the file has been changed by something else since. */
export function undoEdit(root: string): void {
  const list = undos.get(root);
  const last = list?.pop();
  if (!last) throw new Error('There’s nothing to undo here. Older versions are under Undo at the top of this panel.');
  const same = (c: Change) => {
    try {
      return fs.readFileSync(c.file, 'utf8') === c.after;
    } catch {
      return false;
    }
  };
  if (!last.every(same)) {
    undos.delete(root);
    throw new Error('The code has changed since then, so this can’t be undone here. Use Undo at the top of this panel.');
  }
  for (const c of last) writeAtomic(c.file, c.before);
}
/** Several changes undone as one (the automatic repairs). */
export function joinEdits(root: string, count: number) {
  const list = undos.get(root) ?? [];
  if (count < 2) return;
  const parts = list.splice(-count);
  const files = new Map<string, Change>();
  for (const c of parts.flat()) files.set(c.file, { file: c.file, before: files.get(c.file)?.before ?? c.before, after: c.after });
  list.push([...files.values()]);
}

// ---------- the look ----------

const PROPS: Record<string, RegExp> = {
  color: /^#[0-9a-f]{6}$/i,
  'background-color': /^#[0-9a-f]{6}$/i,
  'font-size': /^\d{1,3}px$/,
  'font-weight': /^(400|700)$/,
  padding: /^\d{1,3}px( \d{1,3}px)?$/,
  'border-radius': /^\d{1,3}px$/,
  'min-height': /^\d{1,3}px$/,
  'min-width': /^\d{1,3}px$/,
  'object-fit': /^cover$/,
  display: /^inline-flex$/,
  'align-items': /^center$/,
  'justify-content': /^center$/,
};
const SIZE = /^text-(xs|sm|base|lg|[2-9]?xl|\[(length:)?[\d.]+(px|rem|em)\]|\[clamp.*\])(\/.+)?$/;
const NOT_COLOR = /^text-(left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|shadow.*|opacity-.*)$/;
/** For each kind of change: the Tailwind classes it replaces, and the ones it adds. */
const CLASSES: Record<string, { old: (c: string) => boolean; add: (v: string) => string[] }> = {
  color: { old: (c) => c.startsWith('text-') && !SIZE.test(c) && !NOT_COLOR.test(c), add: (v) => [`text-[${v}]`] },
  'background-color': { old: (c) => /^(from|via|to)-/.test(c) || (/^bg-/.test(c) && !/^bg-(cover|contain|auto|center|top|bottom|left|right|fixed|local|scroll|no-repeat|repeat.*|clip-.*|origin-.*|blend-.*|opacity-.*)$/.test(c)), add: (v) => [`bg-[${v}]`] },
  'font-size': { old: (c) => SIZE.test(c), add: (v) => [`text-[${v}]${parseInt(v) >= 24 ? '/[1.15]' : ''}`] },
  'font-weight': { old: (c) => /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\]|\d+)$/.test(c), add: (v) => [v === '700' ? 'font-bold' : 'font-normal'] },
  padding: { old: (c) => /^p[xytrblse]?-/.test(c), add: (v) => (([y, x]) => (x && x !== y ? [`py-[${y}]`, `px-[${x}]`] : [`p-[${y}]`]))(v.split(' ')) },
  'border-radius': { old: (c) => /^rounded(-|$)/.test(c), add: (v) => [`rounded-[${v}]`] },
  'min-height': { old: (c) => /^min-h-/.test(c), add: (v) => [`min-h-[${v}]`] },
  'min-width': { old: (c) => /^min-w-/.test(c), add: (v) => [`min-w-[${v}]`] },
  'object-fit': { old: (c) => /^object-(contain|cover|fill|none|scale-down)$/.test(c), add: () => ['object-cover'] },
  display: { old: (c) => /^(block|inline|inline-block)$/.test(c), add: () => ['inline-flex'] },
  'align-items': { old: (c) => /^items-/.test(c), add: () => ['items-center'] },
  'justify-content': { old: (c) => /^justify-(start|end|center|between|around|evenly|normal|stretch)$/.test(c), add: () => ['justify-center'] },
};
/** Screen-size versions go too, or a new size would only count on some screens. Hover, focus and dark ones stay. */
const plainClass = (c: string) => c.replace(/^((max-|min-)?(sm|md|lg|xl|2xl):)+/, '');
export function withClasses(cls: string, look: Look): string {
  let list = cls.split(/\s+/).filter(Boolean);
  for (const [k, v] of Object.entries(look)) list = [...list.filter((c) => !CLASSES[k].old(plainClass(c))), ...CLASSES[k].add(v)];
  return list.join(' ');
}
const camel = (k: string) => k.replace(/-(\w)/g, (_, c) => c.toUpperCase());

/** Tailwind is on, and the element has no class of its own CSS that could win from it. */
function useTailwind(root: string, cls: string): boolean {
  let on = false;
  const names = cls.split(/\s+/).filter((c) => /^[A-Za-z][\w-]*$/.test(c));
  for (const f of sources(root, /\.css$/)) {
    const css = fs.readFileSync(f, 'utf8');
    on ||= /@import\s+['"]tailwindcss|@tailwind\s/.test(css);
    if (names.some((n) => new RegExp(`\\.${n}(?![\\w-])`).test(css))) return false;
  }
  return on;
}

/** Change how an element looks, in its own tag. False when there is nothing to change. */
export function setLook(root: string, at: string, look: Look): boolean {
  const bad = Object.entries(look).find(([k, v]) => !Object.hasOwn(PROPS, k) || typeof v !== 'string' || !PROPS[k].test(v));
  if (bad || !Object.keys(look).length) throw new Error('That look can’t be set.');
  const s = spot(root, at);
  const tag = s && readTag(s.src, s.start);
  if (!s || !tag) throw new Error('This part’s code has moved or isn’t simple enough to change directly. Click it again, or ask for the change in words.');
  const cls = tag.attrs.find((a) => a.name === 'className');
  const style = tag.attrs.find((a) => a.name === 'style');
  let after: string;
  const put = (from: number, to: number, t: string) => s.src.slice(0, from) + t + s.src.slice(to);
  const text = cls?.kind === 'text' ? s.src.slice(cls.from, cls.to) : '';
  if (!style && (!cls || cls.kind === 'text') && useTailwind(root, text)) {
    const next = withClasses(text, look);
    after = cls ? put(cls.from, cls.to, next) : put(tag.nameEnd, tag.nameEnd, ` className="${next}"`);
  } else {
    const mine = Object.entries(look).map(([k, v]) => `${camel(k)}: '${v}'`).join(', ');
    if (!style) after = put(cls?.end ?? tag.nameEnd, cls?.end ?? tag.nameEnd, ` style={{ ${mine} }}`);
    else {
      if (style.kind !== 'code') throw new Error('This part’s look can’t be changed directly. Ask for the change in words.');
      let code = s.src.slice(style.from, style.to).trim();
      if (code.startsWith('{') && pastBraces(code, 0) === code.length) {
        let inner = code.slice(1, -1);
        for (const k of Object.keys(look)) inner = inner.replace(new RegExp(`(^|[,{\\s])${camel(k)}\\s*:\\s*('[^']*'|"[^"]*"|[\\d.]+)\\s*(,|$)`), '$1');
        inner = inner.trim().replace(/,\s*$/, '');
        code = `{ ${inner ? `${inner}, ` : ''}${mine} }`;
      } else code = `{ ...(${code}), ${mine} }`;
      after = put(style.from, style.to, code);
    }
  }
  if (after === s.src) return false;
  commit(root, [{ file: s.file, before: s.src, after }]);
  return true;
}

// ---------- the words ----------

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', mdash: '—', ndash: '–', middot: '·', copy: '©', times: '×', rarr: '→', larr: '←' };
/** Source text as it's read on the page. */
const read = (t: string) =>
  t
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(Number(e[1].toLowerCase() === 'x' ? `0${e.slice(1)}` : e.slice(1)) || 32) : (NAMED[e] ?? m)))
    .replace(/\s+/g, ' ')
    .trim();
const jsx = (t: string) => t.replace(/[&<>{}]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '{': '&#123;', '}': '&#125;' })[c]!);

type Hit = { from: number; to: number; put: string };
/** Every place in a piece of code that holds exactly these words: between tags, or as a quoted text. */
function find(src: string, old: string, text: string): Hit[] {
  const hits: Hit[] = [];
  for (const m of src.matchAll(/(?<=[>}])([^<>{}]+)(?=[<{])/g)) {
    if (read(m[1]) !== old) continue;
    const lead = /^\s*/.exec(m[1])![0].length;
    hits.push({ from: m.index! + lead, to: m.index! + m[1].trimEnd().length, put: jsx(text) });
  }
  for (const m of src.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const attr = /[\w-]=$/.test(src.slice(Math.max(0, m.index! - 5), m.index!));
    const now = attr ? read(m[2]) : m[2].replace(/\\(['"`\\])/g, '$1').replace(/\s+/g, ' ').trim();
    if (now !== old) continue;
    const q = m[1];
    if (/^\s*:/.test(src.slice(m.index! + m[0].length, m.index! + m[0].length + 5)) && /[{,]\s*$/.test(src.slice(Math.max(0, m.index! - 40), m.index!))) continue; // a name in the data, not its words
    const put = attr ? text.replace(/&/g, '&amp;').replaceAll(q, q === '"' ? '&quot;' : '&#39;') : text.replace(/\\/g, '\\\\').replaceAll(q, `\\${q}`).replace(q === '`' ? /\$\{/g : /(?!)/g, '\\${');
    hits.push({ from: m.index! + 1, to: m.index! + m[0].length - 1, put });
  }
  return hits;
}

/** Change an element's words where they are in the code: in the element itself, or the one other place that has them. */
export function setWords(root: string, at: string, was: string, words: string): boolean {
  const old = was.replace(/\s+/g, ' ').trim();
  const text = words.replace(/\s+/g, ' ').trim().slice(0, 2000);
  if (!old || !text) throw new Error('Type the new words first. To remove this part, ask for it in words.');
  if (old === text) return false;
  const s = at ? spot(root, at) : null;
  const tag = s && readTag(s.src, s.start);
  if (s && tag && !tag.closed) {
    const close = s.src.indexOf('</', tag.end);
    const inside = close < 0 ? [] : find(`>${s.src.slice(tag.end, close)}<`, old, text);
    if (inside.length === 1) {
      const h = inside[0];
      commit(root, [{ file: s.file, before: s.src, after: s.src.slice(0, tag.end + h.from - 1) + h.put + s.src.slice(tag.end + h.to - 1) }]);
      return true;
    }
  }
  const found = sources(root).flatMap((file) => {
    const src = fs.readFileSync(file, 'utf8');
    return find(src, old, text).map((h) => ({ file, src, h }));
  });
  if (found.length > 1) throw new Error(`These words are in ${found.length} places in the app, so it isn’t clear which to change. Ask for it in words instead.`);
  if (!found.length) throw new Error('These words aren’t written in the app’s code as they stand: the app puts them together, or someone typed them in the app. Ask for the change in words, or change them in the app itself.');
  const { file, src, h } = found[0];
  commit(root, [{ file, before: src, after: src.slice(0, h.from) + h.put + src.slice(h.to) }]);
  return true;
}

// ---------- what the user chose ----------

/** Looks the user picked by hand, which the automatic check then leaves alone. */
export const chosen = (root: string): string[] => (Array.isArray(readNotes(root).chosenLooks) ? readNotes(root).chosenLooks : []);
export function rememberChoice(root: string, look: Look) {
  const add = Object.entries(look).filter(([k]) => /^(color|background-color|font-size)$/.test(k)).map(([k, v]) => `${k}:${v.toLowerCase()}`);
  if (add.length) saveNotes(root, { chosenLooks: [...new Set([...chosen(root), ...add])].slice(-100) });
}
