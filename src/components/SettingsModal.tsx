import { useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Palette,
  SlidersHorizontal,
  BookOpen,
  User,
  Info,
  Sun,
  Moon,
} from 'lucide-react';
import { safeGetItem, safeSetItem } from '../lib/safeStorage';
import { useAuth } from '../context/AuthContext';
import {
  DEFAULT_EPISODE_NAMING_CONFIG,
  DEFAULT_EPISODE_TITLE_FALLBACK,
  EPISODE_NAMING_CHANGED_EVENT,
  EPISODE_NAMING_TEMPLATE_PRESETS,
  MAX_EPISODE_START_NUMBER,
  MAX_EPISODE_TEMPLATE_LENGTH,
  MIN_EPISODE_START_NUMBER,
  fetchUserEpisodeNamingConfig,
  formatEpisodeTitleFromTemplate,
  getEffectiveStartNumber,
  readCachedEpisodeNamingConfig,
  saveUserEpisodeNamingConfig,
  withUpdatedStartNumber,
  type EpisodeNamingChangedDetail,
  type EpisodeNamingConfig,
  type EpisodeNumberingMode,
} from '../lib/episodeNaming';
import type { Project } from './workspace/types';
import { MyPageContent } from './MyPageModal';
import LazyLoadBoundary from './LazyLoadBoundary';
import { lazyWithRetry } from '../lib/lazyWithRetry';

const InfoPage = lazyWithRetry(() => import('../pages/InfoPage'));

export type SettingsTabId = 'appearance' | 'editor' | 'project' | 'account' | 'info';

export interface EditorPrefChangeDetail {
  key:
    | 'lineHeight'
    | 'editorWidth'
    | 'typewriterMode'
    | 'charTooltipEnabled'
    | 'spellcheckEnabled';
  value: string | boolean;
  projectId?: string | null;
}

export interface SettingsModalProps {
  isOpen: boolean;
  themeMode: 'dark' | 'light';
  setThemeMode?: (mode: 'dark' | 'light') => void;
  selectedProject?: Project | null;
  selectedProjectId?: string | null;
  onUpdateProjectDetails?: (newName: string, newDescription: string) => Promise<void>;
  targetWordCount?: number;
  onTargetWordCountChange?: (nextCount: number) => void;
  activeEpisodeCount?: number;
  onClose: () => void;
  onBeforeSignOut?: () => Promise<boolean>;
  initialTab?: SettingsTabId;
}

function formatProjectMetaDate(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

const TARGET_WORD_COUNT_PRESETS = [3000, 5000, 10000];
const MIN_TARGET_WORD_COUNT = 500;
const MAX_TARGET_WORD_COUNT = 100000;

const LINE_HEIGHT_OPTIONS = [
  { value: '1.2', label: '1.2 (좁게)' },
  { value: '1.5', label: '1.5' },
  { value: '1.8', label: '1.8 (표준)' },
  { value: '2.0', label: '2.0' },
  { value: '2.5', label: '2.5 (넓게)' },
];

const EDITOR_WIDTH_OPTIONS: Array<{ value: 'narrow' | 'normal' | 'wide'; label: string }> = [
  { value: 'narrow', label: '좁게' },
  { value: 'normal', label: '보통' },
  { value: 'wide', label: '넓게' },
];

const SHORTCUT_ITEMS = [
  { keys: 'Ctrl+S / Cmd+S', label: '원고 즉시 저장' },
  { keys: 'Ctrl+F / Cmd+F', label: '찾기' },
  { keys: 'Ctrl+H / Cmd+H', label: '찾기 및 바꾸기' },
  { keys: 'Ctrl+Z / Ctrl+Y', label: '실행 취소 / 다시 실행' },
  { keys: 'Ctrl+B / I / U', label: '굵게 / 기울임 / 밑줄' },
];

function emitEditorPrefChange(detail: EditorPrefChangeDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('novelflow:editor-prefs-changed', { detail }));
}

