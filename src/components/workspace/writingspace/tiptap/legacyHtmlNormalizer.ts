import {
  sanitizeEditorHtml,
  isNeutralExternalPasteColor,
} from '../../../../lib/htmlSanitizer';

const BLOCK_TAG_NAMES = new Set([
  'P',
  'DIV',
  'BLOCKQUOTE',
  'UL',
  'OL',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HR',
  'PRE',
]);

const HEADING_TAG_NAMES = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

const LEGACY_FONT_SIZE_MAP: Record<string, string> = {
  '1': '10px',
  '2': '13px',
  '3': '16px',
  '4': '18px',
  '5': '24px',
  '6': '32px',
  '7': '48px',
};

const INDENT_STEP_PX = 40;
const MAX_INDENT_LEVEL = 6;
const VALID_TEXT_ALIGNS = new Set(['left', 'center', 'right', 'justify']);

let cachedDomParser: DOMParser | null = null;

function getDomParser(): DOMParser | null {
  if (cachedDomParser) return cachedDomParser;
  if (typeof DOMParser !== 'undefined') {
    cachedDomParser = new DOMParser();
    return cachedDomParser;
  }
  return null;
}

function parseCssLengthToPx(rawValue: string): number {
  const trimmed = rawValue.trim().toLowerCase();
  if (!trimmed || trimmed === '0' || trimmed === 'auto') return 0;

  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(px|em|rem|pt)?$/);
  if (!match) return 0;

  const num = parseFloat(match[1]);
  if (!Number.isFinite(num) || num <= 0) return 0;

  const unit = match[2] || 'px';
  if (unit === 'em' || unit === 'rem') return num * 16;
  if (unit === 'pt') return num * (4 / 3);
  return num;
}

/**
 * 인라인 style 문자열에서 margin-left 또는 4값 margin 축약형의 좌측 여백(px)을 추출합니다.
 */
export function extractLeftMarginPxFromStyle(rawStyle: string | null | undefined): number {
  if (!rawStyle) return 0;

  let leftPx = 0;
  const declarations = rawStyle.split(';');

  for (let i = 0; i < declarations.length; i++) {
    const part = declarations[i];
    const colonIdx = part.indexOf(':');
    if (colonIdx === -1) continue;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim();
    if (!val) continue;

    if (prop === 'margin-left') {
      const parsed = parseCssLengthToPx(val);
      if (parsed > 0) leftPx = parsed;
    } else if (prop === 'padding-left') {
      const parsed = parseCssLengthToPx(val);
      if (parsed >= 20) leftPx = parsed;
    } else if (prop === 'margin') {
      const tokens = val.split(/\s+/).filter(Boolean);
      if (tokens.length === 4) {
        const topPx = parseCssLengthToPx(tokens[0]);
        const parsedLeft = parseCssLengthToPx(tokens[3]);
        if (parsedLeft > 0 && parsedLeft !== topPx) {
          leftPx = parsedLeft;
        }
      }
    }
  }

  return leftPx;
}

/**
 * 구형 들여쓰기 명령이 생성한 <blockquote style="margin: ..."> 여부를 판별합니다.
 * 순수 인용구(<blockquote>)는 margin 스타일이 없으므로 false를 반환해 보존합니다.
 */
function isLegacyIndentBlockquote(el: HTMLElement): boolean {
  if (el.tagName !== 'BLOCKQUOTE') return false;
  const rawStyle = el.getAttribute('style') || '';
  return /(?:^|;)\s*margin(?:-left)?\s*:/i.test(rawStyle);
}

function getIndentLevelFromMarginPx(px: number): number {
  if (px <= 0) return 0;
  return Math.min(MAX_INDENT_LEVEL, Math.max(1, Math.round(px / INDENT_STEP_PX)));
}

function getElementTextAlign(el: HTMLElement): string | null {
  const styleAlign = (el.style.textAlign || '').trim().toLowerCase();
  if (VALID_TEXT_ALIGNS.has(styleAlign)) return styleAlign;

  const attrAlign = (el.getAttribute('align') || '').trim().toLowerCase();
  if (VALID_TEXT_ALIGNS.has(attrAlign)) return attrAlign;

  return null;
}

function applyBlockStyles(
  el: HTMLElement,
  textAlign: string | null,
  indentLevel: number
): void {
  if (textAlign && VALID_TEXT_ALIGNS.has(textAlign)) {
    el.style.textAlign = textAlign;
  }
  if (indentLevel > 0) {
    const clamped = Math.min(MAX_INDENT_LEVEL, Math.max(1, indentLevel));
    el.style.marginLeft = `${clamped * INDENT_STEP_PX}px`;
  }
}

function hasBlockElementChild(el: Element): boolean {
  for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
    if (BLOCK_TAG_NAMES.has(child.tagName)) return true;
  }
  return false;
}

