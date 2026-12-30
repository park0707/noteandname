import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Copy,
  Check,
  CloudDownload,
  UploadCloud,
  RefreshCw,
  CheckCircle2,
} from 'lucide-react';
import EpisodeDiffMergePanel, { type DiffMergeTargetItem } from './EpisodeDiffMergePanel';
import ConflictSaveConfirmDialog, { type ConfirmSummaryRow } from './ConflictSaveConfirmDialog';
import type { ConflictResolutionSide } from '../../hooks/useEpisodesSync';
import {
  countPlainTextWithSpaces,
  htmlToPlainTextForMerge,
} from '../../lib/episodeSyncUtils';

export interface SaveConflictEpisodeItem {
  id: string;
  title: string;
  isFolder: boolean;
  localContent: string;
  localCharCount: number;
  localUpdatedAt: string;
  serverTitle: string | null;
  serverContent: string | null;
  serverCharCount: number | null;
  serverUpdatedAt: string | null;
  serverDeletedState: 'active' | 'trashed' | 'deleted';
}

interface EpisodeConflictModalProps {
  isDark: boolean;
  isOpen: boolean;
  conflicts: SaveConflictEpisodeItem[];
  isSubmitting: boolean;
  errorMessage?: string | null;
  onOverwriteServer: () => void;
  onLoadServerLatest: () => void;
  onSaveMerged?: (
    mergedPlainById: { [episodeId: string]: string },
    chosenSide?: ConflictResolutionSide
  ) => void;
}

function buildLocalCopyPayload(conflicts: SaveConflictEpisodeItem[]): string {
  const docItems = conflicts.filter(item => !item.isFolder);
  const targets = docItems.length > 0 ? docItems : conflicts;
  if (targets.length === 1) {
    const only = targets[0];
    const body = htmlToPlainTextForMerge(only.localContent);
    return `${only.title || '제목 없음'}\n\n${body}`;
  }
  return targets
    .map(item => `=== ${item.title || '제목 없음'} ===\n\n${htmlToPlainTextForMerge(item.localContent)}`)
    .join('\n\n\n');
}

