import { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { clearUserLocalCache } from '../lib/safeStorage';

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  loading: boolean;
  sessionExpired: boolean;
  lastAuthenticatedUserId: string | null;
  accountSwitchCount: number;
  signOut: () => Promise<void>;
  clearSessionExpired: () => void;
  recheckSession: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  session: null,
  loading: true,
  sessionExpired: false,
  lastAuthenticatedUserId: null,
  accountSwitchCount: 0,
  signOut: async () => { },
  clearSessionExpired: () => { },
  recheckSession: async () => false,
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [lastAuthenticatedUserId, setLastAuthenticatedUserId] = useState<string | null>(null);
  const [accountSwitchCount, setAccountSwitchCount] = useState(0);

  const wasAuthenticatedRef = useRef(false);
  const intentionalSignOutRef = useRef(false);
  const lastAuthenticatedUserIdRef = useRef<string | null>(null);

  const applyAuthenticatedSession = useCallback((nextSession: Session) => {
    const nextUserId = nextSession.user.id;
    // SEC-01: 이전 인증 사용자와 다른 계정으로 전환·복구된 경우 워크스페이스 강제 리셋 신호 증가
    if (
      lastAuthenticatedUserIdRef.current !== null &&
      lastAuthenticatedUserIdRef.current !== nextUserId
    ) {
      setAccountSwitchCount(prev => prev + 1);
    }
    lastAuthenticatedUserIdRef.current = nextUserId;
    setLastAuthenticatedUserId(nextUserId);
    wasAuthenticatedRef.current = true;
    intentionalSignOutRef.current = false;
    setSessionExpired(false);
    setSession(nextSession);
  }, []);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, nextSession) => {
        if (nextSession?.user) {
          applyAuthenticatedSession(nextSession);
        } else {
          if (wasAuthenticatedRef.current && !intentionalSignOutRef.current) {
            setSessionExpired(true);
          } else if (intentionalSignOutRef.current) {
            wasAuthenticatedRef.current = false;
            lastAuthenticatedUserIdRef.current = null;
            setLastAuthenticatedUserId(null);
            setSessionExpired(false);
          }
          setSession(nextSession);
        }
        setLoading(false);
      }
    );

    return () => subscription.unsubscribe();
  }, [applyAuthenticatedSession]);

  const recheckSession = useCallback(async (): Promise<boolean> => {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.user) {
        applyAuthenticatedSession(data.session);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [applyAuthenticatedSession]);

  // 새 탭에서 재로그인 완료 후 원래 탭으로 돌아왔을 때 세션 자동 복구 확인
  useEffect(() => {
    if (!sessionExpired) return;

    const handleFocus = () => {
      void recheckSession();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void recheckSession();
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [sessionExpired, recheckSession]);

  const signOut = useCallback(async () => {
    intentionalSignOutRef.current = true;
    wasAuthenticatedRef.current = false;
    lastAuthenticatedUserIdRef.current = null;
    setLastAuthenticatedUserId(null);
    setSessionExpired(false);
    setSession(null);
    // SEC-02: 의도적 로그아웃 시 비민감 UI 설정을 제외한 사용자·작품 캐시 전량 정리
    clearUserLocalCache();
    try {
      await supabase.auth.signOut();
    } finally {
      // React 언마운트 클린업이 보류 중인 로컬 백업을 재기록하는 경합 차단
      if (intentionalSignOutRef.current) {
        clearUserLocalCache();
      }
    }
  }, []);

  const clearSessionExpired = useCallback(() => {
    wasAuthenticatedRef.current = false;
    lastAuthenticatedUserIdRef.current = null;
    setLastAuthenticatedUserId(null);
    setSessionExpired(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        session,
        loading,
        sessionExpired,
        lastAuthenticatedUserId,
        accountSwitchCount,
        signOut,
        clearSessionExpired,
        recheckSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);
