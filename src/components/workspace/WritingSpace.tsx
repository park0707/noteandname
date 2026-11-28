import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { FileText } from 'lucide-react';
import type {
  Project,
  Episode,
  Node,
  Snapshot,
  Foreshadowing,
  ArchiveItem,
  CharacterHistoryLog,
  ProjectChronologyConfig,
  IgnoredConsistencyRule,
  ConsistencyIssue,
  IgnoreReasonTag,
} from './types';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { useAlertConfirm } from '../../context/AlertConfirmContext';

// Import custom hooks
import { useEpisodes } from '../../hooks/useEpisodes';
import { useEditorFormat } from '../../hooks/useEditorFormat';
import {
  useCharacterEntityHighlights,
  extractMatchTokens,
  isValidKoreanTokenBoundary,
} from '../../hooks/useCharacterEntityHighlights';
import { useConsistencyHighlights } from '../../hooks/useConsistencyHighlights';

// Import modular subcomponents
import EpisodeSidebar from './writingspace/EpisodeSidebar';
import EditorToolbar from './writingspace/EditorToolbar';
import FindReplaceBar from './writingspace/FindReplaceBar';
import DiffViewPane from './writingspace/DiffViewPane';
import MainEditorCanvas from './writingspace/MainEditorCanvas';
import CharacterInlineHoverCard from './writingspace/CharacterInlineHoverCard';
import CharacterStatusExtractModal from './writingspace/Modals/CharacterStatusExtractModal';
import type { ApprovedCharacterChangeDraft } from './writingspace/Modals/CharacterStatusExtractModal';
import SettingConsistencyModal from './writingspace/Modals/SettingConsistencyModal';
import TrashModal from './writingspace/Modals/TrashModal';
import SnapshotHistoryModal from './writingspace/Modals/SnapshotHistoryModal';
import SnapshotInputModal from './writingspace/Modals/SnapshotInputModal';
import AutoSaveModal from './writingspace/Modals/AutoSaveModal';
import {
  extractCharacterStatusChanges,
  validateExtractionPreconditions,
  getRemainingExtractCooldownSec,
} from '../../services/characterHistoryAiService';
import type { CharacterExtractionResult } from '../../services/characterHistoryAiService';
import {
  runTier2ConsistencyCheck,
  loadCachedTier2ConsistencyIssues,
  computeConsistencyContentHash,
  saveTier2ConsistencyCache,
  getRemainingConsistencyCooldownSec,
} from '../../services/settingConsistencyService';
import type { Tier2ConsistencyCheckResult } from '../../services/settingConsistencyService';
import {
  runLocalConsistencyValidation,
  filterIgnoredConsistencyIssues,
  stripHtmlForValidation,
} from '../../utils/localConsistencyValidator';

// Import shared editor utilities
import { formatSnapshotTimestamp } from './writingspace/editorUtils';
import { getOrderedDocumentList } from './utils';

interface WritingSpaceProps {
  selectedProject: Project;
  setSelectedProject: (p: Project | null) => void;
  setActiveFeature: (feat: string) => void;
  episodes: Episode[];
  setEpisodes: Dispatch<SetStateAction<Episode[]>>;
  selectedEpisodeId: string | null;
  setSelectedEpisodeId: (id: string | null) => void;
  editorSaveStatus: 'saved' | 'saving';
  relationNodes: Node[];
  isDark: boolean;
  targetWordCount?: number;
  foreshadowings?: Foreshadowing[];
  setForeshadowings?: Dispatch<SetStateAction<Foreshadowing[]>>;
  archiveItems?: ArchiveItem[];
  setArchiveItems?: Dispatch<SetStateAction<ArchiveItem[]>>;
  characterHistoryLogs?: CharacterHistoryLog[];
  setCharacterHistoryLogs?: Dispatch<SetStateAction<CharacterHistoryLog[]>>;
  chronologyConfig?: ProjectChronologyConfig;
  onChronologyConfigChange?: (config: ProjectChronologyConfig) => void;
  ignoredConsistencyRules?: IgnoredConsistencyRule[];
  setIgnoredConsistencyRules?: Dispatch<SetStateAction<IgnoredConsistencyRule[]>>;
  onOpenCharacterTimeline?: (characterId: string) => void;
}

