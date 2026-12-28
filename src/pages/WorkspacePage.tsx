import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useBlocker } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import {
  safeSetItem,
  safeGetItem,
  safeRemoveItem,
  notifyStorageQuotaExceeded,
  STORAGE_QUOTA_WARNING_EVENT,
} from '../lib/safeStorage';
import {
  fetchUserEpisodeNamingConfig,
  hasHydratedEpisodeNamingConfig,
  readCachedEpisodeNamingConfig,
  resolveNextEpisodeTitle,
  saveUserEpisodeNamingConfig,
} from '../lib/episodeNaming';
import { useAuth } from '../context/AuthContext';
import Sidebar from '../components/Sidebar';
const CreateProjectModal = lazy(() => import('../components/CreateProjectModal'));
const ProjectSettingsModal = lazy(() => import('../components/ProjectSettingsModal'));
const EpisodeRecoveryModal = lazy(() => import('../components/workspace/EpisodeRecoveryModal'));
import type { DirtyEpisodeConflictItem } from '../components/workspace/EpisodeRecoveryModal';
const EpisodeConflictModal = lazy(() => import('../components/workspace/EpisodeConflictModal'));
import type { SaveConflictEpisodeItem } from '../components/workspace/EpisodeConflictModal';
import { Plus, FolderOpen, Trash2, AlertCircle, AlertTriangle, RefreshCw, X } from 'lucide-react';
const InfoPage = lazy(() => import('./InfoPage'));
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
  Foreshadowing,
  ArchiveItem,
  CharacterHistoryLog,
  ProjectChronologyConfig,
} from '../components/workspace/types';

interface WorkspacePageProps {
  themeMode: 'dark' | 'light';
  setThemeMode?: (mode: 'dark' | 'light') => void;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUUID(id: string | undefined | null): id is string {
  return typeof id === 'string' && UUID_REGEX.test(id);
}

function ensureUUID(id: string): string {
  return isValidUUID(id) ? id : crypto.randomUUID();
}

// DEF-701: 손상된 localStorage 배열([null, 123] 등)에서 비정상 원소를 걸러내는 공용 shape 가드
function filterValidObjectsWithStringId<T extends { id: string }>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is T =>
      Boolean(item) &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      typeof (item as { id?: unknown }).id === 'string'
  );
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

interface DirtyEpisodeMetaEntry {
  updatedAt: string;
  title?: string;
}

type DirtyEpisodesMetaMap = { [episodeId: string]: DirtyEpisodeMetaEntry };

function getDirtyEpisodesKey(projectId: string): string {
  return `novelflow_episodes_dirty_${projectId}`;
}

function getEpisodesDbSyncedKey(projectId: string): string {
  return `novelflow_episodes_db_synced_${projectId}`;
}

function getEpisodesSyncedVersionsKey(projectId: string): string {
  return `novelflow_episodes_synced_versions_${projectId}`;
}

function readSyncedEpisodeVersions(projectId: string): { [id: string]: string } {
  const raw = safeGetItem(getEpisodesSyncedVersionsKey(projectId));
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result: { [id: string]: string } = {};
      Object.entries(parsed).forEach(([k, v]) => {
        if (typeof v === 'string' && v) {
          result[k] = v;
        }
      });
      return result;
    }
  } catch {
    // 손상된 버전 맵 무시
  }
  return {};
}

function writeSyncedEpisodeVersions(
  projectId: string,
  versions: { [id: string]: string }
): void {
  const key = getEpisodesSyncedVersionsKey(projectId);
  if (Object.keys(versions).length === 0) {
    safeRemoveItem(key);
  } else {
    writeLocalOrWarn(key, JSON.stringify(versions));
  }
}

function readDirtyEpisodesMeta(projectId: string): DirtyEpisodesMetaMap {
  const raw = safeGetItem(getDirtyEpisodesKey(projectId));
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as DirtyEpisodesMetaMap;
    }
  } catch {
    // 손상된 메타 무시
  }
  return {};
}

const AUX_SYNC_WARNING_EVENT = 'novelflow:aux-sync-warning';
const MIN_TARGET_WORD_COUNT = 500;
const MAX_TARGET_WORD_COUNT = 100000;

function writeLocalOrWarn(key: string, value: string): boolean {
  const ok = safeSetItem(key, value);
  if (!ok) {
    notifyStorageQuotaExceeded(key);
  }
  return ok;
}

function clampTargetWordCount(value: number): number {
  if (!Number.isFinite(value)) return 5000;
  return Math.min(MAX_TARGET_WORD_COUNT, Math.max(MIN_TARGET_WORD_COUNT, Math.round(value)));
}

function isDifferentTimestamp(
  serverIso: string | null | undefined,
  knownIso: string | null | undefined
): boolean {
  if (!serverIso && !knownIso) return false;
  if (!serverIso || !knownIso) return true;
  const serverMs = Date.parse(serverIso);
  const knownMs = Date.parse(knownIso);
  if (!Number.isNaN(serverMs) && !Number.isNaN(knownMs)) {
    return serverMs !== knownMs;
  }
  return serverIso !== knownIso;
}

