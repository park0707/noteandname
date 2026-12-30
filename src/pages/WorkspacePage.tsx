import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useBlocker } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import {
  STORAGE_QUOTA_WARNING_EVENT,
  hasUnsavedLocalDraftsForUser,
  isProjectCacheOwnedBy,
  recordProjectOwners,
  safeGetItem,
  safeRemoveItem,
  safeSetItem,
} from '../lib/safeStorage';
import { fetchUserEpisodeNamingConfig } from '../lib/episodeNaming';
import {
  collectEditorFlushDeltas,
  dispatchEditorFlushSync,
  ensureUUID,
  filterValidObjectsWithStringId,
  isValidUUID,
  writeLocalOrWarn,
} from '../lib/episodeSyncUtils';
import { useEpisodesSync } from '../hooks/useEpisodesSync';
import { useArchivesSync } from '../hooks/useArchivesSync';
import { useForeshadowingsSync } from '../hooks/useForeshadowingsSync';
import { useAuth } from '../context/AuthContext';
import Sidebar from '../components/Sidebar';
import LazyLoadBoundary from '../components/LazyLoadBoundary';
import { lazyWithRetry } from '../lib/lazyWithRetry';
const CreateProjectModal = lazyWithRetry(() => import('../components/CreateProjectModal'));
const EpisodeRecoveryModal = lazyWithRetry(() => import('../components/workspace/EpisodeRecoveryModal'));
const EpisodeConflictModal = lazyWithRetry(() => import('../components/workspace/EpisodeConflictModal'));
import { Plus, FolderOpen, Trash2, AlertCircle, AlertTriangle, RefreshCw, X } from 'lucide-react';
const InfoPage = lazyWithRetry(() => import('./InfoPage'));
import { useAlertConfirm } from '../context/AlertConfirmContext';

// Import new modularized components
import WorkspaceLayoutManager from '../components/workspace/WorkspaceLayoutManager';
import type { LayoutNode, PanelNode } from '../components/workspace/layoutUtils';
import {
  findPanel,
  mapPanels,
  updatePanelState,
  splitPanel,
  closePanel,
  updateSplitRatio,
} from '../components/workspace/layoutUtils';
import type {
  Project,
  Episode,
  Node,
  CharacterHistoryLog,
  ProjectChronologyConfig,
} from '../components/workspace/types';

interface WorkspacePageProps {
  themeMode: 'dark' | 'light';
  setThemeMode?: (mode: 'dark' | 'light') => void;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

const AUX_SYNC_WARNING_EVENT = 'novelflow:aux-sync-warning';
const MIN_TARGET_WORD_COUNT = 500;
const MAX_TARGET_WORD_COUNT = 100000;

function clampTargetWordCount(value: number): number {
  if (!Number.isFinite(value)) return 5000;
  return Math.min(MAX_TARGET_WORD_COUNT, Math.max(MIN_TARGET_WORD_COUNT, Math.round(value)));
}

function sanitizeChronologyConfig(raw: unknown): ProjectChronologyConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      calendarEraName: '',
      baseStartYear: null,
      ageCountMode: 'standard',
    };
  }
  const cc = raw as Record<string, unknown>;
  const calendarEraName = typeof cc.calendarEraName === 'string' ? cc.calendarEraName : '';
  const baseStartYear =
    typeof cc.baseStartYear === 'number' && Number.isFinite(cc.baseStartYear)
      ? Math.round(cc.baseStartYear)
      : null;
  const ageCountMode =
    cc.ageCountMode === 'korean_traditional' ? 'korean_traditional' : 'standard';
  return { calendarEraName, baseStartYear, ageCountMode };
}

function reconcilePanelsEpisodeSelection(
  prev: LayoutNode,
  nextEpisodes: Episode[]
): LayoutNode {
  const validDocIds = new Set(nextEpisodes.filter(ep => !ep.isFolder).map(ep => ep.id));
  const fallbackEpId = nextEpisodes.find(ep => !ep.isFolder)?.id ?? null;

  return mapPanels(prev, panel => {
    if (panel.activeFeature === 'editor') {
      const nextSelected =
        panel.selectedEpisodeId && validDocIds.has(panel.selectedEpisodeId)
          ? panel.selectedEpisodeId
          : fallbackEpId;
      return panel.selectedEpisodeId === nextSelected
        ? panel
        : { ...panel, selectedEpisodeId: nextSelected };
    }
    if (panel.selectedEpisodeId && !validDocIds.has(panel.selectedEpisodeId)) {
      return { ...panel, selectedEpisodeId: fallbackEpId };
    }
    return panel;
  });
}

