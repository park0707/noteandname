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

let hooksRegistered = false;

function filterSafeInlineStyle(rawStyle: string): string {
  const safeDeclarations: string[] = [];
  rawStyle.split(';').forEach(part => {
    const colonIdx = part.indexOf(':');
    if (colonIdx === -1) return;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim();
    if (!prop || !val) return;
    if (!SAFE_CSS_PROPERTIES.has(prop)) return;
    if (DANGEROUS_CSS_VALUE_RE.test(val)) return;
    safeDeclarations.push(`${prop}: ${val}`);
  });
  return safeDeclarations.join('; ');
}

function ensureSanitizerHooks(): void {
  if (hooksRegistered || typeof window === 'undefined') return;
  hooksRegistered = true;

  DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
    const attrName = data.attrName.toLowerCase();
    if (attrName === 'style') {
      const cleaned = filterSafeInlineStyle(data.attrValue || '');
      if (cleaned) {
        data.attrValue = cleaned;
      } else {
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

/**
 * 집필실 에디터·붙여넣기·스냅샷 Diff·검색 파싱 공용 HTML 살균기.
 * 허용된 타이포그래피/서식 태그와 안전 스타일만 보존하고 스크립트·이벤트 핸들러·위험 URL을 제거합니다.
 */
export function sanitizeEditorHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  ensureSanitizerHooks();
  return DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: ALLOWED_EDITOR_TAGS,
    ALLOWED_ATTR: ALLOWED_EDITOR_ATTR,
    FORBID_TAGS: FORBIDDEN_EDITOR_TAGS,
    ALLOW_DATA_ATTR: false,
    RETURN_TRUSTED_TYPE: false,
  });
}
