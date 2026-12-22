// WebFetch and WebSearch. Both go straight to the site (or your own SearXNG); the page text is read by your model.
import net from 'node:net';
import dns from 'node:dns/promises';
import { obj, ToolError } from './types.ts';
import type { Tool } from './types.ts';
import { clip } from './shell.ts';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Readable text from HTML, keeping headings, links, list items and code blocks in a markdown-ish form. */
export function htmlToText(html: string): string {
  let s = html;
  const main = s.match(/<(main|article)[\s>][\s\S]*?<\/\1>/i);
  if (main && main[0].length > 500) s = main[0];
  s = s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|iframe|template|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(nav|footer|aside)[\s\S]*?<\/\1>/gi, '')
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, c) => '\n```\n' + c.replace(/<[^>]+>/g, '') + '\n```\n')
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => '`' + c.replace(/<[^>]+>/g, '') + '`')
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<a\s[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, u, t) => {
      const txt = t.replace(/<[^>]+>/g, '').trim();
      return txt ? `[${txt}](${u})` : '';
    })
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|tr|table|ul|ol|blockquote|h\d)>/gi, '\n\n')
    .replace(/<t[dh][^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

const PRIVATE = new net.BlockList();
for (const [a, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(a, bits, 'ipv4');
for (const [a, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(a, bits, 'ipv6');
/** An address on this computer or a home or office network, as opposed to the public internet. */
export const isPrivateAddress = (ip: string): boolean => {
  let v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  // IPv4 inside IPv6 (mapped, or a NAT64 network's 64:ff9b::): judge the address it really leads to
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (hex) v4 = [hex[1], hex[2]].flatMap((h) => [parseInt(h, 16) >> 8, parseInt(h, 16) & 255]).join('.');
  return PRIVATE.check(v4 ?? ip, net.isIPv6(v4 ?? ip) ? 'ipv6' : 'ipv4');
};
async function assertPublic(u: URL) {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((x) => x.address);
  if (!ips.length) throw new ToolError(`There is no website at ${host}.`);
  if (ips.some(isPrivateAddress)) throw new ToolError('Bots can only open public web pages, not addresses on this computer or network.');
}
/** Like fetch, but with `publicOnly` every address on the way (redirects too) must be on the public internet. */
async function fetchPage(url: URL, init: RequestInit, publicOnly: boolean): Promise<Response> {
  if (!publicOnly) return fetch(url, { ...init, redirect: 'follow' });
  let at = url;
  for (let i = 0; i < 6; i++) {
    await assertPublic(at);
    const r = await fetch(at, { ...init, redirect: 'manual' });
    const to = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
    if (!to) return r;
    await r.body?.cancel().catch(() => {});
    at = new URL(to, at);
    if (!/^https?:$/.test(at.protocol)) throw new ToolError('That page leads somewhere that isn’t a web page.');
  }
  throw new ToolError('That page redirects too many times.');
}

/** A page's text, up to 8 MB: an endless or enormous page must not fill the memory. */
async function readText(res: Response, max = 8_000_000): Promise<string> {
  const parts: Uint8Array[] = [];
  let n = 0;
  if (res.body)
    for await (const c of res.body as any as AsyncIterable<Uint8Array>) {
      parts.push(c);
      if ((n += c.length) >= max) break; // leaving the loop closes the connection
    }
  const charset = /charset=["']?([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
  const bytes = Buffer.concat(parts);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

export const WebFetch: Tool = {
  name: 'WebFetch',
  description:
    'Fetch a URL and return its content as text (HTML is converted to markdown-like text). If you give a prompt and the page is long, ' +
    'the page is condensed to what the prompt asks for. Use for docs, APIs, and pages the user mentions.',
  parameters: obj({ url: { type: 'string' }, prompt: { type: 'string', description: 'What to extract from the page' } }, ['url']),
  readOnly: true,
  summarize: (i) => i.url,
  async run(i, ctx) {
    if (ctx.config.webFetch === false) throw new ToolError('WebFetch is turned off in the settings.');
    let url: URL;
    try {
      url = new URL(i.url);
    } catch {
      throw new ToolError(`Not a valid URL: ${i.url}`);
    }
    if (!/^https?:$/.test(url.protocol)) throw new ToolError('Only http and https URLs can be fetched.');
    const res = await fetchPage(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json,text/plain,*/*' },
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(30000)]),
    }, ctx.config.webPublicOnly === true).catch((e) => {
      if (e instanceof ToolError) throw e;
      throw new ToolError(`Fetch failed: ${e.cause?.message ?? e.message}`);
    });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok) throw new ToolError(`HTTP ${res.status} ${res.statusText} for ${res.url}`);
    if (/image|audio|video|octet-stream|pdf|zip/.test(type)) return `${res.url} is ${type} (${res.headers.get('content-length') ?? '?'} bytes); it can't be read as text.`;
    const raw = await readText(res);
    let text = /html/.test(type) || /^\s*<(!doctype|html)/i.test(raw) ? htmlToText(raw) : raw;
    const header = `${res.url}${res.url !== url.href ? ` (redirected from ${url.href})` : ''}\n\n`;
    const budget = Math.max(4000, Math.floor(ctx.provider.contextWindow * 0.6));
    if (i.prompt && text.length > budget / 2) {
      // condense with the user's own model
      const chunk = text.slice(0, budget * 2);
      try {
        const r = await ctx.provider.chat(
          [
            { role: 'system', content: 'You extract information from web pages. Answer only from the page. Quote code, commands and numbers exactly. Be concise.' },
            { role: 'user', content: `Page: ${res.url}\n\n<page>\n${chunk}\n</page>\n\nTask: ${i.prompt}` },
          ],
          [],
          { signal: ctx.signal, maxTokens: 2000, noTools: true },
        );
        return header + r.content + (text.length > chunk.length ? '\n\n[The page was longer; only the first part was read.]' : '');
      } catch {
        /* fall back to the raw text */
      }
    }
    return header + clip(text, budget * 3);
  },
};

export const WebSearch: Tool = {
  name: 'WebSearch',
  description: 'Search the web. Returns titles, URLs and snippets; use WebFetch to read a result. Include the year in queries about recent things.',
  parameters: obj({ query: { type: 'string' }, max_results: { type: 'number' } }, ['query']),
  readOnly: true,
  summarize: (i) => `"${i.query}"`,
  async run(i, ctx) {
    const engine = ctx.config.webSearch ?? 'duckduckgo';
    if (engine === 'off') throw new ToolError('Web search is turned off in the settings.');
    const max = Math.min(Number(i.max_results) || 8, 20);
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(20000)]);
    let results: { title: string; url: string; snippet: string }[] = [];
    if (engine === 'searxng') {
      if (!ctx.config.searxngUrl) throw new ToolError('webSearch is "searxng" but searxngUrl is not set.');
      const u = new URL('/search', ctx.config.searxngUrl);
      u.searchParams.set('q', i.query);
      u.searchParams.set('format', 'json');
      const j: any = await (await fetch(u, { signal, headers: { 'User-Agent': UA } })).json();
      results = (j.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.content ?? '' }));
    } else {
      const res = await fetch('https://html.duckduckgo.com/html/', {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ q: i.query }).toString(),
        signal,
      });
      const html = await res.text();
      const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/).slice(1);
      for (const b of blocks) {
        const a = b.match(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
        if (!a) continue;
        let href = decodeEntities(a[1]);
        const uddg = href.match(/[?&]uddg=([^&]+)/);
        if (uddg) href = decodeURIComponent(uddg[1]);
        if (href.startsWith('//')) href = 'https:' + href;
        if (/duckduckgo\.com\/y\.js/.test(href)) continue; // ads
        const sn = b.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(a|div)>/);
        results.push({
          title: decodeEntities(a[2].replace(/<[^>]+>/g, '')).trim(),
          url: href,
          snippet: sn ? decodeEntities(sn[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : '',
        });
      }
      if (!results.length && /anomaly|captcha/i.test(html)) throw new ToolError('DuckDuckGo refused the automated search right now. Try again later, or set up SearXNG (webSearch: "searxng").');
    }
    if (!results.length) return 'No results.';
    return results
      .slice(0, max)
      .map((r, k) => `${k + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`)
      .join('\n');
  },
};
