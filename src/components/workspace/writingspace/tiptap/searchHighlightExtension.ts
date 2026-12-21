import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';
import { escapeRegExp } from '../editorUtils';

export interface SearchMatchRange {
  from: number;
  to: number;
}

export interface SearchHighlightPluginState {
  query: string;
  /** 0-based active match index in current document (-1 means no active highlight) */
  activeIndex: number;
  matches: SearchMatchRange[];
  decorations: DecorationSet;
  /** IME 조합 중 문서/검색어 변경이 발생하여 조합 종료 후 재계산이 필요한지 여부 */
  stale: boolean;
}

interface SearchHighlightMeta {
  query?: string;
  activeIndex?: number;
  refresh?: boolean;
}

export const searchHighlightPluginKey = new PluginKey<SearchHighlightPluginState>(
  'novelflowSearchHighlight'
);

/** IME 조합 중 호출된 검색 메타 변경을 조합 종료 후 안전하게 반영하기 위한 뷰별 대기 맵 */
const pendingSearchMetaByView = new WeakMap<EditorView, SearchHighlightMeta>();

interface DocTextRun {
  pmStart: number;
  virtualStart: number;
  virtualEnd: number;
  charOffsets?: number[];
}

function getRunPmStart(run: DocTextRun, virtualIndex: number): number {
  const rel = virtualIndex - run.virtualStart;
  if (run.charOffsets) {
    return run.pmStart + (run.charOffsets[rel] ?? 0);
  }
  return run.pmStart + rel;
}

function getRunPmEnd(run: DocTextRun, virtualEndIndex: number): number {
  const relEnd = virtualEndIndex - run.virtualStart;
  if (run.charOffsets) {
    if (relEnd <= 0) return run.pmStart + (run.charOffsets[0] ?? 0);
    const lastCharIdx = run.charOffsets[relEnd - 1];
    return run.pmStart + (lastCharIdx !== undefined ? lastCharIdx + 1 : 0);
  }
  return run.pmStart + relEnd;
}

/**
 * ProseMirror 문서에서 블록 경계(textblock / hardBreak 등)는 분리하되
 * 동일 블록 내 인라인 마크(<b>주</b>인공 등)로 분절된 텍스트를 가상 연결해
 * 검색어와 일치하는 모든 ProseMirror { from, to } 범위를 추출합니다. (ED-05 보장)
 */
export function findSearchMatchesInDoc(
  doc: ProseMirrorNode,
  query: string
): SearchMatchRange[] {
  if (!query) return [];

  const matches: SearchMatchRange[] = [];
  const regex = new RegExp(escapeRegExp(query), 'gi');

  const scanSegment = (segmentText: string, runs: DocTextRun[]) => {
    if (!segmentText || runs.length === 0 || segmentText.length < query.length) return;
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(segmentText)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      const matchStart = match.index;
      const matchEnd = matchStart + match[0].length;

      let startRun: DocTextRun | null = null;
      let endRun: DocTextRun | null = null;
      for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        if (!startRun && run.virtualEnd > matchStart && run.virtualStart <= matchStart) {
          startRun = run;
        }
        if (run.virtualStart < matchEnd && run.virtualEnd >= matchEnd) {
          endRun = run;
          break;
        }
      }

      if (startRun && endRun) {
        const from = getRunPmStart(startRun, matchStart);
        const to = getRunPmEnd(endRun, matchEnd);
        if (to > from) {
          matches.push({ from, to });
        }
      }
    }
  };

  doc.descendants((node, pos) => {
    if (!node.isTextblock) {
      return true;
    }

    const blockContentStart = pos + 1;
    let currentText = '';
    let currentRuns: DocTextRun[] = [];

    const flushSegment = () => {
      if (currentText.length > 0 && currentRuns.length > 0) {
        scanSegment(currentText, currentRuns);
      }
      currentText = '';
      currentRuns = [];
    };

    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        const raw = child.text;
        const pmStart = blockContentStart + offset;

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
            const virtualStart = currentText.length;
            currentText += filtered;
            currentRuns.push({
              pmStart,
              virtualStart,
              virtualEnd: currentText.length,
              charOffsets,
            });
          }
        } else {
          const virtualStart = currentText.length;
          currentText += raw;
          currentRuns.push({
            pmStart,
            virtualStart,
            virtualEnd: currentText.length,
          });
        }
      } else {
        // hardBreak(<br>) 및 비텍스트 인라인 노드는 경계로 분리
        flushSegment();
      }
    });

    flushSegment();
    return false;
  });

  return matches;
}

