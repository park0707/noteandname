import { Extension } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';
import { escapeRegExp } from '../editorUtils';

// 한국어 조사 및 호칭 접미사 허용 집합 (우측 경계 검증용)
const VALID_KOREAN_PARTICLES = new Set([
  '은', '는', '이', '가', '을', '를', '의', '에', '에게', '에게서', '에겐', '에게도', '에게는', '에게만',
  '한테', '한테서', '한테도', '께', '께서', '께서는', '도', '만', '과', '와', '이랑', '랑',
  '로', '으로', '로서', '로써', '으로서', '으로써', '로부터', '으로부터', '로도', '으로도', '로는', '으로는',
  '마저', '조차', '부터', '까지', '밖에', '처럼', '같이', '보다', '마다',
  '이나', '나', '이든', '든', '이라도', '라도', '이란', '란', '이라는', '라는', '이야말로', '야말로',
  '야', '아', '이여', '여', '이시여', '이다', '이었다', '였다', '이고', '이며', '이지만', '이라서', '여서',
  '인가', '이냐', '이니', '이라', '이라고', '라고',
  '씨', '님', '군', '양', '공', '경', '님께', '님은', '님이', '님을', '님의', '씨의', '씨는', '씨가',
]);

const HANGUL_SYLLABLE_RE = /[가-힣]/;
const WORD_CHAR_RE = /[가-힣A-Za-z0-9]/;

export function isValidKoreanTokenBoundary(text: string, startIdx: number, endIdx: number): boolean {
  if (startIdx > 0 && WORD_CHAR_RE.test(text[startIdx - 1])) {
    return false;
  }
  if (endIdx >= text.length) {
    return true;
  }
  const nextChar = text[endIdx];
  if (!WORD_CHAR_RE.test(nextChar)) {
    return true;
  }
  if (!HANGUL_SYLLABLE_RE.test(nextChar)) {
    return false;
  }

  // 우측에 이어지는 연속 한글 음절 추출 후 조사 여부 확인
  let cursor = endIdx;
  while (cursor < text.length && HANGUL_SYLLABLE_RE.test(text[cursor]) && cursor - endIdx < 5) {
    cursor++;
  }
  const trailingHangul = text.slice(endIdx, cursor);
  // 이어지는 단어가 5글자 이상이면 일반 복합어일 확률이 높으므로 차단
  if (cursor < text.length && HANGUL_SYLLABLE_RE.test(text[cursor])) {
    return false;
  }
  return VALID_KOREAN_PARTICLES.has(trailingHangul);
}

export interface EntityDictionaryEntry {
  token: string;
  characterId: string;
}

export interface EntityHighlightPluginState {
  enabled: boolean;
  decorations: DecorationSet;
  /** IME 조합 중이거나 타이핑 디바운스 대기 중이라 재스캔이 필요한지 여부 */
  stale: boolean;
}

interface EntityHighlightMeta {
  enabled?: boolean;
  entries?: EntityDictionaryEntry[];
  refresh?: boolean;
}

interface CompiledEntityMatcher {
  enabled: boolean;
  regex: RegExp | null;
  tokenToId: { [token: string]: string };
  minTokenLength: number;
}

export const entityHighlightPluginKey = new PluginKey<EntityHighlightPluginState>(
  'novelflowEntityHighlight'
);

const ENTITY_RESCAN_DEBOUNCE_MS = 200;

/** IME 조합 중 전달된 엔티티 설정 변경을 조합 종료 후 안전하게 반영하기 위한 뷰별 대기 맵 */
const pendingEntityConfigByView = new WeakMap<EditorView, EntityHighlightMeta>();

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

function compileEntityMatcher(
  enabled: boolean,
  entries: EntityDictionaryEntry[]
): CompiledEntityMatcher {
  if (!enabled || entries.length === 0) {
    return {
      enabled,
      regex: null,
      tokenToId: Object.create(null),
      minTokenLength: 1,
    };
  }

  // 최장 일치 우선 정렬 + 중복 토큰 제거
  const sorted = [...entries].sort((a, b) => b.token.length - a.token.length);
  const tokenToId: { [token: string]: string } = Object.create(null);
  const uniqueTokens: string[] = [];
  let minTokenLength = Infinity;

  for (let i = 0; i < sorted.length; i++) {
    const token = sorted[i].token;
    if (!token) continue;
    if (!Object.prototype.hasOwnProperty.call(tokenToId, token)) {
      tokenToId[token] = sorted[i].characterId;
      uniqueTokens.push(token);
      if (token.length < minTokenLength) {
        minTokenLength = token.length;
      }
    }
  }

  if (uniqueTokens.length === 0) {
    return {
      enabled,
      regex: null,
      tokenToId,
      minTokenLength: 1,
    };
  }

  const pattern = uniqueTokens.map(escapeRegExp).join('|');
  return {
    enabled,
    regex: new RegExp(pattern, 'g'),
    tokenToId,
    minTokenLength: Number.isFinite(minTokenLength) ? minTokenLength : 1,
  };
}

