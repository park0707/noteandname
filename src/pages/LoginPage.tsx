import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { isSupabaseConfigured, SUPABASE_CONFIG_ERROR_MESSAGE, supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { ArrowLeft } from 'lucide-react';

interface AuthPageProps {
  themeMode: 'dark' | 'light';
}

export default function LoginPage({ themeMode }: AuthPageProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const isDark = themeMode === 'dark';

  const [error, setError] = useState(() => {
    const hashParams =
      typeof window !== 'undefined' && window.location.hash
        ? new URLSearchParams(window.location.hash.replace(/^#/, ''))
        : null;
    const hasCallbackError = Boolean(
      searchParams.get('error_description') ||
        searchParams.get('error') ||
        hashParams?.get('error_description') ||
        hashParams?.get('error')
    );
    if (hasCallbackError) {
      return '소셜 로그인 인증이 완료되지 않았습니다. 다시 시도해 주세요.';
    }
    return '';
  });
  const [socialLoading, setSocialLoading] = useState<'google' | 'kakao' | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  // 이미 로그인된 상태거나 로그인 완료 후 자동으로 /app으로 이동
  useEffect(() => {
    if (user) navigate('/app', { replace: true });
  }, [user, navigate]);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleSocialLogin = async (provider: 'google' | 'kakao') => {
    setError('');
    if (!isSupabaseConfigured) {
      setError(SUPABASE_CONFIG_ERROR_MESSAGE);
      return;
    }

    setSocialLoading(provider);
    try {
      const queryParams: Record<string, string> = {
        prompt: 'select_account',
        ...(provider === 'google' ? { access_type: 'offline' } : {}),
      };

      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: `${window.location.origin}/app`,
          queryParams,
        },
      });

      if (oauthError) {
        const providerLabel = provider === 'google' ? '구글' : '카카오';
        setError(`${providerLabel} 로그인을 시작할 수 없습니다. 잠시 후 다시 시도해 주세요.`);
        setSocialLoading(null);
        return;
      }

      // 리다이렉트가 브라우저에 의해 차단·취소된 경우 버튼 상태 복구 안전장치
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        setSocialLoading(null);
      }, 8000);
    } catch {
      const providerLabel = provider === 'google' ? '구글' : '카카오';
      setError(`${providerLabel} 로그인 연결 중 오류가 발생했습니다. 네트워크 상태를 확인해 주세요.`);
      setSocialLoading(null);
    }
  };

  return (
    <div className={`w-full min-h-screen flex flex-col ${isDark ? 'bg-[#08090A] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'}`}>

      {/* 좌측 상단 이전으로 버튼 */}
      <div className="px-8 pt-8">
        <Link
          to="/"
          className={`inline-flex items-center gap-2 text-sm font-medium transition-colors ${isDark ? 'text-[#A1A1AA] hover:text-[#EDEDEF]' : 'text-[#55555A] hover:text-[#121316]'
            }`}
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          이전으로
        </Link>
      </div>

      {/* 중앙 정렬 소셜 로그인 영역 */}
      <div className="flex-1 flex items-center justify-center px-8 py-12">
        <div className="w-full max-w-sm">
          <h1 className={`font-heading font-bold text-2xl mb-2 ${isDark ? 'text-white' : 'text-[#121316]'}`}>
            노벨플로우 시작하기
          </h1>
          <p className={`text-sm mb-8 pb-2 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
            소셜 계정으로 간편하게 로그인하고 집필을 이어가세요.
          </p>

          {/* OAuth 에러 메시지 */}
          {error && (
            <p
              role="alert"
              className={`text-xs border px-3 py-2.5 rounded-lg mb-4 leading-relaxed ${
                isDark
                  ? 'text-red-400 bg-red-400/10 border-red-400/20'
                  : 'text-red-700 bg-red-50 border-red-200'
              }`}
            >
              {error}
            </p>
          )}

          {/* 소셜 로그인 */}
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => handleSocialLogin('google')}
              disabled={socialLoading !== null}
              className={`w-full py-3 rounded-xl text-sm font-medium flex items-center justify-center gap-3
                border transition-all duration-150 hover:opacity-80 active:scale-[0.98] cursor-pointer
                disabled:opacity-50 disabled:cursor-not-allowed
                ${isDark ? 'bg-[#121316] border-white/[0.08] text-[#EDEDEF]' : 'bg-white border-black/[0.08] text-[#121316]'}`}
            >
              {socialLoading === 'google' ? (
                <div className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
              ) : (
                <svg className="w-5 h-5" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
              )}
              구글로 계속하기
            </button>

            <button
              type="button"
              onClick={() => handleSocialLogin('kakao')}
              disabled={socialLoading !== null}
              className="w-full py-3 rounded-xl text-sm font-medium flex items-center justify-center gap-3
                bg-[#FEE500] border border-[#FEE500] cursor-pointer
                transition-all duration-150 hover:bg-[#F6DC00] active:scale-[0.98]
                disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ color: '#191919' }}
            >
              {socialLoading === 'kakao' ? (
                <div className="w-4 h-4 rounded-full border-2 border-[#191919]/40 border-t-[#191919] animate-spin" />
              ) : (
                <svg className="w-5 h-5" viewBox="0 0 512 512" aria-hidden="true">
                  <path fill="#191919" d="M256 32C132.3 32 32 112.3 32 212c0 63.1 39.5 118.6 99.4 152.2-3.8 14.2-24.5 91.2-24.5 91.2s-.2 1.7.9 2.3c1.1.7 2.4.2 2.4.2 31.5-4.4 91.9-60.3 91.9-60.3C219.4 401.8 237.4 404 256 404c123.7 0 224-80.3 224-180S379.7 32 256 32z" />
                </svg>
              )}
              카카오로 계속하기
            </button>
          </div>

          <p className={`text-center text-xs leading-relaxed mt-8 pt-2 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
            최초 소셜 로그인 시 별도 절차 없이 자동으로 가입되며, 로그인 시{' '}
            <Link
              to="/info?tab=terms"
              className={`font-semibold transition-colors underline underline-offset-2 ${
                isDark
                  ? 'text-[#7E8AF2] hover:text-[#9AA4F8]'
                  : 'text-[#434FB8] hover:text-[#35409C]'
              }`}
            >
              이용약관
            </Link>
            {' '}및{' '}
            <Link
              to="/info?tab=privacy"
              className={`font-semibold transition-colors underline underline-offset-2 ${
                isDark
                  ? 'text-[#7E8AF2] hover:text-[#9AA4F8]'
                  : 'text-[#434FB8] hover:text-[#35409C]'
              }`}
            >
              개인정보처리방침
            </Link>
            에 동의하게 됩니다.
          </p>
        </div>
      </div>
    </div>
  );
}
