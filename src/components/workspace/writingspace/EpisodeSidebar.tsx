import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Dispatch, SetStateAction, RefObject } from 'react';
import {
  Search,
  Plus,
  Trash2,
  FolderOpen,
  Folder,
  FolderUp,
  FileText,
  MoreVertical,
  ChevronRight,
  GitCommit,
  ArrowUp,
  ArrowDown
} from 'lucide-react';
import type { Episode, Foreshadowing } from '../types';
import { getOrderedDocumentList, isDescendantFolder } from '../utils';
import {
  computeClampedPopoverPosition,
  getPlainTextCountsFromHtml,
  type ClampedPopoverPosition,
} from './editorUtils';
import { sanitizeAndNormalizeEditorHtml } from './tiptap';
import LazyLoadBoundary from '../../LazyLoadBoundary';
import { lazyWithRetry } from '../../../lib/lazyWithRetry';
const LocalImportModal = lazyWithRetry(() => import('./Modals/LocalImportModal'));
import type { FileEntry } from './Modals/LocalImportModal';
import { useAlertConfirm } from '../../../context/AlertConfirmContext';

interface EpisodeSidebarProps {
  isDark: boolean;
  isFocusMode: boolean;
  innerSidebarCollapsed: boolean;
  setInnerSidebarCollapsed: (v: boolean) => void;
  episodes: Episode[];
  setEpisodes: Dispatch<SetStateAction<Episode[]>>;
  selectedEpisodeId: string | null;
  setSelectedEpisodeId: (id: string | null) => void;
  handleAddNewItem: (parentId: string | null, isFolder: boolean) => void;
  expandedFolderIds: string[];
  setExpandedFolderIds: Dispatch<SetStateAction<string[]>>;
  contextMenuId: string | null;
  setContextMenuId: (id: string | null) => void;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  renamingValue: string;
  setRenamingValue: (v: string) => void;
  handleRenameSave: (id: string) => void;
  handleMoveToTrash: (id: string) => void;
  setShowTrashModal: (show: boolean) => void;
  trashCount: number;
  foreshadowings?: Foreshadowing[];
  isCompactOverlay?: boolean;
  containerRef?: RefObject<HTMLElement | null>;
  projectId?: string;
}

