import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Studio UI render error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#0B1120] p-6 text-slate-100">
          <div className="w-full max-w-lg rounded-xl border border-rose-500/30 bg-[#111827] p-6 space-y-4">
            <h1 className="text-lg font-semibold text-rose-300">Studio Interface Error</h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              {this.state.error.message || 'An unexpected rendering error occurred.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
            >
              Reload Studio
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Ignore third-party browser extension injection failures (e.g. MetaMask inpage.js in sandboxed iframes)
// while keeping all application errors surfaced normally.
if (typeof window !== 'undefined') {
  const isExtensionNoise = (message?: string, source?: string, stack?: string): boolean => {
    const combined = `${message ?? ''} ${source ?? ''} ${stack ?? ''}`;
    return (
      combined.includes('chrome-extension://') ||
      combined.includes('moz-extension://') ||
      combined.includes('Failed to connect to MetaMask')
    );
  };

  window.addEventListener(
    'error',
    (event) => {
      if (isExtensionNoise(event.message, event.filename, event.error?.stack)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );

  window.addEventListener(
    'unhandledrejection',
    (event) => {
      const reason = event.reason as { message?: string; stack?: string } | string | undefined;
      const msg = typeof reason === 'string' ? reason : reason?.message;
      const stack = typeof reason === 'object' ? reason?.stack : undefined;
      if (isExtensionNoise(msg, undefined, stack)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );
}

createRoot(document.getElementById('root')!).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>
);
