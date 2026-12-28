import { useEffect, useMemo, useState } from 'react';
import { FileText, Folder, GitCompare, PenLine } from 'lucide-react';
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

  if (!activeItem) return null;

  const currentMergedText =
    activeItem.id in mergedDrafts ? mergedDrafts[activeItem.id] : localPlain;
  const mergedCharCount = countPlainTextWithSpaces(currentMergedText);

  const handleInitMergeTab = () => {
    if (!activeItem.isFolder && !(activeItem.id in mergedDrafts)) {
      onChangeMergedDraft(activeItem.id, localPlain);
    }
    onActiveModeChange('merge');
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
              onClick={handleInitMergeTab}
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
        <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden">
          <div className="flex items-center gap-3 text-[11px] px-1 shrink-0 flex-wrap">
            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
              <span className="w-2 h-2 rounded-sm bg-emerald-500/40 border border-emerald-500/60" />
              로컬에 새로 추가된 내용
            </span>
            <span className="inline-flex items-center gap-1 text-red-400 font-medium">
              <span className="w-2 h-2 rounded-sm bg-red-500/30 border border-red-500/60" />
              서버에만 있는 내용
            </span>
          </div>

          <div className="flex-1 min-h-[200px] max-h-[42vh] grid grid-cols-1 md:grid-cols-2 gap-2.5 overflow-hidden">
            {/* 좌측: 서버 최신본 기준 (서버에만 있는 내용 빨강 표시) */}
            <div
              className={`rounded-xl border flex flex-col overflow-hidden ${
                isDark ? 'bg-[#0A0B0E] border-white/[0.08]' : 'bg-white border-black/[0.08]'
              }`}
            >
              <div
                className={`px-3 py-1.5 border-b text-[11px] font-bold flex items-center justify-between shrink-0 ${
                  isDark
                    ? 'bg-amber-500/[0.08] border-white/[0.06] text-amber-300'
                    : 'bg-amber-50 border-black/[0.06] text-amber-800'
                }`}
              >
                <span>서버 버전</span>
                <span className="font-normal opacity-80">
                  {activeItem.serverCharCount === null
                    ? '없음'
                    : `${activeItem.serverCharCount.toLocaleString()}자`}
                </span>
              </div>
              <div className="flex-1 overflow-y-auto p-3 text-xs font-serif leading-relaxed whitespace-pre-wrap break-words select-text">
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
                          className="bg-red-500/20 text-red-400 line-through px-0.5 rounded"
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

            {/* 우측: 내 로컬 원고 (로컬에 추가된 내용 초록 표시) */}
            <div
              className={`rounded-xl border flex flex-col overflow-hidden ${
                isDark ? 'bg-[#0A0B0E] border-white/[0.08]' : 'bg-white border-black/[0.08]'
              }`}
            >
              <div
                className={`px-3 py-1.5 border-b text-[11px] font-bold flex items-center justify-between shrink-0 ${
                  isDark
                    ? 'bg-[#5E6AD2]/15 border-white/[0.06] text-[#A5AEFF]'
                    : 'bg-[#5E6AD2]/10 border-black/[0.06] text-[#434FB8]'
                }`}
              >
                <span>내 로컬 원고</span>
                <span className="font-normal opacity-80">
                  {activeItem.localCharCount.toLocaleString()}자
                </span>
              </div>
              <div className="flex-1 overflow-y-auto p-3 text-xs font-serif leading-relaxed whitespace-pre-wrap break-words select-text">
                {localPlain.length === 0 ? (
                  <span className="text-gray-500 italic">(빈 원고)</span>
                ) : (
                  diffChanges.map((change, idx) => {
                    if (change.type === 'removed') return null;
                    if (change.type === 'added') {
                      return (
                        <span
                          key={idx}
                          className="bg-emerald-500/20 text-emerald-400 font-semibold px-0.5 rounded"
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
        /* 직접 편집해 병합 모드 */
        <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden">
          <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => onChangeMergedDraft(activeItem.id, localPlain)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  isDark
                    ? 'border-[#5E6AD2]/40 bg-[#5E6AD2]/10 text-[#A5AEFF] hover:bg-[#5E6AD2]/20'
                    : 'border-[#5E6AD2]/30 bg-[#5E6AD2]/10 text-[#434FB8] hover:bg-[#5E6AD2]/20'
                }`}
              >
                로컬 원고 불러오기
              </button>
              <button
                type="button"
                onClick={() => onChangeMergedDraft(activeItem.id, serverPlain)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  isDark
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                    : 'border-amber-500/40 bg-amber-50 text-amber-800 hover:bg-amber-100'
                }`}
              >
                서버 원고 불러오기
              </button>
              <button
                type="button"
                onClick={() => {
                  const combined = [
                    serverPlain ? `[서버 버전]\n${serverPlain}` : '',
                    localPlain ? `[내 로컬 원고]\n${localPlain}` : '',
                  ]
                    .filter(Boolean)
                    .join('\n\n---\n\n');
                  onChangeMergedDraft(activeItem.id, combined);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                  isDark
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-emerald-500/40 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                }`}
              >
                서버 + 로컬 이어붙이기
              </button>
            </div>
            <span className={`text-[11px] font-semibold tabular-nums ${isDark ? 'text-emerald-400' : 'text-emerald-700'}`}>
              병합본 {mergedCharCount.toLocaleString()}자
            </span>
          </div>

          <textarea
            aria-label="병합할 최종 원고 편집"
            value={currentMergedText}
            onChange={e => onChangeMergedDraft(activeItem.id, e.target.value)}
            placeholder="서버 원고와 로컬 원고에서 남길 내용을 자유롭게 합쳐 편집한 뒤 아래 [병합본으로 저장] 버튼을 눌러주세요."
            className={`flex-1 min-h-[220px] max-h-[42vh] w-full rounded-xl border p-3.5 text-xs font-serif leading-relaxed outline-none resize-none ${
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
