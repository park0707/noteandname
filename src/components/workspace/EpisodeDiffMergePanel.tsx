import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Folder, GitCompare, PenLine, RotateCcw } from 'lucide-react';
import { diffWords } from './utils';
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
}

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

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildInlineDiffMergeHtml(
  changes: { type: 'added' | 'removed' | 'common'; value: string }[],
  isDark: boolean
): string {
  const serverCls = isDark
    ? 'bg-red-500/20 text-red-300 border-b border-red-400/50 rounded px-0.5'
    : 'bg-red-100 text-red-700 border-b border-red-400 rounded px-0.5';
  const localCls = isDark
    ? 'bg-emerald-500/20 text-emerald-300 border-b border-emerald-400/50 rounded px-0.5'
    : 'bg-emerald-100 text-emerald-700 border-b border-emerald-400 rounded px-0.5';

  return changes
    .map(change => {
      const escaped = escapeHtmlText(change.value);
      if (change.type === 'removed') {
        return `<span data-merge-origin="server" class="${serverCls}">${escaped}</span>`;
      }
      if (change.type === 'added') {
        return `<span data-merge-origin="local" class="${localCls}">${escaped}</span>`;
      }
      return escaped;
    })
    .join('');
}

function buildCombinedPlainFromDiff(
  changes: { type: 'added' | 'removed' | 'common'; value: string }[]
): string {
  return changes.map(c => c.value).join('');
}

function extractEditablePlainText(el: HTMLElement): string {
  const raw = (el.innerText ?? el.textContent ?? '').replace(/\r\n/g, '\n').replace(/\u200B/g, '');
  // contentEditable 끝부분에 브라우저가 삽입하는 단일 개행 정규화
  return raw.endsWith('\n') && !raw.endsWith('\n\n') ? raw.slice(0, -1) : raw;
}

