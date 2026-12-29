import { createContext, useContext, useEffect, useState, Suspense } from 'react';
import {
  createBrowserRouter,
  RouterProvider,
  Outlet,
  Navigate,
  useNavigate,
  useRouteError,
} from 'react-router-dom';
import { AlertTriangle, Home, RefreshCw, WifiOff } from 'lucide-react';
import { AuthProvider } from './context/AuthContext';
import { AlertConfirmProvider } from './context/AlertConfirmContext';
import { safeGetItem, safeSetItem } from './lib/safeStorage';
import { isChunkLoadError, lazyWithRetry } from './lib/lazyWithRetry';
import { reportBoundaryError } from './lib/errorReporter';
import {
  isSupabaseConfigured,
  missingSupabaseEnvKeys,
  SUPABASE_CONFIG_ERROR_MESSAGE,
} from './lib/supabase';
import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';

import Header from './components/Header';
import Hero from './components/Hero';
import Features from './components/Features';
import Footer from './components/Footer';

const LoginPage = lazyWithRetry(() => import('./pages/LoginPage'));
const WorkspacePage = lazyWithRetry(() => import('./pages/WorkspacePage'));
const InfoPage = lazyWithRetry(() => import('./pages/InfoPage'));

interface ThemeContextValue {
  themeMode: 'dark' | 'light';
  setThemeMode: (m: 'dark' | 'light') => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  themeMode: 'dark',
  setThemeMode: () => { },
});

function useThemeMode() {
  return useContext(ThemeContext);
}

function RouteLoadingFallback({ isDark }: { isDark: boolean }) {
  return (
    <div
      className={`w-full min-h-screen flex items-center justify-center text-xs font-medium ${
        isDark ? 'bg-[#08090A] text-gray-400' : 'bg-[#F4F4F6] text-gray-600'
      }`}
    >
      화면을 불러오는 중...
    </div>
  );
}

function RootLayout() {
  const { themeMode } = useThemeMode();
  return (
    <Suspense fallback={<RouteLoadingFallback isDark={themeMode === 'dark'} />}>
      <Outlet />
    </Suspense>
  );
}

