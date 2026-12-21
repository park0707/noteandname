import { Extension } from '@tiptap/core';
import { extractLeftMarginPxFromStyle } from './legacyHtmlNormalizer';

export interface IndentOptions {
  types: string[];
  minLevel: number;
  maxLevel: number;
  stepPx: number;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    indent: {
      /**
       * 선택된 문단/제목 블록의 들여쓰기 단계를 1단계 증가시킵니다.
       */
      indent: () => ReturnType;
      /**
       * 선택된 문단/제목 블록의 들여쓰기 단계를 1단계 감소시킵니다.
       */
      outdent: () => ReturnType;
    };
  }
}

/**
 * paragraph / heading 노드에 indent 속성(margin-left)과
 * indent() / outdent() 커맨드를 추가하는 TipTap 커스텀 확장입니다.
 * 기존 execCommand('indent')의 <blockquote> 오남용을 대체합니다.
 */
export const Indent = Extension.create<IndentOptions>({
  name: 'indent',

  addOptions() {
    return {
      types: ['paragraph', 'heading'],
      minLevel: 0,
      maxLevel: 6,
      stepPx: 40,
    };
  },

  addGlobalAttributes() {
    const { types, minLevel, maxLevel, stepPx } = this.options;

    return [
      {
        types,
        attributes: {
          indent: {
            default: minLevel,
            parseHTML: (element: HTMLElement) => {
              const rawMarginPx = extractLeftMarginPxFromStyle(element.getAttribute('style'));
              if (rawMarginPx <= 0) return minLevel;
              const level = Math.round(rawMarginPx / stepPx);
              return Math.min(maxLevel, Math.max(minLevel, level));
            },
            renderHTML: (attributes: Record<string, unknown>) => {
              const rawLevel = typeof attributes.indent === 'number' ? attributes.indent : minLevel;
              const clamped = Math.min(maxLevel, Math.max(minLevel, Math.round(rawLevel)));
              if (clamped <= minLevel) {
                return {};
              }
              return {
                style: `margin-left: ${clamped * stepPx}px`,
              };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    const updateIndentByDelta =
      (delta: number) =>
      ({
        tr,
        state,
        dispatch,
      }: {
        tr: import('@tiptap/pm/state').Transaction;
        state: import('@tiptap/pm/state').EditorState;
        dispatch?: (tr: import('@tiptap/pm/state').Transaction) => void;
      }) => {
        const { selection } = state;
        const { from, to } = selection;
        const { types, minLevel, maxLevel } = this.options;
        let changed = false;

        tr.doc.nodesBetween(from, to, (node, pos) => {
          if (!types.includes(node.type.name)) {
            return true;
          }

          const currentLevel = typeof node.attrs.indent === 'number' ? node.attrs.indent : minLevel;
          const nextLevel = Math.min(maxLevel, Math.max(minLevel, currentLevel + delta));

          if (nextLevel !== currentLevel) {
            tr.setNodeMarkup(pos, undefined, {
              ...node.attrs,
              indent: nextLevel,
            });
            changed = true;
          }

          return false;
        });

        if (changed && dispatch) {
          dispatch(tr);
        }

        return changed;
      };

    return {
      indent: () => updateIndentByDelta(1),
      outdent: () => updateIndentByDelta(-1),
    };
  },
});
