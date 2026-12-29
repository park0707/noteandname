import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, Home, WifiOff } from 'lucide-react';
import { reportBoundaryError } from '../lib/errorReporter';
import { isChunkLoadError, resetFailedLazyModules } from '../lib/lazyWithRetry';

interface ErrorBoundaryProps {
  children: ReactNode;
  scopeLabel?: string;
  isDark?: boolean;
  onReset?: () => void;
  showHomeButton?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  isOfflineOrChunk: boolean;
  errorMessage: string;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, isOfflineOrChunk: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      isOfflineOrChunk: isChunkLoadError(error),
      errorMessage: error?.message || '알 수 없는 화면 오류가 발생했습니다.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const scopeLabel = this.props.scopeLabel || 'App';
    console.error(`[ErrorBoundary:${scopeLabel}]`, error, info.componentStack);
    if (!isChunkLoadError(error)) {
      void reportBoundaryError(error, {
        scopeLabel,
        componentStack: info.componentStack ?? null,
      });
    }
  }

  private handleReset = () => {
    resetFailedLazyModules();
    this.setState({ hasError: false, isOfflineOrChunk: false, errorMessage: '' });
    this.props.onReset?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  private handleGoHome = () => {
    window.location.assign('/');
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isDark = this.props.isDark ?? true;
    const scopeLabel = this.props.scopeLabel || '화면';

    return (
      <div
        role="alert"
        className={`flex-1 w-full h-full min-h-[240px] flex items-center justify-center p-6 ${
          isDark ? 'bg-[#08090A] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'
        }`}
      >
        <div
          className={`w-full max-w-md rounded-2xl border p-6 shadow-xl ${
            isDark
              ? 'bg-[#121316] border-white/[0.08]'
              : 'bg-white border-black/[0.08]'
          }`}
        >
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 shrink-0">
              {this.state.isOfflineOrChunk ? (
                <WifiOff className="w-5 h-5" />
              ) : (
                <AlertTriangle className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-bold tracking-tight">
                {this.state.isOfflineOrChunk
                  ? `${scopeLabel} 모듈을 불러올 수 없습니다`
                  : `${scopeLabel} 표시 중 일시적인 오류가 발생했습니다`}
              </h2>
              <p
                className={`mt-1.5 text-xs leading-relaxed ${
                  isDark ? 'text-gray-400' : 'text-gray-600'
                }`}
              >
                {this.state.isOfflineOrChunk
                  ? '네트워크 연결이 끊겨 있거나 일시적으로 불안정합니다. 작성 중인 원고는 자동 백업되어 있으며, 연결 확인 후 다시 시도해 주세요.'
                  : '작업 중인 원고는 자동 백업되어 있으며, 아래 버튼으로 화면을 복구할 수 있습니다.'}
              </p>
              {!this.state.isOfflineOrChunk && this.state.errorMessage && (
                <p
                  className={`mt-2 px-2.5 py-1.5 rounded-lg text-[11px] font-mono break-all ${
                    isDark
                      ? 'bg-white/[0.04] text-gray-400 border border-white/[0.06]'
                      : 'bg-black/[0.04] text-gray-600 border border-black/[0.06]'
                  }`}
                >
                  {this.state.errorMessage}
                </p>
              )}
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            {this.props.showHomeButton && (
              <button
                type="button"
                onClick={this.handleGoHome}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  isDark
                    ? 'border-white/[0.1] text-gray-300 hover:bg-white/[0.06]'
                    : 'border-black/[0.1] text-gray-700 hover:bg-black/[0.04]'
                }`}
              >
                <Home className="w-3.5 h-3.5" />
                <span>홈으로</span>
              </button>
            )}
            <button
              type="button"
              onClick={this.handleReset}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                isDark
                  ? 'border-white/[0.1] text-gray-200 hover:bg-white/[0.06]'
                  : 'border-black/[0.1] text-gray-800 hover:bg-black/[0.04]'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>다시 시도</span>
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors"
            >
              <span>새로고침</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