function buildSearchDecorations(
  doc: ProseMirrorNode,
  matches: SearchMatchRange[],
  activeIndex: number
): DecorationSet {
  if (matches.length === 0) {
    return DecorationSet.empty;
  }

  const decorations: Decoration[] = new Array(matches.length);
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const isActive = i === activeIndex;
    decorations[i] = Decoration.inline(m.from, m.to, {
      class: isActive ? 'novelflow-search-active' : 'novelflow-search-match',
    });
  }

  return DecorationSet.create(doc, decorations);
}

/**
 * 현재 문서 검색 하이라이트를 패널별 독립 ProseMirror DecorationSet으로 렌더링하는 확장.
 * - 한글(CJK) IME 조합 중(`view.composing` 또는 `tr.getMeta('composition')`)에는
 *   Decoration 재계산을 차단하여 조합 깨짐을 방지하고, 조합 종료 직후 자동 재동기화합니다.
 */
export const SearchHighlightExtension = Extension.create({
  name: 'searchHighlight',

  addProseMirrorPlugins() {
    let currentView: EditorView | null = null;
    let isComposingDom = false;
    let compositionRefreshTimer: number | null = null;

    const schedulePostCompositionRefresh = (view: EditorView) => {
      if (compositionRefreshTimer !== null) {
        window.clearTimeout(compositionRefreshTimer);
      }
      compositionRefreshTimer = window.setTimeout(() => {
        compositionRefreshTimer = null;
        if (view.isDestroyed || view.composing || isComposingDom) return;
        const pendingMeta = pendingSearchMetaByView.get(view);
        if (pendingMeta) {
          pendingSearchMetaByView.delete(view);
          view.dispatch(
            view.state.tr
              .setMeta(searchHighlightPluginKey, { ...pendingMeta, refresh: true })
              .setMeta('addToHistory', false)
              .setMeta('preventUpdate', true)
          );
          return;
        }
        const pluginState = searchHighlightPluginKey.getState(view.state);
        if (pluginState && pluginState.stale) {
          view.dispatch(
            view.state.tr
              .setMeta(searchHighlightPluginKey, { refresh: true })
              .setMeta('addToHistory', false)
              .setMeta('preventUpdate', true)
          );
        }
      }, 0);
    };

    return [
      new Plugin<SearchHighlightPluginState>({
        key: searchHighlightPluginKey,

        view(editorView) {
          currentView = editorView;
          return {
            destroy() {
              if (compositionRefreshTimer !== null) {
                window.clearTimeout(compositionRefreshTimer);
                compositionRefreshTimer = null;
              }
              pendingSearchMetaByView.delete(editorView);
              currentView = null;
              isComposingDom = false;
            },
          };
        },

        state: {
          init(): SearchHighlightPluginState {
            return {
              query: '',
              activeIndex: -1,
              matches: [],
              decorations: DecorationSet.empty,
              stale: false,
            };
          },

          apply(tr, prev, _oldState, newState): SearchHighlightPluginState {
            const meta = tr.getMeta(searchHighlightPluginKey) as SearchHighlightMeta | undefined;
            const nextQuery = meta?.query !== undefined ? meta.query : prev.query;
            const nextActiveIndex =
              meta?.activeIndex !== undefined ? meta.activeIndex : prev.activeIndex;

            // 한글(CJK) IME 조합 중에는 !nextQuery 포함 어떠한 DOM Decoration 변이도 최우선 차단
            const isComposing =
              Boolean(tr.getMeta('composition')) ||
              isComposingDom ||
              Boolean(currentView?.composing);

            if (isComposing) {
              return {
                query: nextQuery,
                activeIndex: nextActiveIndex,
                matches: prev.matches,
                decorations: tr.docChanged
                  ? prev.decorations.map(tr.mapping, newState.doc)
                  : prev.decorations,
                stale: true,
              };
            }

            if (!nextQuery) {
              if (prev.query === '' && prev.matches.length === 0 && !prev.stale) {
                return prev;
              }
              return {
                query: '',
                activeIndex: -1,
                matches: [],
                decorations: DecorationSet.empty,
                stale: false,
              };
            }

            const queryChanged = nextQuery !== prev.query;
            const activeChanged = nextActiveIndex !== prev.activeIndex;
            const needsRescan = queryChanged || tr.docChanged || Boolean(meta?.refresh) || prev.stale;

            if (!needsRescan && !activeChanged) {
              return prev;
            }

            const matches = needsRescan
              ? findSearchMatchesInDoc(newState.doc, nextQuery)
              : prev.matches;

            const clampedActive =
              nextActiveIndex >= 0 && nextActiveIndex < matches.length ? nextActiveIndex : -1;

            return {
              query: nextQuery,
              activeIndex: clampedActive,
              matches,
              decorations: buildSearchDecorations(newState.doc, matches, clampedActive),
              stale: false,
            };
          },
        },

        props: {
          decorations(state) {
            return searchHighlightPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },

          handleDOMEvents: {
            compositionstart() {
              isComposingDom = true;
              return false;
            },
            compositionend(view) {
              isComposingDom = false;
              schedulePostCompositionRefresh(view);
              return false;
            },
            blur(view) {
              if (isComposingDom) {
                isComposingDom = false;
                schedulePostCompositionRefresh(view);
              }
              return false;
            },
          },
        },
      }),
    ];
  },
});

