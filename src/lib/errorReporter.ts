export interface BoundaryErrorContext {
  scopeLabel: string;
  componentStack?: string | null;
}

export type CustomErrorReporter = (
  error: Error,
  context: BoundaryErrorContext
) => void | Promise<void>;

type SentryBrowserModule = typeof import('@sentry/browser');

let customErrorReporter: CustomErrorReporter | null = null;
let sentryInitPromise: Promise<SentryBrowserModule | null> | null = null;

function getSanitizedRoutePath(): string {
  if (typeof window === 'undefined') return '/';
  return window.location.pathname || '/';
}

function stripSensitiveUrlParts(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl.split('?')[0]?.split('#')[0];
  }
}

/**
 * 단위 검증이나 추후 타 모니터링 도구 교체를 위한 커스텀 리포터 등록 훅.
 * 반환되는 함수를 호출하면 등록이 해제됩니다.
 */
export function registerCustomErrorReporter(
  reporter: CustomErrorReporter | null
): () => void {
  customErrorReporter = reporter;
  return () => {
    if (customErrorReporter === reporter) {
      customErrorReporter = null;
    }
  };
}

export function getConfiguredSentryDsn(): string {
  return (import.meta.env.VITE_SENTRY_DSN as string | undefined)?.trim() ?? '';
}

async function ensureSentryInitialized(dsn: string): Promise<SentryBrowserModule | null> {
  if (!sentryInitPromise) {
    sentryInitPromise = import('@sentry/browser')
      .then(Sentry => {
        Sentry.init({
          dsn,
          environment: import.meta.env.MODE,
          tracesSampleRate: 0,
          maxBreadcrumbs: 0,
          beforeSend(event) {
            // OAuth 콜백 토큰·쿼리·쿠키·헤더·브레드크럼 및 민감 사용자 정보 유출 원천 차단
            if (event.request) {
              event.request.url = stripSensitiveUrlParts(event.request.url);
              delete event.request.query_string;
              delete event.request.cookies;
              delete event.request.headers;
            }
            delete event.breadcrumbs;
            delete event.user;
            return event;
          },
        });
        return Sentry;
      })
      .catch(() => {
        sentryInitPromise = null;
        return null;
      });
  }
  return sentryInitPromise;
}

/**
 * ErrorBoundary에서 포착한 런타임 예외를 외부 에러 모니터링으로 안전 전송합니다.
 * - VITE_SENTRY_DSN 미설정 시 외부 모듈을 로드하지 않으며 기존 동작에 100% 무해합니다.
 * - 작가의 원고 본문이나 localStorage 데이터는 절대 첨부하지 않습니다.
 */
export async function reportBoundaryError(
  error: Error,
  context: BoundaryErrorContext
): Promise<void> {
  if (customErrorReporter) {
    try {
      await customErrorReporter(error, context);
    } catch {
      // 리포터 내부 오류는 복구 UI 렌더링을 방해하지 않도록 격리
    }
  }

  const dsn = getConfiguredSentryDsn();
  if (!dsn) return;

  try {
    const Sentry = await ensureSentryInitialized(dsn);
    if (!Sentry) return;

    Sentry.captureException(error, {
      tags: {
        boundaryScope: context.scopeLabel || 'App',
      },
      extra: {
        routePath: getSanitizedRoutePath(),
        componentStack: context.componentStack || undefined,
      },
    });
  } catch {
    // 네트워크 차단(AdBlock)·오프라인 등으로 인한 리포팅 실패는 앱에 영향을 주지 않음
  }
}
