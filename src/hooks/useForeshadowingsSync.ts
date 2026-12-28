import { useState, useEffect, useRef, useCallback } from 'react';
import type { RefObject } from 'react';
import { supabase } from '../lib/supabase';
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

  const loadedForeshadowingsProjectIdRef = useRef<string | null>(null);
  const hydratedForeshadowingsRef = useRef<Foreshadowing[] | null>(null);
  const loadFailedForeshadowingsProjectIdRef = useRef<string | null>(null);
  const syncedForeshadowingIdsRef = useRef<{ [id: string]: true }>({});

  const retryForeshadowingsLoadIfFailed = useCallback((projectId: string) => {
    if (loadFailedForeshadowingsProjectIdRef.current === projectId) {
      setForeshadowingsReloadTick(t => t + 1);
    }
  }, []);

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
            createdAt: d.created_at,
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
              id: ensureUUID(f.id),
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
              created_at: f.createdAt || new Date().toISOString(),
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
