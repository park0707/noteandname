import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Folder, GitCompare, PenLine, RotateCcw } from 'lucide-react';
import { ChangeSet, EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import {
  MergeView,
  getChunks,
  getOriginalDoc,
  unifiedMergeView,
  updateOriginalDoc,
} from '@codemirror/merge';
import {
  countPlainTextWithSpaces,
  htmlToPlainTextForMerge,
} from '../../lib/episodeSyncUtils';

export interface DiffMergeTargetItem {
  id: string;
  title: string;
  isFolder: boolean;
  localContent: string;
  serverContent: string | null;
  localCharCount: number;
  serverCharCount: number | null;
  localUpdatedAt: string;
  serverUpdatedAt: string | null;
  statusBadge?: string;
}

interface EpisodeDiffMergePanelProps {
  isDark: boolean;
  items: DiffMergeTargetItem[];
  mergedDrafts: { [episodeId: string]: string };
  onChangeMergedDraft: (episodeId: string, nextPlainText: string) => void;
  activeMode: 'diff' | 'merge';
  onActiveModeChange: (mode: 'diff' | 'merge') => void;
  serverDrafts?: { [episodeId: string]: string };
  onChangeServerDraft?: (episodeId: string, nextPlainText: string) => void;
  localDrafts?: { [episodeId: string]: string };
  onChangeLocalDraft?: (episodeId: string, nextPlainText: string) => void;
}

const KOREAN_MERGE_PHRASES = EditorState.phrases.of({
  '$ unchanged lines': '동일한 $줄 숨김 (클릭해 펼치기)',
  '$ more lines': '$줄 더 보기',
  'Revert this chunk': '이 구간 되돌리기',
  Accept: '로컬 유지',
  Reject: '서버로 교체',
});

interface OriginMarkRange {
  from: number;
  to: number;
  origin: 'server' | 'local';
}

const addOriginMarks = StateEffect.define<OriginMarkRange[]>();
const clearOriginMarks = StateEffect.define<null>();

const serverOriginMark = Decoration.mark({
  class: 'cm-origin-server',
  attributes: { 'data-merge-origin': 'server' },
});

const localOriginMark = Decoration.mark({
  class: 'cm-origin-local',
  attributes: { 'data-merge-origin': 'local' },
});

const mergedOriginMarksField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(clearOriginMarks)) {
        next = Decoration.none;
      } else if (effect.is(addOriginMarks)) {
        const additions = effect.value
          .filter(r => r.to > r.from)
          .sort((a, b) => a.from - b.from || a.to - b.to)
          .map(r =>
            (r.origin === 'server' ? serverOriginMark : localOriginMark).range(r.from, r.to)
          );
        if (additions.length > 0) {
          next = next.update({ add: additions, sort: true });
        }
      }
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field),
});