// React Router v7 Data Router 기본 개발자 에러 화면(Hey developer) 영구 대체
function RouteErrorFallback() {
  const error = useRouteError();
  const { themeMode } = useThemeMode();
  const isDark = themeMode === 'dark';
  const offlineOrChunk = isChunkLoadError(error);

  useEffect(() => {
    console.error('[RouteErrorFallback]', error);
    if (!offlineOrChunk) {
      const normalized =
        error instanceof Error
          ? error
          : new Error(typeof error === 'string' ? error : '알 수 없는 라우트 오류가 발생했습니다.');
      void reportBoundaryError(normalized, { scopeLabel: 'Router' });
    }
  }, [error, offlineOrChunk]);

  return (
    <div
      role="alert"
      className={`w-full min-h-screen font-sans flex items-center justify-center p-6 ${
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
            {offlineOrChunk ? (
              <WifiOff className="w-5 h-5" />
            ) : (
              <AlertTriangle className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-sm font-bold tracking-tight">
              {offlineOrChunk
                ? '네트워크 연결이 끊겨 화면을 불러올 수 없습니다'
                : '화면을 표시하는 중 일시적인 오류가 발생했습니다'}
            </h1>
            <p
              className={`mt-1.5 text-xs leading-relaxed ${
                isDark ? 'text-gray-400' : 'text-gray-600'
              }`}
            >
              {offlineOrChunk
                ? '작성 중인 원고는 이 브라우저에 자동 백업되어 있습니다. 인터넷 연결을 확인한 뒤 새로고침해 주세요.'
                : '작성 중인 원고는 자동 백업되어 있으며, 아래 버튼으로 화면을 복구할 수 있습니다.'}
            </p>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => window.location.assign('/')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
              isDark
                ? 'border-white/[0.1] text-gray-300 hover:bg-white/[0.06]'
                : 'border-black/[0.1] text-gray-700 hover:bg-black/[0.04]'
            }`}
          >
            <Home className="w-3.5 h-3.5" />
            <span>홈으로</span>
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>새로고침</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// 랜딩 페이지 레이아웃 (Header + Hero + Features + Footer)
function LandingRoute() {
  const { themeMode, setThemeMode } = useThemeMode();
  return (
    <div className="w-full flex flex-col items-center min-h-screen">
      <Header
        themeMode={themeMode}
        setThemeMode={setThemeMode}
        setViewMode={() => { }}
      />
      <Hero themeMode={themeMode} />
      <Features themeMode={themeMode} />
      <Footer themeMode={themeMode} />
    </div>
  );
}

// 비회원 및 비로그인 상태에서도 접근 가능한 공개 약관 페이지 레이아웃
function PublicInfoRoute() {
  const { themeMode, setThemeMode } = useThemeMode();
  const navigate = useNavigate();
  return (
    <div className="w-full flex flex-col min-h-screen">
      <Header
        themeMode={themeMode}
        setThemeMode={setThemeMode}
        setViewMode={() => { }}
      />
      <main className="flex-1 px-6 py-8">
        <InfoPage
          themeMode={themeMode}
          onClose={() => navigate('/')}
        />
      </main>
    </div>
  );
}

function LoginRoute() {
  const { themeMode } = useThemeMode();
  return <LoginPage themeMode={themeMode} />;
}

function WorkspaceRoute() {
  const { themeMode, setThemeMode } = useThemeMode();
  return (
    <ProtectedRoute themeMode={themeMode}>
      <WorkspacePage themeMode={themeMode} setThemeMode={setThemeMode} />
    </ProtectedRoute>
  );
}

// react-router-dom v7 Data Router (useBlocker 지원을 위해 모듈 레벨 단 1회 생성)
const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: <RouteErrorFallback />,
    children: [
      { path: '/', element: <LandingRoute /> },
      { path: '/login', element: <LoginRoute /> },
      { path: '/signup', element: <Navigate to="/login" replace /> },
      { path: '/info', element: <PublicInfoRoute /> },
      { path: '/app', element: <WorkspaceRoute /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

const THEME_STORAGE_KEY = 'novelflow_theme_mode';

export default function App() {
  const [themeMode, setThemeMode] = useState<'dark' | 'light'>(() => {
    const saved = safeGetItem(THEME_STORAGE_KEY);
    return saved === 'light' ? 'light' : 'dark';
  });

  useEffect(() => {
    safeSetItem(THEME_STORAGE_KEY, themeMode);
  }, [themeMode]);

  if (!isSupabaseConfigured) {
    const isDark = themeMode === 'dark';
    return (
      <div
        role="alert"
        className={`w-full min-h-screen font-sans flex items-center justify-center p-6 ${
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
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-sm font-bold tracking-tight">
                서비스 환경 설정 오류
              </h1>
              <p
                className={`mt-1.5 text-xs leading-relaxed ${
                  isDark ? 'text-gray-400' : 'text-gray-600'
                }`}
              >
                {SUPABASE_CONFIG_ERROR_MESSAGE}
              </p>
              <div
                className={`mt-3 px-3 py-2 rounded-lg text-[11px] font-mono break-all ${
                  isDark
                    ? 'bg-white/[0.04] text-amber-300 border border-white/[0.06]'
                    : 'bg-black/[0.04] text-amber-700 border border-black/[0.06]'
                }`}
              >
                누락 항목: {missingSupabaseEnvKeys.join(', ')}
              </div>
            </div>
          </div>
          <div className="mt-5 flex justify-end">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>다시 시도</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`w-full min-h-screen font-sans selection:bg-[#5E6AD2]/30 selection:text-white transition-colors duration-300 ${themeMode === 'dark' ? 'bg-[#08090A] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'
      }`}>
      <ThemeContext.Provider value={{ themeMode, setThemeMode }}>
        <AuthProvider>
          <AlertConfirmProvider themeMode={themeMode}>
            <ErrorBoundary scopeLabel="서비스" isDark={themeMode === 'dark'} showHomeButton>
              <RouterProvider router={router} />
            </ErrorBoundary>
          </AlertConfirmProvider>
        </AuthProvider>
      </ThemeContext.Provider>
    </div>
  );
}
