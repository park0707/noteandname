import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, X, Star, FileText } from 'lucide-react';
import type { Snapshot } from '../../types';
import { useAlertConfirm } from '../../../../context/AlertConfirmContext';

interface SnapshotHistoryModalProps {
  isDark: boolean;
  showHistoryModal: boolean;
  setShowHistoryModal: (show: boolean) => void;
  historySnapshots: Snapshot[];
  snapshotNameEditId: string | null;
  setSnapshotNameEditId: (id: string | null) => void;
  snapshotNameEditValue: string;
  setSnapshotNameEditValue: (v: string) => void;
  handleUpdateSnapshotInfo: (snapId: string, updates: Partial<Snapshot>) => void;
  snapshotMemoEditId: string | null;
  setSnapshotMemoEditId: (id: string | null) => void;
  snapshotMemoEditValue: string;
  setSnapshotMemoEditValue: (v: string) => void;
  setDiffTargetSnapshot: (snap: Snapshot) => void;
  setIsDiffMode: (v: boolean) => void;
  handleDeleteSnapshot: (snapId: string) => void;
}

export default function SnapshotHistoryModal(props: SnapshotHistoryModalProps) {
  const { showConfirm } = useAlertConfirm();
  const {
    isDark,
    showHistoryModal,
    setShowHistoryModal,
    historySnapshots,
    snapshotNameEditId,
    setSnapshotNameEditId,
    snapshotNameEditValue,
    setSnapshotNameEditValue,
    handleUpdateSnapshotInfo,
    snapshotMemoEditId,
    setSnapshotMemoEditId,
    snapshotMemoEditValue,
    setSnapshotMemoEditValue,
    setDiffTargetSnapshot,
    setIsDiffMode,
    handleDeleteSnapshot,
  } = props;

  // Search & Filter & Sort States
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [filterBookmarkedOnly, setFilterBookmarkedOnly] = useState(false);
  const cancelInlineEditRef = useRef(false);

  useEffect(() => {
    if (!showHistoryModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      if (document.querySelector('[role="alertdialog"]')) return;
      if (snapshotNameEditId || snapshotMemoEditId) return;
      e.preventDefault();
      setShowHistoryModal(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showHistoryModal, snapshotNameEditId, snapshotMemoEditId, setShowHistoryModal]);

  if (!showHistoryModal || typeof document === 'undefined') return null;

  // Filter and sort snapshots list
  const filteredSnapshots = historySnapshots
    .filter(snap => {
      // 1. Text search by name or memo
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const matchesName = snap.name.toLowerCase().includes(query);
        const matchesMemo = (snap.memo || '').toLowerCase().includes(query);
        if (!matchesName && !matchesMemo) return false;
      }
      // 2. Bookmark filter
      if (filterBookmarkedOnly && !snap.isBookmarked) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      // 3. Sort order
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (timeA && timeB) {
        return sortOrder === 'oldest' ? timeA - timeB : timeB - timeA;
      }
      // Fallback to original array order
      const indexA = historySnapshots.indexOf(a);
      const indexB = historySnapshots.indexOf(b);
      return sortOrder === 'oldest' ? indexB - indexA : indexA - indexB;
    });

  return createPortal(
    <div className="fixed inset-0 z-[9990] flex items-center justify-center p-4 font-sans">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setShowHistoryModal(false)} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="버전 이력 (스냅샷 목록)"
        className={`relative w-full max-w-2xl max-h-[88vh] rounded-2xl border shadow-2xl p-5 md:p-7 flex flex-col gap-3 overflow-hidden ${isDark ? 'bg-[#1E1F22] border-white/[0.08]' : 'bg-white border-black/[0.08]'}`}
      >
        <div className="flex items-start justify-between gap-3 shrink-0">
          <div>
            <h3 className={`font-heading font-bold text-lg sm:text-xl flex items-center gap-2 ${isDark ? 'text-white' : 'text-black'}`}>
              <History className="w-5 h-5 text-[#5E6AD2] shrink-0" />
              <span>버전 이력 (스냅샷 목록)</span>
            </h3>
            <p className="text-xs text-gray-500 mt-1 leading-relaxed">스냅샷의 이름과 메모 영역을 클릭하여 내용을 수정할 수 있습니다. 30일이 지난 스냅샷은 자동으로 정리됩니다.</p>
          </div>
          <button
            type="button"
            onClick={() => setShowHistoryModal(false)}
            className={`p-1.5 rounded-lg transition-colors shrink-0 ${isDark ? 'text-gray-400 hover:bg-white/[0.06] hover:text-white' : 'text-gray-600 hover:bg-black/[0.05] hover:text-black'}`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 검색 및 필터 컨트롤 바 */}
        <div className="flex flex-col sm:flex-row gap-3 text-xs shrink-0">
          {/* 검색창 */}
          <div className="flex-1 relative">
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="이름이나 메모로 검색..."
              className={`w-full pl-3.5 pr-9 py-2.5 rounded-xl border outline-none transition-all ${
                isDark
                  ? 'bg-white/[0.02] border-white/[0.08] text-white focus:border-[#5E6AD2] focus:bg-white/[0.04]'
                  : 'bg-black/[0.01] border-black/[0.08] text-black focus:border-[#5E6AD2] focus:bg-black/[0.02]'
              }`}
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-200 p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex gap-2.5 shrink-0 items-center justify-between sm:justify-end">
            {/* 북마크 필터 */}
            <button
              onClick={() => setFilterBookmarkedOnly(!filterBookmarkedOnly)}
              className={`px-3.5 py-2.5 rounded-xl border transition-all flex items-center gap-1.5 font-semibold whitespace-nowrap ${
                filterBookmarkedOnly
                  ? 'bg-yellow-500/10 border-yellow-500/30 text-yellow-400 font-bold'
                  : isDark
                    ? 'border-white/[0.08] text-gray-400 hover:text-white hover:bg-white/[0.02]'
                    : 'border-black/[0.08] text-gray-600 hover:text-black hover:bg-black/[0.02]'
              }`}
            >
              <Star className={`w-3.5 h-3.5 shrink-0 ${filterBookmarkedOnly ? 'fill-yellow-400 text-yellow-400' : ''}`} />
              <span>북마크만 보기</span>
            </button>

            {/* 정렬 셀렉트 */}
            <select
              value={sortOrder}
              onChange={e => setSortOrder(e.target.value as 'newest' | 'oldest')}
              className={`px-3.5 py-2.5 rounded-xl border outline-none font-semibold cursor-pointer transition-colors ${
                isDark
                  ? 'bg-[#1E1F22] border-white/[0.08] text-gray-300 focus:border-[#5E6AD2]'
                  : 'bg-white border-black/[0.08] text-gray-700 focus:border-[#5E6AD2]'
              }`}
            >
              <option value="newest">최신 순</option>
              <option value="oldest">오래된 순</option>
            </select>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-3 pr-1">
          {filteredSnapshots.map(snap => (
            <div
              key={snap.id}
              className={`p-5 md:p-6 rounded-xl border flex items-center justify-between gap-6 transition-all ${isDark ? 'bg-white/[0.02] border-white/[0.06] hover:bg-white/[0.04]' : 'bg-black/[0.01] border-black/[0.04] hover:bg-black/[0.02]'}`}
            >
              <div className="flex flex-col min-w-0 flex-1 gap-2.5">
                <div className="flex items-center gap-3.5 min-w-0 flex-wrap">
                  {/* 북마크 별 표시 */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleUpdateSnapshotInfo(snap.id, { isBookmarked: !snap.isBookmarked });
                    }}
                    className="focus:outline-none transition-transform hover:scale-110 shrink-0"
                    title={snap.isBookmarked ? "북마크 해제" : "북마크 추가"}
                  >
                    <Star
                      className={`w-4 h-4 ${
                        snap.isBookmarked
                          ? 'fill-yellow-400 text-yellow-400'
                          : 'text-gray-500 hover:text-yellow-400'
                      }`}
                    />
                  </button>

                  {/* 이름 인라인 수정 */}
                  {snapshotNameEditId === snap.id ? (
                    <input
                      type="text"
                      value={snapshotNameEditValue}
                      onFocus={() => {
                        cancelInlineEditRef.current = false;
                      }}
                      onChange={e => setSnapshotNameEditValue(e.target.value)}
                      onBlur={() => {
                        if (cancelInlineEditRef.current) {
                          cancelInlineEditRef.current = false;
                          return;
                        }
                        handleUpdateSnapshotInfo(snap.id, { name: snapshotNameEditValue.trim() || snap.name });
                        setSnapshotNameEditId(null);
                      }}
                      onKeyDown={e => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelInlineEditRef.current = true;
                          handleUpdateSnapshotInfo(snap.id, { name: snapshotNameEditValue.trim() || snap.name });
                          setSnapshotNameEditId(null);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelInlineEditRef.current = true;
                          setSnapshotNameEditId(null);
                        }
                      }}
                      className={`px-2 py-1 rounded-lg border outline-none font-bold text-sm w-56 ${isDark ? 'bg-[#1F2023] border-white/[0.12] text-white' : 'bg-white border-black/[0.12] text-black'}`}
                      autoFocus
                    />
                  ) : (
                    <span
                      onClick={() => {
                        cancelInlineEditRef.current = false;
                        setSnapshotNameEditId(snap.id);
                        setSnapshotNameEditValue(snap.name);
                      }}
                      className={`font-bold text-sm cursor-pointer border-b border-dashed border-gray-500/60 hover:text-[#7480E2] truncate max-w-[280px] ${isDark ? 'text-white' : 'text-black'}`}
                      title="클릭하여 이름 수정"
                    >
                      {snap.name}
                    </span>
                  )}

                  {/* 자동/수동 뱃지 */}
                  <span className={`text-[10px] px-2 py-0.5 rounded-md font-bold shrink-0 ${
                    snap.type === 'manual'
                      ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                      : snap.type === 'auto_words'
                        ? 'bg-green-500/10 text-green-400 border border-green-500/20'
                        : snap.type === 'pre_replace_backup'
                          ? 'bg-purple-500/10 text-purple-400 border border-purple-500/20'
                          : 'bg-yellow-500/10 text-yellow-400 border border-yellow-500/20'
                  }`}>
                    {snap.type === 'manual'
                      ? '수동 저장'
                      : snap.type === 'auto_words'
                        ? '자동(자수)'
                        : snap.type === 'pre_replace_backup'
                          ? '일괄 바꾸기 백업'
                          : '자동(시간)'}
                  </span>
                </div>

                {/* 메모 인라인 수정 */}
                {snapshotMemoEditId === snap.id ? (
                  <input
                    type="text"
                    value={snapshotMemoEditValue}
                    onFocus={() => {
                      cancelInlineEditRef.current = false;
                    }}
                    onChange={e => setSnapshotMemoEditValue(e.target.value)}
                    onBlur={() => {
                      if (cancelInlineEditRef.current) {
                        cancelInlineEditRef.current = false;
                        return;
                      }
                      handleUpdateSnapshotInfo(snap.id, { memo: snapshotMemoEditValue.trim() });
                      setSnapshotMemoEditId(null);
                    }}
                    onKeyDown={e => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelInlineEditRef.current = true;
                        handleUpdateSnapshotInfo(snap.id, { memo: snapshotMemoEditValue.trim() });
                        setSnapshotMemoEditId(null);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelInlineEditRef.current = true;
                        setSnapshotMemoEditId(null);
                      }
                    }}
                    className={`px-2 py-1 rounded-lg border outline-none text-xs w-full ${isDark ? 'bg-[#1F2023] border-white/[0.12] text-gray-200' : 'bg-white border-black/[0.12] text-gray-800'}`}
                    autoFocus
                  />
                ) : (
                  <span
                    onClick={() => {
                      cancelInlineEditRef.current = false;
                      setSnapshotMemoEditId(snap.id);
                      setSnapshotMemoEditValue(snap.memo || '');
                    }}
                    className="text-xs text-gray-400 cursor-pointer hover:text-gray-300 truncate max-w-[400px] inline-flex items-center gap-1.5"
                    title="클릭하여 메모 수정"
                  >
                    <FileText className="w-3 h-3 text-gray-500 shrink-0" />
                    <span className="truncate">{snap.memo || '메모 없음 (클릭하여 입력)'}</span>
                  </span>
                )}

                <div className="flex items-center gap-3 text-[10.5px] text-gray-500 mt-1.5">
                  <span>저장일자: <strong className={isDark ? 'text-gray-300' : 'text-gray-700'}>{snap.timestamp}</strong></span>
                  <span className="w-1 h-1 rounded-full bg-gray-500/40" />
                  <span>글자수: <strong className={isDark ? 'text-gray-300' : 'text-gray-700'}>{snap.charCount.toLocaleString()}자</strong></span>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <button
                  onClick={() => {
                    setDiffTargetSnapshot(snap);
                    setIsDiffMode(true);
                    setShowHistoryModal(false);
                  }}
                  className="px-4.5 py-2 rounded-lg bg-[#5E6AD2] text-white text-xs font-bold hover:bg-[#7480E2] transition-colors"
                  title="스냅샷 비교 후 복원 진행"
                >
                  복원
                </button>
                <button
                  onClick={async () => {
                    if (await showConfirm('이 버전을 정말 삭제하시겠습니까? (삭제된 버전은 되돌릴 수 없습니다)')) {
                      handleDeleteSnapshot(snap.id);
                    }
                  }}
                  className="px-4 py-2 rounded-lg bg-red-600/90 text-white text-xs font-bold hover:bg-red-500 transition-colors"
                >
                  삭제
                </button>
              </div>
            </div>
          ))}
          {filteredSnapshots.length === 0 && (
            <div className="text-center py-8 text-xs text-gray-500">조건에 부합하는 스냅샷 버전이 없습니다.</div>
          )}
        </div>

        <div className="flex justify-end pt-3 border-t border-gray-500/10 shrink-0">
          <button
            type="button"
            onClick={() => setShowHistoryModal(false)}
            className={`px-5 py-2 rounded-xl text-xs font-semibold border transition-all ${isDark
              ? 'border-white/[0.08] text-gray-400 hover:text-white hover:border-white/20'
              : 'border-black/[0.08] text-gray-600 hover:text-black hover:border-black/20'
            }`}
          >
            닫기
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