function computeNextUpdatedAtIso(
  candidateIso: string | undefined,
  prevKnownIso: string | undefined
): string {
  const nowMs = Date.now();
  const candMs = candidateIso ? Date.parse(candidateIso) : NaN;
  let targetMs = !Number.isNaN(candMs) ? Math.max(candMs, nowMs) : nowMs;
  if (prevKnownIso) {
    const prevMs = Date.parse(prevKnownIso);
    if (!Number.isNaN(prevMs) && targetMs <= prevMs) {
      targetMs = prevMs + 10;
    }
  }
  return new Date(targetMs).toISOString();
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

function writeDirtyEpisodesMeta(projectId: string, nextMeta: DirtyEpisodesMetaMap): void {
  const key = getDirtyEpisodesKey(projectId);
  if (Object.keys(nextMeta).length === 0) {
    safeRemoveItem(key);
  } else {
    writeLocalOrWarn(key, JSON.stringify(nextMeta));
  }
}

function markDirtyEpisodesMeta(projectId: string, entries: DirtyEpisodesMetaMap): void {
  if (Object.keys(entries).length === 0) return;
  const current = readDirtyEpisodesMeta(projectId);
  writeDirtyEpisodesMeta(projectId, { ...current, ...entries });
}

function clearDirtyEpisodesMeta(projectId: string, idsToClear?: string[]): void {
  if (!idsToClear) {
    safeRemoveItem(getDirtyEpisodesKey(projectId));
    return;
  }
  if (idsToClear.length === 0) return;
  const current = readDirtyEpisodesMeta(projectId);
  let changed = false;
  idsToClear.forEach(id => {
    if (id in current) {
      delete current[id];
      changed = true;
    }
  });
  if (changed) {
    writeDirtyEpisodesMeta(projectId, current);
  }
}

function dispatchEditorFlushSync(): boolean {
  if (typeof window === 'undefined') return false;
  const detail = { hadPending: false };
  window.dispatchEvent(new CustomEvent('novelflow:flush-editor-sync', { detail }));
  return detail.hadPending;
}

function buildEpisodeFingerprint(ep: Episode, orderIdx: number): string {
  return JSON.stringify([
    ep.title,
    ep.content,
    ep.charCount || 0,
    ep.isFolder || false,
    ep.parentId || null,
    ep.orderIndex !== undefined ? ep.orderIndex : orderIdx,
    ep.storyYear ?? null,
    ep.storyTimeLabel || null,
    ep.aiAnalyzedHash || null,
  ]);
}

function classifySupabaseSaveError(err: unknown): string {
  const record = err && typeof err === 'object' ? (err as { status?: number; code?: string; message?: string }) : {};
  const msg = typeof record.message === 'string' ? record.message : err instanceof Error ? err.message : '';
  const status = record.status;
  const code = record.code;

  if (
    status === 401 ||
    status === 403 ||
    code === '42501' ||
    code === 'PGRST301' ||
    /jwt|token|expired|unauthorized|auth/i.test(msg)
  ) {
    return '로그인 세션이 만료되었거나 권한이 없습니다. 다시 로그인 후 시도해 주세요.';
  }
  if (
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    /failed to fetch|network|offline|load failed/i.test(msg)
  ) {
    return '오프라인 상태이거나 네트워크 오류로 서버 저장에 실패했습니다. (로컬 임시 보관 중)';
  }
  return '서버 저장 중 오류가 발생했습니다. 클릭하여 다시 시도해 주세요.';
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
  const [showProjectSettingsModal, setShowProjectSettingsModal] = useState(false);
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const selectedProjectId = selectedProject?.id ?? null;

  // 1. 인물 관계도 (AiNamingEngine 및 JamoFilter 공유 상태)
  const [relationNodes, setRelationNodes] = useState<Node[]>([]);

  // 2. 집필실 (Writing Editor) 에피소드 및 휴지통 공유 상태
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [trashEpisodes, setTrashEpisodes] = useState<Episode[]>([]);
  const [editorSaveStatus, setEditorSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [editorSaveError, setEditorSaveError] = useState<string | null>(null);
  const [episodesReloadTick, setEpisodesReloadTick] = useState(0);
  const [foreshadowingsReloadTick, setForeshadowingsReloadTick] = useState(0);
  const [remoteRefreshTick, setRemoteRefreshTick] = useState(0);
  const [remoteTabUpdatedNotice, setRemoteTabUpdatedNotice] = useState(false);
  const [storageQuotaWarning, setStorageQuotaWarning] = useState(false);
  const [auxSyncWarning, setAuxSyncWarning] = useState<{
    domain: string;
    message: string;
  } | null>(null);
  const [episodeSaveConflict, setEpisodeSaveConflict] = useState<{
    projectId: string;
    conflicts: SaveConflictEpisodeItem[];
  } | null>(null);
  const [isResolvingSaveConflict, setIsResolvingSaveConflict] = useState(false);
  const [saveConflictError, setSaveConflictError] = useState<string | null>(null);
  const [episodeRecoveryConflict, setEpisodeRecoveryConflict] = useState<{
    projectId: string;
    dbEpisodes: Episode[];
    localEpisodes: Episode[];
    dirtyMeta: DirtyEpisodesMetaMap;
    conflicts: DirtyEpisodeConflictItem[];
  } | null>(null);
  const [isResolvingRecovery, setIsResolvingRecovery] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  // 3. 프로젝트별 목표 글자수 (WritingSpace 공유)
  const [targetWordCount, setTargetWordCount] = useState(5000);

  // 5. 복선 타임라인 데이터 공유 상태
  const [foreshadowings, setForeshadowings] = useState<Foreshadowing[]>([]);

  // 6. 아카이브 (캐릭터/장비/장소 등) 공유 상태
  const [archiveItems, setArchiveItems] = useState<ArchiveItem[]>([]);

  // 7. 캐릭터 활동 연대기(히스토리) 및 프로젝트 작중 연대표 설정 공유 상태
  const [characterHistoryLogs, setCharacterHistoryLogs] = useState<CharacterHistoryLog[]>([]);
  const [chronologyConfig, setChronologyConfig] = useState<ProjectChronologyConfig>({
    calendarEraName: '',
    baseStartYear: null,
    ageCountMode: 'standard',
  });
  const loadedEpisodesProjectIdRef = useRef<string | null>(null);
  const hydratedEpisodesRef = useRef<Episode[] | null>(null);
  const loadFailedEpisodesProjectIdRef = useRef<string | null>(null);
  const offlineDirtyEpisodesRef = useRef<boolean>(false);
  const pendingEpisodesSaveRef = useRef<boolean>(false);
  const episodesSaveSeqRef = useRef<number>(0);
  const episodesLoadGenRef = useRef<number>(0);
  const episodesPersistChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const episodesDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const episodesLocalSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLocalEpisodesPayloadRef = useRef<{
    projectId: string;
    episodes: Episode[];
    dirtyEntries?: DirtyEpisodesMetaMap;
  } | null>(null);
  const offlineBaselineFingerprintsRef = useRef<{ [id: string]: string }>({});
  const offlineBaselineUpdatedAtRef = useRef<{ [id: string]: string }>({});
  const syncedEpisodeUpdatedAtRef = useRef<{ [id: string]: string }>({});
  const loadedTrashProjectIdRef = useRef<string | null>(null);
  const prevTrashProjectIdRef = useRef<string | null>(null);
  const auxSyncWarningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAuxWarningAtByDomainRef = useRef<{ [domain: string]: number }>({});
  const lastLoadedEpisodesUserIdRef = useRef<string | null>(null);
  const lastProcessedReloadTickRef = useRef<number>(0);
  const lastProcessedRemoteTickRef = useRef<number>(0);
  const bypassNavigationBlockerRef = useRef<boolean>(false);
  const isHandlingBlockerRef = useRef<boolean>(false);
  const loadedForeshadowingsProjectIdRef = useRef<string | null>(null);
  const hydratedForeshadowingsRef = useRef<Foreshadowing[] | null>(null);
  const loadFailedForeshadowingsProjectIdRef = useRef<string | null>(null);
  const loadedArchivesProjectIdRef = useRef<string | null>(null);
  const hydratedArchivesRef = useRef<ArchiveItem[] | null>(null);
  const loadedNodesProjectIdRef = useRef<string | null>(null);
  const hydratedNodesRef = useRef<Node[] | null>(null);
  const loadedHistoryProjectIdRef = useRef<string | null>(null);
  const hydratedHistoryRef = useRef<CharacterHistoryLog[] | null>(null);
  const loadedSettingsProjectIdRef = useRef<string | null>(null);
  const tabIdRef = useRef<string>(crypto.randomUUID());
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);
  const syncedEpisodeFingerprintsRef = useRef<{ [id: string]: string }>({});
  const syncedForeshadowingIdsRef = useRef<{ [id: string]: true }>({});
  const syncedArchiveIdsRef = useRef<{ [id: string]: true }>({});
  const syncedNodeIdsRef = useRef<{ [id: string]: true }>({});
  const syncedHistoryIdsRef = useRef<{ [id: string]: true }>({});
  const selectedProjectRef = useRef<Project | null>(selectedProject);
  selectedProjectRef.current = selectedProject;
  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;
  const sessionExpiredRef = useRef<boolean>(sessionExpired);
  sessionExpiredRef.current = sessionExpired;
  const episodeRecoveryConflictRef = useRef(episodeRecoveryConflict);
  episodeRecoveryConflictRef.current = episodeRecoveryConflict;
  const episodeSaveConflictRef = useRef(episodeSaveConflict);
  episodeSaveConflictRef.current = episodeSaveConflict;

  useEffect(() => {
    if (userId) {
      bypassNavigationBlockerRef.current = false;
    }
  }, [userId]);
  const editorSaveStatusRef = useRef<'saved' | 'saving' | 'error'>(editorSaveStatus);
  editorSaveStatusRef.current = editorSaveStatus;
  const episodesRef = useRef<Episode[]>(episodes);
  episodesRef.current = episodes;
  const archiveItemsRef = useRef<ArchiveItem[]>(archiveItems);
  archiveItemsRef.current = archiveItems;
  const archiveSyncPromiseRef = useRef<Promise<void> | null>(null);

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

  // 프로젝트 변경·해제 시 타 탭 갱신 배너 · 보조 경고 · 저장 충돌 상태 초기화
  useEffect(() => {
    setRemoteTabUpdatedNotice(false);
    setAuxSyncWarning(null);
    setEpisodeSaveConflict(null);
    setSaveConflictError(null);
    lastAuxWarningAtByDomainRef.current = {};
  }, [selectedProjectId]);

  const runArchiveDbSync = useCallback((projectId: string, items: ArchiveItem[]): Promise<void> => {
    const task = (async () => {
      let didWrite = false;
      const currentIdSet = new Set<string>();

      if (items.length > 0) {
        const upsertData = items.map(a => {
          const id = ensureUUID(a.id);
          currentIdSet.add(id);
          return {
            id,
            project_id: projectId,
            name: a.name,
            category: a.category,
            summary: a.summary || '',
            description: a.description || '',
            tags: Array.isArray(a.tags) ? a.tags : [],
            attributes: Array.isArray(a.attributes) ? a.attributes : [],
            character_meta:
              a.characterMeta && typeof a.characterMeta === 'object' ? a.characterMeta : {},
            created_at: a.createdAt || new Date().toISOString(),
            updated_at: a.updatedAt || new Date().toISOString(),
          };
        });

        const { error: upsertErr } = await supabase.from('archives').upsert(upsertData);
        if (upsertErr) throw upsertErr;
        if (selectedProjectRef.current?.id !== projectId) return;
        upsertData.forEach(u => {
          syncedArchiveIdsRef.current[u.id] = true;
        });
        didWrite = true;
      }

      if (selectedProjectRef.current?.id !== projectId) return;

      // 다중 탭 보호: 이 탭이 알고 있던 ID 중 명시적으로 제거된 항목만 정밀 삭제
      const idsToDelete = Object.keys(syncedArchiveIdsRef.current).filter(id => !currentIdSet.has(id));
      if (idsToDelete.length > 0) {
        const { error: delErr } = await supabase
          .from('archives')
          .delete()
          .eq('project_id', projectId)
          .in('id', idsToDelete);
        if (delErr) throw delErr;
        if (selectedProjectRef.current?.id !== projectId) return;
        idsToDelete.forEach(id => {
          delete syncedArchiveIdsRef.current[id];
        });
        didWrite = true;
      }

      writeLocalOrWarn(`novelflow_archives_db_synced_${projectId}`, '1');
      if (didWrite && selectedProjectRef.current?.id === projectId) {
        notifyOtherTabsSaved(projectId);
      }
    })();

    const tracked = task.finally(() => {
      if (archiveSyncPromiseRef.current === tracked) {
        archiveSyncPromiseRef.current = null;
      }
    });
    archiveSyncPromiseRef.current = tracked;
    return tracked;
  }, [notifyOtherTabsSaved]);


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
        setProjects((data as Project[]) || []);
      }
    } catch (err) {
      console.error('Unexpected error fetching projects:', err);
      setProjects([]);
      setProjectsFetchError('프로젝트 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setLoadingProjects(false);
    }
  }, [userId]);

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

    let isCancelled = false;
    loadedSettingsProjectIdRef.current = null;

    const settingsKey = `novelflow_project_settings_${selectedProjectId}`;
    let localWordCount = 5000;
    let localChronology: ProjectChronologyConfig = {
      calendarEraName: '',
      baseStartYear: null,
      ageCountMode: 'standard',
    };
    let existingSettingsObj: Record<string, unknown> = {};

    try {
      const parsed = JSON.parse(localStorage.getItem(settingsKey) || '{}');
      existingSettingsObj =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      if (typeof existingSettingsObj.targetWordCount === 'number' && existingSettingsObj.targetWordCount > 0) {
        localWordCount = clampTargetWordCount(existingSettingsObj.targetWordCount);
      }
      if (existingSettingsObj.chronologyConfig && typeof existingSettingsObj.chronologyConfig === 'object') {
        const cc = existingSettingsObj.chronologyConfig as Partial<ProjectChronologyConfig>;
        localChronology = {
          calendarEraName: cc.calendarEraName ?? '',
          baseStartYear: cc.baseStartYear ?? null,
          ageCountMode: cc.ageCountMode ?? 'standard',
        };
      }
    } catch {
      // 파싱 실패 시 기본값 유지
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

        const hasDbWordCount = typeof data?.target_word_count === 'number' && data.target_word_count > 0;
        const hasDbChronology = data?.chronology_config != null && typeof data.chronology_config === 'object';

        const resolvedWordCount = hasDbWordCount
          ? clampTargetWordCount(data.target_word_count)
          : localWordCount;
        const resolvedChronology: ProjectChronologyConfig = hasDbChronology
          ? {
              calendarEraName: data.chronology_config.calendarEraName ?? '',
              baseStartYear: data.chronology_config.baseStartYear ?? null,
              ageCountMode: data.chronology_config.ageCountMode ?? 'standard',
            }
          : localChronology;

        setTargetWordCount(resolvedWordCount);
        setChronologyConfig(resolvedChronology);

        writeLocalOrWarn(
          settingsKey,
          JSON.stringify({
            ...existingSettingsObj,
            targetWordCount: resolvedWordCount,
            chronologyConfig: resolvedChronology,
          })
        );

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

    const settingsKey = `novelflow_project_settings_${selectedProjectId}`;
    let existing: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(localStorage.getItem(settingsKey) || '{}');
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

  // QA-14: 휴지통(trashEpisodes) 단일 로드 & 로컬스토리지 싱크 (Split View 전 패널 실시간 공유)
  useEffect(() => {
    const projectId = selectedProjectId;
    if (!projectId) {
      prevTrashProjectIdRef.current = null;
      loadedTrashProjectIdRef.current = null;
      setTrashEpisodes([]);
      return;
    }

    const isProjectChanged = prevTrashProjectIdRef.current !== projectId;
    if (isProjectChanged) {
      prevTrashProjectIdRef.current = projectId;
      loadedTrashProjectIdRef.current = null;
      setTrashEpisodes([]);
    }

    if (!userId) return;

    let isCancelled = false;
    loadedTrashProjectIdRef.current = null;

    const loadTrash = async () => {
      const trashKey = `novelflow_trash_${projectId}`;
      try {
        const { data, error } = await supabase
          .from('episodes')
          .select('*')
          .eq('project_id', projectId)
          .not('deleted_at', 'is', null)
          .order('deleted_at', { ascending: false });

        if (isCancelled) return;
        if (error) throw error;

        if (data) {
          const dbTrash: Episode[] = data.map(d => ({
            id: d.id,
            projectId: d.project_id,
            title: d.title,
            content: d.content,
            charCount: d.char_count,
            isFolder: d.is_folder,
            parentId: d.parent_id,
            orderIndex: d.order_index ?? undefined,
            storyYear: d.story_year ?? null,
            storyTimeLabel: d.story_time_label ?? undefined,
            aiAnalyzedHash: d.ai_analyzed_hash ?? undefined,
            deletedAt: d.deleted_at,
            updatedAt: d.updated_at || d.deleted_at || new Date().toISOString(),
          }));
          setTrashEpisodes(dbTrash);
          writeLocalOrWarn(trashKey, JSON.stringify(dbTrash));
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to fetch trash from Supabase, loading fallback:', err);
        const savedTrash = safeGetItem(trashKey);
        if (savedTrash) {
          try {
            const parsed = JSON.parse(savedTrash);
            if (Array.isArray(parsed)) {
              setTrashEpisodes(filterValidObjectsWithStringId<Episode>(parsed));
            }
          } catch (e) {
            console.error(e);
          }
        }
      } finally {
        if (!isCancelled) {
          loadedTrashProjectIdRef.current = projectId;
        }
      }
    };

    loadTrash();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId, remoteRefreshTick, episodesReloadTick]);

  useEffect(() => {
    if (!selectedProjectId || loadedTrashProjectIdRef.current !== selectedProjectId) return;
    writeLocalOrWarn(`novelflow_trash_${selectedProjectId}`, JSON.stringify(trashEpisodes));
  }, [trashEpisodes, selectedProjectId]);

  // 프로젝트 선택 시 layoutTree 및 focusedPanelId 초기화
  useEffect(() => {
    if (selectedProjectId) {
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: 'editor',
        selectedEpisodeId: null,
      });
      setFocusedPanelId('main-panel');
    } else {
      setShowProjectSettingsModal(false);
      setLayoutTree({
        type: 'panel',
        id: 'main-panel',
        activeFeature: 'projects',
        selectedEpisodeId: null,
      });
      setFocusedPanelId('main-panel');
    }
  }, [selectedProjectId]);

  // 에피소드 배열을 Supabase DB에 영속화하는 공용 헬퍼 (직렬 체인 + Dirty 회차 정밀 Upsert + QA-06 updated_at 낙관적 잠금 + 빈 배열 오삭제·세대 가드 포함)
  const persistEpisodesToDb = useCallback(
    (
      projectId: string,
      targetEpisodes: Episode[],
      options?: {
        baselineFingerprints?: { [id: string]: string };
        baselineUpdatedAt?: { [id: string]: string };
        forceOverwrite?: boolean;
      }
    ): Promise<boolean> => {
      const loadGen = episodesLoadGenRef.current;

      const execute = async (): Promise<boolean> => {
        if (!userIdRef.current) return false;
        if (
          selectedProjectRef.current?.id !== projectId ||
          episodesLoadGenRef.current !== loadGen
        ) {
          return false;
        }
        const reqSeq = ++episodesSaveSeqRef.current;
        const compareFingerprints = options?.baselineFingerprints ?? syncedEpisodeFingerprintsRef.current;
        const compareUpdatedAt = options?.baselineUpdatedAt ?? syncedEpisodeUpdatedAtRef.current;
        const forceOverwrite = options?.forceOverwrite ?? false;

        try {
          if (targetEpisodes.length > 0) {
            const currentIdSet = new Set<string>();
            type DirtyRowPayload = {
              id: string;
              project_id: string;
              title: string;
              content: string;
              char_count: number;
              is_folder: boolean;
              parent_id: string | null;
              order_index: number;
              updated_at: string;
              story_year: number | null;
              story_time_label: string | null;
              ai_analyzed_hash: string | null;
              deleted_at: null;
            };
            const dirtyEntries: Array<{
              ep: Episode;
              orderIdx: number;
              row: DirtyRowPayload;
              fingerprint: string;
              knownUpdatedAt: string | undefined;
            }> = [];

            targetEpisodes.forEach((ep, idx) => {
              currentIdSet.add(ep.id);
              const fp = buildEpisodeFingerprint(ep, idx);
              if (compareFingerprints[ep.id] !== fp) {
                const knownUpdatedAt = compareUpdatedAt[ep.id];
                const nextUpdatedAt = computeNextUpdatedAtIso(ep.updatedAt, knownUpdatedAt);
                dirtyEntries.push({
                  ep,
                  orderIdx: idx,
                  fingerprint: fp,
                  knownUpdatedAt,
                  row: {
                    id: ep.id,
                    project_id: projectId,
                    title: ep.title,
                    content: ep.content,
                    char_count: ep.charCount || 0,
                    is_folder: ep.isFolder || false,
                    parent_id: ep.parentId || null,
                    order_index: ep.orderIndex !== undefined ? ep.orderIndex : idx,
                    updated_at: nextUpdatedAt,
                    story_year: ep.storyYear ?? null,
                    story_time_label: ep.storyTimeLabel || null,
                    ai_analyzed_hash: ep.aiAnalyzedHash || null,
                    deleted_at: null,
                  },
                });
              }
            });

            if (dirtyEntries.length > 0) {
              const persistedEntries: typeof dirtyEntries = [];

              const isCurrentGeneration = () =>
                selectedProjectRef.current?.id === projectId &&
                episodesLoadGenRef.current === loadGen &&
                episodesSaveSeqRef.current === reqSeq;

              const commitSyncedEntry = (
                entry: (typeof dirtyEntries)[number],
                confirmedIso: string
              ) => {
                persistedEntries.push(entry);
                if (isCurrentGeneration()) {
                  syncedEpisodeFingerprintsRef.current[entry.row.id] = entry.fingerprint;
                  syncedEpisodeUpdatedAtRef.current[entry.row.id] = confirmedIso;
                }
              };

              const triggerConflictModal = (conflicts: SaveConflictEpisodeItem[]) => {
                if (isCurrentGeneration()) {
                  setEpisodeSaveConflict({ projectId, conflicts });
                  setSaveConflictError(null);
                  setEditorSaveStatus('error');
                  setEditorSaveError(
                    '다른 기기에서 더 최신 원고가 저장되어 동기화가 일시 중단되었습니다.'
                  );
                }
              };

              type ServerCheckRow = {
                id: string;
                title: string;
                content: string;
                char_count: number;
                is_folder: boolean;
                parent_id: string | null;
                order_index: number | null;
                story_year: number | null;
                story_time_label: string | null;
                ai_analyzed_hash: string | null;
                updated_at: string;
                deleted_at: string | null;
              };

              const buildServerRowFingerprint = (s: ServerCheckRow, fallbackIdx: number) =>
                buildEpisodeFingerprint(
                  {
                    id: s.id,
                    projectId,
                    title: s.title,
                    content: s.content,
                    charCount: s.char_count || 0,
                    isFolder: Boolean(s.is_folder),
                    parentId: s.parent_id ?? null,
                    orderIndex: s.order_index ?? fallbackIdx,
                    storyYear: s.story_year ?? null,
                    storyTimeLabel: s.story_time_label ?? undefined,
                    aiAnalyzedHash: s.ai_analyzed_hash ?? undefined,
                    updatedAt: s.updated_at,
                  },
                  fallbackIdx
                );

              const toConflictItem = (
                entry: (typeof dirtyEntries)[number],
                serverRow?: ServerCheckRow
              ): SaveConflictEpisodeItem => ({
                id: entry.row.id,
                title: entry.row.title,
                isFolder: entry.row.is_folder,
                localContent: entry.row.content,
                localCharCount: entry.row.char_count,
                localUpdatedAt: entry.ep.updatedAt || entry.row.updated_at,
                serverTitle: serverRow ? serverRow.title : null,
                serverContent: serverRow ? serverRow.content : null,
                serverCharCount: serverRow ? serverRow.char_count || 0 : null,
                serverUpdatedAt: serverRow ? serverRow.updated_at : null,
                serverDeletedState: !serverRow
                  ? 'deleted'
                  : serverRow.deleted_at
                    ? 'trashed'
                    : 'active',
              });

              if (forceOverwrite) {
                const { data: upsertedRows, error } = await supabase
                  .from('episodes')
                  .upsert(dirtyEntries.map(entry => entry.row))
                  .select('id, updated_at');
                if (error) throw error;
                const returnedMap: { [id: string]: string } = {};
                (upsertedRows || []).forEach((r: { id: string; updated_at: string }) => {
                  returnedMap[r.id] = r.updated_at;
                });
                dirtyEntries.forEach(entry => {
                  commitSyncedEntry(entry, returnedMap[entry.row.id] || entry.row.updated_at);
                });
              } else {
                // QA-06 1단계: 기존 서버 회차의 최신 updated_at 사전 검증
                const existingEntries = dirtyEntries.filter(e => Boolean(e.knownUpdatedAt));
                const newEntries = dirtyEntries.filter(e => !e.knownUpdatedAt);
                const existingToUpdate: typeof dirtyEntries = [];

                if (existingEntries.length > 0) {
                  const { data: serverRows, error: checkErr } = await supabase
                    .from('episodes')
                    .select(
                      'id, title, content, char_count, is_folder, parent_id, order_index, story_year, story_time_label, ai_analyzed_hash, updated_at, deleted_at'
                    )
                    .eq('project_id', projectId)
                    .in(
                      'id',
                      existingEntries.map(e => e.row.id)
                    );
                  if (checkErr) throw checkErr;

                  const serverById: { [id: string]: ServerCheckRow } = {};
                  ((serverRows || []) as ServerCheckRow[]).forEach(r => {
                    serverById[r.id] = r;
                  });

                  const conflicts: SaveConflictEpisodeItem[] = [];
                  existingEntries.forEach(entry => {
                    const serverRow = serverById[entry.row.id];
                    if (!serverRow || serverRow.deleted_at) {
                      conflicts.push(toConflictItem(entry, serverRow));
                      return;
                    }
                    if (isDifferentTimestamp(serverRow.updated_at, entry.knownUpdatedAt)) {
                      const serverFp = buildServerRowFingerprint(serverRow, entry.orderIdx);
                      if (serverFp !== entry.fingerprint) {
                        conflicts.push(toConflictItem(entry, serverRow));
                        return;
                      }
                      // 서버 내용과 내 내용이 이미 100% 동일하면 오탐 충돌 없이 서버 버전만 동기화
                      commitSyncedEntry(entry, serverRow.updated_at);
                      return;
                    }
                    existingToUpdate.push({
                      ...entry,
                      knownUpdatedAt: serverRow.updated_at,
                      row: {
                        ...entry.row,
                        updated_at: computeNextUpdatedAtIso(entry.ep.updatedAt, serverRow.updated_at),
                      },
                    });
                  });

                  if (conflicts.length > 0) {
                    if (persistedEntries.length > 0 && isCurrentGeneration()) {
                      writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                    }
                    triggerConflictModal(conflicts);
                    return false;
                  }
                }

                // QA-06 2단계: 신규 회차 Upsert + 기존 회차 조건부 Update(CAS)로 TOCTOU 경합 차단
                if (newEntries.length > 0) {
                  const { data: insertedRows, error: insertErr } = await supabase
                    .from('episodes')
                    .upsert(newEntries.map(entry => entry.row))
                    .select('id, updated_at');
                  if (insertErr) throw insertErr;
                  const insertedMap: { [id: string]: string } = {};
                  (insertedRows || []).forEach((r: { id: string; updated_at: string }) => {
                    insertedMap[r.id] = r.updated_at;
                  });
                  newEntries.forEach(entry => {
                    commitSyncedEntry(entry, insertedMap[entry.row.id] || entry.row.updated_at);
                  });
                }

                const casMissedEntries: typeof existingToUpdate = [];
                for (const entry of existingToUpdate) {
                  const { data: updatedRows, error: updateErr } = await supabase
                    .from('episodes')
                    .update(entry.row)
                    .eq('project_id', projectId)
                    .eq('id', entry.row.id)
                    .eq('updated_at', entry.knownUpdatedAt!)
                    .is('deleted_at', null)
                    .select('id, updated_at');
                  if (updateErr) {
                    if (persistedEntries.length > 0 && isCurrentGeneration()) {
                      writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                    }
                    throw updateErr;
                  }

                  if (!updatedRows || updatedRows.length === 0) {
                    casMissedEntries.push(entry);
                  } else {
                    const confirmedRow = updatedRows[0] as { id: string; updated_at: string };
                    commitSyncedEntry(entry, confirmedRow.updated_at || entry.row.updated_at);
                  }
                }

                if (casMissedEntries.length > 0) {
                  if (persistedEntries.length > 0 && isCurrentGeneration()) {
                    writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                  }
                  const { data: latestRows } = await supabase
                    .from('episodes')
                    .select(
                      'id, title, content, char_count, is_folder, parent_id, order_index, story_year, story_time_label, ai_analyzed_hash, updated_at, deleted_at'
                    )
                    .eq('project_id', projectId)
                    .in(
                      'id',
                      casMissedEntries.map(e => e.row.id)
                    );
                  const latestById: { [id: string]: ServerCheckRow } = {};
                  ((latestRows || []) as ServerCheckRow[]).forEach(r => {
                    latestById[r.id] = r;
                  });
                  triggerConflictModal(
                    casMissedEntries.map(entry => toConflictItem(entry, latestById[entry.row.id]))
                  );
                  return false;
                }
              }

              writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');

              // 서버 동기화 최종 성공 시, 응답 대기 중 추가 편집이 없는 회차만 정밀하게 로컬 dirty 플래그 해제
              const latestEpisodes = episodesRef.current;
              const latestIndexById: { [id: string]: number } = {};
              latestEpisodes.forEach((ep, i) => {
                latestIndexById[ep.id] = i;
              });
              const cleanableDirtyIds: string[] = [];
              persistedEntries.forEach(entry => {
                const latestIdx = latestIndexById[entry.row.id];
                if (latestIdx === undefined) {
                  cleanableDirtyIds.push(entry.row.id);
                } else {
                  const latestFp = buildEpisodeFingerprint(latestEpisodes[latestIdx], latestIdx);
                  if (latestFp === entry.fingerprint) {
                    cleanableDirtyIds.push(entry.row.id);
                  }
                }
              });
              clearDirtyEpisodesMeta(projectId, cleanableDirtyIds);

              if (isCurrentGeneration()) {
                writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
                notifyOtherTabsSaved(projectId);
              }
            }

            // 휴지통 이동 등으로 로컬 활성 목록에서 빠진 ID는 추적 맵에서 정리 (동일 프로젝트·최신 세대 시에만)
            if (
              selectedProjectRef.current?.id === projectId &&
              episodesLoadGenRef.current === loadGen &&
              episodesSaveSeqRef.current === reqSeq
            ) {
              let removedAny = false;
              Object.keys(syncedEpisodeFingerprintsRef.current).forEach(knownId => {
                if (!currentIdSet.has(knownId)) {
                  delete syncedEpisodeFingerprintsRef.current[knownId];
                  delete syncedEpisodeUpdatedAtRef.current[knownId];
                  removedAny = true;
                }
              });
              if (removedAny) {
                writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
              }
            }
          } else {
            // 초기 로드 실패 폴백 상태에서 빈 배열로 DB를 오삭제하는 사고 원천 차단
            if (loadedEpisodesProjectIdRef.current !== projectId) return false;
            // 다중 탭 보호: 이 탭이 알고 있던 활성 회차 ID만 정리하여 타 탭 신규 회차 오삭제 방지
            const knownIds = Object.keys(syncedEpisodeFingerprintsRef.current);
            if (knownIds.length > 0) {
              const { error } = await supabase
                .from('episodes')
                .delete()
                .eq('project_id', projectId)
                .in('id', knownIds)
                .is('deleted_at', null);
              if (error) throw error;
              writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');
              clearDirtyEpisodesMeta(projectId, knownIds);
              if (
                selectedProjectRef.current?.id === projectId &&
                episodesLoadGenRef.current === loadGen &&
                episodesSaveSeqRef.current === reqSeq
              ) {
                syncedEpisodeFingerprintsRef.current = {};
                syncedEpisodeUpdatedAtRef.current = {};
                writeSyncedEpisodeVersions(projectId, {});
                notifyOtherTabsSaved(projectId);
              }
            }
          }
          return true;
        } catch (err) {
          console.error('Supabase sync save error:', err);
          if (
            selectedProjectRef.current?.id === projectId &&
            episodesLoadGenRef.current === loadGen &&
            episodesSaveSeqRef.current === reqSeq
          ) {
            setEditorSaveStatus('error');
            setEditorSaveError(classifySupabaseSaveError(err));
          }
          return false;
        }
      };

      const chained = episodesPersistChainRef.current.then(execute, execute);
      episodesPersistChainRef.current = chained.catch(() => {});
      return chained;
    },
    [notifyOtherTabsSaved]
  );

  const flushPendingLocalEpisodesSave = useCallback(() => {
    if (episodesLocalSaveTimerRef.current) {
      clearTimeout(episodesLocalSaveTimerRef.current);
      episodesLocalSaveTimerRef.current = null;
    }
    const pending = pendingLocalEpisodesPayloadRef.current;
    if (!pending) return;
    pendingLocalEpisodesPayloadRef.current = null;
    writeLocalOrWarn(`novelflow_episodes_${pending.projectId}`, JSON.stringify(pending.episodes));
    if (pending.dirtyEntries && Object.keys(pending.dirtyEntries).length > 0) {
      markDirtyEpisodesMeta(pending.projectId, pending.dirtyEntries);
    }
  }, []);

  const scheduleLocalEpisodesSave = useCallback(
    (projectId: string, nextEpisodes: Episode[], dirtyEntries?: DirtyEpisodesMetaMap) => {
      const prevPending = pendingLocalEpisodesPayloadRef.current;
      const mergedDirty: DirtyEpisodesMetaMap | undefined =
        dirtyEntries || (prevPending?.projectId === projectId ? prevPending.dirtyEntries : undefined)
          ? {
              ...(prevPending?.projectId === projectId ? prevPending.dirtyEntries : undefined),
              ...dirtyEntries,
            }
          : undefined;
      pendingLocalEpisodesPayloadRef.current = {
        projectId,
        episodes: nextEpisodes,
        dirtyEntries: mergedDirty,
      };
      if (episodesLocalSaveTimerRef.current) {
        clearTimeout(episodesLocalSaveTimerRef.current);
      }
      episodesLocalSaveTimerRef.current = setTimeout(() => {
        episodesLocalSaveTimerRef.current = null;
        const pending = pendingLocalEpisodesPayloadRef.current;
        if (!pending || pending.projectId !== projectId) return;
        pendingLocalEpisodesPayloadRef.current = null;
        writeLocalOrWarn(`novelflow_episodes_${pending.projectId}`, JSON.stringify(pending.episodes));
        if (pending.dirtyEntries && Object.keys(pending.dirtyEntries).length > 0) {
          markDirtyEpisodesMeta(pending.projectId, pending.dirtyEntries);
        }
      }, 400);
    },
    []
  );

  const clearPendingLocalEpisodesForProject = useCallback((projectId: string) => {
    if (pendingLocalEpisodesPayloadRef.current?.projectId === projectId) {
      pendingLocalEpisodesPayloadRef.current = null;
      if (episodesLocalSaveTimerRef.current) {
        clearTimeout(episodesLocalSaveTimerRef.current);
        episodesLocalSaveTimerRef.current = null;
      }
    }
  }, []);

  // 대기 중인 에피소드 디바운스 저장을 즉시 서버로 플러시 (동시 편집 재플러시 및 오프라인 폴백 보호 포함)
  const flushPendingEpisodes = useCallback(
    async (options?: { reloadAfterOfflineFlush?: boolean }): Promise<boolean> => {
      const reloadAfterOfflineFlush = options?.reloadAfterOfflineFlush ?? false;

      flushPendingLocalEpisodesSave();

      if (episodesDebounceTimerRef.current) {
        clearTimeout(episodesDebounceTimerRef.current);
        episodesDebounceTimerRef.current = null;
      }

      const projectId = selectedProjectRef.current?.id;
      if (!projectId || !pendingEpisodesSaveRef.current) {
        return true;
      }
      if (!userIdRef.current) {
        return false;
      }
      if (
        episodeSaveConflictRef.current?.projectId === projectId ||
        episodeRecoveryConflictRef.current?.projectId === projectId
      ) {
        return false;
      }

      const canFlushLoaded = loadedEpisodesProjectIdRef.current === projectId;
      const canFlushOfflineDirty =
        loadFailedEpisodesProjectIdRef.current === projectId &&
        offlineDirtyEpisodesRef.current &&
        episodesRef.current.length > 0;

      if (!canFlushLoaded && !canFlushOfflineDirty) {
        return false;
      }

      const wasOfflineFallback = !canFlushLoaded && canFlushOfflineDirty;
      setEditorSaveStatus('saving');
      setEditorSaveError(null);

      // 플러시 진행 중 새 입력이 들어온 경우 최신 스냅샷까지 이어서 저장 (최대 3회)
      let ok = false;
      let flushedSnapshot: Episode[] = episodesRef.current;
      for (let attempt = 0; attempt < 3; attempt++) {
        flushedSnapshot = episodesRef.current;
        if (wasOfflineFallback && flushedSnapshot.length === 0) {
          return false;
        }
        // 오프라인 폴백 복구 시 미수정 구버전 회차가 서버 최신본을 덮어쓰지 않도록 오프라인 베이스라인과 비교해 실제 수정된 회차만 정밀 업서트
        ok = await persistEpisodesToDb(
          projectId,
          flushedSnapshot,
          wasOfflineFallback
            ? {
                baselineFingerprints: offlineBaselineFingerprintsRef.current,
                baselineUpdatedAt: offlineBaselineUpdatedAtRef.current,
              }
            : undefined
        );
        if (!ok || selectedProjectRef.current?.id !== projectId) {
          return false;
        }
        if (episodesRef.current === flushedSnapshot) {
          break;
        }
      }

      if (selectedProjectRef.current?.id !== projectId) {
        return ok;
      }

      // 3회 시도 후에도 추가 편집이 남아 있으면 완료로 오표시하지 않고 대기 유지
      if (episodesRef.current !== flushedSnapshot) {
        return false;
      }

      pendingEpisodesSaveRef.current = false;

      if (wasOfflineFallback) {
        // 오프라인 폴백 업서트 직후에는 서버 전체 목록을 아직 불러오지 않았으므로
        // loadedEpisodesProjectIdRef를 직접 승격하지 않고(빈 배열 DELETE 차단),
        // 프로젝트 유지 중이면 권위 있는 서버 목록을 재로드하여 정상 잠금 해제
        offlineDirtyEpisodesRef.current = false;
        if (reloadAfterOfflineFlush) {
          setEpisodesReloadTick(t => t + 1);
        } else {
          setEditorSaveStatus('saved');
          setEditorSaveError(null);
        }
      } else {
        setEditorSaveStatus('saved');
        setEditorSaveError(null);
      }

      return true;
    },
    [persistEpisodesToDb, flushPendingLocalEpisodesSave]
  );

  // 스냅샷 INSERT 전 부모 회차 DB 존재 보장 (FK 23503 방지)
  const handleEnsureEpisodesPersisted = useCallback(
    async (episodeIds?: string[]): Promise<boolean> => {
      const projectId = selectedProjectRef.current?.id;
      if (!projectId || !userIdRef.current) return false;
      if (pendingEpisodesSaveRef.current) {
        const flushed = await flushPendingEpisodes();
        if (!flushed || selectedProjectRef.current?.id !== projectId) return false;
      } else if (loadedEpisodesProjectIdRef.current !== projectId) {
        return false;
      }

      if (!episodeIds || episodeIds.length === 0) return true;
      // offlineFallback 직후 업서트 성공 상태에서는 전체 fingerprint 재로드 전이므로 통과
      if (loadedEpisodesProjectIdRef.current !== projectId) return true;

      const unsyncedIds = episodeIds.filter(
        id => !(id in syncedEpisodeFingerprintsRef.current)
      );
      if (unsyncedIds.length === 0) return true;

      const hasMissingLocally = unsyncedIds.some(
        id => !episodesRef.current.some(ep => ep.id === id)
      );
      if (hasMissingLocally) return false;

      const ok = await persistEpisodesToDb(projectId, episodesRef.current);
      if (!ok || selectedProjectRef.current?.id !== projectId) return false;
      return unsyncedIds.every(id => id in syncedEpisodeFingerprintsRef.current);
    },
    [flushPendingEpisodes, persistEpisodesToDb]
  );

  // 휴지통 Soft-Delete 완료 직후 중앙 추적 맵·대기 로컬/DB 버퍼·로컬 dirty 메타·전 패널 선택 동기화 (마지막 회차 빈 배열 DELETE 및 유령 dirty 경합 원천 차단)
  const handleEpisodesSoftDeleted = useCallback((deletedIds: string[]) => {
    const deletedSet = new Set(deletedIds);
    deletedIds.forEach(id => {
      delete syncedEpisodeFingerprintsRef.current[id];
      delete syncedEpisodeUpdatedAtRef.current[id];
    });
    const remainingEpisodes = episodesRef.current.filter(ep => !deletedSet.has(ep.id));
    setLayoutTree(prev => reconcilePanelsEpisodeSelection(prev, remainingEpisodes));
    const projectId = selectedProjectRef.current?.id;
    if (projectId) {
      writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
      clearDirtyEpisodesMeta(projectId, deletedIds);
      const pendingLocal = pendingLocalEpisodesPayloadRef.current;
      if (pendingLocal && pendingLocal.projectId === projectId) {
        if (pendingLocal.dirtyEntries) {
          const remainingDirty: DirtyEpisodesMetaMap = {};
          Object.entries(pendingLocal.dirtyEntries).forEach(([id, entry]) => {
            if (!deletedSet.has(id)) {
              remainingDirty[id] = entry;
            }
          });
          pendingLocal.dirtyEntries =
            Object.keys(remainingDirty).length > 0 ? remainingDirty : undefined;
        }
        pendingLocal.episodes = pendingLocal.episodes.filter(ep => !deletedSet.has(ep.id));
      }
      // 삭제된 회차 외 다른 미동기화 변경이 없다면 잔여 디바운스 DB 저장 타이머도 정리
      const hasOtherDirty = episodesRef.current.some((ep, idx) => {
        if (deletedSet.has(ep.id)) return false;
        return syncedEpisodeFingerprintsRef.current[ep.id] !== buildEpisodeFingerprint(ep, idx);
      });
      if (!hasOtherDirty && episodesDebounceTimerRef.current) {
        clearTimeout(episodesDebounceTimerRef.current);
        episodesDebounceTimerRef.current = null;
        pendingEpisodesSaveRef.current = false;
        setEditorSaveStatus('saved');
        setEditorSaveError(null);
      }
    }
  }, []);

  // 휴지통 복구 완료 직후 중앙 추적 맵·버전 추적맵 동기화
  const handleEpisodesRestored = useCallback((restoredEpisodes: Episode[]) => {
    const baseLen = episodesRef.current.length;
    restoredEpisodes.forEach((ep, i) => {
      syncedEpisodeFingerprintsRef.current[ep.id] = buildEpisodeFingerprint(ep, baseLen + i);
      if (ep.updatedAt) {
        syncedEpisodeUpdatedAtRef.current[ep.id] = ep.updatedAt;
      }
    });
    const projectId = selectedProjectRef.current?.id;
    if (projectId) {
      writeSyncedEpisodeVersions(projectId, syncedEpisodeUpdatedAtRef.current);
    }
  }, []);

  // 툴바 재시도 버튼 및 'online' 복구 이벤트 공용 핸들러
  const handleRetryEpisodeSave = useCallback(async () => {
    const projectId = selectedProjectRef.current?.id;
    if (!projectId || !userIdRef.current) return;
    if (
      episodeSaveConflictRef.current?.projectId === projectId ||
      episodeRecoveryConflictRef.current?.projectId === projectId
    ) {
      return;
    }

    if (loadFailedEpisodesProjectIdRef.current === projectId) {
      if (offlineDirtyEpisodesRef.current && episodesRef.current.length > 0) {
        pendingEpisodesSaveRef.current = true;
        await flushPendingEpisodes({ reloadAfterOfflineFlush: true });
      } else {
        setEditorSaveStatus('saving');
        setEditorSaveError(null);
        setEpisodesReloadTick(t => t + 1);
      }
      return;
    }

    pendingEpisodesSaveRef.current = true;
    await flushPendingEpisodes();
  }, [flushPendingEpisodes]);

  // 목록 이동·로고 클릭·로그아웃 직전 미저장 원고 플러시 및 실패 시 사용자 확인 가드
  const handleFlushBeforeLeave = useCallback(
    async (actionLabel: string): Promise<boolean> => {
      const hadPendingEditor = dispatchEditorFlushSync();
      if (hadPendingEditor) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      flushPendingLocalEpisodesSave();
      if (episodeRecoveryConflictRef.current || episodeSaveConflictRef.current) {
        return showConfirm(
          `아직 충돌 해결이 완료되지 않은 원고가 있습니다. 그래도 ${actionLabel}하시겠습니까?`
        );
      }
      if (!pendingEpisodesSaveRef.current && editorSaveStatusRef.current === 'saved') {
        return true;
      }
      const ok = pendingEpisodesSaveRef.current
        ? await flushPendingEpisodes({ reloadAfterOfflineFlush: false })
        : false;
      if (ok) return true;
      return showConfirm(
        `아직 서버에 저장되지 않은 원고가 있습니다. 그래도 ${actionLabel}하시겠습니까?`
      );
    },
    [flushPendingEpisodes, flushPendingLocalEpisodesSave, showConfirm]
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
  }, [blocker, flushPendingEpisodes, flushPendingLocalEpisodesSave, showConfirm]);

  // 미저장 상태 이탈 경고(beforeunload), 탭 백그라운드 플러시(visibilitychange), 온라인 복구(online)
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      flushPendingLocalEpisodesSave();
      if (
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
        flushPendingLocalEpisodesSave();
        if (pendingEpisodesSaveRef.current) {
          void flushPendingEpisodes();
        }
      }
    };

    const handleOnline = () => {
      const projectId = selectedProjectRef.current?.id;
      if (!projectId || !userIdRef.current) return;

      if (
        loadFailedEpisodesProjectIdRef.current === projectId ||
        editorSaveStatusRef.current === 'error'
      ) {
        void handleRetryEpisodeSave();
      }
      if (loadFailedForeshadowingsProjectIdRef.current === projectId) {
        setForeshadowingsReloadTick(t => t + 1);
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      flushPendingLocalEpisodesSave();
    };
  }, [flushPendingEpisodes, flushPendingLocalEpisodesSave, handleRetryEpisodeSave]);

  // QA-08: 집필실 Ctrl+S / Cmd+S 즉시 저장 요청 수신 및 동기 DB 플러시
  useEffect(() => {
    type ManualSaveResult = 'saved' | 'local-only' | 'error';
    const handleSaveNowEvent = (e: Event) => {
      const customEvent = e as CustomEvent<{ promise?: Promise<ManualSaveResult> }>;
      const savePromise = (async (): Promise<ManualSaveResult> => {
        await new Promise(resolve => setTimeout(resolve, 0));
        flushPendingLocalEpisodesSave();

        const projectId = selectedProjectRef.current?.id;
        if (!projectId) return 'saved';

        if (
          episodeSaveConflictRef.current?.projectId === projectId ||
          episodeRecoveryConflictRef.current?.projectId === projectId
        ) {
          return 'error';
        }

        if (!userIdRef.current) {
          return editorSaveStatusRef.current === 'error' ? 'error' : 'local-only';
        }

        const canSyncProject =
          loadedEpisodesProjectIdRef.current === projectId ||
          (loadFailedEpisodesProjectIdRef.current === projectId &&
            offlineDirtyEpisodesRef.current &&
            episodesRef.current.length > 0);

        if (canSyncProject) {
          const hasDirty =
            loadedEpisodesProjectIdRef.current === projectId
              ? episodesRef.current.some(
                  (ep, idx) =>
                    syncedEpisodeFingerprintsRef.current[ep.id] !==
                    buildEpisodeFingerprint(ep, idx)
                )
              : offlineDirtyEpisodesRef.current;

          if (hasDirty || editorSaveStatusRef.current === 'error') {
            pendingEpisodesSaveRef.current = true;
          }
        }

        if (!pendingEpisodesSaveRef.current) {
          return editorSaveStatusRef.current === 'error' ? 'error' : 'saved';
        }

        const ok = await flushPendingEpisodes({
          reloadAfterOfflineFlush: loadFailedEpisodesProjectIdRef.current === projectId,
        });
        return ok ? 'saved' : 'error';
      })();

      if (customEvent.detail) {
        customEvent.detail.promise = savePromise;
      }
    };

    window.addEventListener('novelflow:save-episodes-now', handleSaveNowEvent);
    return () => {
      window.removeEventListener('novelflow:save-episodes-now', handleSaveNowEvent);
    };
  }, [flushPendingEpisodes, flushPendingLocalEpisodesSave]);

  // 로드 완료된 에피소드 배열을 상태·추적맵·로컬스토리지에 일관 적용하는 공용 헬퍼
  const applyLoadedEpisodes = useCallback(
    (projectId: string, nextEpisodes: Episode[], loadedUserId: string | null) => {
      const epKey = `novelflow_episodes_${projectId}`;
      hydratedEpisodesRef.current = nextEpisodes;
      loadedEpisodesProjectIdRef.current = projectId;
      lastLoadedEpisodesUserIdRef.current = loadedUserId;
      loadFailedEpisodesProjectIdRef.current = null;
      offlineDirtyEpisodesRef.current = false;
      offlineBaselineFingerprintsRef.current = {};
      offlineBaselineUpdatedAtRef.current = {};
      const nextFingerprints: { [id: string]: string } = {};
      const nextUpdatedAt: { [id: string]: string } = {};
      nextEpisodes.forEach((ep, idx) => {
        nextFingerprints[ep.id] = buildEpisodeFingerprint(ep, idx);
        if (ep.updatedAt) {
          nextUpdatedAt[ep.id] = ep.updatedAt;
        }
      });
      syncedEpisodeFingerprintsRef.current = nextFingerprints;
      syncedEpisodeUpdatedAtRef.current = nextUpdatedAt;
      writeSyncedEpisodeVersions(projectId, nextUpdatedAt);
      pendingEpisodesSaveRef.current = false;
      setEpisodeSaveConflict(null);
      setSaveConflictError(null);
      setEditorSaveStatus('saved');
      setEditorSaveError(null);
      setEpisodes(nextEpisodes);
      setLayoutTree(prev => reconcilePanelsEpisodeSelection(prev, nextEpisodes));
      clearPendingLocalEpisodesForProject(projectId);
      writeLocalOrWarn(epKey, JSON.stringify(nextEpisodes));
    },
    [clearPendingLocalEpisodesForProject]
  );

  // QA-06: 멀티 기기 충돌 모달 — 내 현재 원고로 덮어쓰기
  const handleOverwriteServerConflict = useCallback(async () => {
    if (!episodeSaveConflict || isResolvingSaveConflict) return;
    const { projectId } = episodeSaveConflict;
    if (selectedProjectRef.current?.id !== projectId) {
      setEpisodeSaveConflict(null);
      return;
    }

    setIsResolvingSaveConflict(true);
    setSaveConflictError(null);
    try {
      const wasOfflineFallback =
        loadedEpisodesProjectIdRef.current !== projectId &&
        loadFailedEpisodesProjectIdRef.current === projectId;
      const ok = await persistEpisodesToDb(
        projectId,
        episodesRef.current,
        wasOfflineFallback
          ? {
              baselineFingerprints: offlineBaselineFingerprintsRef.current,
              baselineUpdatedAt: offlineBaselineUpdatedAtRef.current,
              forceOverwrite: true,
            }
          : { forceOverwrite: true }
      );
      if (!ok || selectedProjectRef.current?.id !== projectId) {
        setSaveConflictError(
          '내 원고로 서버를 덮어쓰지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.'
        );
        return;
      }
      pendingEpisodesSaveRef.current = false;
      setEpisodeSaveConflict(null);
      setSaveConflictError(null);
      if (wasOfflineFallback) {
        offlineDirtyEpisodesRef.current = false;
        setEpisodesReloadTick(t => t + 1);
      } else {
        setEditorSaveStatus('saved');
        setEditorSaveError(null);
      }
    } finally {
      setIsResolvingSaveConflict(false);
    }
  }, [episodeSaveConflict, isResolvingSaveConflict, persistEpisodesToDb]);

  // QA-06: 멀티 기기 충돌 모달 — 서버 최신본 불러오기
  const handleLoadServerLatestConflict = useCallback(() => {
    if (!episodeSaveConflict || isResolvingSaveConflict) return;
    const { projectId } = episodeSaveConflict;
    if (selectedProjectRef.current?.id !== projectId) {
      setEpisodeSaveConflict(null);
      return;
    }

    clearDirtyEpisodesMeta(projectId);
    clearPendingLocalEpisodesForProject(projectId);
    pendingEpisodesSaveRef.current = false;
    setEpisodeSaveConflict(null);
    setSaveConflictError(null);
    setEditorSaveStatus('saving');
    setEditorSaveError(null);
    setEpisodesReloadTick(t => t + 1);
  }, [episodeSaveConflict, isResolvingSaveConflict, clearPendingLocalEpisodesForProject]);

  // QA-01: 로컬 미동기화 최신본 복구(DB 반영) 선택 핸들러
  const handleRecoverLocalEpisodes = useCallback(async () => {
    if (!episodeRecoveryConflict || isResolvingRecovery) return;
    const { projectId, dbEpisodes, localEpisodes, dirtyMeta } = episodeRecoveryConflict;
    if (selectedProjectRef.current?.id !== projectId) {
      setEpisodeRecoveryConflict(null);
      return;
    }

    setIsResolvingRecovery(true);
    setRecoveryError(null);
    try {
      const dirtyIdSet = new Set(Object.keys(dirtyMeta));
      const localEpMap: { [id: string]: Episode } = {};
      localEpisodes.forEach(ep => {
        localEpMap[ep.id] = ep;
      });

      // DB 최신 목록을 베이스로 dirty 회차만 로컬 최신본으로 교체하고, DB에 없는 오프라인 신규 회차는 추가
      const mergedEpisodes: Episode[] = dbEpisodes.map(dbEp =>
        dirtyIdSet.has(dbEp.id) && localEpMap[dbEp.id] ? localEpMap[dbEp.id] : dbEp
      );
      const dbIdSet = new Set(dbEpisodes.map(ep => ep.id));
      localEpisodes.forEach(localEp => {
        if (dirtyIdSet.has(localEp.id) && !dbIdSet.has(localEp.id)) {
          mergedEpisodes.push(localEp);
        }
      });

      // DB 기준 fingerprint 세팅 후 dirty 회차들을 즉시 DB에 반영
      const dbFingerprints: { [id: string]: string } = {};
      dbEpisodes.forEach((ep, idx) => {
        dbFingerprints[ep.id] = buildEpisodeFingerprint(ep, idx);
      });
      syncedEpisodeFingerprintsRef.current = dbFingerprints;
      loadedEpisodesProjectIdRef.current = projectId;
      lastLoadedEpisodesUserIdRef.current = userIdRef.current;

      const ok = await persistEpisodesToDb(projectId, mergedEpisodes, {
        forceOverwrite: true,
      });
      if (!ok || selectedProjectRef.current?.id !== projectId) {
        loadedEpisodesProjectIdRef.current = null;
        setRecoveryError('로컬 원고를 서버에 반영하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.');
        return;
      }

      clearDirtyEpisodesMeta(projectId);
      writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');
      const syncedMergedEpisodes = mergedEpisodes.map(ep =>
        syncedEpisodeUpdatedAtRef.current[ep.id]
          ? { ...ep, updatedAt: syncedEpisodeUpdatedAtRef.current[ep.id] }
          : ep
      );
      applyLoadedEpisodes(projectId, syncedMergedEpisodes, userIdRef.current);
      setEpisodeRecoveryConflict(null);
    } finally {
      setIsResolvingRecovery(false);
    }
  }, [episodeRecoveryConflict, isResolvingRecovery, persistEpisodesToDb, applyLoadedEpisodes]);

  // QA-01: 서버 버전 불러오기 선택 핸들러
  const handleLoadServerEpisodes = useCallback(() => {
    if (!episodeRecoveryConflict || isResolvingRecovery) return;
    const { projectId, dbEpisodes } = episodeRecoveryConflict;
    if (selectedProjectRef.current?.id !== projectId) {
      setEpisodeRecoveryConflict(null);
      return;
    }

    clearDirtyEpisodesMeta(projectId);
    writeLocalOrWarn(getEpisodesDbSyncedKey(projectId), '1');
    applyLoadedEpisodes(projectId, dbEpisodes, userIdRef.current);
    setEpisodeRecoveryConflict(null);
    setRecoveryError(null);
  }, [episodeRecoveryConflict, isResolvingRecovery, applyLoadedEpisodes]);

  // 프로젝트 선택 시 해당 에피소드(회차) 자동 로드
  useEffect(() => {
    flushPendingLocalEpisodesSave();
    if (episodesDebounceTimerRef.current) {
      clearTimeout(episodesDebounceTimerRef.current);
      episodesDebounceTimerRef.current = null;
    }

    if (!selectedProjectId) {
      episodesLoadGenRef.current += 1;
      loadedEpisodesProjectIdRef.current = null;
      lastLoadedEpisodesUserIdRef.current = null;
      hydratedEpisodesRef.current = null;
      loadFailedEpisodesProjectIdRef.current = null;
      offlineDirtyEpisodesRef.current = false;
      offlineBaselineFingerprintsRef.current = {};
      offlineBaselineUpdatedAtRef.current = {};
      pendingEpisodesSaveRef.current = false;
      syncedEpisodeFingerprintsRef.current = {};
      syncedEpisodeUpdatedAtRef.current = {};
      setEpisodeRecoveryConflict(null);
      setRecoveryError(null);
      setEpisodeSaveConflict(null);
      setSaveConflictError(null);
      setEditorSaveStatus('saved');
      setEditorSaveError(null);
      setEpisodes([]);
      setLayoutTree(prev =>
        mapPanels(prev, panel =>
          panel.selectedEpisodeId === null ? panel : { ...panel, selectedEpisodeId: null }
        )
      );
      return;
    }

    // QA-03: 세션 만료 등으로 userId가 null이 된 경우 기존 메모리/미저장 ref를 초기화하지 않고 보존
    if (!userId) return;

    const isExplicitReload =
      lastProcessedReloadTickRef.current !== episodesReloadTick ||
      lastProcessedRemoteTickRef.current !== remoteRefreshTick;
    lastProcessedReloadTickRef.current = episodesReloadTick;
    lastProcessedRemoteTickRef.current = remoteRefreshTick;

    // QA-03: 동일 프로젝트·동일 사용자 세션 만료 → 새 탭 재로그인 복구 시 작업 중 원고 보존 및 즉시 재동기화
    if (
      !isExplicitReload &&
      loadedEpisodesProjectIdRef.current === selectedProjectId &&
      lastLoadedEpisodesUserIdRef.current === userId
    ) {
      if (pendingEpisodesSaveRef.current || editorSaveStatusRef.current === 'error') {
        void handleRetryEpisodeSave();
      }
      return;
    }

    let isCancelled = false;
    const projectId = selectedProjectId;
    episodesLoadGenRef.current += 1;
    episodesSaveSeqRef.current += 1;
    loadedEpisodesProjectIdRef.current = null;
    hydratedEpisodesRef.current = null;
    loadFailedEpisodesProjectIdRef.current = null;
    offlineDirtyEpisodesRef.current = false;
    offlineBaselineFingerprintsRef.current = {};
    offlineBaselineUpdatedAtRef.current = {};
    pendingEpisodesSaveRef.current = false;
    syncedEpisodeFingerprintsRef.current = {};
    syncedEpisodeUpdatedAtRef.current = {};
    setEpisodeRecoveryConflict(null);
    setRecoveryError(null);
    setEpisodeSaveConflict(null);
    setSaveConflictError(null);

    const loadEpisodes = async () => {
      const epKey = `novelflow_episodes_${projectId}`;
      const epSyncedKey = getEpisodesDbSyncedKey(projectId);

      // Supabase DB 연동 (1,000행 단위 range 페이지네이션으로 초장편 누락 방지)
      try {
        const PAGE_SIZE = 1000;
        const fetchPage = (from: number, to: number) =>
          supabase
            .from('episodes')
            .select('*')
            .eq('project_id', projectId)
            .is('deleted_at', null)
            .order('updated_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to);
        const allRows: NonNullable<Awaited<ReturnType<typeof fetchPage>>['data']> = [];

        let from = 0;
        while (true) {
          const { data: pageData, error } = await fetchPage(from, from + PAGE_SIZE - 1);
          if (isCancelled) return;
          if (error) throw error;
          if (!pageData || pageData.length === 0) break;
          allRows.push(...pageData);
          if (pageData.length < PAGE_SIZE) break;
          from += PAGE_SIZE;
        }
        const data = allRows;

        let localEpisodes: Episode[] = [];
        const localEpMap: { [key: string]: Episode } = {};
        try {
          const localSaved = safeGetItem(epKey);
          if (localSaved) {
            const parsedLocal = JSON.parse(localSaved);
            if (Array.isArray(parsedLocal)) {
              localEpisodes = filterValidObjectsWithStringId<Episode>(parsedLocal);
              localEpisodes.forEach(ep => {
                localEpMap[ep.id] = ep;
              });
            }
          }
        } catch {
          localEpisodes = [];
        }

        const dbEpisodes: Episode[] =
          data && data.length > 0
            ? data.map((d, idx) => ({
                id: d.id,
                projectId: d.project_id,
                title: d.title,
                content: d.content,
                charCount: d.char_count,
                isFolder: d.is_folder,
                parentId: d.parent_id,
                updatedAt: d.updated_at,
                orderIndex: d.order_index ?? idx,
                storyYear: d.story_year ?? null,
                storyTimeLabel: d.story_time_label ?? undefined,
                aiAnalyzedHash: d.ai_analyzed_hash ?? undefined,
              }))
            : [];

        // QA-01: 로컬 미동기화(dirty) 최신본 감지 시 DB 구버전 자동 덮어쓰기 차단 → 선택 모달 표시
        const dirtyMeta = readDirtyEpisodesMeta(projectId);
        const dirtyIds = Object.keys(dirtyMeta);
        if (dirtyIds.length > 0) {
          const dbEpIndexById: { [id: string]: number } = {};
          dbEpisodes.forEach((ep, idx) => {
            dbEpIndexById[ep.id] = idx;
          });
          const localIndexById: { [id: string]: number } = {};
          localEpisodes.forEach((ep, idx) => {
            localIndexById[ep.id] = idx;
          });

          const conflicts: DirtyEpisodeConflictItem[] = [];
          dirtyIds.forEach(dirtyId => {
            const localEp = localEpMap[dirtyId];
            if (!localEp) return;
            const localIdx = localIndexById[dirtyId] ?? 0;
            const dbIdx = dbEpIndexById[dirtyId];
            const dbEp = dbIdx !== undefined ? dbEpisodes[dbIdx] : undefined;

            const isDifferent =
              !dbEp ||
              buildEpisodeFingerprint(localEp, localIdx) !== buildEpisodeFingerprint(dbEp, dbIdx);

            if (isDifferent) {
              conflicts.push({
                id: localEp.id,
                title: localEp.title || dirtyMeta[dirtyId]?.title || '제목 없음',
                isFolder: Boolean(localEp.isFolder),
                localCharCount: localEp.charCount || 0,
                serverCharCount: dbEp ? dbEp.charCount || 0 : null,
                localUpdatedAt: dirtyMeta[dirtyId]?.updatedAt || localEp.updatedAt,
                serverUpdatedAt: dbEp ? dbEp.updatedAt : null,
              });
            }
          });

          if (conflicts.length > 0) {
            clearPendingLocalEpisodesForProject(projectId);
            setEpisodeRecoveryConflict({
              projectId,
              dbEpisodes,
              localEpisodes,
              dirtyMeta,
              conflicts,
            });
            return;
          }

          // 로컬 dirty 메타와 DB가 이미 100% 동일하면 잔여 dirty 메타만 정리
          clearDirtyEpisodesMeta(projectId);
        }

        if (dbEpisodes.length > 0) {
          applyLoadedEpisodes(projectId, dbEpisodes, userId);
          writeLocalOrWarn(epSyncedKey, '1');
        } else {
          // QA-11: 최초 1회 DB 동기화 완료 이후에는 DB 0건일 때 오래된 로컬 캐시 재업서트(유령 부활) 차단
          const alreadySynced = safeGetItem(epSyncedKey) === '1';
          if (alreadySynced) {
            applyLoadedEpisodes(projectId, [], userId);
          } else if (localEpisodes.length > 0) {
            // 최초 1회 로컬→DB 이관 (누락 4컬럼 + deleted_at: null 모두 포함)
            const upsertData = localEpisodes.map((p, idx) => ({
              id: p.id,
              project_id: projectId,
              title: p.title,
              content: p.content,
              char_count: p.charCount || 0,
              is_folder: p.isFolder || false,
              parent_id: p.parentId || null,
              order_index: p.orderIndex !== undefined ? p.orderIndex : idx,
              story_year: p.storyYear ?? null,
              story_time_label: p.storyTimeLabel || null,
              ai_analyzed_hash: p.aiAnalyzedHash || null,
              deleted_at: null,
              updated_at: p.updatedAt || new Date().toISOString(),
            }));
            const { data: migratedRows, error: upsertError } = await supabase
              .from('episodes')
              .upsert(upsertData)
              .select('id, updated_at');
            if (isCancelled) return;
            if (upsertError) throw upsertError;
            const migratedUpdatedMap: { [id: string]: string } = {};
            (migratedRows || []).forEach((r: { id: string; updated_at: string }) => {
              migratedUpdatedMap[r.id] = r.updated_at;
            });
            const migratedEpisodes = localEpisodes.map(ep =>
              migratedUpdatedMap[ep.id] ? { ...ep, updatedAt: migratedUpdatedMap[ep.id] } : ep
            );
            writeLocalOrWarn(epSyncedKey, '1');
            applyLoadedEpisodes(projectId, migratedEpisodes, userId);
          } else {
            // DB 및 로컬 모두 비었을 때 빈 문서 1건 초기화 (유저 자동 회차 제목 설정 반영)
            const namingConfig = hasHydratedEpisodeNamingConfig(userId)
              ? readCachedEpisodeNamingConfig(userId)
              : await fetchUserEpisodeNamingConfig(userId);
            if (isCancelled) return;
            const {
              title: initialTitle,
              nextConfig: nextNamingConfig,
              shouldPersistConfig: shouldPersistNamingConfig,
            } = resolveNextEpisodeTitle([], namingConfig);

            const initialEpisodes: Episode[] = [
              {
                id: crypto.randomUUID(),
                projectId,
                title: initialTitle,
                content: '',
                charCount: 0,
                orderIndex: 0,
                storyYear: null,
                updatedAt: new Date().toISOString(),
              },
            ];
            const upsertData = initialEpisodes.map((p, idx) => ({
              id: p.id,
              project_id: projectId,
              title: p.title,
              content: p.content,
              char_count: p.charCount,
              is_folder: false,
              parent_id: null,
              order_index: p.orderIndex ?? idx,
              story_year: p.storyYear ?? null,
              story_time_label: null,
              ai_analyzed_hash: null,
              deleted_at: null,
              updated_at: p.updatedAt,
            }));
            const { data: createdRows, error: upsertError } = await supabase
              .from('episodes')
              .upsert(upsertData)
              .select('id, updated_at');
            if (isCancelled) return;
            if (upsertError) throw upsertError;
            if (shouldPersistNamingConfig) {
              void saveUserEpisodeNamingConfig(userId, nextNamingConfig, { notifyOnError: true });
            }
            const createdUpdatedMap: { [id: string]: string } = {};
            (createdRows || []).forEach((r: { id: string; updated_at: string }) => {
              createdUpdatedMap[r.id] = r.updated_at;
            });
            const syncedInitial = initialEpisodes.map(ep =>
              createdUpdatedMap[ep.id] ? { ...ep, updatedAt: createdUpdatedMap[ep.id] } : ep
            );
            writeLocalOrWarn(epSyncedKey, '1');
            applyLoadedEpisodes(projectId, syncedInitial, userId);
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Supabase fetch error, fallback to local storage:', err);
        loadFailedEpisodesProjectIdRef.current = projectId;
        setEditorSaveStatus('error');
        setEditorSaveError(classifySupabaseSaveError(err));
        const saved = safeGetItem(epKey);
        if (saved) {
          try {
            const rawParsed = JSON.parse(saved);
            if (!Array.isArray(rawParsed)) {
              throw new Error('Invalid local episodes payload');
            }
            const parsed = filterValidObjectsWithStringId<Episode>(rawParsed);
            const baseline: { [id: string]: string } = {};
            const persistedVersions = readSyncedEpisodeVersions(projectId);
            const baselineUpdatedAt: { [id: string]: string } = {};
            parsed.forEach((ep, idx) => {
              baseline[ep.id] = buildEpisodeFingerprint(ep, idx);
              const knownVersion = persistedVersions[ep.id] || ep.updatedAt;
              if (knownVersion) {
                baselineUpdatedAt[ep.id] = knownVersion;
              }
            });
            offlineBaselineFingerprintsRef.current = baseline;
            offlineBaselineUpdatedAtRef.current = baselineUpdatedAt;
            hydratedEpisodesRef.current = parsed;
            setEpisodes(parsed);
            setLayoutTree(prev => reconcilePanelsEpisodeSelection(prev, parsed));
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadEpisodes();
    return () => {
      isCancelled = true;
    };
  }, [
    selectedProjectId,
    userId,
    episodesReloadTick,
    remoteRefreshTick,
    flushPendingLocalEpisodesSave,
    clearPendingLocalEpisodesForProject,
    applyLoadedEpisodes,
    handleRetryEpisodeSave,
  ]);

  // 에피소드 변경 시 자동 저장 및 로컬 스토리지 동기화 (로컬 JSON.stringify 400ms 디바운스 · 이탈/숨김 시 즉시 플러시)
  useEffect(() => {
    if (!selectedProjectId) return;
    if (hydratedEpisodesRef.current === episodes) return;

    const projectId = selectedProjectId;
    const nowIso = new Date().toISOString();

    // 초기 DB 로드 실패 폴백 상태에서 사용자가 로컬 원고를 편집한 경우: 로컬 임시 보관 + dirty 영속 마킹 + 재동기화 대기
    if (loadedEpisodesProjectIdRef.current !== projectId) {
      if (loadFailedEpisodesProjectIdRef.current === projectId && episodes.length > 0) {
        const offlineDirtyEntries: DirtyEpisodesMetaMap = {};
        episodes.forEach((ep, idx) => {
          const fp = buildEpisodeFingerprint(ep, idx);
          if (offlineBaselineFingerprintsRef.current[ep.id] !== fp) {
            offlineDirtyEntries[ep.id] = {
              updatedAt: ep.updatedAt || nowIso,
              title: ep.title,
            };
          }
        });
        offlineDirtyEpisodesRef.current = true;
        pendingEpisodesSaveRef.current = true;
        scheduleLocalEpisodesSave(projectId, episodes, offlineDirtyEntries);
        setEditorSaveStatus('error');
        setEditorSaveError('오프라인/초기 로드 실패 상태에서 편집 중입니다. 로컬에 임시 보관되었으며 연결 복구 시 자동 동기화됩니다.');
      }
      return;
    }

    let isCancelled = false;
    // 변경된 회차별 로컬 dirty 메타 수집 및 제거된 회차 여부 계산
    const nextDirtyEntries: DirtyEpisodesMetaMap = {};
    const currentIdSet = new Set<string>();
    episodes.forEach((ep, idx) => {
      currentIdSet.add(ep.id);
      const fp = buildEpisodeFingerprint(ep, idx);
      if (syncedEpisodeFingerprintsRef.current[ep.id] !== fp) {
        nextDirtyEntries[ep.id] = {
          updatedAt: ep.updatedAt || nowIso,
          title: ep.title,
        };
      }
    });
    const hasRemovedSyncedIds = Object.keys(syncedEpisodeFingerprintsRef.current).some(
      id => !currentIdSet.has(id)
    );
    const hasDirtyChanges = Object.keys(nextDirtyEntries).length > 0 || hasRemovedSyncedIds;

    // QA-03: 세션 만료로 userId가 null이 되었을 때 무변경 재실행으로 'saving' 고착 방지 & 실변경은 로컬 보존 + error 안내
    if (!userId) {
      if (hasDirtyChanges) {
        scheduleLocalEpisodesSave(projectId, episodes, nextDirtyEntries);
        pendingEpisodesSaveRef.current = true;
        setEditorSaveStatus('error');
        setEditorSaveError('로그인 세션이 만료되어 서버 저장이 일시 중단되었습니다. 로컬에 안전하게 보관 중입니다.');
      }
      return;
    }

    if (!hasDirtyChanges && !pendingEpisodesSaveRef.current) {
      scheduleLocalEpisodesSave(projectId, episodes);
      return;
    }

    // QA-06: 멀티 기기 충돌 모달이 열려 있는 동안은 로컬 임시 보관만 유지하고 DB 자동 저장 재발사 차단
    if (episodeSaveConflictRef.current?.projectId === projectId) {
      scheduleLocalEpisodesSave(projectId, episodes, nextDirtyEntries);
      pendingEpisodesSaveRef.current = true;
      return;
    }

    // 1. 로컬스토리지 400ms 디바운스 반영 (이탈·탭 숨김·프로젝트 전환 시 즉시 동기 기록 + dirty 메타 동시 영속화)
    scheduleLocalEpisodesSave(projectId, episodes, nextDirtyEntries);
    pendingEpisodesSaveRef.current = true;
    setEditorSaveStatus('saving');
    setEditorSaveError(null);

    const timer = setTimeout(async () => {
      episodesDebounceTimerRef.current = null;
      if (isCancelled || loadedEpisodesProjectIdRef.current !== projectId) return;

      const ok = await persistEpisodesToDb(projectId, episodes);
      if (!isCancelled && ok && episodesRef.current === episodes) {
        pendingEpisodesSaveRef.current = false;
        setEditorSaveStatus('saved');
        setEditorSaveError(null);
      }
    }, 1000);
    episodesDebounceTimerRef.current = timer;

    return () => {
      isCancelled = true;
      clearTimeout(timer);
      if (episodesDebounceTimerRef.current === timer) {
        episodesDebounceTimerRef.current = null;
      }
    };
  }, [episodes, selectedProjectId, userId, persistEpisodesToDb, scheduleLocalEpisodesSave]);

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

    let isCancelled = false;
    loadedNodesProjectIdRef.current = null;
    hydratedNodesRef.current = null;
    syncedNodeIdsRef.current = {};

    const loadNodes = async () => {
      const nodesKey = `novelflow_nodes_${selectedProjectId}`;
      const nodesSyncedKey = `novelflow_nodes_db_synced_${selectedProjectId}`;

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
          try {
            const localRaw = localStorage.getItem(nodesKey);
            if (localRaw) {
              const parsedLocalNodes = JSON.parse(localRaw);
              if (Array.isArray(parsedLocalNodes)) {
                (parsedLocalNodes as Node[]).forEach(n => {
                  if (n && typeof n.id === 'string') {
                    localNodeMap[n.id] = n;
                  }
                });
              }
            }
          } catch {
            localNodeMap = {};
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
          writeLocalOrWarn(nodesKey, JSON.stringify(dbNodes));
          writeLocalOrWarn(nodesSyncedKey, '1');
        } else {
          const alreadySynced = localStorage.getItem(nodesSyncedKey) === '1';
          if (alreadySynced) {
            const emptyNodes: Node[] = [];
            hydratedNodesRef.current = emptyNodes;
            setRelationNodes(emptyNodes);
            writeLocalOrWarn(nodesKey, '[]');
          } else {
            // 최초 1회: 로컬스토리지 복구(비UUID ID 정규화 포함), 없으면 빈 배열
            const saved = localStorage.getItem(nodesKey);
            let rawNodes: Node[] = [];
            if (saved !== null) {
              try {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) rawNodes = parsed;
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
                const savedLinks = localStorage.getItem(linksKey);
                if (savedLinks) {
                  const parsedLinks = JSON.parse(savedLinks);
                  if (Array.isArray(parsedLinks)) {
                    const remappedLinks = parsedLinks.map((l: { from?: string; to?: string }) => ({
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
              if (archiveSyncPromiseRef.current) {
                await archiveSyncPromiseRef.current.catch(() => {});
              }
              const validArchiveIds = new Set(
                archiveItemsRef.current.filter(a => isValidUUID(a.id)).map(a => a.id)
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
        const saved = localStorage.getItem(nodesKey);
        if (saved) {
          try {
            const parsedNodes = JSON.parse(saved);
            setRelationNodes(
              Array.isArray(parsedNodes)
                ? (parsedNodes as Node[]).filter(
                    (n): n is Node => Boolean(n && typeof n === 'object' && typeof n.id === 'string')
                  )
                : []
            );
          } catch (e) {
            console.error(e);
            setRelationNodes([]);
          }
        } else {
          setRelationNodes([]);
        }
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
  }, [selectedProjectId, userId, remoteRefreshTick]);

  // 인물 관계도 노드 데이터 변경 시 자동 저장 (로컬 즉시 + Supabase 디바운스 Upsert & 명시적 삭제 ID 정밀 Delete)
  useEffect(() => {
    if (!selectedProjectId || loadedNodesProjectIdRef.current !== selectedProjectId) return;
    if (hydratedNodesRef.current === relationNodes) return;

    let isCancelled = false;
    const projectId = selectedProjectId;
    const nodesKey = `novelflow_nodes_${projectId}`;
    writeLocalOrWarn(nodesKey, JSON.stringify(relationNodes));

    if (!userId) return;

    const timer = setTimeout(async () => {
      if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedNodesProjectIdRef.current !== projectId) return;
      try {
        if (archiveSyncPromiseRef.current) {
          await archiveSyncPromiseRef.current.catch(() => {});
        }
        if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedNodesProjectIdRef.current !== projectId) return;

        let didWrite = false;
        const currentIdSet = new Set<string>();

        if (relationNodes.length > 0) {
          const validArchiveIds = new Set(
            archiveItemsRef.current.filter(a => isValidUUID(a.id)).map(a => a.id)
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
  }, [relationNodes, selectedProjectId, userId, notifyOtherTabsSaved, reportAuxSyncError, clearAuxSyncError]);

  // 복선 타임라인 데이터 로드
  useEffect(() => {
    if (!selectedProjectId) {
      loadedForeshadowingsProjectIdRef.current = null;
      hydratedForeshadowingsRef.current = null;
      loadFailedForeshadowingsProjectIdRef.current = null;
      syncedForeshadowingIdsRef.current = {};
      setForeshadowings([]);
      return;
    }

    if (!userId) return;

    let isCancelled = false;
    const projectId = selectedProjectId;
    loadedForeshadowingsProjectIdRef.current = null;
    hydratedForeshadowingsRef.current = null;
    loadFailedForeshadowingsProjectIdRef.current = null;
    syncedForeshadowingIdsRef.current = {};

    const loadForeshadowings = async () => {
      const fsKey = `novelflow_foreshadowings_${projectId}`;

      // Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('foreshadowings')
          .select('*')
          .eq('project_id', projectId)
          .order('created_at', { ascending: true });

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          const dbFs: Foreshadowing[] = data.map(d => ({
            id: d.id,
            projectId: d.project_id,
            title: d.title,
            description: d.description || '',
            createdChapter: d.created_chapter,
            targetChapter: d.target_chapter,
            createdEpisodeId: d.created_episode_id || undefined,
            createdEpisodeTitle: d.created_episode_title || undefined,
            isResolved: d.is_resolved,
            createdAt: d.created_at
          }));
          hydratedForeshadowingsRef.current = dbFs;
          loadedForeshadowingsProjectIdRef.current = projectId;
          loadFailedForeshadowingsProjectIdRef.current = null;
          const nextFsIds: { [id: string]: true } = {};
          dbFs.forEach(f => {
            nextFsIds[f.id] = true;
          });
          syncedForeshadowingIdsRef.current = nextFsIds;
          setForeshadowings(dbFs);
          writeLocalOrWarn(fsKey, JSON.stringify(dbFs));
        } else {
          // DB가 비어있는 경우 로컬스토리지 복구 시도
          const saved = localStorage.getItem(fsKey);
          let fsToUpsert: Foreshadowing[] = [];
          if (saved) {
            try {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed)) {
                fsToUpsert = filterValidObjectsWithStringId<Foreshadowing>(parsed);
              }
            } catch (e) {
              console.error(e);
            }
          }
          if (fsToUpsert.length > 0) {
            const sanitized = fsToUpsert.map(f => ({
              ...f,
              id: ensureUUID(f.id)
            }));

            const upsertData = sanitized.map(f => ({
              id: f.id,
              project_id: projectId,
              title: f.title,
              description: f.description || '',
              created_chapter: f.createdChapter,
              target_chapter: f.targetChapter,
              created_episode_id: f.createdEpisodeId || null,
              created_episode_title: f.createdEpisodeTitle || null,
              is_resolved: f.isResolved,
              created_at: f.createdAt || new Date().toISOString()
            }));
            const { error: upsertError } = await supabase.from('foreshadowings').upsert(upsertData);
            if (isCancelled) return;
            if (upsertError) throw upsertError;

            hydratedForeshadowingsRef.current = sanitized;
            loadedForeshadowingsProjectIdRef.current = projectId;
            loadFailedForeshadowingsProjectIdRef.current = null;
            const nextFsIds: { [id: string]: true } = {};
            sanitized.forEach(f => {
              nextFsIds[f.id] = true;
            });
            syncedForeshadowingIdsRef.current = nextFsIds;
            setForeshadowings(sanitized);
            writeLocalOrWarn(fsKey, JSON.stringify(sanitized));
          } else {
            const emptyFs: Foreshadowing[] = [];
            hydratedForeshadowingsRef.current = emptyFs;
            loadedForeshadowingsProjectIdRef.current = projectId;
            loadFailedForeshadowingsProjectIdRef.current = null;
            syncedForeshadowingIdsRef.current = {};
            setForeshadowings(emptyFs);
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load foreshadowings from Supabase, fallback:', err);
        loadFailedForeshadowingsProjectIdRef.current = projectId;
        const saved = localStorage.getItem(fsKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            setForeshadowings(filterValidObjectsWithStringId<Foreshadowing>(parsed));
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadForeshadowings();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId, foreshadowingsReloadTick, remoteRefreshTick]);

  // 복선 타임라인 데이터 변경 시 동기화 (로컬스토리지 즉시 동기화 및 Supabase 명시적 삭제 ID 정밀 연동)
  useEffect(() => {
    if (!selectedProjectId || loadedForeshadowingsProjectIdRef.current !== selectedProjectId) return;
    if (hydratedForeshadowingsRef.current === foreshadowings) return;

    let isCancelled = false;
    const projectId = selectedProjectId;
    const fsKey = `novelflow_foreshadowings_${projectId}`;
    // 1. 로컬스토리지 즉시 동기화 (Alt+Tab, 탭 전환, 화면 이탈 시 데이터 손실 완벽 방지)
    writeLocalOrWarn(fsKey, JSON.stringify(foreshadowings));

    // 2. Supabase DB 백엔드 동기화
    if (!userId) return;

    const timer = setTimeout(async () => {
      if (isCancelled || loadedForeshadowingsProjectIdRef.current !== projectId) return;
      try {
        let didWrite = false;
        const currentIdSet = new Set<string>();

        if (foreshadowings.length > 0) {
          const upsertData = foreshadowings.map(f => {
            const id = ensureUUID(f.id);
            currentIdSet.add(id);
            return {
              id,
              project_id: projectId,
              title: f.title,
              description: f.description || '',
              created_chapter: f.createdChapter,
              target_chapter: f.targetChapter,
              created_episode_id: f.createdEpisodeId || null,
              created_episode_title: f.createdEpisodeTitle || null,
              is_resolved: f.isResolved,
              created_at: f.createdAt || new Date().toISOString()
            };
          });

          const { error: upsertError } = await supabase
            .from('foreshadowings')
            .upsert(upsertData);
          if (upsertError) throw upsertError;
          if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedForeshadowingsProjectIdRef.current !== projectId) return;
          upsertData.forEach(u => {
            syncedForeshadowingIdsRef.current[u.id] = true;
          });
          didWrite = true;
        }

        // 다중 탭 보호: 이 탭이 알고 있던 복선 중 명시적으로 삭제된 ID만 정밀 삭제 (타 탭 신규 복선 보존)
        const idsToDelete = Object.keys(syncedForeshadowingIdsRef.current).filter(
          id => !currentIdSet.has(id)
        );
        if (idsToDelete.length > 0) {
          const { error: delError } = await supabase
            .from('foreshadowings')
            .delete()
            .eq('project_id', projectId)
            .in('id', idsToDelete);
          if (delError) throw delError;
          if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedForeshadowingsProjectIdRef.current !== projectId) return;
          idsToDelete.forEach(id => {
            delete syncedForeshadowingIdsRef.current[id];
          });
          didWrite = true;
        }

        clearAuxSyncError('복선');
        if (didWrite) {
          notifyOtherTabsSaved(projectId);
        }
      } catch (err) {
        console.error('Failed to sync foreshadowings to Supabase:', err);
        reportAuxSyncError('복선');
      }
    }, 400);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [foreshadowings, selectedProjectId, userId, notifyOtherTabsSaved, reportAuxSyncError, clearAuxSyncError]);

  // 아카이브 데이터 로드 (Supabase DB 연동 + LocalStorage 폴백 및 최초 1회 자동 이관)
  useEffect(() => {
    if (!selectedProjectId) {
      loadedArchivesProjectIdRef.current = null;
      hydratedArchivesRef.current = null;
      syncedArchiveIdsRef.current = {};
      setArchiveItems([]);
      return;
    }

    if (!userId) return;

    let isCancelled = false;
    loadedArchivesProjectIdRef.current = null;
    hydratedArchivesRef.current = null;
    syncedArchiveIdsRef.current = {};

    const loadArchives = async () => {
      const archiveKey = `novelflow_archives_${selectedProjectId}`;
      const archiveSyncedKey = `novelflow_archives_db_synced_${selectedProjectId}`;

      // Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('archives')
          .select('*')
          .eq('project_id', selectedProjectId)
          .order('updated_at', { ascending: false });

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          let localArchMap: { [key: string]: ArchiveItem } = {};
          try {
            const localSaved = localStorage.getItem(archiveKey);
            if (localSaved) {
              const parsedLocal = JSON.parse(localSaved);
              if (Array.isArray(parsedLocal)) {
                (parsedLocal as ArchiveItem[]).forEach(item => {
                  if (item && typeof item.id === 'string') {
                    localArchMap[item.id] = item;
                  }
                });
              }
            }
          } catch {
            localArchMap = {};
          }

          const dbArchives: ArchiveItem[] = data.map(d => {
            const localBackup = localArchMap[d.id];
            const hasDbMeta =
              d.character_meta &&
              typeof d.character_meta === 'object' &&
              Object.keys(d.character_meta).length > 0;
            return {
              id: d.id,
              projectId: d.project_id,
              name: d.name,
              category: d.category,
              summary: d.summary || '',
              description: d.description || '',
              tags: Array.isArray(d.tags) ? d.tags : [],
              attributes: Array.isArray(d.attributes) ? d.attributes : [],
              characterMeta: hasDbMeta ? d.character_meta : localBackup?.characterMeta,
              createdAt: d.created_at,
              updatedAt: d.updated_at,
            };
          });
          const nextArchiveIds: { [id: string]: true } = {};
          dbArchives.forEach(a => {
            nextArchiveIds[a.id] = true;
          });
          syncedArchiveIdsRef.current = nextArchiveIds;
          hydratedArchivesRef.current = dbArchives;
          archiveItemsRef.current = dbArchives;
          setArchiveItems(dbArchives);
          writeLocalOrWarn(archiveKey, JSON.stringify(dbArchives));
          writeLocalOrWarn(archiveSyncedKey, '1');
        } else {
          const alreadySynced = localStorage.getItem(archiveSyncedKey) === '1';
          const saved = localStorage.getItem(archiveKey);
          let localItems: ArchiveItem[] = [];
          if (saved) {
            try {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed)) localItems = filterValidObjectsWithStringId<ArchiveItem>(parsed);
            } catch (e) {
              console.error(e);
            }
          }

          if (!alreadySynced && localItems.length > 0) {
            // 최초 1회: DB 테이블 생성 이전 로컬 데이터를 비UUID 정규화 후 Supabase로 자동 이관
            const archIdRemap: { [oldId: string]: string } = {};
            const normalizedItems: ArchiveItem[] = localItems.map(item => {
              if (isValidUUID(item.id)) {
                return { ...item, projectId: selectedProjectId };
              }
              const nextId = crypto.randomUUID();
              archIdRemap[item.id] = nextId;
              return { ...item, id: nextId, projectId: selectedProjectId };
            });

            if (Object.keys(archIdRemap).length > 0) {
              // 연결된 로컬 연대기·관계도 노드·유사도 무시 쌍의 아카이브 ID 동시 치환
              const historyKey = `novelflow_char_history_${selectedProjectId}`;
              try {
                const rawHist = localStorage.getItem(historyKey);
                if (rawHist) {
                  const parsedHist = filterValidObjectsWithStringId<CharacterHistoryLog>(JSON.parse(rawHist));
                  if (parsedHist.length > 0) {
                    const remappedHist = parsedHist.map(l =>
                      archIdRemap[l.characterId]
                        ? { ...l, characterId: archIdRemap[l.characterId] }
                        : l
                    );
                    writeLocalOrWarn(historyKey, JSON.stringify(remappedHist));
                    setCharacterHistoryLogs(prev =>
                      prev.map(l =>
                        archIdRemap[l.characterId]
                          ? { ...l, characterId: archIdRemap[l.characterId] }
                          : l
                      )
                    );
                  }
                }
              } catch (e) {
                console.error(e);
              }

              const nodesKey = `novelflow_nodes_${selectedProjectId}`;
              try {
                const rawNodes = localStorage.getItem(nodesKey);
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

              const ignoredSimKey = `novelflow_ignored_similarity_${selectedProjectId}`;
              try {
                const rawPairs = localStorage.getItem(ignoredSimKey);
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
            }

            hydratedArchivesRef.current = normalizedItems;
            archiveItemsRef.current = normalizedItems;
            setArchiveItems(normalizedItems);
            writeLocalOrWarn(archiveKey, JSON.stringify(normalizedItems));
            await runArchiveDbSync(selectedProjectId, normalizedItems);
          } else {
            const emptyArchives: ArchiveItem[] = [];
            hydratedArchivesRef.current = emptyArchives;
            archiveItemsRef.current = emptyArchives;
            setArchiveItems(emptyArchives);
            writeLocalOrWarn(archiveKey, '[]');
            writeLocalOrWarn(archiveSyncedKey, '1');
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load archives from Supabase, fallback to local:', err);
        const saved = localStorage.getItem(archiveKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            archiveItemsRef.current = filterValidObjectsWithStringId<ArchiveItem>(parsed);
            setArchiveItems(archiveItemsRef.current);
          } catch (e) {
            console.error(e);
            archiveItemsRef.current = [];
            setArchiveItems([]);
          }
        } else {
          archiveItemsRef.current = [];
          setArchiveItems([]);
        }
      } finally {
        if (!isCancelled) {
          loadedArchivesProjectIdRef.current = selectedProjectId;
        }
      }
    };

    loadArchives();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId, runArchiveDbSync, remoteRefreshTick]);

  // 아카이브 데이터 변경 시 자동 저장 (로컬 즉시 + Supabase 디바운스 Upsert & 명시적 삭제 ID 정밀 Delete)
  useEffect(() => {
    if (!selectedProjectId || loadedArchivesProjectIdRef.current !== selectedProjectId) return;
    if (hydratedArchivesRef.current === archiveItems) return;

    const projectId = selectedProjectId;
    const archiveKey = `novelflow_archives_${projectId}`;
    writeLocalOrWarn(archiveKey, JSON.stringify(archiveItems));

    if (!userId) return;

    const timer = setTimeout(() => {
      if (selectedProjectRef.current?.id !== projectId || loadedArchivesProjectIdRef.current !== projectId) return;
      runArchiveDbSync(projectId, archiveItems)
        .then(() => {
          clearAuxSyncError('아카이브');
        })
        .catch(err => {
          console.error('Failed to sync archives to Supabase:', err);
          reportAuxSyncError('아카이브');
        });
    }, 400);

    return () => clearTimeout(timer);
  }, [archiveItems, selectedProjectId, userId, runArchiveDbSync, reportAuxSyncError, clearAuxSyncError]);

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

    loadedHistoryProjectIdRef.current = null;
    hydratedHistoryRef.current = null;
    syncedHistoryIdsRef.current = {};
    const historyKey = `novelflow_char_history_${selectedProjectId}`;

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
          writeLocalOrWarn(historyKey, JSON.stringify(dbLogs));
          writeLocalOrWarn(historySyncedKey, '1');
        } else {
          if (archiveSyncPromiseRef.current) {
            await archiveSyncPromiseRef.current.catch(() => {});
          }
          if (isCancelled) return;

          const alreadySynced = localStorage.getItem(historySyncedKey) === '1';
          const saved = localStorage.getItem(historyKey);
          if (!alreadySynced && saved) {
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
            writeLocalOrWarn(historyKey, '[]');
            writeLocalOrWarn(historySyncedKey, '1');
          }
        }
      } catch {
        if (isCancelled) return;
        // character_history_logs 테이블 오류 시에도 로컬스토리지로 무중단 폴백
        const saved = localStorage.getItem(historyKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            setCharacterHistoryLogs(filterValidObjectsWithStringId<CharacterHistoryLog>(parsed));
          } catch {
            setCharacterHistoryLogs([]);
          }
        } else {
          setCharacterHistoryLogs([]);
        }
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
  }, [selectedProjectId, userId, remoteRefreshTick]);

  // 캐릭터 활동 연대기 변경 시 로컬스토리지 즉시 저장 + 부모 아카이브 보장 후 Supabase 디바운스 동기화
  useEffect(() => {
    if (!selectedProjectId || loadedHistoryProjectIdRef.current !== selectedProjectId) return;
    if (hydratedHistoryRef.current === characterHistoryLogs) return;

    let isCancelled = false;
    const projectId = selectedProjectId;
    const historyKey = `novelflow_char_history_${projectId}`;
    writeLocalOrWarn(historyKey, JSON.stringify(characterHistoryLogs));

    if (!userId) return;

    const timer = setTimeout(async () => {
      if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedHistoryProjectIdRef.current !== projectId) return;
      try {
        if (archiveSyncPromiseRef.current) {
          await archiveSyncPromiseRef.current.catch(() => {});
        }
        if (isCancelled || selectedProjectRef.current?.id !== projectId || loadedHistoryProjectIdRef.current !== projectId) return;

        const validArchiveIdSet = new Set(
          archiveItemsRef.current.filter(a => isValidUUID(a.id)).map(a => a.id)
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
  }, [characterHistoryLogs, selectedProjectId, userId, notifyOtherTabsSaved, reportAuxSyncError, clearAuxSyncError]);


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
  }, [showConfirm]);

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
        onOpenProjectSettings={() => setShowProjectSettingsModal(true)}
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
                <Suspense fallback={null}>
                  <InfoPage themeMode={themeMode} onClose={() => handleFeatureSelect('projects')} />
                </Suspense>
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
        <Suspense fallback={null}>
          <CreateProjectModal
            themeMode={themeMode}
            onClose={() => setShowCreateModal(false)}
            onSubmit={handleCreateProject}
          />
        </Suspense>
      )}

      {/* 작품 설정 모달 */}
      {showProjectSettingsModal && selectedProject && (
        <Suspense fallback={null}>
          <ProjectSettingsModal
            themeMode={themeMode}
            project={selectedProject}
            episodeCount={episodes.filter(ep => !ep.isFolder).length}
            onClose={() => setShowProjectSettingsModal(false)}
            onSubmit={handleUpdateProjectDetails}
          />
        </Suspense>
      )}

      {/* QA-01: 미동기화 로컬 원고 복구 선택 모달 */}
      {episodeRecoveryConflict && (
        <Suspense fallback={null}>
          <EpisodeRecoveryModal
            isDark={isDark}
            isOpen={true}
            conflicts={episodeRecoveryConflict.conflicts}
            isSubmitting={isResolvingRecovery}
            errorMessage={recoveryError}
            onRecoverLocal={() => { void handleRecoverLocalEpisodes(); }}
            onLoadServer={handleLoadServerEpisodes}
          />
        </Suspense>
      )}

      {/* QA-06: 멀티 기기 동시 편집 충돌 해결 모달 */}
      {episodeSaveConflict && (
        <Suspense fallback={null}>
          <EpisodeConflictModal
            isDark={isDark}
            isOpen={true}
            conflicts={episodeSaveConflict.conflicts}
            isSubmitting={isResolvingSaveConflict}
            errorMessage={saveConflictError}
            onOverwriteServer={() => { void handleOverwriteServerConflict(); }}
            onLoadServerLatest={handleLoadServerLatestConflict}
          />
        </Suspense>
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
