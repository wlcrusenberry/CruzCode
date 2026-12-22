// Pictures in chat. A Tiiny with an image model loaded makes them at /v1/images/generations: words in, one picture out.
// Sending goes through the Provider, which holds the key. Nothing here judges what the picture is of.
import { needOf } from './tiinysuggest.ts';

/** Around these many pixels everywhere: quick enough, and every image model in the Tiiny store takes these sizes. */
const SQUARE = '1024x1024', WIDE = '1280x960', VERY_WIDE = '1536x864', TALL = '960x1280', VERY_TALL = '864x1536';
/** The size the words ask for: numbers if they gave some, else the shape they describe. */
export function sizeFor(text: string): string {
  const n = text.match(/\b(\d{3,4})\s*(?:x|×|by)\s*(\d{3,4})\b/i);
  if (n) {
    const fit = (v: string) => Math.min(2048, Math.max(256, Math.round(Number(v) / 32) * 32));
    return `${fit(n[1])}x${fit(n[2])}`;
  }
  if (/\b(?:thumbnail|icon|quick (?:draft|sketch)|small (?:image|picture))\b/i.test(text)) return '512x512';
  if (/\b(?:16[:x]9|wallpaper|widescreen|banner|panoram\w*|cinematic|desktop background)\b/i.test(text) && !/\bphone\b/i.test(text)) return VERY_WIDE;
  if (/\b(?:9[:x]16|phone (?:wallpaper|background)|vertical|wallpaper for (?:my|a) phone)\b/i.test(text)) return VERY_TALL;
  if (/\b(?:landscape (?:format|orientation|shape)|4:3|wide)\b/i.test(text)) return WIDE;
  if (/\b(?:portrait|3:4|poster|book cover|full[- ]body|tall)\b/i.test(text)) return TALL;
  return SQUARE;
}

/** Words that change the picture just made: "make it darker", "now with a hat", "another one". */
const CHANGE = /^\s*(?:(?:ok(?:ay)?|great|nice|perfect|thanks?|please|now|and|but|can you|could you)[,!. ]+)*(?:(?:make|turn|change|give|put) (?:it|this|that|him|her|them|the)\b|(?:add|remove|erase|replace|swap|recolou?r|brighten|darken|blur|crop|zoom)\b|(?:with|without|bigger|smaller|darker|brighter)\b|(?:a (?:bit|little) )?(?:more|less) (?!about|info|detail|on\b|of\b|than\b)|(?:the )?same (?:but|picture|image|one)\b)/i;
const AGAIN = /^\s*(?:please\s+)?(?:(?:make |create |give me |try |do )?(?:another|a different|one more)(?: (?:one|picture|image|version|try))?|(?:try |do it |make it )?(?:once )?again)\s*(?:please)?\s*[.!]*\s*$/i;
/** Asking for words, code or a file about it, not for a new picture. */
const WORDS = /\b(?:html|css|svg|code|script|table|list|text|caption|title|description|story|poem|essay|email|summary|paragraph|sentence|bullet|json|csv)\b/i;

export type Before = { prompt: string; id: string };
export type Wanted = { prompt: string; /** Attachment ids the picture starts from. */ from: string[] };

/**
 * What picture does this message ask for, if any? `always`: an image model is chosen for the chat, so every message is
 * a picture. `before`: the picture the last reply made.
 */
export function wanted(o: { text: string; images: string[]; before?: Before; always: boolean; edits: boolean }): Wanted | null {
  const text = o.text.trim();
  if (!text) return null;
  if (o.before && !o.images.length) {
    if (AGAIN.test(text)) return { prompt: o.before.prompt, from: [] };
    // a model that can't start from a picture gets the whole description again, with the change
    if (CHANGE.test(text) && !WORDS.test(text)) return o.edits ? { prompt: text, from: [o.before.id] } : { prompt: `${o.before.prompt}. ${text}`, from: [] };
  }
  if (o.always || needOf({ text, mode: 'chat', images: o.images.length, attachedChars: 0 }) === 'image') return { prompt: text, from: o.images.slice(0, 10) };
  return null;
}

export type Picture = { data: Buffer; mime: string; ext: string };
/** What the bytes are, whatever the answer called them. */
export function pictureOf(data: Buffer): Picture | null {
  const is = (mime: string, ext: string) => ({ data, mime, ext });
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return is('image/png', 'png');
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return is('image/jpeg', 'jpg');
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return is('image/webp', 'webp');
  if (/^GIF8[79]a/.test(data.subarray(0, 6).toString('latin1'))) return is('image/gif', 'gif');
  return null;
}
/** A file name from the first words of the request. */
export const pictureName = (prompt: string, ext: string) => `${prompt.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'picture'}.${ext}`;

const MAX = 120_000_000;
async function capped(res: Response): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const c of (res.body ?? []) as any) {
    n += c.length;
    if (n > MAX) throw new Error('The picture that came back is too large to show.');
    parts.push(c);
  }
  return Buffer.concat(parts);
}

/** The part of a Provider used here. */
export type Sender = { baseUrl: string; model: string; send: (path: string, o: { body?: unknown; signal?: AbortSignal }) => Promise<Response>; refused: (status: number, body: string) => Error };
/** Asks for one picture and waits for it, however long that takes; only `signal` ends it early. `images` are data: addresses. */
export async function makePicture(p: Sender, o: { prompt: string; size: string; images: string[]; signal?: AbortSignal }): Promise<Picture> {
  const main: Record<string, unknown> = { model: p.model, prompt: o.prompt, n: 1 };
  if (o.images.length === 1) main.image = o.images[0];
  else if (o.images.length) main.images = o.images;
  const extra = { size: o.size, response_format: 'b64_json', seed: Math.floor(Math.random() * 2 ** 31) };
  const post = (body: object) => p.send('/images/generations', { body, signal: o.signal });
  let res = await post({ ...main, ...extra });
  let body = await capped(res);
  // a model that doesn't take this size or a seed: ask again with only what every one takes
  if ((res.status === 400 || res.status === 422) && /size|width|height|resolution|dimension|seed|response_format|extra|unexpected|unknown/i.test(body.toString('utf8'))) {
    res = await post(main);
    body = await capped(res);
  }
  if (!res.ok) throw p.refused(res.status, body.toString('utf8'));
  const direct = pictureOf(body);
  if (direct) return direct;
  let first: any;
  try {
    const j = JSON.parse(body.toString('utf8'));
    first = j?.data?.[0] ?? j?.images?.[0];
  } catch {}
  let b64: unknown = typeof first === 'string' ? first : first?.b64_json;
  if (!b64 && typeof first?.url === 'string') {
    if (first.url.startsWith('data:')) b64 = first.url;
    else {
      // a link is only ever followed on the same device: the key goes nowhere else
      const at = new URL(first.url, p.baseUrl);
      const file = await p.send(at.pathname + at.search, { signal: o.signal });
      const pic = file.ok ? pictureOf(await capped(file)) : null;
      if (pic) return pic;
    }
  }
  const pic = typeof b64 === 'string' ? pictureOf(Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64')) : null;
  if (!pic) throw new Error('The model answered, but without a picture CruzCode can show.');
  return pic;
}
