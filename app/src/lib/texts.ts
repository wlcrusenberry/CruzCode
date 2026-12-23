// The app's wording as the owner changed it in admin mode (engine/admin.ts). React writes the app's own words; this swaps
// them as they reach the page, in labels, buttons, hints and tooltips. Never in chats, code, names people gave things or
// what's typed in a box: those aren't the app's words. Values are set as plain text, never as HTML.
export type Texts = Record<string, string>;
export const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'] as const;
type Seen = { orig: string; shown: string };

/** [data-own]: the user's own content. [data-admin]: admin mode itself, always readable so changes can be undone. */
const ZONES = '[data-admin],[data-own],pre,code';
const NOT_TEXT = `${ZONES},textarea,script,style,svg,iframe,[contenteditable=true]`;

let texts: Texts = {};
let watcher: MutationObserver | null = null;
const nodes = new WeakMap<Text, Seen>();
const attrs = new WeakMap<Element, Record<string, Seen>>();
const has = (k: string) => Object.hasOwn(texts, k);

const swap = (orig: string) => {
  const k = orig.trim();
  if (!k || !has(k)) return orig;
  const at = orig.indexOf(k);
  return orig.slice(0, at) + texts[k] + orig.slice(at + k.length);
};
export function textAllowed(n: Text) {
  const p = n.parentElement;
  // an <option> without a value sends its text as the value: changing the words would change what is chosen
  return !!p && !p.closest(NOT_TEXT) && !(p.tagName === 'OPTION' && !p.hasAttribute('value'));
}
export const attrAllowed = (e: Element) => !e.closest(ZONES);

/** The app's own words, whatever is shown now. */
export const origText = (n: Text) => (nodes.get(n)?.shown === n.data ? nodes.get(n)!.orig : n.data);
export function origAttr(e: Element, a: string) {
  const now = e.getAttribute(a);
  const s = attrs.get(e)?.[a];
  return s && s.shown === now ? s.orig : now;
}
const walk = (root: Node) => document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
export function* textNodes(root: Node): Generator<Text> {
  if (root.nodeType === 3) return void (yield root as Text);
  const w = walk(root);
  while (w.nextNode()) yield w.currentNode as Text;
}
/** An element's words before any change (the tour finds buttons by them). */
export const ownWords = (e: Element) => [...textNodes(e)].map(origText).join('');

function doText(n: Text) {
  if (!textAllowed(n)) return;
  const orig = origText(n);
  const shown = swap(orig);
  if (shown === orig) nodes.delete(n);
  else nodes.set(n, { orig, shown });
  if (n.data !== shown) n.data = shown;
}
function doAttr(e: Element, a: string) {
  const orig = origAttr(e, a);
  if (orig === null || !attrAllowed(e)) return;
  const shown = swap(orig);
  const s = attrs.get(e) ?? {};
  if (shown === orig) delete s[a];
  else s[a] = { orig, shown };
  attrs.set(e, s);
  if (e.getAttribute(a) !== shown) e.setAttribute(a, shown);
}
const SELECT = ATTRS.map((a) => `[${a}]`).join(',');
function doTree(root: Node) {
  for (const n of textNodes(root)) doText(n);
  if (root.nodeType !== 1) return;
  for (const e of [root as Element, ...(root as Element).querySelectorAll(SELECT)]) for (const a of ATTRS) if (e.hasAttribute(a)) doAttr(e, a);
}

export function showTexts(next: Texts | undefined) {
  const same = JSON.stringify(next ?? {}) === JSON.stringify(texts);
  if (same) return;
  texts = next ?? {};
  doTree(document.body); // puts back what is no longer changed, too
  const on = Object.keys(texts).length > 0;
  if (on && !watcher) {
    watcher = new MutationObserver((list) => {
      for (const r of list)
        if (r.type === 'characterData') doText(r.target as Text);
        else if (r.type === 'attributes') doAttr(r.target as Element, r.attributeName!);
        else r.addedNodes.forEach((n) => n.isConnected && doTree(n));
    });
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
  } else if (!on && watcher) (watcher.disconnect(), (watcher = null));
}

export type Found = { what: string; orig: string; now: string };
/** What can be changed at a point of the window: the words under it, and the tooltip or hint of what it's in. */
export function findAt(x: number, y: number, el: Element | null = document.elementFromPoint(x, y)): { found: Found[]; own: boolean } {
  if (!el) return { found: [], own: false };
  if (el.closest(ZONES)) return { found: [], own: true };
  const found: Found[] = [];
  const add = (what: string, orig: string | null, now: string | null) => {
    const k = orig?.trim();
    if (k && now !== null && !found.some((f) => f.orig === k)) found.push({ what, orig: k, now: now.trim() });
  };
  const addText = (n: Text) => add('Text', origText(n), n.data);
  const control = el.closest('button,a,label,input,textarea,select,[role=button],[role=tab],[role=switch]');
  if (el instanceof HTMLSelectElement) {
    const t = el.selectedOptions[0]?.firstChild;
    if (t?.nodeType === 3 && textAllowed(t as Text)) addText(t as Text);
  } else {
    const under: { n: Text; size: number }[] = [];
    for (const n of textNodes(el)) {
      if (!n.data.trim() || !textAllowed(n)) continue;
      const r = document.createRange();
      r.selectNodeContents(n);
      for (const b of r.getClientRects?.() ?? []) if (x >= b.left - 2 && x <= b.right + 2 && y >= b.top - 2 && y <= b.bottom + 2) (under.push({ n, size: b.width * b.height }), 0);
    }
    under.sort((a, b) => a.size - b.size);
    if (under[0]) addText(under[0].n);
    // beside the words of a button or label: its words
    else if (control) for (const n of textNodes(control)) if (n.data.trim() && textAllowed(n)) addText(n);
  }
  const tipped = el.closest('[title]') ?? control;
  for (const [e, a, what] of [[control, 'placeholder', 'Hint in the empty box'], [tipped, 'title', 'Tooltip'], [control, 'aria-label', 'Name read aloud']] as [Element | null, string, string][])
    if (e && attrAllowed(e)) add(what, origAttr(e, a), e.getAttribute(a));
  return { found, own: false };
}
