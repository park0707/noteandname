import { useState, useEffect, useRef, useCallback } from 'react';
import type { RefObject } from 'react';
import { supabase } from '../lib/supabase';
import { isProjectCacheOwnedBy, safeGetItem, safeRemoveItem } from '../lib/safeStorage';
import {
  ensureUUID,
  filterValidObjectsWithStringId,
  writeLocalOrWarn,
} from '../lib/episodeSyncUtils';
import type { Foreshadowing, Project } from '../components/workspace/types';

export interface UseForeshadowingsSyncParams {
  selectedProjectId: string | null;
  userId: string | null;
  remoteRefreshTick: number;
  selectedProjectRef: RefObject<Project | null>;
  notifyOtherTabsSaved: (projectId: string) => void;
  reportAuxSyncError: (domain: string, customMessage?: string) => void;
  clearAuxSyncError: (domain: string) => void;
}

interface ForeshadowingDirtyMeta {
  upsertedIds: string[];
  deletedIds: string[];
}

function getForeshadowingsDirtyKey(projectId: string): string {
  return `novelflow_foreshadowings_dirty_${projectId}`;
}

function readForeshadowingsDirtyMeta(projectId: string): ForeshadowingDirtyMeta {
  const raw = safeGetItem(getForeshadowingsDirtyKey(projectId));
  if (!raw) return { upsertedIds: [], deletedIds: [] };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const upsertedIds = Array.isArray(parsed.upsertedIds)
        ? parsed.upsertedIds.filter((x: unknown): x is string => typeof x === 'string')
        : [];
      const deletedIds = Array.isArray(parsed.deletedIds)
        ? parsed.deletedIds.filter((x: unknown): x is string => typeof x === 'string')
        : [];
      return { upsertedIds, deletedIds };
    }
  } catch {
    // 손상된 dirty 메타 무시
  }
  return { upsertedIds: [], deletedIds: [] };
}

function writeForeshadowingsDirtyMeta(
  projectId: string,
  meta: ForeshadowingDirtyMeta
): void {
  const key = getForeshadowingsDirtyKey(projectId);
  if (meta.upsertedIds.length === 0 && meta.deletedIds.length === 0) {
    safeRemoveItem(key);
    return;
  }
  writeLocalOrWarn(key, JSON.stringify(meta));
}

function clearForeshadowingsDirtyMeta(projectId: string): void {
  safeRemoveItem(getForeshadowingsDirtyKey(projectId));
}

function buildForeshadowingFingerprint(f: Foreshadowing): string {
  return JSON.stringify([
    f.title,
    f.description || '',
    f.createdChapter,
    f.targetChapter ?? null,
    f.createdEpisodeId || null,
    f.createdEpisodeTitle || null,
    f.isResolved,
  ]);
}

