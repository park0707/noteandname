import { useState, useEffect, useRef } from 'react';
import type { FontOption } from '../lib/fonts';
import { DEFAULT_FONTS } from '../lib/fonts';
import { safeSetItem } from '../lib/safeStorage';
import { useAlertConfirm } from '../context/AlertConfirmContext';

export function useEditorFormat() {
  const { showConfirm, showAlert } = useAlertConfirm();
  // 1. 글꼴 크기 (localStorage 연동)
  const [editorFontSize, setEditorFontSize] = useState<number>(() => {
    const saved = localStorage.getItem('novelflow_editor_fontsize');
    const parsed = saved ? parseInt(saved, 10) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
  });

  // 2. 글꼴 패밀리 (localStorage 연동)
  const [editorFontFamily, setEditorFontFamily] = useState<string>(() => {
    return localStorage.getItem('novelflow_editor_fontfamily') || 'Nanum Gothic';
  });

  // 3. 줄간격 (localStorage 연동)
  const [lineHeight, setLineHeight] = useState<string>(() => {
    return localStorage.getItem('novelflow_editor_lineheight') || '1.8';
  });

  // 5. 폭 (localStorage 연동)
  const [editorWidth, setEditorWidth] = useState<'narrow' | 'normal' | 'wide'>(() => {
    return (localStorage.getItem('novelflow_editor_width') as any) || 'normal';
  });

  // 6. 타이프라이터 모드 (localStorage 연동)
  const [typewriterMode, setTypewriterMode] = useState<boolean>(() => {
    return localStorage.getItem('novelflow_editor_typewritermode') === 'true';
  });

  const [recentFontIds, setRecentFontIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('novelflow_recent_fonts') || '[]');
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
  const savedRangeRef = useRef<Range | null>(null);

  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      savedRangeRef.current = sel.getRangeAt(0);
    }
  };

  const restoreSelection = () => {
    if (!savedRangeRef.current) return;
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
      editorRef.current?.focus();
    }
  };

  const pushHistory = () => {
    // 브라우저 네이티브 Undo/Redo 엔진을 사용하므로 수동 innerHTML 스택 복사는 불필요 (인터페이스 호환 유지)
  };

  const undo = (handleContentInput?: () => void) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    restoreSelection();
    document.execCommand('undo', false, undefined);
    if (handleContentInput) handleContentInput();
    saveSelection();
  };

  const redo = (handleContentInput?: () => void) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    restoreSelection();
    document.execCommand('redo', false, undefined);
    if (handleContentInput) handleContentInput();
    saveSelection();
  };

  const getSelectionFontState = (): string | 'mixed' | null => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return null;
    const range = sel.getRangeAt(0);
    
    // 에디터 밖의 선택 영역인 경우 제외
    if (!editorRef.current.contains(range.commonAncestorContainer)) return null;

    if (range.collapsed) {
      const node = range.startContainer;
      const parent = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
      if (parent) {
        return window.getComputedStyle(parent).fontFamily.replace(/['"]/g, '');
      }
      return null;
    }

    const container = range.commonAncestorContainer;
    const walker = document.createTreeWalker(
      container.nodeType === Node.TEXT_NODE ? container.parentNode! : container,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          const nodeRange = document.createRange();
          nodeRange.selectNodeContents(node);
          return range.compareBoundaryPoints(Range.END_TO_START, nodeRange) < 0 &&
                 range.compareBoundaryPoints(Range.START_TO_END, nodeRange) > 0
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );

    const fonts = new Set<string>();
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (node.textContent?.replace(/\u200B/g, '').trim() === '') continue;
      const parent = node.parentElement;
      if (parent) {
        const family = window.getComputedStyle(parent).fontFamily.replace(/['"]/g, '');
        fonts.add(family);
      }
    }

    if (fonts.size === 0) {
      const parent = container.nodeType === Node.TEXT_NODE ? container.parentElement : (container as HTMLElement);
      if (parent) return window.getComputedStyle(parent).fontFamily.replace(/['"]/g, '');
      return null;
    }
    if (fonts.size > 1) return 'mixed';
    return Array.from(fonts)[0];
  };

  const getSelectionSizeState = (): number | 'mixed' | null => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return null;
    const range = sel.getRangeAt(0);

    // 에디터 밖의 선택 영역인 경우 제외
    if (!editorRef.current.contains(range.commonAncestorContainer)) return null;

    if (range.collapsed) {
      const node = range.startContainer;
      const parent = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
      if (parent) {
        const sizeStr = window.getComputedStyle(parent).fontSize;
        return parseInt(sizeStr, 10);
      }
      return null;
    }

    const container = range.commonAncestorContainer;
    const walker = document.createTreeWalker(
      container.nodeType === Node.TEXT_NODE ? container.parentNode! : container,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          const nodeRange = document.createRange();
          nodeRange.selectNodeContents(node);
          return range.compareBoundaryPoints(Range.END_TO_START, nodeRange) < 0 &&
                 range.compareBoundaryPoints(Range.START_TO_END, nodeRange) > 0
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );

    const sizes = new Set<number>();
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (node.textContent?.replace(/\u200B/g, '').trim() === '') continue;
      const parent = node.parentElement;
      if (parent) {
        const sizeStr = window.getComputedStyle(parent).fontSize;
        sizes.add(parseInt(sizeStr, 10));
      }
    }

    if (sizes.size === 0) {
      const parent = container.nodeType === Node.TEXT_NODE ? container.parentElement : (container as HTMLElement);
      if (parent) return parseInt(window.getComputedStyle(parent).fontSize, 10);
      return null;
    }
    if (sizes.size > 1) return 'mixed';
    return Array.from(sizes)[0];
  };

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

  // 커스텀 폰트 로드 (arrayBuffer 기반 복원)
  useEffect(() => {
    const loadUploadedFonts = async () => {
      try {
        const saved = JSON.parse(localStorage.getItem('novelflow_uploaded_fonts') || '[]');
        const restored: FontOption[] = [];
        for (const item of saved) {
          try {
            const response = await fetch(item.dataUrl);
            const buffer = await response.arrayBuffer();
            const fontFace = new FontFace(item.family, buffer);
            await fontFace.load();
            (document.fonts as any).add(fontFace);

            restored.push({
              id: item.id,
              label: item.label,
              family: item.family,
              category: 'uploaded',
              source: 'upload',
            });
          } catch (error) {
            console.error('업로드 폰트 복원 실패', error);
          }
        }
        setUploadedFonts(restored);
      } catch (error) {
        console.error('업로드 폰트 로드 실패', error);
      }
    };
    loadUploadedFonts();
  }, []);

  const allFonts = [...DEFAULT_FONTS, ...uploadedFonts];

  const groupedFonts = allFonts.reduce<Record<string, FontOption[]>>((acc, font) => {
    const key = font.category;
    if (!acc[key]) acc[key] = [];
    acc[key].push(font);
    return acc;
  }, {});

  const recordRecentFont = (fontId: string) => {
    setRecentFontIds(prev => [fontId, ...prev.filter(id => id !== fontId)].slice(0, 3));
  };

  const handleFontUpload = async (file: File) => {
    const confirmMsg = "업로드하시는 폰트 파일의 라이선스 및 상업적 이용 가능 여부는 사용자 본인의 책임 하에 있습니다. 계속 진행하시겠습니까?";
    if (!(await showConfirm(confirmMsg))) return;

    try {
      const family = file.name.replace(/\.(ttf|otf|woff|woff2)$/i, '').trim() || `uploaded-font-${Date.now()}`;
      const fontId = `upload-${Date.now()}`;
      const buffer = await file.arrayBuffer();
      const fontFace = new FontFace(family, buffer);
      await fontFace.load();
      (document.fonts as any).add(fontFace);

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });

      const saved = JSON.parse(localStorage.getItem('novelflow_uploaded_fonts') || '[]');
      const nextSaved = [...saved, { id: fontId, label: family, family, dataUrl }];
      const persisted = safeSetItem('novelflow_uploaded_fonts', JSON.stringify(nextSaved));

      const newFont: FontOption = {
        id: fontId,
        label: family,
        family,
        category: 'uploaded',
        source: 'upload',
      };

      setUploadedFonts(prev => [...prev, newFont]);
      setEditorFontFamily(family);
      recordRecentFont(fontId);

      if (!persisted) {
        showAlert('브라우저 로컬 저장 용량이 가득 차 업로드한 폰트가 영구 저장되지 않을 수 있습니다. (현재 세션에서는 정상 사용 가능)');
      }
    } catch (error) {
      console.error(error);
      showAlert('폰트 업로드에 실패했습니다. ttf, otf, woff, woff2 파일인지 확인해 주세요.');
    }
  };

  const applyStyleToSelection = (styleName: 'fontSize' | 'fontFamily', styleValue: string) => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return;
    const range = sel.getRangeAt(0);
    if (!editorRef.current.contains(range.commonAncestorContainer)) return;
    pushHistory();

    if (range.collapsed) {
      const startNode = range.startContainer;
      const existingSpan =
        startNode.nodeType === Node.TEXT_NODE
          ? startNode.parentElement
          : startNode instanceof HTMLElement
          ? startNode
          : null;

      // 커서가 이미 \u200B 전용 <span> 안에 있으면 중첩 생성 대신 제자리 갱신
      if (
        existingSpan &&
        existingSpan.tagName === 'SPAN' &&
        existingSpan.textContent === '\u200B' &&
        editorRef.current?.contains(existingSpan)
      ) {
        if (styleName === 'fontSize') {
          existingSpan.style.fontSize = `${styleValue}px`;
        } else {
          existingSpan.style.fontFamily = styleValue;
        }
        const textNode = existingSpan.firstChild;
        if (textNode) {
          range.setStartAfter(textNode);
          range.setEndAfter(textNode);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        return;
      }

      const span = document.createElement('span');
      if (styleName === 'fontSize') {
        span.style.fontSize = `${styleValue}px`;
      } else {
        span.style.fontFamily = styleValue;
      }
      span.appendChild(document.createTextNode('\u200B'));
      range.insertNode(span);
      
      range.setStartAfter(span.firstChild!);
      range.setEndAfter(span.firstChild!);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      const applyStyleProp = (el: HTMLElement) => {
        if (styleName === 'fontSize') {
          el.style.fontSize = `${styleValue}px`;
        } else {
          el.style.fontFamily = styleValue;
        }
      };

      const createStyledSpan = () => {
        const s = document.createElement('span');
        applyStyleProp(s);
        return s;
      };

      // 인플레이스 텍스트 노드 분할 방식: 부모 블록(<div>, <p>, <ul>, <li>, <blockquote> 등)을
      // 추출·복제·래핑하지 않고 선택 구간의 텍스트 노드만 정밀 분할해 서식 적용
      const targetSlices: Array<{ node: Text; start: number; end: number }> = [];
      const commonAncestor = range.commonAncestorContainer;

      if (commonAncestor.nodeType === Node.TEXT_NODE) {
        const textNode = commonAncestor as Text;
        const rawLen = textNode.nodeValue?.length ?? 0;
        if (rawLen > 0 && range.endOffset > range.startOffset) {
          targetSlices.push({
            node: textNode,
            start: range.startOffset,
            end: range.endOffset,
          });
        }
      } else {
        const walker = document.createTreeWalker(commonAncestor, NodeFilter.SHOW_TEXT);
        let current = walker.nextNode();
        while (current) {
          const textNode = current as Text;
          const rawVal = textNode.nodeValue || '';
          const rawLen = rawVal.length;
          if (rawLen > 0 && rawVal !== '\u200B') {
            let sliceStart = 0;
            let sliceEnd = 0;

            if (textNode === range.startContainer && textNode === range.endContainer) {
              sliceStart = range.startOffset;
              sliceEnd = range.endOffset;
            } else if (textNode === range.startContainer) {
              sliceStart = range.startOffset;
              sliceEnd = rawLen;
            } else if (textNode === range.endContainer) {
              sliceStart = 0;
              sliceEnd = range.endOffset;
            } else {
              try {
                if (
                  range.comparePoint(textNode, 0) === 0 &&
                  range.comparePoint(textNode, rawLen) === 0
                ) {
                  sliceStart = 0;
                  sliceEnd = rawLen;
                }
              } catch {
                // 범위 밖 노드 무시
              }
            }

            if (sliceEnd > sliceStart) {
              targetSlices.push({ node: textNode, start: sliceStart, end: sliceEnd });
            }
          }
          current = walker.nextNode();
        }
      }

      if (targetSlices.length === 0) return;

      const styledNodes: Node[] = [];

      for (const slice of targetSlices) {
        let targetText = slice.node;
        const fullLen = targetText.nodeValue?.length ?? 0;
        if (slice.end < fullLen) {
          targetText.splitText(slice.end);
        }
        if (slice.start > 0) {
          targetText = targetText.splitText(slice.start);
        }

        const parentEl = targetText.parentElement;
        if (
          parentEl &&
          parentEl.tagName === 'SPAN' &&
          parentEl.childNodes.length === 1 &&
          editorRef.current.contains(parentEl)
        ) {
          applyStyleProp(parentEl);
          styledNodes.push(parentEl);
        } else if (targetText.parentNode) {
          const span = createStyledSpan();
          targetText.parentNode.insertBefore(span, targetText);
          span.appendChild(targetText);
          styledNodes.push(span);
        }
      }

      if (styledNodes.length > 0) {
        const newRange = document.createRange();
        newRange.setStartBefore(styledNodes[0]);
        newRange.setEndAfter(styledNodes[styledNodes.length - 1]);
        sel.removeAllRanges();
        sel.addRange(newRange);
      }
    }
  };

  const clearFormat = (handleContentInput?: () => void) => {
    pushHistory();
    restoreSelection();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return;
    const range = sel.getRangeAt(0);
    if (range.collapsed) return;

    document.execCommand('removeFormat', false, undefined);

    if (handleContentInput) handleContentInput();
    saveSelection();
  };

  const execFormat = (command: string, value: string = '', handleContentInput?: () => void) => {
    restoreSelection();
    if (command === 'fontSize') {
      const sizeNum = parseInt(value);
      if (!isNaN(sizeNum)) {
        applyStyleToSelection('fontSize', sizeNum.toString());
        setEditorFontSize(sizeNum);
      }
    } else if (command === 'fontName') {
      applyStyleToSelection('fontFamily', value);
      setEditorFontFamily(value);
      const matchedFont = allFonts.find(font => font.family === value);
      if (matchedFont) recordRecentFont(matchedFont.id);
    } else if (command === 'undo') {
      undo(handleContentInput);
    } else if (command === 'redo') {
      redo(handleContentInput);
    } else if (command === 'clearFormat') {
      clearFormat(handleContentInput);
    } else {
      pushHistory();
      document.execCommand(command, false, value);
    }
    if (handleContentInput) {
      handleContentInput();
    }
    saveSelection();
  };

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
    saveSelection,
    restoreSelection,
    execFormat,
    allFonts,
    groupedFonts,
    recordRecentFont,
    handleFontUpload,
    pushHistory,
    undo,
    redo,
    clearFormat,
    getSelectionFontState,
    getSelectionSizeState
  };
}
