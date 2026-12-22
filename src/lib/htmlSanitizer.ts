import DOMPurify from 'dompurify';

const ALLOWED_EDITOR_TAGS = [
  'p',
  'div',
  'br',
  'span',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'strike',
  'del',
  'sub',
  'sup',
  'blockquote',
  'hr',
  'ul',
  'ol',
  'li',
  'a',
  'h1',
  'h2',
  'h3',
  'h4',
  'font',
];

const ALLOWED_EDITOR_ATTR = [
  'style',
  'class',
  'href',
  'target',
  'rel',
  'color',
  'face',
  'size',
  'align',
];

const FORBIDDEN_EDITOR_TAGS = [
  'script',
  'style',
  'iframe',
  'svg',
  'math',
  'object',
  'embed',
  'img',
  'form',
  'input',
  'textarea',
  'button',
  'link',
  'meta',
  'base',
];

const SAFE_CSS_PROPERTIES = new Set([
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-decoration-line',
  'text-align',
  'text-indent',
  'color',
  'background-color',
  'margin',
  'margin-left',
  'padding',
  'padding-left',
  'border',
  'line-height',
]);

const DANGEROUS_CSS_VALUE_RE = /url\s*\(|image-set\s*\(|expression\s*\(|javascript:|@import|behavior\s*:|-moz-binding|\\|\/\*/i;
const SAFE_HREF_PROTOCOL_RE = /^(?:https?:|mailto:)/i;

export interface ParsedCssColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

const CSS_NEUTRAL_NAMED_COLORS: Record<string, ParsedCssColor> = {
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  gray: { r: 128, g: 128, b: 128, a: 1 },
  grey: { r: 128, g: 128, b: 128, a: 1 },
  darkgray: { r: 169, g: 169, b: 169, a: 1 },
  darkgrey: { r: 169, g: 169, b: 169, a: 1 },
  dimgray: { r: 105, g: 105, b: 105, a: 1 },
  dimgrey: { r: 105, g: 105, b: 105, a: 1 },
  lightgray: { r: 211, g: 211, b: 211, a: 1 },
  lightgrey: { r: 211, g: 211, b: 211, a: 1 },
  silver: { r: 192, g: 192, b: 192, a: 1 },
  whitesmoke: { r: 245, g: 245, b: 245, a: 1 },
  snow: { r: 255, g: 250, b: 250, a: 1 },
  ivory: { r: 255, g: 255, b: 240, a: 1 },
  ghostwhite: { r: 248, g: 248, b: 255, a: 1 },
  gainsboro: { r: 220, g: 220, b: 220, a: 1 },
};

const EXTERNAL_PASTE_NEUTRAL_KEYWORDS = new Set([
  'windowtext',
  'canvastext',
  'buttontext',
  'inherit',
  'initial',
  'unset',
  'currentcolor',
  'transparent',
  'auto',
  'black',
  'white',
  'whitesmoke',
  'snow',
  'ivory',
  'ghostwhite',
  'gainsboro',
  'lightgray',
  'lightgrey',
]);

/**
 * CSS 색상 문자열(#rgb, #rrggbb, #rrggbbaa, rgb/rgba, 주요 무채색 키워드)을 RGBA 객체로 파싱합니다.
 */
export function parseCssColorToRgb(raw: string | null | undefined): ParsedCssColor | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s*!important\s*$/i, '').trim().toLowerCase();
  if (!cleaned || cleaned === 'transparent' || cleaned === 'inherit' || cleaned === 'initial') {
    return null;
  }

  if (cleaned in CSS_NEUTRAL_NAMED_COLORS) {
    return CSS_NEUTRAL_NAMED_COLORS[cleaned];
  }

  const hexMatch = cleaned.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hexMatch) {
    const body = hexMatch[1];
    if (body.length === 3) {
      return {
        r: parseInt(`${body[0]}${body[0]}`, 16),
        g: parseInt(`${body[1]}${body[1]}`, 16),
        b: parseInt(`${body[2]}${body[2]}`, 16),
        a: 1,
      };
    }
    const r = parseInt(body.slice(0, 2), 16);
    const g = parseInt(body.slice(2, 4), 16);
    const b = parseInt(body.slice(4, 6), 16);
    const a = body.length === 8 ? parseInt(body.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  const rgbMatch = cleaned.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*(?:,|\s)\s*(\d+(?:\.\d+)?)\s*(?:,|\s)\s*(\d+(?:\.\d+)?)(?:\s*(?:,|\/)\s*([0-9.]+))?\s*\)$/
  );
  if (rgbMatch) {
    const clampByte = (v: string) => Math.max(0, Math.min(255, Math.round(parseFloat(v))));
    const alpha = rgbMatch[4] !== undefined ? Math.max(0, Math.min(1, parseFloat(rgbMatch[4]))) : 1;
    return {
      r: clampByte(rgbMatch[1]),
      g: clampByte(rgbMatch[2]),
      b: clampByte(rgbMatch[3]),
      a: Number.isFinite(alpha) ? alpha : 1,
    };
  }

  return null;
}

