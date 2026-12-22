import { createContext, useContext, useEffect, useState, lazy, Suspense } from 'react';
import {
  createBrowserRouter,
  RouterProvider,
  Outlet,
  Navigate,
  useNavigate,
} from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { AlertConfirmProvider } from './context/AlertConfirmContext';
import { safeGetItem, safeSetItem } from './lib/safeStorage';
import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';

import Header from './components/Header';
import Hero from './components/Hero';
import Features from './components/Features';
import Footer from './components/Footer';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const SignupPage = lazy(() => import('./pages/SignupPage'));
const WorkspacePage = lazy(() => import('./pages/WorkspacePage'));
const InfoPage = lazy(() => import('./pages/InfoPage'));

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

function SignupRoute() {
  const { themeMode } = useThemeMode();
  return <SignupPage themeMode={themeMode} />;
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
    children: [
      { path: '/', element: <LandingRoute /> },
      { path: '/login', element: <LoginRoute /> },
      { path: '/signup', element: <SignupRoute /> },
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

  return (
    <div className={`w-full min-h-screen font-sans selection:bg-[#5E6AD2]/30 selection:text-white transition-colors duration-300 ${themeMode === 'dark' ? 'bg-[#08090A] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'
      }`}>
      <ThemeContext.Provider value={{ themeMode, setThemeMode }}>
        <AuthProvider>
          <AlertConfirmProvider>
            <ErrorBoundary scopeLabel="서비스" isDark={themeMode === 'dark'} showHomeButton>
              <RouterProvider router={router} />
            </ErrorBoundary>
          </AlertConfirmProvider>
        </AuthProvider>
      </ThemeContext.Provider>
    </div>
  );
}
