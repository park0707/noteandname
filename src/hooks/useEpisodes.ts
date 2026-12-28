import { useState, useEffect, useCallback, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { Project, Episode } from '../components/workspace/types';
import { supabase } from '../lib/supabase';
import {
  isProjectCacheOwnedBy,
  safeGetItem,
  safeSetItem,
  notifyStorageQuotaExceeded,
} from '../lib/safeStorage';
import { useAuth } from '../context/AuthContext';
import { useAlertConfirm } from '../context/AlertConfirmContext';
import { getRecursiveDescendants } from '../components/workspace/utils';
import {
  readCachedEpisodeNamingConfig,
  resolveNextEpisodeTitle,
  saveUserEpisodeNamingConfig,
} from '../lib/episodeNaming';

export interface UseEpisodesOptions {
  onEnsureEpisodesPersisted?: (episodeIds?: string[]) => Promise<boolean>;
  onEpisodesSoftDeleted?: (deletedIds: string[]) => void;
  onEpisodesRestored?: (restoredEpisodes: Episode[]) => void;
  getLatestEpisodeContent?: (epId: string) => { content: string; charCount: number } | null;
  externalTrashEpisodes?: Episode[];
  externalSetTrashEpisodes?: Dispatch<SetStateAction<Episode[]>>;
}

export function useEpisodes(
  selectedProject: Project,
  episodes: Episode[],
  setEpisodes: Dispatch<SetStateAction<Episode[]>>,
  selectedEpisodeId: string | null,
  setSelectedEpisodeId: (id: string | null) => void,
  options?: UseEpisodesOptions
) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { showAlert, showConfirm } = useAlertConfirm();

  const [expandedFolderIds, setExpandedFolderIds] = useState<string[]>([]);
  const [contextMenuId, setContextMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingValue, setRenamingValue] = useState('');
  const [localTrashEpisodes, setLocalTrashEpisodes] = useState<Episode[]>([]);
  const [showTrashModal, setShowTrashModal] = useState(false);

  const hasExternalTrash = Boolean(
    options?.externalTrashEpisodes !== undefined && options?.externalSetTrashEpisodes
  );
  const trashEpisodes = hasExternalTrash ? options!.externalTrashEpisodes! : localTrashEpisodes;
  const setTrashEpisodes = hasExternalTrash ? options!.externalSetTrashEpisodes! : setLocalTrashEpisodes;

  const loadedTrashProjectIdRef = useRef<string | null>(null);
  const prevTrashProjectIdRef = useRef<string | null>(null);
  const isTrashActionInFlightRef = useRef<boolean>(false);
  const optionsRef = useRef<UseEpisodesOptions | undefined>(options);
  optionsRef.current = options;

  // 1. 휴지통 로드 (상위 WorkspacePage 공유 상태가 전달된 경우 중복 로드 생략)
  useEffect(() => {
    if (hasExternalTrash) return;
    const projectId = selectedProject.id;
    const isProjectChanged = prevTrashProjectIdRef.current !== projectId;

    if (isProjectChanged) {
      prevTrashProjectIdRef.current = projectId;
      loadedTrashProjectIdRef.current = null;
      setLocalTrashEpisodes([]);
    }

    if (!userId) return;

    let isCancelled = false;
    loadedTrashProjectIdRef.current = null;

    const loadTrash = async () => {
      const trashKey = `novelflow_trash_${projectId}`;
      const canUseLocalCache = isProjectCacheOwnedBy(projectId, userId);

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
            updatedAt: d.updated_at || d.deleted_at || new Date().toISOString()
          }));
          setLocalTrashEpisodes(dbTrash);
          if (canUseLocalCache && !safeSetItem(trashKey, JSON.stringify(dbTrash))) {
            notifyStorageQuotaExceeded(trashKey);
          }
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to fetch trash from Supabase, loading fallback:', err);
        const savedTrash = canUseLocalCache ? safeGetItem(trashKey) : null;
        if (savedTrash) {
          try {
            const parsed = JSON.parse(savedTrash);
            if (Array.isArray(parsed)) {
              setLocalTrashEpisodes(
                parsed.filter(
                  (item): item is Episode =>
                    Boolean(item) &&
                    typeof item === 'object' &&
                    !Array.isArray(item) &&
                    typeof (item as { id?: unknown }).id === 'string'
                )
              );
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
  }, [selectedProject.id, userId, hasExternalTrash]);

  // 2. 휴지통 로컬스토리지 싱크 (상위 공유 상태 미사용 시에만 로컬 기록)
  useEffect(() => {
    if (hasExternalTrash) return;
    if (loadedTrashProjectIdRef.current !== selectedProject.id) return;
    if (userId && !isProjectCacheOwnedBy(selectedProject.id, userId)) return;
    const trashKey = `novelflow_trash_${selectedProject.id}`;
    if (!safeSetItem(trashKey, JSON.stringify(localTrashEpisodes))) {
      notifyStorageQuotaExceeded(trashKey);
    }
  }, [localTrashEpisodes, selectedProject.id, userId, hasExternalTrash]);

  // 3. 에피소드 추가 (작업 3: 순번 자동 넘버링 추가)
  const handleAddNewItem = useCallback((parentId: string | null = null, isFolder: boolean = false) => {
    let title = '';
    if (isFolder) {
      const existingFolders = episodes.filter(ep => ep.isFolder && ep.title.startsWith('새 폴더'));
      if (existingFolders.length === 0) {
        title = '새 폴더';
      } else {
        let maxNum = 1;
        existingFolders.forEach(f => {
          const match = f.title.match(/새 폴더\s*(\d+)/);
          if (match) {
            const num = parseInt(match[1], 10);
            if (num > maxNum) maxNum = num;
          }
        });
        title = `새 폴더 ${maxNum + 1}`;
      }
    } else {
      const namingConfig = readCachedEpisodeNamingConfig(userId);
      const resolved = resolveNextEpisodeTitle(episodes, namingConfig, selectedProject.id);
      title = resolved.title;
      if (resolved.shouldPersistConfig) {
        void saveUserEpisodeNamingConfig(userId, resolved.nextConfig, { notifyOnError: true });
      }
    }

    // DEF-P1-05: 동일 부모·유형 형제 중 최대 orderIndex + 1을 명시 할당해 추가 직후/새로고침 간 순서 점프 방지
    const sameGroupSiblings = episodes.filter(
      ep => (parentId === null ? !ep.parentId : ep.parentId === parentId) && Boolean(ep.isFolder) === isFolder
    );
    const nextOrderIndex =
      sameGroupSiblings.reduce((max, ep, idx) => {
        const val = ep.orderIndex !== undefined ? ep.orderIndex : idx;
        return val > max ? val : max;
      }, -1) + 1;

    const newItem: Episode = {
      id: crypto.randomUUID(),
      projectId: selectedProject.id,
      title,
      content: '',
      charCount: 0,
      updatedAt: new Date().toISOString(),
      isFolder,
      parentId,
      orderIndex: nextOrderIndex,
    };

    setEpisodes(prev => [...prev, newItem]);
    if (!isFolder) {
      setSelectedEpisodeId(newItem.id);
    }
    if (parentId) {
      setExpandedFolderIds(prev => prev.includes(parentId) ? prev : [...prev, parentId]);
    }
  }, [selectedProject.id, userId, episodes, setEpisodes, setSelectedEpisodeId]);

  // 4. 에피소드 제목 수정
  const handleTitleChange = useCallback((newTitle: string) => {
    if (!selectedEpisodeId) return;
    setEpisodes(prev =>
      prev.map(ep =>
        ep.id === selectedEpisodeId
          ? { ...ep, title: newTitle, updatedAt: new Date().toISOString() }
          : ep
      )
    );
  }, [selectedEpisodeId, setEpisodes]);

  // 5. 에피소드 휴지통 이동 (선플러시 → DB soft-delete 완료 대기 → 중앙 추적맵 정리 → 로컬 반영)
  const handleMoveToTrash = useCallback(async (epId: string) => {
    if (isTrashActionInFlightRef.current) return;
    const toDelete = episodes.find(ep => ep.id === epId);
    if (!toDelete) return;

    if (!userId) {
      await showAlert(
        '로그인 세션이 만료되어 휴지통으로 이동할 수 없습니다. 다시 로그인한 뒤 시도해 주세요.',
        '휴지통 이동 불가'
      );
      return;
    }

    isTrashActionInFlightRef.current = true;
    const softDeletedOverrideIds: string[] = [];
    try {
      const itemsToDelete = toDelete.isFolder
        ? [toDelete, ...getRecursiveDescendants(toDelete.id, episodes)]
        : [toDelete];

      const deleteIds = itemsToDelete.map(i => i.id);
      const nowStr = new Date().toISOString();

      // 0~200ms 에디터 디바운스 버퍼가 남아있으면 먼저 동기 커밋 및 1틱 대기로 React state 반영 보장
      if (typeof window !== 'undefined') {
        const flushDetail = { hadPending: false };
        window.dispatchEvent(new CustomEvent('novelflow:flush-editor-sync', { detail: flushDetail }));
        if (flushDetail.hadPending) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }

      // 0~200ms 에디터 미커밋 본문 확보 (활성 편집 중 회차 최신 내용 보존)
      const latestContentOverrides: { [id: string]: { content: string; charCount: number } } = {};
      itemsToDelete.forEach(item => {
        if (!item.isFolder) {
          const latest = optionsRef.current?.getLatestEpisodeContent?.(item.id);
          if (latest) {
            latestContentOverrides[item.id] = latest;
          }
        }
      });

      // Step 1: 미저장 원고 및 신규 회차를 DB에 선플러시하여 행 존재와 최신 본문 보장
      if (optionsRef.current?.onEnsureEpisodesPersisted) {
        const persisted = await optionsRef.current.onEnsureEpisodesPersisted(deleteIds);
        if (!persisted) {
          await showAlert(
            '미저장 원고를 서버에 저장하지 못해 휴지통으로 이동할 수 없습니다. 네트워크 상태를 확인한 뒤 다시 시도해 주세요.',
            '휴지통 이동 실패'
          );
          return;
        }
      }

      // Step 2: DB Soft-Delete (deleted_at 마킹 + 최신 본문 반영) 완료를 먼저 대기하여
      // WorkspacePage의 빈 배열 DELETE ... WHERE deleted_at IS NULL과의 경합을 원천 차단
      const overrideIds = Object.keys(latestContentOverrides);
      const plainIds = deleteIds.filter(id => !(id in latestContentOverrides));

      for (const overrideId of overrideIds) {
        const override = latestContentOverrides[overrideId];
        const { error: overrideErr } = await supabase
          .from('episodes')
          .update({
            deleted_at: nowStr,
            content: override.content,
            char_count: override.charCount,
            updated_at: nowStr,
          })
          .eq('project_id', selectedProject.id)
          .eq('id', overrideId);
        if (overrideErr) throw overrideErr;
        softDeletedOverrideIds.push(overrideId);
      }

      if (plainIds.length > 0) {
        const { error: softDeleteError } = await supabase
          .from('episodes')
          .update({ deleted_at: nowStr })
          .eq('project_id', selectedProject.id)
          .in('id', plainIds);
        if (softDeleteError) throw softDeleteError;
      }

      // Step 3: 중앙 추적맵(syncedEpisodeFingerprintsRef & dirty 메타 & 대기 타이머) 선제 정리 후 로컬 상태 갱신
      optionsRef.current?.onEpisodesSoftDeleted?.(deleteIds);

      const deletedItems = itemsToDelete.map(item => {
        const override = latestContentOverrides[item.id];
        return {
          ...item,
          ...(override ? { content: override.content, charCount: override.charCount, updatedAt: nowStr } : {}),
          deletedAt: nowStr,
        };
      });

      setTrashEpisodes(prev => [...deletedItems, ...prev.filter(ep => !deleteIds.includes(ep.id))]);
      setEpisodes(prev => prev.filter(ep => !deleteIds.includes(ep.id)));

      if (selectedEpisodeId && deleteIds.includes(selectedEpisodeId)) {
        const remaining = episodes.filter(ep => !deleteIds.includes(ep.id) && !ep.isFolder);
        if (remaining.length > 0) {
          setSelectedEpisodeId(remaining[0].id);
        } else {
          setSelectedEpisodeId(null);
        }
      }
    } catch (err) {
      // 부분 실패 시 이미 deleted_at이 마킹된 항목을 원복 시도
      if (softDeletedOverrideIds.length > 0) {
        try {
          await supabase
            .from('episodes')
            .update({ deleted_at: null })
            .eq('project_id', selectedProject.id)
            .in('id', softDeletedOverrideIds);
        } catch {
          // 원복 실패는 아래 알림으로 안내
        }
      }
      console.error('Failed to sync trash deletion to Supabase:', err);
      await showAlert(
        '휴지통으로 이동하는 중 서버 오류가 발생했습니다. 변경사항이 취소되었습니다.',
        '휴지통 이동 실패'
      );
    } finally {
      isTrashActionInFlightRef.current = false;
    }
  }, [episodes, selectedEpisodeId, setSelectedEpisodeId, userId, setEpisodes, setTrashEpisodes, selectedProject.id, showAlert]);

  // 6. 휴지통 복구 (DB UPDATE 완료 확인 후 반영 · 실패 시 원복 및 알림)
  const handleSidebarRestoreEpisode = useCallback(async (epId: string) => {
    if (isTrashActionInFlightRef.current) return;
    const toRestore = trashEpisodes.find(ep => ep.id === epId);
    if (!toRestore) return;

    if (!userId || !selectedProject?.id) {
      await showAlert(
        '로그인 세션이 만료되어 휴지통에서 복구할 수 없습니다. 다시 로그인한 뒤 시도해 주세요.',
        '복구 불가'
      );
      return;
    }

    isTrashActionInFlightRef.current = true;
    const promotedBackup: Array<{ id: string; deletedAt: string; parentId: string | null }> = [];
    try {
      const itemsToRestore = toRestore.isFolder
        ? [toRestore, ...getRecursiveDescendants(toRestore.id, trashEpisodes)]
        : [toRestore];

      const restoreIds = itemsToRestore.map(i => i.id);
      const validParentIds = new Set<string>([
        ...episodes.filter(ep => ep.isFolder).map(ep => ep.id),
        ...itemsToRestore.filter(ep => ep.isFolder).map(ep => ep.id),
      ]);

      const nowIso = new Date().toISOString();
      const promotedIds: string[] = [];
      const regularIds: string[] = [];

      const restoredItems = itemsToRestore.map(item => {
        const copy = { ...item, updatedAt: nowIso };
        delete copy.deletedAt;
        if (copy.parentId && !validParentIds.has(copy.parentId)) {
          promotedBackup.push({
            id: copy.id,
            deletedAt: item.deletedAt || nowIso,
            parentId: item.parentId ?? null,
          });
          copy.parentId = null;
          promotedIds.push(copy.id);
        } else {
          regularIds.push(copy.id);
        }
        return copy;
      });

      // Supabase DB 싱크 완료 확인 (Soft-Delete 복구: deleted_at = null, 고아 항목은 parent_id = null 승격)
      const confirmedUpdatedAtById: { [id: string]: string } = {};
      if (promotedIds.length > 0) {
        const { data: promotedRows, error: promotedError } = await supabase
          .from('episodes')
          .update({ deleted_at: null, parent_id: null, updated_at: nowIso })
          .eq('project_id', selectedProject.id)
          .not('deleted_at', 'is', null)
          .in('id', promotedIds)
          .select('id, updated_at');
        if (promotedError) throw promotedError;
        (promotedRows || []).forEach((r: { id: string; updated_at: string }) => {
          confirmedUpdatedAtById[r.id] = r.updated_at;
        });
      }

      if (regularIds.length > 0) {
        const { data: regularRows, error: restoreError } = await supabase
          .from('episodes')
          .update({ deleted_at: null, updated_at: nowIso })
          .eq('project_id', selectedProject.id)
          .not('deleted_at', 'is', null)
          .in('id', regularIds)
          .select('id, updated_at');
        if (restoreError) {
          // 부분 성공 시 이미 복구된 promotedIds 원복 시도
          for (const backup of promotedBackup) {
            await supabase
              .from('episodes')
              .update({ deleted_at: backup.deletedAt, parent_id: backup.parentId })
              .eq('project_id', selectedProject.id)
              .eq('id', backup.id);
          }
          throw restoreError;
        }
        (regularRows || []).forEach((r: { id: string; updated_at: string }) => {
          confirmedUpdatedAtById[r.id] = r.updated_at;
        });
      }

      const syncedRestoredItems = restoredItems.map(item =>
        confirmedUpdatedAtById[item.id]
          ? { ...item, updatedAt: confirmedUpdatedAtById[item.id] }
          : item
      );

      // DB 복구 완료 후 중앙 추적맵 동기화 및 로컬 상태 반영
      optionsRef.current?.onEpisodesRestored?.(syncedRestoredItems);
      setEpisodes(prev => [...prev.filter(ep => !restoreIds.includes(ep.id)), ...syncedRestoredItems]);
      setTrashEpisodes(prev => prev.filter(ep => !restoreIds.includes(ep.id)));

      if (!toRestore.isFolder) {
        setSelectedEpisodeId(toRestore.id);
      }
    } catch (err) {
      console.error('Failed to sync restore to Supabase:', err);
      await showAlert(
        '휴지통에서 복구하는 중 서버 오류가 발생했습니다. 변경사항이 취소되었습니다.',
        '복구 실패'
      );
    } finally {
      isTrashActionInFlightRef.current = false;
    }
  }, [episodes, trashEpisodes, selectedProject?.id, setSelectedEpisodeId, userId, setEpisodes, setTrashEpisodes, showAlert]);

  // 7. 휴지통 영구 삭제 (DB DELETE 완료 확인 후 로컬 반영 · 실패 시 롤백 및 알림)
  const handleSidebarPermanentlyDeleteEpisode = useCallback(async (epId: string) => {
    if (isTrashActionInFlightRef.current) return;
    const toDelete = trashEpisodes.find(ep => ep.id === epId);
    if (!toDelete) return;

    if (!userId) {
      await showAlert(
        '로그인 세션이 만료되어 영구 삭제할 수 없습니다. 다시 로그인한 뒤 시도해 주세요.',
        '영구 삭제 불가'
      );
      return;
    }

    if (!(await showConfirm(`${toDelete.isFolder ? '폴더와 폴더 내 모든 항목' : '이 문서'}를 영구적으로 삭제하시겠습니까? 복구할 수 없습니다.`))) return;

    isTrashActionInFlightRef.current = true;
    try {
      const itemsToDelete = toDelete.isFolder
        ? [toDelete, ...getRecursiveDescendants(toDelete.id, trashEpisodes)]
        : [toDelete];

      const deleteIds = itemsToDelete.map(i => i.id);

      // Supabase DB 싱크 (영구 삭제: 휴지통 항목만 실제 DELETE → episode_versions CASCADE 정리)
      const { error } = await supabase
        .from('episodes')
        .delete()
        .eq('project_id', selectedProject.id)
        .in('id', deleteIds)
        .not('deleted_at', 'is', null);
      if (error) throw error;

      setTrashEpisodes(prev => prev.filter(ep => !deleteIds.includes(ep.id)));
    } catch (err) {
      console.error('Failed to sync permanent delete to Supabase:', err);
      await showAlert(
        '영구 삭제하는 중 서버 오류가 발생했습니다. 항목이 휴지통에 그대로 유지됩니다.',
        '영구 삭제 실패'
      );
    } finally {
      isTrashActionInFlightRef.current = false;
    }
  }, [trashEpisodes, userId, selectedProject.id, setTrashEpisodes, showConfirm, showAlert]);

  // 8. 휴지통 비우기 (DB DELETE 완료 확인 후 로컬 반영 · 실패 시 롤백 및 알림)
  const handleSidebarEmptyTrash = useCallback(async () => {
    if (isTrashActionInFlightRef.current) return;
    if (trashEpisodes.length === 0) return;

    if (!userId) {
      await showAlert(
        '로그인 세션이 만료되어 휴지통을 비울 수 없습니다. 다시 로그인한 뒤 시도해 주세요.',
        '휴지통 비우기 불가'
      );
      return;
    }

    if (!(await showConfirm('휴지통을 완전히 비우시겠습니까? 모든 삭제된 문서와 폴더가 영구 삭제됩니다.'))) return;

    isTrashActionInFlightRef.current = true;
    try {
      const { error } = await supabase
        .from('episodes')
        .delete()
        .eq('project_id', selectedProject.id)
        .not('deleted_at', 'is', null);
      if (error) throw error;

      setTrashEpisodes([]);
    } catch (err) {
      console.error('Failed to empty trash in Supabase:', err);
      await showAlert(
        '휴지통을 비우는 중 서버 오류가 발생했습니다. 항목이 그대로 유지됩니다.',
        '휴지통 비우기 실패'
      );
    } finally {
      isTrashActionInFlightRef.current = false;
    }
  }, [trashEpisodes, userId, selectedProject.id, setTrashEpisodes, showConfirm, showAlert]);

  return {
    expandedFolderIds,
    setExpandedFolderIds,
    contextMenuId,
    setContextMenuId,
    renamingId,
    setRenamingId,
    renamingValue,
    setRenamingValue,
    trashEpisodes,
    setTrashEpisodes,
    showTrashModal,
    setShowTrashModal,
    handleAddNewItem,
    handleTitleChange,
    handleMoveToTrash,
    handleSidebarRestoreEpisode,
    handleSidebarPermanentlyDeleteEpisode,
    handleSidebarEmptyTrash
  };
}
