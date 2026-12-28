import { useState, useEffect, useRef, useCallback } from 'react';
import type { RefObject } from 'react';
import { supabase } from '../lib/supabase';
import { isProjectCacheOwnedBy, safeGetItem } from '../lib/safeStorage';
import {
  ensureUUID,
  isValidUUID,
  filterValidObjectsWithStringId,
  writeLocalOrWarn,
} from '../lib/episodeSyncUtils';
import type { ArchiveItem, Project } from '../components/workspace/types';

export interface UseArchivesSyncParams {
  selectedProjectId: string | null;
  userId: string | null;
  remoteRefreshTick: number;
  selectedProjectRef: RefObject<Project | null>;
  notifyOtherTabsSaved: (projectId: string) => void;
  reportAuxSyncError: (domain: string, customMessage?: string) => void;
  clearAuxSyncError: (domain: string) => void;
  onArchiveIdsRemapped?: (projectId: string, archIdRemap: { [oldId: string]: string }) => void;
}

export function useArchivesSync({
  selectedProjectId,
  userId,
  remoteRefreshTick,
  selectedProjectRef,
  notifyOtherTabsSaved,
  reportAuxSyncError,
  clearAuxSyncError,
  onArchiveIdsRemapped,
}: UseArchivesSyncParams) {
  const [archiveItems, setArchiveItems] = useState<ArchiveItem[]>([]);
  const archiveItemsRef = useRef<ArchiveItem[]>(archiveItems);
  archiveItemsRef.current = archiveItems;

  const loadedArchivesProjectIdRef = useRef<string | null>(null);
  const hydratedArchivesRef = useRef<ArchiveItem[] | null>(null);
  const syncedArchiveIdsRef = useRef<{ [id: string]: true }>({});
  const archiveSyncPromiseRef = useRef<Promise<void> | null>(null);

  const onArchiveIdsRemappedRef = useRef(onArchiveIdsRemapped);
  onArchiveIdsRemappedRef.current = onArchiveIdsRemapped;

  const runArchiveDbSync = useCallback(
    (projectId: string, items: ArchiveItem[]): Promise<void> => {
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
        const idsToDelete = Object.keys(syncedArchiveIdsRef.current).filter(
          id => !currentIdSet.has(id)
        );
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
    },
    [selectedProjectRef, notifyOtherTabsSaved]
  );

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
    loadedArchivesProjectIdRef.current = null;
    hydratedArchivesRef.current = null;
    syncedArchiveIdsRef.current = {};

    const loadArchives = async () => {
      const archiveKey = `novelflow_archives_${projectId}`;
      const archiveSyncedKey = `novelflow_archives_db_synced_${projectId}`;

      try {
        const { data, error } = await supabase
          .from('archives')
          .select('*')
          .eq('project_id', projectId)
          .order('updated_at', { ascending: false });

        if (isCancelled) return;
        if (error) throw error;

        if (data && data.length > 0) {
          let localArchMap: { [key: string]: ArchiveItem } = {};
          if (canUseLocalCache) {
            try {
              const localSaved = safeGetItem(archiveKey);
              if (localSaved) {
                const parsedLocal = JSON.parse(localSaved);
                filterValidObjectsWithStringId<ArchiveItem>(parsedLocal).forEach(item => {
                  localArchMap[item.id] = item;
                });
              }
            } catch {
              localArchMap = {};
            }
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
          if (canUseLocalCache) {
            writeLocalOrWarn(archiveKey, JSON.stringify(dbArchives));
            writeLocalOrWarn(archiveSyncedKey, '1');
          }
        } else {
          const alreadySynced = canUseLocalCache && safeGetItem(archiveSyncedKey) === '1';
          const saved = canUseLocalCache ? safeGetItem(archiveKey) : null;
          let localItems: ArchiveItem[] = [];
          if (saved) {
            try {
              const parsed = JSON.parse(saved);
              if (Array.isArray(parsed)) {
                localItems = filterValidObjectsWithStringId<ArchiveItem>(parsed);
              }
            } catch (e) {
              console.error(e);
            }
          }

          if (canUseLocalCache && !alreadySynced && localItems.length > 0) {
            // 최초 1회: DB 테이블 생성 이전 로컬 데이터를 비UUID 정규화 후 Supabase로 자동 이관
            const archIdRemap: { [oldId: string]: string } = {};
            const normalizedItems: ArchiveItem[] = localItems.map(item => {
              if (isValidUUID(item.id)) {
                return { ...item, projectId };
              }
              const nextId = crypto.randomUUID();
              archIdRemap[item.id] = nextId;
              return { ...item, id: nextId, projectId };
            });

            if (Object.keys(archIdRemap).length > 0) {
              onArchiveIdsRemappedRef.current?.(projectId, archIdRemap);
            }

            hydratedArchivesRef.current = normalizedItems;
            archiveItemsRef.current = normalizedItems;
            setArchiveItems(normalizedItems);
            writeLocalOrWarn(archiveKey, JSON.stringify(normalizedItems));
            await runArchiveDbSync(projectId, normalizedItems);
          } else {
            const emptyArchives: ArchiveItem[] = [];
            hydratedArchivesRef.current = emptyArchives;
            archiveItemsRef.current = emptyArchives;
            setArchiveItems(emptyArchives);
            if (canUseLocalCache) {
              writeLocalOrWarn(archiveKey, '[]');
              writeLocalOrWarn(archiveSyncedKey, '1');
            }
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to load archives from Supabase, fallback to local:', err);
        let fallbackArchives: ArchiveItem[] = [];
        const saved = canUseLocalCache ? safeGetItem(archiveKey) : null;
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            fallbackArchives = filterValidObjectsWithStringId<ArchiveItem>(parsed);
          } catch (e) {
            console.error(e);
            fallbackArchives = [];
          }
        }
        // DEF-P1-06: 로컬 폴백 배열을 hydratedArchivesRef와 동일 참조로 고정해 무편집 구캐시 자동 upsert 차단
        hydratedArchivesRef.current = fallbackArchives;
        archiveItemsRef.current = fallbackArchives;
        setArchiveItems(fallbackArchives);
      } finally {
        if (!isCancelled) {
          loadedArchivesProjectIdRef.current = projectId;
        }
      }
    };

    loadArchives();
    return () => {
      isCancelled = true;
    };
  }, [selectedProjectId, userId, selectedProjectRef, runArchiveDbSync, remoteRefreshTick]);

  // 아카이브 데이터 변경 시 자동 저장 (로컬 즉시 + Supabase 디바운스 Upsert & 명시적 삭제 ID 정밀 Delete)
  useEffect(() => {
    if (!selectedProjectId || loadedArchivesProjectIdRef.current !== selectedProjectId) return;
    if (hydratedArchivesRef.current === archiveItems) return;

    const projectId = selectedProjectId;
    const archiveKey = `novelflow_archives_${projectId}`;
    writeLocalOrWarn(archiveKey, JSON.stringify(archiveItems));

    if (!userId) return;

    const timer = setTimeout(() => {
      if (
        selectedProjectRef.current?.id !== projectId ||
        loadedArchivesProjectIdRef.current !== projectId
      ) {
        return;
      }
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
  }, [
    archiveItems,
    selectedProjectId,
    userId,
    selectedProjectRef,
    runArchiveDbSync,
    reportAuxSyncError,
    clearAuxSyncError,
  ]);

  const getArchiveItems = useCallback(() => archiveItemsRef.current, []);
  const waitForArchiveSync = useCallback(async () => {
    if (archiveSyncPromiseRef.current) {
      await archiveSyncPromiseRef.current.catch(() => {});
    }
  }, []);

  return {
    archiveItems,
    setArchiveItems,
    archiveItemsRef,
    archiveSyncPromiseRef,
    getArchiveItems,
    waitForArchiveSync,
  };
}
