import { Fragment, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, ExternalLink, Copy, Check, LogIn, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { isProjectCacheOwnedBy, safeGetItem } from '../lib/safeStorage';

interface ProtectedRouteProps {
  children: React.ReactNode;
  themeMode?: 'dark' | 'light';
}

interface StoredEpisodeLike {
  id?: string;
  title?: string;
  content?: string;
  isFolder?: boolean;
  updatedAt?: string;
}

function htmlToPlainText(html: string): string {
  if (!html) return '';
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const blocks = doc.body.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6, li, blockquote');
    if (blocks.length > 0) {
      return Array.from(blocks)
        .map(el => (el.textContent || '').replace(/\u200B/g, ''))
        .join('\n')
        .trim();
    }
    return (doc.body.textContent || '').replace(/\u200B/g, '').trim();
  } catch {
    return html.replace(/<[^>]+>/g, '').trim();
  }
}

function extractCurrentManuscriptForCopy(lastUserId: string | null): string {
  if (typeof document !== 'undefined') {
    const editors = Array.from(document.querySelectorAll<HTMLElement>('.ProseMirror'));
    const sections: string[] = [];

    editors.forEach(editorEl => {
      const text = (editorEl.innerText || editorEl.textContent || '').replace(/\u200B/g, '').trim();
      let title = '';
      let ancestor: HTMLElement | null = editorEl.parentElement;
      for (let depth = 0; depth < 8 && ancestor; depth++) {
        const titleInput = ancestor.querySelector<HTMLInputElement>('input[placeholder="제목 없음"]');
        if (titleInput) {
          title = titleInput.value.trim();
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (title || text) {
        sections.push(title ? `[${title}]\n\n${text}` : text);
      }
    });

    if (sections.length > 0) {
      return sections.join('\n\n---\n\n');
    }
  }

  // SEC-02: 집필실이 화면에 열려 있지 않은 경우 만료 직전 계정(lastUserId)의
  // 단일 최근 프로젝트 키(novelflow_last_project_id_${lastUserId})만 안전하게 조회
  if (!lastUserId) return '';

  try {
    const lastProjectId = safeGetItem(`novelflow_last_project_id_${lastUserId}`);
    if (!lastProjectId || !isProjectCacheOwnedBy(lastProjectId, lastUserId)) {
      return '';
    }

    const raw = safeGetItem(`novelflow_episodes_${lastProjectId}`);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return '';

    let latestEp: StoredEpisodeLike | null = null;
    let latestTime = -1;

    (parsed as unknown[]).forEach(item => {
      // SEC-03: null/비객체 원소 오염 시 전체 복사 중단 방지 가드
      if (!item || typeof item !== 'object' || Array.isArray(item)) return;
      const ep = item as StoredEpisodeLike;
      if (ep.isFolder) return;
      const parsedTs = typeof ep.updatedAt === 'string' ? Date.parse(ep.updatedAt) : NaN;
      const ts = Number.isNaN(parsedTs) ? 0 : parsedTs;
      if (ts >= latestTime) {
        latestTime = ts;
        latestEp = ep;
      }
    });

    if (latestEp) {
      const target = latestEp as StoredEpisodeLike;
      const title = typeof target.title === 'string' ? target.title.trim() : '';
      const body = typeof target.content === 'string' ? htmlToPlainText(target.content) : '';
      if (title || body) {
        return title ? `[${title}]\n\n${body}` : body;
      }
    }
  } catch {
    // localStorage 읽기 실패 시 빈 문자열 반환
  }

  return '';
}

export default function ProtectedRoute({ children, themeMode }: ProtectedRouteProps) {
  const {
    user,
    loading,
    sessionExpired,
    lastAuthenticatedUserId,
    accountSwitchCount,
    clearSessionExpired,
    recheckSession,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const effectiveThemeMode: 'dark' | 'light' =
    themeMode ?? (safeGetItem('novelflow_theme_mode') === 'light' ? 'light' : 'dark');
  const isDark = effectiveThemeMode === 'dark';

  const hasAuthorizedSessionRef = useRef(false);
  if (user) {
    hasAuthorizedSessionRef.current = true;
  } else if (!loading && !sessionExpired) {
    hasAuthorizedSessionRef.current = false;
  }

  const showSessionExpiredOverlay = hasAuthorizedSessionRef.current && !user && sessionExpired;

  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'empty' | 'fallback'>('idle');
  const [fallbackCopyText, setFallbackCopyText] = useState('');
  const [rechecking, setRechecking] = useState(false);
  const [recheckNotice, setRecheckNotice] = useState<string | null>(null);

  // 세션 만료 오버레이 진입 시 TipTap 0~200ms 미커밋 버퍼를 로컬 백업으로 즉시 플러시
  useEffect(() => {
    if (!showSessionExpiredOverlay) {
      setCopyState('idle');
      setFallbackCopyText('');
      setRecheckNotice(null);
      return;
    }
    window.dispatchEvent(new CustomEvent('novelflow:flush-editor-sync', { detail: { hadPending: false } }));
  }, [showSessionExpiredOverlay]);

  const handleOpenLoginNewTab = () => {
    setRecheckNotice(null);
    window.open('/login', '_blank', 'noopener,noreferrer');
  };

  const handleRecheckSession = async () => {
    setRechecking(true);
    setRecheckNotice(null);
    try {
      const restored = await recheckSession();
      if (!restored) {
        setRecheckNotice('아직 로그인 세션이 확인되지 않았습니다. 새 탭에서 로그인을 완료한 뒤 다시 눌러 주세요.');
      }
    } catch {
      setRecheckNotice('세션 확인 중 오류가 발생했습니다. 네트워크 연결을 확인해 주세요.');
    } finally {
      setRechecking(false);
    }
  };

  const handleCopyManuscript = async () => {
    window.dispatchEvent(new CustomEvent('novelflow:flush-editor-sync', { detail: { hadPending: false } }));
    const text = extractCurrentManuscriptForCopy(lastAuthenticatedUserId);
    if (!text) {
      setCopyState('empty');
      setTimeout(() => setCopyState('idle'), 2500);
      return;
    }

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        setCopyState('copied');
        setFallbackCopyText('');
        setTimeout(() => setCopyState('idle'), 2500);
        return;
      }
    } catch {
      // 클립보드 API 권한/포커스 거부 시 수동 복사 텍스트 영역 폴백
    }

    setFallbackCopyText(text);
    setCopyState('fallback');
  };

  const handleMoveToLogin = () => {
    window.dispatchEvent(new CustomEvent('novelflow:flush-editor-sync', { detail: { hadPending: false } }));
    hasAuthorizedSessionRef.current = false;
    clearSessionExpired();
    navigate('/login', { replace: true, state: { bypassUnsavedGuard: true } });
  };

  // 초기 세션 확인 중에는 판단 보류 (로딩 스피너)
  if (loading && !hasAuthorizedSessionRef.current) {
    return (
      <div
        className={`w-full min-h-screen flex items-center justify-center ${
          isDark ? 'bg-[#08090A]' : 'bg-white'
        }`}
      >
        <div className="w-8 h-8 rounded-full border-2 border-[#5E6AD2] border-t-transparent animate-spin" />
      </div>
    );
  }

  // 비로그인 최초 진입 또는 의도적 로그아웃 완료 시 로그인 페이지로 리다이렉트
  if (!user && !showSessionExpiredOverlay) {
    const searchParams = new URLSearchParams(location.search);
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    const hasOAuthError = Boolean(
      searchParams.get('error') ||
        searchParams.get('error_description') ||
        hashParams.get('error') ||
        hashParams.get('error_description')
    );
    return <Navigate to={hasOAuthError ? '/login?error=oauth_failed' : '/login'} replace />;
  }

  // 정상 세션 또는 집필 중 세션 만료(언마운트 차단 + 복구 오버레이 모달)
  // SEC-01: accountSwitchCount key를 통해 타 계정 전환 시에만 하위 워크스페이스 트리 강제 리마운트 (동일 계정 복구 시 보존)
  return (
    <>
      <Fragment key={accountSwitchCount}>{children}</Fragment>
      {showSessionExpiredOverlay && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 font-sans">
          <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="session-expired-title"
            className={`relative w-full max-w-md rounded-2xl border p-6 shadow-2xl flex flex-col gap-5 ${
              isDark
                ? 'bg-[#121316] border-white/[0.1] text-[#EDEDEF] shadow-black/80'
                : 'bg-white border-black/[0.1] text-[#121316] shadow-black/15'
            }`}
          >
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h2
                  id="session-expired-title"
                  className={`font-heading font-bold text-base ${isDark ? 'text-white' : 'text-[#121316]'}`}
                >
                  세션이 만료되었습니다
                </h2>
                <p className={`mt-1.5 text-xs leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                  현재 작성 중인 원고는 화면과 브라우저 로컬 저장소에 안전하게 보관되어 있습니다.
                  새 탭에서 다시 로그인하면 이 화면으로 돌아와 작업을 그대로 이어갈 수 있습니다.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={handleOpenLoginNewTab}
                className="w-full py-2.5 px-4 rounded-xl bg-[#5E6AD2] hover:bg-[#7480E2] text-white text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <ExternalLink className="w-4 h-4 shrink-0" />
                <span>새 탭에서 다시 로그인하기</span>
              </button>

              <button
                type="button"
                onClick={() => { void handleCopyManuscript(); }}
                className={`w-full py-2.5 px-4 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-2 cursor-pointer ${
                  isDark
                    ? 'border-white/[0.1] bg-white/[0.03] text-[#EDEDEF] hover:bg-white/[0.07]'
                    : 'border-black/[0.1] bg-black/[0.02] text-[#121316] hover:bg-black/[0.05]'
                }`}
              >
                {copyState === 'copied' ? (
                  <>
                    <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="text-emerald-400">현재 원고가 클립보드에 복사되었습니다</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 shrink-0" />
                    <span>현재 작성 중인 원고 클립보드 복사</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleMoveToLogin}
                className={`w-full py-2.5 px-4 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-2 cursor-pointer ${
                  isDark
                    ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.04] hover:text-white'
                    : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
                }`}
              >
                <LogIn className="w-4 h-4 shrink-0" />
                <span>로그인 페이지로 이동</span>
              </button>
            </div>

            {copyState === 'empty' && (
              <p className="text-[11px] text-amber-400 text-center">
                복사할 원고 본문이 없습니다.
              </p>
            )}

            {copyState === 'fallback' && fallbackCopyText && (
              <div className="flex flex-col gap-1.5">
                <p className={`text-[11px] ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>
                  자동 클립보드 복사가 제한되어 아래 영역을 표시합니다. 전체 선택 후 직접 복사해 주세요.
                </p>
                <textarea
                  readOnly
                  value={fallbackCopyText}
                  onFocus={e => e.currentTarget.select()}
                  rows={5}
                  className={`w-full rounded-xl border p-2.5 text-xs font-mono resize-none outline-none ${
                    isDark
                      ? 'bg-[#08090A] border-white/[0.1] text-[#EDEDEF]'
                      : 'bg-[#F4F4F6] border-black/[0.1] text-[#121316]'
                  }`}
                />
              </div>
            )}

            {recheckNotice && (
              <p className={`text-[11px] leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                {recheckNotice}
              </p>
            )}

            <div className={`pt-3 border-t flex items-center justify-between gap-2 ${
              isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'
            }`}>
              <span className={`text-[11px] ${isDark ? 'text-[#71717A]' : 'text-[#71717A]'}`}>
                새 탭 로그인 완료 후 자동 복구됩니다.
              </span>
              <button
                type="button"
                disabled={rechecking}
                onClick={() => { void handleRecheckSession(); }}
                className={`inline-flex items-center gap-1.5 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                  isDark ? 'text-[#7480E2] hover:text-white' : 'text-[#5E6AD2] hover:text-[#312E81]'
                }`}
              >
                <RefreshCw className={`w-3 h-3 ${rechecking ? 'animate-spin' : ''}`} />
                <span>로그인 상태 확인</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