/**
 * 1단계: 모든 <font color/face/size> 태그를 TipTap TextStyle이 파싱 가능한 <span style="...">로 변환합니다.
 */
function convertLegacyFontTags(
  root: HTMLElement,
  doc: Document,
  stripExternalPasteColors = false
): void {
  const fonts = Array.from(root.querySelectorAll('font'));
  // 안쪽 노드부터 처리(reverse)하여 중첩 <font> 구조를 안전하게 변환
  for (let i = fonts.length - 1; i >= 0; i--) {
    const fontEl = fonts[i];
    const span = doc.createElement('span');

    const existingStyle = fontEl.getAttribute('style');
    if (existingStyle) {
      span.setAttribute('style', existingStyle);
    }

    const colorAttr = fontEl.getAttribute('color')?.trim();
    if (
      colorAttr &&
      !span.style.color &&
      (!stripExternalPasteColors || !isNeutralExternalPasteColor(colorAttr))
    ) {
      span.style.color = colorAttr;
    }

    const faceAttr = fontEl.getAttribute('face')?.trim();
    if (faceAttr && !span.style.fontFamily) {
      span.style.fontFamily = faceAttr;
    }

    const sizeAttr = fontEl.getAttribute('size')?.trim();
    if (sizeAttr && !span.style.fontSize) {
      const mapped = LEGACY_FONT_SIZE_MAP[sizeAttr];
      if (mapped) {
        span.style.fontSize = mapped;
      } else if (/^\d+(?:\.\d+)?px$/i.test(sizeAttr)) {
        span.style.fontSize = sizeAttr;
      }
    }

    while (fontEl.firstChild) {
      span.appendChild(fontEl.firstChild);
    }

    fontEl.parentNode?.replaceChild(span, fontEl);
  }
}

/**
 * 2단계: \u200B(제로폭 공백) 텍스트와 이로 인해 비어 버린 <span>\u200B</span>을 제거합니다.
 */
function stripZeroWidthSpaces(root: HTMLElement, doc: Document): void {
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    textNodes.push(current as Text);
    current = walker.nextNode();
  }

  for (let i = 0; i < textNodes.length; i++) {
    const textNode = textNodes[i];
    const raw = textNode.nodeValue || '';
    if (!raw.includes('\u200B')) continue;

    const cleaned = raw.replace(/\u200B/g, '');
    if (cleaned.length === 0) {
      const parent = textNode.parentElement;
      textNode.parentNode?.removeChild(textNode);

      // 비워진 인라인 <span> 체인 정리 (블록 요소는 유지)
      let cursor = parent;
      while (
        cursor &&
        cursor !== root &&
        cursor.tagName === 'SPAN' &&
        cursor.childNodes.length === 0
      ) {
        const nextParent = cursor.parentElement;
        cursor.parentNode?.removeChild(cursor);
        cursor = nextParent;
      }
    } else {
      textNode.nodeValue = cleaned;
    }
  }
}

/**
 * 문단/DIV 블록 자체에 붙은 인라인 텍스트 스타일(color, font-size, font-family, background-color)을
 * TipTap TextStyle이 파싱할 수 있도록 내부 <span>으로 승격합니다.
 */
function hoistBlockTextStylesToSpan(blockEl: HTMLElement, doc: Document): void {
  const color = blockEl.style.color || '';
  const fontSize = blockEl.style.fontSize || '';
  const fontFamily = blockEl.style.fontFamily || '';
  const backgroundColor = blockEl.style.backgroundColor || '';

  if ((!color && !fontSize && !fontFamily && !backgroundColor) || blockEl.childNodes.length === 0) {
    return;
  }

  const singleChildSpan =
    blockEl.childNodes.length === 1 && blockEl.firstElementChild?.tagName === 'SPAN'
      ? (blockEl.firstElementChild as HTMLElement)
      : null;

  if (singleChildSpan) {
    if (color && !singleChildSpan.style.color) singleChildSpan.style.color = color;
    if (fontSize && !singleChildSpan.style.fontSize) singleChildSpan.style.fontSize = fontSize;
    if (fontFamily && !singleChildSpan.style.fontFamily) singleChildSpan.style.fontFamily = fontFamily;
    if (backgroundColor && !singleChildSpan.style.backgroundColor) {
      singleChildSpan.style.backgroundColor = backgroundColor;
    }
    return;
  }

  const span = doc.createElement('span');
  if (color) span.style.color = color;
  if (fontSize) span.style.fontSize = fontSize;
  if (fontFamily) span.style.fontFamily = fontFamily;
  if (backgroundColor) span.style.backgroundColor = backgroundColor;
  while (blockEl.firstChild) {
    span.appendChild(blockEl.firstChild);
  }
  blockEl.appendChild(span);
}

/**
 * p.novela-divider-text 구분선의 클래스, text-align 및 텍스트 색상/크기/폰트를 보존합니다.
 */
