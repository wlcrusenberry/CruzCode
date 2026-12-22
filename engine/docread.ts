// Text out of documents with no outside tools, so it works the same on Windows, macOS and Linux:
// PDF (its own small parser: object streams, Flate, ToUnicode maps, form XObjects), Word .docx, OpenDocument .odt,
// EPUB, and RTF. On macOS, extract.ts tries PDFKit and textutil first and falls back to this.
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { htmlToText } from './htmltext.ts';

// ---------- zip (docx, odt, epub) ----------

const MAX_UNPACKED = 400_000_000;
/** The files in a zip archive, decompressed on demand. Throws on something that isn't a zip. */
export function readZip(buf: Buffer): Map<string, () => Buffer> {
  const files = new Map<string, () => Buffer>();
  let left = MAX_UNPACKED; // a small zip can hold gigabytes of zeros
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    files.set(name, () => {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad zip entry ${name}`);
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) {
        let out: Buffer;
        try {
          out = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, left) });
        } catch (e: any) {
          throw e?.code === 'ERR_BUFFER_TOO_LARGE' ? new Error('That file is too large once unpacked.') : e;
        }
        left -= out.length;
        return out;
      }
      throw new Error(`unsupported zip compression ${method} in ${name}`);
    });
  }
  return files;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const tidy = (s: string) =>
  s
    .replace(/[ \t\u00a0]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export function docxText(buf: Buffer): string {
  const z = readZip(buf);
  const parts = ['word/document.xml', ...[...z.keys()].filter((k) => /^word\/(footnotes|endnotes)\.xml$/.test(k))];
  const out: string[] = [];
  for (const part of parts) {
    const get = z.get(part);
    if (!get) continue;
    const xml = get().toString('utf8');
    out.push(
      decodeEntities(
        xml
          .replace(/<w:tab\/>/g, '\t')
          .replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
          .replace(/<\/w:p>/g, '\n')
          .replace(/<\/w:tc>/g, '\t')
          .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '') // field codes, not visible text
          .replace(/<[^>]+>/g, ''),
      ),
    );
  }
  if (!out.length) throw new Error('no word/document.xml: not a Word document');
  return tidy(out.join('\n\n'));
}

export function odtText(buf: Buffer): string {
  const get = readZip(buf).get('content.xml');
  if (!get) throw new Error('no content.xml: not an OpenDocument file');
  const xml = get().toString('utf8');
  return tidy(
    decodeEntities(
      xml
        .replace(/<text:tab\/>/g, '\t')
        .replace(/<text:line-break\/>/g, '\n')
        .replace(/<text:s(?: text:c="(\d+)")?\/>/g, (_, n) => ' '.repeat(Number(n) || 1))
        .replace(/<\/text:(p|h)>/g, '\n')
        .replace(/<[^>]+>/g, ''),
    ),
  );
}

const htmlText = (html: string) => htmlToText(html, { plain: true });

export function epubText(buf: Buffer): string {
  const z = readZip(buf);
  const container = z.get('META-INF/container.xml')?.().toString('utf8') ?? '';
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1] ?? [...z.keys()].find((k) => k.endsWith('.opf'));
  let order: string[] = [];
  if (opfPath && z.has(opfPath)) {
    const opf = z.get(opfPath)!().toString('utf8');
    const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const items = new Map<string, string>();
    for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
      const id = m[0].match(/\bid="([^"]+)"/)?.[1];
      const href = m[0].match(/\bhref="([^"]+)"/)?.[1];
      if (id && href) items.set(id, base + decodeURIComponent(href));
    }
    order = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)].map((m) => items.get(m[1])!).filter((f) => f && z.has(f));
  }
  if (!order.length) order = [...z.keys()].filter((k) => /\.x?html?$/i.test(k)).sort();
  return tidy(order.map((f) => htmlText(z.get(f)!().toString('utf8'))).join('\n\n'));
}

export function rtfText(src: string): string {
  let out = '';
  let i = 0;
  const skipStack: boolean[] = [];
  let skip = false;
  let uc = 1; // characters to skip after \uN
  let pendingSkip = 0;
  const DEST = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|headerl|headerr|footerl|footerr|listtable|listoverridetable|rsidtbl|generator|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|mmathPr|fldinst)$/;
  while (i < src.length) {
    const c = src[i];
    if (c === '{') {
      skipStack.push(skip);
      i++;
      if (src.startsWith('\\*', i)) skip = true;
      continue;
    }
    if (c === '}') {
      skip = skipStack.pop() ?? false;
      i++;
      continue;
    }
    if (c === '\\') {
      const m = /^\\(?:([a-zA-Z]+)(-?\d+)? ?|'([0-9a-fA-F]{2})|(.))/s.exec(src.slice(i, i + 40));
      if (!m) {
        i++;
        continue;
      }
      i += m[0].length;
      if (m[3]) {
        if (pendingSkip > 0) pendingSkip--;
        else if (!skip) out += Buffer.from([parseInt(m[3], 16)]).toString('latin1');
        continue;
      }
      if (m[4]) {
        if (!skip) out += m[4] === '~' ? '\u00a0' : m[4] === '\n' || m[4] === '\r' ? '\n' : /[\\{}]/.test(m[4]) ? m[4] : '';
        continue;
      }
      const word = m[1];
      const arg = m[2] !== undefined ? Number(m[2]) : undefined;
      if (DEST.test(word)) skip = true;
      else if (skip) continue;
      else if (word === 'par' || word === 'line' || word === 'row') out += '\n';
      else if (word === 'tab' || word === 'cell') out += '\t';
      else if (word === 'uc' && arg !== undefined) uc = arg;
      else if (word === 'u' && arg !== undefined) {
        out += String.fromCharCode(arg < 0 ? arg + 65536 : arg);
        pendingSkip = uc;
      } else if (word === 'emdash') out += '—';
      else if (word === 'endash') out += '–';
      else if (word === 'bullet') out += '•';
      else if (word === 'lquote') out += '‘';
      else if (word === 'rquote') out += '’';
      else if (word === 'ldblquote') out += '“';
      else if (word === 'rdblquote') out += '”';
      continue;
    }
    if (c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (pendingSkip > 0) pendingSkip--;
    else if (!skip) out += c;
    i++;
  }
  return tidy(out);
}

// ---------- PDF ----------

type PdfVal = number | string | boolean | null | PdfName | PdfRef | PdfVal[] | PdfDict | PdfStr;
class PdfName {
  n: string;
  constructor(n: string) {
    this.n = n;
  }
}
class PdfRef {
  num: number;
  constructor(num: number) {
    this.num = num;
  }
}
class PdfStr {
  b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
  }
}
type PdfDict = { [k: string]: PdfVal };
const isDict = (v: any): v is PdfDict => !!v && typeof v === 'object' && !(v instanceof PdfName) && !(v instanceof PdfRef) && !(v instanceof PdfStr) && !Array.isArray(v);
const nameOf = (v: any) => (v instanceof PdfName ? v.n : undefined);

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));

/** A tokenizer/parser for PDF objects and content streams over a byte buffer. */
class Lexer {
  pos: number;
  b: Buffer;
  constructor(b: Buffer, pos = 0) {
    this.b = b;
    this.pos = pos;
  }
  skipWs() {
    const b = this.b;
    while (this.pos < b.length) {
      const c = b[this.pos];
      if (WS.has(c)) this.pos++;
      else if (c === 37 /* % */) {
        while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++;
      } else break;
    }
  }
  /** The next token: a value, or an operator as { op }. Undefined at the end. */
  next(): PdfVal | { op: string } | undefined {
    this.skipWs();
    const b = this.b;
    if (this.pos >= b.length) return undefined;
    const c = b[this.pos];
    if (c === 47 /* / */) {
      let e = ++this.pos;
      while (e < b.length && !WS.has(b[e]) && !DELIM.has(b[e])) e++;
      const raw = b.toString('latin1', this.pos, e);
      this.pos = e;
      return new PdfName(raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
    }
    if (c === 40 /* ( */) return this.literal();
    if (c === 60 /* < */) {
      if (b[this.pos + 1] === 60) {
        this.pos += 2;
        return this.dict();
      }
      let e = this.pos + 1;
      while (e < b.length && b[e] !== 62) e++;
      const hex = b.toString('latin1', this.pos + 1, e).replace(/[^0-9a-fA-F]/g, '');
      this.pos = e + 1;
      return new PdfStr(Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex'));
    }
    if (c === 91 /* [ */) {
      this.pos++;
      const arr: PdfVal[] = [];
      for (let guard = 0; guard < 1e6; guard++) {
        this.skipWs();
        if (this.pos >= b.length) break;
        if (b[this.pos] === 93) {
          this.pos++;
          break;
        }
        const v = this.value();
        if (v === undefined) break;
        arr.push(v);
      }
      return arr;
    }
    if (c === 62 && b[this.pos + 1] === 62) {
      this.pos += 2;
      return { op: '>>' };
    }
    if (c === 93 || c === 123 || c === 125 || c === 41 || c === 62) {
      this.pos++;
      return { op: String.fromCharCode(c) };
    }
    let e = this.pos;
    while (e < b.length && !WS.has(b[e]) && !DELIM.has(b[e])) e++;
    if (e === this.pos) e++;
    const word = b.toString('latin1', this.pos, e);
    this.pos = e;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return Number(word);
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    return { op: word };
  }
  /** A value, with "n g R" references folded in. */
  value(): PdfVal | undefined {
    const t = this.next();
    if (t === undefined) return undefined;
    if (typeof t === 'number' && Number.isInteger(t)) {
      const save = this.pos;
      const g = this.next();
      if (typeof g === 'number') {
        const r = this.next();
        if (r && typeof r === 'object' && 'op' in r && r.op === 'R') return new PdfRef(t);
      }
      this.pos = save;
      return t;
    }
    if (t && typeof t === 'object' && 'op' in t) return null;
    return t as PdfVal;
  }
  dict(): PdfDict {
    const d: PdfDict = {};
    for (let guard = 0; guard < 1e5; guard++) {
      this.skipWs();
      if (this.pos >= this.b.length) break;
      if (this.b[this.pos] === 62 && this.b[this.pos + 1] === 62) {
        this.pos += 2;
        break;
      }
      const k = this.next();
      if (!(k instanceof PdfName)) continue;
      const v = this.value();
      if (v === undefined) break;
      d[k.n] = v;
    }
    return d;
  }
  literal(): PdfStr {
    const b = this.b;
    const out: number[] = [];
    let depth = 1;
    this.pos++;
    while (this.pos < b.length) {
      const c = b[this.pos++];
      if (c === 92 /* \ */) {
        const n = b[this.pos++];
        const map: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
        if (n in map) out.push(map[n]);
        else if (n >= 48 && n <= 55) {
          let v = n - 48;
          for (let k = 0; k < 2 && b[this.pos] >= 48 && b[this.pos] <= 55; k++) v = v * 8 + (b[this.pos++] - 48);
          out.push(v & 255);
        } else if (n === 13) {
          if (b[this.pos] === 10) this.pos++;
        } else if (n !== 10) out.push(n);
        continue;
      }
      if (c === 40) depth++;
      if (c === 41 && --depth === 0) break;
      out.push(c);
    }
    return new PdfStr(Buffer.from(out));
  }
}

type PdfObj = { v: PdfVal; stream?: Buffer; num?: number; gen?: number; inObjStm?: boolean };

function inflate(data: Buffer): Buffer {
  try {
    return zlib.inflateSync(data);
  } catch {
    try {
      // truncated or slightly damaged streams: take what decodes
      return zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    } catch {
      try {
        return zlib.inflateRawSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
      } catch {
        return Buffer.alloc(0);
      }
    }
  }
}

function ascii85(data: Buffer): Buffer {
  const s = data.toString('latin1').replace(/\s/g, '').replace(/^<~/, '').replace(/~>.*$/, '');
  const out: number[] = [];
  let group: number[] = [];
  const flush = (g: number[], n: number) => {
    let v = 0;
    for (const d of g) v = v * 85 + d;
    const bytes = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    out.push(...bytes.slice(0, n));
  };
  for (const ch of s) {
    if (ch === 'z' && !group.length) {
      out.push(0, 0, 0, 0);
      continue;
    }
    group.push(ch.charCodeAt(0) - 33);
    if (group.length === 5) {
      flush(group, 4);
      group = [];
    }
  }
  if (group.length) {
    const n = group.length - 1;
    while (group.length < 5) group.push(84);
    flush(group, n);
  }
  return Buffer.from(out);
}

/** PNG predictors (used by xref and object streams with /DecodeParms). */
function unpredict(data: Buffer, parms: PdfDict | undefined): Buffer {
  const pred = Number(parms?.Predictor ?? 1);
  if (pred < 10) return data;
  const cols = Number(parms?.Columns ?? 1) * Number(parms?.Colors ?? 1) * Math.max(1, Number(parms?.BitsPerComponent ?? 8) / 8);
  const bpp = Math.max(1, Number(parms?.Colors ?? 1) * Math.max(1, Number(parms?.BitsPerComponent ?? 8) / 8));
  const rows: Buffer[] = [];
  let prev = Buffer.alloc(cols);
  for (let p = 0; p + cols + 1 <= data.length; p += cols + 1) {
    const type = data[p];
    const row = Buffer.from(data.subarray(p + 1, p + 1 + cols));
    for (let i = 0; i < cols; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const up = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (type === 1) row[i] = (row[i] + a) & 255;
      else if (type === 2) row[i] = (row[i] + up) & 255;
      else if (type === 3) row[i] = (row[i] + ((a + up) >> 1)) & 255;
      else if (type === 4) {
        const pa = Math.abs(up - c),
          pb = Math.abs(a - c),
          pc = Math.abs(a + up - 2 * c);
        row[i] = (row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255;
      }
    }
    rows.push(row);
    prev = row;
  }
  return Buffer.concat(rows);
}

class Pdf {
  objs = new Map<number, PdfObj>();
  private fromObjStm = new Set<number>();
  buf: Buffer;
  constructor(buf: Buffer) {
    this.buf = buf;
    this.scan();
  }
  /** Every "n g obj … endobj" in file order (later ones win, as incremental updates do), then object streams. */
  private scan() {
    const s = this.buf.toString('latin1');
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m: RegExpExecArray | null;
    const streams: number[] = [];
    while ((m = re.exec(s))) {
      const num = Number(m[1]);
      const lx = new Lexer(this.buf, m.index + m[0].length);
      let v: PdfVal | undefined;
      try {
        v = lx.value();
      } catch {
        continue;
      }
      if (v === undefined) continue;
      const obj: PdfObj = { v, num, gen: Number(m[2]) };
      lx.skipWs();
      if (isDict(v) && s.startsWith('stream', lx.pos)) {
        let start = lx.pos + 6;
        if (s[start] === '\r') start++;
        if (s[start] === '\n') start++;
        const len = typeof v.Length === 'number' ? v.Length : -1;
        let end = len >= 0 && s.startsWith('endstream', this.skipEol(s, start + len)) ? start + len : s.indexOf('endstream', start);
        if (end < 0) end = s.length;
        obj.stream = this.buf.subarray(start, end);
        re.lastIndex = end;
        if (nameOf(v.Type) === 'ObjStm') streams.push(num);
      }
      this.objs.set(num, obj);
    }
    this.crypt = setupCrypt(this, s);
    for (const num of streams) {
      try {
        const o = this.objs.get(num)!;
        const d = o.v as PdfDict;
        const data = this.decode(o);
        const n = Number(d.N) || 0;
        const first = Number(d.First) || 0;
        const head = new Lexer(data);
        const pairs: [number, number][] = [];
        for (let i = 0; i < n; i++) pairs.push([Number(head.next()), Number(head.next())]);
        for (const [onum, off] of pairs) {
          if (this.objs.has(onum) && !this.fromObjStm.has(onum)) continue; // a direct object wins
          const v = new Lexer(data, first + off).value();
          if (v !== undefined) {
            this.objs.set(onum, { v, num: onum, inObjStm: true });
            this.fromObjStm.add(onum);
          }
        }
      } catch {}
    }
  }
  crypt: Crypt | null = null;
  private skipEol(s: string, p: number) {
    while (p < s.length && /[\r\n \t]/.test(s[p])) p++;
    return p;
  }
  get(v: PdfVal | undefined, depth = 0): PdfVal | undefined {
    if (v instanceof PdfRef) return depth > 20 ? undefined : this.get(this.objs.get(v.num)?.v, depth + 1);
    return v;
  }
  dict(v: PdfVal | undefined): PdfDict | undefined {
    const d = this.get(v);
    return isDict(d) ? d : undefined;
  }
  obj(v: PdfVal | undefined): PdfObj | undefined {
    return v instanceof PdfRef ? this.objs.get(v.num) : undefined;
  }
  decode(o: PdfObj): Buffer {
    let data = o.stream ?? Buffer.alloc(0);
    const d = o.v as PdfDict;
    if (this.crypt && !o.inObjStm && nameOf(d.Type) !== 'XRef' && o.num !== undefined) data = this.crypt(data, o.num, o.gen ?? 0);
    const f = this.get(d.Filter);
    const filters = (Array.isArray(f) ? f : f ? [f] : []).map((x) => nameOf(this.get(x)));
    const p = this.get(d.DecodeParms);
    const parms = (Array.isArray(p) ? p : [p]).map((x) => this.dict(x as PdfVal));
    filters.forEach((name, i) => {
      if (name === 'FlateDecode' || name === 'Fl') data = unpredict(inflate(data), parms[i]);
      else if (name === 'ASCIIHexDecode' || name === 'AHx') data = Buffer.from(data.toString('latin1').replace(/[^0-9a-fA-F]/g, ''), 'hex');
      else if (name === 'ASCII85Decode' || name === 'A85') data = ascii85(data);
      else if (name) data = Buffer.alloc(0); // images and other filters carry no text
    });
    return data;
  }
  /** Pages in reading order (the page tree), or every Page object if the tree is broken. */
  pages(): PdfDict[] {
    let root: PdfDict | undefined;
    for (const o of this.objs.values()) if (isDict(o.v) && nameOf(o.v.Type) === 'Catalog') root = o.v;
    const out: PdfDict[] = [];
    const seen = new Set<PdfDict>();
    const walk = (node: PdfDict | undefined, depth: number) => {
      if (!node || seen.has(node) || depth > 50) return;
      seen.add(node);
      const kids = this.get(node.Kids);
      if (Array.isArray(kids)) for (const k of kids) walk(this.dict(k), depth + 1);
      else if (nameOf(node.Type) === 'Page' || node.Contents) out.push(node);
    };
    walk(this.dict(root?.Pages), 0);
    if (out.length) return out;
    return [...this.objs.values()].map((o) => o.v).filter((v): v is PdfDict => isDict(v) && nameOf(v.Type) === 'Page');
  }
  /** A page's (inherited) resources. */
  resources(page: PdfDict): PdfDict {
    for (let n: PdfDict | undefined = page, d = 0; n && d < 50; n = this.dict(n.Parent), d++) {
      const r = this.dict(n.Resources);
      if (r) return r;
    }
    return {};
  }
}

// ---------- encryption (the standard security handler, opened with the empty user password) ----------

type Crypt = (data: Buffer, num: number, gen: number) => Buffer;
const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...b: Buffer[]) => crypto.createHash('md5').update(Buffer.concat(b)).digest();

function rc4(key: Buffer, data: Buffer): Buffer {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 255;
    [S[i], S[j]] = [S[j], S[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + S[i]) & 255;
    [S[i], S[j]] = [S[j], S[i]];
    out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
  }
  return out;
}

function aesDecrypt(key: Buffer, data: Buffer): Buffer {
  if (data.length < 32) return Buffer.alloc(0);
  const iv = data.subarray(0, 16);
  const body = data.subarray(16, 16 + Math.floor((data.length - 16) / 16) * 16);
  const d = crypto.createDecipheriv(key.length === 32 ? 'aes-256-cbc' : 'aes-128-cbc', key, iv);
  d.setAutoPadding(false);
  const out = Buffer.concat([d.update(body), d.final()]);
  const pad = out[out.length - 1];
  return pad > 0 && pad <= 16 ? out.subarray(0, out.length - pad) : out;
}

/** PDF 2.0 (R6) password hash, algorithm 2.B, for the empty password. */
function hashR6(salt: Buffer, udata: Buffer): Buffer {
  const pw = Buffer.alloc(0);
  let K = crypto.createHash('sha256').update(Buffer.concat([pw, salt, udata])).digest();
  for (let i = 0; ; i++) {
    const K1 = Buffer.concat(Array(64).fill(Buffer.concat([pw, K, udata])));
    const c = crypto.createCipheriv('aes-128-cbc', K.subarray(0, 16), K.subarray(16, 32));
    c.setAutoPadding(false);
    const E = Buffer.concat([c.update(K1), c.final()]);
    let sum = 0;
    for (let j = 0; j < 16; j++) sum += E[j];
    K = crypto.createHash(['sha256', 'sha384', 'sha512'][sum % 3]).update(E).digest();
    if (i >= 63 && E[E.length - 1] <= i - 31) break;
  }
  return K.subarray(0, 32);
}

const strBytes = (v: PdfVal | undefined) => (v instanceof PdfStr ? v.b : Buffer.alloc(0));

/** The decryptor for this file, or null when it isn't encrypted. Throws when it needs a password. */
function setupCrypt(pdf: Pdf, s: string): Crypt | null {
  // the trailer: classic "trailer << … >>" sections, or the dictionary of a cross-reference stream
  let trailer: PdfDict | undefined;
  for (const m of s.matchAll(/trailer\s*<</g)) {
    const lx = new Lexer(pdf.buf, m.index! + m[0].length);
    const d = lx.dict();
    if (d.Encrypt !== undefined || !trailer) trailer = d.Encrypt !== undefined ? d : (trailer ?? d);
  }
  if (!trailer?.Encrypt) for (const o of pdf.objs.values()) if (isDict(o.v) && nameOf(o.v.Type) === 'XRef' && o.v.Encrypt !== undefined) trailer = o.v;
  if (!trailer?.Encrypt) return null;
  const enc = pdf.dict(trailer.Encrypt);
  if (!enc) return null;
  if (nameOf(enc.Filter) !== 'Standard') throw new Error('the PDF is encrypted with a certificate or a custom handler');
  const R = Number(enc.R) || 2;
  const V = Number(enc.V) || 0;
  const O = strBytes(enc.O);
  const U = strBytes(enc.U);
  const P = Number(enc.P) | 0;
  const ids = pdf.get(trailer.ID);
  const id0 = Array.isArray(ids) ? strBytes(ids[0]) : Buffer.alloc(0);
  // which cipher streams use
  let method = V >= 4 ? 'AESV2' : 'V2';
  if (V >= 4) {
    const cf = pdf.dict(enc.CF);
    const stm = nameOf(enc.StmF) ?? 'Identity';
    if (stm === 'Identity') return null;
    method = nameOf(pdf.dict(cf?.[stm])?.CFM) ?? method;
  }
  if (R >= 5) {
    // AES-256: the file key is UE decrypted with the hash of the empty password and the user key salt
    const UE = strBytes(enc.UE);
    const valSalt = U.subarray(32, 40);
    const keySalt = U.subarray(40, 48);
    const check = R >= 6 ? hashR6(valSalt, Buffer.alloc(0)) : crypto.createHash('sha256').update(valSalt).digest();
    if (!check.equals(U.subarray(0, 32))) throw new Error('the PDF needs a password to open');
    const ik = R >= 6 ? hashR6(keySalt, Buffer.alloc(0)) : crypto.createHash('sha256').update(keySalt).digest();
    const d = crypto.createDecipheriv('aes-256-cbc', ik, Buffer.alloc(16));
    d.setAutoPadding(false);
    const fileKey = Buffer.concat([d.update(UE), d.final()]);
    return (data) => aesDecrypt(fileKey, data);
  }
  const n = R === 2 ? 5 : Math.max(5, Math.min(16, (Number(enc.Length) || 40) / 8));
  const p = Buffer.alloc(4);
  p.writeInt32LE(P);
  const noMeta = R >= 4 && enc.EncryptMetadata === false ? Buffer.from([255, 255, 255, 255]) : Buffer.alloc(0);
  let key = md5(PAD, O, p, id0, noMeta);
  if (R >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, n));
  key = key.subarray(0, n);
  // check the empty user password
  const u = R === 2 ? rc4(key, PAD) : (() => {
    let x = rc4(key, md5(PAD, id0));
    for (let i = 1; i <= 19; i++) x = rc4(Buffer.from(key.map((b) => b ^ i)), x);
    return x;
  })();
  if (!(R === 2 ? u.equals(U.subarray(0, 32)) : u.subarray(0, 16).equals(U.subarray(0, 16)))) throw new Error('the PDF needs a password to open');
  const aes = method === 'AESV2';
  return (data, num, gen) => {
    const ext = Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]);
    const k = md5(key, ext, aes ? Buffer.from('sAlT') : Buffer.alloc(0)).subarray(0, Math.min(n + 5, 16));
    return aes ? aesDecrypt(k, data) : rc4(k, data);
  };
}

/** How one font's bytes become text, and how wide each character is (in 1/1000 of the font size). */
type Font = { width: 1 | 2; map: Map<number, string>; simple: boolean; mac?: boolean; widths: Map<number, number>; dw: number };

const STD_NAMES: Record<string, string> = { space: ' ', quoteright: '’', quoteleft: '‘', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚', quotedblbase: '„', guillemotleft: '«', guillemotright: '»', endash: '–', emdash: '—', bullet: '•', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', ellipsis: '…', hyphen: '-', period: '.', comma: ',', colon: ':', semicolon: ';', exclam: '!', question: '?', exclamdown: '¡', questiondown: '¿', parenleft: '(', parenright: ')', bracketleft: '[', bracketright: ']', braceleft: '{', braceright: '}', slash: '/', backslash: '\\', bar: '|', ampersand: '&', at: '@', dollar: '$', percent: '%', plus: '+', minus: '−', equal: '=', less: '<', greater: '>', quotesingle: "'", quotedbl: '"', grave: '`', asciitilde: '~', asciicircum: '^', underscore: '_', numbersign: '#', asterisk: '*', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', germandbls: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø', Oslash: 'Ø', lslash: 'ł', Lslash: 'Ł', dotlessi: 'ı', eth: 'ð', Eth: 'Ð', thorn: 'þ', Thorn: 'Þ', copyright: '©', registered: '®', trademark: '™', degree: '°', section: '§', paragraph: '¶', dagger: '†', daggerdbl: '‡', periodcentered: '·', multiply: '×', divide: '÷', plusminus: '±', cent: '¢', sterling: '£', yen: '¥', Euro: '€', euro: '€', currency: '¤', onehalf: '½', onequarter: '¼', threequarters: '¾', mu: 'µ', nbspace: '\u00a0' };
const MARKS: Record<string, string> = { acute: '\u0301', grave: '\u0300', circumflex: '\u0302', dieresis: '\u0308', tilde: '\u0303', ring: '\u030a', cedilla: '\u0327', caron: '\u030c', ogonek: '\u0328', macron: '\u0304', breve: '\u0306', dotaccent: '\u0307', hungarumlaut: '\u030b', commaaccent: '\u0326' };
/** Adobe glyph names: the common ones, accented letters (ccaron → č), uniXXXX and uXXXX[XX]. */
function glyphName(n: string): string | undefined {
  n = n.replace(/\..*$/, ''); // "a.sc", "one.oldstyle"
  if (STD_NAMES[n]) return STD_NAMES[n];
  if (/^[A-Za-z]$/.test(n)) return n;
  let m = /^uni((?:[0-9A-F]{4})+)$/.exec(n);
  if (m) return String.fromCharCode(...m[1].match(/.{4}/g)!.map((h) => parseInt(h, 16)));
  m = /^u([0-9A-F]{4,6})$/.exec(n);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  m = /^([A-Za-z])(acute|grave|circumflex|dieresis|tilde|ring|cedilla|caron|ogonek|macron|breve|dotaccent|hungarumlaut|commaaccent)$/.exec(n);
  if (m) return (m[1] + MARKS[m[2]]).normalize('NFC');
  return undefined;
}

function parseCMap(src: string, font: Font) {
  const hexBytes = (h: string) => Buffer.from(h, 'hex');
  const toStr = (h: string) => {
    const b = hexBytes(h);
    let s = '';
    for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b.readUInt16BE(i));
    return s;
  };
  const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(src);
  if (cs) {
    const first = /<([0-9a-fA-F]+)>/.exec(cs[1]);
    if (first) font.width = first[1].length > 2 ? 2 : 1;
  }
  for (const block of src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) font.map.set(parseInt(m[1], 16), toStr(m[2]));
  for (const block of src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1], 16);
      const hi = Math.min(parseInt(m[2], 16), lo + 65535);
      if (m[3].startsWith('[')) {
        const items = [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => toStr(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) font.map.set(c, items[c - lo]);
      } else {
        const base = hexBytes(m[3].slice(1, -1));
        if (base.length < 2) continue;
        const prefix = toStr(base.subarray(0, base.length - 2).toString('hex'));
        const last = base.readUInt16BE(base.length - 2);
        for (let c = lo; c <= hi; c++) font.map.set(c, prefix + String.fromCharCode(last + (c - lo)));
      }
    }
}

const MAC_ROMAN_HIGH = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ';
const WIN_ANSI_HIGH: Record<number, string> = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' };

function loadFont(pdf: Pdf, ref: PdfVal | undefined, cache: Map<PdfVal, Font>): Font {
  const key = ref ?? 'none';
  const hit = cache.get(key as PdfVal);
  if (hit) return hit;
  const fd = pdf.dict(ref) ?? {};
  const type0 = nameOf(fd.Subtype) === 'Type0';
  const font: Font = { width: type0 ? 2 : 1, map: new Map(), simple: !type0, widths: new Map(), dw: type0 ? 1000 : 500 };
  const tu = pdf.obj(fd.ToUnicode);
  if (tu?.stream) parseCMap(pdf.decode(tu).toString('latin1'), font);
  if (!type0) font.width = 1; // simple fonts use one byte per character, whatever their ToUnicode map declares
  if (type0) {
    const desc = pdf.get(fd.DescendantFonts);
    const cid = pdf.dict(Array.isArray(desc) ? desc[0] : undefined) ?? {};
    if (typeof cid.DW === 'number') font.dw = cid.DW;
    const W = pdf.get(cid.W);
    if (Array.isArray(W))
      for (let i = 0; i < W.length; ) {
        const first = Number(pdf.get(W[i]));
        const next = pdf.get(W[i + 1]);
        if (Array.isArray(next)) {
          next.forEach((w, k) => font.widths.set(first + k, Number(pdf.get(w))));
          i += 2;
        } else {
          const last = Number(next);
          const w = Number(pdf.get(W[i + 2]));
          for (let c = first; c <= last && c - first < 65536; c++) font.widths.set(c, w);
          i += 3;
        }
      }
  } else {
    const first = Number(pdf.get(fd.FirstChar)) || 0;
    const W = pdf.get(fd.Widths);
    if (Array.isArray(W)) W.forEach((w, k) => font.widths.set(first + k, Number(pdf.get(w))));
    const missing = Number(pdf.dict(fd.FontDescriptor)?.MissingWidth);
    if (missing > 0) font.dw = missing;
    // simple fonts without a full ToUnicode: WinAnsi or MacRoman, plus any /Differences glyph names
    const enc = pdf.get(fd.Encoding);
    font.mac = nameOf(enc) === 'MacRomanEncoding' || (isDict(enc) && nameOf(pdf.get(enc.BaseEncoding)) === 'MacRomanEncoding');
    const diffs = isDict(enc) ? pdf.get(enc.Differences) : undefined;
    if (Array.isArray(diffs)) {
      let code = 0;
      for (const d of diffs) {
        if (typeof d === 'number') code = d;
        else if (d instanceof PdfName) {
          const ch = glyphName(d.n);
          if (ch !== undefined && !font.map.has(code)) font.map.set(code, ch);
          code++;
        }
      }
    }
  }
  cache.set(key as PdfVal, font);
  return font;
}

/** The codes in a shown string. */
function codes(b: Buffer, font: Font): number[] {
  const out: number[] = [];
  if (font.width === 2) for (let i = 0; i + 1 < b.length; i += 2) out.push(b.readUInt16BE(i));
  else for (const c of b) out.push(c);
  return out;
}
function charOf(c: number, font: Font): string {
  const m = font.map.get(c);
  if (m !== undefined) return m;
  if (font.width === 2) return font.map.size ? '' : String.fromCharCode(c);
  return c < 32 ? '' : c < 0x80 ? String.fromCharCode(c) : font.mac ? MAC_ROMAN_HIGH[c - 0x80] : c <= 0x9f ? (WIN_ANSI_HIGH[c] ?? '') : String.fromCharCode(c);
}

type Mat = [number, number, number, number, number, number];
const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];

