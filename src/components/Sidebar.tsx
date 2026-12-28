import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
const SettingsModal = lazy(() => import('./SettingsModal'));
import {
  LayoutDashboard,
  Sparkles,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronLeft,
  Compass,
  FileText,
  Archive,
  Settings
} from 'lucide-react';

interface Project {
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
}

interface SidebarProps {
  themeMode: 'dark' | 'light';
  setThemeMode?: (mode: 'dark' | 'light') => void;
  activeFeature: string;
  onFeatureSelect: (feature: string) => void;
  selectedProject: Project | null;
  onBackToProjects: () => void;
  onOpenProjectSettings?: () => void;
  onBeforeSignOut?: () => Promise<boolean>;
  onBeforeNavigateHome?: () => Promise<boolean>;
  targetWordCount?: number;
  onTargetWordCountChange?: (nextCount: number) => void;
  activeEpisodeCount?: number;
}

export default function Sidebar({
  themeMode,
  setThemeMode,
  activeFeature,
  onFeatureSelect,
  selectedProject,
  onBackToProjects,
  onOpenProjectSettings,
  onBeforeSignOut,
  onBeforeNavigateHome,
  targetWordCount,
  onTargetWordCountChange,
  activeEpisodeCount
}: SidebarProps) {
  const navigate = useNavigate();
  const isNavigatingHomeRef = useRef(false);
  const isDark = themeMode === 'dark';
  const [collapsed, setCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [showSettings, setShowSettings] = useState(false);
  const wasMobileViewportRef = useRef(
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    const handleResize = () => {
      const isMobile = window.innerWidth < 768;
      if (isMobile && !wasMobileViewportRef.current) {
        setCollapsed(true);
      }
      wasMobileViewportRef.current = isMobile;
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const navItems = [
    ...(!selectedProject ? [{ id: 'projects', icon: LayoutDashboard, label: '내 프로젝트' }] : []),
    { id: 'editor', icon: FileText, label: '집필실', badge: selectedProject ? undefined : '선택 필요' },
    { id: 'archive', icon: Archive, label: '아카이브', badge: selectedProject ? undefined : '선택 필요' },
    { id: 'naming', icon: Sparkles, label: 'AI 작명 엔진', badge: selectedProject ? undefined : '선택 필요' },
    { id: 'relations', icon: Network, label: '캐릭터 관계 캔버스', badge: selectedProject ? undefined : '선택 필요' },
    ...(selectedProject ? [{ id: 'worldmap', icon: Compass, label: '세계관 지도' }] : []),
  ];

  return (
    <aside
      className={`h-screen supports-[height:100dvh]:h-[100dvh] flex flex-col shrink-0 border-r transition-all duration-300 ${
        collapsed ? 'w-16' : 'w-60'
      } ${isDark ? 'bg-[#0D0E11] border-white/[0.06]' : 'bg-white border-black/[0.06]'}`}
    >
      {/* 상단: 로고 + 접기 버튼 */}
      <div className={`flex items-center border-b border-inherit shrink-0 ${
        collapsed ? 'flex-col gap-2 px-2 py-3' : 'justify-between px-4 py-4'
      }`}>
        {/* 로고 */}
        <button
          type="button"
          onClick={() => {
            if (isNavigatingHomeRef.current) return;
            void (async () => {
              isNavigatingHomeRef.current = true;
              try {
                if (onBeforeNavigateHome) {
                  const canLeave = await onBeforeNavigateHome();
                  if (!canLeave) return;
                }
                navigate('/', { state: { bypassUnsavedGuard: true } });
              } finally {
                isNavigatingHomeRef.current = false;
              }
            })();
          }}
          className="flex items-center gap-2 shrink-0 cursor-pointer text-left"
        >
          <img
            src="/logo.png"
            alt="Novelflow Logo"
            className="w-8 h-8 rounded-lg shrink-0 object-cover"
          />
          {!collapsed && (
            <span className={`font-heading font-bold text-base whitespace-nowrap ${
              isDark ? 'text-white' : 'text-[#121316]'
            }`}>
              Novelflow
            </span>
          )}
        </button>

        {/* 접기/펼치기 버튼 */}
        <button
          onClick={() => setCollapsed(c => !c)}
          title={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
          className={`flex items-center justify-center rounded-lg transition-all duration-150 shrink-0 ${
            collapsed ? 'w-8 h-8' : 'w-7 h-7'
          } ${isDark
            ? 'text-[#3A3D50] hover:bg-white/[0.06] hover:text-[#A1A1AA]'
            : 'text-[#C5C5CC] hover:bg-black/[0.05] hover:text-[#55555A]'
          }`}
        >
          {collapsed ? (
            <PanelLeftOpen className="w-4 h-4" />
          ) : (
            <PanelLeftClose className="w-4 h-4" />
          )}
        </button>
      </div>

      {/* 프로젝트 뒤로가기 및 작품 설정 버튼 */}
      {selectedProject && (
        <div className={`flex flex-col gap-1.5 shrink-0 border-b border-inherit ${collapsed ? 'px-2 py-2.5 items-center' : 'px-3 py-2.5'}`}>
          {collapsed ? (
            <>
              <button
                onClick={onBackToProjects}
                title="프로젝트 목록으로"
                className={`w-10 h-10 rounded-xl flex items-center justify-center border transition-all duration-150 ${
                  isDark
                    ? 'border-white/[0.06] bg-white/[0.02] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDEF] hover:border-white/[0.12]'
                    : 'border-black/[0.06] bg-black/[0.01] text-[#55555A] hover:bg-black/[0.03] hover:text-[#121316] hover:border-black/[0.12]'
                }`}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              {onOpenProjectSettings && (
                <button
                  onClick={onOpenProjectSettings}
                  title={`${selectedProject.name} — 작품 설정`}
                  className={`w-10 h-10 rounded-xl flex items-center justify-center border transition-all duration-150 ${
                    isDark
                      ? 'border-white/[0.06] bg-white/[0.02] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDEF] hover:border-white/[0.12]'
                      : 'border-black/[0.06] bg-black/[0.01] text-[#55555A] hover:bg-black/[0.03] hover:text-[#121316] hover:border-black/[0.12]'
                  }`}
                >
                  <Settings className="w-4 h-4" />
                </button>
              )}
            </>
          ) : (
            <>
              <button
                onClick={onBackToProjects}
                className={`w-full px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-all duration-150 ${
                  isDark
                    ? 'border-white/[0.06] bg-white/[0.02] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-[#EDEDEF] hover:border-white/[0.12]'
                    : 'border-black/[0.06] bg-black/[0.01] text-[#55555A] hover:bg-black/[0.03] hover:text-[#121316] hover:border-black/[0.12]'
                }`}
              >
                <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
                <span>프로젝트 목록</span>
              </button>
              <div
                className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 border ${
                  isDark ? 'border-white/[0.06] bg-white/[0.03]' : 'border-black/[0.06] bg-black/[0.02]'
                }`}
              >
                <span
                  title={selectedProject.name}
                  className={`text-xs font-bold truncate ${isDark ? 'text-white' : 'text-[#121316]'}`}
                >
                  {selectedProject.name}
                </span>
                {onOpenProjectSettings && (
                  <button
                    onClick={onOpenProjectSettings}
                    title="작품 설정"
                    className={`p-1.5 rounded-lg transition-colors shrink-0 ${
                      isDark
                        ? 'text-[#A1A1AA] hover:bg-white/[0.08] hover:text-white'
                        : 'text-[#55555A] hover:bg-black/[0.06] hover:text-[#121316]'
                    }`}
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* 네비게이션 */}
      <nav className={`flex-1 py-3 flex flex-col gap-0.5 overflow-y-auto ${
        collapsed ? 'px-2 items-center' : 'px-3'
      }`}>
        {navItems.map((item) => {
          const isActive =
            activeFeature === item.id ||
            (item.id === 'archive' && activeFeature === 'history') ||
            (item.id === 'projects' && !selectedProject && activeFeature !== 'info');
          const isDisabled = !!item.badge && !selectedProject;
          const IconComponent = item.icon;

          return (
            <button
              key={item.id}
              onClick={() => !isDisabled && onFeatureSelect(item.id)}
              disabled={isDisabled}
              title={collapsed ? item.label : undefined}
              className={`
                flex items-center rounded-lg text-sm font-medium
                transition-all duration-150
                ${collapsed ? 'w-10 h-10 justify-center px-0' : 'w-full gap-3 px-3 py-2 text-left'}
                ${isActive
                  ? isDark
                    ? 'bg-[#5E6AD2]/15 text-[#7480E2]'
                    : 'bg-[#5E6AD2]/10 text-[#5E6AD2]'
                  : isDark
                    ? 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDEF] disabled:opacity-40 disabled:cursor-not-allowed'
                    : 'text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316] disabled:opacity-40 disabled:cursor-not-allowed'
                }
              `}
            >
              <IconComponent className="w-4 h-4 shrink-0" />
              {!collapsed && (
                <>
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.badge && (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${
                      isDark ? 'bg-white/[0.06] text-[#A1A1AA]' : 'bg-black/[0.05] text-[#A1A1AA]'
                    }`}>
                      {item.badge}
                    </span>
                  )}
                </>
              )}
            </button>
          );
        })}
      </nav>

      {/* 하단 영역: 단일 설정 버튼 (화면/테마 · 집필실 환경 · 마이페이지 · 정보 통합) */}
      <div className={`border-t flex flex-col gap-0.5 py-3 ${
        collapsed ? 'px-2 items-center' : 'px-3'
      } ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`}>
        <button
          type="button"
          onClick={() => setShowSettings(true)}
          title={collapsed ? '설정' : undefined}
          aria-label="설정"
          className={`flex items-center rounded-lg text-sm font-medium transition-all duration-150 cursor-pointer
            ${collapsed ? 'w-10 h-10 justify-center' : 'w-full gap-3 px-3 py-2'}
            ${showSettings
              ? isDark ? 'bg-[#5E6AD2]/15 text-[#7480E2]' : 'bg-[#5E6AD2]/10 text-[#5E6AD2]'
              : isDark
                ? 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDEF]'
                : 'text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
            }`}
        >
          <Settings className="w-4 h-4 shrink-0" />
          {!collapsed && <span>설정</span>}
        </button>
      </div>

      {/* 중앙 통합 설정 모달 (DEF-703: 지연 로딩 분리) */}
      {showSettings && (
        <Suspense fallback={null}>
          <SettingsModal
            isOpen={showSettings}
            themeMode={themeMode}
            setThemeMode={setThemeMode}
            selectedProjectId={selectedProject?.id ?? null}
            targetWordCount={targetWordCount}
            onTargetWordCountChange={onTargetWordCountChange}
            activeEpisodeCount={activeEpisodeCount}
            onClose={() => setShowSettings(false)}
            onBeforeSignOut={onBeforeSignOut}
          />
        </Suspense>
      )}
    </aside>
  );
}