/**
 * ProseMirror 문서의 각 textblock을 인라인 마크 경계(<b>주</b>인공 등)를 통합해
 * 단일 통합 정규식으로 고속 스캔하고, 한국어 조사 경계 검증을 통과한 엔티티를
 * Decoration.inline(data-entity-id)으로 생성합니다.
 */
export function buildEntityDecorations(
  doc: ProseMirrorNode,
  matcher: CompiledEntityMatcher
): DecorationSet {
  if (!matcher.enabled || !matcher.regex) {
    return DecorationSet.empty;
  }

  const decorations: Decoration[] = [];
  const regex = matcher.regex;
  const tokenToId = matcher.tokenToId;
  const minLen = matcher.minTokenLength;

  const scanSegment = (segmentText: string, runs: DocTextRun[]) => {
    if (!segmentText || runs.length === 0 || segmentText.length < minLen) return;
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(segmentText)) !== null) {
      const matchedToken = match[0];
      if (matchedToken.length === 0) {
        regex.lastIndex += 1;
        continue;
      }

      const matchStart = match.index;
      const matchEnd = matchStart + matchedToken.length;

      if (!isValidKoreanTokenBoundary(segmentText, matchStart, matchEnd)) {
        // 경계 불일치 시 내부 시작 오프셋에 유효 토큰이 겹칠 수 있으므로 1칸만 전진
        regex.lastIndex = matchStart + 1;
        continue;
      }

      const entityId = tokenToId[matchedToken];
      if (!entityId) continue;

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
          decorations.push(
            Decoration.inline(from, to, {
              class: 'novelflow-entity-highlight',
              'data-entity-id': entityId,
            })
          );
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
        flushSegment();
      }
    });

    flushSegment();
    return false;
  });

  if (decorations.length === 0) {
    return DecorationSet.empty;
  }
  return DecorationSet.create(doc, decorations);
}

/**
 * 아카이브 고유명사·별칭 하이라이트를 패널별 독립 ProseMirror DecorationSet으로 렌더링하는 확장.
 * - 최장 일치 우선 통합 정규식 + 한국어 조사 경계 검증으로 크로스-태그 고속 스캔 수행
 * - 한글(CJK) IME 조합 중(`view.composing` / `tr.getMeta('composition')`) DOM 개입 차단
 * - 타이핑 중에는 `decorations.map()`으로 O(1) 위치 보정 후 200ms 디바운스 재스캔
 * - 회차 전환(`EditorState.create`) 시에도 클로저에 유지된 최신 matcher로 즉시 초기화
 */
