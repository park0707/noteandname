import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import type { FontOption } from '../lib/fonts';
import { DEFAULT_FONTS } from '../lib/fonts';
import { safeGetItem, safeSetItem, safeRemoveItem } from '../lib/safeStorage';
import { useAlertConfirm } from '../context/AlertConfirmContext';

export interface EditorActiveFormatState {
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrike: boolean;
  textAlign: 'left' | 'center' | 'right' | 'justify' | null;
  canUndo: boolean;
  canRedo: boolean;
  canIndent: boolean;
  canOutdent: boolean;
  currentFontFamily: string | 'mixed' | null;
  currentFontSize: number | 'mixed' | null;
  currentColor: string | null;
  currentBgColor: string | null;
}

const DEFAULT_ACTIVE_FORMATS: EditorActiveFormatState = {
  isBold: false,
  isItalic: false,
  isUnderline: false,
  isStrike: false,
  textAlign: 'left',
  canUndo: false,
  canRedo: false,
  canIndent: false,
  canOutdent: false,
  currentFontFamily: null,
  currentFontSize: null,
  currentColor: null,
  currentBgColor: null,
};

export const DEFAULT_EDITOR_FONT_SIZE = 16;
export const DEFAULT_EDITOR_FONT_FAMILY = 'Nanum Gothic';
export const MAX_CUSTOM_FONT_SIZE_BYTES = Math.round(1.5 * 1024 * 1024); // 1.5MB

const UPLOADED_FONTS_CHANGED_EVENT = 'novelflow:uploaded-fonts-changed';

const UNSET_SENTINEL_FAMILY = '__default_family__';
const UNSET_SENTINEL_SIZE = -1;