export default function EpisodeSidebar(props: EpisodeSidebarProps) {
  const {
    isDark,
    isFocusMode,
    innerSidebarCollapsed,
    setInnerSidebarCollapsed,
    episodes,
    selectedEpisodeId,
    setSelectedEpisodeId,
    handleAddNewItem,
    expandedFolderIds,
    setExpandedFolderIds,
    contextMenuId,
    setContextMenuId,
    renamingId,
    setRenamingId,
    renamingValue,
    setRenamingValue,
    handleRenameSave,
    handleMoveToTrash,
    setShowTrashModal,
    trashCount,
    foreshadowings = [],
    isCompactOverlay = false,
    containerRef,
    projectId,
  } = props;

  const { showAlert } = useAlertConfirm();
  const [writingSearchQuery, setWritingSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [showAddMenu, setShowAddMenu] = useState(false);

  useEffect(() => {
    if (!writingSearchQuery.trim()) {
      setDebouncedSearchQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(writingSearchQuery);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [writingSearchQuery]);
  const [addMenuCoords, setAddMenuCoords] = useState<ClampedPopoverPosition | null>(null);
  const [contextMenuCoords, setContextMenuCoords] = useState<ClampedPopoverPosition | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const addMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const contextMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const skipNextRenameBlurRef = useRef(false);

  useEffect(() => {
    if (!showAddMenu && !contextMenuId) return;

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        showAddMenu &&
        !addButtonRef.current?.contains(target) &&
        !addMenuPortalRef.current?.contains(target)
      ) {
        setShowAddMenu(false);
      }
      if (contextMenuId && !contextMenuPortalRef.current?.contains(target)) {
        const triggerEl = target instanceof Element ? target.closest('[data-ep-menu-trigger="true"]') : null;
        if (!triggerEl) {
          setContextMenuId(null);
        }
      }
    };

    const handleScrollOrResize = () => {
      setShowAddMenu(false);
      setContextMenuId(null);
    };

    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [showAddMenu, contextMenuId, setContextMenuId]);

  // External Import States
  const [showLocalImportModal, setShowLocalImportModal] = useState(false);
  const [importTargetParentId, setImportTargetParentId] = useState<string | null>(null);

  // Drag and Drop States
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [dropPosition, setDropPosition] = useState<'inside' | 'before' | 'after' | null>(null);

  const handleDragStart = (e: React.DragEvent, item: Episode) => {
    e.stopPropagation();
    setDraggedId(item.id);
    e.dataTransfer.setData('text/plain', item.id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent, item: Episode) => {
    e.preventDefault();
    e.stopPropagation();
    if (!draggedId || draggedId === item.id) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const offsetY = e.clientY - rect.top;
    const height = rect.height;

    let pos: 'before' | 'after' | 'inside' = 'after';
    if (item.isFolder && offsetY > height * 0.25 && offsetY < height * 0.75) {
      pos = 'inside';
    } else if (offsetY < height / 2) {
      pos = 'before';
    } else {
      pos = 'after';
    }

    const draggedItem = episodes.find(ep => ep.id === draggedId);
    const nextParentId = pos === 'inside' && item.isFolder ? item.id : item.parentId || null;
    if (draggedItem?.isFolder && nextParentId && isDescendantFolder(draggedId, nextParentId, episodes)) {
      e.dataTransfer.dropEffect = 'none';
      setDragOverId(null);
      setDropPosition(null);
      return;
    }

    setDragOverId(item.id);
    setDropPosition(pos);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.stopPropagation();
    setDragOverId(null);
    setDropPosition(null);
  };

  const handleDrop = (e: React.DragEvent, targetItem: Episode) => {
    e.preventDefault();
    e.stopPropagation();

    if (!draggedId || draggedId === targetItem.id) {
      setDraggedId(null);
      setDragOverId(null);
      setDropPosition(null);
      return;
    }

    const draggedItem = episodes.find(ep => ep.id === draggedId);
    if (!draggedItem) return;

    // 폴더를 자기 자신 또는 하위(자손) 폴더 내부/경로로 이동하는 순환 계층 생성 차단
    const candidateParentId =
      dropPosition === 'inside' && targetItem.isFolder ? targetItem.id : targetItem.parentId || null;
    if (
      draggedItem.isFolder &&
      candidateParentId &&
      isDescendantFolder(draggedItem.id, candidateParentId, episodes)
    ) {
      setDraggedId(null);
      setDragOverId(null);
      setDropPosition(null);
      return;
    }

    let updated = [...episodes];

    if (dropPosition === 'inside' && targetItem.isFolder) {
      const nowIso = new Date().toISOString();
      const existingChildren = updated
        .filter(ep => ep.parentId === targetItem.id && ep.id !== draggedId)
        .sort(sortSiblingItems);

      const hasMissingOrder = existingChildren.some(child => child.orderIndex === undefined);
      const reindexedOrderMap: { [id: string]: number } = {};
      let nextOrderIndex: number;

      if (hasMissingOrder) {
        // 기존 자식 중 orderIndex 누락 항목이 섞여 있으면 현재 표시 순서를 0..n-1로 정규화해 역전 방지
        existingChildren.forEach((child, idx) => {
          if (child.orderIndex !== idx) {
            reindexedOrderMap[child.id] = idx;
          }
        });
        nextOrderIndex = existingChildren.length;
      } else {
        const maxOrderIndex = existingChildren.reduce(
          (max, ep) => (ep.orderIndex !== undefined && ep.orderIndex > max ? ep.orderIndex : max),
          -1
        );
        nextOrderIndex = maxOrderIndex + 1;
      }

      updated = updated.map(ep => {
        if (ep.id === draggedId) {
          return {
            ...ep,
            parentId: targetItem.id,
            orderIndex: nextOrderIndex,
            updatedAt: nowIso,
          };
        }
        if (ep.id in reindexedOrderMap) {
          return {
            ...ep,
            orderIndex: reindexedOrderMap[ep.id],
            updatedAt: nowIso,
          };
        }
        return ep;
      });
      setExpandedFolderIds(prev => prev.includes(targetItem.id) ? prev : [...prev, targetItem.id]);
    } else {
      const targetParentId = targetItem.parentId || null;
      const sameLevelItems = updated
        .filter(ep => (targetParentId === null ? !ep.parentId : ep.parentId === targetParentId))
        .sort(sortSiblingItems);

      const filteredLevelItems = sameLevelItems.filter(ep => ep.id !== draggedId);
      const targetIdx = filteredLevelItems.findIndex(ep => ep.id === targetItem.id);
      const insertIdx = dropPosition === 'before' ? targetIdx : targetIdx + 1;

      const newLevelItems = [
        ...filteredLevelItems.slice(0, Math.max(0, insertIdx)),
        { ...draggedItem, parentId: targetParentId, updatedAt: new Date().toISOString() },
        ...filteredLevelItems.slice(Math.max(0, insertIdx))
      ];

      const orderMap = new Map<string, number>();
      newLevelItems.forEach((item, index) => {
        orderMap.set(item.id, index);
      });

      updated = updated.map(ep => {
        if (orderMap.has(ep.id)) {
          return {
            ...ep,
            parentId: targetParentId,
            orderIndex: orderMap.get(ep.id),
            updatedAt: new Date().toISOString()
          };
        }
        return ep;
      });
    }

    props.setEpisodes(updated);
    setDraggedId(null);
    setDragOverId(null);
    setDropPosition(null);
  };

  const handleDragEnd = () => {
    setDraggedId(null);
    setDragOverId(null);
    setDropPosition(null);
  };

  // Plain Text를 에디터용 HTML 단락 구조로 이스케이프 및 안전 변환하는 헬퍼
  const convertPlainTextToHtml = (text: string): string => {
    const escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');

    return escaped
      .split(/\r?\n/)
      .map(line => line.trim() ? `<p>${line}</p>` : '<p><br></p>')
      .join('');
  };

  const handleLocalImport = (files: FileEntry[]) => {
    if (files.length === 0) return;

    const rootFolderName = `로컬 가져오기 (${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;

    const resolvedProjectId =
      projectId ||
      (episodes.length > 0 ? episodes[0].projectId : '') ||
      (selectedEpisodeId ? episodes.find(e => e.id === selectedEpisodeId)?.projectId || '' : '');

    const validTargetParentId =
      importTargetParentId && episodes.some(ep => ep.id === importTargetParentId && ep.isFolder)
        ? importTargetParentId
        : null;

    // 1. Create top-level import folder
    const rootFolderId = crypto.randomUUID();
    // DEF-P1-05: 로컬 가져오기 시 루트 폴더/하위 폴더/문서에 명시적 orderIndex를 부여해 순서 점프 방지
    const existingRootSiblings = episodes.filter(
      ep => (validTargetParentId === null ? !ep.parentId : ep.parentId === validTargetParentId) && Boolean(ep.isFolder)
    );
    const rootFolderOrderIndex =
      existingRootSiblings.reduce((max, ep, idx) => {
        const val = ep.orderIndex !== undefined ? ep.orderIndex : idx;
        return val > max ? val : max;
      }, -1) + 1;

    const rootFolder: Episode = {
      id: rootFolderId,
      projectId: resolvedProjectId,
      title: rootFolderName,
      content: '',
      charCount: 0,
      updatedAt: new Date().toISOString(),
      isFolder: true,
      parentId: validTargetParentId,
      orderIndex: rootFolderOrderIndex,
    };

    const newEpisodesList = [...episodes, rootFolder];
    const folderCache: Record<string, string> = {};
    const nextFolderOrderByParent: Record<string, number> = {};
    const nextDocOrderByParent: Record<string, number> = {};
    const createdEpisodeIds: string[] = [];

    files.forEach(entry => {
      const parts = entry.path.split('/');
      const fileName = parts.pop() || entry.name;

      let currentParentId: string = rootFolderId;
      let currentPathAccumulator = '';

      // Create intermediate subfolders
      for (const folderName of parts) {
        currentPathAccumulator = currentPathAccumulator
          ? `${currentPathAccumulator}/${folderName}`
          : folderName;

        if (!folderCache[currentPathAccumulator]) {
          const newFolderId = crypto.randomUUID();
          const folderOrder = nextFolderOrderByParent[currentParentId] ?? 0;
          nextFolderOrderByParent[currentParentId] = folderOrder + 1;
          const newFolder: Episode = {
            id: newFolderId,
            projectId: rootFolder.projectId,
            title: folderName,
            content: '',
            charCount: 0,
            updatedAt: new Date().toISOString(),
            isFolder: true,
            parentId: currentParentId,
            orderIndex: folderOrder,
          };
          newEpisodesList.push(newFolder);
          folderCache[currentPathAccumulator] = newFolderId;
        }
        currentParentId = folderCache[currentPathAccumulator];
      }

      // Create the document file
      const docId = crypto.randomUUID();
      const cleanTitle = fileName.replace(/\.[^/.]+$/, "");
      const lowerFileName = fileName.toLowerCase();
      const isHtmlFile = lowerFileName.endsWith('.html') || lowerFileName.endsWith('.htm');

      let htmlContent: string;
      let charCount: number;

      if (isHtmlFile) {
        // QA-17 A안: 전체 문서(<body)면 불활성 DOMParser로 body만 추출(<head><title> 텍스트 누출 차단) 후
        // DOMPurify XSS 살균 + TipTap 정규화 + 외부 중립 글자색/배경색 정제를 수행합니다.
        let sourceHtml = entry.content;
        if (/<body[\s>]/i.test(sourceHtml) && typeof DOMParser !== 'undefined') {
          const parsedDoc = new DOMParser().parseFromString(sourceHtml, 'text/html');
          sourceHtml = parsedDoc.body.innerHTML;
        }
        htmlContent = sanitizeAndNormalizeEditorHtml(sourceHtml, {
          stripExternalPasteColors: true,
        });
        charCount = getPlainTextCountsFromHtml(htmlContent).withSpaces;
      } else {
        htmlContent = convertPlainTextToHtml(entry.content);
        charCount = getPlainTextCountsFromHtml(htmlContent).withSpaces;
      }

      const docOrder = nextDocOrderByParent[currentParentId] ?? 0;
      nextDocOrderByParent[currentParentId] = docOrder + 1;
      const newDoc: Episode = {
        id: docId,
        projectId: rootFolder.projectId,
        title: cleanTitle,
        content: htmlContent,
        charCount,
        updatedAt: new Date().toISOString(),
        isFolder: false,
        parentId: currentParentId,
        orderIndex: docOrder,
      };
      newEpisodesList.push(newDoc);
      createdEpisodeIds.push(docId);
    });

    // Update state
    props.setEpisodes(newEpisodesList);

    // Expand target parent folder (if any) and root folder
    setExpandedFolderIds(prev => {
      const next = new Set(prev);
      if (validTargetParentId) next.add(validTargetParentId);
      next.add(rootFolderId);
      return Array.from(next);
    });
    setImportTargetParentId(null);

    // Select first imported file
    if (createdEpisodeIds.length > 0) {
      setSelectedEpisodeId(createdEpisodeIds[0]);
    }

    showAlert(`로컬 가져오기 완료: 총 ${files.length}개의 파일이 성공적으로 임포트되었습니다!`);
  };

  const sortSiblingItems = (a: Episode, b: Episode) => {
    if (a.isFolder && !b.isFolder) return -1;
    if (!a.isFolder && b.isFolder) return 1;
    const aHasOrder = a.orderIndex !== undefined;
    const bHasOrder = b.orderIndex !== undefined;
    if (aHasOrder && bHasOrder && a.orderIndex !== b.orderIndex) {
      return a.orderIndex! - b.orderIndex!;
    }
    if (aHasOrder !== bHasOrder) {
      return aHasOrder ? -1 : 1;
    }
    return a.title.localeCompare(b.title, 'ko', { numeric: true, sensitivity: 'base' });
  };

  const handleMoveItemOrder = (targetItem: Episode, direction: 'up' | 'down') => {
    const targetParentId = targetItem.parentId || null;
    const siblingItems = episodes
      .filter(ep => (targetParentId === null ? !ep.parentId : ep.parentId === targetParentId))
      .sort(sortSiblingItems);

    const folders = siblingItems.filter(ep => ep.isFolder);
    const docs = siblingItems.filter(ep => !ep.isFolder);
    const group = targetItem.isFolder ? folders : docs;
    const currentIdx = group.findIndex(ep => ep.id === targetItem.id);
    const swapIdx = direction === 'up' ? currentIdx - 1 : currentIdx + 1;
    if (currentIdx === -1 || swapIdx < 0 || swapIdx >= group.length) return;

    const reorderedGroup = [...group];
    const temp = reorderedGroup[currentIdx];
    reorderedGroup[currentIdx] = reorderedGroup[swapIdx];
    reorderedGroup[swapIdx] = temp;

    const reorderedAll = targetItem.isFolder
      ? [...reorderedGroup, ...docs]
      : [...folders, ...reorderedGroup];

    const nowIso = new Date().toISOString();
    const orderMap: { [id: string]: number } = {};
    reorderedAll.forEach((item, index) => {
      orderMap[item.id] = index;
    });

    const updated = episodes.map(ep => {
      if (ep.id in orderMap) {
        return {
          ...ep,
          orderIndex: orderMap[ep.id],
          updatedAt: nowIso,
        };
      }
      return ep;
    });

    props.setEpisodes(updated);
    setContextMenuId(null);
  };

  const orderedDocs = getOrderedDocumentList(episodes);

  const renderTree = (parentId: string | null = null, depth: number = 0) => {
    const currentItems = episodes.filter(ep => {
      if (parentId === null) {
        return !ep.parentId;
      }
      return ep.parentId === parentId;
    });

    const sortedItems = [...currentItems].sort(sortSiblingItems);
    const folderSiblings = sortedItems.filter(item => item.isFolder);
    const docSiblings = sortedItems.filter(item => !item.isFolder);

    return sortedItems.map(ep => {
      const sameTypeGroup = ep.isFolder ? folderSiblings : docSiblings;
      const sameTypeIdx = sameTypeGroup.findIndex(item => item.id === ep.id);
      const canMoveUp = sameTypeIdx > 0;
      const canMoveDown = sameTypeIdx >= 0 && sameTypeIdx < sameTypeGroup.length - 1;
      const isExpanded = expandedFolderIds.includes(ep.id);
      const isRenaming = renamingId === ep.id;

      const docIndex = !ep.isFolder ? orderedDocs.findIndex((d: Episode) => d.id === ep.id) + 1 : -1;
      const dueCount = (!ep.isFolder && foreshadowings && docIndex > 0)
        ? foreshadowings.filter(
            f => !f.isResolved && f.targetChapter !== null && f.targetChapter === docIndex
          ).length
        : 0;

      const isDragged = draggedId === ep.id;
      const isDragOver = dragOverId === ep.id;

      let dragBorderClass = '';
      if (isDragOver) {
        if (dropPosition === 'before') dragBorderClass = 'border-t-2 border-[#5E6AD2]';
        else if (dropPosition === 'after') dragBorderClass = 'border-b-2 border-[#5E6AD2]';
        else if (dropPosition === 'inside') dragBorderClass = 'bg-[#5E6AD2]/20 border border-[#5E6AD2]/60';
      }

      return (
        <div key={ep.id} className="flex flex-col">
          <div
            draggable={!isRenaming}
            onDragStart={e => handleDragStart(e, ep)}
            onDragOver={e => handleDragOver(e, ep)}
            onDragLeave={handleDragLeave}
            onDrop={e => handleDrop(e, ep)}
            onDragEnd={handleDragEnd}
            className={`group relative flex items-center justify-between px-2 py-1.5 rounded-lg cursor-pointer transition-all ${
              isDragged ? 'opacity-40 scale-[0.98]' : ''
            } ${dragBorderClass} ${selectedEpisodeId === ep.id && !ep.isFolder
              ? isDark ? 'bg-[#5E6AD2]/15 text-[#7480E2] font-semibold' : 'bg-[#5E6AD2]/10 text-[#5E6AD2] font-semibold'
              : isDark ? 'text-gray-400 hover:bg-white/[0.02] hover:text-white' : 'text-gray-600 hover:bg-black/[0.02] hover:text-black'
              }`}
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            onClick={() => {
              if (ep.isFolder) {
                setExpandedFolderIds(prev =>
                  prev.includes(ep.id) ? prev.filter(id => id !== ep.id) : [...prev, ep.id]
                );
              } else {
                setSelectedEpisodeId(ep.id);
              }
            }}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {ep.isFolder ? (
                isExpanded ? (
                  <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[#5E6AD2]" />
                ) : (
                  <Folder className="w-3.5 h-3.5 shrink-0 text-[#5E6AD2]/80" />
                )
              ) : (
                <FileText className="w-3.5 h-3.5 shrink-0 text-gray-500" />
              )}

              {isRenaming ? (
                <input
                  type="text"
                  value={renamingValue}
                  autoFocus
                  onClick={e => e.stopPropagation()}
                  onFocus={() => {
                    skipNextRenameBlurRef.current = false;
                  }}
                  onChange={e => setRenamingValue(e.target.value)}
                  onKeyDown={e => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      skipNextRenameBlurRef.current = true;
                      handleRenameSave(ep.id);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      skipNextRenameBlurRef.current = true;
                      setRenamingId(null);
                    }
                  }}
                  onBlur={() => {
                    if (skipNextRenameBlurRef.current) {
                      skipNextRenameBlurRef.current = false;
                      return;
                    }
                    handleRenameSave(ep.id);
                  }}
                  className={`w-full px-1 py-0.5 rounded text-xs outline-none border ${isDark ? 'bg-[#1E2023] border-white/[0.1] text-white' : 'bg-white border-black/[0.1] text-[#121316]'
                    }`}
                />
              ) : (
                <span className="text-xs truncate">{ep.title}</span>
              )}

              {dueCount > 0 && (
                <span
                  className="px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-red-500/20 text-red-400 border border-red-500/30 flex items-center gap-0.5 shrink-0 animate-pulse"
                  title={`이 문서에서 회수해야 할 복선 ${dueCount}건`}
                >
                  <GitCommit className="w-2.5 h-2.5 text-red-400" />
                  <span>복선회수</span>
                </span>
              )}
            </div>

            {!isRenaming && (
              <div className="relative flex items-center shrink-0">
                <button
                  type="button"
                  data-ep-menu-trigger="true"
                  aria-label={`${ep.title} 메뉴 열기`}
                  title="더보기"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (contextMenuId === ep.id) {
                      setContextMenuId(null);
                    } else {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const estHeight = ep.isFolder ? 244 : 138;
                      const sidebarRect = containerRef?.current?.getBoundingClientRect() ?? null;
                      // 하단 휴지통 버튼 영역(약 48px)을 침범하지 않도록 boundary bottom 보정 (DOMRect getter 명시 복사)
                      const menuBoundaryRect = sidebarRect
                        ? (() => {
                            const adjustedBottom = Math.max(sidebarRect.top + 120, sidebarRect.bottom - 48);
                            return {
                              top: sidebarRect.top,
                              left: sidebarRect.left,
                              right: sidebarRect.right,
                              width: sidebarRect.width,
                              bottom: adjustedBottom,
                              height: adjustedBottom - sidebarRect.top,
                              x: sidebarRect.x,
                              y: sidebarRect.y,
                            } as DOMRect;
                          })()
                        : null;
                      setContextMenuCoords(
                        computeClampedPopoverPosition(rect, 192, estHeight, {
                          align: 'right',
                          gap: 4,
                          boundaryRect: menuBoundaryRect,
                        })
                      );
                      setContextMenuId(ep.id);
                    }
                  }}
                  className={`${
                    contextMenuId === ep.id
                      ? 'opacity-100'
                      : 'opacity-100 md:opacity-0 md:group-hover:opacity-100'
                  } p-0.5 rounded text-gray-400 hover:text-white hover:bg-white/[0.08] transition-all`}
                >
                  <MoreVertical className="w-3.5 h-3.5" />
                </button>

                {contextMenuId === ep.id &&
                  contextMenuCoords &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      ref={contextMenuPortalRef}
                      onClick={e => e.stopPropagation()}
                      style={{
                        top: `${contextMenuCoords.top}px`,
                        left: `${contextMenuCoords.left}px`,
                      }}
                      className={`fixed z-[9980] w-48 py-1 rounded-lg border shadow-2xl text-xs flex flex-col font-sans ${
                        isDark ? 'bg-[#1E1F22] border-white/[0.08] text-gray-200 shadow-black/80' : 'bg-white border-black/[0.08] text-gray-800 shadow-black/10'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingId(ep.id);
                          setRenamingValue(ep.title);
                          setContextMenuId(null);
                        }}
                        className={`w-full text-left px-3 py-1.5 transition-colors ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                      >
                        이름 수정
                      </button>
                      <button
                        type="button"
                        disabled={!canMoveUp}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveItemOrder(ep, 'up');
                        }}
                        className={`w-full text-left px-3 py-1.5 transition-colors flex items-center gap-2 disabled:opacity-35 disabled:cursor-not-allowed ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                      >
                        <ArrowUp className="w-3.5 h-3.5 shrink-0" />
                        <span>위로 이동</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canMoveDown}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveItemOrder(ep, 'down');
                        }}
                        className={`w-full text-left px-3 py-1.5 transition-colors flex items-center gap-2 disabled:opacity-35 disabled:cursor-not-allowed ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                      >
                        <ArrowDown className="w-3.5 h-3.5 shrink-0" />
                        <span>아래로 이동</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setContextMenuId(null);
                          handleMoveToTrash(ep.id);
                        }}
                        className={`w-full text-left px-3 py-1.5 transition-colors text-red-400 ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                      >
                        휴지통으로 이동
                      </button>
                      {ep.isFolder && (
                        <>
                          <div className={`border-t my-1 ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`} />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddNewItem(ep.id, false);
                              setContextMenuId(null);
                            }}
                            className={`w-full text-left px-3 py-1.5 transition-colors ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                          >
                            새 문서
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddNewItem(ep.id, true);
                              setContextMenuId(null);
                            }}
                            className={`w-full text-left px-3 py-1.5 transition-colors ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                          >
                            새 폴더
                          </button>
                          <div className={`border-t my-1 ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`} />

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setImportTargetParentId(ep.id);
                              setShowLocalImportModal(true);
                              setContextMenuId(null);
                            }}
                            className={`w-full text-left px-3 py-1.5 transition-colors flex items-center gap-2 ${isDark ? 'hover:bg-white/[0.04] text-gray-200' : 'hover:bg-black/[0.04] text-gray-800'}`}
                          >
                            <FolderUp className="w-3.5 h-3.5 text-[#7480E2] shrink-0" />
                            <span>로컬 가져오기</span>
                          </button>
                        </>
                      )}
                    </div>,
                    document.body
                  )}
              </div>
            )}
          </div>

          {ep.isFolder && isExpanded && (
            <div className="flex flex-col">
              {renderTree(ep.id, depth + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  const renderSearchResults = () => {
    const query = debouncedSearchQuery.trim().toLowerCase();
    const matched = episodes.filter(ep => {
      const matchesTitle = ep.title.toLowerCase().includes(query);
      if (matchesTitle) return true;
      if (ep.content) {
        const cleanContent = ep.content.replace(/<[^>]*>/g, '').toLowerCase();
        return cleanContent.includes(query);
      }
      return false;
    });

    if (matched.length === 0) {
      return <span className="text-[10px] text-gray-500 py-4 text-center">검색된 문서나 폴더가 없습니다.</span>;
    }

    return matched.map(ep => {
      const isRenaming = renamingId === ep.id;
      return (
        <div
          key={ep.id}
          className={`group relative flex items-center justify-between px-2 py-1.5 rounded-lg cursor-pointer transition-all ${selectedEpisodeId === ep.id && !ep.isFolder
            ? isDark ? 'bg-[#5E6AD2]/15 text-[#7480E2] font-semibold' : 'bg-[#5E6AD2]/10 text-[#5E6AD2] font-semibold'
            : isDark ? 'text-gray-400 hover:bg-white/[0.02] hover:text-white' : 'text-gray-600 hover:bg-black/[0.02] hover:text-black'
            }`}
          onClick={() => {
            if (ep.isFolder) {
              const idsToExpand: string[] = [];
              const visited = new Set<string>();
              let currentId: string | null | undefined = ep.id;
              while (currentId && !visited.has(currentId)) {
                visited.add(currentId);
                idsToExpand.push(currentId);
                const found = episodes.find(item => item.id === currentId);
                currentId = found?.parentId;
              }
              setExpandedFolderIds(prev => Array.from(new Set([...prev, ...idsToExpand])));
              setWritingSearchQuery('');
              setDebouncedSearchQuery('');
            } else {
              setSelectedEpisodeId(ep.id);
            }
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {ep.isFolder ? (
              <Folder className="w-3.5 h-3.5 text-[#5E6AD2]/80" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-gray-500" />
            )}
            {isRenaming ? (
              <input
                type="text"
                value={renamingValue}
                autoFocus
                onClick={e => e.stopPropagation()}
                onFocus={() => {
                  skipNextRenameBlurRef.current = false;
                }}
                onChange={e => setRenamingValue(e.target.value)}
                onKeyDown={e => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    skipNextRenameBlurRef.current = true;
                    handleRenameSave(ep.id);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    skipNextRenameBlurRef.current = true;
                    setRenamingId(null);
                  }
                }}
                onBlur={() => {
                  if (skipNextRenameBlurRef.current) {
                    skipNextRenameBlurRef.current = false;
                    return;
                  }
                  handleRenameSave(ep.id);
                }}
                className={`w-full px-1 py-0.5 rounded text-xs outline-none border ${isDark ? 'bg-[#1E2023] border-white/[0.1] text-white' : 'bg-white border-black/[0.1] text-[#121316]'
                  }`}
              />
            ) : (
              <span className="text-xs truncate">{ep.title}</span>
            )}
          </div>
        </div>
      );
    });
  };

  return (
    <>
      {!isFocusMode && isCompactOverlay && !innerSidebarCollapsed && (
        <div
          onClick={() => setInnerSidebarCollapsed(true)}
          className="absolute inset-0 z-20 bg-black/45 backdrop-blur-[1px]"
        />
      )}

      {!isFocusMode && (
        <div
          className={`flex flex-col shrink-0 transition-all duration-300 border-r ${
            isCompactOverlay
              ? innerSidebarCollapsed
                ? 'w-0 overflow-hidden border-r-0 relative z-10'
                : 'absolute inset-y-0 left-0 z-30 w-60 max-w-[82%] shadow-2xl'
              : innerSidebarCollapsed
              ? 'w-0 overflow-hidden border-r-0 relative z-10'
              : 'w-60 relative z-10'
          } ${isDark ? 'bg-[#111215] border-white/[0.06]' : 'bg-[#FAFAFB] border-black/[0.06]'}`}
        >
          {/* 검색 기능 */}
          <div className="p-4 flex flex-col gap-3 shrink-0">
            <div className="relative">
              <Search className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${isDark ? 'text-gray-500' : 'text-gray-400'}`} />
              <input
                type="text"
                placeholder="문서나 폴더 검색..."
                value={writingSearchQuery}
                onChange={e => setWritingSearchQuery(e.target.value)}
                className={`w-full pl-8 pr-3 py-1.5 rounded-lg text-xs outline-none transition-all ${isDark
                  ? 'bg-white/[0.02] border border-white/[0.04] text-white placeholder-gray-600 focus:border-[#5E6AD2]'
                  : 'bg-black/[0.02] border border-black/[0.04] text-[#121316] placeholder-gray-400 focus:border-[#5E6AD2]'
                  }`}
              />
            </div>
          </div>

          {/* 트리 및 문서 목록 영역 */}
          <div className={`flex-1 overflow-y-auto px-4 py-2 border-t ${isDark ? 'border-white/[0.04]' : 'border-black/[0.04]'}`}>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between py-1 relative">
                <span className={`text-[10px] font-bold tracking-wider ${isDark ? 'text-gray-500' : 'text-gray-400'}`}>문서 목록</span>
                <div className="relative">
                  <button
                    type="button"
                    ref={addButtonRef}
                    onClick={() => {
                      if (!showAddMenu && addButtonRef.current) {
                        const rect = addButtonRef.current.getBoundingClientRect();
                        setAddMenuCoords(
                          computeClampedPopoverPosition(rect, 192, 118, {
                            align: 'right',
                            gap: 4,
                            boundaryRect: containerRef?.current?.getBoundingClientRect() ?? null,
                          })
                        );
                      }
                      setShowAddMenu(!showAddMenu);
                    }}
                    className={`p-1 rounded-md transition-colors ${isDark ? 'hover:bg-white/[0.04] text-gray-400 hover:text-white' : 'hover:bg-black/[0.04] text-gray-600 hover:text-black'
                      }`}
                    title="문서 또는 폴더 추가"
                    aria-label="문서 또는 폴더 추가"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>

                  {showAddMenu &&
                    addMenuCoords &&
                    typeof document !== 'undefined' &&
                    createPortal(
                      <div
                        ref={addMenuPortalRef}
                        style={{
                          top: `${addMenuCoords.top}px`,
                          left: `${addMenuCoords.left}px`,
                        }}
                        className={`fixed z-[9980] w-48 py-1 rounded-lg border shadow-2xl text-xs flex flex-col font-sans ${
                          isDark ? 'bg-[#1E1F22] border-white/[0.08] text-gray-200 shadow-black/80' : 'bg-white border-black/[0.08] text-gray-800 shadow-black/10'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            handleAddNewItem(null, false);
                            setShowAddMenu(false);
                          }}
                          className={`w-full text-left px-3 py-1.5 transition-colors ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                        >
                          새 문서
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            handleAddNewItem(null, true);
                            setShowAddMenu(false);
                          }}
                          className={`w-full text-left px-3 py-1.5 transition-colors ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'}`}
                        >
                          새 폴더
                        </button>
                        <div className={`border-t my-1 ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`} />
                        <button
                          type="button"
                          onClick={() => {
                            setImportTargetParentId(null);
                            setShowLocalImportModal(true);
                            setShowAddMenu(false);
                          }}
                          className={`w-full text-left px-3 py-1.5 transition-colors flex items-center gap-2 ${isDark ? 'hover:bg-white/[0.04] text-gray-200' : 'hover:bg-black/[0.04] text-gray-800'}`}
                        >
                          <FolderUp className="w-3.5 h-3.5 text-[#7480E2] shrink-0" />
                          <span>로컬 가져오기</span>
                        </button>
                      </div>,
                      document.body
                    )}
                </div>
              </div>

              <div className="flex flex-col gap-1">
                {debouncedSearchQuery.trim() ? renderSearchResults() : renderTree(null)}
              </div>
            </div>
          </div>

          <div className={`p-3 border-t flex flex-col gap-1 shrink-0 ${isDark ? 'border-white/[0.04]' : 'border-black/[0.04]'}`}>
            <button
              type="button"
              onClick={() => setShowTrashModal(true)}
              className={`w-full py-2 px-3 rounded-lg text-xs font-semibold flex items-center gap-2.5 transition-colors ${isDark ? 'text-gray-400 hover:bg-white/[0.03] hover:text-white' : 'text-gray-600 hover:bg-black/[0.03] hover:text-[#121316]'
                }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              휴지통 ({trashCount})
            </button>
          </div>
        </div>
      )}

      {!isFocusMode && (
        <button
          type="button"
          aria-label={innerSidebarCollapsed ? "문서 목록 열기" : "문서 목록 닫기"}
          onClick={() => setInnerSidebarCollapsed(!innerSidebarCollapsed)}
          style={
            !innerSidebarCollapsed && isCompactOverlay
              ? { left: 'min(240px, 82%)' }
              : undefined
          }
          className={`absolute top-1/2 -translate-y-1/2 z-30 w-5 h-10 border rounded-r-md flex items-center justify-center transition-all ${
            innerSidebarCollapsed ? 'left-0' : isCompactOverlay ? '' : 'left-60'
          } ${isDark ? 'bg-[#111215] border-white/[0.08] hover:bg-[#1A1B1F] text-gray-500' : 'bg-white border-black/[0.08] hover:bg-[#F3F4F6] text-gray-400'}`}
          title={innerSidebarCollapsed ? "문서 목록 열기" : "문서 목록 닫기"}
        >
          <ChevronRight className={`w-3 h-3 transition-transform ${innerSidebarCollapsed ? '' : 'rotate-180'}`} />
        </button>
      )}
      {showLocalImportModal && (
        <LazyLoadBoundary
          variant="modal"
          label="문서 가져오기"
          isDark={isDark}
          onClose={() => {
            setShowLocalImportModal(false);
            setImportTargetParentId(null);
          }}
        >
          <LocalImportModal
            isDark={isDark}
            isOpen={showLocalImportModal}
            onClose={() => {
              setShowLocalImportModal(false);
              setImportTargetParentId(null);
            }}
            onImport={handleLocalImport}
          />
        </LazyLoadBoundary>
      )}
    </>
  );
}
