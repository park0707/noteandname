import { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  loading: boolean;
  sessionExpired: boolean;
  signOut: () => Promise<void>;
  clearSessionExpired: () => void;
  recheckSession: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  session: null,
  loading: true,
  sessionExpired: false,
  signOut: async () => { },
  clearSessionExpired: () => { },
  recheckSession: async () => false,
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);

  const wasAuthenticatedRef = useRef(false);
  const intentionalSignOutRef = useRef(false);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, nextSession) => {
        if (nextSession?.user) {
          wasAuthenticatedRef.current = true;
          intentionalSignOutRef.current = false;
          setSessionExpired(false);
        } else if (wasAuthenticatedRef.current && !intentionalSignOutRef.current) {
          setSessionExpired(true);
        } else if (intentionalSignOutRef.current) {
          wasAuthenticatedRef.current = false;
          setSessionExpired(false);
        }
        setSession(nextSession);
        setLoading(false);
      }
    );

    return () => subscription.unsubscribe();
  }, []);

  const recheckSession = useCallback(async (): Promise<boolean> => {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.user) {
        wasAuthenticatedRef.current = true;
        intentionalSignOutRef.current = false;
        setSession(data.session);
        setSessionExpired(false);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, []);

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
    setSessionExpired(false);
    setSession(null);
    await supabase.auth.signOut();
  }, []);

  const clearSessionExpired = useCallback(() => {
    wasAuthenticatedRef.current = false;
    setSessionExpired(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        session,
        loading,
        sessionExpired,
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
