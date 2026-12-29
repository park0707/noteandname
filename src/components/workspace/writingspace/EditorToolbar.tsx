import type { Dispatch, SetStateAction, RefObject } from 'react';
import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import type { EditorActiveFormatState } from '../../../hooks/useEditorFormat';
import {
  Undo,
  Redo,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Search,
  Minimize2,
  Maximize2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  Download,
  Indent,
  Outdent,
  GitCommit,
  CheckCircle2,
  ListOrdered,
  UserCheck,
  Sparkles,
  Loader2,
  Save,
  Settings,
  History,
  AlertCircle,
  RotateCcw,
  Trash2,
  FolderArchive,
} from 'lucide-react';
import type { Foreshadowing, Episode } from '../types';
import { getOrderedDocumentList } from '../utils';
import { FONT_CATEGORY_LABELS } from '../../../lib/fonts';
import type { FontOption } from '../../../lib/fonts';
import { useAlertConfirm } from '../../../context/AlertConfirmContext';

// Import modularized components and utils
import { 
  computeClampedPopoverPosition,
  type ClampedPopoverPosition,
} from './editorUtils';
import {
  exportHtmlToDocxBlob,
  exportHtmlToMarkdown,
  exportProjectEpisodesToZipBlob,
  sanitizeExportFileName,
} from './exportDocumentUtils';
import LazyLoadBoundary from '../../LazyLoadBoundary';
import { lazyWithRetry } from '../../../lib/lazyWithRetry';
const PlantForeshadowingModal = lazyWithRetry(() => import('./Modals/PlantForeshadowingModal'));
const ResolveForeshadowingModal = lazyWithRetry(() => import('./Modals/ResolveForeshadowingModal'));
const ForeshadowingListModal = lazyWithRetry(() => import('./Modals/ForeshadowingListModal'));

interface EditorToolbarProps {
  isDark: boolean;
  isFocusMode: boolean;
  setIsFocusMode: (v: boolean) => void;
  execFormat: (command: string, value?: string) => void;
  editorFontSize: number;
  setEditorFontSize: Dispatch<SetStateAction<number>>;
  editorFontFamily: string;
  currentFontFamily: string | 'mixed';
  currentFontSize: number | 'mixed';
  recentFontIds: string[];
  allFonts: FontOption[];
  groupedFonts: Record<string, FontOption[]>;
  handleFontUpload: (file: File) => Promise<void>;
  handleDeleteUploadedFont?: (fontId: string) => Promise<void> | void;
  showFontDropdown: boolean;
  setShowFontDropdown: (show: boolean) => void;
  showStatsDropdown: boolean;
  setShowStatsDropdown: (show: boolean) => void;
  typewriterMode: boolean;
  setTypewriterMode: (v: boolean) => void;
  lineHeight: string;
  setLineHeight: (lh: string) => void;
  showFindReplace: boolean;
  setShowFindReplace: (show: boolean) => void;
  handleCreateSnapshot: () => void;
  handleOpenAutoSaveModal: () => void;
  setShowHistoryModal: (show: boolean) => void;
  historySnapshotsCount: number;
  editorSaveStatus: 'saved' | 'saving' | 'error';
  editorSaveError?: string | null;
  onRetryEpisodeSave?: () => void;
  charCountWithSpaces: number;
  charCountWithoutSpaces: number;
  manuscriptPages?: number;
  targetWordCount: number;
  onTargetWordCountChange?: (nextCount: number) => void;
  progressPercent: number;
  themeStyles: any;
  showColorPicker: boolean;
  setShowColorPicker: (show: boolean) => void;
  colorPickerPos: { top: number; left: number } | null;
  setColorPickerPos: (pos: { top: number; left: number } | null) => void;
  showBgColorPicker: boolean;
  setShowBgColorPicker: (show: boolean) => void;
  bgColorPickerPos: { top: number; left: number } | null;
  setBgColorPickerPos: (pos: { top: number; left: number } | null) => void;
  saveSelection: () => void;
  restoreSelection: () => void;
  foreshadowings?: Foreshadowing[];
  setForeshadowings?: Dispatch<SetStateAction<Foreshadowing[]>>;
  selectedProjectId?: string;
  selectedProjectName?: string;
  activeEpisodeIndex?: number;
  episodes?: Episode[];
  selectedEpisodeId?: string | null;
  characterTooltipEnabled?: boolean;
  setCharacterTooltipEnabled?: (enabled: boolean) => void;
  onTriggerCharacterExtract?: () => void;
  isExtractingCharacters?: boolean;
  containerRef?: RefObject<HTMLElement | null>;
  activeFormats?: EditorActiveFormatState;
  editor?: Editor | null;
}

