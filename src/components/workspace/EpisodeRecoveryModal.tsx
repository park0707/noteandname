import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  HardDrive,
  CloudDownload,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import EpisodeDiffMergePanel, { type DiffMergeTargetItem } from './EpisodeDiffMergePanel';

export interface DirtyEpisodeConflictItem {
  id: string;
  title: string;
  isFolder: boolean;
  localContent?: string;
  serverContent?: string | null;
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
  onSaveMerged?: (mergedPlainById: { [episodeId: string]: string }) => void;
}

export default function EpisodeRecoveryModal({
  isDark,
  isOpen,
  conflicts,
  isSubmitting,
  errorMessage,
  onRecoverLocal,
  onLoadServer,
  onSaveMerged,
}: EpisodeRecoveryModalProps) {
  const [activeMode, setActiveMode] = useState<'diff' | 'merge'>('diff');
  const [mergedDrafts, setMergedDrafts] = useState<{ [episodeId: string]: string }>({});

  useEffect(() => {
    if (!isOpen) {
      setActiveMode('diff');
      setMergedDrafts({});
    }
  }, [isOpen]);

  const panelItems: DiffMergeTargetItem[] = useMemo(
    () =>
      conflicts.map(item => ({
        id: item.id,
        title: item.title,
        isFolder: item.isFolder,
        localContent: item.localContent ?? '',
        serverContent: item.serverContent ?? null,
        localCharCount: item.localCharCount,
        serverCharCount: item.serverCharCount,
        localUpdatedAt: item.localUpdatedAt,
        serverUpdatedAt: item.serverUpdatedAt,
        statusBadge: item.serverCharCount === null ? '서버에 없음' : undefined,
      })),
    [conflicts]
  );

  if (!isOpen || typeof document === 'undefined') return null;

  const hasMergedEdits = Object.keys(mergedDrafts).length > 0;

  return createPortal(
    <div className="fixed inset-0 z-[9996] flex items-center justify-center p-4 font-sans">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="episode-recovery-modal-title"
        className={`relative w-full max-w-4xl max-h-[90vh] rounded-2xl border p-5 sm:p-6 shadow-2xl flex flex-col gap-4 overflow-hidden ${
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
            <p className={`mt-1 text-xs leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              서버 버전과 내 로컬 원고의 차이점을 비교해 보고, 원하는 버전을 선택하거나 직접 편집해 병합 저장할 수 있습니다.
            </p>
          </div>
        </div>

        <EpisodeDiffMergePanel
          isDark={isDark}
          items={panelItems}
          mergedDrafts={mergedDrafts}
          onChangeMergedDraft={(episodeId, nextPlain) =>
            setMergedDrafts(prev => ({ ...prev, [episodeId]: nextPlain }))
          }
          activeMode={activeMode}
          onActiveModeChange={setActiveMode}
        />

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
          {onSaveMerged && (activeMode === 'merge' || hasMergedEdits) && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onSaveMerged(mergedDrafts)}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>병합본으로 저장 (DB에 반영)</span>
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
