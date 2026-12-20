// Keeps one broken piece of the window (a message, the panel) from blanking the whole app: the piece shows what
// went wrong and a Try again button; everything around it keeps working.
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

type Props = { children: ReactNode; label?: string; full?: boolean; resetKey?: unknown };
type State = { error: Error | null; key: unknown };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    // new content (another conversation, a newer version of a message) gets a fresh try
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[cruz] ${this.props.label ?? 'view'} failed to render:`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const box = (
      <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-[13px] text-fg-2">
        <div className="font-medium text-fg">{this.props.label ?? 'This part of Cruz-Vibe'} couldn't be shown.</div>
        <div className="mt-1 font-mono text-[12px] break-words opacity-80">{error.message || String(error)}</div>
        <div className="mt-2 flex gap-2">
          <button className="rounded-md border border-line px-2.5 py-1 hover:bg-hover" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          {this.props.full && (
            <button className="rounded-md border border-line px-2.5 py-1 hover:bg-hover" onClick={() => location.reload()}>
              Reload window
            </button>
          )}
        </div>
      </div>
    );
    return this.props.full ? <div className="flex h-full items-center justify-center p-8">{box}</div> : box;
  }
}
