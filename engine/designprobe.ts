// @ts-nocheck
// Runs inside the previewed page, not in the engine: finds layout problems a ruler can find, and lets the user click a
// part of the page to change it. Only does anything when the CruzCode window asks. Plain JavaScript on purpose: the
// function below is sent to the page as text (so: nothing from outside it, and no TypeScript syntax).

function probe() {
  if (parent === window) return;
  const tell = (kind, data) => parent.postMessage({ cruzDesign: true, kind, data }, '*');
  const seen = (e) => {
    const s = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && r.width > 1 && r.height > 1;
  };
  const cv = document.createElement('canvas');
  cv.width = cv.height = 1;
  const cx = cv.getContext && cv.getContext('2d', { willReadFrequently: true });
  // any CSS color (names, oklch…) as red, green, blue, see-through
  const rgba = (c) => {
    cx.clearRect(0, 0, 1, 1);
    cx.fillStyle = '#000';
    cx.fillStyle = c;
    cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const own = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
  const words = (e) => (e.innerText || e.getAttribute('aria-label') || e.alt || e.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const placed = (e) => e.closest('[data-cruz-at]');
  const place = (e) => placed(e)?.getAttribute('data-cruz-at') || '';

  function measure(size) {
    const W = innerWidth;
    const phone = size === 'phone';
    const problems = [];
    const add = (kind, e, what, bad, more) => problems.length < 200 && problems.push({ size, kind, tag: e.localName, cls: String(e.getAttribute('class') || '').slice(0, 300), at: e.hasAttribute('data-cruz-at') ? place(e) : '', near: place(e), text: words(e), what, bad, ...more });
    for (const a of document.getAnimations ? document.getAnimations() : [])
      try {
        a.finish();
      } catch {
        a.cancel(); // one that never ends
      }
    const over = (t, b) => [0, 1, 2].map((i) => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
    const lum = (c) => {
      const f = c.slice(0, 3).map((v) => ((v /= 255), v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
    };
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const all = [...document.body.querySelectorAll('*')].filter((e) => !/^(SCRIPT|STYLE|BR|OPTION|NOSCRIPT|IFRAME|VITE-ERROR-OVERLAY)$/.test(e.tagName) && !e.parentElement.closest('svg') && seen(e)).slice(0, 4000);
    // pictures and colored layers that something may be lying on top of
    const layers = all.filter((e) => /^(IMG|VIDEO|CANVAS)$/.test(e.tagName) || (/absolute|fixed/.test(getComputedStyle(e).position) && (getComputedStyle(e).backgroundImage !== 'none' || rgba(getComputedStyle(e).backgroundColor)[3] > 0)));
    /** What's behind an element's text: its color and whose it is. Null when it can't be known (a picture, a gradient). */
    const behind = (e) => {
      const r = e.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (layers.some((l) => !l.contains(e) && !e.contains(l) && ((q) => q.left < x && q.right > x && q.top < y && q.bottom > y)(l.getBoundingClientRect()))) return null;
      const list = [];
      let from = null;
      for (let p = e; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.backgroundImage !== 'none' || +s.opacity < 0.95) return null;
        const c = rgba(s.backgroundColor);
        if (c[3] > 0) list.push(c), (from ??= p);
        if (c[3] === 1) break;
      }
      return { color: list.reverse().reduce((b, t) => over(t, b), [255, 255, 255, 1]), from };
    };
    /** The nearest color, going toward black or white, that is far enough from `other`. */
    const until = (c, other, need, to) => {
      for (let k = 0.04; k <= 1; k += 0.04) {
        const m = c.slice(0, 3).map((v) => Math.round(v + (to - v) * k));
        if (ratio(lum(m), other) >= need + 0.15) return hex(m);
      }
      return '';
    };
    const lines = (e) => {
      const out = [];
      for (const n of e.childNodes) {
        if (n.nodeType !== 3 || !n.data.trim()) continue;
        const g = document.createRange();
        g.selectNodeContents(n);
        out.push(...[...g.getClientRects()].filter((r) => r.width > 1));
      }
      return out;
    };
    const texts = all.filter(own);
    for (const e of texts) {
      const s = getComputedStyle(e);
      const px = parseFloat(s.fontSize);
      const off = e.closest(':disabled,[aria-disabled=true],[aria-hidden=true]');
      const b = !off && cx && behind(e);
      if (b) {
        const text = over(rgba(s.color), b.color);
        const t = lum(text);
        const g = lum(b.color);
        const need = px >= 24 || (px >= 18.6 && +s.fontWeight >= 700) ? 3 : 4.5;
        const r = ratio(t, g);
        if (r < need) {
          // white words on a colored button: darken the button, not the words
          const button = b.from === e && t > 0.8;
          const cure = button ? { 'background-color': until(b.color, t, need, 0) } : { color: until(text, g, need, g > 0.18 ? 0 : 255) };
          add('contrast', e, `the text is hard to read on its background: contrast ${r.toFixed(1)}, it needs ${need}`, r < 3 ? 3 : 2, { cure: Object.values(cure)[0] ? cure : undefined, now: [`color:${hex(text)}`, `background-color:${hex(b.color)}`] });
        }
      }
      if (px < 11 && !off) add('tiny-text', e, `the text is only ${Math.round(px * 10) / 10}px`, px < 9 ? 3 : 2, { cure: { 'font-size': '12px' }, now: [`font-size:${Math.round(px)}px`] });
    }
    const scrolls = (e) => /auto|scroll/.test(getComputedStyle(e).overflowX + getComputedStyle(e).overflowY);
    for (const e of all) {
      const s = getComputedStyle(e);
      if (/hidden|clip/.test(s.overflowY + s.overflowX) && s.webkitLineClamp === 'none' && s.textOverflow !== 'ellipsis') {
        const r = e.getBoundingClientRect();
        const cut = texts.find((t) => {
          if (!e.contains(t)) return false;
          for (let p = t; p !== e; p = p.parentElement) if (scrolls(p) || /hidden|clip/.test(getComputedStyle(p).overflow) || /absolute|fixed/.test(getComputedStyle(p).position)) return false;
          return lines(t).some((l) => (/hidden|clip/.test(s.overflowY) && l.bottom > r.bottom + l.height * 0.35) || (/hidden|clip/.test(s.overflowX) && l.right > r.right + 6 && l.left < r.right));
        });
        if (cut) add('cut-off', e, `words are cut off: “${words(cut).slice(0, 40)}” doesn’t fit in its box`, 3);
      }
      if (e.tagName === 'IMG' && e.complete) {
        const r = e.getBoundingClientRect();
        const n = e.naturalWidth / e.naturalHeight;
        if (!e.naturalWidth) add('broken-image', e, 'the picture doesn’t load', 3);
        else if (s.objectFit === 'fill' && r.width > 24 && Math.abs(r.width / r.height / n - 1) > 0.12) add('stretched', e, `the picture is stretched: shown ${(r.width / r.height).toFixed(1)} to 1, really ${n.toFixed(1)} to 1`, 2, { cure: { 'object-fit': 'cover' } });
      }
    }
    const root = document.scrollingElement || document.documentElement;
    // things inside a box that scrolls or clips can't widen the page
    const boxed = (e) => {
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true;
      return false;
    };
    if (root.scrollWidth > W + 3 && !/hidden|clip/.test(getComputedStyle(document.body).overflowX + getComputedStyle(document.documentElement).overflowX)) {
      const right = (x) => x.getBoundingClientRect().right;
      const wide = all.filter((e) => right(e) > W + 3 && !boxed(e) && ![...e.children].some((c) => right(c) > W + 3 && c.getBoundingClientRect().width >= e.getBoundingClientRect().width * 0.98));
      const e = wide.sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
      if (e) add('too-wide', e, `the page scrolls sideways: this part is ${Math.round(e.getBoundingClientRect().width)}px wide and starts ${Math.round(e.getBoundingClientRect().left)}px from the left, on a ${W}px wide screen`, 3);
    }
    if (phone)
      for (const e of all) {
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        const l = Math.max(parseFloat(s.marginLeft) || 0, parseFloat(s.paddingLeft) || 0);
        // the same space on both sides is centering, not a leftover side menu
        if (l > W * 0.25 && r.height > 200 && l - Math.max(parseFloat(s.marginRight) || 0, parseFloat(s.paddingRight) || 0) > W * 0.2 && words(e).length > 30) add('pushed-in', e, `on a phone there’s an empty strip ${Math.round(l)}px wide to the left of this`, 3);
      }
    // words on top of other words; what floats over the page on purpose (a tab bar, a dialog) doesn't count
    const floats = (e) => {
      for (let p = e; p && p !== document.body; p = p.parentElement) if (/fixed|sticky/.test(getComputedStyle(p).position) || p.getAttribute('role') === 'dialog') return p;
      return null;
    };
    const clipped = (e) => {
      const cut = [];
      for (let p = e; p && p !== document.body; p = p.parentElement) if (/hidden|clip|auto|scroll/.test(getComputedStyle(p).overflow)) cut.push(p.getBoundingClientRect());
      return lines(e).slice(0, 6).map((r) => cut.reduce((q, c) => ({ left: Math.max(q.left, c.left), right: Math.min(q.right, c.right), top: Math.max(q.top, c.top), bottom: Math.min(q.bottom, c.bottom) }), r)).filter((r) => r.right - r.left > 1 && r.bottom - r.top > 1);
    };
    const boxes = texts.slice(0, 600).flatMap((e) => ((f) => clipped(e).map((r) => ({ e, r, f })))(floats(e)));
    const pairs = new Set();
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.f !== b.f || a.e === b.e || a.e.contains(b.e) || b.e.contains(a.e) || pairs.has(a.e)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 4 && h > Math.min(a.r.bottom - a.r.top, b.r.bottom - b.r.top) * 0.4) {
          pairs.add(a.e);
          // the one that was put there is the one to move
          const [top, under] = /absolute|relative/.test(getComputedStyle(b.e).position) ? [b.e, a.e] : [a.e, b.e];
          add('overlap', top, `it lies on top of “${words(under)}”`, 3);
        }
      }
    if (phone)
      for (const e of all) {
        if (!e.matches('button,a[href],input:not([type=hidden]),select,[role=button]') || e.closest(':disabled')) continue;
        const tap = (e.matches('input') && (e.closest('label') || (e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)))) || e;
        const a = e.getBoundingClientRect();
        const b = tap.getBoundingClientRect();
        const wide = Math.max(a.width, b.width);
        const high = Math.max(a.height, b.height);
        const inWords = e.matches('a') && getComputedStyle(e).display === 'inline' && own(e.parentElement);
        if (!inWords && (high < 28 || wide < 28)) add('small-target', e, `it’s hard to tap: ${Math.round(wide)} by ${Math.round(high)}px, 44 is comfortable`, 1, e.matches('input') ? {} : { cure: { 'min-height': '44px', 'min-width': '44px', ...(getComputedStyle(e).display.includes('flex') ? {} : { display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center' }) } });
      }
    for (const g of all) {
      if (!/flex|grid/.test(getComputedStyle(g).display)) continue;
      const k = [...g.children].filter(seen);
      const t = k.map((x) => x.getBoundingClientRect());
      if (k.length < 3) continue;
      const row = t.every((r) => Math.abs(r.top - t[0].top) < 60);
      if (phone && row && t.every((r) => r.width < 110 && r.height > 160) && k.every((x) => words(x).length > 20)) add('squashed', g, `${k.length} columns are squeezed side by side on a phone, the narrowest ${Math.round(Math.min(...t.map((r) => r.width)))}px wide`, 3);
      if (new Set(k.map((x) => x.tagName + (x.getAttribute('data-cruz-at') || ''))).size > 1 && new Set(k.map((x) => x.tagName + String(x.getAttribute('class')).split(' ')[0])).size > 1) continue;
      if (row && k.every((x) => x.getBoundingClientRect().height > 60) && /normal|stretch|start/.test(getComputedStyle(g).alignItems)) {
        const off = Math.max(...t.map((r) => r.top)) - Math.min(...t.map((r) => r.top));
        const odd = k.find((_, i) => t.filter((r) => Math.abs(r.top - t[i].top) < 2).length < k.length / 2);
        if (off > 3 && odd) add('uneven', odd, `it doesn’t line up with the others in its row: ${Math.round(off)}px off`, 2);
      }
    }
    return { size, problems, words: document.body.innerText.trim().length };
  }

  // ---------- click a part of the page ----------
  let on = false;
  let cur = null;
  const frame = (c) => {
    const d = document.createElement('div');
    d.setAttribute('data-cruz-frame', '');
    d.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;border:2px solid ${c};border-radius:4px;display:none;box-sizing:border-box`;
    document.documentElement.append(d);
    return d;
  };
  let hov;
  let sel;
  const put = (d, e) => {
    if (!d) return;
    if (!e || !e.isConnected) return void (d.style.display = 'none');
    const r = e.getBoundingClientRect();
    Object.assign(d.style, { display: 'block', left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
  };
  // the part that was meant: something with its own words or look, never a drawing inside an icon
  const target = (e) => {
    const x = e.closest('svg') || e;
    return x.closest('[data-cruz-at]') || (x.closest('svg') ? x.closest('svg').parentElement : x);
  };
  const alike = (e) => (place(e) && e.hasAttribute('data-cruz-at') ? document.querySelectorAll(`[data-cruz-at="${CSS.escape(place(e))}"]`) : [e]);
  const info = (e) => {
    const s = getComputedStyle(e);
    const bg = cx ? rgba(s.backgroundColor) : [0, 0, 0, 0];
    const mine = [...e.childNodes].filter((n) => n.nodeType === 3 && n.data.trim());
    return { at: e.hasAttribute('data-cruz-at') ? place(e) : '', tag: e.localName, near: place(e), count: alike(e).length, label: words(e), text: mine.length === 1 ? mine[0].data.trim().replace(/\s+/g, ' ').slice(0, 2000) : null, css: { color: cx ? hex(rgba(s.color)) : '', 'background-color': bg[3] ? hex(bg) : '', 'font-size': Math.round(parseFloat(s.fontSize)), bold: +s.fontWeight >= 600, 'padding-top': Math.round(parseFloat(s.paddingTop) || 0), 'padding-left': Math.round(parseFloat(s.paddingLeft) || 0), 'border-radius': Math.min(60, Math.round(parseFloat(s.borderTopLeftRadius) || 0)) } };
  };
  addEventListener('mousemove', (e) => on && e.target.closest && put(hov, target(e.target)), true);
  for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'submit', 'dblclick'])
    addEventListener(t, (e) => on && (t !== 'touchstart' && e.preventDefault(), e.stopImmediatePropagation()), { capture: true, passive: false });
  addEventListener('click', (e) => {
    if (!on) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cur = target(e.target);
    put(hov, null);
    put(sel, cur);
    tell('picked', info(cur));
  }, true);
  // follow the page as it scrolls, resizes or is updated
  let nth = 0; // which one, when there are several alike: a new name can make a list draw an item afresh
  const follow = () => {
    if (!on) return;
    if (cur && cur.isConnected) nth = Math.max(0, [...alike(cur)].indexOf(cur));
    else if (cur) {
      const at = cur.getAttribute('data-cruz-at');
      cur = (at && document.querySelectorAll(`[data-cruz-at="${CSS.escape(at)}"]`)[nth]) || null;
      tell(cur ? 'picked' : 'gone', cur && info(cur));
    }
    put(sel, cur);
    setTimeout(follow, 150);
  };
  addEventListener('scroll', () => on && (put(sel, cur), put(hov, null)), true);
  addEventListener('keydown', (e) => on && e.key === 'Escape' && tell('escape'), true);
  let trial; // how a change would look, before it's in the code: a style of its own, so nothing of the app's is touched
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || !e.data.cruzDesign) return;
    const m = e.data;
    if (m.kind === 'measure') {
      // an app that is still fetching its first data gets a moment
      const t0 = Date.now();
      const go = () => {
        if (!document.body || (document.body.innerText.trim().length < 2 && Date.now() - t0 < 4000)) return void setTimeout(go, 150);
        let r;
        try {
          r = measure(String(m.size));
        } catch (x) {
          r = { size: m.size, problems: [], error: String(x && x.message) };
        }
        tell('measured', { ...r, id: m.id });
      };
      setTimeout(go, 700);
    } else if (m.kind === 'point') {
      on = !!m.on;
      hov ||= frame('#d97b4a88');
      sel ||= frame('#d97b4a');
      document.documentElement.style.cursor = on ? 'crosshair' : '';
      if (on) follow();
      else put(hov, null), put(sel, (cur = null));
    } else if (m.kind === 'try' && cur) {
      if (!trial) document.head.append((trial = document.createElement('style')));
      cur.setAttribute('data-cruz-try', '');
      const a = cur.getAttribute('data-cruz-at');
      trial.textContent = `${a ? `[data-cruz-at="${CSS.escape(a)}"]` : '[data-cruz-try]'}{${Object.entries(m.css || {}).map(([k, v]) => (/^[a-z-]+$/.test(k) && /^[#\w. ]+$/.test(v) ? `${k}:${v}!important;${k === 'font-size' && parseInt(v) >= 24 ? 'line-height:1.15!important;' : ''}` : '')).join('')}}`;
    } else if (m.kind === 'settle') {
      setTimeout(() => {
        if (trial) trial.textContent = '';
        document.querySelectorAll('[data-cruz-try]').forEach((x) => x.removeAttribute('data-cruz-try'));
        if (on && cur && cur.isConnected) tell('picked', info(cur));
      }, 700);
    }
  });
}

/** The page script, as text. */
export const DESIGN_PROBE = `(${probe.toString()})();`;

/** Added to React's development build in the preview, so each part of the page says which line of the code made it. */
const MARK = `var $c=arguments[4];if($c&&$c.fileName&&config&&(typeof type==='string'||(type&&type.$$typeof===Symbol.for('react.forward_ref'))))config=Object.assign({},config,{'data-cruz-at':$c.fileName+':'+$c.lineNumber+':'+$c.columnNumber});`;
export const markSource = (js: string) => js.replace(/(jsxDEV\s*=\s*function\s*\(type, config, maybeKey, isStaticChildren\)\s*\{)/, (_, a) => a + MARK);
