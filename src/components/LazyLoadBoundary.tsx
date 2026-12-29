import { Component, Suspense, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, RefreshCw, WifiOff, X } from 'lucide-react';
import { reportBoundaryError } from '../lib/errorReporter';
import { isChunkLoadError, resetFailedLazyModules } from '../lib/lazyWithRetry';

interface LazyLoadBoundaryProps {
  children: ReactNode;
  label: string;
  isDark?: boolean;
  variant?: 'modal' | 'inline';
  fallback?: ReactNode;
  onClose?: () => void;
}

interface LazyErrorInnerProps {
  children: ReactNode;
  label: string;
  isDark: boolean;
  variant: 'modal' | 'inline';
  onClose?: () => void;
}

interface LazyErrorInnerState {
  hasError: boolean;
  isOfflineOrChunk: boolean;
  errorMessage: string;
}

function ModalEscapeListener({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);
  return null;
}

class LazyErrorInner extends Component<LazyErrorInnerProps, LazyErrorInnerState> {
  constructor(props: LazyErrorInnerProps) {
    super(props);
    this.state = {
      hasError: false,
      isOfflineOrChunk: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: Error): LazyErrorInnerState {
    return {
      hasError: true,
      isOfflineOrChunk: isChunkLoadError(error),
      errorMessage: error?.message || '화면을 불러오는 중 오류가 발생했습니다.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const scopeLabel = `Lazy:${this.props.label}`;
    console.error(`[LazyLoadBoundary:${this.props.label}]`, error, info.componentStack);
    if (!isChunkLoadError(error)) {
      void reportBoundaryError(error, {
        scopeLabel,
        componentStack: info.componentStack ?? null,
      });
    }
  }

  componentWillUnmount(): void {
    if (this.state.hasError) {
      resetFailedLazyModules();
    }
  }

  private handleRetry = () => {
    resetFailedLazyModules();
    this.setState({
      hasError: false,
      isOfflineOrChunk: false,
      errorMessage: '',
    });
  };

  private handleClose = () => {
    resetFailedLazyModules();
    this.setState({
      hasError: false,
      isOfflineOrChunk: false,
      errorMessage: '',
    });
    this.props.onClose?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { isDark, label, variant, onClose } = this.props;
    const { isOfflineOrChunk } = this.state;

    const title = isOfflineOrChunk
      ? `${label} 화면을 불러올 수 없습니다`
      : `${label} 표시 중 일시적인 오류가 발생했습니다`;
    const description = isOfflineOrChunk
      ? '네트워크 연결이 끊겨 있거나 일시적으로 불안정합니다. 작성 중인 원고는 그대로 유지되며, 인터넷 연결을 확인한 뒤 다시 시도해 주세요.'
      : '작성 중인 원고는 그대로 유지됩니다. 아래 버튼으로 다시 시도하거나 창을 닫아 주세요.';

    const card = (
      <div
        role="alertdialog"
        aria-modal={variant === 'modal' ? true : undefined}
        aria-label={title}
        onClick={e => e.stopPropagation()}
        className={`w-full max-w-md rounded-2xl border p-5 shadow-2xl ${
          isDark
            ? 'bg-[#121316] border-white/[0.1] text-[#EDEDEF]'
            : 'bg-white border-black/[0.1] text-[#121316]'
        }`}
      >
        <div className="flex items-start gap-3">
          <div
            className={`p-2 rounded-xl shrink-0 ${
              isOfflineOrChunk
                ? 'bg-amber-500/15 text-amber-400'
                : 'bg-red-500/15 text-red-400'
            }`}
          >
            {isOfflineOrChunk ? (
              <WifiOff className="w-5 h-5" />
            ) : (
              <AlertTriangle className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold tracking-tight">{title}</h3>
            <p
              className={`mt-1.5 text-xs leading-relaxed ${
                isDark ? 'text-gray-400' : 'text-gray-600'
              }`}
            >
              {description}
            </p>
          </div>
          {onClose && variant === 'modal' && (
            <button
              type="button"
              onClick={this.handleClose}
              aria-label="닫기"
              className={`p-1 rounded-lg transition-colors cursor-pointer ${
                isDark
                  ? 'text-gray-400 hover:text-white hover:bg-white/[0.06]'
                  : 'text-gray-500 hover:text-gray-900 hover:bg-black/[0.05]'
              }`}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="mt-4 flex items-center justify-end gap-2">
          {onClose && (
            <button
              type="button"
              onClick={this.handleClose}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                isDark
                  ? 'border-white/[0.12] text-gray-300 hover:bg-white/[0.06]'
                  : 'border-black/[0.12] text-gray-700 hover:bg-black/[0.04]'
              }`}
            >
              닫기
            </button>
          )}
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>다시 시도</span>
          </button>
        </div>
      </div>
    );

    if (variant === 'modal' && typeof document !== 'undefined') {
      return createPortal(
        <div
          className="fixed inset-0 z-[9990] flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px] font-sans"
          onClick={onClose ? this.handleClose : undefined}
        >
          {onClose && <ModalEscapeListener onClose={this.handleClose} />}
          {card}
        </div>,
        document.body
      );
    }

    return (
      <div
        className={`flex-1 w-full h-full min-h-[200px] flex items-center justify-center p-6 ${
          isDark ? 'bg-[#0F1012] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'
        }`}
      >
        {card}
      </div>
    );
  }
}

export default function LazyLoadBoundary({
  children,
  label,
  isDark = true,
  variant = 'modal',
  fallback,
  onClose,
}: LazyLoadBoundaryProps) {
  const defaultFallback =
    variant === 'inline' ? (
      <div
        className={`flex-1 w-full h-full min-h-[160px] flex items-center justify-center text-xs font-medium ${
          isDark ? 'bg-[#0F1012] text-gray-400' : 'bg-[#F4F4F6] text-gray-600'
        }`}
      >
        {label} 불러오는 중...
      </div>
    ) : null;

  return (
    <LazyErrorInner
      label={label}
      isDark={isDark}
      variant={variant}
      onClose={onClose}
    >
      <Suspense fallback={fallback !== undefined ? fallback : defaultFallback}>
        {children}
      </Suspense>
    </LazyErrorInner>
  );
}