export function useForeshadowingsSync({
  selectedProjectId,
  userId,
  remoteRefreshTick,
  selectedProjectRef,
  notifyOtherTabsSaved,
  reportAuxSyncError,
  clearAuxSyncError,
}: UseForeshadowingsSyncParams) {
  const [foreshadowings, setForeshadowings] = useState<Foreshadowing[]>([]);
  const [foreshadowingsReloadTick, setForeshadowingsReloadTick] = useState(0);

  const foreshadowingsRef = useRef<Foreshadowing[]>(foreshadowings);
  foreshadowingsRef.current = foreshadowings;

  const activeProjectIdRef = useRef<string | null>(null);
  const loadedForeshadowingsProjectIdRef = useRef<string | null>(null);
  const hydratedForeshadowingsRef = useRef<Foreshadowing[] | null>(null);
  const loadFailedForeshadowingsProjectIdRef = useRef<string | null>(null);
  const syncFailedForeshadowingsProjectIdRef = useRef<string | null>(null);
  const offlineDirtyForeshadowingsRef = useRef<boolean>(false);
  const offlineBaselineMapRef = useRef<{ [id: string]: string }>({});
  const syncedForeshadowingIdsRef = useRef<{ [id: string]: true }>({});
  const syncedForeshadowingFingerprintsRef = useRef<{ [id: string]: string }>({});

  const retryForeshadowingsLoadIfFailed = useCallback((projectId: string) => {
    const persistedDirty = readForeshadowingsDirtyMeta(projectId);
    const hasPersistedDirty =
      persistedDirty.upsertedIds.length > 0 || persistedDirty.deletedIds.length > 0;
    if (
      loadFailedForeshadowingsProjectIdRef.current === projectId ||
      syncFailedForeshadowingsProjectIdRef.current === projectId ||
      hasPersistedDirty
    ) {
      setForeshadowingsReloadTick(t => t + 1);
    }
  }, []);

  // 복선 타임라인 데이터 로드
  useEffect(() => {
    if (!selectedProjectId) {
      activeProjectIdRef.current = null;
      loadedForeshadowingsProjectIdRef.current = null;
      hydratedForeshadowingsRef.current = null;
      loadFailedForeshadowingsProjectIdRef.current = null;
      syncFailedForeshadowingsProjectIdRef.current = null;
      offlineDirtyForeshadowingsRef.current = false;
      offlineBaselineMapRef.current = {};
      syncedForeshadowingIdsRef.current = {};
      syncedForeshadowingFingerprintsRef.current = {};
      setForeshadowings([]);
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
    const projectId = selectedProjectId;
    const canUseLocalCache = isProjectCacheOwnedBy(projectId, userId);
    const isSameProjectReload = activeProjectIdRef.current === projectId;
    activeProjectIdRef.current = projectId;

    if (!isSameProjectReload) {
      offlineDirtyForeshadowingsRef.current = false;
      offlineBaselineMapRef.current = {};
      syncFailedForeshadowingsProjectIdRef.current = null;
    }

    loadedForeshadowingsProjectIdRef.current = null;
    hydratedForeshadowingsRef.current = null;
    syncedForeshadowingIdsRef.current = {};
    syncedForeshadowingFingerprintsRef.current = {};

    const loadForeshadowings = async () => {
      const fsKey = `novelflow_foreshadowings_${projectId}`;
      const fsSyncedKey = `novelflow_foreshadowings_db_synced_${projectId}`;

      try {
        const { data, error } = await supabase
          .from('foreshadowings')
          .select('*')
          .eq('project_id', projectId)
          .order('created_at', { ascending: true });

        if (isCancelled) return;
        if (error) throw error;

        const dbFs: Foreshadowing[] = (data || []).map(d => ({
          id: d.id,
          projectId: d.project_id,
          title: d.title,
          description: d.description || '',
          createdChapter: d.created_chapter,
          targetChapter:
            typeof d.target_chapter === 'number' && d.target_chapter > 0
              ? d.target_chapter
              : null,
          createdEpisodeId: d.created_episode_id || undefined,
          createdEpisodeTitle: d.created_episode_title || undefined,
          isResolved: d.is_resolved,
          createdAt: d.created_at,
        }));

        const persistedDirty = canUseLocalCache
          ? readForeshadowingsDirtyMeta(projectId)
          : { upsertedIds: [], deletedIds: [] };
        const hasPersistedDirty =
          persistedDirty.upsertedIds.length > 0 || persistedDirty.deletedIds.length > 0;
        const hasInMemoryOfflineDirty =
          canUseLocalCache &&
          isSameProjectReload &&
          loadFailedForeshadowingsProjectIdRef.current === projectId &&
          offlineDirtyForeshadowingsRef.current;

        // DEF-P1-04 (영속 확장): 동일 탭 online 복구 및 F5/브라우저 재시작 후에도 미동기화 오프라인 복선 변경분을 ID 단위로 안전 병합·반영
        if (hasInMemoryOfflineDirty || hasPersistedDirty) {
          let localSource: Foreshadowing[] = [];
          if (isSameProjectReload && foreshadowingsRef.current.length > 0) {
            localSource = foreshadowingsRef.current;
          } else {
            const saved = safeGetItem(fsKey);
            if (saved) {
              try {
                localSource = filterValidObjectsWithStringId<Foreshadowing>(JSON.parse(saved));
              } catch (e) {
                console.error(e);
              }
            }
          }

          const localById: { [id: string]: Foreshadowing } = {};
          localSource.forEach(f => {
            localById[f.id] = f;
          });

          const deletedIdSet = new Set<string>(persistedDirty.deletedIds);
          const upsertedIdSet = new Set<string>(persistedDirty.upsertedIds);

          if (hasInMemoryOfflineDirty) {
            const baseline = offlineBaselineMapRef.current;
            Object.keys(baseline).forEach(id => {
              if (!(id in localById)) {
                deletedIdSet.add(id);
                upsertedIdSet.delete(id);
              }
            });
            localSource.forEach(f => {
              if (!(f.id in baseline) || baseline[f.id] !== buildForeshadowingFingerprint(f)) {
                upsertedIdSet.add(f.id);
                deletedIdSet.delete(f.id);
              }
            });
          }

          const addedOrModifiedOffline: Foreshadowing[] = [];
          upsertedIdSet.forEach(id => {
            const localItem = localById[id];
            if (localItem) {
              addedOrModifiedOffline.push({ ...localItem, id: ensureUUID(localItem.id) });
            }
          });
          const deletedOfflineIds = Array.from(deletedIdSet);

          const mergedList: Foreshadowing[] = [];
          const mergedIndexById: { [id: string]: number } = {};
          dbFs.forEach(f => {
            if (deletedIdSet.has(f.id)) return;
            mergedIndexById[f.id] = mergedList.length;
            mergedList.push(f);
          });
          addedOrModifiedOffline.forEach(f => {
            if (f.id in mergedIndexById) {
              mergedList[mergedIndexById[f.id]] = f;
            } else {
              mergedIndexById[f.id] = mergedList.length;
              mergedList.push(f);
            }
          });

          if (addedOrModifiedOffline.length > 0) {
            const upsertData = addedOrModifiedOffline.map(f => ({
              id: f.id,
              project_id: projectId,
              title: f.title,
              description: f.description || '',
              created_chapter: f.createdChapter,
              target_chapter: f.targetChapter ?? null,
              created_episode_id: f.createdEpisodeId || null,
              created_episode_title: f.createdEpisodeTitle || null,
              is_resolved: f.isResolved,
              created_at: f.createdAt || new Date().toISOString(),
            }));
            const { error: upsertError } = await supabase
              .from('foreshadowings')
              .upsert(upsertData);
            if (isCancelled) return;
            if (upsertError) throw upsertError;
          }

          if (deletedOfflineIds.length > 0) {
            const { error: delError } = await supabase
              .from('foreshadowings')
              .delete()
              .eq('project_id', projectId)
              .in('id', deletedOfflineIds);
            if (isCancelled) return;
            if (delError) throw delError;
          }

          clearForeshadowingsDirtyMeta(projectId);
          offlineDirtyForeshadowingsRef.current = false;
          offlineBaselineMapRef.current = {};
          loadFailedForeshadowingsProjectIdRef.current = null;
          syncFailedForeshadowingsProjectIdRef.current = null;
          hydratedForeshadowingsRef.current = mergedList;
          loadedForeshadowingsProjectIdRef.current = projectId;
          const nextFsIds: { [id: string]: true } = {};
          const nextFsFps: { [id: string]: string } = {};
          mergedList.forEach(f => {
            nextFsIds[f.id] = true;
            nextFsFps[f.id] = buildForeshadowingFingerprint(f);
          });
          syncedForeshadowingIdsRef.current = nextFsIds;
          syncedForeshadowingFingerprintsRef.current = nextFsFps;
          setForeshadowings(mergedList);
          writeLocalOrWarn(fsKey, JSON.stringify(mergedList));
          writeLocalOrWarn(fsSyncedKey, '1');
          clearAuxSyncError('복선');
          notifyOtherTabsSaved(projectId);
          return;
        }

        if (dbFs.length > 0) {
          hydratedForeshadowingsRef.current = dbFs;
          loadedForeshadowingsProjectIdRef.current = projectId;
          loadFailedForeshadowingsProjectIdRef.current = null;
          syncFailedForeshadowingsProjectIdRef.current = null;
          offlineDirtyForeshadowingsRef.current = false;
          offlineBaselineMapRef.current = {};
          const nextFsIds: { [id: string]: true } = {};
          const nextFsFps: { [id: string]: string } = {};
          dbFs.forEach(f => {
            nextFsIds[f.id] = true;
            nextFsFps[f.id] = buildForeshadowingFingerprint(f);
          });
          syncedForeshadowingIdsRef.current = nextFsIds;
          syncedForeshadowingFingerprintsRef.current = nextFsFps;
          setForeshadowings(dbFs);
          if (canUseLocalCache) {
            writeLocalOrWarn(fsKey, JSON.stringify(dbFs));
            writeLocalOrWarn(fsSyncedKey, '1');
          }
        } else {
          // DEF-P1-02: 이미 DB와 동기화된 이력이 있으면 타 기기 전량 삭제로 간주해 로컬 캐시 유령 부활 차단
          const alreadySynced = canUseLocalCache && safeGetItem(fsSyncedKey) === '1';
          const saved = canUseLocalCache ? safeGetItem(fsKey) : null;
          let fsToUpsert: Foreshadowing[] = [];
          if (canUseLocalCache && !alreadySynced && saved) {
            try {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed)) {
                fsToUpsert = filterValidObjectsWithStringId<Foreshadowing>(parsed);
              }
            } catch (e) {
              console.error(e);
            }
          }
          if (canUseLocalCache && !alreadySynced && fsToUpsert.length > 0) {
            const sanitized = fsToUpsert.map(f => ({
              ...f,
              id: ensureUUID(f.id),
            }));

            const upsertData = sanitized.map(f => ({
              id: f.id,
              project_id: projectId,
              title: f.title,
              description: f.description || '',
              created_chapter: f.createdChapter,
              target_chapter: f.targetChapter ?? null,
              created_episode_id: f.createdEpisodeId || null,
              created_episode_title: f.createdEpisodeTitle || null,
              is_resolved: f.isResolved,
              created_at: f.createdAt || new Date().toISOString(),
            }));
            const { error: upsertError } = await supabase.from('foreshadowings').upsert(upsertData);
            if (isCancelled) return;
            if (upsertError) throw upsertError;

            hydratedForeshadowingsRef.current = sanitized;
            loadedForeshadowingsProjectIdRef.current = projectId;
            loadFailedForeshadowingsProjectIdRef.current = null;
            syncFailedForeshadowingsProjectIdRef.current = null;
            offlineDirtyForeshadowingsRef.current = false;
            offlineBaselineMapRef.current = {};
            const nextFsIds: { [id: string]: true } = {};
            const nextFsFps: { [id: string]: string } = {};
            sanitized.forEach(f => {
              nextFsIds[f.id] = true;
              nextFsFps[f.id] = buildForeshadowingFingerprint(f);
            });
            syncedForeshadowingIdsRef.current = nextFsIds;
            syncedForeshadowingFingerprintsRef.current = nextFsFps;
            setForeshadowings(sanitized);
            writeLocalOrWarn(fsKey, JSON.stringify(sanitized));
            writeLocalOrWarn(fsSyncedKey, '1');
          } else {
            const emptyFs: Foreshadowing[] = [];
            hydratedForeshadowingsRef.current = emptyFs;
            loadedForeshadowingsProjectIdRef.current = projectId;
            loadFailedForeshadowingsProjectIdRef.current = null;
            syncFailedForeshadowingsProjectIdRef.current = null;
            offlineDirtyForeshadowingsRef.current = false;
            offlineBaselineMapRef.current = {};
            syncedForeshadowingIdsRef.current = {};
            syncedForeshadowingFingerprintsRef.current = {};
            setForeshadowings(emptyFs);
            if (canUseLocalCache) {
              writeLocalOrWarn(fsKey, '[]');
              writeLocalOrWarn(fsSyncedKey, '1');
            }
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load foreshadowings from Supabase, fallback:', err);
        loadFailedForeshadowingsProjectIdRef.current = projectId;

        // DEF-P1-04: 재시도(online 등)가 재차 실패한 경우에도 기존 오프라인 편집분은 유지
        if (isSameProjectReload && offlineDirtyForeshadowingsRef.current) {
          hydratedForeshadowingsRef.current = foreshadowingsRef.current;
          loadedForeshadowingsProjectIdRef.current = projectId;
          return;
        }

        let fallbackFs: Foreshadowing[] = [];
        const saved = canUseLocalCache ? safeGetItem(fsKey) : null;
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            fallbackFs = filterValidObjectsWithStringId<Foreshadowing>(parsed);
          } catch (e) {
            console.error(e);
            fallbackFs = [];
          }
        }

        const nextBaseline: { [id: string]: string } = {};
        fallbackFs.forEach(f => {
          nextBaseline[f.id] = buildForeshadowingFingerprint(f);
        });
        offlineBaselineMapRef.current = nextBaseline;
        offlineDirtyForeshadowingsRef.current = false;
        hydratedForeshadowingsRef.current = fallbackFs;
        loadedForeshadowingsProjectIdRef.current = projectId;
        setForeshadowings(fallbackFs);
      }
    };

    loadForeshadowings();
    return () => {
      isCancelled = true;
    };
  }, [
    selectedProjectId,
    userId,
    selectedProjectRef,
    foreshadowingsReloadTick,
    remoteRefreshTick,
    clearAuxSyncError,
    notifyOtherTabsSaved,
  ]);

  // 복선 타임라인 데이터 변경 시 동기화 (로컬스토리지 즉시 동기화 및 Supabase 명시적 삭제 ID 정밀 연동)
  useEffect(() => {
    if (!selectedProjectId || loadedForeshadowingsProjectIdRef.current !== selectedProjectId) return;
    if (hydratedForeshadowingsRef.current === foreshadowings) return;

    let isCancelled = false;
    const projectId = selectedProjectId;
    const fsKey = `novelflow_foreshadowings_${projectId}`;
    const fsSyncedKey = `novelflow_foreshadowings_db_synced_${projectId}`;
    // 1. 로컬스토리지 즉시 동기화 (Alt+Tab, 탭 전환, 화면 이탈 시 데이터 손실 완벽 방지)
    writeLocalOrWarn(fsKey, JSON.stringify(foreshadowings));

    // 변경된 ID(추가/수정/삭제)를 localStorage dirty 메타에 영속 기록해 F5/브라우저 재시작에도 유실 원천 차단
    const isOfflineFallback = loadFailedForeshadowingsProjectIdRef.current === projectId;
    const baselineMap = isOfflineFallback
      ? offlineBaselineMapRef.current
      : syncedForeshadowingFingerprintsRef.current;
    const prevDirty = readForeshadowingsDirtyMeta(projectId);
    const nextUpsertedSet = new Set<string>(prevDirty.upsertedIds);
    const nextDeletedSet = new Set<string>(prevDirty.deletedIds);
    const currentIdMap: { [id: string]: true } = {};

    foreshadowings.forEach(f => {
      currentIdMap[f.id] = true;
      const fp = buildForeshadowingFingerprint(f);
      if (!(f.id in baselineMap) || baselineMap[f.id] !== fp) {
        nextUpsertedSet.add(f.id);
        nextDeletedSet.delete(f.id);
      }
    });
    Object.keys(baselineMap).forEach(id => {
      if (!(id in currentIdMap)) {
        nextDeletedSet.add(id);
        nextUpsertedSet.delete(id);
      }
    });
    Array.from(nextUpsertedSet).forEach(id => {
      if (!(id in currentIdMap)) {
        nextUpsertedSet.delete(id);
      }
    });
    writeForeshadowingsDirtyMeta(projectId, {
      upsertedIds: Array.from(nextUpsertedSet),
      deletedIds: Array.from(nextDeletedSet),
    });

    // DEF-P1-04: 초기 로드 실패(오프라인 폴백) 상태에서 발생한 편집은 로컬 보관 + dirty 표시 후 online/F5 복구 시 병합 반영
    if (isOfflineFallback) {
      offlineDirtyForeshadowingsRef.current = true;
      return;
    }

    // 2. Supabase DB 백엔드 동기화
    if (!userId) return;

    const timer = setTimeout(async () => {
      if (isCancelled || loadedForeshadowingsProjectIdRef.current !== projectId) return;
      try {
        let didWrite = false;
        const currentIdSet = new Set<string>();
        const nextFps: { [id: string]: string } = {};

        if (foreshadowings.length > 0) {
          const upsertData = foreshadowings.map(f => {
            const id = ensureUUID(f.id);
            currentIdSet.add(id);
            nextFps[id] = buildForeshadowingFingerprint(f);
            return {
              id,
              project_id: projectId,
              title: f.title,
              description: f.description || '',
              created_chapter: f.createdChapter,
              target_chapter: f.targetChapter ?? null,
              created_episode_id: f.createdEpisodeId || null,
              created_episode_title: f.createdEpisodeTitle || null,
              is_resolved: f.isResolved,
              created_at: f.createdAt || new Date().toISOString(),
            };
          });

          const { error: upsertError } = await supabase
            .from('foreshadowings')
            .upsert(upsertData);
          if (upsertError) throw upsertError;
          if (
            isCancelled ||
            selectedProjectRef.current?.id !== projectId ||
            loadedForeshadowingsProjectIdRef.current !== projectId
          ) {
            return;
          }
          upsertData.forEach(u => {
            syncedForeshadowingIdsRef.current[u.id] = true;
            syncedForeshadowingFingerprintsRef.current[u.id] = nextFps[u.id];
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
          if (
            isCancelled ||
            selectedProjectRef.current?.id !== projectId ||
            loadedForeshadowingsProjectIdRef.current !== projectId
          ) {
            return;
          }
          idsToDelete.forEach(id => {
            delete syncedForeshadowingIdsRef.current[id];
            delete syncedForeshadowingFingerprintsRef.current[id];
          });
          didWrite = true;
        }

        syncFailedForeshadowingsProjectIdRef.current = null;
        clearForeshadowingsDirtyMeta(projectId);
        writeLocalOrWarn(fsSyncedKey, '1');
        clearAuxSyncError('복선');
        if (didWrite) {
          notifyOtherTabsSaved(projectId);
        }
      } catch (err) {
        console.error('Failed to sync foreshadowings to Supabase:', err);
        syncFailedForeshadowingsProjectIdRef.current = projectId;
        reportAuxSyncError('복선');
      }
    }, 400);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [
    foreshadowings,
    selectedProjectId,
    userId,
    selectedProjectRef,
    notifyOtherTabsSaved,
    reportAuxSyncError,
    clearAuxSyncError,
  ]);

  return {
    foreshadowings,
    setForeshadowings,
    retryForeshadowingsLoadIfFailed,
  };
}
