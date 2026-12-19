// --- WritingSpace 및 EditorToolbar용 공통 유틸리티 함수 집합 ---
import { sanitizeEditorHtml } from '../../../lib/htmlSanitizer';

/**
 * 스냅샷 저장을 위한 타임스탬프 문자열 포맷터 (YYYY-MM-DD-HH-Min)
 */
export const formatSnapshotTimestamp = (date: Date = new Date()): string => {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}-${hh}-${min}`;
};

/**
 * 구분선 선형 스타일 문자기호 생성기 (가로폭을 채우기 위한 150자 반복)
 */
export const getLineText = (style: string): string => {
  let char = '─'; // solid default
  if (style === 'dashed') {
    char = '┄';
  } else if (style === 'double') {
    char = '═';
  }
  return char.repeat(150);
};

/**
 * 레거시 구분선 HTML 마크업을 신규 문자기호형(p.novela-divider-text)으로 변환해 주는 호환성 파서
 */
export const convertDividerHtmlToText = (html: string): string => {
  if (html.includes('class="novela-divider-text"') || html.includes('class=\'novela-divider-text\'')) {
    return html;
  }

  if (html.includes('<hr') || html.includes('novela-divider-line')) {
    let style = 'solid';
    if (html.includes('dashed')) {
      style = 'dashed';
    } else if (html.includes('double')) {
      style = 'double';
    }
    
    let widthPercent = 100;
    const widthMatch = html.match(/width:\s*(\d+)%/);
    if (widthMatch) {
      widthPercent = parseInt(widthMatch[1]) || 100;
    }
    
    let thickness = '2';
    const borderTopMatch = html.match(/border-top:\s*(\d+)px/);
    if (borderTopMatch) {
      thickness = borderTopMatch[1];
    }
    
    let align = 'center';
    if (html.includes('margin: 24px auto 24px 0') || html.includes('margin: 24px 0 24px 0') || html.includes('margin: 24px auto 24px 0;')) {
      align = 'left';
    } else if (html.includes('margin: 24px 0 24px auto') || html.includes('margin: 24px 0 24px auto;')) {
      align = 'right';
    }

    let marginStyle = 'margin: 24px auto;';
    if (align === 'left') {
      marginStyle = 'margin: 24px auto 24px 0;';
    } else if (align === 'right') {
      marginStyle = 'margin: 24px 0 24px auto;';
    }

    const lineText = getLineText(style);
    return `<p class="novela-divider-text" style="text-align: ${align}; ${marginStyle} color: #888888; font-size: ${thickness === '2' ? '16' : thickness}px; font-weight: bold; letter-spacing: 2px; overflow: hidden; white-space: nowrap; width: ${widthPercent}%; display: block;">${lineText}</p>`;
  }
  
  if (html.includes('<div') || html.includes('novela-divider-text')) {
    const textMatch = html.match(/>([^<]+)<\/div>/);
    let symbol = '◆ ◆ ◆';
    if (textMatch) {
      symbol = textMatch[1].trim();
    }
    
    let align = 'center';
    const alignMatch = html.match(/text-align:\s*(\w+)/);
    if (alignMatch) {
      align = alignMatch[1];
    }
    
    let size = '16';
    const sizeMatch = html.match(/font-size:\s*(\d+)px/);
    if (sizeMatch) {
      size = sizeMatch[1];
    }

    let marginStyle = 'margin: 24px auto;';
    if (align === 'left') {
      marginStyle = 'margin: 24px auto 24px 0;';
    } else if (align === 'right') {
      marginStyle = 'margin: 24px 0 24px auto;';
    }

    return `<p class="novela-divider-text" style="text-align: ${align}; ${marginStyle} color: #888888; font-size: ${size}px; letter-spacing: 6px; font-weight: bold; font-family: sans-serif; display: block;">${symbol}</p>`;
  }

  return html;
};

/**
 * 에디터 HTML 데이터를 원고 내보내기용 마크다운(Markdown) 포맷으로 변환하는 파서
 */
export const convertHtmlToMarkdown = (html: string): string => {
  let md = html;
  
  // blockquote 변환
  md = md.replace(/<blockquote>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const cleanInner = inner.replace(/<[^>]*>/g, '').trim();
    return `\n\n> ${cleanInner.split('\n').join('\n> ')}\n\n`;
  });
  
  // 텍스트 서식 변환
  md = md.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');
  md = md.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  md = md.replace(/<(strike|s)[^>]*>([\s\S]*?)<\/\1>/gi, '~~$2~~');
  md = md.replace(/<u>([\s\S]*?)<\/u>/gi, '<u>$1</u>');
  md = md.replace(/<br\s*\/?>/gi, '\n');
  md = md.replace(/<\/p>/gi, '\n\n');
  md = md.replace(/<\/div>/gi, '\n\n');
  
  // 기타 모든 HTML 태그 제거
  md = md.replace(/<[^>]*>/g, '');
  
  // HTML 엔티티 복원
  md = md.replace(/&nbsp;/g, ' ')
         .replace(/&lt;/g, '<')
         .replace(/&gt;/g, '>')
         .replace(/&amp;/g, '&')
         .replace(/&quot;/g, '"');
         
  return md.trim();
};

// ============================================================================
// DOM 무변이(Zero-Mutation) 텍스트 검색·하이라이트 및 HTML 태그 보호 치환 유틸리티
// ============================================================================

const activeSearchMatchRangesByInstance: { [instanceId: string]: Range[] } = {};
const activeSearchActiveRangeByInstance: { [instanceId: string]: Range | null } = {};

function flushGlobalSearchHighlights(): void {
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

  const mergedMatches: Range[] = [];
  Object.keys(activeSearchMatchRangesByInstance).forEach(key => {
    const list = activeSearchMatchRangesByInstance[key];
    if (list && list.length > 0) {
      mergedMatches.push(...list);
    }
  });

  const mergedActive: Range[] = [];
  Object.keys(activeSearchActiveRangeByInstance).forEach(key => {
    const r = activeSearchActiveRangeByInstance[key];
    if (r) {
      mergedActive.push(r);
    }
  });

  if (mergedMatches.length === 0) {
    cssWithHighlights.highlights.delete('novelflow-search-match');
  } else {
    cssWithHighlights.highlights.set('novelflow-search-match', new HighlightCtor(...mergedMatches));
  }

  if (mergedActive.length === 0) {
    cssWithHighlights.highlights.delete('novelflow-search-active');
  } else {
    cssWithHighlights.highlights.set('novelflow-search-active', new HighlightCtor(...mergedActive));
  }
}

export const syncSearchCssHighlights = (
  instanceId: string,
  allRanges: Range[],
  activeRange: Range | null
): void => {
  if (allRanges.length > 0) {
    activeSearchMatchRangesByInstance[instanceId] = allRanges;
  } else {
    delete activeSearchMatchRangesByInstance[instanceId];
  }

  if (activeRange) {
    activeSearchActiveRangeByInstance[instanceId] = activeRange;
  } else {
    delete activeSearchActiveRangeByInstance[instanceId];
  }

  flushGlobalSearchHighlights();
};

export const clearSearchCssHighlights = (instanceId: string): void => {
  delete activeSearchMatchRangesByInstance[instanceId];
  delete activeSearchActiveRangeByInstance[instanceId];
  flushGlobalSearchHighlights();
};

export const escapeRegExp = (str: string): string =>
  str.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');

/**
 * 컨테이너 내부 순수 텍스트 노드(NodeFilter.SHOW_TEXT)에서 검색어와 일치하는 모든 Range를 수집합니다.
 */
export const findTextRangesInElement = (container: HTMLElement, query: string): Range[] => {
  if (!query) return [];
  const ranges: Range[] = [];
  const regex = new RegExp(escapeRegExp(query), 'gi');
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();

  while (node) {
    const textNode = node as Text;
    const text = textNode.nodeValue || '';
    if (text.length > 0) {
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        if (match[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        try {
          const range = document.createRange();
          range.setStart(textNode, match.index);
          range.setEnd(textNode, match.index + match[0].length);
          ranges.push(range);
        } catch {
          // 오프셋 예외 방어
        }
      }
    }
    node = walker.nextNode();
  }

  return ranges;
};

const editorHtmlParser = typeof window !== 'undefined' ? new DOMParser() : null;

function parseInertHtmlBody(html: string): HTMLElement {
  const safeHtml = sanitizeEditorHtml(html);
  if (editorHtmlParser) {
    return editorHtmlParser.parseFromString(safeHtml, 'text/html').body;
  }
  const fallbackDiv = document.createElement('div');
  fallbackDiv.innerHTML = safeHtml;
  return fallbackDiv;
}

/**
 * 에디터 HTML에서 실제 표시 텍스트 기준 공백 포함/제외 글자수를 정확히 계산합니다.
 * (&amp;, &lt;, &gt;, &nbsp; 등의 HTML 엔티티를 1자로 디코딩하고, 내부 커서 유지용 \u200B는 제외)
 */
export const getPlainTextCountsFromHtml = (
  html: string
): { withSpaces: number; withoutSpaces: number } => {
  if (!html) return { withSpaces: 0, withoutSpaces: 0 };

  let plainText: string;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const tempBody = parseInertHtmlBody(html);
    plainText = (tempBody.textContent || '').replace(/\u200B/g, '');
  } else {
    plainText = html
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#0?39;/gi, "'")
      .replace(/&amp;/gi, '&')
      .replace(/\u200B/g, '');
  }

  return {
    withSpaces: plainText.length,
    withoutSpaces: plainText.replace(/\s/g, '').length,
  };
};

/**
 * HTML 문자열을 불활성 DOMParser 문서로 안전하게 파싱해 순수 텍스트 노드 기준 일치 개수를 정확히 반환합니다.
 */
export const countTextMatchesInHtml = (html: string, query: string): number => {
  if (!html || !query) return 0;
  if (!/[&<>"'\s]/.test(query) && !html.toLowerCase().includes(query.toLowerCase())) {
    return 0;
  }

  const tempBody = parseInertHtmlBody(html);
  const regex = new RegExp(escapeRegExp(query), 'gi');
  const walker = document.createTreeWalker(tempBody, NodeFilter.SHOW_TEXT);
  let count = 0;
  let node = walker.nextNode();

  while (node) {
    const text = node.nodeValue || '';
    if (text.length > 0) {
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        if (match[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }
        count += 1;
      }
    }
    node = walker.nextNode();
  }

  return count;
};

/**
 * HTML 태그·속성을 100% 보존하면서 순수 텍스트 노드만 안전하게 일괄 치환합니다.
 */
export const replaceAllTextInHtml = (
  html: string,
  query: string,
  replacement: string
): { html: string; count: number; plainTextLength: number } => {
  if (!query) {
    return {
      html,
      count: 0,
      plainTextLength: getPlainTextCountsFromHtml(html).withSpaces,
    };
  }

  const tempBody = parseInertHtmlBody(html);
  const regex = new RegExp(escapeRegExp(query), 'gi');
  const walker = document.createTreeWalker(tempBody, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node = walker.nextNode();

  while (node) {
    textNodes.push(node as Text);
    node = walker.nextNode();
  }

  let totalReplaced = 0;
  textNodes.forEach(textNode => {
    const text = textNode.nodeValue || '';
    if (!text) return;
    regex.lastIndex = 0;
    let nodeCount = 0;
    const nextText = text.replace(regex, () => {
      nodeCount += 1;
      return replacement;
    });
    if (nodeCount > 0) {
      totalReplaced += nodeCount;
      textNode.nodeValue = nextText;
    }
  });

  const plainTextLength = (tempBody.textContent || '').replace(/\u200B/g, '').length;
  return {
    html: tempBody.innerHTML,
    count: totalReplaced,
    plainTextLength,
  };
};

/**
 * 에디터 스크롤 컨테이너 내부에서 활성 검색 Range가 화면에 잘 보이도록 스크롤합니다.
 */
export const scrollRangeIntoEditorView = (editorEl: HTMLElement, range: Range): void => {
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.top === 0 && rect.bottom === 0)) return;

  const scrollContainer = editorEl.closest('.editor-scroll-container') as HTMLElement | null;
  if (!scrollContainer) return;

  const containerRect = scrollContainer.getBoundingClientRect();
  const topMargin = 72;
  const bottomMargin = 72;

  if (rect.top < containerRect.top + topMargin || rect.bottom > containerRect.bottom - bottomMargin) {
    const targetTop = Math.max(
      0,
      scrollContainer.scrollTop + (rect.top - containerRect.top) - containerRect.height * 0.35
    );
    scrollContainer.scrollTo({
      top: targetTop,
      behavior: 'smooth',
    });
  }
};

export interface ClampedPopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
}

/**
 * 트리거 요소의 DOMRect와 예상 팝오버 크기를 바탕으로
 * 활성 패널(boundaryRect) 및 브라우저 뷰포트 밖으로 절대 잘리지 않는 fixed 좌표를 계산합니다.
 */
export const computeClampedPopoverPosition = (
  triggerRect: DOMRect,
  popoverWidth: number,
  popoverMaxHeight: number,
  options?: {
    align?: 'left' | 'right';
    gap?: number;
    margin?: number;
    boundaryRect?: DOMRect | null;
  }
): ClampedPopoverPosition => {
  const align = options?.align ?? 'left';
  const gap = options?.gap ?? 6;
  const margin = options?.margin ?? 8;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;

  let minX = margin;
  let maxX = Math.max(margin, vw - popoverWidth - margin);

  const bRect = options?.boundaryRect;
  if (bRect && bRect.width >= popoverWidth + margin * 2) {
    const boundMin = Math.max(margin, bRect.left + margin);
    const boundMax = Math.min(vw - popoverWidth - margin, bRect.right - popoverWidth - margin);
    if (boundMax >= boundMin) {
      minX = boundMin;
      maxX = boundMax;
    }
  }

  const rawLeft = align === 'right' ? triggerRect.right - popoverWidth : triggerRect.left;
  const left = Math.max(minX, Math.min(maxX, rawLeft));

  const effectiveTop = bRect ? Math.max(margin, bRect.top + margin) : margin;
  const effectiveBottom = bRect ? Math.min(vh - margin, bRect.bottom - margin) : vh - margin;

  const spaceBelow = effectiveBottom - triggerRect.bottom - gap;
  const spaceAbove = triggerRect.top - gap - effectiveTop;

  let top: number;
  let maxHeight: number;

  if (spaceBelow >= Math.min(popoverMaxHeight, 180) || spaceBelow >= spaceAbove) {
    top = Math.max(effectiveTop, triggerRect.bottom + gap);
    maxHeight = Math.max(120, Math.min(popoverMaxHeight, effectiveBottom - top));
  } else {
    maxHeight = Math.max(120, Math.min(popoverMaxHeight, spaceAbove));
    const estHeight = Math.min(popoverMaxHeight, maxHeight);
    top = Math.max(effectiveTop, triggerRect.top - estHeight - gap);
  }

  return { top, left, maxHeight };
};
