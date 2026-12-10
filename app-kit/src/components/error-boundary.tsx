import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorState } from './error-state';
import { ShimmerText } from './ui/shimmer-text';
import { Skeleton } from './ui/skeleton';

interface DevPreviewBridge {
  isChatEditing?: () => boolean;
  reportError?: (detail: { kind: 'runtime'; message: string }) => void;
  reportRecovered?: () => void;
}

function devPreviewBridge(): DevPreviewBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { __oaizDevPreview?: DevPreviewBridge })
    .__oaizDevPreview;
}

export type AppErrorBoundaryProps = {
  children: ReactNode;
  /** Changing this value clears a caught render error (for example, the active page key). */
  resetKey?: string | number;
  /** Optional custom fallback shown instead of the default error state. */
  fallback?: (state: { error: Error; reset: () => void }) => ReactNode;
  labels?: {
    updating?: string;
    fallbackMessage?: string;
    retry?: string;
  };
};

interface AppErrorBoundaryState {
  error: Error | null;
  chatEditing: boolean;
}

/**
 * Catches render errors inside a screen or section so the surrounding app shell
 * stays mounted. While chat is actively editing in live preview, it shows a
 * calm updating state and resets automatically when the next HMR update lands.
 */
export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  private detachHmr: (() => void) | undefined;

  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      error: null,
      chatEditing: devPreviewBridge()?.isChatEditing?.() === true,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    devPreviewBridge()?.reportError?.({
      kind: 'runtime',
      message: error.message || 'Render error',
    });
  }

  componentDidMount() {
    if (typeof window !== 'undefined') {
      window.addEventListener('oaiz-dev-editing-change', this.onEditingChange);
      window.addEventListener('oaiz-dev-hmr-update', this.onHmrUpdate);
    }
    const hot = import.meta.hot;
    if (hot) {
      hot.on('vite:beforeUpdate', this.onHmrUpdate);
      this.detachHmr = () => hot.off('vite:beforeUpdate', this.onHmrUpdate);
    }
  }

  componentDidUpdate(prevProps: AppErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.reset();
    }
  }

  componentWillUnmount() {
    if (typeof window !== 'undefined') {
      window.removeEventListener(
        'oaiz-dev-editing-change',
        this.onEditingChange,
      );
      window.removeEventListener('oaiz-dev-hmr-update', this.onHmrUpdate);
    }
    this.detachHmr?.();
  }

  private readonly onEditingChange = () => {
    const active = devPreviewBridge()?.isChatEditing?.() === true;
    if (active !== this.state.chatEditing) {
      this.setState({ chatEditing: active });
    }
  };

  private readonly onHmrUpdate = () => {
    if (this.state.error) {
      this.reset();
    }
  };

  private readonly reset = () => {
    if (!this.state.error) return;
    this.setState({ error: null });
    devPreviewBridge()?.reportRecovered?.();
  };

  render() {
    const { error, chatEditing } = this.state;
    if (!error) return this.props.children;

    if (chatEditing) {
      return (
        <div
          className="flex flex-col gap-stack p-page"
          role="status"
          aria-live="polite"
        >
          <ShimmerText className="text-sm font-medium">
            {this.props.labels?.updating ?? 'Updating this view…'}
          </ShimmerText>
          <div className="flex flex-col gap-inline">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        </div>
      );
    }

    if (this.props.fallback) {
      return this.props.fallback({ error, reset: this.reset });
    }

    return (
      <div className="p-page">
        <ErrorState
          error={{
            message:
              error.message ||
              this.props.labels?.fallbackMessage ||
              'Something went wrong while rendering this view.',
          }}
          onRetry={this.reset}
          labels={{ retry: this.props.labels?.retry ?? 'Reload view' }}
        />
      </div>
    );
  }
}