export function getSearchHighlightState(editor: Editor | null): SearchHighlightPluginState | null {
  if (!editor || editor.isDestroyed) return null;
  return searchHighlightPluginKey.getState(editor.state) ?? null;
}

/**
 * 에디터의 검색 하이라이트 DecorationSet을 갱신하고 현재 문서의 일치 범위를 반환합니다.
 */
export function setSearchHighlight(
  editor: Editor | null,
  query: string,
  activeLocalIndex: number
): SearchMatchRange[] {
  if (!editor || editor.isDestroyed) return [];

  const meta: SearchHighlightMeta = {
    query,
    activeIndex: activeLocalIndex,
  };

  // IME 조합 중 view.dispatch 호출 시 storedMarks 환경에서 clearComposition 유발 가능하므로 조합 종료 후 지연 반영
  if (editor.view.composing) {
    pendingSearchMetaByView.set(editor.view, meta);
    return findSearchMatchesInDoc(editor.state.doc, query);
  }

  pendingSearchMetaByView.delete(editor.view);
  editor.view.dispatch(
    editor.state.tr
      .setMeta(searchHighlightPluginKey, meta)
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
  );

  const updated = searchHighlightPluginKey.getState(editor.state);
  if (updated && !updated.stale) {
    return updated.matches;
  }
  return findSearchMatchesInDoc(editor.state.doc, query);
}

/**
 * 에디터의 검색 하이라이트를 즉시 해제합니다.
 */
export function clearSearchHighlight(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  if (editor.view.composing) {
    pendingSearchMetaByView.set(editor.view, { query: '', activeIndex: -1 });
    return;
  }

  pendingSearchMetaByView.delete(editor.view);
  const prev = searchHighlightPluginKey.getState(editor.state);
  if (prev && !prev.query && prev.matches.length === 0 && !prev.stale) return;

  editor.view.dispatch(
    editor.state.tr
      .setMeta(searchHighlightPluginKey, { query: '', activeIndex: -1 })
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
  );
}