export default function EditorToolbar(props: EditorToolbarProps) {
  const { showAlert } = useAlertConfirm();
  const {
    isDark,
    isFocusMode,
    setIsFocusMode,
    execFormat,
    editorFontSize,
    foreshadowings,
    setForeshadowings,
    selectedProjectId,
    selectedProjectName,
    activeEpisodeIndex = 1,
    episodes = [],
    selectedEpisodeId = null,
    characterTooltipEnabled = true,
    setCharacterTooltipEnabled,
    onTriggerCharacterExtract,
    isExtractingCharacters = false,
    currentFontFamily,
    currentFontSize,
    recentFontIds,
    allFonts,
    groupedFonts,
    handleFontUpload,
    handleDeleteUploadedFont,
    showFontDropdown,
    setShowFontDropdown,
    showStatsDropdown,
    setShowStatsDropdown,
    typewriterMode,
    setTypewriterMode,
    lineHeight,
    setLineHeight,
    showFindReplace,
    setShowFindReplace,
    handleCreateSnapshot,
    handleOpenAutoSaveModal,
    setShowHistoryModal,
    historySnapshotsCount,
    editorSaveStatus,
    editorSaveError,
    onRetryEpisodeSave,
    charCountWithSpaces,
    charCountWithoutSpaces,
    targetWordCount,
    onTargetWordCountChange,
    progressPercent,
    themeStyles,
    showColorPicker,
    setShowColorPicker,
    colorPickerPos,
    setColorPickerPos,
    showBgColorPicker,
    setShowBgColorPicker,
    bgColorPickerPos,
    setBgColorPickerPos,
    saveSelection,
    restoreSelection: _restoreSelection,
    containerRef,
    activeFormats,
    editor,
  } = props;

  const hoverBgClass = isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]';
  const getToolbarBtnClass = (isActive?: boolean) =>
    isActive
      ? isDark
        ? 'bg-[#5E6AD2]/25 text-[#8E98F5] ring-1 ring-[#5E6AD2]/40'
        : 'bg-[#5E6AD2]/15 text-[#5E6AD2] ring-1 ring-[#5E6AD2]/35'
      : isDark
        ? 'text-gray-400 hover:bg-white/[0.04] hover:text-white'
        : 'text-gray-600 hover:bg-black/[0.04] hover:text-black';

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const statsDropdownRef = useRef<HTMLDivElement>(null);
  const fontDropdownRef = useRef<HTMLDivElement>(null);
  const exportDropdownRef = useRef<HTMLDivElement>(null);
  const snapshotDropdownRef = useRef<HTMLDivElement>(null);
  const foreshadowingDropdownRef = useRef<HTMLDivElement>(null);

  const fontMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const statsMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const exportMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const snapshotMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const foreshadowingMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const colorMenuPortalRef = useRef<HTMLDivElement | null>(null);
  const bgColorMenuPortalRef = useRef<HTMLDivElement | null>(null);

  const [showExportDropdown, setShowExportDropdown] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const isExportingZipRef = useRef(false);
  const episodesRef = useRef<Episode[]>(episodes);
  episodesRef.current = episodes;
  const [showSnapshotDropdown, setShowSnapshotDropdown] = useState(false);
  const [showForeshadowingDropdown, setShowForeshadowingDropdown] = useState(false);
  const [fontDropdownCoords, setFontDropdownCoords] = useState<ClampedPopoverPosition | null>(null);
  const [statsDropdownCoords, setStatsDropdownCoords] = useState<ClampedPopoverPosition | null>(null);
  const [snapshotDropdownCoords, setSnapshotDropdownCoords] = useState<ClampedPopoverPosition | null>(null);
  const [exportDropdownCoords, setExportDropdownCoords] = useState<ClampedPopoverPosition | null>(null);
  const [foreshadowingDropdownCoords, setForeshadowingDropdownCoords] = useState<ClampedPopoverPosition | null>(null);

  const [showPlantModal, setShowPlantModal] = useState(false);
  const [showResolveModal, setShowResolveModal] = useState(false);
  const [showForeshadowingListModal, setShowForeshadowingListModal] = useState(false);

  const primaryToolbarRef = useRef<HTMLDivElement | null>(null);
  const [showPrimaryLeftScroll, setShowPrimaryLeftScroll] = useState(false);
  const [showPrimaryRightScroll, setShowPrimaryRightScroll] = useState(false);

  const secondaryToolbarRef = useRef<HTMLDivElement | null>(null);
  const [showLeftScroll, setShowLeftScroll] = useState(false);
  const [showRightScroll, setShowRightScroll] = useState(false);

  const getBoundaryRect = useCallback((): DOMRect | null => {
    return containerRef?.current ? containerRef.current.getBoundingClientRect() : null;
  }, [containerRef]);

  const handleScrollPrimaryToolbar = (direction: 'left' | 'right') => {
    if (!primaryToolbarRef.current) return;
    primaryToolbarRef.current.scrollBy({
      left: direction === 'left' ? -180 : 180,
      behavior: 'smooth',
    });
  };

  const checkPrimaryToolbarScroll = useCallback(() => {
    if (!primaryToolbarRef.current) return;
    const { scrollLeft, scrollWidth, clientWidth } = primaryToolbarRef.current;
    setShowPrimaryLeftScroll(scrollLeft > 2);
    setShowPrimaryRightScroll(scrollLeft < scrollWidth - clientWidth - 2);
  }, []);

  const handleScrollSecondaryToolbar = (direction: 'left' | 'right') => {
    if (!secondaryToolbarRef.current) return;
    const scrollAmount = 200;
    secondaryToolbarRef.current.scrollBy({
      left: direction === 'left' ? -scrollAmount : scrollAmount,
      behavior: 'smooth'
    });
  };

  const checkSecondaryToolbarScroll = useCallback(() => {
    if (!secondaryToolbarRef.current) return;
    const { scrollLeft, scrollWidth, clientWidth } = secondaryToolbarRef.current;
    setShowLeftScroll(scrollLeft > 2);
    setShowRightScroll(scrollLeft < scrollWidth - clientWidth - 2);
  }, []);

  useEffect(() => {
    const el1 = primaryToolbarRef.current;
    const el2 = secondaryToolbarRef.current;
    checkPrimaryToolbarScroll();
    checkSecondaryToolbarScroll();

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          checkPrimaryToolbarScroll();
          checkSecondaryToolbarScroll();
        })
      : null;

    if (el1) {
      el1.addEventListener('scroll', checkPrimaryToolbarScroll);
      ro?.observe(el1);
    }
    if (el2) {
      el2.addEventListener('scroll', checkSecondaryToolbarScroll);
      ro?.observe(el2);
    }
    window.addEventListener('resize', checkPrimaryToolbarScroll);
    window.addEventListener('resize', checkSecondaryToolbarScroll);

    return () => {
      el1?.removeEventListener('scroll', checkPrimaryToolbarScroll);
      el2?.removeEventListener('scroll', checkSecondaryToolbarScroll);
      ro?.disconnect();
      window.removeEventListener('resize', checkPrimaryToolbarScroll);
      window.removeEventListener('resize', checkSecondaryToolbarScroll);
    };
  }, [isFocusMode, historySnapshotsCount, checkPrimaryToolbarScroll, checkSecondaryToolbarScroll]);

  const orderedDocs = useMemo(() => getOrderedDocumentList(episodes), [episodes]);

  const currentDocIndex = useMemo(() => {
    if (selectedEpisodeId && orderedDocs.length > 0) {
      const idx = orderedDocs.findIndex((d: Episode) => d.id === selectedEpisodeId);
      if (idx >= 0) return idx + 1;
    }
    return activeEpisodeIndex > 0 ? activeEpisodeIndex : 1;
  }, [orderedDocs, selectedEpisodeId, activeEpisodeIndex]);

  const hasDueForeshadowing = useMemo(() => {
    if (!foreshadowings || foreshadowings.length === 0) return false;
    return foreshadowings.some(
      f => !f.isResolved && f.targetChapter !== null && f.targetChapter <= currentDocIndex
    );
  }, [foreshadowings, currentDocIndex]);

  const [fontSizeInput, setFontSizeInput] = useState(
    currentFontSize === 'mixed' ? '' : currentFontSize.toString()
  );
  const isComposingFontSizeRef = useRef(false);
  const skipFontSizeBlurCommitRef = useRef(false);
  const [targetWordCountInput, setTargetWordCountInput] = useState(String(targetWordCount));

  useEffect(() => {
    setFontSizeInput(currentFontSize === 'mixed' ? '' : currentFontSize.toString());
  }, [currentFontSize]);

  useEffect(() => {
    setTargetWordCountInput(String(targetWordCount));
  }, [targetWordCount, showStatsDropdown]);

  const commitTargetWordCountInput = useCallback(
    (raw?: string) => {
      if (!onTargetWordCountChange) return;
      const source = raw !== undefined ? raw : targetWordCountInput;
      const parsed = parseInt(source.replace(/,/g, '').trim(), 10);
      if (!Number.isFinite(parsed)) {
        setTargetWordCountInput(String(targetWordCount));
        return;
      }
      const clamped = Math.min(100000, Math.max(500, parsed));
      setTargetWordCountInput(String(clamped));
      if (clamped !== targetWordCount) {
        onTargetWordCountChange(clamped);
      }
    },
    [onTargetWordCountChange, targetWordCountInput, targetWordCount]
  );

  const closeAllPopovers = useCallback(() => {
    setShowExportDropdown(false);
    setShowStatsDropdown(false);
    setShowFontDropdown(false);
    setShowSnapshotDropdown(false);
    setShowForeshadowingDropdown(false);
    setShowColorPicker(false);
    setShowBgColorPicker(false);
  }, [setShowStatsDropdown, setShowFontDropdown, setShowColorPicker, setShowBgColorPicker]);

  // 모든 드롭다운 외부 클릭 및 스크롤·리사이즈 시 안전 닫힘 처리
  useEffect(() => {
    const anyOpen =
      showExportDropdown ||
      showStatsDropdown ||
      showFontDropdown ||
      showSnapshotDropdown ||
      showForeshadowingDropdown ||
      showColorPicker ||
      showBgColorPicker;
    if (!anyOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        showExportDropdown &&
        !exportDropdownRef.current?.contains(target) &&
        !exportMenuPortalRef.current?.contains(target)
      ) {
        setShowExportDropdown(false);
      }
      if (
        showStatsDropdown &&
        !statsDropdownRef.current?.contains(target) &&
        !statsMenuPortalRef.current?.contains(target)
      ) {
        setShowStatsDropdown(false);
      }
      if (
        showFontDropdown &&
        !fontDropdownRef.current?.contains(target) &&
        !fontMenuPortalRef.current?.contains(target)
      ) {
        setShowFontDropdown(false);
      }
      if (
        showSnapshotDropdown &&
        !snapshotDropdownRef.current?.contains(target) &&
        !snapshotMenuPortalRef.current?.contains(target)
      ) {
        setShowSnapshotDropdown(false);
      }
      if (
        showForeshadowingDropdown &&
        !foreshadowingDropdownRef.current?.contains(target) &&
        !foreshadowingMenuPortalRef.current?.contains(target)
      ) {
        setShowForeshadowingDropdown(false);
      }
    };

    const handleScrollOrResize = (e: Event) => {
      if (
        e.type === 'scroll' &&
        e.target instanceof Node &&
        fontMenuPortalRef.current?.contains(e.target)
      ) {
        return;
      }
      closeAllPopovers();
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [
    showExportDropdown,
    showStatsDropdown,
    showFontDropdown,
    showSnapshotDropdown,
    showForeshadowingDropdown,
    showColorPicker,
    showBgColorPicker,
    setShowFontDropdown,
    setShowStatsDropdown,
    setShowColorPicker,
    setShowBgColorPicker,
    closeAllPopovers,
  ]);

  const handleExportDocument = async (format: 'txt' | 'md' | 'docx') => {
    const scopeRoot: ParentNode = containerRef?.current ?? document;
    const editorCanvas = scopeRoot.querySelector('.novela-editor-content');
    const hasLiveEditor = Boolean(editor && !editor.isDestroyed);
    const htmlContent =
      hasLiveEditor && editor
        ? editor.getHTML()
        : editorCanvas?.innerHTML ?? null;
    if (htmlContent === null) {
      showAlert('에디터 내용을 찾을 수 없습니다.');
      return;
    }
    const titleInput = scopeRoot.querySelector('input[placeholder="제목 없음"]') as HTMLInputElement | null;
    const activeEpTitle = selectedEpisodeId
      ? episodes.find(ep => ep.id === selectedEpisodeId)?.title
      : undefined;
    const docTitle = titleInput?.value?.trim() || activeEpTitle?.trim() || 'Untitled';
    let blob: Blob;
    let extension = '';
    try {
      if (format === 'txt') {
        let txt: string;
        if (hasLiveEditor && editor) {
          txt = editor.getText({ blockSeparator: '\n\n' }).replace(/\u200B/g, '').trim();
        } else {
          txt = htmlContent;
          txt = txt.replace(/<br\s*\/?>/gi, '\n');
          txt = txt.replace(/<\/p>/gi, '\n\n');
          txt = txt.replace(/<\/div>/gi, '\n\n');
          txt = txt.replace(/<[^>]*>/g, '');
          txt = txt
            .replace(/&nbsp;/g, ' ')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#0?39;/g, "'")
            .replace(/\u200B/g, '')
            .trim();
        }
        blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
        extension = 'txt';
      } else if (format === 'md') {
        const fullMd = await exportHtmlToMarkdown(docTitle, htmlContent);
        blob = new Blob([fullMd], { type: 'text/markdown;charset=utf-8' });
        extension = 'md';
      } else {
        blob = await exportHtmlToDocxBlob(docTitle, htmlContent);
        extension = 'docx';
      }
      const objectUrl = URL.createObjectURL(blob);
      const downloadLink = document.createElement('a');
      downloadLink.href = objectUrl;
      downloadLink.download = `${sanitizeExportFileName(docTitle, 'Untitled')}.${extension}`;
      document.body.appendChild(downloadLink);
      downloadLink.click();
      document.body.removeChild(downloadLink);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      console.error('원고 내보내기 실패:', error);
      showAlert('원고 파일 생성 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setShowExportDropdown(false);
    }
  };

  const handleExportProjectZip = async (format: 'txt' | 'md' | 'docx') => {
    if (isExportingZipRef.current) return;
    isExportingZipRef.current = true;
    setShowExportDropdown(false);
    setIsExportingZip(true);

    try {
      // Split View 포함 모든 열려 있는 에디터의 0~200ms 미커밋 입력을 즉시 동기화 후 최신 episodesRef 반영 대기
      const flushDetail = { hadPending: false };
      window.dispatchEvent(
        new CustomEvent('novelflow:flush-editor-sync', { detail: flushDetail })
      );
      if (flushDetail.hadPending) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }

      const latestEpisodes = episodesRef.current;
      const scopeRoot: ParentNode = containerRef?.current ?? document;
      const hasLiveEditor = Boolean(editor && !editor.isDestroyed);
      const titleInput = scopeRoot.querySelector('input[placeholder="제목 없음"]') as HTMLInputElement | null;
      const liveEpisodeOverride =
        selectedEpisodeId && hasLiveEditor && editor
          ? {
              id: selectedEpisodeId,
              title: titleInput?.value?.trim() || undefined,
              html: editor.getHTML(),
            }
          : null;

      const activeItemCount = latestEpisodes.filter(ep => !ep.deletedAt).length;
      if (activeItemCount === 0) {
        showAlert('백업할 활성 회차 원고나 폴더가 없습니다.');
        return;
      }

      const { blob, exportedCount, suggestedFileName } = await exportProjectEpisodesToZipBlob({
        projectName: selectedProjectName,
        episodes: latestEpisodes,
        format,
        liveEpisodeOverride,
      });

      if (exportedCount === 0) {
        showAlert('백업할 활성 회차 원고가 없습니다.');
        return;
      }

      const objectUrl = URL.createObjectURL(blob);
      try {
        const downloadLink = document.createElement('a');
        downloadLink.href = objectUrl;
        const zipBaseName = suggestedFileName.replace(/\.zip$/i, '');
        downloadLink.download = `${sanitizeExportFileName(zipBaseName, 'Novelflow_백업')}.zip`;
        document.body.appendChild(downloadLink);
        downloadLink.click();
        document.body.removeChild(downloadLink);
      } finally {
        setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
      }
    } catch (error) {
      console.error('작품 전체 ZIP 백업 실패:', error);
      showAlert('작품 전체 백업(ZIP) 파일 생성 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      isExportingZipRef.current = false;
      setIsExportingZip(false);
    }
  };

  return (
    <div className="flex flex-col shrink-0 select-none">
      {/* 1. 에디터 툴바 */}
      <div className={`px-3 sm:px-4 py-2 border-b flex items-center justify-between gap-2 shrink-0 min-w-0 ${themeStyles.toolbar}`}>
        <div className="relative flex items-center min-w-0 flex-1">
          {showPrimaryLeftScroll && (
            <button
              type="button"
              aria-label="왼쪽으로 슬라이드"
              onClick={() => handleScrollPrimaryToolbar('left')}
              className={`absolute left-0 z-20 h-full px-1 flex items-center justify-center backdrop-blur-md transition-opacity ${
                isDark ? 'bg-[#161719]/90 text-gray-300 hover:text-white' : 'bg-white/90 text-gray-600 hover:text-black'
              }`}
              title="왼쪽으로 슬라이드"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          )}
          <div
            ref={primaryToolbarRef}
            onScroll={closeAllPopovers}
            onWheel={e => {
              if (primaryToolbarRef.current && e.deltaY !== 0 && !e.shiftKey) {
                primaryToolbarRef.current.scrollLeft += e.deltaY;
              }
            }}
            className={`flex items-center gap-2 overflow-x-auto flex-nowrap min-w-0 flex-1 no-scrollbar ${
              showPrimaryRightScroll ? 'pr-6' : 'pr-2'
            } ${showPrimaryLeftScroll ? 'pl-5' : ''}`}
          >
          {/* 커스텀 폰트 선택 드롭다운 (고정 폭 + 말줄임표로 툴바 좌우 흔들림 차단) */}
          <div className="relative shrink-0 font-sans" ref={fontDropdownRef}>
            {(() => {
              const displayFontLabel =
                currentFontFamily === 'mixed'
                  ? '여러 폰트'
                  : allFonts.find(f => f.family === currentFontFamily)?.label || currentFontFamily;
              return (
                <button
                  type="button"
                  title={displayFontLabel}
                  onClick={() => {
                    if (!showFontDropdown && fontDropdownRef.current) {
                      const rect = fontDropdownRef.current.getBoundingClientRect();
                      setFontDropdownCoords(
                        computeClampedPopoverPosition(rect, 256, 340, {
                          align: 'left',
                          gap: 4,
                          boundaryRect: getBoundaryRect(),
                        })
                      );
                    }
                    setShowFontDropdown(!showFontDropdown);
                  }}
                  onMouseDown={e => e.preventDefault()}
                  className={`w-[136px] px-2.5 py-1.5 rounded border text-xs font-semibold flex items-center justify-between gap-1.5 cursor-pointer transition-colors ${themeStyles.input}`}
                >
                  <span className="truncate text-left flex-1 min-w-0">
                    {displayFontLabel}
                  </span>
                  <ChevronDown className="w-3 h-3 text-gray-500 shrink-0" />
                </button>
              );
            })()}

            {showFontDropdown &&
              fontDropdownCoords &&
              typeof document !== 'undefined' &&
              createPortal(
                <div
                  ref={fontMenuPortalRef}
                  style={{
                    top: `${fontDropdownCoords.top}px`,
                    left: `${fontDropdownCoords.left}px`,
                    maxHeight: `${fontDropdownCoords.maxHeight}px`,
                  }}
                  className={`fixed z-[9980] py-2 w-64 rounded-xl border shadow-2xl flex flex-col overflow-hidden font-sans ${
                    isDark ? 'bg-[#1E1F22] border-white/[0.08] text-gray-200 shadow-black/80' : 'bg-white border-black/[0.08] text-gray-800 shadow-black/10'
                  }`}
                >
                  {/* 폰트 업로드 */}
                  <div className="px-2 pb-1.5 border-b border-gray-500/10 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        fileInputRef.current?.click();
                        setShowFontDropdown(false);
                      }}
                      className="w-full py-1.5 px-3 rounded-lg text-xs font-semibold text-center bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors"
                    >
                      + 폰트 업로드 하기
                    </button>
                    <p className="mt-1 text-[10px] text-center text-gray-500">
                      최대 1.5MB · .woff2 권장
                    </p>
                  </div>

                  {/* 최근 사용 폰트 */}
                  {recentFontIds.length > 0 && (
                    <div className="px-2 py-1.5 border-b border-gray-500/10 shrink-0">
                      <div className="text-[10px] text-gray-500 font-semibold px-2 mb-1">최근에 쓴 폰트</div>
                      <div className="flex flex-col gap-0.5">
                        {recentFontIds.slice(0, 3).map(fontId => {
                          const font = allFonts.find(f => f.id === fontId);
                          if (!font) return null;
                          return (
                            <button
                              key={fontId}
                              type="button"
                              onClick={() => {
                                execFormat('fontName', font.family);
                                setShowFontDropdown(false);
                              }}
                              onMouseDown={e => e.preventDefault()}
                              className={`w-full text-left px-2 py-1.5 rounded-lg text-xs ${hoverBgClass} transition-colors ${
                                currentFontFamily === font.family ? 'text-[#7480E2] font-bold' : ''
                              }`}
                            >
                              {font.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 전체 폰트 목록 */}
                  <div className="flex-1 min-h-0 overflow-y-auto px-2 py-1">
                    {Object.entries(groupedFonts).map(([category, fonts]) => (
                      <div key={category} className="mb-2 last:mb-0">
                        <div className="text-[9px] text-gray-500 font-bold px-2 py-0.5 uppercase tracking-wider">
                          {FONT_CATEGORY_LABELS[category as keyof typeof FONT_CATEGORY_LABELS]}
                        </div>
                        <div className="flex flex-col gap-0.5 mt-0.5">
                          {fonts.map(font => (
                            <div
                              key={font.id}
                              className={`flex items-center gap-1 rounded-lg ${hoverBgClass} transition-colors`}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  execFormat('fontName', font.family);
                                  setShowFontDropdown(false);
                                }}
                                onMouseDown={e => e.preventDefault()}
                                className={`flex-1 min-w-0 text-left px-2 py-1.5 text-xs truncate ${
                                  currentFontFamily === font.family ? 'text-[#7480E2] font-bold' : ''
                                }`}
                              >
                                {font.label}
                              </button>
                              {font.source === 'upload' && handleDeleteUploadedFont && (
                                <button
                                  type="button"
                                  onMouseDown={e => e.preventDefault()}
                                  onClick={e => {
                                    e.stopPropagation();
                                    void handleDeleteUploadedFont(font.id);
                                  }}
                                  title="커스텀 폰트 삭제"
                                  aria-label={`${font.label} 폰트 삭제`}
                                  className={`p-1 mr-1 rounded transition-colors shrink-0 ${
                                    isDark
                                      ? 'text-gray-500 hover:text-red-400 hover:bg-red-500/10'
                                      : 'text-gray-400 hover:text-red-600 hover:bg-red-50'
                                  }`}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>,
                document.body
              )}
          </div>

          <input
            type="file"
            ref={fileInputRef}
            accept=".ttf,.otf,.woff,.woff2"
            className="hidden"
            onChange={e => {
              const file = e.target.files?.[0];
              if (file) handleFontUpload(file);
              e.currentTarget.value = '';
            }}
          />

          <div className={`w-[1px] h-3 shrink-0 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

          {/* 폰트 크기 */}
          <div className="flex items-center gap-1 shrink-0 font-sans">
            <div className={`flex items-center border rounded-lg overflow-hidden ${isDark ? 'border-white/[0.08]' : 'border-black/[0.08]'}`}>
              <input
                type="text"
                inputMode="numeric"
                aria-label="글자 크기"
                value={fontSizeInput}
                onMouseDown={() => saveSelection()}
                onFocus={() => {
                  skipFontSizeBlurCommitRef.current = false;
                }}
                onCompositionStart={() => {
                  isComposingFontSizeRef.current = true;
                }}
                onCompositionEnd={e => {
                  isComposingFontSizeRef.current = false;
                  const digitsOnly = e.currentTarget.value.replace(/\D/g, '');
                  if (digitsOnly === '') {
                    setFontSizeInput('');
                  } else {
                    const val = parseInt(digitsOnly, 10);
                    setFontSizeInput(!Number.isNaN(val) && val > 100 ? '100' : digitsOnly);
                  }
                }}
                onChange={e => {
                  const valStr = e.target.value;
                  if (
                    isComposingFontSizeRef.current ||
                    (e.nativeEvent as InputEvent).isComposing
                  ) {
                    setFontSizeInput(valStr);
                    return;
                  }
                  const digitsOnly = valStr.replace(/\D/g, '');
                  if (digitsOnly === '') {
                    setFontSizeInput('');
                    return;
                  }
                  const val = parseInt(digitsOnly, 10);
                  if (!Number.isNaN(val)) {
                    setFontSizeInput(val > 100 ? '100' : digitsOnly);
                  } else {
                    setFontSizeInput('');
                  }
                }}
                onKeyDown={e => {
                  if (
                    e.nativeEvent.isComposing ||
                    isComposingFontSizeRef.current ||
                    e.keyCode === 229
                  ) {
                    return;
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    skipFontSizeBlurCommitRef.current = true;
                    setFontSizeInput(
                      currentFontSize === 'mixed' ? '' : currentFontSize.toString()
                    );
                    e.currentTarget.blur();
                  }
                }}
                onBlur={e => {
                  isComposingFontSizeRef.current = false;
                  if (skipFontSizeBlurCommitRef.current) {
                    skipFontSizeBlurCommitRef.current = false;
                    return;
                  }
                  const digitsOnly = e.currentTarget.value.replace(/\D/g, '');
                  const val = digitsOnly !== '' ? parseInt(digitsOnly, 10) : NaN;
                  if (!Number.isNaN(val) && val > 0 && val <= 100) {
                    const normalized = Math.min(100, val).toString();
                    setFontSizeInput(normalized);
                    execFormat('fontSize', normalized);
                  } else if (currentFontSize === 'mixed') {
                    setFontSizeInput('');
                  } else {
                    setFontSizeInput(currentFontSize.toString());
                  }
                }}
                className={`w-11 py-1 px-1.5 text-center text-xs font-bold tabular-nums bg-transparent outline-none border-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${isDark ? 'text-white' : 'text-black'}`}
              />
              <div className={`flex flex-col border-l shrink-0 ${isDark ? 'border-white/[0.08]' : 'border-black/[0.08]'}`}>
                <button
                  type="button"
                  aria-label="글자 크기 키우기"
                  title="글자 크기 키우기"
                  onClick={() => {
                    const baseSize = currentFontSize === 'mixed' ? editorFontSize : currentFontSize;
                    const nextSize = Math.min(100, baseSize + 1);
                    execFormat('fontSize', nextSize.toString());
                  }}
                  onMouseDown={e => e.preventDefault()}
                  className={`p-0.5 border-b text-gray-500 shrink-0 ${
                    isDark
                      ? 'border-white/[0.08] hover:bg-white/[0.04] hover:text-white'
                      : 'border-black/[0.08] hover:bg-black/[0.04] hover:text-black'
                  }`}
                >
                  <ChevronUp className="w-2.5 h-2.5" />
                </button>
                <button
                  type="button"
                  aria-label="글자 크기 줄이기"
                  title="글자 크기 줄이기"
                  onClick={() => {
                    const baseSize = currentFontSize === 'mixed' ? editorFontSize : currentFontSize;
                    const nextSize = Math.max(1, baseSize - 1);
                    execFormat('fontSize', nextSize.toString());
                  }}
                  onMouseDown={e => e.preventDefault()}
                  className={`p-0.5 text-gray-500 shrink-0 ${
                    isDark
                      ? 'hover:bg-white/[0.04] hover:text-white'
                      : 'hover:bg-black/[0.04] hover:text-black'
                  }`}
                >
                  <ChevronDown className="w-2.5 h-2.5" />
                </button>
              </div>
            </div>
          </div>

          <div className={`w-[1px] h-3 shrink-0 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

          {/* 서식 스타일 그룹 */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              aria-label="굵게"
              aria-pressed={Boolean(activeFormats?.isBold)}
              onClick={() => execFormat('bold')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded font-bold shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.isBold)}`}
              title="굵게 (Ctrl+B)"
            >
              <Bold className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="기울임"
              aria-pressed={Boolean(activeFormats?.isItalic)}
              onClick={() => execFormat('italic')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded italic shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.isItalic)}`}
              title="기울임 (Ctrl+I)"
            >
              <Italic className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="밑줄"
              aria-pressed={Boolean(activeFormats?.isUnderline)}
              onClick={() => execFormat('underline')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded underline shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.isUnderline)}`}
              title="밑줄 (Ctrl+U)"
            >
              <Underline className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="취소선"
              aria-pressed={Boolean(activeFormats?.isStrike)}
              onClick={() => execFormat('strikeThrough')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded line-through shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.isStrike)}`}
              title="취소선"
            >
              <Strikethrough className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className={`w-[1px] h-3 shrink-0 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

          {/* 정렬 그룹 */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              aria-label="왼쪽 정렬"
              aria-pressed={activeFormats?.textAlign === 'left'}
              onClick={() => execFormat('justifyLeft')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.textAlign === 'left')}`}
              title="왼쪽 정렬"
            >
              <AlignLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="가운데 정렬"
              aria-pressed={activeFormats?.textAlign === 'center'}
              onClick={() => execFormat('justifyCenter')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.textAlign === 'center')}`}
              title="가운데 정렬 (웹소설 시/편지용)"
            >
              <AlignCenter className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="오른쪽 정렬"
              aria-pressed={activeFormats?.textAlign === 'right'}
              onClick={() => execFormat('justifyRight')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.textAlign === 'right')}`}
              title="오른쪽 정렬"
            >
              <AlignRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="양쪽 정렬"
              aria-pressed={activeFormats?.textAlign === 'justify'}
              onClick={() => execFormat('justifyFull')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded shrink-0 transition-colors ${getToolbarBtnClass(activeFormats?.textAlign === 'justify')}`}
              title="양쪽 정렬"
            >
              <AlignJustify className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className={`w-[1px] h-3 shrink-0 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

          {/* 들여쓰기/내어쓰기 그룹 */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              aria-label="들여쓰기"
              disabled={activeFormats ? !activeFormats.canIndent : false}
              onClick={() => execFormat('indent')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded shrink-0 transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${getToolbarBtnClass(false)}`}
              title="들여쓰기 적용"
            >
              <Indent className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="내어쓰기"
              disabled={activeFormats ? !activeFormats.canOutdent : false}
              onClick={() => execFormat('outdent')}
              onMouseDown={e => e.preventDefault()}
              className={`p-1.5 rounded shrink-0 transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${getToolbarBtnClass(false)}`}
              title="내어쓰기 적용"
            >
              <Outdent className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className={`w-[1px] h-3 shrink-0 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

          {/* 색상 및 서식 제거 그룹 */}
          <div className="flex items-center gap-1 shrink-0">
            {/* 글자 색상 */}
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="글자 색상"
                aria-pressed={Boolean(activeFormats?.currentColor)}
                onMouseDown={e => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  if (showColorPicker) {
                    setShowColorPicker(false);
                  } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const clamped = computeClampedPopoverPosition(rect, 204, 48, {
                      align: 'left',
                      gap: 6,
                      boundaryRect: getBoundaryRect(),
                    });
                    setColorPickerPos({ top: clamped.top, left: clamped.left });
                    setShowColorPicker(true);
                    setShowBgColorPicker(false);
                  }
                }}
                className={`p-1.5 rounded flex items-center font-bold text-xs transition-colors ${getToolbarBtnClass(Boolean(activeFormats?.currentColor))}`}
                title="글자 색상"
              >
                <span
                  className="leading-none border-b-2 pb-[1px]"
                  style={{ borderBottomColor: activeFormats?.currentColor || 'transparent' }}
                >
                  A
                </span>
                <ChevronDown className="w-2.5 h-2.5 ml-0.5" />
              </button>
              {showColorPicker &&
                colorPickerPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={colorMenuPortalRef}
                    onMouseDown={e => e.preventDefault()}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      position: 'fixed',
                      top: `${colorPickerPos.top}px`,
                      left: `${colorPickerPos.left}px`,
                    }}
                    className={`z-[9980] p-2 rounded-lg border shadow-xl flex items-center gap-1 ${isDark ? 'bg-[#1E1F22] border-white/[0.06]' : 'bg-white border-black/[0.06]'}`}
                  >
                    <button
                      type="button"
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => {
                        execFormat('foreColor', 'inherit');
                        setShowColorPicker(false);
                      }}
                      title="기본 색상 초기화"
                      aria-label="기본 색상 초기화"
                      className={`w-4 h-4 rounded-full cursor-pointer hover:scale-110 transition-transform border flex items-center justify-center shrink-0 ${
                        isDark
                          ? 'border-white/25 text-gray-300 hover:bg-white/10'
                          : 'border-black/25 text-gray-600 hover:bg-black/5'
                      }`}
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                    </button>
                    {[
                      { color: '#EDEDEF', label: '밝은 회색' },
                      { color: '#EF4444', label: '빨간색' },
                      { color: '#F97316', label: '주황색' },
                      { color: '#FACC15', label: '노란색' },
                      { color: '#22C55E', label: '초록색' },
                      { color: '#3B82F6', label: '파란색' },
                      { color: '#A855F7', label: '보라색' },
                      { color: '#121316', label: '검정색' },
                    ].map(({ color, label }) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={`글자 색상: ${label}`}
                        title={label}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => { execFormat('foreColor', color); setShowColorPicker(false); }}
                        className="w-4 h-4 rounded-full cursor-pointer hover:scale-110 transition-transform border border-black/20"
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>,
                  document.body
                )}
            </div>

            {/* 형광펜 효과 */}
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="형광펜 효과"
                aria-pressed={Boolean(activeFormats?.currentBgColor)}
                onMouseDown={e => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  if (showBgColorPicker) {
                    setShowBgColorPicker(false);
                  } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const clamped = computeClampedPopoverPosition(rect, 184, 48, {
                      align: 'left',
                      gap: 6,
                      boundaryRect: getBoundaryRect(),
                    });
                    setBgColorPickerPos({ top: clamped.top, left: clamped.left });
                    setShowBgColorPicker(true);
                    setShowColorPicker(false);
                  }
                }}
                className={`p-1.5 rounded flex items-center text-xs transition-colors ${getToolbarBtnClass(Boolean(activeFormats?.currentBgColor))}`}
                title="형광펜 효과"
              >
                <span className="bg-yellow-500 text-black px-0.5 rounded text-[10px]">ab</span>
                <ChevronDown className="w-2.5 h-2.5 ml-0.5" />
              </button>
              {showBgColorPicker &&
                bgColorPickerPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={bgColorMenuPortalRef}
                    onMouseDown={e => e.preventDefault()}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      position: 'fixed',
                      top: `${bgColorPickerPos.top}px`,
                      left: `${bgColorPickerPos.left}px`,
                    }}
                    className={`z-[9980] p-2 rounded-lg border shadow-xl flex gap-1 ${isDark ? 'bg-[#1E1F22] border-white/[0.06]' : 'bg-white border-black/[0.06]'}`}
                  >
                    {[
                      { color: 'transparent', label: '형광펜 지우기', title: '지우기' },
                      { color: '#3F3F46', label: '형광펜 색상: 진한 회색', title: '진한 회색' },
                      { color: '#FCA5A5', label: '형광펜 색상: 연한 빨강', title: '연한 빨강' },
                      { color: '#FED7AA', label: '형광펜 색상: 연한 주황', title: '연한 주황' },
                      { color: '#FEF08A', label: '형광펜 색상: 연한 노랑', title: '연한 노랑' },
                      { color: '#86EFAC', label: '형광펜 색상: 연한 초록', title: '연한 초록' },
                      { color: '#93C5FD', label: '형광펜 색상: 연한 파랑', title: '연한 파랑' },
                      { color: '#C084FC', label: '형광펜 색상: 연한 보라', title: '연한 보라' },
                    ].map(({ color, label, title }) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={label}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => { execFormat('hiliteColor', color); setShowBgColorPicker(false); }}
                        className="w-4 h-4 rounded-full cursor-pointer hover:scale-110 transition-transform border border-black/20"
                        style={{ backgroundColor: color }}
                        title={title}
                      />
                    ))}
                  </div>,
                  document.body
                )}
            </div>

            <button
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => execFormat('removeFormat')}
              className={`px-1.5 py-1 rounded text-[10px] font-bold border transition-colors shrink-0 whitespace-nowrap ${isDark ? 'border-white/[0.08] hover:bg-white/[0.04] text-gray-400 hover:text-white' : 'border-black/[0.08] hover:bg-black/[0.04] text-gray-600 hover:text-black'}`}
              title="강조 서식 지우기 (굵게·기울임·밑줄·취소선·색상 제거, 글꼴·크기 유지)"
            >
              서식지우기
            </button>
          </div>
          </div>
          {showPrimaryRightScroll && (
            <button
              type="button"
              aria-label="오른쪽으로 슬라이드"
              onClick={() => handleScrollPrimaryToolbar('right')}
              className={`absolute right-0 z-20 h-full px-1 flex items-center justify-center backdrop-blur-md transition-opacity ${
                isDark ? 'bg-[#161719]/90 text-gray-300 hover:text-white' : 'bg-white/90 text-gray-600 hover:text-black'
              }`}
              title="오른쪽으로 슬라이드"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 pl-1">
          {editorSaveStatus === 'error' ? (
            <button
              type="button"
              onClick={() => onRetryEpisodeSave?.()}
              title={editorSaveError || '서버 저장에 실패했습니다. 클릭하여 다시 시도하세요.'}
              className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/15 border border-red-500/40 text-red-400 hover:bg-red-500/25 text-[11px] font-medium shrink-0 transition-colors"
            >
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span>저장 실패 · 재시도</span>
            </button>
          ) : (
            <div
              className={`w-2 h-2 rounded-full shrink-0 transition-colors ${editorSaveStatus === 'saved' ? 'bg-green-500' : 'bg-orange-500 animate-pulse'}`}
              title={editorSaveStatus === 'saved' ? '저장 완료' : '저장 중...'}
            />
          )}
          <button
            type="button"
            aria-label="찾기 및 바꾸기"
            onClick={() => {
              setShowFindReplace(!showFindReplace);
            }}
            title="찾기 및 바꾸기 (Ctrl+F)"
            className={`p-1.5 rounded-lg border transition-all duration-150 ${
              showFindReplace
                ? 'bg-[#5E6AD2] text-white border-[#5E6AD2]'
                : isDark
                  ? 'border-white/[0.08] text-gray-400 hover:bg-white/[0.04]'
                  : 'border-black/[0.08] text-gray-600 hover:bg-black/[0.04]'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            aria-label={isFocusMode ? "집중 모드 종료" : "집중 모드 시작"}
            onClick={() => setIsFocusMode(!isFocusMode)}
            title={isFocusMode ? "집중 모드 종료" : "집중 모드 시작"}
            className={`p-1.5 rounded-lg border transition-all duration-150 ${isFocusMode
              ? 'bg-[#5E6AD2] text-white border-[#5E6AD2]'
              : isDark
                ? 'border-white/[0.08] text-gray-400 hover:bg-white/[0.04]'
                : 'border-black/[0.08] text-gray-600 hover:bg-black/[0.04]'
              }`}
          >
            {isFocusMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          <div className="relative shrink-0" ref={statsDropdownRef}>
            <button
              type="button"
              aria-label="자수 통계 및 목표 글자수"
              onClick={() => {
                if (!showStatsDropdown && statsDropdownRef.current) {
                  const rect = statsDropdownRef.current.getBoundingClientRect();
                  setStatsDropdownCoords(
                    computeClampedPopoverPosition(rect, 256, onTargetWordCountChange ? 304 : 210, {
                      align: 'right',
                      gap: 6,
                      boundaryRect: getBoundaryRect(),
                    })
                  );
                }
                setShowStatsDropdown(!showStatsDropdown);
              }}
              className={`px-2.5 py-1 rounded text-xs font-semibold border flex items-center gap-1 whitespace-nowrap transition-all ${isDark
                ? 'bg-[#1F2023] border-white/[0.08] text-gray-300 hover:text-white'
                : 'bg-[#F3F4F6] border-black/[0.08] text-gray-700 hover:text-black'
                }`}
            >
              {charCountWithSpaces.toLocaleString()}자
              <ChevronDown className="w-3 h-3 shrink-0" />
            </button>

            {showStatsDropdown &&
              statsDropdownCoords &&
              typeof document !== 'undefined' &&
              createPortal(
                <div
                  ref={statsMenuPortalRef}
                  style={{
                    top: `${statsDropdownCoords.top}px`,
                    left: `${statsDropdownCoords.left}px`,
                  }}
                  className={`fixed z-[9980] p-4 rounded-xl border shadow-2xl w-64 flex flex-col gap-3 font-sans ${isDark ? 'bg-[#1E1F22] border-white/[0.08] text-gray-200 shadow-black/80' : 'bg-white border-black/[0.08] text-gray-800 shadow-black/10'}`}
                >
                  <h4 className="text-xs font-bold border-b border-gray-500/15 pb-1.5">
                    상세 자수 통계
                  </h4>

                  <div className="flex flex-col gap-1.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-gray-500">공백 포함 글자수</span>
                      <span className="font-bold">{charCountWithSpaces.toLocaleString()}자</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-500">공백 제외 글자수</span>
                      <span className="font-bold">{charCountWithoutSpaces.toLocaleString()}자</span>
                    </div>

                    <div className="border-t border-gray-500/15 pt-2 mt-1">
                      <div className="flex justify-between mb-1">
                        <span className="text-gray-500 font-medium">목표 달성도 ({targetWordCount.toLocaleString()}자)</span>
                        <span className="text-[#5E6AD2] font-bold">{progressPercent}%</span>
                      </div>
                      <div className={`w-full h-1.5 rounded-full overflow-hidden ${isDark ? 'bg-white/[0.06]' : 'bg-black/[0.06]'}`}>
                        <div className="h-full bg-[#5E6AD2] rounded-full" style={{ width: `${progressPercent}%` }} />
                      </div>
                    </div>

                    {onTargetWordCountChange && (
                      <div className="border-t border-gray-500/15 pt-2.5 mt-1 flex flex-col gap-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-gray-500">목표 글자수 수정</span>
                          <span className="text-[10px] text-gray-500">500 ~ 100,000자</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={500}
                            max={100000}
                            step={500}
                            aria-label="목표 글자수"
                            value={targetWordCountInput}
                            onChange={e => setTargetWordCountInput(e.target.value)}
                            onKeyDown={e => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitTargetWordCountInput();
                              }
                            }}
                            onBlur={() => commitTargetWordCountInput()}
                            className={`flex-1 min-w-0 px-2 py-1 rounded-lg text-xs font-semibold tabular-nums border outline-none ${
                              isDark
                                ? 'bg-[#161719] border-white/[0.1] text-white focus:border-[#5E6AD2]'
                                : 'bg-[#F8F8FA] border-black/[0.1] text-[#121316] focus:border-[#5E6AD2]'
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => commitTargetWordCountInput()}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors shrink-0 cursor-pointer"
                          >
                            적용
                          </button>
                        </div>
                        <div className="flex items-center gap-1">
                          {[3000, 5000, 10000].map(preset => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => commitTargetWordCountInput(String(preset))}
                              className={`flex-1 py-1 rounded-md text-[10px] font-semibold border transition-colors cursor-pointer ${
                                targetWordCount === preset
                                  ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                                  : isDark
                                    ? 'border-white/[0.08] text-gray-400 hover:bg-white/[0.05] hover:text-white'
                                    : 'border-black/[0.08] text-gray-600 hover:bg-black/[0.04] hover:text-black'
                              }`}
                            >
                              {preset.toLocaleString()}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>,
                document.body
              )}
          </div>
        </div>
      </div>

      {/* 2. 보조 설정 바 */}
      {!isFocusMode && (
        <div className={`relative flex items-center border-b shrink-0 ${themeStyles.toolbar}`}>
          {/* 좌측 슬라이드 이동 버튼 */}
          {showLeftScroll && (
            <button
              type="button"
              aria-label="왼쪽으로 슬라이드"
              onClick={() => handleScrollSecondaryToolbar('left')}
              className={`absolute left-0 z-20 h-full px-1 flex items-center justify-center backdrop-blur-md transition-opacity ${
                isDark ? 'bg-[#161719]/90 text-gray-300 hover:text-white' : 'bg-white/90 text-gray-600 hover:text-black'
              }`}
              title="왼쪽으로 슬라이드"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )}

          {/* 슬라이드 가능한 보조 설정 영역 */}
          <div
            ref={secondaryToolbarRef}
            onScroll={closeAllPopovers}
            onWheel={(e) => {
              if (secondaryToolbarRef.current && e.deltaY !== 0 && !e.shiftKey) {
                secondaryToolbarRef.current.scrollLeft += e.deltaY;
              }
            }}
            className={`py-2 flex items-center justify-between gap-4 text-xs overflow-x-auto flex-nowrap min-w-0 w-full no-scrollbar select-none ${
              showLeftScroll ? 'pl-7' : 'pl-4'
            } ${showRightScroll ? 'pr-7' : 'pr-4'}`}
          >
            {/* 특수 편집 도구 */}
            <div className="flex items-center gap-2 shrink-0">
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-label="실행 취소"
                  disabled={activeFormats ? !activeFormats.canUndo : false}
                  onClick={() => execFormat('undo')}
                  onMouseDown={e => e.preventDefault()}
                  className={`p-1.5 rounded transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${getToolbarBtnClass(false)}`}
                  title="실행 취소 (Ctrl+Z)"
                >
                  <Undo className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="다시 실행"
                  disabled={activeFormats ? !activeFormats.canRedo : false}
                  onClick={() => execFormat('redo')}
                  onMouseDown={e => e.preventDefault()}
                  className={`p-1.5 rounded transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${getToolbarBtnClass(false)}`}
                  title="다시 실행 (Ctrl+Y)"
                >
                  <Redo className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className={`w-[1px] h-3 shrink-0 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

              <div className="relative flex items-center shrink-0" ref={exportDropdownRef}>
                <button
                  type="button"
                  disabled={isExportingZip}
                  onClick={() => {
                    if (!showExportDropdown && exportDropdownRef.current) {
                      const rect = exportDropdownRef.current.getBoundingClientRect();
                      setExportDropdownCoords(
                        computeClampedPopoverPosition(rect, 236, 212, {
                          align: 'left',
                          gap: 4,
                          boundaryRect: getBoundaryRect(),
                        })
                      );
                    }
                    setShowExportDropdown(!showExportDropdown);
                  }}
                  className={`p-1.5 rounded shrink-0 whitespace-nowrap transition-colors disabled:opacity-50 ${getToolbarBtnClass(false)} flex items-center gap-1`}
                  title="원고 내보내기 및 작품 전체 백업"
                >
                  {isExportingZip ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span className="text-[10px] font-semibold">
                    {isExportingZip ? '백업 중...' : '내보내기'}
                  </span>
                </button>

                {showExportDropdown &&
                  exportDropdownCoords &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      ref={exportMenuPortalRef}
                      style={{
                        top: `${exportDropdownCoords.top}px`,
                        left: `${exportDropdownCoords.left}px`,
                      }}
                      className={`fixed z-[9980] w-[236px] py-1.5 rounded-xl border shadow-xl text-xs flex flex-col backdrop-blur-md font-sans ${
                        isDark ? 'bg-[#1E1F22]/95 border-white/[0.08] text-gray-200 shadow-black/80' : 'bg-white/95 border-black/[0.08] text-gray-800 shadow-black/10'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setShowExportDropdown(false);
                          handleExportDocument('txt');
                        }}
                        className={`w-full text-left px-3.5 py-2 transition-colors ${
                          isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'
                        }`}
                      >
                        TXT 파일
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowExportDropdown(false);
                          handleExportDocument('md');
                        }}
                        className={`w-full text-left px-3.5 py-2 transition-colors ${
                          isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'
                        }`}
                      >
                        Markdown
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowExportDropdown(false);
                          handleExportDocument('docx');
                        }}
                        className={`w-full text-left px-3.5 py-2 transition-colors ${
                          isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-black/[0.04]'
                        }`}
                      >
                        MS Word
                      </button>

                      <div
                        className={`my-1 border-t ${
                          isDark ? 'border-white/[0.08]' : 'border-black/[0.08]'
                        }`}
                      />

                      <div className="px-2.5 py-1.5 flex flex-col gap-1.5">
                        <div
                          className={`flex items-center gap-1.5 text-[11px] font-semibold ${
                            isDark ? 'text-[#A5AEFF]' : 'text-[#4F5BC0]'
                          }`}
                        >
                          <FolderArchive className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">작품 전체 일괄 백업 (ZIP)</span>
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          <button
                            type="button"
                            disabled={isExportingZip}
                            onClick={() => {
                              void handleExportProjectZip('txt');
                            }}
                            title="현재 작품의 모든 활성 회차를 폴더 구조대로 TXT(.txt) ZIP 일괄 백업"
                            aria-label="작품 전체 일괄 백업 (ZIP, TXT)"
                            className={`py-1 rounded-md text-[10px] font-bold border transition-colors disabled:opacity-50 cursor-pointer ${
                              isDark
                                ? 'border-white/[0.12] text-gray-200 hover:bg-[#5E6AD2]/20 hover:border-[#5E6AD2]/50 hover:text-white'
                                : 'border-black/[0.12] text-gray-700 hover:bg-[#5E6AD2]/10 hover:border-[#5E6AD2]/40 hover:text-[#4F5BC0]'
                            }`}
                          >
                            TXT
                          </button>
                          <button
                            type="button"
                            disabled={isExportingZip}
                            onClick={() => {
                              void handleExportProjectZip('md');
                            }}
                            title="현재 작품의 모든 활성 회차를 폴더 구조대로 Markdown(.md) ZIP 일괄 백업"
                            aria-label="작품 전체 일괄 백업 (ZIP, Markdown)"
                            className={`py-1 rounded-md text-[10px] font-bold border transition-colors disabled:opacity-50 cursor-pointer ${
                              isDark
                                ? 'border-white/[0.12] text-gray-200 hover:bg-[#5E6AD2]/20 hover:border-[#5E6AD2]/50 hover:text-white'
                                : 'border-black/[0.12] text-gray-700 hover:bg-[#5E6AD2]/10 hover:border-[#5E6AD2]/40 hover:text-[#4F5BC0]'
                            }`}
                          >
                            MD
                          </button>
                          <button
                            type="button"
                            disabled={isExportingZip}
                            onClick={() => {
                              void handleExportProjectZip('docx');
                            }}
                            title="현재 작품의 모든 활성 회차를 폴더 구조대로 MS Word(.docx) ZIP 일괄 백업"
                            aria-label="작품 전체 일괄 백업 (ZIP, MS Word)"
                            className={`py-1 rounded-md text-[10px] font-bold border transition-colors disabled:opacity-50 cursor-pointer ${
                              isDark
                                ? 'border-white/[0.12] text-gray-200 hover:bg-[#5E6AD2]/20 hover:border-[#5E6AD2]/50 hover:text-white'
                                : 'border-black/[0.12] text-gray-700 hover:bg-[#5E6AD2]/10 hover:border-[#5E6AD2]/40 hover:text-[#4F5BC0]'
                            }`}
                          >
                            DOCX
                          </button>
                        </div>
                      </div>
                    </div>,
                    document.body
                  )}
              </div>

              {/* 복선 관리 드롭다운 */}
              <div className="relative flex items-center shrink-0" ref={foreshadowingDropdownRef}>
                <button
                  type="button"
                  onClick={() => {
                    if (!showForeshadowingDropdown && foreshadowingDropdownRef.current) {
                      const rect = foreshadowingDropdownRef.current.getBoundingClientRect();
                      setForeshadowingDropdownCoords(
                        computeClampedPopoverPosition(rect, 144, 132, {
                          align: 'left',
                          gap: 4,
                          boundaryRect: getBoundaryRect(),
                        })
                      );
                    }
                    setShowForeshadowingDropdown(!showForeshadowingDropdown);
                  }}
                  className={`p-1.5 rounded shrink-0 whitespace-nowrap ${getToolbarBtnClass(false)} flex items-center gap-1.5 transition-colors relative`}
                  title={hasDueForeshadowing ? "회수 시점이 도달한 복선이 있습니다! 클릭하여 복선 회수" : "복선 관리 (설치 및 회수)"}
                >
                  <div className="relative flex items-center">
                    <GitCommit className="w-3.5 h-3.5 text-[#7480E2]" />
                    {hasDueForeshadowing && (
                      <span className="absolute -top-1 -right-1 flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] font-semibold">복선 관리</span>
                  <ChevronDown className="w-2.5 h-2.5 opacity-60" />
                </button>

                {showForeshadowingDropdown &&
                  foreshadowingDropdownCoords &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      ref={foreshadowingMenuPortalRef}
                      style={{
                        top: `${foreshadowingDropdownCoords.top}px`,
                        left: `${foreshadowingDropdownCoords.left}px`,
                      }}
                      className={`fixed z-[9980] w-36 py-1 rounded-xl border shadow-xl text-xs flex flex-col gap-0.5 backdrop-blur-md font-sans ${
                        isDark ? 'bg-[#1E1F22]/95 border-white/[0.08] text-gray-200 shadow-black/80' : 'bg-white/95 border-black/[0.08] text-gray-800 shadow-black/10'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setShowForeshadowingDropdown(false);
                          setShowPlantModal(true);
                        }}
                        className={`w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold ${hoverBgClass} transition-colors h-8 flex items-center gap-2 leading-normal ${
                          isDark ? 'text-gray-200' : 'text-gray-800'
                        }`}
                      >
                        <GitCommit className="w-3.5 h-3.5 text-[#7480E2]" />
                        <span>복선 설치</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowForeshadowingDropdown(false);
                          setShowResolveModal(true);
                        }}
                        className={`w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold ${hoverBgClass} transition-colors h-8 flex items-center gap-2 leading-normal ${
                          isDark ? 'text-gray-200' : 'text-gray-800'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>복선 회수</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowForeshadowingDropdown(false);
                          setShowForeshadowingListModal(true);
                        }}
                        className={`w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold ${hoverBgClass} transition-colors h-8 flex items-center gap-2 leading-normal ${
                          isDark ? 'text-gray-200' : 'text-gray-800'
                        }`}
                      >
                        <ListOrdered className="w-3.5 h-3.5 text-[#7480E2]" />
                        <span>복선 목록</span>
                      </button>
                    </div>,
                    document.body
                  )}
              </div>

              {/* 에디터 본문 아카이브 설정 인라인 툴팁 토글 */}
              {setCharacterTooltipEnabled && (
                <button
                  type="button"
                  onClick={() => setCharacterTooltipEnabled(!characterTooltipEnabled)}
                  title={
                    characterTooltipEnabled
                      ? '본문 아카이브 설정(인물·장소·스킬·아이템) 인라인 호버 툴팁 켜짐 (클릭하여 끄기)'
                      : '본문 아카이브 설정(인물·장소·스킬·아이템) 인라인 호버 툴팁 꺼짐 (클릭하여 켜기)'
                  }
                  className={`px-2 py-1 rounded shrink-0 flex items-center gap-1.5 transition-colors border ${
                    characterTooltipEnabled
                      ? isDark
                        ? 'bg-[#5E6AD2]/15 border-[#5E6AD2]/35 text-[#7480E2]'
                        : 'bg-[#5E6AD2]/10 border-[#5E6AD2]/30 text-[#5E6AD2]'
                      : isDark
                      ? 'border-transparent text-gray-400 hover:bg-white/[0.04] hover:text-white'
                      : 'border-transparent text-gray-600 hover:bg-black/[0.04] hover:text-black'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span className="text-[10px] font-semibold">설정 툴팁</span>
                </button>
              )}

              {/* 회차 탈고 시 수동 1회 트리거 AI 아카이브 설정·서사 변화 감지 */}
              {onTriggerCharacterExtract && (
                <button
                  type="button"
                  disabled={isExtractingCharacters}
                  onClick={onTriggerCharacterExtract}
                  title="현재 회차 원고에서 등록된 인물·장소·스킬·아이템의 핵심 서사 변화를 감지합니다 (동일 원고 캐시 지원)"
                  className={`px-2 py-1 rounded shrink-0 flex items-center gap-1.5 transition-colors border disabled:opacity-50 ${
                    isDark
                      ? 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20'
                      : 'border-indigo-500/25 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                  }`}
                >
                  {isExtractingCharacters ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span className="text-[10px] font-semibold">설정 변화 감지</span>
                </button>
              )}
            </div>

            {/* 줄간격, 타이프라이터, 스냅샷, 이력 */}
            <div className="flex items-center gap-3 shrink-0">
              <div className="flex items-center gap-1.5">
                <span className="text-gray-500 font-medium">줄간격</span>
                <select
                  value={lineHeight}
                  onChange={e => setLineHeight(e.target.value)}
                  className={`px-2 py-0.5 rounded text-[10px] border outline-none cursor-pointer ${themeStyles.input}`}
                >
                  <option value="1.2">1.2</option>
                  <option value="1.5">1.5</option>
                  <option value="1.8">1.8 (표준)</option>
                  <option value="2.0">2.0</option>
                  <option value="2.5">2.5</option>
                </select>
              </div>

              <div className={`w-[1px] h-3 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

              <label
                className="flex items-center gap-1.5 cursor-pointer"
                onMouseDown={e => e.preventDefault()}
              >
                <input
                  type="checkbox"
                  checked={typewriterMode}
                  onMouseDown={e => e.preventDefault()}
                  onChange={e => setTypewriterMode(e.target.checked)}
                  className="rounded border-gray-300 text-[#5E6AD2] focus:ring-[#5E6AD2] w-3.5 h-3.5"
                />
                <span className="text-[10px] text-gray-500 font-semibold">타이프라이터 모드</span>
              </label>

              <div className={`w-[1px] h-3 ${isDark ? 'bg-white/[0.08]' : 'bg-black/[0.08]'}`} />

              <div className="relative shrink-0" ref={snapshotDropdownRef}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!showSnapshotDropdown && snapshotDropdownRef.current) {
                      const rect = snapshotDropdownRef.current.getBoundingClientRect();
                      setSnapshotDropdownCoords(
                        computeClampedPopoverPosition(rect, 156, 136, {
                          align: 'right',
                          gap: 4,
                          boundaryRect: getBoundaryRect(),
                        })
                      );
                    }
                    setShowSnapshotDropdown(!showSnapshotDropdown);
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap transition-colors ${isDark ? 'border-white/[0.08] hover:bg-white/[0.04] text-gray-300' : 'border-black/[0.08] hover:bg-black/[0.04] text-gray-700'}`}
                  title="스냅샷 관리"
                >
                  버전 스냅샷
                </button>

                {showSnapshotDropdown &&
                  snapshotDropdownCoords &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      ref={snapshotMenuPortalRef}
                      style={{
                        top: `${snapshotDropdownCoords.top}px`,
                        left: `${snapshotDropdownCoords.left}px`,
                      }}
                      className={`fixed z-[9980] py-1 w-[156px] rounded-xl border shadow-2xl flex flex-col gap-0.5 backdrop-blur-md font-sans ${
                        isDark ? 'bg-[#1E1F22]/95 border-white/[0.08] text-gray-200 shadow-black/80' : 'bg-white/95 border-black/[0.08] text-gray-800 shadow-black/10'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setShowSnapshotDropdown(false);
                          handleCreateSnapshot();
                        }}
                        className={`w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold ${hoverBgClass} transition-colors h-8 flex items-center gap-2 whitespace-nowrap leading-normal ${isDark ? 'text-gray-200' : 'text-gray-800'}`}
                      >
                        <Save className="w-3.5 h-3.5 text-[#7480E2] shrink-0" />
                        <span>수동 저장</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowSnapshotDropdown(false);
                          handleOpenAutoSaveModal();
                        }}
                        className={`w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold ${hoverBgClass} transition-colors h-8 flex items-center gap-2 whitespace-nowrap leading-normal ${isDark ? 'text-gray-200' : 'text-gray-800'}`}
                      >
                        <Settings className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                        <span>자동 저장 설정</span>
                      </button>
                      <div className={`my-1 border-t ${isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'}`} />
                      <button
                        type="button"
                        disabled={historySnapshotsCount === 0}
                        onClick={() => {
                          setShowSnapshotDropdown(false);
                          setShowHistoryModal(true);
                        }}
                        className={`w-full text-left px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors h-8 flex items-center gap-2 whitespace-nowrap leading-normal disabled:opacity-40 disabled:cursor-not-allowed ${
                          historySnapshotsCount > 0 ? hoverBgClass : ''
                        } ${
                          historySnapshotsCount > 0
                            ? isDark ? 'text-[#A5AEFF]' : 'text-[#4F5BC0]'
                            : isDark ? 'text-gray-500' : 'text-gray-400'
                        }`}
                        title={historySnapshotsCount > 0 ? '버전 기록 목록 열기' : '저장된 스냅샷이 없습니다'}
                      >
                        <History className="w-3.5 h-3.5 shrink-0" />
                        <span>버전 이력 ({historySnapshotsCount})</span>
                      </button>
                    </div>,
                    document.body
                  )}
              </div>
            </div>
          </div>

          {/* 우측 슬라이드 이동 버튼 */}
          {showRightScroll && (
            <button
              type="button"
              aria-label="오른쪽으로 슬라이드"
              onClick={() => handleScrollSecondaryToolbar('right')}
              className={`absolute right-0 z-20 h-full px-1 flex items-center justify-center backdrop-blur-md transition-opacity ${
                isDark ? 'bg-[#161719]/90 text-gray-300 hover:text-white' : 'bg-white/90 text-gray-600 hover:text-black'
              }`}
              title="오른쪽으로 슬라이드"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          )}
        </div>
      )}




      {/* 복선 설치 모달 */}
      {showPlantModal && (
        <LazyLoadBoundary
          variant="modal"
          label="복선 설치"
          isDark={isDark}
          onClose={() => setShowPlantModal(false)}
        >
          <PlantForeshadowingModal
            isDark={isDark}
            isOpen={showPlantModal}
            onClose={() => setShowPlantModal(false)}
            episodes={episodes}
            selectedEpisodeId={selectedEpisodeId}
            onPlant={(title, description, createdChapter, targetChapter, plantedEpisodeId, plantedEpisodeTitle) => {
              if (!setForeshadowings) return;
              const newFs: Foreshadowing = {
                id: crypto.randomUUID(),
                projectId: selectedProjectId || foreshadowings?.[0]?.projectId || '',
                title,
                description,
                createdChapter,
                targetChapter,
                createdEpisodeId: plantedEpisodeId,
                createdEpisodeTitle: plantedEpisodeTitle,
                isResolved: false,
                createdAt: new Date().toISOString()
              };
              setForeshadowings(prev => [...prev, newFs]);
              showAlert(`복선 "${title}"이(가) [${createdChapter}화] 문서에 설치되었습니다.`);
            }}
          />
        </LazyLoadBoundary>
      )}

      {/* 복선 회수 모달 */}
      {showResolveModal && (
        <LazyLoadBoundary
          variant="modal"
          label="복선 회수"
          isDark={isDark}
          onClose={() => setShowResolveModal(false)}
        >
          <ResolveForeshadowingModal
            isDark={isDark}
            isOpen={showResolveModal}
            onClose={() => setShowResolveModal(false)}
            foreshadowings={foreshadowings || []}
            currentChapterNumber={currentDocIndex}
            onResolve={(id) => {
              if (!setForeshadowings) return;
              setForeshadowings(prev =>
                prev.map(f => (f.id === id ? { ...f, isResolved: true } : f))
              );
              showAlert('복선이 회수 처리되었습니다.');
            }}
          />
        </LazyLoadBoundary>
      )}

      {/* 복선 목록 관리 모달 */}
      {showForeshadowingListModal && (
        <LazyLoadBoundary
          variant="modal"
          label="복선 관리"
          isDark={isDark}
          onClose={() => setShowForeshadowingListModal(false)}
        >
          <ForeshadowingListModal
            isDark={isDark}
            isOpen={showForeshadowingListModal}
            onClose={() => setShowForeshadowingListModal(false)}
            foreshadowings={foreshadowings || []}
            currentChapterNumber={currentDocIndex}
            onUpdateForeshadowing={(updated) => {
              if (!setForeshadowings) return;
              setForeshadowings(prev => prev.map(f => (f.id === updated.id ? updated : f)));
            }}
            onDeleteForeshadowing={(id) => {
              if (!setForeshadowings) return;
              setForeshadowings(prev => prev.filter(f => f.id !== id));
            }}
            onToggleResolve={(id) => {
              if (!setForeshadowings) return;
              setForeshadowings(prev =>
                prev.map(f => (f.id === id ? { ...f, isResolved: !f.isResolved } : f))
              );
            }}
          />
        </LazyLoadBoundary>
      )}
    </div>
  );
}