function normalizeDividerParagraph(
  p: HTMLElement,
  doc: Document,
  resolvedAlign: string | null,
  resolvedIndentLevel: number
): void {
  const align = resolvedAlign ?? getElementTextAlign(p);
  const indentLevel =
    resolvedIndentLevel > 0
      ? resolvedIndentLevel
      : getIndentLevelFromMarginPx(extractLeftMarginPxFromStyle(p.getAttribute('style')));

  p.classList.add('novela-divider-text');
  p.removeAttribute('align');
  hoistBlockTextStylesToSpan(p, doc);

  p.removeAttribute('style');
  applyBlockStyles(p, align, indentLevel);
}

/**
 * 블록 컨테이너(body, indent blockquote, wrapper div)의 자식을 재귀적으로 정규화하여
 * 블록 요소 목록으로 평탄화합니다.
 */
function normalizeBlockContainerChildren(
  container: HTMLElement,
  doc: Document,
  inheritedIndentLevel: number,
  inheritedTextAlign: string | null,
  wrapLooseInline: boolean
): Node[] {
  const result: Node[] = [];
  let inlineBuffer: Node[] = [];

  const children = Array.from(container.childNodes);
  const containsAnyBlock = children.some(
    child => child.nodeType === Node.ELEMENT_NODE && BLOCK_TAG_NAMES.has((child as Element).tagName)
  );
  const shouldWrapInline =
    wrapLooseInline || containsAnyBlock || inheritedIndentLevel > 0 || Boolean(inheritedTextAlign);

  const flushInlineBuffer = () => {
    if (inlineBuffer.length === 0) return;

    const hasMeaningful = inlineBuffer.some(node => {
      if (node.nodeType === Node.TEXT_NODE) {
        return (node.nodeValue || '').length > 0;
      }
      return true;
    });

    if (!hasMeaningful) {
      inlineBuffer = [];
      return;
    }

    if (shouldWrapInline) {
      const p = doc.createElement('p');
      applyBlockStyles(p, inheritedTextAlign, inheritedIndentLevel);
      inlineBuffer.forEach(n => p.appendChild(n));
      result.push(p);
    } else {
      inlineBuffer.forEach(n => result.push(n));
    }
    inlineBuffer = [];
  };

  for (let i = 0; i < children.length; i++) {
    const child = children[i];

    if (child.nodeType !== Node.ELEMENT_NODE) {
      // 블록 사이의 순수 줄바꿈 공백 텍스트 노드는 빈 문단으로 오인되지 않도록 건너뜀
      if (
        child.nodeType === Node.TEXT_NODE &&
        containsAnyBlock &&
        inlineBuffer.length === 0 &&
        /^[\r\n\t ]+$/.test(child.nodeValue || '')
      ) {
        continue;
      }
      inlineBuffer.push(child);
      continue;
    }

    const el = child as HTMLElement;
    const tag = el.tagName;

    if (!BLOCK_TAG_NAMES.has(tag)) {
      inlineBuffer.push(el);
      continue;
    }

    flushInlineBuffer();

    // 1) 구형 들여쓰기 산출물인 <blockquote style="margin: ..."> 언랩 및 들여쓰기 누적
    if (isLegacyIndentBlockquote(el)) {
      const rawPx = extractLeftMarginPxFromStyle(el.getAttribute('style'));
      const addedLevel = rawPx > 0 ? getIndentLevelFromMarginPx(rawPx) : 1;
      const nextIndent = Math.min(MAX_INDENT_LEVEL, inheritedIndentLevel + addedLevel);
      const nextAlign = getElementTextAlign(el) ?? inheritedTextAlign;
      const flattened = normalizeBlockContainerChildren(el, doc, nextIndent, nextAlign, true);
      if (flattened.length === 0) {
        const emptyP = doc.createElement('p');
        applyBlockStyles(emptyP, nextAlign, nextIndent);
        result.push(emptyP);
      } else {
        flattened.forEach(n => result.push(n));
      }
      continue;
    }

    // 2) 순수 인용구 <blockquote>: 보존하되 내부 <div/indent>는 정리
    if (tag === 'BLOCKQUOTE') {
      const innerNodes = normalizeBlockContainerChildren(el, doc, 0, null, true);
      el.innerHTML = '';
      innerNodes.forEach(n => el.appendChild(n));
      result.push(el);
      continue;
    }

    // 3) 블록 <div> → <p> 승격 (정렬·들여쓰기 보존; 중첩 블록 포함 시 평탄화)
    if (tag === 'DIV') {
      const ownAlign = getElementTextAlign(el) ?? inheritedTextAlign;
      const ownIndentPx = extractLeftMarginPxFromStyle(el.getAttribute('style'));
      const ownIndentLevel = Math.min(
        MAX_INDENT_LEVEL,
        inheritedIndentLevel + getIndentLevelFromMarginPx(ownIndentPx)
      );

      if (hasBlockElementChild(el)) {
        const flattened = normalizeBlockContainerChildren(el, doc, ownIndentLevel, ownAlign, true);
        flattened.forEach(n => result.push(n));
      } else {
        const p = doc.createElement('p');
        if (el.classList.contains('novela-divider-text')) {
          p.classList.add('novela-divider-text');
        }
        const ownStyle = el.getAttribute('style');
        if (ownStyle) {
          p.setAttribute('style', ownStyle);
        }
        while (el.firstChild) {
          p.appendChild(el.firstChild);
        }
        if (p.classList.contains('novela-divider-text')) {
          normalizeDividerParagraph(p, doc, ownAlign, ownIndentLevel);
        } else {
          hoistBlockTextStylesToSpan(p, doc);
          p.removeAttribute('style');
          applyBlockStyles(p, ownAlign, ownIndentLevel);
        }
        result.push(p);
      }
      continue;
    }

    // 4) <p> / <h1>~<h6>: 정렬·들여쓰기 정규화 및 구분선 클래스 보존
    if (tag === 'P' || HEADING_TAG_NAMES.has(tag)) {
      const ownAlign = getElementTextAlign(el) ?? inheritedTextAlign;
      const ownIndentPx = extractLeftMarginPxFromStyle(el.getAttribute('style'));
      const ownIndentLevel = Math.min(
        MAX_INDENT_LEVEL,
        inheritedIndentLevel + getIndentLevelFromMarginPx(ownIndentPx)
      );

      if (tag === 'P' && el.classList.contains('novela-divider-text')) {
        normalizeDividerParagraph(el, doc, ownAlign, ownIndentLevel);
      } else {
        hoistBlockTextStylesToSpan(el, doc);
        el.removeAttribute('align');
        el.removeAttribute('style');
        applyBlockStyles(el, ownAlign, ownIndentLevel);
      }
      result.push(el);
      continue;
    }

    // 5) 기타 블록(<ul>, <ol>, <hr>, <pre> 등)은 구조 보존
    result.push(el);
  }

  flushInlineBuffer();

  return result;
}