function formatDateTime(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}.${mm}.${dd} ${hh}:${mi}`;
}

function buildNovelflowProseTheme(isDark: boolean, isUnified: boolean) {
  return EditorView.theme(
    {
      '&': {
        backgroundColor: isDark ? '#0A0B0E' : '#FFFFFF',
        color: isDark ? '#EDEDEF' : '#121316',
        fontFamily:
          'ui-serif, Georgia, Cambria, "Nanum Myeongjo", "Batang", "Times New Roman", serif',
        fontSize: '13px',
        lineHeight: '1.75',
        ...(isUnified ? { height: '100%' } : {}),
      },
      '&.cm-focused': {
        outline: 'none',
      },
      '.cm-scroller': {
        fontFamily: 'inherit',
        lineHeight: '1.75',
        ...(isUnified
          ? { overflow: 'auto', overscrollBehavior: 'contain' }
          : { overflow: 'visible' }),
      },
      '.cm-content': {
        padding: '12px 14px',
        caretColor: isDark ? '#7480E2' : '#5E6AD2',
      },
      '.cm-line': {
        padding: '1px 2px',
      },
      '.cm-gutters': {
        backgroundColor: isDark ? '#0F1014' : '#F4F4F6',
        borderRight: isDark
          ? '1px solid rgba(255, 255, 255, 0.06)'
          : '1px solid rgba(0, 0, 0, 0.06)',
        color: isDark ? '#6B7280' : '#9CA3AF',
      },
      '.cm-changeGutter': {
        width: '4px',
      },
      '.cm-changedLineGutter': {
        backgroundColor: isDark ? '#10B981' : '#059669',
      },
      '.cm-deletedLineGutter': {
        backgroundColor: isDark ? '#EF4444' : '#DC2626',
      },
      '.cm-collapsedLines': {
        padding: '6px 12px',
        margin: '6px 0',
        borderRadius: '8px',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
        fontSize: '11px',
        fontWeight: '600',
        textAlign: 'center',
        cursor: 'pointer',
        background: isDark
          ? 'linear-gradient(180deg, rgba(94,106,210,0.14), rgba(94,106,210,0.08))'
          : 'linear-gradient(180deg, rgba(94,106,210,0.12), rgba(94,106,210,0.06))',
        color: isDark ? '#A5AEFF' : '#434FB8',
        border: isDark
          ? '1px solid rgba(94,106,210,0.28)'
          : '1px solid rgba(94,106,210,0.25)',
      },
      '.cm-collapsedLines:hover': {
        background: isDark ? 'rgba(94,106,210,0.22)' : 'rgba(94,106,210,0.16)',
      },
      // 서버 전용(적색) — MergeView 좌측(a) 및 unifiedMergeView 삭제 위젯
      '.cm-deletedChunk': {
        backgroundColor: isDark ? 'rgba(239, 68, 68, 0.13)' : '#FEF2F2',
        borderLeft: isDark ? '3px solid rgba(248, 113, 113, 0.7)' : '3px solid #EF4444',
        padding: '4px 8px',
        margin: '4px 0',
        borderRadius: '0 6px 6px 0',
      },
      '.cm-deletedLine': {
        color: isDark ? '#FCA5A5' : '#B91C1C',
      },
      '.cm-merge-a .cm-changedLine': {
        backgroundColor: isDark ? 'rgba(239, 68, 68, 0.14)' : '#FEF2F2',
      },
      '.cm-merge-a .cm-changedText, .cm-deletedText': {
        backgroundColor: isDark ? 'rgba(239, 68, 68, 0.32)' : '#FECACA',
        backgroundImage: 'none',
        borderRadius: '3px',
      },
      // 로컬 변경(녹색) — MergeView 우측(b) 및 unifiedMergeView 편집 대상 줄
      '.cm-merge-b .cm-changedLine, .cm-insertedLine, .cm-changedLine': {
        backgroundColor: isDark ? 'rgba(16, 185, 129, 0.14)' : '#ECFDF5',
      },
      '.cm-merge-b .cm-changedText, .cm-changedText': {
        backgroundColor: isDark ? 'rgba(16, 185, 129, 0.32)' : '#A7F3D0',
        backgroundImage: 'none',
        borderRadius: '3px',
      },
      '.cm-chunkButtons': {
        display: 'flex',
        justifyContent: 'flex-end',
        gap: '6px',
        padding: '4px 6px',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      },
      '.cm-chunkButtons button': {
        fontSize: '11px',
        fontWeight: '700',
        padding: '3px 10px',
        borderRadius: '6px',
        cursor: 'pointer',
        border: '1px solid transparent',
        transition: 'opacity 120ms ease, background-color 120ms ease',
      },
      '.cm-chunkButtons button[name="accept"]': {
        backgroundColor: isDark ? 'rgba(16, 185, 129, 0.22)' : '#D1FAE5',
        color: isDark ? '#6EE7B7' : '#047857',
        borderColor: isDark ? 'rgba(16, 185, 129, 0.45)' : '#6EE7B7',
      },
      '.cm-chunkButtons button[name="reject"]': {
        backgroundColor: isDark ? 'rgba(239, 68, 68, 0.22)' : '#FEE2E2',
        color: isDark ? '#FCA5A5' : '#B91C1C',
        borderColor: isDark ? 'rgba(239, 68, 68, 0.45)' : '#FCA5A5',
      },
      '.cm-chunkButtons button[name="merge-both"]': {
        backgroundColor: isDark ? 'rgba(94, 106, 210, 0.25)' : '#E0E7FF',
        color: isDark ? '#C7D2FE' : '#3730A3',
        borderColor: isDark ? 'rgba(94, 106, 210, 0.5)' : '#A5B4FC',
      },
      '.cm-chunkButtons button:hover': {
        opacity: '0.88',
      },
      // '둘 다 합쳐서 편집' 후 원본 출처 구분 밑줄 (저장 시 제외되는 시각 전용 데코레이션)
      '.cm-origin-server': {
        textDecorationLine: 'underline',
        textDecorationColor: isDark ? 'rgba(248, 113, 113, 0.85)' : '#EF4444',
        textDecorationThickness: '2px',
        textUnderlineOffset: '4px',
        backgroundColor: isDark ? 'rgba(239, 68, 68, 0.08)' : 'rgba(239, 68, 68, 0.06)',
        borderRadius: '2px',
      },
      '.cm-origin-local': {
        textDecorationLine: 'underline',
        textDecorationColor: isDark ? 'rgba(52, 211, 153, 0.85)' : '#10B981',
        textDecorationThickness: '2px',
        textUnderlineOffset: '4px',
        backgroundColor: isDark ? 'rgba(16, 185, 129, 0.08)' : 'rgba(16, 185, 129, 0.06)',
        borderRadius: '2px',
      },
    },
    { dark: isDark }
  );
}

function mergeBothChunk(view: EditorView, buttonEl: HTMLElement): boolean {
  const deletedChunkDom = buttonEl.closest('.cm-deletedChunk');
  if (!deletedChunkDom) return false;
  const pos = view.posAtDOM(deletedChunkDom);
  const chunkInfo = getChunks(view.state);
  const chunk = chunkInfo?.chunks.find(ch => ch.fromB <= pos && ch.endB >= pos);
  if (!chunk) return false;

  const orig = getOriginalDoc(view.state);
  const serverPart =
    chunk.fromA < chunk.toA
      ? orig.sliceString(chunk.fromA, Math.max(chunk.fromA, chunk.toA - 1))
      : '';
  const localPart =
    chunk.fromB < chunk.toB
      ? view.state.sliceDoc(chunk.fromB, Math.max(chunk.fromB, chunk.toB - 1))
      : '';
  const combinedBase = [serverPart, localPart].filter(Boolean).join(view.state.lineBreak);

  const hasDocTrailingBreak =
    (chunk.fromB !== chunk.toB || chunk.fromA !== chunk.toA) &&
    chunk.toB <= view.state.doc.length;
  const insertForDoc = hasDocTrailingBreak ? combinedBase + view.state.lineBreak : combinedBase;

  const hasOrigTrailingBreak =
    (chunk.fromB !== chunk.toB || chunk.fromA !== chunk.toA) &&
    chunk.toA <= orig.length;
  const insertForOrig = hasOrigTrailingBreak ? combinedBase + view.state.lineBreak : combinedBase;

  const origChanges = ChangeSet.of(
    { from: chunk.fromA, to: Math.min(orig.length, chunk.toA), insert: insertForOrig },
    orig.length
  );

  const originMarks: OriginMarkRange[] = [];
  const baseFrom = chunk.fromB;
  if (serverPart.length > 0 && localPart.length > 0) {
    originMarks.push({
      from: baseFrom,
      to: baseFrom + serverPart.length,
      origin: 'server',
    });
    const localStart = baseFrom + serverPart.length + view.state.lineBreak.length;
    originMarks.push({
      from: localStart,
      to: localStart + localPart.length,
      origin: 'local',
    });
  } else if (serverPart.length > 0) {
    originMarks.push({
      from: baseFrom,
      to: baseFrom + serverPart.length,
      origin: 'server',
    });
  } else if (localPart.length > 0) {
    originMarks.push({
      from: baseFrom,
      to: baseFrom + localPart.length,
      origin: 'local',
    });
  }

  view.dispatch({
    changes: {
      from: chunk.fromB,
      to: Math.min(view.state.doc.length, chunk.toB),
      insert: insertForDoc,
    },
    effects: [
      updateOriginalDoc.of({
        doc: origChanges.apply(orig),
        changes: origChanges,
      }),
      ...(originMarks.length > 0 ? [addOriginMarks.of(originMarks)] : []),
    ],
    selection: { anchor: chunk.fromB },
    userEvent: 'input',
  });
  view.focus();
  return true;
}

function createMergeControlRenderer(getView: () => EditorView | null) {
  return (type: 'reject' | 'accept', action: (e: MouseEvent) => void): HTMLElement => {
    if (type === 'accept') {
      const acceptBtn = document.createElement('button');
      acceptBtn.type = 'button';
      acceptBtn.name = 'accept';
      acceptBtn.textContent = '로컬 유지';
      acceptBtn.title = '이 충돌 구간을 내 로컬 원고로 확정합니다';
      acceptBtn.addEventListener('click', action);
      return acceptBtn;
    }

    const group = document.createElement('span');
    group.style.display = 'inline-flex';
    group.style.gap = '6px';

    const rejectBtn = document.createElement('button');
    rejectBtn.type = 'button';
    rejectBtn.name = 'reject';
    rejectBtn.textContent = '서버로 교체';
    rejectBtn.title = '이 충돌 구간을 서버 원고로 바꾸고 바로 편집할 수 있게 합니다';
    rejectBtn.addEventListener('click', e => {
      action(e);
      getView()?.focus();
    });

    const mergeBothBtn = document.createElement('button');
    mergeBothBtn.type = 'button';
    mergeBothBtn.name = 'merge-both';
    mergeBothBtn.textContent = '둘 다 합쳐서 편집';
    mergeBothBtn.title = '서버 문장과 로컬 문장을 모두 편집 영역으로 가져와 직접 합쳐 수정합니다';
    mergeBothBtn.addEventListener('mousedown', e => {
      e.preventDefault();
    });
    mergeBothBtn.addEventListener('click', e => {
      e.preventDefault();
      const view = getView();
      if (view) {
        mergeBothChunk(view, mergeBothBtn);
      }
    });

    group.appendChild(rejectBtn);
    group.appendChild(mergeBothBtn);
    return group;
  };
}

export default function EpisodeDiffMergePanel({
  isDark,
  items,
  mergedDrafts,
  onChangeMergedDraft,
  activeMode,
  onActiveModeChange,
  serverDrafts,
  onChangeServerDraft,
  localDrafts,
  onChangeLocalDraft,
}: EpisodeDiffMergePanelProps) {
  const [selectedId, setSelectedId] = useState<string>(() => {
    const firstDoc = items.find(i => !i.isFolder);
    return firstDoc?.id ?? items[0]?.id ?? '';
  });
  const [collapseUnchangedEnabled, setCollapseUnchangedEnabled] = useState<boolean>(true);

  const splitHostRef = useRef<HTMLDivElement | null>(null);
  const splitMergeViewRef = useRef<MergeView | null>(null);
  const unifiedHostRef = useRef<HTMLDivElement | null>(null);
  const unifiedViewRef = useRef<EditorView | null>(null);
  const onChangeMergedDraftRef = useRef(onChangeMergedDraft);
  onChangeMergedDraftRef.current = onChangeMergedDraft;
  const mergedDraftsRef = useRef(mergedDrafts);
  mergedDraftsRef.current = mergedDrafts;
  const onChangeServerDraftRef = useRef(onChangeServerDraft);
  onChangeServerDraftRef.current = onChangeServerDraft;
  const serverDraftsRef = useRef(serverDrafts ?? {});
  serverDraftsRef.current = serverDrafts ?? {};
  const onChangeLocalDraftRef = useRef(onChangeLocalDraft);
  onChangeLocalDraftRef.current = onChangeLocalDraft;
  const localDraftsRef = useRef(localDrafts ?? {});
  localDraftsRef.current = localDrafts ?? {};

  useEffect(() => {
    if (!items.some(i => i.id === selectedId)) {
      const firstDoc = items.find(i => !i.isFolder);
      setSelectedId(firstDoc?.id ?? items[0]?.id ?? '');
    }
  }, [items, selectedId]);

  const activeItem = useMemo(
    () => items.find(i => i.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  );

  const serverPlain = useMemo(
    () => htmlToPlainTextForMerge(activeItem?.serverContent ?? ''),
    [activeItem?.serverContent]
  );
  const localPlain = useMemo(
    () => htmlToPlainTextForMerge(activeItem?.localContent ?? ''),
    [activeItem?.localContent]
  );

  const activeItemId = activeItem?.id ?? '';
  const activeIsFolder = Boolean(activeItem?.isFolder);

  // 탭 1: CodeMirror 6 MergeView (좌측 서버·우측 로컬 양쪽 모두 직접 편집 가능 · 실시간 diff · 공통 줄 자동 접기 · 동기화 마우스 휠 스크롤)
  useEffect(() => {
    if (activeMode !== 'diff' || !activeItemId || activeIsFolder) return;
    const host = splitHostRef.current;
    if (!host) return;
    host.innerHTML = '';

    const canEditServer = Boolean(onChangeServerDraftRef.current);
    const canEditLocal = Boolean(onChangeLocalDraftRef.current);

    const initialServerDoc =
      activeItemId in serverDraftsRef.current ? serverDraftsRef.current[activeItemId] : serverPlain;
    const initialLocalDoc =
      activeItemId in localDraftsRef.current ? localDraftsRef.current[activeItemId] : localPlain;

    const buildPaneExtensions = (side: 'server' | 'local', editable: boolean) => [
      ...(editable
        ? [history(), keymap.of([...defaultKeymap, ...historyKeymap])]
        : [EditorState.readOnly.of(true), EditorView.editable.of(false)]),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        'aria-label': side === 'server' ? '서버 버전 직접 편집' : '내 로컬 원고 직접 편집',
        spellcheck: 'false',
        'data-cm-split-side': side,
      }),
      KOREAN_MERGE_PHRASES,
      buildNovelflowProseTheme(isDark, false),
      ...(editable
        ? [
            EditorView.updateListener.of(update => {
              if (!update.docChanged) return;
              const nextText = update.state.doc.toString();
              if (side === 'server') {
                onChangeServerDraftRef.current?.(activeItemId, nextText);
              } else {
                onChangeLocalDraftRef.current?.(activeItemId, nextText);
              }
            }),
          ]
        : []),
    ];

    const mergeView = new MergeView({
      parent: host,
      a: {
        doc: initialServerDoc,
        extensions: buildPaneExtensions('server', canEditServer),
      },
      b: {
        doc: initialLocalDoc,
        extensions: buildPaneExtensions('local', canEditLocal),
      },
      highlightChanges: true,
      gutter: true,
      ...(collapseUnchangedEnabled
        ? { collapseUnchanged: { margin: 0, minSize: 2 } }
        : {}),
    });

    splitMergeViewRef.current = mergeView;

    // @codemirror/merge 공식 규격: .cm-mergeView 자체에 높이와 overflow:auto를 지정해 좌우 동기화 휠 스크롤 보장
    mergeView.dom.style.height = '100%';
    mergeView.dom.style.overflowY = 'auto';
    mergeView.dom.style.overscrollBehavior = 'contain';
    mergeView.dom.setAttribute('data-cm-merge-scroll', 'split');

    const editorsRow = mergeView.dom.querySelector<HTMLElement>('.cm-mergeViewEditors');
    if (editorsRow) {
      editorsRow.style.display = 'flex';
      editorsRow.style.alignItems = 'stretch';
    }
    const panes = mergeView.dom.querySelectorAll<HTMLElement>('.cm-mergeViewEditor');
    panes.forEach((pane, idx) => {
      pane.style.flex = '1 1 0';
      pane.style.minWidth = '0';
      if (idx === 0) {
        pane.style.borderRight = isDark
          ? '1px solid rgba(255, 255, 255, 0.08)'
          : '1px solid rgba(0, 0, 0, 0.08)';
      }
    });

    return () => {
      splitMergeViewRef.current = null;
      mergeView.destroy();
    };
  }, [
    activeMode,
    activeItemId,
    activeIsFolder,
    serverPlain,
    localPlain,
    isDark,
    collapseUnchangedEnabled,
  ]);

  // 탭 2: CodeMirror 6 unifiedMergeView (단일 창 인라인 서버 적색 + 로컬 녹색 직접 편집 + 구간 원클릭 수락/교체)
  useEffect(() => {
    if (activeMode !== 'merge' || !activeItemId || activeIsFolder) return;
    const host = unifiedHostRef.current;
    if (!host) return;
    host.innerHTML = '';

    const hasExistingDraft = activeItemId in mergedDraftsRef.current;
    const initialDoc = hasExistingDraft ? mergedDraftsRef.current[activeItemId] : localPlain;
    if (!hasExistingDraft) {
      onChangeMergedDraftRef.current(activeItemId, initialDoc);
    }

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialDoc,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({
            'aria-label': '병합할 최종 원고 편집',
            spellcheck: 'false',
            'data-cm-merge-input': 'true',
          }),
          KOREAN_MERGE_PHRASES,
          buildNovelflowProseTheme(isDark, true),
          mergedOriginMarksField,
          unifiedMergeView({
            original: serverPlain,
            highlightChanges: true,
            gutter: true,
            syntaxHighlightDeletions: false,
            allowInlineDiffs: false,
            mergeControls: createMergeControlRenderer(() => unifiedViewRef.current),
            ...(collapseUnchangedEnabled
              ? { collapseUnchanged: { margin: 0, minSize: 2 } }
              : {}),
          }),
          EditorView.updateListener.of(update => {
            if (update.docChanged) {
              onChangeMergedDraftRef.current(activeItemId, update.state.doc.toString());
            }
          }),
        ],
      }),
    });

    unifiedViewRef.current = view;

    return () => {
      unifiedViewRef.current = null;
      view.destroy();
    };
  }, [
    activeMode,
    activeItemId,
    activeIsFolder,
    serverPlain,
    localPlain,
    isDark,
    collapseUnchangedEnabled,
  ]);

  if (!activeItem) return null;

  const currentMergedText =
    activeItem.id in mergedDrafts ? mergedDrafts[activeItem.id] : localPlain;
  const mergedCharCount = countPlainTextWithSpaces(currentMergedText);

  const currentServerText =
    serverDrafts && activeItem.id in serverDrafts ? serverDrafts[activeItem.id] : serverPlain;
  const currentLocalText =
    localDrafts && activeItem.id in localDrafts ? localDrafts[activeItem.id] : localPlain;
  const isServerEdited = currentServerText !== serverPlain;
  const isLocalEdited = currentLocalText !== localPlain;
  const currentServerCharCount = countPlainTextWithSpaces(currentServerText);
  const currentLocalCharCount = countPlainTextWithSpaces(currentLocalText);

  const resetSplitSide = (side: 'server' | 'local') => {
    const mv = splitMergeViewRef.current;
    const originalText = side === 'server' ? serverPlain : localPlain;
    if (mv) {
      const targetView = side === 'server' ? mv.a : mv.b;
      targetView.dispatch({
        changes: { from: 0, to: targetView.state.doc.length, insert: originalText },
      });
    } else if (side === 'server') {
      onChangeServerDraft?.(activeItem.id, originalText);
    } else {
      onChangeLocalDraft?.(activeItem.id, originalText);
    }
  };

  const replaceUnifiedDoc = (nextPlain: string) => {
    const view = unifiedViewRef.current;
    if (view) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: nextPlain },
        effects: clearOriginMarks.of(null),
      });
    } else {
      onChangeMergedDraft(activeItem.id, nextPlain);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
      {/* 다건 충돌 시 회차 선택 탭 */}
      {items.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 shrink-0">
          {items.map(item => {
            const isSelected = item.id === activeItem.id;
            const hasEditedDraft =
              item.id in mergedDrafts ||
              (serverDrafts && item.id in serverDrafts && serverDrafts[item.id] !== htmlToPlainTextForMerge(item.serverContent ?? '')) ||
              (localDrafts && item.id in localDrafts && localDrafts[item.id] !== htmlToPlainTextForMerge(item.localContent ?? ''));
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border whitespace-nowrap inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                  isSelected
                    ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                    : isDark
                      ? 'bg-[#18191D] border-white/[0.08] text-[#A1A1AA] hover:text-white'
                      : 'bg-gray-100 border-black/[0.08] text-[#55555A] hover:text-[#121316]'
                }`}
              >
                {item.isFolder ? (
                  <Folder className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <FileText className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="max-w-[140px] truncate">{item.title || '제목 없음'}</span>
                {hasEditedDraft && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isSelected ? 'bg-emerald-300' : 'bg-emerald-500'
                    }`}
                    title="병합본 편집됨"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 선택 회차 메타 + 공통 숨김 토글 + 모드 전환 바 */}
      <div
        className={`px-3 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2 shrink-0 ${
          isDark ? 'bg-[#0C0D10] border-white/[0.08]' : 'bg-[#F4F4F6] border-black/[0.08]'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {activeItem.isFolder ? (
            <Folder className="w-4 h-4 text-[#5E6AD2] shrink-0" />
          ) : (
            <FileText className="w-4 h-4 text-[#5E6AD2] shrink-0" />
          )}
          <span className={`text-xs font-bold truncate max-w-[200px] ${isDark ? 'text-white' : 'text-[#121316]'}`}>
            {activeItem.title || '제목 없음'}
          </span>
          {activeItem.statusBadge && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-500/15 text-red-400 shrink-0">
              {activeItem.statusBadge}
            </span>
          )}
          <span className={`text-[11px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
            로컬 {activeItem.localCharCount.toLocaleString()}자 ({formatDateTime(activeItem.localUpdatedAt)})
            {' · '}
            서버{' '}
            {activeItem.serverCharCount === null
              ? '없음'
              : `${activeItem.serverCharCount.toLocaleString()}자 (${formatDateTime(activeItem.serverUpdatedAt)})`}
          </span>
        </div>

        {!activeItem.isFolder && (
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <label
              className={`inline-flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer select-none px-2 py-1 rounded-lg border ${
                isDark
                  ? 'border-white/[0.08] bg-white/[0.03] text-[#D4D4D8]'
                  : 'border-black/[0.08] bg-white text-[#3F3F46]'
              }`}
            >
              <input
                type="checkbox"
                aria-label="공통 문단 숨기기"
                checked={collapseUnchangedEnabled}
                onChange={e => setCollapseUnchangedEnabled(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-gray-400 text-[#5E6AD2] focus:ring-[#5E6AD2] cursor-pointer"
              />
              <span>공통 문단 숨기기</span>
            </label>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => onActiveModeChange('diff')}
                aria-pressed={activeMode === 'diff'}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  activeMode === 'diff'
                    ? 'bg-[#5E6AD2] border-[#5E6AD2] text-white'
                    : isDark
                      ? 'border-white/[0.08] text-[#A1A1AA] hover:text-white'
                      : 'border-black/[0.08] text-[#55555A] hover:text-[#121316]'
                }`}
              >
                <GitCompare className="w-3 h-3 shrink-0" />
                <span>좌우 비교 · 편집</span>
              </button>
              <button
                type="button"
                onClick={() => onActiveModeChange('merge')}
                aria-pressed={activeMode === 'merge'}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  activeMode === 'merge'
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : isDark
                      ? 'border-white/[0.08] text-[#A1A1AA] hover:text-white'
                      : 'border-black/[0.08] text-[#55555A] hover:text-[#121316]'
                }`}
              >
                <PenLine className="w-3 h-3 shrink-0" />
                <span>한 창에서 합쳐 편집</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 본문 영역 */}
      {activeItem.isFolder ? (
        <div
          className={`p-4 rounded-xl border text-xs ${
            isDark
              ? 'bg-[#0C0D10] border-white/[0.06] text-[#A1A1AA]'
              : 'bg-gray-50 border-black/[0.06] text-[#55555A]'
          }`}
        >
          폴더 항목은 본문 텍스트 없이 이름·정렬 순서만 반영됩니다.
        </div>
      ) : activeMode === 'diff' ? (
        <div className="flex flex-col gap-2 min-h-0">
          <div className="flex items-center justify-between gap-2 text-[11px] px-1 flex-wrap shrink-0">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                <span className="w-2 h-2 rounded-sm bg-red-500/30 border border-red-500/60" />
                좌측: 서버본 (직접 편집 가능)
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                <span className="w-2 h-2 rounded-sm bg-emerald-500/40 border border-emerald-500/60" />
                우측: 로컬본 (직접 편집 가능)
              </span>
            </div>
            <span className="text-[10px] text-gray-500">
              {collapseUnchangedEnabled
                ? '동일한 문단은 자동 숨김 (클릭해 펼치기 가능)'
                : '전체 문단 표시 중'}
            </span>
          </div>

          <div
            className={`rounded-xl border overflow-hidden flex flex-col ${
              isDark ? 'bg-[#0A0B0E] border-white/[0.08]' : 'bg-white border-black/[0.08]'
            }`}
          >
            {/* 좌/우 컬럼 고정 헤더 */}
            <div
              className={`grid grid-cols-2 border-b text-[11px] font-bold shrink-0 ${
                isDark ? 'border-white/[0.08]' : 'border-black/[0.08]'
              }`}
            >
              <div
                className={`px-3 py-1.5 flex items-center justify-between gap-2 border-r ${
                  isDark
                    ? 'bg-red-500/[0.08] border-white/[0.08] text-red-300'
                    : 'bg-red-50 border-black/[0.08] text-red-700'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span>서버 버전</span>
                  {isServerEdited && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        isDark ? 'bg-red-500/25 text-red-200' : 'bg-red-100 text-red-800'
                      }`}
                    >
                      편집됨
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-2 shrink-0">
                  {isServerEdited && (
                    <button
                      type="button"
                      onClick={() => resetSplitSide('server')}
                      className="text-[10px] font-semibold underline opacity-85 hover:opacity-100 cursor-pointer"
                    >
                      원본 복원
                    </button>
                  )}
                  <span className="font-normal opacity-80 tabular-nums">
                    {activeItem.serverCharCount === null && !isServerEdited
                      ? '없음'
                      : `${currentServerCharCount.toLocaleString()}자`}
                  </span>
                </span>
              </div>
              <div
                className={`px-3 py-1.5 flex items-center justify-between gap-2 ${
                  isDark
                    ? 'bg-emerald-500/[0.08] text-emerald-300'
                    : 'bg-emerald-50 text-emerald-700'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span>내 로컬 원고</span>
                  {isLocalEdited && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        isDark ? 'bg-emerald-500/25 text-emerald-200' : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      편집됨
                    </span>
                  )}
                </span>
                <span className="inline-flex items-center gap-2 shrink-0">
                  {isLocalEdited && (
                    <button
                      type="button"
                      onClick={() => resetSplitSide('local')}
                      className="text-[10px] font-semibold underline opacity-85 hover:opacity-100 cursor-pointer"
                    >
                      원본 복원
                    </button>
                  )}
                  <span className="font-normal opacity-80 tabular-nums">
                    {currentLocalCharCount.toLocaleString()}자
                  </span>
                </span>
              </div>
            </div>

            {/* CodeMirror 6 MergeView 마운트 호스트 */}
            <div
              ref={splitHostRef}
              data-cm-merge-host="split"
              className="h-[44vh] min-h-[260px] max-h-[500px] w-full overflow-hidden"
            />
          </div>
        </div>
      ) : (
        /* 탭 2: CodeMirror 6 unifiedMergeView 직접 편집 병합기 */
        <div className="flex flex-col gap-2 min-h-0">
          <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => replaceUnifiedDoc(localPlain)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  isDark
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-emerald-500/40 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                }`}
              >
                <RotateCcw className="w-3 h-3 shrink-0" />
                <span>로컬 원고로 초기화</span>
              </button>
              <button
                type="button"
                onClick={() => replaceUnifiedDoc(serverPlain)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  isDark
                    ? 'border-red-500/35 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                    : 'border-red-500/40 bg-red-50 text-red-800 hover:bg-red-100'
                }`}
              >
                서버 원고로 채우기
              </button>
            </div>
            <span className={`text-[11px] font-semibold tabular-nums ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}>
              병합본 {mergedCharCount.toLocaleString()}자
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] px-1 flex-wrap shrink-0">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                <span className="w-2 h-2 rounded-sm bg-red-500/30 border border-red-500/60" />
                위(빨간색): 서버 참고 (편집 시 &lsquo;서버로 교체&rsquo; 또는 &lsquo;둘 다 합쳐서 편집&rsquo;)
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                <span className="w-2 h-2 rounded-sm bg-emerald-500/40 border border-emerald-500/60" />
                아래(초록색): 편집 중인 본문
              </span>
            </div>
            <span className="text-[10px] text-gray-500">
              저장 시 빨간 비교 영역·밑줄 표시는 제외되고 편집한 순수 원고만 저장됩니다
            </span>
          </div>

          {/* CodeMirror 6 unifiedMergeView 마운트 호스트 */}
          <div
            ref={unifiedHostRef}
            data-cm-merge-host="unified"
            className={`h-[44vh] min-h-[260px] max-h-[500px] w-full rounded-xl border overflow-hidden ${
              isDark ? 'bg-[#0A0B0E] border-emerald-500/35' : 'bg-white border-emerald-500/45'
            }`}
          />
        </div>
      )}
    </div>
  );
}