function parseCleanFontFamily(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/['"]/g, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function parseCleanFontSize(raw: unknown): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const parsed = parseInt(String(raw), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * ProseMirror 문서 모델에서 직접 선택 구간의 폰트 패밀리/크기('mixed' 포함)를 계산합니다.
 * 기존 DOM TreeWalker + window.getComputedStyle 강제 리플로우 루프를 대체합니다.
 */
function inspectSelectionTextStyle(editor: Editor): {
  currentFontFamily: string | 'mixed' | null;
  currentFontSize: number | 'mixed' | null;
  currentColor: string | null;
  currentBgColor: string | null;
} {
  const { state } = editor;
  const { selection } = state;
  const activeAttrs = editor.getAttributes('textStyle') as Record<string, unknown>;
  const currentColor = typeof activeAttrs.color === 'string' && activeAttrs.color ? activeAttrs.color : null;
  const currentBgColor =
    typeof activeAttrs.backgroundColor === 'string' && activeAttrs.backgroundColor
      ? activeAttrs.backgroundColor
      : null;

  if (selection.empty) {
    return {
      currentFontFamily: parseCleanFontFamily(activeAttrs.fontFamily),
      currentFontSize: parseCleanFontSize(activeAttrs.fontSize),
      currentColor,
      currentBgColor,
    };
  }

  const families = new Set<string>();
  const sizes = new Set<number>();

  state.doc.nodesBetween(selection.from, selection.to, node => {
    if (families.size > 1 && sizes.size > 1) return false;
    if (!node.isText || !node.text) return true;
    if (node.text.replace(/\u200B/g, '').trim() === '') return true;

    const textStyleMark = node.marks.find(m => m.type.name === 'textStyle');
    const fam = parseCleanFontFamily(textStyleMark?.attrs?.fontFamily);
    const sz = parseCleanFontSize(textStyleMark?.attrs?.fontSize);

    families.add(fam ?? UNSET_SENTINEL_FAMILY);
    sizes.add(sz ?? UNSET_SENTINEL_SIZE);
    return false;
  });

  let currentFontFamily: string | 'mixed' | null = null;
  if (families.size > 1) {
    currentFontFamily = 'mixed';
  } else if (families.size === 1) {
    const onlyFam = Array.from(families)[0];
    currentFontFamily = onlyFam === UNSET_SENTINEL_FAMILY ? null : onlyFam;
  } else {
    currentFontFamily = parseCleanFontFamily(activeAttrs.fontFamily);
  }

  let currentFontSize: number | 'mixed' | null = null;
  if (sizes.size > 1) {
    currentFontSize = 'mixed';
  } else if (sizes.size === 1) {
    const onlySz = Array.from(sizes)[0];
    currentFontSize = onlySz === UNSET_SENTINEL_SIZE ? null : onlySz;
  } else {
    currentFontSize = parseCleanFontSize(activeAttrs.fontSize);
  }

  return {
    currentFontFamily,
    currentFontSize,
    currentColor,
    currentBgColor,
  };
}

export function useEditorFormat(editor: Editor | null = null) {
  const { showConfirm, showAlert } = useAlertConfirm();

  // 1. 문서 기본 글꼴 크기 (비파괴 호환용 상태 — 인라인 텍스트 크기 변경 시 전역 오염 차단)
  const [editorFontSize, setEditorFontSize] = useState<number>(DEFAULT_EDITOR_FONT_SIZE);

  // 2. 문서 기본 글꼴 패밀리 (비파괴 호환용 상태 — 인라인 글꼴 변경 시 제목·비선택 본문 오염 차단)
  const [editorFontFamily, setEditorFontFamily] = useState<string>(DEFAULT_EDITOR_FONT_FAMILY);

  // 3. 줄간격 (localStorage 연동)
  const [lineHeight, setLineHeight] = useState<string>(() => {
    return safeGetItem('novelflow_editor_lineheight') || '1.8';
  });

  // 4. 폭 (localStorage 연동)
  const [editorWidth, setEditorWidth] = useState<'narrow' | 'normal' | 'wide'>(() => {
    const raw = safeGetItem('novelflow_editor_width');
    return raw === 'narrow' || raw === 'normal' || raw === 'wide' ? raw : 'normal';
  });

  // 5. 타이프라이터 모드 (localStorage 연동)
  const [typewriterMode, setTypewriterMode] = useState<boolean>(() => {
    return safeGetItem('novelflow_editor_typewritermode') === 'true';
  });

  const [recentFontIds, setRecentFontIds] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(safeGetItem('novelflow_recent_fonts') || '[]');
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === 'string')
        : [];
    } catch {
      return [];
    }
  });

  const [uploadedFonts, setUploadedFonts] = useState<FontOption[]>([]);
  const [showFontDropdown, setShowFontDropdown] = useState(false);
  const [showStatsDropdown, setShowStatsDropdown] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [colorPickerPos, setColorPickerPos] = useState<{ top: number; left: number } | null>(null);
  const [showBgColorPicker, setShowBgColorPicker] = useState(false);
  const [bgColorPickerPos, setBgColorPickerPos] = useState<{ top: number; left: number } | null>(null);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const savedSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const uploadedFontFacesRef = useRef<{ [fontId: string]: FontFace }>({});

  // TipTap useEditorState 기반 선택적 서식 구독 (shouldRerenderOnTransaction: false와 페어링)
  const subscribedFormats = useEditorState({
    editor,
    selector: ({ editor: ed }): EditorActiveFormatState => {
      if (!ed || ed.isDestroyed) {
        return DEFAULT_ACTIVE_FORMATS;
      }

      const textAlign: EditorActiveFormatState['textAlign'] = ed.isActive({ textAlign: 'center' })
        ? 'center'
        : ed.isActive({ textAlign: 'right' })
        ? 'right'
        : ed.isActive({ textAlign: 'justify' })
        ? 'justify'
        : 'left';

      const styleInfo = inspectSelectionTextStyle(ed);

      return {
        isBold: ed.isActive('bold'),
        isItalic: ed.isActive('italic'),
        isUnderline: ed.isActive('underline'),
        isStrike: ed.isActive('strike'),
        textAlign,
        canUndo: ed.can().undo(),
        canRedo: ed.can().redo(),
        canIndent: ed.can().indent(),
        canOutdent: ed.can().outdent(),
        currentFontFamily: styleInfo.currentFontFamily,
        currentFontSize: styleInfo.currentFontSize,
        currentColor: styleInfo.currentColor,
        currentBgColor: styleInfo.currentBgColor,
      };
    },
  });

  const activeFormats: EditorActiveFormatState = subscribedFormats ?? DEFAULT_ACTIVE_FORMATS;

  const saveSelection = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      const { from, to } = editor.state.selection;
      savedSelectionRef.current = { from, to };
    }
  }, [editor]);

  const restoreSelection = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    if (savedSelectionRef.current) {
      const docSize = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(savedSelectionRef.current.from, docSize));
      const to = Math.max(0, Math.min(savedSelectionRef.current.to, docSize));
      editor.chain().focus().setTextSelection({ from, to }).run();
    } else {
      editor.commands.focus();
    }
  }, [editor]);

  const pushHistory = useCallback(() => {
    // TipTap 내장 ProseMirror UndoRedo 엔진이 트랜잭션 히스토리를 자동 관리 (인터페이스 호환 유지)
  }, []);

  const undo = useCallback(
    (handleContentInput?: () => void) => {
      if (!editor || editor.isDestroyed) return;
      editor.chain().focus().undo().run();
      if (handleContentInput) handleContentInput();
    },
    [editor]
  );

  const redo = useCallback(
    (handleContentInput?: () => void) => {
      if (!editor || editor.isDestroyed) return;
      editor.chain().focus().redo().run();
      if (handleContentInput) handleContentInput();
    },
    [editor]
  );

  const getSelectionFontState = useCallback((): string | 'mixed' | null => {
    if (!editor || editor.isDestroyed) return null;
    return inspectSelectionTextStyle(editor).currentFontFamily;
  }, [editor]);

  const getSelectionSizeState = useCallback((): number | 'mixed' | null => {
    if (!editor || editor.isDestroyed) return null;
    return inspectSelectionTextStyle(editor).currentFontSize;
  }, [editor]);

  // localStorage 저장을 위한 useEffect들
  useEffect(() => {
    safeSetItem('novelflow_editor_fontsize', editorFontSize.toString());
  }, [editorFontSize]);

  useEffect(() => {
    safeSetItem('novelflow_editor_fontfamily', editorFontFamily);
  }, [editorFontFamily]);

  useEffect(() => {
    safeSetItem('novelflow_editor_lineheight', lineHeight);
  }, [lineHeight]);

  useEffect(() => {
    safeSetItem('novelflow_editor_width', editorWidth);
  }, [editorWidth]);

  useEffect(() => {
    safeSetItem('novelflow_editor_typewritermode', typewriterMode.toString());
  }, [typewriterMode]);

  useEffect(() => {
    safeSetItem('novelflow_recent_fonts', JSON.stringify(recentFontIds));
  }, [recentFontIds]);

  // 커스텀 폰트 로드 및 Split View 패널 간 실시간 동기화 (arrayBuffer 기반 복원)
  useEffect(() => {
    let isCancelled = false;

    const loadUploadedFonts = async () => {
      try {
        const saved = JSON.parse(safeGetItem('novelflow_uploaded_fonts') || '[]');
        const items = Array.isArray(saved) ? saved : [];
        const activeIdSet = new Set<string>();
        const restored: FontOption[] = [];

        for (const item of items) {
          if (
            !item ||
            typeof item !== 'object' ||
            typeof item.id !== 'string' ||
            typeof item.family !== 'string' ||
            typeof item.dataUrl !== 'string' ||
            !item.dataUrl.startsWith('data:')
          ) {
            continue;
          }
          activeIdSet.add(item.id);
          try {
            if (!uploadedFontFacesRef.current[item.id]) {
              const response = await fetch(item.dataUrl);
              const buffer = await response.arrayBuffer();
              const fontFace = new FontFace(item.family, buffer);
              await fontFace.load();
              (document.fonts as unknown as { add: (face: FontFace) => void }).add(fontFace);
              uploadedFontFacesRef.current[item.id] = fontFace;
            }

            restored.push({
              id: item.id,
              label: item.label || item.family,
              family: item.family,
              category: 'uploaded',
              source: 'upload',
            });
          } catch (error) {
            console.error('업로드 폰트 복원 실패', error);
          }
        }

        Object.keys(uploadedFontFacesRef.current).forEach(existingId => {
          if (!activeIdSet.has(existingId)) {
            const face = uploadedFontFacesRef.current[existingId];
            if (face && typeof document !== 'undefined' && 'delete' in document.fonts) {
              try {
                (document.fonts as unknown as { delete: (f: FontFace) => boolean }).delete(face);
              } catch {
                // ignore font removal error
              }
            }
            delete uploadedFontFacesRef.current[existingId];
          }
        });

        if (!isCancelled) {
          setUploadedFonts(restored);
        }
      } catch (error) {
        console.error('업로드 폰트 로드 실패', error);
      }
    };

    void loadUploadedFonts();

    const handleUploadedFontsChanged = () => {
      void loadUploadedFonts();
    };
    window.addEventListener(UPLOADED_FONTS_CHANGED_EVENT, handleUploadedFontsChanged);
    return () => {
      isCancelled = true;
      window.removeEventListener(UPLOADED_FONTS_CHANGED_EVENT, handleUploadedFontsChanged);
    };
  }, []);

  const allFonts = useMemo(() => [...DEFAULT_FONTS, ...uploadedFonts], [uploadedFonts]);

  const groupedFonts = useMemo(
    () =>
      allFonts.reduce<Record<string, FontOption[]>>((acc, font) => {
        const key = font.category;
        if (!acc[key]) acc[key] = [];
        acc[key].push(font);
        return acc;
      }, {}),
    [allFonts]
  );

  const recordRecentFont = useCallback((fontId: string) => {
    setRecentFontIds(prev => [fontId, ...prev.filter(id => id !== fontId)].slice(0, 3));
  }, []);

  const handleFontUpload = async (file: File) => {
    if (!/\.(ttf|otf|woff|woff2)$/i.test(file.name)) {
      showAlert('지원하지 않는 파일 형식입니다. ttf, otf, woff, woff2 폰트 파일을 선택해 주세요.');
      return;
    }

    if (file.size > MAX_CUSTOM_FONT_SIZE_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
      showAlert(
        `폰트 파일 용량은 최대 1.5MB까지 업로드할 수 있습니다. (현재 파일: ${sizeMb}MB)\n용량이 더 작은 .woff2 파일 사용을 권장합니다.`,
        '폰트 용량 초과'
      );
      return;
    }

    const confirmMsg = "업로드하시는 폰트 파일의 라이선스 및 상업적 이용 가능 여부는 사용자 본인의 책임 하에 있습니다. 계속 진행하시겠습니까?";
    if (!(await showConfirm(confirmMsg))) return;

    try {
      const family = file.name.replace(/\.(ttf|otf|woff|woff2)$/i, '').trim() || `uploaded-font-${Date.now()}`;
      const fontId = `upload-${Date.now()}`;
      const buffer = await file.arrayBuffer();
      const fontFace = new FontFace(family, buffer);
      await fontFace.load();
      (document.fonts as unknown as { add: (face: FontFace) => void }).add(fontFace);
      uploadedFontFacesRef.current[fontId] = fontFace;

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });

      let savedList: unknown[] = [];
      try {
        const parsed = JSON.parse(safeGetItem('novelflow_uploaded_fonts') || '[]');
        if (Array.isArray(parsed)) savedList = parsed;
      } catch {
        savedList = [];
      }
      const nextSaved = [...savedList, { id: fontId, label: family, family, dataUrl }];
      const persisted = safeSetItem('novelflow_uploaded_fonts', JSON.stringify(nextSaved));

      const newFont: FontOption = {
        id: fontId,
        label: family,
        family,
        category: 'uploaded',
        source: 'upload',
      };

      setUploadedFonts(prev => [...prev, newFont]);
      if (editor && !editor.isDestroyed) {
        editor.chain().focus().setFontFamily(family).run();
      }
      recordRecentFont(fontId);

      if (persisted && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(UPLOADED_FONTS_CHANGED_EVENT));
      }

      if (!persisted) {
        showAlert('브라우저 로컬 저장 용량이 가득 차 업로드한 폰트가 영구 저장되지 않을 수 있습니다. (현재 세션에서는 정상 사용 가능)');
      }
    } catch (error) {
      console.error(error);
      showAlert('폰트 업로드에 실패했습니다. ttf, otf, woff, woff2 파일인지 확인해 주세요.');
    }
  };

  const handleDeleteUploadedFont = useCallback(
    async (fontId: string) => {
      const target = uploadedFonts.find(f => f.id === fontId);
      if (!target) return;

      const confirmed = await showConfirm(
        `'${target.label}' 커스텀 폰트를 삭제하시겠습니까?\n이 브라우저에 저장된 폰트 파일이 제거됩니다.`
      );
      if (!confirmed) return;

      try {
        const saved = JSON.parse(safeGetItem('novelflow_uploaded_fonts') || '[]');
        const nextSaved = Array.isArray(saved)
          ? saved.filter((item: { id?: string }) => item?.id !== fontId)
          : [];
        if (nextSaved.length === 0) {
          safeRemoveItem('novelflow_uploaded_fonts');
        } else {
          safeSetItem('novelflow_uploaded_fonts', JSON.stringify(nextSaved));
        }
      } catch (err) {
        console.error('업로드 폰트 저장소 삭제 실패:', err);
      }

      const loadedFace = uploadedFontFacesRef.current[fontId];
      if (loadedFace && typeof document !== 'undefined' && 'delete' in document.fonts) {
        try {
          (document.fonts as unknown as { delete: (f: FontFace) => boolean }).delete(loadedFace);
        } catch {
          // ignore
        }
      }
      delete uploadedFontFacesRef.current[fontId];

      setUploadedFonts(prev => prev.filter(f => f.id !== fontId));
      setRecentFontIds(prev => prev.filter(id => id !== fontId));

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(UPLOADED_FONTS_CHANGED_EVENT));
      }
    },
    [uploadedFonts, showConfirm]
  );

  const clearFormat = useCallback(
    (handleContentInput?: () => void) => {
      if (!editor || editor.isDestroyed) return;
      // 강조 서식(굵게·기울임·밑줄·취소선·코드·글자색·형광펜)만 제거하고 폰트 크기·글꼴은 보존
      editor
        .chain()
        .focus()
        .unsetBold()
        .unsetItalic()
        .unsetUnderline()
        .unsetStrike()
        .unsetCode()
        .unsetColor()
        .unsetBackgroundColor()
        .run();
      if (handleContentInput) handleContentInput();
    },
    [editor]
  );

  const execFormat = useCallback(
    (command: string, value: string = '', handleContentInput?: () => void) => {
      if (!editor || editor.isDestroyed) return;

      switch (command) {
        case 'bold':
          editor.chain().focus().toggleBold().run();
          break;
        case 'italic':
          editor.chain().focus().toggleItalic().run();
          break;
        case 'underline':
          editor.chain().focus().toggleUnderline().run();
          break;
        case 'strikeThrough':
          editor.chain().focus().toggleStrike().run();
          break;
        case 'justifyLeft':
          editor.chain().focus().setTextAlign('left').run();
          break;
        case 'justifyCenter':
          editor.chain().focus().setTextAlign('center').run();
          break;
        case 'justifyRight':
          editor.chain().focus().setTextAlign('right').run();
          break;
        case 'justifyFull':
          editor.chain().focus().setTextAlign('justify').run();
          break;
        case 'indent':
          editor.chain().focus().indent().run();
          break;
        case 'outdent':
          editor.chain().focus().outdent().run();
          break;
        case 'fontSize': {
          const sizeNum = parseInt(value, 10);
          if (!Number.isNaN(sizeNum) && sizeNum > 0 && sizeNum <= 100) {
            editor.chain().focus().setFontSize(`${sizeNum}px`).run();
          }
          break;
        }
        case 'fontName': {
          if (value) {
            editor.chain().focus().setFontFamily(value).run();
            const matchedFont = allFonts.find(font => font.family === value);
            if (matchedFont) recordRecentFont(matchedFont.id);
          }
          break;
        }
        case 'foreColor': {
          const trimmed = value.trim();
          if (!trimmed || trimmed === 'inherit' || trimmed === 'transparent') {
            editor.chain().focus().unsetColor().run();
          } else {
            editor.chain().focus().setColor(trimmed).run();
          }
          break;
        }
        case 'hiliteColor':
        case 'backColor': {
          const trimmed = value.trim();
          if (!trimmed || trimmed === 'transparent') {
            editor.chain().focus().unsetBackgroundColor().run();
          } else {
            editor.chain().focus().setBackgroundColor(trimmed).run();
          }
          break;
        }
        case 'removeFormat':
        case 'clearFormat':
          // 강조 서식(굵게·기울임·밑줄·취소선·코드·글자색·형광펜)만 제거하고 폰트 크기·글꼴은 보존
          editor
            .chain()
            .focus()
            .unsetBold()
            .unsetItalic()
            .unsetUnderline()
            .unsetStrike()
            .unsetCode()
            .unsetColor()
            .unsetBackgroundColor()
            .run();
          break;
        case 'undo':
          editor.chain().focus().undo().run();
          break;
        case 'redo':
          editor.chain().focus().redo().run();
          break;
        default:
          break;
      }

      if (handleContentInput) {
        handleContentInput();
      }
      saveSelection();
    },
    [editor, allFonts, recordRecentFont, saveSelection]
  );

  return {
    editorFontSize,
    setEditorFontSize,
    editorFontFamily,
    setEditorFontFamily,
    lineHeight,
    setLineHeight,
    editorWidth,
    setEditorWidth,
    typewriterMode,
    setTypewriterMode,
    recentFontIds,
    setRecentFontIds,
    uploadedFonts,
    setUploadedFonts,
    showFontDropdown,
    setShowFontDropdown,
    showStatsDropdown,
    setShowStatsDropdown,
    showColorPicker,
    setShowColorPicker,
    colorPickerPos,
    setColorPickerPos,
    showBgColorPicker,
    setShowBgColorPicker,
    bgColorPickerPos,
    setBgColorPickerPos,
    editorRef,
    activeFormats,
    saveSelection,
    restoreSelection,
    execFormat,
    allFonts,
    groupedFonts,
    recordRecentFont,
    handleFontUpload,
    handleDeleteUploadedFont,
    pushHistory,
    undo,
    redo,
    clearFormat,
    getSelectionFontState,
    getSelectionSizeState,
  };
}
