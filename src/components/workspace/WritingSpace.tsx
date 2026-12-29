import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { DOMParser as PMDOMParser } from '@tiptap/pm/model';
import { FileText, CheckCircle2, AlertCircle, Loader2, Columns2 } from 'lucide-react';
import type {
  Project,
  Episode,
  Node,
  Snapshot,
  Foreshadowing,
  ArchiveItem,
  CharacterHistoryLog,
  ProjectChronologyConfig,
} from './types';
import { useAuth } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { isProjectCacheOwnedBy, safeGetItem } from '../../lib/safeStorage';
import {
  writeLocalOrWarn,
  filterValidObjectsWithStringId,
  type EditorFlushDelta,
} from '../../lib/episodeSyncUtils';
import { useAlertConfirm } from '../../context/AlertConfirmContext';

// Import custom hooks
import { useEpisodes } from '../../hooks/useEpisodes';
import {
  useEditorFormat,
  DEFAULT_EDITOR_FONT_FAMILY,
  DEFAULT_EDITOR_FONT_SIZE,
} from '../../hooks/useEditorFormat';
import { useCharacterEntityHighlights } from '../../hooks/useCharacterEntityHighlights';
import { useEpisodeSnapshots } from '../../hooks/useEpisodeSnapshots';
import { useCharacterExtract } from '../../hooks/useCharacterExtract';

// Import modular subcomponents
import EpisodeSidebar from './writingspace/EpisodeSidebar';
import EditorToolbar from './writingspace/EditorToolbar';
import FindReplaceBar from './writingspace/FindReplaceBar';
import LazyLoadBoundary from '../LazyLoadBoundary';
import { lazyWithRetry } from '../../lib/lazyWithRetry';
const DiffViewPane = lazyWithRetry(() => import('./writingspace/DiffViewPane'));
import MainEditorCanvas from './writingspace/MainEditorCanvas';
import CharacterInlineHoverCard from './writingspace/CharacterInlineHoverCard';
const CharacterStatusExtractModal = lazyWithRetry(() => import('./writingspace/Modals/CharacterStatusExtractModal'));
const TrashModal = lazyWithRetry(() => import('./writingspace/Modals/TrashModal'));
const SnapshotHistoryModal = lazyWithRetry(() => import('./writingspace/Modals/SnapshotHistoryModal'));
const SnapshotInputModal = lazyWithRetry(() => import('./writingspace/Modals/SnapshotInputModal'));
const AutoSaveModal = lazyWithRetry(() => import('./writingspace/Modals/AutoSaveModal'));

// Import shared editor utilities
import {
  formatSnapshotTimestamp,
  countTextMatchesInHtml,
  replaceAllTextInHtml,
  getPlainTextCountsFromHtml,
} from './writingspace/editorUtils';
import { getOrderedDocumentList } from './utils';
import {
  createEditorExtensions,
  createTiptapEditorProps,
  sanitizeAndNormalizeEditorHtml,
  findSearchMatchesInDoc,
  setSearchHighlight,
  clearSearchHighlight,
  replaceSearchMatchInEditor,
  replaceAllSearchMatchesInEditor,
  scrollSearchMatchIntoView,
} from './writingspace/tiptap';

const EDITOR_SYNC_DEBOUNCE_MS = 200;

function countPlainText(text: string): { withSpaces: number; withoutSpaces: number } {
  if (!text) return { withSpaces: 0, withoutSpaces: 0 };
  const clean = text.includes('\u200B') ? text.replace(/\u200B/g, '') : text;
  return {
    withSpaces: clean.length,
    withoutSpaces: clean.replace(/\s/g, '').length,
  };
}

interface WritingSpaceProps {
  selectedProject: Project;
  setSelectedProject: (p: Project | null) => void;
  setActiveFeature: (feat: string) => void;
  episodes: Episode[];
  setEpisodes: Dispatch<SetStateAction<Episode[]>>;
  trashEpisodes?: Episode[];
  setTrashEpisodes?: Dispatch<SetStateAction<Episode[]>>;
  selectedEpisodeId: string | null;
  setSelectedEpisodeId: (id: string | null) => void;
  editorSaveStatus: 'saved' | 'saving' | 'error';
  editorSaveError?: string | null;
  onRetryEpisodeSave?: () => void;
  onEnsureEpisodesPersisted?: (episodeIds?: string[]) => Promise<boolean>;
  onEpisodesSoftDeleted?: (deletedIds: string[]) => void;
  onEpisodesRestored?: (restoredEpisodes: Episode[]) => void;
  relationNodes: Node[];
  isDark: boolean;
  targetWordCount?: number;
  onTargetWordCountChange?: (nextCount: number) => void;
  foreshadowings?: Foreshadowing[];
  setForeshadowings?: Dispatch<SetStateAction<Foreshadowing[]>>;
  archiveItems?: ArchiveItem[];
  setArchiveItems?: Dispatch<SetStateAction<ArchiveItem[]>>;
  characterHistoryLogs?: CharacterHistoryLog[];
  setCharacterHistoryLogs?: Dispatch<SetStateAction<CharacterHistoryLog[]>>;
  chronologyConfig?: ProjectChronologyConfig;
  onChronologyConfigChange?: (config: ProjectChronologyConfig) => void;
  onOpenCharacterTimeline?: (characterId: string) => void;
  isFocusedPanel?: boolean;
  isSharedEpisodeInSplit?: boolean;
}

