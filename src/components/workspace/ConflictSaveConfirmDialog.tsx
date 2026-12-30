import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import type { ConflictResolutionSide } from '../../hooks/useEpisodesSync';

export interface ConfirmSummaryRow {
  id: string;
  title: string;
  chosenCharCount: number;
  isEdited: boolean;
  isServerEmpty?: boolean;
}

interface ConflictSaveConfirmDialogProps {
  isDark: boolean;
  isOpen: boolean;
  chosenSide: ConflictResolutionSide | null;
  rows: ConfirmSummaryRow[];
  oppositeEditedCount: number;
  isSubmitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ConflictSaveConfirmDialog({
  isDark,
  isOpen,
  chosenSide,
  rows,
  oppositeEditedCount,
  isSubmitting,
  onCancel,
  onConfirm,
}: ConflictSaveConfirmDialogProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, isSubmitting, onCancel]);

  if (!isOpen || !chosenSide || typeof document === 'undefined') return null;

  const sideLabel =
    chosenSide === 'server'
      ? '서버본'
      : chosenSide === 'local'
        ? '로컬본'
        : '병합본';
  const oppositeLabel = chosenSide === 'server' ? '로컬본' : '서버본';
  const hasEmptyServerRow = chosenSide === 'server' && rows.some(r => r.isServerEmpty);

  const confirmBtnStyle =
    chosenSide === 'server'
      ? 'bg-red-600 hover:bg-red-500 text-white'
      : chosenSide === 'local'
        ? 'bg-[#5E6AD2] hover:bg-[#7480E2] text-white'
        : 'bg-emerald-600 hover:bg-emerald-500 text-white';

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 font-sans"
      onClick={e => {
        if (e.target === e.currentTarget && !isSubmitting) {
          onCancel();
        }
      }}
    >
      <div className="absolute inset-0 bg-black/70 backdrop-blur-[2px]" />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="conflict-save-confirm-title"
        aria-describedby="conflict-save-confirm-desc"
        className={`relative w-full max-w-md rounded-2xl border p-5 shadow-2xl flex flex-col gap-3.5 ${
          isDark
            ? 'bg-[#16171B] border-white/[0.12] text-[#EDEDEF] shadow-black/90'
            : 'bg-white border-black/[0.12] text-[#121316] shadow-black/20'
        }`}
      >
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3
              id="conflict-save-confirm-title"
              className={`text-sm font-bold ${isDark ? 'text-white' : 'text-[#121316]'}`}
            >
              정말 &lsquo;{sideLabel}&rsquo;으로 저장하시겠습니까?
            </h3>
            <div id="conflict-save-confirm-desc" className="mt-1.5 space-y-1">
              <p className={`text-xs font-semibold ${isDark ? 'text-red-300' : 'text-red-600'}`}>
                이 작업은 되돌릴 수 없습니다.
              </p>
              <p className={`text-xs leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                스냅샷에 선택하지 않은 내용이 저장됩니다.
              </p>
            </div>
          </div>
        </div>

        {/* 대상 회차 요약 */}
        {rows.length > 0 && (
          <div
            className={`rounded-xl border p-2.5 max-h-36 overflow-y-auto space-y-1.5 text-xs ${
              isDark
                ? 'bg-[#0C0D10] border-white/[0.08]'
                : 'bg-[#F6F6F8] border-black/[0.08]'
            }`}
          >
            {rows.map(row => (
              <div key={row.id} className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">
                  {row.title || '제목 없음'}
                  {row.isEdited && (
                    <span
                      className={`ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        isDark
                          ? 'bg-[#5E6AD2]/25 text-[#A5AEFF]'
                          : 'bg-[#5E6AD2]/15 text-[#434FB8]'
                      }`}
                    >
                      편집됨
                    </span>
                  )}
                </span>
                <span className={`shrink-0 tabular-nums text-[11px] ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                  {row.isServerEmpty ? '서버에 없음' : `${row.chosenCharCount.toLocaleString()}자`}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* 반대쪽도 수정했을 때 강한 주의 경고 */}
        {oppositeEditedCount > 0 && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs leading-relaxed ${
              isDark
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                : 'bg-amber-50 border-amber-300 text-amber-900'
            }`}
          >
            주의: 반대쪽({oppositeLabel})에도 직접 수정한 내용({oppositeEditedCount}건)이 있습니다. 지금 저장하면 {oppositeLabel} 창에서 수정한 내용은 반영되지 않습니다.
          </div>
        )}

        {hasEmptyServerRow && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs leading-relaxed ${
              isDark
                ? 'bg-red-500/10 border-red-500/30 text-red-200'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            서버에 존재하지 않는 회차가 포함되어 있습니다. 서버본 저장 시 해당 회차는 서버 상태 그대로 제외(또는 빈 상태)됩니다.
          </div>
        )}

        <div className="pt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
              isDark
                ? 'border-white/[0.1] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                : 'border-black/[0.1] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
            }`}
          >
            취소
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onConfirm}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${confirmBtnStyle}`}
          >
            {isSubmitting ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{sideLabel}으로 최종 저장</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
