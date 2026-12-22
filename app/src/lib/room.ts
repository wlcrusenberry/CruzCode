// Menus open where there is room, and scroll inside it: never past the edge of the window or of the area they're in.
import { useLayoutEffect, useState, type RefObject } from 'react';

const EDGE = 10;
const LEAST = 120;

/** The space above and below `el` that a menu can use without being cut off. */
export function roomAround(el: HTMLElement): { above: number; below: number } {
  let top = 0;
  let bottom = window.innerHeight;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement)
    if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowY)) {
      const r = p.getBoundingClientRect();
      if (r.height) (top = Math.max(top, r.top)), (bottom = Math.min(bottom, r.bottom));
    }
  const r = el.getBoundingClientRect();
  return { above: r.top - top - EDGE, below: bottom - r.bottom - EDGE };
}

/** Which way a menu opens and how much space it has. `up` is the side to prefer when `want` pixels fit there. */
export function useRoom(ref: RefObject<HTMLElement | null>, open: boolean, up: boolean, want: number) {
  const [room, setRoom] = useState({ up, max: want });
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      if (!ref.current) return;
      const { above, below } = roomAround(ref.current);
      const [first, other] = up ? [above, below] : [below, above];
      const goUp = first >= want || first >= other ? up : !up;
      setRoom({ up: goUp, max: Math.max(LEAST, goUp ? above : below) });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, up, want]);
  return room;
}