export default function SettingsModal({
  isOpen,
  themeMode,
  setThemeMode,
  selectedProject = null,
  selectedProjectId = null,
  onUpdateProjectDetails,
  targetWordCount = 5000,
  onTargetWordCountChange,
  activeEpisodeCount = 0,
  onClose,
  onBeforeSignOut,
  initialTab = 'appearance',
}: SettingsModalProps) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const resolvedProjectId = selectedProject?.id ?? selectedProjectId ?? null;
  const isDark = themeMode === 'dark';
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);

  // 작품 설정 상태 (#3 통합)
  const [projectNameDraft, setProjectNameDraft] = useState<string>(selectedProject?.name ?? '');
  const [projectDescDraft, setProjectDescDraft] = useState<string>(selectedProject?.description ?? '');
  const [projectSaveStatus, setProjectSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [projectSaveError, setProjectSaveError] = useState<string>('');

  // 집필실 환경 설정 (실제 localStorage 키와 1:1 연동)
  const [lineHeight, setLineHeight] = useState<string>(
    () => safeGetItem('novelflow_editor_lineheight') || '1.8'
  );
  const [editorWidth, setEditorWidth] = useState<'narrow' | 'normal' | 'wide'>(() => {
    const saved = safeGetItem('novelflow_editor_width');
    return saved === 'narrow' || saved === 'wide' ? saved : 'normal';
  });
  const [typewriterMode, setTypewriterMode] = useState<boolean>(
    () => safeGetItem('novelflow_editor_typewritermode') === 'true'
  );
  const [spellcheckEnabled, setSpellcheckEnabled] = useState<boolean>(
    () => safeGetItem('novelflow_editor_spellcheck') === 'true'
  );
  const [charTooltipEnabled, setCharTooltipEnabled] = useState<boolean>(() => {
    if (!resolvedProjectId) return true;
    const saved = safeGetItem(`novelflow_char_tooltip_enabled_${resolvedProjectId}`);
    return saved === null ? true : saved === 'true';
  });
  const [targetWordCountDraft, setTargetWordCountDraft] = useState<string>(
    String(targetWordCount)
  );
  const [episodeNamingConfig, setEpisodeNamingConfig] = useState<EpisodeNamingConfig>(() =>
    readCachedEpisodeNamingConfig(userId)
  );
  const [episodeTemplateDraft, setEpisodeTemplateDraft] = useState<string>(
    () => readCachedEpisodeNamingConfig(userId).template
  );
  const [episodeStartNumDraft, setEpisodeStartNumDraft] = useState<string>(() =>
    String(getEffectiveStartNumber(readCachedEpisodeNamingConfig(userId), resolvedProjectId))
  );
  const [namingSyncStatus, setNamingSyncStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  // 모달이 열릴 때마다 최신 저장소 값 재동기화 (targetWordCount 변경 시 활성 탭 초기화 방지)
  useEffect(() => {
    if (!isOpen) return;
    let isCancelled = false;
    setActiveTab(initialTab);
    setProjectNameDraft(selectedProject?.name ?? '');
    setProjectDescDraft(selectedProject?.description ?? '');
    setProjectSaveStatus('idle');
    setProjectSaveError('');
    setLineHeight(safeGetItem('novelflow_editor_lineheight') || '1.8');
    const savedWidth = safeGetItem('novelflow_editor_width');
    setEditorWidth(savedWidth === 'narrow' || savedWidth === 'wide' ? savedWidth : 'normal');
    setTypewriterMode(safeGetItem('novelflow_editor_typewritermode') === 'true');
    setSpellcheckEnabled(safeGetItem('novelflow_editor_spellcheck') === 'true');
    if (resolvedProjectId) {
      const savedTooltip = safeGetItem(`novelflow_char_tooltip_enabled_${resolvedProjectId}`);
      setCharTooltipEnabled(savedTooltip === null ? true : savedTooltip === 'true');
    }

    const cachedNaming = readCachedEpisodeNamingConfig(userId);
    setEpisodeNamingConfig(cachedNaming);
    setEpisodeTemplateDraft(cachedNaming.template);
    setEpisodeStartNumDraft(String(getEffectiveStartNumber(cachedNaming, resolvedProjectId)));
    setNamingSyncStatus('idle');

    if (userId) {
      void fetchUserEpisodeNamingConfig(userId).then(fresh => {
        if (isCancelled) return;
        setEpisodeNamingConfig(fresh);
        setEpisodeTemplateDraft(fresh.template);
        setEpisodeStartNumDraft(String(getEffectiveStartNumber(fresh, resolvedProjectId)));
      });
    }

    return () => {
      isCancelled = true;
    };
  }, [isOpen, initialTab, resolvedProjectId, selectedProject?.name, selectedProject?.description, userId]);

  // 외부에서 시작 번호가 자동 증가하거나 다른 컴포넌트가 변경했을 때 실시간 동기화
  useEffect(() => {
    if (!isOpen) return;
    const handleExternalNamingChange = (event: Event) => {
      const detail = (event as CustomEvent<EpisodeNamingChangedDetail>).detail;
      if (!detail || detail.userId !== userId) return;
      setEpisodeNamingConfig(detail.config);
      setEpisodeTemplateDraft(detail.config.template);
      setEpisodeStartNumDraft(String(getEffectiveStartNumber(detail.config, resolvedProjectId)));
    };
    window.addEventListener(EPISODE_NAMING_CHANGED_EVENT, handleExternalNamingChange);
    return () => {
      window.removeEventListener(EPISODE_NAMING_CHANGED_EVENT, handleExternalNamingChange);
    };
  }, [isOpen, userId, resolvedProjectId]);

  useEffect(() => {
    if (!isOpen) return;
    setTargetWordCountDraft(String(targetWordCount));
  }, [isOpen, targetWordCount]);

  // ESC 닫기 (한글 IME 조합 중 및 alertdialog 노출 중 차단)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      if (document.querySelector('[role="alertdialog"]')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  const navTabs: Array<{
    id: SettingsTabId;
    label: string;
    icon: typeof Palette;
  }> = [
    ...(selectedProject && onUpdateProjectDetails
      ? [{ id: 'project' as SettingsTabId, label: '작품 설정', icon: BookOpen }]
      : []),
    { id: 'appearance', label: '일반 / 화면', icon: Palette },
    { id: 'editor', label: '집필실 환경', icon: SlidersHorizontal },
    { id: 'account', label: '마이페이지', icon: User },
    { id: 'info', label: '정보', icon: Info },
  ];

  const handleProjectDetailsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onUpdateProjectDetails) return;
    const trimmedName = projectNameDraft.trim();
    if (!trimmedName) {
      setProjectSaveError('작품 이름을 입력해 주세요.');
      return;
    }
    setProjectSaveError('');
    setProjectSaveStatus('saving');
    try {
      await onUpdateProjectDetails(trimmedName, projectDescDraft.trim());
      setProjectSaveStatus('saved');
    } catch {
      setProjectSaveStatus('error');
    }
  };

  const handleLineHeightChange = (next: string) => {
    setLineHeight(next);
    safeSetItem('novelflow_editor_lineheight', next);
    emitEditorPrefChange({ key: 'lineHeight', value: next });
  };

  const handleEditorWidthChange = (next: 'narrow' | 'normal' | 'wide') => {
    setEditorWidth(next);
    safeSetItem('novelflow_editor_width', next);
    emitEditorPrefChange({ key: 'editorWidth', value: next });
  };

  const handleTypewriterChange = (next: boolean) => {
    setTypewriterMode(next);
    safeSetItem('novelflow_editor_typewritermode', String(next));
    emitEditorPrefChange({ key: 'typewriterMode', value: next });
  };

  const handleSpellcheckChange = (next: boolean) => {
    setSpellcheckEnabled(next);
    safeSetItem('novelflow_editor_spellcheck', String(next));
    emitEditorPrefChange({ key: 'spellcheckEnabled', value: next });
  };

  const handleCharTooltipChange = (next: boolean) => {
    if (!resolvedProjectId) return;
    setCharTooltipEnabled(next);
    safeSetItem(`novelflow_char_tooltip_enabled_${resolvedProjectId}`, String(next));
    emitEditorPrefChange({
      key: 'charTooltipEnabled',
      value: next,
      projectId: resolvedProjectId,
    });
  };

  const commitTargetWordCount = (rawValue?: string) => {
    if (!onTargetWordCountChange) return;
    const source = rawValue !== undefined ? rawValue : targetWordCountDraft;
    const parsed = parseInt(source.replace(/,/g, '').trim(), 10);
    if (!Number.isFinite(parsed)) {
      setTargetWordCountDraft(String(targetWordCount));
      return;
    }
    const clamped = Math.min(MAX_TARGET_WORD_COUNT, Math.max(MIN_TARGET_WORD_COUNT, parsed));
    setTargetWordCountDraft(String(clamped));
    if (clamped !== targetWordCount) {
      onTargetWordCountChange(clamped);
    }
  };

  const persistEpisodeNaming = (nextConfig: EpisodeNamingConfig) => {
    setEpisodeNamingConfig(nextConfig);
    setEpisodeTemplateDraft(nextConfig.template);
    setEpisodeStartNumDraft(String(getEffectiveStartNumber(nextConfig, resolvedProjectId)));
    setNamingSyncStatus('saving');
    void saveUserEpisodeNamingConfig(userId, nextConfig).then(result => {
      setNamingSyncStatus(result.ok ? 'saved' : 'error');
    });
  };

  const handleEpisodeNamingEnabledChange = (enabled: boolean) => {
    persistEpisodeNaming({
      ...episodeNamingConfig,
      enabled,
    });
  };

  const handleEpisodeNumberingModeChange = (numberingMode: EpisodeNumberingMode) => {
    persistEpisodeNaming({
      ...episodeNamingConfig,
      numberingMode,
    });
  };

  const commitEpisodeStartNumber = (rawValue?: string) => {
    const currentEffective = getEffectiveStartNumber(episodeNamingConfig, resolvedProjectId);
    const source = rawValue !== undefined ? rawValue : episodeStartNumDraft;
    const parsed = parseInt(source.replace(/,/g, '').trim(), 10);
    if (!Number.isFinite(parsed)) {
      setEpisodeStartNumDraft(String(currentEffective));
      return;
    }
    const clamped = Math.min(
      MAX_EPISODE_START_NUMBER,
      Math.max(MIN_EPISODE_START_NUMBER, Math.floor(parsed))
    );
    setEpisodeStartNumDraft(String(clamped));
    if (clamped !== currentEffective) {
      persistEpisodeNaming(
        withUpdatedStartNumber(episodeNamingConfig, clamped, resolvedProjectId)
      );
    }
  };

  const commitEpisodeTemplate = (rawValue?: string) => {
    const source = rawValue !== undefined ? rawValue : episodeTemplateDraft;
    const trimmedCheck = source.trim();
    const nextTemplate =
      trimmedCheck.length > 0
        ? source.slice(0, MAX_EPISODE_TEMPLATE_LENGTH)
        : DEFAULT_EPISODE_NAMING_CONFIG.template;
    setEpisodeTemplateDraft(nextTemplate);
    if (nextTemplate !== episodeNamingConfig.template) {
      persistEpisodeNaming({
        ...episodeNamingConfig,
        template: nextTemplate,
      });
    }
  };

  const previewNextNumber = (() => {
    if (episodeNamingConfig.numberingMode === 'start') {
      const parsed = parseInt(episodeStartNumDraft.replace(/,/g, '').trim(), 10);
      if (Number.isFinite(parsed)) {
        return Math.min(
          MAX_EPISODE_START_NUMBER,
          Math.max(MIN_EPISODE_START_NUMBER, Math.floor(parsed))
        );
      }
      return getEffectiveStartNumber(episodeNamingConfig, resolvedProjectId);
    }
    return Math.max(0, activeEpisodeCount) + 1;
  })();

  const episodeTitlePreview = episodeNamingConfig.enabled
    ? formatEpisodeTitleFromTemplate(episodeTemplateDraft, previewNextNumber)
    : DEFAULT_EPISODE_TITLE_FALLBACK;

  return createPortal(
    <div className="fixed inset-0 z-[9990] flex items-center justify-center p-4 font-sans">
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-sm"
        onClick={onClose}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="설정"
        className={`relative w-full max-w-3xl h-[min(82vh,640px)] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${
          isDark
            ? 'bg-[#0D0E11] border-white/[0.08] text-[#EDEDEF]'
            : 'bg-white border-black/[0.08] text-[#121316]'
        }`}
      >
        {/* 헤더 */}
        <div
          className={`flex items-center justify-between px-6 py-4 border-b shrink-0 ${
            isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'
          }`}
        >
          <h2 className="font-heading font-bold text-base">설정</h2>
          <button
            type="button"
            onClick={onClose}
            title="닫기"
            aria-label="닫기"
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              isDark
                ? 'text-[#A1A1AA] hover:bg-white/[0.06] hover:text-white'
                : 'text-[#55555A] hover:bg-black/[0.05] hover:text-[#121316]'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 본문: 좌측 카테고리 + 우측 콘텐츠 */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          <nav
            aria-label="설정 카테고리"
            className={`flex md:flex-col gap-1 p-3 shrink-0 overflow-x-auto md:overflow-y-auto md:w-48 border-b md:border-b-0 md:border-r ${
              isDark
                ? 'border-white/[0.06] bg-white/[0.01]'
                : 'border-black/[0.06] bg-black/[0.01]'
            }`}
          >
            {navTabs.map(tab => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? isDark
                        ? 'bg-[#5E6AD2]/15 text-[#7480E2]'
                        : 'bg-[#5E6AD2]/10 text-[#5E6AD2]'
                      : isDark
                        ? 'text-[#A1A1AA] hover:bg-white/[0.04] hover:text-[#EDEDEF]'
                        : 'text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {activeTab === 'info' ? (
              <LazyLoadBoundary variant="inline" label="서비스 정보" isDark={isDark}>
                <InfoPage themeMode={themeMode} onClose={onClose} embedded />
              </LazyLoadBoundary>
            ) : (
              <div className="flex-1 overflow-y-auto p-6">
                {activeTab === 'appearance' && (
                  <div className="flex flex-col gap-6 max-w-xl">
                    {/* 화면 테마 */}
                    <section className="flex flex-col gap-3">
                      <div>
                        <h3 className="text-sm font-bold">화면 테마</h3>
                        <p className={`text-xs mt-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                          워크스페이스와 집필실 전체에 즉시 적용되며 이 브라우저에 자동 저장됩니다.
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => setThemeMode?.('dark')}
                          disabled={!setThemeMode}
                          aria-pressed={isDark}
                          className={`p-4 rounded-xl border flex items-center gap-3 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                            isDark
                              ? 'border-[#5E6AD2] bg-[#5E6AD2]/10 text-white'
                              : 'border-black/[0.08] bg-black/[0.01] text-[#55555A] hover:bg-black/[0.03]'
                          }`}
                        >
                          <Moon className="w-4 h-4 shrink-0" />
                          <div className="text-left">
                            <p className="text-xs font-bold">다크 모드</p>
                            <p className={`text-[11px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                              야간 집중 집필용
                            </p>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setThemeMode?.('light')}
                          disabled={!setThemeMode}
                          aria-pressed={!isDark}
                          className={`p-4 rounded-xl border flex items-center gap-3 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                            !isDark
                              ? 'border-[#5E6AD2] bg-[#5E6AD2]/10 text-[#121316]'
                              : 'border-white/[0.08] bg-white/[0.02] text-[#A1A1AA] hover:bg-white/[0.05]'
                          }`}
                        >
                          <Sun className="w-4 h-4 shrink-0" />
                          <div className="text-left">
                            <p className="text-xs font-bold">라이트 모드</p>
                            <p className={`text-[11px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                              주간 밝은 종이 느낌
                            </p>
                          </div>
                        </button>
                      </div>
                    </section>

                    {/* 단축키 빠른 안내 */}
                    <section
                      className={`pt-5 border-t flex flex-col gap-3 ${
                        isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'
                      }`}
                    >
                      <h3 className="text-sm font-bold">집필실 단축키 안내</h3>
                      <div
                        className={`rounded-xl border divide-y ${
                          isDark
                            ? 'border-white/[0.06] divide-white/[0.05] bg-white/[0.01]'
                            : 'border-black/[0.06] divide-black/[0.05] bg-black/[0.01]'
                        }`}
                      >
                        {SHORTCUT_ITEMS.map(item => (
                          <div
                            key={item.keys}
                            className="flex items-center justify-between px-4 py-2.5 text-xs"
                          >
                            <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>
                              {item.label}
                            </span>
                            <kbd
                              className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                                isDark
                                  ? 'bg-white/[0.04] border-white/[0.08] text-[#EDEDEF]'
                                  : 'bg-white border-black/[0.1] text-[#121316]'
                              }`}
                            >
                              {item.keys}
                            </kbd>
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>
                )}

                {activeTab === 'editor' && (
                  <div className="flex flex-col gap-5 max-w-xl">
                    <div>
                      <h3 className="text-sm font-bold">집필실 기본 환경</h3>
                      <p className={`text-xs mt-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        변경 사항은 열려 있는 집필실에 즉시 반영됩니다.
                      </p>
                    </div>

                    {/* 본문 줄간격 */}
                    <div
                      className={`p-4 rounded-xl border flex items-center justify-between gap-4 ${
                        isDark
                          ? 'border-white/[0.06] bg-white/[0.02]'
                          : 'border-black/[0.06] bg-black/[0.02]'
                      }`}
                    >
                      <div>
                        <p className="text-xs font-bold">본문 줄간격</p>
                        <p className={`text-[11px] mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                          에디터 본문 행간 배율
                        </p>
                      </div>
                      <select
                        value={lineHeight}
                        onChange={e => handleLineHeightChange(e.target.value)}
                        aria-label="본문 줄간격"
                        className={`px-3 py-1.5 rounded-lg text-xs border outline-none cursor-pointer ${
                          isDark
                            ? 'bg-[#161719] border-white/[0.1] text-white'
                            : 'bg-white border-black/[0.1] text-[#121316]'
                        }`}
                      >
                        {LINE_HEIGHT_OPTIONS.map(opt => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* 원고 편집 폭 */}
                    <div
                      className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        isDark
                          ? 'border-white/[0.06] bg-white/[0.02]'
                          : 'border-black/[0.06] bg-black/[0.02]'
                      }`}
                    >
                      <div>
                        <p className="text-xs font-bold">원고 편집 폭</p>
                        <p className={`text-[11px] mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                          본문 종이 영역의 최대 너비
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {EDITOR_WIDTH_OPTIONS.map(opt => {
                          const selected = editorWidth === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => handleEditorWidthChange(opt.value)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                                  : isDark
                                    ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                                    : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 타이프라이터 모드 */}
                    <label
                      className={`p-4 rounded-xl border flex items-center justify-between gap-4 cursor-pointer ${
                        isDark
                          ? 'border-white/[0.06] bg-white/[0.02]'
                          : 'border-black/[0.06] bg-black/[0.02]'
                      }`}
                    >
                      <div>
                        <p className="text-xs font-bold">타이프라이터 모드</p>
                        <p className={`text-[11px] mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                          입력 중인 줄을 화면 중앙 부근에 자동 유지
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={typewriterMode}
                        onChange={e => handleTypewriterChange(e.target.checked)}
                        className="w-4 h-4 rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2] cursor-pointer"
                      />
                    </label>

                    {/* 브라우저 맞춤법 빨간 밑줄 (#11: 기본 OFF) */}
                    <label
                      className={`p-4 rounded-xl border flex items-center justify-between gap-4 cursor-pointer ${
                        isDark
                          ? 'border-white/[0.06] bg-white/[0.02]'
                          : 'border-black/[0.06] bg-black/[0.02]'
                      }`}
                    >
                      <div>
                        <p className="text-xs font-bold">브라우저 맞춤법 밑줄 표시</p>
                        <p className={`text-[11px] mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                          고유명사·인물명에 빨간 밑줄이 거슬린다면 꺼두는 것을 권장합니다 (기본 꺼짐)
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        aria-label="브라우저 맞춤법 밑줄 표시"
                        checked={spellcheckEnabled}
                        onChange={e => handleSpellcheckChange(e.target.checked)}
                        className="w-4 h-4 rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2] cursor-pointer"
                      />
                    </label>

                    {/* 새 문서 자동 회차 제목 (모든 작품 공통 · 클라우드 동기화) */}
                    <div
                      className={`p-4 rounded-xl border flex flex-col gap-3.5 ${
                        isDark
                          ? 'border-white/[0.06] bg-white/[0.02]'
                          : 'border-black/[0.06] bg-black/[0.02]'
                      }`}
                    >
                      <label className="flex items-center justify-between gap-4 cursor-pointer">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-xs font-bold">새 문서 자동 회차 제목 (모든 작품 공통)</p>
                            {namingSyncStatus === 'saving' && (
                              <span className={`text-[10px] font-medium ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                                저장 중...
                              </span>
                            )}
                            {namingSyncStatus === 'saved' && (
                              <span className={`text-[10px] font-semibold ${isDark ? 'text-[#7E8AF2]' : 'text-[#434FB8]'}`}>
                                클라우드 저장됨
                              </span>
                            )}
                            {namingSyncStatus === 'error' && (
                              <span className={`text-[10px] font-semibold ${isDark ? 'text-red-400' : 'text-red-700'}`}>
                                로컬만 저장됨 (네트워크 확인 필요)
                              </span>
                            )}
                          </div>
                          <p className={`text-[11px] mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                            새 프로젝트 첫 문서 및 새 문서 추가 시 자동 적용 (클라우드 동기화)
                          </p>
                        </div>
                        <input
                          type="checkbox"
                          aria-label="새 문서 자동 회차 제목 사용"
                          checked={episodeNamingConfig.enabled}
                          onChange={e => handleEpisodeNamingEnabledChange(e.target.checked)}
                          className="w-4 h-4 rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2] cursor-pointer shrink-0"
                        />
                      </label>

                      {episodeNamingConfig.enabled ? (
                        <div className={`flex flex-col gap-3 pt-2 border-t ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`}>
                          {/* 번호 계산 방식 */}
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <p className="text-[11px] font-semibold">회차 번호 계산 방식</p>
                              <p className={`text-[11px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                                {episodeNamingConfig.numberingMode === 'count'
                                  ? '현재 작품의 문서 개수 + 1 기준으로 자동 부여'
                                  : '지정한 시작 숫자부터 새 문서마다 1씩 증가'}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                aria-pressed={episodeNamingConfig.numberingMode === 'count'}
                                onClick={() => handleEpisodeNumberingModeChange('count')}
                                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                                  episodeNamingConfig.numberingMode === 'count'
                                    ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                                    : isDark
                                      ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                                      : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
                                }`}
                              >
                                문서 개수 기반
                              </button>
                              <button
                                type="button"
                                aria-pressed={episodeNamingConfig.numberingMode === 'start'}
                                onClick={() => handleEpisodeNumberingModeChange('start')}
                                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                                  episodeNamingConfig.numberingMode === 'start'
                                    ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                                    : isDark
                                      ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                                      : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
                                }`}
                              >
                                지정 번호부터 시작
                              </button>
                            </div>
                          </div>

                          {/* 지정 번호부터 시작 입력 (#2: 작품별 독립 관리) */}
                          {episodeNamingConfig.numberingMode === 'start' && (
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div>
                                <p className="text-[11px] font-semibold">
                                  이 숫자부터 시작 {resolvedProjectId ? '(현재 작품 전용)' : '(기본값)'}
                                </p>
                                <p className={`text-[11px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                                  시작 번호는 작품별로 독립 관리되며 새 작품은 항상 1부터 시작합니다
                                </p>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <input
                                  type="number"
                                  min={MIN_EPISODE_START_NUMBER}
                                  max={MAX_EPISODE_START_NUMBER}
                                  step={1}
                                  aria-label="시작 회차 번호"
                                  value={episodeStartNumDraft}
                                  onChange={e => setEpisodeStartNumDraft(e.target.value)}
                                  onKeyDown={e => {
                                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitEpisodeStartNumber();
                                    }
                                  }}
                                  onBlur={() => commitEpisodeStartNumber()}
                                  className={`w-24 px-2.5 py-1.5 rounded-lg text-xs font-semibold tabular-nums border outline-none ${
                                    isDark
                                      ? 'bg-[#161719] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                                      : 'bg-white border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() => commitEpisodeStartNumber()}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors cursor-pointer"
                                >
                                  적용
                                </button>
                              </div>
                            </div>
                          )}

                          {/* 제목 형식 입력 + 프리셋 */}
                          <div className="flex flex-col gap-2">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div>
                                <p className="text-[11px] font-semibold">제목 형식 (자유 입력)</p>
                                <p className={`text-[11px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                                  문장 안에 <code className="font-mono">{'{n}'}</code>을 넣으면 회차 숫자로 치환됩니다
                                </p>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <input
                                  type="text"
                                  maxLength={MAX_EPISODE_TEMPLATE_LENGTH}
                                  aria-label="새 문서 제목 형식"
                                  placeholder="제 {n}회차"
                                  value={episodeTemplateDraft}
                                  onChange={e => setEpisodeTemplateDraft(e.target.value)}
                                  onKeyDown={e => {
                                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      commitEpisodeTemplate();
                                    }
                                  }}
                                  onBlur={() => commitEpisodeTemplate()}
                                  className={`w-44 px-2.5 py-1.5 rounded-lg text-xs font-medium border outline-none ${
                                    isDark
                                      ? 'bg-[#161719] border-white/[0.1] text-white placeholder-[#71717A] focus:border-[#5E6AD2]'
                                      : 'bg-white border-black/[0.1] text-[#121316] placeholder-[#71717A] focus:border-[#5E6AD2]'
                                  }`}
                                />
                                <button
                                  type="button"
                                  onClick={() => commitEpisodeTemplate()}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors cursor-pointer"
                                >
                                  적용
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className={`text-[11px] mr-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                                빠른 형식:
                              </span>
                              {EPISODE_NAMING_TEMPLATE_PRESETS.map(preset => {
                                const isSelected = episodeTemplateDraft === preset.template;
                                return (
                                  <button
                                    key={preset.template}
                                    type="button"
                                    aria-pressed={isSelected}
                                    onClick={() => commitEpisodeTemplate(preset.template)}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                                      isSelected
                                        ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                                        : isDark
                                          ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                                          : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
                                    }`}
                                  >
                                    {preset.label}
                                  </button>
                                );
                              })}
                            </div>

                            {!episodeTemplateDraft.includes('{n}') && (
                              <p className={`text-[11px] ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>
                                현재 형식에 <code className="font-mono">{'{n}'}</code>이 없어 번호가 자동으로 바뀌지 않습니다.
                              </p>
                            )}
                          </div>

                          {/* 실시간 미리보기 */}
                          <div
                            className={`px-3 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs ${
                              isDark
                                ? 'bg-[#161719] border-white/[0.08]'
                                : 'bg-white border-black/[0.08]'
                            }`}
                          >
                            <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>
                              다음 문서 제목 미리보기
                            </span>
                            <span className="font-bold truncate">{episodeTitlePreview}</span>
                          </div>
                        </div>
                      ) : (
                        <p className={`text-[11px] pt-2 border-t ${isDark ? 'border-white/[0.06] text-[#A1A1AA]' : 'border-black/[0.06] text-[#55555A]'}`}>
                          꺼짐 상태에서는 새 프로젝트 첫 문서와 추가 문서 모두 &apos;{DEFAULT_EPISODE_TITLE_FALLBACK}&apos;로 생성됩니다.
                        </p>
                      )}
                    </div>

                    {/* 본문 아카이브 설정 툴팁 (작품별) */}
                    {selectedProjectId && (
                      <label
                        className={`p-4 rounded-xl border flex items-center justify-between gap-4 cursor-pointer ${
                          isDark
                            ? 'border-white/[0.06] bg-white/[0.02]'
                            : 'border-black/[0.06] bg-black/[0.02]'
                        }`}
                      >
                        <div>
                          <p className="text-xs font-bold">본문 설정 툴팁 (현재 작품)</p>
                          <p className={`text-[11px] mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                            원고 내 등록된 인물·장소·스킬·아이템 호버 미리보기
                          </p>
                        </div>
                        <input
                          type="checkbox"
                          checked={charTooltipEnabled}
                          onChange={e => handleCharTooltipChange(e.target.checked)}
                          className="w-4 h-4 rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2] cursor-pointer"
                        />
                      </label>
                    )}

                    {/* 회차 목표 글자 수 (작품별) */}
                    {selectedProjectId && onTargetWordCountChange && (
                      <div
                        className={`p-4 rounded-xl border flex flex-col gap-3 ${
                          isDark
                            ? 'border-white/[0.06] bg-white/[0.02]'
                            : 'border-black/[0.06] bg-black/[0.02]'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div>
                            <p className="text-xs font-bold">회차 목표 글자 수 (현재 작품)</p>
                            <p className={`text-[11px] mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                              자수 통계 달성도 기준 (500 ~ 100,000자 · 클라우드 자동 동기화)
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <input
                              type="number"
                              min={MIN_TARGET_WORD_COUNT}
                              max={MAX_TARGET_WORD_COUNT}
                              step={500}
                              aria-label="회차 목표 글자 수"
                              value={targetWordCountDraft}
                              onChange={e => setTargetWordCountDraft(e.target.value)}
                              onKeyDown={e => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitTargetWordCount();
                                }
                              }}
                              onBlur={() => commitTargetWordCount()}
                              className={`w-28 px-2.5 py-1.5 rounded-lg text-xs font-semibold tabular-nums border outline-none ${
                                isDark
                                  ? 'bg-[#161719] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                                  : 'bg-white border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
                              }`}
                            />
                            <button
                              type="button"
                              onClick={() => commitTargetWordCount()}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors cursor-pointer"
                            >
                              적용
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`text-[11px] mr-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                            빠른 설정:
                          </span>
                          {TARGET_WORD_COUNT_PRESETS.map(preset => {
                            const isSelected = targetWordCount === preset;
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => commitTargetWordCount(String(preset))}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                                  isSelected
                                    ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                                    : isDark
                                      ? 'border-white/[0.08] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                                      : 'border-black/[0.08] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
                                }`}
                              >
                                {preset.toLocaleString()}자
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <p className={`text-[11px] leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                      자동 버전 스냅샷 주기 및 글자 수 조건은 작품별로 관리되며, 집필실 상단 툴바의{' '}
                      <span className="font-semibold">버전 스냅샷 → 자동 저장 설정</span>에서 변경할 수 있습니다.
                    </p>
                  </div>
                )}

                {activeTab === 'project' && selectedProject && onUpdateProjectDetails && (
                  <form onSubmit={handleProjectDetailsSubmit} className="flex flex-col gap-5 max-w-xl">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold">작품 설정</h3>
                        {projectSaveStatus === 'saved' && (
                          <span className={`text-[11px] font-semibold ${isDark ? 'text-[#7E8AF2]' : 'text-[#434FB8]'}`}>
                            저장 완료
                          </span>
                        )}
                      </div>
                      <p className={`text-xs mt-1 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        현재 작업 중인 작품의 기본 정보를 수정합니다.
                      </p>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label className={`text-xs font-semibold ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        작품 이름 <span className="text-red-400">*</span>
                      </label>
                      <input
                        type="text"
                        value={projectNameDraft}
                        onChange={e => {
                          setProjectNameDraft(e.target.value);
                          if (projectSaveStatus === 'saved') setProjectSaveStatus('idle');
                        }}
                        placeholder="작품 이름을 입력하세요"
                        maxLength={50}
                        className={`w-full px-3.5 py-2.5 rounded-xl text-sm outline-none transition-all border ${
                          isDark
                            ? 'bg-[#161719] border-white/[0.1] text-[#EDEDEF] placeholder-[#3A3D50] focus:border-[#5E6AD2]'
                            : 'bg-white border-black/[0.1] text-[#121316] placeholder-[#C5C5CC] focus:border-[#5E6AD2]'
                        }`}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label className={`text-xs font-semibold ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        작품 설명 <span className={`font-normal ${isDark ? 'text-[#3A3D50]' : 'text-[#C5C5CC]'}`}>(선택)</span>
                      </label>
                      <textarea
                        value={projectDescDraft}
                        onChange={e => {
                          setProjectDescDraft(e.target.value);
                          if (projectSaveStatus === 'saved') setProjectSaveStatus('idle');
                        }}
                        placeholder="작품에 대한 설명을 입력하세요"
                        rows={3}
                        maxLength={200}
                        className={`w-full px-3.5 py-2.5 rounded-xl text-sm outline-none transition-all border resize-none ${
                          isDark
                            ? 'bg-[#161719] border-white/[0.1] text-[#EDEDEF] placeholder-[#3A3D50] focus:border-[#5E6AD2]'
                            : 'bg-white border-black/[0.1] text-[#121316] placeholder-[#C5C5CC] focus:border-[#5E6AD2]'
                        }`}
                      />
                    </div>

                    <div
                      className={`p-4 rounded-xl border flex flex-col gap-2.5 text-xs ${
                        isDark ? 'bg-white/[0.02] border-white/[0.06]' : 'bg-black/[0.02] border-black/[0.06]'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>집필 회차</span>
                        <span className="font-semibold">{activeEpisodeCount.toLocaleString()}화</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>생성 일자</span>
                        <span className="font-semibold">{formatProjectMetaDate(selectedProject.created_at)}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>마지막 수정</span>
                        <span className="font-semibold">{formatProjectMetaDate(selectedProject.updated_at)}</span>
                      </div>
                    </div>

                    {projectSaveError && (
                      <p className="text-xs text-red-400 bg-red-400/10 border border-red-400/20 px-3 py-2 rounded-lg">
                        {projectSaveError}
                      </p>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={projectSaveStatus === 'saving'}
                        className="px-5 py-2.5 rounded-xl bg-[#5E6AD2] hover:bg-[#7480E2] text-white text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                      >
                        {projectSaveStatus === 'saving' ? '저장 중...' : '작품 정보 저장'}
                      </button>
                    </div>
                  </form>
                )}

                {activeTab === 'account' && (
                  <div className="max-w-md">
                    <MyPageContent
                      themeMode={themeMode}
                      onBeforeSignOut={onBeforeSignOut}
                      onAfterSignOut={onClose}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
