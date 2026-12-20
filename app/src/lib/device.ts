// What Cruz-Vibe is running on, so the layout fits it: a computer, a tablet or a phone. Decided from the screen width,
// the kind of pointer (mouse or finger) and the browser, and re-checked when the window is resized or the device
// is rotated. <html> gets data-device="phone|tablet|desktop" and the class "touch" on touch screens.
import { useStore } from '../store';

export type Device = 'phone' | 'tablet' | 'desktop';

export function detectDevice(w = window.innerWidth, ua = navigator.userAgent, coarse = matchMedia?.('(pointer: coarse)').matches ?? false, touchPoints = navigator.maxTouchPoints ?? 0): Device {
  // iPadOS reports itself as a Mac; touch points give it away
  const tabletUA = /iPad|Tablet|PlayBook|Silk|Kindle|Android(?!.*Mobile)/i.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  const phoneUA = !tabletUA && /iPhone|iPod|Android.*Mobile|Windows Phone|Mobile Safari|Mobile\//i.test(ua);
  if (phoneUA || w < 640) return 'phone';
  if (tabletUA || w < 1024 || (coarse && w < 1400)) return 'tablet';
  return 'desktop';
}

/** The sidebar slides over the content (instead of sitting beside it) on phones and on narrow tablets. */
export const usesDrawer = (d: Device, w = window.innerWidth) => d === 'phone' || (d === 'tablet' && w < 1100);

export function watchDevice() {
  const apply = () => {
    const d = detectDevice();
    const touch = matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints ?? 0) > 0 && d !== 'desktop';
    const root = document.documentElement;
    root.dataset.device = d;
    root.classList.toggle('touch', !!touch);
    const drawer = usesDrawer(d);
    const st = useStore.getState();
    if (st.device !== d || st.drawer !== drawer) useStore.setState({ device: d, drawer, drawerOpen: drawer ? st.drawerOpen && st.drawer : false });
  };
  apply();
  addEventListener('resize', apply);
  addEventListener('orientationchange', apply);
  return () => {
    removeEventListener('resize', apply);
    removeEventListener('orientationchange', apply);
  };
}