export default function EpisodeConflictModal({
  isDark,
  isOpen,
  conflicts,
  isSubmitting,
  errorMessage,
  onOverwriteServer,
  onLoadServerLatest,
  onSaveMerged,
}: EpisodeConflictModalProps) {
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<'diff' | 'merge'>('diff');
  const [mergedDrafts, setMergedDrafts] = useState<{ [episodeId: string]: string }>({});
  const [serverDrafts, setServerDrafts] = useState<{ [episodeId: string]: string }>({});
  const [localDrafts, setLocalDrafts] = useState<{ [episodeId: string]: string }>({});
  const [pendingConfirmSide, setPendingConfirmSide] = useState<ConflictResolutionSide | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setCopiedNotice(false);
      setFallbackCopyText(null);
      setActiveMode('diff');
      setMergedDrafts({});
      setServerDrafts({});
      setLocalDrafts({});
      setPendingConfirmSide(null);
    }
  }, [isOpen]);

  const panelItems: DiffMergeTargetItem[] = useMemo(
    () =>
      conflicts.map(item => ({
        id: item.id,
        title: item.title,
        isFolder: item.isFolder,
        localContent: item.localContent,
        serverContent: item.serverDeletedState === 'deleted' ? null : item.serverContent,
        localCharCount: item.localCharCount,
        serverCharCount: item.serverDeletedState === 'deleted' ? null : item.serverCharCount,
        localUpdatedAt: item.localUpdatedAt,
        serverUpdatedAt: item.serverUpdatedAt,
        statusBadge:
          item.serverDeletedState === 'trashed'
            ? '서버에서 휴지통 이동됨'
            : item.serverDeletedState === 'deleted'
              ? '서버에서 삭제됨'
              : undefined,
      })),
    [conflicts]
  );

  if (!isOpen || typeof document === 'undefined') return null;

  const docItems = panelItems.filter(item => !item.isFolder);
  const editedServerIds = docItems
    .filter(
      item =>
        item.id in serverDrafts &&
        serverDrafts[item.id] !== htmlToPlainTextForMerge(item.serverContent ?? '')
    )
    .map(item => item.id);
  const editedLocalIds = docItems
    .filter(
      item =>
        item.id in localDrafts &&
        localDrafts[item.id] !== htmlToPlainTextForMerge(item.localContent)
    )
    .map(item => item.id);
  const hasServerEdits = editedServerIds.length > 0;
  const hasLocalEdits = editedLocalIds.length > 0;

  const buildConfirmRows = (side: ConflictResolutionSide): ConfirmSummaryRow[] =>
    docItems.map(item => {
      const serverBase = htmlToPlainTextForMerge(item.serverContent ?? '');
      const localBase = htmlToPlainTextForMerge(item.localContent);
      if (side === 'server') {
        const text = item.id in serverDrafts ? serverDrafts[item.id] : serverBase;
        const isEdited = text !== serverBase;
        return {
          id: item.id,
          title: item.title,
          chosenCharCount: countPlainTextWithSpaces(text),
          isEdited,
          isServerEmpty: item.serverCharCount === null && !isEdited,
        };
      }
      if (side === 'local') {
        const text = item.id in localDrafts ? localDrafts[item.id] : localBase;
        return {
          id: item.id,
          title: item.title,
          chosenCharCount: countPlainTextWithSpaces(text),
          isEdited: text !== localBase,
        };
      }
      const text = item.id in mergedDrafts ? mergedDrafts[item.id] : localBase;
      return {
        id: item.id,
        title: item.title,
        chosenCharCount: countPlainTextWithSpaces(text),
        isEdited: text !== localBase || text !== serverBase,
      };
    });

  const handleConfirmSave = () => {
    const side = pendingConfirmSide;
    if (!side) return;
    setPendingConfirmSide(null);

    if (side === 'server') {
      if (!hasServerEdits || !onSaveMerged) {
        onLoadServerLatest();
        return;
      }
      const serverPayload: { [episodeId: string]: string } = {};
      docItems.forEach(item => {
        const serverBase = htmlToPlainTextForMerge(item.serverContent ?? '');
        const text = item.id in serverDrafts ? serverDrafts[item.id] : serverBase;
        serverPayload[item.id] = text;
      });
      onSaveMerged(serverPayload, 'server');
      return;
    }

    if (side === 'local') {
      if (!hasLocalEdits || !onSaveMerged) {
        onOverwriteServer();
        return;
      }
      const localPayload: { [episodeId: string]: string } = {};
      editedLocalIds.forEach(id => {
        localPayload[id] = localDrafts[id];
      });
      onSaveMerged(localPayload, 'local');
      return;
    }

    if (onSaveMerged) {
      const mergedPayload: { [episodeId: string]: string } = {};
      docItems.forEach(item => {
        const localBase = htmlToPlainTextForMerge(item.localContent);
        mergedPayload[item.id] = item.id in mergedDrafts ? mergedDrafts[item.id] : localBase;
      });
      onSaveMerged(mergedPayload, 'merged');
    }
  };

  const handleCopyLocal = async () => {
    const text = buildLocalCopyPayload(conflicts);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        setCopiedNotice(true);
        setFallbackCopyText(null);
        window.setTimeout(() => setCopiedNotice(false), 2500);
        return;
      }
    } catch {
      // 클립보드 권한 거부 시 읽기 전용 텍스트 영역 폴백 제공
    }
    setFallbackCopyText(text);
  };

  return createPortal(
    <div className="fixed inset-0 z-[9997] flex items-center justify-center p-4 font-sans">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="episode-conflict-modal-title"
        className={`relative w-full max-w-4xl max-h-[92vh] rounded-2xl border p-5 sm:p-6 shadow-2xl flex flex-col gap-4 overflow-hidden ${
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
              id="episode-conflict-modal-title"
              className={`font-heading font-bold text-base ${isDark ? 'text-white' : 'text-[#121316]'}`}
            >
              다른 기기에서 더 최신 원고가 저장되었습니다
            </h2>
            <p className={`mt-1 text-xs leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              좌우 비교에서 서버본·로컬본을 각각 직접 수정해 저장하거나, 한 창에서 두 기기의 내용을 합쳐 병합본으로 저장할 수 있습니다.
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
          serverDrafts={serverDrafts}
          onChangeServerDraft={(episodeId, nextPlain) =>
            setServerDrafts(prev => ({ ...prev, [episodeId]: nextPlain }))
          }
          localDrafts={localDrafts}
          onChangeLocalDraft={(episodeId, nextPlain) =>
            setLocalDrafts(prev => ({ ...prev, [episodeId]: nextPlain }))
          }
          activeMode={activeMode}
          onActiveModeChange={setActiveMode}
        />

        {fallbackCopyText !== null && (
          <div className="flex flex-col gap-1 shrink-0">
            <span className={`text-[11px] font-medium ${isDark ? 'text-amber-300' : 'text-amber-700'}`}>
              자동 복사가 제한되어 아래 영역을 직접 선택(Ctrl+A → Ctrl+C)해 복사해 주세요.
            </span>
            <textarea
              readOnly
              value={fallbackCopyText}
              rows={3}
              onFocus={e => e.currentTarget.select()}
              className={`w-full rounded-xl border p-2.5 text-xs outline-none resize-none ${
                isDark
                  ? 'bg-[#08090A] border-white/[0.1] text-[#EDEDEF]'
                  : 'bg-[#F8F8FA] border-black/[0.1] text-[#121316]'
              }`}
            />
          </div>
        )}

        {errorMessage && (
          <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2 shrink-0">
            {errorMessage}
          </p>
        )}

        <div
          className={`pt-3 border-t flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 shrink-0 ${
            isDark ? 'border-white/[0.06]' : 'border-black/[0.06]'
          }`}
        >
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              void handleCopyLocal();
            }}
            className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
              copiedNotice
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                : isDark
                  ? 'border-white/[0.1] text-[#EDEDEF] hover:bg-white/[0.05]'
                  : 'border-black/[0.1] text-[#121316] hover:bg-black/[0.04]'
            }`}
          >
            {copiedNotice ? (
              <>
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span>복사 완료</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 shrink-0" />
                <span>내 원고 복사하기</span>
              </>
            )}
          </button>

          <div className="flex flex-col-reverse sm:flex-row gap-2">
            {activeMode === 'diff' ? (
              <>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setPendingConfirmSide('server')}
                  className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                    hasServerEdits
                      ? 'border-red-500/60 bg-red-600 hover:bg-red-500 text-white'
                      : isDark
                        ? 'border-red-500/35 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                        : 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100'
                  }`}
                >
                  {isSubmitting ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <CloudDownload className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{hasServerEdits ? '서버본 저장 (편집됨)' : '서버본 저장'}</span>
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setPendingConfirmSide('local')}
                  className="px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <UploadCloud className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{hasLocalEdits ? '로컬본 저장 (편집됨)' : '로컬본 저장'}</span>
                </button>
              </>
            ) : (
              onSaveMerged && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setPendingConfirmSide('merged')}
                  className="px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>병합본 저장</span>
                </button>
              )
            )}
          </div>
        </div>
      </div>

      <ConflictSaveConfirmDialog
        isDark={isDark}
        isOpen={pendingConfirmSide !== null}
        chosenSide={pendingConfirmSide}
        rows={pendingConfirmSide ? buildConfirmRows(pendingConfirmSide) : []}
        oppositeEditedCount={
          pendingConfirmSide === 'server'
            ? editedLocalIds.length
            : pendingConfirmSide === 'local'
              ? editedServerIds.length
              : 0
        }
        isSubmitting={isSubmitting}
        onCancel={() => setPendingConfirmSide(null)}
        onConfirm={handleConfirmSave}
      />
    </div>,
    document.body
  );
}
