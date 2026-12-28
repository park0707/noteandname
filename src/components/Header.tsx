import { Link } from 'react-router-dom';
import { Sun, Moon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useAlertConfirm } from '../context/AlertConfirmContext';
import { hasUnsavedLocalDraftsForUser } from '../lib/safeStorage';

interface HeaderProps {
  themeMode: 'dark' | 'light';
  setThemeMode: (theme: 'dark' | 'light') => void;
  setViewMode: (view: 'landing' | 'app') => void;
}

export default function Header({ themeMode, setThemeMode }: HeaderProps) {
  const { user, signOut } = useAuth();
  const { showConfirm } = useAlertConfirm();

  const handleSignOutClick = async () => {
    if (user?.id && hasUnsavedLocalDraftsForUser(user.id)) {
      const confirmed = await showConfirm(
        '아직 서버에 저장되지 않은 원고가 있습니다. 그래도 로그아웃하시겠습니까?\n로그아웃 시 브라우저 임시 원고도 함께 삭제됩니다.'
      );
      if (!confirmed) return;
    }
    await signOut();
  };

  return (
    <header className={`w-full h-20 border-b sticky top-0 backdrop-blur-md z-50 transition-colors duration-300 ${themeMode === 'dark' ? 'border-white/[0.06] bg-[#08090A]/85' : 'border-black/[0.06] bg-[#F4F4F6]/85'
      }`}>
      <div className="w-full h-full px-3 md:px-8 flex justify-between items-center">
        {/* 로고 */}
        <Link to="/" className="flex items-center gap-4 cursor-pointer">
          <img src="/logo.png" alt="Novelflow Logo" className="w-15 h-15 rounded-lg" />
          <span className={`font-heading font-bold text-[30px] transition-colors duration-300 ${themeMode === 'dark'
            ? 'bg-gradient-to-r from-white to-[#A1A1AA] bg-clip-text text-transparent'
            : 'text-[#121316]'
            }`}>
            Novelflow
          </span>
        </Link>

        {/* 우측 컨트롤 */}
        <div className="flex items-center gap-4 md:gap-4">
          {/* 테마 토글 */}
          <button
            type="button"
            onClick={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
            className={`p-2 flex items-center justify-center rounded-lg cursor-pointer transition-all ${themeMode === 'dark' ? 'hover:bg-white/5 text-yellow-400' : 'hover:bg-black/5 text-slate-700'
              }`}
            title="다크/라이트 모드 전환"
            aria-label="다크/라이트 모드 전환"
          >
            {themeMode === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>

          {user ? (
            /* 로그인 상태: 워크스페이스 이동 + 로그아웃 */
            <>
              <Link
                to="/app"
                className={`text-[18px] font-semibold transition-colors ${themeMode === 'dark' ? 'text-[#A1A1AA] hover:text-[#EDEDEF]' : 'text-[#555] hover:text-black'}`}
              >
                워크스페이스
              </Link>
              <button
                onClick={() => { void handleSignOutClick(); }}
                className={`text-[18px] font-semibold transition-colors ${themeMode === 'dark' ? 'text-[#A1A1AA] hover:text-red-400' : 'text-[#555] hover:text-red-500'}`}
              >
                로그아웃
              </button>
            </>
          ) : (
            /* 비로그인 상태: 소셜 로그인 단일 진입 버튼 */
            <Link
              to="/login"
              className="btn btn-primary px-5 py-2 text-[20px] rounded-lg hover:shadow-lg transition-all cursor-pointer"
            >
              로그인
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}