import { lazy, type ComponentType } from 'react';

const CHUNK_LOAD_ERROR_PATTERNS = [
  'failed to fetch dynamically imported module',
  'importing a module script failed',
  'error loading dynamically imported module',
  'loading chunk',
  'chunkloaderror',
  'dynamically imported module',
  'unable to preload css',
];

const failedModuleResetters = new Set<() => void>();

/**
 * 실패(오프라인·청크 오류)했던 lazyWithRetry 모듈의 내부 캐시만 초기화합니다.
 * 반드시 ErrorBoundary의 '다시 시도' 또는 '닫기' 시점에 호출해, 에러 전파 중 무한 Suspense 루프를 방지합니다.
 */
export function resetFailedLazyModules(): void {
  failedModuleResetters.forEach(reset => reset());
  failedModuleResetters.clear();
}

/**
 * 오프라인·배포 직후 해시 불일치 등으로 발생한 Vite/브라우저 동적 import(청크) 로드 오류인지 판별합니다.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  const message =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : '';
  const lower = message.toLowerCase();
  return CHUNK_LOAD_ERROR_PATTERNS.some(pattern => lower.includes(pattern));
}

/**
 * React.lazy는 동적 import가 한 번 실패(예: 오프라인)하면 rejected 상태를 영구 캐싱하므로,
 * 실패 시 리셋 콜백만 등록해 에러를 ErrorBoundary로 즉시 전파하고,
 * 사용자가 '다시 시도' 또는 '닫기'를 누를 때만 새 lazy 인스턴스로 교체해 새로고침 없이 복구합니다.
 */
export function lazyWithRetry<P extends object>(
  factory: () => Promise<{ default: ComponentType<P> }>
): ComponentType<P> {
  const load = (): Promise<{ default: ComponentType<P> }> =>
    factory().catch(err => {
      failedModuleResetters.add(() => {
        LazyComponent = lazy(load);
      });
      throw err;
    });

  let LazyComponent = lazy(load);

  function RetryableLazy(props: P) {
    return <LazyComponent {...props} />;
  }

  return RetryableLazy;
}
