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

const SEARCH_BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'BR',
  'LI',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HR',
  'TR',
  'TD',
  'TH',
]);

interface TextSegmentRun {
  node: Text;
  start: number;
  end: number;
  charOffsets?: number[];
}

interface BlockTextSegment {
  text: string;
  runs: TextSegmentRun[];
}

function getRunLocalStartOffset(run: TextSegmentRun, virtualIndex: number): number {
  const rel = virtualIndex - run.start;
  if (run.charOffsets) {
    return run.charOffsets[rel] ?? (run.node.nodeValue?.length ?? 0);
  }
  return rel;
}

function getRunLocalEndOffset(run: TextSegmentRun, virtualEndIndex: number): number {
  const relEnd = virtualEndIndex - run.start;
  if (run.charOffsets) {
    if (relEnd <= 0) return run.charOffsets[0] ?? 0;
    const lastCharIdx = run.charOffsets[relEnd - 1];
    return lastCharIdx !== undefined ? lastCharIdx + 1 : (run.node.nodeValue?.length ?? 0);
  }
  return relEnd;
}

/**
 * 블록 태그 경계(P, DIV, BR 등)는 분리하되, 동일 블록 내 인라인 태그(<b>주</b>인공 등)로
 * 분절된 텍스트 노드는 하나의 가상 문자열과 원본 오프셋 맵으로 연결합니다. (\u200B 제외)
 */
function collectBlockTextSegments(root: HTMLElement): BlockTextSegment[] {
  const segments: BlockTextSegment[] = [];
  let currentText = '';
  let currentRuns: TextSegmentRun[] = [];

  const flushSegment = () => {
    if (currentText.length > 0 && currentRuns.length > 0) {
      segments.push({ text: currentText, runs: currentRuns });
    }
    currentText = '';
    currentRuns = [];
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      const raw = textNode.nodeValue || '';
      if (!raw) return;

      if (raw.includes('\u200B')) {
        let filtered = '';
        const charOffsets: number[] = [];
        for (let i = 0; i < raw.length; i++) {
          if (raw[i] !== '\u200B') {
            filtered += raw[i];
            charOffsets.push(i);
          }
        }
        if (filtered.length > 0) {
          const start = currentText.length;
          currentText += filtered;
          currentRuns.push({
            node: textNode,
            start,
            end: currentText.length,
            charOffsets,
          });
        }
      } else {
        const start = currentText.length;
        currentText += raw;
        currentRuns.push({
          node: textNode,
          start,
          end: currentText.length,
        });
      }
      return;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const isBlock = SEARCH_BLOCK_TAGS.has(el.tagName);
      if (isBlock) flushSegment();
      for (let child = el.firstChild; child; child = child.nextSibling) {
        walk(child);
      }
      if (isBlock) flushSegment();
    }
  };

  for (let child = root.firstChild; child; child = child.nextSibling) {
    walk(child);
  }
  flushSegment();

  return segments;
}

/**
 * 컨테이너 내부에서 인라인 태그로 분절된 텍스트(<b>주</b>인공 등)까지 포함해
 * 검색어와 일치하는 모든 Range를 수집합니다. (문단/블록 경계 교차 매칭은 방지)
 */
export const findTextRangesInElement = (container: HTMLElement, query: string): Range[] => {
  if (!query) return [];
  const ranges: Range[] = [];
  const regex = new RegExp(escapeRegExp(query), 'gi');
  const segments = collectBlockTextSegments(container);

  for (const seg of segments) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(seg.text)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      const matchStart = match.index;
      const matchEnd = matchStart + match[0].length;

      let startRun: TextSegmentRun | null = null;
      let endRun: TextSegmentRun | null = null;
      for (let i = 0; i < seg.runs.length; i++) {
        const run = seg.runs[i];
        if (!startRun && run.end > matchStart && run.start <= matchStart) {
          startRun = run;
        }
        if (run.start < matchEnd && run.end >= matchEnd) {
          endRun = run;
          break;
        }
      }

      if (startRun && endRun) {
        try {
          const range = document.createRange();
          range.setStart(startRun.node, getRunLocalStartOffset(startRun, matchStart));
          range.setEnd(endRun.node, getRunLocalEndOffset(endRun, matchEnd));
          ranges.push(range);
        } catch {
          // 오프셋 예외 방어
        }
      }
    }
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

