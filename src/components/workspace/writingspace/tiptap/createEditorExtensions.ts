import { Extension } from '@tiptap/core';
import type { AnyExtension } from '@tiptap/core';
import type { EditorProps } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import {
  TextStyle,
  Color,
  BackgroundColor,
  FontSize,
  FontFamily,
} from '@tiptap/extension-text-style';
import TextAlign from '@tiptap/extension-text-align';
import { Placeholder } from '@tiptap/extensions';
import { Indent } from './indentExtension';
import { sanitizeAndNormalizeEditorHtml } from './legacyHtmlNormalizer';
import { SearchHighlightExtension } from './searchHighlightExtension';
import { EntityHighlightExtension } from './entityHighlightExtension';
import { StoredMarkCaretExtension } from './storedMarkCaretExtension';

const SAFE_LINK_URI_RE = /^(?:https?:|mailto:)/i;

/**
 * 레거시 문자기호형 구분선(p.novela-divider-text)의 클래스를
 * ProseMirror Paragraph 노드 속성으로 무손실 보존하는 경량 확장입니다.
 */
const DividerParagraphAttr = Extension.create({
  name: 'dividerParagraphAttr',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph'],
        attributes: {
          isDivider: {
            default: false,
            parseHTML: (element: HTMLElement) => element.classList.contains('novela-divider-text'),
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.isDivider ? { class: 'novela-divider-text' } : {},
          },
        },
      },
    ];
  },
});

export interface CreateEditorExtensionsOptions {
  placeholder?: string;
  extraExtensions?: AnyExtension[];
}

/**
 * 집필실 TipTap(MIT) 에디터의 표준 확장 세트를 생성합니다.
 * - StarterKit: Document/Paragraph/Text/HardBreak/Bold/Italic/Underline/Strike/Link/Blockquote/Heading/List/HorizontalRule/UndoRedo
 * - TextStyle + Color + BackgroundColor + FontSize + FontFamily
 * - TextAlign (left/center/right/justify)
 * - Indent (paragraph/heading margin-left 0..6단계)
 * - DividerParagraphAttr (p.novela-divider-text 보존)
 * - Placeholder
 */
export function createEditorExtensions(
  options?: CreateEditorExtensionsOptions
): AnyExtension[] {
  const placeholderText = options?.placeholder ?? '내용을 입력하세요...';
  const extraExtensions = options?.extraExtensions ?? [];

  return [
    StarterKit.configure({
      heading: {
        levels: [1, 2, 3, 4],
      },
      undoRedo: {
        depth: 200,
        newGroupDelay: 500,
      },
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: false,
        HTMLAttributes: {
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        isAllowedUri: (url: string) => SAFE_LINK_URI_RE.test(url.trim()),
      },
    }),
    TextStyle,
    Color,
    BackgroundColor,
    FontSize,
    FontFamily,
    TextAlign.configure({
      types: ['heading', 'paragraph'],
      alignments: ['left', 'center', 'right', 'justify'],
    }),
    Indent.configure({
      types: ['paragraph', 'heading'],
      minLevel: 0,
      maxLevel: 6,
      stepPx: 40,
    }),
    DividerParagraphAttr,
    SearchHighlightExtension,
    EntityHighlightExtension,
    StoredMarkCaretExtension,
    Placeholder.configure({
      placeholder: placeholderText,
    }),
    ...extraExtensions,
  ];
}

/**
 * TipTap EditorProps 팩토리:
 * 외부 HTML 붙여넣기 시 DOMPurify XSS 살균 → 레거시 HTML 정규화 이중 방어를 적용합니다.
 */
export function createTiptapEditorProps(options?: {
  className?: string;
  spellcheck?: boolean;
}): EditorProps {
  const editorClassName =
    options?.className ??
    'w-full h-auto outline-none min-h-[400px] novela-editor-content';
  const spellcheckAttr = options?.spellcheck ? 'true' : 'false';

  return {
    attributes: {
      class: editorClassName,
      spellcheck: spellcheckAttr,
    },
    transformPastedHTML(html: string): string {
      // ProseMirror(집필실) 내부 복사 HTML의 data-pm-slice 표식으로 내부 강조색/형광펜을 보존하고,
      // 외부 문서(Word·한글·구글문서·웹) 붙여넣기에서만 중립 검정/흰색 color 및 background-color를 제거합니다.
      // DOMPurify XSS 살균은 양쪽 모두 동일하게 강제 실행됩니다.
      const isInternalProseMirrorPaste = /\bdata-pm-slice\s*=/i.test(html);
      return sanitizeAndNormalizeEditorHtml(html, {
        stripExternalPasteColors: !isInternalProseMirrorPaste,
      });
    },
  };
}
