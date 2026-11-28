import { useEffect, useRef, useCallback } from 'react';
import type { RefObject } from 'react';

// 화면 분할(Split View) 다중 에디터 동시 렌더링 시 경고 하이라이트 덮어쓰기 방지용 전역 레지스트리
const activeWarningRangesByInstance: { [instanceId: string]: Range[] } = {};

const BLOCK_OR_BREAK_TAGS = new Set([
  'BR',
  'P',
  'DIV',
  'BLOCKQUOTE',
  'LI',
  'TR',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
]);

function syncGlobalConsistencyHighlights() {
  if (typeof window === 'undefined' || typeof CSS === 'undefined') return;
  const cssWithHighlights = CSS as unknown as {
    highlights?: {
      set: (name: string, highlight: unknown) => void;
      delete: (name: string) => void;
    };
  };
  const HighlightCtor = (window as unknown as {
    Highlight?: new (...ranges: Range[]) => unknown;
  }).Highlight;

  if (!cssWithHighlights.highlights || !HighlightCtor) return;

  const mergedRanges: Range[] = [];
  Object.keys(activeWarningRangesByInstance).forEach(key => {
    const list = activeWarningRangesByInstance[key];
    if (list && list.length > 0) {
      mergedRanges.push(...list);
    }
  });

  if (mergedRanges.length === 0) {
    cssWithHighlights.highlights.delete('novelflow-consistency-warn');
  } else {
    cssWithHighlights.highlights.set(
      'novelflow-consistency-warn',
      new HighlightCtor(...mergedRanges)
    );
  }
}

interface NormalizedCharMapItem {
  node: Text;
  offset: number;
}

function buildNormalizedEditorTextMap(editorEl: HTMLElement): {
  normalizedText: string;
  charMap: NormalizedCharMapItem[];
} {
  const walker = document.createTreeWalker(
    editorEl,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  );
  let normalizedText = '';
  const charMap: NormalizedCharMapItem[] = [];
  let prevWasSpace = true;

  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      const el = current as Element;
      if (BLOCK_OR_BREAK_TAGS.has(el.tagName) && !prevWasSpace && charMap.length > 0) {
        normalizedText += ' ';
        charMap.push(charMap[charMap.length - 1]);
        prevWasSpace = true;
      }
    } else if (current.nodeType === Node.TEXT_NODE) {
      const textNode = current as Text;
      const raw = textNode.nodeValue || '';

      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (/\s/.test(ch)) {
          if (!prevWasSpace && charMap.length > 0) {
            normalizedText += ' ';
            charMap.push({ node: textNode, offset: i });
            prevWasSpace = true;
          }
        } else {
          normalizedText += ch;
          charMap.push({ node: textNode, offset: i });
          prevWasSpace = false;
        }
      }
    }

    current = walker.nextNode();
  }

  return { normalizedText, charMap };
}

export function useConsistencyHighlights(params: {
  editorRef: RefObject<HTMLDivElement | null>;
  activeEpisodeId: string | null;
  isDiffMode?: boolean;
}) {
  const { editorRef, activeEpisodeId, isDiffMode = false } = params;
  const instanceIdRef = useRef<string>(`cons-hl-${Math.random().toString(36).slice(2, 10)}`);
  const autoClearTimerRef = useRef<number | null>(null);

  const clearConsistencyHighlight = useCallback(() => {
    if (autoClearTimerRef.current !== null) {
      window.clearTimeout(autoClearTimerRef.current);
      autoClearTimerRef.current = null;
    }
    const instanceId = instanceIdRef.current;
    if (activeWarningRangesByInstance[instanceId]) {
      delete activeWarningRangesByInstance[instanceId];
      syncGlobalConsistencyHighlights();
    }
  }, []);

  const highlightAndScrollToQuote = useCallback(
    (evidenceQuote: string): boolean => {
      const editorEl = editorRef.current;
      if (!editorEl) return false;

      const cleanTarget = evidenceQuote
        .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (!cleanTarget) return false;

      const { normalizedText, charMap } = buildNormalizedEditorTextMap(editorEl);
      if (!normalizedText || charMap.length === 0) return false;

      let matchStart = normalizedText.indexOf(cleanTarget);
      let matchLen = cleanTarget.length;

      // 전체 문장 매칭 실패 시 앞부분 핵심 구절(22자) 폴백 탐색
      if (matchStart === -1 && cleanTarget.length > 22) {
        const prefix = cleanTarget.slice(0, 22).trim();
        matchStart = normalizedText.indexOf(prefix);
        matchLen = prefix.length;
      }

      if (matchStart === -1) return false;

      const startEntry = charMap[matchStart];
      const endEntry = charMap[Math.min(charMap.length - 1, matchStart + matchLen - 1)];
      if (!startEntry || !endEntry) return false;

      try {
        const range = document.createRange();
        range.setStart(startEntry.node, startEntry.offset);
        range.setEnd(endEntry.node, endEntry.offset + 1);

        const instanceId = instanceIdRef.current;
        activeWarningRangesByInstance[instanceId] = [range];
        syncGlobalConsistencyHighlights();

        const rect = range.getBoundingClientRect();
        const scrollContainer = editorEl.closest('.editor-scroll-container');
        if (scrollContainer && (rect.top !== 0 || rect.bottom !== 0)) {
          const containerRect = scrollContainer.getBoundingClientRect();
          const targetTop =
            scrollContainer.scrollTop +
            (rect.top - containerRect.top) -
            containerRect.height * 0.35;
          scrollContainer.scrollTo({
            top: Math.max(0, targetTop),
            behavior: 'smooth',
          });
        }

        if (autoClearTimerRef.current !== null) {
          window.clearTimeout(autoClearTimerRef.current);
        }
        autoClearTimerRef.current = window.setTimeout(() => {
          autoClearTimerRef.current = null;
          delete activeWarningRangesByInstance[instanceId];
          syncGlobalConsistencyHighlights();
        }, 8000);

        return true;
      } catch {
        return false;
      }
    },
    [editorRef]
  );

  // 회차 또는 Diff 모드 변경 시 이전 경고 하이라이트 정리
  useEffect(() => {
    clearConsistencyHighlight();
  }, [activeEpisodeId, isDiffMode, clearConsistencyHighlight]);

  // 에디터 타이핑·조합 시작 시 즉시 경고 밑줄 해제하여 집필 방해 제로 보장 (Diff 모드 복귀 시 재바인딩 포함)
  useEffect(() => {
    if (isDiffMode) return;
    const editorEl = editorRef.current;
    if (!editorEl) return;

    const handleClearOnEdit = () => {
      clearConsistencyHighlight();
    };

    editorEl.addEventListener('keydown', handleClearOnEdit);
    editorEl.addEventListener('compositionstart', handleClearOnEdit);
    return () => {
      editorEl.removeEventListener('keydown', handleClearOnEdit);
      editorEl.removeEventListener('compositionstart', handleClearOnEdit);
    };
  }, [editorRef, activeEpisodeId, isDiffMode, clearConsistencyHighlight]);

  // 언마운트 시 전역 레지스트리에서 인스턴스 제거
  useEffect(() => {
    const instanceId = instanceIdRef.current;
    return () => {
      if (autoClearTimerRef.current !== null) {
        window.clearTimeout(autoClearTimerRef.current);
      }
      delete activeWarningRangesByInstance[instanceId];
      syncGlobalConsistencyHighlights();
    };
  }, []);

  return {
    highlightAndScrollToQuote,
    clearConsistencyHighlight,
  };
}