export const EntityHighlightExtension = Extension.create({
  name: 'entityHighlight',

  addProseMirrorPlugins() {
    let currentView: EditorView | null = null;
    let isComposingDom = false;
    let rescanTimer: number | null = null;
    let currentEntries: EntityDictionaryEntry[] = [];
    let currentMatcher: CompiledEntityMatcher = compileEntityMatcher(false, []);

    const scheduleDeferredRescan = (view: EditorView, delayMs = ENTITY_RESCAN_DEBOUNCE_MS) => {
      if (rescanTimer !== null) {
        window.clearTimeout(rescanTimer);
      }
      rescanTimer = window.setTimeout(() => {
        rescanTimer = null;
        if (view.isDestroyed || view.composing || isComposingDom) return;
        const pendingCfg = pendingEntityConfigByView.get(view);
        if (pendingCfg) {
          pendingEntityConfigByView.delete(view);
          view.dispatch(
            view.state.tr
              .setMeta(entityHighlightPluginKey, { ...pendingCfg, refresh: true })
              .setMeta('addToHistory', false)
              .setMeta('preventUpdate', true)
          );
          return;
        }
        const pluginState = entityHighlightPluginKey.getState(view.state);
        if (pluginState && pluginState.stale) {
          view.dispatch(
            view.state.tr
              .setMeta(entityHighlightPluginKey, { refresh: true })
              .setMeta('addToHistory', false)
              .setMeta('preventUpdate', true)
          );
        }
      }, delayMs);
    };

    return [
      new Plugin<EntityHighlightPluginState>({
        key: entityHighlightPluginKey,

        view(editorView) {
          currentView = editorView;
          return {
            update(view) {
              if (view.isDestroyed || view.composing || isComposingDom) return;
              if (pendingEntityConfigByView.has(view)) {
                scheduleDeferredRescan(view, 0);
                return;
              }
              const pluginState = entityHighlightPluginKey.getState(view.state);
              if (pluginState && pluginState.stale) {
                scheduleDeferredRescan(view);
              }
            },
            destroy() {
              if (rescanTimer !== null) {
                window.clearTimeout(rescanTimer);
                rescanTimer = null;
              }
              pendingEntityConfigByView.delete(editorView);
              currentView = null;
              isComposingDom = false;
            },
          };
        },

        state: {
          init(_config, state): EntityHighlightPluginState {
            if (!currentMatcher.enabled || !currentMatcher.regex) {
              return {
                enabled: currentMatcher.enabled,
                decorations: DecorationSet.empty,
                stale: false,
              };
            }
            return {
              enabled: true,
              decorations: buildEntityDecorations(state.doc, currentMatcher),
              stale: false,
            };
          },

          apply(tr, prev, _oldState, newState): EntityHighlightPluginState {
            const meta = tr.getMeta(entityHighlightPluginKey) as EntityHighlightMeta | undefined;
            const hasConfigUpdate = meta?.enabled !== undefined || meta?.entries !== undefined;

            if (hasConfigUpdate) {
              const nextEnabled =
                meta?.enabled !== undefined ? meta.enabled : currentMatcher.enabled;
              if (meta?.entries !== undefined) {
                currentEntries = meta.entries;
              }
              currentMatcher = compileEntityMatcher(nextEnabled, currentEntries);
            }

            // 한글(CJK) IME 조합 중에는 enabled=false 전환 포함 어떠한 DOM Decoration 변이도 최우선 차단
            const isComposing =
              Boolean(tr.getMeta('composition')) ||
              isComposingDom ||
              Boolean(currentView?.composing);

            if (isComposing) {
              return {
                enabled: currentMatcher.enabled,
                decorations: tr.docChanged
                  ? prev.decorations.map(tr.mapping, newState.doc)
                  : prev.decorations,
                stale: true,
              };
            }

            if (!currentMatcher.enabled || !currentMatcher.regex) {
              if (!prev.enabled && prev.decorations === DecorationSet.empty && !prev.stale) {
                return prev;
              }
              return {
                enabled: false,
                decorations: DecorationSet.empty,
                stale: false,
              };
            }

            // 설정 변경 또는 디바운스/조합 종료 리프레시는 즉시 전체 재스캔
            if (hasConfigUpdate || meta?.refresh) {
              return {
                enabled: true,
                decorations: buildEntityDecorations(newState.doc, currentMatcher),
                stale: false,
              };
            }

            // 일반 편집 중에는 O(1) 매핑 유지 후 view.update()에서 200ms 디바운스 재스캔
            if (tr.docChanged) {
              return {
                enabled: true,
                decorations: prev.decorations.map(tr.mapping, newState.doc),
                stale: true,
              };
            }

            return prev;
          },
        },

        props: {
          decorations(state) {
            return entityHighlightPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },

          handleDOMEvents: {
            compositionstart() {
              isComposingDom = true;
              return false;
            },
            compositionend(view) {
              isComposingDom = false;
              scheduleDeferredRescan(view);
              return false;
            },
            blur(view) {
              if (isComposingDom) {
                isComposingDom = false;
                scheduleDeferredRescan(view, 0);
              }
              return false;
            },
          },
        },
      }),
    ];
  },
});

/**
 * 에디터 인스턴스의 엔티티 하이라이트 활성 여부 및 토큰 사전을 갱신합니다.
 */
export function setEntityHighlightConfig(
  editor: Editor | null,
  enabled: boolean,
  entries: EntityDictionaryEntry[]
): void {
  if (!editor || editor.isDestroyed) return;
  const meta: EntityHighlightMeta = { enabled, entries };

  // IME 조합 중 view.dispatch 호출 시 storedMarks 환경에서 clearComposition 유발 방지
  if (editor.view.composing) {
    pendingEntityConfigByView.set(editor.view, meta);
    return;
  }

  pendingEntityConfigByView.delete(editor.view);
  editor.view.dispatch(
    editor.state.tr
      .setMeta(entityHighlightPluginKey, meta)
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
  );
}