/** The text of one content stream, laid out from glyph positions: a space where there's a gap, a new line where the
 *  baseline moves. Form XObjects are followed (a few levels). */
function contentText(pdf: Pdf, data: Buffer, res: PdfDict, fonts: Map<PdfVal, Font>, depth: number, seen: Set<PdfObj>, ctm0: Mat = [1, 0, 0, 1, 0, 0]): string {
  const lx = new Lexer(data);
  const stack: any[] = [];
  let out = '';
  let font: Font = { width: 1, map: new Map(), simple: true, widths: new Map(), dw: 500 };
  let fs = 12, tc = 0, tw = 0, th = 1, tl = 0, rise = 0;
  let tm: Mat = [1, 0, 0, 1, 0, 0];
  let tlm: Mat = [1, 0, 0, 1, 0, 0];
  let ctm: Mat = ctm0;
  const gstack: Mat[] = [];
  let last: { x: number; y: number; size: number } | null = null;
  const fontRes = pdf.dict(res.Font) ?? {};
  const xobjs = pdf.dict(res.XObject) ?? {};
  const nl = () => {
    if (out && !out.endsWith('\n')) out += '\n';
  };
  const userPos = (): [number, number, number] => {
    const m = mul(mul([1, 0, 0, 1, 0, rise], tm), ctm);
    return [m[4], m[5], Math.max(1, Math.hypot(m[2], m[3]) * fs)];
  };
  /** Show one string: decide the separator from where it starts, then advance the pen. */
  const show = (b: Buffer) => {
    const cs = codes(b, font);
    if (!cs.length) return;
    const [x, y, size] = userPos();
    if (last) {
      const dy = Math.abs(y - last.y);
      const dx = x - last.x;
      if (dy > Math.min(size, last.size) * 0.5) nl();
      else if (dx > Math.min(size, last.size) * 0.15 || dx < -size * 2) {
        if (!/\s$/.test(out)) out += dx < 0 ? '\n' : ' ';
      }
    }
    let adv = 0;
    for (const c of cs) {
      out += charOf(c, font);
      const w = font.widths.get(c) ?? font.dw;
      adv += ((w / 1000) * fs + tc + (font.width === 1 && c === 32 ? tw : 0)) * th;
    }
    tm = mul([1, 0, 0, 1, adv, 0], tm);
    const [ex, ey] = userPos();
    last = { x: ex, y: ey, size };
  };
  const moveLine = (tx: number, ty: number) => {
    tlm = mul([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
  };
  for (let guard = 0; guard < 5_000_000; guard++) {
    const t = lx.next();
    if (t === undefined) break;
    if (!(t && typeof t === 'object' && 'op' in t)) {
      stack.push(t);
      continue;
    }
    const op = t.op;
    const num = (i: number) => Number(stack[stack.length - i]) || 0;
    switch (op) {
      case 'BI': {
        const e = data.indexOf('EI', lx.pos);
        lx.pos = e < 0 ? data.length : e + 2;
        break;
      }
      case 'q':
        gstack.push(ctm);
        break;
      case 'Q':
        ctm = gstack.pop() ?? ctm;
        break;
      case 'cm':
        ctm = mul([num(6), num(5), num(4), num(3), num(2), num(1)], ctm);
        break;
      case 'BT':
        tm = tlm = [1, 0, 0, 1, 0, 0];
        break;
      case 'Tf':
        font = loadFont(pdf, fontRes[nameOf(stack[stack.length - 2]) ?? ''], fonts);
        fs = num(1) || fs;
        break;
      case 'Tc':
        tc = num(1);
        break;
      case 'Tw':
        tw = num(1);
        break;
      case 'Tz':
        th = num(1) / 100;
        break;
      case 'TL':
        tl = num(1);
        break;
      case 'Ts':
        rise = num(1);
        break;
      case 'Td':
        moveLine(num(2), num(1));
        break;
      case 'TD':
        tl = -num(1);
        moveLine(num(2), num(1));
        break;
      case 'Tm':
        tm = tlm = [num(6), num(5), num(4), num(3), num(2), num(1)];
        break;
      case 'T*':
        moveLine(0, -tl);
        break;
      case 'Tj':
        if (stack[stack.length - 1] instanceof PdfStr) show(stack[stack.length - 1].b);
        break;
      case "'":
        moveLine(0, -tl);
        if (stack[stack.length - 1] instanceof PdfStr) show(stack[stack.length - 1].b);
        break;
      case '"':
        tw = num(3);
        tc = num(2);
        moveLine(0, -tl);
        if (stack[stack.length - 1] instanceof PdfStr) show(stack[stack.length - 1].b);
        break;
      case 'TJ': {
        const arr = stack[stack.length - 1];
        if (Array.isArray(arr))
          for (const x of arr) {
            if (x instanceof PdfStr) show(x.b);
            else if (typeof x === 'number') tm = mul([1, 0, 0, 1, (-x / 1000) * fs * th, 0], tm);
          }
        break;
      }
      case 'Do': {
        if (depth > 6) break;
        const xo = pdf.obj(xobjs[nameOf(stack[stack.length - 1]) ?? '']);
        if (xo?.stream && !seen.has(xo) && nameOf((xo.v as PdfDict).Subtype) === 'Form') {
          seen.add(xo);
          const fm = pdf.get((xo.v as PdfDict).Matrix);
          const m: Mat = Array.isArray(fm) && fm.length === 6 ? (fm.map((v) => Number(v) || 0) as Mat) : [1, 0, 0, 1, 0, 0];
          nl();
          out += contentText(pdf, pdf.decode(xo), pdf.dict((xo.v as PdfDict).Resources) ?? res, fonts, depth + 1, seen, mul(m, ctm));
          nl();
          last = null;
        }
        break;
      }
    }
    stack.length = 0;
  }
  return out;
}

export function pdfText(buf: Buffer): string {
  return tidy(pdfPages(buf).filter(Boolean).join('\n\n'));
}

/** Each page's text. */
export function pdfPages(buf: Buffer): string[] {
  if (buf.toString('latin1', 0, 1024).indexOf('%PDF') < 0) throw new Error('not a PDF');
  const pdf = new Pdf(buf);
  const fonts = new Map<PdfVal, Font>();
  const pages: string[] = [];
  for (const page of pdf.pages()) {
    const res = pdf.resources(page);
    const c = pdf.get(page.Contents);
    const refs = Array.isArray(c) ? c : [page.Contents];
    const data = Buffer.concat(refs.map((r) => pdf.obj(r as PdfVal)).flatMap((o) => (o?.stream ? [pdf.decode(o), Buffer.from('\n')] : [])));
    pages.push(
      contentText(pdf, data, res, fonts, 0, new Set())
        .replace(/[ \t]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .trim(),
    );
  }
  return pages;
}

/** Text out of a document by its name, or undefined when this kind of file isn't handled here. */
export function documentText(name: string, data: Buffer): string | undefined {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === 'pdf' || (!ext && data.toString('latin1', 0, 5) === '%PDF-')) return pdfText(data);
  if (ext === 'docx' || ext === 'docm' || ext === 'dotx') return docxText(data);
  if (ext === 'odt' || ext === 'ott') return odtText(data);
  if (ext === 'epub') return epubText(data);
  if (ext === 'rtf') return rtfText(data.toString('latin1'));
  if (ext === 'doc') return legacyDocText(data);
  return undefined;
}

/** Word 97-2003 .doc: best effort, the longest runs of readable text (UTF-16 or 8-bit) in the file. */
export function legacyDocText(data: Buffer): string {
  // Latin-script text only: binary data read as UTF-16 looks like a sea of CJK "letters"
  const runs = (s: string) => (s.match(/[\t\n\r\u0020-\u007e\u00a0-\u024f\u2010-\u2027\u20ac]{6,}/g) ?? []).filter((r) => /[A-Za-z\u00c0-\u024f]{3}/.test(r) && /\s/.test(r));
  const wide = runs(data.toString('utf16le'));
  const narrow = runs(data.toString('latin1'));
  const pick = wide.join('').length > narrow.join('').length * 0.8 ? wide : narrow;
  return tidy(pick.join('\n').replace(/\r/g, '\n'));
}