export default function WritingSpace(props: WritingSpaceProps) {
  const {
    selectedProject,
    episodes,
    setEpisodes,
    trashEpisodes: externalTrashEpisodes,
    setTrashEpisodes: externalSetTrashEpisodes,
    selectedEpisodeId,
    setSelectedEpisodeId,
    editorSaveStatus,
    editorSaveError,
    onRetryEpisodeSave,
    onEnsureEpisodesPersisted,
    onEpisodesSoftDeleted,
    onEpisodesRestored,
    isDark,
    targetWordCount = 5000,
    onTargetWordCountChange,
    foreshadowings,
    setForeshadowings,
    archiveItems = [],
    setArchiveItems,
    characterHistoryLogs = [],
    setCharacterHistoryLogs,
    chronologyConfig,
    onChronologyConfigChange,
    onOpenCharacterTimeline,
    isFocusedPanel = true,
    isSharedEpisodeInSplit = false,
  } = props;

  const isFocusedPanelRef = useRef(isFocusedPanel);
  isFocusedPanelRef.current = isFocusedPanel;
  const onEnsureEpisodesPersistedRef = useRef(onEnsureEpisodesPersisted);
  onEnsureEpisodesPersistedRef.current = onEnsureEpisodesPersisted;

  const { user } = useAuth();
  const { showAlert, showConfirm } = useAlertConfirm();

  const activeEpisode = episodes.find(ep => ep.id === selectedEpisodeId) || null;
  const activeEpisodeRef = useRef<Episode | null>(activeEpisode);
  activeEpisodeRef.current = activeEpisode;
  const hasActiveEpisode = Boolean(activeEpisode);
  const userId = user?.id ?? null;
  const orderedDocs = useMemo(() => getOrderedDocumentList(episodes), [episodes]);
  const foundDocIdx = selectedEpisodeId ? orderedDocs.findIndex(ep => ep.id === selectedEpisodeId) : -1;
  const activeEpisodeIndex = foundDocIdx >= 0 ? foundDocIdx + 1 : 1;

  const getLatestEpisodeContentForTrash = useCallback(
    (epId: string): { content: string; charCount: number } | null => {
      if (activeEpisodeRef.current?.id !== epId) return null;
      const currentEditor = tiptapEditorRef.current;
      if (currentEditor && !currentEditor.isDestroyed && hydratedEpisodeIdRef.current === epId) {
        const html = currentEditor.getHTML();
        const plain = currentEditor.getText({ blockSeparator: '' });
        return {
          content: html,
          charCount: countPlainText(plain).withSpaces,
        };
      }
      return null;
    },
    []
  );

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
    handleSidebarPermanentlyDeleteEpisode,
    handleSidebarEmptyTrash
  } = useEpisodes(selectedProject, episodes, setEpisodes, selectedEpisodeId, setSelectedEpisodeId, {
    onEnsureEpisodesPersisted,
    onEpisodesSoftDeleted,
    onEpisodesRestored,
    getLatestEpisodeContent: getLatestEpisodeContentForTrash,
    externalTrashEpisodes,
    externalSetTrashEpisodes,
  });

  // 2. 패널 독립 TipTap 에디터 인스턴스 (shouldRerenderOnTransaction: false · IME 보호 · 디바운스 동기화)
  const [liveCharCounts, setLiveCharCounts] = useState<{ withSpaces: number; withoutSpaces: number }>(
    () => getPlainTextCountsFromHtml(activeEpisode?.content || '')
  );
  const hydratedEpisodeIdRef = useRef<string | null>(null);
  const lastSyncedHtmlRef = useRef<{ episodeId: string | null; html: string }>({
    episodeId: null,
    html: '',
  });
  const pendingSyncTimerRef = useRef<number | null>(null);
  const pendingSyncEpisodeIdRef = useRef<string | null>(null);
  const isHydratingRef = useRef<boolean>(false);
  const tiptapEditorRef = useRef<Editor | null>(null);

  const commitEditorContentRef = useRef<
    (targetEpisodeId: string, html: string, plainText: string, updatedAt?: string) => void
  >(() => {});
  const flushPendingSyncRef = useRef<
    (
      overrideEpisodeId?: string | null,
      forceCheckDiff?: boolean,
      outDeltas?: EditorFlushDelta[]
    ) => boolean
  >(() => false);
  const blurFlushTimerRef = useRef<number | null>(null);
  const handleManualSaveRef = useRef<() => void>(() => {});
  const manualSaveToastTimerRef = useRef<number | null>(null);
  const [manualSaveToast, setManualSaveToast] = useState<{
    status: 'saving' | 'saved' | 'local-only' | 'error';
    label: string;
  } | null>(null);
  const handleSelectionChangeRef = useRef<() => void>(() => {});
  const saveSelectionRef = useRef<() => void>(() => {});
  const typewriterModeRef = useRef<boolean>(false);
  const centerTypewriterCaretRef = useRef<() => void>(() => {});
  const markContentChangedRef = useRef<() => void>(() => {});

  const tiptapExtensions = useMemo(
    () => createEditorExtensions({ placeholder: '내용을 입력하세요...' }),
    []
  );
  const tiptapEditorProps = useMemo(
    () =>
      createTiptapEditorProps({
        spellcheck:
          typeof window !== 'undefined' &&
          safeGetItem('novelflow_editor_spellcheck') === 'true',
      }),
    []
  );

  const tiptapEditor = useEditor({
    extensions: tiptapExtensions,
    editorProps: tiptapEditorProps,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor }) => {
      if (isHydratingRef.current) return;
      const targetId = activeEpisodeRef.current?.id ?? null;
      if (!targetId) return;

      markContentChangedRef.current();
      pendingSyncEpisodeIdRef.current = targetId;

      if (pendingSyncTimerRef.current !== null) {
        window.clearTimeout(pendingSyncTimerRef.current);
      }

      const scheduleFlush = (delayMs: number) => {
        pendingSyncTimerRef.current = window.setTimeout(() => {
          pendingSyncTimerRef.current = null;
          if (editor.isDestroyed) return;
          // 한글 IME 조합 중에는 React 상태 갱신으로 DOM/조합이 방해받지 않도록 지연
          if (editor.view.composing) {
            scheduleFlush(120);
            return;
          }
          const flushId = pendingSyncEpisodeIdRef.current;
          pendingSyncEpisodeIdRef.current = null;
          if (!flushId) return;
          commitEditorContentRef.current(
            flushId,
            editor.getHTML(),
            editor.getText({ blockSeparator: '' })
          );
        }, delayMs);
      };

      scheduleFlush(EDITOR_SYNC_DEBOUNCE_MS);

      if (typewriterModeRef.current && !editor.view.composing) {
        centerTypewriterCaretRef.current();
      }
    },
    onSelectionUpdate: ({ editor }) => {
      if (!editor.view.composing) {
        handleSelectionChangeRef.current();
      }
    },
    onBlur: ({ editor }) => {
      saveSelectionRef.current();
      const targetId = activeEpisodeRef.current?.id ?? null;
      if (!editor.view.composing) {
        flushPendingSyncRef.current(targetId, true);
      } else {
        // 한글 IME 조합 중 이탈 시 compositionend 반영 직후 마지막 음절까지 동기 회수
        if (blurFlushTimerRef.current !== null) {
          window.clearTimeout(blurFlushTimerRef.current);
        }
        blurFlushTimerRef.current = window.setTimeout(() => {
          blurFlushTimerRef.current = null;
          flushPendingSyncRef.current(targetId, true);
        }, 0);
      }
    },
  });
  tiptapEditorRef.current = tiptapEditor;

  // 3. 에디터 서식 및 스타일 커스텀 훅 (TipTap 체인 커맨드 + useEditorState 활성 서식 구독)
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
    setEditorWidth,
    editorRef,
    activeFormats,
    saveSelection,
    restoreSelection,
    execFormat,
    allFonts,
    groupedFonts,
    handleFontUpload,
    handleDeleteUploadedFont,
    undo,
    redo,
  } = useEditorFormat(tiptapEditor);

  saveSelectionRef.current = saveSelection;
  typewriterModeRef.current = typewriterMode;

  // 집필실 테마는 전역 시스템 다크/라이트 모드(isDark)로 단일 결정 (단독 4종 테마 오버라이드 폐기)
  const editorTheme: 'dark' | 'light' = isDark ? 'dark' : 'light';

  // Local editor configurations & layout states
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [innerSidebarCollapsed, setInnerSidebarCollapsed] = useState(false);
  const [isCompactPanel, setIsCompactPanel] = useState(false);
  const writingContainerRef = useRef<HTMLDivElement | null>(null);
  const wasCompactPanelRef = useRef<boolean>(false);

  useEffect(() => {
    const el = writingContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const updatePanelMode = () => {
      const width = el.getBoundingClientRect().width;
      const nextCompact = width > 0 && width < 580;
      setIsCompactPanel(nextCompact);
      if (nextCompact && !wasCompactPanelRef.current) {
        setInnerSidebarCollapsed(true);
      }
      wasCompactPanelRef.current = nextCompact;
    };

    updatePanelMode();
    const ro = new ResizeObserver(updatePanelMode);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [characterTooltipEnabled, setCharacterTooltipEnabled] = useState<boolean>(() => {
    if (!selectedProject.id) return true;
    if (userId && !isProjectCacheOwnedBy(selectedProject.id, userId)) return true;
    const saved = safeGetItem(`novelflow_char_tooltip_enabled_${selectedProject.id}`);
    return saved === null ? true : saved === 'true';
  });

  const handleToggleCharacterTooltip = useCallback(
    (nextVal: boolean) => {
      setCharacterTooltipEnabled(nextVal);
      if (selectedProject.id && (!userId || isProjectCacheOwnedBy(selectedProject.id, userId))) {
        writeLocalOrWarn(`novelflow_char_tooltip_enabled_${selectedProject.id}`, String(nextVal));
      }
    },
    [selectedProject.id, userId]
  );

  // 설정 모달(SettingsModal)의 집필실 환경 변경 사항 실시간 동기화
  useEffect(() => {
    const handleEditorPrefsChanged = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          key?:
            | 'lineHeight'
            | 'editorWidth'
            | 'typewriterMode'
            | 'charTooltipEnabled'
            | 'spellcheckEnabled';
          value?: string | boolean;
          projectId?: string | null;
        }>
      ).detail;
      if (!detail || !detail.key) return;
      if (detail.key === 'lineHeight' && typeof detail.value === 'string') {
        setLineHeight(detail.value);
      } else if (
        detail.key === 'editorWidth' &&
        (detail.value === 'narrow' || detail.value === 'normal' || detail.value === 'wide')
      ) {
        setEditorWidth(detail.value);
      } else if (detail.key === 'typewriterMode' && typeof detail.value === 'boolean') {
        setTypewriterMode(detail.value);
      } else if (
        detail.key === 'charTooltipEnabled' &&
        typeof detail.value === 'boolean' &&
        (!detail.projectId || detail.projectId === selectedProject.id)
      ) {
        setCharacterTooltipEnabled(detail.value);
      } else if (detail.key === 'spellcheckEnabled' && typeof detail.value === 'boolean') {
        const dom = tiptapEditorRef.current?.view?.dom as HTMLElement | undefined;
        if (dom) {
          dom.setAttribute('spellcheck', detail.value ? 'true' : 'false');
        }
      }
    };
    window.addEventListener('novelflow:editor-prefs-changed', handleEditorPrefsChanged);
    return () => window.removeEventListener('novelflow:editor-prefs-changed', handleEditorPrefsChanged);
  }, [selectedProject.id, setLineHeight, setEditorWidth, setTypewriterMode]);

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
  const [searchScope, setSearchScope] = useState<'current' | 'all'>('current');
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [totalSearchMatches, setTotalSearchMatches] = useState(0);
  const pendingSearchJumpRef = useRef<{
    episodeId: string;
    localIndex: number;
    globalIndex: number;
  } | null>(null);
  const lastSearchResetKeyRef = useRef<string>('');

  const typewriterRafIdRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (typewriterRafIdRef.current) {
        cancelAnimationFrame(typewriterRafIdRef.current);
      }
    };
  }, []);

  // 4. 스냅샷 · 자동저장 설정 · Diff 비교 훅
  const {
    historySnapshots,
    showHistoryModal,
    setShowHistoryModal,
    showSnapshotInputModal,
    setShowSnapshotInputModal,
    snapshotInputName,
    setSnapshotInputName,
    snapshotInputMemo,
    setSnapshotInputMemo,
    isCreatingSnapshot,
    snapshotNameEditId,
    setSnapshotNameEditId,
    snapshotNameEditValue,
    setSnapshotNameEditValue,
    snapshotMemoEditId,
    setSnapshotMemoEditId,
    snapshotMemoEditValue,
    setSnapshotMemoEditValue,
    showAutoSaveModal,
    setShowAutoSaveModal,
    tempWordsEnabled,
    setTempWordsEnabled,
    tempWordsThreshold,
    setTempWordsThreshold,
    tempTimeEnabled,
    setTempTimeEnabled,
    tempTimeInterval,
    setTempTimeInterval,
    isDiffMode,
    isDiffModeRef,
    setIsDiffMode,
    diffTargetSnapshot,
    setDiffTargetSnapshot,
    markContentChanged,
    resetWordCountBaselineReady,
    prependLocalSnapshot,
    saveAutoSaveConfig,
    checkWordCountAutoSnapshot,
    handleCreateSnapshot,
    confirmCreateSnapshot,
    handleRestoreSnapshot,
    handleUpdateSnapshotInfo,
    handleDeleteSnapshot,
  } = useEpisodeSnapshots({
    projectId: selectedProject.id,
    selectedEpisodeId,
    activeEpisode,
    activeEpisodeRef,
    hasActiveEpisode,
    userId,
    isFocusedPanelRef,
    tiptapEditorRef,
    editorRef,
    hydratedEpisodeIdRef,
    isHydratingRef,
    pendingSyncTimerRef,
    pendingSyncEpisodeIdRef,
    lastSyncedHtmlRef,
    flushPendingSyncRef,
    onEnsureEpisodesPersistedRef,
    setEpisodes,
    setLiveCharCounts,
    charCountWithSpaces: liveCharCounts.withSpaces,
    showAlert,
  });
  markContentChangedRef.current = markContentChanged;

  const {
    hoveredState: hoveredCharacterState,
    effectiveStoryYear,
    isInheritedStoryYear,
    dismissTooltipImmediately,
    handleCardMouseEnter,
    handleCardMouseLeave,
  } = useCharacterEntityHighlights({
    editorRef,
    editor: tiptapEditor,
    enabled: characterTooltipEnabled && !isDiffMode && Boolean(activeEpisode),
    activeEpisodeId: selectedEpisodeId,
    activeEpisodeContent: activeEpisode?.content || '',
    activeEpisodeIndex,
    orderedEpisodes: orderedDocs,
    archiveItems,
    characterHistoryLogs,
    chronologyConfig,
  });

  // 5. AI 캐릭터 서사·설정 변화 추출 및 승인 훅
  const {
    showCharacterExtractModal,
    setShowCharacterExtractModal,
    isExtractingCharacters,
    extractErrorMessage,
    extractionResult,
    extractCooldownSec,
    handleTriggerCharacterExtract,
    handleApproveCharacterChanges,
  } = useCharacterExtract({
    projectId: selectedProject.id,
    selectedEpisodeId,
    activeEpisode,
    activeEpisodeRef,
    activeEpisodeIndex,
    effectiveStoryYear,
    orderedDocs,
    tiptapEditorRef,
    editorRef,
    flushPendingSyncRef,
    dismissTooltipImmediately,
    archiveItems,
    setArchiveItems,
    characterHistoryLogs,
    setCharacterHistoryLogs,
    setEpisodes,
    showAlert,
  });

  // TipTap useEditorState 기반 현재 선택 영역 폰트·크기 (인라인 마크 없으면 고정 문서 기본값 표시)
  const currentFontFamily: string | 'mixed' = activeFormats.currentFontFamily ?? DEFAULT_EDITOR_FONT_FAMILY;
  const currentFontSize: number | 'mixed' = activeFormats.currentFontSize ?? DEFAULT_EDITOR_FONT_SIZE;

  // TipTap 회차 본문 하이드레이션 · 회차 전환 시 이전 변경 즉시 플러시 및 Undo 스택 격리(SM-01) · IME 보호
  useEffect(() => {
    if (!tiptapEditor || tiptapEditor.isDestroyed) return;

    // Diff 모드 진입 또는 활성 회차 해제 시 대기 중 변경 즉시 플러시
    if (isDiffMode || !activeEpisode || !selectedEpisodeId) {
      flushPendingSyncRef.current();
      if (!activeEpisode || !selectedEpisodeId) {
        hydratedEpisodeIdRef.current = null;
        lastSyncedHtmlRef.current = { episodeId: null, html: '' };
        setLiveCharCounts({ withSpaces: 0, withoutSpaces: 0 });
      }
      return;
    }

    const rawContent = activeEpisode.content || '';
    const isEpisodeSwitched = hydratedEpisodeIdRef.current !== selectedEpisodeId;

    if (isEpisodeSwitched) {
      // 직전 회차에 미반영 디바운스 편집이 있으면 직전 회차 ID로 먼저 플러시
      if (hydratedEpisodeIdRef.current) {
        flushPendingSyncRef.current(hydratedEpisodeIdRef.current);
      }

      resetWordCountBaselineReady();
      const normalizedHtml = sanitizeAndNormalizeEditorHtml(rawContent);

      isHydratingRef.current = true;
      try {
        tiptapEditor.commands.setContent(normalizedHtml, { emitUpdate: false });
        // 회차 전환 시 ProseMirror UndoRedo 히스토리 스택을 새 문서 기준으로 초기화 (SM-01 교차 회차 Undo 방지)
        const freshState = EditorState.create({
          doc: tiptapEditor.state.doc,
          plugins: tiptapEditor.state.plugins,
        });
        tiptapEditor.view.updateState(freshState);
        // updateState는 TipTap transaction 이벤트를 발행하지 않으므로, useEditorState(canUndo/활성 서식) 즉시 동기화
        tiptapEditor.view.dispatch(
          tiptapEditor.state.tr
            .setMeta('addToHistory', false)
            .setMeta('preventUpdate', true)
        );
      } finally {
        isHydratingRef.current = false;
      }

      const hydratedHtml = tiptapEditor.getHTML();
      hydratedEpisodeIdRef.current = selectedEpisodeId;
      lastSyncedHtmlRef.current = { episodeId: selectedEpisodeId, html: hydratedHtml };
      setLiveCharCounts(countPlainText(tiptapEditor.getText({ blockSeparator: '' })));
      return;
    }

    // 동일 회차 외부 변경(BroadcastChannel, 원격 로드 등) 동기화:
    // IME 조합 중이거나 로컬 타이핑 디바운스가 대기 중이면 강제 리셋 차단
    if (tiptapEditor.view.composing) return;
    if (pendingSyncTimerRef.current !== null) return;
    if (
      lastSyncedHtmlRef.current.episodeId === selectedEpisodeId &&
      lastSyncedHtmlRef.current.html === rawContent
    ) {
      return;
    }

    const normalizedHtml = sanitizeAndNormalizeEditorHtml(rawContent);
    if (tiptapEditor.getHTML() === normalizedHtml) {
      lastSyncedHtmlRef.current = { episodeId: selectedEpisodeId, html: rawContent };
      return;
    }

    // QA-14: 동일 회차 외부/반대쪽 Split View 동기화 시 커서(selection)·스크롤 위치·로컬 Undo 스택 보존
    const prevFrom = tiptapEditor.state.selection.from;
    const prevTo = tiptapEditor.state.selection.to;
    let scrollContainer: Element | null = null;
    let prevScrollTop: number | null = null;
    try {
      const dom = tiptapEditor.view.dom as HTMLElement | null;
      scrollContainer = dom?.closest('.editor-scroll-container') ?? null;
      prevScrollTop = scrollContainer ? scrollContainer.scrollTop : null;
    } catch {
      scrollContainer = null;
    }

    isHydratingRef.current = true;
    try {
      if (typeof DOMParser !== 'undefined') {
        const parsedHtmlDoc = new DOMParser().parseFromString(normalizedHtml, 'text/html');
        const parsedPmDoc = PMDOMParser.fromSchema(tiptapEditor.schema).parse(parsedHtmlDoc.body);
        const tr = tiptapEditor.state.tr
          .replaceWith(0, tiptapEditor.state.doc.content.size, parsedPmDoc.content)
          .setMeta('addToHistory', false)
          .setMeta('preventUpdate', true);

        const maxPos = tr.doc.content.size;
        const clampedFrom = Math.max(0, Math.min(prevFrom, maxPos));
        const clampedTo = Math.max(0, Math.min(prevTo, maxPos));
        const nextSelection =
          clampedFrom === clampedTo
            ? TextSelection.near(tr.doc.resolve(clampedFrom))
            : TextSelection.between(
                tr.doc.resolve(clampedFrom),
                tr.doc.resolve(clampedTo)
              );
        tr.setSelection(nextSelection);
        tiptapEditor.view.dispatch(tr);
      } else {
        tiptapEditor.commands.setContent(normalizedHtml, { emitUpdate: false });
      }
    } catch {
      tiptapEditor.commands.setContent(normalizedHtml, { emitUpdate: false });
    } finally {
      isHydratingRef.current = false;
    }

    if (scrollContainer && prevScrollTop !== null) {
      const targetContainer = scrollContainer;
      const savedTop = prevScrollTop;
      targetContainer.scrollTop = savedTop;
      requestAnimationFrame(() => {
        targetContainer.scrollTop = savedTop;
      });
    }
    lastSyncedHtmlRef.current = { episodeId: selectedEpisodeId, html: tiptapEditor.getHTML() };
    setLiveCharCounts(countPlainText(tiptapEditor.getText({ blockSeparator: '' })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tiptapEditor, selectedEpisodeId, activeEpisode?.content, isDiffMode]);

  // 페이지 이탈·탭 전환·언마운트 시 디바운스/미반영 본문 편집 즉시 플러시 (0~200ms 및 IME 직후 입력 유실 방지)
  useEffect(() => {
    const hasUnsyncedEditorDelta = () => {
      if (pendingSyncTimerRef.current !== null) return true;
      if (isHydratingRef.current || isDiffModeRef.current) return false;
      const currentEditor = tiptapEditorRef.current;
      const targetId = activeEpisodeRef.current?.id ?? null;
      if (
        !currentEditor ||
        currentEditor.isDestroyed ||
        !targetId ||
        hydratedEpisodeIdRef.current !== targetId
      ) {
        return false;
      }
      return (
        lastSyncedHtmlRef.current.episodeId === targetId &&
        currentEditor.getHTML() !== lastSyncedHtmlRef.current.html
      );
    };

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsyncedEditorDelta()) {
        e.preventDefault();
        e.returnValue = '';
      }
      flushPendingSyncRef.current(undefined, true);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingSyncRef.current(undefined, true);
      }
    };
    const handlePageHide = () => {
      flushPendingSyncRef.current(undefined, true);
    };
    const handleFlushEditorSyncEvent = (e: Event) => {
      const customEvent = e as CustomEvent<{
        hadPending?: boolean;
        deltas?: EditorFlushDelta[];
      }>;
      const hadTimer = pendingSyncTimerRef.current !== null;
      const didFlushDelta = flushPendingSyncRef.current(
        undefined,
        true,
        customEvent.detail?.deltas
      );
      if (hadTimer || didFlushDelta) {
        if (customEvent.detail) {
          customEvent.detail.hadPending = true;
        }
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('novelflow:flush-editor-sync', handleFlushEditorSyncEvent);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('novelflow:flush-editor-sync', handleFlushEditorSyncEvent);
      if (blurFlushTimerRef.current !== null) {
        window.clearTimeout(blurFlushTimerRef.current);
        blurFlushTimerRef.current = null;
      }
      if (manualSaveToastTimerRef.current !== null) {
        window.clearTimeout(manualSaveToastTimerRef.current);
        manualSaveToastTimerRef.current = null;
      }
      flushPendingSyncRef.current(hydratedEpisodeIdRef.current, true);
    };
  }, [isDiffModeRef]);

  useEffect(() => {
    if (!showColorPicker && !showBgColorPicker) return;
    const handleClosePickers = () => {
      setShowColorPicker(false);
      setShowBgColorPicker(false);
    };
    window.addEventListener('click', handleClosePickers);
    return () => window.removeEventListener('click', handleClosePickers);
  }, [showColorPicker, showBgColorPicker, setShowColorPicker, setShowBgColorPicker]);

  // 경량 글자수 계산 (매 키입력 DOMPurify+DOMParser 재실행 제거 → editor.getText() 기반 실시간 동기화)
  const { withSpaces: charCountWithSpaces, withoutSpaces: charCountWithoutSpaces } = liveCharCounts;
  const progressPercent = Math.min(100, Math.round((charCountWithSpaces / targetWordCount) * 100)) || 0;
  const manuscriptPages = Math.ceil(charCountWithSpaces / 200) || 0;

  // 최신 handleContentInput / undo / redo 참조 유지 (글로벌 단축키 스테일 클로저 방지)
  const handleContentInputRef = useRef<() => void>(() => {});
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const redoRef = useRef(redo);
  redoRef.current = redo;

  // Ctrl+S / Ctrl+F / Ctrl+H / Ctrl+Z / Cmd+Shift+Z / Ctrl+Y 글로벌 단축키 핸들러 (포커스 패널 스코프)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isFocusedPanelRef.current) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key.toLowerCase() === 's' || e.code === 'KeyS')
      ) {
        e.preventDefault();
        handleManualSaveRef.current();
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key.toLowerCase() === 'f' || e.code === 'KeyF')
      ) {
        e.preventDefault();
        setShowFindReplace(true);
        setIsReplaceMode(false);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key.toLowerCase() === 'h' || e.code === 'KeyH')
      ) {
        e.preventDefault();
        setShowFindReplace(true);
        setIsReplaceMode(true);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        (e.key.toLowerCase() === 'z' || e.code === 'KeyZ')
      ) {
        const isInputElement = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
        if (isInputElement) return;
        if (isDiffModeRef.current || !activeEpisodeRef.current) return;
        const currentEditor = tiptapEditorRef.current;
        if (currentEditor && !currentEditor.isDestroyed) {
          if (currentEditor.isFocused) {
            // TipTap 내장 키맵이 이미 처리했거나, IME 조합 중이거나, 표준 영문 'z' 키(내장 키맵 담당)인 경우 이중 실행 방지
            if (e.defaultPrevented || e.isComposing || e.key.toLowerCase() === 'z') return;
            e.preventDefault();
            if (e.shiftKey) {
              currentEditor.chain().focus().redo().run();
            } else {
              currentEditor.chain().focus().undo().run();
            }
            return;
          }
          e.preventDefault();
          if (e.shiftKey) {
            currentEditor.chain().focus().redo().run();
          } else {
            currentEditor.chain().focus().undo().run();
          }
          return;
        }
        e.preventDefault();
        if (e.shiftKey) {
          redoRef.current(() => handleContentInputRef.current());
        } else {
          undoRef.current(() => handleContentInputRef.current());
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key.toLowerCase() === 'y' || e.code === 'KeyY')
      ) {
        const isInputElement = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
        if (isInputElement) return;
        if (isDiffModeRef.current || !activeEpisodeRef.current) return;
        const currentEditor = tiptapEditorRef.current;
        if (currentEditor && !currentEditor.isDestroyed) {
          if (currentEditor.isFocused) {
            // TipTap 내장 키맵이 이미 처리했거나, IME 조합 중이거나, 표준 영문 'y' 키(내장 키맵 담당)인 경우 이중 실행 방지
            if (e.defaultPrevented || e.isComposing || e.key.toLowerCase() === 'y') return;
            e.preventDefault();
            currentEditor.chain().focus().redo().run();
            return;
          }
          e.preventDefault();
          currentEditor.chain().focus().redo().run();
          return;
        }
        e.preventDefault();
        redoRef.current(() => handleContentInputRef.current());
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDiffModeRef]);

  // 검색어 디바운스 (타이핑 중 전체 문서 반복 파싱 지연 방지, 빈 값/닫힘 시 즉시 초기화)
  const [debouncedFindQuery, setDebouncedFindQuery] = useState(findQuery);

  useEffect(() => {
    if (!showFindReplace || !findQuery) {
      setDebouncedFindQuery('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedFindQuery(findQuery);
    }, 150);
    return () => clearTimeout(timer);
  }, [showFindReplace, findQuery]);

  const computeAllDocsMatchInfo = useCallback(
    (query: string) => {
      if (!query) {
        return {
          items: [] as Array<{ episodeId: string; count: number; startGlobalIndex: number }>,
          total: 0,
          matchedDocCount: 0,
        };
      }

      let runningTotal = 0;
      let matchedDocs = 0;
      const items = orderedDocs.map(doc => {
        const count = countTextMatchesInHtml(doc.content || '', query);
        const entry = {
          episodeId: doc.id,
          count,
          startGlobalIndex: runningTotal,
        };
        runningTotal += count;
        if (count > 0) matchedDocs += 1;
        return entry;
      });

      return {
        items,
        total: runningTotal,
        matchedDocCount: matchedDocs,
      };
    },
    [orderedDocs]
  );

  // 전체 문서 모드용 회차별 일치 수 및 누적 오프셋 집계 (디바운스된 검색어 기준)
  const allDocsMatchInfo = useMemo(() => {
    if (!showFindReplace || searchScope !== 'all' || !debouncedFindQuery) {
      return {
        items: [] as Array<{ episodeId: string; count: number; startGlobalIndex: number }>,
        total: 0,
        matchedDocCount: 0,
      };
    }
    return computeAllDocsMatchInfo(debouncedFindQuery);
  }, [showFindReplace, searchScope, debouncedFindQuery, computeAllDocsMatchInfo]);

  const expandAncestorFolders = useCallback(
    (targetEpId: string) => {
      const ancestorIds: string[] = [];
      let cursor = episodes.find(ep => ep.id === targetEpId);
      const visited = new Set<string>();
      while (cursor?.parentId && !visited.has(cursor.parentId)) {
        visited.add(cursor.parentId);
        ancestorIds.push(cursor.parentId);
        cursor = episodes.find(ep => ep.id === cursor!.parentId);
      }
      if (ancestorIds.length > 0) {
        setExpandedFolderIds(prev => Array.from(new Set([...prev, ...ancestorIds])));
      }
    },
    [episodes, setExpandedFolderIds]
  );

  // 검색 일치 개수 및 패널 독립 ProseMirror DecorationSet 동기화 (디바운스 검색어 기준)
  useEffect(() => {
    if (!showFindReplace || !debouncedFindQuery) {
      pendingSearchJumpRef.current = null;
      lastSearchResetKeyRef.current = '';
      setTotalSearchMatches(0);
      setActiveSearchIndex(0);
      clearSearchHighlight(tiptapEditor);
      return;
    }

    const currentResetKey = `${searchScope}::${debouncedFindQuery}`;
    const isQueryOrScopeChanged = lastSearchResetKeyRef.current !== currentResetKey;
    if (isQueryOrScopeChanged) {
      lastSearchResetKeyRef.current = currentResetKey;
      pendingSearchJumpRef.current = null;
    }

    const hasLiveEditor = Boolean(tiptapEditor && !tiptapEditor.isDestroyed);
    const isEditorComposing = Boolean(hasLiveEditor && tiptapEditor?.view.composing);

    // 타 회차 이동 예약(pendingSearchJumpRef) 처리
    if (
      !isDiffMode &&
      hasLiveEditor &&
      tiptapEditor &&
      pendingSearchJumpRef.current &&
      pendingSearchJumpRef.current.episodeId === selectedEpisodeId
    ) {
      const jump = pendingSearchJumpRef.current;
      pendingSearchJumpRef.current = null;
      const matches = findSearchMatchesInDoc(tiptapEditor.state.doc, debouncedFindQuery);
      const clampedLocalIdx =
        matches.length > 0 ? Math.min(Math.max(0, jump.localIndex), matches.length - 1) : -1;
      const targetMatch = clampedLocalIdx >= 0 ? matches[clampedLocalIdx] : null;
      setTotalSearchMatches(searchScope === 'all' ? allDocsMatchInfo.total : matches.length);
      setActiveSearchIndex(jump.globalIndex);
      setSearchHighlight(tiptapEditor, debouncedFindQuery, clampedLocalIdx);
      if (targetMatch) {
        requestAnimationFrame(() => {
          scrollSearchMatchIntoView(tiptapEditor, targetMatch);
        });
      }
      return;
    }

    if (searchScope === 'current') {
      if (isDiffMode || !hasLiveEditor || !tiptapEditor) {
        setTotalSearchMatches(0);
        setActiveSearchIndex(0);
        clearSearchHighlight(tiptapEditor);
        return;
      }

      const matches = findSearchMatchesInDoc(tiptapEditor.state.doc, debouncedFindQuery);
      setTotalSearchMatches(matches.length);

      if (matches.length === 0) {
        setActiveSearchIndex(0);
        // query를 유지하고 activeIndex=-1만 반영하여 본문에 검색어 재입력 시 플러그인이 자동 재하이라이트
        if (!isEditorComposing) {
          setSearchHighlight(tiptapEditor, debouncedFindQuery, -1);
        }
        return;
      }

      const nextIdx = isQueryOrScopeChanged
        ? 1
        : activeSearchIndex >= 1 && activeSearchIndex <= matches.length
        ? activeSearchIndex
        : 1;
      setActiveSearchIndex(nextIdx);
      if (!isEditorComposing) {
        setSearchHighlight(tiptapEditor, debouncedFindQuery, nextIdx - 1);
      }
      return;
    }

    // searchScope === 'all'
    setTotalSearchMatches(allDocsMatchInfo.total);
    if (allDocsMatchInfo.total === 0) {
      setActiveSearchIndex(0);
      if (!isEditorComposing) {
        setSearchHighlight(tiptapEditor, debouncedFindQuery, -1);
      }
      return;
    }

    const currDocEntry = allDocsMatchInfo.items.find(d => d.episodeId === selectedEpisodeId);
    if (!currDocEntry || currDocEntry.count === 0 || isDiffMode || !hasLiveEditor || !tiptapEditor) {
      if (isQueryOrScopeChanged || !pendingSearchJumpRef.current) {
        setActiveSearchIndex(0);
      }
      if (!isEditorComposing) {
        clearSearchHighlight(tiptapEditor);
      }
      return;
    }

    const matches = findSearchMatchesInDoc(tiptapEditor.state.doc, debouncedFindQuery);
    const inCurrentDocBounds =
      !isQueryOrScopeChanged &&
      activeSearchIndex > currDocEntry.startGlobalIndex &&
      activeSearchIndex <= currDocEntry.startGlobalIndex + currDocEntry.count;

    const nextGlobalIdx = inCurrentDocBounds
      ? activeSearchIndex
      : currDocEntry.startGlobalIndex + 1;
    const localIdx =
      matches.length > 0
        ? Math.min(Math.max(0, nextGlobalIdx - currDocEntry.startGlobalIndex - 1), matches.length - 1)
        : -1;

    setActiveSearchIndex(nextGlobalIdx);
    if (!isEditorComposing) {
      setSearchHighlight(tiptapEditor, debouncedFindQuery, localIdx);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tiptapEditor,
    showFindReplace,
    debouncedFindQuery,
    searchScope,
    selectedEpisodeId,
    activeEpisode?.content,
    isDiffMode,
    allDocsMatchInfo,
  ]);

  const handleFindNext = (backwards = false) => {
    if (!findQuery) return;
    const currentEditor = tiptapEditorRef.current;
    const isQueryPending = findQuery !== debouncedFindQuery;
    if (isQueryPending) {
      lastSearchResetKeyRef.current = `${searchScope}::${findQuery}`;
      setDebouncedFindQuery(findQuery);
    }
    const baseActiveIndex = isQueryPending ? 0 : activeSearchIndex;

    if (searchScope === 'current') {
      const wasDiffMode = isDiffMode;
      if (wasDiffMode) {
        setIsDiffMode(false);
        setDiffTargetSnapshot(null);
      }
      if (!currentEditor || currentEditor.isDestroyed) return;
      const matches = findSearchMatchesInDoc(currentEditor.state.doc, findQuery);
      setTotalSearchMatches(matches.length);
      if (matches.length === 0) {
        setActiveSearchIndex(0);
        setSearchHighlight(currentEditor, findQuery, -1);
        return;
      }

      let nextIdx: number;
      if (baseActiveIndex < 1 || baseActiveIndex > matches.length) {
        nextIdx = backwards ? matches.length : 1;
      } else if (backwards) {
        nextIdx = baseActiveIndex <= 1 ? matches.length : baseActiveIndex - 1;
      } else {
        nextIdx = baseActiveIndex >= matches.length ? 1 : baseActiveIndex + 1;
      }

      const targetMatch = matches[nextIdx - 1];
      setActiveSearchIndex(nextIdx);
      setSearchHighlight(currentEditor, findQuery, nextIdx - 1);
      if (wasDiffMode && selectedEpisodeId) {
        // Diff 모드 해제 직후 MainEditorCanvas 재마운트 완료 시점에 스크롤되도록 예약
        pendingSearchJumpRef.current = {
          episodeId: selectedEpisodeId,
          localIndex: nextIdx - 1,
          globalIndex: nextIdx,
        };
      } else {
        scrollSearchMatchIntoView(currentEditor, targetMatch);
      }
      return;
    }

    // searchScope === 'all'
    const effectiveMatchInfo = isQueryPending ? computeAllDocsMatchInfo(findQuery) : allDocsMatchInfo;
    if (isQueryPending) {
      setTotalSearchMatches(effectiveMatchInfo.total);
    }
    const total = effectiveMatchInfo.total;
    if (total === 0) {
      if (isQueryPending) {
        setActiveSearchIndex(0);
        clearSearchHighlight(currentEditor);
      }
      return;
    }

    let nextGlobalIdx: number;
    if (baseActiveIndex < 1 || baseActiveIndex > total) {
      const currOrderIdx = orderedDocs.findIndex(d => d.id === selectedEpisodeId);
      if (!backwards) {
        const nextDoc = effectiveMatchInfo.items.find(
          (item, idx) => idx >= Math.max(0, currOrderIdx) && item.count > 0
        );
        const firstDoc = effectiveMatchInfo.items.find(item => item.count > 0);
        const chosen = nextDoc || firstDoc;
        nextGlobalIdx = chosen ? chosen.startGlobalIndex + 1 : 1;
      } else {
        let prevChosen: { episodeId: string; count: number; startGlobalIndex: number } | null = null;
        for (let idx = currOrderIdx - 1; idx >= 0; idx--) {
          if (effectiveMatchInfo.items[idx]?.count > 0) {
            prevChosen = effectiveMatchInfo.items[idx];
            break;
          }
        }
        nextGlobalIdx = prevChosen ? prevChosen.startGlobalIndex + prevChosen.count : total;
      }
    } else if (backwards) {
      nextGlobalIdx = baseActiveIndex <= 1 ? total : baseActiveIndex - 1;
    } else {
      nextGlobalIdx = baseActiveIndex >= total ? 1 : baseActiveIndex + 1;
    }

    const targetDoc = effectiveMatchInfo.items.find(
      d =>
        d.count > 0 &&
        nextGlobalIdx > d.startGlobalIndex &&
        nextGlobalIdx <= d.startGlobalIndex + d.count
    );
    if (!targetDoc) return;

    const localIndex = nextGlobalIdx - targetDoc.startGlobalIndex - 1;

    if (
      targetDoc.episodeId === selectedEpisodeId &&
      !isDiffMode &&
      currentEditor &&
      !currentEditor.isDestroyed
    ) {
      const matches = findSearchMatchesInDoc(currentEditor.state.doc, findQuery);
      const clampedLocalIdx =
        matches.length > 0 ? Math.min(Math.max(0, localIndex), matches.length - 1) : -1;
      const targetMatch = clampedLocalIdx >= 0 ? matches[clampedLocalIdx] : null;
      setActiveSearchIndex(nextGlobalIdx);
      setSearchHighlight(currentEditor, findQuery, clampedLocalIdx);
      if (targetMatch) {
        scrollSearchMatchIntoView(currentEditor, targetMatch);
      }
      return;
    }

    expandAncestorFolders(targetDoc.episodeId);
    pendingSearchJumpRef.current = {
      episodeId: targetDoc.episodeId,
      localIndex,
      globalIndex: nextGlobalIdx,
    };
    if (isDiffMode) {
      setIsDiffMode(false);
      setDiffTargetSnapshot(null);
    }
    setActiveSearchIndex(nextGlobalIdx);
    setSelectedEpisodeId(targetDoc.episodeId);
  };

  const handleReplaceOne = () => {
    if (!findQuery) return;
    // 새 검색어 디바운스 대기 중이면 먼저 1번 일치를 동기화·하이라이트한 뒤 치환하도록 보호
    if (findQuery !== debouncedFindQuery) {
      handleFindNext(false);
      return;
    }
    const currentEditor = tiptapEditorRef.current;

    if (searchScope === 'all') {
      const effectiveMatchInfo = allDocsMatchInfo;
      if (effectiveMatchInfo.total === 0) return;
      if (activeSearchIndex <= 0 || isDiffMode) {
        handleFindNext(false);
        return;
      }
      const ownerDoc = effectiveMatchInfo.items.find(
        d =>
          d.count > 0 &&
          activeSearchIndex > d.startGlobalIndex &&
          activeSearchIndex <= d.startGlobalIndex + d.count
      );
      if (
        !ownerDoc ||
        ownerDoc.episodeId !== selectedEpisodeId ||
        !currentEditor ||
        currentEditor.isDestroyed
      ) {
        handleFindNext(false);
        return;
      }

      const matches = findSearchMatchesInDoc(currentEditor.state.doc, findQuery);
      const localIndex = activeSearchIndex - ownerDoc.startGlobalIndex - 1;
      const targetMatch = matches[localIndex];
      if (!targetMatch) {
        handleFindNext(false);
        return;
      }

      const prevGlobalIdx = activeSearchIndex;
      const prevTotal = effectiveMatchInfo.total;
      const selfMatchCount = countTextMatchesInHtml(
        replaceQuery
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;'),
        findQuery
      );

      if (!replaceSearchMatchInEditor(currentEditor, targetMatch, replaceQuery)) {
        return;
      }
      handleContentInput();

      const newTotal = prevTotal - 1 + selfMatchCount;
      if (newTotal <= 0) {
        setActiveSearchIndex(0);
        clearSearchHighlight(currentEditor);
        return;
      }

      const nextGlobalIdx = prevGlobalIdx + selfMatchCount > newTotal ? 1 : prevGlobalIdx + selfMatchCount;
      const newCountInOwner = ownerDoc.count - 1 + selfMatchCount;
      const staysInSameDoc =
        newCountInOwner > 0 &&
        nextGlobalIdx > ownerDoc.startGlobalIndex &&
        nextGlobalIdx <= ownerDoc.startGlobalIndex + newCountInOwner;

      if (staysInSameDoc) {
        const updatedMatches = findSearchMatchesInDoc(currentEditor.state.doc, findQuery);
        const nextLocalIdx =
          updatedMatches.length > 0
            ? Math.min(Math.max(0, nextGlobalIdx - ownerDoc.startGlobalIndex - 1), updatedMatches.length - 1)
            : -1;
        const nextMatch = nextLocalIdx >= 0 ? updatedMatches[nextLocalIdx] : null;
        setActiveSearchIndex(nextGlobalIdx);
        setSearchHighlight(currentEditor, findQuery, nextLocalIdx);
        if (nextMatch) {
          scrollSearchMatchIntoView(currentEditor, nextMatch);
        }
      } else {
        // 다음 일치 회차 탐색 및 자동 점프
        let running = 0;
        let nextDocTarget: { episodeId: string; localIndex: number } | null = null;
        for (const item of effectiveMatchInfo.items) {
          const adjustedCount = item.episodeId === ownerDoc.episodeId ? newCountInOwner : item.count;
          if (adjustedCount > 0 && nextGlobalIdx > running && nextGlobalIdx <= running + adjustedCount) {
            nextDocTarget = {
              episodeId: item.episodeId,
              localIndex: nextGlobalIdx - running - 1,
            };
            break;
          }
          running += adjustedCount;
        }

        if (nextDocTarget) {
          expandAncestorFolders(nextDocTarget.episodeId);
          pendingSearchJumpRef.current = {
            episodeId: nextDocTarget.episodeId,
            localIndex: nextDocTarget.localIndex,
            globalIndex: nextGlobalIdx,
          };
          setActiveSearchIndex(nextGlobalIdx);
          setSelectedEpisodeId(nextDocTarget.episodeId);
        }
      }
      return;
    }

    // searchScope === 'current'
    if (isDiffMode || !currentEditor || currentEditor.isDestroyed) return;
    const matches = findSearchMatchesInDoc(currentEditor.state.doc, findQuery);
    if (matches.length === 0) return;
    if (activeSearchIndex <= 0) {
      handleFindNext(false);
      return;
    }

    const prevIdx = Math.min(activeSearchIndex, matches.length);
    const targetMatch = matches[prevIdx - 1];
    if (!targetMatch) return;

    const selfMatchCount = countTextMatchesInHtml(
      replaceQuery
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;'),
      findQuery
    );

    if (!replaceSearchMatchInEditor(currentEditor, targetMatch, replaceQuery)) {
      return;
    }
    handleContentInput();

    const updatedMatches = findSearchMatchesInDoc(currentEditor.state.doc, findQuery);
    setTotalSearchMatches(updatedMatches.length);
    if (updatedMatches.length === 0) {
      setActiveSearchIndex(0);
      clearSearchHighlight(currentEditor);
      return;
    }

    const rawNext = prevIdx + selfMatchCount;
    const nextIdx = rawNext > updatedMatches.length ? 1 : rawNext;
    const nextMatch = updatedMatches[nextIdx - 1] || updatedMatches[0];
    setActiveSearchIndex(nextIdx);
    setSearchHighlight(currentEditor, findQuery, nextIdx - 1);
    scrollSearchMatchIntoView(currentEditor, nextMatch);
  };

  const handleReplaceAll = async () => {
    if (!findQuery) return;
    flushPendingSyncRef.current();

    const currentEditor = tiptapEditorRef.current;
    const isActiveEditorLive = Boolean(!isDiffMode && currentEditor && !currentEditor.isDestroyed);
    const getActiveLiveHtml = () => {
      if (isActiveEditorLive && currentEditor) {
        return currentEditor.getHTML();
      }
      if (!isDiffMode && editorRef.current) {
        return editorRef.current.innerHTML;
      }
      return activeEpisode?.content || '';
    };

    const targetList: Array<{ episode: Episode; originalHtml: string; matchCount: number }> = [];

    if (searchScope === 'current') {
      if (!activeEpisode || !selectedEpisodeId) return;
      const liveHtml = getActiveLiveHtml();
      const cnt =
        isActiveEditorLive && currentEditor
          ? findSearchMatchesInDoc(currentEditor.state.doc, findQuery).length
          : countTextMatchesInHtml(liveHtml, findQuery);
      if (cnt === 0) {
        showAlert('현재 문서에서 일치하는 단어가 없습니다.');
        return;
      }
      targetList.push({ episode: activeEpisode, originalHtml: liveHtml, matchCount: cnt });
    } else {
      orderedDocs.forEach(doc => {
        const isCurrentLive = doc.id === selectedEpisodeId && isActiveEditorLive && currentEditor;
        const sourceHtml =
          doc.id === selectedEpisodeId ? getActiveLiveHtml() : doc.content || '';
        const cnt = isCurrentLive
          ? findSearchMatchesInDoc(currentEditor.state.doc, findQuery).length
          : countTextMatchesInHtml(sourceHtml, findQuery);
        if (cnt > 0) {
          targetList.push({ episode: doc, originalHtml: sourceHtml, matchCount: cnt });
        }
      });

      if (targetList.length === 0) {
        showAlert('전체 문서에서 일치하는 단어가 없습니다.');
        return;
      }
    }

    const totalExpectedCount = targetList.reduce((acc, item) => acc + item.matchCount, 0);
    const confirmMsg =
      searchScope === 'current'
        ? `현재 문서('${targetList[0].episode.title || '제목 없음'}')에서 '${findQuery}'을(를) '${replaceQuery}'(으)로 모두 바꾸시겠습니까?\n(총 ${totalExpectedCount}건 치환 · 치환 전 원본이 백업 스냅샷으로 자동 저장됩니다.)`
        : `전체 문서 중 ${targetList.length}개 문서에서 '${findQuery}'을(를) '${replaceQuery}'(으)로 모두 바꾸시겠습니까?\n(총 ${totalExpectedCount}건 치환 · 변경되는 각 문서에 '일괄 바꾸기 전 백업' 스냅샷이 자동 생성됩니다.)`;

    if (!(await showConfirm(confirmMsg))) return;

    const timestamp = formatSnapshotTimestamp();
    const nowIso = new Date().toISOString();
    const snapName = `일괄 바꾸기 전 백업 (${timestamp})`;
    const snapMemo = `'${findQuery}' → '${replaceQuery}' (${
      searchScope === 'all' ? '전체 문서' : '현재 문서'
    }) 일괄 바꾸기 직전 자동 백업`;

    const dbBackupRows: Array<{
      id: string;
      episode_id: string;
      name: string;
      memo: string;
      content: string;
      char_count: number;
      version_type: Snapshot['type'];
    }> = [];

    let activeEpisodeBackupSnap: Snapshot | null = null;

    targetList.forEach(({ episode, originalHtml }) => {
      const origCharCount = getPlainTextCountsFromHtml(originalHtml).withSpaces;
      const snapId = crypto.randomUUID();
      const backupSnap: Snapshot = {
        id: snapId,
        episodeId: episode.id,
        timestamp,
        name: snapName,
        memo: snapMemo,
        content: originalHtml,
        charCount: origCharCount,
        type: 'pre_replace_backup',
        createdAt: nowIso,
      };

      if (episode.id === selectedEpisodeId) {
        activeEpisodeBackupSnap = backupSnap;
      }

      const snapKey = `novelflow_snapshots_${selectedProject.id}_${episode.id}`;
      if (!userId || isProjectCacheOwnedBy(selectedProject.id, userId)) {
        try {
          const savedRaw = safeGetItem(snapKey);
          const parsedExisting = savedRaw ? JSON.parse(savedRaw) : [];
          const existing: Snapshot[] = filterValidObjectsWithStringId<Snapshot>(parsedExisting);
          writeLocalOrWarn(snapKey, JSON.stringify([backupSnap, ...existing].slice(0, 50)));
        } catch {
          writeLocalOrWarn(snapKey, JSON.stringify([backupSnap]));
        }
      }

      dbBackupRows.push({
        id: snapId,
        episode_id: episode.id,
        name: snapName,
        memo: snapMemo,
        content: originalHtml,
        char_count: origCharCount,
        version_type: 'pre_replace_backup',
      });
    });

    if (activeEpisodeBackupSnap) {
      prependLocalSnapshot(activeEpisodeBackupSnap);
    }

    let cloudBackupFailed = false;
    if (userId && dbBackupRows.length > 0) {
      try {
        const targetEpisodeIds = dbBackupRows.map(row => row.episode_id);
        const persisted = onEnsureEpisodesPersistedRef.current
          ? await onEnsureEpisodesPersistedRef.current(targetEpisodeIds)
          : true;
        if (!persisted) {
          cloudBackupFailed = true;
        } else {
          const { error } = await supabase.from('episode_versions').insert(dbBackupRows);
          if (error) throw error;
        }
      } catch (err) {
        cloudBackupFailed = true;
        console.error('Failed to insert pre-replace backup snapshots to Supabase:', err);
      }
    }

    const replacedMap: {
      [epId: string]: { html: string; plainTextLength: number; count: number };
    } = {};
    let totalReplacedCount = 0;
    let appliedActiveViaTransaction = false;

    const liveEditorNow = tiptapEditorRef.current;
    targetList.forEach(({ episode, originalHtml }) => {
      // 현재 활성 문서는 단일 ProseMirror Transaction으로 일괄 치환하여 직후 Ctrl+Z 1회 복원 보장
      if (
        episode.id === selectedEpisodeId &&
        activeEpisodeRef.current?.id === selectedEpisodeId &&
        !isDiffModeRef.current &&
        liveEditorNow &&
        !liveEditorNow.isDestroyed
      ) {
        const txRes = replaceAllSearchMatchesInEditor(liveEditorNow, findQuery, replaceQuery);
        if (txRes.count > 0) {
          if (pendingSyncTimerRef.current !== null) {
            window.clearTimeout(pendingSyncTimerRef.current);
            pendingSyncTimerRef.current = null;
            pendingSyncEpisodeIdRef.current = null;
          }
          const nextCounts = countPlainText(txRes.plainText);
          markContentChanged();
          lastSyncedHtmlRef.current = { episodeId: selectedEpisodeId, html: txRes.html };
          setLiveCharCounts(nextCounts);
          replacedMap[episode.id] = {
            html: txRes.html,
            plainTextLength: nextCounts.withSpaces,
            count: txRes.count,
          };
          totalReplacedCount += txRes.count;
          appliedActiveViaTransaction = true;
        }
        return;
      }

      const res = replaceAllTextInHtml(originalHtml, findQuery, replaceQuery);
      if (res.count > 0) {
        replacedMap[episode.id] = res;
        totalReplacedCount += res.count;
      }
    });

    setEpisodes(prev =>
      prev.map(ep => {
        const updated = replacedMap[ep.id];
        if (!updated) return ep;
        return {
          ...ep,
          content: updated.html,
          charCount: updated.plainTextLength,
          updatedAt: nowIso,
        };
      })
    );

    if (
      !appliedActiveViaTransaction &&
      selectedEpisodeId &&
      replacedMap[selectedEpisodeId] &&
      activeEpisodeRef.current?.id === selectedEpisodeId
    ) {
      markContentChanged();
      const replacedNormalized = sanitizeAndNormalizeEditorHtml(replacedMap[selectedEpisodeId].html);
      if (!isDiffModeRef.current && liveEditorNow && !liveEditorNow.isDestroyed) {
        isHydratingRef.current = true;
        try {
          liveEditorNow.commands.setContent(replacedNormalized, { emitUpdate: false });
        } finally {
          isHydratingRef.current = false;
        }
        lastSyncedHtmlRef.current = {
          episodeId: selectedEpisodeId,
          html: liveEditorNow.getHTML(),
        };
        setLiveCharCounts(countPlainText(liveEditorNow.getText({ blockSeparator: '' })));
      }
    }

    const backupSuffix = cloudBackupFailed
      ? ' (백업 스냅샷은 이 기기에만 임시 저장되었으며 클라우드 저장에 실패했습니다.)'
      : ' (백업 스냅샷 저장됨)';
    showAlert(
      searchScope === 'current'
        ? `현재 문서에서 총 ${totalReplacedCount}건 일괄 교체가 완료되었습니다.${backupSuffix}`
        : `총 ${targetList.length}개 문서에서 ${totalReplacedCount}건 일괄 교체가 완료되었습니다.${backupSuffix}`
    );
  };

  const centerTypewriterCaret = useCallback(() => {
    if (!typewriterMode) return;

    if (typewriterRafIdRef.current) {
      cancelAnimationFrame(typewriterRafIdRef.current);
    }

    typewriterRafIdRef.current = requestAnimationFrame(() => {
      typewriterRafIdRef.current = null;
      const currentEditor = tiptapEditorRef.current;
      if (!currentEditor || currentEditor.isDestroyed) return;
      const { selection } = currentEditor.state;
      if (!selection.empty) return;

      try {
        const dom = currentEditor.view.dom as HTMLElement | null;
        if (!dom || !dom.isConnected) return;

        const safePos = Math.max(
          0,
          Math.min(selection.head, currentEditor.state.doc.content.size)
        );
        const coords = currentEditor.view.coordsAtPos(safePos);
        if (!coords || (coords.top === 0 && coords.bottom === 0)) return;

        const scrollContainer = dom.closest('.editor-scroll-container');
        if (!scrollContainer) return;

        const containerRect = scrollContainer.getBoundingClientRect();
        const containerCenterY = containerRect.top + containerRect.height / 2;
        const caretHeight = coords.bottom - coords.top;
        const caretY = coords.top + (caretHeight > 0 ? caretHeight / 2 : 12);

        const diff = caretY - containerCenterY;

        // 목표 스크롤 위치 (상단 0 이하 음수 스크롤 방어)
        const targetScrollTop = Math.max(0, scrollContainer.scrollTop + diff);

        // 허용 오차: 4px 이상 벗어나고 실제 스크롤 이동이 필요할 때만 즉각 스크롤
        if (Math.abs(diff) > 4 && Math.abs(scrollContainer.scrollTop - targetScrollTop) > 1) {
          scrollContainer.scrollTo({
            top: targetScrollTop,
            behavior: 'instant',
          });
        }
      } catch {
        // Diff 모드 전환 또는 언마운트 직전 view 접근 예외 방어
      }
    });
  }, [typewriterMode]);

  // 타이프라이터 모드 활성화 시 현재 커서 위치로 즉시 중앙 정렬
  useEffect(() => {
    if (typewriterMode) {
      const timer = setTimeout(() => {
        centerTypewriterCaret();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [typewriterMode, centerTypewriterCaret]);

  const handleSelectionChange = () => {
    saveSelection();
    if (typewriterMode) {
      centerTypewriterCaret();
    }
  };
  handleSelectionChangeRef.current = handleSelectionChange;
  centerTypewriterCaretRef.current = centerTypewriterCaret;

  const commitEditorContent = (
    targetEpisodeId: string,
    html: string,
    plainText: string,
    updatedAt?: string
  ) => {
    const counts = countPlainText(plainText);
    const charCount = counts.withSpaces;
    const nextUpdatedAt = updatedAt || new Date().toISOString();

    markContentChanged();
    lastSyncedHtmlRef.current = { episodeId: targetEpisodeId, html };

    if (activeEpisodeRef.current?.id === targetEpisodeId) {
      setLiveCharCounts(prev =>
        prev.withSpaces === counts.withSpaces && prev.withoutSpaces === counts.withoutSpaces
          ? prev
          : counts
      );
    }

    setEpisodes(prev =>
      prev.map(ep =>
        ep.id === targetEpisodeId
          ? { ...ep, content: html, charCount: charCount, updatedAt: nextUpdatedAt }
          : ep
      )
    );

    checkWordCountAutoSnapshot(targetEpisodeId, html, charCount);
  };
  commitEditorContentRef.current = commitEditorContent;

  const flushPendingEditorSync = (
    overrideEpisodeId?: string | null,
    forceCheckDiff = false,
    outDeltas?: EditorFlushDelta[]
  ): boolean => {
    const hadTimer = pendingSyncTimerRef.current !== null;
    if (hadTimer) {
      window.clearTimeout(pendingSyncTimerRef.current!);
      pendingSyncTimerRef.current = null;
    }

    const targetId =
      overrideEpisodeId ?? pendingSyncEpisodeIdRef.current ?? activeEpisodeRef.current?.id ?? null;
    pendingSyncEpisodeIdRef.current = null;
    if (!targetId) return false;

    if (!hadTimer && !forceCheckDiff) return false;
    if (isHydratingRef.current || isDiffModeRef.current) return false;
    if (hydratedEpisodeIdRef.current !== targetId) return false;

    const currentEditor = tiptapEditorRef.current;
    if (currentEditor && !currentEditor.isDestroyed) {
      const latestHtml = currentEditor.getHTML();
      if (
        !hadTimer &&
        lastSyncedHtmlRef.current.episodeId === targetId &&
        latestHtml === lastSyncedHtmlRef.current.html
      ) {
        return false;
      }
      const plainText = currentEditor.getText({ blockSeparator: '' });
      const updatedAt = new Date().toISOString();
      if (outDeltas) {
        outDeltas.push({
          episodeId: targetId,
          content: latestHtml,
          charCount: countPlainText(plainText).withSpaces,
          updatedAt,
        });
      }
      commitEditorContent(targetId, latestHtml, plainText, updatedAt);
      return true;
    } else if (editorRef.current && hadTimer) {
      const latestHtml = editorRef.current.innerHTML;
      const plainText = editorRef.current.textContent || '';
      const updatedAt = new Date().toISOString();
      if (outDeltas) {
        outDeltas.push({
          episodeId: targetId,
          content: latestHtml,
          charCount: countPlainText(plainText).withSpaces,
          updatedAt,
        });
      }
      commitEditorContent(targetId, latestHtml, plainText, updatedAt);
      return true;
    }
    return false;
  };
  flushPendingSyncRef.current = flushPendingEditorSync;

  const showManualSaveToast = useCallback(
    (
      status: 'saving' | 'saved' | 'local-only' | 'error',
      label: string,
      autoHideMs = 2000
    ) => {
      if (manualSaveToastTimerRef.current !== null) {
        window.clearTimeout(manualSaveToastTimerRef.current);
        manualSaveToastTimerRef.current = null;
      }
      setManualSaveToast({ status, label });
      if (autoHideMs > 0) {
        manualSaveToastTimerRef.current = window.setTimeout(() => {
          manualSaveToastTimerRef.current = null;
          setManualSaveToast(null);
        }, autoHideMs);
      }
    },
    []
  );

  const handleManualSave = useCallback(() => {
    flushPendingSyncRef.current(undefined, true);
    showManualSaveToast('saving', '저장 중...', 0);

    const detail: { promise?: Promise<'saved' | 'local-only' | 'error'> } = {};
    window.dispatchEvent(new CustomEvent('novelflow:save-episodes-now', { detail }));

    if (detail.promise) {
      void detail.promise
        .then(result => {
          if (result === 'saved') {
            showManualSaveToast('saved', '저장됨');
          } else if (result === 'local-only') {
            showManualSaveToast('local-only', '로컬에 저장됨');
          } else {
            showManualSaveToast('error', '저장 실패 · 재시도 필요', 3200);
          }
        })
        .catch(() => {
          showManualSaveToast('error', '저장 실패 · 재시도 필요', 3200);
        });
    } else {
      showManualSaveToast('saved', '저장됨');
    }
  }, [showManualSaveToast]);
  handleManualSaveRef.current = handleManualSave;

  const handleContentInput = () => {
    if (!selectedEpisodeId) return;
    if (pendingSyncTimerRef.current !== null) {
      window.clearTimeout(pendingSyncTimerRef.current);
      pendingSyncTimerRef.current = null;
      pendingSyncEpisodeIdRef.current = null;
    }

    const currentEditor = tiptapEditorRef.current;
    if (currentEditor && !currentEditor.isDestroyed) {
      commitEditorContent(
        selectedEpisodeId,
        currentEditor.getHTML(),
        currentEditor.getText({ blockSeparator: '' })
      );
    } else if (editorRef.current) {
      commitEditorContent(
        selectedEpisodeId,
        editorRef.current.innerHTML,
        editorRef.current.textContent || ''
      );
    } else {
      return;
    }

    if (typewriterMode) {
      centerTypewriterCaret();
    }
  };
  handleContentInputRef.current = handleContentInput;

  const themeStyles = isDark
    ? { bg: 'bg-[#0F1012]', paper: 'bg-[#161719] text-gray-200 border-white/[0.04]', toolbar: 'bg-[#161719] border-white/[0.04]', input: 'bg-[#1F2023] border-white/[0.08] text-gray-300' }
    : { bg: 'bg-[#F0F0F3]', paper: 'bg-white text-gray-800 border-black/[0.04]', toolbar: 'bg-white border-black/[0.04]', input: 'bg-[#F3F4F6] border-black/[0.08] text-gray-800' };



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
    <div
      ref={writingContainerRef}
      className="flex-1 flex h-full w-full overflow-hidden relative min-w-0"
      onScroll={preventScroll}
    >
      <style>{`
        .novela-editor-paper [contenteditable]:empty:before {
          content: attr(data-placeholder);
          color: ${isDark ? '#4B5563' : '#9CA3AF'};
          pointer-events: none;
          display: block;
        }
        .novela-editor-paper .novela-editor-content p.is-editor-empty:first-child::before {
          content: attr(data-placeholder);
          color: ${isDark ? '#4B5563' : '#9CA3AF'};
          float: left;
          height: 0;
          pointer-events: none;
        }
      `}</style>

      {/* 1. 보조 사이드바 */}
      <div className={`h-full shrink-0 flex ${isCompactPanel ? '' : 'relative'}`}>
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
          isCompactOverlay={isCompactPanel}
          containerRef={writingContainerRef}
          projectId={selectedProject.id}
        />
      </div>

      {/* 2. 메인 에디터 컨테이너 */}
      <div className={`flex-1 flex flex-col overflow-hidden min-w-0 transition-all duration-300 ${themeStyles.bg}`}>
        {activeEpisode ? (
          <>
            {/* 에디터 툴바 */}
            <EditorToolbar
              isDark={isDark}
              isFocusMode={isFocusMode}
              setIsFocusMode={setIsFocusMode}
              execFormat={(command, value) => execFormat(command, value)}
              editorFontSize={editorFontSize}
              setEditorFontSize={setEditorFontSize}
              editorFontFamily={editorFontFamily}
              currentFontFamily={currentFontFamily}
              currentFontSize={currentFontSize}
              activeFormats={activeFormats}
              editor={tiptapEditor}
              recentFontIds={recentFontIds}
              allFonts={allFonts}
              groupedFonts={groupedFonts}
              handleFontUpload={handleFontUpload}
              handleDeleteUploadedFont={handleDeleteUploadedFont}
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
              editorSaveError={editorSaveError}
              onRetryEpisodeSave={onRetryEpisodeSave}
              charCountWithSpaces={charCountWithSpaces}
              charCountWithoutSpaces={charCountWithoutSpaces}
              manuscriptPages={manuscriptPages}
              targetWordCount={targetWordCount}
              onTargetWordCountChange={onTargetWordCountChange}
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
              selectedProjectName={selectedProject.name}
              activeEpisodeIndex={activeEpisodeIndex}
              episodes={episodes}
              selectedEpisodeId={selectedEpisodeId}
              characterTooltipEnabled={characterTooltipEnabled}
              setCharacterTooltipEnabled={handleToggleCharacterTooltip}
              onTriggerCharacterExtract={() => handleTriggerCharacterExtract(false)}
              isExtractingCharacters={isExtractingCharacters}
              containerRef={writingContainerRef}
            />

            {/* QA-14: Split View 동일 회차 동시 열림 실시간 동기화 안내 배지 */}
            {isSharedEpisodeInSplit && !isDiffMode && (
              <div
                role="status"
                aria-live="polite"
                className={`px-3 py-1.5 border-b flex items-center gap-2 text-[11px] shrink-0 ${
                  isDark
                    ? 'bg-[#5E6AD2]/10 border-[#5E6AD2]/25 text-[#C7D2FE]'
                    : 'bg-[#5E6AD2]/8 border-[#5E6AD2]/20 text-[#3730A3]'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0" />
                <span className="truncate">
                  다른 분할 화면에도 같은 회차가 열려 있습니다 · 편집 내용이 실시간 동기화되며 커서 위치가 보존됩니다.
                </span>
              </div>
            )}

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
                searchScope={searchScope}
                setSearchScope={setSearchScope}
                matchedDocCount={allDocsMatchInfo.matchedDocCount}
                isFocusedPanel={isFocusedPanel}
              />
            )}

            <div className="flex-1 flex overflow-hidden">
              {isDiffMode &&
              diffTargetSnapshot &&
              (!diffTargetSnapshot.episodeId ||
                diffTargetSnapshot.episodeId === selectedEpisodeId) ? (
                /* 좌우 분할 Diff 비교 뷰 (DEF-703: 지연 로딩 분리 · DEF-P1-03: 회차 일치 가드) */
                <LazyLoadBoundary
                  variant="inline"
                  label="버전 비교"
                  isDark={isDark}
                  onClose={() => {
                    setIsDiffMode(false);
                    setDiffTargetSnapshot(null);
                  }}
                  fallback={
                    <div
                      className={`flex-1 flex items-center justify-center text-xs font-medium ${
                        isDark ? 'bg-[#0F1012] text-gray-400' : 'bg-[#F9FAFB] text-gray-600'
                      }`}
                    >
                      비교 화면을 불러오는 중...
                    </div>
                  }
                >
                  <DiffViewPane
                    isDark={isDark}
                    diffTargetSnapshot={diffTargetSnapshot}
                    activeEpisode={activeEpisode}
                    setIsDiffMode={setIsDiffMode}
                    setDiffTargetSnapshot={setDiffTargetSnapshot}
                    handleRestoreSnapshot={handleRestoreSnapshot}
                    themeStyles={themeStyles}
                  />
                </LazyLoadBoundary>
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
                  editor={tiptapEditor}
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
                />
              )}

            </div>

            <CharacterInlineHoverCard
              isDark={isDark}
              hoveredState={hoveredCharacterState}
              onMouseEnter={handleCardMouseEnter}
              onMouseLeave={handleCardMouseLeave}
              containerRef={writingContainerRef}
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

      {/* Ctrl+S 즉시 저장 경량 피드백 토스트 (포커스/IME 무간섭) */}
      {manualSaveToast && (
        <div
          role="status"
          aria-live="polite"
          className={`pointer-events-none absolute bottom-4 right-4 z-40 px-3 py-1.5 rounded-lg border shadow-lg text-xs font-semibold flex items-center gap-1.5 transition-opacity ${
            manualSaveToast.status === 'error'
              ? isDark
                ? 'bg-[#2A1517]/95 border-red-500/40 text-red-300'
                : 'bg-red-50/95 border-red-300 text-red-700'
              : manualSaveToast.status === 'saved'
                ? isDark
                  ? 'bg-[#16181D]/95 border-emerald-500/35 text-emerald-300'
                  : 'bg-white/95 border-emerald-300 text-emerald-700'
                : isDark
                  ? 'bg-[#16181D]/95 border-white/[0.12] text-gray-200'
                  : 'bg-white/95 border-black/[0.1] text-gray-700'
          }`}
        >
          {manualSaveToast.status === 'saving' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          ) : manualSaveToast.status === 'error' ? (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{manualSaveToast.label}</span>
        </div>
      )}

      {/* 3. 휴지통 모달 */}
      {showTrashModal && (
        <LazyLoadBoundary
          variant="modal"
          label="휴지통"
          isDark={isDark}
          onClose={() => setShowTrashModal(false)}
        >
          <TrashModal
            isDark={isDark}
            showTrashModal={showTrashModal}
            setShowTrashModal={setShowTrashModal}
            trashEpisodes={trashEpisodes}
            handleSidebarRestoreEpisode={handleSidebarRestoreEpisode}
            handleSidebarPermanentlyDeleteEpisode={handleSidebarPermanentlyDeleteEpisode}
            handleSidebarEmptyTrash={handleSidebarEmptyTrash}
          />
        </LazyLoadBoundary>
      )}

      {/* 4. 버전 기록(스냅샷) 모달 */}
      {showHistoryModal && (
        <LazyLoadBoundary
          variant="modal"
          label="버전 기록"
          isDark={isDark}
          onClose={() => setShowHistoryModal(false)}
        >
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
        </LazyLoadBoundary>
      )}

      {/* 5. 버전 스냅샷 이름/메모 인라인 입력 모달 */}
      {showSnapshotInputModal && (
        <LazyLoadBoundary
          variant="modal"
          label="스냅샷 저장"
          isDark={isDark}
          onClose={() => setShowSnapshotInputModal(false)}
        >
          <SnapshotInputModal
            isDark={isDark}
            showSnapshotInputModal={showSnapshotInputModal}
            setShowSnapshotInputModal={setShowSnapshotInputModal}
            snapshotInputName={snapshotInputName}
            setSnapshotInputName={setSnapshotInputName}
            snapshotInputMemo={snapshotInputMemo}
            setSnapshotInputMemo={setSnapshotInputMemo}
            confirmCreateSnapshot={confirmCreateSnapshot}
            isSubmitting={isCreatingSnapshot}
          />
        </LazyLoadBoundary>
      )}

      {/* 6. 자동 스냅샷 저장 설정 모달 */}
      {showAutoSaveModal && (
        <LazyLoadBoundary
          variant="modal"
          label="자동 저장 설정"
          isDark={isDark}
          onClose={() => setShowAutoSaveModal(false)}
        >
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
        </LazyLoadBoundary>
      )}

      {/* 7. AI 아카이브 설정·서사 변화 감지 및 요약 승인 모달 */}
      {showCharacterExtractModal && (
        <LazyLoadBoundary
          variant="modal"
          label="설정 변화 감지"
          isDark={isDark}
          onClose={() => setShowCharacterExtractModal(false)}
        >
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
          />
        </LazyLoadBoundary>
      )}
    </div>
  );
}