export default function WritingSpace(props: WritingSpaceProps) {
  const {
    selectedProject,
    episodes,
    setEpisodes,
    selectedEpisodeId,
    setSelectedEpisodeId,
    editorSaveStatus,
    isDark,
    targetWordCount = 3000,
    foreshadowings,
    setForeshadowings,
    archiveItems = [],
    setArchiveItems,
    characterHistoryLogs = [],
    setCharacterHistoryLogs,
    chronologyConfig,
    onChronologyConfigChange,
    ignoredConsistencyRules = [],
    setIgnoredConsistencyRules,
    onOpenCharacterTimeline,
  } = props;

  const { user } = useAuth();
  const { showAlert } = useAlertConfirm();

  const activeEpisode = episodes.find(ep => ep.id === selectedEpisodeId) || null;
  const orderedDocs = getOrderedDocumentList(episodes);
  const foundDocIdx = selectedEpisodeId ? orderedDocs.findIndex(ep => ep.id === selectedEpisodeId) : -1;
  const activeEpisodeIndex = foundDocIdx >= 0 ? foundDocIdx + 1 : 1;

  // 1. 에피소드 및 휴지통 커스텀 훅
  const {
    expandedFolderIds,
    setExpandedFolderIds,
    contextMenuId,
    setContextMenuId,
    renamingId,
    setRenamingId,
    renamingValue,
    setRenamingValue,
    trashEpisodes,
    showTrashModal,
    setShowTrashModal,
    handleAddNewItem,
    handleTitleChange,
    handleMoveToTrash,
    handleSidebarRestoreEpisode,
    handleSidebarPermanentlyDeleteEpisode
  } = useEpisodes(selectedProject, episodes, setEpisodes, selectedEpisodeId, setSelectedEpisodeId);

  // 2. 에디터 서식 및 스타일 커스텀 훅
  const {
    editorFontSize,
    setEditorFontSize,
    editorFontFamily,
    recentFontIds,
    showFontDropdown,
    setShowFontDropdown,
    showStatsDropdown,
    setShowStatsDropdown,
    showColorPicker,
    setShowColorPicker,
    colorPickerPos,
    setColorPickerPos,
    showBgColorPicker,
    setShowBgColorPicker,
    bgColorPickerPos,
    setBgColorPickerPos,
    typewriterMode,
    setTypewriterMode,
    lineHeight,
    setLineHeight,
    editorWidth,
    editorThemeOverride,
    editorRef,
    saveSelection,
    restoreSelection,
    execFormat,
    allFonts,
    groupedFonts,
    handleFontUpload,
    undo,
    redo,
    getSelectionFontState,
    getSelectionSizeState
  } = useEditorFormat();

  // 에디터 테마는 에디터 전용 오버라이드가 있으면 적용, 없으면(system) 메인 화면의 다크/라이트 모드에서 파생
  const editorTheme: 'dark' | 'light' | 'sepia' | 'gray' =
    editorThemeOverride === 'system' ? (isDark ? 'dark' : 'light') : editorThemeOverride;

  // Local editor configurations & layout states
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [innerSidebarCollapsed, setInnerSidebarCollapsed] = useState(false);
  const [characterTooltipEnabled, setCharacterTooltipEnabled] = useState<boolean>(() => {
    if (!selectedProject.id) return true;
    const saved = localStorage.getItem(`novelflow_char_tooltip_enabled_${selectedProject.id}`);
    return saved === null ? true : saved === 'true';
  });

  const handleToggleCharacterTooltip = useCallback(
    (nextVal: boolean) => {
      setCharacterTooltipEnabled(nextVal);
      if (selectedProject.id) {
        localStorage.setItem(`novelflow_char_tooltip_enabled_${selectedProject.id}`, String(nextVal));
      }
    },
    [selectedProject.id]
  );

  const handleUpdateEpisodeChronology = useCallback(
    (storyYear: number | null, storyTimeLabel: string) => {
      if (!selectedEpisodeId) return;
      setEpisodes(prev =>
        prev.map(ep =>
          ep.id === selectedEpisodeId
            ? {
                ...ep,
                storyYear,
                storyTimeLabel,
                updatedAt: new Date().toISOString(),
              }
            : ep
        )
      );
    },
    [selectedEpisodeId, setEpisodes]
  );

  const handleUpdateCalendarEraName = useCallback(
    (nextEraName: string) => {
      if (!onChronologyConfigChange) return;
      onChronologyConfigChange({
        calendarEraName: nextEraName.trim(),
        baseStartYear: chronologyConfig?.baseStartYear ?? null,
        ageCountMode: chronologyConfig?.ageCountMode ?? 'standard',
      });
    },
    [chronologyConfig, onChronologyConfigChange]
  );

  const [showFindReplace, setShowFindReplace] = useState(false);
  const [isReplaceMode, setIsReplaceMode] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [totalSearchMatches, setTotalSearchMatches] = useState(0);

  const [historySnapshots, setHistorySnapshots] = useState<Snapshot[]>([]);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [lastSnapshotWordCount, setLastSnapshotWordCount] = useState(0);
  const loadedEpisodeIdRef = useRef<string | null>(null);

  // 간편 스냅샷 이름/메모 입력 모달 상태
  const [showSnapshotInputModal, setShowSnapshotInputModal] = useState(false);
  const [snapshotInputName, setSnapshotInputName] = useState('');
  const [snapshotInputMemo, setSnapshotInputMemo] = useState('');

  // 자동 스냅샷 설정 상태 및 참조 변수
  const [autoSaveWordsEnabled, setAutoSaveWordsEnabled] = useState(true);
  const [autoSaveWordsThreshold, setAutoSaveWordsThreshold] = useState(1000);
  const [autoSaveTimeEnabled, setAutoSaveTimeEnabled] = useState(false);
  const [autoSaveTimeInterval, setAutoSaveTimeInterval] = useState(15); // in minutes
  const [showAutoSaveModal, setShowAutoSaveModal] = useState(false);

  const [tempWordsEnabled, setTempWordsEnabled] = useState(true);
  const [tempWordsThreshold, setTempWordsThreshold] = useState(1000);
  const [tempTimeEnabled, setTempTimeEnabled] = useState(false);
  const [tempTimeInterval, setTempTimeInterval] = useState(15);

  const lastTimeSavedTimeRef = useRef<number>(Date.now());
  const lastContentChangedTimeRef = useRef<number>(Date.now());
  const lastTimeSavedContentRef = useRef<string>('');
  const lastTimeSavedEpisodeIdRef = useRef<string | null>(null);
  const typewriterRafIdRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (typewriterRafIdRef.current) {
        cancelAnimationFrame(typewriterRafIdRef.current);
      }
    };
  }, []);

  // Snapshot visual comparison states
  const [isDiffMode, setIsDiffMode] = useState(false);
  const [diffTargetSnapshot, setDiffTargetSnapshot] = useState<Snapshot | null>(null);

  // AI 캐릭터 상태 변화 감지 모달 상태
  const [showCharacterExtractModal, setShowCharacterExtractModal] = useState(false);
  const [isExtractingCharacters, setIsExtractingCharacters] = useState(false);
  const [extractErrorMessage, setExtractErrorMessage] = useState<string | null>(null);
  const [extractionResult, setExtractionResult] = useState<CharacterExtractionResult | null>(null);
  const [extractCooldownSec, setExtractCooldownSec] = useState(0);

  // 설정 오류·모순 감지(Setting Consistency Checker) 상태
  const [showConsistencyModal, setShowConsistencyModal] = useState(false);
  const [rawTier1Issues, setRawTier1Issues] = useState<ConsistencyIssue[]>([]);
  const [tier2ConsistencyResult, setTier2ConsistencyResult] =
    useState<Tier2ConsistencyCheckResult | null>(null);
  const [isCheckingConsistency, setIsCheckingConsistency] = useState(false);
  const [consistencyErrorMessage, setConsistencyErrorMessage] = useState<string | null>(null);
  const [consistencyCooldownSec, setConsistencyCooldownSec] = useState(0);
  const [fallbackIgnoredRules, setFallbackIgnoredRules] = useState<IgnoredConsistencyRule[]>([]);
  const [compositionEndTick, setCompositionEndTick] = useState(0);
  const isConsistencyComposingRef = useRef<boolean>(false);
  const locateQuoteTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (locateQuoteTimerRef.current !== null) {
        window.clearTimeout(locateQuoteTimerRef.current);
      }
    };
  }, []);

  const effectiveIgnoredRules = setIgnoredConsistencyRules
    ? ignoredConsistencyRules
    : fallbackIgnoredRules;
  const updateIgnoredRules = setIgnoredConsistencyRules || setFallbackIgnoredRules;

  const { highlightAndScrollToQuote } = useConsistencyHighlights({
    editorRef,
    activeEpisodeId: selectedEpisodeId,
    isDiffMode,
  });

  const {
    hoveredState: hoveredCharacterState,
    effectiveStoryYear,
    isInheritedStoryYear,
    dismissTooltipImmediately,
    handleCardMouseEnter,
    handleCardMouseLeave,
  } = useCharacterEntityHighlights({
    editorRef,
    enabled: characterTooltipEnabled && !isDiffMode && Boolean(activeEpisode),
    activeEpisodeId: selectedEpisodeId,
    activeEpisodeContent: activeEpisode?.content || '',
    activeEpisodeIndex,
    orderedEpisodes: orderedDocs,
    archiveItems,
    characterHistoryLogs,
    chronologyConfig,
  });

  // 한글 IME 조합 중 Tier 1 스캔 지연 보호 가드 (Diff 모드 복귀 시 재바인딩 + 조합 완료 시 즉시 재평가 트리거)
  useEffect(() => {
    if (isDiffMode) return;
    const editorEl = editorRef.current;
    if (!editorEl) return;

    const onCompStart = () => {
      isConsistencyComposingRef.current = true;
    };
    const onCompEnd = () => {
      isConsistencyComposingRef.current = false;
      setCompositionEndTick(prev => prev + 1);
    };
    const onBlur = () => {
      isConsistencyComposingRef.current = false;
    };

    editorEl.addEventListener('compositionstart', onCompStart);
    editorEl.addEventListener('compositionend', onCompEnd);
    editorEl.addEventListener('blur', onBlur);
    return () => {
      isConsistencyComposingRef.current = false;
      editorEl.removeEventListener('compositionstart', onCompStart);
      editorEl.removeEventListener('compositionend', onCompEnd);
      editorEl.removeEventListener('blur', onBlur);
    };
  }, [editorRef, selectedEpisodeId, isDiffMode]);

  // Tier 1 로컬 결정론적 규칙 검증 (비용 0원, 비조합 600ms 디바운스) + 로컬 캐시된 Tier 2 동기화
  useEffect(() => {
    if (!activeEpisode || !selectedEpisodeId || isDiffMode) {
      setRawTier1Issues([]);
      setTier2ConsistencyResult(null);
      return;
    }

    const timer = window.setTimeout(() => {
      if (isConsistencyComposingRef.current) return;

      const t1 = runLocalConsistencyValidation({
        activeEpisode,
        activeEpisodeIndex,
        orderedEpisodes: orderedDocs,
        archiveItems,
        characterHistoryLogs,
        chronologyConfig,
      });
      setRawTier1Issues(t1);

      const cachedT2 = loadCachedTier2ConsistencyIssues({
        episodeId: selectedEpisodeId,
        chapterOrder: activeEpisodeIndex,
        rawHtmlContent: activeEpisode.content || '',
        archiveItems,
        characterHistoryLogs,
      });
      setTier2ConsistencyResult(cachedT2);
    }, 600);

    return () => window.clearTimeout(timer);
  }, [
    activeEpisode,
    selectedEpisodeId,
    isDiffMode,
    activeEpisodeIndex,
    orderedDocs,
    archiveItems,
    characterHistoryLogs,
    chronologyConfig,
    compositionEndTick,
  ]);

  const activeTier1Issues = useMemo(
    () =>
      selectedEpisodeId
        ? filterIgnoredConsistencyIssues(rawTier1Issues, effectiveIgnoredRules, selectedEpisodeId)
        : [],
    [rawTier1Issues, effectiveIgnoredRules, selectedEpisodeId]
  );

  const activeTier2Issues = useMemo(() => {
    if (!selectedEpisodeId || !tier2ConsistencyResult) return [];
    // Tier 1에서 이미 동일 엔티티+유사 문장으로 잡힌 중복 이슈는 제외
    const tier1Fingerprints = new Set(activeTier1Issues.map(i => i.fingerprint));
    const filtered = filterIgnoredConsistencyIssues(
      tier2ConsistencyResult.issues,
      effectiveIgnoredRules,
      selectedEpisodeId
    );
    return filtered.filter(i => !tier1Fingerprints.has(i.fingerprint));
  }, [selectedEpisodeId, tier2ConsistencyResult, effectiveIgnoredRules, activeTier1Issues]);

  const consistencyWarningCount = activeTier1Issues.length + activeTier2Issues.length;
  const hasCriticalConsistencyWarning = useMemo(
    () =>
      activeTier1Issues.some(i => i.severity === 'critical') ||
      activeTier2Issues.some(i => i.severity === 'critical'),
    [activeTier1Issues, activeTier2Issues]
  );

  // 설정 오류 검사 쿨다운 타이머 동기화
  useEffect(() => {
    if (!showConsistencyModal || !selectedEpisodeId) return;
    setConsistencyCooldownSec(getRemainingConsistencyCooldownSec(selectedEpisodeId));

    const interval = window.setInterval(() => {
      setConsistencyCooldownSec(getRemainingConsistencyCooldownSec(selectedEpisodeId));
    }, 1000);

    return () => window.clearInterval(interval);
  }, [showConsistencyModal, selectedEpisodeId, tier2ConsistencyResult, consistencyErrorMessage]);

  const handleRunTier2ConsistencyCheck = useCallback(
    async (forceRefresh = false) => {
      if (!activeEpisode || !selectedEpisodeId) return;
      const liveHtml = editorRef.current?.innerHTML || activeEpisode.content || '';

      setIsCheckingConsistency(true);
      setConsistencyErrorMessage(null);

      try {
        const res = await runTier2ConsistencyCheck({
          episodeId: selectedEpisodeId,
          episodeTitle: activeEpisode.title,
          chapterOrder: activeEpisodeIndex,
          rawHtmlContent: liveHtml,
          archiveItems,
          characterHistoryLogs,
          forceRefresh,
        });
        setTier2ConsistencyResult(res);
        setConsistencyCooldownSec(getRemainingConsistencyCooldownSec(selectedEpisodeId));
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : '설정 모순 검증 중 알 수 없는 오류가 발생했습니다.';
        setConsistencyErrorMessage(msg);
        setConsistencyCooldownSec(getRemainingConsistencyCooldownSec(selectedEpisodeId));
      } finally {
        setIsCheckingConsistency(false);
      }
    },
    [
      activeEpisode,
      selectedEpisodeId,
      editorRef,
      activeEpisodeIndex,
      archiveItems,
      characterHistoryLogs,
    ]
  );

  const handleToolbarConsistencyClick = useCallback(() => {
    if (!activeEpisode || !selectedEpisodeId) return;
    dismissTooltipImmediately();

    const liveHtml = editorRef.current?.innerHTML || activeEpisode.content || '';
    const freshT1 = runLocalConsistencyValidation({
      activeEpisode,
      activeEpisodeIndex,
      orderedEpisodes: orderedDocs,
      archiveItems,
      characterHistoryLogs,
      chronologyConfig,
      rawHtmlOverride: liveHtml,
    });
    setRawTier1Issues(freshT1);
    setConsistencyErrorMessage(null);
    setShowConsistencyModal(true);

    // 캐시가 없고 분량(100자+) 및 아카이브 조건을 충족하며 쿨다운이 아니면 즉시 Tier 2 정밀 검증 구동
    const plainLen = liveHtml.replace(/<[^>]*>/g, '').replace(/\s+/g, '').length;
    if (
      !tier2ConsistencyResult &&
      plainLen >= 100 &&
      archiveItems.length > 0 &&
      getRemainingConsistencyCooldownSec(selectedEpisodeId) === 0
    ) {
      void handleRunTier2ConsistencyCheck(false);
    }
  }, [
    activeEpisode,
    selectedEpisodeId,
    dismissTooltipImmediately,
    editorRef,
    activeEpisodeIndex,
    orderedDocs,
    archiveItems,
    characterHistoryLogs,
    chronologyConfig,
    tier2ConsistencyResult,
    handleRunTier2ConsistencyCheck,
  ]);

  const handleLocateConsistencyQuote = useCallback(
    (quote: string) => {
      setShowConsistencyModal(false);
      if (locateQuoteTimerRef.current !== null) {
        window.clearTimeout(locateQuoteTimerRef.current);
      }
      locateQuoteTimerRef.current = window.setTimeout(() => {
        locateQuoteTimerRef.current = null;
        if (quote === '__FOCUS_STORY_YEAR__') {
          const yearInput = editorRef.current
            ?.closest('.editor-scroll-container')
            ?.querySelector('[data-chronology-bar="true"] input[type="number"]') as HTMLInputElement | null;
          if (yearInput) {
            yearInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
            yearInput.focus();
            yearInput.select();
          }
          return;
        }

        const found = highlightAndScrollToQuote(quote);
        if (!found) {
          showAlert('원고 수정으로 인해 해당 문장 위치를 찾을 수 없습니다.');
        }
      }, 60);
    },
    [editorRef, highlightAndScrollToQuote, showAlert]
  );

  const handleIgnoreConsistencyIssue = useCallback(
    (
      issue: ConsistencyIssue,
      scope: 'episode_once' | 'entity_rule_permanent',
      reasonTag: IgnoreReasonTag
    ) => {
      const newRule: IgnoredConsistencyRule = {
        id: crypto.randomUUID(),
        projectId: selectedProject.id,
        scope,
        episodeId: scope === 'episode_once' ? issue.episodeId : null,
        entityId: issue.entityId || null,
        ruleType: issue.ruleType,
        fingerprint: issue.fingerprint,
        reasonTag,
        memo: issue.conflictTitle,
        createdAt: new Date().toISOString(),
      };
      updateIgnoredRules(prev => [...prev, newRule]);
    },
    [selectedProject.id, updateIgnoredRules]
  );

  const handleRemoveIgnoredRule = useCallback(
    (ruleId: string) => {
      updateIgnoredRules(prev => prev.filter(r => r.id !== ruleId));
    },
    [updateIgnoredRules]
  );

  const handleResolveIssueViaArchiveUpdate = useCallback(
    (issue: ConsistencyIssue, newSummaryText: string) => {
      if (!activeEpisode || !selectedEpisodeId || !issue.entityId) return;
      const nowIso = new Date().toISOString();
      const shortTitle =
        newSummaryText.length <= 28 ? newSummaryText : `${newSummaryText.slice(0, 28).trim()}…`;

      if (setCharacterHistoryLogs) {
        const newLog: CharacterHistoryLog = {
          id: crypto.randomUUID(),
          projectId: selectedProject.id,
          characterId: issue.entityId,
          episodeId: selectedEpisodeId,
          chapterOrder: activeEpisodeIndex,
          episodeTitleSnapshot: activeEpisode.title,
          storyYear: effectiveStoryYear,
          eventTitle: shortTitle,
          description: newSummaryText,
          quoteSnippet: issue.evidenceQuote,
          source: 'manual',
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        setCharacterHistoryLogs(prev => [...prev, newLog]);
      }

      if (setArchiveItems) {
        const maxOrder = characterHistoryLogs
          .filter(l => l.characterId === issue.entityId)
          .reduce((m, l) => (l.chapterOrder > m ? l.chapterOrder : m), 0);

        if (activeEpisodeIndex >= maxOrder) {
          const nextArchiveItems = archiveItems.map(item =>
            item.id === issue.entityId
              ? {
                  ...item,
                  characterMeta: {
                    ...item.characterMeta,
                    currentSummary: newSummaryText,
                    currentStatus: undefined,
                    currentTitle: undefined,
                    currentLocation: undefined,
                    ...(issue.ruleType === 'terminal_state_active'
                      ? { lifecycleState: 'active' as const }
                      : {}),
                  },
                  updatedAt: nowIso,
                }
              : item
          );
          setArchiveItems(nextArchiveItems);

          // lifecycleState 변경으로 인해 현재 회차에 캐시된 나머지 Tier 2 카드들이 증발하지 않도록 새 해시로 캐시 동기화
          if (issue.ruleType === 'terminal_state_active' && tier2ConsistencyResult) {
            const plainText = stripHtmlForValidation(activeEpisode.content || '');
            const activeForCons = nextArchiveItems
              .filter(item =>
                extractMatchTokens(item).some(token => {
                  if (!token) return false;
                  let from = 0;
                  while (from < plainText.length) {
                    const idx = plainText.indexOf(token, from);
                    if (idx === -1) return false;
                    if (isValidKoreanTokenBoundary(plainText, idx, idx + token.length)) return true;
                    from = idx + 1;
                  }
                  return false;
                })
              )
              .slice(0, 25);

            const nextConsHash = computeConsistencyContentHash(
              plainText,
              activeForCons,
              characterHistoryLogs,
              activeEpisodeIndex
            );
            saveTier2ConsistencyCache(
              selectedEpisodeId,
              nextConsHash,
              tier2ConsistencyResult.issues,
              tier2ConsistencyResult.providerName,
              tier2ConsistencyResult.analyzedAt
            );
          }
        }
      }

      // 현재 회차 캐시된 Tier 2 카드에서도 즉시 소거되도록 일회성 해결 예외 등록
      handleIgnoreConsistencyIssue(issue, 'episode_once', 'foreshadowing');
      showAlert('변경된 설정 요약이 아카이브 연대기에 반영되어 충돌이 해결되었습니다.');
    },
    [
      activeEpisode,
      selectedEpisodeId,
      setCharacterHistoryLogs,
      selectedProject.id,
      activeEpisodeIndex,
      effectiveStoryYear,
      setArchiveItems,
      archiveItems,
      characterHistoryLogs,
      tier2ConsistencyResult,
      handleIgnoreConsistencyIssue,
      showAlert,
    ]
  );

  // AI 재분석 쿨다운 타이머 동기화
  useEffect(() => {
    if (!showCharacterExtractModal || !selectedEpisodeId) return;
    setExtractCooldownSec(getRemainingExtractCooldownSec(selectedEpisodeId));

    const interval = window.setInterval(() => {
      const rem = getRemainingExtractCooldownSec(selectedEpisodeId);
      setExtractCooldownSec(rem);
    }, 1000);

    return () => window.clearInterval(interval);
  }, [showCharacterExtractModal, selectedEpisodeId, extractionResult, extractErrorMessage]);

  const handleTriggerCharacterExtract = useCallback(
    async (forceRefresh = false) => {
      if (!activeEpisode || !selectedEpisodeId) return;

      const liveHtml = editorRef.current?.innerHTML || activeEpisode.content || '';
      const precheck = validateExtractionPreconditions(liveHtml, archiveItems);
      if (!precheck.ok) {
        showAlert(precheck.message);
        return;
      }

      dismissTooltipImmediately();
      setShowCharacterExtractModal(true);
      setIsExtractingCharacters(true);
      setExtractErrorMessage(null);

      try {
        const res = await extractCharacterStatusChanges({
          episodeId: selectedEpisodeId,
          episodeTitle: activeEpisode.title,
          chapterOrder: activeEpisodeIndex,
          rawHtmlContent: liveHtml,
          archiveItems,
          characterHistoryLogs,
          forceRefresh,
          includeConsistencyCheck: true,
        });
        setExtractionResult(res);
        if (res.consistencyIssues) {
          const latestStandaloneCache = res.isFromCache
            ? loadCachedTier2ConsistencyIssues({
                episodeId: selectedEpisodeId,
                chapterOrder: activeEpisodeIndex,
                rawHtmlContent: liveHtml,
                archiveItems,
                characterHistoryLogs,
              })
            : null;

          if (
            latestStandaloneCache &&
            new Date(latestStandaloneCache.analyzedAt).getTime() >
              new Date(res.analyzedAt).getTime()
          ) {
            setTier2ConsistencyResult(latestStandaloneCache);
          } else {
            setTier2ConsistencyResult({
              issues: res.consistencyIssues,
              providerName: res.providerName,
              isFromCache: res.isFromCache,
              contentHash: res.contentHash,
              analyzedAt: res.analyzedAt,
            });
          }
        }
        setExtractCooldownSec(getRemainingExtractCooldownSec(selectedEpisodeId));
      } catch (err) {
        const msg = err instanceof Error ? err.message : '캐릭터 상태 분석 중 알 수 없는 오류가 발생했습니다.';
        setExtractErrorMessage(msg);
        setExtractCooldownSec(getRemainingExtractCooldownSec(selectedEpisodeId));
      } finally {
        setIsExtractingCharacters(false);
      }
    },
    [
      activeEpisode,
      selectedEpisodeId,
      editorRef,
      archiveItems,
      characterHistoryLogs,
      showAlert,
      dismissTooltipImmediately,
      activeEpisodeIndex,
    ]
  );

  const handleApproveCharacterChanges = useCallback(
    (approvedDrafts: ApprovedCharacterChangeDraft[]) => {
      if (!activeEpisode || !selectedEpisodeId || approvedDrafts.length === 0) return;

      const nowIso = new Date().toISOString();

      // 엔티티별 승인 드래프트 그룹화 (단일 회차 내 복수 독립 사건 기록 보존 + 최신 상태 대표값 도출)
      const draftsByEntity: { [entityId: string]: ApprovedCharacterChangeDraft[] } = {};
      const latestMetaByEntity: { [entityId: string]: ApprovedCharacterChangeDraft } = {};

      approvedDrafts.forEach(draft => {
        if (!draftsByEntity[draft.characterId]) {
          draftsByEntity[draft.characterId] = [];
        }
        draftsByEntity[draft.characterId].push(draft);

        const prevLatest = latestMetaByEntity[draft.characterId];
        if (!prevLatest) {
          latestMetaByEntity[draft.characterId] = { ...draft };
        } else {
          latestMetaByEntity[draft.characterId] = {
            ...prevLatest,
            eventTitle: draft.eventTitle,
            narrativeSummary: draft.narrativeSummary,
            quoteSnippet: draft.quoteSnippet ?? prevLatest.quoteSnippet,
          };
        }
      });

      const approvedEntityIds = Object.keys(draftsByEntity);

      // 1. 아카이브 변천 연대기 로그 원자적 반영 (수동 기록 보존 + 회차 내 복수 AI 사건 지원 + 재승인 중복 차단)
      if (setCharacterHistoryLogs) {
        setCharacterHistoryLogs(prev => {
          const existingAiByEntity: { [entityId: string]: CharacterHistoryLog[] } = {};
          prev.forEach(l => {
            if (
              l.episodeId === selectedEpisodeId &&
              l.source === 'ai_approved' &&
              draftsByEntity[l.characterId]
            ) {
              if (!existingAiByEntity[l.characterId]) {
                existingAiByEntity[l.characterId] = [];
              }
              existingAiByEntity[l.characterId].push(l);
            }
          });

          const retained = prev.filter(
            l =>
              !(
                l.episodeId === selectedEpisodeId &&
                l.source === 'ai_approved' &&
                draftsByEntity[l.characterId]
              )
          );

          const nextAiLogs: CharacterHistoryLog[] = [];
          const baseMs = Date.now();
          let seqOffset = 0;

          approvedEntityIds.forEach(entityId => {
            const entityDrafts = draftsByEntity[entityId];
            const reusablePrevLogs = [...(existingAiByEntity[entityId] || [])].sort(
              (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
            );

            entityDrafts.forEach((draft, idx) => {
              const reusable = reusablePrevLogs[idx];
              // 단일 회차 내 복수 사건의 결정론적 시간순 정렬 보장
              const orderedCreatedIso = new Date(baseMs + seqOffset).toISOString();
              seqOffset += 1;

              nextAiLogs.push({
                id: reusable?.id || crypto.randomUUID(),
                projectId: selectedProject.id,
                characterId: draft.characterId,
                episodeId: selectedEpisodeId,
                chapterOrder: activeEpisodeIndex,
                episodeTitleSnapshot: activeEpisode.title,
                storyYear: effectiveStoryYear,
                eventTitle: draft.eventTitle,
                description: draft.narrativeSummary,
                quoteSnippet: draft.quoteSnippet,
                source: 'ai_approved',
                createdAt: orderedCreatedIso,
                updatedAt: nowIso,
              });
            });
          });

          return [...retained, ...nextAiLogs];
        });
      }

      // 2. 최신 회차 이상일 경우에만 전 카테고리 ArchiveItem.characterMeta 최신 요약·상태 동기화 (과거 회차 덮어쓰기 방지)
      if (setArchiveItems) {
        const maxOrderByEntity: { [entityId: string]: number } = {};
        characterHistoryLogs.forEach(l => {
          if (
            maxOrderByEntity[l.characterId] === undefined ||
            l.chapterOrder > maxOrderByEntity[l.characterId]
          ) {
            maxOrderByEntity[l.characterId] = l.chapterOrder;
          }
        });

        setArchiveItems(prev =>
          prev.map(item => {
            const latestDraft = latestMetaByEntity[item.id];
            if (!latestDraft) return item;

            const existingMaxOrder = maxOrderByEntity[item.id] ?? 0;
            if (activeEpisodeIndex < existingMaxOrder) {
              return item;
            }

            // 기존 연대기 로그가 0건이더라도 수동 입력된 최신 메타가 있고 이후 회차 본문에 등장한다면 과거 회차로 판별
            const hasManualCurrentMeta = Boolean(
              item.characterMeta?.currentSummary ||
                item.characterMeta?.currentStatus ||
                item.characterMeta?.currentTitle ||
                item.characterMeta?.currentLocation
            );
            if (existingMaxOrder === 0 && hasManualCurrentMeta && activeEpisodeIndex < orderedDocs.length) {
              const tokens = extractMatchTokens(item);
              const appearsInLaterEpisode = orderedDocs
                .slice(activeEpisodeIndex)
                .some(laterEp => {
                  const plain = laterEp.content.replace(/<[^>]*>/g, ' ');
                  return tokens.some(token => {
                    let from = 0;
                    while (from < plain.length) {
                      const idx = plain.indexOf(token, from);
                      if (idx === -1) return false;
                      if (isValidKoreanTokenBoundary(plain, idx, idx + token.length)) return true;
                      from = idx + 1;
                    }
                    return false;
                  });
                });

              if (appearsInLaterEpisode) {
                return item;
              }
            }

            return {
              ...item,
              characterMeta: {
                ...item.characterMeta,
                currentSummary: latestDraft.narrativeSummary,
                currentStatus: undefined,
                currentTitle: undefined,
                currentLocation: undefined,
              },
              updatedAt: nowIso,
            };
          })
        );
      }

      // 3. 에피소드 분석 완료 해시 기록
      if (extractionResult?.contentHash) {
        setEpisodes(prev =>
          prev.map(ep =>
            ep.id === selectedEpisodeId
              ? { ...ep, aiAnalyzedHash: extractionResult.contentHash }
              : ep
          )
        );
      }

      setShowCharacterExtractModal(false);
      showAlert(
        `${approvedDrafts.length}건의 서사·설정 변화 요약이 아카이브 및 변천 연대기에 반영되었습니다.`
      );
    },
    [
      activeEpisode,
      selectedEpisodeId,
      setCharacterHistoryLogs,
      activeEpisodeIndex,
      effectiveStoryYear,
      selectedProject.id,
      setArchiveItems,
      characterHistoryLogs,
      orderedDocs,
      extractionResult,
      setEpisodes,
      showAlert,
    ]
  );

  const [currentFontFamily, setCurrentFontFamily] = useState<string | 'mixed'>(editorFontFamily);
  const [currentFontSize, setCurrentFontSize] = useState<number | 'mixed'>(editorFontSize);

  useEffect(() => {
    const handleSelectionChange = () => {
      if (!editorRef.current) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!editorRef.current.contains(range.commonAncestorContainer)) return;

      const activeFont = getSelectionFontState();
      const activeSize = getSelectionSizeState();

      if (activeFont) {
        setCurrentFontFamily(activeFont);
      }
      if (activeSize) {
        setCurrentFontSize(activeSize);
      }
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, [getSelectionFontState, getSelectionSizeState, editorRef]);

  const [snapshotNameEditId, setSnapshotNameEditId] = useState<string | null>(null);
  const [snapshotNameEditValue, setSnapshotNameEditValue] = useState('');
  const [snapshotMemoEditId, setSnapshotMemoEditId] = useState<string | null>(null);
  const [snapshotMemoEditValue, setSnapshotMemoEditValue] = useState('');

  // Sync editorRef.innerHTML when selectedEpisodeId or activeEpisode.content changes
  useEffect(() => {
    if (editorRef.current && activeEpisode) {
      if (editorRef.current.innerHTML !== activeEpisode.content) {
        editorRef.current.innerHTML = activeEpisode.content || '';
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEpisodeId, activeEpisode?.content]);

  // Load and sync snapshots
  useEffect(() => {
    const loadSnapshots = async () => {
      if (!selectedEpisodeId || !activeEpisode) {
        setHistorySnapshots([]);
        setLastSnapshotWordCount(0);
        loadedEpisodeIdRef.current = selectedEpisodeId;
        return;
      }

      const snapKey = `novelflow_snapshots_${selectedProject.id}_${selectedEpisodeId}`;
      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      if (isGuest) {
        const savedSnaps = localStorage.getItem(snapKey);
        if (savedSnaps) {
          try {
            const parsed: Snapshot[] = JSON.parse(savedSnaps);
            const filtered = parsed.filter(s => {
              if (!s.createdAt) return true; // Keep legacy snapshots
              return new Date(s.createdAt) >= thirtyDaysAgo;
            });
            setHistorySnapshots(filtered);
            if (filtered.length !== parsed.length) {
              localStorage.setItem(snapKey, JSON.stringify(filtered));
            }
          } catch (e) {
            console.error(e);
          }
        } else {
          setHistorySnapshots([]);
        }
        const cleanText = activeEpisode.content.replace(/<[^>]*>/g, '');
        setLastSnapshotWordCount(cleanText.length);
        loadedEpisodeIdRef.current = selectedEpisodeId;
        return;
      }

      // Supabase에서 가져오기
      try {
        const { data, error } = await supabase
          .from('episode_versions')
          .select('*')
          .eq('episode_id', selectedEpisodeId)
          .order('created_at', { ascending: false });

        if (error) throw error;

        if (data) {
          const dbSnaps: Snapshot[] = data.map(d => ({
            id: d.id,
            timestamp: formatSnapshotTimestamp(new Date(d.created_at)),
            name: d.name || '스냅샷',
            memo: d.memo || '',
            content: d.content || '',
            charCount: d.char_count || 0,
            type: 'manual',
            createdAt: d.created_at,
            isBookmarked: !!d.is_bookmarked
          }));

          const filtered = dbSnaps.filter(s => {
            if (!s.createdAt) return true;
            return new Date(s.createdAt) >= thirtyDaysAgo;
          });

          setHistorySnapshots(filtered);
          localStorage.setItem(snapKey, JSON.stringify(filtered));

          // Background cleanup: Delete versions older than 30 days from database for this episode
          const cleanupDateString = thirtyDaysAgo.toISOString();
          (async () => {
            try {
              await supabase
                .from('episode_versions')
                .delete()
                .eq('episode_id', selectedEpisodeId)
                .lt('created_at', cleanupDateString);
            } catch (err) {
              console.error('Failed to clean up old snapshots in Supabase:', err);
            }
          })();
        }
      } catch (err) {
        console.error('Failed to load snapshots from Supabase:', err);
        // Fallback to local
        const savedSnaps = localStorage.getItem(snapKey);
        if (savedSnaps) {
          try {
            const parsed: Snapshot[] = JSON.parse(savedSnaps);
            const filtered = parsed.filter(s => {
              if (!s.createdAt) return true;
              return new Date(s.createdAt) >= thirtyDaysAgo;
            });
            setHistorySnapshots(filtered);
          } catch (e) {
            console.error(e);
          }
        }
      } finally {
        const cleanText = activeEpisode.content.replace(/<[^>]*>/g, '');
        setLastSnapshotWordCount(cleanText.length);
        loadedEpisodeIdRef.current = selectedEpisodeId;
      }
    };

    loadSnapshots();
  }, [selectedEpisodeId, selectedProject.id, activeEpisode, user]);

  useEffect(() => {
    if (selectedEpisodeId && loadedEpisodeIdRef.current === selectedEpisodeId) {
      const snapKey = `novelflow_snapshots_${selectedProject.id}_${selectedEpisodeId}`;
      localStorage.setItem(snapKey, JSON.stringify(historySnapshots));
    }
  }, [historySnapshots, selectedEpisodeId, selectedProject.id]);

  // Load configuration from localStorage
  useEffect(() => {
    if (!selectedProject.id) return;
    const configKey = `novelflow_autosave_config_${selectedProject.id}`;
    const saved = localStorage.getItem(configKey);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setAutoSaveWordsEnabled(parsed.wordsEnabled ?? true);
        setAutoSaveWordsThreshold(parsed.wordsThreshold ?? 1000);
        setAutoSaveTimeEnabled(parsed.timeEnabled ?? false);
        setAutoSaveTimeInterval(parsed.timeInterval ?? 15);
      } catch (e) {
        console.error('Failed to parse autosave config:', e);
      }
    } else {
      setAutoSaveWordsEnabled(true);
      setAutoSaveWordsThreshold(1000);
      setAutoSaveTimeEnabled(false);
      setAutoSaveTimeInterval(15);
    }
  }, [selectedProject.id]);

  // Sync temporary states when opening the auto-save config modal
  useEffect(() => {
    if (showAutoSaveModal) {
      setTempWordsEnabled(autoSaveWordsEnabled);
      setTempWordsThreshold(autoSaveWordsThreshold);
      setTempTimeEnabled(autoSaveTimeEnabled);
      setTempTimeInterval(autoSaveTimeInterval);
    }
  }, [showAutoSaveModal, autoSaveWordsEnabled, autoSaveWordsThreshold, autoSaveTimeEnabled, autoSaveTimeInterval]);

  // Initialize refs for time-based auto-save
  useEffect(() => {
    if (activeEpisode && lastTimeSavedEpisodeIdRef.current !== selectedEpisodeId) {
      lastTimeSavedContentRef.current = activeEpisode.content;
      lastTimeSavedTimeRef.current = Date.now();
      lastContentChangedTimeRef.current = Date.now();
      lastTimeSavedEpisodeIdRef.current = selectedEpisodeId;
    }
  }, [selectedEpisodeId, activeEpisode]);

  // Background timer for time-based auto-save
  useEffect(() => {
    if (!autoSaveTimeEnabled || !selectedEpisodeId || !activeEpisode) return;

    const intervalMs = autoSaveTimeInterval * 60 * 1000;

    const checkTimer = setInterval(async () => {
      const now = Date.now();
      const timeSinceLastSave = now - lastTimeSavedTimeRef.current;
      const timeSinceLastChange = now - lastContentChangedTimeRef.current;

      if (timeSinceLastSave >= intervalMs) {
        const currentContent = editorRef.current?.innerHTML || '';
        if (currentContent !== lastTimeSavedContentRef.current) {
          const oneHourMs = 60 * 60 * 1000;
          if (timeSinceLastChange < oneHourMs) {
            const text = editorRef.current?.innerText || '';
            const charCount = text.length;
            const timestamp = formatSnapshotTimestamp();
            const snapId = crypto.randomUUID();
            const snapName = `자동 저장 (${autoSaveTimeInterval}분 경과)`;
            const snapMemo = `${autoSaveTimeInterval}분 간격 시간 조건 도달 자동 저장 스냅샷`;

            const newSnap: Snapshot = {
              id: snapId,
              timestamp,
              name: snapName,
              memo: snapMemo,
              content: currentContent,
              charCount: charCount,
              type: 'auto_time',
              createdAt: new Date().toISOString()
            };

            setHistorySnapshots(prev => [newSnap, ...prev].slice(0, 50));
            setLastSnapshotWordCount(charCount);

            lastTimeSavedTimeRef.current = now;
            lastTimeSavedContentRef.current = currentContent;

            const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
            if (!isGuest) {
              try {
                const { error } = await supabase
                  .from('episode_versions')
                  .insert({
                    id: snapId,
                    episode_id: selectedEpisodeId,
                    name: snapName,
                    memo: snapMemo,
                    content: currentContent,
                    char_count: charCount
                  });
                if (error) throw error;
              } catch (err) {
                console.error('Failed to auto-save time snapshot to Supabase:', err);
              }
            }
          }
        }
      }
    }, 15000);

    return () => clearInterval(checkTimer);
  }, [autoSaveTimeEnabled, autoSaveTimeInterval, selectedEpisodeId, activeEpisode, user, selectedProject.id, editorRef]);

  useEffect(() => {
    if (!showColorPicker && !showBgColorPicker) return;
    const handleClosePickers = () => {
      setShowColorPicker(false);
      setShowBgColorPicker(false);
    };
    window.addEventListener('click', handleClosePickers);
    return () => window.removeEventListener('click', handleClosePickers);
  }, [showColorPicker, showBgColorPicker, setShowColorPicker, setShowBgColorPicker]);

  // Calculations
  const charCountWithSpaces = activeEpisode ? activeEpisode.content.replace(/<[^>]*>/g, '').length : 0;
  const charCountWithoutSpaces = activeEpisode ? activeEpisode.content.replace(/<[^>]*>/g, '').replace(/\s/g, '').length : 0;
  const progressPercent = Math.min(100, Math.round((charCountWithSpaces / targetWordCount) * 100)) || 0;
  const manuscriptPages = Math.ceil(charCountWithSpaces / 200) || 0;

  // Ctrl+F / Ctrl+H / Ctrl+Z / Ctrl+Y 글로벌 단축키 핸들러
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setShowFindReplace(true);
        setIsReplaceMode(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setShowFindReplace(true);
        setIsReplaceMode(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        const isInputElement = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
        if (isInputElement) return;
        e.preventDefault();
        undo(handleContentInput);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        const isInputElement = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
        if (isInputElement) return;
        e.preventDefault();
        redo(handleContentInput);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 검색 일치 개수 갱신
  useEffect(() => {
    if (!findQuery) {
      setTotalSearchMatches(0);
      setActiveSearchIndex(0);
      return;
    }
    if (!editorRef.current) return;
    const text = editorRef.current.innerText || '';
    const escaped = findQuery.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    try {
      const matches = text.match(new RegExp(escaped, 'gi'));
      setTotalSearchMatches(matches ? matches.length : 0);
      setActiveSearchIndex(1);
    } catch {
      setTotalSearchMatches(0);
      setActiveSearchIndex(0);
    }
  }, [findQuery, episodes, editorRef]);

  const handleFindNext = (backwards = false) => {
    if (!findQuery) return;
    const found = (window as any).find(findQuery, false, backwards, true, false, false, false);
    if (found) {
      setActiveSearchIndex(prev => {
        if (backwards) {
          return prev <= 1 ? totalSearchMatches : prev - 1;
        } else {
          return prev >= totalSearchMatches ? 1 : prev + 1;
        }
      });
    }
  };

  const handleReplaceOne = () => {
    if (!findQuery) return;
    const sel = window.getSelection();
    if (sel && sel.toString().toLowerCase() === findQuery.toLowerCase()) {
      document.execCommand('insertText', false, replaceQuery);
      handleContentInput();
      handleFindNext(false);
    } else {
      handleFindNext(false);
    }
  };

  const handleReplaceAll = () => {
    if (!editorRef.current || !findQuery) return;
    const currentHtml = editorRef.current.innerHTML;
    const escapedFind = findQuery.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    const regex = new RegExp(escapedFind, 'gi');
    const newHtml = currentHtml.replace(regex, replaceQuery);
    editorRef.current.innerHTML = newHtml;
    handleContentInput();
    showAlert('일괄 교체가 완료되었습니다.');
  };

  const centerTypewriterCaret = useCallback(() => {
    if (!typewriterMode) return;

    if (typewriterRafIdRef.current) {
      cancelAnimationFrame(typewriterRafIdRef.current);
    }

    typewriterRafIdRef.current = requestAnimationFrame(() => {
      typewriterRafIdRef.current = null;
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return;

      const range = selection.getRangeAt(0);
      if (!editorRef.current || !editorRef.current.contains(range.commonAncestorContainer)) return;

      let rect: DOMRect | null = null;
      const clientRects = range.getClientRects();
      if (clientRects.length > 0) {
        rect = clientRects[0];
      } else {
        const node = range.startContainer.nodeType === Node.TEXT_NODE
          ? range.startContainer.parentElement
          : (range.startContainer as HTMLElement);
        if (node) {
          rect = node.getBoundingClientRect();
        }
      }

      if (!rect || (rect.top === 0 && rect.bottom === 0)) return;

      const scrollContainer = editorRef.current.closest('.editor-scroll-container');
      if (scrollContainer) {
        const containerRect = scrollContainer.getBoundingClientRect();
        const containerCenterY = containerRect.top + containerRect.height / 2;
        const caretY = rect.top + (rect.height ? rect.height / 2 : 12);

        const diff = caretY - containerCenterY;

        // 목표 스크롤 위치 (상단 0 이하 음수 스크롤 방어)
        const targetScrollTop = Math.max(0, scrollContainer.scrollTop + diff);

        // 허용 오차: 8px 이상 벗어나고 실제 스크롤 이동이 필요할 때만 즉각 스크롤
        if (Math.abs(diff) > 8 && Math.abs(scrollContainer.scrollTop - targetScrollTop) > 2) {
          scrollContainer.scrollTo({
            top: targetScrollTop,
            behavior: 'instant'
          });
        }
      }
    });
  }, [typewriterMode, editorRef]);

  // 타이프라이터 모드 활성화 시 현재 커서 위치로 즉시 중앙 정렬
  useEffect(() => {
    if (typewriterMode) {
      const timer = setTimeout(() => {
        centerTypewriterCaret();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [typewriterMode, centerTypewriterCaret]);

  const saveAutoSaveConfig = (wordsOn: boolean, threshold: number, timeOn: boolean, interval: number) => {
    setAutoSaveWordsEnabled(wordsOn);
    setAutoSaveWordsThreshold(threshold);
    setAutoSaveTimeEnabled(timeOn);
    setAutoSaveTimeInterval(interval);

    if (selectedProject.id) {
      const configKey = `novelflow_autosave_config_${selectedProject.id}`;
      localStorage.setItem(configKey, JSON.stringify({
        wordsEnabled: wordsOn,
        wordsThreshold: threshold,
        timeEnabled: timeOn,
        timeInterval: interval
      }));
    }
    setShowAutoSaveModal(false);
  };

  const handleSelectionChange = () => {
    saveSelection();
    if (typewriterMode) {
      centerTypewriterCaret();
    }
  };

  const handleContentInput = () => {
    if (!editorRef.current || !selectedEpisodeId) return;
    const html = editorRef.current.innerHTML;
    const text = editorRef.current.innerText || '';
    const charCount = text.length;

    // Update content change time ref for time-based auto-save checks
    lastContentChangedTimeRef.current = Date.now();

    setEpisodes(prev =>
      prev.map(ep =>
        ep.id === selectedEpisodeId
          ? { ...ep, content: html, charCount: charCount, updatedAt: new Date().toISOString() }
          : ep
      )
    );

    // 글자 수 조건부에 따른 자동 스냅샷 저장
    if (autoSaveWordsEnabled && lastSnapshotWordCount !== 0 && Math.abs(charCount - lastSnapshotWordCount) >= autoSaveWordsThreshold) {
      const timestamp = formatSnapshotTimestamp();
      const snapId = crypto.randomUUID();
      const snapName = `자동 저장 (${charCount}자 달성)`;
      const snapMemo = `${autoSaveWordsThreshold.toLocaleString()}자 글자 수 변동 도달 자동 저장 스냅샷`;

      const newSnap: Snapshot = {
        id: snapId,
        timestamp,
        name: snapName,
        memo: snapMemo,
        content: html,
        charCount: charCount,
        type: 'auto_words',
        createdAt: new Date().toISOString()
      };
      setHistorySnapshots(prev => [newSnap, ...prev].slice(0, 50));
      setLastSnapshotWordCount(charCount);

      const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
      if (!isGuest && selectedEpisodeId) {
        (async () => {
          try {
            const { error } = await supabase
              .from('episode_versions')
              .insert({
                id: snapId,
                episode_id: selectedEpisodeId,
                name: snapName,
                memo: snapMemo,
                content: html,
                char_count: charCount
              });
            if (error) throw error;
          } catch (err) {
            console.error('Failed to auto-save snapshot to Supabase:', err);
          }
        })();
      }
    }

    if (typewriterMode) {
      centerTypewriterCaret();
    }
  };

  const handleCreateSnapshot = () => {
    if (!activeEpisode) return;
    // 모달을 열어 이름/메모 입력 받기
    const timestamp = formatSnapshotTimestamp();
    setSnapshotInputName(`스냅샷 (${timestamp})`);
    setSnapshotInputMemo('');
    setShowSnapshotInputModal(true);
  };

  // 모달 확인 시 스냅샷 실제 저장
  const confirmCreateSnapshot = async () => {
    if (!activeEpisode) return;
    const timestamp = formatSnapshotTimestamp();
    const snapId = crypto.randomUUID();
    const snapName = snapshotInputName.trim() || `스냅샷 (${timestamp})`;
    const snapMemo = snapshotInputMemo.trim() || '수동 저장 스냅샷';

    const newSnap: Snapshot = {
      id: snapId,
      timestamp,
      name: snapName,
      memo: snapMemo,
      content: activeEpisode.content,
      charCount: charCountWithSpaces,
      type: 'manual',
      createdAt: new Date().toISOString()
    };
    setHistorySnapshots(prev => [newSnap, ...prev]);
    setLastSnapshotWordCount(charCountWithSpaces);
    setShowSnapshotInputModal(false);

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (!isGuest && selectedEpisodeId) {
      try {
        const { error } = await supabase
          .from('episode_versions')
          .insert({
            id: snapId,
            episode_id: selectedEpisodeId,
            name: snapName,
            memo: snapMemo,
            content: activeEpisode.content,
            char_count: charCountWithSpaces
          });
        if (error) throw error;
      } catch (err) {
        console.error('Failed to insert snapshot to Supabase:', err);
      }
    }
  };

  const handleRestoreSnapshot = (content: string) => {
    if (!activeEpisode) return;

    const cleanText = content.replace(/<[^>]*>/g, '');
    const charCount = cleanText.length;

    setEpisodes(prev =>
      prev.map(ep =>
        ep.id === selectedEpisodeId
          ? { ...ep, content: content, charCount: charCount, updatedAt: new Date().toISOString() }
          : ep
      )
    );

    setLastSnapshotWordCount(charCount);

    if (editorRef.current) {
      editorRef.current.innerHTML = content;
      requestAnimationFrame(() => {
        if (editorRef.current) {
          editorRef.current.focus();
          const range = document.createRange();
          const sel = window.getSelection();
          range.selectNodeContents(editorRef.current);
          range.collapse(false);
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      });
    }
  };

  const handleUpdateSnapshotInfo = async (snapId: string, updates: Partial<Snapshot>) => {
    setHistorySnapshots(prev =>
      prev.map(snap =>
        snap.id === snapId ? { ...snap, ...updates } : snap
      )
    );

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (!isGuest) {
      try {
        const dbUpdates: any = {};
        if (updates.name !== undefined) dbUpdates.name = updates.name;
        if (updates.memo !== undefined) dbUpdates.memo = updates.memo;
        if (updates.isBookmarked !== undefined) dbUpdates.is_bookmarked = updates.isBookmarked;

        const { error } = await supabase
          .from('episode_versions')
          .update(dbUpdates)
          .eq('id', snapId);
        if (error) throw error;
      } catch (err) {
        console.error('Failed to update snapshot in Supabase:', err);
      }
    }
  };

  const handleDeleteSnapshot = async (snapId: string) => {
    setHistorySnapshots(prev => prev.filter(snap => snap.id !== snapId));

    const isGuest = !user || user.id === 'guest-user-id' || selectedProject.id.startsWith('mock-');
    if (!isGuest) {
      try {
        const { error } = await supabase
          .from('episode_versions')
          .delete()
          .eq('id', snapId);
        if (error) throw error;
      } catch (err) {
        console.error('Failed to delete snapshot from Supabase:', err);
      }
    }
  };

  const themeStyles = {
    dark: { bg: 'bg-[#0F1012]', paper: 'bg-[#161719] text-gray-200 border-white/[0.04]', toolbar: 'bg-[#161719] border-white/[0.04]', input: 'bg-[#1F2023] border-white/[0.08] text-gray-300' },
    light: { bg: 'bg-[#F0F0F3]', paper: 'bg-white text-gray-800 border-black/[0.04]', toolbar: 'bg-white border-black/[0.04]', input: 'bg-[#F3F4F6] border-black/[0.08] text-gray-800' },
    sepia: { bg: 'bg-[#FAF0DD]', paper: 'bg-[#F4ECD8] text-[#5B4636] border-[#D3C2A0]', toolbar: 'bg-[#F4ECD8] border-[#D3C2A0]', input: 'bg-[#EBDCB9] border-[#D3C2A0] text-[#5B4636]' },
    gray: { bg: 'bg-[#202124]', paper: 'bg-[#2E3033] text-gray-200 border-[#4B5563]', toolbar: 'bg-[#2E3033] border-[#4B5563]', input: 'bg-[#3D4044] border-[#4B5563] text-gray-200' }
  }[editorTheme];



  const handleRenameSave = (id: string) => {
    if (!renamingValue.trim()) {
      setRenamingId(null);
      return;
    }
    setEpisodes(prev =>
      prev.map(ep =>
        ep.id === id ? { ...ep, title: renamingValue.trim(), updatedAt: new Date().toISOString() } : ep
      )
    );
    setRenamingId(null);
  };

  const preventScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (e.currentTarget.scrollTop !== 0) {
      e.currentTarget.scrollTop = 0;
    }
    if (e.currentTarget.scrollLeft !== 0) {
      e.currentTarget.scrollLeft = 0;
    }
  };

  return (
    <div className="flex-1 flex h-full w-full overflow-hidden relative" onScroll={preventScroll}>
      <style>{`
        .novela-editor-paper [contenteditable]:empty:before {
          content: attr(data-placeholder);
          color: ${editorTheme === 'light' ? '#9CA3AF' : editorTheme === 'sepia' ? '#9C886B' : '#4B5563'};
          pointer-events: none;
          display: block;
        }
        .novela-editor-paper table td {
          border: 1px solid ${editorTheme === 'light' ? '#E4E4E7' : editorTheme === 'sepia' ? '#D3C2A0' : '#3F3F46'} !important;
        }
      `}</style>

      {/* 1. 보조 사이드바 */}
      <div className="h-full shrink-0 relative flex">
        <EpisodeSidebar
          isDark={isDark}
          isFocusMode={isFocusMode}
          innerSidebarCollapsed={innerSidebarCollapsed}
          setInnerSidebarCollapsed={setInnerSidebarCollapsed}
          episodes={episodes}
          setEpisodes={setEpisodes}
          selectedEpisodeId={selectedEpisodeId}
          setSelectedEpisodeId={setSelectedEpisodeId}
          handleAddNewItem={handleAddNewItem}
          expandedFolderIds={expandedFolderIds}
          setExpandedFolderIds={setExpandedFolderIds}
          contextMenuId={contextMenuId}
          setContextMenuId={setContextMenuId}
          renamingId={renamingId}
          setRenamingId={setRenamingId}
          renamingValue={renamingValue}
          setRenamingValue={setRenamingValue}
          handleRenameSave={handleRenameSave}
          handleMoveToTrash={handleMoveToTrash}
          setShowTrashModal={setShowTrashModal}
          trashCount={trashEpisodes.length}
          foreshadowings={foreshadowings}
        />
      </div>

      {/* 2. 메인 에디터 컨테이너 */}
      <div className={`flex-1 flex flex-col overflow-hidden transition-all duration-300 ${themeStyles.bg}`}>
        {activeEpisode ? (
          <>
            {/* 에디터 툴바 */}
            <EditorToolbar
              isDark={isDark}
              isFocusMode={isFocusMode}
              setIsFocusMode={setIsFocusMode}
              execFormat={(command, value) => execFormat(command, value, handleContentInput)}
              editorFontSize={editorFontSize}
              setEditorFontSize={setEditorFontSize}
              editorFontFamily={editorFontFamily}
              currentFontFamily={currentFontFamily}
              currentFontSize={currentFontSize}
              recentFontIds={recentFontIds}
              allFonts={allFonts}
              groupedFonts={groupedFonts}
              handleFontUpload={handleFontUpload}
              showFontDropdown={showFontDropdown}
              setShowFontDropdown={setShowFontDropdown}
              showStatsDropdown={showStatsDropdown}
              setShowStatsDropdown={setShowStatsDropdown}
              typewriterMode={typewriterMode}
              setTypewriterMode={setTypewriterMode}
              lineHeight={lineHeight}
              setLineHeight={setLineHeight}
              showFindReplace={showFindReplace}
              setShowFindReplace={setShowFindReplace}
              handleCreateSnapshot={handleCreateSnapshot}
              handleOpenAutoSaveModal={() => setShowAutoSaveModal(true)}
              setShowHistoryModal={setShowHistoryModal}
              historySnapshotsCount={historySnapshots.length}
              editorSaveStatus={editorSaveStatus}
              charCountWithSpaces={charCountWithSpaces}
              charCountWithoutSpaces={charCountWithoutSpaces}
              manuscriptPages={manuscriptPages}
              targetWordCount={targetWordCount}
              progressPercent={progressPercent}
              themeStyles={themeStyles}
              showColorPicker={showColorPicker}
              setShowColorPicker={setShowColorPicker}
              colorPickerPos={colorPickerPos}
              setColorPickerPos={setColorPickerPos}
              showBgColorPicker={showBgColorPicker}
              setShowBgColorPicker={setShowBgColorPicker}
              bgColorPickerPos={bgColorPickerPos}
              setBgColorPickerPos={setBgColorPickerPos}
              saveSelection={saveSelection}
              restoreSelection={restoreSelection}
              foreshadowings={foreshadowings}
              setForeshadowings={setForeshadowings}
              selectedProjectId={selectedProject.id}
              activeEpisodeIndex={activeEpisodeIndex}
              episodes={episodes}
              selectedEpisodeId={selectedEpisodeId}
              characterTooltipEnabled={characterTooltipEnabled}
              setCharacterTooltipEnabled={handleToggleCharacterTooltip}
              onTriggerCharacterExtract={() => handleTriggerCharacterExtract(false)}
              isExtractingCharacters={isExtractingCharacters}
              onTriggerConsistencyCheck={handleToolbarConsistencyClick}
              isCheckingConsistency={isCheckingConsistency}
              consistencyWarningCount={consistencyWarningCount}
              hasCriticalConsistencyWarning={hasCriticalConsistencyWarning}
            />

            {/* 찾기 및 바꾸기 바 */}
            {showFindReplace && (
              <FindReplaceBar
                isDark={isDark}
                themeStyles={themeStyles}
                findQuery={findQuery}
                setFindQuery={setFindQuery}
                replaceQuery={replaceQuery}
                setReplaceQuery={setReplaceQuery}
                activeSearchIndex={activeSearchIndex}
                totalSearchMatches={totalSearchMatches}
                isReplaceMode={isReplaceMode}
                setIsReplaceMode={setIsReplaceMode}
                handleFindNext={handleFindNext}
                handleReplaceOne={handleReplaceOne}
                handleReplaceAll={handleReplaceAll}
                setShowFindReplace={setShowFindReplace}
              />
            )}

            <div className="flex-1 flex overflow-hidden">
              {isDiffMode && diffTargetSnapshot ? (
                /* 좌우 분할 Diff 비교 뷰 */
                <DiffViewPane
                  isDark={isDark}
                  diffTargetSnapshot={diffTargetSnapshot}
                  activeEpisode={activeEpisode}
                  setIsDiffMode={setIsDiffMode}
                  setDiffTargetSnapshot={setDiffTargetSnapshot}
                  handleRestoreSnapshot={handleRestoreSnapshot}
                  themeStyles={themeStyles}
                />
              ) : (
                /* 단일 화면 모드 (Centered Paper WYSIWYG) */
                <MainEditorCanvas
                  isDark={isDark}
                  activeEpisode={activeEpisode}
                  editorFontFamily={editorFontFamily}
                  lineHeight={lineHeight}
                  typewriterMode={typewriterMode}
                  editorWidth={editorWidth}
                  editorRef={editorRef}
                  handleContentInput={handleContentInput}
                  saveSelection={handleSelectionChange}
                  handleTitleChange={handleTitleChange}
                  editorTheme={editorTheme}
                  effectiveStoryYear={effectiveStoryYear}
                  isInheritedStoryYear={isInheritedStoryYear}
                  calendarEraName={chronologyConfig?.calendarEraName}
                  onUpdateCalendarEraName={
                    onChronologyConfigChange ? handleUpdateCalendarEraName : undefined
                  }
                  onUpdateEpisodeChronology={handleUpdateEpisodeChronology}
                  consistencyWarningCount={consistencyWarningCount}
                  hasCriticalConsistencyWarning={hasCriticalConsistencyWarning}
                  onOpenConsistencyReport={() => {
                    dismissTooltipImmediately();
                    setShowConsistencyModal(true);
                  }}
                />
              )}

            </div>

            <CharacterInlineHoverCard
              isDark={isDark}
              hoveredState={hoveredCharacterState}
              onMouseEnter={handleCardMouseEnter}
              onMouseLeave={handleCardMouseLeave}
              onOpenTimeline={
                onOpenCharacterTimeline
                  ? charId => {
                      dismissTooltipImmediately();
                      onOpenCharacterTimeline(charId);
                    }
                  : undefined
              }
            />
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center gap-3">
            <FileText className="w-12 h-12 text-gray-500 opacity-40 animate-pulse" />
            <p className="text-sm text-gray-500 font-medium">집필할 회차를 선택하거나 새 회차를 만들어 주세요.</p>
            <button
              onClick={() => handleAddNewItem(null, false)}
              className="mt-1 px-4 py-2 bg-[#5E6AD2] hover:bg-[#7480E2] text-white text-xs font-semibold rounded-xl transition-all duration-150"
            >
              새 회차 만들기
            </button>
          </div>
        )}
      </div>

      {/* 3. 휴지통 모달 */}
      <TrashModal
        isDark={isDark}
        showTrashModal={showTrashModal}
        setShowTrashModal={setShowTrashModal}
        trashEpisodes={trashEpisodes}
        handleSidebarRestoreEpisode={handleSidebarRestoreEpisode}
        handleSidebarPermanentlyDeleteEpisode={handleSidebarPermanentlyDeleteEpisode}
      />

      {/* 4. 버전 기록(스냅샷) 모달 */}
      <SnapshotHistoryModal
        isDark={isDark}
        showHistoryModal={showHistoryModal}
        setShowHistoryModal={setShowHistoryModal}
        historySnapshots={historySnapshots}
        snapshotNameEditId={snapshotNameEditId}
        setSnapshotNameEditId={setSnapshotNameEditId}
        snapshotNameEditValue={snapshotNameEditValue}
        setSnapshotNameEditValue={setSnapshotNameEditValue}
        handleUpdateSnapshotInfo={handleUpdateSnapshotInfo}
        snapshotMemoEditId={snapshotMemoEditId}
        setSnapshotMemoEditId={setSnapshotMemoEditId}
        snapshotMemoEditValue={snapshotMemoEditValue}
        setSnapshotMemoEditValue={setSnapshotMemoEditValue}
        setDiffTargetSnapshot={setDiffTargetSnapshot}
        setIsDiffMode={setIsDiffMode}
        handleDeleteSnapshot={handleDeleteSnapshot}
      />

      {/* 5. 버전 스냅샷 이름/메모 인라인 입력 모달 */}
      <SnapshotInputModal
        isDark={isDark}
        showSnapshotInputModal={showSnapshotInputModal}
        setShowSnapshotInputModal={setShowSnapshotInputModal}
        snapshotInputName={snapshotInputName}
        setSnapshotInputName={setSnapshotInputName}
        snapshotInputMemo={snapshotInputMemo}
        setSnapshotInputMemo={setSnapshotInputMemo}
        confirmCreateSnapshot={confirmCreateSnapshot}
      />

      {/* 6. 자동 스냅샷 저장 설정 모달 */}
      <AutoSaveModal
        isDark={isDark}
        showAutoSaveModal={showAutoSaveModal}
        setShowAutoSaveModal={setShowAutoSaveModal}
        tempWordsEnabled={tempWordsEnabled}
        setTempWordsEnabled={setTempWordsEnabled}
        tempWordsThreshold={tempWordsThreshold}
        setTempWordsThreshold={setTempWordsThreshold}
        tempTimeEnabled={tempTimeEnabled}
        setTempTimeEnabled={setTempTimeEnabled}
        tempTimeInterval={tempTimeInterval}
        setTempTimeInterval={setTempTimeInterval}
        saveAutoSaveConfig={saveAutoSaveConfig}
      />

      {/* 7. AI 아카이브 설정·서사 변화 감지 및 요약 승인 모달 */}
      <CharacterStatusExtractModal
        isDark={isDark}
        isOpen={showCharacterExtractModal}
        onClose={() => setShowCharacterExtractModal(false)}
        episodeTitle={activeEpisode?.title || ''}
        chapterOrder={activeEpisodeIndex}
        isLoading={isExtractingCharacters}
        errorMessage={extractErrorMessage}
        extractionResult={extractionResult}
        characters={archiveItems}
        characterHistoryLogs={characterHistoryLogs}
        cooldownSeconds={extractCooldownSec}
        onForceReanalyze={() => handleTriggerCharacterExtract(true)}
        onApproveSelected={handleApproveCharacterChanges}
        detectedConsistencyCount={consistencyWarningCount}
        onOpenConsistencyModal={() => {
          setShowCharacterExtractModal(false);
          setShowConsistencyModal(true);
        }}
      />

      {/* 8. 2계층 하이브리드 설정 오류·모순(설붕) 검증 리포트 모달 */}
      {selectedEpisodeId && (
        <SettingConsistencyModal
          isDark={isDark}
          isOpen={showConsistencyModal}
          onClose={() => setShowConsistencyModal(false)}
          episodeId={selectedEpisodeId}
          episodeTitle={activeEpisode?.title || ''}
          chapterOrder={activeEpisodeIndex}
          tier1Issues={activeTier1Issues}
          tier2Issues={activeTier2Issues}
          hasRunTier2={Boolean(tier2ConsistencyResult)}
          isLoadingTier2={isCheckingConsistency}
          tier2ErrorMessage={consistencyErrorMessage}
          tier2ProviderName={tier2ConsistencyResult?.providerName}
          tier2IsFromCache={tier2ConsistencyResult?.isFromCache}
          cooldownSeconds={consistencyCooldownSec}
          ignoredRules={effectiveIgnoredRules}
          onRunTier2Check={force => void handleRunTier2ConsistencyCheck(force)}
          onLocateInEditor={handleLocateConsistencyQuote}
          onIgnoreIssue={handleIgnoreConsistencyIssue}
          onRemoveIgnoredRule={handleRemoveIgnoredRule}
          onResolveViaArchiveUpdate={handleResolveIssueViaArchiveUpdate}
        />
      )}
    </div>
  );
}
