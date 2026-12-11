import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Download, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

class ErrorBoundary extends Component<Props, State> {
  public state: State = { hasError: false, error: null, errorInfo: null };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
    this.setState({ errorInfo });
    try {
      const snapshots = localStorage.getItem('static_editor_snapshots');
      if (snapshots) localStorage.setItem('static_editor_emergency_save', snapshots);
    } catch (err) {
      console.error('Failed to perform emergency save:', err);
    }
  }

  private handleExportCode = () => {
    try {
      const backup = localStorage.getItem('static_editor_emergency_save');
      if (!backup) {
        window.alert('No emergency backup is available.');
        return;
      }
      const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `static-editor-emergency-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      window.alert('The backup could not be exported.');
    }
  };

  public render() {
    if (!this.state.hasError) return this.props.children;
    if (this.props.fallback) return this.props.fallback;

    const devDetails = import.meta.env.DEV
      ? `${this.state.error?.stack || this.state.error?.message || ''}\n${this.state.errorInfo?.componentStack || ''}`
      : undefined;

    return (
      <div className="min-h-screen flex items-center justify-center bg-surface-canvas text-content-primary p-6">
        <div className="w-full max-w-lg rounded-2xl border border-stroke-subtle bg-surface-raised p-8 text-center space-y-5">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-danger/10 text-danger">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <div className="space-y-2">
            <h1 className="font-sans text-xl font-semibold text-content-primary">
              Something went wrong
            </h1>
            <p className="text-sm text-content-secondary">
              The editor hit an unexpected error. Your local projects in IndexedDB are safe.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-accent-fg hover:bg-accent-hover transition-colors"
            >
              <RotateCcw className="h-4 w-4" />
              Reload Editor
            </button>
            <button
              type="button"
              onClick={this.handleExportCode}
              className="inline-flex items-center gap-2 rounded-xl border border-stroke-subtle bg-surface-base px-4 py-2 text-xs font-medium text-content-primary hover:bg-surface-hover transition-colors"
            >
              <Download className="h-4 w-4" />
              Export emergency backup
            </button>
          </div>
          {devDetails && (
            <details className="text-left rounded-xl border border-stroke-subtle bg-surface-base p-3 text-xs text-content-muted">
              <summary className="cursor-pointer font-medium text-content-secondary">
                Developer details
              </summary>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap">{devDetails}</pre>
            </details>
          )}
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
