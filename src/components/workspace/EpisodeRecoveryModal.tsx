import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  HardDrive,
  CloudDownload,
  FileText,
  Folder,
  RefreshCw,
} from 'lucide-react';

export interface DirtyEpisodeConflictItem {
  id: string;
  title: string;
  isFolder: boolean;
  localCharCount: number;
  serverCharCount: number | null;
  localUpdatedAt: string;
  serverUpdatedAt: string | null;
}

interface EpisodeRecoveryModalProps {
  isDark: boolean;
  isOpen: boolean;
  conflicts: DirtyEpisodeConflictItem[];
  isSubmitting: boolean;
  errorMessage?: string | null;
  onRecoverLocal: () => void;
  onLoadServer: () => void;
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

export default function EpisodeRecoveryModal({
  isDark,
  isOpen,
  conflicts,
  isSubmitting,
  errorMessage,
  onRecoverLocal,
  onLoadServer,
}: EpisodeRecoveryModalProps) {
  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[9996] flex items-center justify-center p-4 font-sans">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="episode-recovery-modal-title"
        className={`relative w-full max-w-lg max-h-[88vh] rounded-2xl border p-6 shadow-2xl flex flex-col gap-4 overflow-hidden ${
          isDark
            ? 'bg-[#121316] border-white/[0.1] text-[#EDEDEF] shadow-black/80'
            : 'bg-white border-black/[0.1] text-[#121316] shadow-black/15'
        }`}
      >
        <div className="flex items-start gap-3 shrink-0">
          <div className="p-2.5 rounded-xl bg-amber-500/15 text-amber-400 shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="episode-recovery-modal-title"
              className={`font-heading font-bold text-base ${isDark ? 'text-white' : 'text-[#121316]'}`}
            >
              서버에 동기화되지 않은 로컬 원고가 있습니다
            </h2>
            <p className={`mt-1.5 text-xs leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              오프라인 편집 또는 네트워크 오류로 서버에 반영되지 못한 최신 변경사항이 감지되었습니다.
              사용할 원고 버전을 선택해 주세요.
            </p>
          </div>
        </div>

        <div
          className={`flex-1 min-h-0 max-h-60 overflow-y-auto rounded-xl border p-2.5 flex flex-col gap-2 ${
            isDark ? 'bg-[#08090A] border-white/[0.06]' : 'bg-[#F4F4F6] border-black/[0.06]'
          }`}
        >
          {conflicts.map(item => (
            <div
              key={item.id}
              className={`p-3 rounded-lg border text-xs flex flex-col gap-1.5 ${
                isDark ? 'bg-[#121316] border-white/[0.06]' : 'bg-white border-black/[0.06]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {item.isFolder ? (
                  <Folder className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-[#5E6AD2] shrink-0" />
                )}
                <span className={`font-semibold truncate ${isDark ? 'text-white' : 'text-[#121316]'}`}>
                  {item.title || '제목 없음'}
                </span>
              </div>
              <div className={`grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] ${
                isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'
              }`}>
                <span>
                  로컬: {!item.isFolder ? `${item.localCharCount.toLocaleString()}자 · ` : ''}
                  {formatDateTime(item.localUpdatedAt)}
                </span>
                <span>
                  서버:{' '}
                  {item.serverCharCount === null
                    ? '서버에 없음 (신규/삭제됨)'
                    : `${!item.isFolder ? `${item.serverCharCount.toLocaleString()}자 · ` : ''}${formatDateTime(item.serverUpdatedAt)}`}
                </span>
              </div>
            </div>
          ))}
        </div>

        {errorMessage && (
          <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2 shrink-0">
            {errorMessage}
          </p>
        )}

        <div className={`pt-3 border-t flex flex-col-reverse sm:flex-row sm:justify-end gap-2 shrink-0 ${
          isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'
        }`}>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onLoadServer}
            className={`px-4 py-2.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${
              isDark
                ? 'border-white/[0.1] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                : 'border-black/[0.1] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
            }`}
          >
            <CloudDownload className="w-4 h-4 shrink-0" />
            <span>서버 버전 불러오기</span>
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onRecoverLocal}
            className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {isSubmitting ? (
              <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
            ) : (
              <HardDrive className="w-4 h-4 shrink-0" />
            )}
            <span>로컬 최신본 복구 (DB에 반영)</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