export default function WorkspacePage({ themeMode, setThemeMode }: WorkspacePageProps) {
  const { user, sessionExpired } = useAuth();
  const userId = user?.id ?? null;
  const { showAlert, showConfirm } = useAlertConfirm();
  const isDark = themeMode === 'dark';

  const [layoutTree, setLayoutTree] = useState<LayoutNode>({
    type: 'panel',
    id: 'main-panel',
    activeFeature: 'projects',
    selectedEpisodeId: null,
  });
  const [focusedPanelId, setFocusedPanelId] = useState<string>('main-panel');

  const currentFocusedPanel = findPanel(layoutTree, focusedPanelId);
  const activeFeature = currentFocusedPanel ? currentFocusedPanel.activeFeature : 'projects';

  const [projects, setProjects] = useState<Project[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [projectsFetchError, setProjectsFetchError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const selectedProjectId = selectedProject?.id ?? null;

  // 1. 인물 관계도 (AiNamingEngine 및 JamoFilter 공유 상태)
  const [relationNodes, setRelationNodes] = useState<Node[]>([]);

  // 2. 다중 탭 알림 및 전역 경고 배너 상태
  const [remoteRefreshTick, setRemoteRefreshTick] = useState(0);
  const [remoteTabUpdatedNotice, setRemoteTabUpdatedNotice] = useState(false);
  const [storageQuotaWarning, setStorageQuotaWarning] = useState(false);
  const [auxSyncWarning, setAuxSyncWarning] = useState<{
    domain: string;
    message: string;
  } | null>(null);

  // 3. 프로젝트별 목표 글자수 (WritingSpace 공유)
  const [targetWordCount, setTargetWordCount] = useState(5000);

  // 4. 캐릭터 활동 연대기(히스토리) 및 프로젝트 작중 연대표 설정 공유 상태
  const [characterHistoryLogs, setCharacterHistoryLogs] = useState<CharacterHistoryLog[]>([]);
  const [chronologyConfig, setChronologyConfig] = useState<ProjectChronologyConfig>({
    calendarEraName: '',
    baseStartYear: null,
    ageCountMode: 'standard',
  });
  const auxSyncWarningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAuxWarningAtByDomainRef = useRef<{ [domain: string]: number }>({});
  const bypassNavigationBlockerRef = useRef<boolean>(false);
  const isHandlingBlockerRef = useRef<boolean>(false);
  const loadedNodesProjectIdRef = useRef<string | null>(null);
  const hydratedNodesRef = useRef<Node[] | null>(null);
  const loadedHistoryProjectIdRef = useRef<string | null>(null);
  const hydratedHistoryRef = useRef<CharacterHistoryLog[] | null>(null);
  const loadedSettingsProjectIdRef = useRef<string | null>(null);
  const tabIdRef = useRef<string>(crypto.randomUUID());
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);
  const syncedNodeIdsRef = useRef<{ [id: string]: true }>({});
  const syncedHistoryIdsRef = useRef<{ [id: string]: true }>({});
  const selectedProjectRef = useRef<Project | null>(selectedProject);
  selectedProjectRef.current = selectedProject;
  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;
  const prevAuthenticatedUserIdRef = useRef<string | null>(userId);
  const sessionExpiredRef = useRef<boolean>(sessionExpired);
  sessionExpiredRef.current = sessionExpired;

  const resetWorkspaceForAccountMismatch = useCallback(() => {
    loadedNodesProjectIdRef.current = null;
    hydratedNodesRef.current = null;
    syncedNodeIdsRef.current = {};
    loadedHistoryProjectIdRef.current = null;
    hydratedHistoryRef.current = null;
    syncedHistoryIdsRef.current = {};
    loadedSettingsProjectIdRef.current = null;
    setSelectedProject(null);
    setRelationNodes([]);
    setCharacterHistoryLogs([]);
    setTargetWordCount(5000);
    setChronologyConfig({
      calendarEraName: '',
      baseStartYear: null,
      ageCountMode: 'standard',
    });
    setRemoteTabUpdatedNotice(false);
    setAuxSyncWarning(null);
    setLayoutTree({
      type: 'panel',
      id: 'main-panel',
      activeFeature: 'projects',
      selectedEpisodeId: null,
    });
    setFocusedPanelId('main-panel');
  }, []);

  useEffect(() => {
    if (userId) {
      bypassNavigationBlockerRef.current = false;
      // SEC-01: 동일 인스턴스 내에서 userId가 다른 계정으로 전환된 경우 즉시 5개 도메인·선택 프로젝트 강제 초기화
      if (
        prevAuthenticatedUserIdRef.current !== null &&
        prevAuthenticatedUserIdRef.current !== userId
      ) {
        setProjects([]);
        resetWorkspaceForAccountMismatch();
      }
      prevAuthenticatedUserIdRef.current = userId;
    }
  }, [userId, resetWorkspaceForAccountMismatch]);

  const notifyOtherTabsSaved = useCallback((projectId: string) => {
    try {
      broadcastChannelRef.current?.postMessage({
        type: 'REMOTE_TAB_SAVED',
        projectId,
        tabId: tabIdRef.current,
        timestamp: Date.now(),
      });
    } catch {
      // BroadcastChannel 미지원 또는 닫힌 상태 무시
    }
  }, []);

  // 동일 프로젝트 다중 탭 변경 감지 (BroadcastChannel)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('novelflow_workspace_sync');
    broadcastChannelRef.current = channel;

    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; projectId?: string; tabId?: string } | null;
      if (
        msg?.type === 'REMOTE_TAB_SAVED' &&
        msg.tabId &&
        msg.tabId !== tabIdRef.current &&
        msg.projectId &&
        selectedProjectRef.current?.id === msg.projectId
      ) {
        setRemoteTabUpdatedNotice(true);
      }
    };

    return () => {
      if (broadcastChannelRef.current === channel) {
        broadcastChannelRef.current = null;
      }
      channel.close();
    };
  }, []);

  const reportAuxSyncError = useCallback((domain: string, customMessage?: string) => {
    const message =
      customMessage ||
      `${domain} 서버 동기화에 실패했습니다. (로컬에 임시 보관 중 · 네트워크 또는 로그인 상태를 확인해 주세요)`;
    const throttleKey = `${domain}::${message}`;
    const now = Date.now();
    const lastAt = lastAuxWarningAtByDomainRef.current[throttleKey] ?? 0;
    if (now - lastAt < 4000) return;
    lastAuxWarningAtByDomainRef.current[throttleKey] = now;

    setAuxSyncWarning({ domain, message });

    if (auxSyncWarningTimerRef.current) {
      clearTimeout(auxSyncWarningTimerRef.current);
    }
    auxSyncWarningTimerRef.current = setTimeout(() => {
      auxSyncWarningTimerRef.current = null;
      setAuxSyncWarning(prev => (prev?.domain === domain && prev?.message === message ? null : prev));
    }, 8000);
  }, []);

  const clearAuxSyncError = useCallback((domain: string) => {
    const prefix = `${domain}::`;
    Object.keys(lastAuxWarningAtByDomainRef.current).forEach(key => {
      if (key === domain || key.startsWith(prefix)) {
        delete lastAuxWarningAtByDomainRef.current[key];
      }
    });
    setAuxSyncWarning(prev => (prev?.domain === domain ? null : prev));
  }, []);

  // QA-07 & QA-13: localStorage 용량 부족(세션당 1회) 및 하위 컴포넌트 보조 DB 동기화 실패 경고 수신
  useEffect(() => {
    const handleStorageQuotaExceeded = () => {
      setStorageQuotaWarning(true);
    };
    const handleAuxSyncWarningEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ domain?: string; message?: string }>).detail;
      if (detail?.domain) {
        reportAuxSyncError(detail.domain, detail.message);
      }
    };
    window.addEventListener(STORAGE_QUOTA_WARNING_EVENT, handleStorageQuotaExceeded);
    window.addEventListener(AUX_SYNC_WARNING_EVENT, handleAuxSyncWarningEvent);
    return () => {
      window.removeEventListener(STORAGE_QUOTA_WARNING_EVENT, handleStorageQuotaExceeded);
      window.removeEventListener(AUX_SYNC_WARNING_EVENT, handleAuxSyncWarningEvent);
      if (auxSyncWarningTimerRef.current) {
        clearTimeout(auxSyncWarningTimerRef.current);
        auxSyncWarningTimerRef.current = null;
      }
    };
  }, [reportAuxSyncError]);

  // 프로젝트 변경·해제 시 타 탭 갱신 배너 · 보조 경고 초기화
  useEffect(() => {
    setRemoteTabUpdatedNotice(false);
    setAuxSyncWarning(null);
    lastAuxWarningAtByDomainRef.current = {};
  }, [selectedProjectId]);

  const handleReconcileLayoutEpisodes = useCallback((nextEpisodes: Episode[]) => {
    setLayoutTree(prev => reconcilePanelsEpisodeSelection(prev, nextEpisodes));
  }, []);

  const handleClearLayoutEpisodeSelection = useCallback(() => {
    setLayoutTree(prev =>
      mapPanels(prev, panel =>
        panel.selectedEpisodeId === null ? panel : { ...panel, selectedEpisodeId: null }
      )
    );
  }, []);

  const handleArchiveIdsRemapped = useCallback(
    (projectId: string, archIdRemap: { [oldId: string]: string }) => {
      // 연결된 로컬 연대기·관계도 노드·유사도 무시 쌍의 아카이브 ID 동시 치환
      const historyKey = `novelflow_char_history_${projectId}`;
      try {
        const rawHist = safeGetItem(historyKey);
        if (rawHist) {
          const parsedHist = filterValidObjectsWithStringId<CharacterHistoryLog>(
            JSON.parse(rawHist)
          );
          if (parsedHist.length > 0) {
            const remappedHist = parsedHist.map(l =>
              archIdRemap[l.characterId] ? { ...l, characterId: archIdRemap[l.characterId] } : l
            );
            writeLocalOrWarn(historyKey, JSON.stringify(remappedHist));
            setCharacterHistoryLogs(prev =>
              prev.map(l =>
                archIdRemap[l.characterId] ? { ...l, characterId: archIdRemap[l.characterId] } : l
              )
            );
          }
        }
      } catch (e) {
        console.error(e);
      }

      const nodesKey = `novelflow_nodes_${projectId}`;
      try {
        const rawNodes = safeGetItem(nodesKey);
        if (rawNodes) {
          const parsedNodes = filterValidObjectsWithStringId<Node>(JSON.parse(rawNodes));
          if (parsedNodes.length > 0) {
            const remappedNodes = parsedNodes.map(n =>
              n.archiveItemId && archIdRemap[n.archiveItemId]
                ? { ...n, archiveItemId: archIdRemap[n.archiveItemId] }
                : n
            );
            writeLocalOrWarn(nodesKey, JSON.stringify(remappedNodes));
            setRelationNodes(prev =>
              prev.map(n =>
                n.archiveItemId && archIdRemap[n.archiveItemId]
                  ? { ...n, archiveItemId: archIdRemap[n.archiveItemId] }
                  : n
              )
            );
          }
        }
      } catch (e) {
        console.error(e);
      }

      const ignoredSimKey = `novelflow_ignored_similarity_${projectId}`;
      try {
        const rawPairs = safeGetItem(ignoredSimKey);
        if (rawPairs) {
          const parsedRawPairs = JSON.parse(rawPairs);
          if (Array.isArray(parsedRawPairs)) {
            const parsedPairs = parsedRawPairs.filter((p): p is string => typeof p === 'string');
            const remappedPairs = parsedPairs.map(pairKey => {
              const parts = pairKey.split('__');
              if (parts.length !== 2) return pairKey;
              const [a, b] = parts;
              return [archIdRemap[a] || a, archIdRemap[b] || b].sort().join('__');
            });
            writeLocalOrWarn(ignoredSimKey, JSON.stringify(remappedPairs));
          }
        }
      } catch (e) {
        console.error(e);
      }
    },
    []
  );

  // 도메인별 클라우드/로컬 동기화 커스텀 훅 3종 (Step B)
  const {
    episodes,
    setEpisodes,
    episodesRef,
    trashEpisodes,
    setTrashEpisodes,
    editorSaveStatus,
    editorSaveError,
    editorSaveStatusRef,
    pendingEpisodesSaveRef,
    episodeSaveConflict,
    episodeSaveConflictRef,
    isResolvingSaveConflict,
    saveConflictError,
    episodeRecoveryConflict,
    episodeRecoveryConflictRef,
    isResolvingRecovery,
    recoveryError,
    flushPendingEpisodes,
    flushPendingLocalEpisodesSave,
    flushEditorDeltasSync,
    handleEnsureEpisodesPersisted,
    handleEpisodesSoftDeleted,
    handleEpisodesRestored,
    handleRetryEpisodeSave,
    retryEpisodesIfLoadFailedOrError,
    handleOverwriteServerConflict,
    handleLoadServerLatestConflict,
    handleRecoverLocalEpisodes,
    handleLoadServerEpisodes,
  } = useEpisodesSync({
    selectedProjectId,
    userId,
    userIdRef,
    selectedProjectRef,
    remoteRefreshTick,
    notifyOtherTabsSaved,
    onReconcileLayout: handleReconcileLayoutEpisodes,
    onClearLayoutEpisodeSelection: handleClearLayoutEpisodeSelection,
  });

  const {
    archiveItems,
    setArchiveItems,
    getArchiveItems,
    waitForArchiveSync,
  } = useArchivesSync({
    selectedProjectId,
    userId,
    remoteRefreshTick,
    selectedProjectRef,
    notifyOtherTabsSaved,
    reportAuxSyncError,
    clearAuxSyncError,
    onArchiveIdsRemapped: handleArchiveIdsRemapped,
  });

  const {
    foreshadowings,
    setForeshadowings,
    retryForeshadowingsLoadIfFailed,
  } = useForeshadowingsSync({
    selectedProjectId,
    userId,
    remoteRefreshTick,
    selectedProjectRef,
    notifyOtherTabsSaved,
    reportAuxSyncError,
    clearAuxSyncError,
  });


  // 프로젝트 목록 불러오기
  const fetchProjects = useCallback(async () => {
    setLoadingProjects(true);
    setProjectsFetchError(null);

    if (!userId) {
      if (sessionExpiredRef.current) {
        setLoadingProjects(false);
        return;
      }
      setProjects([]);
      setLoadingProjects(false);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('projects')
        .select('*')
        .order('updated_at', { ascending: false });

      if (error) {
        console.error('Failed to fetch projects:', error);
        setProjects([]);
        setProjectsFetchError('프로젝트 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
      } else {
        const fetchedProjects = (data as Project[]) || [];
        setProjects(fetchedProjects);
        // SEC-01: 조회된 프로젝트의 소유자 매핑 기록
        recordProjectOwners(
          userId,
          fetchedProjects.map(p => p.id)
        );

        // SEC-01: 현재 선택된 프로젝트가 현재 계정의 프로젝트 목록에 없거나 user_id가 불일치하면 즉시 해제 및 상태 초기화
        const currentSelected = selectedProjectRef.current;
        if (currentSelected) {
          const ownedMatch = fetchedProjects.find(
            p => p.id === currentSelected.id && (!p.user_id || p.user_id === userId)
          );
          if (!ownedMatch) {
            resetWorkspaceForAccountMismatch();
          }
        }

        // #7: 새로고침(F5) 시 직전 작업 중이던 프로젝트를 자동 복원
        if (!selectedProjectRef.current && userId) {
          const lastProjectId = safeGetItem(`novelflow_last_project_id_${userId}`);
          if (lastProjectId) {
            const matched = fetchedProjects.find(
              p => p.id === lastProjectId && (!p.user_id || p.user_id === userId)
            );
            if (matched) {
              setSelectedProject(matched);
            } else {
              safeRemoveItem(`novelflow_last_project_id_${userId}`);
            }
          }
        }
      }
    } catch (err) {
      console.error('Unexpected error fetching projects:', err);
      setProjects([]);
      setProjectsFetchError('프로젝트 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setLoadingProjects(false);
    }
  }, [userId, resetWorkspaceForAccountMismatch]);

  useEffect(() => {
    fetchProjects();
  }, [fetchProjects]);

  // 유저 전역 회차 자동 제목 설정 사전 로드 (모든 작품 공통 · 클라우드 동기화)
  useEffect(() => {
    if (!userId) return;
    void fetchUserEpisodeNamingConfig(userId);
  }, [userId]);

  // 프로젝트 선택 시 목표 글자수·작중 연대표 로드 및 Supabase 동기화
  useEffect(() => {
    if (!selectedProjectId) {
      loadedSettingsProjectIdRef.current = null;
      return;
    }

    if (!userId) return;
    // SEC-01: 타 계정 소유 프로젝트의 설정 로드·로컬 캐시 읽기 차단
    if (
      selectedProjectRef.current?.id === selectedProjectId &&
      selectedProjectRef.current.user_id &&
      selectedProjectRef.current.user_id !== userId
    ) {
      return;
    }

    let isCancelled = false;
    loadedSettingsProjectIdRef.current = null;

    const settingsKey = `novelflow_project_settings_${selectedProjectId}`;
    const canUseLocalCache = isProjectCacheOwnedBy(selectedProjectId, userId);
    let localWordCount = 5000;
    let localChronology: ProjectChronologyConfig = {
      calendarEraName: '',
      baseStartYear: null,
      ageCountMode: 'standard',
    };
    let existingSettingsObj: Record<string, unknown> = {};

    if (canUseLocalCache) {
      try {
        const parsed = JSON.parse(safeGetItem(settingsKey) || '{}');
        existingSettingsObj =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        if (
          typeof existingSettingsObj.targetWordCount === 'number' &&
          Number.isFinite(existingSettingsObj.targetWordCount) &&
          existingSettingsObj.targetWordCount > 0
        ) {
          localWordCount = clampTargetWordCount(existingSettingsObj.targetWordCount);
        }
        if (
          existingSettingsObj.chronologyConfig &&
          typeof existingSettingsObj.chronologyConfig === 'object'
        ) {
          localChronology = sanitizeChronologyConfig(existingSettingsObj.chronologyConfig);
        }
      } catch {
        // 파싱 실패 시 기본값 유지
      }
    }

    setTargetWordCount(localWordCount);
    setChronologyConfig(localChronology);

    const syncProjectSettingsFromDb = async () => {
      try {
        const { data, error } = await supabase
          .from('projects')
          .select('target_word_count, chronology_config')
          .eq('id', selectedProjectId)
          .single();

        if (isCancelled || error) return;

        const hasDbWordCount =
          typeof data?.target_word_count === 'number' &&
          Number.isFinite(data.target_word_count) &&
          data.target_word_count > 0;
        const hasDbChronology =
          data?.chronology_config != null &&
          typeof data.chronology_config === 'object' &&
          !Array.isArray(data.chronology_config);

        const resolvedWordCount = hasDbWordCount
          ? clampTargetWordCount(data.target_word_count)
          : localWordCount;
        const resolvedChronology: ProjectChronologyConfig = hasDbChronology
          ? sanitizeChronologyConfig(data.chronology_config)
          : localChronology;

        setTargetWordCount(resolvedWordCount);
        setChronologyConfig(resolvedChronology);

        if (canUseLocalCache) {
          writeLocalOrWarn(
            settingsKey,
            JSON.stringify({
              ...existingSettingsObj,
              targetWordCount: resolvedWordCount,
              chronologyConfig: resolvedChronology,
            })
          );
        }

        // DB 컬럼이 NULL(미저장)이면 로컬/확정 기본값을 최초 1회 DB로 이관
        if (!hasDbWordCount || !hasDbChronology) {
          const initialPayload: Record<string, unknown> = {};
          if (!hasDbWordCount) initialPayload.target_word_count = resolvedWordCount;
          if (!hasDbChronology) initialPayload.chronology_config = resolvedChronology;
          await supabase.from('projects').update(initialPayload).eq('id', selectedProjectId);
        }
      } catch (err) {
        console.error('Failed to sync project settings from Supabase:', err);
      } finally {
        if (!isCancelled) {
          loadedSettingsProjectIdRef.current = selectedProjectId;
        }
      }
    };

    syncProjectSettingsFromDb();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId]);

  // 목표 글자 수·작중 연대표 변경 시 로컬스토리지 & Supabase projects 동기화
  useEffect(() => {
    if (!selectedProjectId || loadedSettingsProjectIdRef.current !== selectedProjectId) return;
    const canUseLocalCache = !userId || isProjectCacheOwnedBy(selectedProjectId, userId);

    const settingsKey = `novelflow_project_settings_${selectedProjectId}`;
    if (canUseLocalCache) {
      let existing: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(safeGetItem(settingsKey) || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existing = parsed as Record<string, unknown>;
        }
      } catch {
        existing = {};
      }
      writeLocalOrWarn(
        settingsKey,
        JSON.stringify({
          ...existing,
          targetWordCount,
          chronologyConfig,
        })
      );
    }

    if (!userId) return;

    const timer = setTimeout(async () => {
      try {
        const { error } = await supabase
          .from('projects')
          .update({
            target_word_count: targetWordCount,
            chronology_config: chronologyConfig,
          })
          .eq('id', selectedProjectId);
        if (error) throw error;
        clearAuxSyncError('작품 설정');
      } catch (err) {
        console.error('Failed to update project settings in Supabase:', err);
        reportAuxSyncError('작품 설정');
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [targetWordCount, chronologyConfig, selectedProjectId, userId, reportAuxSyncError, clearAuxSyncError]);

  const handleChronologyConfigChange = useCallback(
    (nextConfig: ProjectChronologyConfig) => {
      setChronologyConfig(nextConfig);
    },
    []
  );

  const handleTargetWordCountChange = useCallback((nextCount: number) => {
    setTargetWordCount(clampTargetWordCount(nextCount));
  }, []);

  // 프로젝트 선택 시 마지막 프로젝트/작업 화면(feature·회차) 복원 및 기록 (#7)
  useEffect(() => {
    if (selectedProjectId) {
      const canUseLocalCache =
        !userIdRef.current || isProjectCacheOwnedBy(selectedProjectId, userIdRef.current);
      if (userIdRef.current && canUseLocalCache) {
        safeSetItem(`novelflow_last_project_id_${userIdRef.current}`, selectedProjectId);
      }
      let restoredFeature = 'editor';
      let restoredEpisodeId: string | null = null;
      const savedStateRaw = canUseLocalCache
        ? safeGetItem(`novelflow_last_workspace_state_${selectedProjectId}`)
        : null;
      if (savedStateRaw) {
        try {
          const parsed = JSON.parse(savedStateRaw) as {
            activeFeature?: unknown;
            selectedEpisodeId?: unknown;
          };
          const allowedFeatures = new Set([
            'editor',
            'archive',
            'history',
            'naming',
            'relations',
            'worldmap',
          ]);
          if (typeof parsed.activeFeature === 'string' && allowedFeatures.has(parsed.activeFeature)) {
            restoredFeature = parsed.activeFeature;
          }
          if (typeof parsed.selectedEpisodeId === 'string' && parsed.selectedEpisodeId) {
            restoredEpisodeId = parsed.selectedEpisodeId;
          }
        } catch {
          // 손상된 마지막 작업 상태 무시
        }
      }
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: restoredFeature,
        selectedEpisodeId: restoredEpisodeId,
      });
      setFocusedPanelId('main-panel');
    } else {
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: 'projects',
        selectedEpisodeId: null,
      });
      setFocusedPanelId('main-panel');
    }
  }, [selectedProjectId]);

  // 현재 활성 기능/회차 상태를 프로젝트별로 기록해 새로고침(F5) 후 동일 위치로 복원 (#7)
  useEffect(() => {
    if (!selectedProjectId) return;
    if (userIdRef.current && !isProjectCacheOwnedBy(selectedProjectId, userIdRef.current)) return;
    const panel = findPanel(layoutTree, focusedPanelId);
    if (!panel || panel.activeFeature === 'projects') return;
    safeSetItem(
      `novelflow_last_workspace_state_${selectedProjectId}`,
      JSON.stringify({
        activeFeature: panel.activeFeature,
        selectedEpisodeId: panel.selectedEpisodeId ?? null,
      })
    );
  }, [selectedProjectId, layoutTree, focusedPanelId]);

  // 목록 이동·로고 클릭·로그아웃 직전 미저장 원고 플러시 및 실패 시 사용자 확인 가드
  const handleFlushBeforeLeave = useCallback(
    async (actionLabel: string): Promise<boolean> => {
      const hadPendingEditor = dispatchEditorFlushSync();
      if (hadPendingEditor) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      flushPendingLocalEpisodesSave();
      const signOutCacheNotice =
        actionLabel === '로그아웃'
          ? '\n로그아웃 시 브라우저 임시 원고도 함께 삭제됩니다.'
          : '';
      if (episodeRecoveryConflictRef.current || episodeSaveConflictRef.current) {
        return showConfirm(
          `아직 충돌 해결이 완료되지 않은 원고가 있습니다. 그래도 ${actionLabel}하시겠습니까?${signOutCacheNotice}`
        );
      }
      if (!pendingEpisodesSaveRef.current && editorSaveStatusRef.current === 'saved') {
        // SEC-02: 프로젝트 목록 화면이나 타 프로젝트에 미동기화 임시 원고가 남아 있을 때 로그아웃 무경고 유실 차단
        if (actionLabel === '로그아웃' && hasUnsavedLocalDraftsForUser(userIdRef.current)) {
          return showConfirm(
            `아직 서버에 저장되지 않은 원고가 있습니다. 그래도 ${actionLabel}하시겠습니까?${signOutCacheNotice}`
          );
        }
        return true;
      }
      const ok = pendingEpisodesSaveRef.current
        ? await flushPendingEpisodes({ reloadAfterOfflineFlush: false })
        : false;
      if (ok) {
        if (actionLabel === '로그아웃' && hasUnsavedLocalDraftsForUser(userIdRef.current)) {
          return showConfirm(
            `아직 서버에 저장되지 않은 원고가 있습니다. 그래도 ${actionLabel}하시겠습니까?${signOutCacheNotice}`
          );
        }
        return true;
      }
      return showConfirm(
        `아직 서버에 저장되지 않은 원고가 있습니다. 그래도 ${actionLabel}하시겠습니까?${signOutCacheNotice}`
      );
    },
    [
      flushPendingEpisodes,
      flushPendingLocalEpisodesSave,
      showConfirm,
      pendingEpisodesSaveRef,
      episodeSaveConflictRef,
      episodeRecoveryConflictRef,
      editorSaveStatusRef,
    ]
  );

  // 브라우저 뒤로가기/앞으로가기 및 SPA 라우트 이탈 차단 가드 (react-router-dom v7 Data Router useBlocker)
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (currentLocation.pathname === nextLocation.pathname) return false;
    if (bypassNavigationBlockerRef.current) return false;
    const navState = nextLocation.state as { bypassUnsavedGuard?: boolean } | null;
    if (navState?.bypassUnsavedGuard) return false;

    const hadPendingEditor = dispatchEditorFlushSync();
    flushPendingLocalEpisodesSave();
    return (
      Boolean(episodeRecoveryConflictRef.current) ||
      Boolean(episodeSaveConflictRef.current) ||
      hadPendingEditor ||
      pendingEpisodesSaveRef.current ||
      editorSaveStatusRef.current !== 'saved'
    );
  });

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      isHandlingBlockerRef.current = false;
      return;
    }
    if (isHandlingBlockerRef.current) return;
    isHandlingBlockerRef.current = true;

    void (async () => {
      try {
        // 0~200ms 에디터 동기 플러시가 React state에 반영되도록 1틱 대기
        await new Promise(resolve => setTimeout(resolve, 0));
        flushPendingLocalEpisodesSave();

        if (episodeRecoveryConflictRef.current || episodeSaveConflictRef.current) {
          const confirmed = await showConfirm(
            '아직 충돌 해결이 완료되지 않은 원고가 있습니다. 그래도 페이지를 벗어나시겠습니까?'
          );
          if (confirmed) {
            blocker.proceed();
          } else {
            blocker.reset();
          }
          return;
        }

        const needsFlush =
          pendingEpisodesSaveRef.current || editorSaveStatusRef.current !== 'saved';
        if (needsFlush) {
          const ok = pendingEpisodesSaveRef.current
            ? await flushPendingEpisodes({ reloadAfterOfflineFlush: false })
            : false;
          if (ok) {
            blocker.proceed();
            return;
          }
          const confirmed = await showConfirm(
            '아직 서버에 저장되지 않은 원고가 있습니다. 그래도 페이지를 벗어나시겠습니까?'
          );
          if (confirmed) {
            blocker.proceed();
          } else {
            blocker.reset();
          }
          return;
        }

        blocker.proceed();
      } finally {
        isHandlingBlockerRef.current = false;
      }
    })();
  }, [
    blocker,
    flushPendingEpisodes,
    flushPendingLocalEpisodesSave,
    showConfirm,
    pendingEpisodesSaveRef,
    editorSaveStatusRef,
    episodeSaveConflictRef,
    episodeRecoveryConflictRef,
  ]);

  // 미저장 상태 이탈 경고(beforeunload), 탭 백그라운드 플러시(visibilitychange), 온라인 복구(online)
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // DEF-P1-01: 0~200ms 에디터 디바운스 대기 델타를 동기 수집해 로컬 백업 및 dirty 메타에 즉시 반영
      const { hadPending, deltas } = collectEditorFlushDeltas();
      if (deltas.length > 0) {
        flushEditorDeltasSync(deltas);
      }
      flushPendingLocalEpisodesSave();
      if (
        hadPending ||
        deltas.length > 0 ||
        pendingEpisodesSaveRef.current ||
        editorSaveStatusRef.current === 'saving' ||
        editorSaveStatusRef.current === 'error'
      ) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        const { deltas } = collectEditorFlushDeltas();
        if (deltas.length > 0) {
          flushEditorDeltasSync(deltas);
        }
        flushPendingLocalEpisodesSave();
        if (pendingEpisodesSaveRef.current) {
          void flushPendingEpisodes();
        }
      }
    };

    // 모바일 iOS Safari/WebKit 대응: beforeunload 대신 pagehide에서 동기 로컬 백업 및 즉시 플러시 보장
    const handlePageHide = () => {
      const { deltas } = collectEditorFlushDeltas();
      if (deltas.length > 0) {
        flushEditorDeltasSync(deltas);
      }
      flushPendingLocalEpisodesSave();
      if (pendingEpisodesSaveRef.current) {
        void flushPendingEpisodes();
      }
    };

    const handleOnline = () => {
      const projectId = selectedProjectRef.current?.id;
      if (!projectId || !userIdRef.current) return;

      retryEpisodesIfLoadFailedOrError(projectId);
      retryForeshadowingsLoadIfFailed(projectId);
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      flushPendingLocalEpisodesSave();
    };
  }, [
    flushPendingEpisodes,
    flushPendingLocalEpisodesSave,
    flushEditorDeltasSync,
    retryEpisodesIfLoadFailedOrError,
    retryForeshadowingsLoadIfFailed,
    pendingEpisodesSaveRef,
    editorSaveStatusRef,
  ]);

  // 인물 관계도 노드 데이터 로드
  useEffect(() => {
    if (!selectedProjectId) {
      loadedNodesProjectIdRef.current = null;
      hydratedNodesRef.current = null;
      syncedNodeIdsRef.current = {};
      setRelationNodes([]);
      return;
    }

    if (!userId) return;
    if (
      selectedProjectRef.current?.id === selectedProjectId &&
      selectedProjectRef.current.user_id &&
      selectedProjectRef.current.user_id !== userId
    ) {
      return;
    }

    let isCancelled = false;
    loadedNodesProjectIdRef.current = null;
    hydratedNodesRef.current = null;
    syncedNodeIdsRef.current = {};

    const loadNodes = async () => {
      const nodesKey = `novelflow_nodes_${selectedProjectId}`;
      const nodesSyncedKey = `novelflow_nodes_db_synced_${selectedProjectId}`;
      const canUseLocalCache = isProjectCacheOwnedBy(selectedProjectId, userId);

      // Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('nodes')
          .select('*')
          .eq('project_id', selectedProjectId);

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          let localNodeMap: { [key: string]: Node } = {};
          if (canUseLocalCache) {
            try {
              const localRaw = safeGetItem(nodesKey);
              if (localRaw) {
                const parsedLocalNodes = JSON.parse(localRaw);
                filterValidObjectsWithStringId<Node>(parsedLocalNodes).forEach(n => {
                  localNodeMap[n.id] = n;
                });
              }
            } catch {
              localNodeMap = {};
            }
          }

          const dbNodes: Node[] = data.map(d => {
            const localBackup = localNodeMap[d.id];
            return {
              id: d.id,
              name: d.name,
              x: d.x,
              y: d.y,
              color: d.color,
              summary: localBackup?.summary,
              description: localBackup?.description,
              archiveItemId: d.archive_item_id || localBackup?.archiveItemId || undefined,
            };
          });
          const nextNodeIds: { [id: string]: true } = {};
          dbNodes.forEach(n => {
            nextNodeIds[n.id] = true;
          });
          syncedNodeIdsRef.current = nextNodeIds;
          hydratedNodesRef.current = dbNodes;
          setRelationNodes(dbNodes);
          if (canUseLocalCache) {
            writeLocalOrWarn(nodesKey, JSON.stringify(dbNodes));
            writeLocalOrWarn(nodesSyncedKey, '1');
          }
        } else {
          const alreadySynced = canUseLocalCache && safeGetItem(nodesSyncedKey) === '1';
          if (alreadySynced || !canUseLocalCache) {
            const emptyNodes: Node[] = [];
            hydratedNodesRef.current = emptyNodes;
            setRelationNodes(emptyNodes);
            if (canUseLocalCache) {
              writeLocalOrWarn(nodesKey, '[]');
            }
          } else {
            // 최초 1회: 로컬스토리지 복구(비UUID ID 정규화 및 SEC-03 원소 shape 필터 포함), 없으면 빈 배열
            const saved = safeGetItem(nodesKey);
            let rawNodes: Node[] = [];
            if (saved !== null) {
              try {
                const parsed = JSON.parse(saved);
                rawNodes = filterValidObjectsWithStringId<Node>(parsed);
              } catch (e) {
                console.error(e);
              }
            }

            const nodeIdRemap: { [oldId: string]: string } = {};
            const normalizedNodes: Node[] = rawNodes.map(n => {
              if (isValidUUID(n.id)) return n;
              const nextId = crypto.randomUUID();
              nodeIdRemap[n.id] = nextId;
              return { ...n, id: nextId };
            });

            if (Object.keys(nodeIdRemap).length > 0) {
              const linksKey = `novelflow_relation_links_${selectedProjectId}`;
              try {
                const savedLinks = safeGetItem(linksKey);
                if (savedLinks) {
                  const parsedLinks = JSON.parse(savedLinks);
                  if (Array.isArray(parsedLinks)) {
                    const validLinks = parsedLinks.filter(
                      (l): l is { from?: string; to?: string } =>
                        Boolean(l) && typeof l === 'object' && !Array.isArray(l)
                    );
                    const remappedLinks = validLinks.map(l => ({
                      ...l,
                      from: l.from && nodeIdRemap[l.from] ? nodeIdRemap[l.from] : l.from,
                      to: l.to && nodeIdRemap[l.to] ? nodeIdRemap[l.to] : l.to,
                    }));
                    writeLocalOrWarn(linksKey, JSON.stringify(remappedLinks));
                  }
                }
              } catch (e) {
                console.error(e);
              }
            }

            hydratedNodesRef.current = normalizedNodes;
            setRelationNodes(normalizedNodes);
            writeLocalOrWarn(nodesKey, JSON.stringify(normalizedNodes));

            if (normalizedNodes.length > 0) {
              await waitForArchiveSync();
              const validArchiveIds = new Set(
                getArchiveItems().filter(a => isValidUUID(a.id)).map(a => a.id)
              );
              const upsertData = normalizedNodes.map(n => ({
                id: n.id,
                project_id: selectedProjectId,
                name: n.name,
                x: Math.round(n.x),
                y: Math.round(n.y),
                color: n.color,
                archive_item_id:
                  n.archiveItemId && validArchiveIds.has(n.archiveItemId)
                    ? n.archiveItemId
                    : null,
              }));
              const { error: initNodeErr } = await supabase.from('nodes').upsert(upsertData);
              if (!initNodeErr) {
                const nextNodeIds: { [id: string]: true } = {};
                upsertData.forEach(n => {
                  nextNodeIds[n.id] = true;
                });
                syncedNodeIdsRef.current = nextNodeIds;
              }
            }
            writeLocalOrWarn(nodesSyncedKey, '1');
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load nodes from Supabase, fallback:', err);
        let fallbackNodes: Node[] = [];
        const saved = canUseLocalCache ? safeGetItem(nodesKey) : null;
        if (saved) {
          try {
            const parsedNodes = JSON.parse(saved);
            fallbackNodes = filterValidObjectsWithStringId<Node>(parsedNodes);
          } catch (e) {
            console.error(e);
            fallbackNodes = [];
          }
        }
        // DEF-P1-06: 로컬 폴백 배열을 hydratedNodesRef와 동일 참조로 고정해 무편집 자동 upsert 방지
        hydratedNodesRef.current = fallbackNodes;
        setRelationNodes(fallbackNodes);
      } finally {
        if (!isCancelled) {
          loadedNodesProjectIdRef.current = selectedProjectId;
        }
      }
    };

    loadNodes();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId, remoteRefreshTick, getArchiveItems, waitForArchiveSync]);

  // 인물 관계도 노드 데이터 변경 시 자동 저장 (로컬 즉시 + Supabase 디바운스 Upsert & 명시적 삭제 ID 정밀 Delete)
  useEffect(() => {
    if (!selectedProjectId || loadedNodesProjectIdRef.current !== selectedProjectId) return;
    if (hydratedNodesRef.current === relationNodes) return;

    let isCancelled = false;
    const projectId = selectedProjectId;
    const nodesKey = `novelflow_nodes_${projectId}`;
    if (!userId || isProjectCacheOwnedBy(projectId, userId)) {
      writeLocalOrWarn(nodesKey, JSON.stringify(relationNodes));
    }

    if (!userId) return;

    const timer = setTimeout(async () => {
      if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedNodesProjectIdRef.current !== projectId) return;
      try {
        await waitForArchiveSync();
        if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedNodesProjectIdRef.current !== projectId) return;

        let didWrite = false;
        const currentIdSet = new Set<string>();

        if (relationNodes.length > 0) {
          const validArchiveIds = new Set(
            getArchiveItems().filter(a => isValidUUID(a.id)).map(a => a.id)
          );
          const upsertData = relationNodes.map(n => {
            const id = ensureUUID(n.id);
            currentIdSet.add(id);
            return {
              id,
              project_id: projectId,
              name: n.name,
              x: Math.round(n.x),
              y: Math.round(n.y),
              color: n.color,
              archive_item_id:
                n.archiveItemId && validArchiveIds.has(n.archiveItemId)
                  ? n.archiveItemId
                  : null,
            };
          });

          const { error } = await supabase.from('nodes').upsert(upsertData);
          if (error) throw error;
          if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedNodesProjectIdRef.current !== projectId) return;
          upsertData.forEach(u => {
            syncedNodeIdsRef.current[u.id] = true;
          });
          didWrite = true;
        }

        // 다중 탭 보호: 이 탭이 알고 있던 노드 중 명시적으로 삭제된 ID만 정밀 삭제
        const idsToDelete = Object.keys(syncedNodeIdsRef.current).filter(id => !currentIdSet.has(id));
        if (idsToDelete.length > 0) {
          const { error: delErr } = await supabase
            .from('nodes')
            .delete()
            .eq('project_id', projectId)
            .in('id', idsToDelete);
          if (delErr) throw delErr;
          if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedNodesProjectIdRef.current !== projectId) return;
          idsToDelete.forEach(id => {
            delete syncedNodeIdsRef.current[id];
          });
          didWrite = true;
        }

        writeLocalOrWarn(`novelflow_nodes_db_synced_${projectId}`, '1');
        clearAuxSyncError('인물 관계도');
        if (didWrite) {
          notifyOtherTabsSaved(projectId);
        }
      } catch (err) {
        console.error('Failed to sync nodes to Supabase:', err);
        reportAuxSyncError('인물 관계도');
      }
    }, 600);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [
    relationNodes,
    selectedProjectId,
    userId,
    notifyOtherTabsSaved,
    reportAuxSyncError,
    clearAuxSyncError,
    getArchiveItems,
    waitForArchiveSync,
  ]);

  // 캐릭터 활동 연대기(히스토리) 데이터 로드 (Supabase DB + LocalStorage 폴백)
  useEffect(() => {
    if (!selectedProjectId) {
      loadedHistoryProjectIdRef.current = null;
      hydratedHistoryRef.current = null;
      syncedHistoryIdsRef.current = {};
      setCharacterHistoryLogs([]);
      return;
    }

    if (!userId) return;
    if (
      selectedProjectRef.current?.id === selectedProjectId &&
      selectedProjectRef.current.user_id &&
      selectedProjectRef.current.user_id !== userId
    ) {
      return;
    }

    loadedHistoryProjectIdRef.current = null;
    hydratedHistoryRef.current = null;
    syncedHistoryIdsRef.current = {};
    const historyKey = `novelflow_char_history_${selectedProjectId}`;
    const canUseLocalCache = isProjectCacheOwnedBy(selectedProjectId, userId);

    let isCancelled = false;

    const loadCharacterHistory = async () => {

      try {
        const historySyncedKey = `novelflow_char_history_db_synced_${selectedProjectId}`;
        const { data, error } = await supabase
          .from('character_history_logs')
          .select('*')
          .eq('project_id', selectedProjectId)
          .order('chapter_order', { ascending: true });

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          const dbLogs: CharacterHistoryLog[] = data.map(d => ({
            id: d.id,
            projectId: d.project_id,
            characterId: d.character_id,
            episodeId: d.episode_id || null,
            chapterOrder: d.chapter_order ?? 1,
            episodeTitleSnapshot: d.episode_title_snapshot || undefined,
            storyYear: d.story_year ?? null,
            eventTitle: d.event_title,
            description: d.description || '',
            statusAfter: d.status_after || undefined,
            titleAfter: d.title_after || undefined,
            locationAfter: d.location_after || undefined,
            quoteSnippet: d.quote_snippet || undefined,
            source: d.source === 'ai_approved' ? 'ai_approved' : 'manual',
            createdAt: d.created_at,
            updatedAt: d.updated_at,
          }));
          const nextHistIds: { [id: string]: true } = {};
          dbLogs.forEach(l => {
            nextHistIds[l.id] = true;
          });
          syncedHistoryIdsRef.current = nextHistIds;
          hydratedHistoryRef.current = dbLogs;
          setCharacterHistoryLogs(dbLogs);
          if (canUseLocalCache) {
            writeLocalOrWarn(historyKey, JSON.stringify(dbLogs));
            writeLocalOrWarn(historySyncedKey, '1');
          }
        } else {
          await waitForArchiveSync();
          if (isCancelled) return;

          const alreadySynced = canUseLocalCache && safeGetItem(historySyncedKey) === '1';
          const saved = canUseLocalCache ? safeGetItem(historyKey) : null;
          if (canUseLocalCache && !alreadySynced && saved) {
            let validLogs: CharacterHistoryLog[] = [];
            try {
              validLogs = filterValidObjectsWithStringId<CharacterHistoryLog>(JSON.parse(saved));
            } catch {
              validLogs = [];
            }
            if (validLogs.length > 0) {
              // 최초 1회 로컬→DB 이관 대상이므로 hydratedHistoryRef를 설정하지 않아 저장 이펙트가 1회 이관 실행
              setCharacterHistoryLogs(validLogs);
            } else {
              const emptyLogs: CharacterHistoryLog[] = [];
              hydratedHistoryRef.current = emptyLogs;
              setCharacterHistoryLogs(emptyLogs);
              writeLocalOrWarn(historyKey, '[]');
              writeLocalOrWarn(historySyncedKey, '1');
            }
          } else {
            const emptyLogs: CharacterHistoryLog[] = [];
            hydratedHistoryRef.current = emptyLogs;
            setCharacterHistoryLogs(emptyLogs);
            if (canUseLocalCache) {
              writeLocalOrWarn(historyKey, '[]');
              writeLocalOrWarn(historySyncedKey, '1');
            }
          }
        }
      } catch {
        if (isCancelled) return;
        // character_history_logs 테이블 오류 시에도 로컬스토리지로 무중단 폴백
        let fallbackLogs: CharacterHistoryLog[] = [];
        const saved = canUseLocalCache ? safeGetItem(historyKey) : null;
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            fallbackLogs = filterValidObjectsWithStringId<CharacterHistoryLog>(parsed);
          } catch {
            fallbackLogs = [];
          }
        }
        // DEF-P1-06: 로컬 폴백 배열을 hydratedHistoryRef와 동일 참조로 고정해 무편집 자동 upsert 방지
        hydratedHistoryRef.current = fallbackLogs;
        setCharacterHistoryLogs(fallbackLogs);
      } finally {
        if (!isCancelled) {
          loadedHistoryProjectIdRef.current = selectedProjectId;
        }
      }
    };

    loadCharacterHistory();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId, remoteRefreshTick, waitForArchiveSync]);

  // 캐릭터 활동 연대기 변경 시 로컬스토리지 즉시 저장 + 부모 아카이브 보장 후 Supabase 디바운스 동기화
  useEffect(() => {
    if (!selectedProjectId || loadedHistoryProjectIdRef.current !== selectedProjectId) return;
    if (hydratedHistoryRef.current === characterHistoryLogs) return;

    let isCancelled = false;
    const projectId = selectedProjectId;
    const historyKey = `novelflow_char_history_${projectId}`;
    if (!userId || isProjectCacheOwnedBy(projectId, userId)) {
      writeLocalOrWarn(historyKey, JSON.stringify(characterHistoryLogs));
    }

    if (!userId) return;

    const timer = setTimeout(async () => {
      if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedHistoryProjectIdRef.current !== projectId) return;
      try {
        await waitForArchiveSync();
        if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedHistoryProjectIdRef.current !== projectId) return;

        const validArchiveIdSet = new Set(
          getArchiveItems().filter(a => isValidUUID(a.id)).map(a => a.id)
        );
        const syncableLogs = characterHistoryLogs.filter(
          log => isValidUUID(log.characterId) && validArchiveIdSet.has(log.characterId)
        );

        let didWrite = false;
        const currentIdSet = new Set<string>();

        if (syncableLogs.length > 0) {
          const validEpisodeIdSet = new Set(episodesRef.current.map(ep => ep.id));
          const upsertData = syncableLogs.map(log => {
            const id = ensureUUID(log.id);
            currentIdSet.add(id);
            return {
              id,
              project_id: projectId,
              character_id: log.characterId,
              episode_id: log.episodeId && validEpisodeIdSet.has(log.episodeId) ? log.episodeId : null,
              chapter_order: log.chapterOrder,
              episode_title_snapshot: log.episodeTitleSnapshot || null,
              story_year: log.storyYear ?? null,
              event_title: log.eventTitle,
              description: log.description || '',
              status_after: log.statusAfter || null,
              title_after: log.titleAfter || null,
              location_after: log.locationAfter || null,
              quote_snippet: log.quoteSnippet || null,
              source: log.source,
              created_at: log.createdAt || new Date().toISOString(),
              updated_at: log.updatedAt || new Date().toISOString(),
            };
          });

          // 신규 회차 생성 직후(1,000ms 디바운스 완료 전) 700ms 연대기 업서트로 인한 FK 23503 경합 원천 차단
          const referencedEpisodeIds = Array.from(
            new Set(
              upsertData
                .map(u => u.episode_id)
                .filter((id): id is string => typeof id === 'string' && isValidUUID(id))
            )
          );
          if (referencedEpisodeIds.length > 0) {
            const persisted = await handleEnsureEpisodesPersisted(referencedEpisodeIds);
            if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedHistoryProjectIdRef.current !== projectId) return;
            if (!persisted) {
              throw new Error('연결된 회차의 클라우드 저장이 완료되지 않아 캐릭터 연대기 동기화를 보류했습니다.');
            }
          }

          const { error: upsertErr } = await supabase
            .from('character_history_logs')
            .upsert(upsertData);
          if (upsertErr) throw upsertErr;
          if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedHistoryProjectIdRef.current !== projectId) return;
          upsertData.forEach(u => {
            syncedHistoryIdsRef.current[u.id] = true;
          });
          didWrite = true;
        }

        // 다중 탭 보호: 이 탭이 알고 있던 연대기 로그 중 명시적으로 제거된 ID만 정밀 삭제
        // (아카이브가 아직 비어있어 syncableLogs가 비었을 때 원격 로그를 오삭제하는 경합도 함께 차단)
        const idsToDelete = Object.keys(syncedHistoryIdsRef.current).filter(
          id => !currentIdSet.has(id) && (validArchiveIdSet.size > 0 || characterHistoryLogs.length === 0)
        );
        if (idsToDelete.length > 0) {
          const { error: delErr } = await supabase
            .from('character_history_logs')
            .delete()
            .eq('project_id', projectId)
            .in('id', idsToDelete);
          if (delErr) throw delErr;
          if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedHistoryProjectIdRef.current !== projectId) return;
          idsToDelete.forEach(id => {
            delete syncedHistoryIdsRef.current[id];
          });
          didWrite = true;
        }

        writeLocalOrWarn(`novelflow_char_history_db_synced_${projectId}`, '1');
        clearAuxSyncError('캐릭터 연대기');
        if (didWrite) {
          notifyOtherTabsSaved(projectId);
        }
      } catch (err) {
        console.error('Failed to sync character history logs to Supabase:', err);
        reportAuxSyncError('캐릭터 연대기');
      }
    }, 700);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [
    characterHistoryLogs,
    selectedProjectId,
    userId,
    notifyOtherTabsSaved,
    reportAuxSyncError,
    clearAuxSyncError,
    episodesRef,
    handleEnsureEpisodesPersisted,
    getArchiveItems,
    waitForArchiveSync,
  ]);


  // 프로젝트 생성
  const handleCreateProject = async (name: string, description: string) => {
    if (!userId) return;

    const { error } = await supabase.from('projects').insert({
      user_id: userId,
      name,
      description,
      target_word_count: 5000,
      chronology_config: {
        calendarEraName: '',
        baseStartYear: null,
        ageCountMode: 'standard',
      },
      editor_autosave_config: {
        wordsEnabled: true,
        wordsThreshold: 1000,
        timeEnabled: false,
        timeInterval: 15,
      },
    });
    if (error) {
      console.error('Failed to create project:', error);
      await showAlert(
        '프로젝트를 생성하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.',
        '프로젝트 생성 실패'
      );
      return;
    }
    setShowCreateModal(false);
    fetchProjects();
  };

  // 프로젝트 삭제
  const handleDeleteProject = async (id: string) => {
    if (!(await showConfirm('프로젝트를 삭제하시겠습니까?'))) return;

    const { error } = await supabase.from('projects').delete().eq('id', id);
    if (error) {
      console.error('Failed to delete project:', error);
      await showAlert(
        '프로젝트를 삭제하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.',
        '프로젝트 삭제 실패'
      );
      return;
    }
    setProjects(prev => prev.filter(p => p.id !== id));
    if (selectedProject?.id === id) {
      if (userId) {
        safeRemoveItem(`novelflow_last_project_id_${userId}`);
      }
      safeRemoveItem(`novelflow_last_workspace_state_${id}`);
      setSelectedProject(null);
      handleFeatureSelect('projects');
    }
  };

  // 프로젝트 이름 및 설명 수정
  const handleUpdateProjectDetails = async (newName: string, newDescription: string) => {
    if (!selectedProject) return;
    const updatedFields = {
      name: newName,
      description: newDescription,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from('projects')
      .update(updatedFields)
      .eq('id', selectedProject.id);
    if (error) {
      console.error('Failed to update project details:', error);
      await showAlert(
        '작품 정보를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.',
        '작품 설정 저장 실패'
      );
      throw error;
    }
    setSelectedProject({ ...selectedProject, ...updatedFields });
    setProjects(prev => prev.map(p => p.id === selectedProject.id ? { ...p, ...updatedFields } : p));
  };

  // 화면 분할 조작 헬퍼 함수들
  const handleFocus = (panelId: string) => {
    setFocusedPanelId(panelId);
  };

  const handleSplit = (targetId: string, direction: 'row' | 'col', position: 'first' | 'second') => {
    const newPanelId = `panel-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    setLayoutTree(prev => splitPanel(prev, targetId, direction, position, newPanelId));
    setFocusedPanelId(newPanelId);
  };

  const handleClose = (panelId: string) => {
    setLayoutTree(prev => {
      const { root, nextFocusId } = closePanel(prev, panelId);
      if (nextFocusId) {
        setFocusedPanelId(nextFocusId);
      }
      return root;
    });
  };

  const handleRatioChange = (splitId: string, ratio: number) => {
    setLayoutTree(prev => updateSplitRatio(prev, splitId, ratio));
  };

  const handleUpdatePanelState = (
    panelId: string,
    updates: Partial<Omit<PanelNode, 'type' | 'id'>>
  ) => {
    setLayoutTree(prev => updatePanelState(prev, panelId, updates));
  };

  const handleFeatureSelect = (feat: string) => {
    let defaultEpId: string | null = null;
    if (feat === 'editor') {
      const currentPanel = findPanel(layoutTree, focusedPanelId);
      if (!currentPanel?.selectedEpisodeId && episodes.length > 0) {
        const firstEp = episodes.find(e => !e.isFolder);
        if (firstEp) {
          defaultEpId = firstEp.id;
        }
      }
    }

    setLayoutTree(prev => updatePanelState(prev, focusedPanelId, {
      activeFeature: feat,
      ...(feat === 'editor' && defaultEpId ? { selectedEpisodeId: defaultEpId } : {})
    }));
  };

  const handleReloadFromRemoteTab = useCallback(async () => {
    if (pendingEpisodesSaveRef.current || editorSaveStatusRef.current !== 'saved') {
      const proceed = await showConfirm(
        '현재 탭에 아직 서버에 반영되지 않은 변경사항이 있을 수 있습니다. 다른 탭의 최신 데이터를 불러오시겠습니까?'
      );
      if (!proceed) return;
    }
    setRemoteTabUpdatedNotice(false);
    setRemoteRefreshTick(t => t + 1);
  }, [showConfirm, pendingEpisodesSaveRef, editorSaveStatusRef]);

  return (
    <div className={`w-full h-screen supports-[height:100dvh]:h-[100dvh] flex overflow-hidden ${isDark ? 'bg-[#08090A] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'}`}>
      <Sidebar
        themeMode={themeMode}
        setThemeMode={setThemeMode}
        activeFeature={activeFeature}
        onFeatureSelect={handleFeatureSelect}
        selectedProject={selectedProject}
        onBackToProjects={() => {
          void (async () => {
            const canLeave = await handleFlushBeforeLeave('프로젝트 목록으로 이동');
            if (!canLeave) return;
            if (userId) {
              safeRemoveItem(`novelflow_last_project_id_${userId}`);
            }
            setSelectedProject(null);
            handleFeatureSelect('projects');
          })();
        }}
        onBeforeSignOut={async () => {
          const canLeave = await handleFlushBeforeLeave('로그아웃');
          if (canLeave) {
            bypassNavigationBlockerRef.current = true;
          }
          return canLeave;
        }}
        onBeforeNavigateHome={() => handleFlushBeforeLeave('홈으로 이동')}
        onUpdateProjectDetails={handleUpdateProjectDetails}
        targetWordCount={targetWordCount}
        onTargetWordCountChange={handleTargetWordCountChange}
        activeEpisodeCount={selectedProject ? episodes.filter(ep => !ep.isFolder && !ep.deletedAt).length : 0}
      />
      <main className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 flex flex-col overflow-hidden">
          {selectedProject ? (
            <div className="flex-1 flex flex-col overflow-hidden">
              {remoteTabUpdatedNotice && (
                <div
                  className={`px-4 py-2 border-b flex items-center justify-between gap-3 text-xs shrink-0 ${
                    isDark
                      ? 'bg-[#5E6AD2]/15 border-[#5E6AD2]/30 text-[#E0E7FF]'
                      : 'bg-[#5E6AD2]/10 border-[#5E6AD2]/25 text-[#312E81]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0" />
                    <span className="truncate">
                      다른 탭에서 이 프로젝트가 수정되었습니다. 최신 내용을 반영하려면 다시 불러오세요.
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => { void handleReloadFromRemoteTab(); }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#5E6AD2] hover:bg-[#7480E2] text-white font-semibold transition-colors"
                    >
                      <RefreshCw className="w-3 h-3 shrink-0" />
                      <span>최신 내용 불러오기</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemoteTabUpdatedNotice(false)}
                      title="알림 닫기"
                      className="p-1 rounded-lg opacity-70 hover:opacity-100 transition-opacity"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
              <div className="flex-1 flex overflow-hidden">
                <WorkspaceLayoutManager
                  layoutTree={layoutTree}
                  focusedPanelId={focusedPanelId}
                  onFocus={handleFocus}
                  onSplit={handleSplit}
                  onClose={handleClose}
                  onRatioChange={handleRatioChange}
                  onUpdatePanelState={handleUpdatePanelState}
                  selectedProject={selectedProject}
                  setSelectedProject={setSelectedProject}
                  episodes={episodes}
                  setEpisodes={setEpisodes}
                  trashEpisodes={trashEpisodes}
                  setTrashEpisodes={setTrashEpisodes}
                  editorSaveStatus={editorSaveStatus}
                  editorSaveError={editorSaveError}
                  onRetryEpisodeSave={() => { void handleRetryEpisodeSave(); }}
                  onEnsureEpisodesPersisted={handleEnsureEpisodesPersisted}
                  onEpisodesSoftDeleted={handleEpisodesSoftDeleted}
                  onEpisodesRestored={handleEpisodesRestored}
                  relationNodes={relationNodes}
                  setRelationNodes={setRelationNodes}
                  foreshadowings={foreshadowings}
                  setForeshadowings={setForeshadowings}
                  isDark={isDark}
                  themeMode={themeMode}
                  targetWordCount={targetWordCount}
                  onTargetWordCountChange={handleTargetWordCountChange}
                  archiveItems={archiveItems}
                  setArchiveItems={setArchiveItems}
                  characterHistoryLogs={characterHistoryLogs}
                  setCharacterHistoryLogs={setCharacterHistoryLogs}
                  chronologyConfig={chronologyConfig}
                  onChronologyConfigChange={handleChronologyConfigChange}
                />
              </div>
            </div>
          ) : (
            <>
              {activeFeature === 'info' ? (
                <LazyLoadBoundary
                  variant="inline"
                  label="서비스 정보"
                  isDark={isDark}
                  onClose={() => handleFeatureSelect('projects')}
                >
                  <InfoPage themeMode={themeMode} onClose={() => handleFeatureSelect('projects')} />
                </LazyLoadBoundary>
              ) : (
                <>
                  <div className={`px-8 py-5 border-b flex items-center justify-between shrink-0 ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`}>
                    <div>
                      <h1 className={`font-heading font-bold text-xl ${isDark ? 'text-white' : 'text-[#121316]'}`}>내 프로젝트</h1>
                      <p className={`text-xs mt-0.5 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                        {loadingProjects
                          ? '불러오는 중...'
                          : projectsFetchError
                            ? '불러오기 실패'
                            : `총 ${projects.length}개의 프로젝트`}
                      </p>
                    </div>
                    <button onClick={() => setShowCreateModal(true)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5E6AD2] text-white text-sm font-semibold hover:bg-[#7480E2]">
                      <Plus className="w-4 h-4 shrink-0" /> 새 프로젝트
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto px-8 py-6">
                    {loadingProjects ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {[...Array(4)].map((_, i) => (
                          <div key={i} className={`rounded-2xl border p-5 h-44 animate-pulse ${isDark ? 'bg-[#0D0E11] border-white/[0.06]' : 'bg-white border-black/[0.06]'}`} />
                        ))}
                      </div>
                    ) : projectsFetchError ? (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-4 py-20">
                        <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${isDark ? 'bg-red-500/10' : 'bg-red-50'}`}>
                          <AlertCircle className={`w-8 h-8 ${isDark ? 'text-red-400' : 'text-red-500'}`} />
                        </div>
                        <div className="text-center">
                          <p className={`font-heading font-bold text-base mb-1 ${isDark ? 'text-white' : 'text-[#121316]'}`}>프로젝트를 불러오지 못했습니다</p>
                          <p className={`text-sm ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>{projectsFetchError}</p>
                        </div>
                        <button onClick={() => fetchProjects()} className="mt-2 flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#5E6AD2] text-white text-sm font-semibold hover:bg-[#7480E2]">
                          <RefreshCw className="w-4 h-4" /> 다시 시도
                        </button>
                      </div>
                    ) : projects.length === 0 ? (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-4 py-20">
                        <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${isDark ? 'bg-white/[0.04]' : 'bg-black/[0.04]'}`}>
                          <FolderOpen className={`w-8 h-8 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`} />
                        </div>
                        <div className="text-center">
                          <p className={`font-heading font-bold text-base mb-1 ${isDark ? 'text-white' : 'text-[#121316]'}`}>아직 프로젝트가 없습니다</p>
                          <p className={`text-sm ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>첫 번째 작품을 만들어 보세요.</p>
                        </div>
                        <button onClick={() => setShowCreateModal(true)} className="mt-2 flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#5E6AD2] text-white text-sm font-semibold hover:bg-[#7480E2]">
                          <Plus className="w-4 h-4" /> 새 프로젝트 만들기
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {projects.map((project) => {
                          return (
                            <div
                              key={project.id}
                              onClick={() => { setSelectedProject(project); handleFeatureSelect('editor'); }}
                              className={`group relative rounded-2xl border p-5 flex flex-col gap-3 cursor-pointer transition-all duration-200 hover:shadow-lg ${isDark ? 'bg-[#0D0E11] border-white/[0.06] hover:border-white/[0.12] hover:bg-[#111215]' : 'bg-white border-black/[0.06] hover:border-black/[0.12]'
                                }`}
                            >
                              <div className="flex-1">
                                <h3 className={`font-heading font-bold text-base mb-1 leading-snug ${isDark ? 'text-white' : 'text-[#121316]'}`}>{project.name}</h3>
                                {project.description && <p className={`text-xs leading-relaxed line-clamp-2 ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>{project.description}</p>}
                              </div>
                              <div className="flex items-center justify-between mt-auto">
                                <div className="flex items-center gap-2">
                                </div>
                                <span className={`text-xs ${isDark ? 'text-[#3A3D50]' : 'text-[#C5C5CC]'}`}>{formatDate(project.updated_at)}</span>
                              </div>
                              <button
                                onClick={(e) => { e.stopPropagation(); handleDeleteProject(project.id); }}
                                className={`absolute top-3 right-3 w-7 h-7 rounded-lg flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all duration-150 ${isDark ? 'bg-[#1A1C20] text-[#A1A1AA] hover:bg-red-900/30 hover:text-red-400' : 'bg-[#F0F0F3] text-[#A1A1AA] hover:bg-red-50 hover:text-red-500'
                                  }`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </main>

      {/* 프로젝트 생성 모달 */}
      {showCreateModal && (
        <LazyLoadBoundary
          variant="modal"
          label="새 프로젝트 생성"
          isDark={isDark}
          onClose={() => setShowCreateModal(false)}
        >
          <CreateProjectModal
            themeMode={themeMode}
            onClose={() => setShowCreateModal(false)}
            onSubmit={handleCreateProject}
          />
        </LazyLoadBoundary>
      )}

      {/* QA-01: 미동기화 로컬 원고 복구 선택·비교·병합 모달 */}
      {episodeRecoveryConflict && (
        <LazyLoadBoundary
          variant="modal"
          label="로컬 원고 복구"
          isDark={isDark}
        >
          <EpisodeRecoveryModal
            isDark={isDark}
            isOpen={true}
            conflicts={episodeRecoveryConflict.conflicts}
            isSubmitting={isResolvingRecovery}
            errorMessage={recoveryError}
            onRecoverLocal={() => { void handleRecoverLocalEpisodes(undefined, { chosenSide: 'local' }); }}
            onLoadServer={() => { void handleLoadServerEpisodes(); }}
            onSaveMerged={(merged, chosenSide) => {
              void handleRecoverLocalEpisodes(merged, { chosenSide });
            }}
          />
        </LazyLoadBoundary>
      )}

      {/* QA-06: 멀티 기기 동시 편집 충돌 비교·병합 해결 모달 */}
      {episodeSaveConflict && (
        <LazyLoadBoundary
          variant="modal"
          label="편집 충돌 해결"
          isDark={isDark}
        >
          <EpisodeConflictModal
            isDark={isDark}
            isOpen={true}
            conflicts={episodeSaveConflict.conflicts}
            isSubmitting={isResolvingSaveConflict}
            errorMessage={saveConflictError}
            onOverwriteServer={() => { void handleOverwriteServerConflict(undefined, { chosenSide: 'local' }); }}
            onLoadServerLatest={() => { void handleLoadServerLatestConflict(); }}
            onSaveMerged={(merged, chosenSide) => {
              void handleOverwriteServerConflict(merged, { chosenSide });
            }}
          />
        </LazyLoadBoundary>
      )}

      {/* DEF-301: 모달 백드롭(z-[9990]) 뒤로 가려지지 않도록 최상위 포털 플로팅 배너 승격 (alertdialog z-[9999] 미만) */}
      {typeof document !== 'undefined' &&
        (storageQuotaWarning || auxSyncWarning) &&
        createPortal(
          <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[9998] w-[calc(100%-24px)] max-w-2xl flex flex-col gap-2 pointer-events-none font-sans">
            {storageQuotaWarning && (
              <div
                role="status"
                aria-live="polite"
                className={`pointer-events-auto px-4 py-2.5 rounded-xl border shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 text-xs ${
                  isDark
                    ? 'bg-[#2A2112]/95 border-amber-500/40 text-amber-200 shadow-black/70'
                    : 'bg-amber-50/95 border-amber-300 text-amber-900 shadow-black/15'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span className="truncate">
                    브라우저 로컬 백업 공간이 부족합니다 — 커스텀 폰트 정리 권장 (클라우드 저장은 정상 동작합니다)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setStorageQuotaWarning(false)}
                  title="알림 닫기"
                  aria-label="로컬 용량 경고 닫기"
                  className="p-1 rounded-lg opacity-70 hover:opacity-100 transition-opacity shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {auxSyncWarning && (
              <div
                role="status"
                aria-live="polite"
                className={`pointer-events-auto px-4 py-2.5 rounded-xl border shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 text-xs ${
                  isDark
                    ? 'bg-[#2A1517]/95 border-red-500/40 text-red-200 shadow-black/70'
                    : 'bg-red-50/95 border-red-300 text-red-800 shadow-black/15'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span className="truncate">{auxSyncWarning.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setAuxSyncWarning(null)}
                  title="알림 닫기"
                  aria-label="동기화 경고 닫기"
                  className="p-1 rounded-lg opacity-70 hover:opacity-100 transition-opacity shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
