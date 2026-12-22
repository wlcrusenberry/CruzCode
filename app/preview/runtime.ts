// Runs a React artifact inside a sandboxed frame with no network: the parent posts the source, this compiles it
// with Sucrase and renders it. Available imports: react, react-dom, lucide-react, recharts, and simple versions of
// the shadcn/ui components ("@/components/ui/…") that many models reach for. Tailwind classes work (Tailwind's
// browser build generates the CSS on the fly).
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as JSXRuntime from 'react/jsx-runtime';
import * as Lucide from 'lucide-react';
import * as Recharts from 'recharts';
import { transform } from 'sucrase';
import '@tailwindcss/browser';
import * as UI from './shadcn';
import { LINKS } from '../src/lib/links';

const MODULES: Record<string, any> = {
  react: React,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
  'react/jsx-runtime': JSXRuntime,
  'react/jsx-dev-runtime': JSXRuntime,
  'lucide-react': Lucide,
  recharts: Recharts,
};

new Function(LINKS)();
const errBox = document.getElementById('cruz-error')!;
let root: ReactDOMClient.Root | null = null;

function showError(msg: string) {
  errBox.textContent = msg;
  errBox.style.display = 'block';
  parent.postMessage({ type: 'error', message: msg }, '*');
}

function req(name: string) {
  if (MODULES[name]) return MODULES[name];
  if (name.startsWith('@/components/ui/') || name.startsWith('components/ui/') || name.startsWith('@/lib/utils')) return UI;
  if (/\.css$/.test(name)) return {};
  throw new Error(`The preview can't load "${name}". Artifacts can import react, lucide-react, recharts and @/components/ui/*; everything else must be written inline.`);
}

class Boundary extends React.Component<{ children: React.ReactNode }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) {
    return { err };
  }
  componentDidCatch(err: Error) {
    showError(String(err?.stack ?? err).split('\n').slice(0, 6).join('\n'));
  }
  render() {
    return this.state.err ? null : this.props.children;
  }
}

function render(source: string, dark: boolean) {
  errBox.style.display = 'none';
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  try {
    const code = transform(source, { transforms: ['jsx', 'typescript', 'imports'], jsxRuntime: 'automatic', production: true, filePath: 'artifact.tsx' }).code;
    const module = { exports: {} as any };
    new Function('require', 'module', 'exports', 'React', code)(req, module, module.exports, React);
    const ex = module.exports;
    let Comp = ex.default ?? ex.App ?? Object.values(ex).find((v) => typeof v === 'function');
    if (!Comp) throw new Error('The artifact has no component to show. Add `export default function App() { … }`.');
    root ??= ReactDOMClient.createRoot(document.getElementById('root')!);
    root.render(React.createElement(Boundary, null, React.createElement(Comp)));
    parent.postMessage({ type: 'rendered' }, '*');
  } catch (e: any) {
    showError(String(e?.message ?? e));
  }
}

window.addEventListener('message', (e) => {
  if (e.source !== parent) return;
  if (e.data?.type === 'render') render(String(e.data.code ?? ''), !!e.data.dark);
});
window.addEventListener('error', (e) => showError(String(e.error?.stack ?? e.message).split('\n').slice(0, 6).join('\n')));
window.addEventListener('unhandledrejection', (e) => showError(String((e as PromiseRejectionEvent).reason)));
parent.postMessage({ type: 'ready' }, '*');
