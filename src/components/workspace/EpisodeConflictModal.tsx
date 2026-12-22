import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Copy,
  Check,
  CloudDownload,
  UploadCloud,
  FileText,
  Folder,
  RefreshCw,
} from 'lucide-react';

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

function htmlToPlainText(html: string): string {
  if (!html) return '';
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote)>/gi, '\n');
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
    return (doc.body.textContent || '').replace(/\u200B/g, '').trim();
  }
  return withBreaks.replace(/<[^>]*>/g, '').replace(/\u200B/g, '').trim();
}

function buildPlainPreview(html: string | null, maxLen = 120): string {
  if (!html) return '(내용 없음)';
  const plain = htmlToPlainText(html).replace(/\s+/g, ' ').trim();
  if (!plain) return '(내용 없음)';
  return plain.length > maxLen ? `${plain.slice(0, maxLen)}…` : plain;
}

function buildLocalCopyPayload(conflicts: SaveConflictEpisodeItem[]): string {
  const docItems = conflicts.filter(item => !item.isFolder);
  const targets = docItems.length > 0 ? docItems : conflicts;
  if (targets.length === 1) {
    const only = targets[0];
    const body = htmlToPlainText(only.localContent);
    return `${only.title || '제목 없음'}\n\n${body}`;
  }
  return targets
    .map(item => `=== ${item.title || '제목 없음'} ===\n\n${htmlToPlainText(item.localContent)}`)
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
}: EpisodeConflictModalProps) {
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [fallbackCopyText, setFallbackCopyText] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setCopiedNotice(false);
      setFallbackCopyText(null);
    }
  }, [isOpen]);

  if (!isOpen || typeof document === 'undefined') return null;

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
        className={`relative w-full max-w-xl max-h-[90vh] rounded-2xl border p-6 shadow-2xl flex flex-col gap-4 overflow-hidden ${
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
            <p className={`mt-1.5 text-xs leading-relaxed ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
              구버전으로 최신 원고가 덮어씌워지는 것을 방지하기 위해 자동 저장을 일시 중단했습니다.
              내 원고를 먼저 복사해 두거나, 반영할 버전을 선택해 주세요.
            </p>
          </div>
        </div>

        <div
          className={`flex-1 min-h-0 max-h-64 overflow-y-auto rounded-xl border p-2.5 flex flex-col gap-2.5 ${
            isDark ? 'bg-[#08090A] border-white/[0.06]' : 'bg-[#F4F4F6] border-black/[0.06]'
          }`}
        >
          {conflicts.map(item => (
            <div
              key={item.id}
              className={`p-3 rounded-lg border text-xs flex flex-col gap-2 ${
                isDark ? 'bg-[#121316] border-white/[0.06]' : 'bg-white border-black/[0.06]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 min-w-0">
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
                {item.serverDeletedState !== 'active' && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-500/15 text-red-400 shrink-0">
                    {item.serverDeletedState === 'trashed' ? '서버에서 휴지통 이동됨' : '서버에서 삭제됨'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                <div
                  className={`p-2 rounded-lg border ${
                    isDark ? 'bg-white/[0.02] border-white/[0.06]' : 'bg-black/[0.02] border-black/[0.06]'
                  }`}
                >
                  <div className="font-semibold text-[#7480E2] mb-0.5">
                    내 현재 원고 ({!item.isFolder ? `${item.localCharCount.toLocaleString()}자 · ` : ''}
                    {formatDateTime(item.localUpdatedAt)})
                  </div>
                  {!item.isFolder && (
                    <p className={`line-clamp-2 break-words ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                      {buildPlainPreview(item.localContent)}
                    </p>
                  )}
                </div>
                <div
                  className={`p-2 rounded-lg border ${
                    isDark ? 'bg-white/[0.02] border-white/[0.06]' : 'bg-black/[0.02] border-black/[0.06]'
                  }`}
                >
                  <div className="font-semibold text-amber-400 mb-0.5">
                    서버 최신본 (
                    {item.serverDeletedState === 'deleted'
                      ? '삭제됨'
                      : `${!item.isFolder && item.serverCharCount !== null ? `${item.serverCharCount.toLocaleString()}자 · ` : ''}${formatDateTime(item.serverUpdatedAt)}`}
                    )
                  </div>
                  {!item.isFolder && (
                    <p className={`line-clamp-2 break-words ${isDark ? 'text-[#A1A1AA]' : 'text-[#55555A]'}`}>
                      {item.serverDeletedState === 'deleted'
                        ? '다른 기기에서 영구 삭제된 회차입니다.'
                        : buildPlainPreview(item.serverContent)}
                    </p>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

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
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onLoadServerLatest}
              className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold border transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                isDark
                  ? 'border-white/[0.1] text-[#A1A1AA] hover:bg-white/[0.05] hover:text-white'
                  : 'border-black/[0.1] text-[#55555A] hover:bg-black/[0.04] hover:text-[#121316]'
              }`}
            >
              <CloudDownload className="w-3.5 h-3.5 shrink-0" />
              <span>서버 최신본 불러오기</span>
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onOverwriteServer}
              className="px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-[#5E6AD2] hover:bg-[#7480E2] text-white transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <UploadCloud className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>내 현재 원고로 덮어쓰기</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
