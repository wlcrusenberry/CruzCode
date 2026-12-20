import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

// errors outside React (event handlers, timers, promises) go to the console, not a blank window
window.addEventListener('error', (e) => console.error('[cruz]', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => console.error('[cruz] unhandled:', e.reason));

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary label="The Cruz-Vibe window" full>
    <App />
  </ErrorBoundary>,
);