/**
 * 외부 문서(Word·한글·구글문서·웹) 붙여넣기 시 다크/라이트 가독성을 해치는
 * 기본 검정/짙은 회색 또는 흰색/연회색 계열 color 여부를 판별합니다.
 * 유채색 강조 색상(#EF4444, #3B82F6 등)은 false를 반환하여 보존합니다.
 */
export function isNeutralExternalPasteColor(rawValue: string | null | undefined): boolean {
  if (!rawValue) return false;
  const cleaned = rawValue.replace(/\s*!important\s*$/i, '').trim().toLowerCase();
  if (!cleaned) return true;
  if (EXTERNAL_PASTE_NEUTRAL_KEYWORDS.has(cleaned)) return true;

  const parsed = parseCssColorToRgb(cleaned);
  if (!parsed) return false;
  if (parsed.a <= 0) return true;

  const max = Math.max(parsed.r, parsed.g, parsed.b);
  const min = Math.min(parsed.r, parsed.g, parsed.b);
  const chroma = max - min;
  const luma = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b;

  // 검정/짙은 무채색(#000~#555, rgb(0,0,0) 등) 또는 흰색/초고명도 무채색(#e5e5e5~#fff 등)
  return (chroma <= 24 && luma <= 90) || (chroma <= 24 && luma >= 210);
}

let hooksRegistered = false;
let activeStripExternalPasteColors = false;

function filterSafeInlineStyle(rawStyle: string, stripExternalPasteColors: boolean): string {
  const safeDeclarations: string[] = [];
  rawStyle.split(';').forEach(part => {
    const colonIdx = part.indexOf(':');
    if (colonIdx === -1) return;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim();
    if (!prop || !val) return;
    if (!SAFE_CSS_PROPERTIES.has(prop)) return;
    if (DANGEROUS_CSS_VALUE_RE.test(val)) return;
    if (stripExternalPasteColors) {
      if (prop === 'background-color') return;
      if (prop === 'color' && isNeutralExternalPasteColor(val)) return;
    }
    safeDeclarations.push(`${prop}: ${val}`);
  });
  return safeDeclarations.join('; ');
}

function ensureSanitizerHooks(): void {
  if (hooksRegistered || typeof window === 'undefined') return;
  hooksRegistered = true;

  DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    const attrName = data.attrName.toLowerCase();
    if (attrName === 'style') {
      const cleaned = filterSafeInlineStyle(data.attrValue || '', activeStripExternalPasteColors);
      if (cleaned) {
        data.attrValue = cleaned;
      } else {
        data.keepAttr = false;
      }
    } else if (attrName === 'color' && activeStripExternalPasteColors && node.tagName === 'FONT') {
      if (isNeutralExternalPasteColor(data.attrValue || '')) {
        data.keepAttr = false;
      }
    } else if (attrName === 'class') {
      // 임의 CSS 클래스 주입은 차단하고, 레거시 구분선 단일 토큰(novela-divider-text)만 엄격 화이트리스트 허용
      const tokens = (data.attrValue || '').trim().split(/\s+/);
      if (tokens.includes('novela-divider-text')) {
        data.attrValue = 'novela-divider-text';
      } else {
        data.keepAttr = false;
      }
    } else if (attrName === 'href') {
      const trimmed = (data.attrValue || '').trim();
      if (!SAFE_HREF_PROTOCOL_RE.test(trimmed)) {
        data.keepAttr = false;
      }
    }
  });

  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (node.tagName === 'A') {
      const rawTarget = node.getAttribute('target');
      if (rawTarget !== null) {
        const normalizedTarget = rawTarget.trim().toLowerCase();
        if (normalizedTarget === '_blank') {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer');
        } else if (normalizedTarget === '_self') {
          node.setAttribute('target', '_self');
        } else {
          node.removeAttribute('target');
        }
      }
    }
  });
}

export interface SanitizeEditorHtmlOptions {
  /** 외부 붙여넣기 전용: 중립 검정/흰색 color 및 모든 background-color를 제거합니다. */
  stripExternalPasteColors?: boolean;
}

/**
 * 집필실 에디터·붙여넣기·스냅샷 Diff·검색 파싱 공용 HTML 살균기.
 * 허용된 타이포그래피/서식 태그와 안전 스타일만 보존하고 스크립트·이벤트 핸들러·위험 URL을 제거합니다.
 */
export function sanitizeEditorHtml(
  rawHtml: string,
  options?: SanitizeEditorHtmlOptions
): string {
  if (!rawHtml) return '';
  ensureSanitizerHooks();
  const prevFlag = activeStripExternalPasteColors;
  activeStripExternalPasteColors = Boolean(options?.stripExternalPasteColors);
  try {
    return DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: ALLOWED_EDITOR_TAGS,
      ALLOWED_ATTR: ALLOWED_EDITOR_ATTR,
      FORBID_TAGS: FORBIDDEN_EDITOR_TAGS,
      ALLOW_DATA_ATTR: false,
      RETURN_TRUSTED_TYPE: false,
    });
  } finally {
    activeStripExternalPasteColors = prevFlag;
  }
}
