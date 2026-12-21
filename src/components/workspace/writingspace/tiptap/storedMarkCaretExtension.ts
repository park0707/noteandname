import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';

export const storedMarkCaretPluginKey = new PluginKey<DecorationSet>('novelflowStoredMarkCaret');

interface PendingImeMarkSnapshot {
  marks: readonly Mark[];
  from: number;
  epoch: number;
}

interface ExplicitStoredMarksGuard {
  marks: readonly Mark[];
  pos: number;
  at: number;
  epoch: number;
}

const SAFE_FONT_SIZE_RE = /^\d+(?:\.\d+)?(?:px|pt|em|rem|%)$/i;
const UNSAFE_CSS_VALUE_RE = /[;{}<>\\\r\n]|\/\*|\*\/|url\s*\(|expression\s*\(/i;
const POINTER_STORED_MARKS_GRACE_MS = 250;

function sanitizeCssFontSize(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return SAFE_FONT_SIZE_RE.test(trimmed) ? trimmed : null;
}

function sanitizeCssFontFamily(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_CSS_VALUE_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * startPos..endPos 범위 내 모든 텍스트 노드가 지정된 mark를 보유하는지 검사합니다.
 */
function rangeFullyHasMark(
  doc: ProseMirrorNode,
  startPos: number,
  endPos: number,
  mark: Mark
): boolean {
  let hasTextNode = false;
  let allHaveMark = true;
  doc.nodesBetween(startPos, endPos, node => {
    if (!allHaveMark) return false;
    if (node.isText && node.text && node.text.length > 0) {
      hasTextNode = true;
      if (!mark.isInSet(node.marks)) {
        allHaveMark = false;
        return false;
      }
    }
    return true;
  });
  return hasTextNode && allHaveMark;
}

/**
 * startPos가 속한 문단(텍스트블록)의 끝 위치로 endPos를 클램핑하여
 * 엔터 등으로 다음 문단으로 넘어간 직후에도 직전 문단의 첫 글자 범위만 안전하게 보정합니다.
 */
function clampEndPosToSameTextblock(
  doc: ProseMirrorNode,
  startPos: number,
  candidateEndPos: number
): number {
  const docSize = doc.content.size;
  const safeStart = Math.max(0, Math.min(startPos, docSize));
  const safeCandidate = Math.max(safeStart, Math.min(candidateEndPos, docSize));
  try {
    const $start = doc.resolve(safeStart);
    const blockEnd = $start.end();
    return Math.min(safeCandidate, blockEnd);
  } catch {
    return safeCandidate;
  }
}

/**
 * 빈 문단에 커서가 있고 storedMarks에 fontSize/fontFamily가 설정되어 있을 때
 * 해당 빈 문단 노드에 Node Decoration으로 인라인 스타일을 반영하여:
 * 1) 브라우저 네이티브 커서(caret) 높이를 변경된 폰트 크기에 즉시 일치시키고,
 * 2) 한글(CJK) IME 조합 시작/진행 중에도 변경된 크기로 자연스럽게 표시되며,
 * 3) Windows/macOS 물리 한글 IME에서 연속 타자(compositionend 직후 0ms 새 compositionstart) 시
 *    첫 글자의 storedMarks가 유실되는 ProseMirror Issue #1014 계열 문제를
 *    연속 조합 구간 추적 + 비조합 전환 시 일괄 마크 보정으로 해결합니다.
 * 4) 툴바 폰트 크기 인풋 blur 직후 본문 동일 위치 클릭(pointer) 시 storedMarks 소실을 방어합니다.
 */
function buildEmptyParagraphCaretDecoration(
  doc: ProseMirrorNode,
  selection: {
    empty: boolean;
    $from: {
      parent: { isTextblock: boolean; content: { size: number } };
      before: () => number;
      after: () => number;
    };
  },
  storedMarks: readonly Mark[] | null
): DecorationSet {
  if (!selection.empty || !storedMarks || storedMarks.length === 0) {
    return DecorationSet.empty;
  }

  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parent.content.size > 0) {
    return DecorationSet.empty;
  }

  const textStyleMark = storedMarks.find(m => m.type.name === 'textStyle');
  if (!textStyleMark) {
    return DecorationSet.empty;
  }

  const styles: string[] = [];
  const safeFontSize = sanitizeCssFontSize(textStyleMark.attrs?.fontSize);
  const safeFontFamily = sanitizeCssFontFamily(textStyleMark.attrs?.fontFamily);
  if (safeFontSize) {
    styles.push(`font-size: ${safeFontSize}`);
  }
  if (safeFontFamily) {
    styles.push(`font-family: ${safeFontFamily}`);
  }

  if (styles.length === 0) {
    return DecorationSet.empty;
  }

  try {
    const nodeStart = $from.before();
    const nodeEnd = $from.after();
    return DecorationSet.create(doc, [
      Decoration.node(nodeStart, nodeEnd, {
        style: styles.join('; '),
      }),
    ]);
  } catch {
    return DecorationSet.empty;
  }
}

export const StoredMarkCaretExtension = Extension.create({
  name: 'storedMarkCaret',

  addProseMirrorPlugins() {
    let currentView: EditorView | null = null;
    let isComposingDom = false;
    let pendingImeMarks: PendingImeMarkSnapshot | null = null;
    let lastExplicitStoredMarks: ExplicitStoredMarksGuard | null = null;
    let flushTimerId: number | null = null;
    let stateEpoch = 0;

    const clearFlushTimer = () => {
      if (flushTimerId !== null) {
        window.clearTimeout(flushTimerId);
        flushTimerId = null;
      }
    };

    const resetPluginState = () => {
      stateEpoch += 1;
      clearFlushTimer();
      isComposingDom = false;
      pendingImeMarks = null;
      lastExplicitStoredMarks = null;
    };

    /**
     * 비조합 상태로 완전히 전환되었을 때 pendingImeMarks 구간의 누락된 마크를 보정하고,
     * 텍스트 커밋 후 잔류하는 빈 문단 Node Decoration을 정리합니다.
     */
    const flushPendingImeMarksIfIdle = (view: EditorView, capturedEpoch: number) => {
      if (
        !currentView ||
        currentView !== view ||
        view.isDestroyed ||
        capturedEpoch !== stateEpoch
      ) {
        return;
      }
      // Windows 연속 한글 타자(compositionend -> 즉시 compositionstart) 중에는
      // pendingImeMarks를 버리지 않고 유지하여 조합 종료 시점에 첫 글자까지 일괄 보정
      if (view.composing || isComposingDom) {
        return;
      }

      const { state } = view;
      let dispatched = false;

      if (pendingImeMarks && pendingImeMarks.epoch === stateEpoch) {
        const snapshot = pendingImeMarks;
        pendingImeMarks = null;

        const startPos = Math.max(0, Math.min(snapshot.from, state.doc.content.size));
        const endPos = clampEndPosToSameTextblock(state.doc, startPos, state.selection.to);

        if (endPos > startPos) {
          const tr = state.tr;
          let needsMarkFix = false;
          for (const mark of snapshot.marks) {
            if (!rangeFullyHasMark(state.doc, startPos, endPos, mark)) {
              tr.addMark(startPos, endPos, mark);
              needsMarkFix = true;
            }
          }
          if (needsMarkFix) {
            // 보정 직후 커서가 같은 위치 끝에 머무르면 후속 입력에도 동일 마크가 이어지도록 storedMarks 동기화
            if (state.selection.empty && state.selection.to === endPos) {
              tr.setStoredMarks(snapshot.marks);
            }
            view.dispatch(tr);
            dispatched = true;
          }
        }
      }

      if (!dispatched) {
        const activeDeco = storedMarkCaretPluginKey.getState(state);
        const hasDeco = Boolean(activeDeco && activeDeco !== DecorationSet.empty);
        const parentHasContent = state.selection.$from.parent.content.size > 0;
        if (hasDeco && parentHasContent) {
          view.dispatch(
            state.tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
          );
        }
      }
    };

    return [
      new Plugin<DecorationSet>({
        key: storedMarkCaretPluginKey,

        view(editorView) {
          currentView = editorView;
          return {
            destroy() {
              currentView = null;
              resetPluginState();
            },
          };
        },

        state: {
          init(_, state) {
            resetPluginState();
            return buildEmptyParagraphCaretDecoration(
              state.doc,
              state.selection,
              state.storedMarks
            );
          },
          apply(tr, prevDeco, _oldState, newState) {
            // 명시적으로 storedMarks가 설정·해제된 시점을 정확히 추적 (서식지우기/토글 해제/문서 변경 시 폐기, 복원 트랜잭션 자기 재기록 차단)
            if (tr.docChanged) {
              lastExplicitStoredMarks = null;
            } else if (!tr.getMeta('storedMarkCaretRestore') && tr.storedMarksSet) {
              if (
                newState.selection.empty &&
                newState.storedMarks &&
                newState.storedMarks.length > 0
              ) {
                lastExplicitStoredMarks = {
                  marks: newState.storedMarks,
                  pos: newState.selection.from,
                  at: Date.now(),
                  epoch: stateEpoch,
                };
              } else {
                lastExplicitStoredMarks = null;
              }
            }

            // 한글 IME 조합 중에는 DOM Decoration 변이 차단 (기존 장식 유지)
            if (
              Boolean(tr.getMeta('composition')) ||
              isComposingDom ||
              Boolean(currentView?.composing)
            ) {
              return prevDeco.map(tr.mapping, tr.doc);
            }
            return buildEmptyParagraphCaretDecoration(
              newState.doc,
              newState.selection,
              newState.storedMarks
            );
          },
        },

        appendTransaction(transactions, oldState, newState) {
          // 1. 하이드레이션/시스템 트랜잭션(회차 전환·외부 동기화 등) 시 스테일 상태 및 잔여 타이머 즉시 폐기
          const isSystemTx = transactions.some(
            tr => tr.getMeta('addToHistory') === false || Boolean(tr.getMeta('preventUpdate'))
          );
          if (isSystemTx) {
            clearFlushTimer();
            pendingImeMarks = null;
            lastExplicitStoredMarks = null;
            return null;
          }

          // 2. 툴바 폰트 크기 입력 blur 직후 본문 동일 위치 클릭(pointer) 시 storedMarks 1회 보존
          const isPointerSelection = transactions.some(tr => Boolean(tr.getMeta('pointer')));
          const docChanged = transactions.some(tr => tr.docChanged);
          if (
            isPointerSelection &&
            !docChanged &&
            newState.selection.empty &&
            !newState.storedMarks &&
            lastExplicitStoredMarks &&
            lastExplicitStoredMarks.epoch === stateEpoch &&
            lastExplicitStoredMarks.pos === newState.selection.from &&
            Date.now() - lastExplicitStoredMarks.at <= POINTER_STORED_MARKS_GRACE_MS
          ) {
            const restoredMarks = lastExplicitStoredMarks.marks;
            lastExplicitStoredMarks = null;
            return newState.tr
              .setStoredMarks(restoredMarks)
              .setMeta('storedMarkCaretRestore', true);
          }

          if (!pendingImeMarks) return null;

          // 3. 조합이 진행 중이면 절대 개입하지 않음 (pendingImeMarks는 유지)
          const hasCompositionMeta = transactions.some(tr => Boolean(tr.getMeta('composition')));
          if (hasCompositionMeta || isComposingDom || Boolean(currentView?.composing)) {
            return null;
          }

          // 4. 비조합 상태로 넘어온 트랜잭션에서 연속 조합 동안 누적된 첫 글자 마크 누락 구간 보정
          //    (이전 문서 좌표를 tr.mapping으로 안전 매핑하고, 붙여넣기 텍스트 오염 방지)
          const snapshot = pendingImeMarks;
          pendingImeMarks = null;
          clearFlushTimer();

          if (snapshot.epoch !== stateEpoch) return null;

          const startPos = Math.max(0, Math.min(snapshot.from, newState.doc.content.size));
          const mappedOldTo = transactions.reduce(
            (pos, tr) => tr.mapping.map(pos, -1),
            oldState.selection.to
          );
          const isPaste = transactions.some(tr => Boolean(tr.getMeta('paste')));
          const candidateEnd =
            docChanged && !isPaste
              ? Math.max(mappedOldTo, newState.selection.to)
              : mappedOldTo;
          const endPos = clampEndPosToSameTextblock(newState.doc, startPos, candidateEnd);
          if (endPos <= startPos) return null;

          const tr = newState.tr;
          let needsMarkFix = false;

          for (const mark of snapshot.marks) {
            if (!rangeFullyHasMark(newState.doc, startPos, endPos, mark)) {
              tr.addMark(startPos, endPos, mark);
              needsMarkFix = true;
            }
          }

          if (!needsMarkFix) return null;
          if (newState.selection.empty && newState.selection.to === endPos) {
            tr.setStoredMarks(snapshot.marks);
          }
          return tr;
        },

        props: {
          decorations(state) {
            return storedMarkCaretPluginKey.getState(state) ?? DecorationSet.empty;
          },
          handleDOMEvents: {
            compositionstart(view) {
              isComposingDom = true;
              clearFlushTimer();

              const { storedMarks, selection, doc } = view.state;

              // Windows 연속 한글 타자: 직전 글자의 pendingImeMarks가 같은 문단 내 앞선 위치에서
              // 아직 미소비 상태라면 덮어쓰지 않고 보존(첫 글자 보정 범위 유지)
              if (
                pendingImeMarks &&
                pendingImeMarks.epoch === stateEpoch &&
                selection.empty &&
                selection.from >= pendingImeMarks.from
              ) {
                try {
                  const safePrevFrom = Math.min(pendingImeMarks.from, doc.content.size);
                  if (doc.resolve(safePrevFrom).sameParent(selection.$from)) {
                    return false;
                  }
                } catch {
                  // 문단 구조 변경 시 새 스냅샷으로 갱신
                }
              }

              if (selection.empty && storedMarks && storedMarks.length > 0) {
                pendingImeMarks = {
                  marks: storedMarks,
                  from: selection.from,
                  epoch: stateEpoch,
                };
              } else {
                pendingImeMarks = null;
              }
              return false;
            },
            compositionend(view) {
              isComposingDom = false;
              const capturedEpoch = stateEpoch;

              // 1차: microtask에서 즉시 보정 시도 (연속 조합이 바로 열렸다면 내부 가드가 유지)
              queueMicrotask(() => {
                flushPendingImeMarksIfIdle(view, capturedEpoch);
              });

              // 2차 안전망: ProseMirror leaveComposition(20ms) 종료 직후 비조합 전환 시 보정 보장
              clearFlushTimer();
              flushTimerId = window.setTimeout(() => {
                flushTimerId = null;
                flushPendingImeMarksIfIdle(view, capturedEpoch);
              }, 45);
              return false;
            },
            blur() {
              resetPluginState();
              return false;
            },
          },
        },
      }),
    ];
  },
});