export default function EpisodeDiffMergePanel({
  isDark,
  items,
  mergedDrafts,
  onChangeMergedDraft,
  activeMode,
  onActiveModeChange,
}: EpisodeDiffMergePanelProps) {
  const [selectedId, setSelectedId] = useState<string>(() => {
    const firstDoc = items.find(i => !i.isFolder);
    return firstDoc?.id ?? items[0]?.id ?? '';
  });
  const [editorResetNonce, setEditorResetNonce] = useState(0);

  const mergeEditorRef = useRef<HTMLDivElement | null>(null);
  const mergedHtmlCacheRef = useRef<{ [episodeId: string]: string }>({});
  const onChangeMergedDraftRef = useRef(onChangeMergedDraft);
  onChangeMergedDraftRef.current = onChangeMergedDraft;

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

  const diffChanges = useMemo(() => {
    if (!activeItem || activeItem.isFolder) return [];
    return diffWords(activeItem.serverContent ?? '', activeItem.localContent ?? '');
  }, [activeItem]);

  // 직접 편집 병합 모드 진입 · 회차 전환 · 초기화 시에만 DOM innerHTML 주입 (타이핑/IME 중 커서 튐 0%)
  useEffect(() => {
    if (activeMode !== 'merge' || !activeItem || activeItem.isFolder) return;
    const el = mergeEditorRef.current;
    if (!el) return;

    const cachedHtml = mergedHtmlCacheRef.current[activeItem.id];
    if (cachedHtml !== undefined) {
      el.innerHTML = cachedHtml;
      return;
    }

    const initialHtml = buildInlineDiffMergeHtml(diffChanges, isDark);
    mergedHtmlCacheRef.current[activeItem.id] = initialHtml;
    el.innerHTML = initialHtml;
    onChangeMergedDraftRef.current(activeItem.id, buildCombinedPlainFromDiff(diffChanges));
  }, [activeMode, activeItem, diffChanges, isDark, editorResetNonce]);

  if (!activeItem) return null;

  const currentMergedText =
    activeItem.id in mergedDrafts
      ? mergedDrafts[activeItem.id]
      : buildCombinedPlainFromDiff(diffChanges);
  const mergedCharCount = countPlainTextWithSpaces(currentMergedText);

  const applyMergePreset = (mode: 'diff' | 'local' | 'server') => {
    if (activeItem.isFolder) return;
    let nextHtml: string;
    let nextPlain: string;
    if (mode === 'local') {
      nextHtml = escapeHtmlText(localPlain);
      nextPlain = localPlain;
    } else if (mode === 'server') {
      nextHtml = escapeHtmlText(serverPlain);
      nextPlain = serverPlain;
    } else {
      nextHtml = buildInlineDiffMergeHtml(diffChanges, isDark);
      nextPlain = buildCombinedPlainFromDiff(diffChanges);
    }
    mergedHtmlCacheRef.current[activeItem.id] = nextHtml;
    onChangeMergedDraft(activeItem.id, nextPlain);
    if (mergeEditorRef.current) {
      mergeEditorRef.current.innerHTML = nextHtml;
    } else {
      setEditorResetNonce(n => n + 1);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
      {/* 다건 충돌 시 회차 선택 탭 */}
      {items.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 shrink-0">
          {items.map(item => {
            const isSelected = item.id === activeItem.id;
            const hasEditedDraft = item.id in mergedDrafts;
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

      {/* 선택 회차 메타 + 모드 전환 바 */}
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
              <span>좌우 차이 비교</span>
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
              <span>직접 편집해 병합</span>
            </button>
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
          <div className="flex items-center gap-3 text-[11px] px-1 shrink-0 flex-wrap">
            <span className="inline-flex items-center gap-1 text-red-400 font-medium">
              <span className="w-2 h-2 rounded-sm bg-red-500/30 border border-red-500/60" />
              서버에만 있는 내용
            </span>
            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
              <span className="w-2 h-2 rounded-sm bg-emerald-500/40 border border-emerald-500/60" />
              로컬에 새로 추가된 내용
            </span>
          </div>

          {/* 명시적 높이 + grid-rows-[minmax(0,1fr)] + 자식 min-h-0으로 좌우 패널 독립 마우스 휠 스크롤 보장 */}
          <div className="h-[46vh] min-h-[260px] max-h-[520px] grid grid-cols-1 md:grid-cols-2 grid-rows-2 md:grid-rows-[minmax(0,1fr)] gap-2.5">
            {/* 좌측: 서버 버전 */}
            <div
              className={`min-h-0 h-full rounded-xl border flex flex-col overflow-hidden ${
                isDark ? 'bg-[#0A0B0E] border-white/[0.08]' : 'bg-white border-black/[0.08]'
              }`}
            >
              <div
                className={`px-3 py-1.5 border-b text-[11px] font-bold flex items-center justify-between shrink-0 ${
                  isDark
                    ? 'bg-red-500/[0.08] border-white/[0.06] text-red-300'
                    : 'bg-red-50 border-black/[0.06] text-red-700'
                }`}
              >
                <span>서버 버전</span>
                <span className="font-normal opacity-80">
                  {activeItem.serverCharCount === null
                    ? '없음'
                    : `${activeItem.serverCharCount.toLocaleString()}자`}
                </span>
              </div>
              <div
                data-diff-scroll="server"
                tabIndex={0}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3.5 text-xs font-serif leading-relaxed whitespace-pre-wrap break-words select-text"
              >
                {activeItem.serverContent === null ? (
                  <span className="text-gray-500 italic">(서버에 저장된 본문이 없습니다)</span>
                ) : serverPlain.length === 0 ? (
                  <span className="text-gray-500 italic">(빈 원고)</span>
                ) : (
                  diffChanges.map((change, idx) => {
                    if (change.type === 'added') return null;
                    if (change.type === 'removed') {
                      return (
                        <span
                          key={idx}
                          className={
                            isDark
                              ? 'bg-red-500/20 text-red-300 line-through px-0.5 rounded'
                              : 'bg-red-100 text-red-700 line-through px-0.5 rounded'
                          }
                        >
                          {change.value}
                        </span>
                      );
                    }
                    return <span key={idx}>{change.value}</span>;
                  })
                )}
              </div>
            </div>

            {/* 우측: 내 로컬 원고 */}
            <div
              className={`min-h-0 h-full rounded-xl border flex flex-col overflow-hidden ${
                isDark ? 'bg-[#0A0B0E] border-white/[0.08]' : 'bg-white border-black/[0.08]'
              }`}
            >
              <div
                className={`px-3 py-1.5 border-b text-[11px] font-bold flex items-center justify-between shrink-0 ${
                  isDark
                    ? 'bg-emerald-500/[0.08] border-white/[0.06] text-emerald-300'
                    : 'bg-emerald-50 border-black/[0.06] text-emerald-700'
                }`}
              >
                <span>내 로컬 원고</span>
                <span className="font-normal opacity-80">
                  {activeItem.localCharCount.toLocaleString()}자
                </span>
              </div>
              <div
                data-diff-scroll="local"
                tabIndex={0}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3.5 text-xs font-serif leading-relaxed whitespace-pre-wrap break-words select-text"
              >
                {localPlain.length === 0 ? (
                  <span className="text-gray-500 italic">(빈 원고)</span>
                ) : (
                  diffChanges.map((change, idx) => {
                    if (change.type === 'removed') return null;
                    if (change.type === 'added') {
                      return (
                        <span
                          key={idx}
                          className={
                            isDark
                              ? 'bg-emerald-500/20 text-emerald-300 font-semibold px-0.5 rounded'
                              : 'bg-emerald-100 text-emerald-700 font-semibold px-0.5 rounded'
                          }
                        >
                          {change.value}
                        </span>
                      );
                    }
                    return <span key={idx}>{change.value}</span>;
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* 직접 편집해 병합 모드: 일치=일반 텍스트 · 서버=적색 · 로컬=녹색 인라인 하이라이트 편집기 */
        <div className="flex flex-col gap-2 min-h-0">
          <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => applyMergePreset('diff')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  isDark
                    ? 'border-white/[0.12] bg-white/[0.04] text-[#EDEDEF] hover:bg-white/[0.08]'
                    : 'border-black/[0.12] bg-gray-100 text-[#121316] hover:bg-gray-200'
                }`}
              >
                <RotateCcw className="w-3 h-3 shrink-0" />
                <span>충돌 표시로 초기화</span>
              </button>
              <button
                type="button"
                onClick={() => applyMergePreset('local')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  isDark
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-emerald-500/40 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                }`}
              >
                로컬 원고만 남기기
              </button>
              <button
                type="button"
                onClick={() => applyMergePreset('server')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  isDark
                    ? 'border-red-500/35 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                    : 'border-red-500/40 bg-red-50 text-red-800 hover:bg-red-100'
                }`}
              >
                서버 원고만 남기기
              </button>
            </div>
            <span className={`text-[11px] font-semibold tabular-nums ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}>
              병합본 {mergedCharCount.toLocaleString()}자
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px] px-1 flex-wrap shrink-0">
            <div className="flex items-center gap-3 flex-wrap">
              <span className={isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}>일반 글자: 서버·로컬 일치</span>
              <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                <span className="w-2 h-2 rounded-sm bg-red-500/30 border border-red-500/60" />
                빨간색: 서버 버전
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                <span className="w-2 h-2 rounded-sm bg-emerald-500/40 border border-emerald-500/60" />
                초록색: 내 로컬 버전
              </span>
            </div>
            <span className={`text-[10px] ${isDark ? 'text-gray-500' : 'text-gray-500'}`}>
              저장 시 색상은 제거되고 순수 글자만 저장됩니다
            </span>
          </div>

          <div
            ref={mergeEditorRef}
            role="textbox"
            aria-multiline="true"
            aria-label="병합할 최종 원고 편집"
            contentEditable={true}
            suppressContentEditableWarning={true}
            spellCheck={false}
            data-merge-editor="true"
            onInput={e => {
              const el = e.currentTarget;
              mergedHtmlCacheRef.current[activeItem.id] = el.innerHTML;
              onChangeMergedDraft(activeItem.id, extractEditablePlainText(el));
            }}
            onDrop={e => e.preventDefault()}
            onPaste={e => {
              e.preventDefault();
              const plain = e.clipboardData.getData('text/plain');
              const selection = window.getSelection();
              if (!selection || selection.rangeCount === 0) return;
              const range = selection.getRangeAt(0);
              range.deleteContents();
              const textNode = document.createTextNode(plain);
              range.insertNode(textNode);
              range.setStartAfter(textNode);
              range.setEndAfter(textNode);
              selection.removeAllRanges();
              selection.addRange(range);
              const el = e.currentTarget;
              mergedHtmlCacheRef.current[activeItem.id] = el.innerHTML;
              onChangeMergedDraft(activeItem.id, extractEditablePlainText(el));
            }}
            className={`h-[44vh] min-h-[250px] max-h-[500px] w-full rounded-xl border p-4 text-xs font-serif leading-relaxed outline-none overflow-y-auto overscroll-contain whitespace-pre-wrap break-words select-text ${
              isDark
                ? 'bg-[#08090A] border-emerald-500/35 text-[#EDEDEF] focus:border-emerald-400'
                : 'bg-white border-emerald-500/45 text-[#121316] focus:border-emerald-600'
            }`}
          />
        </div>
      )}
    </div>
  );
}