/**
 * 단건 치환을 독립된 ProseMirror Undo 그룹의 Transaction으로 수행합니다 (치환 직후 Ctrl+Z 1회 복원 보장).
 */
export function replaceSearchMatchInEditor(
  editor: Editor | null,
  match: SearchMatchRange,
  replacement: string
): boolean {
  if (!editor || editor.isDestroyed) return false;
  if (editor.view.composing) return false;

  const docSize = editor.state.doc.content.size;
  if (match.from < 0 || match.to < match.from || match.to > docSize) {
    return false;
  }

  // 직전/후속 500ms 내 타이핑과 히스토리 그룹이 병합되지 않도록 전후 경계 분리
  editor.view.dispatch(
    closeHistory(editor.state.tr)
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
  );
  const tr = editor.state.tr.insertText(replacement, match.from, match.to);
  editor.view.dispatch(tr);
  editor.view.dispatch(
    closeHistory(editor.state.tr)
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
  );
  return true;
}

/**
 * 현재 문서 내 모든 일치 항목을 단일 ProseMirror Transaction(역순)으로 일괄 치환합니다.
 * 치환 직후 Ctrl+Z 1회로 전체 일괄 치환을 원복할 수 있습니다.
 */
export function replaceAllSearchMatchesInEditor(
  editor: Editor | null,
  query: string,
  replacement: string
): { count: number; html: string; plainText: string } {
  if (!editor || editor.isDestroyed || !query) {
    return {
      count: 0,
      html: editor && !editor.isDestroyed ? editor.getHTML() : '',
      plainText:
        editor && !editor.isDestroyed ? editor.getText({ blockSeparator: '' }) : '',
    };
  }
  if (editor.view.composing) {
    return {
      count: 0,
      html: editor.getHTML(),
      plainText: editor.getText({ blockSeparator: '' }),
    };
  }

  const matches = findSearchMatchesInDoc(editor.state.doc, query);
  if (matches.length === 0) {
    return {
      count: 0,
      html: editor.getHTML(),
      plainText: editor.getText({ blockSeparator: '' }),
    };
  }

  editor.view.dispatch(
    closeHistory(editor.state.tr)
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
  );
  const tr = editor.state.tr;
  for (let i = matches.length - 1; i >= 0; i--) {
    tr.insertText(replacement, matches[i].from, matches[i].to);
  }
  editor.view.dispatch(tr);
  editor.view.dispatch(
    closeHistory(editor.state.tr)
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
  );

  return {
    count: matches.length,
    html: editor.getHTML(),
    plainText: editor.getText({ blockSeparator: '' }),
  };
}

/**
 * 활성 검색 일치 위치(ProseMirror pos)를 .editor-scroll-container 뷰포트로 부드럽게 스크롤합니다.
 */
export function scrollSearchMatchIntoView(
  editor: Editor | null,
  match: SearchMatchRange | null
): void {
  if (!editor || editor.isDestroyed || !match) return;

  try {
    const dom = editor.view.dom as HTMLElement | null;
    if (!dom) return;

    const scrollContainer = dom.closest('.editor-scroll-container') as HTMLElement | null;
    if (!scrollContainer) return;

    const safePos = Math.max(0, Math.min(match.from, editor.state.doc.content.size));
    const coords = editor.view.coordsAtPos(safePos);
    if (!coords || (coords.top === 0 && coords.bottom === 0)) return;

    const containerRect = scrollContainer.getBoundingClientRect();
    const topMargin = 72;
    const bottomMargin = 72;

    if (
      coords.top < containerRect.top + topMargin ||
      coords.bottom > containerRect.bottom - bottomMargin
    ) {
      const targetTop = Math.max(
        0,
        scrollContainer.scrollTop + (coords.top - containerRect.top) - containerRect.height * 0.35
      );
      scrollContainer.scrollTo({
        top: targetTop,
        behavior: 'smooth',
      });
    }
  } catch {
    // EditorContent 언마운트/전환 중 view.dom / coordsAtPos 접근 예외 방어
  }
}
