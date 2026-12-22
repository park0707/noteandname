import { useState, useEffect, useCallback, useRef } from 'react';
import { useBlocker } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { safeSetItem, safeGetItem, safeRemoveItem } from '../lib/safeStorage';
import { useAuth } from '../context/AuthContext';
import Sidebar from '../components/Sidebar';
import CreateProjectModal from '../components/CreateProjectModal';
import ProjectSettingsModal from '../components/ProjectSettingsModal';
import EpisodeRecoveryModal from '../components/workspace/EpisodeRecoveryModal';
import type { DirtyEpisodeConflictItem } from '../components/workspace/EpisodeRecoveryModal';
import { Plus, FolderOpen, Trash2, AlertCircle, RefreshCw, X } from 'lucide-react';
import InfoPage from './InfoPage';
import { useAlertConfirm } from '../context/AlertConfirmContext';

// Import new modularized components
import WorkspaceLayoutManager from '../components/workspace/WorkspaceLayoutManager';
import type { LayoutNode, PanelNode } from '../components/workspace/layoutUtils';
import {
  findPanel,
  findFirstPanelId,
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

function writeDirtyEpisodesMeta(projectId: string, nextMeta: DirtyEpisodesMetaMap): void {
  const key = getDirtyEpisodesKey(projectId);
  if (Object.keys(nextMeta).length === 0) {
    safeRemoveItem(key);
  } else {
    safeSetItem(key, JSON.stringify(nextMeta));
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
  const { showConfirm } = useAlertConfirm();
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

  // 2. 집필실 (Writing Editor) 에피소드 공유 상태
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [editorSaveStatus, setEditorSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [editorSaveError, setEditorSaveError] = useState<string | null>(null);
  const [episodesReloadTick, setEpisodesReloadTick] = useState(0);
  const [foreshadowingsReloadTick, setForeshadowingsReloadTick] = useState(0);
  const [remoteRefreshTick, setRemoteRefreshTick] = useState(0);
  const [remoteTabUpdatedNotice, setRemoteTabUpdatedNotice] = useState(false);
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
  const episodesDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const episodesLocalSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLocalEpisodesPayloadRef = useRef<{
    projectId: string;
    episodes: Episode[];
    dirtyEntries?: DirtyEpisodesMetaMap;
  } | null>(null);
  const offlineBaselineFingerprintsRef = useRef<{ [id: string]: string }>({});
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

  // 프로젝트 변경·해제 시 타 탭 갱신 배너 초기화
  useEffect(() => {
    setRemoteTabUpdatedNotice(false);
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

      safeSetItem(`novelflow_archives_db_synced_${projectId}`, '1');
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
      existingSettingsObj = JSON.parse(localStorage.getItem(settingsKey) || '{}');
      if (typeof existingSettingsObj.targetWordCount === 'number' && existingSettingsObj.targetWordCount > 0) {
        localWordCount = existingSettingsObj.targetWordCount;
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

        const resolvedWordCount = hasDbWordCount ? data.target_word_count : localWordCount;
        const resolvedChronology: ProjectChronologyConfig = hasDbChronology
          ? {
              calendarEraName: data.chronology_config.calendarEraName ?? '',
              baseStartYear: data.chronology_config.baseStartYear ?? null,
              ageCountMode: data.chronology_config.ageCountMode ?? 'standard',
            }
          : localChronology;

        setTargetWordCount(resolvedWordCount);
        setChronologyConfig(resolvedChronology);

        safeSetItem(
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
    try {
      const existing = JSON.parse(localStorage.getItem(settingsKey) || '{}');
      safeSetItem(
        settingsKey,
        JSON.stringify({
          ...existing,
          targetWordCount,
          chronologyConfig,
        })
      );
    } catch (e) {
      console.error('Failed to save project settings locally:', e);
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
      } catch (err) {
        console.error('Failed to update project settings in Supabase:', err);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [targetWordCount, chronologyConfig, selectedProjectId, userId]);

  const handleChronologyConfigChange = useCallback(
    (nextConfig: ProjectChronologyConfig) => {
      setChronologyConfig(nextConfig);
    },
    []
  );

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

  // 에피소드 배열을 Supabase DB에 영속화하는 공용 헬퍼 (Dirty 회차만 정밀 Upsert + 빈 배열 오삭제·요청 시퀀스 가드 포함)
  const persistEpisodesToDb = useCallback(
    async (
      projectId: string,
      targetEpisodes: Episode[],
      options?: { baselineFingerprints?: { [id: string]: string } }
    ): Promise<boolean> => {
      if (!userIdRef.current) return false;
      const reqSeq = ++episodesSaveSeqRef.current;
      const compareFingerprints = options?.baselineFingerprints ?? syncedEpisodeFingerprintsRef.current;

      try {
        if (targetEpisodes.length > 0) {
          const currentIdSet = new Set<string>();
          const dirtyEntries: Array<{
            row: {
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
            fingerprint: string;
          }> = [];

          targetEpisodes.forEach((ep, idx) => {
            currentIdSet.add(ep.id);
            const fp = buildEpisodeFingerprint(ep, idx);
            if (compareFingerprints[ep.id] !== fp) {
              dirtyEntries.push({
                fingerprint: fp,
                row: {
                  id: ep.id,
                  project_id: projectId,
                  title: ep.title,
                  content: ep.content,
                  char_count: ep.charCount || 0,
                  is_folder: ep.isFolder || false,
                  parent_id: ep.parentId || null,
                  order_index: ep.orderIndex !== undefined ? ep.orderIndex : idx,
                  updated_at: ep.updatedAt || new Date().toISOString(),
                  story_year: ep.storyYear ?? null,
                  story_time_label: ep.storyTimeLabel || null,
                  ai_analyzed_hash: ep.aiAnalyzedHash || null,
                  deleted_at: null,
                },
              });
            }
          });

          if (dirtyEntries.length > 0) {
            const { error } = await supabase
              .from('episodes')
              .upsert(dirtyEntries.map(entry => entry.row));
            if (error) throw error;

            safeSetItem(getEpisodesDbSyncedKey(projectId), '1');

            // 서버 동기화 최종 성공 시, 응답 대기 중 추가 편집이 없는 회차만 정밀하게 로컬 dirty 플래그 해제
            const latestEpisodes = episodesRef.current;
            const latestIndexById: { [id: string]: number } = {};
            latestEpisodes.forEach((ep, i) => {
              latestIndexById[ep.id] = i;
            });
            const cleanableDirtyIds: string[] = [];
            dirtyEntries.forEach(entry => {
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

            if (
              selectedProjectRef.current?.id === projectId &&
              episodesSaveSeqRef.current === reqSeq
            ) {
              dirtyEntries.forEach(entry => {
                syncedEpisodeFingerprintsRef.current[entry.row.id] = entry.fingerprint;
              });
              notifyOtherTabsSaved(projectId);
            }
          }

          // 휴지통 이동 등으로 로컬 활성 목록에서 빠진 ID는 추적 맵에서 정리 (동일 프로젝트·최신 요청 시에만)
          if (
            selectedProjectRef.current?.id === projectId &&
            episodesSaveSeqRef.current === reqSeq
          ) {
            Object.keys(syncedEpisodeFingerprintsRef.current).forEach(knownId => {
              if (!currentIdSet.has(knownId)) {
                delete syncedEpisodeFingerprintsRef.current[knownId];
              }
            });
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
            safeSetItem(getEpisodesDbSyncedKey(projectId), '1');
            clearDirtyEpisodesMeta(projectId, knownIds);
            if (
              selectedProjectRef.current?.id === projectId &&
              episodesSaveSeqRef.current === reqSeq
            ) {
              syncedEpisodeFingerprintsRef.current = {};
              notifyOtherTabsSaved(projectId);
            }
          }
        }
        return true;
      } catch (err) {
        console.error('Supabase sync save error:', err);
        if (
          selectedProjectRef.current?.id === projectId &&
          episodesSaveSeqRef.current === reqSeq
        ) {
          setEditorSaveStatus('error');
          setEditorSaveError(classifySupabaseSaveError(err));
        }
        return false;
      }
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
    safeSetItem(`novelflow_episodes_${pending.projectId}`, JSON.stringify(pending.episodes));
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
        safeSetItem(`novelflow_episodes_${pending.projectId}`, JSON.stringify(pending.episodes));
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
            ? { baselineFingerprints: offlineBaselineFingerprintsRef.current }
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

  // 휴지통 Soft-Delete 완료 직후 중앙 추적 맵·대기 로컬/DB 버퍼·로컬 dirty 메타 동기화 (마지막 회차 빈 배열 DELETE 및 유령 dirty 경합 원천 차단)
  const handleEpisodesSoftDeleted = useCallback((deletedIds: string[]) => {
    const deletedSet = new Set(deletedIds);
    deletedIds.forEach(id => {
      delete syncedEpisodeFingerprintsRef.current[id];
    });
    const projectId = selectedProjectRef.current?.id;
    if (projectId) {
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

  // 휴지통 복구 완료 직후 중앙 추적 맵 동기화
  const handleEpisodesRestored = useCallback((restoredEpisodes: Episode[]) => {
    const baseLen = episodesRef.current.length;
    restoredEpisodes.forEach((ep, i) => {
      syncedEpisodeFingerprintsRef.current[ep.id] = buildEpisodeFingerprint(ep, baseLen + i);
    });
  }, []);

  // 툴바 재시도 버튼 및 'online' 복구 이벤트 공용 핸들러
  const handleRetryEpisodeSave = useCallback(async () => {
    const projectId = selectedProjectRef.current?.id;
    if (!projectId || !userIdRef.current) return;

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
      if (episodeRecoveryConflictRef.current) {
        return showConfirm(
          `아직 복구 선택이 완료되지 않은 미동기화 원고가 있습니다. 그래도 ${actionLabel}하시겠습니까?`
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

        if (episodeRecoveryConflictRef.current) {
          const confirmed = await showConfirm(
            '아직 복구 선택이 완료되지 않은 미동기화 원고가 있습니다. 그래도 페이지를 벗어나시겠습니까?'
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
      const nextFingerprints: { [id: string]: string } = {};
      nextEpisodes.forEach((ep, idx) => {
        nextFingerprints[ep.id] = buildEpisodeFingerprint(ep, idx);
      });
      syncedEpisodeFingerprintsRef.current = nextFingerprints;
      pendingEpisodesSaveRef.current = false;
      setEditorSaveStatus('saved');
      setEditorSaveError(null);
      setEpisodes(nextEpisodes);
      setLayoutTree(prev => {
        const firstPanelId = findFirstPanelId(prev);
        if (nextEpisodes.length === 0) {
          return updatePanelState(prev, firstPanelId, { selectedEpisodeId: null });
        }
        const firstEp = nextEpisodes.find(e => !e.isFolder) ?? nextEpisodes[0];
        const currentSelectedId = findPanel(prev, firstPanelId)?.selectedEpisodeId;
        const stillExists =
          currentSelectedId &&
          nextEpisodes.some(ep => ep.id === currentSelectedId && !ep.isFolder);
        return updatePanelState(prev, firstPanelId, {
          selectedEpisodeId: stillExists ? currentSelectedId : firstEp.id,
        });
      });
      clearPendingLocalEpisodesForProject(projectId);
      safeSetItem(epKey, JSON.stringify(nextEpisodes));
    },
    [clearPendingLocalEpisodesForProject]
  );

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

      const ok = await persistEpisodesToDb(projectId, mergedEpisodes);
      if (!ok || selectedProjectRef.current?.id !== projectId) {
        loadedEpisodesProjectIdRef.current = null;
        setRecoveryError('로컬 원고를 서버에 반영하지 못했습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.');
        return;
      }

      clearDirtyEpisodesMeta(projectId);
      safeSetItem(getEpisodesDbSyncedKey(projectId), '1');
      applyLoadedEpisodes(projectId, mergedEpisodes, userIdRef.current);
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
    safeSetItem(getEpisodesDbSyncedKey(projectId), '1');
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
      loadedEpisodesProjectIdRef.current = null;
      lastLoadedEpisodesUserIdRef.current = null;
      hydratedEpisodesRef.current = null;
      loadFailedEpisodesProjectIdRef.current = null;
      offlineDirtyEpisodesRef.current = false;
      offlineBaselineFingerprintsRef.current = {};
      pendingEpisodesSaveRef.current = false;
      syncedEpisodeFingerprintsRef.current = {};
      setEpisodeRecoveryConflict(null);
      setRecoveryError(null);
      setEditorSaveStatus('saved');
      setEditorSaveError(null);
      setEpisodes([]);
      setLayoutTree(prev => {
        const firstPanelId = findFirstPanelId(prev);
        return updatePanelState(prev, firstPanelId, { selectedEpisodeId: null });
      });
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
    episodesSaveSeqRef.current += 1;
    loadedEpisodesProjectIdRef.current = null;
    hydratedEpisodesRef.current = null;
    loadFailedEpisodesProjectIdRef.current = null;
    offlineDirtyEpisodesRef.current = false;
    offlineBaselineFingerprintsRef.current = {};
    pendingEpisodesSaveRef.current = false;
    syncedEpisodeFingerprintsRef.current = {};
    setEpisodeRecoveryConflict(null);
    setRecoveryError(null);

    const loadEpisodes = async () => {
      const epKey = `novelflow_episodes_${projectId}`;
      const epSyncedKey = getEpisodesDbSyncedKey(projectId);

      // Supabase DB 연동
      try {
        const { data, error } = await supabase
          .from('episodes')
          .select('*')
          .eq('project_id', projectId)
          .is('deleted_at', null)
          .order('updated_at', { ascending: true });

        if (isCancelled) return;
        if (error) throw error;

        let localEpisodes: Episode[] = [];
        const localEpMap: { [key: string]: Episode } = {};
        try {
          const localSaved = safeGetItem(epKey);
          if (localSaved) {
            const parsedLocal = JSON.parse(localSaved);
            if (Array.isArray(parsedLocal)) {
              localEpisodes = parsedLocal as Episode[];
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
          safeSetItem(epSyncedKey, '1');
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
            const { error: upsertError } = await supabase.from('episodes').upsert(upsertData);
            if (isCancelled) return;
            if (upsertError) throw upsertError;
            safeSetItem(epSyncedKey, '1');
            applyLoadedEpisodes(projectId, localEpisodes, userId);
          } else {
            // DB 및 로컬 모두 비었을 때 빈 문서 1건 초기화
            const initialEpisodes: Episode[] = [
              {
                id: crypto.randomUUID(),
                projectId,
                title: '새 문서',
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
            const { error: upsertError } = await supabase.from('episodes').upsert(upsertData);
            if (isCancelled) return;
            if (upsertError) throw upsertError;
            safeSetItem(epSyncedKey, '1');
            applyLoadedEpisodes(projectId, initialEpisodes, userId);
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
            const parsed = JSON.parse(saved) as Episode[];
            const baseline: { [id: string]: string } = {};
            parsed.forEach((ep, idx) => {
              baseline[ep.id] = buildEpisodeFingerprint(ep, idx);
            });
            offlineBaselineFingerprintsRef.current = baseline;
            hydratedEpisodesRef.current = parsed;
            setEpisodes(parsed);
            if (parsed.length > 0) {
              const firstEp = parsed.find(e => !e.isFolder) ?? parsed[0];
              setLayoutTree(prev => {
                const firstPanelId = findFirstPanelId(prev);
                return updatePanelState(prev, firstPanelId, { selectedEpisodeId: firstEp.id });
              });
            }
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
              (JSON.parse(localRaw) as Node[]).forEach(n => {
                localNodeMap[n.id] = n;
              });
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
          safeSetItem(nodesKey, JSON.stringify(dbNodes));
          safeSetItem(nodesSyncedKey, '1');
        } else {
          const alreadySynced = localStorage.getItem(nodesSyncedKey) === '1';
          if (alreadySynced) {
            const emptyNodes: Node[] = [];
            hydratedNodesRef.current = emptyNodes;
            setRelationNodes(emptyNodes);
            safeSetItem(nodesKey, '[]');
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
                    safeSetItem(linksKey, JSON.stringify(remappedLinks));
                  }
                }
              } catch (e) {
                console.error(e);
              }
            }

            hydratedNodesRef.current = normalizedNodes;
            setRelationNodes(normalizedNodes);
            safeSetItem(nodesKey, JSON.stringify(normalizedNodes));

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
            safeSetItem(nodesSyncedKey, '1');
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load nodes from Supabase, fallback:', err);
        const saved = localStorage.getItem(nodesKey);
        if (saved) {
          try {
            setRelationNodes(JSON.parse(saved));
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
    safeSetItem(nodesKey, JSON.stringify(relationNodes));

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

        safeSetItem(`novelflow_nodes_db_synced_${projectId}`, '1');
        if (didWrite) {
          notifyOtherTabsSaved(projectId);
        }
      } catch (err) {
        console.error('Failed to sync nodes to Supabase:', err);
      }
    }, 600);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [relationNodes, selectedProjectId, userId, notifyOtherTabsSaved]);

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
          safeSetItem(fsKey, JSON.stringify(dbFs));
        } else {
          // DB가 비어있는 경우 로컬스토리지 복구 시도
          const saved = localStorage.getItem(fsKey);
          let fsToUpsert: Foreshadowing[] = [];
          if (saved) {
            try {
              fsToUpsert = JSON.parse(saved);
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
            safeSetItem(fsKey, JSON.stringify(sanitized));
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
            setForeshadowings(JSON.parse(saved));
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
    safeSetItem(fsKey, JSON.stringify(foreshadowings));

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

        if (didWrite) {
          notifyOtherTabsSaved(projectId);
        }
      } catch (err) {
        console.error('Failed to sync foreshadowings to Supabase:', err);
      }
    }, 400);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [foreshadowings, selectedProjectId, userId, notifyOtherTabsSaved]);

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
              const parsedLocal = JSON.parse(localSaved) as ArchiveItem[];
              parsedLocal.forEach(item => {
                localArchMap[item.id] = item;
              });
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
          safeSetItem(archiveKey, JSON.stringify(dbArchives));
          safeSetItem(archiveSyncedKey, '1');
        } else {
          const alreadySynced = localStorage.getItem(archiveSyncedKey) === '1';
          const saved = localStorage.getItem(archiveKey);
          let localItems: ArchiveItem[] = [];
          if (saved) {
            try {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed)) localItems = parsed;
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
                  const parsedHist = JSON.parse(rawHist) as CharacterHistoryLog[];
                  if (Array.isArray(parsedHist)) {
                    const remappedHist = parsedHist.map(l =>
                      archIdRemap[l.characterId]
                        ? { ...l, characterId: archIdRemap[l.characterId] }
                        : l
                    );
                    safeSetItem(historyKey, JSON.stringify(remappedHist));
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
                  const parsedNodes = JSON.parse(rawNodes) as Node[];
                  if (Array.isArray(parsedNodes)) {
                    const remappedNodes = parsedNodes.map(n =>
                      n.archiveItemId && archIdRemap[n.archiveItemId]
                        ? { ...n, archiveItemId: archIdRemap[n.archiveItemId] }
                        : n
                    );
                    safeSetItem(nodesKey, JSON.stringify(remappedNodes));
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
                  const parsedPairs = JSON.parse(rawPairs) as string[];
                  if (Array.isArray(parsedPairs)) {
                    const remappedPairs = parsedPairs.map(pairKey => {
                      const parts = pairKey.split('__');
                      if (parts.length !== 2) return pairKey;
                      const [a, b] = parts;
                      return [archIdRemap[a] || a, archIdRemap[b] || b].sort().join('__');
                    });
                    safeSetItem(ignoredSimKey, JSON.stringify(remappedPairs));
                  }
                }
              } catch (e) {
                console.error(e);
              }
            }

            hydratedArchivesRef.current = normalizedItems;
            archiveItemsRef.current = normalizedItems;
            setArchiveItems(normalizedItems);
            safeSetItem(archiveKey, JSON.stringify(normalizedItems));
            await runArchiveDbSync(selectedProjectId, normalizedItems);
          } else {
            const emptyArchives: ArchiveItem[] = [];
            hydratedArchivesRef.current = emptyArchives;
            archiveItemsRef.current = emptyArchives;
            setArchiveItems(emptyArchives);
            safeSetItem(archiveKey, '[]');
            safeSetItem(archiveSyncedKey, '1');
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load archives from Supabase, fallback to local:', err);
        const saved = localStorage.getItem(archiveKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            archiveItemsRef.current = Array.isArray(parsed) ? parsed : [];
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
    safeSetItem(archiveKey, JSON.stringify(archiveItems));

    if (!userId) return;

    const timer = setTimeout(() => {
      if (selectedProjectRef.current?.id !== projectId || loadedArchivesProjectIdRef.current !== projectId) return;
      runArchiveDbSync(projectId, archiveItems).catch(err => {
        console.error('Failed to sync archives to Supabase:', err);
      });
    }, 400);

    return () => clearTimeout(timer);
  }, [archiveItems, selectedProjectId, userId, runArchiveDbSync]);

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
          safeSetItem(historyKey, JSON.stringify(dbLogs));
          safeSetItem(historySyncedKey, '1');
        } else {
          if (archiveSyncPromiseRef.current) {
            await archiveSyncPromiseRef.current.catch(() => {});
          }
          if (isCancelled) return;

          const alreadySynced = localStorage.getItem(historySyncedKey) === '1';
          const saved = localStorage.getItem(historyKey);
          if (!alreadySynced && saved) {
            const parsed = JSON.parse(saved);
            if (Array.isArray(parsed) && parsed.length > 0) {
              // 최초 1회 로컬→DB 이관 대상이므로 hydratedHistoryRef를 설정하지 않아 저장 이펙트가 1회 이관 실행
              setCharacterHistoryLogs(parsed);
            } else {
              const emptyLogs: CharacterHistoryLog[] = [];
              hydratedHistoryRef.current = emptyLogs;
              setCharacterHistoryLogs(emptyLogs);
              safeSetItem(historyKey, '[]');
              safeSetItem(historySyncedKey, '1');
            }
          } else {
            const emptyLogs: CharacterHistoryLog[] = [];
            hydratedHistoryRef.current = emptyLogs;
            setCharacterHistoryLogs(emptyLogs);
            safeSetItem(historyKey, '[]');
            safeSetItem(historySyncedKey, '1');
          }
        }
      } catch {
        if (isCancelled) return;
        // character_history_logs 테이블 오류 시에도 로컬스토리지로 무중단 폴백
        const saved = localStorage.getItem(historyKey);
        if (saved) {
          try {
            setCharacterHistoryLogs(JSON.parse(saved));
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
    safeSetItem(historyKey, JSON.stringify(characterHistoryLogs));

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

        safeSetItem(`novelflow_char_history_db_synced_${projectId}`, '1');
        if (didWrite) {
          notifyOtherTabsSaved(projectId);
        }
      } catch {
        // 네트워크/동기화 일시 오류 시에도 로컬스토리지 보존으로 에러 전파 차단
      }
    }, 700);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [characterHistoryLogs, selectedProjectId, userId, notifyOtherTabsSaved]);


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
    if (!error) {
      setShowCreateModal(false);
      fetchProjects();
    }
  };

  // 프로젝트 삭제
  const handleDeleteProject = async (id: string) => {
    if (!(await showConfirm('프로젝트를 삭제하시겠습니까?'))) return;

    await supabase.from('projects').delete().eq('id', id);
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

    await supabase.from('projects').update(updatedFields).eq('id', selectedProject.id);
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
    <div className={`w-full h-screen flex overflow-hidden ${isDark ? 'bg-[#08090A] text-[#EDEDEF]' : 'bg-[#F4F4F6] text-[#121316]'}`}>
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
                <InfoPage themeMode={themeMode} onClose={() => handleFeatureSelect('projects')} />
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
        <CreateProjectModal
          themeMode={themeMode}
          onClose={() => setShowCreateModal(false)}
          onSubmit={handleCreateProject}
        />
      )}

      {/* 작품 설정 모달 */}
      {showProjectSettingsModal && selectedProject && (
        <ProjectSettingsModal
          themeMode={themeMode}
          project={selectedProject}
          episodeCount={episodes.filter(ep => !ep.isFolder).length}
          onClose={() => setShowProjectSettingsModal(false)}
          onSubmit={handleUpdateProjectDetails}
        />
      )}

      {/* QA-01: 미동기화 로컬 원고 복구 선택 모달 */}
      <EpisodeRecoveryModal
        isDark={isDark}
        isOpen={Boolean(episodeRecoveryConflict)}
        conflicts={episodeRecoveryConflict?.conflicts ?? []}
        isSubmitting={isResolvingRecovery}
        errorMessage={recoveryError}
        onRecoverLocal={() => { void handleRecoverLocalEpisodes(); }}
        onLoadServer={handleLoadServerEpisodes}
      />
    </div>
  );
}
