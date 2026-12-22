// Readable text from HTML. One pass over the page with no backtracking, so a page made to be slow ("<!--" a million
// times) takes no longer than any other of its size: this runs on the engine's only thread.
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|\w{1,32});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return Object.hasOwn(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : m;
  });
}

const DROP = new Set(['script', 'style', 'noscript', 'svg', 'iframe', 'template', 'head', 'nav', 'footer', 'aside']);
const ENDS = new Set(['p', 'div', 'section', 'article', 'tr', 'table', 'ul', 'ol', 'blockquote']);

/** `plain`: only the words and line breaks, without the markdown marks for headings, links and code. */
export function htmlToText(html: string, o: { plain?: boolean } = {}): string {
  const lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase()); // plain letters only: others can change length, and positions must match
  // indexOf that remembers "there is no more of this", so each search for something missing happens once
  const gone = new Set<string>();
  const find = (what: string, from: number) => {
    if (gone.has(what)) return -1;
    const i = lower.indexOf(what, from);
    if (i < 0) gone.add(what);
    return i;
  };
  let at = 0;
  let end = html.length;
  // the page's own main part, when it has one worth reading
  if (!o.plain)
    for (const t of ['main', 'article']) {
      const m = new RegExp(`<${t}[\\s>]`).exec(lower);
      const z = m ? lower.indexOf(`</${t}>`, m.index) : -1;
      if (m && z - m.index > 500) {
        at = m.index;
        end = z;
        break;
      }
    }
  const out: string[] = [];
  const open: { tag: string; from: number; href?: string }[] = []; // headings, links and code waiting for their end
  let pre = false;
  const mark = (s: string) => o.plain || out.push(s);
  while (at < end) {
    const lt = html.indexOf('<', at);
    if (lt < 0 || lt >= end) {
      out.push(html.slice(at, end));
      break;
    }
    if (lt > at) out.push(html.slice(at, lt));
    if (lower.startsWith('<!--', lt)) {
      const z = find('-->', lt + 4);
      at = z < 0 ? lt + 4 : z + 3;
      continue;
    }
    const c = html[lt + 1] ?? '';
    if (!/[a-z/!?]/i.test(c)) {
      out.push('<');
      at = lt + 1;
      continue;
    }
    const gt = find('>', lt);
    if (gt < 0) {
      out.push(html.slice(lt, end));
      break;
    }
    const inside = html.slice(lt + 1, gt);
    const closing = c === '/';
    const tag = /^\/?([a-z][a-z0-9:-]{0,30})/i.exec(inside)?.[1].toLowerCase() ?? '';
    at = gt + 1;
    if (!closing && DROP.has(tag)) {
      const z = find(`</${tag}`, at);
      if (z >= 0) at = Math.max(at, (find('>', z) + 1) || end);
      continue;
    }
    if (tag === 'pre') (mark('\n```\n'), (pre = !closing));
    else if (tag === 'code') pre || mark('`');
    else if (tag === 'br' || tag === 'hr') out.push('\n');
    else if (!closing && tag === 'li') out.push(o.plain ? '\n' : '\n- ');
    else if (!closing && (tag === 'td' || tag === 'th')) out.push(o.plain ? ' ' : ' | ');
    else if (closing && ENDS.has(tag)) out.push('\n\n');
    if (!closing && (/^h[1-6]$/.test(tag) || tag === 'a')) {
      if (open.length < 50) open.push({ tag, from: out.length, href: tag === 'a' ? /\shref\s*=\s*["']([^"']{1,4000})["']/i.exec(inside.slice(0, 8000))?.[1] : undefined });
    } else if (closing && open.at(-1)?.tag === tag) {
      const w = open.pop()!;
      const text = out.splice(w.from).join('').trim();
      if (tag !== 'a') out.push(`\n\n${o.plain ? '' : '#'.repeat(Number(tag[1])) + ' '}${text}\n\n`);
      else if (text) out.push(o.plain || !w.href || w.href.startsWith('#') ? text : `[${text}](${w.href})`);
    }
  }
  return decodeEntities(out.join(''))
    .replace(/[ \t\f\v\r\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
