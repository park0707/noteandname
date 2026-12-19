import { useState, useEffect, useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { Project, Episode } from '../components/workspace/types';
import { supabase } from '../lib/supabase';
import { safeSetItem } from '../lib/safeStorage';
import { useAuth } from '../context/AuthContext';
import { useAlertConfirm } from '../context/AlertConfirmContext';
import { getRecursiveDescendants } from '../components/workspace/utils';

export function useEpisodes(
  selectedProject: Project,
  episodes: Episode[],
  setEpisodes: Dispatch<SetStateAction<Episode[]>>,
  selectedEpisodeId: string | null,
  setSelectedEpisodeId: (id: string | null) => void
) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { showConfirm } = useAlertConfirm();

  const [expandedFolderIds, setExpandedFolderIds] = useState<string[]>([]);
  const [contextMenuId, setContextMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingValue, setRenamingValue] = useState('');
  const [trashEpisodes, setTrashEpisodes] = useState<Episode[]>([]);
  const [showTrashModal, setShowTrashModal] = useState(false);

  // 1. 휴지통 로드
  useEffect(() => {
    let isCancelled = false;
    const loadTrash = async () => {
      const trashKey = `novelflow_trash_${selectedProject.id}`;
      if (!userId) return;

      try {
        const { data, error } = await supabase
          .from('episodes')
          .select('*')
          .eq('project_id', selectedProject.id)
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
          setTrashEpisodes(dbTrash);
          safeSetItem(trashKey, JSON.stringify(dbTrash));
        }
      } catch (err) {
        if (isCancelled) return;
        console.error('Failed to fetch trash from Supabase, loading fallback:', err);
        const savedTrash = localStorage.getItem(trashKey);
        if (savedTrash) {
          try {
            setTrashEpisodes(JSON.parse(savedTrash));
          } catch (e) {
            console.error(e);
          }
        }
      }
    };

    loadTrash();
    return () => {
      isCancelled = true;
    };
  }, [selectedProject.id, userId]);

  // 2. 휴지통 로컬스토리지 싱크
  useEffect(() => {
    const trashKey = `novelflow_trash_${selectedProject.id}`;
    safeSetItem(trashKey, JSON.stringify(trashEpisodes));
  }, [trashEpisodes, selectedProject.id]);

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
      let maxEpisodeNum = 0;
      episodes.forEach(ep => {
        if (!ep.isFolder) {
          const match = ep.title.match(/(?:제\s*)?(\d+)\s*화/);
          if (match) {
            const num = parseInt(match[1], 10);
            if (num > maxEpisodeNum) {
              maxEpisodeNum = num;
            }
          }
        }
      });
      title = `제 ${maxEpisodeNum + 1}화: 제목 없음`;
    }

    const newItem: Episode = {
      id: crypto.randomUUID(),
      projectId: selectedProject.id,
      title,
      content: '',
      charCount: 0,
      updatedAt: new Date().toISOString(),
      isFolder,
      parentId,
    };

    setEpisodes(prev => [...prev, newItem]);
    if (!isFolder) {
      setSelectedEpisodeId(newItem.id);
    }
    if (parentId) {
      setExpandedFolderIds(prev => prev.includes(parentId) ? prev : [...prev, parentId]);
    }
  }, [selectedProject.id, episodes, setEpisodes, setSelectedEpisodeId]);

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

  // 5. 에피소드 휴지통 이동
  const handleMoveToTrash = useCallback(async (epId: string) => {
    const toDelete = episodes.find(ep => ep.id === epId);
    if (!toDelete) return;

    const itemsToDelete = toDelete.isFolder
      ? [toDelete, ...getRecursiveDescendants(toDelete.id, episodes)]
      : [toDelete];

    const nowStr = new Date().toISOString();
    const deletedItems = itemsToDelete.map(item => ({
      ...item,
      deletedAt: nowStr
    }));

    // Local state 업데이트
    setTrashEpisodes(prev => [...prev, ...deletedItems]);
    const deleteIds = itemsToDelete.map(i => i.id);
    setEpisodes(prev => prev.filter(ep => !deleteIds.includes(ep.id)));

    // Supabase DB 싱크 (Soft-Delete: episodes.deleted_at 마킹으로 스냅샷·정렬 순서 100% 보존)
    if (userId) {
      try {
        const { error: softDeleteError } = await supabase
          .from('episodes')
          .update({ deleted_at: nowStr })
          .in('id', deleteIds);
        if (softDeleteError) throw softDeleteError;
      } catch (err) {
        console.error('Failed to sync trash deletion to Supabase:', err);
      }
    }

    if (selectedEpisodeId && deleteIds.includes(selectedEpisodeId)) {
      const remaining = episodes.filter(ep => !deleteIds.includes(ep.id) && !ep.isFolder);
      if (remaining.length > 0) {
        setSelectedEpisodeId(remaining[0].id);
      } else {
        setSelectedEpisodeId(null);
      }
    }
  }, [episodes, selectedEpisodeId, setSelectedEpisodeId, userId, setEpisodes]);

  // 6. 휴지통 복구
  const handleSidebarRestoreEpisode = useCallback(async (epId: string) => {
    const toRestore = trashEpisodes.find(ep => ep.id === epId);
    if (!toRestore) return;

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
        copy.parentId = null;
        promotedIds.push(copy.id);
      } else {
        regularIds.push(copy.id);
      }
      return copy;
    });

    // Local state 업데이트
    setEpisodes(prev => [...prev, ...restoredItems]);
    setTrashEpisodes(prev => prev.filter(ep => !restoreIds.includes(ep.id)));

    // Supabase DB 싱크 (Soft-Delete 복구: deleted_at = null, 고아 항목은 parent_id = null 승격)
    if (userId && selectedProject?.id) {
      if (promotedIds.length > 0) {
        try {
          const { error: promotedError } = await supabase
            .from('episodes')
            .update({ deleted_at: null, parent_id: null, updated_at: nowIso })
            .eq('project_id', selectedProject.id)
            .not('deleted_at', 'is', null)
            .in('id', promotedIds);
          if (promotedError) throw promotedError;
        } catch (err) {
          console.error('Failed to sync orphan-promoted restore to Supabase:', err);
        }
      }
      if (regularIds.length > 0) {
        try {
          const { error: restoreError } = await supabase
            .from('episodes')
            .update({ deleted_at: null, updated_at: nowIso })
            .eq('project_id', selectedProject.id)
            .not('deleted_at', 'is', null)
            .in('id', regularIds);
          if (restoreError) throw restoreError;
        } catch (err) {
          console.error('Failed to sync restore to Supabase:', err);
        }
      }
    }

    if (!toRestore.isFolder) {
      setSelectedEpisodeId(toRestore.id);
    }
  }, [episodes, trashEpisodes, selectedProject?.id, setSelectedEpisodeId, userId, setEpisodes]);

  // 7. 휴지통 영구 삭제
  const handleSidebarPermanentlyDeleteEpisode = useCallback(async (epId: string) => {
    const toDelete = trashEpisodes.find(ep => ep.id === epId);
    if (!toDelete) return;
    if (!(await showConfirm(`${toDelete.isFolder ? '폴더와 폴더 내 모든 항목' : '이 문서'}를 영구적으로 삭제하시겠습니까? 복구할 수 없습니다.`))) return;

    const itemsToDelete = toDelete.isFolder
      ? [toDelete, ...getRecursiveDescendants(toDelete.id, trashEpisodes)]
      : [toDelete];

    const deleteIds = itemsToDelete.map(i => i.id);

    // Local state 업데이트
    setTrashEpisodes(prev => prev.filter(ep => !deleteIds.includes(ep.id)));

    // Supabase DB 싱크 (영구 삭제: 휴지통 항목만 실제 DELETE → episode_versions CASCADE 정리)
    if (userId) {
      try {
        const { error } = await supabase
          .from('episodes')
          .delete()
          .in('id', deleteIds)
          .not('deleted_at', 'is', null);
        if (error) throw error;
      } catch (err) {
        console.error('Failed to sync permanent delete to Supabase:', err);
      }
    }
  }, [trashEpisodes, userId, showConfirm]);

  // 8. 휴지통 비우기
  const handleSidebarEmptyTrash = useCallback(async () => {
    if (trashEpisodes.length === 0) return;
    if (!(await showConfirm('휴지통을 완전히 비우시겠습니까? 모든 삭제된 문서와 폴더가 영구 삭제됩니다.'))) return;

    // Local state 업데이트
    setTrashEpisodes([]);

    // Supabase DB 싱크 (휴지통 비우기: deleted_at IS NOT NULL 항목만 영구 삭제)
    if (userId) {
      try {
        const { error } = await supabase
          .from('episodes')
          .delete()
          .eq('project_id', selectedProject.id)
          .not('deleted_at', 'is', null);
        if (error) throw error;
      } catch (err) {
        console.error('Failed to empty trash in Supabase:', err);
      }
    }
  }, [trashEpisodes, userId, selectedProject.id, showConfirm]);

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
