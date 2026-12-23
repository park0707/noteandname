import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, X } from 'lucide-react';
import type { Episode } from '../../types';

interface TrashModalProps {
  isDark: boolean;
  showTrashModal: boolean;
  setShowTrashModal: (show: boolean) => void;
  trashEpisodes: Episode[];
  handleSidebarRestoreEpisode: (id: string) => void;
  handleSidebarPermanentlyDeleteEpisode: (id: string) => void;
  handleSidebarEmptyTrash?: () => void;
}

export default function TrashModal(props: TrashModalProps) {
  const {
    isDark,
    showTrashModal,
    setShowTrashModal,
    trashEpisodes,
    handleSidebarRestoreEpisode,
    handleSidebarPermanentlyDeleteEpisode,
    handleSidebarEmptyTrash,
  } = props;

  useEffect(() => {
    if (!showTrashModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      if (document.querySelector('[role="alertdialog"]')) return;
      e.preventDefault();
      setShowTrashModal(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showTrashModal, setShowTrashModal]);

  if (!showTrashModal || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[9990] flex items-center justify-center p-4 font-sans">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setShowTrashModal(false)} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="휴지통"
        className={`relative w-full max-w-md max-h-[88vh] rounded-2xl border shadow-2xl p-6 flex flex-col overflow-hidden ${isDark ? 'bg-[#1E1F22] border-white/[0.08] text-gray-200' : 'bg-white border-black/[0.08] text-[#121316]'}`}
      >
        <div className="flex items-center justify-between pb-3 border-b border-gray-500/10 mb-3 shrink-0">
          <h3 className={`font-heading font-bold text-base flex items-center gap-2 ${isDark ? 'text-white' : 'text-black'}`}>
            <Trash2 className="w-4 h-4 text-[#5E6AD2] shrink-0" />
            <span>휴지통</span>
          </h3>
          <button
            type="button"
            onClick={() => setShowTrashModal(false)}
            className={`p-1 rounded-lg transition-colors ${isDark ? 'text-gray-400 hover:bg-white/[0.06] hover:text-white' : 'text-gray-600 hover:bg-black/[0.05] hover:text-black'}`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto pt-1 flex flex-col gap-2 mb-4">
          {trashEpisodes.map(ep => (
            <div
              key={ep.id}
              className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-3 ${isDark ? 'bg-white/[0.02] border-white/[0.04]' : 'bg-black/[0.02] border-black/[0.04]'}`}
            >
              <div className="flex flex-col min-w-0">
                <span className={`font-semibold truncate ${isDark ? 'text-gray-200' : 'text-gray-800'}`}>{ep.title}</span>
                <span className="text-[10px] text-gray-500">글자수: {ep.charCount.toLocaleString()}자</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => handleSidebarRestoreEpisode(ep.id)}
                  className="px-2 py-1 rounded bg-[#5E6AD2] text-white font-semibold hover:bg-[#7480E2] transition-colors whitespace-nowrap"
                >
                  복구
                </button>
                <button
                  onClick={() => handleSidebarPermanentlyDeleteEpisode(ep.id)}
                  className="px-2 py-1 rounded bg-red-600 text-white font-semibold hover:bg-red-500 transition-colors whitespace-nowrap"
                >
                  영구삭제
                </button>
              </div>
            </div>
          ))}
          {trashEpisodes.length === 0 && (
            <div className="text-center py-8 text-xs text-gray-500">휴지통이 비어 있습니다.</div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-3 border-t border-gray-500/10 shrink-0">
          {handleSidebarEmptyTrash ? (
            <button
              type="button"
              disabled={trashEpisodes.length === 0}
              onClick={() => handleSidebarEmptyTrash()}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                isDark
                  ? 'border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20'
                  : 'border-red-300 bg-red-50 text-red-600 hover:bg-red-100'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>휴지통 비우기</span>
            </button>
          ) : (
            <div />
          )}
          <button
            type="button"
            onClick={() => setShowTrashModal(false)}
            className={`px-4 py-2 rounded-xl text-xs font-semibold border transition-all ${isDark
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