/**
 * 기존 구형 contentEditable 기반 DB 원고 HTML을
 * TipTap v3(ProseMirror) 스키마가 무손실 파싱할 수 있는 표준 HTML로 정규화합니다.
 *
 * 처리 규칙:
 * 1. <font color/face/size> → <span style="color:...; font-family:...; font-size:...">
 * 2. <blockquote style="margin: ..."> (구형 들여쓰기) → <p style="margin-left: ..."> (순수 <blockquote>는 보존)
 * 3. 최상위/블록 <div>의 text-align / margin-left를 <p>로 승격 보존
 * 4. \u200B 및 빈 <span>\u200B</span> 제거
 * 5. p.novela-divider-text 구분선 클래스 및 정렬 보존
 */
export interface NormalizeLegacyHtmlOptions {
  /** 외부 붙여넣기 전용: 중립 검정/흰색 color 및 모든 background-color 정제 */
  stripExternalPasteColors?: boolean;
}

export function normalizeLegacyHtmlForTiptap(
  rawHtml: string,
  options?: NormalizeLegacyHtmlOptions
): string {
  if (!rawHtml) return '';

  // 브라우저 환경(DOMParser 지원)에서는 정밀 DOM 변환 수행
  const parser = getDomParser();
  if (parser) {
    const parsedDoc = parser.parseFromString(rawHtml, 'text/html');
    const body = parsedDoc.body;

    convertLegacyFontTags(body, parsedDoc, Boolean(options?.stripExternalPasteColors));
    stripZeroWidthSpaces(body, parsedDoc);

    const normalizedNodes = normalizeBlockContainerChildren(body, parsedDoc, 0, null, false);
    body.innerHTML = '';
    normalizedNodes.forEach(node => body.appendChild(node));

    return body.innerHTML;
  }

  // 비브라우저 환경 최소 폴백 (단위 검증/SSR 방어)
  return rawHtml.replace(/\u200B/g, '');
}

/**
 * XSS 살균(DOMPurify) 후 TipTap 호환 HTML 정규화를 수행하는 이중 방어 파이프라인.
 * 붙여넣기(transformPastedHTML) 및 회차 본문 하이드레이션(setContent) 공용 진입점입니다.
 */
export function sanitizeAndNormalizeEditorHtml(
  rawHtml: string,
  options?: NormalizeLegacyHtmlOptions
): string {
  if (!rawHtml) return '';
  const sanitized = sanitizeEditorHtml(rawHtml, {
    stripExternalPasteColors: options?.stripExternalPasteColors,
  });
  return normalizeLegacyHtmlForTiptap(sanitized, options);
}