const MAX_BLOCK_TEXT_CACHE = 200;
const blockTextCache: { [html: string]: string[] } = Object.create(null);
const blockTextCacheKeys: string[] = [];

function extractBlockTextsFallback(html: string): string[] {
  const blockSeparated = html
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6]|hr|tr|td|th)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\u200B/g, '');
  return blockSeparated.split('\n').filter(Boolean);
}

function getCachedBlockTextsFromHtml(html: string): string[] {
  if (Object.prototype.hasOwnProperty.call(blockTextCache, html)) {
    return blockTextCache[html];
  }

  const texts =
    typeof window !== 'undefined' && typeof document !== 'undefined'
      ? collectBlockTextSegments(parseInertHtmlBody(html)).map(seg => seg.text)
      : extractBlockTextsFallback(html);

  if (blockTextCacheKeys.length >= MAX_BLOCK_TEXT_CACHE) {
    const oldest = blockTextCacheKeys.shift();
    if (oldest !== undefined) {
      delete blockTextCache[oldest];
    }
  }
  blockTextCache[html] = texts;
  blockTextCacheKeys.push(html);

  return texts;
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
 * HTML 문자열의 블록 평문 캐시를 활용해 인라인 태그 분할 단어(<b>주</b>인공)까지 포함하여
 * 검색어 일치 개수를 고속으로 반환합니다.
 */
export const countTextMatchesInHtml = (html: string, query: string): number => {
  if (!html || !query) return 0;

  const segments = getCachedBlockTextsFromHtml(html);
  if (segments.length === 0) return 0;

  const regex = new RegExp(escapeRegExp(query), 'gi');
  let count = 0;

  for (let i = 0; i < segments.length; i++) {
    const text = segments[i];
    if (text.length < query.length) continue;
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

  return count;
};

/**
 * HTML 태그·속성을 보존하면서 인라인 태그로 분절된 텍스트까지 포함해 안전하게 일괄 치환합니다.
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
  const segments = collectBlockTextSegments(tempBody);

  let totalReplaced = 0;

  for (const seg of segments) {
    const matches: Array<{ start: number; end: number }> = [];
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(seg.text)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      matches.push({ start: match.index, end: match.index + match[0].length });
    }

    if (matches.length === 0) continue;
    totalReplaced += matches.length;

    // 뒤에서 앞으로 치환하여 동일 텍스트 노드 내 선행 오프셋 무결성 유지
    for (let mIdx = matches.length - 1; mIdx >= 0; mIdx--) {
      const { start: matchStart, end: matchEnd } = matches[mIdx];
      const overlappingRuns: TextSegmentRun[] = [];
      for (let rIdx = 0; rIdx < seg.runs.length; rIdx++) {
        const run = seg.runs[rIdx];
        if (run.end > matchStart && run.start < matchEnd) {
          overlappingRuns.push(run);
        }
      }

      for (let oIdx = overlappingRuns.length - 1; oIdx >= 0; oIdx--) {
        const run = overlappingRuns[oIdx];
        const overlapStart = Math.max(matchStart, run.start);
        const overlapEnd = Math.min(matchEnd, run.end);
        const localStart = getRunLocalStartOffset(run, overlapStart);
        const localEnd = getRunLocalEndOffset(run, overlapEnd);
        const currentVal = run.node.nodeValue || '';
        const insertStr = oIdx === 0 ? replacement : '';
        run.node.nodeValue =
          currentVal.slice(0, localStart) + insertStr + currentVal.slice(localEnd);
      }
    }
  }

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
